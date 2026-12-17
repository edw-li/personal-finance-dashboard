"""The Settings card's one read (2026-12-17 account connections spec §10.1): the providers, the
logins and their accounts, how every dashboard account updates, the counts and the runs.
Invented names and figures only."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.models import AccountRule, AppSetting, ConnectionAccount
from app.services.connections.keys import LAST_SYNC_KEY, SYNC_RUNS_KEY
from app.services.connections.overview import load_overview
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
    }
    assert (first["id"], first["mask"], first["last_balance"]) == (mapped.id, "1234", "1500.25")
    assert first["mapping"] == {
        "mode": "direct",
        "account_id": checking.id,
        "invert_sign": False,
        "members": [],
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
