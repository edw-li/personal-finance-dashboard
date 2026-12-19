"""Soft references and the restore (2026-12-17 account connections spec §4, §4.7, §4.8).

The six connection tables hold plain-integer references to `accounts.id`: prune_dangling
clears the ones whose account is gone, and a restore re-checks every one by NAME, so a mapping
can never land on a different account after restoring another server's snapshot. The restore
cases run the real apply_restore over a real export, edited the way another server's ids
would differ. Invented names and figures only."""

import io
import json
import zipfile
from collections.abc import Callable
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.lifecycle.restore import RESTORE_PRESERVED_SETTINGS, apply_restore, load_snapshot
from app.models import (
    Account,
    AccountRule,
    AppSetting,
    BalanceReading,
    Connection,
    ConnectionAccount,
    ConnectionSplitMember,
    Person,
    PortfolioAccount,
    PortfolioLink,
    PortfolioLinkChange,
    PositionTransaction,
    Security,
    SyncMonth,
)
from app.services.connections.books import (
    login_person_names,
    mapped_account_names,
    prune_dangling,
    relink_after_restore,
    relink_people_after_restore,
)
from app.services.connections.keys import AUTO_RECORD_KEY, LAST_SYNC_KEY, SYNC_RUNS_KEY
from app.services.connections.position_guards import RESTORED
from app.services.snapshot import build_snapshot_zip

ACCOUNTS = (  # (id, name): the ids the create order gives them
    (1, "Everyday Checking"),
    (2, "Rainy Day Savings"),
    (3, "Example Plan Pre-tax"),
    (4, "Example Plan Roth"),
    (5, "Example Brokerage"),
    (6, "Example Plan Match"),
)


async def _accounts(db) -> None:
    for index, (account_id, name) in enumerate(ACCOUNTS):
        account = Account(
            name=name, slug=name.lower().replace(" ", "-"), group="cash", sort_order=index
        )
        db.add(account)
        await db.flush()
        assert account.id == account_id
    await db.commit()


async def _external(db, login: Connection, external_id: str, **values) -> ConnectionAccount:
    row = ConnectionAccount(
        connection_id=login.id,
        external_id=external_id,
        name=f"External {external_id}",
        kind=values.pop("kind", "depository"),
        **values,
    )
    db.add(row)
    await db.flush()
    return row


async def _links(db) -> dict[str, int]:
    """A login whose accounts fill the dashboard every way there is: two directs, a split
    across three members, an ignored and an unmapped account; plus two rules, a reading and
    a recorded month. Returns the external accounts' ids by label."""
    login = Connection(
        provider="plaid",
        environment="production",
        external_id="item-1",
        institution_name="Example Bank",
        secret="ciphertext-not-a-real-token",
    )
    db.add(login)
    await db.flush()
    checking = await _external(db, login, "chk", mapping_mode="direct", account_id=1)
    savings = await _external(db, login, "sav", mapping_mode="direct", account_id=2)
    plan = await _external(db, login, "plan", kind="investment", mapping_mode="split")
    ignored = await _external(db, login, "ign", mapping_mode="ignored")
    unmapped = await _external(db, login, "new")
    db.add_all(
        [
            ConnectionSplitMember(connection_account_id=plan.id, account_id=3, kind="pre_tax"),
            ConnectionSplitMember(connection_account_id=plan.id, account_id=4, kind="roth"),
            ConnectionSplitMember(
                connection_account_id=plan.id, account_id=6, kind="employer_match"
            ),
            AccountRule(account_id=5, kind="carry_forward"),
            AccountRule(account_id=2, kind="monthly_step", amount=Decimal("-50.00")),
            BalanceReading(
                connection_account_id=checking.id,
                reading_date=date(2027, 1, 1),
                balance=Decimal("1500.25"),
                currency="USD",
            ),
            SyncMonth(month=date(2027, 1, 1)),
        ]
    )
    await db.commit()
    return {
        "checking": checking.id,
        "savings": savings.id,
        "plan": plan.id,
        "ignored": ignored.id,
        "unmapped": unmapped.id,
    }


async def _people(db) -> dict[str, int]:
    """Two people and three logins: one each, and one that is nobody's. Returns the logins'
    ids by label."""
    first = Person(name="Alex Example", is_primary=True)
    second = Person(name="Sam Example")
    db.add_all([first, second])
    await db.flush()
    assert (first.id, second.id) == (1, 2)
    logins = {}
    for label, person_id in (("alex", 1), ("sam", 2), ("nobody", None)):
        login = Connection(
            provider="snaptrade",
            environment="production",
            external_id=f"auth-{label}",
            institution_name="Example Brokerage",
            person_id=person_id,
        )
        db.add(login)
        await db.flush()
        logins[label] = login.id
    await db.commit()
    return logins


async def _whose(db, login_id: int) -> int | None:
    return (await db.get(Connection, login_id, populate_existing=True)).person_id


async def _mapping(db, external_id: int) -> tuple[str, int | None]:
    row = await db.get(ConnectionAccount, external_id, populate_existing=True)
    return row.mapping_mode, row.account_id


async def _members(db, external_id: int) -> dict[int, str]:
    rows = await db.execute(
        select(ConnectionSplitMember.account_id, ConnectionSplitMember.kind).where(
            ConnectionSplitMember.connection_account_id == external_id
        )
    )
    return dict(rows.all())


async def _rules(db) -> dict[int, tuple[str, Decimal | None]]:
    rows = await db.execute(select(AccountRule.account_id, AccountRule.kind, AccountRule.amount))
    return {account_id: (kind, amount) for account_id, kind, amount in rows}


async def _counts(db) -> dict[str, int]:
    out = {}
    for model in (
        Connection,
        ConnectionAccount,
        ConnectionSplitMember,
        BalanceReading,
        AccountRule,
        SyncMonth,
    ):
        out[model.__tablename__] = (
            await db.execute(select(func.count()).select_from(model))
        ).scalar_one()
    return out


# ── prune_dangling ───────────────────────────────────────────────────────────────────


async def test_prune_leaves_references_to_existing_accounts_alone(db):
    await _accounts(db)
    ids = await _links(db)
    assert await prune_dangling(db) == 0
    assert await _mapping(db, ids["checking"]) == ("direct", 1)
    assert await _members(db, ids["plan"]) == {3: "pre_tax", 4: "roth", 6: "employer_match"}
    assert set(await _rules(db)) == {2, 5}


async def test_prune_clears_every_reference_to_a_deleted_account(db):
    await _accounts(db)
    ids = await _links(db)
    for account_id in (1, 3, 5):
        await db.delete(await db.get(Account, account_id))
    await db.commit()

    # The direct mapping is unmapped (1), one member is deleted (1), the rule goes (1).
    assert await prune_dangling(db) == 3
    assert await _mapping(db, ids["checking"]) == ("unmapped", None)
    assert await _mapping(db, ids["savings"]) == ("direct", 2)
    # Two members remain, so the split stands.
    assert await _mapping(db, ids["plan"]) == ("split", None)
    assert await _members(db, ids["plan"]) == {4: "roth", 6: "employer_match"}
    assert await _rules(db) == {2: ("monthly_step", Decimal("-50.00"))}


async def test_prune_unmaps_a_split_left_with_fewer_than_two_members(db):
    await _accounts(db)
    ids = await _links(db)
    for account_id in (3, 4):
        await db.delete(await db.get(Account, account_id))
    await db.commit()

    # Two members deleted, then the split unmapped with its last member removed.
    assert await prune_dangling(db) == 4
    assert await _mapping(db, ids["plan"]) == ("unmapped", None)
    assert await _members(db, ids["plan"]) == {}


async def test_prune_unmaps_a_split_by_a_holding_that_lost_a_member_and_its_symbol(db):
    await _accounts(db)
    login = Connection(
        provider="snaptrade",
        environment="production",
        external_id="auth-1",
        institution_name="Example Brokerage",
    )
    db.add(login)
    await db.flush()
    row = await _external(
        db,
        login,
        "st-1",
        kind="investment",
        mapping_mode="split",
        holding_symbol="ACMT",
        holding_less_loan=True,
    )
    db.add_all(
        [
            ConnectionSplitMember(connection_account_id=row.id, account_id=1, kind="holding"),
            ConnectionSplitMember(connection_account_id=row.id, account_id=5, kind="rest"),
        ]
    )
    await db.commit()
    await db.delete(await db.get(Account, 1))
    await db.commit()

    await prune_dangling(db)
    await db.commit()
    stored = await db.get(ConnectionAccount, row.id, populate_existing=True)
    assert (stored.mapping_mode, stored.holding_symbol, stored.holding_less_loan) == (
        "unmapped",
        None,
        False,
    )
    assert await _members(db, row.id) == {}


async def test_prune_does_not_commit(db):
    await _accounts(db)
    ids = await _links(db)
    await db.delete(await db.get(Account, 1))
    await db.commit()
    assert await prune_dangling(db) == 1
    await db.rollback()
    assert await _mapping(db, ids["checking"]) == ("direct", 1)


async def test_prune_clears_a_logins_person_who_no_longer_exists(db):
    logins = await _people(db)
    (await db.get(Connection, logins["sam"])).person_id = 99  # nobody has this id
    await db.commit()

    assert await prune_dangling(db) == 1
    assert await _whose(db, logins["alex"]) == 1
    assert await _whose(db, logins["sam"]) is None
    assert await _whose(db, logins["nobody"]) is None
    assert await prune_dangling(db) == 0


# ── mapped_account_names ─────────────────────────────────────────────────────────────


async def test_mapped_account_names_names_every_referenced_account_that_exists(db):
    await _accounts(db)
    await _links(db)
    db.add(AccountRule(account_id=99, kind="carry_forward"))  # dangling: no account 99
    await db.commit()
    assert await mapped_account_names(db) == {
        1: "Everyday Checking",
        2: "Rainy Day Savings",
        3: "Example Plan Pre-tax",
        4: "Example Plan Roth",
        5: "Example Brokerage",
        6: "Example Plan Match",
    }


async def test_relink_unmaps_a_reference_it_has_no_name_for(db):
    """An id that named no account before the restore must not land on whichever account
    the restore puts at that id."""
    await _accounts(db)
    ids = await _links(db)
    await relink_after_restore(db, {2: "Rainy Day Savings"})
    assert await _mapping(db, ids["checking"]) == ("unmapped", None)
    assert await _mapping(db, ids["savings"]) == ("direct", 2)
    assert await _mapping(db, ids["plan"]) == ("unmapped", None)
    assert await _rules(db) == {2: ("monthly_step", Decimal("-50.00"))}


async def test_login_person_names_names_every_person_a_login_belongs_to(db):
    logins = await _people(db)
    assert await login_person_names(db) == {1: "Alex Example", 2: "Sam Example"}
    (await db.get(Connection, logins["sam"])).person_id = 99
    await db.commit()
    assert await login_person_names(db) == {1: "Alex Example"}


async def test_relink_clears_a_person_it_has_no_name_for(db):
    """An id that named nobody before the restore must not land on whoever the restore puts
    at that id."""
    logins = await _people(db)
    await relink_people_after_restore(db, {1: "Alex Example"})
    assert await _whose(db, logins["alex"]) == 1
    assert await _whose(db, logins["sam"]) is None


# ── apply_restore ────────────────────────────────────────────────────────────────────


def _edited(payload: bytes, edit: Callable[[dict], None]) -> bytes:
    """A copy of an export ZIP with its JSON tables edited: how another server's book,
    holding the same accounts under other ids, would arrive."""
    src = zipfile.ZipFile(io.BytesIO(payload))
    export = json.loads(src.read("finance-export.json"))
    edit(export["tables"])
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as dst:
        for name in src.namelist():
            if name == "finance-export.json":
                dst.writestr(name, json.dumps(export))
            else:
                dst.writestr(name, src.read(name))
    return out.getvalue()


def _renumber(tables: dict, ids: dict[int, int]) -> None:
    for row in tables["accounts"]:
        row["id"] = ids.get(row["id"], row["id"])


async def _restore(db, payload: bytes, user_id: int) -> None:
    await apply_restore(
        db,
        load_snapshot(payload),
        user_id=user_id,
        actor="me@example.com",
        server_head=None,
        source_name="finance-export.zip",
        size_bytes=len(payload),
    )


async def _book(db, seeded_user) -> tuple[dict[str, int], bytes, int]:
    user_id = seeded_user.id  # read before the export expires the instance
    await _accounts(db)
    ids = await _links(db)
    snap = await build_snapshot_zip(db)
    return ids, snap.payload, user_id


async def test_a_restore_keeps_the_six_tables_and_every_mapping_whose_account_kept_its_name(
    db, seeded_user
):
    ids, payload, user_id = await _book(db, seeded_user)
    before = await _counts(db)
    assert all(before.values())

    await _restore(db, payload, user_id)
    assert await _counts(db) == before  # TRUNCATE … CASCADE never reached them
    login = (await db.execute(select(Connection))).scalar_one()
    assert login.secret == "ciphertext-not-a-real-token"
    assert await _mapping(db, ids["checking"]) == ("direct", 1)
    assert await _mapping(db, ids["savings"]) == ("direct", 2)
    assert await _mapping(db, ids["plan"]) == ("split", None)
    assert await _members(db, ids["plan"]) == {3: "pre_tax", 4: "roth", 6: "employer_match"}
    assert await _mapping(db, ids["ignored"]) == ("ignored", None)
    assert await _mapping(db, ids["unmapped"]) == ("unmapped", None)
    assert await _rules(db) == {
        2: ("monthly_step", Decimal("-50.00")),
        5: ("carry_forward", None),
    }


async def test_a_restore_follows_each_name_to_its_new_id(db, seeded_user):
    ids, payload, user_id = await _book(db, seeded_user)
    # Another server's book: the same names, the ids swapped pairwise (1<->2, 3<->4) and the
    # brokerage at a fresh id. The swaps re-point two split members onto each other's ids and
    # a rule onto an id another rule held, so nothing may be moved one row at a time.
    payload = _edited(payload, lambda tables: _renumber(tables, {1: 2, 2: 1, 3: 4, 4: 3, 5: 9}))

    await _restore(db, payload, user_id)
    assert await _mapping(db, ids["checking"]) == ("direct", 2)
    assert await _mapping(db, ids["savings"]) == ("direct", 1)
    assert await _mapping(db, ids["plan"]) == ("split", None)
    assert await _members(db, ids["plan"]) == {4: "pre_tax", 3: "roth", 6: "employer_match"}
    assert await _rules(db) == {
        1: ("monthly_step", Decimal("-50.00")),
        9: ("carry_forward", None),
    }


async def test_a_restore_unmaps_a_reference_whose_name_is_gone(db, seeded_user):
    ids, payload, user_id = await _book(db, seeded_user)

    def edit(tables: dict) -> None:
        for row in tables["accounts"]:
            # Id 1 still exists in the restored book, under another name: the mapping must
            # not stay on it. The brokerage's name is gone altogether.
            if row["id"] == 1:
                row["name"], row["slug"] = "Other Checking", "other-checking"
            if row["id"] == 5:
                row["name"], row["slug"] = "Other Brokerage", "other-brokerage"

    await _restore(db, _edited(payload, edit), user_id)
    assert await _mapping(db, ids["checking"]) == ("unmapped", None)
    assert await _mapping(db, ids["savings"]) == ("direct", 2)
    assert await _rules(db) == {2: ("monthly_step", Decimal("-50.00"))}


async def test_a_restore_unmaps_a_split_left_under_two_members(db, seeded_user):
    ids, payload, user_id = await _book(db, seeded_user)

    def drop(tables: dict) -> None:
        tables["accounts"] = [row for row in tables["accounts"] if row["id"] not in (3, 4)]

    await _restore(db, _edited(payload, drop), user_id)
    assert await _mapping(db, ids["plan"]) == ("unmapped", None)
    assert await _members(db, ids["plan"]) == {}
    assert await _mapping(db, ids["checking"]) == ("direct", 1)


async def test_a_restore_keeps_this_servers_run_records_and_restores_the_preference(
    db, seeded_user
):
    assert {LAST_SYNC_KEY, SYNC_RUNS_KEY} <= RESTORE_PRESERVED_SETTINGS
    assert AUTO_RECORD_KEY not in RESTORE_PRESERVED_SETTINGS
    user_id = seeded_user.id
    db.add_all(
        [
            AppSetting(key=AUTO_RECORD_KEY, value={"value": False}),
            AppSetting(key=LAST_SYNC_KEY, value={"at": "2027-01-01T14:00:00+00:00"}),
            AppSetting(key=SYNC_RUNS_KEY, value=[{"at": "2027-01-01T14:00:00+00:00"}]),
        ]
    )
    await db.commit()
    snap = await build_snapshot_zip(db)
    server = {
        AUTO_RECORD_KEY: {"value": True},
        LAST_SYNC_KEY: {"at": "2027-02-01T14:00:00+00:00"},
        SYNC_RUNS_KEY: [{"at": "2027-02-01T14:00:00+00:00"}],
    }
    for key, value in server.items():
        (await db.get(AppSetting, key)).value = value
    await db.commit()

    await _restore(db, snap.payload, user_id)
    stored = {s.key: s.value for s in (await db.execute(select(AppSetting))).scalars()}
    assert stored[AUTO_RECORD_KEY] == {"value": False}  # a preference: the snapshot's
    assert stored[LAST_SYNC_KEY] == server[LAST_SYNC_KEY]  # this server's job: kept
    assert stored[SYNC_RUNS_KEY] == server[SYNC_RUNS_KEY]


async def test_a_failed_restore_relinks_nothing(db, seeded_user, monkeypatch):
    ids, payload, user_id = await _book(db, seeded_user)
    payload = _edited(payload, lambda tables: _renumber(tables, {1: 2, 2: 1}))

    def explode(*args, **kwargs):
        raise RuntimeError("disk on fire")

    monkeypatch.setattr("app.lifecycle.restore.LifecycleRun", explode)
    with pytest.raises(RuntimeError, match="disk on fire"):
        await _restore(db, payload, user_id)
    await db.rollback()  # what the router does
    assert await _mapping(db, ids["checking"]) == ("direct", 1)  # same transaction, undone
    assert await _mapping(db, ids["savings"]) == ("direct", 2)


async def test_a_restore_follows_each_logins_person_to_their_new_id(db, seeded_user):
    user_id = seeded_user.id
    logins = await _people(db)
    snap = await build_snapshot_zip(db)

    def swap(tables: dict) -> None:  # another server's book: the same two people, ids swapped
        for row in tables["people"]:
            row["id"] = {1: 2, 2: 1}[row["id"]]

    await _restore(db, _edited(snap.payload, swap), user_id)
    assert await _whose(db, logins["alex"]) == 2
    assert await _whose(db, logins["sam"]) == 1
    assert await _whose(db, logins["nobody"]) is None


async def test_a_restore_clears_a_logins_person_whose_name_is_gone(db, seeded_user):
    user_id = seeded_user.id
    logins = await _people(db)
    snap = await build_snapshot_zip(db)

    def rename(tables: dict) -> None:  # id 2 still exists, under another name
        for row in tables["people"]:
            if row["id"] == 2:
                row["name"] = "Someone Else"

    await _restore(db, _edited(snap.payload, rename), user_id)
    assert await _whose(db, logins["alex"]) == 1
    assert await _whose(db, logins["sam"]) is None


# ── portfolio links (2026-12-18 portfolio positions spec §6.6) ─────────────────────────────


async def _linked_book(db, seeded_user) -> tuple[int, int, bytes]:
    """An active link keeping "Example Taxable", a paused one keeping "Example IRA", and two
    sync rows: one in the linked account, one in an account no link names any more. Returns
    the two links' ids and an export of the book."""
    login = Connection(
        provider="snaptrade",
        environment="production",
        external_id="login-1",
        institution_name="Example Brokerage",
    )
    db.add(login)
    await db.flush()
    taxable = await _external(db, login, "tax", kind="investment")
    ira = await _external(db, login, "ira", kind="investment")
    active = PortfolioLink(connection_account_id=taxable.id, account="Example Taxable")
    paused = PortfolioLink(
        connection_account_id=ira.id,
        account="Example IRA",
        status="paused",
        paused_reason="Paused earlier.",
    )
    security = Security(ticker="ACMT", name="Acme Total Market", holding_type="etf")
    db.add_all([active, paused, security])
    await db.flush()
    for index, label in enumerate(("Example Taxable", "Example Gone"), start=1):
        db.add(
            PositionTransaction(
                security_id=security.id,
                portfolio_account=PortfolioAccount(label=label),
                type="buy",
                shares=Decimal("12"),
                price=Decimal("20.5"),
                sort_index=index * 10,
                source="sync",
            )
        )
    await db.commit()
    snap = await build_snapshot_zip(db)
    return active.id, paused.id, snap.payload


async def test_a_restore_pauses_every_link_and_releases_the_rows_no_link_names(db, seeded_user):
    user_id = seeded_user.id
    active_id, paused_id, payload = await _linked_book(db, seeded_user)

    await _restore(db, payload, user_id)
    links = {
        link.id: (link.status, link.paused_reason)
        for link in (
            await db.execute(select(PortfolioLink).execution_options(populate_existing=True))
        ).scalars()
    }
    assert links == {
        active_id: ("paused", RESTORED),
        paused_id: ("paused", "Paused earlier."),  # already paused: its reason stands
    }
    lines = (await db.execute(select(PortfolioLinkChange))).scalars().all()
    assert [(line.link_id, line.kind, line.text) for line in lines] == [
        (active_id, "paused", RESTORED)
    ]
    rows = await db.execute(
        select(PortfolioAccount.label, PositionTransaction.source)
        .join(PortfolioAccount, PortfolioAccount.id == PositionTransaction.portfolio_account_id)
        .order_by(PortfolioAccount.label)
        .execution_options(populate_existing=True)
    )
    # The linked account's row is still the (paused) link's; the other became a typed row.
    assert [tuple(row) for row in rows] == [("Example Gone", "ui"), ("Example Taxable", "sync")]


ROW_FROM_BEFORE = {
    "ticker": "ACMT",
    "account": "Example Taxable",
    "type": "buy",
    "txn_date": None,
    "shares": "10.000000",
    "price": "20.0000",
    "fees": None,
    "split_factor": None,
    "notes": None,
    "source": "ui",
}


async def _book_before_a_link(db) -> tuple[int, bytes, bytes]:
    """A typed row in "Example Taxable", exported; then a link that took it over (kept in its
    `before`) and wrote its own row, exported again. Returns the link's id and both exports."""
    login = Connection(
        provider="snaptrade",
        environment="production",
        external_id="login-1",
        institution_name="Example Brokerage",
    )
    db.add(login)
    await db.flush()
    taxable = await _external(db, login, "tax", kind="investment")
    security = Security(ticker="ACMT", name="Acme Total Market", holding_type="etf")
    account = PortfolioAccount(label="Example Taxable")
    db.add_all([security, account])
    await db.flush()
    typed = PositionTransaction(
        security_id=security.id,
        portfolio_account=account,
        type="buy",
        shares=Decimal("10"),
        price=Decimal("20"),
        sort_index=10,
        source="ui",
    )
    db.add(typed)
    security_id, account_id = security.id, account.id
    await db.commit()
    before_link = (await build_snapshot_zip(db)).payload

    await db.delete(typed)
    link = PortfolioLink(
        connection_account_id=taxable.id, account="Example Taxable", before=[ROW_FROM_BEFORE]
    )
    db.add_all(
        [
            link,
            PositionTransaction(
                security_id=security_id,
                portfolio_account_id=account_id,
                type="buy",
                shares=Decimal("12"),
                price=Decimal("20.5"),
                sort_index=20,
                source="sync",
            ),
        ]
    )
    await db.commit()
    after_link = (await build_snapshot_zip(db)).payload
    return link.id, before_link, after_link


async def _before_of(db, link_id: int):
    return (await db.get(PortfolioLink, link_id, populate_existing=True)).before


async def test_a_restore_to_a_ledger_from_before_a_link_forgets_its_rows_from_before(
    db, seeded_user
):
    user_id = seeded_user.id
    link_id, before_link, _ = await _book_before_a_link(db)
    await _restore(db, before_link, user_id)
    # The restored ledger holds the typed row again; the link no longer keeps a copy of it.
    assert await _before_of(db, link_id) is None
    rows = (await db.execute(select(PositionTransaction.source))).scalars().all()
    assert rows == ["ui"]


async def test_a_restore_to_a_ledger_the_link_wrote_keeps_its_rows_from_before(db, seeded_user):
    user_id = seeded_user.id
    link_id, _, after_link = await _book_before_a_link(db)
    await _restore(db, after_link, user_id)
    assert await _before_of(db, link_id) == [ROW_FROM_BEFORE]


async def test_a_failed_restore_pauses_no_link(db, seeded_user, monkeypatch):
    user_id = seeded_user.id
    active_id, _, payload = await _linked_book(db, seeded_user)

    def explode(*args, **kwargs):
        raise RuntimeError("disk on fire")

    monkeypatch.setattr("app.lifecycle.restore.LifecycleRun", explode)
    with pytest.raises(RuntimeError, match="disk on fire"):
        await _restore(db, payload, user_id)
    await db.rollback()  # what the router does
    link = await db.get(PortfolioLink, active_id, populate_existing=True)
    assert (link.status, link.paused_reason) == ("active", None)
    assert (await db.execute(select(PortfolioLinkChange))).first() is None
