"""The ESPP pace row through the router (2026-12-06 spec §8): from September 1 the window is
NEXT year's purchases, and the practical cap is priced at today's quote against the
subscription price of the offering that covers the window's next purchase. Every figure is
invented: 192,000 at 10 % over 24 checks is 800.00 a payday, twelve paydays a half."""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest

from app.models import AppSetting, ContributionLimit, EsppOffering, LatestPrice, Person, Security

PROFILES = "/api/v1/paycheck/profiles"
BREAKDOWN = "/api/v1/paycheck/breakdown"
PREVIEW = "/api/v1/paycheck/preview"
ESPP = "limit_espp_423"
OCTOBER = date(2026, 10, 5)  # a Monday: the window is Sep 2026 – Aug 2027
AUGUST = date(2026, 8, 20)  # a Thursday: still Sep 2025 – Aug 2026


def freeze(monkeypatch, day: date) -> None:
    monkeypatch.setattr("app.services.clock.product_today", lambda: day)


@pytest.fixture
async def me(db) -> Person:
    """The primary, and this year's entered §423 cap: the strip measures against
    today.year's limit in both windows."""
    person = Person(name="Me", is_primary=True)
    db.add(person)
    db.add(ContributionLimit(year=2026, key=ESPP, value=Decimal("25000.00")))
    await db.commit()
    return person


async def enroll(auth_client) -> None:
    resp = await auth_client.post(
        PROFILES,
        json={
            "effective_date": "2020-01-01",
            "annual_salary": "192000",
            "pay_periods_per_year": 24,
            "espp_pct": "0.10",
        },
    )
    assert resp.status_code == 201, resp.text


async def quote_and_offering(db, *, quote: str, subscription: str = "40.00000") -> None:
    """The employer stock quoted at `quote`, and an offering from Tue 2026-09-01."""
    security = Security(ticker="ACME", name="Acme Corp", holding_type="stock")
    db.add(security)
    await db.flush()
    db.add(AppSetting(key="espp_ticker", value={"value": "ACME"}))
    db.add(
        LatestPrice(
            security_id=security.id,
            price=Decimal(quote),
            quoted_at=datetime(2026, 10, 2, 20, 0, tzinfo=UTC),
            source="yfinance",
        )
    )
    db.add(EsppOffering(offering_start=date(2026, 9, 1), subscription_price=Decimal(subscription)))
    await db.commit()


async def espp_row(auth_client) -> dict:
    resp = await auth_client.get(BREAKDOWN)
    assert resp.status_code == 200, resp.text
    return next(row for row in resp.json()["pace"] if row["key"] == ESPP)


async def test_from_september_the_window_is_next_years_purchases(auth_client, me, monkeypatch):
    freeze(monkeypatch, OCTOBER)
    await enroll(auth_client)
    row = await espp_row(auth_client)
    assert [(h["label"], h["start"], h["end"]) for h in row["halves"]] == [
        ("Sep 2026–Feb 2027", "2026-09-01", "2027-02-26"),
        ("Mar–Aug 2027", "2027-03-01", "2027-08-31"),
    ]
    assert row["window_label"] == "Sep 2026 – Aug 2027 purchases"
    assert [h["amount"] for h in row["halves"]] == ["9600.00", "9600.00"]  # 12 x 800.00
    assert row["annualized"] == "19200.00"
    assert row["so_far"] == "1600.00"  # Sep 15 and Sep 30 are behind Oct 5
    # No ticker and no offering: the cap assumes the price holds, 25,000 x 0.85.
    assert (row["soft_limit"], row["soft_limit_basis"]) == ("21250.00", "subscription")
    assert (row["soft_ratio"], row["tone"]) == ("0.9035", "ok")  # 19,200 / 21,250


async def test_through_august_the_window_is_this_years(auth_client, me, monkeypatch):
    freeze(monkeypatch, AUGUST)
    await enroll(auth_client)
    row = await espp_row(auth_client)
    assert [h["label"] for h in row["halves"]] == ["Sep 2025–Feb 2026", "Mar–Aug 2026"]
    assert row["window_label"] == "Sep 2025 – Aug 2026 purchases"


async def test_a_quote_below_the_subscription_price_shrinks_the_cap(
    auth_client, db, me, monkeypatch
):
    freeze(monkeypatch, OCTOBER)
    await enroll(auth_client)
    await quote_and_offering(db, quote="30.0000")
    row = await espp_row(auth_client)
    # 25,000 / 40.00 = 625 shares of headroom, each at ceil2(0.85 x 30.00) = 25.50.
    assert (row["soft_limit"], row["soft_limit_basis"]) == ("15937.50", "quote")
    assert (row["soft_ratio"], row["tone"]) == ("1.2047", "over")  # 19,200 / 15,937.50
    assert row["projected_excess"] == "3262.50"  # 19,200.00 - 15,937.50
    assert row["limit"] == "25000.00"  # the entered cap itself never moves


async def test_an_offering_that_starts_after_the_next_purchase_prices_nothing(
    auth_client, db, me, monkeypatch
):
    """On Aug 20 the next purchase is Mon Aug 31, which the Sep 1 offering does not cover:
    with no subscription price the cap keeps assuming the price holds, quote or not."""
    freeze(monkeypatch, AUGUST)
    await enroll(auth_client)
    await quote_and_offering(db, quote="30.0000")
    row = await espp_row(auth_client)
    assert (row["soft_limit"], row["soft_limit_basis"]) == ("21250.00", "subscription")


async def test_the_preview_prices_both_strips_at_todays_quote(auth_client, db, me, monkeypatch):
    freeze(monkeypatch, OCTOBER)
    await enroll(auth_client)
    await quote_and_offering(db, quote="30.0000")
    resp = await auth_client.post(PREVIEW, json={"overrides": {"espp_pct": "0.05"}})
    assert resp.status_code == 200, resp.text
    pace = resp.json()["pace"]
    before = next(row for row in pace["baseline"] if row["key"] == ESPP)
    after = next(row for row in pace["scenario"] if row["key"] == ESPP)
    assert (before["soft_limit"], before["soft_limit_basis"]) == ("15937.50", "quote")
    assert (after["soft_limit"], after["soft_limit_basis"]) == ("15937.50", "quote")
    # Sep 15 and Sep 30 at 10 % (2 x 800.00), the other 22 paydays at 5 % (22 x 400.00).
    assert after["annualized"] == "10400.00"
