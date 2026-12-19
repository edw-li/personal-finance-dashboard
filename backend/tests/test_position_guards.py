"""What keeps the ledger, the importer, dividends and a restore from fighting a link
(2026-12-18 portfolio positions spec §6.5, §6.6): the labels links name, the stand-ins' rows,
the sync rows no link accounts for, and pausing every link. Invented names and figures only."""

from decimal import Decimal

from sqlalchemy import select

from app.models import (
    PortfolioLink,
    PortfolioLinkChange,
    PortfolioLinkPosition,
    PositionTransaction,
    Security,
)
from app.services.connections.position_guards import (
    RESTORED,
    forget_rows_from_before,
    linked_labels,
    pause_links,
    release_orphans,
    stand_in_pairs,
)
from tests import connections_factories as cf
from tests.portfolio_factories import acct


async def _link(db, external_id: str, account: str, **values) -> PortfolioLink:
    login = await cf.login(
        db, f"login-{external_id}", provider="snaptrade", institution="Example Brokerage"
    )
    row = await cf.external(db, login, external_id, kind="investment", name="Individual")
    link = PortfolioLink(connection_account_id=row.id, account=account, **values)
    db.add(link)
    await db.flush()
    return link


def _position(link: PortfolioLink, part: str, symbol: str, shown_as: str | None = None):
    return PortfolioLinkPosition(
        link_id=link.id, part=part, symbol=symbol, shown_as=shown_as, cost_source="carried"
    )


def _row(security: Security, label: str, source: str, shares: str = "1") -> PositionTransaction:
    return PositionTransaction(
        security_id=security.id,
        portfolio_account=acct(label),
        type="buy",
        shares=Decimal(shares),
        price=Decimal("10"),
        sort_index=10,
        source=source,
    )


async def _securities(db, *tickers: str) -> dict[str, Security]:
    rows = {ticker: Security(ticker=ticker, name=ticker, holding_type="etf") for ticker in tickers}
    db.add_all(rows.values())
    await db.flush()
    return rows


async def test_linked_labels_are_every_label_any_link_names(db):
    assert await linked_labels(db) == set()
    await _link(db, "a", "Example Taxable")
    await _link(
        db,
        "b",
        "Example ESPP",
        rest_account="Example Awards",
        status="paused",
        paused_reason="Paused.",
    )
    assert await linked_labels(db) == {"Example Taxable", "Example ESPP", "Example Awards"}


async def test_release_orphans_turns_sync_rows_no_link_names_into_typed_rows(db):
    sec = await _securities(db, "ACMT", "ACMX")
    await _link(db, "a", "Example Taxable")
    await _link(db, "b", "Example ESPP", rest_account="Example Awards", status="paused")
    db.add_all(
        [
            _row(sec["ACMT"], "Example Taxable", "sync"),
            _row(sec["ACMT"], "Example Awards", "sync"),  # a paused link still names it
            _row(sec["ACMT"], "Example Gone", "sync"),
            _row(sec["ACMX"], "Example Gone", "sync"),
            _row(sec["ACMT"], "Example Gone", "import"),
            _row(sec["ACMT"], "Example Gone", "ui"),
        ]
    )
    await db.commit()

    assert await release_orphans(db) == 2
    await db.commit()
    rows = await db.execute(select(PositionTransaction).execution_options(populate_existing=True))
    assert sorted((t.account, t.source) for t in rows.scalars()) == [
        ("Example Awards", "sync"),
        ("Example Gone", "import"),
        ("Example Gone", "ui"),
        ("Example Gone", "ui"),
        ("Example Gone", "ui"),
        ("Example Taxable", "sync"),
    ]
    assert await release_orphans(db) == 0


async def test_pause_links_pauses_every_active_link_with_one_line_each(db):
    active = await _link(db, "a", "Example Taxable")
    other = await _link(db, "b", "Example IRA")
    paused = await _link(db, "c", "Example Old", status="paused", paused_reason="Earlier.")
    await db.commit()

    assert await pause_links(db, RESTORED) == 2
    await db.commit()
    links = {
        link.id: link
        for link in (
            await db.execute(select(PortfolioLink).execution_options(populate_existing=True))
        ).scalars()
    }
    assert (links[active.id].status, links[active.id].paused_reason) == ("paused", RESTORED)
    assert (links[other.id].status, links[other.id].paused_reason) == ("paused", RESTORED)
    assert links[paused.id].paused_reason == "Earlier."  # already paused: left as it was
    lines = (await db.execute(select(PortfolioLinkChange))).scalars().all()
    assert sorted((line.link_id, line.account, line.kind, line.text) for line in lines) == [
        (active.id, "Example Taxable", "paused", RESTORED),
        (other.id, "Example IRA", "paused", RESTORED),
    ]
    assert all(line.ticker is None and line.position_id is None for line in lines)
    assert RESTORED == (
        "The books were restored from a snapshot. Review this link to start it again."
    )


BEFORE = [
    {
        "ticker": "ACMT",
        "account": "Example Taxable",
        "type": "buy",
        "txn_date": None,
        "shares": "4.000000",
        "price": "10.0000",
        "fees": None,
        "split_factor": None,
        "notes": None,
        "source": "ui",
    }
]


def _before(account: str, ticker: str = "ACMT") -> dict:
    return {**BEFORE[0], "account": account, "ticker": ticker}


async def _befores(db) -> dict[int, list | None]:
    links = await db.execute(select(PortfolioLink).execution_options(populate_existing=True))
    return {link.id: link.before for link in links.scalars()}


async def test_a_link_forgets_the_rows_from_before_that_the_ledger_holds_again_as_typed_rows(db):
    sec = await _securities(db, "ACMT", "ACMX")
    # A ledger from before the link: the typed row it took over is back, with no row of its own.
    gone = await _link(db, "a", "Example Taxable", before=BEFORE)
    db.add(_row(sec["ACMT"], "Example Taxable", "ui", shares="4"))
    # Its awards twin, in a ledger the link wrote: its own row is there, the typed one is not.
    kept = await _link(
        db, "b", "Example ESPP", rest_account="Example Awards", before=[_before("Example Awards")]
    )
    db.add(_row(sec["ACMT"], "Example Awards", "sync"))
    # Nothing to forget.
    empty = await _link(db, "c", "Example IRA")
    await db.commit()

    assert await forget_rows_from_before(db) == 1
    await db.commit()
    assert await _befores(db) == {
        gone.id: None,
        kept.id: [_before("Example Awards")],
        empty.id: None,
    }
    assert await forget_rows_from_before(db) == 0


async def test_rows_from_before_that_the_ledger_does_not_hold_are_never_forgotten(db):
    sec = await _securities(db, "ACMT", "ACMX")
    # Linked while the account listed nothing: the typed rows went as no longer held, and the
    # link wrote no row. A ledger from after that holds neither; only the link still has them.
    bare = await _link(db, "a", "Example Taxable", before=BEFORE)
    # One holding the restored ledger holds again as a typed row, one the link still keeps a
    # row of its own for, one in neither: only the first is forgotten.
    label = "Example Plan"
    wanted = [_before(label, "ACMT"), _before(label, "ACMX"), _before(label, "ACMQ")]
    mixed = await _link(db, "b", label, before=wanted)
    db.add_all([_row(sec["ACMT"], label, "import"), _row(sec["ACMX"], label, "sync")])
    # A typed row kept beside the link's own row of the same holding is no row from before.
    both = await _link(db, "c", "Example IRA", before=[_before("Example IRA")])
    db.add_all([_row(sec["ACMT"], "Example IRA", "ui"), _row(sec["ACMT"], "Example IRA", "sync")])
    await db.commit()

    assert await forget_rows_from_before(db) == 1
    await db.commit()
    assert await _befores(db) == {
        bare.id: BEFORE,
        mixed.id: [_before(label, "ACMX"), _before(label, "ACMQ")],
        both.id: [_before("Example IRA")],
    }


async def test_stand_in_pairs_name_the_stand_ins_security_and_portfolio_account(db):
    sec = await _securities(db, "ACMT", "ACMX", "ACME")
    plain = await _link(db, "a", "Example Plan")
    awards = await _link(db, "b", "Example ESPP", rest_account="Example Awards")
    for label in ("Example Plan", "Example ESPP", "Example Awards"):
        db.add(acct(label))
    db.add_all(
        [
            _position(plain, "all", "PLN1", "ACMX"),  # a stand-in
            _position(plain, "all", "PLN2", "ACMT"),  # another, in the same account
            _position(plain, "all", "ACMT"),  # shown as itself
            _position(plain, "all", "ACMX", "ACMX"),  # shown_as naming itself is no stand-in
            _position(plain, "all", "PLN3", "NOPE"),  # no such security: skipped
            _position(awards, "all", "PLN1", "ACMX"),  # part `all` of an awards link: rest
            _position(awards, "espp", "ACME", "ACMT"),
            _position(awards, "rest", "ACME", "ACMT"),
        ]
    )
    await db.commit()
    accounts = {label: acct(label).id for label in ("Example Plan", "Example Awards")}
    accounts["Example ESPP"] = acct("Example ESPP").id

    assert await stand_in_pairs(db) == {
        (sec["ACMX"].id, accounts["Example Plan"]),
        (sec["ACMT"].id, accounts["Example Plan"]),
        (sec["ACMX"].id, accounts["Example Awards"]),
        (sec["ACMT"].id, accounts["Example ESPP"]),
        (sec["ACMT"].id, accounts["Example Awards"]),
    }


async def test_stand_in_pairs_skip_a_portfolio_account_that_does_not_exist(db):
    await _securities(db, "ACMX")
    link = await _link(db, "a", "Example Not Yet")
    db.add(_position(link, "all", "PLN1", "ACMX"))
    await db.commit()
    assert await stand_in_pairs(db) == set()  # the link's account was never created
