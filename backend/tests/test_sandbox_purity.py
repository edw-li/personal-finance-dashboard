"""The sandbox conformance test (2026-09-03 planning-sandboxes spec §14): no sandbox path
writes. Routes are DISCOVERED from app.routes — every path ending in /preview or /what-if,
plus GET /projection — so a future preview endpoint without a registered body fails here
the day it is mounted. Each route is called with a valid body under `forbid_writes` (any
flush carrying new/dirty/deleted objects fails the test) and every table's row count must
be unchanged afterwards."""

from datetime import UTC, datetime
from decimal import Decimal

import pytest
from fastapi.routing import APIRoute
from sqlalchemy import func, select

from app.database import Base
from app.main import app
from app.models import (
    Account,
    AccountBalance,
    BalanceReading,
    Connection,
    ConnectionAccount,
    LatestPrice,
    NetWorthSnapshot,
    Person,
    PortfolioAccount,
    PositionTransaction,
    Security,
)
from app.seed import seed_tax_definitions
from app.services import clock
from app.tax_keys import STATUS_FIGURE_KEYS, is_derived_key
from tests.test_tax_service import YEAR_BRACKETS, YEAR_INPUTS

PROFILES = "/api/v1/paycheck/profiles"

# (method, path) → a body that computes a NON-trivial scenario against `seed_everything`.
SANDBOX_BODIES: dict[tuple[str, str], dict | None] = {
    ("POST", "/api/v1/paycheck/preview"): {
        "overrides": {"trad_401k_pct": "0.15", "hsa_per_check": "250", "hsa_coverage": "family"}
    },
    ("POST", "/api/v1/taxes/what-if"): {
        "year": 2024,
        # A COMPONENT: the totals are computed since 2026-09-11 (taxes spec §1.4) and an
        # override of one is a 422.
        "overrides": {"qualified_dividends": "2500", "interest_standard": None},
    },
    # The inputs preview: the form asks the server what the nine computed totals WOULD be
    # as the user types, so it is a sandbox route by construction — body-in, figures-out,
    # nothing written (taxes spec §1.6).
    ("POST", "/api/v1/taxes/years/{year}/inputs/preview"): {
        "values": {"w2_bonuses": "10000", "itemized_salt": "9000"}
    },
    # The one-step comp review's preview (2026-12-06 comp spec §5): the statement's grants are
    # converted, checked and scheduled as transient rows beside the stored ones — nothing is
    # written until Save. Invented figures.
    ("POST", "/api/v1/comp/reviews/preview"): {
        "label": "FY31 Focal",
        "current_base": "150000",
        "new_base": "160000",
        "base_effective_date": "2030-12-01",
        "grant_date": "2030-12-11",
        "grant_price": "100",
        "unvested_rsus": "300",
        "unvested_as_of": "2030-12-20",
        "grants": [{"label": "FY31 Focal Grant", "shares": 300, "grant_value": "30000"}],
    },
    ("GET", "/api/v1/projection"): None,
    # A brokerage account's Portfolio link (2026-12-18 portfolio positions spec §7.1): what the
    # link would change today, worked out from the stored reading, nothing written until Save.
    # A typed position it would take over, one it would add, one shown as another ticker.
    ("POST", "/api/v1/connections/accounts/{connection_account_id}/portfolio/preview"): {
        "account": "Example Taxable",
        "positions": [{"part": "all", "symbol": "PLN1", "shown_as": "ACMT"}],
        "keep": None,
    },
}

# The concrete URL to call for a route whose path carries a parameter. Discovery works on
# the TEMPLATE (that is what the router registers), the client needs a real year.
SANDBOX_URLS: dict[tuple[str, str], str] = {
    ("POST", "/api/v1/taxes/years/{year}/inputs/preview"): (
        "/api/v1/taxes/years/2024/inputs/preview"
    ),
    # The SnapTrade account seed_everything links up (the first external account).
    ("POST", "/api/v1/connections/accounts/{connection_account_id}/portfolio/preview"): (
        "/api/v1/connections/accounts/1/portfolio/preview"
    ),
}


def mounted_routes(routes, prefix: str = "") -> list[tuple[str, str]]:
    """Every (method, full path) the app serves, walked from `app.routes`.

    FastAPI >= 0.141 does not flatten `include_router` into `app.routes` any more: it
    stores a wrapper carrying the original router and the prefix it was mounted under, so
    a plain `isinstance(route, APIRoute)` scan of `app.routes` finds nothing. Both shapes
    are handled, plus a Starlette Mount, so this discovery keeps working either way.
    """
    found: list[tuple[str, str]] = []
    for route in routes:
        if isinstance(route, APIRoute):
            found += [
                (method, prefix + route.path)
                for method in route.methods
                if method not in {"HEAD", "OPTIONS"}
            ]
            continue
        context = getattr(route, "include_context", None)
        included = getattr(route, "original_router", None)
        if context is not None and included is not None:
            found += mounted_routes(included.routes, prefix + (context.prefix or ""))
        elif hasattr(route, "routes"):  # a Mount / sub-application
            found += mounted_routes(route.routes, prefix + getattr(route, "path", ""))
    return found


def sandbox_routes() -> list[tuple[str, str]]:
    return sorted(
        (method, path)
        for method, path in mounted_routes(app.routes)
        if path.endswith("/preview")
        or path.endswith("/what-if")
        or (path == "/api/v1/projection" and method == "GET")
    )


async def row_counts(db) -> dict[str, int]:
    counts: dict[str, int] = {}
    for table in Base.metadata.sorted_tables:
        counts[table.name] = (
            await db.execute(select(func.count()).select_from(table))
        ).scalar_one()
    return counts


async def seed_everything(auth_client, db) -> None:
    """Enough for all three routes to answer 200: a person with a profile, the 2024 tax
    year through the real editors, and one investable snapshot. Committed BEFORE the
    guard is engaged."""
    db.add(Person(name="Me", is_primary=True))
    await db.commit()
    resp = await auth_client.post(
        PROFILES,
        json={
            "effective_date": "2020-01-01",
            "annual_salary": "120000",
            "pay_periods_per_year": 24,
            "trad_401k_pct": "0.10",
            "hsa_per_check": "100",
        },
    )
    assert resp.status_code == 201, resp.text
    await seed_tax_definitions(db)
    await db.commit()
    # ENTERED cells only: the nine computed totals are refused by the PUT (taxes spec §1.5),
    # and the three per-status figures go to the year's Single tab (filing-status spec §6).
    inputs = {
        key: str(value)
        for key, value in YEAR_INPUTS[2024].items()
        if not is_derived_key(key) and key not in STATUS_FIGURE_KEYS
    }
    resp = await auth_client.put("/api/v1/taxes/years/2024/inputs", json={"values": inputs})
    assert resp.status_code == 200, resp.text
    figures = {key: str(YEAR_INPUTS[2024][key]) for key in STATUS_FIGURE_KEYS}
    resp = await auth_client.put(
        "/api/v1/taxes/years/2024/figures", json={"filing_status": "single", "figures": figures}
    )
    assert resp.status_code == 200, resp.text
    brackets = {
        name: [{"rate": str(rate), "threshold": str(threshold)} for rate, threshold in table]
        for name, table in YEAR_BRACKETS[2024].items()
    }
    resp = await auth_client.put(
        "/api/v1/taxes/years/2024/brackets", json={"jurisdictions": brackets}
    )
    assert resp.status_code == 200, resp.text
    taxable = Account(name="Brokerage", slug="brokerage", group="taxable", sort_order=1)
    snap = NetWorthSnapshot(month=clock.product_today().replace(day=1))
    db.add_all([taxable, snap])
    await db.flush()
    db.add(AccountBalance(snapshot_id=snap.id, account_id=taxable.id, balance=Decimal("100000.00")))
    await db.commit()
    await seed_brokerage(db)


async def seed_brokerage(db) -> None:
    """A SnapTrade account read today with costs, and a typed position it would take over."""
    login = Connection(
        provider="snaptrade",
        environment="production",
        external_id="auth-1",
        institution_name="Example Brokerage",
        status="active",
    )
    db.add(login)
    await db.flush()
    row = ConnectionAccount(
        connection_id=login.id, external_id="st-1", name="Individual", kind="investment"
    )
    db.add(row)
    acmt = Security(ticker="ACMT", name="Acme Total Market", holding_type="etf")
    db.add(acmt)
    await db.flush()
    db.add(
        LatestPrice(
            security_id=acmt.id, price=Decimal("25"), quoted_at=datetime.now(UTC), source="yfinance"
        )
    )
    db.add(
        PositionTransaction(
            security_id=acmt.id,
            portfolio_account=PortfolioAccount(label="Example Taxable"),
            type="buy",
            shares=Decimal("10"),
            price=Decimal("20"),
            sort_index=10,
        )
    )
    db.add(
        BalanceReading(
            connection_account_id=row.id,
            reading_date=clock.product_today(),
            balance=Decimal("1300.00"),
            holdings=[
                {
                    "symbol": "ACMX",
                    "units": "12",
                    "price": "25",
                    "cost": "20.5",
                    "exchange": "XNAS",
                },
                {"symbol": "PLN1", "units": "40", "price": "25", "cost": None, "exchange": None},
            ],
        )
    )
    await db.commit()


def test_every_sandbox_route_has_a_registered_body():
    """Discovery ↔ registry, both ways: a new preview route must be added to SANDBOX_BODIES
    (and thereby walked), and a registered path must still be mounted."""
    assert set(sandbox_routes()) == set(SANDBOX_BODIES)


@pytest.mark.parametrize("method,path", sorted(SANDBOX_BODIES))
async def test_sandbox_route_writes_nothing(auth_client, db, forbid_writes, method, path):
    await seed_everything(auth_client, db)
    before = await row_counts(db)
    url = SANDBOX_URLS.get((method, path), path)
    with forbid_writes():
        if method == "GET":
            resp = await auth_client.get(url)
        else:
            resp = await auth_client.post(url, json=SANDBOX_BODIES[(method, path)])
    assert resp.status_code == 200, resp.text
    db.expire_all()  # re-read from Postgres, not from the identity map
    assert await row_counts(db) == before


async def test_forbid_writes_catches_a_write(db, forbid_writes):
    """The guard itself: a flush with a new object inside the block fails loudly."""
    with pytest.raises(AssertionError, match="write attempted under forbid_writes"):
        with forbid_writes():
            db.add(Person(name="Ghost", is_primary=True))
            await db.flush()
    await db.rollback()
