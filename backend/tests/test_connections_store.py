"""The database side of the month proposal (2026-12-17 account connections spec §8, §10.4):
which logins feed it, which reading counts, last month's snapshot, the rules, and the
contributions a split is priced with. The engine's own rules are pinned in
test_connections_proposal.py; these pin what store.py hands it. Invented figures only."""

from datetime import date

from app.limit_keys import LIMIT_401K_ELECTIVE
from app.models import AccountRule, ContributionLimit, PaycheckProfile, Person, SyncMonth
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
