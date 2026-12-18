"""The automatic month record (2026-12-17 account connections spec §9).

Run at the end of each sync while `connections_auto_record` is on, for the product day's month
M only, and never after its 10th (READING_WINDOW_DAYS): past that no reading can still count
for M, so there is nothing left to record or fill.

- **Record** when M has no balances snapshot, the job has no marker for M, and the proposal
  has at least one synced or estimated value: every proposal row with a value is written.
- **Fill late readings** when the job recorded M, M still has its snapshot, and nobody but the
  job has written to M since: rows still at last month's value (or empty) whose proposal is
  now synced or estimated with a different value are written.
- **Never** a month someone else wrote, a month the job wrote that was then deleted or undone
  (the marker outlives the snapshot on purpose), or any other month.

Every write goes through month_writes.write_balances, so the derived parents are derived and
every rule of a typed save holds, under lock_review_inputs and a ChangeBatch with source
`scheduler` (undoable from Activity like a typed save), in ONE transaction with the marker. It
creates or fills balances only: no review mark, no close, no MonthReview row (spec §3.1).

"Nobody but the job has written since" is read from change_log: no row for M from another
source, and no import or restore summary row (which carry no month), logged after the record
batch's last row. Log ids, not timestamps: they are strictly ordered, and a later row has a
higher id even when two stamps tie.

The month's review row is read as well, so the rule that a confirmed month is never written
(spec §3) does not rest on the log alone: a closed month is never recorded, and a month with
any review row is never filled. The job writes no review row itself, so one that exists is the
reader's.

Nor does it rest on the log for a save that changes nothing, which logs nothing: the marker's
`reader_saved_at` is set by month_writes on the first balances save that is not the job's
own, and a month that carries it is never filled.
"""

import logging
from datetime import UTC, date, datetime

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import ChangeLog, MonthReview, NetWorthSnapshot, SyncMonth
from app.schemas.net_worth import BalanceEntry, MonthUpsert
from app.services.changelog import ChangeBatch
from app.services.connections.keys import JOB_SOURCE
from app.services.connections.proposal import READING_WINDOW_DAYS, ProposalRow
from app.services.connections.runs import read_auto_record
from app.services.connections.store import load_month_proposal
from app.services.month_review import lock_review_inputs
from app.services.month_writes import write_balances

logger = logging.getLogger(__name__)

SOURCE = JOB_SOURCE
READ = ("synced", "estimated")
# The label's words for each source, in the label's order.
SOURCE_WORDS = (
    ("synced", "synced"),
    ("estimated", "estimated"),
    ("rule", "by rule"),
    ("carried", "carried"),
)


def _result(month: date, action: str, detail: str, batch_id=None) -> dict:
    """The run record's `month` part (§7 step 9)."""
    return {
        "month": month.isoformat(),
        "action": action,
        "detail": detail,
        "batch_id": None if batch_id is None else str(batch_id),
    }


def _recorded_label(month: date, written: list[ProposalRow]) -> str:
    counts = {source: 0 for source, _ in SOURCE_WORDS}
    for row in written:
        counts[row.source] += 1
    parts = [f"{counts[source]} {words}" for source, words in SOURCE_WORDS if counts[source]]
    return f"Recorded {month:%b %Y} balances automatically — {', '.join(parts)}"


def _filled_label(month: date, count: int) -> str:
    noun = "balance" if count == 1 else "balances"
    return f"Filled {count} late {noun} for {month:%b %Y} from linked accounts"


def _body(rows: list[ProposalRow], recorded_on: date | None) -> MonthUpsert:
    balances = [BalanceEntry(account_id=row.account_id, balance=row.value) for row in rows]
    if recorded_on is None:
        return MonthUpsert(balances=balances)
    return MonthUpsert(balances=balances, recorded_on=recorded_on)


def _latest_reading(rows: list[ProposalRow]) -> date | None:
    return max((row.reading_date for row in rows if row.reading_date is not None), default=None)


async def _release(db: AsyncSession) -> None:
    """End a transaction that wrote nothing, releasing the review-input locks. A commit, not a
    rollback: with nothing pending they do the same, and a rollback would expire every object
    the caller's session holds."""
    await db.commit()


async def _written_since(db: AsyncSession, month: date, batch_id) -> bool:
    """Whether anyone but the job has written to `month` since the job recorded it. A record
    batch whose rows cannot be found proves nothing, so it counts as written."""
    if batch_id is None:
        return True
    watermark = await db.scalar(
        select(func.max(ChangeLog.id)).where(ChangeLog.batch_id == batch_id)
    )
    if watermark is None:
        return True
    later = await db.scalar(
        select(ChangeLog.id)
        .where(
            ChangeLog.id > watermark,
            ChangeLog.source != SOURCE,
            or_(ChangeLog.month == month, ChangeLog.op == "batch"),
        )
        .limit(1)
    )
    return later is not None


async def _record(db: AsyncSession, month: date, actor: str | None) -> dict:
    proposal = await load_month_proposal(db, month)
    written = [row for row in proposal.rows if row.value is not None]
    if not any(row.source in READ for row in written):
        await _release(db)
        return _result(month, "none", f"No linked account has a reading for {month:%b %Y} yet.")
    batch = ChangeBatch(db, source=SOURCE, actor=actor)
    batch.month = month
    await write_balances(month, _body(written, _latest_reading(written)), db, batch)
    db.add(SyncMonth(month=month, recorded_at=datetime.now(UTC), batch_id=batch.id))
    await db.flush()
    batch.label = _recorded_label(month, written)
    batch_id = await batch.commit()
    return _result(month, "recorded", batch.label, batch_id)


async def _fill(
    db: AsyncSession, month: date, marker: SyncMonth, snapshot: NetWorthSnapshot, actor: str | None
) -> dict:
    if await _written_since(db, month, marker.batch_id):
        await _release(db)
        return _result(
            month,
            "none",
            f"{month:%b %Y} was changed since it was recorded; late readings are left for the "
            "Monthly update.",
        )
    proposal = await load_month_proposal(db, month)
    stored = proposal.stored or {}
    prior = proposal.prior or {}

    def untouched(row: ProposalRow) -> bool:
        # Still what the first record carried: nothing stored, or last month's value.
        return row.account_id not in stored or stored[row.account_id] == prior.get(row.account_id)

    read = [row for row in proposal.rows if row.source in READ and row.value is not None]
    # A split's rows are one reading divided: filled together or not at all. One row of it
    # that no longer holds last month's value (it was read on the day of the record, or a
    # rule moved it) keeps the others from being written, since they would then add up to
    # something that was never read.
    held = {row.group for row in read if row.group is not None and not untouched(row)}
    late = [
        row
        for row in read
        if untouched(row) and row.group not in held and stored.get(row.account_id) != row.value
    ]
    if not late:
        await _release(db)
        return _result(month, "none", f"Nothing new to fill for {month:%b %Y}.")
    # The month's as-of moves to the latest reading it now holds, logged so Undo restores it.
    latest = _latest_reading(late)
    recorded_on = (
        latest
        if latest is not None and (snapshot.recorded_on is None or latest > snapshot.recorded_on)
        else None
    )
    batch = ChangeBatch(db, source=SOURCE, actor=actor)
    batch.month = month
    await write_balances(month, _body(late, recorded_on), db, batch, record_metadata=True)
    marker.filled_at = datetime.now(UTC)
    batch.label = _filled_label(month, len(late))
    batch_id = await batch.commit()
    return _result(month, "filled", batch.label, batch_id)


async def record_month(db: AsyncSession, *, today: date, actor: str | None) -> dict | None:
    """Record or fill `today`'s month (§9). None when nothing here runs (switched off, or past
    the 10th); otherwise what it did, `action` "recorded", "filled" or "none" with a sentence
    for the reader. A write the month's checks refuse is reported as "none", never raised."""
    if today.day > READING_WINDOW_DAYS or not await read_auto_record(db):
        await _release(db)
        return None
    month = today.replace(day=1)
    try:
        # Taken first, before anything is read: the proposal and the write see one state of
        # the month, as a typed save's compare-and-save does.
        await lock_review_inputs(db)
        snapshot = (
            await db.execute(select(NetWorthSnapshot).where(NetWorthSnapshot.month == month))
        ).scalar_one_or_none()
        marker = await db.get(SyncMonth, month, populate_existing=True)
        if marker is None and snapshot is not None:
            await _release(db)
            return _result(
                month, "none", f"{month:%b %Y} already has balances; nothing was recorded."
            )
        if marker is not None and snapshot is None:
            await _release(db)
            return _result(
                month,
                "none",
                f"{month:%b %Y} was recorded automatically and later removed; it is left alone.",
            )
        review = await db.get(MonthReview, month, populate_existing=True)
        if marker is None:
            if review is not None and review.closed_at is not None:
                await _release(db)
                return _result(month, "none", f"{month:%b %Y} is closed; nothing was recorded.")
            return await _record(db, month, actor)
        assert snapshot is not None
        if review is not None:
            await _release(db)
            return _result(
                month,
                "none",
                f"{month:%b %Y} has been reviewed; late readings are left for the Monthly update.",
            )
        if marker.reader_saved_at is not None:
            await _release(db)
            return _result(
                month,
                "none",
                f"{month:%b %Y} was saved by hand since it was recorded; late readings are "
                "left for the Monthly update.",
            )
        return await _fill(db, month, marker, snapshot, actor)
    except HTTPException as exc:
        # write_balances' refusals name accounts and figures; the run record keeps neither.
        await db.rollback()
        logger.warning("automatic record of %s refused (HTTP %s)", month, exc.status_code)
        return _result(
            month,
            "none",
            f"{month:%b %Y} could not be recorded: its balances did not pass the month's checks.",
        )
    except BaseException:
        await db.rollback()
        raise
