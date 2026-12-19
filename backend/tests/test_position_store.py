"""Applying a stored reading to a brokerage link (2026-12-18 portfolio positions spec §6.3, §6.4):
the link's sync rows, what it remembers about each holding, the record of what changed, the
securities and the prices a read writes. Invented names and figures only."""

import logging
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import select

from app.models import (
    AppSetting,
    BalanceReading,
    EsppLot,
    LatestPrice,
    PortfolioAccount,
    PortfolioLink,
    PortfolioLinkChange,
    PortfolioLinkPosition,
    PositionTransaction,
    PriceHistory,
    Security,
)
from app.services.connections import position_store
from app.services.connections.position_store import (
    CHANGE_RETENTION_DAYS,
    PROBLEM,
    apply_link,
    apply_read,
    drop_old_changes,
    record_change,
)
from app.services.portfolio_calc import fold_transactions
from tests import connections_factories as cf

D = Decimal
TODAY = date(2027, 1, 14)
NOW = datetime(2027, 1, 14, 22, 0, tzinfo=UTC)
TAXABLE = "Example Taxable"
ESPP = "Example ESPP"
AWARDS = "Example Awards"
SAID = "Example Brokerage reported"


def held(
    symbol: str,
    units: str | None,
    price: str | None,
    cost: str | None = None,
    *,
    exchange: str | None = "XNAS",
    kind: str | None = "stock",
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
        "kind": kind,
        "exchange": exchange,
    }


def _worth(entries: list[dict]) -> Decimal:
    return sum((D(e["units"]) * D(e["price"]) for e in entries if e["units"] and e["price"]), D(0))


async def read(
    db,
    row,
    entries: list[dict] | None,
    *,
    day: date = TODAY,
    cash: str | None = None,
    balance: str | None = None,
    deposits: list[dict] | None = None,
    at: datetime = NOW,
) -> BalanceReading:
    """`day`'s reading of `row`, fetched at `at`, replacing one already stored that day. The
    balance is what the holdings and cash are worth unless given, so the answer is whole."""
    old = await db.scalar(
        select(BalanceReading).where(
            BalanceReading.connection_account_id == row.id, BalanceReading.reading_date == day
        )
    )
    if old is not None:
        await db.delete(old)
        await db.flush()
    worth = _worth(entries or []) + (D(cash) if cash is not None else D(0))
    reading = BalanceReading(
        connection_account_id=row.id,
        reading_date=day,
        balance=D(balance) if balance is not None else worth.quantize(D("0.01")),
        currency="USD",
        holdings=entries,
        cash=None if cash is None else D(cash),
        deposits=deposits,
        fetched_at=at,
    )
    db.add(reading)
    await db.commit()
    return reading


async def linked(
    db,
    entries: list[dict] | None,
    *,
    account: str = TAXABLE,
    rest_account: str | None = None,
    award_cost: str = "close",
    status: str = "active",
    external_id: str = "st-1",
    connection=None,
    **reading,
):
    """A SnapTrade account linked to `account`, with today's reading of `entries`."""
    if connection is None:
        connection = await cf.login(
            db, "auth-1", provider="snaptrade", institution="Example Brokerage"
        )
    row = await cf.external(db, connection, external_id, kind="investment", name="Individual")
    link = PortfolioLink(
        connection_account_id=row.id,
        account=account,
        rest_account=rest_account,
        award_cost=award_cost,
        status=status,
        paused_reason="Paused for a test." if status == "paused" else None,
    )
    db.add(link)
    await db.commit()
    if entries is not None:
        await read(db, row, entries, **reading)
    return link, row


async def apply(
    db,
    link,
    *,
    today: date = TODAY,
    now: datetime = NOW,
    lapse: bool = False,
    quiet: bool = False,
) -> int:
    fresh = await db.get(PortfolioLink, link.id, populate_existing=True)
    written = await apply_link(db, fresh, today=today, now=now, lapse=lapse, quiet=quiet)
    await db.commit()
    return written


async def security(
    db, ticker: str, *, manual: bool = False, price: str | None = None, source: str = "yfinance"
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
                quoted_at=datetime(2027, 1, 13, tzinfo=UTC),
                source=source,
            )
        )
    await db.commit()
    return row


async def set_quote(db, ticker: str, price: str) -> None:
    sec = await db.scalar(select(Security).where(Security.ticker == ticker))
    latest = await db.get(LatestPrice, sec.id, populate_existing=True)
    latest.price = D(price)
    await db.commit()


async def remember(db, link, part: str, symbol: str, **values) -> PortfolioLinkPosition:
    values = {"cost_source": "carried"} | values
    position = PortfolioLinkPosition(link_id=link.id, part=part, symbol=symbol, **values)
    db.add(position)
    await db.commit()
    return position


async def rows_in(db, label: str, source: str = "sync") -> dict[str, tuple]:
    """Each row of `source` in `label`: ticker -> (shares, price, fees, type, txn_date)."""
    rows = await db.execute(
        select(PositionTransaction, Security.ticker)
        .join(Security, Security.id == PositionTransaction.security_id)
        .join(PortfolioAccount, PortfolioAccount.id == PositionTransaction.portfolio_account_id)
        .where(PortfolioAccount.label == label, PositionTransaction.source == source)
        .execution_options(populate_existing=True)
    )
    return {
        ticker: (txn.shares, txn.price, txn.fees, txn.type, txn.txn_date)
        for txn, ticker in rows.tuples()
    }


async def ids_in(db, label: str) -> dict[str, int]:
    rows = await db.execute(
        select(Security.ticker, PositionTransaction.id)
        .join(Security, Security.id == PositionTransaction.security_id)
        .join(PortfolioAccount, PortfolioAccount.id == PositionTransaction.portfolio_account_id)
        .where(PortfolioAccount.label == label, PositionTransaction.source == "sync")
    )
    return dict(rows.tuples().all())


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
    }


async def positions_of(db, link) -> dict[tuple[str, str], PortfolioLinkPosition]:
    rows = await db.execute(
        select(PortfolioLinkPosition)
        .where(PortfolioLinkPosition.link_id == link.id)
        .execution_options(populate_existing=True)
    )
    return {(p.part, p.symbol): p for p in rows.scalars()}


async def lines_of(db, link) -> list[tuple]:
    rows = await db.execute(
        select(PortfolioLinkChange)
        .where(PortfolioLinkChange.link_id == link.id)
        .order_by(PortfolioLinkChange.id)
    )
    return [(c.kind, c.account, c.ticker, c.text, c.detail) for c in rows.scalars()]


async def link_of(db, link) -> PortfolioLink:
    return await db.get(PortfolioLink, link.id, populate_existing=True)


# --- a first application, and one that changes nothing ---------------------------------------


async def test_a_first_application_writes_a_row_per_holding_at_the_reported_cost(db):
    link, _ = await linked(
        db,
        [
            held("ACMT", "12", "25.00", "20.5", kind="etf", name="Acme Total Market"),
            held("ACMX", "3.5", "10.00", "7.123456"),
        ],
    )
    stored = await link_of(db, link)
    stored.problem = PROBLEM
    await db.commit()

    assert await apply(db, link) == 2
    rows = await rows_in(db, TAXABLE)
    # An undated buy each, priced so the fold gives the cost back to the cent.
    assert rows["ACMT"] == (D("12"), D("20.5"), None, "buy", None)
    assert rows["ACMX"][3:] == ("buy", None)
    assert await folded(db, TAXABLE) == {
        "ACMT": (D("12"), D("246.00")),
        "ACMX": (D("3.5"), D("24.93")),
    }
    positions = await positions_of(db, link)
    acmt = positions[("all", "ACMT")]
    assert (acmt.shares, acmt.cost, acmt.follow_shares, acmt.follow_cost) == (
        D("12"),
        D("246.00"),
        D("12"),
        D("246.00"),
    )
    assert (acmt.cost_source, acmt.units, acmt.reported_cost, acmt.name) == (
        "reported",
        D("12"),
        D("20.5"),
        "Acme Total Market",
    )
    assert await lines_of(db, link) == [
        ("added", TAXABLE, "ACMT", "Added: 12 shares at $20.50", SAID),
        ("added", TAXABLE, "ACMX", "Added: 3.5 shares at $7.1229", SAID),
    ]
    stored = await link_of(db, link)
    assert (stored.applied_at, stored.applied_reading, stored.problem) == (NOW, TODAY, None)


async def test_a_second_identical_application_writes_nothing(db):
    link, _ = await linked(db, [held("ACMT", "12", "25.00", "20.5")])
    await apply(db, link)
    ids = await ids_in(db, TAXABLE)
    before = await rows_in(db, TAXABLE)
    later = NOW + timedelta(hours=2)
    assert await apply(db, link, now=later, lapse=True) == 0
    assert await ids_in(db, TAXABLE) == ids
    assert await rows_in(db, TAXABLE) == before
    assert len(await lines_of(db, link)) == 1
    # The same reading: the link was last read when it was, not when it was applied again.
    assert (await link_of(db, link)).applied_at == NOW


async def test_a_link_is_as_current_as_the_reading_applied_not_as_the_moment_it_was_applied(db):
    # A link saved, or a setting changed, days after the last read applies that old reading:
    # Positions must go on saying when the brokerage was last read.
    read_at = NOW - timedelta(hours=100)
    link, row = await linked(db, [held("ACMT", "12", "25.00", "20.5")], at=read_at)
    await apply(db, link)
    assert (await link_of(db, link)).applied_at == read_at
    # A newer reading moves it.
    await read(db, row, [held("ACMT", "13", "25.00", "20.5")], at=NOW)
    await apply(db, link)
    assert (await link_of(db, link)).applied_at == NOW


async def test_a_quiet_application_writes_the_rows_and_records_no_line(db):
    # A link's save records one line of its own (positions spec §7.2 step 5), not one per row.
    link, _ = await linked(db, [held("ACMT", "12", "25.00", "20.5")])
    fresh = await db.get(PortfolioLink, link.id, populate_existing=True)
    assert await apply_link(db, fresh, today=TODAY, now=NOW, lapse=False, quiet=True) == 0
    await db.commit()
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("246.00"))}
    assert set(await positions_of(db, link)) == {("all", "ACMT")}
    assert await lines_of(db, link) == []
    assert (await link_of(db, link)).applied_at == NOW


async def test_a_changed_count_or_reported_cost_rewrites_the_row_and_says_so(db):
    link, row = await linked(
        db,
        [
            held("ACMT", "12", "25.00", "20.5"),
            held("ACMX", "3.5", "10.00", "7.123456"),
            held("ACMY", "2", "10.00", "5.00"),
        ],
    )
    await apply(db, link)
    ids = await ids_in(db, TAXABLE)
    tomorrow = TODAY + timedelta(days=1)
    await read(
        db,
        row,
        [
            held("ACMT", "15", "25.00", "21"),
            held("ACMX", "3.5", "10.00", "7.20"),
            held("ACMY", "2", "10.00", "5.005"),  # less than a cent: the row moves, no line
        ],
        day=tomorrow,
    )
    assert await apply(db, link, today=tomorrow) == 2
    assert await ids_in(db, TAXABLE) == ids  # updated in place
    assert await folded(db, TAXABLE) == {
        "ACMT": (D("15"), D("315.00")),
        "ACMX": (D("3.5"), D("25.20")),
        "ACMY": (D("2"), D("10.01")),
    }
    assert (await lines_of(db, link))[3:] == [
        ("shares", TAXABLE, "ACMT", "Shares 12 → 15", SAID),
        ("cost", TAXABLE, "ACMX", "Average cost $7.1235 → $7.20", SAID),
    ]


# --- stand-ins and carried costs (§5.3, §5.5) --------------------------------------------------


async def test_a_stand_in_holds_the_plans_value_and_says_only_when_its_units_move(db):
    await security(db, "ACMX", price="50.00")
    plan = [held("PLN1", "40", "25.00", exchange=None, kind="other", name="Plan Fund One")]
    link, row = await linked(db, plan, account="Example Plan")
    await remember(
        db, link, "all", "PLN1", shown_as="ACMX", carried_cost=D("900"), carried_units=D("40")
    )
    assert await apply(db, link) == 1  # the row is added
    assert await folded(db, "Example Plan") == {"ACMX": (D("20"), D("900.00"))}
    stand_in = (await positions_of(db, link))[("all", "PLN1")]
    assert (stand_in.quote, stand_in.cost_source) == (D("50"), "carried")

    # The quote moves: the shares are worked out again, and that is not news.
    await set_quote(db, "ACMX", "55.00")
    day2 = TODAY + timedelta(days=1)
    await read(db, row, plan, day=day2)
    assert await apply(db, link, today=day2) == 0
    assert await folded(db, "Example Plan") == {"ACMX": (D("18.181818"), D("900.00"))}

    # The plan's units grow: one line for the units, one for what the carried cost grew by.
    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("PLN1", "44", "25.00", exchange=None, kind="other")], day=day3)
    assert await apply(db, link, today=day3) == 2
    assert await folded(db, "Example Plan") == {"ACMX": (D("20"), D("1000.00"))}
    assert (await lines_of(db, link))[1:] == [
        ("shares", "Example Plan", "ACMX", "Plan units 40 → 44", "shares 18.181818 → 20 as ACMX"),
        ("cost", "Example Plan", "ACMX", "Cost basis $900.00 → $1,000.00", "4 at $25.00"),
    ]
    # No price is written for a stand-in: the feed's quote stays its own.
    latest = await db.get(LatestPrice, (await ids_of_security(db, "ACMX")), populate_existing=True)
    assert (latest.price, latest.source) == (D("55.00"), "yfinance")


async def ids_of_security(db, ticker: str) -> int:
    return await db.scalar(select(Security.id).where(Security.ticker == ticker))


async def test_a_carried_cost_that_shrinks_says_the_shares_took_their_average_cost(db):
    await security(db, "ACMX", price="50.00")
    link, row = await linked(
        db, [held("PLN1", "40", "25.00", exchange=None, kind="other")], account="Example Plan"
    )
    await remember(
        db, link, "all", "PLN1", shown_as="ACMX", carried_cost=D("900"), carried_units=D("40")
    )
    await apply(db, link)
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("PLN1", "30", "25.00", exchange=None, kind="other")], day=day2)
    assert await apply(db, link, today=day2) == 2
    assert (await lines_of(db, link))[1:] == [
        ("shares", "Example Plan", "ACMX", "Plan units 40 → 30", "shares 20 → 15 as ACMX"),
        (
            "cost",
            "Example Plan",
            "ACMX",
            "Cost basis $900.00 → $675.00",
            "shares that left took their average cost",
        ),
    ]


async def test_a_cost_the_brokerage_stops_reporting_is_carried_on_and_says_so_once(db):
    link, row = await linked(db, [held("ACMT", "10", "110.00", "100")])
    await apply(db, link)
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACMT", "12", "110.00")], day=day2)
    assert await apply(db, link, today=day2) == 2
    # 1000.00 it last reported for 10, and 2 more at the read's 110.00.
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("1220.00"))}
    assert (await lines_of(db, link))[1:] == [
        ("shares", TAXABLE, "ACMT", "Shares 10 → 12", SAID),
        (
            "cost",
            TAXABLE,
            "ACMT",
            "Cost basis now carried in dollars",
            "Example Brokerage no longer reports an average cost",
        ),
    ]
    position = (await positions_of(db, link))[("all", "ACMT")]
    assert (position.cost_source, position.carried_cost, position.carried_units) == (
        "carried",
        D("1220.00"),
        D("12"),
    )

    # The next read carries on as any carried cost does, with no word about the switch.
    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("ACMT", "12", "120.00")], day=day3)
    assert await apply(db, link, today=day3) == 0

    # The brokerage reports a cost again: one line, from the row's average to its own.
    day4 = TODAY + timedelta(days=3)
    await read(db, row, [held("ACMT", "12", "120.00", "105")], day=day4)
    assert await apply(db, link, today=day4) == 1
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("1260.00"))}
    assert (await lines_of(db, link))[-1] == (
        "cost",
        TAXABLE,
        "ACMT",
        "Average cost $101.6667 → $105.00",
        "Example Brokerage now reports it",
    )


async def test_a_cost_no_longer_reported_for_a_holding_left_off_the_page_says_nothing(db):
    link, row = await linked(db, [held("ACMT", "10", "110.00", "100")])
    await remember(db, link, "all", "ACMT", left_off=True)
    assert await apply(db, link) == 0
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACMT", "10", "110.00")], day=day2)
    # It has no row for a cost to be carried on: nothing to say.
    assert await apply(db, link, today=day2) == 0
    assert await rows_in(db, TAXABLE) == {}


async def test_a_cost_reported_again_at_the_same_figure_says_nothing(db):
    link, row = await linked(db, [held("ACMT", "10", "110.00")])
    await remember(db, link, "all", "ACMT", carried_cost=D("1000.00"), carried_units=D("10"))
    await apply(db, link)
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACMT", "10", "110.00", "100")], day=day2)
    assert await apply(db, link, today=day2) == 0
    assert (await positions_of(db, link))[("all", "ACMT")].cost_source == "reported"


async def test_a_cost_reported_on_the_first_read_or_held_over_says_nothing_of_a_switch(db):
    link, row = await linked(db, [held("ACMT", "10", "110.00", "100")])
    assert await apply(db, link) == 1  # the row is added: one `added` line
    day2 = TODAY + timedelta(days=1)
    # The count could not be read: the position is held over, whatever the cost says.
    await read(db, row, [held("ACMT", None, "110.00")], day=day2)
    assert await apply(db, link, today=day2) == 0


async def test_the_readers_average_cost_is_carried_on_when_the_brokerage_stops_reporting(db):
    link, row = await linked(db, [held("ACMT", "10", "110.00", "100")])
    await remember(db, link, "all", "ACMT", own_cost=D("80"), own_cost_on=TODAY, own_cost_keep=True)
    await apply(db, link)
    assert await folded(db, TAXABLE) == {"ACMT": (D("10"), D("800.00"))}

    # No cost reported: the row keeps the reader's 800.00, never the 1000.00 last reported.
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACMT", "10", "110.00")], day=day2)
    assert await apply(db, link, today=day2, lapse=True) == 1
    assert await folded(db, TAXABLE) == {"ACMT": (D("10"), D("800.00"))}
    position = (await positions_of(db, link))[("all", "ACMT")]
    assert (position.cost_source, position.carried_cost, position.carried_units) == (
        "carried",
        D("800.00"),
        D("10"),
    )
    # Their average stays stored through the gap.
    assert (position.own_cost, position.own_cost_on, position.own_cost_keep) == (
        D("80"),
        TODAY,
        True,
    )
    assert (await lines_of(db, link))[-1] == (
        "cost",
        TAXABLE,
        "ACMT",
        "Cost basis now carried in dollars",
        "from your average cost: Example Brokerage no longer reports one",
    )

    # Reported again: their average is the cost again, so the row does not move.
    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("ACMT", "10", "110.00", "100")], day=day3)
    assert await apply(db, link, today=day3, lapse=True) == 0
    assert await folded(db, TAXABLE) == {"ACMT": (D("10"), D("800.00"))}
    position = (await positions_of(db, link))[("all", "ACMT")]
    assert (position.cost_source, position.own_cost, position.own_cost_keep) == (
        "reported",
        D("80"),
        True,
    )


async def test_the_readers_average_cost_is_the_cost_again_when_the_brokerage_reports_again(db):
    link, row = await linked(db, [held("ACMT", "10", "110.00", "100")])
    await remember(db, link, "all", "ACMT", own_cost=D("80"), own_cost_on=TODAY, own_cost_keep=True)
    await apply(db, link)

    # Two more shares while no cost is reported: 800.00 of theirs and 2 at the read's 110.00.
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACMT", "12", "110.00")], day=day2)
    assert await apply(db, link, today=day2, lapse=True) == 2
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("1020.00"))}

    # Reported again: 12 shares at their 80.00, and the line says whose figure it is.
    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("ACMT", "12", "110.00", "100")], day=day3)
    assert await apply(db, link, today=day3, lapse=True) == 1
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("960.00"))}
    assert (await lines_of(db, link))[-1] == (
        "cost",
        TAXABLE,
        "ACMT",
        "Average cost $85.00 → $80.00",
        "at your average cost, now that Example Brokerage reports one",
    )


async def test_an_average_cost_that_lapses_while_the_cost_is_carried_says_the_cost_stays(db):
    link, row = await linked(db, [held("ACMT", "10", "110.00", "100")])
    await remember(db, link, "all", "ACMT", own_cost=D("80"), own_cost_on=TODAY)
    await apply(db, link)
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACMT", "10", "110.00")], day=day2)
    await apply(db, link, today=day2, lapse=True)

    # The 1st of the next month, still with no cost reported: theirs lapses, the 800.00 stays.
    first = date(2027, 2, 1)
    await read(db, row, [held("ACMT", "10", "110.00")], day=first)
    assert await apply(db, link, today=first, lapse=True) == 1
    assert await folded(db, TAXABLE) == {"ACMT": (D("10"), D("800.00"))}
    assert (await lines_of(db, link))[-1] == (
        "lapsed",
        TAXABLE,
        "ACMT",
        "Your average cost lapsed",
        "the cost basis is carried in dollars",
    )
    assert (await positions_of(db, link))[("all", "ACMT")].own_cost is None


async def test_an_average_cost_too_large_to_carry_on_is_no_error(db):
    link, row = await linked(db, [held("ACMT", "1000", "110.00", "100")])
    # 5,000,000,000.00 a share for 1,000 shares: more than a cost basis holds, so no row.
    await remember(db, link, "all", "ACMT", own_cost=D("5000000000"), own_cost_on=TODAY)
    await apply(db, link)
    assert await rows_in(db, TAXABLE) == {}

    # No cost reported: what the brokerage last reported is carried on, and nothing fails.
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACMT", "1000", "110.00")], day=day2)
    await apply(db, link, today=day2, lapse=True)
    assert await folded(db, TAXABLE) == {"ACMT": (D("1000"), D("100000.00"))}
    position = (await positions_of(db, link))[("all", "ACMT")]
    assert (position.carried_cost, position.carried_units) == (D("100000.00"), D("1000"))
    assert (await link_of(db, link)).problem is None


async def test_a_cost_first_counted_at_the_readers_average_says_whose_figure_it_is(db):
    link, _ = await linked(db, [held("ACMT", "10", "110.00", "100")])
    # A typed position the link took over before it could count the holding, 500.00 for 10,
    # with an average cost of the reader's set since.
    await remember(
        db,
        link,
        "all",
        "ACMT",
        shares=D("10"),
        cost=D("500.00"),
        cost_source="reported",
        own_cost=D("80"),
        own_cost_on=TODAY,
    )
    assert await apply(db, link) == 1
    assert await folded(db, TAXABLE) == {"ACMT": (D("10"), D("800.00"))}
    assert (await lines_of(db, link))[-1] == (
        "cost",
        TAXABLE,
        "ACMT",
        "Cost basis $500.00 → $800.00",
        "at your average cost",
    )


# --- an awards account (§5.4) -----------------------------------------------------------------


async def awards_setup(db, *, award_cost: str, deposits: list[dict] | None = None):
    db.add(AppSetting(key="espp_ticker", value={"value": "ACME"}))
    acme = await security(db, "ACME", price="20.00")
    lots = [
        (date(2026, 6, 30), "10", "8.5", None),
        (date(2026, 12, 31), "5", "9", None),
        (date(2026, 3, 31), "7", "8", date(2026, 9, 1)),  # sold before today
        (date(2027, 6, 30), "4", "9", None),  # bought after today
    ]
    for bought, shares, price, sold in lots:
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
    for day, close in ((date(2027, 1, 7), "18.00"), (date(2027, 1, 2), "15.00")):
        db.add(PriceHistory(security_id=acme.id, price_date=day, close=D(close)))
    await db.commit()
    return await linked(
        db,
        [held("ACME", "40", "20.00")],
        account=ESPP,
        rest_account=AWARDS,
        award_cost=award_cost,
        deposits=deposits,
    )


async def test_an_awards_link_divides_the_employers_stock_by_the_espp_lots(db):
    link, _ = await awards_setup(db, award_cost="none")
    await apply(db, link)
    # The ESPP part is the lots held today, at what they cost; the rest costs nothing.
    assert await folded(db, ESPP) == {"ACME": (D("15"), D("130.00"))}
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("0.00"))}
    positions = await positions_of(db, link)
    assert positions[("espp", "ACME")].cost_source == "lots"
    assert positions[("rest", "ACME")].cost_source == "none"
    # The employer's stock is quote-fed: no price is written over the feed's.
    latest = await db.get(LatestPrice, await ids_of_security(db, "ACME"), populate_existing=True)
    assert latest.source == "yfinance"


async def test_award_shares_at_no_cost_say_what_their_cost_became_when_none_is_reported(db):
    link, row = await awards_setup(db, award_cost="none")
    await read(db, row, [held("ACME", "40", "20.00", "12")])
    await apply(db, link)
    # While the brokerage reports a cost for them, the award shares follow it.
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("300.00"))}

    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACME", "40", "20.00")], day=day2)
    assert await apply(db, link, today=day2) == 1
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("0.00"))}
    assert (await lines_of(db, link))[-1] == (
        "cost",
        AWARDS,
        "ACME",
        "Cost basis $300.00 → $0.00",
        "award shares at no cost",
    )
    # The ESPP part's cost is its lots' throughout: nothing to say of it.
    assert await folded(db, ESPP) == {"ACME": (D("15"), D("130.00"))}

    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("ACME", "40", "20.00", "12")], day=day3)
    assert await apply(db, link, today=day3) == 1
    assert (await lines_of(db, link))[-1] == (
        "cost",
        AWARDS,
        "ACME",
        "Average cost $0.00 → $12.00",
        "Example Brokerage now reports it",
    )


async def test_award_shares_set_to_cost_nothing_while_unread_cost_nothing_at_once(db):
    link, row = await awards_setup(db, award_cost="close")
    await apply(db, link)
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("500.00"))}

    # The reader chooses no cost on a day the employer's count could not be read.
    link = await link_of(db, link)
    link.award_cost = "none"
    await db.commit()
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACME", None, "20.00")], day=day2)
    await apply(db, link, today=day2, quiet=True)
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("0.00"))}

    # The read that counts it again has nothing left to move, and nothing to say.
    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("ACME", "40", "20.00")], day=day3)
    assert await apply(db, link, today=day3) == 0
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("0.00"))}


async def test_award_shares_set_to_cost_the_close_while_unread_say_what_they_came_to(db):
    link, row = await awards_setup(db, award_cost="none")
    await apply(db, link)
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("0.00"))}

    link = await link_of(db, link)
    link.award_cost = "close"
    await db.commit()
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACME", None, "20.00")], day=day2)
    # Nothing to cost them by until they are counted.
    await apply(db, link, today=day2, quiet=True)
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("0.00"))}

    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("ACME", "40", "20.00")], day=day3)
    assert await apply(db, link, today=day3) == 1
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("500.00"))}
    assert (await lines_of(db, link))[-1] == (
        "cost",
        AWARDS,
        "ACME",
        "Cost basis $0.00 → $500.00",
        "25 at $20.00",
    )


async def test_award_shares_cost_the_close_of_each_deposit_newest_first(db):
    deposits = [
        {"on": "2027-01-08", "units": "10", "award": True},  # no close that day: the 7th's
        {"on": "2027-01-05", "units": "3", "award": False},  # a purchase-plan deposit
        {"on": "2027-01-02", "units": "20", "award": True},
    ]
    link, row = await awards_setup(db, award_cost="close", deposits=deposits)
    await apply(db, link)
    # 10 × 18.00 + 15 × 15.00
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("405.00"))}

    acme = await ids_of_security(db, "ACME")
    db.add(PriceHistory(security_id=acme, price_date=date(2027, 1, 15), close=D("21.00")))
    day2 = date(2027, 1, 15)
    await read(
        db,
        row,
        [held("ACME", "42", "21.00")],
        day=day2,
        deposits=[{"on": "2027-01-15", "units": "2", "award": True}, *deposits],
    )
    assert await apply(db, link, today=day2) == 2
    assert await folded(db, AWARDS) == {"ACME": (D("27"), D("447.00"))}
    assert (await lines_of(db, link))[-2:] == [
        ("shares", AWARDS, "ACME", "Shares 25 → 27", "Example Brokerage less ESPP"),
        ("cost", AWARDS, "ACME", "Cost basis $405.00 → $447.00", "2 at the Jan 15 close of $21.00"),
    ]


# --- the reader's own figures (§5.6) ----------------------------------------------------------


async def test_a_figure_of_the_readers_stands_and_lapses_only_on_a_read(db):
    link, _ = await linked(db, [held("ACMT", "12", "25.00", "20")])
    await remember(
        db,
        link,
        "all",
        "ACMT",
        own_shares=D("10"),
        own_shares_on=date(2026, 12, 5),
        shares=D("10"),
        cost=D("200"),
        units=D("12"),
    )
    assert await apply(db, link) == 0
    assert await folded(db, TAXABLE) == {"ACMT": (D("10"), D("200.00"))}

    assert await apply(db, link, lapse=True) == 1
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("240.00"))}
    assert await lines_of(db, link) == [
        (
            "lapsed",
            TAXABLE,
            "ACMT",
            "Your share count lapsed",
            "following Example Brokerage again",
        )
    ]
    assert (await positions_of(db, link))[("all", "ACMT")].own_shares is None


async def _set_while_unread(db, **figures):
    """ACMT, 12 shares reported at 20.00, then a day its count could not be read, on which the
    reader sets `figures`: the row stays as it was, as when Positions applies their change."""
    link, row = await linked(db, [held("ACMT", "12", "25.00", "20")])
    await apply(db, link)
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACMT", None, "25.00", "20")], day=day2)
    await apply(db, link, today=day2, lapse=True)
    position = (await positions_of(db, link))[("all", "ACMT")]
    for name, value in figures.items():
        setattr(position, name, value)
    await db.commit()
    assert await apply(db, link, today=day2) == 0
    return link, row


async def test_a_share_count_set_while_the_count_was_unread_says_so_when_it_reaches_the_row(db):
    day2 = TODAY + timedelta(days=1)
    link, row = await _set_while_unread(db, own_shares=D("15"), own_shares_on=day2)
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("240.00"))}

    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("ACMT", "12", "25.00", "20")], day=day3)
    assert await apply(db, link, today=day3, lapse=True) == 1
    assert await folded(db, TAXABLE) == {"ACMT": (D("15"), D("300.00"))}
    assert (await lines_of(db, link))[-1] == (
        "shares",
        TAXABLE,
        "ACMT",
        "Shares 12 → 15",
        "at your share count",
    )
    # From here it stands: the next read has nothing to say.
    day4 = TODAY + timedelta(days=3)
    await read(db, row, [held("ACMT", "12", "25.00", "20")], day=day4)
    assert await apply(db, link, today=day4, lapse=True) == 0


async def test_an_average_cost_set_while_the_count_was_unread_says_so_when_it_reaches_the_row(db):
    day2 = TODAY + timedelta(days=1)
    link, row = await _set_while_unread(db, own_cost=D("30"), own_cost_on=day2)
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("240.00"))}

    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("ACMT", "12", "25.00", "20")], day=day3)
    assert await apply(db, link, today=day3, lapse=True) == 1
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("360.00"))}
    assert (await lines_of(db, link))[-1] == (
        "cost",
        TAXABLE,
        "ACMT",
        "Cost basis $240.00 → $360.00",
        "at your average cost",
    )


async def test_a_share_count_dropped_while_the_count_was_unread_says_so_at_the_next_count(db):
    link, row = await linked(db, [held("ACMT", "12", "25.00", "20")])
    await remember(db, link, "all", "ACMT", own_shares=D("15"), own_shares_on=TODAY)
    await apply(db, link)
    assert await folded(db, TAXABLE) == {"ACMT": (D("15"), D("300.00"))}
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACMT", None, "25.00", "20")], day=day2)
    await apply(db, link, today=day2, lapse=True)
    position = (await positions_of(db, link))[("all", "ACMT")]
    position.own_shares, position.own_shares_on = None, None
    await db.commit()

    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("ACMT", "12", "25.00", "20")], day=day3)
    assert await apply(db, link, today=day3, lapse=True) == 1
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("240.00"))}
    assert (await lines_of(db, link))[-1] == ("shares", TAXABLE, "ACMT", "Shares 15 → 12", SAID)


async def test_a_share_count_set_for_a_stand_in_that_could_not_be_valued_says_so_once_it_can(db):
    await security(db, "ACMX", price="50.00")
    fund = {"exchange": None, "kind": "other"}
    link, row = await linked(db, [held("PLN1", "40", "25.00", **fund)], account="Example Plan")
    await remember(
        db, link, "all", "PLN1", shown_as="ACMX", carried_cost=D("900"), carried_units=D("40")
    )
    await apply(db, link)
    assert await folded(db, "Example Plan") == {"ACMX": (D("20"), D("900.00"))}

    # No price for the fund the next day, and the reader sets their own count of the stand-in.
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("PLN1", "40", None, **fund)], day=day2, balance="1000.00")
    await apply(db, link, today=day2, lapse=True)
    position = (await positions_of(db, link))[("all", "PLN1")]
    position.own_shares, position.own_shares_on = D("15"), day2
    await db.commit()
    assert await apply(db, link, today=day2) == 0
    assert await folded(db, "Example Plan") == {"ACMX": (D("20"), D("900.00"))}

    # Valued again: their 15 shares at the average of the 20 the plan's units come to.
    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("PLN1", "40", "25.00", **fund)], day=day3)
    assert await apply(db, link, today=day3, lapse=True) == 1
    assert await folded(db, "Example Plan") == {"ACMX": (D("15"), D("675.00"))}
    assert (await lines_of(db, link))[-1] == (
        "shares",
        "Example Plan",
        "ACMX",
        "Shares 20 → 15",
        "at your share count",
    )
    # A quote that moves the shares the plan's units come to is still not news.
    await set_quote(db, "ACMX", "55.00")
    day4 = TODAY + timedelta(days=3)
    await read(db, row, [held("PLN1", "40", "25.00", **fund)], day=day4)
    assert await apply(db, link, today=day4, lapse=True) == 0


async def test_units_that_move_under_an_average_cost_of_the_readers_say_only_the_count(db):
    link, row = await linked(db, [held("ACMT", "12", "25.00", "20")])
    await remember(db, link, "all", "ACMT", own_cost=D("30"), own_cost_on=TODAY)
    await apply(db, link)
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACMT", "14", "25.00", "20")], day=day2)
    assert await apply(db, link, today=day2, lapse=True) == 1
    assert await folded(db, TAXABLE) == {"ACMT": (D("14"), D("420.00"))}
    assert (await lines_of(db, link))[-1] == ("shares", TAXABLE, "ACMT", "Shares 12 → 14", SAID)


async def test_a_kept_figure_does_not_lapse(db):
    link, _ = await linked(db, [held("ACMT", "12", "25.00", "20")])
    await remember(
        db,
        link,
        "all",
        "ACMT",
        own_cost=D("19"),
        own_cost_on=date(2026, 12, 5),
        own_cost_keep=True,
        shares=D("12"),
        cost=D("228"),
        units=D("12"),
    )
    assert await apply(db, link, lapse=True) == 0
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("228.00"))}


# --- left off, needing a choice, one ticker twice ---------------------------------------------


async def test_a_holding_left_off_loses_its_row_and_keeps_what_it_would_hold(db):
    link, _ = await linked(db, [held("ACMT", "12", "25.00", "20")])
    await apply(db, link)
    position = (await positions_of(db, link))[("all", "ACMT")]
    position.left_off = True
    await db.commit()
    assert await apply(db, link) == 0
    assert await rows_in(db, TAXABLE) == {}
    position = (await positions_of(db, link))[("all", "ACMT")]
    assert (position.shares, position.cost) == (None, None)
    assert (position.follow_shares, position.follow_cost) == (D("12"), D("240.00"))


async def test_a_holding_that_needs_a_choice_has_no_row(db):
    await security(db, "PLN2", price="10.00")  # a quote-fed security with the plan fund's code
    link, _ = await linked(db, [held("PLN2", "5", "10.00", exchange=None, kind="other")])
    assert await apply(db, link) == 0
    assert await rows_in(db, TAXABLE) == {}
    position = (await positions_of(db, link))[("all", "PLN2")]
    assert (position.needs_choice, position.shares, position.cost) == (True, None, None)


async def test_two_holdings_shown_as_one_ticker_in_one_account_keep_one_row(db):
    await security(db, "ACMX", price="50.00")
    link, _ = await linked(
        db,
        [
            held("ACMX", "2", "50.00", "40"),
            held("PLN1", "40", "25.00", exchange=None, kind="other"),
        ],
    )
    await remember(
        db, link, "all", "PLN1", shown_as="ACMX", carried_cost=D("900"), carried_units=D("40")
    )
    await apply(db, link)
    assert await folded(db, TAXABLE) == {"ACMX": (D("2"), D("80.00"))}
    positions = await positions_of(db, link)
    assert positions[("all", "ACMX")].needs_choice is False
    stand_in = positions[("all", "PLN1")]
    assert (stand_in.needs_choice, stand_in.shares, stand_in.cost) == (True, None, None)


# --- holdings that go (§5.7) ------------------------------------------------------------------


async def test_a_holding_no_longer_listed_goes_only_on_a_later_whole_answer(db):
    link, row = await linked(
        db, [held("ACMT", "12", "25.00", "20"), held("ACMX", "2", "50.00", "40")]
    )
    await apply(db, link)
    only = [held("ACMT", "12", "25.00", "20")]

    day2 = TODAY + timedelta(days=1)
    await read(db, row, only, day=day2)
    assert await apply(db, link, today=day2) == 0
    assert set(await rows_in(db, TAXABLE)) == {"ACMT", "ACMX"}
    assert (await positions_of(db, link))[("all", "ACMX")].missing_since == day2

    # Not whole: kept, whatever day it is.
    day3 = TODAY + timedelta(days=2)
    await read(db, row, only, day=day3, balance="9000")
    assert await apply(db, link, today=day3) == 0
    assert set(await rows_in(db, TAXABLE)) == {"ACMT", "ACMX"}

    await read(db, row, only, day=day3)
    assert await apply(db, link, today=day3) == 1
    assert set(await rows_in(db, TAXABLE)) == {"ACMT"}
    assert ("all", "ACMX") not in await positions_of(db, link)
    assert (await lines_of(db, link))[-1] == (
        "removed",
        TAXABLE,
        "ACMX",
        "No longer held",
        "Example Brokerage no longer lists it",
    )


async def test_the_same_reading_applied_again_on_a_later_day_does_not_remove_a_holding(db):
    # A setting changed (or a link saved) the day after the reading that first missed a holding,
    # before that day's read: the same reading applied again is still one reading (§5.7).
    link, row = await linked(
        db, [held("ACMT", "12", "25.00", "20"), held("ACMX", "2", "50.00", "40")]
    )
    await apply(db, link)
    only = [held("ACMT", "12", "25.00", "20")]
    day2 = TODAY + timedelta(days=1)
    await read(db, row, only, day=day2)
    await apply(db, link, today=day2)
    assert (await positions_of(db, link))[("all", "ACMX")].missing_since == day2

    day3 = TODAY + timedelta(days=2)
    assert await apply(db, link, today=day3) == 0
    assert set(await rows_in(db, TAXABLE)) == {"ACMT", "ACMX"}
    assert (await positions_of(db, link))[("all", "ACMX")].missing_since == day2

    # The reading of a later day that still misses it removes it.
    await read(db, row, only, day=day3)
    assert await apply(db, link, today=day3) == 1
    assert set(await rows_in(db, TAXABLE)) == {"ACMT"}
    assert (await lines_of(db, link))[-1] == (
        "removed",
        TAXABLE,
        "ACMX",
        "No longer held",
        "Example Brokerage no longer lists it",
    )


async def test_a_holding_listed_with_no_units_goes_at_once(db):
    link, row = await linked(
        db, [held("ACMT", "12", "25.00", "20"), held("ACMX", "2", "50.00", "40")]
    )
    await apply(db, link)
    await read(db, row, [held("ACMT", "12", "25.00", "20"), held("ACMX", "0", "50.00", "40")])
    assert await apply(db, link) == 1
    assert set(await rows_in(db, TAXABLE)) == {"ACMT"}
    assert (await lines_of(db, link))[-1] == (
        "removed",
        TAXABLE,
        "ACMX",
        "No longer held",
        "Example Brokerage reports none",
    )


async def test_a_sync_row_no_position_accounts_for_goes_and_typed_rows_stay(db):
    link, _ = await linked(db, [held("ACMT", "12", "25.00", "20")])
    stray = await security(db, "ACMY")
    await apply(db, link)
    taxable = await db.scalar(select(PortfolioAccount).where(PortfolioAccount.label == TAXABLE))
    other = PortfolioAccount(label="Example Other")
    db.add(other)
    for source, account in (("sync", taxable), ("ui", taxable), ("sync", other)):
        db.add(
            PositionTransaction(
                security_id=stray.id,
                portfolio_account=account,
                type="buy",
                shares=D("1"),
                price=D("10"),
                sort_index=500,
                source=source,
            )
        )
    await db.commit()
    assert await apply(db, link) == 0
    assert set(await rows_in(db, TAXABLE)) == {"ACMT"}
    assert set(await rows_in(db, TAXABLE, "ui")) == {"ACMY"}
    # Another account's sync row is release_orphans' to deal with, not this link's.
    assert set(await rows_in(db, "Example Other")) == {"ACMY"}


async def test_the_cash_position_is_never_a_row(db):
    link, _ = await linked(
        db,
        [
            held("ACMT", "12", "25.00", "20"),
            held("CASHX", "250", "1.00", "1", kind="mutualfund", cash_equivalent=True),
        ],
    )
    await apply(db, link)
    assert set(await rows_in(db, TAXABLE)) == {"ACMT"}
    assert set(await positions_of(db, link)) == {("all", "ACMT")}


# --- securities and prices (§6.4) -------------------------------------------------------------


async def test_securities_are_created_quote_fed_or_priced_by_hand(db):
    link, _ = await linked(
        db,
        [
            held("ACMT", "1", "10.00", "9", kind="etf", name="Acme Total Market"),
            held("ACMF", "1", "10.00", "9", kind="mutualfund"),
            held("ACMA", "1", "10.00", "9", kind="adr"),
            held("ACMP", "2", "30.00", "25", exchange=None, kind="other", name="Acme Private"),
        ],
    )
    await apply(db, link)
    made = {
        sec.ticker: (sec.name, sec.holding_type, sec.is_manual_priced)
        for sec in (await db.execute(select(Security))).scalars()
    }
    assert made == {
        "ACMT": ("Acme Total Market", "etf", False),
        "ACMF": ("ACMF", "mutual_fund", False),
        "ACMA": ("ACMA", "stock", False),
        "ACMP": ("Acme Private", "private", True),
    }


async def test_a_read_writes_a_price_only_where_the_feed_has_none(db):
    fed = await security(db, "ACMT", price="11.00")  # the feed's: never touched
    by_hand = await security(db, "ACMM", price="5.00", source="manual")
    unquoted = await security(db, "ACMU")
    link, _ = await linked(
        db,
        [
            held("ACMT", "1", "10.00", "9"),
            held("ACMM", "1", "6.00", "5"),
            held("ACMU", "1", "7.00", "5"),
            held("ACMP", "1", "8.00", "5", exchange=None, kind="other"),
        ],
    )
    await apply(db, link)
    latest = {
        row.security_id: (row.price, row.source)
        for row in (
            await db.execute(select(LatestPrice).execution_options(populate_existing=True))
        ).scalars()
    }
    private = await ids_of_security(db, "ACMP")
    assert latest == {
        fed.id: (D("11.00"), "yfinance"),
        by_hand.id: (D("6.00"), "manual"),
        unquoted.id: (D("7.00"), "manual"),
        private: (D("8.00"), "manual"),
    }
    bars = (await db.execute(select(PriceHistory.security_id, PriceHistory.price_date))).all()
    assert sorted(bars) == sorted([(by_hand.id, TODAY), (unquoted.id, TODAY), (private, TODAY)])


async def test_a_reads_price_is_dated_by_its_reading_not_the_day_it_is_applied(db):
    unquoted = await security(db, "ACMU")
    two_days_ago = TODAY - timedelta(days=2)
    link, _ = await linked(db, [held("ACMU", "1", "7.00", "5")], day=two_days_ago)
    await apply(db, link)  # applied today: a setting changed, a link saved
    bars = (await db.execute(select(PriceHistory.security_id, PriceHistory.price_date))).all()
    assert bars == [(unquoted.id, two_days_ago)]


async def test_a_price_too_large_for_a_row_leaves_the_position_without_one(db):
    link, _ = await linked(db, [held("ACMT", "0.000001", "10.00", "100000000000")])
    await apply(db, link)
    assert await rows_in(db, TAXABLE) == {}
    position = (await positions_of(db, link))[("all", "ACMT")]
    assert (position.shares, position.cost) == (None, None)


async def test_a_cost_too_large_for_a_row_leaves_the_position_without_one(db):
    link, _ = await linked(db, [held("ACMT", "12", "25.00", "150")])
    # A share count of the reader's that makes the cost basis more than its column holds.
    await remember(db, link, "all", "ACMT", own_shares=D("9999999999"), own_shares_on=TODAY)
    await apply(db, link)
    assert await rows_in(db, TAXABLE) == {}
    position = (await positions_of(db, link))[("all", "ACMT")]
    assert (position.shares, position.cost, position.follow_cost) == (None, None, D("1800.00"))


async def test_a_row_whose_last_cost_cannot_be_written_either_is_left_out(db):
    link, _ = await linked(db, [held("ACMT", "1", "25.00")])
    await remember(
        db,
        link,
        "all",
        "ACMT",
        carried_cost=D("500000000000"),
        carried_units=D("1"),
        shares=D("1"),
        cost=D("500000000000"),
    )
    # 500 billion a share fits no row, this read or the last: no row, and no error.
    await apply(db, link)
    assert await rows_in(db, TAXABLE) == {}


# --- what is not applied ----------------------------------------------------------------------


async def test_a_paused_link_is_not_applied(db):
    link, _ = await linked(db, [held("ACMT", "12", "25.00", "20")], status="paused")
    assert await apply(db, link) == 0
    assert await rows_in(db, TAXABLE) == {}
    assert (await link_of(db, link)).applied_at is None


async def test_a_reading_with_no_holdings_stored_applies_nothing(db):
    link, row = await linked(db, [held("ACMT", "12", "25.00", "20")])
    await read(db, row, None, day=TODAY + timedelta(days=1), balance="300")
    assert await apply(db, link, today=TODAY + timedelta(days=1)) == 0
    assert await rows_in(db, TAXABLE) == {}
    assert (await link_of(db, link)).applied_at is None


# --- apply_read, the record of changes --------------------------------------------------------


async def test_apply_read_applies_each_active_link_read_today_and_lapses(db):
    connection = await cf.login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    today, _ = await linked(db, [held("ACMT", "12", "25.00", "20")], connection=connection)
    await remember(db, today, "all", "ACMT", own_shares=D("10"), own_shares_on=date(2026, 12, 5))
    yesterday, _ = await linked(
        db,
        [held("ACMX", "2", "50.00", "40")],
        account="Example IRA",
        external_id="st-2",
        connection=connection,
        day=TODAY - timedelta(days=1),
    )
    paused, _ = await linked(
        db,
        [held("ACMY", "2", "50.00", "40")],
        account="Example Paused",
        external_id="st-3",
        connection=connection,
        status="paused",
    )
    await apply_read(db, connection.id, today=TODAY, now=NOW)
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("240.00"))}  # lapsed on the read
    assert await rows_in(db, "Example IRA") == {}
    assert await rows_in(db, "Example Paused") == {}
    assert (await link_of(db, today)).applied_at == NOW
    assert (await link_of(db, yesterday)).applied_at is None


async def test_a_link_that_fails_to_apply_says_so_and_the_others_are_applied(
    db, monkeypatch, caplog
):
    caplog.set_level(logging.DEBUG)
    connection = await cf.login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    first, _ = await linked(db, [held("ACMT", "12", "25.00", "20")], connection=connection)
    second, _ = await linked(
        db,
        [held("ACMX", "2", "50.00", "40")],
        account="Example IRA",
        external_id="st-2",
        connection=connection,
    )
    real = position_store.apply_link

    async def failing(db, link, **kwargs):
        if link.id == first.id:
            await real(db, link, **kwargs)
            raise RuntimeError("ACMT 12 shares at 20")
        return await real(db, link, **kwargs)

    monkeypatch.setattr(position_store, "apply_link", failing)
    await apply_read(db, connection.id, today=TODAY, now=NOW)
    # The failed link wrote nothing, and says why; the other was applied.
    assert await rows_in(db, TAXABLE) == {}
    assert (await link_of(db, first)).problem == PROBLEM
    assert set(await rows_in(db, "Example IRA")) == {"ACMX"}
    assert (await link_of(db, second)).problem is None
    assert "RuntimeError" in caplog.text
    assert "ACMT" not in caplog.text and "shares at" not in caplog.text


async def test_record_change_writes_one_line_and_old_lines_are_dropped(db):
    link, _ = await linked(db, None)
    stored = await link_of(db, link)
    await record_change(db, stored, kind="linked", text="Linked: 3 holdings", at=NOW)
    await record_change(
        db,
        stored,
        kind="set",
        text="x" * 300,
        detail="y" * 300,
        ticker="ACMT",
        account="Example Other",
        at=NOW - timedelta(days=CHANGE_RETENTION_DAYS + 2),
    )
    await db.commit()
    lines = await lines_of(db, link)
    assert lines[0] == ("linked", TAXABLE, None, "Linked: 3 holdings", None)
    assert (len(lines[1][3]), len(lines[1][4]), lines[1][1]) == (200, 200, "Example Other")

    await drop_old_changes(db, TODAY)
    await db.commit()
    assert [line[0] for line in await lines_of(db, link)] == ["linked"]
