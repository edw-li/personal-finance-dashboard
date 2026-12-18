"""The automatic month record (2026-12-17 account connections spec §9, §14 "recorder").

On the 1st through the 10th of the product day's month, the job records the month's balances
when nobody has (synced, estimated, by rule, carried), in one transaction with its marker, and
later fills late readings only into rows it wrote itself and nobody has touched since. It never
writes a month someone else wrote, never a month it wrote that was then removed or undone, and
never marks anything reviewed. Invented names and figures only."""

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import func, select

from app.models import (
    AccountBalance,
    AccountRule,
    ChangeLog,
    EsppLot,
    MonthReview,
    NetWorthSnapshot,
    SyncMonth,
)
from app.services import clock
from app.services.connections import recorder
from app.services.connections.recorder import record_month
from app.services.connections.runs import write_auto_record
from app.services.connections.sync import run_sync
from app.services.month_review import load_review_book
from tests.connections_factories import (
    D,
    FakeProviders,
    account,
    configure_plaid,
    external,
    login,
    plaid_account,
    plaid_answer,
    reading,
    snapshot,
    stock_plan,
    treasury_split,
)

NOV = date(2026, 11, 1)
DEC = date(2026, 12, 1)
JAN = date(2027, 1, 1)
FEB = date(2027, 2, 1)
MR = "/api/v1/month-review"
NW = "/api/v1/net-worth"


@pytest.fixture(autouse=True)
def _production(monkeypatch):
    # The seeded logins are Plaid production ones; the dev default would be the sandbox,
    # whose logins never feed real books. No transport is installed: record_month alone
    # never calls a provider, and the tests that run a whole sync install their fakes.
    configure_plaid(monkeypatch)


def on(monkeypatch, day: date) -> None:
    monkeypatch.setattr(clock, "product_today", lambda: day)


async def stored(db, month: date) -> dict[int, D] | None:
    snap = (
        await db.execute(
            select(NetWorthSnapshot)
            .where(NetWorthSnapshot.month == month)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if snap is None:
        return None
    rows = await db.execute(
        select(AccountBalance.account_id, AccountBalance.balance).where(
            AccountBalance.snapshot_id == snap.id
        )
    )
    return dict(rows.tuples().all())


async def recorded_on(db, month: date) -> date | None:
    return await db.scalar(
        select(NetWorthSnapshot.recorded_on).where(NetWorthSnapshot.month == month)
    )


async def marker(db, month: date) -> SyncMonth | None:
    return await db.get(SyncMonth, month, populate_existing=True)


async def books(db):
    """The household of most tests: checking read from Example Bank, savings carried, a car loan
    on a rule, a brokerage whose login reads late. December is last month."""
    checking = await account(db, "Everyday Checking", sort_order=1)
    savings = await account(db, "Rainy Day Savings", sort_order=2)
    loan = await account(db, "Car Loan", group="liability", sort_order=3)
    brokerage = await account(db, "Example Brokerage", group="taxable", sort_order=4)
    await snapshot(
        db,
        DEC,
        {checking.id: "100.00", savings.id: "500.00", loan.id: "-9000.00", brokerage.id: "1000.00"},
        recorded_on=date(2026, 12, 2),
    )
    db.add(AccountRule(account_id=loan.id, kind="monthly_step", amount=D("250.00")))
    bank = await login(db, "item-1", token="access-one")
    feed = await external(db, bank, "a-1", mode="direct", target=checking)
    late = await login(db, "item-2", institution="Example Brokerage", token="access-two")
    late_feed = await external(
        db, late, "b-1", kind="investment", mode="direct", target=brokerage, name="Individual"
    )
    await db.commit()
    return checking, savings, loan, brokerage, feed, late_feed


# --- recording -----------------------------------------------------------------------------


async def test_the_month_is_recorded_once_from_the_proposal(db, monkeypatch):
    on(monkeypatch, JAN)
    checking, savings, loan, brokerage, feed, _ = await books(db)
    await reading(db, feed, JAN, "150.00")
    await db.commit()

    month = await record_month(db, today=JAN, actor=None)

    assert month["month"] == "2027-01-01"
    assert month["action"] == "recorded"
    assert month["detail"] == (
        "Recorded Jan 2027 balances automatically — 1 synced, 1 by rule, 2 carried"
    )
    assert await stored(db, JAN) == {
        checking.id: D("150.00"),
        savings.id: D("500.00"),
        loan.id: D("-8750.00"),
        brokerage.id: D("1000.00"),
    }
    assert await recorded_on(db, JAN) == JAN
    sync_row = await marker(db, JAN)
    assert sync_row is not None and str(sync_row.batch_id) == month["batch_id"]
    assert sync_row.filled_at is None
    logged = (
        (await db.execute(select(ChangeLog).where(ChangeLog.batch_id == sync_row.batch_id)))
        .scalars()
        .all()
    )
    assert logged and {(row.source, row.actor, row.month) for row in logged} == {
        ("scheduler", None, JAN)
    }
    assert {row.label for row in logged} == {month["detail"]}
    assert await db.scalar(select(func.count()).select_from(MonthReview)) == 0

    again = await record_month(db, today=JAN, actor=None)
    assert again["action"] == "none" and again["batch_id"] is None
    assert await db.scalar(select(func.count()).select_from(SyncMonth)) == 1


async def test_recorded_on_is_the_latest_reading_used(db, monkeypatch):
    day = date(2027, 1, 5)
    on(monkeypatch, day)
    checking, _, _, brokerage, feed, late_feed = await books(db)
    await reading(db, feed, date(2027, 1, 2), "150.00")
    await reading(db, late_feed, day, "1100.00")
    await db.commit()
    month = await record_month(db, today=day, actor=None)
    assert month["detail"] == (
        "Recorded Jan 2027 balances automatically — 2 synced, 1 by rule, 1 carried"
    )
    assert await recorded_on(db, JAN) == day


async def test_nothing_after_the_tenth(db, monkeypatch):
    day = date(2027, 1, 11)
    on(monkeypatch, day)
    _, _, _, _, feed, _ = await books(db)
    await reading(db, feed, date(2027, 1, 2), "150.00")
    await db.commit()
    assert await record_month(db, today=day, actor=None) is None
    assert await stored(db, JAN) is None and await marker(db, JAN) is None


async def test_a_reading_dated_the_eleventh_is_outside_the_window(db, monkeypatch):
    on(monkeypatch, date(2027, 1, 10))
    _, _, _, _, feed, _ = await books(db)
    await reading(db, feed, date(2027, 1, 11), "150.00")
    await db.commit()
    month = await record_month(db, today=date(2027, 1, 10), actor=None)
    assert month["action"] == "none"
    assert await stored(db, JAN) is None and await marker(db, JAN) is None


async def test_nothing_when_switched_off(db, monkeypatch):
    on(monkeypatch, JAN)
    _, _, _, _, feed, _ = await books(db)
    await reading(db, feed, JAN, "150.00")
    await write_auto_record(db, False)
    await db.commit()
    assert await record_month(db, today=JAN, actor=None) is None
    assert await stored(db, JAN) is None


async def test_nothing_without_a_synced_or_estimated_value(db, monkeypatch):
    on(monkeypatch, JAN)
    await books(db)  # a rule and carried rows only: no reading at all
    month = await record_month(db, today=JAN, actor=None)
    assert month["action"] == "none"
    assert month["detail"] == "No linked account has a reading for Jan 2027 yet."
    assert await stored(db, JAN) is None and await marker(db, JAN) is None


async def test_only_the_product_days_month_is_ever_written(db, monkeypatch):
    # January was never recorded; on February 3rd only February is.
    day = date(2027, 2, 3)
    on(monkeypatch, day)
    checking, *_, feed, _ = await books(db)
    await reading(db, feed, date(2027, 1, 2), "150.00")
    await reading(db, feed, day, "175.00")
    await snapshot(db, JAN, {checking.id: "150.00"})
    await db.commit()
    month = await record_month(db, today=day, actor=None)
    assert month["month"] == "2027-02-01" and month["action"] == "recorded"
    assert (await stored(db, FEB))[checking.id] == D("175.00")
    assert await stored(db, JAN) == {checking.id: D("150.00")}


@pytest.mark.parametrize("early", [False, True], ids=["typed", "provisional"])
async def test_a_month_someone_else_wrote_is_left_alone(db, monkeypatch, early):
    on(monkeypatch, date(2027, 1, 3))
    checking, *_, feed, _ = await books(db)
    await snapshot(
        db, JAN, {checking.id: "140.00"}, recorded_on=date(2026, 12, 28) if early else JAN
    )
    await reading(db, feed, JAN, "150.00")
    await db.commit()
    month = await record_month(db, today=date(2027, 1, 3), actor=None)
    assert month["action"] == "none"
    assert month["detail"] == "Jan 2027 already has balances; nothing was recorded."
    assert await stored(db, JAN) == {checking.id: D("140.00")}
    assert await recorded_on(db, JAN) == (date(2026, 12, 28) if early else JAN)
    assert await marker(db, JAN) is None


async def test_a_recorded_month_that_was_deleted_is_not_recreated(db, monkeypatch, auth_client):
    on(monkeypatch, JAN)
    _, _, _, _, feed, late_feed = await books(db)
    await reading(db, feed, JAN, "150.00")
    await db.commit()
    await record_month(db, today=JAN, actor=None)
    response = await auth_client.delete(f"{NW}/months/{JAN}")
    assert response.status_code == 204, response.text

    on(monkeypatch, date(2027, 1, 4))
    await reading(db, late_feed, date(2027, 1, 4), "1100.00")
    await db.commit()
    month = await record_month(db, today=date(2027, 1, 4), actor=None)
    assert month["action"] == "none"
    assert month["detail"] == (
        "Jan 2027 was recorded automatically and later removed; it is left alone."
    )
    assert await stored(db, JAN) is None


async def test_undo_restores_the_empty_month_and_the_job_leaves_it(db, monkeypatch, auth_client):
    on(monkeypatch, JAN)
    _, _, _, _, feed, _ = await books(db)
    await reading(db, feed, JAN, "150.00")
    await db.commit()
    month = await record_month(db, today=JAN, actor=None)

    listing = (await auth_client.get("/api/v1/activity")).json()["entries"]
    entry = next(item for item in listing if item.get("batch_id") == month["batch_id"])
    assert (entry["source"], entry["undoable"]) == ("scheduler", True)
    response = await auth_client.post(f"/api/v1/activity/batches/{month['batch_id']}/undo")
    assert response.status_code == 200, response.text
    assert await stored(db, JAN) is None

    configure_plaid(monkeypatch)
    fake = FakeProviders()
    fake.install(monkeypatch)
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 155)])
    fake.plaid["access-two"] = plaid_answer("item-2", [plaid_account("b-1", 1100)])
    on(monkeypatch, date(2027, 1, 2))
    record = await run_sync(db, trigger="scheduled")
    assert record["month"]["action"] == "none"
    assert await stored(db, JAN) is None


async def test_the_record_and_its_marker_commit_together_or_not_at_all(db, monkeypatch):
    on(monkeypatch, JAN)
    _, _, _, _, feed, _ = await books(db)
    await reading(db, feed, JAN, "150.00")
    await db.commit()

    def broken(*args, **kwargs):
        raise RuntimeError("label failed")

    monkeypatch.setattr(recorder, "_recorded_label", broken)
    with pytest.raises(RuntimeError):
        await record_month(db, today=JAN, actor=None)
    await db.rollback()
    assert await stored(db, JAN) is None
    assert await marker(db, JAN) is None
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == 0


async def test_a_month_write_balances_refuses_is_reported_not_raised(db, monkeypatch):
    on(monkeypatch, JAN)
    checking, _, _, _, feed, _ = await books(db)
    other = await login(db, "item-3", institution="Sample Bank", token="access-three")
    second = await external(db, other, "c-1", mode="direct", target=checking)
    await reading(db, feed, JAN, "600000000000.00")
    await reading(db, second, JAN, "600000000000.00")  # the sum is past what a balance holds
    await db.commit()
    month = await record_month(db, today=JAN, actor=None)
    assert month["action"] == "none"
    assert month["detail"] == (
        "Jan 2027 could not be recorded: its balances did not pass the month's checks."
    )
    assert "600" not in month["detail"]
    assert await stored(db, JAN) is None and await marker(db, JAN) is None


# --- the books' edge cases -----------------------------------------------------------------


async def test_the_first_month_ever_records_only_what_was_read(db, monkeypatch):
    on(monkeypatch, JAN)
    checking = await account(db, "Everyday Checking", sort_order=1)
    savings = await account(db, "Rainy Day Savings", sort_order=2)
    plan = await account(db, "Example Plan", sort_order=3)
    pre = await account(db, "Example Plan Pre-tax", is_component=True, parent=plan)
    roth = await account(db, "Example Plan Roth", is_component=True, parent=plan)
    db.add(AccountRule(account_id=savings.id, kind="carry_forward"))
    bank = await login(db, "item-1")
    feed = await external(db, bank, "a-1", mode="direct", target=checking)
    total = await external(
        db, bank, "p-1", kind="investment", mode="split", members=((pre, "pre_tax"), (roth, "roth"))
    )
    await reading(db, feed, JAN, "150.00")
    await reading(db, total, JAN, "9000.00")  # a plan total with no last month to split by
    await db.commit()
    month = await record_month(db, today=JAN, actor=None)
    assert month["detail"] == "Recorded Jan 2027 balances automatically — 1 synced"
    assert await stored(db, JAN) == {checking.id: D("150.00")}


async def test_liabilities_two_feeds_a_missing_reading_and_another_currency(db, monkeypatch):
    # December -> January: last month is the year before's December.
    on(monkeypatch, JAN)
    card = await account(db, "Example Card", group="liability", sort_order=1)
    joint = await account(db, "Joint Checking", sort_order=2)
    abroad = await account(db, "Example Euro Account", sort_order=3)
    split_up = await account(db, "Household Cash", sort_order=4)
    await snapshot(
        db,
        DEC,
        {card.id: "-80.00", joint.id: "700.00", abroad.id: "300.00", split_up.id: "50.00"},
    )
    bank = await login(db, "item-1")
    other = await login(db, "item-2", institution="Sample Bank")
    owed = await external(db, bank, "c-1", kind="credit", mode="direct", target=card)
    await reading(db, owed, JAN, "120.00")  # owed, positive: stored negative
    one = await external(db, bank, "j-1", mode="direct", target=joint)
    two = await external(db, other, "j-2", mode="direct", target=joint)
    await reading(db, one, JAN, "400.00")
    await reading(db, two, JAN, "250.50")
    euro = await external(db, bank, "e-1", mode="direct", target=abroad)
    await reading(db, euro, JAN, "999.00", currency="EUR")
    half = await external(db, bank, "h-1", mode="direct", target=split_up)
    await external(db, other, "h-2", mode="direct", target=split_up)  # no reading yet
    await reading(db, half, JAN, "20.00")
    await db.commit()

    month = await record_month(db, today=JAN, actor=None)
    assert month["detail"] == "Recorded Jan 2027 balances automatically — 2 synced, 2 carried"
    assert await stored(db, JAN) == {
        card.id: D("-120.00"),
        joint.id: D("650.50"),
        abroad.id: D("300.00"),
        split_up.id: D("50.00"),
    }


async def test_a_derived_parent_is_derived_by_the_write_never_written(db, monkeypatch):
    on(monkeypatch, JAN)
    plan = await account(db, "Example Plan", sort_order=1)
    pre = await account(db, "Example Plan Pre-tax", is_component=True, parent=plan, sort_order=2)
    roth = await account(db, "Example Plan Roth", is_component=True, parent=plan, sort_order=3)
    await snapshot(db, DEC, {plan.id: "1000.00", pre.id: "800.00", roth.id: "200.00"})
    bank = await login(db, "item-1", institution="Example Plan")
    total = await external(
        db, bank, "p-1", kind="investment", mode="split", members=((pre, "pre_tax"), (roth, "roth"))
    )
    await reading(db, total, JAN, "1100.00")
    await db.commit()
    month = await record_month(db, today=JAN, actor=None)
    assert month["detail"] == "Recorded Jan 2027 balances automatically — 2 estimated"
    values = await stored(db, JAN)
    assert values == {plan.id: D("1100.00"), pre.id: D("880.00"), roth.id: D("220.00")}


async def test_an_inactive_or_deleted_account_is_not_written(db, monkeypatch):
    on(monkeypatch, JAN)
    kept = await account(db, "Everyday Checking", sort_order=1)
    closed = await account(db, "Old Savings", sort_order=2, is_active=False)
    await snapshot(db, DEC, {kept.id: "10.00", closed.id: "0.00"})
    bank = await login(db, "item-1")
    feed = await external(db, bank, "a-1", mode="direct", target=kept)
    old = await external(db, bank, "a-2", mode="direct", target=closed)
    await reading(db, feed, JAN, "20.00")
    await reading(db, old, JAN, "5.00")
    await db.commit()
    await record_month(db, today=JAN, actor=None)
    assert await stored(db, JAN) == {kept.id: D("20.00")}


async def test_a_deleted_account_is_pruned_by_the_sync_and_not_written(db, monkeypatch):
    on(monkeypatch, JAN)
    configure_plaid(monkeypatch)
    kept = await account(db, "Everyday Checking", sort_order=1)
    doomed = await account(db, "Old Savings", sort_order=2)
    bank = await login(db, "item-1", token="access-one")
    await external(db, bank, "a-1", mode="direct", target=kept)
    await external(db, bank, "a-2", mode="direct", target=doomed)
    await db.commit()
    await db.delete(doomed)
    await db.commit()
    fake = FakeProviders()
    fake.install(monkeypatch)
    fake.plaid["access-one"] = plaid_answer(
        "item-1", [plaid_account("a-1", 20), plaid_account("a-2", 5)]
    )
    record = await run_sync(db, trigger="scheduled")
    assert record["month"]["action"] == "recorded"
    assert await stored(db, JAN) == {kept.id: D("20.00")}


# --- late readings -------------------------------------------------------------------------


async def test_a_late_login_is_filled_in_on_the_fourth(db, monkeypatch):
    on(monkeypatch, JAN)
    configure_plaid(monkeypatch)
    checking, savings, loan, brokerage, _, _ = await books(db)
    fake = FakeProviders()
    fake.install(monkeypatch)
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 150)])
    from tests.connections_factories import plaid_error

    fake.plaid["access-two"] = plaid_error("INSTITUTION_DOWN")
    first = await run_sync(db, trigger="scheduled")
    assert first["month"]["action"] == "recorded"
    assert (await stored(db, JAN))[brokerage.id] == D("1000.00")  # carried

    day = date(2027, 1, 4)
    on(monkeypatch, day)
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 999)])
    fake.plaid["access-two"] = plaid_answer(
        "item-2", [plaid_account("b-1", 1100, kind="investment")], institution="Example Brokerage"
    )
    late = await run_sync(db, trigger="scheduled")
    assert late["month"]["action"] == "filled"
    assert late["month"]["detail"] == "Filled 1 late balance for Jan 2027 from linked accounts"
    assert await stored(db, JAN) == {
        checking.id: D("150.00"),  # the 1st's reading still counts, not the 4th's
        savings.id: D("500.00"),
        loan.id: D("-8750.00"),
        brokerage.id: D("1100.00"),
    }
    assert await recorded_on(db, JAN) == day
    sync_row = await marker(db, JAN)
    assert sync_row.filled_at is not None
    logged = (
        await db.execute(
            select(ChangeLog.source, ChangeLog.label).where(
                ChangeLog.batch_id == uuid.UUID(late["month"]["batch_id"])
            )
        )
    ).all()
    assert {source for source, _ in logged} == {"scheduler"}
    assert await db.scalar(select(func.count()).select_from(MonthReview)) == 0

    again = await record_month(db, today=date(2027, 1, 5), actor=None)
    assert again["action"] == "none"
    assert again["detail"] == "Nothing new to fill for Jan 2027."


async def test_a_late_fill_writes_only_rows_still_at_last_months_value(db, monkeypatch):
    on(monkeypatch, JAN)
    checking, savings, loan, brokerage, feed, late_feed = await books(db)
    await reading(db, feed, JAN, "150.00")
    await db.commit()
    await record_month(db, today=JAN, actor=None)
    # The loan's rule moved it off last month's value, so even a reading now would not
    # replace it; the brokerage was carried, so it is filled.
    bank = await login(db, "item-9", institution="Sample Bank")
    loan_feed = await external(db, bank, "l-1", kind="loan", mode="direct", target=loan)
    day = date(2027, 1, 3)
    await reading(db, loan_feed, day, "8700.00")
    await reading(db, late_feed, day, "1100.00")
    await db.commit()
    month = await record_month(db, today=day, actor=None)
    assert month["detail"] == "Filled 1 late balance for Jan 2027 from linked accounts"
    values = await stored(db, JAN)
    assert (values[loan.id], values[brokerage.id]) == (D("-8750.00"), D("1100.00"))


# --- a split by ESPP shares (§8.5): its two rows are one reading, written together or not ---


async def test_a_split_by_shares_is_recorded_as_two_read_rows(db, monkeypatch):
    on(monkeypatch, JAN)
    espp, awards, row = await stock_plan(db, lots=[(date(2026, 8, 31), "200", None)])
    await snapshot(db, DEC, {espp.id: "3800.00", awards.id: "2100.00"})
    await reading(db, row, JAN, "6150.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    month = await record_month(db, today=JAN, actor=None)
    assert month["action"] == "recorded"
    # 200 lot shares at 20.00; the other 100 shares and the cash are the rest.
    assert await stored(db, JAN) == {espp.id: D("4000.00"), awards.id: D("2150.00")}


async def test_a_share_count_that_arrives_late_fills_both_rows_together(db, monkeypatch):
    on(monkeypatch, JAN)
    espp, awards, row = await stock_plan(db, lots=[(date(2026, 8, 31), "200", None)])
    checking = await account(db, "Everyday Checking", sort_order=3)
    bank = await login(db, "item-1")
    feed = await external(db, bank, "a-1", mode="direct", target=checking)
    await snapshot(db, DEC, {espp.id: "3800.00", awards.id: "2100.00", checking.id: "100.00"})
    await reading(db, feed, JAN, "150.00")
    await reading(db, row, JAN, "6150.00")  # read, with no share count: carried
    await db.commit()
    first = await record_month(db, today=JAN, actor=None)
    assert first["action"] == "recorded"
    assert await stored(db, JAN) == {
        espp.id: D("3800.00"),
        awards.id: D("2100.00"),
        checking.id: D("150.00"),
    }

    day = date(2027, 1, 2)
    on(monkeypatch, day)
    await reading(db, row, day, "6200.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    late = await record_month(db, today=day, actor=None)
    assert late["detail"] == "Filled 2 late balances for Jan 2027 from linked accounts"
    values = await stored(db, JAN)
    assert (values[espp.id], values[awards.id]) == (D("4000.00"), D("2200.00"))
    assert values[espp.id] + values[awards.id] == D("6200.00")


async def test_a_late_fill_never_writes_one_half_of_a_split_by_shares(db, monkeypatch):
    on(monkeypatch, JAN)
    espp, awards, row = await stock_plan(db)
    await snapshot(db, DEC, {espp.id: "0.00", awards.id: "30000.00"})
    await reading(db, row, JAN, "31000.00", shares=("ACME", "300", "100.00"))
    await db.commit()
    first = await record_month(db, today=JAN, actor=None)
    assert first["action"] == "recorded"
    assert await stored(db, JAN) == {espp.id: D("0.00"), awards.id: D("31000.00")}

    # A lot entered after the record moves what the reading divides into. The ESPP row still
    # holds last month's value and the other row does not: filling the one alone would leave
    # the two adding up to more than was read.
    db.add(
        EsppLot(
            purchase_date=date(2026, 12, 28),
            qualifying_date=date(2028, 12, 28),
            shares=D("50"),
            subscription_price=D("10"),
            purchase_fmv=D("12"),
            purchase_price=D("8.5"),
        )
    )
    await db.commit()
    day = date(2027, 1, 4)
    on(monkeypatch, day)
    late = await record_month(db, today=day, actor=None)
    assert late["action"] == "none"
    values = await stored(db, JAN)
    assert (values[espp.id], values[awards.id]) == (D("0.00"), D("31000.00"))
    assert values[espp.id] + values[awards.id] == D("31000.00")


# --- a split by a holding (§8.6): its two rows are one reading, written together or not ----

TREASURY = [("ACMT", "120.5", "100.43")]


async def test_a_split_by_a_holding_is_recorded_as_two_read_rows(db, monkeypatch):
    on(monkeypatch, JAN)
    savings, invested, row = await treasury_split(db)
    await snapshot(db, DEC, {savings.id: "12000.00", invested.id: "37000.00"})
    await reading(db, row, JAN, "50101.82", holdings=TREASURY)
    await db.commit()
    month = await record_month(db, today=JAN, actor=None)
    assert month["action"] == "recorded"
    assert await stored(db, JAN) == {savings.id: D("12101.82"), invested.id: D("38000.00")}


async def read_checking(db):
    """A bank account read directly, so the record has a read row of its own to make."""
    checking = await account(db, "Everyday Checking", sort_order=3)
    feed = await external(db, await login(db, "item-1"), "a-1", mode="direct", target=checking)
    await reading(db, feed, JAN, "150.00")
    return checking


async def test_holdings_that_arrive_late_fill_both_rows_together(db, monkeypatch):
    on(monkeypatch, JAN)
    savings, invested, row = await treasury_split(db)
    checking = await read_checking(db)
    await snapshot(db, DEC, {savings.id: "12000.00", invested.id: "37000.00"})
    await reading(db, row, JAN, "50000.00")  # read, with no holdings: carried
    await db.commit()
    first = await record_month(db, today=JAN, actor=None)
    assert first["action"] == "recorded"
    assert await stored(db, JAN) == {
        savings.id: D("12000.00"),
        invested.id: D("37000.00"),
        checking.id: D("150.00"),
    }

    day = date(2027, 1, 2)
    on(monkeypatch, day)
    await reading(db, row, day, "50101.82", holdings=TREASURY)
    await db.commit()
    late = await record_month(db, today=day, actor=None)
    assert late["detail"] == "Filled 2 late balances for Jan 2027 from linked accounts"
    values = await stored(db, JAN)
    assert (values[savings.id], values[invested.id]) == (D("12101.82"), D("38000.00"))


async def test_a_late_fill_never_writes_one_half_of_a_split_by_a_holding(db, monkeypatch):
    on(monkeypatch, JAN)
    savings, invested, row = await treasury_split(db, less_loan=True)
    checking = await read_checking(db)
    await snapshot(db, DEC, {savings.id: "12101.82", invested.id: "30000.00"})
    # The cash was not read: no division, both rows carried from December.
    await reading(db, row, JAN, "50101.82", holdings=TREASURY)
    await db.commit()
    first = await record_month(db, today=JAN, actor=None)
    assert first["action"] == "recorded"
    assert await stored(db, JAN) == {
        savings.id: D("12101.82"),
        invested.id: D("30000.00"),
        checking.id: D("150.00"),
    }

    # The other row no longer holds December's value (stored directly, as a rule's step or a
    # read on the day of the record would leave it); the holding's row still does.
    snap = (
        await db.execute(select(NetWorthSnapshot).where(NetWorthSnapshot.month == JAN))
    ).scalar_one()
    balance = (
        await db.execute(
            select(AccountBalance).where(
                AccountBalance.snapshot_id == snap.id, AccountBalance.account_id == invested.id
            )
        )
    ).scalar_one()
    balance.balance = D("31000.00")
    await db.commit()

    # A later reading divides (the loan comes out of the holding's row): filling the holding's
    # row alone would leave the two adding up to a total nobody read.
    day = date(2027, 1, 3)
    on(monkeypatch, day)
    await reading(db, row, date(2027, 1, 2), "50101.82", holdings=TREASURY, cash="-325.12")
    await db.commit()
    late = await record_month(db, today=day, actor=None)
    assert late["action"] == "none"
    values = await stored(db, JAN)
    assert (values[savings.id], values[invested.id]) == (D("12101.82"), D("31000.00"))


async def test_a_late_fill_never_writes_part_of_a_plan_split(db, monkeypatch):
    on(monkeypatch, JAN)
    stepped = await account(db, "Plan Source One", group="pre_tax", sort_order=1)
    carried = await account(db, "Plan Source Two", group="pre_tax", sort_order=2)
    checking = await account(db, "Everyday Checking", sort_order=3)
    plan = await login(db, "auth-9", provider="snaptrade", institution="Example Plan")
    row = await external(
        db,
        plan,
        "p-1",
        kind="investment",
        mode="split",
        members=((stepped, "none"), (carried, "none")),
        name="Retirement Plan",
    )
    bank = await login(db, "item-1")
    feed = await external(db, bank, "a-1", mode="direct", target=checking)
    db.add(AccountRule(account_id=stepped.id, kind="monthly_step", amount=D("50.00")))
    await snapshot(db, DEC, {stepped.id: "1000.00", carried.id: "500.00", checking.id: "100.00"})
    await reading(db, feed, JAN, "150.00")
    await db.commit()
    first = await record_month(db, today=JAN, actor=None)
    assert first["action"] == "recorded"
    # No plan reading yet: one source follows its rule, the other is carried.
    assert await stored(db, JAN) == {
        stepped.id: D("1050.00"),
        carried.id: D("500.00"),
        checking.id: D("150.00"),
    }

    # The plan's total arrives. The carried source alone still holds last month's value; its
    # estimate written beside the other's rule figure would add up to a total nobody read.
    day = date(2027, 1, 3)
    on(monkeypatch, day)
    await reading(db, row, day, "1650.00")
    await db.commit()
    late = await record_month(db, today=day, actor=None)
    assert late["action"] == "none"
    assert await stored(db, JAN) == {
        stepped.id: D("1050.00"),
        carried.id: D("500.00"),
        checking.id: D("150.00"),
    }


async def _record_then_read_late(db, monkeypatch):
    on(monkeypatch, JAN)
    checking, savings, loan, brokerage, feed, late_feed = await books(db)
    await reading(db, feed, JAN, "150.00")
    await db.commit()
    await record_month(db, today=JAN, actor=None)
    on(monkeypatch, date(2027, 1, 4))
    return checking, brokerage, late_feed


async def test_no_late_fill_after_a_typed_save(db, monkeypatch, auth_client):
    checking, brokerage, late_feed = await _record_then_read_late(db, monkeypatch)
    response = await auth_client.put(
        f"{NW}/months/{JAN}",
        json={"balances": [{"account_id": checking.id, "balance": "151.00"}]},
    )
    assert response.status_code == 200, response.text
    await reading(db, late_feed, date(2027, 1, 4), "1100.00")
    await db.commit()
    month = await record_month(db, today=date(2027, 1, 4), actor=None)
    assert month["action"] == "none"
    assert month["detail"] == (
        "Jan 2027 was saved by hand since it was recorded; late readings are left for the "
        "Monthly update."
    )
    assert (await stored(db, JAN))[brokerage.id] == D("1000.00")


async def test_no_late_fill_after_a_save_that_changed_nothing(db, monkeypatch, auth_client):
    """Pressing Save on the figures as they stand logs no change, yet the reader has been
    there and accepted them: the month is theirs from that save on."""
    checking, brokerage, late_feed = await _record_then_read_late(db, monkeypatch)
    assert (await marker(db, JAN)).reader_saved_at is None
    before = await db.scalar(select(func.count()).select_from(ChangeLog))
    response = await auth_client.put(
        f"{NW}/months/{JAN}",
        json={"balances": [{"account_id": checking.id, "balance": "150.00"}]},
    )
    assert response.status_code == 200, response.text
    assert response.json()["unchanged"] >= 1
    # Nothing to tell the save by in the log...
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == before
    # ...so the marker carries it.
    assert (await marker(db, JAN)).reader_saved_at is not None
    await reading(db, late_feed, date(2027, 1, 4), "1100.00")
    await db.commit()
    month = await record_month(db, today=date(2027, 1, 4), actor=None)
    assert month["action"] == "none"
    assert month["detail"] == (
        "Jan 2027 was saved by hand since it was recorded; late readings are left for the "
        "Monthly update."
    )
    assert (await stored(db, JAN))[brokerage.id] == D("1000.00")


async def test_the_jobs_own_writes_never_mark_the_month_as_the_readers(db, monkeypatch):
    checking, brokerage, late_feed = await _record_then_read_late(db, monkeypatch)
    await reading(db, late_feed, date(2027, 1, 4), "1100.00")
    await db.commit()
    month = await record_month(db, today=date(2027, 1, 4), actor=None)
    assert month["action"] == "filled"
    sync_row = await marker(db, JAN)
    assert sync_row.filled_at is not None and sync_row.reader_saved_at is None


async def test_a_typed_save_of_a_month_the_job_never_recorded_marks_nothing(db, auth_client):
    checking = await account(db, "Everyday Checking")
    await db.commit()
    response = await auth_client.put(
        f"{NW}/months/{JAN}",
        json={"balances": [{"account_id": checking.id, "balance": "10.00"}]},
    )
    assert response.status_code == 200, response.text
    assert await db.scalar(select(func.count()).select_from(SyncMonth)) == 0


async def test_no_late_fill_after_a_review(db, monkeypatch, auth_client):
    _, brokerage, late_feed = await _record_then_read_late(db, monkeypatch)
    current = (await auth_client.get(f"{MR}/months/{JAN}")).json()
    response = await auth_client.put(
        f"{MR}/months/{JAN}",
        json={
            "expected_revision": current["input_revision"],
            "reviewed": {"balances": True},
        },
    )
    assert response.status_code == 200, response.text
    await reading(db, late_feed, date(2027, 1, 4), "1100.00")
    await db.commit()
    assert (await record_month(db, today=date(2027, 1, 4), actor=None))["action"] == "none"
    assert (await stored(db, JAN))[brokerage.id] == D("1000.00")


async def test_a_reviewed_month_is_not_filled_even_with_no_trace_in_the_log(db, monkeypatch):
    """The change log is how the job knows someone else wrote. The review row is read as well,
    so a reviewed or closed month stays as it was confirmed even if its log rows were trimmed."""
    _, brokerage, late_feed = await _record_then_read_late(db, monkeypatch)
    db.add(
        MonthReview(
            month=JAN, balances_reviewed=True, closed_at=datetime.now(UTC), closed_by="reader"
        )
    )
    await reading(db, late_feed, date(2027, 1, 4), "1100.00")
    await db.commit()
    month = await record_month(db, today=date(2027, 1, 4), actor=None)
    assert month["action"] == "none"
    assert month["detail"] == (
        "Jan 2027 has been reviewed; late readings are left for the Monthly update."
    )
    assert (await stored(db, JAN))[brokerage.id] == D("1000.00")
    assert (await marker(db, JAN)).filled_at is None


async def test_a_closed_month_with_no_balances_is_not_recorded(db, monkeypatch):
    on(monkeypatch, JAN)
    _, _, _, _, feed, _ = await books(db)
    await reading(db, feed, JAN, "150.00")
    db.add(MonthReview(month=JAN, closed_at=datetime.now(UTC), closed_by="reader"))
    await db.commit()
    month = await record_month(db, today=JAN, actor=None)
    assert month["action"] == "none"
    assert month["detail"] == "Jan 2027 is closed; nothing was recorded."
    assert await stored(db, JAN) is None and await marker(db, JAN) is None


async def test_a_month_with_saved_spending_but_no_balances_is_still_recorded(db, monkeypatch):
    # A review row that is not a close (progress saved on another feed) does not stop the
    # first record: the month has no balances for the job to overwrite.
    on(monkeypatch, JAN)
    checking, _, _, _, feed, _ = await books(db)
    await reading(db, feed, JAN, "150.00")
    db.add(MonthReview(month=JAN, spending_reviewed=True))
    await db.commit()
    month = await record_month(db, today=JAN, actor=None)
    assert month["action"] == "recorded"
    assert (await stored(db, JAN))[checking.id] == D("150.00")


@pytest.mark.parametrize("source", ["import", "restore"])
async def test_no_late_fill_after_an_import_or_a_restore(db, monkeypatch, source):
    _, brokerage, late_feed = await _record_then_read_late(db, monkeypatch)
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
    await reading(db, late_feed, date(2027, 1, 4), "1100.00")
    await db.commit()
    assert (await record_month(db, today=date(2027, 1, 4), actor=None))["action"] == "none"
    assert (await stored(db, JAN))[brokerage.id] == D("1000.00")


# --- months the job must never change ------------------------------------------------------


async def _picture(db, month: date):
    snap = (
        await db.execute(
            select(NetWorthSnapshot)
            .where(NetWorthSnapshot.month == month)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    snap_row = None if snap is None else (snap.id, snap.month, snap.recorded_on, snap.notes)
    rows = (
        []
        if snap is None
        else sorted(
            (
                await db.execute(
                    select(
                        AccountBalance.id, AccountBalance.account_id, AccountBalance.balance
                    ).where(AccountBalance.snapshot_id == snap.id)
                )
            ).all()
        )
    )
    book = await load_review_book(db, extra_months=[month])
    await db.rollback()
    return snap_row, rows, book.months[month].input_revision


@pytest.mark.parametrize("kind", ["closed", "typed", "provisional"])
async def test_a_sync_leaves_closed_typed_and_provisional_months_byte_for_byte(
    db, monkeypatch, kind
):
    day = date(2027, 1, 2)
    on(monkeypatch, day)
    configure_plaid(monkeypatch)
    checking, savings, loan, brokerage, _, _ = await books(db)
    # The month the job would record today, already on the books three ways. (An earlier
    # month would prove nothing: the job only ever considers the product day's.)
    watched = JAN
    await snapshot(
        db,
        JAN,
        {checking.id: "140.00", brokerage.id: "1000.00"},
        recorded_on=date(2026, 12, 29) if kind == "provisional" else JAN,
    )
    if kind == "closed":
        await db.commit()
        digest = (await load_review_book(db, extra_months=[JAN])).months[JAN].input_revision
        await db.rollback()
        db.add(
            MonthReview(
                month=JAN,
                reviewed_revision=digest,
                confirmation_revision=digest,
                balances_reviewed=True,
                spending_reviewed=True,
                take_home_reviewed=True,
                closed_at=datetime(2027, 1, 1, 20, tzinfo=UTC),
            )
        )
    await db.commit()
    before = await _picture(db, watched)
    reviews_before = sorted(
        (await db.execute(select(MonthReview.month, MonthReview.closed_at))).all()
    )
    fake = FakeProviders()
    fake.install(monkeypatch)
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 155)])
    fake.plaid["access-two"] = plaid_answer("item-2", [plaid_account("b-1", 1200)])

    await run_sync(db, trigger="scheduled")
    on(monkeypatch, date(2027, 1, 4))
    await run_sync(db, trigger="scheduled")

    assert await _picture(db, watched) == before
    assert (
        sorted((await db.execute(select(MonthReview.month, MonthReview.closed_at))).all())
        == reviews_before
    )
