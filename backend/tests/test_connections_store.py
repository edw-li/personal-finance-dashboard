"""The database side of the month proposal (2026-12-17 account connections spec §8, §10.4):
which logins feed it, which reading counts, last month's snapshot, the rules, and the
contributions a split is priced with. The engine's own rules are pinned in
test_connections_proposal.py; these pin what store.py hands it. Invented figures only."""

from datetime import date

from app.limit_keys import LIMIT_401K_ELECTIVE
from app.models import (
    AccountRule,
    Connection,
    ContributionLimit,
    PaycheckProfile,
    Person,
    SyncMonth,
)
from app.services import clock
from app.services.connections.contributions import contributions_between
from app.services.connections.split import SplitInput, estimate_split
from app.services.connections.store import load_month_proposal
from tests.connections_factories import (
    D,
    account,
    configure_plaid,
    external,
    login,
    reading,
    snapshot,
    stock_plan,
    treasury_split,
)

DEC = date(2026, 12, 1)
JAN = date(2027, 1, 1)


def by_id(proposal) -> dict:
    return {row.account_id: row for row in proposal.rows}


async def test_nothing_linked_and_no_rule_is_inactive(db):
    checking = await account(db, "Everyday Checking")
    await snapshot(db, DEC, {checking.id: "100.00"})
    await db.commit()
    proposal = await load_month_proposal(db, JAN)
    assert proposal.active is False
    assert proposal.month == JAN
    assert proposal.prior == {checking.id: D("100.00")}
    assert proposal.stored is None
    assert proposal.recorded is None
    assert by_id(proposal)[checking.id].source == "carried"


async def test_an_unmapped_or_removed_login_is_still_inactive(db, monkeypatch):
    configure_plaid(monkeypatch)
    checking = await account(db, "Everyday Checking")
    bank = await login(db, "item-1")
    await external(db, bank, "acc-1")  # unmapped
    gone = await login(db, "item-2", status="removed")
    await external(db, gone, "acc-2", mode="direct", target=checking)
    await db.commit()
    assert (await load_month_proposal(db, JAN)).active is False


async def test_a_rule_alone_makes_it_active(db):
    checking = await account(db, "Everyday Checking")
    db.add(AccountRule(account_id=checking.id, kind="carry_forward"))
    await db.commit()
    assert (await load_month_proposal(db, JAN)).active is True


async def test_a_direct_mapping_reads_the_earliest_reading_inside_the_window(db, monkeypatch):
    configure_plaid(monkeypatch)
    checking = await account(db, "Everyday Checking", sort_order=1)
    savings = await account(db, "Rainy Day Savings", sort_order=2)
    await snapshot(db, DEC, {checking.id: "90.00", savings.id: "500.00"})
    jan = await snapshot(db, JAN, {checking.id: "95.00"})
    bank = await login(db, "item-1")
    row = await external(db, bank, "acc-1", mode="direct", target=checking)
    await reading(db, row, date(2026, 12, 31), "80.00")  # the month before: not M's
    await reading(db, row, date(2027, 1, 3), "120.50")
    await reading(db, row, date(2027, 1, 2), "110.25")
    await reading(db, row, date(2027, 1, 11), "999.00")  # past the 10th
    db.add(SyncMonth(month=JAN))
    await db.commit()

    proposal = await load_month_proposal(db, JAN)
    assert proposal.active is True
    rows = by_id(proposal)
    assert (rows[checking.id].source, rows[checking.id].value) == ("synced", D("110.25"))
    assert rows[checking.id].reading_date == date(2027, 1, 2)
    assert rows[checking.id].label == "Example Bank"
    assert (rows[savings.id].source, rows[savings.id].value) == ("carried", D("500.00"))
    assert proposal.stored == {checking.id: D("95.00")}
    assert proposal.recorded is not None and proposal.recorded.month == JAN
    assert proposal.summary == {
        "synced": 1,
        "estimated": 0,
        "rule": 0,
        "carried": 1,
        "none": 0,
        "differs": 1,
    }
    assert jan.id is not None


async def test_the_accounts_come_in_roster_order(db):
    second = await account(db, "Second", sort_order=2)
    first = await account(db, "First", sort_order=1)
    await db.commit()
    proposal = await load_month_proposal(db, JAN)
    assert [row.account_id for row in proposal.rows] == [first.id, second.id]


async def test_only_logins_of_the_servers_plaid_environment_feed_it(db, monkeypatch):
    configure_plaid(monkeypatch, "production")
    checking = await account(db, "Everyday Checking")
    sandbox = await login(db, "item-s", environment="sandbox")
    row = await external(db, sandbox, "acc-1", mode="direct", target=checking)
    await reading(db, row, JAN, "50.00")
    await db.commit()
    proposal = await load_month_proposal(db, JAN)
    assert proposal.active is False
    assert by_id(proposal)[checking.id].source == "none"


async def test_a_removed_logins_readings_never_count(db, monkeypatch):
    configure_plaid(monkeypatch)
    checking = await account(db, "Everyday Checking")
    await snapshot(db, DEC, {checking.id: "10.00"})
    gone = await login(db, "item-1", status="removed")
    row = await external(db, gone, "acc-1", mode="direct", target=checking)
    await reading(db, row, JAN, "50.00")
    await db.commit()
    assert by_id(await load_month_proposal(db, JAN))[checking.id].source == "carried"


async def test_snaptrade_logins_feed_it_whatever_the_plaid_environment(db, monkeypatch):
    configure_plaid(monkeypatch, "sandbox")
    brokerage = await account(db, "Example Brokerage")
    snap = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    row = await external(db, snap, "st-1", kind="investment", mode="direct", target=brokerage)
    await reading(db, row, JAN, "2500.50")
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert (rows[brokerage.id].source, rows[brokerage.id].value) == ("synced", D("2500.50"))


async def test_a_liability_is_stored_negative_and_two_feeds_are_summed(db, monkeypatch):
    configure_plaid(monkeypatch)
    card = await account(db, "Example Card", group="liability")
    bank = await login(db, "item-1")
    other = await login(db, "item-2", institution="Sample Bank")
    one = await external(db, bank, "c-1", kind="credit", mode="direct", target=card)
    two = await external(db, other, "c-2", kind="credit", mode="direct", target=card)
    assert one.invert_sign is True
    await reading(db, one, JAN, "120.00")
    await reading(db, two, date(2027, 1, 2), "30.50")
    await db.commit()
    row = by_id(await load_month_proposal(db, JAN))[card.id]
    assert (row.source, row.value) == ("synced", D("-150.50"))
    assert row.label == "Example Bank, Sample Bank"


async def test_a_dangling_reference_is_absent(db, monkeypatch):
    configure_plaid(monkeypatch)
    checking = await account(db, "Everyday Checking")
    bank = await login(db, "item-1")
    row = await external(db, bank, "acc-1", mode="direct")
    row.account_id = 9999  # an account that does not exist
    db.add(AccountRule(account_id=9998, kind="carry_forward"))
    await reading(db, row, JAN, "50.00")
    await db.commit()
    proposal = await load_month_proposal(db, JAN)
    assert [r.account_id for r in proposal.rows] == [checking.id]
    assert proposal.rows[0].source == "none"
    assert proposal.active is False  # a mapping or rule naming nothing links nothing


async def test_a_split_is_priced_with_the_members_persons_paycheck(db, monkeypatch):
    configure_plaid(monkeypatch)
    person = Person(name="Example Person", is_primary=True)
    db.add(person)
    await db.flush()
    db.add(
        PaycheckProfile(
            person_id=person.id,
            effective_date=date(2026, 1, 1),
            annual_salary=D("120000.00"),
            pay_periods_per_year=24,
            trad_401k_pct=D("0.10"),
            roth_401k_pct=D("0.05"),
        )
    )
    db.add(ContributionLimit(year=2026, key=LIMIT_401K_ELECTIVE, value=D("24000.00")))
    plan = await account(db, "Example Plan")
    pre = await account(
        db, "Example Plan Pre-tax", is_component=True, parent=plan, person_id=person.id
    )
    roth = await account(
        db, "Example Plan Roth", is_component=True, parent=plan, person_id=person.id
    )
    await snapshot(db, DEC, {pre.id: "8000.00", roth.id: "2000.00"}, recorded_on=date(2026, 12, 2))
    bank = await login(db, "item-1", institution="Example Plan")
    total = await external(
        db,
        bank,
        "plan-1",
        kind="investment",
        mode="split",
        members=((pre, "pre_tax"), (roth, "roth")),
    )
    await reading(db, total, date(2027, 1, 2), "11000.00")
    await db.commit()

    proposal = await load_month_proposal(db, JAN)
    rows = by_id(proposal)
    assert plan.id not in rows  # a derived parent is never proposed
    profiles = [p for p in (await db.execute(PaycheckProfile.__table__.select())).all()]
    paid = contributions_between(
        profiles,
        date(2026, 12, 2),
        date(2027, 1, 2),
        elective_limit=lambda year: D("24000.00") if year == 2026 else None,
    )
    assert paid["pre_tax"] > 0 and paid["roth"] > 0  # the paycheck reached the estimate
    expected = estimate_split(
        D("11000.00"),
        [
            SplitInput(pre.id, D("8000.00"), paid["pre_tax"]),
            SplitInput(roth.id, D("2000.00"), paid["roth"]),
        ],
    )
    assert {pre.id: rows[pre.id].value, roth.id: rows[roth.id].value} == expected
    assert {rows[pre.id].source, rows[roth.id].source} == {"estimated"}


async def test_a_missing_reading_is_named_only_while_the_window_is_open(db, monkeypatch):
    """A missing reading is true news from the 1st to the 10th of the month it is about. Before
    the month, after the window, and on every month from before the account was linked, the
    row is simply carried."""
    configure_plaid(monkeypatch)
    checking = await account(db, "Everyday Checking")
    await snapshot(db, DEC, {checking.id: "90.00"})
    bank = await login(db, "item-1")
    await external(db, bank, "acc-1", mode="direct", target=checking)
    await db.commit()

    async def note_on(day: date, month: date = JAN) -> str | None:
        monkeypatch.setattr(clock, "product_today", lambda: day)
        row = by_id(await load_month_proposal(db, month))[checking.id]
        # Carried from December's snapshot, or nothing where the month before has none.
        assert row.source == ("carried" if month == JAN else "none")
        return row.note

    waiting = "No reading yet from Example Bank"
    assert await note_on(date(2026, 12, 31)) is None  # the month has not begun
    assert await note_on(date(2027, 1, 1)) == waiting
    assert await note_on(date(2027, 1, 10)) == waiting
    assert await note_on(date(2027, 1, 11)) is None  # the window has shut
    assert await note_on(date(2027, 1, 5), month=DEC) is None  # a month already past
    assert await note_on(date(2027, 1, 5), month=date(2027, 2, 1)) is None  # one to come


# -- A split by ESPP shares (§8.5) ---------------------------------------------------------


async def test_a_split_by_shares_values_the_unsold_lots_at_the_readings_price(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    espp, awards, row = await stock_plan(
        db,
        lots=[
            (date(2026, 2, 27), "120.5", None),
            (date(2026, 8, 31), "79.5", None),
            (date(2025, 8, 29), "50", date(2026, 3, 2)),  # sold long before: not held
        ],
    )
    await reading(db, row, date(2027, 1, 2), "6150.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    proposal = await load_month_proposal(db, JAN)
    rows = by_id(proposal)
    assert proposal.active is True
    # 200 unsold lot shares x 20.00; the other 100 shares and 150.00 of cash are the rest.
    assert (rows[espp.id].source, rows[espp.id].value) == ("synced", D("4000.00"))
    assert (rows[awards.id].source, rows[awards.id].value) == ("synced", D("2150.00"))
    assert rows[espp.id].reading_date == rows[awards.id].reading_date == date(2027, 1, 2)
    assert rows[espp.id].label == "Example Brokerage"
    assert rows[espp.id].note is None and rows[awards.id].note is None
    assert proposal.summary["synced"] == 2 and proposal.summary["estimated"] == 0


async def test_the_lots_counted_are_those_held_on_the_readings_day(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    espp, awards, row = await stock_plan(
        db,
        lots=[
            (date(2026, 2, 27), "100", None),
            (date(2026, 8, 31), "40", date(2027, 1, 2)),  # sold on the reading's day: held
            (date(2025, 8, 29), "30", date(2027, 1, 1)),  # sold the day before: gone
            (date(2027, 1, 2), "20", None),  # bought on the reading's day: held
            (date(2027, 1, 3), "10", None),  # bought after it: not yet
        ],
    )
    await reading(db, row, date(2027, 1, 2), "6150.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert rows[espp.id].value == D("3200.00")  # 160 shares
    assert rows[awards.id].value == D("2950.00")


async def test_a_split_by_shares_uses_the_earliest_reading_that_counted_the_shares(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 5))
    espp, awards, row = await stock_plan(db, lots=[(date(2026, 2, 27), "200", None)])
    await reading(db, row, date(2027, 1, 1), "6000.00")  # read before the count was stored
    await reading(db, row, date(2027, 1, 3), "6150.00", shares=("ACME", "300", "20.00"))
    await reading(db, row, date(2027, 1, 4), "9999.00", shares=("ACME", "400", "21.00"))
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert (rows[espp.id].value, rows[espp.id].reading_date) == (D("4000.00"), date(2027, 1, 3))
    assert rows[awards.id].value == D("2150.00")


async def test_a_count_of_another_stock_is_no_count(db, monkeypatch):
    # The ESPP ticker was changed after the reading was stored: its count is of the old one.
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    espp, awards, row = await stock_plan(db, lots=[(date(2026, 2, 27), "200", None)])
    await snapshot(db, DEC, {espp.id: "10.00", awards.id: "20.00"})
    await reading(db, row, date(2027, 1, 2), "6150.00", shares=("OTHER", "300", "20.00"))
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    said = "The Example Brokerage total could not be split across its accounts this month"
    assert (rows[espp.id].source, rows[espp.id].value, rows[espp.id].note) == (
        "carried",
        D("10.00"),
        said,
    )
    assert (rows[awards.id].source, rows[awards.id].note) == ("carried", said)


async def test_without_the_espp_ticker_a_split_by_shares_has_no_count(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    espp, awards, row = await stock_plan(db, ticker=None, lots=[(date(2026, 2, 27), "200", None)])
    await reading(db, row, date(2027, 1, 2), "6150.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert [rows[espp.id].source, rows[awards.id].source] == ["none", "none"]
    assert "could not be split" in rows[espp.id].note


async def test_lots_the_account_cannot_cover_are_said(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    espp, awards, row = await stock_plan(db, lots=[(date(2026, 2, 27), "500", None)])
    await reading(db, row, date(2027, 1, 2), "6150.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert (rows[espp.id].value, rows[awards.id].value) == (D("6000.00"), D("150.00"))
    assert "fewer shares than your unsold ESPP lots" in rows[espp.id].note


async def test_a_split_by_shares_left_with_one_member_gives_no_figure(db, monkeypatch):
    # Its other account was deleted and the prune has not run yet: half a split by shares
    # is not a split, and never an estimate of the whole total into the row that is left.
    from sqlalchemy import delete

    from app.models import Account

    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    espp, awards, row = await stock_plan(db, lots=[(date(2026, 2, 27), "200", None)])
    await snapshot(db, DEC, {espp.id: "10.00", awards.id: "20.00"})
    await reading(db, row, date(2027, 1, 2), "6150.00", shares=("ACME", "300", "20.00"))
    await db.execute(delete(Account).where(Account.id == espp.id))
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert espp.id not in rows
    assert (rows[awards.id].source, rows[awards.id].value) == ("carried", D("20.00"))
    assert "could not be split" in rows[awards.id].note


# -- A split by a holding (§8.6) -----------------------------------------------------------

UNSPLIT = "The Example Brokerage total could not be split across its accounts this month"
HELD = [("ACMT", "120.5", "100.43"), ("ACME", "300", "20.00")]


async def test_a_split_by_a_holding_gives_both_rows_from_one_reading(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    savings, invested, row = await treasury_split(db)
    await reading(db, row, date(2027, 1, 2), "50101.82", holdings=HELD, cash="-325.12")
    await db.commit()
    proposal = await load_month_proposal(db, JAN)
    rows = by_id(proposal)
    assert proposal.active is True
    assert (rows[savings.id].source, rows[savings.id].value) == ("synced", D("12101.82"))
    assert (rows[invested.id].source, rows[invested.id].value) == ("synced", D("38000.00"))
    assert rows[savings.id].reading_date == rows[invested.id].reading_date == date(2027, 1, 2)
    assert rows[savings.id].label == rows[invested.id].label == "Example Brokerage"
    assert rows[savings.id].group == rows[invested.id].group == row.id
    assert rows[savings.id].note is None and rows[invested.id].note is None
    assert proposal.summary["synced"] == 2 and proposal.summary["estimated"] == 0


async def test_the_loan_comes_out_of_the_holdings_row_when_the_split_says_so(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    savings, invested, row = await treasury_split(db, less_loan=True)
    await reading(db, row, date(2027, 1, 2), "50101.82", holdings=HELD, cash="-325.12")
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert (rows[savings.id].value, rows[invested.id].value) == (D("11776.70"), D("38325.12"))


async def test_the_sign_is_applied_after_the_division(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    savings, invested, row = await treasury_split(db, invert_sign=True)
    await reading(db, row, date(2027, 1, 2), "50101.82", holdings=HELD)
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert (rows[savings.id].value, rows[invested.id].value) == (D("-12101.82"), D("-38000.00"))


async def test_a_split_by_a_holding_uses_the_earliest_reading_it_can_divide(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 6))
    savings, invested, row = await treasury_split(db, less_loan=True)
    await reading(db, row, date(2027, 1, 1), "50000.00")  # read before the holdings were
    await reading(db, row, date(2027, 1, 2), "50050.00", holdings=HELD)  # no cash figure
    await reading(db, row, date(2027, 1, 3), "50101.82", holdings=HELD, cash="-325.12")
    await reading(db, row, date(2027, 1, 4), "99999.00", holdings=HELD, cash="0")
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert (rows[savings.id].value, rows[savings.id].reading_date) == (
        D("11776.70"),
        date(2027, 1, 3),
    )
    assert rows[invested.id].value == D("38325.12")


async def test_holdings_never_read_give_no_figures_and_say_so(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    savings, invested, row = await treasury_split(db)
    await snapshot(db, DEC, {savings.id: "10.00", invested.id: "20.00"})
    await reading(db, row, date(2027, 1, 2), "50101.82")
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert (rows[savings.id].source, rows[savings.id].value, rows[savings.id].note) == (
        "carried",
        D("10.00"),
        UNSPLIT,
    )
    assert (rows[invested.id].source, rows[invested.id].note) == ("carried", UNSPLIT)


async def test_holdings_that_hold_none_of_the_symbol_say_so_on_its_row(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    savings, invested, row = await treasury_split(db, symbol="ZZZZ")
    await reading(db, row, date(2027, 1, 2), "50101.82", holdings=HELD)
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert (rows[savings.id].value, rows[savings.id].note) == (
        D("0.00"),
        "Example Brokerage holds no ZZZZ",
    )
    assert (rows[invested.id].value, rows[invested.id].note) == (D("50101.82"), None)


async def test_a_split_by_a_holding_left_with_one_member_gives_no_figure(db, monkeypatch):
    from sqlalchemy import delete

    from app.models import Account

    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    savings, invested, row = await treasury_split(db)
    await snapshot(db, DEC, {savings.id: "10.00", invested.id: "20.00"})
    await reading(db, row, date(2027, 1, 2), "50101.82", holdings=HELD)
    await db.execute(delete(Account).where(Account.id == savings.id))
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert savings.id not in rows
    # Only `rest` is left, which alone would read as half a split by shares: the stored
    # symbol keeps it a split by a holding, and either way no figure is made.
    assert (rows[invested.id].source, rows[invested.id].value, rows[invested.id].note) == (
        "carried",
        D("20.00"),
        UNSPLIT,
    )


async def test_a_split_by_a_holding_beside_an_espp_split_leaves_it_alone(db, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 3))
    espp, awards, plan = await stock_plan(db, lots=[(date(2026, 2, 27), "200", None)])
    await reading(db, plan, date(2027, 1, 2), "6150.00", shares=("ACME", "300", "20.00"))
    savings = await account(db, "Treasury Savings", sort_order=3)
    invested = await account(db, "Brokerage Investments", group="taxable", sort_order=4)
    other = await external(
        db,
        await db.get(Connection, plan.connection_id),
        "st-2",
        kind="investment",
        mode="split",
        members=((savings, "holding"), (invested, "rest")),
        name="Individual",
        holding_symbol="ACMT",
    )
    await reading(db, other, date(2027, 1, 2), "50101.82", holdings=HELD)
    await db.commit()
    rows = by_id(await load_month_proposal(db, JAN))
    assert [rows[i].value for i in (espp.id, awards.id, savings.id, invested.id)] == [
        D("4000.00"),
        D("2150.00"),
        D("12101.82"),
        D("38000.00"),
    ]
