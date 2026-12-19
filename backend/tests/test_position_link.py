"""Linking a brokerage account to Portfolio accounts (2026-12-18 portfolio positions spec §7):
the one plan behind the preview and the save, the save itself, a re-review, and the way back.
Invented names and figures only."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.models import (
    AppSetting,
    Connection,
    DividendPayment,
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
from app.schemas.connections import PortfolioLinkIn, PreviewTilesOut
from app.schemas.positions import PositionPatch
from app.services.connections.mapping import NotFound, Refused
from app.services.connections.position_link import (
    NOT_READY,
    NotReady,
    plan_link,
    remove_link,
    remove_login_links,
    save_link,
    tiles_text,
)
from app.services.connections.position_store import apply_link
from app.services.connections.position_view import edit_position
from app.services.portfolio_accounts import resolve_portfolio_account
from tests import connections_factories as cf
from tests.test_position_store import folded, held, lines_of, positions_of, read, rows_in, security

D = Decimal
TODAY = date(2027, 1, 14)
NOW = datetime(2027, 1, 14, 22, 0, tzinfo=UTC)
TAXABLE = "Example Taxable"
PLAN = "Example Plan"
ESPP = "Example ESPP"
AWARDS = "Example Awards"


async def brokerage(
    db, entries, *, kind="investment", external_id="st-1", connection=None, **reading
):
    """A SnapTrade account with today's reading of `entries` (None: no reading)."""
    if connection is None:
        connection = await cf.login(
            db, "auth-1", provider="snaptrade", institution="Example Brokerage"
        )
    row = await cf.external(db, connection, external_id, kind=kind, name="Individual")
    await db.commit()
    if entries is not None:
        await read(db, row, entries, **reading)
    return row


async def typed(
    db,
    label: str,
    ticker: str,
    shares: str,
    price: str,
    *,
    type: str = "buy",
    source: str = "ui",
    fees: str | None = None,
    txn_date: date | None = None,
    sort_index: int = 10,
) -> PositionTransaction:
    account, _ = await resolve_portfolio_account(db, label)
    sec = await db.scalar(select(Security).where(Security.ticker == ticker))
    txn = PositionTransaction(
        security_id=sec.id,
        portfolio_account=account,
        type=type,
        txn_date=txn_date,
        shares=D(shares),
        price=D(price),
        fees=None if fees is None else D(fees),
        sort_index=sort_index,
        source=source,
        import_key=sort_index if source == "import" else None,
    )
    db.add(txn)
    await db.commit()
    return txn


def body(account: str = TAXABLE, **values) -> PortfolioLinkIn:
    return PortfolioLinkIn(account=account, **values)


async def plan(db, row, **values):
    return (await plan_link(db, row.id, body(**values), today=TODAY)).preview


async def save(db, row, **values) -> None:
    await save_link(db, row.id, body(**values), today=TODAY, now=NOW)
    await db.commit()


def by_key(preview) -> dict:
    return {r.key: r for r in preview.rows}


def figures(r) -> tuple:
    return (
        None if r.before is None else (r.before.shares, r.before.avg_cost, str(r.before.cost)),
        None if r.after is None else (r.after.shares, r.after.avg_cost, str(r.after.cost)),
    )


async def link_row(db, row) -> PortfolioLink:
    return await db.scalar(
        select(PortfolioLink)
        .where(PortfolioLink.connection_account_id == row.id)
        .execution_options(populate_existing=True)
    )


async def count(db, model, *where) -> int:
    return await db.scalar(select(func.count()).select_from(model).where(*where))


# --- ready or not ------------------------------------------------------------------------------


async def test_an_account_whose_holdings_were_read_before_costs_is_not_ready(db):
    row = await brokerage(db, None)
    await cf.reading(db, row, TODAY, "300.00", holdings=[("ACMT", "12", "25.00")])
    await db.commit()
    preview = await plan(db, row)
    assert preview.ready is False and preview.reason == NOT_READY
    assert preview.model_dump(exclude={"ready", "reason"}) == {
        "read_on": None,
        "read_at": None,
        "institution": None,
        "account_name": None,
        "account": None,
        "rest_account": None,
        "award_cost": None,
        "linked": False,
        "new_accounts": [],
        "awards": None,
        "tiles": None,
        "cost_before": None,
        "cost_after": None,
        "value_before": None,
        "value_after": None,
        "rows": [],
        "left_out": [],
        "dividends_removed": 0,
    }
    with pytest.raises(NotReady):
        await save_link(db, row.id, body(), today=TODAY, now=NOW)


async def test_an_account_never_read_is_not_ready_and_an_empty_list_is(db):
    row = await brokerage(db, None)
    assert (await plan(db, row)).ready is False
    await read(db, row, [])
    preview = await plan(db, row)
    assert preview.ready is True and preview.rows == [] and preview.new_accounts == [TAXABLE]


# --- a plain first link ------------------------------------------------------------------------


async def plain_setup(db):
    await security(db, "ACMT", price="25.00")
    await security(db, "ACMY", price="40.00")
    await security(db, "ACMZ", price="5.00")
    await typed(db, TAXABLE, "ACMT", "10", "20", sort_index=10)
    await typed(db, TAXABLE, "ACMY", "6", "30", sort_index=20, source="import")
    await typed(db, TAXABLE, "ACMY", "1", "36", type="sell", sort_index=30, source="import")
    await typed(db, TAXABLE, "ACMZ", "4", "5", sort_index=40)
    return await brokerage(
        db,
        [
            held("ACMT", "12", "25.00", "20.5", kind="etf", name="Acme Total Market"),
            held("ACMX", "3.5", "10.00", "7.123456", name="Acme Index"),
            held("CASHX", "250", "1.00", "1", cash_equivalent=True, name="Core Money Market"),
        ],
        cash="0",
    )


async def test_a_first_link_previews_what_the_save_then_writes(db):
    row = await plain_setup(db)
    preview = await plan(db, row)
    assert preview.ready and preview.linked is False
    assert (preview.institution, preview.account_name, preview.read_on) == (
        "Example Brokerage",
        "Individual",
        TODAY,
    )
    assert preview.new_accounts == []
    rows = by_key(preview)
    assert set(rows) == {
        "all:ACMT",
        "all:ACMX",
        f"removed:{TAXABLE}:ACMY",
        f"removed:{TAXABLE}:ACMZ",
    }
    acmt = rows["all:ACMT"]
    assert (acmt.status, acmt.cost_source, acmt.public, acmt.new_security) == (
        "shares",
        "reported",
        True,
        False,
    )
    assert figures(acmt) == (("10", "20.0000", "200.00"), ("12", "20.5000", "246.00"))
    acmx = rows["all:ACMX"]
    assert (acmx.status, acmx.new_security, acmx.security_id, acmx.before) == (
        "added",
        True,
        None,
        None,
    )
    assert figures(acmx)[1] == ("3.5", "7.1229", "24.93")
    acmy = rows[f"removed:{TAXABLE}:ACMY"]
    assert (acmy.status, acmy.kept, acmy.after, str(acmy.realized)) == (
        "removed",
        False,
        None,
        "6.00",
    )
    assert rows[f"removed:{TAXABLE}:ACMZ"].realized is None
    assert preview.tiles.model_dump() == {
        "same": 0,
        "shares": 1,
        "cost": 0,
        "removed": 2,
        "added": 1,
    }
    assert [(e.symbol, e.name, str(e.value)) for e in preview.left_out] == [
        ("CASHX", "Core Money Market", "250.00")
    ]
    # 200 + 5 × 30 + 20; 10 × 25 + 5 × 40 + 4 × 5 before; the new ACMX at the read's price after.
    assert (str(preview.cost_before), str(preview.cost_after)) == ("370.00", "270.93")
    assert (str(preview.value_before), str(preview.value_after)) == ("470.00", "335.00")

    await save(db, row)
    assert await folded(db, TAXABLE) == {
        "ACMT": (D("12"), D("246.00")),
        "ACMX": (D("3.5"), D("24.93")),
    }
    assert await rows_in(db, TAXABLE, "ui") == {}
    assert await rows_in(db, TAXABLE, "import") == {}
    link = await link_row(db, row)
    assert (link.status, link.account, link.rest_account, link.award_cost) == (
        "active",
        TAXABLE,
        None,
        "close",
    )
    assert link.before == [
        {
            "ticker": "ACMT",
            "account": TAXABLE,
            "type": "buy",
            "txn_date": None,
            "shares": "10.000000",
            "price": "20.0000",
            "fees": None,
            "split_factor": None,
            "notes": None,
            "source": "ui",
        },
        {**link.before[1], "ticker": "ACMY", "type": "buy", "source": "import"},
        {**link.before[2], "ticker": "ACMY", "type": "sell", "source": "import"},
        {**link.before[3], "ticker": "ACMZ", "type": "buy", "source": "ui"},
    ]
    # One line for the save, none per holding.
    assert await lines_of(db, link) == [
        (
            "linked",
            TAXABLE,
            None,
            "Linked: 1 share count changes, 2 no longer held, 1 added",
            None,
        )
    ]

    again = await plan(db, row)
    assert again.linked is True
    assert again.tiles.model_dump() == {"same": 2, "shares": 0, "cost": 0, "removed": 0, "added": 0}
    assert str(again.cost_before) == str(preview.cost_after)
    assert str(again.value_before) == str(preview.value_after)


@pytest.mark.parametrize(
    ("tiles", "said"),
    [
        (
            {"same": 36, "shares": 5, "cost": 17, "removed": 10, "added": 2},
            "36 stay as they are, 5 share counts change, 17 average costs change, "
            "10 no longer held, 2 added",
        ),
        (
            {"same": 1, "shares": 1, "cost": 1, "removed": 1, "added": 1},
            "1 stays as it is, 1 share count changes, 1 average cost changes, "
            "1 no longer held, 1 added",
        ),
        ({"same": 0, "shares": 3, "cost": 0, "removed": 0, "added": 0}, "3 share counts change"),
        ({"same": 0, "shares": 0, "cost": 0, "removed": 0, "added": 0}, "no holdings"),
    ],
)
def test_the_line_a_save_records_names_only_what_happened(tiles, said):
    """Each count in its own words, singular for one, and a count of none left out."""
    assert tiles_text(PreviewTilesOut(**tiles)) == said


async def test_kept_positions_stay_as_typed_rows_and_an_imported_one_becomes_typed(db):
    row = await plain_setup(db)
    acmy = await db.scalar(select(Security.id).where(Security.ticker == "ACMY"))
    keep = [{"account": TAXABLE, "security_id": acmy}]
    preview = await plan(db, row, keep=keep)
    rows = by_key(preview)
    assert rows[f"removed:{TAXABLE}:ACMY"].kept is True
    assert rows[f"removed:{TAXABLE}:ACMZ"].kept is False
    assert str(preview.cost_after) == "420.93"  # ACMY's 150 stays
    await save(db, row, keep=keep)
    assert set(await rows_in(db, TAXABLE, "ui")) == {"ACMY"}
    assert await rows_in(db, TAXABLE, "import") == {}
    assert (await folded(db, TAXABLE))["ACMY"] == (D("5"), D("150.00"))
    assert [entry["ticker"] for entry in (await link_row(db, row)).before] == ["ACMT", "ACMZ"]


async def test_no_row_left_in_a_linked_account_keeps_a_workbook_key(db):
    row = await plain_setup(db)
    # A position sold out, which the plan never touches, and one kept: both imported.
    await security(db, "ACMW", price="12.00")
    await typed(db, TAXABLE, "ACMW", "3", "10", sort_index=50, source="import")
    await typed(db, TAXABLE, "ACMW", "3", "12", type="sell", sort_index=60, source="import")
    acmy = await db.scalar(select(Security.id).where(Security.ticker == "ACMY"))
    await save(db, row, keep=[{"account": TAXABLE, "security_id": acmy}])
    left = (
        await db.execute(
            select(PositionTransaction.source, PositionTransaction.import_key, Security.ticker)
            .join(Security, Security.id == PositionTransaction.security_id)
            .where(PositionTransaction.source != "sync")
            .execution_options(populate_existing=True)
        )
    ).all()
    assert sorted(left) == [
        ("ui", None, "ACMW"),
        ("ui", None, "ACMW"),
        ("ui", None, "ACMY"),
        ("ui", None, "ACMY"),
    ]


async def test_a_preview_writes_nothing(db, forbid_writes):
    row = await plain_setup(db)
    before = await count(db, PositionTransaction)
    with forbid_writes():
        await plan(db, row, positions=[{"part": "all", "symbol": "ACMX", "left_off": True}])
    assert await count(db, PositionTransaction) == before
    assert await count(db, PortfolioLink) == 0
    assert await count(db, PortfolioAccount) == 1


async def test_a_new_label_is_named_and_made_only_by_the_save(db):
    row = await brokerage(db, [held("ACMT", "2", "25.00", "20")])
    preview = await plan(db, row, account="  Example New  ")
    assert (preview.account, preview.new_accounts) == ("Example New", ["Example New"])
    assert await count(db, PortfolioAccount) == 0
    await save(db, row, account="Example New")
    assert await count(db, PortfolioAccount, PortfolioAccount.label == "Example New") == 1


async def test_left_off_and_a_choice_for_a_holding_not_listed(db):
    row = await brokerage(db, [held("ACMT", "2", "25.00", "20"), held("ACMX", "1", "10.00", "9")])
    positions = [
        {"part": "all", "symbol": "acmx", "left_off": True},
        {"part": "all", "symbol": "ACMQ", "left_off": True},  # not listed: ignored
    ]
    preview = await plan(db, row, positions=positions)
    assert by_key(preview)["all:ACMX"].status == "left_off"
    assert preview.tiles.added == 1
    await save(db, row, positions=positions)
    assert set(await rows_in(db, TAXABLE)) == {"ACMT"}
    stored = await positions_of(db, await link_row(db, row))
    assert stored[("all", "ACMX")].left_off is True
    assert ("all", "ACMQ") not in stored


# --- refusals ----------------------------------------------------------------------------------


async def refused(db, row, **values) -> str:
    with pytest.raises(Refused) as caught:
        await plan_link(db, row.id, body(**values), today=TODAY)
    return caught.value.message


async def test_refusals_say_why(db):
    await security(db, "ACMX", price="50.00")
    row = await brokerage(
        db,
        [
            held("PLN1", "40", "25.00", exchange=None, kind="other"),
            held("PLN2", "10", "10.00", exchange=None, kind="other"),
            held("ACMT", "1", "10.00", "9"),
        ],
    )
    assert "1 to 80" in await refused(db, row, account="   ")
    assert "1 to 80" in await refused(db, row, account="x" * 81)
    assert "two different" in await refused(db, row, account=ESPP, rest_account=f" {ESPP}")
    assert "No security has the ticker ACMQ" in await refused(
        db, row, positions=[{"part": "all", "symbol": "PLN1", "shown_as": "acmq"}]
    )
    both = [
        {"part": "all", "symbol": "PLN1", "shown_as": "ACMX"},
        {"part": "all", "symbol": "PLN2", "shown_as": "ACMX"},
    ]
    assert "cannot both be shown as ACMX" in await refused(db, row, positions=both)
    assert "not carried" in await refused(
        db, row, positions=[{"part": "all", "symbol": "ACMT", "cost": "5"}]
    )
    assert "below zero" in await refused(
        db, row, positions=[{"part": "all", "symbol": "PLN1", "cost": "-1"}]
    )
    assert "Set the ESPP ticker" in await refused(db, row, account=ESPP, rest_account=AWARDS)
    db.add(AppSetting(key="espp_ticker", value={"value": "ACME"}))
    await db.commit()
    assert "does not hold ACME" in await refused(db, row, account=ESPP, rest_account=AWARDS)


async def test_a_label_kept_by_another_account_is_refused(db):
    first = await brokerage(db, [held("ACMT", "1", "10.00", "9")])
    await save(db, first, account=ESPP, rest_account=None)
    connection = await db.get(Connection, first.connection_id)
    second = await brokerage(
        db, [held("ACMT", "1", "10.00", "9")], external_id="st-2", connection=connection
    )
    assert (
        await refused(db, second, account=ESPP)
        == f"{ESPP} is already kept up to date by Individual."
    )
    link = await link_row(db, first)
    link.rest_account = AWARDS
    await db.commit()
    assert "already kept" in await refused(db, second, account=TAXABLE, rest_account=AWARDS)
    link.rest_account = None
    await db.commit()
    # The account's own link is no conflict.
    assert (await plan(db, first, account=ESPP)).ready


async def test_only_a_snaptrade_account_that_is_not_a_card_or_loan_can_link(db):
    bank = await cf.login(db, "item-1")
    plaid_row = await cf.external(db, bank, "a-1", kind="investment")
    card = await brokerage(db, [held("ACMT", "1", "10.00", "9")], kind="credit")
    await db.commit()
    assert "SnapTrade" in await refused(db, plaid_row)
    assert "SnapTrade" in await refused(db, card)
    with pytest.raises(NotFound):
        await plan_link(db, 9999, body(), today=TODAY)


# --- holdings with no public quote ---------------------------------------------------------------


async def fund_setup(db):
    await security(db, "ACMX", price="50.00")
    await security(db, "ACMT", price="30.00")
    await security(db, "ACMV", price="40.00")
    # Worth 900, 150 and 1500: ACMX within 25% of PLN1 (1000) and PLN3 (750), ACMT not of
    # PLN2's 100, ACMV of none.
    await typed(db, PLAN, "ACMX", "18", "38.8888", sort_index=10)
    await typed(db, PLAN, "ACMT", "5", "20", sort_index=20)
    await typed(db, PLAN, "ACMV", "37.5", "20", sort_index=30)
    return await brokerage(
        db,
        [
            held("PLN1", "40", "25.00", exchange=None, kind="other", name="Plan Fund One"),
            held("PLN2", "10", "10.00", exchange=None, kind="other"),
            held("PLN3", "30", "25.00", exchange=None, kind="other"),
        ],
    )


async def test_a_first_link_suggests_stand_ins_and_seeds_their_carried_cost(db):
    row = await fund_setup(db)
    preview = await plan(db, row, account=PLAN)
    rows = by_key(preview)
    pln1, pln2, pln3 = rows["all:PLN1"], rows["all:PLN2"], rows["all:PLN3"]
    # ACMX is 10% from PLN1 and 17% from PLN3: suggested once, to the closer.
    assert (pln1.ticker, pln1.stand_in.suggested, pln1.public) == ("ACMX", True, False)
    assert pln1.stand_in.model_dump() == {
        "units": "40",
        "price": "25.0000",
        "value": D("1000.00"),
        "quote": "50.0000",
        "suggested": True,
    }
    assert (pln3.ticker, pln3.stand_in) == ("PLN3", None)
    assert (pln2.ticker, pln2.new_security, pln2.cost_source) == ("PLN2", True, "carried")
    # 20 shares as ACMX against 18 typed: 700.00 typed + 2 × 50 at the quote, an estimate.
    assert figures(pln1) == (("18", "38.8889", "700.00"), ("20", "40.0000", "800.00"))
    assert pln1.carried.model_dump() == {
        "before": D("700.00"),
        "added": D("100.00"),
        "estimate": True,
        "parts": [{"on": None, "units": "2", "of": None, "close": "50.0000", "cost": D("100.00")}],
    }
    # No typed position: everything costed at the read's price.
    assert pln2.carried.before is None and str(pln2.carried.added) == "100.00"
    assert {r.key for r in preview.rows if r.status == "removed"} == {
        f"removed:{PLAN}:ACMT",
        f"removed:{PLAN}:ACMV",
    }

    await save(db, row, account=PLAN)
    assert await folded(db, PLAN) == {
        "ACMX": (D("20"), D("800.00")),
        "PLN2": (D("10"), D("100.00")),
        "PLN3": (D("30"), D("750.00")),
    }
    stored = await positions_of(db, await link_row(db, row))
    assert (stored[("all", "PLN1")].shown_as, stored[("all", "PLN1")].carried_cost) == (
        "ACMX",
        D("800.00"),
    )
    # A re-review suggests nothing, and keeps the stored choice.
    again = by_key(await plan(db, row, account=PLAN))
    assert again["all:PLN1"].ticker == "ACMX" and again["all:PLN1"].stand_in.suggested is False
    assert again["all:PLN1"].status == "same"


async def test_the_carried_seed_averages_out_when_the_row_will_hold_fewer_shares(db):
    await security(db, "ACMX", price="50.00")
    await typed(db, PLAN, "ACMX", "25", "40", sort_index=10)  # 1000, against PLN1's 1000
    row = await brokerage(db, [held("PLN1", "40", "25.00", exchange=None, kind="other")])
    pln1 = by_key(await plan(db, row, account=PLAN))["all:PLN1"]
    # 20 shares of 25 typed: 1000 × 20 ÷ 25.
    assert figures(pln1)[1] == ("20", "40.0000", "800.00")
    assert pln1.carried.model_dump() == {
        "before": D("1000.00"),
        "added": D("0.00"),
        "estimate": False,
        "parts": [],
    }


async def test_a_carried_cost_the_reader_types_is_used_as_is(db):
    await security(db, "ACMX", price="50.00")
    row = await brokerage(db, [held("PLN1", "40", "25.00", exchange=None, kind="other")])
    positions = [{"part": "all", "symbol": "PLN1", "shown_as": "ACMX", "cost": "777.777"}]
    pln1 = by_key(await plan(db, row, account=PLAN, positions=positions))["all:PLN1"]
    assert pln1.stand_in.suggested is False
    assert figures(pln1)[1] == ("20", "38.8890", "777.78")
    await save(db, row, account=PLAN, positions=positions)
    assert await folded(db, PLAN) == {"ACMX": (D("20"), D("777.78"))}


async def test_a_fund_whose_symbol_a_quote_fed_security_has_needs_a_choice(db):
    await security(db, "PLN1", price="9.00")
    row = await brokerage(db, [held("PLN1", "40", "25.00", exchange=None, kind="other")])
    pln1 = by_key(await plan(db, row, account=PLAN))["all:PLN1"]
    assert (pln1.status, pln1.ticker, pln1.after, pln1.carried) == (
        "needs_choice",
        None,
        None,
        None,
    )
    await save(db, row, account=PLAN)
    assert await rows_in(db, PLAN) == {}
    assert (await positions_of(db, await link_row(db, row)))[("all", "PLN1")].needs_choice


async def unvalued_setup(db, *, typed_rows: bool = True):
    """PLN1 chosen to be shown as ACMX, which has no price yet: the stand-in cannot be valued."""
    await security(db, "ACMX")
    if typed_rows:
        await typed(db, PLAN, "ACMX", "18", "40", sort_index=10)
        await typed(db, PLAN, "ACMX", "2", "45", sort_index=20, source="import")
    row = await brokerage(db, [held("PLN1", "40", "25.00", exchange=None, kind="other")])
    return row, [{"part": "all", "symbol": "PLN1", "shown_as": "ACMX"}]


async def test_a_stand_in_that_cannot_be_valued_takes_the_typed_position_over_as_it_stands(db):
    row, positions = await unvalued_setup(db)
    preview = await plan(db, row, account=PLAN, positions=positions)
    pln1 = by_key(preview)["all:PLN1"]
    assert pln1.status == "same"
    assert figures(pln1) == (("20", "40.5000", "810.00"), ("20", "40.5000", "810.00"))
    assert str(preview.cost_after) == "810.00"

    await save(db, row, account=PLAN, positions=positions)
    assert await folded(db, PLAN) == {"ACMX": (D("20"), D("810.00"))}
    assert set(await rows_in(db, PLAN)) == {"ACMX"}
    assert await rows_in(db, PLAN, "ui") == {} and await rows_in(db, PLAN, "import") == {}
    link = await link_row(db, row)
    assert [(e["ticker"], e["shares"]) for e in link.before] == [
        ("ACMX", "18.000000"),
        ("ACMX", "2.000000"),
    ]
    stored = (await positions_of(db, link))[("all", "PLN1")]
    assert (stored.shown_as, stored.shares, stored.cost) == ("ACMX", D("20"), D("810.00"))
    # Linked once; the save itself is quiet.
    assert [line[0] for line in await lines_of(db, link)] == ["linked"]

    # A re-review the same day changes nothing and keeps the row.
    await save(db, row, account=PLAN, positions=positions)
    assert await folded(db, PLAN) == {"ACMX": (D("20"), D("810.00"))}

    await remove_link(db, row.id, rows="restore")
    await db.commit()
    assert await rows_in(db, PLAN) == {}
    assert await folded(db, PLAN) == {"ACMX": (D("20"), D("810.00"))}
    assert len(await rows_in(db, PLAN, "ui")) == 1  # both rows are ACMX


async def test_a_taken_over_stand_in_follows_the_reading_once_it_can_be_valued(db):
    row, positions = await unvalued_setup(db)
    await save(db, row, account=PLAN, positions=positions)
    acmx = await db.scalar(select(Security).where(Security.ticker == "ACMX"))
    db.add(LatestPrice(security_id=acmx.id, price=D("50.00"), quoted_at=NOW, source="yfinance"))
    await db.commit()
    link = await link_row(db, row)
    await apply_link(db, link, today=TODAY, now=NOW, lapse=True)
    await db.commit()
    # 40 plan units × 25 ÷ 50 = 20 shares, at the typed position's cost: the cost it took over
    # is carried on, never replaced by what the units are worth at this read.
    assert await folded(db, PLAN) == {"ACMX": (D("20"), D("810.00"))}
    stored = (await positions_of(db, link))[("all", "PLN1")]
    assert (stored.carried_cost, stored.carried_units) == (D("810.00"), D("40"))
    # The count and the cost are what they were: nothing to say.
    assert [line[0] for line in await lines_of(db, link)] == ["linked"]


async def test_a_taken_over_stand_in_first_valued_at_another_count_says_so(db):
    row, positions = await unvalued_setup(db)
    await save(db, row, account=PLAN, positions=positions)
    acmx = await db.scalar(select(Security).where(Security.ticker == "ACMX"))
    db.add(LatestPrice(security_id=acmx.id, price=D("40.00"), quoted_at=NOW, source="yfinance"))
    await db.commit()
    link = await link_row(db, row)
    await apply_link(db, link, today=TODAY, now=NOW, lapse=True)
    await db.commit()
    # 40 plan units × 25 ÷ 40 = 25 shares, where 20 were typed; the cost stays the typed 810.00.
    assert await folded(db, PLAN) == {"ACMX": (D("25"), D("810.00"))}
    assert (await lines_of(db, link))[1:] == [
        ("shares", PLAN, "ACMX", "Shares 20 → 25", "as ACMX, first valued at this read"),
    ]


async def test_a_cost_typed_for_a_stand_in_that_cannot_be_valued_is_its_rows_cost(db):
    row, positions = await unvalued_setup(db)
    positions = [{**positions[0], "cost": "700"}]
    pln1 = by_key(await plan(db, row, account=PLAN, positions=positions))["all:PLN1"]
    assert pln1.status == "cost"
    assert figures(pln1) == (("20", "40.5000", "810.00"), ("20", "35.0000", "700.00"))
    await save(db, row, account=PLAN, positions=positions)
    assert await folded(db, PLAN) == {"ACMX": (D("20"), D("700.00"))}
    acmx = await db.scalar(select(Security).where(Security.ticker == "ACMX"))
    db.add(LatestPrice(security_id=acmx.id, price=D("50.00"), quoted_at=NOW, source="yfinance"))
    await db.commit()
    await apply_link(db, await link_row(db, row), today=TODAY, now=NOW, lapse=True)
    await db.commit()
    assert await folded(db, PLAN) == {"ACMX": (D("20"), D("700.00"))}


@pytest.mark.parametrize("how", ["review", "positions"])
async def test_a_cost_typed_later_for_a_taken_over_stand_in_is_its_rows_cost_at_once(db, how):
    row, positions = await unvalued_setup(db)
    await save(db, row, account=PLAN, positions=positions)
    if how == "review":
        again = [{**positions[0], "cost": "700"}]
        pln1 = by_key(await plan(db, row, account=PLAN, positions=again))["all:PLN1"]
        assert pln1.status == "cost"
        assert figures(pln1) == (("20", "40.5000", "810.00"), ("20", "35.0000", "700.00"))
        await save(db, row, account=PLAN, positions=again)
    else:
        position = (await positions_of(db, await link_row(db, row)))[("all", "PLN1")]
        patch = PositionPatch.model_validate({"cost": {"mode": "carried", "value": "700"}})
        await edit_position(db, position.id, patch, today=TODAY, now=NOW)
        await db.commit()
    # Still no price to value it by, and the row already holds the reader's figure.
    assert await folded(db, PLAN) == {"ACMX": (D("20"), D("700.00"))}

    acmx = await db.scalar(select(Security).where(Security.ticker == "ACMX"))
    db.add(LatestPrice(security_id=acmx.id, price=D("50.00"), quoted_at=NOW, source="yfinance"))
    await db.commit()
    link = await link_row(db, row)
    # The first read that values it carries the figure on: nothing moves, nothing to say.
    assert await apply_link(db, link, today=TODAY, now=NOW, lapse=True) == 0
    await db.commit()
    assert await folded(db, PLAN) == {"ACMX": (D("20"), D("700.00"))}
    stored = (await positions_of(db, link))[("all", "PLN1")]
    assert (stored.carried_cost, stored.carried_units) == (D("700.00"), D("40"))


async def test_a_cost_typed_in_a_review_drops_an_average_cost_standing_aside(db):
    await security(db, "ACMT", price="110.00")
    row = await brokerage(db, [held("ACMT", "10", "110.00", "100")])
    await save(db, row)
    link = await link_row(db, row)
    position = (await positions_of(db, link))[("all", "ACMT")]
    mine = PositionPatch.model_validate({"cost": {"mode": "own", "value": "80", "keep": True}})
    await edit_position(db, position.id, mine, today=TODAY, now=NOW)
    await db.commit()

    # No cost reported the next day: their 800.00 is carried on, their average kept for later.
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACMT", "10", "110.00")], day=day2)
    await apply_link(db, await link_row(db, row), today=day2, now=NOW, lapse=True)
    await db.commit()
    assert await folded(db, TAXABLE) == {"ACMT": (D("10"), D("800.00"))}

    # A cost typed for it in a review is their newest figure, and the only one from here.
    again = [{"part": "all", "symbol": "ACMT", "cost": "900"}]
    await save(db, row, positions=again)
    assert await folded(db, TAXABLE) == {"ACMT": (D("10"), D("900.00"))}
    stored = (await positions_of(db, await link_row(db, row)))[("all", "ACMT")]
    assert (stored.carried_cost, stored.own_cost, stored.own_cost_on, stored.own_cost_keep) == (
        D("900.00"),
        None,
        None,
        False,
    )

    # Reported again: the row follows the brokerage, with no average of theirs in the way.
    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("ACMT", "10", "110.00", "100")], day=day3)
    await apply_link(db, await link_row(db, row), today=day3, now=NOW, lapse=True)
    await db.commit()
    assert await folded(db, TAXABLE) == {"ACMT": (D("10"), D("1000.00"))}


@pytest.mark.parametrize("how", ["review", "positions"])
async def test_a_cost_typed_for_a_holding_held_over_covers_whatever_it_is_next_counted_at(db, how):
    await security(db, "ACMX", price="50.00")
    fund = {"exchange": None, "kind": "other"}
    row = await brokerage(db, [held("PLN1", "40", "25.00", **fund)])
    chosen = [{"part": "all", "symbol": "PLN1", "shown_as": "ACMX"}]
    await save(db, row, account=PLAN, positions=chosen)
    assert await folded(db, PLAN) == {"ACMX": (D("20"), D("1000.00"))}

    # The next day's reading holds 44 units and no price: it cannot be valued that day.
    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("PLN1", "44", None, **fund)], day=day2, balance="1100.00")
    link = await link_row(db, row)
    await apply_link(db, link, today=day2, now=NOW, lapse=True)
    await db.commit()
    if how == "review":
        again = [{**chosen[0], "cost": "900"}]
        pln1 = by_key(await plan(db, row, account=PLAN, positions=again))["all:PLN1"]
        assert pln1.status == "cost"
        assert figures(pln1) == (("20", "50.0000", "1000.00"), ("20", "45.0000", "900.00"))
        await save(db, row, account=PLAN, positions=again)
    else:
        position = (await positions_of(db, link))[("all", "PLN1")]
        patch = PositionPatch.model_validate({"cost": {"mode": "carried", "value": "900"}})
        await edit_position(db, position.id, patch, today=day2, now=NOW)
        await db.commit()
    assert await folded(db, PLAN) == {"ACMX": (D("20"), D("900.00"))}
    stored = (await positions_of(db, link))[("all", "PLN1")]
    # No count beside it: the 40 units last valued are not the 44 it is a cost for.
    assert (stored.carried_cost, stored.carried_units) == (D("900.00"), None)

    day3 = TODAY + timedelta(days=2)
    await read(db, row, [held("PLN1", "44", "25.00", **fund)], day=day3)
    await apply_link(db, await link_row(db, row), today=day3, now=NOW, lapse=True)
    await db.commit()
    # 44 units x 25 / 50 = 22 shares at the 900.00 typed for them, not 900.00 and 4 units more.
    assert await folded(db, PLAN) == {"ACMX": (D("22"), D("900.00"))}
    assert (await lines_of(db, link))[-1] == (
        "shares",
        PLAN,
        "ACMX",
        "Plan units 40 → 44",
        "shares 20 → 22 as ACMX",
    )


async def test_a_cost_typed_too_large_for_a_row_leaves_a_taken_over_position_as_typed(db):
    await security(db, "ACMT", price="25.00")
    await typed(db, TAXABLE, "ACMT", "1", "20", sort_index=10)
    row = await brokerage(db, [held("ACMT", "1", "25.00")])
    # 500 billion for one share is more than a row's price holds: no row can be written at it.
    positions = [{"part": "all", "symbol": "ACMT", "cost": "500000000000"}]
    acmt = by_key(await plan(db, row, positions=positions))["all:ACMT"]
    assert (acmt.status, figures(acmt)[1]) == ("same", ("1", "20.0000", "20.00"))
    await save(db, row, positions=positions)
    assert await folded(db, TAXABLE) == {"ACMT": (D("1"), D("20.00"))}
    assert set(await rows_in(db, TAXABLE)) == {"ACMT"}


async def test_a_holding_whose_count_was_not_read_takes_the_typed_position_over(db):
    await security(db, "ACMT", price="25.00")
    await typed(db, TAXABLE, "ACMT", "10", "20", sort_index=10)
    row = await brokerage(db, [held("ACMT", None, "25.00", "20.5")])
    acmt = by_key(await plan(db, row))["all:ACMT"]
    assert acmt.status == "same"
    assert figures(acmt) == (("10", "20.0000", "200.00"), ("10", "20.0000", "200.00"))
    await save(db, row)
    assert await folded(db, TAXABLE) == {"ACMT": (D("10"), D("200.00"))}
    assert set(await rows_in(db, TAXABLE)) == {"ACMT"}
    assert await rows_in(db, TAXABLE, "ui") == {}

    await read(db, row, [held("ACMT", "12", "25.00", "20.5")])
    link = await link_row(db, row)
    await apply_link(db, link, today=TODAY, now=NOW, lapse=True)
    await db.commit()
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("246.00"))}
    # The first read that counts it says what moved from the typed figures.
    assert (await lines_of(db, link))[1:] == [
        ("shares", TAXABLE, "ACMT", "Shares 10 → 12", "Example Brokerage reported"),
        (
            "cost",
            TAXABLE,
            "ACMT",
            "Average cost $20.00 → $20.50",
            "Example Brokerage now reports it",
        ),
    ]


async def test_a_taken_over_holding_with_no_reported_cost_carries_the_typed_cost_on(db):
    await security(db, "ACMT", price="25.00")
    await typed(db, TAXABLE, "ACMT", "10", "20", sort_index=10)
    row = await brokerage(db, [held("ACMT", None, "25.00")])
    await save(db, row)
    assert await folded(db, TAXABLE) == {"ACMT": (D("10"), D("200.00"))}

    await read(db, row, [held("ACMT", "12", "25.00")])
    link = await link_row(db, row)
    await apply_link(db, link, today=TODAY, now=NOW, lapse=True)
    await db.commit()
    # The 200.00 typed for 10 shares, and the 2 more at the read's 25.00: never 12 at 25.00.
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("250.00"))}
    said = (await lines_of(db, link))[1:]
    assert [line[:4] for line in said] == [
        ("shares", TAXABLE, "ACMT", "Shares 10 → 12"),
        ("cost", TAXABLE, "ACMT", "Cost basis $200.00 → $250.00"),
    ]


async def test_a_stand_in_that_cannot_be_valued_with_no_typed_position_has_no_row(db):
    row, positions = await unvalued_setup(db, typed_rows=False)
    pln1 = by_key(await plan(db, row, account=PLAN, positions=positions))["all:PLN1"]
    assert (pln1.status, pln1.after) == ("unvalued", None)
    await save(db, row, account=PLAN, positions=positions)
    assert await folded(db, PLAN) == {}
    stored = (await positions_of(db, await link_row(db, row)))[("all", "PLN1")]
    assert (stored.shares, stored.cost) == (None, None)


async def test_a_left_off_holding_that_cannot_be_valued_still_gives_its_typed_rows_up(db):
    row, positions = await unvalued_setup(db)
    positions = [{**positions[0], "left_off": True}]
    pln1 = by_key(await plan(db, row, account=PLAN, positions=positions))["all:PLN1"]
    assert (pln1.status, pln1.after) == ("left_off", None)
    await save(db, row, account=PLAN, positions=positions)
    assert await folded(db, PLAN) == {}
    assert len((await link_row(db, row)).before) == 2


async def test_the_automatic_dividends_of_a_stand_in_are_deleted(db):
    acmx = await security(db, "ACMX", price="50.00")
    await typed(db, PLAN, "ACMX", "20", "40", sort_index=10)
    account = await db.scalar(select(PortfolioAccount).where(PortfolioAccount.label == PLAN))
    for source, day in (
        ("auto", date(2026, 12, 1)),
        ("auto", date(2026, 9, 1)),
        ("manual", date(2026, 6, 1)),
    ):
        db.add(
            DividendPayment(
                security_id=acmx.id,
                portfolio_account=account,
                pay_date=day,
                ex_date=day if source == "auto" else None,
                amount=D("3.00"),
                source=source,
            )
        )
    await db.commit()
    row = await brokerage(db, [held("PLN1", "40", "25.00", exchange=None, kind="other")])
    preview = await plan(db, row, account=PLAN)
    assert preview.dividends_removed == 2
    await save(db, row, account=PLAN)
    assert await count(db, DividendPayment) == 1
    assert await count(db, DividendPayment, DividendPayment.source == "manual") == 1


# --- an awards account -------------------------------------------------------------------------


async def awards_setup(db, *, deposits=None, cost: str | None = None):
    db.add(AppSetting(key="espp_ticker", value={"value": "ACME"}))
    acme = await security(db, "ACME", price="20.00")
    for bought, shares, price in ((date(2026, 6, 30), "10", "8.5"), (date(2026, 12, 31), "5", "9")):
        db.add(
            EsppLot(
                purchase_date=bought,
                qualifying_date=date(2028, 6, 30),
                shares=D(shares),
                subscription_price=D(price),
                purchase_fmv=D("12"),
                purchase_price=D(price),
            )
        )
    db.add(PriceHistory(security_id=acme.id, price_date=date(2027, 1, 7), close=D("18.00")))
    await db.commit()
    return await brokerage(db, [held("ACME", "40", "20.00", cost)], deposits=deposits)


async def test_an_awards_link_divides_the_employers_stock_and_costs_the_vests_at_the_close(db):
    deposits = [{"on": "2027-01-08", "units": "10", "award": True}]
    row = await awards_setup(db, deposits=deposits)
    preview = await plan(db, row, account=ESPP, rest_account=AWARDS)
    assert preview.awards.model_dump() == {
        "ticker": "ACME",
        "held": "40",
        "lot_units": "15",
        "lots": [
            {
                "purchase_date": date(2026, 6, 30),
                "units": "10",
                "price": "8.5000",
                "cost": D("85.00"),
            },
            {
                "purchase_date": date(2026, 12, 31),
                "units": "5",
                "price": "9.0000",
                "cost": D("45.00"),
            },
        ],
        "deposits_read": True,
    }
    rows = by_key(preview)
    espp, rest = rows["espp:ACME"], rows["rest:ACME"]
    assert (espp.account, espp.cost_source, figures(espp)[1]) == (
        ESPP,
        "lots",
        ("15", "8.6667", "130.00"),
    )
    # 10 at the 7th's close (the 8th has none), 15 no vest explains at the read's price.
    assert (rest.account, rest.cost_source) == (AWARDS, "carried")
    assert figures(rest)[1] == ("25", "19.2000", "480.00")
    assert rest.carried.estimate is True
    assert [(p.on, p.units, p.of, p.close) for p in rest.carried.parts] == [
        (date(2027, 1, 8), "10", "10", "18.0000"),
        (None, "15", None, "20.0000"),
    ]
    await save(db, row, account=ESPP, rest_account=AWARDS)
    assert await folded(db, ESPP) == {"ACME": (D("15"), D("130.00"))}
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("480.00"))}


async def test_award_shares_with_no_cost_and_vests_not_read(db):
    row = await awards_setup(db)
    preview = await plan(db, row, account=ESPP, rest_account=AWARDS, award_cost="none")
    assert preview.awards.deposits_read is False
    rest = by_key(preview)["rest:ACME"]
    assert (rest.cost_source, figures(rest)[1], rest.carried) == (
        "none",
        ("25", "0.0000", "0.00"),
        None,
    )
    close = by_key(await plan(db, row, account=ESPP, rest_account=AWARDS))["rest:ACME"]
    assert [(p.on, p.units) for p in close.carried.parts] == [(None, "25")]


async def test_taken_over_award_parts_say_what_their_costs_became_when_first_counted(db):
    row = await awards_setup(db)
    await typed(db, ESPP, "ACME", "15", "10", sort_index=10)
    await typed(db, AWARDS, "ACME", "25", "18", sort_index=20)
    # The count of the employer's stock was not read: both parts are taken over as typed, but
    # for the cost the reader chooses here for the award shares, which is theirs at once.
    await read(db, row, [held("ACME", None, "20.00")])
    preview = by_key(await plan(db, row, account=ESPP, rest_account=AWARDS, award_cost="none"))
    assert (preview["espp:ACME"].status, preview["rest:ACME"].status) == ("same", "cost")
    after = preview["rest:ACME"].after
    assert (after.shares, str(after.cost)) == ("25", "0.00")
    await save(db, row, account=ESPP, rest_account=AWARDS, award_cost="none")
    assert await folded(db, ESPP) == {"ACME": (D("15"), D("150.00"))}
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("0.00"))}

    day2 = TODAY + timedelta(days=1)
    await read(db, row, [held("ACME", "40", "20.00")], day=day2)
    link = await link_row(db, row)
    await apply_link(db, link, today=day2, now=NOW, lapse=True)
    await db.commit()
    # The same counts, at the lots' cost and still at no cost: the cost that moved says so.
    assert await folded(db, ESPP) == {"ACME": (D("15"), D("130.00"))}
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("0.00"))}
    assert (await lines_of(db, link))[1:] == [
        ("cost", ESPP, "ACME", "Cost basis $150.00 → $130.00", "from your ESPP lots"),
    ]


async def test_an_awards_link_is_reviewed_after_the_account_stops_listing_the_employers_stock(db):
    row = await awards_setup(db)
    await save(db, row, account=ESPP, rest_account=AWARDS)
    await security(db, "ACMT", price="25.00")
    await read(db, row, [held("ACMT", "1", "25.00", "20")], day=TODAY + timedelta(days=1))

    # A new awards link is refused there (test_refusals_say_why); the one it has is not.
    preview = await plan(db, row, account=ESPP, rest_account=AWARDS)
    assert (preview.ready, preview.awards) == (True, None)
    rows = by_key(preview)
    assert (rows["all:ACMT"].account, rows["all:ACMT"].status) == (AWARDS, "added")
    # The employer's parts are not listed, and go only as any holding not listed does.
    assert (rows["espp:ACME"].status, rows["rest:ACME"].status) == ("same", "same")
    await save(db, row, account=ESPP, rest_account=AWARDS)
    assert await folded(db, ESPP) == {"ACME": (D("15"), D("130.00"))}
    assert await folded(db, AWARDS) == {
        "ACME": (D("25"), D("500.00")),
        "ACMT": (D("1"), D("20.00")),
    }
    # With the ESPP ticker cleared it is still reviewed: nothing is divided any more.
    setting = await db.scalar(select(AppSetting).where(AppSetting.key == "espp_ticker"))
    await db.delete(setting)
    await db.commit()
    assert (await plan(db, row, account=ESPP, rest_account=AWARDS)).ready is True


async def test_the_awards_block_is_offered_before_the_link_is_an_awards_link(db):
    row = await awards_setup(db)
    preview = await plan(db, row, account=ESPP)
    assert preview.awards is not None and by_key(preview)["all:ACME"].cost_source == "carried"


async def test_an_ordinary_account_holding_the_employers_stock_is_not_offered_the_division(db):
    # A brokerage account that bought a few of the employer's shares reports their cost: it is
    # not an awards account, so the preview does not offer to divide them by the ESPP lots.
    row = await awards_setup(db, cost="15.00")
    preview = await plan(db, row, account=TAXABLE)
    assert preview.awards is None
    assert by_key(preview)["all:ACME"].cost_source == "reported"
    # Asked for as an awards link all the same, it is one, and says what it divides.
    divided = await plan(db, row, account=ESPP, rest_account=AWARDS)
    assert divided.awards is not None and divided.awards.held == "40"


# --- re-reviewing ------------------------------------------------------------------------------


async def test_a_re_review_that_changes_nothing_records_nothing(db):
    row = await plain_setup(db)
    await save(db, row)
    link = await link_row(db, row)
    await save(db, row)
    assert [line[0] for line in await lines_of(db, link)] == ["linked"]


async def test_a_re_review_applies_a_changed_setting_and_restarts_a_paused_link(db):
    row = await plain_setup(db)
    await save(db, row)
    link = await link_row(db, row)
    link.status, link.paused_reason = "paused", "Paused for a test."
    await db.commit()
    # A typed row of a ticker the link writes, added since: the review takes it over.
    await typed(db, TAXABLE, "ACMT", "1", "1", sort_index=500)
    positions = [{"part": "all", "symbol": "ACMX", "left_off": True}]
    preview = await plan(db, row, positions=positions)
    assert by_key(preview)["all:ACMX"].status == "left_off"
    assert by_key(preview)["all:ACMT"].status == "shares"
    await save(db, row, positions=positions)
    link = await link_row(db, row)
    assert (link.status, link.paused_reason) == ("active", None)
    assert set(await rows_in(db, TAXABLE)) == {"ACMT"}
    assert await rows_in(db, TAXABLE, "ui") == {}
    assert [entry["ticker"] for entry in link.before] == ["ACMT", "ACMY", "ACMY", "ACMZ", "ACMT"]
    assert [line[3].split(":")[0] for line in await lines_of(db, link)] == ["Linked", "Reviewed"]


async def test_a_re_review_carries_a_cost_the_brokerage_stopped_reporting_from_its_last(db):
    await security(db, "ACMT", price="110.00")
    row = await brokerage(db, [held("ACMT", "10", "110.00", "100")])
    await save(db, row)
    link = await link_row(db, row)
    link.status, link.paused_reason = "paused", "Paused for a test."
    await db.commit()
    await read(db, row, [held("ACMT", "12", "110.00")])

    acmt = by_key(await plan(db, row))["all:ACMT"]
    assert (acmt.cost_source, figures(acmt)[1]) == ("carried", ("12", "101.6667", "1220.00"))
    assert (acmt.carried.before, acmt.carried.added) == (D("1000.00"), D("220.00"))
    await save(db, row)
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("1220.00"))}

    # A carried cost the reader types in the same review stands over the one last reported.
    link = await link_row(db, row)
    link.status, link.paused_reason = "paused", "Paused for a test."
    position = (await positions_of(db, link))[("all", "ACMT")]
    position.reported_cost, position.follow_cost, position.units = D("100"), D("1000.00"), D("10")
    await db.commit()
    positions = [{"part": "all", "symbol": "ACMT", "cost": "1500"}]
    acmt = by_key(await plan(db, row, positions=positions))["all:ACMT"]
    assert figures(acmt)[1] == ("12", "125.0000", "1500.00")
    await save(db, row, positions=positions)
    assert await folded(db, TAXABLE) == {"ACMT": (D("12"), D("1500.00"))}


async def test_a_re_review_changes_the_cost_of_award_shares(db):
    row = await awards_setup(db)
    await save(db, row, account=ESPP, rest_account=AWARDS, award_cost="none")
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("0.00"))}
    await save(db, row, account=ESPP, rest_account=AWARDS, award_cost="close")
    assert (await link_row(db, row)).award_cost == "close"
    assert await folded(db, AWARDS) == {"ACME": (D("25"), D("500.00"))}
    # Left out, award_cost is kept as stored.
    preview = await plan_link(
        db, row.id, PortfolioLinkIn(account=ESPP, rest_account=AWARDS), today=TODAY
    )
    assert preview.preview.award_cost == "close"


async def test_by_default_a_linked_account_keeps_typed_positions_no_longer_held(db):
    row = await brokerage(db, [held("ACMT", "2", "25.00", "20")])
    await save(db, row)
    await security(db, "ACMY", price="40.00")
    await typed(db, TAXABLE, "ACMY", "1", "30", sort_index=600)
    acmy = by_key(await plan(db, row))[f"removed:{TAXABLE}:ACMY"]
    assert (acmy.status, acmy.kept) == ("removed", True)
    await save(db, row)
    assert set(await rows_in(db, TAXABLE, "ui")) == {"ACMY"}


MOVED_TO_OTHER = (
    f"This account already keeps {TAXABLE} up to date. Choose Not on Portfolio to stop that "
    "first, then link it again."
)


async def test_a_link_is_not_moved_to_another_label_in_place(db):
    row = await brokerage(db, [held("ACMT", "2", "25.00", "20")])
    await save(db, row)
    link_id = (await link_row(db, row)).id
    sync_rows = await rows_in(db, TAXABLE)
    assert await refused(db, row, account="Example Other") == MOVED_TO_OTHER
    with pytest.raises(Refused) as caught:
        await save_link(db, row.id, body(account="Example Other"), today=TODAY, now=NOW)
    assert caught.value.message == MOVED_TO_OTHER
    await db.commit()  # whatever the save had written would be kept
    assert await rows_in(db, TAXABLE) == sync_rows
    assert await rows_in(db, TAXABLE, "ui") == {}
    assert await count(db, PortfolioAccount, PortfolioAccount.label == "Example Other") == 0
    assert await count(db, PositionTransaction) == 1
    again = await link_row(db, row)
    assert (again.id, again.account, again.rest_account) == (link_id, TAXABLE, None)
    assert [line[0] for line in await lines_of(db, again)] == ["linked"]


async def test_a_paused_link_is_not_moved_either(db):
    row = await brokerage(db, [held("ACMT", "2", "25.00", "20")])
    await save(db, row)
    link = await link_row(db, row)
    link.status, link.paused_reason = "paused", "Paused for a test."
    await db.commit()
    assert await refused(db, row, account="Example Other") == MOVED_TO_OTHER


async def test_a_link_of_one_account_is_not_made_an_awards_link_in_place_and_back(db):
    row = await awards_setup(db)
    await save(db, row, account=ESPP)
    assert await refused(db, row, account=ESPP, rest_account=AWARDS) == (
        f"This account already keeps {ESPP} up to date. Choose Not on Portfolio to stop that "
        "first, then link it again."
    )
    await remove_link(db, row.id, rows="restore")
    await db.commit()
    await save(db, row, account=ESPP, rest_account=AWARDS)
    assert await refused(db, row, account=ESPP) == (
        f"This account already keeps {ESPP} and {AWARDS} up to date. Choose Not on Portfolio "
        "to stop that first, then link it again."
    )
    assert await refused(db, row, account=AWARDS, rest_account=ESPP) == (
        f"This account already keeps {ESPP} and {AWARDS} up to date. Choose Not on Portfolio "
        "to stop that first, then link it again."
    )


# --- the way back ------------------------------------------------------------------------------


async def test_unlinking_keeps_the_rows_as_typed_rows(db):
    row = await plain_setup(db)
    await save(db, row)
    link = await link_row(db, row)
    assert await remove_link(db, row.id, rows="keep") == 0
    await db.commit()
    assert await count(db, PortfolioLink) == 0
    assert await count(db, PortfolioLinkPosition) == 0
    assert await count(db, PortfolioLinkChange) == 0
    assert await rows_in(db, TAXABLE) == {}
    assert set(await rows_in(db, TAXABLE, "ui")) == {"ACMT", "ACMX"}
    assert link.id is not None


async def test_unlinking_with_restore_puts_back_the_rows_from_before_in_their_order(db):
    row = await plain_setup(db)
    await save(db, row)
    link = await link_row(db, row)
    link.before = [
        *link.before,
        {**link.before[0], "ticker": "ACMQ"},  # its security is gone
        {**link.before[0], "account": "Example Old", "txn_date": "2026-03-02", "fees": "1.50"},
    ]
    await db.commit()
    assert await remove_link(db, row.id, rows="restore") == 1
    await db.commit()
    assert await rows_in(db, TAXABLE) == {}
    txns = list(
        (
            await db.execute(
                select(PositionTransaction).order_by(
                    PositionTransaction.sort_index, PositionTransaction.id
                )
            )
        ).scalars()
    )
    assert [(t.account, t.source, t.type, t.shares) for t in txns] == [
        (TAXABLE, "ui", "buy", D("10")),
        (TAXABLE, "ui", "buy", D("6")),
        (TAXABLE, "ui", "sell", D("1")),
        (TAXABLE, "ui", "buy", D("4")),
        ("Example Old", "ui", "buy", D("10")),
    ]
    assert (txns[-1].txn_date, txns[-1].fees) == (date(2026, 3, 2), D("1.50"))
    assert await folded(db, TAXABLE) == {
        "ACMT": (D("10"), D("200.00")),
        "ACMY": (D("5"), D("150.00")),
        "ACMZ": (D("4"), D("20.00")),
    }


async def test_removing_a_login_removes_its_links_and_keeps_their_rows(db):
    row = await brokerage(db, [held("ACMT", "2", "25.00", "20")])
    await save(db, row)
    await remove_login_links(db, row.connection_id)
    await db.commit()
    assert await count(db, PortfolioLink) == 0
    assert set(await rows_in(db, TAXABLE, "ui")) == {"ACMT"}


async def test_unlinking_an_account_with_no_link_changes_nothing_and_an_unknown_one_is_404(db):
    row = await brokerage(db, [held("ACMT", "2", "25.00", "20")])
    assert await remove_link(db, row.id, rows="restore") == 0
    with pytest.raises(NotFound):
        await remove_link(db, 9999, rows="keep")
