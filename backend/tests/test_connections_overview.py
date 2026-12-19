"""The Settings card's one read (2026-12-17 account connections spec §10.1): the providers, the
logins and their accounts, how every dashboard account updates, the counts and the runs.
Invented names and figures only."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.models import (
    AccountRule,
    AppSetting,
    BalanceReading,
    Connection,
    ConnectionAccount,
    EsppLot,
    PortfolioLink,
    PortfolioLinkPosition,
)
from app.services.connections.keys import LAST_SYNC_KEY, SYNC_RUNS_KEY
from app.services.connections.overview import load_overview
from app.services.connections.position_guards import RESTORED
from app.services.connections.position_store import PROBLEM
from app.services.connections.runs import (
    record_run,
    write_auto_record,
    write_auto_record_spending,
)
from app.services.health_checks import check_connections
from tests.connections_factories import (
    account,
    configure_plaid,
    configure_snaptrade,
    external,
    login,
    reading,
    treasury_split,
)


def run(at: str, trigger: str = "scheduled") -> dict:
    return {
        "at": at,
        "trigger": trigger,
        "ok": True,
        "duration_ms": 12,
        "connections": [],
        "month": None,
        "error": None,
    }


async def test_with_nothing_set_up_the_providers_name_what_is_missing(db):
    overview = await load_overview(db)
    assert overview.providers.plaid.model_dump() == {
        "configured": False,
        "environment": "sandbox",  # the dev default
        "items_used": 0,
        "items_limit": 10,
        "missing": ["PLAID_CLIENT_ID", "PLAID_SANDBOX_SECRET"],
    }
    assert overview.providers.snaptrade.model_dump() == {
        "configured": False,
        "missing": ["SNAPTRADE_CLIENT_ID", "SNAPTRADE_CONSUMER_KEY"],
    }
    assert overview.auto_record is True
    assert overview.auto_record_spending is True
    assert overview.connections == [] and overview.coverage == []
    assert overview.counts.model_dump() == {
        "accounts": 0,
        "synced": 0,
        "estimated": 0,
        "rule": 0,
        "manual": 0,
    }
    assert (overview.last_run, overview.runs) == (None, [])
    assert (overview.next_run_at, overview.scheduler_running) == (None, False)
    assert overview.attention == []


async def test_configured_providers_have_nothing_missing(db, monkeypatch):
    configure_plaid(monkeypatch)
    configure_snaptrade(monkeypatch)
    await write_auto_record(db, False)
    await db.commit()
    overview = await load_overview(db)
    assert overview.auto_record_spending is True  # the two switches are apart
    assert overview.providers.plaid.configured is True
    assert overview.providers.plaid.environment == "production"
    assert overview.providers.plaid.missing == []
    assert overview.providers.snaptrade.model_dump() == {"configured": True, "missing": []}
    assert overview.auto_record is False


async def test_items_used_counts_every_production_plaid_login_ever_made_here(db):
    await login(db, "item-1")
    await login(db, "item-2", status="removed")  # a removed login keeps its slot spent
    await login(db, "item-3", status="needs_reconnect")
    await login(db, "item-4", environment="sandbox")
    await login(db, "auth-1", provider="snaptrade")
    await db.commit()
    assert (await load_overview(db)).providers.plaid.items_used == 3


async def test_the_logins_leave_out_removed_ones_and_carry_their_accounts(db):
    checking = await account(db, "Everyday Checking")
    pre_tax = await account(db, "Plan Pre-tax", group="retirement")
    roth = await account(db, "Plan Roth", group="retirement")
    bank = await login(db, "item-1", person_id=None)
    await login(db, "item-2", institution="Gone Bank", status="removed")
    mapped = await external(db, bank, "a-1", mode="direct", target=checking)
    mapped.mask = "1234"
    mapped.last_balance = Decimal("1500.25")
    plan = await external(
        db,
        bank,
        "p-1",
        kind="investment",
        name="Example Plan",
        mode="split",
        members=((roth, "roth"), (pre_tax, "pre_tax")),
    )
    await db.commit()

    overview = await load_overview(db)
    assert [c.institution_name for c in overview.connections] == ["Example Bank"]
    login_out = overview.connections[0].model_dump(mode="json")
    assert set(login_out) == {
        "id",
        "provider",
        "environment",
        "institution_name",
        "person_id",
        "status",
        "status_detail",
        "consent_expires_at",
        "last_synced_at",
        "created_at",
        "accounts",
    }
    assert "secret" not in login_out
    first, second = login_out["accounts"]
    assert set(first) == {
        "id",
        "name",
        "official_name",
        "mask",
        "kind",
        "subtype",
        "currency",
        "is_gone",
        "last_balance",
        "last_balance_at",
        "mapping",
        "shares",
        "portfolio_eligible",
        "portfolio_holdings",
        "portfolio",
    }
    assert first["shares"] is None and second["shares"] is None  # a bank login counts none
    assert (first["portfolio_eligible"], first["portfolio"]) == (False, None)
    assert (first["id"], first["mask"], first["last_balance"]) == (mapped.id, "1234", "1500.25")
    assert first["mapping"] == {
        "mode": "direct",
        "account_id": checking.id,
        "invert_sign": False,
        "members": [],
        "holding_symbol": None,
        "holding_less_loan": False,
    }
    assert second["id"] == plan.id
    assert second["mapping"] == {
        "mode": "split",
        "account_id": None,
        "invert_sign": False,
        "members": [
            {"account_id": pre_tax.id, "kind": "pre_tax"},
            {"account_id": roth.id, "kind": "roth"},
        ],
        "holding_symbol": None,
        "holding_less_loan": False,
    }


async def test_coverage_names_every_active_account_in_roster_order(db, monkeypatch):
    configure_plaid(monkeypatch)
    checking = await account(db, "Everyday Checking", sort_order=1)
    plan = await account(db, "Example Plan", group="retirement", sort_order=2)
    pre_tax = await account(
        db, "Plan Pre-tax", group="retirement", sort_order=3, is_component=True, parent=plan
    )
    roth = await account(
        db, "Plan Roth", group="retirement", sort_order=4, is_component=True, parent=plan
    )
    loan = await account(db, "Car Loan", group="liability", sort_order=5)
    house = await account(db, "House", group="property", sort_order=6)
    cash = await account(db, "Cash Jar", sort_order=7)
    await account(db, "Old Savings", sort_order=0, is_active=False)
    gone = await account(db, "Old Brokerage", sort_order=8)
    sandboxed = await account(db, "Test Savings", sort_order=9)

    bank = await login(db, "item-1")
    other_bank = await login(db, "item-2", institution="Sample Bank")
    await external(db, bank, "a-1", mode="direct", target=checking)
    await external(db, other_bank, "a-2", mode="direct", target=checking)
    await external(
        db,
        bank,
        "p-1",
        kind="investment",
        mode="split",
        members=((pre_tax, "pre_tax"), (roth, "roth")),
    )
    removed = await login(db, "item-3", institution="Gone Bank", status="removed")
    await external(db, removed, "g-1", mode="direct", target=gone)
    sandbox = await login(db, "item-4", institution="Test Bank", environment="sandbox")
    await external(db, sandbox, "s-1", mode="direct", target=sandboxed)
    db.add(AccountRule(account_id=loan.id, kind="monthly_step", amount=Decimal("-50.00")))
    db.add(AccountRule(account_id=house.id, kind="carry_forward"))
    await db.commit()

    overview = await load_overview(db)
    rows = [row.model_dump(mode="json") for row in overview.coverage]
    assert set(rows[0]) == {"account_id", "mechanism", "detail", "rule"}
    assert rows == [
        {
            "account_id": checking.id,
            "mechanism": "synced",
            "detail": "Example Bank, Sample Bank",
            "rule": None,
        },
        {
            "account_id": plan.id,
            "mechanism": "derived",
            "detail": "Sum of its components",
            "rule": None,
        },
        {
            "account_id": pre_tax.id,
            "mechanism": "estimated",
            "detail": "Example Bank",
            "rule": None,
        },
        {"account_id": roth.id, "mechanism": "estimated", "detail": "Example Bank", "rule": None},
        {
            "account_id": loan.id,
            "mechanism": "rule",
            "detail": "Changes by -50.00 each month",
            "rule": {"kind": "monthly_step", "amount": "-50.00"},
        },
        {
            "account_id": house.id,
            "mechanism": "rule",
            "detail": "Stays the same",
            "rule": {"kind": "carry_forward", "amount": None},
        },
        {"account_id": cash.id, "mechanism": "manual", "detail": "Typed each month", "rule": None},
        # A removed login fills nothing, and a sandbox login never reaches production books.
        {"account_id": gone.id, "mechanism": "manual", "detail": "Typed each month", "rule": None},
        {
            "account_id": sandboxed.id,
            "mechanism": "manual",
            "detail": "Typed each month",
            "rule": None,
        },
    ]
    assert overview.counts.model_dump() == {
        "accounts": 8,  # the derived parent is left out
        "synced": 1,
        "estimated": 2,
        "rule": 2,
        "manual": 3,
    }


async def test_a_parent_whose_components_are_all_retired_is_a_row_of_its_own(db, monkeypatch):
    configure_plaid(monkeypatch)
    plan = await account(db, "Example Plan", group="retirement", sort_order=1)
    await account(
        db,
        "Plan Pre-tax",
        group="retirement",
        sort_order=2,
        is_component=True,
        parent=plan,
        is_active=False,
    )
    await db.commit()

    overview = await load_overview(db)
    assert [row.model_dump(mode="json") for row in overview.coverage] == [
        {"account_id": plan.id, "mechanism": "manual", "detail": "Typed each month", "rule": None}
    ]
    assert overview.counts.model_dump() == {
        "accounts": 1,
        "synced": 0,
        "estimated": 0,
        "rule": 0,
        "manual": 1,
    }


async def test_the_runs_are_newest_first_and_a_malformed_one_is_dropped(db):
    await record_run(db, run("2027-01-01T14:00:03+00:00"))
    await record_run(db, run("2027-01-02T14:00:03+00:00", "manual"))
    setting = await db.get(AppSetting, SYNC_RUNS_KEY)
    setting.value = {"value": [*setting.value["value"], {"at": "not a run"}]}
    await db.commit()
    overview = await load_overview(db)
    assert [r.trigger for r in overview.runs] == ["manual", "scheduled"]
    assert overview.last_run is not None and overview.last_run.trigger == "manual"
    assert overview.last_run.at == datetime(2027, 1, 2, 14, 0, 3, tzinfo=UTC)
    last = await db.get(AppSetting, LAST_SYNC_KEY)
    last.value = {"value": {"at": "garbage"}}
    await db.commit()
    assert (await load_overview(db)).last_run is None


async def test_the_spending_switch_is_read_apart_from_the_balances_one(db):
    await write_auto_record_spending(db, False)
    await db.commit()
    overview = await load_overview(db)
    assert (overview.auto_record, overview.auto_record_spending) == (True, False)


async def test_a_run_carries_the_recorders_result_and_each_logins_transactions(db):
    """Spending-from-transactions spec §9.7: the run's `spending` is the recorder's result and
    each login's `transactions` the pull's; a SnapTrade login has none."""
    spending = {
        "month": "2026-12-01",
        "action": "recorded",
        "detail": "Recorded Dec 2026 spending automatically — 3 categories from 40 transactions",
        "batch_id": "6f2b8a52-3c7e-4d1a-9f0e-0a1b2c3d4e5f",
    }
    entry = {
        "connection_id": 1,
        "provider": "plaid",
        "institution_name": "Example Bank",
        "ok": True,
        "accounts": 2,
        "error": None,
        "transactions": {"added": 4, "changed": 1, "removed": 0, "error": None},
    }
    brokerage = {
        "connection_id": 2,
        "provider": "snaptrade",
        "institution_name": "Example Brokerage",
        "ok": True,
        "accounts": 1,
        "error": None,
        "transactions": None,
    }
    record = {
        **run("2027-01-05T14:00:03+00:00"),
        "connections": [entry, brokerage],
        "spending": spending,
    }
    await record_run(db, record)
    await db.commit()
    dumped = (await load_overview(db)).model_dump(mode="json")
    assert dumped["last_run"] == dumped["runs"][0]
    assert dumped["last_run"]["spending"] == spending
    assert [c["transactions"] for c in dumped["last_run"]["connections"]] == [
        {"added": 4, "changed": 1, "removed": 0, "error": None},
        None,
    ]


async def test_a_run_recorded_before_transactions_were_read_is_still_served(db):
    """A run record written before this phase has no `spending` and no login `transactions`:
    it is served with both null, not dropped as malformed."""
    old_entry = {
        "connection_id": 1,
        "provider": "plaid",
        "institution_name": "Example Bank",
        "ok": True,
        "accounts": 2,
        "error": None,
    }
    await record_run(db, {**run("2026-12-01T14:00:03+00:00"), "connections": [old_entry]})
    await db.commit()
    overview = await load_overview(db)
    assert overview.last_run is not None and len(overview.runs) == 1
    assert overview.last_run.spending is None
    assert overview.last_run.connections[0].transactions is None
    dumped = overview.model_dump(mode="json")["last_run"]
    assert dumped["spending"] is None and dumped["connections"][0]["transactions"] is None


async def test_the_overview_prunes_dangling_references_first_and_commits_it(db, engine):
    checking = await account(db, "Everyday Checking")
    bank = await login(db, "item-1")
    row = await external(db, bank, "a-1", mode="direct", target=checking)
    row.account_id = checking.id + 500  # the account it named is gone
    db.add(AccountRule(account_id=checking.id + 501, kind="carry_forward"))
    await db.commit()

    overview = await load_overview(db)
    assert overview.connections[0].accounts[0].mapping.mode == "unmapped"
    async with async_sessionmaker(engine)() as other:
        stored = await other.get(ConnectionAccount, row.id)
        assert (stored.mapping_mode, stored.account_id) == ("unmapped", None)
        assert list((await other.execute(select(AccountRule))).scalars()) == []


async def test_attention_is_the_health_checks_list_at_the_callers_instant(db):
    """The page's notice, the sidebar's count and Data health say one list (attention.py)."""
    now = datetime(2027, 3, 10, 18, 0, tzinfo=UTC)
    read = await login(db, "item-1", institution="Example Bank")
    read.created_at = now - timedelta(days=40)
    read.last_synced_at = now - timedelta(hours=2)
    lapsing = await login(db, "item-2", institution="Sample Bank")
    lapsing.created_at = now - timedelta(days=40)
    lapsing.last_synced_at = now - timedelta(hours=2)
    lapsing.consent_expires_at = now + timedelta(days=3)
    stale = await login(db, "item-3", institution="Third Bank")
    stale.created_at = now - timedelta(days=40)
    stale.last_synced_at = now - timedelta(days=5)
    await db.commit()

    overview = await load_overview(db, now=now)
    assert overview.attention == [
        "Sample Bank's consent ends Mar 13; sign in again to renew it",
        "Third Bank was last read 5 days ago",
    ]
    check = await check_connections(db, now=now)
    assert check.count == len(overview.attention)
    assert check.detail == "; ".join(overview.attention) + "."

    # An instant at which nothing is stale or lapsing has nothing to say.
    earlier = now - timedelta(days=4)
    stale.last_synced_at = earlier - timedelta(hours=1)
    lapsing.consent_expires_at = earlier + timedelta(days=30)
    read.last_synced_at = earlier - timedelta(hours=1)
    lapsing.last_synced_at = earlier - timedelta(hours=1)
    await db.commit()
    assert (await load_overview(db, now=earlier)).attention == []


async def test_attention_is_empty_with_no_logins_whatever_the_last_run_says(db):
    await record_run(db, {**run("2027-01-02T14:00:00+00:00"), "ok": False, "error": "It stopped."})
    await db.commit()
    assert (await load_overview(db)).attention == []


# -- A split by ESPP shares (§8.5) ---------------------------------------------------------

JAN_2 = date(2027, 1, 2)


async def stock_plan(db, *, ticker: str | None = "ACME", lots=("200",), mapped: bool = True):
    """A brokerage login whose one stock plan account fills two rows by shares (or, not
    `mapped`, nothing yet), the employer's ticker, and one unsold lot per entry of `lots`."""
    espp = await account(db, "Purchase Plan Shares", group="taxable", sort_order=1)
    awards = await account(db, "Award Shares", group="taxable", sort_order=2)
    brokerage = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    row = await external(
        db,
        brokerage,
        "st-1",
        kind="investment",
        name="Stock Plan",
        mode="split" if mapped else "unmapped",
        members=((espp, "espp"), (awards, "rest")) if mapped else (),
    )
    if ticker is not None:
        db.add(AppSetting(key="espp_ticker", value={"value": ticker}))
    for index, shares in enumerate(lots):
        bought = date(2026, 2, 27) + timedelta(days=index)
        db.add(
            EsppLot(
                purchase_date=bought,
                qualifying_date=bought + timedelta(days=730),
                shares=Decimal(shares),
                subscription_price=Decimal("10"),
                purchase_fmv=Decimal("12"),
                purchase_price=Decimal("8.5"),
            )
        )
    await db.commit()
    return espp, awards, brokerage, row


def shares_of(overview) -> dict | None:
    (connection,) = overview.connections
    (listed,) = connection.accounts
    return None if listed.shares is None else listed.shares.model_dump(mode="json")


async def test_a_split_by_shares_is_covered_as_read_and_says_how(db):
    espp, awards, _, _ = await stock_plan(db)
    overview = await load_overview(db)
    assert [row.model_dump() for row in overview.coverage] == [
        {
            "account_id": espp.id,
            "mechanism": "synced",
            "detail": "Example Brokerage, split by ESPP shares",
            "rule": None,
        },
        {
            "account_id": awards.id,
            "mechanism": "synced",
            "detail": "Example Brokerage, split by ESPP shares",
            "rule": None,
        },
    ]
    assert overview.counts.model_dump() == {
        "accounts": 2,
        "synced": 2,
        "estimated": 0,
        "rule": 0,
        "manual": 0,
    }


async def test_the_overview_carries_the_employers_ticker(db):
    assert (await load_overview(db)).employer_ticker is None
    db.add(AppSetting(key="espp_ticker", value={"value": " acme "}))
    await db.commit()
    assert (await load_overview(db)).employer_ticker == "ACME"


async def test_a_brokerage_account_carries_its_newest_readings_share_arithmetic(db):
    # Shown before anything is split: the account is not mapped yet.
    _, _, _, row = await stock_plan(db, mapped=False, lots=("120.5", "79.5"))
    await reading(db, row, date(2027, 1, 1), "1.00", shares=("ACME", "1", "1.00"))
    await reading(db, row, JAN_2, "6150.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    assert shares_of(await load_overview(db)) == {
        "symbol": "ACME",
        "read_on": "2027-01-02",
        "units": "300",
        "price": "20.00",
        "lot_units": "200",
        "espp_units": "200",
        "espp_value": "4000.00",
        "rest_value": "2150.00",
        "short": False,
    }


async def test_fractional_shares_and_a_finer_price_are_written_as_they_are(db):
    _, _, _, row = await stock_plan(db, lots=("9.25",))
    await reading(db, row, JAN_2, "1234.56", shares=("ACME", "17.3333", "61.2345"))
    await db.commit()
    shares = shares_of(await load_overview(db))
    assert (shares["units"], shares["price"], shares["lot_units"], shares["espp_units"]) == (
        "17.3333",
        "61.2345",
        "9.25",
        "9.25",
    )
    assert (shares["espp_value"], shares["rest_value"]) == ("566.42", "668.14")


async def test_lots_the_account_cannot_cover_are_flagged_and_counted_to_what_it_holds(db):
    _, _, _, row = await stock_plan(db, lots=("500",))
    await reading(db, row, JAN_2, "6150.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    shares = shares_of(await load_overview(db))
    assert (shares["lot_units"], shares["espp_units"], shares["short"]) == ("500", "300", True)
    assert (shares["espp_value"], shares["rest_value"]) == ("6000.00", "150.00")


async def test_an_account_holding_none_of_the_stock_shows_everything_as_the_rest(db):
    _, _, _, row = await stock_plan(db, lots=())
    await reading(db, row, JAN_2, "150.00", shares=("ACME", "0", None))
    await db.commit()
    assert shares_of(await load_overview(db)) == {
        "symbol": "ACME",
        "read_on": "2027-01-02",
        "units": "0",
        "price": None,
        "lot_units": "0",
        "espp_units": "0",
        "espp_value": "0.00",
        "rest_value": "150.00",
        "short": False,
    }


async def test_the_figures_carry_the_stored_sign(db):
    _, _, _, row = await stock_plan(db)
    row.invert_sign = True
    await reading(db, row, JAN_2, "6150.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    shares = shares_of(await load_overview(db))
    assert (shares["espp_value"], shares["rest_value"]) == ("-4000.00", "-2150.00")


async def test_no_share_arithmetic_without_a_count_of_the_employers_stock(db):
    _, _, _, row = await stock_plan(db)
    assert shares_of(await load_overview(db)) is None  # never read
    await reading(db, row, date(2027, 1, 1), "6150.00", shares=("ACME", "300", "20.00"))
    await reading(db, row, JAN_2, "6200.00")  # the newest reading did not count the shares
    await db.commit()
    assert shares_of(await load_overview(db)) is None
    # A count of another stock (the ticker was changed since) is no count of this one.
    await reading(db, row, date(2027, 1, 3), "6200.00", shares=("OTHER", "300", "20.00"))
    await db.commit()
    assert shares_of(await load_overview(db)) is None
    # Shares with no price, and a total in another currency, cannot be divided.
    await reading(db, row, date(2027, 1, 4), "6200.00", shares=("ACME", "300", None))
    await db.commit()
    assert shares_of(await load_overview(db)) is None
    await reading(
        db, row, date(2027, 1, 5), "6200.00", currency="CAD", shares=("ACME", "300", "20.00")
    )
    await db.commit()
    assert shares_of(await load_overview(db)) is None


async def test_no_share_arithmetic_without_the_espp_ticker(db):
    _, _, _, row = await stock_plan(db, ticker=None)
    await reading(db, row, JAN_2, "6150.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    assert shares_of(await load_overview(db)) is None


async def test_a_split_by_shares_that_reads_cleanly_needs_nothing(db):
    _, _, brokerage, row = await stock_plan(db)
    now = datetime(2027, 1, 2, 18, 0, tzinfo=UTC)
    brokerage.last_synced_at = now - timedelta(hours=2)
    await reading(db, row, JAN_2, "6150.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    assert (await load_overview(db, now=now)).attention == []


async def test_attention_says_what_only_the_reader_can_mend_about_a_split_by_shares(db):
    now = datetime(2027, 1, 2, 18, 0, tzinfo=UTC)
    _, _, brokerage, row = await stock_plan(db, lots=("500",))
    brokerage.last_synced_at = now - timedelta(hours=2)
    await db.commit()

    # The newest reading did not count the shares (here: there is none at all).
    not_counted = (
        "Example Brokerage has not reported the shares in Stock Plan, so its total cannot be "
        "split by ESPP shares"
    )
    assert (await load_overview(db, now=now)).attention == [not_counted]
    await reading(db, row, date(2027, 1, 1), "6150.00")
    await db.commit()
    assert (await load_overview(db, now=now)).attention == [not_counted]

    # Counted, and the lots say more shares than the account holds.
    await reading(db, row, JAN_2, "6150.00", shares=("ACME", "300", "20.00"))
    await db.commit()
    overview = await load_overview(db, now=now)
    assert overview.attention == [
        "Example Brokerage holds fewer shares than your unsold ESPP lots; check the lots on "
        "the ESPP page and mark any you sold"
    ]
    check = await check_connections(db, now=now)
    assert check.count == 1

    # Without the ticker nothing says which stock to count.
    await db.execute(delete(AppSetting).where(AppSetting.key == "espp_ticker"))
    await db.commit()
    assert (await load_overview(db, now=now)).attention == [
        "Set the ESPP ticker in Settings: Stock Plan at Example Brokerage is split by that "
        "stock's shares"
    ]


async def test_one_days_count_that_failed_is_not_yet_the_readers_to_mend(db):
    now = datetime(2027, 1, 5, 18, 0, tzinfo=UTC)
    _, _, brokerage, row = await stock_plan(db, lots=("200",))
    brokerage.last_synced_at = now - timedelta(hours=2)
    # Counted two days ago; yesterday's and today's counts were not answered.
    await reading(db, row, date(2027, 1, 3), "6150.00", shares=("ACME", "300", "20.00"))
    await reading(db, row, date(2027, 1, 4), "6160.00")
    await reading(db, row, date(2027, 1, 5), "6170.00")
    await db.commit()
    overview = await load_overview(db, now=now)
    assert overview.attention == []
    # The page still shows the account as it was LAST read: no arithmetic for today.
    assert shares_of(overview) is None

    # A third day without one, and it is said.
    later = now + timedelta(days=1)
    await reading(db, row, date(2027, 1, 6), "6180.00")
    brokerage.last_synced_at = later - timedelta(hours=2)
    await db.commit()
    assert (await load_overview(db, now=later)).attention == [
        "Example Brokerage has not reported the shares in Stock Plan, so its total cannot be "
        "split by ESPP shares"
    ]


async def test_lots_short_two_days_ago_are_still_said_while_no_newer_count_exists(db):
    now = datetime(2027, 1, 4, 18, 0, tzinfo=UTC)
    _, _, brokerage, row = await stock_plan(db, lots=("500",))
    brokerage.last_synced_at = now - timedelta(hours=2)
    await reading(db, row, date(2027, 1, 3), "6150.00", shares=("ACME", "300", "20.00"))
    await reading(db, row, date(2027, 1, 4), "6160.00")
    await db.commit()
    assert (await load_overview(db, now=now)).attention == [
        "Example Brokerage holds fewer shares than your unsold ESPP lots; check the lots on "
        "the ESPP page and mark any you sold"
    ]


async def test_a_login_with_its_own_problem_says_only_that(db):
    now = datetime(2027, 1, 2, 18, 0, tzinfo=UTC)
    _, _, brokerage, row = await stock_plan(db, lots=("500",))
    brokerage.status = "needs_reconnect"
    await db.commit()
    assert (await load_overview(db, now=now)).attention == [
        "Example Brokerage needs you to sign in again"
    ]
    # And an account the login stopped listing has the sentence for that, not a second one.
    brokerage.status = "active"
    brokerage.last_synced_at = now - timedelta(hours=2)
    row.is_gone = True
    await db.commit()
    assert (await load_overview(db, now=now)).attention == [
        "Example Brokerage no longer lists Stock Plan, which fills a dashboard account"
    ]


async def test_an_unsplit_brokerage_account_needs_nothing_said(db):
    now = datetime(2027, 1, 2, 18, 0, tzinfo=UTC)
    _, _, brokerage, _ = await stock_plan(db, mapped=False, lots=("500",))
    brokerage.last_synced_at = now - timedelta(hours=2)
    await db.commit()
    assert (await load_overview(db, now=now)).attention == []


# --- a split by a holding (spec §8.6) --------------------------------------------------------

HELD = [("ACMT", "120.5", "100.43")]
UNREPORTED = (
    "Example Brokerage has not reported the holdings in Individual, so its total cannot be "
    "split by ACMT"
)
# A split that takes the loan out of the holding needs the cash too, and says so.
UNREPORTED_WITH_CASH = (
    "Example Brokerage has not reported the holdings and cash in Individual, so its total "
    "cannot be split by ACMT"
)


async def holding_split(db, *, less_loan: bool = False, now: datetime | None = None):
    savings, invested, row = await treasury_split(db, less_loan=less_loan)
    if now is not None:
        brokerage = await db.get(Connection, row.connection_id)
        brokerage.last_synced_at = now - timedelta(hours=2)
        await db.commit()
    return savings, invested, row


async def test_a_split_by_a_holding_covers_both_rows_as_read_by_its_symbol(db):
    savings, invested, _ = await holding_split(db)
    overview = await load_overview(db)
    assert [(c.account_id, c.mechanism, c.detail) for c in overview.coverage] == [
        (savings.id, "synced", "Example Brokerage, split by ACMT"),
        (invested.id, "synced", "Example Brokerage, split by ACMT"),
    ]
    assert overview.counts.synced == 2 and overview.counts.estimated == 0


async def test_the_mapping_carries_the_symbol_and_the_loan_choice(db):
    savings, invested, _ = await holding_split(db, less_loan=True)
    (account_out,) = (await load_overview(db)).connections[0].accounts
    assert account_out.mapping.model_dump() == {
        "mode": "split",
        "account_id": None,
        "invert_sign": False,
        "members": [
            {"account_id": savings.id, "kind": "holding"},
            {"account_id": invested.id, "kind": "rest"},
        ],
        "holding_symbol": "ACMT",
        "holding_less_loan": True,
    }
    # And the split by ESPP shares is not offered arithmetic it has no ticker for.
    assert account_out.shares is None


async def test_a_split_by_a_holding_that_divides_needs_nothing(db):
    now = datetime(2027, 1, 2, 18, 0, tzinfo=UTC)
    _, _, row = await holding_split(db, now=now)
    await reading(db, row, JAN_2, "50101.82", holdings=HELD)
    await db.commit()
    assert (await load_overview(db, now=now)).attention == []


async def test_attention_says_when_no_recent_reading_can_be_divided_by_the_holding(db):
    now = datetime(2027, 1, 2, 18, 0, tzinfo=UTC)
    _, _, row = await holding_split(db, less_loan=True, now=now)
    # No reading at all, then one without holdings, then one without the cash it needs.
    assert (await load_overview(db, now=now)).attention == [UNREPORTED_WITH_CASH]
    await reading(db, row, date(2027, 1, 1), "50000.00")
    await db.commit()
    assert (await load_overview(db, now=now)).attention == [UNREPORTED_WITH_CASH]
    await reading(db, row, JAN_2, "50101.82", holdings=HELD)
    await db.commit()
    assert (await load_overview(db, now=now)).attention == [UNREPORTED_WITH_CASH]
    check = await check_connections(db, now=now)
    assert check.count == 1
    # With the cash read, it divides.
    await db.execute(delete(BalanceReading).where(BalanceReading.connection_account_id == row.id))
    await reading(db, row, JAN_2, "50101.82", holdings=HELD, cash="-325.12")
    await db.commit()
    assert (await load_overview(db, now=now)).attention == []


async def test_one_days_holdings_that_failed_are_not_yet_the_readers_to_mend(db):
    now = datetime(2027, 1, 5, 18, 0, tzinfo=UTC)
    _, _, row = await holding_split(db, now=now)
    await reading(db, row, date(2027, 1, 3), "50101.82", holdings=HELD)
    await reading(db, row, date(2027, 1, 4), "50110.00")
    await reading(db, row, date(2027, 1, 5), "50120.00")
    await db.commit()
    assert (await load_overview(db, now=now)).attention == []
    later = now + timedelta(days=1)
    await reading(db, row, date(2027, 1, 6), "50130.00")
    brokerage = await db.get(Connection, row.connection_id)
    brokerage.last_synced_at = later - timedelta(hours=2)
    await db.commit()
    assert (await load_overview(db, now=later)).attention == [UNREPORTED]


async def test_a_reading_in_another_currency_is_not_one_the_holding_divides(db):
    now = datetime(2027, 1, 2, 18, 0, tzinfo=UTC)
    _, _, row = await holding_split(db, now=now)
    await reading(db, row, JAN_2, "50101.82", currency="CAD", holdings=HELD)
    await db.commit()
    assert (await load_overview(db, now=now)).attention == [UNREPORTED]


async def test_a_split_by_a_holding_on_a_login_with_its_own_problem_says_only_that(db):
    now = datetime(2027, 1, 2, 18, 0, tzinfo=UTC)
    _, _, row = await holding_split(db, now=now)
    brokerage = await db.get(Connection, row.connection_id)
    brokerage.status = "needs_reconnect"
    await db.commit()
    assert (await load_overview(db, now=now)).attention == [
        "Example Brokerage needs you to sign in again"
    ]
    brokerage.status = "active"
    row = await db.get(ConnectionAccount, row.id)
    row.is_gone = True
    await db.commit()
    assert (await load_overview(db, now=now)).attention == [
        "Example Brokerage no longer lists Individual, which fills a dashboard account"
    ]


async def test_a_split_by_a_holding_says_nothing_about_espp_shares(db):
    # Its `rest` member is a share kind: it must not be taken for a split by shares.
    now = datetime(2027, 1, 2, 18, 0, tzinfo=UTC)
    _, _, row = await holding_split(db, now=now)
    await reading(db, row, JAN_2, "50101.82", holdings=HELD)
    db.add(AppSetting(key="espp_ticker", value={"value": "ACME"}))
    await db.commit()
    assert (await load_overview(db, now=now)).attention == []
    await db.execute(delete(AppSetting).where(AppSetting.key == "espp_ticker"))
    await db.commit()
    assert (await load_overview(db, now=now)).attention == []


# --- links that keep Portfolio up to date (positions spec §6.6) ------------------------------


async def portfolio_link(db, brokerage, external_id: str, label: str, **values) -> PortfolioLink:
    row = await external(db, brokerage, external_id, kind="investment", name="Individual")
    link = PortfolioLink(connection_account_id=row.id, account=label, **values)
    db.add(link)
    await db.flush()
    return link


def needing_a_choice(link: PortfolioLink, symbol: str, *, left_off: bool = False):
    return PortfolioLinkPosition(
        link_id=link.id,
        part="all",
        symbol=symbol,
        cost_source="carried",
        needs_choice=True,
        left_off=left_off,
    )


async def test_attention_says_which_links_need_the_reader(db):
    now = datetime(2027, 1, 2, 18, 0, tzinfo=UTC)
    brokerage = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    brokerage.last_synced_at = now - timedelta(hours=2)
    paused = await portfolio_link(
        db, brokerage, "st-1", "Example Taxable", status="paused", paused_reason=RESTORED
    )
    await portfolio_link(db, brokerage, "st-2", "Example IRA", problem=PROBLEM)
    plan = await portfolio_link(db, brokerage, "st-3", "Example Plan")
    hsa = await portfolio_link(db, brokerage, "st-4", "Example HSA")
    await portfolio_link(db, brokerage, "st-5", "Example Fine")
    db.add_all(
        [
            # A paused link says only that it is paused.
            needing_a_choice(paused, "PLN9"),
            needing_a_choice(plan, "PLN1"),
            needing_a_choice(plan, "PLN2"),
            needing_a_choice(plan, "PLN3", left_off=True),  # left off: nothing to choose
            needing_a_choice(hsa, "PLN4"),
        ]
    )
    await db.commit()

    overview = await load_overview(db, now=now)
    assert overview.attention == [
        "Example Taxable is no longer kept up to date: The books were restored from a "
        "snapshot. Review this link to start it again",
        "Example IRA: the last read could not be applied to Portfolio",
        "2 holdings in Example Plan need a ticker to be shown as",
        "1 holding in Example HSA needs a ticker to be shown as",
    ]
    check = await check_connections(db, now=now)
    assert check.detail == "; ".join(overview.attention) + "."
    assert ".." not in check.detail  # the reason's own full stop is not doubled


async def test_a_link_of_a_removed_login_says_nothing(db):
    now = datetime(2027, 1, 2, 18, 0, tzinfo=UTC)
    working = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    working.last_synced_at = now - timedelta(hours=2)
    removed = await login(db, "auth-2", provider="snaptrade", status="removed")
    await portfolio_link(db, removed, "st-1", "Example Taxable", problem=PROBLEM)
    await portfolio_link(db, working, "st-2", "Example IRA", status="paused")
    await db.commit()
    assert (await load_overview(db, now=now)).attention == [
        "Example IRA is no longer kept up to date"
    ]


async def test_each_account_says_whether_it_can_keep_portfolio_accounts_up_to_date(db):
    """Positions spec §7.5: a SnapTrade account that is not a card or loan kind is eligible;
    its newest reading's holdings are counted, cash left out; its link is summed up."""
    bank = await login(db, "item-1")
    await external(db, bank, "a-1", kind="investment")
    brokerage = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    linked = await external(db, brokerage, "st-1", kind="investment", name="Individual")
    unread = await external(db, brokerage, "st-2", kind="investment", name="Roth")
    await external(db, brokerage, "st-3", kind="credit", name="Card")
    old = await reading(db, linked, date(2027, 1, 13), "10.00", holdings=[("ACMT", "1", "10")])
    old.holdings = None  # an older reading's list is not the one counted
    db.add(
        BalanceReading(
            connection_account_id=linked.id,
            reading_date=date(2027, 1, 14),
            balance=Decimal("370.00"),
            holdings=[
                {"symbol": "ACMT", "units": "2", "price": "10", "cost": "9"},
                {"symbol": "PLN1", "units": "10", "price": "25", "cost": None},
                {"symbol": "PLN2", "units": "10", "price": "10", "cost": None},
                {"symbol": "CASHX", "units": "50", "price": "1", "cash_equivalent": True},
            ],
        )
    )
    link = PortfolioLink(
        connection_account_id=linked.id,
        account="Example Plan",
        status="paused",
        paused_reason="Paused for a test.",
    )
    db.add(link)
    await db.flush()
    for symbol, shown_as, left_off, needs_choice in (
        ("ACMT", None, False, False),
        ("PLN1", "ACMX", False, False),
        ("PLN2", None, False, True),
        ("PLN3", "ACMV", True, False),  # left off: not on the page, not counted
    ):
        db.add(
            PortfolioLinkPosition(
                link_id=link.id,
                part="all",
                symbol=symbol,
                shown_as=shown_as,
                left_off=left_off,
                needs_choice=needs_choice,
                cost_source="carried",
            )
        )
    await db.commit()

    overview = await load_overview(db)
    plaid_row = overview.connections[0].accounts[0]
    assert (plaid_row.portfolio_eligible, plaid_row.portfolio_holdings, plaid_row.portfolio) == (
        False,
        None,
        None,
    )
    by_name = {row.name: row for row in overview.connections[1].accounts}
    assert (by_name["Card"].portfolio_eligible, by_name["Card"].portfolio) == (False, None)
    assert (by_name["Roth"].portfolio_eligible, by_name["Roth"].portfolio_holdings) == (True, None)
    assert unread.id == by_name["Roth"].id
    individual = by_name["Individual"]
    assert (individual.portfolio_eligible, individual.portfolio_holdings) == (True, 3)
    assert individual.portfolio.model_dump() == {
        "account": "Example Plan",
        "rest_account": None,
        "award_cost": "close",
        "status": "paused",
        "paused_reason": "Paused for a test.",
        "problem": None,
        "positions": 3,
        "stand_ins": ["ACMX"],
        "needs_choice": 1,
        "applied_at": None,
    }
