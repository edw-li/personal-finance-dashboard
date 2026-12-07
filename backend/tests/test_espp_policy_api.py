"""The ESPP router's plan-policy findings (2026-12-06 policy-conformance spec), end to end.

Every figure is invented (the repo is public): the ACME employer of tests/espp_factories.py,
an offering whose first trading day was Tue Sep 3, 2030 at 40.00, purchases on Fri Feb 28,
2031 and Fri Aug 29, 2031, and a product day pinned to Mon Dec 8, 2031.
"""

from datetime import date
from decimal import Decimal

from sqlalchemy import select

from app.models import EsppLot, EsppPeriod, PaycheckProfile, Person
from app.services.assistant_context import build_context
from tests.espp_factories import pin_today, seed_acme

LOTS = "/api/v1/espp/lots"
OFFERINGS = "/api/v1/espp/offerings"
MODELER = "/api/v1/espp/modeler"
PERIODS = "/api/v1/espp/periods"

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


async def test_offering_price_findings_stay_quiet_without_an_employer_ticker(auth_client):
    # No ticker, no closes: nothing to check a subscription price against.
    created = await auth_client.post(
        OFFERINGS, json={"offering_start": "2030-09-03", "subscription_price": "39.50"}
    )
    assert created.status_code == 201, created.text
    assert created.json()["warnings"] == []
    assert (created.json()["suggested_start"], created.json()["suggested_price"]) == (None, None)


async def test_a_start_on_no_trading_day_moves_by_the_calendar_without_any_close(auth_client):
    # Sun Sep 1, 2030, then Labor Day: the exchange's calendar knows the grant was Tue Sep 3
    # without a stored close, so the finding needs no ticker; the price finding does.
    created = await auth_client.post(
        OFFERINGS, json={"offering_start": "2030-09-01", "subscription_price": "39.50"}
    )
    assert created.status_code == 201, created.text
    assert created.json()["warnings"] == [
        "Sep 1, 2030 was not a trading day — the offering's grant date is its first trading "
        "day, Sep 3, 2030"
    ]
    assert (created.json()["suggested_start"], created.json()["suggested_price"]) == (
        "2030-09-03",
        None,
    )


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


# --- the modeler: recorded purchases and per-row FMVs (spec §6) ---

# Fri Feb 28, 2031 closed at 52.30 and Fri Aug 29, 2031 at 38.00.
LOT_CLOSES = {"2031-02-28": "52.3000", "2031-08-29": "38.0000"}


async def add_lots(auth_client, feb_shares: str = "441", aug_shares: str = "184") -> None:
    """The two recorded purchases under the 40.00 offering, at the plan's prices:
    ceil2(0.85 x min(40.00, 52.30)) = 34.00 and ceil2(0.85 x min(40.00, 38.00)) = 32.30."""
    for day, shares, fmv in (
        ("2031-02-28", feb_shares, "52.30"),
        ("2031-08-29", aug_shares, "38.00"),
    ):
        resp = await auth_client.post(
            LOTS,
            json={
                "purchase_date": day,
                "shares": shares,
                "subscription_price": "40.00",
                "purchase_fmv": fmv,
            },
        )
        assert resp.status_code == 201, resp.text


async def add_period(auth_client, label: str, start: str, end: str, base: str, pct: str) -> None:
    resp = await auth_client.post(
        PERIODS,
        json={
            "label": label,
            "period_start": start,
            "period_end": end,
            "semi_annual_base": base,
            "contribution_pct": pct,
        },
    )
    assert resp.status_code == 201, resp.text


def chain_row(row: dict) -> str:
    """A modeler row's chain in one line: FMV, price, available, shares, 25k max, over the
    limit, cost, 25k value, carry out, refund."""
    keys = (
        "purchase_fmv",
        "purchase_price",
        "available",
        "shares",
        "max_shares_25k",
        "over_limit",
        "cost",
        "value_25k",
        "carry_forward_out",
        "refund",
    )
    return " ".join(str(row[key]) for key in keys)


async def test_modeler_models_a_lot_only_year_from_the_recorded_purchases(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000", closes=LOT_CLOSES)
    await add_offering(auth_client)
    await add_lots(auth_client)

    body = (await auth_client.get(MODELER)).json()  # 2031: lots, no stored periods
    assert body["subscription_source"] == "offering"
    assert (body["fmv_source"], body["price_source"]) == ("mixed", "mixed")  # the lots'
    assert body["quoted_at"] is None  # the quote priced nothing
    assert body["purchase_fmv"] == "36.0000"  # the fallback, unused by these rows
    assert body["available_years"] == [2031, 2032]
    assert body["warnings"] == []
    feb, aug = body["periods"]
    assert feb["recorded"] is True and feb["contribution_known"] is False
    assert feb["illustrative"] is False and feb["stored"] is False and feb["id"] is None
    assert (feb["subscription_source"], feb["fmv_source"]) == ("offering", "lot")
    assert (feb["semi_annual_base"], feb["contribution_pct"]) == ("0.00", "0.000000000")
    assert chain_row(feb) == "52.30000 34.00000 None 441 625 False None 17640.00 None None"
    # floor((25000 - 17640) / 40.00) = 184: the August lot reaches the limit exactly.
    assert chain_row(aug) == "38.00000 32.30000 None 184 184 True None 7360.00 None None"
    assert body["totals"] == {
        "total_25k_value": "25000.00",
        "out_of_pocket_cost": "0.00",
        "fmv_of_shares": "30056.30",  # 441 x 52.30 + 184 x 38.00 = 23064.30 + 6992.00
        "remaining_25k": "0.00",
        "total_shares": "625",
        "total_contribution": "0.00",
        "total_refund": "0.00",
        "contributions_complete": False,
    }


async def test_modeler_chains_stored_periods_through_their_recorded_purchases(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000", closes=LOT_CLOSES)
    await add_offering(auth_client)
    await add_lots(auth_client)
    # 60000.00 a half at 25% puts 15000.00 into each purchase.
    await add_period(auth_client, "Sep 2030–Feb 2031", "2030-09-01", "2031-02-28", "60000", "0.25")
    await add_period(auth_client, "Mar–Aug 2031", "2031-03-01", "2031-08-29", "60000", "0.25")

    body = (await auth_client.get(MODELER)).json()
    assert body["warnings"] == []
    feb, aug = body["periods"]
    assert (feb["stored"], feb["recorded"], feb["contribution_known"]) == (True, True, True)
    # 441 x 34.00 = 14994.00 of 15000.00: 6.00 carries.
    assert chain_row(feb) == "52.30000 34.00000 15000.00 441 625 False 14994.00 17640.00 6.00 0.00"
    # The lot's 184 shares reach the limit: 184 x 32.30 = 5943.20 of 15006.00, and the
    # other 9062.80 is refunded.
    assert chain_row(aug) == "38.00000 32.30000 15006.00 184 184 True 5943.20 7360.00 0.00 9062.80"
    assert body["totals"] == {
        "total_25k_value": "25000.00",
        "out_of_pocket_cost": "20937.20",  # 14994.00 + 5943.20
        "fmv_of_shares": "30056.30",
        "remaining_25k": "0.00",
        "total_shares": "625",
        "total_contribution": "30000.00",
        "total_refund": "9062.80",
        "contributions_complete": True,
    }


# Both 2031 purchases are behind Dec 8 and have closes: 52.30, then 36.00.
KNOB_CLOSES = {"2031-02-28": "52.3000", "2031-08-29": "36.0000"}


async def test_the_fmv_knob_moves_only_purchases_that_have_not_happened(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000", closes=KNOB_CLOSES)
    await add_offering(auth_client)
    # 50000.00 a half at 10% puts 5000.00 into each purchase.
    await add_period(auth_client, "Sep 2030–Feb 2031", "2030-09-01", "2031-02-28", "50000", "0.10")
    await add_period(auth_client, "Mar–Aug 2031", "2031-03-01", "2031-08-29", "50000", "0.10")

    body = (await auth_client.get(MODELER, params={"purchase_fmv": "45"})).json()
    assert body["purchase_fmv"] == "45.00000"  # the knob's echo ...
    feb, aug = body["periods"]
    assert [row["fmv_source"] for row in (feb, aug)] == ["close", "close"]  # ... unused here
    # ceil2(0.85 x min(40.00, 52.30)) = 34.00: 147 shares for 4998.00; 2.00 carries.
    assert chain_row(feb) == "52.3000 34.00 5000.00 147 625 False 4998.00 5880.00 2.00 0.00"
    # ceil2(0.85 x min(40.00, 36.00)) = 30.60: 163 shares for 4987.80 of 5002.00.
    assert chain_row(aug) == "36.0000 30.60 5002.00 163 478 False 4987.80 6520.00 14.20 0.00"
    assert (body["fmv_source"], body["price_source"]) == ("mixed", "mixed")
    assert body["quoted_at"] is None
    assert body["totals"]["fmv_of_shares"] == "13556.10"  # 147 x 52.30 + 163 x 36.00

    # 2032's purchases have not happened: the knob prices them.
    ahead = (await auth_client.get(MODELER, params={"purchase_fmv": "45", "year": 2032})).json()
    assert [(row["purchase_fmv"], row["fmv_source"]) for row in ahead["periods"]] == [
        ("45.00000", "override"),
        ("45.00000", "override"),
    ]
    assert ahead["fmv_source"] == "override"


async def test_modeler_takes_a_lot_inside_a_period_stored_with_its_calendar_end(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000", closes=LOT_CLOSES)
    await add_offering(auth_client)
    await add_lots(auth_client)
    # The August period is stored with its calendar end, Sun Aug 31, 2031; the lot was
    # bought Fri Aug 29. The lot falls inside the period, so it is that period's purchase.
    await add_period(auth_client, "Sep 2030–Feb 2031", "2030-09-01", "2031-02-28", "60000", "0.25")
    await add_period(auth_client, "Mar–Aug 2031", "2031-03-01", "2031-08-31", "60000", "0.25")

    body = (await auth_client.get(MODELER)).json()
    assert body["warnings"] == []
    feb, aug = body["periods"]
    assert (aug["stored"], aug["recorded"], aug["contribution_known"]) == (True, True, True)
    # The row echoes the STORED end: the page saves a row's dates back, and a Save must
    # not move the period to the purchase day.
    assert (aug["period_start"], aug["period_end"]) == ("2031-03-01", "2031-08-31")
    assert chain_row(aug) == "38.00000 32.30000 15006.00 184 184 True 5943.20 7360.00 0.00 9062.80"
    assert body["totals"]["contributions_complete"] is True


# --- the "assume a reset" toggle (spec §5) ---


async def test_assume_reset_prices_the_later_purchase_from_a_hypothetical_offering(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000")
    await add_offering(auth_client)
    # 60000.00 a half at 25% puts 15000.00 into each 2032 purchase.
    await add_period(auth_client, "Sep 2031–Feb 2032", "2031-09-01", "2032-02-27", "60000", "0.25")
    await add_period(auth_client, "Mar–Aug 2032", "2032-03-01", "2032-08-31", "60000", "0.25")

    plain = (await auth_client.get(MODELER, params={"year": 2032})).json()
    assert plain["assume_reset"] is False
    feb, aug = plain["periods"]
    # Feb 27 at the 36.00 quote: ceil2(0.85 x 36.00) = 30.60; floor(15000.00 / 30.60) = 490
    # shares for 14994.00, 25k value 490 x 40.00 = 19600.00, and 6.00 carries.
    assert chain_row(feb) == "36.0000 30.60 15000.00 490 625 False 14994.00 19600.00 6.00 0.00"
    # Aug 31 at 40.00: floor((25000 - 19600) / 40.00) = 135 shares, cost 135 x 30.60 =
    # 4131.00, and 15006.00 - 4131.00 = 10875.00 is refunded.
    assert chain_row(aug) == "36.0000 30.60 15006.00 135 135 True 4131.00 5400.00 0.00 10875.00"

    reset = (await auth_client.get(MODELER, params={"year": 2032, "assume_reset": "true"})).json()
    assert reset["assume_reset"] is True
    assert reset["subscription_source"] == "mixed"
    feb, aug = reset["periods"]
    assert feb["subscription_source"] == "offering"
    assert (aug["subscription_source"], aug["subscription_price"], aug["offering_start"]) == (
        "assumed_reset",
        "36.0000",
        "2032-03-01",
    )
    # Aug 31 at 36.00: floor(5400.00 / 36.00) = 150 shares, cost 150 x 30.60 = 4590.00,
    # and 15006.00 - 4590.00 = 10416.00 is refunded.
    assert chain_row(aug) == "36.0000 30.60 15006.00 150 150 True 4590.00 5400.00 0.00 10416.00"
    assert RESET_LINE in reset["warnings"]

    # A typed subscription price prices every row, so the toggle has nothing to move.
    typed = (
        await auth_client.get(
            MODELER, params={"year": 2032, "assume_reset": "true", "subscription_price": "40"}
        )
    ).json()
    assert typed["assume_reset"] is False
    assert {row["subscription_source"] for row in typed["periods"]} == {"override"}


# --- the carry into a year (spec §6) ---


async def test_modeler_carries_the_previous_years_last_carry_in_by_default(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000", closes=LOT_CLOSES)
    await add_offering(auth_client)
    await add_lots(auth_client, feb_shares="264", aug_shares="279")
    # 60000.00 a half at 15% puts 9000.00 into each purchase.
    await add_period(auth_client, "Sep 2030–Feb 2031", "2030-09-01", "2031-02-28", "60000", "0.15")
    await add_period(auth_client, "Mar–Aug 2031", "2031-03-01", "2031-08-29", "60000", "0.15")
    await add_period(auth_client, "Sep 2031–Feb 2032", "2031-09-01", "2032-02-27", "60000", "0.15")

    body = (await auth_client.get(MODELER, params={"year": 2032})).json()
    # 2031: 264 x 34.00 = 8976.00 of 9000.00 leaves 24.00; 279 x 32.30 = 9011.70 of
    # 9024.00 leaves 12.30, which carries into Feb 2032.
    assert body["carry_forward"] == "12.30"
    assert body["periods"][0]["available"] == "9012.30"  # 9000.00 + 12.30
    typed = (await auth_client.get(MODELER, params={"year": 2032, "carry_forward": "0"})).json()
    assert typed["carry_forward"] == "0.00"  # a typed carry, 0 included, still wins
    assert typed["periods"][0]["available"] == "9000.00"


# --- periods: the plan's range and the paycheck rate (spec §7) ---

PCT_RANGE = "ESPP contributions are 1–25% of eligible pay — or 0 to not participate"


def period_body(label: str, pct: str, start: str = "2031-09-01", end: str = "2032-02-27") -> dict:
    return {
        "label": label,
        "period_start": start,
        "period_end": end,
        "semi_annual_base": "60000",
        "contribution_pct": pct,
    }


async def seed_participant(db, *profiles: tuple[date, str]) -> None:
    """The primary person and their paycheck profiles, as (effective_date, espp_pct)."""
    me = Person(name="Me", is_primary=True)
    db.add(me)
    await db.flush()
    for effective, pct in profiles:
        db.add(
            PaycheckProfile(
                person_id=me.id,
                effective_date=effective,
                annual_salary=D("104000.00"),  # invented
                espp_pct=D(pct),
            )
        )
    await db.commit()


async def test_period_rates_are_0_or_1_to_25_percent(auth_client):
    for pct in ("0", "0.01", "0.25"):
        resp = await auth_client.post(PERIODS, json=period_body(f"At {pct}", pct))
        assert resp.status_code == 201, resp.text
    above = await auth_client.post(PERIODS, json=period_body("Above", "0.26"))
    assert above.status_code == 422
    assert above.json()["detail"] == PCT_RANGE
    period_id = (await auth_client.get(PERIODS)).json()[0]["id"]
    patched = await auth_client.patch(f"{PERIODS}/{period_id}", json={"contribution_pct": "0.005"})
    assert patched.status_code == 422
    assert patched.json()["detail"] == PCT_RANGE


async def test_a_stored_period_rate_outside_the_range_never_blocks_an_edit(auth_client, db):
    """Write-only, the paycheck's rule: a period an import or an older save left at 30 %
    takes a new base, and takes its own rate sent back whole by the modeler; a rate that
    changes still meets the range, and so does a new period."""
    legacy = EsppPeriod(
        label="Sep 2031–Feb 2032",
        period_start=date(2031, 9, 1),
        period_end=date(2032, 2, 27),
        semi_annual_base=D("60000.00"),
        additional_payments=D("0.00"),
        contribution_pct=D("0.300000000"),
    )
    db.add(legacy)
    await db.commit()
    await db.refresh(legacy)
    based = await auth_client.patch(f"{PERIODS}/{legacy.id}", json={"semi_annual_base": "62000"})
    assert based.status_code == 200, based.text
    whole = await auth_client.patch(
        f"{PERIODS}/{legacy.id}", json={"semi_annual_base": "63000", "contribution_pct": "0.3"}
    )
    assert whole.status_code == 200, whole.text
    assert (whole.json()["semi_annual_base"], whole.json()["contribution_pct"]) == (
        "63000.00",
        "0.300000000",
    )
    changed = await auth_client.patch(f"{PERIODS}/{legacy.id}", json={"contribution_pct": "0.35"})
    assert changed.status_code == 422
    assert changed.json()["detail"] == PCT_RANGE
    new = await auth_client.post(
        PERIODS, json=period_body("Mar–Aug 2032", "0.30", "2032-03-01", "2032-08-31")
    )
    assert new.status_code == 422
    assert new.json()["detail"] == PCT_RANGE


async def test_periods_carry_the_paycheck_rate_beside_a_period_that_has_not_purchased(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_participant(db, (date(2031, 1, 1), "0.10"), (date(2032, 1, 1), "0.20"))
    await add_period(auth_client, "Mar–Aug 2031", "2031-03-01", "2031-08-29", "60000", "0.08")
    await add_period(auth_client, "Sep 2031–Feb 2032", "2031-09-01", "2032-02-27", "60000", "0.08")
    await add_period(auth_client, "Mar–Aug 2032", "2032-03-01", "2032-08-31", "60000", "0.20")

    past, coming, later = (await auth_client.get(PERIODS)).json()
    assert (past["profile_pct"], past["rate_warning"]) == (None, None)  # purchased Aug 29
    assert coming["profile_pct"] == "0.100000000"  # the profile in force on Sep 1, 2031
    assert coming["rate_warning"] == "This period is stored at 8% but your paycheck deducts 10%"
    assert (later["profile_pct"], later["rate_warning"]) == ("0.200000000", None)

    # "Use 10%" PATCHes the period; the answer carries the same check.
    fixed = await auth_client.patch(f"{PERIODS}/{coming['id']}", json={"contribution_pct": "0.10"})
    assert fixed.status_code == 200, fixed.text
    assert (fixed.json()["profile_pct"], fixed.json()["rate_warning"]) == ("0.100000000", None)


async def test_period_rate_is_null_without_anyone_on_the_roster(auth_client, monkeypatch):
    pin_today(monkeypatch, TODAY)
    created = await auth_client.post(PERIODS, json=period_body("Sep 2031–Feb 2032", "0.08"))
    assert created.status_code == 201, created.text
    assert (created.json()["profile_pct"], created.json()["rate_warning"]) == (None, None)


# --- review fixes ---


async def test_a_lot_without_a_positive_subscription_price_is_left_out_never_a_500(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000")
    await add_offering(auth_client)
    # The API refuses a non-positive price, but the importer's cells accept a 0 and the
    # column has no CHECK: the stored row is the chain's input all the same.
    db.add(
        EsppLot(
            purchase_date=date(2031, 2, 28),
            qualifying_date=date(2032, 9, 4),
            shares=D("100.0000"),
            subscription_price=D("0.00"),
            purchase_fmv=D("52.30000"),
            purchase_price=D("34.00000"),
        )
    )
    await db.commit()
    left_out = (
        "the lot purchased Feb 28, 2031 has no positive subscription price, so the chain "
        "leaves it out — correct the lot's subscription price"
    )

    this_year = await auth_client.get(MODELER, params={"year": 2031})
    assert this_year.status_code == 200, this_year.text
    assert left_out in this_year.json()["warnings"]
    # 2032 replays 2031 for the carry into it: the same lot must not trap there either.
    next_year = await auth_client.get(MODELER, params={"year": 2032})
    assert next_year.status_code == 200, next_year.text
    # The assistant's ESPP section builds the same modeler payload.
    context = await build_context(db, route="/espp", search={}, view={})
    assert context["espp"]["modeler"]["year"] == 2031


async def test_the_qualifying_date_counts_from_the_offerings_first_trading_day(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    # The offering is stored on Sun Sep 1, 2030; the closes show its first trading day was
    # Tue Sep 3 (Labor Day was Mon Sep 2).
    await seed_acme(db, closes={"2030-08-30": "39.5000", "2030-09-03": "40.0000"})
    await add_offering(auth_client, start="2030-09-01")
    # max(anniv(2030-09-03, 2), anniv(2031-08-29, 1)) + 1 day = Sat Sep 4, 2032, not Sep 2.
    early = await auth_client.post(LOTS, json=lot_body(qualifying_date="2032-09-02"))
    assert early.status_code == 422
    assert early.json()["detail"].startswith("The first qualifying day is Sep 4, 2032:")
    created = await auth_client.post(LOTS, json=lot_body())
    assert created.status_code == 201, created.text
    assert created.json()["qualifying_date"] == "2032-09-04"
    listed = (await auth_client.get(LOTS)).json()["lots"][0]
    assert (listed["derived_qualifying_date"], listed["warnings"]) == ("2032-09-04", [])


async def test_without_an_offering_a_qualifying_date_is_still_more_than_a_year_out(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    # No offering covers Fri Aug 29, 2031: only the purchase leg of the rule applies.
    early = await auth_client.post(LOTS, json=lot_body(qualifying_date="2032-08-29"))
    assert early.status_code == 422
    assert early.json()["detail"] == (
        "The earliest qualifying day is Aug 30, 2032: more than 1 year after the purchase"
    )
    # Stored before the rule: the list warns beside it, and derives nothing.
    db.add(
        EsppLot(
            purchase_date=date(2031, 8, 29),
            qualifying_date=date(2032, 8, 29),
            shares=D("100.0000"),
            subscription_price=D("40.00000"),
            purchase_fmv=D("52.30000"),
            purchase_price=D("34.00000"),
        )
    )
    await db.commit()
    lot = (await auth_client.get(LOTS)).json()["lots"][0]
    assert (lot["qualifying_date"], lot["derived_qualifying_date"]) == ("2032-08-29", None)
    assert lot["warnings"] == [
        "Qualifies no earlier than Aug 30, 2032, not Aug 29, 2032 — the rule is more than 1 "
        "year after the purchase"
    ]
    # An unrelated edit is never blocked by the stored date; one that carries it is checked.
    notes = await auth_client.patch(f"{LOTS}/{lot['id']}", json={"notes": "from the broker"})
    assert notes.status_code == 200, notes.text
    typed = await auth_client.patch(f"{LOTS}/{lot['id']}", json={"qualifying_date": "2032-08-29"})
    assert typed.status_code == 422


async def test_period_rate_is_null_when_no_paycheck_ever_deducts_for_the_espp(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    # A primary whose paycheck has never deducted for the ESPP (periods typed by hand, the
    # rate never entered): there is no rate to compare with, and "Use 0%" must not offer to
    # zero every period.
    await seed_participant(db, (date(2031, 1, 1), "0"))
    created = await auth_client.post(PERIODS, json=period_body("Sep 2031–Feb 2032", "0.08"))
    assert created.status_code == 201, created.text
    assert (created.json()["profile_pct"], created.json()["rate_warning"]) == (None, None)
    (listed,) = (await auth_client.get(PERIODS)).json()
    assert (listed["profile_pct"], listed["rate_warning"]) == (None, None)


async def test_period_rate_is_null_when_only_someone_elses_future_profile_deducts(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    # The primary's paycheck has never deducted (the rate never entered) and a partner
    # enrolls next January. Nobody deducts today, so the periods belong to the primary, whose
    # own rates hold none to compare with: the partner's future 10% must not make the
    # primary's 0% read "your paycheck deducts 0%", or "Use 0%" would zero the period.
    await seed_participant(db, (date(2031, 1, 1), "0"))
    partner = Person(name="Partner")
    db.add(partner)
    await db.flush()
    db.add(
        PaycheckProfile(
            person_id=partner.id,
            effective_date=date(2032, 1, 1),
            annual_salary=D("104000.00"),  # invented
            espp_pct=D("0.10"),
        )
    )
    await db.commit()
    created = await auth_client.post(PERIODS, json=period_body("Sep 2031–Feb 2032", "0.08"))
    assert created.status_code == 201, created.text
    assert (created.json()["profile_pct"], created.json()["rate_warning"]) == (None, None)
    (listed,) = (await auth_client.get(PERIODS)).json()
    assert (listed["profile_pct"], listed["rate_warning"]) == (None, None)


async def test_a_lot_dated_at_the_end_of_the_calendar_never_500s_the_list(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await add_offering(auth_client)
    # An imported typo: the importer bounds no dates, and the rule's anniversaries of a
    # purchase in the calendar's last year do not exist.
    db.add(
        EsppLot(
            purchase_date=date.max.replace(month=1, day=1),
            qualifying_date=date.max,
            shares=D("100.0000"),
            subscription_price=D("40.00000"),
            purchase_fmv=D("52.30000"),
            purchase_price=D("34.00000"),
        )
    )
    await db.commit()
    listed = await auth_client.get(LOTS)
    assert listed.status_code == 200, listed.text
    (lot,) = listed.json()["lots"]
    assert (lot["derived_qualifying_date"], lot["warnings"]) == (None, [])
