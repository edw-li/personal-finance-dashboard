"""The automatic spending record (2026-12-17 spending from transactions spec §8, §14
"recorder").

From the 5th through the 15th of the product day's month, the job records the month that just
ended (T) from its transactions when T has no spending and no take-home at all, in one
transaction with its marker; later it refreshes only what it wrote, only while nobody else has
touched T. It never writes any other month, never a month someone typed or closed, never a
month it wrote that was then removed or undone, and never marks anything entered, reviewed or
closed. Invented names and figures only."""

import uuid
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

from app.models import (
    ChangeLog,
    MonthlyCashflow,
    MonthlySpending,
    MonthReview,
    SpendingSyncMonth,
)
from app.services import clock
from app.services.connections import spending_recorder
from app.services.connections.runs import write_auto_record_spending
from app.services.connections.spending_recorder import (
    RECORD_UNTIL_DAY,
    SETTLE_DAY,
    record_spending,
)
from app.services.connections.spending_store import load_spending_proposal
from app.services.coverage import load_coverage
from app.services.snapshot import build_snapshot_zip
from tests.connections_factories import D, configure_plaid, external, login
from tests.ordering_helpers import first_position, recorded_sql
from tests.spending_feed_factories import bank_txn, category, feed, map_row, person
from tests.workbook_builder import build_workbook

OCT = date(2026, 10, 1)
NOV = date(2026, 11, 1)
DEC = date(2026, 12, 1)
DEC_5 = date(2026, 12, 5)
# 06:00 on Dec 5 in Los Angeles: the daily read's hour, the feed read that morning.
READ = datetime(2026, 12, 5, 14, 0, tzinfo=UTC)
SPENDING = "/api/v1/spending"
MR = "/api/v1/month-review"
PT = ZoneInfo(clock.PRODUCT_TIMEZONE)


@pytest.fixture(autouse=True)
def _production(monkeypatch):
    # The seeded logins are Plaid production ones; on the dev default (sandbox) none is read.
    configure_plaid(monkeypatch)


def on(monkeypatch, day: date) -> None:
    monkeypatch.setattr(clock, "product_today", lambda: day)


async def run(monkeypatch, db, day: date) -> dict | None:
    on(monkeypatch, day)
    return await record_spending(db, today=day, actor=None)


async def amounts(db, month: date) -> dict[int, D]:
    rows = await db.execute(
        select(MonthlySpending.category_id, MonthlySpending.amount)
        .where(MonthlySpending.month == month)
        .execution_options(populate_existing=True)
    )
    return dict(rows.tuples().all())


async def cashflow(db, month: date) -> MonthlyCashflow | None:
    return await db.get(MonthlyCashflow, month, populate_existing=True)


async def marker(db, month: date = NOV) -> SpendingSyncMonth | None:
    return await db.get(SpendingSyncMonth, month, populate_existing=True)


async def log_count(db) -> int:
    return await db.scalar(select(func.count()).select_from(ChangeLog))


async def checking_of(db, bank, external_id: str):
    row = await external(db, bank, external_id)
    row.subtype = "checking"
    await db.flush()
    return row


class Books:
    """The household of most tests: Groceries, Dining and Travel; Alex's Example Bank login
    with a checking account and a card, read on the morning of Dec 5; November holds two
    grocery purchases, a dinner Alex placed, a pay deposit and one purchase nobody has placed."""

    async def build(self, db, *, people: int = 1):
        self.groceries = await category(db, "Groceries")
        self.dining = await category(db, "Dining")
        self.travel = await category(db, "Travel")
        self.alex = await person(db, "Alex")
        self.sam = await person(db, "Sam") if people > 1 else None
        self.bank = await login(db, "item-1", person_id=self.alex.id)
        self.checking = await checking_of(db, self.bank, "a-1")
        self.card = await external(db, self.bank, "c-1", kind="credit", name="Example Card")
        self.feed = await feed(db, self.bank, read_at=READ)
        await map_row(
            db, "FOOD_AND_DRINK_GROCERIES", target="category", category_id=self.groceries.id
        )
        await map_row(db, "INCOME_SALARY", target="take_home")
        self.market = await bank_txn(db, self.card, spent_on=date(2026, 11, 2), amount="60.00")
        self.market_2 = await bank_txn(db, self.card, spent_on=date(2026, 11, 30), amount="40.00")
        self.dinner = await bank_txn(
            db,
            self.card,
            spent_on=date(2026, 11, 21),
            amount="25.50",
            merchant="Example Cafe",
            pfc_detailed="FOOD_AND_DRINK_RESTAURANT",
            decision="category",
            decision_category_id=self.dining.id,
        )
        self.pay = await self.deposit(db, self.checking, "-2500.00", date(2026, 11, 14))
        self.unknown = await bank_txn(
            db,
            self.card,
            spent_on=date(2026, 11, 22),
            amount="99.00",
            merchant="Example Shop",
            pfc_primary="OTHER",
            pfc_detailed="OTHER_OTHER",
        )
        await db.commit()
        return self

    async def deposit(self, db, account_row, amount: str, day: date, **kwargs):
        return await bank_txn(
            db,
            account_row,
            spent_on=day,
            amount=amount,
            description="EXAMPLE CORP PAYROLL",
            merchant="Example Corp Payroll",
            pfc_primary="INCOME",
            pfc_detailed="INCOME_SALARY",
            **kwargs,
        )


async def books(db, **kwargs) -> Books:
    return await Books().build(db, **kwargs)


async def place(db, row, decision: str | None, category_id: int | None = None, person_id=None):
    """The reader's choice for one transaction, as the transactions dialog makes it."""
    row.decision = decision
    row.decision_category_id = category_id
    row.decision_person_id = person_id
    row.decided_at = None if decision is None else datetime.now(UTC)
    await db.commit()


# --- recording -----------------------------------------------------------------------------


async def test_the_constants():
    assert (SETTLE_DAY, RECORD_UNTIL_DAY) == (5, 15)


async def test_last_month_is_recorded_on_the_fifth(db, monkeypatch):
    b = await books(db)

    result = await run(monkeypatch, db, DEC_5)

    assert result["month"] == "2026-11-01"
    assert result["action"] == "recorded"
    assert result["detail"] == (
        "Recorded Nov 2026 spending automatically — 2 categories from 5 transactions, "
        "1 left to place"
    )
    assert await amounts(db, NOV) == {b.groceries.id: D("100.00"), b.dining.id: D("25.50")}
    flow = await cashflow(db, NOV)
    # A household of one: the household figure.
    assert (flow.net_pay, flow.net_pay_by_person) == (D("2500.00"), None)
    sync_row = await marker(db)
    assert sync_row is not None and sync_row.batch_id == result["batch_id"]
    assert sync_row.refreshed_at is None and sync_row.reader_saved_at is None
    logged = (
        (
            await db.execute(
                select(ChangeLog).where(ChangeLog.batch_id == uuid.UUID(result["batch_id"]))
            )
        )
        .scalars()
        .all()
    )
    assert logged and {row.source for row in logged} == {"scheduler"}
    assert {row.month for row in logged} == {NOV}
    assert {row.label for row in logged} == {result["detail"]}
    assert {row.table_name for row in logged} == {"monthly_spending", "monthly_cashflow"}
    # Nothing is reviewed, confirmed or closed.
    assert await db.get(MonthReview, NOV) is None


async def test_not_on_the_fourth(db, monkeypatch):
    await books(db)
    assert await run(monkeypatch, db, date(2026, 12, 4)) is None
    assert await amounts(db, NOV) == {} and await marker(db) is None


async def test_on_the_fifteenth_and_not_on_the_sixteenth(db, monkeypatch):
    await books(db)
    assert await run(monkeypatch, db, date(2026, 12, 16)) is None
    assert await marker(db) is None
    assert (await run(monkeypatch, db, date(2026, 12, 15)))["action"] == "recorded"


async def test_the_first_of_the_month_says_nothing(db, monkeypatch):
    await books(db)
    assert await run(monkeypatch, db, DEC) is None


async def test_nothing_when_switched_off(db, monkeypatch):
    await books(db)
    await write_auto_record_spending(db, False)
    await db.commit()
    assert await run(monkeypatch, db, DEC_5) is None
    assert await amounts(db, NOV) == {} and await marker(db) is None


async def test_nothing_while_inactive(db, monkeypatch):
    b = await books(db)
    b.feed.status = "waiting"
    await db.commit()
    assert await run(monkeypatch, db, DEC_5) is None
    assert await amounts(db, NOV) == {}


async def test_only_the_month_just_ended_is_written(db, monkeypatch):
    b = await books(db)
    await bank_txn(db, b.card, spent_on=date(2026, 10, 20), amount="11.00")
    await bank_txn(db, b.card, spent_on=date(2026, 12, 2), amount="12.00")
    await db.commit()
    assert (await run(monkeypatch, db, DEC_5))["month"] == "2026-11-01"
    assert await amounts(db, OCT) == {} and await amounts(db, DEC) == {}
    assert await cashflow(db, OCT) is None and await cashflow(db, DEC) is None
    assert await marker(db, OCT) is None and await marker(db, DEC) is None


async def test_a_month_before_last_is_never_refreshed(db, monkeypatch):
    b = await books(db)
    october = await bank_txn(db, b.card, spent_on=date(2026, 10, 20), amount="11.00")
    db.add(MonthlySpending(month=OCT, category_id=b.groceries.id, amount=D("11.00")))
    db.add(SpendingSyncMonth(month=OCT, batch_id=str(uuid.uuid4())))
    await db.commit()
    await place(db, october, "category", b.dining.id)
    await run(monkeypatch, db, DEC_5)
    await run(monkeypatch, db, date(2026, 12, 6))
    assert await amounts(db, OCT) == {b.groceries.id: D("11.00")}
    assert (await marker(db, OCT)).refreshed_at is None


async def test_january_records_december_of_the_year_before(db, monkeypatch):
    groceries = await category(db, "Groceries")
    await person(db, "Alex")
    bank = await login(db, "item-1")
    card = await external(db, bank, "c-1", kind="credit")
    await feed(db, bank, read_at=datetime(2027, 1, 5, 14, tzinfo=UTC))
    await map_row(db, "FOOD_AND_DRINK_GROCERIES", target="category", category_id=groceries.id)
    await bank_txn(db, card, spent_on=date(2026, 12, 31), amount="30.00")
    await bank_txn(db, card, spent_on=date(2027, 1, 2), amount="99.00")
    await db.commit()
    result = await run(monkeypatch, db, date(2027, 1, 5))
    assert result["month"] == "2026-12-01"
    assert result["detail"] == (
        "Recorded Dec 2026 spending automatically — 1 category from 1 transaction"
    )
    assert await amounts(db, DEC) == {groceries.id: D("30.00")}
    assert await amounts(db, date(2027, 1, 1)) == {}


async def test_on_the_fifth_at_the_jobs_hour(db, monkeypatch):
    """The read runs at 06:00 in Los Angeles; the product day, not UTC's, decides."""
    await books(db)
    evening = datetime(2026, 12, 4, 18, 0, tzinfo=PT)  # already the 5th in UTC
    monkeypatch.setattr(clock, "product_now", lambda: evening)
    assert await record_spending(db, today=clock.product_today(), actor=None) is None
    morning = datetime(2026, 12, 5, 6, 0, tzinfo=PT)
    monkeypatch.setattr(clock, "product_now", lambda: morning)
    result = await record_spending(db, today=clock.product_today(), actor=None)
    assert result["action"] == "recorded"


async def test_with_the_dev_override_of_the_product_day(db, monkeypatch):
    await books(db)
    monkeypatch.setenv("ENVIRONMENT", "dev")
    monkeypatch.setenv(clock.PRODUCT_TODAY_ENV, "2026-12-05")
    result = await record_spending(db, today=clock.product_today(), actor=None)
    assert result["action"] == "recorded"
    recorded_at = (await marker(db)).recorded_at
    assert recorded_at.astimezone(PT).date() == DEC_5


async def test_not_with_any_spending_row(db, monkeypatch):
    b = await books(db)
    db.add(MonthlySpending(month=NOV, category_id=b.travel.id, amount=D("300.00")))
    await db.commit()
    result = await run(monkeypatch, db, DEC_5)
    assert result["action"] == "none"
    assert result["detail"] == "Nov 2026 already has spending; nothing was recorded."
    assert result["batch_id"] is None
    assert await amounts(db, NOV) == {b.travel.id: D("300.00")}
    assert await cashflow(db, NOV) is None and await marker(db) is None


async def test_not_with_a_zero_spending_row(db, monkeypatch):
    b = await books(db)
    db.add(MonthlySpending(month=NOV, category_id=b.travel.id, amount=D("0.00")))
    await db.commit()
    assert (await run(monkeypatch, db, DEC_5))["action"] == "none"
    assert await amounts(db, NOV) == {b.travel.id: D("0.00")}


async def test_not_with_take_home_only(db, monkeypatch):
    await books(db)
    db.add(MonthlyCashflow(month=NOV, net_pay=D("1234.00")))
    await db.commit()
    result = await run(monkeypatch, db, DEC_5)
    assert result["detail"] == "Nov 2026 already has spending; nothing was recorded."
    assert await amounts(db, NOV) == {}
    assert (await cashflow(db, NOV)).net_pay == D("1234.00")


async def test_not_when_closed(db, monkeypatch):
    await books(db)
    db.add(MonthReview(month=NOV, closed_at=datetime.now(UTC), closed_by="reader"))
    await db.commit()
    result = await run(monkeypatch, db, DEC_5)
    assert result["action"] == "none"
    assert result["detail"] == "Nov 2026 is closed; nothing was recorded."
    assert await amounts(db, NOV) == {} and await marker(db) is None


async def test_a_review_row_that_is_not_a_close_does_not_stop_the_first_record(db, monkeypatch):
    # Balances confirmed for November, spending not yet entered: nothing to overwrite.
    await books(db)
    db.add(MonthReview(month=NOV, balances_reviewed=True))
    await db.commit()
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"


async def test_not_with_a_waiting_sentence(db, monkeypatch):
    b = await books(db)
    other = await login(db, "item-2", institution="Example Credit Union")
    await checking_of(db, other, "a-2")
    # Read on the 4th, not since: from the 5th it might still hold November's last days.
    await feed(db, other, read_at=datetime(2026, 12, 4, 14, tzinfo=UTC))
    await db.commit()
    result = await run(monkeypatch, db, DEC_5)
    assert result["action"] == "none"
    assert result["detail"] == (
        "Nov 2026 is not recorded yet: Example Credit Union's transactions were last read "
        "1 day ago."
    )
    assert await amounts(db, NOV) == {} and await marker(db) is None
    # Read the next morning: recorded then.
    (await db.get(type(b.feed), other.id)).read_at = datetime(2026, 12, 6, 14, tzinfo=UTC)
    await db.commit()
    assert (await run(monkeypatch, db, date(2026, 12, 6)))["action"] == "recorded"


async def test_not_with_nothing_but_zeros(db, monkeypatch):
    b = await books(db)
    for row in (b.market, b.market_2, b.dinner, b.unknown):
        await db.delete(row)
    await bank_txn(db, b.card, spent_on=date(2026, 11, 3), amount="60.00")
    await bank_txn(db, b.card, spent_on=date(2026, 11, 9), amount="-60.00")  # returned
    await db.commit()
    result = await run(monkeypatch, db, DEC_5)
    assert result["action"] == "none"
    assert result["detail"] == "Nov 2026 has no spending from transactions to record."
    # Take-home alone is not recorded either: there is no non-zero line.
    assert await amounts(db, NOV) == {} and await cashflow(db, NOV) is None
    assert await marker(db) is None


async def test_a_zero_line_is_left_out(db, monkeypatch):
    b = await books(db)
    await bank_txn(
        db,
        b.card,
        spent_on=date(2026, 11, 25),
        amount="-25.50",
        merchant="Example Cafe",
        decision="category",
        decision_category_id=b.dining.id,
    )
    await db.commit()
    result = await run(monkeypatch, db, DEC_5)
    assert result["detail"].startswith("Recorded Nov 2026 spending automatically — 1 category ")
    assert await amounts(db, NOV) == {b.groceries.id: D("100.00")}


async def test_a_month_of_only_refunds_records_its_negative_line(db, monkeypatch):
    b = await books(db)
    for row in (b.market, b.market_2, b.dinner, b.unknown, b.pay):
        await db.delete(row)
    await bank_txn(db, b.card, spent_on=date(2026, 11, 9), amount="-30.00")
    await db.commit()
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert await amounts(db, NOV) == {b.groceries.id: D("-30.00")}
    assert await cashflow(db, NOV) is None


async def test_the_label_in_the_singular(db, monkeypatch):
    # (Without anything left to place, the last clause goes: the January test.)
    b = await books(db)
    for row in (b.market_2, b.dinner, b.pay):
        await db.delete(row)
    await db.commit()
    result = await run(monkeypatch, db, DEC_5)
    assert result["detail"] == (
        "Recorded Nov 2026 spending automatically — 1 category from 2 transactions, 1 left to place"
    )


async def test_take_home_per_person_in_a_household_of_two(db, monkeypatch):
    b = await books(db, people=2)
    sams = await login(db, "item-2", institution="Example Credit Union", person_id=b.sam.id)
    sams_checking = await checking_of(db, sams, "a-2")
    await feed(db, sams, read_at=READ)
    await b.deposit(db, sams_checking, "-1800.00", date(2026, 11, 28))
    await db.commit()
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    flow = await cashflow(db, NOV)
    assert flow.net_pay == D("4300.00")
    assert flow.net_pay_by_person == {str(b.alex.id): "2500.00", str(b.sam.id): "1800.00"}


async def test_take_home_withheld_when_a_deposit_has_no_person(db, monkeypatch):
    b = await books(db, people=2)
    joint = await login(db, "item-2", institution="Example Credit Union")
    joint_checking = await checking_of(db, joint, "a-2")
    await feed(db, joint, read_at=READ)
    await b.deposit(db, joint_checking, "-1800.00", date(2026, 11, 28))
    await db.commit()
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert await cashflow(db, NOV) is None
    assert await amounts(db, NOV) == {b.groceries.id: D("100.00"), b.dining.id: D("25.50")}


async def test_take_home_withheld_when_negative(db, monkeypatch):
    b = await books(db)
    await place(db, b.pay, None)
    b.pay.amount = D("2500.00")  # a deposit reversed: money out
    await place(db, b.pay, "take_home")
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert await cashflow(db, NOV) is None


async def test_take_home_withheld_when_one_persons_figure_is_negative(db, monkeypatch):
    b = await books(db, people=2)
    # Sam's pay was reversed and re-paid next month; Alex's covers it in the total.
    await bank_txn(
        db,
        b.checking,
        spent_on=date(2026, 11, 20),
        amount="100.00",
        decision="take_home",
        decision_person_id=b.sam.id,
    )
    await db.commit()
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert await cashflow(db, NOV) is None


async def test_take_home_as_a_household_figure_with_nobody_in_the_household(db, monkeypatch):
    groceries = await category(db, "Groceries")
    bank = await login(db, "item-1")
    checking = await checking_of(db, bank, "a-1")
    await feed(db, bank, read_at=READ)
    await bank_txn(
        db,
        checking,
        spent_on=date(2026, 11, 3),
        amount="10.00",
        decision="category",
        decision_category_id=groceries.id,
    )
    await bank_txn(
        db, checking, spent_on=date(2026, 11, 14), amount="-900.00", decision="take_home"
    )
    await db.commit()
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    flow = await cashflow(db, NOV)
    assert (flow.net_pay, flow.net_pay_by_person) == (D("900.00"), None)


async def test_no_take_home_transaction_writes_no_take_home(db, monkeypatch):
    b = await books(db)
    await db.delete(b.pay)
    await db.commit()
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert await cashflow(db, NOV) is None


async def test_the_record_and_its_marker_commit_together_or_not_at_all(db, monkeypatch):
    await books(db)

    def broken(*args, **kwargs):
        raise RuntimeError("label failed")

    monkeypatch.setattr(spending_recorder, "_recorded_label", broken)
    with pytest.raises(RuntimeError):
        await run(monkeypatch, db, DEC_5)
    await db.rollback()
    assert await amounts(db, NOV) == {} and await cashflow(db, NOV) is None
    assert await marker(db) is None


async def test_a_refusal_is_reported_and_not_raised(db, monkeypatch, caplog):
    await books(db)

    async def refuse(*args, **kwargs):
        raise HTTPException(status_code=422, detail="Example Market 60.00 refused")

    monkeypatch.setattr(spending_recorder, "write_spending", refuse)
    result = await run(monkeypatch, db, DEC_5)
    assert result == {
        "month": "2026-11-01",
        "action": "none",
        "detail": "Nov 2026 could not be recorded: its spending did not pass the month's checks.",
        "batch_id": None,
    }
    assert await amounts(db, NOV) == {} and await marker(db) is None
    # Nothing about a transaction, and not the refusal's own words, in the log.
    assert "Example" not in caplog.text and "60.00" not in caplog.text


async def test_the_month_reads_as_partly_entered_afterwards(db, monkeypatch):
    await books(db)
    await run(monkeypatch, db, DEC_5)
    status = (await load_coverage(db)).status
    assert status.spending_state(NOV) == "partial"


async def test_a_second_run_the_same_day_does_nothing(db, monkeypatch):
    await books(db)
    await run(monkeypatch, db, DEC_5)
    before = await log_count(db)
    result = await run(monkeypatch, db, DEC_5)
    assert result == {
        "month": "2026-11-01",
        "action": "none",
        "detail": "Nothing new for Nov 2026 from your transactions.",
        "batch_id": None,
    }
    assert await log_count(db) == before
    assert (await marker(db)).refreshed_at is None


# --- refreshing ----------------------------------------------------------------------------


async def test_a_placement_that_changes_a_line_is_followed(db, monkeypatch):
    b = await books(db)
    recorded = await run(monkeypatch, db, DEC_5)
    await place(db, b.market_2, "category", b.dining.id)

    result = await run(monkeypatch, db, date(2026, 12, 6))

    assert result["action"] == "refreshed"
    assert result["detail"] == (
        "Updated Nov 2026 spending from your transactions — 2 categories changed"
    )
    assert result["batch_id"] not in (None, recorded["batch_id"])
    assert await amounts(db, NOV) == {b.groceries.id: D("60.00"), b.dining.id: D("65.50")}
    sync_row = await marker(db)
    assert sync_row.refreshed_at is not None
    assert sync_row.batch_id == recorded["batch_id"]  # the record's batch stays the mark
    logged = (
        (
            await db.execute(
                select(ChangeLog).where(ChangeLog.batch_id == uuid.UUID(result["batch_id"]))
            )
        )
        .scalars()
        .all()
    )
    assert {row.source for row in logged} == {"scheduler"}
    assert {row.month for row in logged} == {NOV}


async def test_a_new_line_is_inserted(db, monkeypatch):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    await place(db, b.unknown, "category", b.travel.id)
    result = await run(monkeypatch, db, date(2026, 12, 6))
    assert result["detail"] == (
        "Updated Nov 2026 spending from your transactions — 1 category changed"
    )
    assert await amounts(db, NOV) == {
        b.groceries.id: D("100.00"),
        b.dining.id: D("25.50"),
        b.travel.id: D("99.00"),
    }


async def test_a_line_with_no_transactions_any_more_is_set_to_zero(db, monkeypatch):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    await place(db, b.dinner, "not_counted")
    assert (await run(monkeypatch, db, date(2026, 12, 6)))["action"] == "refreshed"
    assert await amounts(db, NOV) == {b.groceries.id: D("100.00"), b.dining.id: D("0.00")}
    # Emptied once, it is not emptied again.
    assert (await run(monkeypatch, db, date(2026, 12, 7)))["action"] == "none"


async def test_a_refresh_that_would_leave_nothing_writes_nothing(db, monkeypatch):
    b = await books(db)
    await db.delete(b.pay)
    await db.commit()
    await run(monkeypatch, db, DEC_5)
    for row in (b.market, b.market_2, b.dinner):
        await place(db, row, "not_counted")
    result = await run(monkeypatch, db, date(2026, 12, 6))
    assert result["action"] == "none"
    assert result["detail"] == (
        "Nov 2026 would be left with no spending from its transactions; it is left for the "
        "Monthly update."
    )
    assert await amounts(db, NOV) == {b.groceries.id: D("100.00"), b.dining.id: D("25.50")}


async def test_take_home_the_job_wrote_is_followed(db, monkeypatch):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    await b.deposit(db, b.checking, "-100.00", date(2026, 11, 29))
    await db.commit()
    result = await run(monkeypatch, db, date(2026, 12, 6))
    assert result["action"] == "refreshed"
    assert result["detail"] == (
        "Updated Nov 2026 spending from your transactions — take-home changed"
    )
    assert (await cashflow(db, NOV)).net_pay == D("2600.00")


async def test_take_home_the_job_did_not_write_is_left_alone(db, monkeypatch):
    b = await books(db, people=2)
    joint = await login(db, "item-2", institution="Example Credit Union")
    joint_checking = await checking_of(db, joint, "a-2")
    await feed(db, joint, read_at=READ)
    deposit = await b.deposit(db, joint_checking, "-1800.00", date(2026, 11, 28))
    await db.commit()
    await run(monkeypatch, db, DEC_5)
    assert await cashflow(db, NOV) is None
    # Every deposit now has a person, but the job never wrote November's take-home.
    await place(db, deposit, "take_home", person_id=b.sam.id)
    assert (await run(monkeypatch, db, date(2026, 12, 6)))["action"] == "none"
    assert await cashflow(db, NOV) is None


async def test_refreshing_has_no_last_day(db, monkeypatch):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    await place(db, b.unknown, "category", b.travel.id)
    assert (await run(monkeypatch, db, date(2026, 12, 31)))["action"] == "refreshed"


async def test_no_refresh_after_a_readers_save(db, monkeypatch, auth_client):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    response = await auth_client.put(
        f"{SPENDING}/months/{NOV}",
        json={"amounts": [{"category_id": b.groceries.id, "amount": "110.00"}]},
    )
    assert response.status_code == 200, response.text
    await place(db, b.unknown, "category", b.travel.id)
    result = await run(monkeypatch, db, date(2026, 12, 6))
    assert result["action"] == "none"
    assert result["detail"] == (
        "Nov 2026 was saved by hand since it was recorded; changes from transactions are left "
        "for the Monthly update."
    )
    assert await amounts(db, NOV) == {b.groceries.id: D("110.00"), b.dining.id: D("25.50")}


async def test_no_refresh_after_a_save_that_changed_nothing(db, monkeypatch, auth_client):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    before = await log_count(db)
    response = await auth_client.put(
        f"{SPENDING}/months/{NOV}",
        json={"amounts": [{"category_id": b.groceries.id, "amount": "100.00"}]},
    )
    assert response.status_code == 200, response.text
    assert await log_count(db) == before  # nothing in the log to tell it by...
    assert (await marker(db)).reader_saved_at is not None  # ...so the marker carries it
    await place(db, b.unknown, "category", b.travel.id)
    assert (await run(monkeypatch, db, date(2026, 12, 6)))["action"] == "none"
    assert b.travel.id not in await amounts(db, NOV)


async def test_no_refresh_after_a_confirm(db, monkeypatch, auth_client):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    current = (await auth_client.get(f"{MR}/months/{NOV}")).json()
    response = await auth_client.put(
        f"{MR}/months/{NOV}",
        json={"expected_revision": current["input_revision"], "reviewed": {"spending": True}},
    )
    assert response.status_code == 200, response.text
    await place(db, b.unknown, "category", b.travel.id)
    result = await run(monkeypatch, db, date(2026, 12, 6))
    assert result["action"] == "none"
    assert result["detail"] == (
        "Nov 2026 has been reviewed; changes from transactions are left for the Monthly update."
    )
    assert b.travel.id not in await amounts(db, NOV)


@pytest.mark.parametrize(
    "mark", ["spending_reviewed", "take_home_reviewed", "zero_spending_confirmed"]
)
async def test_no_refresh_once_a_spending_mark_is_set_even_with_no_trace_in_the_log(
    db, monkeypatch, mark
):
    """The log is not the only guard: a review row that speaks for the month's spending is
    the reader's word, however it got there."""
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    db.add(MonthReview(month=NOV, **{mark: True}))
    await db.commit()
    await place(db, b.unknown, "category", b.travel.id)
    result = await run(monkeypatch, db, date(2026, 12, 6))
    assert result["detail"] == (
        "Nov 2026 has been reviewed; changes from transactions are left for the Monthly update."
    )
    assert b.travel.id not in await amounts(db, NOV)
    assert (await load_spending_proposal(db, NOV)).recorded_automatically is False


async def test_a_review_row_with_only_the_balances_mark_does_not_stop_the_job(db, monkeypatch):
    """The ordinary flow: November's balances confirmed early in November, its spending
    recorded on Dec 5. The balances mark says nothing about the spending."""
    b = await books(db)
    db.add(MonthReview(month=NOV, balances_reviewed=True))
    await db.commit()
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert (await load_spending_proposal(db, NOV)).recorded_automatically is True
    await place(db, b.unknown, "category", b.travel.id)
    assert (await run(monkeypatch, db, date(2026, 12, 6)))["action"] == "refreshed"
    assert (await amounts(db, NOV))[b.travel.id] == D("99.00")
    found = await load_spending_proposal(db, NOV)
    assert found.recorded_automatically is True and found.differs == 0


async def test_a_bare_review_row_does_not_stop_the_job(db, monkeypatch):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    db.add(MonthReview(month=NOV))
    await db.commit()
    await place(db, b.unknown, "category", b.travel.id)
    assert (await run(monkeypatch, db, date(2026, 12, 6)))["action"] == "refreshed"


async def test_no_refresh_after_a_close(db, monkeypatch):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    db.add(MonthReview(month=NOV, closed_at=datetime.now(UTC), closed_by="reader"))
    await db.commit()
    await place(db, b.unknown, "category", b.travel.id)
    assert (await run(monkeypatch, db, date(2026, 12, 6)))["action"] == "none"
    assert b.travel.id not in await amounts(db, NOV)


async def test_undo_restores_the_empty_month_and_the_job_leaves_it(db, monkeypatch, auth_client):
    await books(db)
    recorded = await run(monkeypatch, db, DEC_5)
    listing = (await auth_client.get("/api/v1/activity")).json()["entries"]
    entry = next(item for item in listing if item.get("batch_id") == recorded["batch_id"])
    assert (entry["source"], entry["undoable"]) == ("scheduler", True)
    assert entry["label"] == recorded["detail"]
    response = await auth_client.post(f"/api/v1/activity/batches/{recorded['batch_id']}/undo")
    assert response.status_code == 200, response.text
    assert await amounts(db, NOV) == {} and await cashflow(db, NOV) is None

    result = await run(monkeypatch, db, date(2026, 12, 6))
    assert result["action"] == "none"
    assert result["detail"] == (
        "Nov 2026 was recorded automatically and later removed; it is left alone."
    )
    assert await amounts(db, NOV) == {} and await cashflow(db, NOV) is None


async def test_a_deleted_month_is_not_recreated(db, monkeypatch, auth_client):
    await books(db)
    await run(monkeypatch, db, DEC_5)
    response = await auth_client.delete(f"{SPENDING}/months/{NOV}")
    assert response.status_code == 204, response.text
    assert (await run(monkeypatch, db, date(2026, 12, 6)))["action"] == "none"
    assert await amounts(db, NOV) == {} and await cashflow(db, NOV) is None


@pytest.mark.parametrize("source", ["import", "restore"])
async def test_no_refresh_after_an_import_or_a_restore(db, monkeypatch, source):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    db.add(
        ChangeLog(
            batch_id=uuid.uuid4(),
            source=source,
            actor=None,
            label="A summary",
            table_name="*",
            pk={},
            op="batch",
            at=datetime.now(UTC) + timedelta(seconds=1),
        )
    )
    await db.commit()
    await place(db, b.unknown, "category", b.travel.id)
    result = await run(monkeypatch, db, date(2026, 12, 6))
    assert result["action"] == "none"
    assert result["detail"] == (
        "Nov 2026 was changed since it was recorded; changes from transactions are left for "
        "the Monthly update."
    )
    assert b.travel.id not in await amounts(db, NOV)
    assert (await load_spending_proposal(db, NOV)).recorded_automatically is False


async def test_a_refresh_refused_is_reported_and_not_raised(db, monkeypatch):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    await place(db, b.unknown, "category", b.travel.id)

    async def refuse(*args, **kwargs):
        raise HTTPException(status_code=422, detail="refused")

    monkeypatch.setattr(spending_recorder, "write_spending", refuse)
    result = await run(monkeypatch, db, date(2026, 12, 6))
    assert result["action"] == "none"
    assert result["detail"] == (
        "Nov 2026 could not be updated: its spending did not pass the month's checks."
    )
    assert (await marker(db)).refreshed_at is None


# --- taken over through the real paths -----------------------------------------------------


async def test_no_refresh_after_a_refresh_was_undone(db, monkeypatch, auth_client):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    await place(db, b.unknown, "category", b.travel.id)
    refreshed = await run(monkeypatch, db, date(2026, 12, 6))
    assert refreshed["action"] == "refreshed"
    response = await auth_client.post(f"/api/v1/activity/batches/{refreshed['batch_id']}/undo")
    assert response.status_code == 200, response.text
    assert b.travel.id not in await amounts(db, NOV)

    result = await run(monkeypatch, db, date(2026, 12, 7))
    assert result["detail"] == (
        "Nov 2026 was changed since it was recorded; changes from transactions are left for "
        "the Monthly update."
    )
    assert b.travel.id not in await amounts(db, NOV)
    assert (await load_spending_proposal(db, NOV)).recorded_automatically is False


async def test_no_refresh_after_a_workbook_import(db, monkeypatch, auth_client):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    sheet = [
        [None, "Groceries", "Dining", "TOTAL", "Net Pay", "4% Portfolio", "Savings Rate"],
        ["Average", 10, 20, 30, None, None, None],
        [datetime(2026, 11, 1), 130.0, 25.5, 155.5, 2500.0, 50.0, 0.5],
    ]
    response = await auth_client.post(
        "/api/v1/import/xlsx?dry_run=false",
        files={
            "file": ("workbook.xlsx", build_workbook(spending=sheet), "application/octet-stream")
        },
    )
    assert response.status_code == 200, response.text
    assert (await amounts(db, NOV))[b.groceries.id] == D("130.00")
    assert (await marker(db)).reader_saved_at is None  # the import leaves no mark of its own

    await place(db, b.unknown, "category", b.travel.id)
    on(monkeypatch, date(2026, 12, 6))
    found = await load_spending_proposal(db, NOV)
    assert found.recorded_automatically is False
    result = await run(monkeypatch, db, date(2026, 12, 6))
    assert result["action"] == "none" and "changed since it was recorded" in result["detail"]
    assert (await amounts(db, NOV))[b.groceries.id] == D("130.00")
    assert b.travel.id not in await amounts(db, NOV)


async def test_no_refresh_after_a_restore(db, monkeypatch, auth_client):
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    snap = await build_snapshot_zip(db)
    response = await auth_client.post(
        "/api/v1/import/snapshot?dry_run=false",
        files={"file": ("finance-export.zip", snap.payload, "application/zip")},
    )
    assert response.status_code == 200, response.text
    assert response.json()["applied"] is True
    assert await amounts(db, NOV) == {b.groceries.id: D("100.00"), b.dining.id: D("25.50")}

    await place(db, b.unknown, "category", b.travel.id)
    on(monkeypatch, date(2026, 12, 6))
    assert (await load_spending_proposal(db, NOV)).recorded_automatically is False
    result = await run(monkeypatch, db, date(2026, 12, 6))
    assert result["action"] == "none" and "changed since it was recorded" in result["detail"]
    assert b.travel.id not in await amounts(db, NOV)


# --- take-home names every household member, as a typed save does -------------------------


async def earlier_breakdown(db, b: Books, month: date, by_person: dict) -> None:
    db.add(
        MonthlyCashflow(
            month=month,
            net_pay=sum((D(value) for value in by_person.values()), D("0")),
            net_pay_by_person={str(pid): value for pid, value in by_person.items()},
        )
    )
    await db.commit()


async def sams_pay(db, b: Books, amount: str = "-1800.00"):
    sams = await login(db, "item-2", institution="Example Credit Union", person_id=b.sam.id)
    sams_checking = await checking_of(db, sams, "a-2")
    await feed(db, sams, read_at=READ)
    row = await b.deposit(db, sams_checking, amount, date(2026, 11, 28))
    await db.commit()
    return row


async def test_take_home_withheld_when_an_earlier_earner_is_missing(db, monkeypatch):
    b = await books(db, people=2)
    await earlier_breakdown(db, b, OCT, {b.alex.id: "2400.00", b.sam.id: "1700.00"})
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert await amounts(db, NOV) == {b.groceries.id: D("100.00"), b.dining.id: D("25.50")}
    assert await cashflow(db, NOV) is None
    # The wizard is still offered the visible figure.
    found = await load_spending_proposal(db, NOV)
    assert found.proposal.take_home.by_person == {b.alex.id: D("2500.00")}


async def test_the_proposal_route_still_offers_the_visible_figure(db, monkeypatch, auth_client):
    b = await books(db, people=2)
    await earlier_breakdown(db, b, OCT, {b.alex.id: "2400.00", b.sam.id: "1700.00"})
    await run(monkeypatch, db, DEC_5)
    response = await auth_client.get(f"/api/v1/connections/months/{NOV}/spending")
    assert response.status_code == 200, response.text
    take_home = response.json()["take_home"]
    assert take_home["by_person"] == [{"person_id": b.alex.id, "value": "2500.00"}]
    assert (take_home["value"], take_home["stored"]) == ("2500.00", None)


async def test_take_home_written_when_every_member_has_pay(db, monkeypatch):
    b = await books(db, people=2)
    await earlier_breakdown(db, b, OCT, {b.alex.id: "2400.00", b.sam.id: "1700.00"})
    await sams_pay(db, b)
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    flow = await cashflow(db, NOV)
    assert flow.net_pay == D("4300.00")
    assert flow.net_pay_by_person == {str(b.alex.id): "2500.00", str(b.sam.id): "1800.00"}


async def test_a_member_at_zero_last_time_is_written_at_zero(db, monkeypatch):
    """The reader's own last word was that Sam had no pay: the job writes Sam's 0.00, as a
    typed save would, and the total is Alex's alone."""
    b = await books(db, people=2)
    await earlier_breakdown(db, b, OCT, {b.alex.id: "2400.00", b.sam.id: "0.00"})
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    flow = await cashflow(db, NOV)
    assert flow.net_pay == D("2500.00")
    assert flow.net_pay_by_person == {str(b.alex.id): "2500.00", str(b.sam.id): "0.00"}
    # Recorded again the same day: the zero compares equal, nothing new.
    assert (await run(monkeypatch, db, DEC_5))["detail"] == (
        "Nothing new for Nov 2026 from your transactions."
    )


async def test_only_the_most_recent_earlier_breakdown_is_compared(db, monkeypatch):
    b = await books(db, people=2)
    # September had Sam at zero; October, the latest, had Sam paid: Sam's pay is missing.
    await earlier_breakdown(db, b, date(2026, 9, 1), {b.alex.id: "2400.00", b.sam.id: "0.00"})
    await earlier_breakdown(db, b, OCT, {b.alex.id: "2400.00", b.sam.id: "1700.00"})
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert await cashflow(db, NOV) is None


async def test_a_member_absent_from_the_earlier_breakdown_withholds(db, monkeypatch):
    b = await books(db, people=2)
    await earlier_breakdown(db, b, OCT, {b.alex.id: "2400.00"})
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert await cashflow(db, NOV) is None


async def test_no_earlier_breakdown_withholds_a_breakdown_missing_someone(db, monkeypatch):
    b = await books(db, people=2)
    db.add(MonthlyCashflow(month=OCT, net_pay=D("4100.00")))  # a household figure only
    await db.commit()
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert await cashflow(db, NOV) is None
    assert await amounts(db, NOV) == {b.groceries.id: D("100.00"), b.dining.id: D("25.50")}


async def test_a_later_breakdown_is_not_compared(db, monkeypatch):
    b = await books(db, people=2)
    await earlier_breakdown(db, b, DEC, {b.alex.id: "2400.00", b.sam.id: "0.00"})
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert await cashflow(db, NOV) is None


async def test_someone_who_no_longer_exists_is_ignored(db, monkeypatch):
    b = await books(db, people=2)
    await sams_pay(db, b)
    # A former member, paid last time, is not looked for.
    await earlier_breakdown(
        db, b, OCT, {b.alex.id: "2400.00", b.sam.id: "1700.00", 999_999: "900.00"}
    )
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert (await cashflow(db, NOV)).net_pay_by_person == {
        str(b.alex.id): "2500.00",
        str(b.sam.id): "1800.00",
    }


async def three_people(db, monkeypatch, earlier: dict):
    b = await books(db, people=2)
    b.robin = await person(db, "Robin")
    await sams_pay(db, b)
    await earlier_breakdown(db, b, OCT, earlier(b))
    return b


async def test_three_people_one_at_zero_last_time(db, monkeypatch):
    b = await three_people(
        db,
        monkeypatch,
        lambda b: {b.alex.id: "2400.00", b.sam.id: "1700.00", b.robin.id: "0.00"},
    )
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    flow = await cashflow(db, NOV)
    assert flow.net_pay == D("4300.00")
    assert flow.net_pay_by_person == {
        str(b.alex.id): "2500.00",
        str(b.sam.id): "1800.00",
        str(b.robin.id): "0.00",
    }


async def test_three_people_one_paid_last_time_and_missing_now(db, monkeypatch):
    await three_people(
        db,
        monkeypatch,
        lambda b: {b.alex.id: "2400.00", b.sam.id: "0.00", b.robin.id: "600.00"},
    )
    assert (await run(monkeypatch, db, DEC_5))["action"] == "recorded"
    assert await cashflow(db, NOV) is None


async def test_take_home_is_refreshed_only_while_the_rule_allows_it(db, monkeypatch):
    b = await books(db, people=2)
    await earlier_breakdown(db, b, OCT, {b.alex.id: "2400.00", b.sam.id: "1700.00"})
    sam_deposit = await sams_pay(db, b)
    await run(monkeypatch, db, DEC_5)
    # A second deposit for Alex: allowed, followed.
    await b.deposit(db, b.checking, "-100.00", date(2026, 11, 29))
    await db.commit()
    refreshed = await run(monkeypatch, db, date(2026, 12, 6))
    assert refreshed["detail"].endswith("take-home changed")
    assert (await cashflow(db, NOV)).net_pay_by_person == {
        str(b.alex.id): "2600.00",
        str(b.sam.id): "1800.00",
    }
    # Sam's deposit placed as not counted: Sam was paid last time and has no figure now, so
    # the job leaves the take-home it wrote as it stands.
    await place(db, sam_deposit, "not_counted")
    assert (await run(monkeypatch, db, date(2026, 12, 7)))["action"] == "none"
    flow = await cashflow(db, NOV)
    assert flow.net_pay == D("4400.00")
    assert flow.net_pay_by_person == {str(b.alex.id): "2600.00", str(b.sam.id): "1800.00"}


async def test_a_refresh_keeps_a_member_at_zero_last_time_at_zero(db, monkeypatch):
    b = await books(db, people=2)
    await earlier_breakdown(db, b, OCT, {b.alex.id: "2400.00", b.sam.id: "0.00"})
    await run(monkeypatch, db, DEC_5)
    await b.deposit(db, b.checking, "-100.00", date(2026, 11, 29))
    await db.commit()
    refreshed = await run(monkeypatch, db, date(2026, 12, 6))
    assert refreshed["detail"].endswith("take-home changed")
    flow = await cashflow(db, NOV)
    assert flow.net_pay == D("2600.00")
    assert flow.net_pay_by_person == {str(b.alex.id): "2600.00", str(b.sam.id): "0.00"}


# --- the typed save and delete take the job's lock -----------------------------------------


@pytest.mark.parametrize("method", ["put", "delete"])
async def test_a_typed_save_or_delete_takes_the_review_locks_first(
    db, monkeypatch, auth_client, method
):
    """The job reads and writes a month under lock_review_inputs; a typed save or delete of
    the same month takes the same locks before it reads a row, so neither can land in the
    middle of the other (an unchanged save over a figure the job just moved, or a delete that
    leaves a row the job just inserted)."""
    b = await books(db)
    await run(monkeypatch, db, DEC_5)
    with recorded_sql(db) as statements:
        if method == "put":
            response = await auth_client.put(
                f"{SPENDING}/months/{NOV}",
                json={"amounts": [{"category_id": b.groceries.id, "amount": "100.00"}]},
            )
        else:
            response = await auth_client.delete(f"{SPENDING}/months/{NOV}")
    assert response.status_code in (200, 204), response.text
    lock = first_position(statements, "LOCK TABLE")
    touching = [
        index
        for index, (sql, _) in enumerate(statements)
        if "LOCK TABLE" not in sql
        and any(table in sql for table in ("monthly_spending", "monthly_cashflow"))
    ]
    assert touching and min(touching) > lock
