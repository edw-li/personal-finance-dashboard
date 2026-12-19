"""Portfolio › Manage › Positions over HTTP (2026-12-18 portfolio positions spec §8): the list of
every holding grouped by Portfolio account, a linked holding's settings and figures, and the
removal of one the brokerage no longer lists. Invented names and figures only."""

from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

import pytest
from sqlalchemy import select, update

from app.models import (
    AppSetting,
    BalanceReading,
    Connection,
    EsppLot,
    LatestPrice,
    Person,
    PortfolioAccount,
    PortfolioLink,
    PortfolioLinkChange,
    PortfolioLinkPosition,
    PositionTransaction,
    Security,
)
from app.services import clock
from app.services.connections import sync
from app.services.connections.position_store import apply_link, record_change
from app.services.portfolio_calc import fold_transactions
from tests import connections_factories as cf

D = Decimal
BASE = "/api/v1/portfolio/positions"
TODAY = date(2026, 12, 14)
YESTERDAY = TODAY - timedelta(days=1)
TAXABLE = "Example Taxable"
PLAN = "Example Plan"
TYPED = "Example Typed"
ESPP = "Example ESPP"
AWARDS = "Example Awards"
INSTITUTION = "Example Brokerage"

ANSWER_KEYS = {"groups", "changes"}
GROUP_KEYS = {
    "account",
    "portfolio_account_id",
    "link",
    "holdings",
    "left_off",
    "cost_basis",
    "left_out",
    "rows",
}
LINK_KEYS = {
    "connection_account_id",
    "institution",
    "account_name",
    "role",
    "status",
    "read_at",
    "detail",
}
ROW_KEYS = {
    "key",
    "kind",
    "position_id",
    "security_id",
    "ticker",
    "name",
    "shares",
    "avg_cost",
    "cost_basis",
    "source",
    "cost_source",
    "left_off",
    "needs_choice",
    "missing_since",
    "priced_by_read",
    "follows",
    "own_shares",
    "own_cost",
    "stands_for",
    "held",
    "lot_units",
    "last_change",
    "transactions",
}
CHANGE_KEYS = {"id", "at", "account", "ticker", "kind", "text", "detail"}
TRANSACTION_KEYS = {
    "id",
    "security_id",
    "account",
    "type",
    "txn_date",
    "shares",
    "price",
    "fees",
    "split_factor",
    "sort_index",
    "source",
    "notes",
}


@pytest.fixture(autouse=True)
def _today(monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: TODAY)


# --- set-up ------------------------------------------------------------------------------------


def held(
    symbol: str,
    units: str | None,
    price: str | None,
    cost: str | None = None,
    *,
    exchange: str | None = "XNAS",
    name: str | None = None,
    cash_equivalent: bool = False,
) -> dict:
    """One stored holdings entry (positions spec §4.5)."""
    return {
        "symbol": symbol,
        "name": name,
        "units": units,
        "price": price,
        "cost": cost,
        "cash_equivalent": cash_equivalent,
        "kind": "etf" if exchange else "other",
        "exchange": exchange,
    }


async def read(
    db, row, entries: list[dict], *, day: date = TODAY, at: datetime | None = None
) -> None:
    """`day`'s reading of `row`, fetched now unless `at` says when: the balance is what the
    entries are worth, so it is whole."""
    worth = sum((D(e["units"]) * D(e["price"]) for e in entries if e["units"] and e["price"]), D(0))
    db.add(
        BalanceReading(
            connection_account_id=row.id,
            reading_date=day,
            balance=worth.quantize(D("0.01")),
            currency="USD",
            holdings=entries,
            **({} if at is None else {"fetched_at": at}),
        )
    )
    await db.commit()


async def portfolio_account(db, label: str, person_id: int | None = None) -> PortfolioAccount:
    row = PortfolioAccount(label=label, person_id=person_id)
    db.add(row)
    await db.commit()
    return row


async def linked(
    db,
    account: str,
    *,
    rest_account: str | None = None,
    award_cost: str = "close",
    external_id: str = "st-1",
    name: str = "Individual",
) -> tuple[PortfolioLink, object]:
    """A SnapTrade account linked to `account` (no reading yet)."""
    connection = await db.scalar(select(Connection).where(Connection.external_id == "auth-1"))
    if connection is None:
        connection = await cf.login(db, "auth-1", provider="snaptrade", institution=INSTITUTION)
    row = await cf.external(db, connection, external_id, kind="investment", name=name)
    link = PortfolioLink(
        connection_account_id=row.id,
        account=account,
        rest_account=rest_account,
        award_cost=award_cost,
    )
    db.add(link)
    await db.commit()
    return link, row


async def apply(db, link, *, today: date = TODAY) -> None:
    fresh = await db.get(PortfolioLink, link.id, populate_existing=True)
    await apply_link(db, fresh, today=today, now=datetime.now(UTC), lapse=False)
    await db.commit()


async def security(
    db, ticker: str, *, price: str | None = None, source: str = "yfinance", manual: bool = False
) -> Security:
    row = Security(
        ticker=ticker,
        name=f"{ticker} Fund",
        holding_type="private" if manual else "etf",
        is_manual_priced=manual,
    )
    db.add(row)
    await db.flush()
    if price is not None:
        db.add(
            LatestPrice(
                security_id=row.id,
                price=D(price),
                quoted_at=datetime(2026, 12, 13, tzinfo=UTC),
                source=source,
            )
        )
    await db.commit()
    return row


async def remember(db, link, part: str, symbol: str, **values) -> PortfolioLinkPosition:
    position = PortfolioLinkPosition(
        link_id=link.id, part=part, symbol=symbol, cost_source="carried", **values
    )
    db.add(position)
    await db.commit()
    return position


async def typed(
    db,
    account: PortfolioAccount,
    sec: Security,
    shares: str,
    price: str,
    *,
    kind: str = "buy",
    on: date | None = None,
    sort_index: int = 10,
) -> PositionTransaction:
    txn = PositionTransaction(
        security_id=sec.id,
        portfolio_account=account,
        type=kind,
        txn_date=on,
        shares=D(shares),
        price=D(price),
        sort_index=sort_index,
        source="ui",
    )
    db.add(txn)
    await db.commit()
    return txn


async def position_of(db, link, symbol: str, part: str = "all") -> PortfolioLinkPosition:
    return await db.scalar(
        select(PortfolioLinkPosition)
        .where(
            PortfolioLinkPosition.link_id == link.id,
            PortfolioLinkPosition.part == part,
            PortfolioLinkPosition.symbol == symbol,
        )
        .execution_options(populate_existing=True)
    )


async def folded(db, label: str) -> dict[str, tuple[Decimal, Decimal]]:
    """The fold of every row in `label`: ticker -> (shares, cost basis to the cent, half up as
    Holdings rounds it)."""
    txns = list(
        (
            await db.execute(
                select(PositionTransaction)
                .join(
                    PortfolioAccount,
                    PortfolioAccount.id == PositionTransaction.portfolio_account_id,
                )
                .where(PortfolioAccount.label == label)
                .execution_options(populate_existing=True)
            )
        ).scalars()
    )
    tickers = dict((await db.execute(select(Security.id, Security.ticker))).tuples().all())
    return {
        tickers[pos.security_id]: (
            pos.shares,
            pos.cost_basis.quantize(D("0.01"), rounding=ROUND_HALF_UP),
        )
        for pos in fold_transactions(txns).values()
        if pos.shares > 0
    }


async def set_lines(db, link) -> list[tuple]:
    rows = await db.execute(
        select(PortfolioLinkChange)
        .where(PortfolioLinkChange.link_id == link.id, PortfolioLinkChange.kind == "set")
        .order_by(PortfolioLinkChange.id)
    )
    return [(c.ticker, c.text, c.detail) for c in rows.scalars()]


async def taxable_setup(db):
    """A taxable account read on two days: ACMT reported; PLN1 a plan fund shown as ACMX with
    its cost carried; PLN2 a plan fund whose symbol a quote-fed security has (needs a choice);
    ACMO left off; ACMY listed on the first day only (missing since today); CASHX the cash."""
    await security(db, "ACMX", price="50.00")
    await security(db, "PLN2", price="10.00")
    link, row = await linked(db, TAXABLE)
    await remember(
        db,
        link,
        "all",
        "PLN1",
        shown_as="ACMX",
        carried_cost=D("1350.00"),
        carried_units=D("100"),
    )
    await remember(db, link, "all", "ACMO", left_off=True)
    first = [
        held("ACMT", "12", "25.00", "20.5"),
        held("PLN1", "100", "15.00", exchange=None, name="Example Plan Fund One"),
        held("PLN2", "5", "10.00", exchange=None, name="Example Plan Fund Two"),
        held("ACMO", "3", "40.00", "40"),
        held("ACMY", "2", "10.00", "9"),
        held("CASHX", "250", "1.00", name="Core Money Market", cash_equivalent=True),
    ]
    await read(db, row, first, day=YESTERDAY)
    await apply(db, link, today=YESTERDAY)
    await read(db, row, [entry for entry in first if entry["symbol"] != "ACMY"])
    await apply(db, link)
    return link, row


async def answer(auth_client, owner: str | None = None) -> dict:
    url = BASE if owner is None else f"{BASE}?owner={owner}"
    resp = await auth_client.get(url)
    assert resp.status_code == 200, resp.text
    return resp.json()


def group_of(body: dict, label: str) -> dict:
    (found,) = [g for g in body["groups"] if g["account"] == label]
    return found


def row_of(group: dict, key: str, value) -> dict:
    (found,) = [r for r in group["rows"] if r[key] == value]
    return found


# --- the session ---------------------------------------------------------------------------


async def test_every_route_needs_a_session(client):
    assert (await client.get(BASE)).status_code == 401
    assert (await client.patch(f"{BASE}/1", json={})).status_code == 401
    assert (await client.delete(f"{BASE}/1")).status_code == 401


# --- GET -----------------------------------------------------------------------------------


async def test_empty_books_answer_no_groups_and_no_changes(auth_client):
    body = await answer(auth_client)
    assert body == {"groups": [], "changes": []}


async def test_a_typed_account_is_its_fold_one_line_per_security_held(auth_client, db):
    account = await portfolio_account(db, TYPED)
    acmt = await security(db, "ACMT")
    acmx = await security(db, "ACMX")
    sold = await security(db, "ACMO")
    single = await typed(db, account, acmt, "10", "20", sort_index=10)
    bought = await typed(db, account, acmx, "8", "25", on=date(2026, 3, 2), sort_index=20)
    sale = await typed(
        db, account, acmx, "2", "30", kind="sell", on=date(2026, 6, 1), sort_index=30
    )
    await typed(db, account, sold, "1", "5", sort_index=40)
    await typed(db, account, sold, "1", "6", kind="sell", on=date(2026, 7, 1), sort_index=50)
    # An account whose every holding was sold has no line to show, so no group.
    empty = await portfolio_account(db, "Example Closed")
    await typed(db, empty, sold, "1", "5", sort_index=60)
    await typed(db, empty, sold, "1", "6", kind="sell", sort_index=70)

    body = await answer(auth_client)
    assert set(body) == ANSWER_KEYS
    assert [g["account"] for g in body["groups"]] == [TYPED]
    group = body["groups"][0]
    assert set(group) == GROUP_KEYS
    assert group["portfolio_account_id"] == account.id
    assert group["link"] is None
    assert (group["holdings"], group["left_off"], group["cost_basis"]) == (2, 0, "350.00")
    assert group["left_out"] == []
    assert [r["ticker"] for r in group["rows"]] == ["ACMT", "ACMX"]
    first, second = group["rows"]
    assert set(first) == ROW_KEYS
    assert first == {
        "key": f"t{account.id}-{acmt.id}",
        "kind": "typed",
        "position_id": None,
        "security_id": acmt.id,
        "ticker": "ACMT",
        "name": "ACMT Fund",
        "shares": "10.000000",
        "avg_cost": "20.0000",
        "cost_basis": "200.00",
        "source": "typed",
        "cost_source": "typed",
        "left_off": False,
        "needs_choice": False,
        "missing_since": None,
        "priced_by_read": False,
        "follows": None,
        "own_shares": None,
        "own_cost": None,
        "stands_for": None,
        "held": None,
        "lot_units": None,
        "last_change": None,
        "transactions": [
            {
                "id": single.id,
                "security_id": acmt.id,
                "account": TYPED,
                "type": "buy",
                "txn_date": None,
                "shares": "10.000000",
                "price": "20.0000",
                "fees": None,
                "split_factor": None,
                "sort_index": 10,
                "source": "ui",
                "notes": None,
            }
        ],
    }
    assert set(first["transactions"][0]) == TRANSACTION_KEYS
    assert (second["shares"], second["avg_cost"], second["cost_basis"]) == (
        "6.000000",
        "25.0000",
        "150.00",
    )
    assert [t["id"] for t in second["transactions"]] == [bought.id, sale.id]
    assert body["changes"] == []


async def test_a_linked_account_shows_every_position_it_remembers(auth_client, db):
    link, row = await taxable_setup(db)
    body = await answer(auth_client)
    group = group_of(body, TAXABLE)
    taxable = await db.scalar(select(PortfolioAccount).where(PortfolioAccount.label == TAXABLE))
    assert group["portfolio_account_id"] == taxable.id
    assert set(group["link"]) == LINK_KEYS
    assert group["link"]["connection_account_id"] == row.id
    assert group["link"]["institution"] == INSTITUTION
    assert group["link"]["account_name"] == "Individual"
    assert (group["link"]["role"], group["link"]["status"], group["link"]["detail"]) == (
        "account",
        "current",
        None,
    )
    assert group["link"]["read_at"] is not None
    # Rows in ticker order; the one needing a choice sorts by its symbol.
    assert [r["ticker"] or r["key"] for r in group["rows"]] == [
        "ACMO",
        "ACMT",
        "ACMX",
        "ACMY",
        f"p{(await position_of(db, link, 'PLN2')).id}",
    ]

    acmt = row_of(group, "ticker", "ACMT")
    assert set(acmt) == ROW_KEYS
    position = await position_of(db, link, "ACMT")
    assert acmt["key"] == f"p{position.id}"
    assert (acmt["kind"], acmt["position_id"], acmt["source"], acmt["cost_source"]) == (
        "linked",
        position.id,
        "reported",
        "reported",
    )
    assert (acmt["shares"], acmt["avg_cost"], acmt["cost_basis"]) == (
        "12.000000",
        "20.5000",
        "246.00",
    )
    assert acmt["follows"] == {"shares": "12.000000", "avg_cost": "20.5000", "cost": "246.00"}
    assert acmt["stands_for"] is None and acmt["transactions"] == []
    assert acmt["priced_by_read"] is True  # ACMT had no price: the read wrote one
    assert acmt["last_change"]["text"] == "Added: 12 shares at $20.50"
    assert set(acmt["last_change"]) == {"at", "text", "detail"}

    stand_in = row_of(group, "ticker", "ACMX")
    assert (stand_in["source"], stand_in["cost_source"]) == ("stand_in", "carried")
    assert stand_in["name"] == "ACMX Fund"
    assert stand_in["stands_for"] == {
        "symbol": "PLN1",
        "name": "Example Plan Fund One",
        "units": "100.000000",
        "price": "15.0000",
        "quote": "50.0000",
    }
    assert (stand_in["shares"], stand_in["cost_basis"]) == ("30.000000", "1350.00")
    assert stand_in["priced_by_read"] is False

    left_off = row_of(group, "ticker", "ACMO")
    assert left_off["left_off"] is True
    assert (left_off["shares"], left_off["avg_cost"], left_off["cost_basis"]) == (None,) * 3
    assert left_off["follows"] == {"shares": "3.000000", "avg_cost": "40.0000", "cost": "120.00"}

    choice = [r for r in group["rows"] if r["needs_choice"]][0]
    assert (choice["ticker"], choice["security_id"], choice["shares"], choice["follows"]) == (
        None,
        None,
        None,
        None,
    )
    assert choice["name"] == "Example Plan Fund Two"

    missing = row_of(group, "ticker", "ACMY")
    assert missing["missing_since"] == TODAY.isoformat()
    assert (missing["shares"], missing["cost_basis"]) == ("2.000000", "18.00")

    # On the page: ACMT, ACMX, ACMY. Left off: ACMO. PLN2 has no row to count.
    assert (group["holdings"], group["left_off"], group["cost_basis"]) == (3, 1, "1614.00")
    assert group["left_out"] == [
        {"symbol": "CASHX", "name": "Core Money Market", "value": "250.00"}
    ]
    assert all(set(c) == CHANGE_KEYS for c in body["changes"])
    assert body["changes"][0]["account"] == TAXABLE


async def test_typed_and_linked_lines_share_one_group(auth_client, db):
    link, _ = await taxable_setup(db)
    taxable = await db.scalar(select(PortfolioAccount).where(PortfolioAccount.label == TAXABLE))
    acmb = await security(db, "ACMB")
    await typed(db, taxable, acmb, "4", "10", sort_index=999_990)
    group = group_of(await answer(auth_client), TAXABLE)
    assert [r["ticker"] for r in group["rows"]][:3] == ["ACMB", "ACMO", "ACMT"]
    typed_line = row_of(group, "ticker", "ACMB")
    assert (typed_line["kind"], typed_line["key"]) == ("typed", f"t{taxable.id}-{acmb.id}")
    assert (group["holdings"], group["cost_basis"]) == (4, "1654.00")


async def test_an_awards_link_is_two_groups_divided_by_the_espp_lots(auth_client, db):
    db.add(AppSetting(key="espp_ticker", value={"value": "ACME"}))
    await security(db, "ACME", price="20.00")
    for bought, shares, price, sold in (
        (date(2026, 6, 30), "10", "8.5", None),
        (date(2026, 9, 30), "5", "9", None),
        (date(2026, 3, 31), "7", "8", date(2026, 9, 1)),  # sold before today
    ):
        db.add(
            EsppLot(
                purchase_date=bought,
                qualifying_date=bought + timedelta(days=730),
                shares=D(shares),
                subscription_price=D(price),
                purchase_fmv=D("12"),
                purchase_price=D(price),
                sold_date=sold,
            )
        )
    await db.commit()
    link, row = await linked(db, ESPP, rest_account=AWARDS, award_cost="none", name="Stock Plan")
    await read(
        db,
        row,
        [
            held("ACME", "40", "20.00"),
            held("CASHX", "30", "1.00", name="Core Money Market", cash_equivalent=True),
        ],
    )
    await apply(db, link)

    body = await answer(auth_client)
    assert [g["account"] for g in body["groups"]] == [AWARDS, ESPP]
    espp, awards = group_of(body, ESPP), group_of(body, AWARDS)
    assert (espp["link"]["role"], awards["link"]["role"]) == ("espp", "rest")
    assert espp["left_out"] == []
    assert awards["left_out"] == [
        {"symbol": "CASHX", "name": "Core Money Market", "value": "30.00"}
    ]
    (espp_row,) = espp["rows"]
    (rest_row,) = awards["rows"]
    assert (espp_row["source"], espp_row["cost_source"]) == ("espp", "lots")
    assert (espp_row["shares"], espp_row["cost_basis"]) == ("15.000000", "130.00")
    assert (rest_row["source"], rest_row["cost_source"]) == ("rest", "none")
    assert (rest_row["shares"], rest_row["cost_basis"], rest_row["avg_cost"]) == (
        "25.000000",
        "0.00",
        "0.0000",
    )
    for line in (espp_row, rest_row):
        assert (line["held"], line["lot_units"]) == ("40.000000", "15.000000")


async def test_a_links_status_is_current_stale_or_paused(auth_client, db):
    now = datetime.now(UTC)
    for index, (label, applied, problem, status) in enumerate(
        (
            ("Example A", now - timedelta(hours=71), None, "active"),
            ("Example B", now - timedelta(hours=73), None, "active"),
            ("Example C", now - timedelta(hours=1), "The last read failed.", "active"),
            ("Example D", now - timedelta(hours=1), None, "paused"),
            ("Example E", None, None, "active"),
        )
    ):
        await portfolio_account(db, label)
        link, _ = await linked(db, label, external_id=f"st-{index}")
        link.applied_at = applied
        link.problem = problem
        link.status = status
        link.paused_reason = "Paused for a review." if status == "paused" else None
        await db.commit()

    body = await answer(auth_client)
    links = {g["account"]: g["link"] for g in body["groups"]}
    assert {label: (one["status"], one["detail"]) for label, one in links.items()} == {
        "Example A": ("current", None),
        "Example B": ("stale", None),
        "Example C": ("stale", "The last read failed."),
        "Example D": ("paused", "Paused for a review."),
        "Example E": ("stale", None),
    }
    assert links["Example E"]["read_at"] is None
    assert all(g["rows"] == [] and g["cost_basis"] == "0.00" for g in body["groups"])


async def test_changes_are_the_newest_fifty_of_the_groups_shown(auth_client, db):
    me, sam = Person(name="Me", is_primary=True), Person(name="Sam", is_primary=False)
    db.add_all([me, sam])
    await db.commit()
    await portfolio_account(db, TAXABLE, me.id)
    await portfolio_account(db, PLAN, sam.id)
    mine, _ = await linked(db, TAXABLE, external_id="st-1")
    theirs, _ = await linked(db, PLAN, external_id="st-2")
    start = datetime(2026, 12, 1, tzinfo=UTC)
    for minute in range(55):
        await record_change(
            db,
            mine,
            kind="shares",
            text=f"Line {minute}",
            ticker="ACMT",
            at=start + timedelta(minutes=minute),
        )
    await record_change(db, theirs, kind="linked", text="Theirs", at=start + timedelta(days=5))
    await db.commit()

    everyone = await answer(auth_client)
    assert len(everyone["changes"]) == 50
    assert everyone["changes"][0]["text"] == "Theirs"
    assert [c["text"] for c in everyone["changes"][1:3]] == ["Line 54", "Line 53"]

    body = await answer(auth_client, str(me.id))
    assert [g["account"] for g in body["groups"]] == [TAXABLE]
    assert len(body["changes"]) == 50
    assert [c["text"] for c in body["changes"][:2]] == ["Line 54", "Line 53"]
    assert body["changes"][-1]["text"] == "Line 5"
    assert body["changes"][0]["ticker"] == "ACMT" and body["changes"][0]["kind"] == "shares"

    theirs_only = await answer(auth_client, str(sam.id))
    assert [g["account"] for g in theirs_only["groups"]] == [PLAN]
    assert [c["text"] for c in theirs_only["changes"]] == ["Theirs"]


async def test_the_owner_scope_is_the_ledgers(auth_client, db):
    me, sam = Person(name="Me", is_primary=True), Person(name="Sam", is_primary=False)
    db.add_all([me, sam])
    await db.commit()
    acmt = await security(db, "ACMT")
    for label, person in (
        ("Example Mine", me.id),
        ("Example Theirs", sam.id),
        ("Example Joint", None),
    ):
        await typed(db, await portfolio_account(db, label, person), acmt, "1", "10")

    assert [g["account"] for g in (await answer(auth_client))["groups"]] == [
        "Example Joint",
        "Example Mine",
        "Example Theirs",
    ]
    assert [g["account"] for g in (await answer(auth_client, str(sam.id)))["groups"]] == [
        "Example Theirs"
    ]
    assert [g["account"] for g in (await answer(auth_client, "joint"))["groups"]] == [
        "Example Joint"
    ]
    assert (await auth_client.get(f"{BASE}?owner=nobody")).status_code == 422


# --- PATCH ---------------------------------------------------------------------------------


async def patch(auth_client, position_id: int, body: dict, status: int = 200) -> dict:
    resp = await auth_client.patch(f"{BASE}/{position_id}", json=body)
    assert resp.status_code == status, resp.text
    return resp.json()


async def test_an_own_share_count_stands_until_the_1st_and_follows_again(auth_client, db):
    link, _ = await taxable_setup(db)
    position = await position_of(db, link, "ACMT")

    row = await patch(
        auth_client, position.id, {"shares": {"mode": "own", "value": "15", "keep": False}}
    )
    assert set(row) == ROW_KEYS
    assert row["own_shares"] == {
        "value": "15.000000",
        "on": TODAY.isoformat(),
        "keep": False,
        "until": "2027-01-01",
    }
    assert (row["shares"], row["cost_basis"]) == ("15.000000", "307.50")
    assert row["follows"] == {"shares": "12.000000", "avg_cost": "20.5000", "cost": "246.00"}
    assert (await folded(db, TAXABLE))["ACMT"] == (D("15"), D("307.50"))
    assert row["last_change"]["text"] == "Your share count: 15"

    kept = await patch(
        auth_client, position.id, {"shares": {"mode": "own", "value": "15", "keep": True}}
    )
    assert kept["own_shares"]["keep"] is True and kept["own_shares"]["until"] is None

    back = await patch(auth_client, position.id, {"shares": {"mode": "follow"}})
    assert back["own_shares"] is None
    assert (back["shares"], back["cost_basis"]) == ("12.000000", "246.00")
    assert (await folded(db, TAXABLE))["ACMT"] == (D("12"), D("246.00"))
    assert await set_lines(db, link) == [
        ("ACMT", "Your share count: 15", "until Jan 1, 2027"),
        ("ACMT", "Your share count: 15", "kept"),
        ("ACMT", f"Following {INSTITUTION} again", "share count"),
    ]


async def test_an_own_average_cost_and_its_refusal_for_a_carried_cost(auth_client, db):
    link, _ = await taxable_setup(db)
    acmt = await position_of(db, link, "ACMT")
    row = await patch(auth_client, acmt.id, {"cost": {"mode": "own", "value": "22", "keep": False}})
    assert row["own_cost"]["value"].startswith("22.0") and row["own_cost"]["until"] == "2027-01-01"
    assert (row["avg_cost"], row["cost_basis"]) == ("22.0000", "264.00")
    assert (await folded(db, TAXABLE))["ACMT"] == (D("12"), D("264.00"))

    back = await patch(auth_client, acmt.id, {"cost": {"mode": "follow"}})
    assert back["own_cost"] is None and back["cost_basis"] == "246.00"

    plan = await position_of(db, link, "PLN1")
    refused = await patch(
        auth_client, plan.id, {"cost": {"mode": "own", "value": "1", "keep": False}}, 422
    )
    assert "carried" in refused["detail"]
    assert await set_lines(db, link) == [
        ("ACMT", "Your average cost: $22.00", "until Jan 1, 2027"),
        ("ACMT", f"Following {INSTITUTION} again", "average cost"),
    ]


async def _no_cost_reported(db, link, row, symbol: str) -> None:
    """The next day's reading, the same but for no cost reported for `symbol`, applied."""
    entries = (
        await db.scalar(
            select(BalanceReading).where(
                BalanceReading.connection_account_id == row.id,
                BalanceReading.reading_date == TODAY,
            )
        )
    ).holdings
    bare = [dict(e, cost=None) if e["symbol"] == symbol else e for e in entries]
    await read(db, row, bare, day=TODAY + timedelta(days=1))
    await apply(db, link, today=TODAY + timedelta(days=1))


async def test_an_average_cost_standing_aside_is_not_shown_and_a_cost_set_drops_it(auth_client, db):
    link, row = await taxable_setup(db)
    acmt = await position_of(db, link, "ACMT")
    await patch(auth_client, acmt.id, {"cost": {"mode": "own", "value": "22", "keep": True}})

    # No cost reported the next day: the 264.00 of theirs is carried on in dollars, and their
    # average stays stored without being shown as the figure the row holds.
    await _no_cost_reported(db, link, row, "ACMT")
    shown = row_of(group_of(await answer(auth_client), TAXABLE), "ticker", "ACMT")
    assert (shown["cost_source"], shown["cost_basis"], shown["own_cost"]) == (
        "carried",
        "264.00",
        None,
    )
    assert (await position_of(db, link, "ACMT")).own_cost == D("22")

    # A cost set for it is their newest figure: the average is dropped, not kept for later.
    answered = await patch(auth_client, acmt.id, {"cost": {"mode": "carried", "value": "300"}})
    assert (answered["cost_basis"], answered["own_cost"]) == ("300.00", None)
    stored = await position_of(db, link, "ACMT")
    assert (stored.own_cost, stored.own_cost_on, stored.own_cost_keep) == (None, None, False)


async def test_an_average_cost_standing_aside_is_dropped_by_following_again(auth_client, db):
    link, row = await taxable_setup(db)
    acmt = await position_of(db, link, "ACMT")
    await patch(auth_client, acmt.id, {"cost": {"mode": "own", "value": "22", "keep": True}})
    await _no_cost_reported(db, link, row, "ACMT")

    answered = await patch(auth_client, acmt.id, {"cost": {"mode": "follow"}})
    # The cost stays the dollars carried on; only the average kept for later goes.
    assert (answered["cost_basis"], answered["own_cost"]) == ("264.00", None)
    assert (await position_of(db, link, "ACMT")).own_cost is None
    assert (await set_lines(db, link))[-1] == (
        "ACMT",
        "Your average cost dropped",
        "the cost basis is carried in dollars",
    )


async def test_a_carried_cost_is_set_as_of_today_and_refused_when_not_carried(auth_client, db):
    link, row = await taxable_setup(db)
    plan = await position_of(db, link, "PLN1")
    answered = await patch(auth_client, plan.id, {"cost": {"mode": "carried", "value": "1500"}})
    assert answered["cost_basis"] == "1500.00"
    assert answered["follows"]["cost"] == "1500.00"
    stored = await position_of(db, link, "PLN1")
    assert (stored.carried_cost, stored.carried_units) == (D("1500.00"), D("100"))
    assert (await folded(db, TAXABLE))["ACMX"] == (D("30"), D("1500.00"))

    # A later read grows the cost from the figure of record by what the new units cost.
    entries = (
        await db.scalar(
            select(BalanceReading).where(
                BalanceReading.connection_account_id == row.id,
                BalanceReading.reading_date == TODAY,
            )
        )
    ).holdings
    grown = [dict(e, units="110") if e["symbol"] == "PLN1" else e for e in entries]
    await read(db, row, grown, day=TODAY + timedelta(days=1))
    await apply(db, link, today=TODAY + timedelta(days=1))
    assert (await position_of(db, link, "PLN1")).carried_cost == D("1650.00")

    acmt = await position_of(db, link, "ACMT")
    refused = await patch(auth_client, acmt.id, {"cost": {"mode": "carried", "value": "10"}}, 422)
    assert "carried" in refused["detail"]
    assert await patch(auth_client, plan.id, {"cost": {"mode": "carried", "value": "-1"}}, 422)
    assert await set_lines(db, link) == [
        ("ACMX", "Cost basis set to $1,500.00", "as of today"),
    ]


async def test_a_carried_cost_set_covers_the_units_of_the_newest_reading_not_an_older_count(
    auth_client, db
):
    """The position's count is the last APPLIED read's; a newer reading (one that failed to
    apply, or a paused link's) holds more units. The cost set covers what that reading holds:
    no cost is added for the difference."""
    link, row = await taxable_setup(db)
    entries = (
        await db.scalar(
            select(BalanceReading).where(
                BalanceReading.connection_account_id == row.id,
                BalanceReading.reading_date == TODAY,
            )
        )
    ).holdings
    grown = [dict(e, units="110") if e["symbol"] == "PLN1" else e for e in entries]
    await read(db, row, grown, day=TODAY + timedelta(days=1))  # stored, not applied
    plan = await position_of(db, link, "PLN1")
    assert plan.units == D("100")

    answered = await patch(auth_client, plan.id, {"cost": {"mode": "carried", "value": "1500"}})
    assert answered["cost_basis"] == "1500.00"
    stored = await position_of(db, link, "PLN1")
    assert (stored.carried_cost, stored.carried_units, stored.units) == (
        D("1500.00"),
        D("110"),
        D("110"),
    )
    assert (await folded(db, TAXABLE))["ACMX"][1] == D("1500.00")


async def test_a_carried_cost_set_on_a_paused_link_covers_the_reading_applied_next(auth_client, db):
    link, row = await taxable_setup(db)
    fresh = await db.get(PortfolioLink, link.id, populate_existing=True)
    fresh.status, fresh.paused_reason = "paused", "Paused for a review."
    await db.commit()
    plan = await position_of(db, link, "PLN1")
    await patch(auth_client, plan.id, {"cost": {"mode": "carried", "value": "1500"}})
    stored = await position_of(db, link, "PLN1")
    assert (stored.carried_cost, stored.carried_units) == (D("1500.00"), None)

    entries = (
        await db.scalar(
            select(BalanceReading).where(
                BalanceReading.connection_account_id == row.id,
                BalanceReading.reading_date == TODAY,
            )
        )
    ).holdings
    grown = [dict(e, units="110") if e["symbol"] == "PLN1" else e for e in entries]
    await read(db, row, grown, day=TODAY + timedelta(days=1))
    fresh = await db.get(PortfolioLink, link.id, populate_existing=True)
    fresh.status, fresh.paused_reason = "active", None
    await db.commit()
    await apply(db, link, today=TODAY + timedelta(days=1))
    stored = await position_of(db, link, "PLN1")
    assert (stored.carried_cost, stored.carried_units) == (D("1500.00"), D("110"))


async def test_shown_as_a_stand_in_and_back_to_itself(auth_client, db):
    link, _ = await taxable_setup(db)
    await security(db, "ACMW", price="20.00")
    choice = await position_of(db, link, "PLN2")

    row = await patch(auth_client, choice.id, {"shown_as": "acmw"})
    assert (row["ticker"], row["source"], row["needs_choice"]) == ("ACMW", "stand_in", False)
    assert row["stands_for"]["symbol"] == "PLN2" and row["stands_for"]["quote"] == "20.0000"
    # 5 units × $10 ÷ $20 = 2.5 shares, a new holding with its cost carried from its value.
    assert (row["shares"], row["cost_basis"]) == ("2.500000", "50.00")
    assert "ACMW" in await folded(db, TAXABLE)

    itself = await patch(auth_client, choice.id, {"shown_as": ""})
    # PLN2 is a quote-fed security's ticker too: as itself it waits for a choice again.
    assert (itself["ticker"], itself["needs_choice"], itself["shares"]) == (None, True, None)
    assert "ACMW" not in await folded(db, TAXABLE)
    assert await set_lines(db, link) == [
        ("ACMW", "Shown as ACMW", None),
        ("PLN2", "Shown as itself", None),
    ]


async def test_shown_as_refusals(auth_client, db):
    link, _ = await taxable_setup(db)
    taxable = await db.scalar(select(PortfolioAccount).where(PortfolioAccount.label == TAXABLE))
    acmb = await security(db, "ACMB", price="5.00")
    await typed(db, taxable, acmb, "4", "10", sort_index=999_990)
    choice = await position_of(db, link, "PLN2")

    unknown = await patch(auth_client, choice.id, {"shown_as": "ACMQ"}, 422)
    assert "ACMQ" in unknown["detail"]
    taken = await patch(auth_client, choice.id, {"shown_as": "ACMX"}, 422)
    assert "ACMX" in taken["detail"]
    also_held = await patch(auth_client, choice.id, {"shown_as": "ACMT"}, 422)
    assert "ACMT" in also_held["detail"]
    typed_held = await patch(auth_client, choice.id, {"shown_as": "ACMB"}, 422)
    assert "ACMB" in typed_held["detail"]
    assert (await position_of(db, link, "PLN2")).shown_as is None
    assert await set_lines(db, link) == []


async def test_left_off_and_put_back_on_the_page(auth_client, db):
    link, _ = await taxable_setup(db)
    acmt = await position_of(db, link, "ACMT")

    async def read_lines() -> int:
        return len(
            (
                await db.execute(
                    select(PortfolioLinkChange).where(
                        PortfolioLinkChange.link_id == link.id, PortfolioLinkChange.kind != "set"
                    )
                )
            )
            .scalars()
            .all()
        )

    before = await read_lines()
    row = await patch(auth_client, acmt.id, {"left_off": True})
    assert (row["left_off"], row["shares"]) == (True, None)
    assert "ACMT" not in await folded(db, TAXABLE)

    back = await patch(auth_client, acmt.id, {"left_off": False})
    assert (back["left_off"], back["shares"], back["cost_basis"]) == (False, "12.000000", "246.00")
    assert (await folded(db, TAXABLE))["ACMT"] == (D("12"), D("246.00"))
    # Sending what already stands changes nothing and says nothing.
    await patch(auth_client, acmt.id, {"left_off": False})
    assert await set_lines(db, link) == [
        ("ACMT", "Left off the page", None),
        ("ACMT", "Put back on the page", None),
    ]
    # The row coming back is the reader's doing, said where they did it: the brokerage added
    # nothing, so no line says it did.
    assert await read_lines() == before


async def test_a_paused_links_settings_are_stored_and_nothing_is_applied(auth_client, db):
    link, _ = await taxable_setup(db)
    fresh = await db.get(PortfolioLink, link.id, populate_existing=True)
    fresh.status, fresh.paused_reason = "paused", "Paused for a review."
    await db.commit()
    acmt = await position_of(db, link, "ACMT")
    row = await patch(
        auth_client, acmt.id, {"shares": {"mode": "own", "value": "15", "keep": False}}
    )
    assert row["own_shares"]["value"] == "15.000000"
    assert row["shares"] == "12.000000"  # the row as it stands: nothing applied
    assert (await folded(db, TAXABLE))["ACMT"] == (D("12"), D("246.00"))


async def test_an_edit_does_not_make_an_old_read_look_current(auth_client, db):
    link, row = await taxable_setup(db)
    # The newest reading was fetched 100 hours ago: no read has succeeded since.
    old = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=100)
    await db.execute(
        update(BalanceReading)
        .where(
            BalanceReading.connection_account_id == row.id,
            BalanceReading.reading_date == TODAY,
        )
        .values(fetched_at=old)
    )
    await db.commit()
    acmt = await position_of(db, link, "ACMT")
    await patch(auth_client, acmt.id, {"left_off": True})
    # The edit applied that reading again; the link is as current as the reading, not the edit.
    assert (await db.get(PortfolioLink, link.id, populate_existing=True)).applied_at == old
    assert group_of(await answer(auth_client), TAXABLE)["link"]["status"] == "stale"


async def test_a_patch_body_is_checked(auth_client, db):
    link, _ = await taxable_setup(db)
    acmt = await position_of(db, link, "ACMT")
    await patch(auth_client, acmt.id, {"shares": {"mode": "own", "value": "0", "keep": False}}, 422)
    await patch(auth_client, acmt.id, {"shares": {"mode": "carried", "value": "1"}}, 422)
    await patch(auth_client, acmt.id, {"cost": {"mode": "own", "value": "-1", "keep": False}}, 422)
    await patch(auth_client, acmt.id, {"colour": "red"}, 422)
    # Less than one unit of the share precision would be stored as no shares at all.
    tiny = {"shares": {"mode": "own", "value": "0.0000001", "keep": False}}
    await patch(auth_client, acmt.id, tiny, 422)
    # A figure that rounds to one past what its column holds is refused the same way.
    over = {"shares": {"mode": "own", "value": "9999999999.9999999", "keep": False}}
    await patch(auth_client, acmt.id, over, 422)
    over = {"cost": {"mode": "own", "value": "9999999999.99999999999", "keep": False}}
    await patch(auth_client, acmt.id, over, 422)
    plan = await position_of(db, link, "PLN1")
    over = {"cost": {"mode": "carried", "value": "999999999999.995"}}
    await patch(auth_client, plan.id, over, 422)
    assert await set_lines(db, link) == []


async def test_the_smallest_own_share_count_is_one_unit_of_the_precision(auth_client, db):
    link, _ = await taxable_setup(db)
    acmt = await position_of(db, link, "ACMT")
    one = {"shares": {"mode": "own", "value": "0.000001", "keep": False}}
    row = await patch(auth_client, acmt.id, one)
    assert row["shares"] == "0.000001"
    assert (await folded(db, TAXABLE))["ACMT"][0] == D("0.000001")


# --- DELETE --------------------------------------------------------------------------------


async def test_a_missing_position_is_removed_at_once(auth_client, db):
    link, _ = await taxable_setup(db)
    missing = await position_of(db, link, "ACMY")
    resp = await auth_client.delete(f"{BASE}/{missing.id}")
    assert resp.status_code == 204, resp.text
    assert await position_of(db, link, "ACMY") is None
    assert "ACMY" not in await folded(db, TAXABLE)
    line = await db.scalar(
        select(PortfolioLinkChange)
        .where(PortfolioLinkChange.kind == "removed")
        .order_by(PortfolioLinkChange.id.desc())
    )
    assert (line.ticker, line.text, line.detail, line.account) == (
        "ACMY",
        "No longer held",
        "removed by you",
        TAXABLE,
    )

    listed = await position_of(db, link, "ACMT")
    refused = await auth_client.delete(f"{BASE}/{listed.id}")
    assert refused.status_code == 422
    assert await position_of(db, link, "ACMT") is not None


async def test_unknown_positions_are_404(auth_client):
    assert (await auth_client.patch(f"{BASE}/999999", json={"left_off": True})).status_code == 404
    assert (await auth_client.delete(f"{BASE}/999999")).status_code == 404


async def test_writes_wait_for_no_read(auth_client, db):
    link, _ = await taxable_setup(db)
    acmt = await position_of(db, link, "ACMT")
    missing = await position_of(db, link, "ACMY")
    async with sync._LOCK:
        busy = await auth_client.patch(f"{BASE}/{acmt.id}", json={"left_off": True})
        gone = await auth_client.delete(f"{BASE}/{missing.id}")
    for resp in (busy, gone):
        assert resp.status_code == 409
        assert resp.json()["detail"]["code"] == "sync_busy"
    assert (await position_of(db, link, "ACMT")).left_off is False
    assert await position_of(db, link, "ACMY") is not None
