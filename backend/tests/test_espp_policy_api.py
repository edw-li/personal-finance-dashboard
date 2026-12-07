"""The ESPP router's plan-policy findings (2026-12-06 policy-conformance spec), end to end.

Every figure is invented (the repo is public): the ACME employer of tests/espp_factories.py,
an offering whose first trading day was Tue Sep 3, 2030 at 40.00, purchases on Fri Feb 28,
2031 and Fri Aug 29, 2031, and a product day pinned to Mon Dec 8, 2031.
"""

from datetime import date
from decimal import Decimal

from sqlalchemy import select

from app.models import EsppLot
from tests.espp_factories import pin_today, seed_acme

LOTS = "/api/v1/espp/lots"
OFFERINGS = "/api/v1/espp/offerings"
MODELER = "/api/v1/espp/modeler"

D = Decimal
TODAY = date(2031, 12, 8)


async def add_offering(auth_client, start: str = "2030-09-03", price: str = "40.00") -> dict:
    resp = await auth_client.post(
        OFFERINGS, json={"offering_start": start, "subscription_price": price}
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


# --- lots: findings beside the stored row (spec §2, §4) ---


async def test_lots_list_carries_the_findings_beside_a_stored_lot(auth_client, db, monkeypatch):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, closes={"2031-08-29": "52.3000"})
    await add_offering(auth_client)
    # Stored before the rules existed: the anniversary as the qualifying date and an FMV
    # off the close. A write would now refuse that date, so the row goes in directly.
    db.add(
        EsppLot(
            purchase_date=date(2031, 8, 29),
            qualifying_date=date(2032, 9, 3),
            shares=D("100.0000"),
            subscription_price=D("40.00000"),
            purchase_fmv=D("51.90000"),
            purchase_price=D("34.00000"),
        )
    )
    await db.commit()
    lot = (await auth_client.get(LOTS)).json()["lots"][0]
    assert lot["qualifying_date"] == "2032-09-03"  # a read never rewrites the stored row
    assert lot["derived_qualifying_date"] == "2032-09-04"
    assert lot["suggested_fmv"] == "52.30000"
    assert lot["warnings"] == [
        "Qualifies on Sep 4, 2032, not Sep 3, 2032 — the rule is more than 1 and 2 years",
        "Purchase FMV is the close on the purchase date: $52.30",
    ]


async def test_lot_writes_keep_a_typed_fmv_and_price_and_answer_with_warnings(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, closes={"2031-02-28": "52.3000"})
    await add_offering(auth_client)
    created = await auth_client.post(
        LOTS,
        json={
            "purchase_date": "2031-02-28",
            "qualifying_date": "2032-09-04",  # max(2032-09-03, 2032-02-28) + 1 day
            "shares": "100",
            "subscription_price": "40.00",
            "purchase_fmv": "52.00",
            "purchase_price": "33.00",
        },
    )
    assert created.status_code == 201, created.text  # Form 3922 is the authority: no 422
    body = created.json()
    assert (body["purchase_fmv"], body["purchase_price"]) == ("52.00000", "33.00000")
    assert body["suggested_fmv"] == "52.30000"
    assert body["warnings"] == [
        "Purchase FMV is the close on the purchase date: $52.30",
        # ceil2(0.85 x min(40.00, 52.00)) = 34.00; the typed 33.00 is a dollar under it.
        "Purchase price at the plan discount is $34.00",
    ]

    fixed = await auth_client.patch(
        f"{LOTS}/{body['id']}", json={"purchase_fmv": "52.30", "purchase_price": None}
    )
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["purchase_price"] == "34.00000"  # re-derived: ceil2(0.85 x 40.00)
    assert (fixed.json()["suggested_fmv"], fixed.json()["warnings"]) == (None, [])


async def test_lot_findings_stay_quiet_without_a_ticker_or_an_offering(auth_client, monkeypatch):
    pin_today(monkeypatch, TODAY)
    created = await auth_client.post(
        LOTS,
        json={
            "purchase_date": "2031-02-28",
            "qualifying_date": "2032-03-01",
            "shares": "100",
            "subscription_price": "40.00",
            "purchase_fmv": "52.30",
        },
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["purchase_price"] == "34.00000"
    assert body["derived_qualifying_date"] is None  # no offering covers the purchase
    assert (body["suggested_fmv"], body["warnings"]) == (None, [])


# --- the qualifying date on write (spec §2) ---


def lot_body(**overrides) -> dict:
    body = {
        "purchase_date": "2031-08-29",
        "shares": "100",
        "subscription_price": "40.00",
        "purchase_fmv": "52.30",
    }
    body.update(overrides)
    return body


async def test_create_lot_derives_a_blank_qualifying_date_from_the_covering_offering(auth_client):
    await add_offering(auth_client)
    created = await auth_client.post(LOTS, json=lot_body())
    assert created.status_code == 201, created.text
    # max(anniv(2030-09-03, 2), anniv(2031-08-29, 1)) + 1 day = max(2032-09-03, 2032-08-29) + 1
    assert created.json()["qualifying_date"] == "2032-09-04"

    later = await auth_client.post(
        LOTS, json=lot_body(purchase_date="2031-02-28", qualifying_date="2033-01-14")
    )
    assert later.status_code == 201, later.text
    assert later.json()["qualifying_date"] == "2033-01-14"  # a stricter broker date is kept


async def test_create_lot_refuses_a_qualifying_date_before_the_first_qualifying_day(
    auth_client, db
):
    await add_offering(auth_client)
    early = await auth_client.post(LOTS, json=lot_body(qualifying_date="2032-09-03"))
    assert early.status_code == 422
    assert early.json()["detail"] == (
        "The first qualifying day is Sep 4, 2032: more than 2 years after the offering's "
        "first trading day and more than 1 year after the purchase"
    )
    assert (await db.execute(select(EsppLot))).scalars().all() == []


async def test_create_lot_without_an_offering_needs_a_typed_qualifying_date(auth_client):
    blank = await auth_client.post(LOTS, json=lot_body())
    assert blank.status_code == 422
    assert blank.json()["detail"] == (
        "Add the offering this purchase belongs to, or type the qualifying date"
    )
    typed = await auth_client.post(LOTS, json=lot_body(qualifying_date="2032-08-30"))
    assert typed.status_code == 201, typed.text  # nothing to derive from, so it stands


async def test_patch_lot_checks_the_qualifying_date_only_when_the_body_carries_a_date(
    auth_client, db
):
    await add_offering(auth_client)
    db.add(
        EsppLot(
            purchase_date=date(2031, 8, 29),
            qualifying_date=date(2032, 9, 3),  # stored before the rule: a day early
            shares=D("100.0000"),
            subscription_price=D("40.00000"),
            purchase_fmv=D("52.30000"),
            purchase_price=D("34.00000"),
        )
    )
    await db.commit()
    lot_id = (await auth_client.get(LOTS)).json()["lots"][0]["id"]

    # An unrelated edit is never blocked by the stored early date ...
    notes = await auth_client.patch(f"{LOTS}/{lot_id}", json={"notes": "from the broker"})
    assert notes.status_code == 200, notes.text
    # ... and neither is an explicit null, the house no-op ...
    null = await auth_client.patch(f"{LOTS}/{lot_id}", json={"qualifying_date": None})
    assert null.status_code == 200, null.text
    assert null.json()["qualifying_date"] == "2032-09-03"
    # ... but a body that carries either date is checked.
    again = await auth_client.patch(f"{LOTS}/{lot_id}", json={"qualifying_date": "2032-09-03"})
    assert again.status_code == 422
    assert again.json()["detail"].startswith("The first qualifying day is Sep 4, 2032:")
    # Aug 28: max(2032-09-03, 2032-08-28) + 1 day is still Sep 4.
    moved = await auth_client.patch(f"{LOTS}/{lot_id}", json={"purchase_date": "2031-08-28"})
    assert moved.status_code == 422

    fixed = await auth_client.patch(f"{LOTS}/{lot_id}", json={"qualifying_date": "2032-09-04"})
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["warnings"] == []


# --- offerings: rule A against the stored closes (spec §3) ---


async def test_offering_writes_store_what_was_typed_and_answer_with_the_grant_day_close(
    auth_client, db
):
    # Fri Aug 30, 2030 closes at 39.50; the weekend and Labor Day (Mon Sep 2) have no
    # close; Tue Sep 3 closes at 40.00.
    await seed_acme(db, closes={"2030-08-30": "39.5000", "2030-09-03": "40.0000"})
    created = await auth_client.post(
        OFFERINGS, json={"offering_start": "2030-09-01", "subscription_price": "39.50"}
    )
    assert created.status_code == 201, created.text  # permissive: stored as typed
    body = created.json()
    assert (body["offering_start"], body["subscription_price"]) == ("2030-09-01", "39.50000")
    assert (body["suggested_start"], body["suggested_price"]) == ("2030-09-03", "40.00000")
    assert body["warnings"] == [
        "Sep 1, 2030 was not a trading day — the offering's grant date is its first trading "
        "day, Sep 3, 2030",
        "Subscription price is the close on the grant date: $40.00 on Sep 3, 2030",
    ]
    assert (await auth_client.get(OFFERINGS)).json()[0]["warnings"] == body["warnings"]

    fixed = await auth_client.patch(
        f"{OFFERINGS}/{body['id']}",
        json={"offering_start": "2030-09-03", "subscription_price": "40.00"},
    )
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["warnings"] == []
    assert (fixed.json()["suggested_start"], fixed.json()["suggested_price"]) == (None, None)


async def test_offering_findings_stay_quiet_without_an_employer_ticker(auth_client):
    created = await auth_client.post(
        OFFERINGS, json={"offering_start": "2030-09-01", "subscription_price": "39.50"}
    )
    assert created.status_code == 201, created.text
    assert created.json()["warnings"] == []
    assert (created.json()["suggested_start"], created.json()["suggested_price"]) == (None, None)


# --- the price-reset watch (spec §5) ---

# Feb 28, 2031 closed at 52.30; Aug 29, 2031 at 38.00, below the 40.00 subscription price;
# Mon Sep 1 was Labor Day, so September's first close is Tue Sep 2 at 37.50.
WATCH_CLOSES = {"2031-02-28": "52.3000", "2031-08-29": "38.0000", "2031-09-02": "37.5000"}
RESET_LINE = (
    "ACME $36.00 is below your $40.00 subscription price. If the Feb 27, 2032 purchase "
    "closes below it, the plan's reset rule may move you to the next offering"
)


async def test_lots_and_modeler_carry_the_reset_watch(auth_client, db, monkeypatch):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000", closes=WATCH_CLOSES)
    await add_offering(auth_client)
    watch = {
        "below_subscription": {
            "purchase_date": "2032-02-27",  # the next purchase on or after Mon Dec 8, 2031
            "subscription_price": "40.00000",
            "quote": "36.0000",
            "gap_pct": "0.100000",  # (40.00 - 36.00) / 40.00
        },
        "suggested_offerings": [
            {
                "after_purchase": "2031-08-29",
                "offering_start": "2031-09-02",
                "subscription_price": "37.50000",
            }
        ],
    }
    assert (await auth_client.get(LOTS)).json()["reset_watch"] == watch

    this_year = (await auth_client.get(MODELER)).json()
    assert this_year["reset_watch"] == watch
    assert RESET_LINE not in this_year["warnings"]  # 2031 is before the Feb 2032 purchase
    next_year = (await auth_client.get(MODELER, params={"year": 2032})).json()
    assert RESET_LINE in next_year["warnings"]

    # Storing the reset offering answers the suggestion and re-prices the next purchase.
    await add_offering(auth_client, start="2031-09-02", price="37.50")
    after = (await auth_client.get(LOTS)).json()["reset_watch"]
    assert after["suggested_offerings"] == []
    below = after["below_subscription"]
    # (37.50 - 36.00) / 37.50 = 0.04
    assert (below["subscription_price"], below["gap_pct"]) == ("37.50000", "0.040000")
