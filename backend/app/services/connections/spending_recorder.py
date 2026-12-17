"""The automatic spending record (2026-12-17 spending from transactions spec §8).

Run at the end of each daily read while `connections_auto_record_spending` is on, for T, the
month before the product day's month, and never for any other month.

- **Record** from the 5th (SETTLE_DAY: by then the month's last purchases have posted) through
  the 15th (RECORD_UNTIL_DAY, the day before spending turns overdue in month_status) when T has
  no `monthly_spending` row and no `monthly_cashflow` row at all, no marker, no close, and its
  proposal is active, waits for nothing and has a line that is not zero: every non-zero line
  is written, and take-home when the rule below allows it.
- **Refresh** when the job recorded T, T still has spending rows, nobody has saved T's spending
  since, T has no review row of any kind, nobody but the job has written to T since, and the
  proposal now differs from what is stored: changed lines updated, new ones inserted, a line the
  job wrote that has no transactions any more set to 0.00, and take-home only if the job wrote
  it. Refreshing has no last day: an unconfirmed month follows its transactions until the
  reader takes it over.
- **Never** a month someone typed or closed, a month the job wrote that was then deleted or
  undone (the marker outlives the rows on purpose), or any month but T.

Take-home is written only when the month has a take-home transaction and the total is not
negative: per person (`net_pay_by_person`) in a household of two or more, and only when every
pay deposit has a person and no person's figure is negative; the household figure (`net_pay`)
in a household of one or none.

Every write goes through month_writes.write_spending, under lock_review_inputs and a
ChangeBatch with source `scheduler` (undoable from Activity like a typed save), in ONE
transaction with the marker. A `scheduler` write is not a reader's save, so month_status reads
the month as partly entered until the reader saves or confirms it (spec §3.1): no review mark,
no close, no MonthReview row is ever written here.

"Nobody but the job has written since" is recorder.py's test, shared: no change_log row for T
from another source, and no import or restore summary row, after the record batch's last row.
The marker's `reader_saved_at` covers a save that changed nothing (and so logged nothing), and
the month's review row is read as well, so neither rule rests on the log alone.

Nothing about a transaction (its description, merchant or amount) is logged or put in a
sentence: the run record holds counts, institution names and month names only (spec §3.5).
"""

import logging
import uuid
from datetime import date
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import MonthReview, Person, SpendingSyncMonth
from app.schemas.spending import AmountEntry, SpendingMonthUpsert
from app.services import clock
from app.services.changelog import ChangeBatch
from app.services.connections.keys import JOB_SOURCE
from app.services.connections.recorder import _release, _result, _written_since
from app.services.connections.runs import read_auto_record_spending
from app.services.connections.spending_proposal import SETTLE_DAY, SpendingProposal
from app.services.connections.spending_store import MonthSpending, load_spending_proposal
from app.services.month_review import lock_review_inputs, month_shift
from app.services.month_writes import write_spending

__all__ = ["RECORD_UNTIL_DAY", "SETTLE_DAY", "record_spending"]

logger = logging.getLogger(__name__)

# The day before an ended month's spending turns overdue (month_status: the next month's
# reminder date + 15 days, the 16th by default). Past it the wizard still fills its boxes.
RECORD_UNTIL_DAY = 15
ZERO = Decimal("0")
LEFT_FOR_THE_UPDATE = "changes from transactions are left for the Monthly update."


def _plural(count: int, one: str, many: str) -> str:
    return f"{count} {one if count == 1 else many}"


def _recorded_label(month: date, categories: int, proposal: SpendingProposal) -> str:
    label = (
        f"Recorded {month:%b %Y} spending automatically — "
        f"{_plural(categories, 'category', 'categories')} from "
        f"{_plural(proposal.transactions, 'transaction', 'transactions')}"
    )
    if proposal.unplaced_count:
        label += f", {proposal.unplaced_count} left to place"
    return label


def _refreshed_label(month: date, categories: int, take_home: bool) -> str:
    parts = []
    if categories:
        parts.append(f"{_plural(categories, 'category', 'categories')} changed")
    if take_home:
        parts.append("take-home changed")
    return f"Updated {month:%b %Y} spending from your transactions — {', '.join(parts)}"


def _take_home(proposal: SpendingProposal, household: int) -> dict | None:
    """The take-home part of the write body, or None when the rule withholds it (§8)."""
    pay = proposal.take_home
    if pay.count == 0 or pay.value < ZERO:
        return None
    if household < 2:
        return {"net_pay": pay.value}
    # A deposit with no person would leave someone's pay out of the breakdown; a person's
    # negative figure is one the books refuse. Either way the reader settles it in the wizard.
    if pay.unassigned_count or not pay.by_person or any(v < ZERO for v in pay.by_person.values()):
        return None
    return {"net_pay_by_person": dict(pay.by_person)}


def _take_home_differs(found: MonthSpending, take_home: dict) -> bool:
    stored = found.stored
    if "net_pay_by_person" in take_home:
        wanted = take_home["net_pay_by_person"]
        return wanted != dict(stored.take_home_by_person) or sum(wanted.values()) != (
            stored.take_home
        )
    return take_home["net_pay"] != stored.take_home


def _body(amounts: dict[int, Decimal], take_home: dict | None) -> SpendingMonthUpsert:
    entries = [AmountEntry(category_id=cid, amount=value) for cid, value in amounts.items()]
    return SpendingMonthUpsert(amounts=entries, **(take_home or {}))


def _batch_id(text: str) -> uuid.UUID | None:
    """The marker keeps its batch as text; one that does not parse proves nothing, so
    _written_since counts it as written."""
    try:
        return uuid.UUID(text)
    except ValueError:
        return None


async def _none(db: AsyncSession, month: date, detail: str) -> dict:
    await _release(db)
    return _result(month, "none", detail)


async def _record(
    db: AsyncSession, month: date, found: MonthSpending, household: int, actor: str | None
) -> dict:
    proposal = found.proposal
    # A zero is "not entered" in these books: it is left out, never written.
    amounts = {line.category_id: line.value for line in proposal.lines if line.value != ZERO}
    batch = ChangeBatch(db, source=JOB_SOURCE, actor=actor)
    batch.month = month
    await write_spending(month, _body(amounts, _take_home(proposal, household)), db, batch)
    db.add(SpendingSyncMonth(month=month, recorded_at=clock.change_stamp(), batch_id=str(batch.id)))
    await db.flush()
    batch.label = _recorded_label(month, len(amounts), proposal)
    batch_id = await batch.commit()
    return _result(month, "recorded", batch.label, batch_id)


async def _refresh(
    db: AsyncSession,
    month: date,
    found: MonthSpending,
    marker: SpendingSyncMonth,
    household: int,
    actor: str | None,
) -> dict:
    stored = found.stored.amounts
    lines = {line.category_id: line.value for line in found.proposal.lines}
    # Every stored row is the job's here (it recorded an empty month and nobody else has
    # written since). A line at zero with no row stays unwritten, as when it was recorded.
    amounts = {cid: value for cid, value in lines.items() if value != ZERO or cid in stored}
    for cid, value in stored.items():
        if cid not in lines and value != ZERO:
            amounts[cid] = ZERO
    if not any(value != ZERO for value in amounts.values()):
        # Every category gone to zero: a month of zeros is what the books refuse to hold
        # unasked, and take-home alone is not a month the job would have recorded.
        return await _none(
            db,
            month,
            f"{month:%b %Y} would be left with no spending from its transactions; it is left "
            "for the Monthly update.",
        )
    changed = sum(1 for cid, value in amounts.items() if stored.get(cid) != value)
    take_home = (
        _take_home(found.proposal, household) if found.stored.take_home is not None else None
    )
    if take_home is not None and not _take_home_differs(found, take_home):
        take_home = None
    if not changed and take_home is None:
        return await _none(db, month, f"Nothing new for {month:%b %Y} from your transactions.")
    batch = ChangeBatch(db, source=JOB_SOURCE, actor=actor)
    batch.month = month
    await write_spending(month, _body(amounts, take_home), db, batch)
    marker.refreshed_at = clock.change_stamp()
    batch.label = _refreshed_label(month, changed, take_home is not None)
    batch_id = await batch.commit()
    return _result(month, "refreshed", batch.label, batch_id)


async def record_spending(db: AsyncSession, *, today: date, actor: str | None) -> dict | None:
    """Record or refresh last month's spending (§8). None when nothing here runs: switched
    off, outside the 5th-15th with no marker for last month, or nothing linked (the proposal
    is inactive). Otherwise what it did, `action` "recorded", "refreshed" or "none" with a
    sentence for the reader. A write the month's checks refuse is reported as "none", never
    raised; anything else propagates to the read's own handler."""
    if not await read_auto_record_spending(db):
        await _release(db)
        return None
    month = month_shift(today.replace(day=1), -1)
    in_window = SETTLE_DAY <= today.day <= RECORD_UNTIL_DAY
    if not in_window and await db.get(SpendingSyncMonth, month) is None:
        await _release(db)
        return None
    verb = "recorded"
    try:
        # Taken first, before anything is read: the proposal and the write see one state of
        # the month, as a typed save's compare-and-save does.
        await lock_review_inputs(db)
        marker = await db.get(SpendingSyncMonth, month, populate_existing=True)
        if marker is None and not in_window:
            await _release(db)
            return None
        found = await load_spending_proposal(db, month, today=today)
        proposal = found.proposal
        if not proposal.active:
            await _release(db)
            return None
        household = await db.scalar(select(func.count()).select_from(Person)) or 0
        review = await db.get(MonthReview, month, populate_existing=True)
        if marker is None:
            if found.stored.amounts or found.stored.take_home is not None:
                return await _none(
                    db, month, f"{month:%b %Y} already has spending; nothing was recorded."
                )
            if review is not None and review.closed_at is not None:
                return await _none(db, month, f"{month:%b %Y} is closed; nothing was recorded.")
            if proposal.waiting:
                # The figures would be short without saying so (§7.2): wait for the login.
                return await _none(
                    db, month, f"{month:%b %Y} is not recorded yet: {' '.join(proposal.waiting)}"
                )
            if not any(line.value != ZERO for line in proposal.lines):
                return await _none(
                    db, month, f"{month:%b %Y} has no spending from transactions to record."
                )
            return await _record(db, month, found, household, actor)
        verb = "updated"
        if not found.stored.amounts:
            return await _none(
                db,
                month,
                f"{month:%b %Y} was recorded automatically and later removed; it is left alone.",
            )
        if review is not None:
            return await _none(db, month, f"{month:%b %Y} has been reviewed; {LEFT_FOR_THE_UPDATE}")
        if marker.reader_saved_at is not None:
            return await _none(
                db,
                month,
                f"{month:%b %Y} was saved by hand since it was recorded; {LEFT_FOR_THE_UPDATE}",
            )
        if await _written_since(db, month, _batch_id(marker.batch_id)):
            return await _none(
                db,
                month,
                f"{month:%b %Y} was changed since it was recorded; {LEFT_FOR_THE_UPDATE}",
            )
        return await _refresh(db, month, found, marker, household, actor)
    except HTTPException as exc:
        # write_spending's refusals can name categories and figures; the run record keeps
        # neither, and neither does the log.
        await db.rollback()
        logger.warning("automatic spending record of %s refused (HTTP %s)", month, exc.status_code)
        return _result(
            month,
            "none",
            f"{month:%b %Y} could not be {verb}: its spending did not pass the month's checks.",
        )
    except BaseException:
        await db.rollback()
        raise
