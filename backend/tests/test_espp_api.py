"""ESPP API: the lots table, the periods editor, and the chained 25k modeler.

Every number here crosses the wire as a JSON STRING (pydantic Decimals) at the column
scale the writer quantized to — shares Numeric(12,4), espp prices Numeric(14,5),
period money Numeric(12,2), contribution_pct Numeric(10,9). The shared test session hands
the endpoint the very ORM objects the router built (conftest contract), so an unquantized
write would show up here as a short string, not as a silently re-read column value.

The modeler golden is the Workbook reference chain (sub 170.79 / fmv 171.0 / carry 0)
pushed through the REAL endpoint with the two real periods seeded.
"""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.models import AppSetting, EsppLot, EsppPeriod, LatestPrice, Security
from app.services import clock
from tests.espp_factories import seed_acme

LOTS = "/api/v1/espp/lots"
PERIODS = "/api/v1/espp/periods"
OFFERINGS = "/api/v1/espp/offerings"
MODELER = "/api/v1/espp/modeler"
PCT_RANGE = "ESPP contributions are 1–25% of eligible pay — or 0 to not participate"

D = Decimal


@pytest.fixture
async def espp_ticker(db):
    """app_settings['espp_ticker'] — a SOFT link: nothing guarantees a securities row."""
    db.add(AppSetting(key="espp_ticker", value={"value": "NVDA"}))
    await db.commit()


@pytest.fixture
async def priced_ticker(db, espp_ticker):
    security = Security(ticker="NVDA", name="NVIDIA", holding_type="stock")
    db.add(security)
    await db.flush()
    db.add(
        LatestPrice(
            security_id=security.id,
            price=D("174.1800"),  # Numeric(14,4): the quote family, not the lot family
            quoted_at=datetime(2026, 8, 14, 20, 30, tzinfo=UTC),
            source="yfinance",
        )
    )
    await db.commit()
    return security


def lot_payload(**overrides) -> dict:
    body = {
        "purchase_date": "2024-02-29",
        "qualifying_date": "2025-09-01",
        # Invented figures (the repo is public). The default price is
        # ceil2(0.85 x 40.05) = ceil2(34.0425) = 34.05 — half-up would say 34.04.
        "shares": "120",
        "subscription_price": "40.05",
        "purchase_fmv": "52.30",
    }
    body.update(overrides)
    return body


async def create_lot(auth_client, **overrides) -> dict:
    resp = await auth_client.post(LOTS, json=lot_payload(**overrides))
    assert resp.status_code == 201, resp.text  # fail here, not on a later KeyError
    return resp.json()


def period_payload(**overrides) -> dict:
    body = {
        "label": "2026 H1",
        "period_start": "2025-09-01",
        "period_end": "2026-02-27",
        "semi_annual_base": "81000",
        "additional_payments": "0",
        "contribution_pct": "0.14",
    }
    body.update(overrides)
    return body


async def create_period(auth_client, **overrides) -> dict:
    resp = await auth_client.post(PERIODS, json=period_payload(**overrides))
    assert resp.status_code == 201, resp.text
    return resp.json()


async def seed_real_periods(auth_client) -> None:
    """The two real 2026 periods, in the sheet's column order."""
    await create_period(auth_client)
    await create_period(
        auth_client,
        label="2026 H2",
        period_start="2026-02-28",
        period_end="2026-08-28",
        semi_annual_base="94465",
        contribution_pct="0.11",
    )


# --- lots: read envelope ---


async def test_lots_envelope_carries_the_ticker_quote_and_computed_metrics(auth_client, db):
    await seed_acme(db)  # quote 61.20
    await create_lot(auth_client, purchase_date="2025-02-28", qualifying_date="2026-03-01")
    await create_lot(auth_client)  # 2024-02-29 — inserted second, must list FIRST

    body = (await auth_client.get(LOTS)).json()
    assert body["espp_ticker"] == "ACME"
    assert body["current_price"] == "61.2000"  # the stored quote, at ITS column scale
    assert datetime.fromisoformat(body["quoted_at"]) == datetime(2031, 12, 5, 21, 0, tzinfo=UTC)
    assert [row["purchase_date"] for row in body["lots"]] == ["2024-02-29", "2025-02-28"]

    first = body["lots"][0]
    assert first["shares"] == "120.0000"
    assert first["subscription_price"] == "40.05000"
    assert first["purchase_fmv"] == "52.30000"
    assert first["purchase_price"] == "34.05000"
    assert first["sold_date"] is None
    assert first["sold_price"] is None
    assert first["cost_basis"] == "4086.00"  # 120 x 34.05
    assert first["market_value"] == "7344.00"  # 120 x 61.20
    assert first["gain_amount"] == "3258.00"  # 7344.00 - 4086.00
    assert first["gain_pct"] == "0.797357"  # (61.20 - 34.05) / 34.05 = 0.7973568...
    assert first["is_sold"] is False
    assert first["qualified"] is True  # qualifying 2025-09-01 is long past
    assert first["days_until_qualified"] == 0


async def test_lots_metrics_count_down_from_today(auth_client, priced_ticker):
    soon = clock.product_today() + timedelta(days=13)
    await create_lot(auth_client, qualifying_date=str(soon))
    (row,) = (await auth_client.get(LOTS)).json()["lots"]
    assert row["qualified"] is False
    assert row["days_until_qualified"] == 13  # today comes from the ENDPOINT


async def test_lots_envelope_degrades_at_every_break_in_the_soft_link(auth_client, db):
    await create_lot(auth_client)

    # 1. no espp_ticker setting at all
    body = (await auth_client.get(LOTS)).json()
    assert (body["espp_ticker"], body["current_price"], body["quoted_at"]) == (None, None, None)
    assert body["lots"][0]["cost_basis"] == "4086.00"  # stored math still lands
    assert body["lots"][0]["market_value"] is None
    assert body["lots"][0]["gain_amount"] is None
    assert body["lots"][0]["gain_pct"] is None
    assert body["lots"][0]["qualified"] is True  # date-only fields never degrade

    # 2. ticker set, but no securities row (a clean seed's dangling link — Plan 1 note)
    db.add(AppSetting(key="espp_ticker", value={"value": "NVDA"}))
    await db.commit()
    body = (await auth_client.get(LOTS)).json()
    assert body["espp_ticker"] == "NVDA"
    assert body["current_price"] is None
    assert body["lots"][0]["market_value"] is None

    # 3. security exists, but was never quoted
    security = Security(ticker="NVDA", name="NVIDIA", holding_type="stock")
    db.add(security)
    await db.commit()
    body = (await auth_client.get(LOTS)).json()
    assert body["current_price"] is None
    assert body["quoted_at"] is None
    assert body["lots"][0]["market_value"] is None

    # 4. and a malformed settings envelope is not a 500 either (envelope is convention)
    setting = await db.get(AppSetting, "espp_ticker")
    setting.value = {"wrong": "shape"}
    await db.commit()
    assert (await auth_client.get(LOTS)).json()["espp_ticker"] is None


async def test_lots_envelope_carries_the_anatomy_and_the_position_totals(auth_client, db):
    await seed_acme(db)  # quote 61.20
    await create_lot(auth_client)  # 2024-02-29, 120 sh at 34.05
    await create_lot(
        auth_client,
        purchase_date="2025-08-29",
        qualifying_date="2026-08-30",
        shares="100",
        subscription_price="150",
        purchase_fmv="200",
    )
    body = (await auth_client.get(LOTS)).json()
    first, second = body["lots"]
    # 120 x 52.30 = 6276.00 on purchase day; 6276.00 - 4086.00 = 2190.00 below it.
    assert (first["fmv_value"], first["bargain_element"]) == ("6276.00", "2190.00")
    # Lookback 120 x (52.30 - 40.05) = 1470.00; the discount is the other 720.00.
    assert (first["lookback_component"], first["discount_component"]) == ("1470.00", "720.00")
    assert first["appreciation"] == "1068.00"  # 7344.00 - 6276.00
    assert first["avg_paid_to_date"] == "34.05000"
    assert second["purchase_price"] == "127.50000"  # ceil2(0.85 x 150), the lower price
    assert second["appreciation"] == "-13880.00"  # 100 x 61.20 = 6120.00 - 20000.00
    assert second["avg_paid_to_date"] == "76.52727"  # (4086.00 + 12750.00) / 220
    assert body["totals"]["held"] == {
        "lots": 2,
        "shares": "220.0000",
        "cost_basis": "16836.00",  # 4086.00 + 12750.00
        "fmv_value": "26276.00",  # 6276.00 + 20000.00
        "market_value": "13464.00",  # 7344.00 + 6120.00
        "gain_amount": "-3372.00",  # 13464.00 - 16836.00
        "gain_pct": "-0.200285",  # -3372.00 / 16836.00 — the money ratio
        "bargain_element": "9440.00",  # 2190.00 + 7250.00
        "lookback_component": "6470.00",  # 1470.00 + 100 x (200 - 150)
        "discount_component": "2970.00",  # 720.00 + 2250.00
        "appreciation": "-12812.00",  # 1068.00 - 13880.00
        "avg_paid": "76.52727",
    }
    assert body["totals"]["sold"] == {
        "lots": 0,
        "shares": "0.0000",
        "cost_basis": "0.00",
        "proceeds": "0.00",
        "gain_amount": "0.00",
    }


async def test_lots_totals_null_the_quote_fields_when_unpriced_and_sum_sold_lots_apart(
    auth_client,
):
    await create_lot(auth_client)
    await create_lot(
        auth_client,
        purchase_date="2024-08-30",
        qualifying_date="2025-09-01",
        shares="90",
        sold_date="2026-03-01",
        sold_price="120",
    )
    body = (await auth_client.get(LOTS)).json()  # no espp_ticker at all
    held = body["totals"]["held"]
    assert (held["lots"], held["shares"], held["cost_basis"]) == (1, "120.0000", "4086.00")
    assert held["bargain_element"] == "2190.00"  # purchase-day facts survive a missing quote
    assert (held["market_value"], held["gain_amount"], held["gain_pct"], held["appreciation"]) == (
        None,
        None,
        None,
        None,
    )
    assert held["avg_paid"] == "34.05000"
    assert body["totals"]["sold"] == {
        "lots": 1,
        "shares": "90.0000",
        "cost_basis": "3064.50",  # 90 x 34.05
        "proceeds": "10800.00",  # 90 x 120
        "gain_amount": "7735.50",
    }


async def test_write_verbs_answer_with_the_running_average(auth_client):
    first = await create_lot(auth_client)
    created = await create_lot(
        auth_client,
        purchase_date="2025-08-29",
        qualifying_date="2026-08-30",
        shares="100",
        subscription_price="150",
        purchase_fmv="200",
    )
    assert created["avg_paid_to_date"] == "76.52727"  # (4086.00 + 12750.00) / 220
    assert created["fmv_value"] == "20000.00"
    patched = await auth_client.patch(f"{LOTS}/{created['id']}", json={"shares": "50"})
    assert patched.status_code == 200, patched.text
    # (4086.00 + 6375.00) / 170 at 5 dp — the PATCH re-reads the chain it just changed.
    assert patched.json()["avg_paid_to_date"] == "61.53529"

    # A moved purchase_date RE-SLOTS the lot before the answer is composed
    # (_running_average_for's docstring claim): this one now HEADS the chain, so its average
    # is its own 6375.00 / 50 alone, and the 2024 lot it jumped inherits the blend.
    moved = await auth_client.patch(f"{LOTS}/{created['id']}", json={"purchase_date": "2023-08-31"})
    assert moved.status_code == 200, moved.text
    assert moved.json()["avg_paid_to_date"] == "127.50000"
    lots = (await auth_client.get(LOTS)).json()["lots"]
    assert [row["avg_paid_to_date"] for row in lots] == ["127.50000", "61.53529"]
    # ... and the displaced lot answers with the very figure the list shows it, even for a
    # PATCH that changes nothing but its notes: both read the one ordered chain.
    untouched = await auth_client.patch(f"{LOTS}/{first['id']}", json={"notes": "no-op"})
    assert untouched.status_code == 200, untouched.text
    assert untouched.json()["avg_paid_to_date"] == "61.53529"


async def test_espp_ticker_setting_is_normalized_before_the_lookup(auth_client, db):
    # A hand-typed setting: padded and lowercase. portfolio.py's _normalize_ticker posture
    # (strip + upper) is the only reason it finds the securities row at all.
    db.add(AppSetting(key="espp_ticker", value={"value": "  acme  "}))
    security = Security(ticker="ACME", name="Acme Corp", holding_type="stock")
    db.add(security)
    await db.flush()
    db.add(
        LatestPrice(
            security_id=security.id,
            price=D("61.2000"),
            quoted_at=datetime(2031, 12, 5, 21, 0, tzinfo=UTC),
            source="yfinance",
        )
    )
    await db.commit()
    await create_lot(auth_client)

    body = (await auth_client.get(LOTS)).json()
    assert body["espp_ticker"] == "ACME"  # echoed NORMALIZED, not as it was typed
    assert body["current_price"] == "61.2000"
    assert body["lots"][0]["market_value"] == "7344.00"  # 120 x 61.20

    # A whitespace-only value normalizes to nothing at all, which is "no ticker".
    setting = await db.get(AppSetting, "espp_ticker")
    setting.value = {"value": "   "}
    await db.commit()
    assert (await auth_client.get(LOTS)).json()["espp_ticker"] is None


async def test_lots_list_is_empty_before_anything_is_stored(auth_client):
    assert (await auth_client.get(LOTS)).json() == {
        "espp_ticker": None,
        "current_price": None,
        "quoted_at": None,
        "lots": [],
        "reset_watch": {"below_subscription": None, "suggested_offerings": []},
        # All zeros, never absent (2026-09-07 spec §3.2), and at COLUMN scale so the strip's
        # tiles read "0.0000"/"0.00" rather than a bare "0". avg_paid and gain_pct are the
        # two divisions, so they are the only nulls on an empty book.
        "totals": {
            "held": {
                "lots": 0,
                "shares": "0.0000",
                "cost_basis": "0.00",
                "fmv_value": "0.00",
                "market_value": "0.00",
                "gain_amount": "0.00",
                "gain_pct": None,
                "bargain_element": "0.00",
                "lookback_component": "0.00",
                "discount_component": "0.00",
                "appreciation": "0.00",
                "avg_paid": None,
            },
            "sold": {
                "lots": 0,
                "shares": "0.0000",
                "cost_basis": "0.00",
                "proceeds": "0.00",
                "gain_amount": "0.00",
            },
        },
    }


# --- lots: create ---


async def test_create_lot_defaults_the_purchase_price_to_the_plan_price_rounded_up(auth_client):
    created = await create_lot(auth_client)
    # Rule C: ceil2(0.85 x min(40.05, 52.30)) = ceil2(34.0425) = 34.05, stored at the
    # column's 5 dp. Half-up would have stored 34.04; the old default kept 34.04250.
    assert created["purchase_price"] == "34.05000"

    explicit = await create_lot(auth_client, purchase_date="2024-08-30", purchase_price="41.5")
    assert explicit["purchase_price"] == "41.50000"

    lower_sub = await create_lot(
        auth_client,
        purchase_date="2025-02-28",
        qualifying_date="2026-03-01",
        subscription_price="100",
        purchase_fmv="80",
    )
    assert lower_sub["purchase_price"] == "68.00000"  # 0.85 x 80, the lower of the two

    # A typed price is kept as typed: a pre-split lot's split-adjusted price needs 5 dp.
    split = await create_lot(auth_client, purchase_date="2023-08-31", purchase_price="7.65375")
    assert split["purchase_price"] == "7.65375"


async def test_create_lot_stores_the_optional_fields(auth_client, db):
    created = await create_lot(
        auth_client, sold_date="2026-03-01", sold_price="120", notes="sold half the position"
    )
    assert created["sold_date"] == "2026-03-01"
    assert created["sold_price"] == "120.00000"
    assert created["notes"] == "sold half the position"
    assert created["is_sold"] is True
    assert created["days_until_qualified"] is None
    assert (await db.get(EsppLot, created["id"])).shares == D("120.0000")


async def test_create_lot_rejects_a_duplicate_purchase_date(auth_client):
    await create_lot(auth_client)
    clash = await auth_client.post(LOTS, json=lot_payload(shares="1"))
    assert clash.status_code == 409
    assert "2024-02-29" in clash.json()["detail"]


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"qualifying_date": "2024-02-28"}, "qualifying_date must be on or after purchase_date"),
        ({"shares": "0"}, "shares must be positive"),
        ({"shares": "-1"}, "shares must be positive"),
        ({"shares": "0.00001"}, "shares must be positive"),  # rounds away at 4dp
        ({"subscription_price": "0"}, "subscription_price must be positive"),
        ({"purchase_fmv": "-3"}, "purchase_fmv must be positive"),
        ({"purchase_price": "0"}, "purchase_price must be positive"),
        ({"sold_date": "2026-03-01"}, "sold_date and sold_price must be set together"),
        ({"sold_price": "120"}, "sold_date and sold_price must be set together"),
        (
            {"sold_date": "2024-02-28", "sold_price": "120"},
            "sold_date must be on or after purchase_date",
        ),
        ({"sold_date": "2026-03-01", "sold_price": "0"}, "sold_price must be positive"),
        ({"purchase_date": "1026-02-28"}, "purchase_date: date must be between"),
        ({"qualifying_date": "3026-09-01"}, "qualifying_date: date must be between"),
        ({"shares": "100000000"}, "shares: |value| must be below 10^8"),
        ({"subscription_price": "1000000000"}, "subscription_price: |value| must be below 10^9"),
    ],
)
async def test_create_lot_validation_rules(auth_client, overrides, message):
    resp = await auth_client.post(LOTS, json=lot_payload(**overrides))
    assert resp.status_code == 422, resp.text
    assert message in resp.json()["detail"]


async def test_create_lot_writes_nothing_when_a_late_rule_fires(auth_client, db):
    resp = await auth_client.post(
        LOTS, json=lot_payload(sold_date="2026-03-01", sold_price="-1", notes="never stored")
    )
    assert resp.status_code == 422
    assert (await db.execute(select(EsppLot))).scalars().all() == []


# --- lots: patch / delete ---


async def test_patch_lot_updates_fields_and_recomputes_metrics(auth_client, db):
    await seed_acme(db)  # quote 61.20
    created = await create_lot(auth_client)
    resp = await auth_client.patch(f"{LOTS}/{created['id']}", json={"shares": "130"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["shares"] == "130.0000"
    assert body["cost_basis"] == "4426.50"  # 130 x 34.05
    assert body["market_value"] == "7956.00"  # 130 x 61.20

    untouched = await auth_client.patch(f"{LOTS}/{created['id']}", json={})
    assert untouched.status_code == 200
    assert untouched.json()["shares"] == "130.0000"


async def test_patch_lot_validates_the_merged_row(auth_client):
    created = await create_lot(auth_client)  # purchase 2024-02-29, qualifying 2025-09-01
    # Neither field is invalid on its own — the MERGED pair is (Plan 4 house law).
    late = await auth_client.patch(f"{LOTS}/{created['id']}", json={"purchase_date": "2026-01-01"})
    assert late.status_code == 422
    assert "qualifying_date must be on or after purchase_date" in late.json()["detail"]
    early = await auth_client.patch(
        f"{LOTS}/{created['id']}", json={"qualifying_date": "2024-01-01"}
    )
    assert early.status_code == 422

    moved = await auth_client.patch(
        f"{LOTS}/{created['id']}",
        json={"purchase_date": "2026-01-01", "qualifying_date": "2027-01-02"},
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["purchase_date"] == "2026-01-01"


async def test_patch_lot_moves_onto_an_occupied_purchase_date(auth_client):
    first = await create_lot(auth_client)
    await create_lot(auth_client, purchase_date="2024-08-30")
    clash = await auth_client.patch(f"{LOTS}/{first['id']}", json={"purchase_date": "2024-08-30"})
    assert clash.status_code == 409
    # ... but re-stating its OWN date is not a conflict with itself.
    same = await auth_client.patch(f"{LOTS}/{first['id']}", json={"purchase_date": "2024-02-29"})
    assert same.status_code == 200, same.text


async def test_patch_lot_sold_pair_changes_together(auth_client):
    created = await create_lot(auth_client, sold_date="2026-03-01", sold_price="120")
    half = await auth_client.patch(f"{LOTS}/{created['id']}", json={"sold_price": None})
    assert half.status_code == 422
    assert "sold_date and sold_price must be set together" in half.json()["detail"]

    cleared = await auth_client.patch(
        f"{LOTS}/{created['id']}", json={"sold_date": None, "sold_price": None}
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["sold_date"] is None
    assert cleared.json()["is_sold"] is False

    reopened = await auth_client.patch(f"{LOTS}/{created['id']}", json={"sold_date": "2026-03-01"})
    assert reopened.status_code == 422  # one half of the pair, again


async def test_patch_lot_nulling_purchase_price_re_derives_the_default(auth_client):
    created = await create_lot(auth_client, purchase_price="41.5")
    assert created["purchase_price"] == "41.50000"
    # An explicit null on a NOT NULL column cannot be stored — here it means
    # "recompute the plan's price from the merged subscription/fmv pair".
    resp = await auth_client.patch(f"{LOTS}/{created['id']}", json={"purchase_price": None})
    assert resp.status_code == 200, resp.text
    assert resp.json()["purchase_price"] == "34.05000"  # ceil2(0.85 x 40.05)


async def test_explicit_null_is_a_no_op_on_a_not_null_column(auth_client):
    # The house PATCH convention (portfolio.py's update_security): absent keeps the stored
    # value, and an explicit null on a column that cannot hold one reads as "no change"
    # rather than a 422. `purchase_price` is the one deliberate exception (it re-derives).
    lot = await create_lot(auth_client)
    resp = await auth_client.patch(f"{LOTS}/{lot['id']}", json={"shares": None})
    assert resp.status_code == 200, resp.text
    assert resp.json()["shares"] == "120.0000"

    created = await create_period(auth_client)
    patched = await auth_client.patch(f"{PERIODS}/{created['id']}", json={"label": None})
    assert patched.status_code == 200, patched.text
    assert patched.json()["label"] == "2026 H1"


async def test_patch_lot_404_and_delete_roundtrip(auth_client, db):
    assert (await auth_client.patch(f"{LOTS}/999", json={"shares": "1"})).status_code == 404
    assert (await auth_client.delete(f"{LOTS}/999")).status_code == 404
    # The PK is an int4: an out-of-range id must be a 422 at the boundary, never the bare
    # asyncpg DataError 500 it would otherwise reach the driver as (paycheck.py's fence).
    huge = await auth_client.patch(f"{LOTS}/99999999999", json={"shares": "1"})
    assert huge.status_code == 422
    created = await create_lot(auth_client)
    assert (await auth_client.delete(f"{LOTS}/{created['id']}")).status_code == 204
    assert await db.get(EsppLot, created["id"]) is None


# --- periods ---


async def test_periods_crud_roundtrip(auth_client, db):
    assert (await auth_client.get(PERIODS)).json() == []

    second = await create_period(
        auth_client,
        label="2026 H2",
        period_start="2026-02-28",
        period_end="2026-08-28",
        semi_annual_base="94465",
        contribution_pct="0.11",
    )
    first = await create_period(auth_client)  # earlier period_end, inserted second

    body = (await auth_client.get(PERIODS)).json()
    assert [row["label"] for row in body] == ["2026 H1", "2026 H2"]  # by period_end
    assert body[0]["semi_annual_base"] == "81000.00"
    assert body[0]["additional_payments"] == "0.00"
    assert body[0]["contribution_pct"] == "0.140000000"  # Numeric(10,9)

    patched = await auth_client.patch(
        f"{PERIODS}/{first['id']}", json={"contribution_pct": "0.15", "additional_payments": "500"}
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["contribution_pct"] == "0.150000000"
    assert patched.json()["additional_payments"] == "500.00"

    assert (await auth_client.delete(f"{PERIODS}/{second['id']}")).status_code == 204
    assert await db.get(EsppPeriod, second["id"]) is None
    assert len((await auth_client.get(PERIODS)).json()) == 1


async def test_periods_sharing_a_period_end_fall_back_to_the_id_tiebreak(auth_client):
    # ORDER BY period_end, id — without the id the two rows would come back in whatever
    # order the planner picked, and the modeler's chain is ORDER-dependent.
    zed = await create_period(auth_client, label="zed")
    ace = await create_period(auth_client, label="ace")
    assert zed["period_end"] == ace["period_end"] == "2026-02-27"

    listed = (await auth_client.get(PERIODS)).json()
    assert [row["id"] for row in listed] == [zed["id"], ace["id"]]  # insertion, not label

    # Two stored rows in ONE half is anomalous data: both pass through verbatim, in chain
    # order, with no derived filling for the year (a GET never rejects what is stored).
    modeled = (
        await auth_client.get(
            MODELER,
            params={"subscription_price": "170.79", "purchase_fmv": "171", "year": "2026"},
        )
    ).json()
    assert [row["id"] for row in modeled["periods"]] == [zed["id"], ace["id"]]


async def test_a_zero_contribution_pct_crosses_the_wire_in_plain_notation(auth_client):
    # A Numeric(10,9) zero is Decimal("0E-9"), and pydantic renders a Decimal with str():
    # without the schema's plain-format serializer this reaches the frontend as "0E-9",
    # which no JS decimal parser reads as a number.
    created = await create_period(auth_client, contribution_pct="0")
    assert created["contribution_pct"] == "0.000000000"
    assert (await auth_client.get(PERIODS)).json()[0]["contribution_pct"] == "0.000000000"

    patched = await auth_client.patch(
        f"{PERIODS}/{created['id']}", json={"contribution_pct": "0.0"}
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["contribution_pct"] == "0.000000000"

    body = (
        await auth_client.get(
            MODELER,
            params={"subscription_price": "170.79", "purchase_fmv": "171", "year": "2026"},
        )
    ).json()
    # H2 has no stored row, so the modeler derives one — seeded from this very period, so
    # it contributes nothing either and the totals below are still all-zero.
    row, derived = body["periods"]
    assert derived["stored"] is False
    assert derived["contribution_pct"] == "0.000000000"
    assert derived["shares"] == "0"
    assert row["contribution_pct"] == "0.000000000"
    # ... and the chain still models the period; it just buys nothing.
    assert row["eligible_earnings"] == "81000.00"
    assert row["contribution"] == "0.00"
    assert row["available"] == "0.00"
    assert row["purchase_price"] == "145.18"
    assert row["shares_before_limit"] == "0"
    assert row["unused_25k"] == "25000.00"
    assert row["max_shares_25k"] == "146"  # the limit is untouched, the cash is the cap
    assert row["over_limit"] is False
    assert row["shares"] == "0"
    assert row["cost"] == "0.00"
    assert row["carry_forward_out"] == "0.00"
    assert row["refund"] == "0.00"
    assert row["value_25k"] == "0.00"
    assert body["totals"] == {
        "total_25k_value": "0.00",
        "out_of_pocket_cost": "0.00",
        "fmv_of_shares": "0.00",
        "remaining_25k": "25000.00",
        # A 0 % year still SUMS — the meter's three new totals are zeros, never absent.
        "total_shares": "0",
        "total_contribution": "0.00",
        "total_refund": "0.00",
        "contributions_complete": True,
    }


async def test_create_period_omitting_additional_payments_stores_zero(auth_client):
    body = period_payload()
    del body["additional_payments"]
    resp = await auth_client.post(PERIODS, json=body)
    assert resp.status_code == 201, resp.text
    assert resp.json()["additional_payments"] == "0.00"


async def test_create_period_rejects_a_duplicate_label(auth_client):
    await create_period(auth_client)
    clash = await auth_client.post(PERIODS, json=period_payload(period_end="2026-03-31"))
    assert clash.status_code == 409
    assert "2026 H1" in clash.json()["detail"]


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"label": "   "}, "label must not be blank"),
        ({"period_end": "2025-09-01"}, "period_end must be after period_start"),
        ({"period_end": "2025-08-31"}, "period_end must be after period_start"),
        ({"semi_annual_base": "-1"}, "semi_annual_base must be >= 0"),
        ({"semi_annual_base": "-0.001"}, "semi_annual_base must be >= 0"),  # -0.00 after 2dp
        ({"additional_payments": "-5"}, "additional_payments must be >= 0"),
        # Rule F (2026-12-06 spec §7): 0, or 1–25 % of eligible pay.
        ({"contribution_pct": "1.000000001"}, PCT_RANGE),
        ({"contribution_pct": "-0.01"}, PCT_RANGE),
        # -0.000000000 after the 9dp quantize — the raw value is what still says "negative".
        ({"contribution_pct": "-0.0000000001"}, PCT_RANGE),
        ({"contribution_pct": "14"}, PCT_RANGE),  # 14%, mis-scaled
        ({"contribution_pct": "0.30"}, PCT_RANGE),  # above the plan's 25 %
        ({"contribution_pct": "0.251"}, PCT_RANGE),
        ({"contribution_pct": "0.005"}, PCT_RANGE),  # between "not participating" and 1 %
        ({"period_start": "1026-09-01"}, "period_start: date must be between"),
        ({"semi_annual_base": "10000000000"}, "semi_annual_base: |value| must be below 10^10"),
    ],
)
async def test_create_period_validation_rules(auth_client, overrides, message):
    resp = await auth_client.post(PERIODS, json=period_payload(**overrides))
    assert resp.status_code == 422, resp.text
    assert message in resp.json()["detail"]


async def test_period_label_max_length_and_trimming(auth_client):
    assert (await auth_client.post(PERIODS, json=period_payload(label="x" * 61))).status_code == 422
    created = await create_period(auth_client, label="  2026 H1  ")
    assert created["label"] == "2026 H1"


async def test_patch_period_validates_the_merged_row(auth_client):
    created = await create_period(auth_client)  # 2025-09-01 .. 2026-02-27
    resp = await auth_client.patch(
        f"{PERIODS}/{created['id']}", json={"period_start": "2026-06-01"}
    )
    assert resp.status_code == 422
    assert "period_end must be after period_start" in resp.json()["detail"]

    other = await create_period(auth_client, label="2026 H2", period_end="2026-08-28")
    clash = await auth_client.patch(f"{PERIODS}/{other['id']}", json={"label": "2026 H1"})
    assert clash.status_code == 409
    kept = await auth_client.patch(f"{PERIODS}/{other['id']}", json={"label": "2026 H2"})
    assert kept.status_code == 200, kept.text  # its own label is not a conflict


async def test_patch_period_404_and_delete_404(auth_client):
    assert (await auth_client.patch(f"{PERIODS}/999", json={"label": "x"})).status_code == 404
    assert (await auth_client.delete(f"{PERIODS}/999")).status_code == 404
    # Same int4 fence as the lots table's ids.
    assert (await auth_client.delete(f"{PERIODS}/99999999999")).status_code == 422


# --- offerings ---


async def test_offerings_crud_roundtrip(auth_client):
    created = await auth_client.post(
        OFFERINGS,
        json={"offering_start": "2023-09-01", "subscription_price": "48.509", "notes": "first"},
    )
    assert created.status_code == 201
    body = created.json()
    assert body["subscription_price"] == "48.50900"  # 5dp — the lot price family
    assert body["notes"] == "first"

    dup = await auth_client.post(
        OFFERINGS, json={"offering_start": "2023-09-01", "subscription_price": "1"}
    )
    assert dup.status_code == 409

    listed = await auth_client.get(OFFERINGS)
    assert [row["offering_start"] for row in listed.json()] == ["2023-09-01"]

    patched = await auth_client.patch(
        f"{OFFERINGS}/{body['id']}", json={"subscription_price": "50", "notes": None}
    )
    assert patched.status_code == 200
    assert patched.json()["subscription_price"] == "50.00000"
    assert patched.json()["notes"] is None  # explicit null CLEARS the nullable column

    gone = await auth_client.delete(f"{OFFERINGS}/{body['id']}")
    assert gone.status_code == 204
    assert (await auth_client.get(OFFERINGS)).json() == []


async def test_offering_validation(auth_client):
    bad_price = await auth_client.post(
        OFFERINGS, json={"offering_start": "2023-09-01", "subscription_price": "0"}
    )
    assert bad_price.status_code == 422
    assert "subscription_price must be positive" in bad_price.json()["detail"]
    bad_date = await auth_client.post(
        OFFERINGS, json={"offering_start": "1850-01-01", "subscription_price": "1"}
    )
    assert bad_date.status_code == 422
    missing = await auth_client.patch(f"{OFFERINGS}/999", json={"notes": "x"})
    assert missing.status_code == 404


# --- modeler ---


async def test_modeler_golden_chain_over_the_two_real_periods(auth_client, priced_ticker):
    await seed_real_periods(auth_client)
    resp = await auth_client.get(
        MODELER,
        params={
            "subscription_price": "170.79",
            "purchase_fmv": "171",
            "carry_forward": "0",
            "year": "2026",
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["year"] == 2026
    assert body["espp_ticker"] == "NVDA"
    assert body["price_source"] == "params"  # legacy field: both prices overridden
    assert body["subscription_source"] == "override"
    assert body["fmv_source"] == "override"
    assert body["quoted_at"] is None  # ... so the stored quote is behind none of this
    assert body["subscription_price"] == "170.79000"  # the override echo
    assert body["purchase_fmv"] == "171.00000"
    assert body["carry_forward"] == "0.00"
    assert body["warnings"] == []  # an override covers every row, so nothing to warn about
    # Both halves are stored, so nothing is derived and every row wears the override.
    assert [row["stored"] for row in body["periods"]] == [True, True]
    assert all(isinstance(row["id"], int) for row in body["periods"])
    assert [row["subscription_price"] for row in body["periods"]] == ["170.79000", "170.79000"]
    assert [row["offering_start"] for row in body["periods"]] == [None, None]

    feb, aug = body["periods"]
    assert feb["label"] == "2026 H1"
    assert feb["period_start"] == "2025-09-01"
    assert feb["period_end"] == "2026-02-27"
    assert feb["semi_annual_base"] == "81000.00"
    assert feb["additional_payments"] == "0.00"
    assert feb["contribution_pct"] == "0.140000000"
    assert feb["eligible_earnings"] == "81000.00"
    assert feb["contribution"] == "11340.00"
    assert feb["available"] == "11340.00"
    assert feb["purchase_price"] == "145.18"  # CEIL2(0.85 x 170.79)
    assert feb["shares_before_limit"] == "78"
    assert feb["unused_25k"] == "25000.00"
    assert feb["max_shares_25k"] == "146"
    assert feb["over_limit"] is False
    assert feb["shares"] == "78"
    assert feb["cost"] == "11324.04"
    assert feb["carry_forward_out"] == "15.96"
    assert feb["refund"] == "0.00"
    assert feb["value_25k"] == "13321.62"

    assert aug["label"] == "2026 H2"
    assert aug["contribution"] == "10391.15"
    assert aug["available"] == "10407.11"  # 10391.15 + Feb's carry
    assert aug["shares_before_limit"] == "71"
    assert aug["unused_25k"] == "11678.38"
    assert aug["max_shares_25k"] == "68"
    assert aug["over_limit"] is True
    assert aug["shares"] == "68"
    assert aug["cost"] == "9872.24"
    assert aug["carry_forward_out"] == "0.00"
    assert aug["refund"] == "534.87"
    assert aug["value_25k"] == "11613.72"

    assert body["totals"] == {
        "total_25k_value": "24935.34",
        "out_of_pocket_cost": "21196.28",
        "fmv_of_shares": "24966.00",  # 146 shares x the last column's FMV
        "remaining_25k": "64.66",
        "total_shares": "146",
        "total_contribution": "21731.15",
        "total_refund": "534.87",
        "contributions_complete": True,
    }


async def test_modeler_defaults_both_prices_to_the_live_quote(auth_client, priced_ticker):
    await seed_real_periods(auth_client)
    body = (await auth_client.get(MODELER, params={"year": "2026"})).json()
    assert body["price_source"] == "latest_price"  # legacy field: nothing was overridden
    assert body["subscription_source"] == "latest_price"  # no offerings at all
    assert body["fmv_source"] == "latest_price"
    # The provenance line: which quote these prices actually came from.
    assert datetime.fromisoformat(body["quoted_at"]) == datetime(2026, 8, 14, 20, 30, tzinfo=UTC)
    assert body["subscription_price"] is None  # the override echo, and nothing was typed
    assert body["purchase_fmv"] == "174.1800"  # the stored quote, at ITS column scale
    assert body["carry_forward"] == "0.00"
    # Every row fell back to the quote, and every fallback says so by name.
    assert [row["subscription_price"] for row in body["periods"]] == ["174.1800", "174.1800"]
    assert [row["offering_start"] for row in body["periods"]] == [None, None]
    assert body["warnings"] == [
        "no offering covers 2026 H1; subscription defaulted to the latest quote",
        "no offering covers 2026 H2; subscription defaulted to the latest quote",
    ]
    assert body["periods"][0]["purchase_price"] == "148.06"  # CEIL2(0.85 x 174.18)
    assert body["periods"][0]["shares"] == "76"
    assert body["totals"]["total_25k_value"] == "24907.74"


async def test_modeler_half_defaulted_prices_report_the_live_source(auth_client, priced_ticker):
    await seed_real_periods(auth_client)
    body = (
        await auth_client.get(MODELER, params={"subscription_price": "170.79", "year": "2026"})
    ).json()
    assert body["subscription_price"] == "170.79000"
    assert body["purchase_fmv"] == "174.1800"
    assert body["subscription_source"] == "override"
    assert body["fmv_source"] == "latest_price"
    assert body["price_source"] == "latest_price"  # legacy field: not everything came from params
    # The FMV fell back to the quote, so the quote IS behind these numbers.
    assert datetime.fromisoformat(body["quoted_at"]) == datetime(2026, 8, 14, 20, 30, tzinfo=UTC)


async def test_modeler_422_when_the_fmv_cannot_be_resolved(auth_client, espp_ticker):
    # The FMV resolves FIRST, so a bare GET with no quote complains about it alone.
    await seed_real_periods(auth_client)
    resp = await auth_client.get(MODELER, params={"year": "2026"})
    assert resp.status_code == 422
    assert resp.json()["detail"] == "no live price for NVDA; pass purchase_fmv"
    # A subscription override does not fill the OTHER half in.
    half = await auth_client.get(MODELER, params={"subscription_price": "170.79", "year": "2026"})
    assert half.status_code == 422
    assert half.json()["detail"] == "no live price for NVDA; pass purchase_fmv"


async def test_modeler_422_when_no_offering_no_quote_and_no_subscription(auth_client, espp_ticker):
    # FMV supplied, but nothing can price the rows: no offering covers them and the
    # ticker has no quote — the sentence names the one param that would fix it.
    await seed_real_periods(auth_client)
    resp = await auth_client.get(MODELER, params={"purchase_fmv": "1", "year": "2026"})
    assert resp.status_code == 422
    detail = resp.json()["detail"]
    assert "no offering covers 2026 H1, 2026 H2" in detail
    assert "no live price for NVDA" in detail
    assert "pass subscription_price" in detail


async def test_modeler_treats_a_non_positive_quote_as_no_quote(auth_client, db, priced_ticker):
    """`run_modeler` DIVIDES by the subscription price (its documented boundary
    precondition), so a 0 quote could only reach it as a 500. It degrades to "no quote"
    instead and the 422s name the params that fix it — a GET still never rejects the
    stored row itself, it just cannot model on it."""
    latest = await db.get(LatestPrice, priced_ticker.id)
    latest.price = D("0.0000")
    await db.commit()
    await seed_real_periods(auth_client)

    resp = await auth_client.get(MODELER, params={"year": "2026"})
    assert resp.status_code == 422, resp.text
    assert resp.json()["detail"] == "no live price for NVDA; pass purchase_fmv"
    # ... and with the FMV supplied, the unpriced ROWS are what is still missing.
    rows_only = await auth_client.get(MODELER, params={"purchase_fmv": "171", "year": "2026"})
    assert rows_only.status_code == 422, rows_only.text
    assert "pass subscription_price" in rows_only.json()["detail"]
    # Both params typed: nothing needs the quote, so the model runs.
    priced = await auth_client.get(
        MODELER, params={"subscription_price": "170.79", "purchase_fmv": "171", "year": "2026"}
    )
    assert priced.status_code == 200, priced.text
    assert priced.json()["quoted_at"] is None


async def test_modeler_runs_on_params_alone_without_any_ticker(auth_client):
    await seed_real_periods(auth_client)
    resp = await auth_client.get(
        MODELER, params={"subscription_price": "170.79", "purchase_fmv": "171", "year": "2026"}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["espp_ticker"] is None
    assert resp.json()["price_source"] == "params"
    assert resp.json()["quoted_at"] is None  # no value fell back to a quote
    assert resp.json()["totals"]["total_25k_value"] == "24935.34"


async def test_modeler_carry_forward_seeds_the_first_period(auth_client):
    await seed_real_periods(auth_client)
    body = (
        await auth_client.get(
            MODELER,
            params={
                "subscription_price": "170.79",
                "purchase_fmv": "171",
                "carry_forward": "100",
                "year": "2026",
            },
        )
    ).json()
    assert body["carry_forward"] == "100.00"
    assert body["periods"][0]["available"] == "11440.00"
    assert body["periods"][0]["carry_forward_out"] == "115.96"


@pytest.mark.parametrize(
    ("params", "message"),
    [
        ({"subscription_price": "0", "purchase_fmv": "171"}, "subscription_price must be positive"),
        ({"subscription_price": "170.79", "purchase_fmv": "-1"}, "purchase_fmv must be positive"),
        (
            {"subscription_price": "170.79", "purchase_fmv": "171", "carry_forward": "-1"},
            "carry_forward must be >= 0",
        ),
        (
            {"subscription_price": "170.79", "purchase_fmv": "171", "carry_forward": "-0.001"},
            "carry_forward must be >= 0",
        ),
        (
            {"subscription_price": "10000000000", "purchase_fmv": "171"},
            "subscription_price: |value| must be below 10^10",
        ),
    ],
)
async def test_modeler_param_validation(auth_client, params, message):
    await seed_real_periods(auth_client)
    resp = await auth_client.get(MODELER, params=params)
    assert resp.status_code == 422, resp.text
    assert message in resp.json()["detail"]


async def test_modeler_prices_wear_the_quote_bound_not_the_lots_one(auth_client):
    # These params are never stored, and a no-param GET feeds latest_prices.price —
    # Numeric(14,4) — straight into them. Fencing them at the LOTS column's 10^9 would
    # let the price job write a perfectly storable quote that then 422s a plain read.
    await seed_real_periods(auth_client)
    resp = await auth_client.get(
        MODELER, params={"subscription_price": "9999999999.9999", "purchase_fmv": "171"}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["subscription_price"] == "9999999999.99990"
    # Lot prices keep 10^9, because that IS their Numeric(14,5) limit.
    stored = await auth_client.post(LOTS, json=lot_payload(subscription_price="1000000000"))
    assert stored.status_code == 422
    assert "subscription_price: |value| must be below 10^9" in stored.json()["detail"]


async def test_modeler_year_defaults_to_the_current_year(auth_client, db):
    await seed_real_periods(auth_client)
    await create_period(
        auth_client,
        label="2025 H2",
        period_start="2025-03-01",
        period_end="2025-08-29",
        semi_annual_base="60000",
        contribution_pct="0.1",
    )
    params = {"subscription_price": "170.79", "purchase_fmv": "171"}

    # The seed-sensitive year FIRST: derived rows seed from the latest stored period
    # overall, so the future-year row created below must not exist yet here.
    older = (await auth_client.get(MODELER, params={**params, "year": 2025})).json()
    assert older["year"] == 2025
    # 2025 stored only its H2 half, so H1 is derived (seeded from the latest stored period,
    # 2026 H2's 94465 @ 11%) and chains AHEAD of the real row.
    assert [row["label"] for row in older["periods"]] == ["Sep 2024–Feb 2025", "2025 H2"]
    assert [row["stored"] for row in older["periods"]] == [False, True]
    assert older["periods"][0]["semi_annual_base"] == "94465.00"
    assert older["periods"][1]["shares"] == "41"
    assert older["periods"][1]["value_25k"] == "7002.39"
    assert older["totals"]["total_25k_value"] == "19128.48"
    assert older["totals"]["remaining_25k"] == "5871.52"  # the limit is per YEAR

    # A future-year-only period: the OLD default (max period_end.year) would pick it,
    # so this is what makes the current-calendar-year assertion discriminating today.
    future = clock.product_today().year + 1
    await create_period(
        auth_client,
        label="future H2",
        period_start=f"{future}-03-01",
        period_end=f"{future}-08-20",
        semi_annual_base="1000",
        contribution_pct="0.1",
    )

    default = (await auth_client.get(MODELER, params=params)).json()
    assert default["year"] == clock.product_today().year  # not "the latest year with periods"
    if clock.product_today().year == 2026:
        assert [row["label"] for row in default["periods"]] == ["2026 H1", "2026 H2"]
        assert [row["stored"] for row in default["periods"]] == [True, True]
    else:
        # The fixture's periods live in another year: both slots DERIVE rather than 404.
        assert [row["stored"] for row in default["periods"]] == [False, False]
        assert [row["id"] for row in default["periods"]] == [None, None]


async def test_modeler_derives_rows_for_an_empty_year(auth_client, priced_ticker):
    # The 404s retire (spec §3.4): a year with nothing stored still models, on the two
    # derived half-year slots seeded from the latest stored period.
    await seed_real_periods(auth_client)
    body = (
        await auth_client.get(
            MODELER,
            params={"subscription_price": "170.79", "purchase_fmv": "171", "year": "2027"},
        )
    ).json()
    assert body["year"] == 2027
    assert [row["label"] for row in body["periods"]] == ["Sep 2026–Feb 2027", "Mar–Aug 2027"]
    assert [row["stored"] for row in body["periods"]] == [False, False]
    assert [row["id"] for row in body["periods"]] == [None, None]
    # Dates from §3.2: Sep 1 / Mar 1 to the last WEEKDAY of Feb / Aug.
    assert [row["period_start"] for row in body["periods"]] == ["2026-09-01", "2027-03-01"]
    assert [row["period_end"] for row in body["periods"]] == ["2027-02-26", "2027-08-31"]
    # ... and the inputs carry forward from 2026 H2, the latest stored period.
    for row in body["periods"]:
        assert row["semi_annual_base"] == "94465.00"
        assert row["additional_payments"] == "0.00"
        assert row["contribution_pct"] == "0.110000000"
    assert body["periods"][0]["shares"] == "71"


async def test_modeler_resolves_subscription_from_the_covering_offering(auth_client, priced_ticker):
    await create_period(auth_client, label="1H26", semi_annual_base="60000")
    await auth_client.post(
        OFFERINGS, json={"offering_start": "2025-09-01", "subscription_price": "48.509"}
    )
    resp = await auth_client.get(MODELER, params={"year": "2026"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["subscription_source"] == "offering"
    assert body["subscription_price"] is None  # no override — blank means offerings
    row = body["periods"][0]
    assert row["subscription_price"] == "48.50900"
    assert row["offering_start"] == "2025-09-01"
    assert body["warnings"] == []


async def test_modeler_available_years_composition(auth_client, priced_ticker):
    # No stored periods at all: the chips still have to cover every year the offering
    # buys in, plus the current one and the next.
    current = clock.product_today().year
    await auth_client.post(
        OFFERINGS, json={"offering_start": "2023-09-01", "subscription_price": "48.509"}
    )
    resp = await auth_client.get(MODELER)
    years = resp.json()["available_years"]
    assert years == sorted(set(range(2024, current + 1)) | {current, current + 1})


async def test_modeler_available_years_skips_an_uncovered_off_cycle_start_year(
    auth_client, priced_ticker
):
    # Coverage keys on the PURCHASE date (2026-12-06 spec §3): an offering starting after
    # the year's August purchase buys nothing until the NEXT year's February — its start
    # year gets no chip. Sep 3, 2024 (a Tuesday) is after Aug 30, 2024, the last weekday.
    current = clock.product_today().year
    await auth_client.post(
        OFFERINGS, json={"offering_start": "2024-09-03", "subscription_price": "100"}
    )
    years = (await auth_client.get(MODELER)).json()["available_years"]
    assert 2024 not in years
    assert years == sorted(set(range(2025, current + 1)) | {current, current + 1})


async def test_modeler_available_years_count_an_offering_starting_on_its_first_trading_day(
    auth_client,
):
    # An offering dated at its first trading day, Mar 3, 2025 (a Monday; Mar 1 was a
    # Saturday), covers the Aug 29, 2025 purchase, so 2025 IS a purchase year. The old
    # "start on or before Mar 1" rule dropped it.
    current = clock.product_today().year
    await auth_client.post(
        OFFERINGS, json={"offering_start": "2025-03-03", "subscription_price": "100"}
    )
    resp = await auth_client.get(MODELER, params={"purchase_fmv": "50"})
    assert resp.status_code == 200, resp.text
    years = resp.json()["available_years"]
    assert years == sorted(set(range(2025, current + 1)) | {current, current + 1})


async def test_modeler_reset_year_prices_each_period_from_its_own_offering(
    auth_client, priced_ticker
):
    """A mid-cycle reset: 2024's H1 (started Sep 2023) wears the old offering, H2
    (started Mar 2024) wears the reset — two prices in one chained year."""
    await auth_client.post(
        OFFERINGS, json={"offering_start": "2023-09-01", "subscription_price": "48.509"}
    )
    await auth_client.post(
        OFFERINGS, json={"offering_start": "2024-03-01", "subscription_price": "120"}
    )
    resp = await auth_client.get(MODELER, params={"year": "2024"})
    body = resp.json()
    assert body["subscription_source"] == "offering"  # both rows offering-priced
    assert [row["subscription_price"] for row in body["periods"]] == ["48.50900", "120.00000"]
    assert [row["offering_start"] for row in body["periods"]] == ["2023-09-01", "2024-03-01"]


async def test_modeler_reports_mixed_when_only_one_slot_is_covered(auth_client, priced_ticker):
    """Offering covers H2 only: H1 falls back to the quote with a warning — the source
    field says "mixed" so the provenance line can't claim more than it knows."""
    await auth_client.post(
        OFFERINGS, json={"offering_start": "2024-03-01", "subscription_price": "120"}
    )
    resp = await auth_client.get(MODELER, params={"year": "2024"})
    body = resp.json()
    assert body["subscription_source"] == "mixed"
    assert body["periods"][0]["offering_start"] is None
    assert body["periods"][1]["offering_start"] == "2024-03-01"
    assert sum("no offering covers" in w for w in body["warnings"]) == 1
    assert body["quoted_at"] is not None  # a value fell back to the stored quote


async def test_saving_a_derived_row_materializes_it_in_the_next_modeler_read(auth_client):
    """The Save round trip the frontend performs (spec §8): POST a derived row's own body
    verbatim, and the next read hands the same slot back stored, with an id."""
    await create_period(
        auth_client,
        label="2025 H2",
        period_start="2025-03-01",
        period_end="2025-08-29",
        semi_annual_base="94465",
        contribution_pct="0.11",
    )
    params = {"subscription_price": "170.79", "purchase_fmv": "171", "year": "2026"}
    derived = (await auth_client.get(MODELER, params=params)).json()["periods"][0]
    assert (derived["stored"], derived["id"]) == (False, None)
    assert derived["label"] == "Sep 2025–Feb 2026"  # the en dash IS the stored label
    assert derived["period_start"] == "2025-09-01"
    assert derived["period_end"] == "2026-02-27"  # the last weekday of Feb 2026

    saved = await auth_client.post(
        PERIODS,
        json={
            key: derived[key]
            for key in (
                "label",
                "period_start",
                "period_end",
                "semi_annual_base",
                "additional_payments",
                "contribution_pct",
            )
        },
    )
    assert saved.status_code == 201, saved.text

    row = (await auth_client.get(MODELER, params=params)).json()["periods"][0]
    assert row["stored"] is True
    assert isinstance(row["id"], int)
    assert row["id"] == saved.json()["id"]
    assert row["label"] == "Sep 2025–Feb 2026"
    assert row["period_start"] == "2025-09-01"
    assert row["period_end"] == "2026-02-27"
    assert row["semi_annual_base"] == "94465.00"
    assert row["additional_payments"] == "0.00"
    assert row["contribution_pct"] == "0.110000000"
    assert row["shares"] == derived["shares"]  # same inputs, so materializing computes nothing new


async def test_modeler_rejects_an_out_of_century_year(auth_client):
    await seed_real_periods(auth_client)
    resp = await auth_client.get(
        MODELER,
        params={"subscription_price": "170.79", "purchase_fmv": "171", "year": 99999999999},
    )
    assert resp.status_code == 422


# --- auth ---


async def test_espp_endpoints_require_auth(client):
    assert (await client.get(LOTS)).status_code == 401
    assert (await client.post(LOTS, json=lot_payload())).status_code == 401
    assert (await client.patch(f"{LOTS}/1", json={"shares": "1"})).status_code == 401
    assert (await client.delete(f"{LOTS}/1")).status_code == 401
    assert (await client.get(PERIODS)).status_code == 401
    assert (await client.post(PERIODS, json=period_payload())).status_code == 401
    assert (await client.patch(f"{PERIODS}/1", json={"label": "x"})).status_code == 401
    assert (await client.delete(f"{PERIODS}/1")).status_code == 401
    assert (await client.get(OFFERINGS)).status_code == 401
    assert (
        await client.post(
            OFFERINGS, json={"offering_start": "2023-09-01", "subscription_price": "1"}
        )
    ).status_code == 401
    assert (await client.patch(f"{OFFERINGS}/1", json={"notes": "x"})).status_code == 401
    assert (await client.delete(f"{OFFERINGS}/1")).status_code == 401
    assert (await client.get(MODELER)).status_code == 401


async def test_espp_prices_follow_the_discount_setting(auth_client, db):
    from app.models import AppSetting

    db.add(AppSetting(key="espp_discount_pct", value={"value": "0.10"}))
    await db.commit()
    created = await create_lot(auth_client)  # lot_payload's defaults: sub 40.05, fmv 52.30
    assert created["purchase_price"] == "36.05000"  # ceil2(0.90 x 40.05) = ceil2(36.045)
    body = (
        await auth_client.get(
            MODELER,
            params={"subscription_price": "170.79", "purchase_fmv": "171", "year": "2026"},
        )
    ).json()
    # The echo is the READER's verbatim value (get_swr_pct's posture) — a PUT would have
    # stored "0.100000"; a hand-written envelope stays exactly as it was written.
    assert body["discount_pct"] == "0.10"
    assert body["periods"][0]["purchase_price"] == "153.72"  # CEIL2(0.90 x 170.79)
