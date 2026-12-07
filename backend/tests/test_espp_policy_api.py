"""The ESPP router's plan-policy findings (2026-12-06 policy-conformance spec), end to end.

Every figure is invented (the repo is public): the ACME employer of tests/espp_factories.py,
an offering whose first trading day was Tue Sep 3, 2030 at 40.00, purchases on Fri Feb 28,
2031 and Fri Aug 29, 2031, and a product day pinned to Mon Dec 8, 2031.
"""

from datetime import date
from decimal import Decimal

from app.models import EsppLot
from tests.espp_factories import pin_today, seed_acme

LOTS = "/api/v1/espp/lots"
OFFERINGS = "/api/v1/espp/offerings"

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
