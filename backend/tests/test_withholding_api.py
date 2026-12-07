"""GET /taxes/years/{year}/withholding — the "Will I owe?" tracker (2026-08-21 spec §4).

The endpoint is a pure READ over stored profiles / grants / brackets, so half of these pins
are about degradation rather than arithmetic: a hand-written profile the paycheck writers
would refuse, a grant `_validated_grant` would refuse, a vest older than every stored bar and
a missing quote all have to come back 200 with a warning.

The arithmetic pins are deliberately the SAME shape `test_withholding_calc` hand-derives —
2026, a $240k semi-monthly profile at 30% withholding, the small FICA tables — so a number
that moves here and not there (or vice versa) points at the router, not the service. "Today"
is frozen by monkeypatching `app.services.clock.product_today`, the app's one clock.
"""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.api.taxes import (
    SEVERAL_PARTNERS_NOTE,
    _engine_feed,
    _overlay_pricer,
    withholding_estimate,
)
from app.models import (
    AppSetting,
    ChangeLog,
    ContributionLimit,
    EsppLot,
    EsppOffering,
    LatestPrice,
    PaycheckProfile,
    Person,
    PriceHistory,
    RsuGrant,
    Security,
    TaxBracket,
    TaxInput,
    TaxYear,
)
from app.seed import seed_tax_definitions
from app.services import read_cache
from app.services.tax_reconciliation import NEVER_RECONCILED_NOTE

YEARS = "/api/v1/taxes/years"

# Mid-2026, so the year has both settled checks and vests still ahead of it — the only state
# in which this card says anything. Frozen in the PAST for test_rsu_api's reason: a pinned day
# still ahead of the seeded vests would keep passing if the monkeypatch silently stopped
# applying, while a past one fails loudly on the next run.
PINNED_TODAY = date(2026, 7, 1)
YEAR = PINNED_TODAY.year

NON_CURRENT_YEAR = "withholding tracking is only meaningful for the current year"
NO_TICKER_WARNING = "no ESPP/employer ticker configured — vests are excluded from the estimate"
NO_QUOTE_WARNING = "no current employer price — future vests are excluded from the projection"

# Small enough to hand-derive, real enough to exercise every walk: a flat federal/state pair,
# the three FICA families, and the SS wage base as its terminal 0-rate bracket.
BRACKETS: dict[str, list[tuple[str, str]]] = {
    "federal": [("0.1000", "0.00")],
    "state": [("0.0500", "0.00")],
    "medicare": [("0.0145", "0.00")],
    "social_security": [("0.0620", "0.00"), ("0.0000", "168600.00")],
    "disability": [("0.0110", "0.00")],
    "capital_gains": [("0.1500", "0.00")],
}

# NVDA closes around the seeded vests. A past vest is worth the last close strictly BEFORE
# it (2026-12-06 spec §2.5): 03-16 is the 03-18 cliff's (the cliff day's own 03-18 close and
# the 03-20 bar after it must both lose), and 06-16 is the 06-17 vest's. The 06-17 bar — that
# vest day's own close, so nobody's FMV — is the newest close on or before Jul 1: the RSU
# flag's reference close (§W3, at the bottom of this file).
# The EQUAL 06-16/06-17 closes are deliberate: the March vest is the pin that tells prior-close
# pricing from vest-day pricing, so June need not.
BARS: list[tuple[date, str]] = [
    (date(2026, 3, 16), "350.0000"),
    (date(2026, 3, 18), "365.0000"),
    (date(2026, 3, 20), "380.0000"),
    (date(2026, 6, 16), "600.0000"),
    (date(2026, 6, 17), "600.0000"),
]
QUOTE = "500.0000"


def url(year: int = YEAR) -> str:
    return f"{YEARS}/{year}/withholding"


@pytest.fixture
def frozen_today(monkeypatch):
    """The one product clock (app/services/clock.py), which the route reads."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: PINNED_TODAY)


@pytest.fixture
async def definitions(db):
    """tax_inputs.key FKs to tax_input_definitions, so the seed precedes every input row."""
    await seed_tax_definitions(db)
    await db.commit()


async def seed_tax_year(db, year: int, w2_income: str, jurisdictions: dict | None = None) -> None:
    """A year the engine can price: one W2 wage plus bracket tables at column scale.

    The wage is stored as its COMPONENTS since 2026-09-11 (taxes spec §1.1): 24 checks
    against a salary of `w2_income` materializes to exactly `w2_income` of
    `latest_w2_income`, and nothing stores that total any more.

    The status is spelled out rather than left to the column default, so the single-year
    fixtures below are unambiguous next to the married ones (2026-08-26 spec §5.6)."""
    db.add(TaxYear(year=year, filing_status="single"))
    await db.flush()  # the inputs/brackets FK to it
    db.add_all(
        [
            TaxInput(year=year, key="pay_periods", value=Decimal("24")),
            TaxInput(year=year, key="annual_salary", value=Decimal(w2_income)),
        ]
    )
    for name, table in (BRACKETS if jurisdictions is None else jurisdictions).items():
        for index, (rate, threshold) in enumerate(table, start=1):
            db.add(
                TaxBracket(
                    year=year,
                    jurisdiction=name,
                    bracket_index=index,
                    rate=Decimal(rate),
                    threshold=Decimal(threshold),
                )
            )
    await db.commit()


async def seed_profile(db, **overrides) -> PaycheckProfile:
    """The check test_withholding_calc hand-derives: gross 10000, taxable 9350, hold 2805.

    A profile needs an owner (paycheck_profiles.person_id is NOT NULL) and `create_all`
    seeds no roster, so this seeds the primary member when the test has not already —
    the married tests' `seed_household` runs first and its "Me" is reused."""
    primary = (await db.execute(select(Person).where(Person.is_primary))).scalars().first()
    if primary is None:
        primary = Person(name="Me", is_primary=True)
        db.add(primary)
        await db.flush()
    fields = {
        "person_id": primary.id,
        "effective_date": date(2025, 1, 1),
        "annual_salary": Decimal("240000.00"),
        "pay_periods_per_year": 24,
        "trad_401k_pct": Decimal("0.050000000"),
        "roth_401k_pct": Decimal("0"),
        "after_tax_401k_pct": Decimal("0"),
        "espp_pct": Decimal("0"),
        "withholding_pct": Decimal("0.300000000"),
        "dental_vision_per_check": Decimal("50.00"),
        "hsa_per_check": Decimal("100.00"),
    }
    fields.update(overrides)
    profile = PaycheckProfile(**fields)
    db.add(profile)
    await db.commit()
    return profile


async def seed_employer(db, quote: str | None = QUOTE, bars: list | None = None) -> Security:
    """app_settings['espp_ticker'] -> securities -> latest_prices/price_history, the same SOFT
    link the vest calendar walks. Any hop can be left out to exercise a degradation."""
    db.add(AppSetting(key="espp_ticker", value={"value": "NVDA"}))
    security = Security(ticker="NVDA", name="NVIDIA", holding_type="stock")
    db.add(security)
    await db.flush()
    if quote is not None:
        db.add(
            LatestPrice(
                security_id=security.id,
                price=Decimal(quote),
                quoted_at=datetime(2026, 7, 1, 20, 15, tzinfo=UTC),
                source="yfinance",
            )
        )
    db.add_all(
        [
            PriceHistory(security_id=security.id, price_date=day, close=Decimal(close))
            for day, close in (BARS if bars is None else bars)
        ]
    )
    await db.commit()
    return security


async def seed_grant(
    db,
    label: str,
    shares: int,
    first_vest_date: date,
    cliff: str = "0.2500",
    kind: str = "new_hire",
) -> RsuGrant:
    grant = RsuGrant(
        kind=kind,
        label=label,
        shares=shares,
        grant_price=Decimal("45.1200"),
        first_vest_date=first_vest_date,
        cliff_pct=Decimal(cliff),
    )
    db.add(grant)
    await db.commit()
    return grant


async def seed_grants(db) -> None:
    """Two grants on the company grid — the 3rd Wednesday, or the 2nd in December:

    "Offer letter" — 400 sh, 25% cliff from 2026-03-18: 100 / 25 / 25 / 25 in 2026 (03-18,
    06-17, 09-16, 12-09; two of them behind the frozen day), the remaining nine tranches in
    2027-2029.
    "FY26 refresh" — 160 sh, 6.25% from 2026-09-16: 10 / 10 in 2026 (09-16, 12-09), all of
    it ahead.
    """
    await seed_grant(db, "Offer letter", 400, date(2026, 3, 18))
    await seed_grant(db, "FY26 refresh", 160, date(2026, 9, 16), cliff="0.0625", kind="refresh")


@pytest.fixture
async def world(db, definitions):
    await seed_tax_year(db, YEAR, "600000.0000")
    await seed_profile(db)
    await seed_employer(db)
    await seed_grants(db)


async def get_withholding(auth_client, year: int = YEAR) -> dict:
    resp = await auth_client.get(url(year))
    assert resp.status_code == 200, resp.text  # fail here, not on a later KeyError
    return resp.json()


# --- the two refusals ---


async def test_withholding_rejects_a_non_current_year(auth_client, db, definitions, frozen_today):
    # Both years exist and both are perfectly summarizable — the refusal is about the CARD,
    # not the data: a settled year has no "will I owe?" left to answer.
    await seed_tax_year(db, YEAR - 1, "600000.0000")
    await seed_tax_year(db, YEAR + 1, "600000.0000")

    past = await auth_client.get(url(YEAR - 1))
    assert past.status_code == 422
    assert past.json()["detail"] == NON_CURRENT_YEAR
    assert (await auth_client.get(url(YEAR + 1))).status_code == 422
    # ...and the year check runs BEFORE the 404, so a stale year that was never stored still
    # reports the reason the card cannot be drawn.
    assert (await auth_client.get(url(1999))).status_code == 422


async def test_withholding_404_when_the_current_year_has_no_row(
    auth_client, definitions, frozen_today
):
    resp = await auth_client.get(url())
    assert resp.status_code == 404
    assert resp.json()["detail"] == f"tax year {YEAR} not found"


async def test_withholding_year_path_keeps_the_century_fence(auth_client, frozen_today):
    # tax_years.year is an int4: an out-of-range year must 422 at the boundary, never reach
    # asyncpg as a bare DataError (YearPath, shared with every other route in this router).
    assert (await auth_client.get(url(99999999999))).status_code == 422


async def test_withholding_requires_auth(client):
    assert (await client.get(url())).status_code == 401


# --- the happy path ---


async def test_withholding_liability_is_the_summary_total_verbatim(
    auth_client, world, frozen_today
):
    body = await get_withholding(auth_client)
    summary = await auth_client.get(f"{YEARS}/{YEAR}/summary")
    assert summary.status_code == 200, summary.text

    # Same engine, same stored inputs, same bracket loader, same quantize — the card's
    # liability line must be the string the summary panel above it already shows.
    assert body["liability_total"] == summary.json()["totals"]["total_tax"]
    # 60000 fed + 30000 state + 8700 medicare + 10453.20 ss (capped at 168600) + 6600 sdi.
    assert body["liability_total"] == "115753.20"
    assert body["year"] == YEAR
    assert body["warnings"] == []


async def test_withholding_salary_leg_and_check_grid_echo_the_service(
    auth_client, world, frozen_today
):
    body = await get_withholding(auth_client)
    # Checks land on the real paydays (the 15th and month-end, moved back to a business day):
    # Jun 30 is the 12th, on or before Jul 1, and Jul 15 the 13th.
    assert (body["checks_elapsed"], body["checks_total"]) == (12, 24)
    assert body["salary"] == {"ytd": "33660.00", "projected": "67320.00"}  # 12 and 24 x 2805


async def test_withholding_prices_past_vests_from_bars_and_the_future_from_the_quote(
    auth_client, world, frozen_today
):
    body = await get_withholding(auth_client)
    # Past, each at the bar BEFORE its vest: 100 sh on 03-18 at the 03-16 close of 350 (the
    # cliff day's own 365 close is not its FMV, and the 03-20 bar is information the vest did
    # not have) + 25 sh on 06-17 at the 06-16 close of 600. Vest-day closes would read 51500.
    assert body["vest"]["income_ytd"] == "50000.00"  # 35000 + 15000
    # Future, at the latest quote only: 25 + 25 (Offer letter, Sep/Dec) + 10 + 10 (FY26
    # refresh) = 70 sh x 500. The nine 2027+ tranches are NOT in this year's projection.
    assert body["vest"]["income_projected"] == "85000.00"  # 50000 + 35000
    assert body["vest"]["supplemental_ytd"] == "16115.00"  # 50000 x (0.22 + 0.1023)
    assert body["vest"]["supplemental_projected"] == "27395.50"  # 85000 x 0.3223
    # Marginal FICA on top of 120000 of salary gross (12 paydays): 725 medicare + 550 sdi, and
    # ss only up to the 168600 cap, (168600 - 120000) x 0.062 = 3013.20.
    assert body["vest"]["fica_ytd"] == "4288.20"
    # Projected: full-year gross 240000 has already eaten the SS cap, so the vest leg's SS
    # marginal is 0 — 1232.50 medicare + 935 sdi only.
    assert body["vest"]["fica_projected"] == "2167.50"


async def test_withholding_totals_sum_their_legs_and_balance_against_the_liability(
    auth_client, world, frozen_today
):
    body = await get_withholding(auth_client)
    vest = body["vest"]
    # The card renders these three side by side; the total line has to be their exact sum,
    # judged on the STRINGS the frontend receives (it renders them verbatim).
    assert Decimal(body["total"]["ytd"]) == (
        Decimal(body["salary"]["ytd"])
        + Decimal(vest["supplemental_ytd"])
        + Decimal(vest["fica_ytd"])
    )
    assert Decimal(body["total"]["projected"]) == (
        Decimal(body["salary"]["projected"])
        + Decimal(vest["supplemental_projected"])
        + Decimal(vest["fica_projected"])
    )
    # 33660 + 16115 + 4288.20 and 67320 + 27395.50 + 2167.50.
    assert body["total"] == {"ytd": "54063.20", "projected": "96883.00"}
    # Positive = will owe. 115753.20 - 96883.00.
    assert Decimal(body["balance_projected"]) == Decimal(body["liability_total"]) - Decimal(
        body["total"]["projected"]
    )
    assert body["balance_projected"] == "18870.20"


# --- the per-jurisdiction split (2026-09-09 audit item 3) ---


@pytest.fixture
async def split_world(db, world):
    """The world's profile with a paystub's two rates on it: 20% federal and 6% state of
    the same taxable base the all-in 30% applies to, so the payroll remainder is a real 4%
    rather than the zero an exactly-adding pair would hide."""
    profile = (await db.execute(select(PaycheckProfile))).scalars().one()
    profile.fed_withholding_pct = Decimal("0.200000000")
    profile.state_withholding_pct = Decimal("0.060000000")
    await db.commit()
    return profile


async def test_withholding_has_no_jurisdictions_without_both_rates(
    auth_client, db, world, frozen_today
):
    # Nothing entered: the card keeps every combined figure and simply cannot split it.
    assert (await get_withholding(auth_client))["jurisdictions"] is None
    profile = (await db.execute(select(PaycheckProfile))).scalars().one()
    profile.fed_withholding_pct = Decimal("0.200000000")
    await db.commit()
    # HALF entered is still nothing: a federal figure beside no state one would invite the
    # reader to subtract, and the difference would be wrong.
    assert (await get_withholding(auth_client))["jurisdictions"] is None


async def test_withholding_splits_the_legs_and_the_liability_by_jurisdiction(
    auth_client, split_world, frozen_today
):
    body = await get_withholding(auth_client)
    split = body["jurisdictions"]

    # Withheld: salary 12 x 1870 / 24 x 1870 federal and 12 x 561 / 24 x 561 state, plus the
    # vests at 22% and 10.23% of 50000 (ytd) and 85000 (projected).
    assert split["federal"]["withheld_ytd"] == "33440.00"  # 22440 + 11000
    assert split["federal"]["withheld_projected"] == "63580.00"
    assert split["state"]["withheld_ytd"] == "11847.00"  # 6732 + 5115
    assert split["state"]["withheld_projected"] == "22159.50"
    # Payroll is the REMAINDER of the all-in total — the FICA the profile's own rate carries
    # plus the vests' marginal FICA — so the three legs add back to the combined figures.
    assert split["payroll"]["withheld_ytd"] == "8776.20"  # 12 x 374 + 4288.20
    assert split["payroll"]["withheld_projected"] == "11143.50"
    for column in ("ytd", "projected"):
        assert sum(
            Decimal(split[name][f"withheld_{column}"]) for name in ("federal", "state", "payroll")
        ) == Decimal(body["total"][column])

    # Liabilities are the engine's own lines: federal 60000 (plus capital gains and NIIT,
    # both zero here), California 30000, payroll 8700 + 10453.20 + 6600.
    assert split["federal"]["liability"] == "60000.00"
    assert split["state"]["liability"] == "30000.00"
    assert split["payroll"]["liability"] == "25753.20"
    assert sum(
        Decimal(split[name]["liability"]) for name in ("federal", "state", "payroll")
    ) == Decimal(body["liability_total"])

    # Balances, and the remedy each one implies over the 12 checks still to come (Jul 15 …
    # Dec 31).
    assert split["federal"]["balance"] == "-3580.00"  # over-withheld federally
    assert split["state"]["balance"] == "7840.50"
    assert split["payroll"]["balance"] == "14609.70"
    assert split["federal"]["remedy_per_check"] == "0.00"  # a refund needs no remedy
    assert split["state"]["remedy_per_check"] == "653.38"  # 7840.50 / 12 = 653.375, half up
    # FICA is not a W-4 line, so the payroll tile never asks anyone to change a form.
    assert split["payroll"]["remedy_per_check"] is None
    assert split["payroll"]["safe_harbor"] is None


async def test_each_jurisdiction_gets_its_own_safe_harbor(
    auth_client, db, split_world, frozen_today
):
    await seed_tax_year(db, YEAR - 1, "400000.0000")
    body = await get_withholding(auth_client)
    split = body["jurisdictions"]

    # The reference return is the same one the combined harbor uses — same year, same AGI
    # gate, same 110% multiplier — read one jurisdiction at a time.
    assert split["federal"]["safe_harbor"] == {
        "prior_year": YEAR - 1,
        "prior_total_tax": "40000.00",
        "prior_agi": "400000.00",
        "multiplier": "1.10",
        "threshold": "44000.00",
        "prior_filing_status": "single",
        "current_year_threshold": "54000.00",  # 60000 x 0.90
        "effective_threshold": "44000.00",
        "met": True,  # 63580.00 projected federally
    }
    assert split["state"]["safe_harbor"]["prior_total_tax"] == "20000.00"
    assert split["state"]["safe_harbor"]["threshold"] == "22000.00"
    assert split["state"]["safe_harbor"]["current_year_threshold"] == "27000.00"
    assert split["state"]["safe_harbor"]["effective_threshold"] == "22000.00"
    assert split["state"]["safe_harbor"]["met"] is True  # 22159.50 clears 22000.00
    # The combined harbor is untouched by any of it.
    assert body["safe_harbor"]["threshold"] == "88718.52"


async def test_california_harbor_drops_the_prior_year_leg_above_a_million_of_agi(
    auth_client, db, split_world, frozen_today
):
    """R&TC 19136: at $1,000,000 of California AGI the prior-year leg is gone and only 90%
    of the current year will do. Federal has no such ceiling, which is the whole reason the
    two harbors are computed apart."""
    await seed_tax_year(db, YEAR - 1, "400000.0000")
    db.add(TaxInput(year=YEAR, key="w2_other", value=Decimal("600000.0000")))
    await db.commit()
    body = await get_withholding(auth_client)
    split = body["jurisdictions"]

    harbor = split["state"]["safe_harbor"]
    assert harbor["prior_year"] is None
    assert harbor["threshold"] is None
    # 1.2M of state AGI at 5% is 60000; 90% of it is the whole harbor.
    assert harbor["current_year_threshold"] == "54000.00"
    assert harbor["effective_threshold"] == "54000.00"
    # The federal leg still has its reference return.
    assert split["federal"]["safe_harbor"]["prior_year"] == YEAR - 1


async def test_jurisdictions_are_null_figures_when_the_engine_refuses_the_year(
    auth_client, db, definitions, frozen_today
):
    """A married year with no bracket table for its status: the withheld legs are still
    real (they come from profiles and rates), but there is nothing to compare them to."""
    db.add_all([Person(name="Me", is_primary=True), Person(name="Sam", is_primary=False)])
    await db.flush()
    db.add(TaxYear(year=YEAR, filing_status="married_joint"))
    await db.commit()
    await seed_profile(
        db,
        fed_withholding_pct=Decimal("0.200000000"),
        state_withholding_pct=Decimal("0.060000000"),
    )
    body = await get_withholding(auth_client)
    split = body["jurisdictions"]

    assert body["liability_total"] is None
    assert split["federal"]["withheld_projected"] == "44880.00"
    assert split["federal"]["liability"] is None
    assert split["federal"]["balance"] is None
    assert split["federal"]["remedy_per_check"] is None
    assert split["federal"]["safe_harbor"] is None


# --- the bonus leg (2026-09-09 audit item 4c) and the supplemental tier (4d) ---


async def test_bonus_input_adds_a_withholding_leg_to_the_combined_total(
    auth_client, db, world, frozen_today
):
    db.add(TaxInput(year=YEAR, key="w2_bonuses", value=Decimal("50000.0000")))
    await db.commit()
    body = await get_withholding(auth_client)

    # `w2_bonuses` IS an engine input since 2026-09-11 (taxes spec §1.3): it is a component
    # of the computed `other_w2_income`, so 50000 of bonus raises the liability by 8775.00
    # as well as adding its withholding leg. Before the totals were computed it reached the
    # engine only if the user applied a chip, and this line read 115753.20.
    assert body["liability_total"] == "124528.20"
    # 22% federal + 6.6% CA = 14300, plus marginal FICA over the 120000 of salary gross
    # behind today (725 + (168600 - 120000) x 0.062 + 550 = 4288.20, the SS cap biting) =
    # 18588.20; the PROJECTION stacks the same bonus on a full year's 240000, where only
    # medicare + SDI are left (1275, so 15575).
    # The bonus sits UNDER the vests in the FICA walk, so the vest leg's own marginal
    # shrinks to what the wage base has left — no SS at all past 120000 + 50000: 725 + 550.
    assert body["vest"]["fica_ytd"] == "1275.00"
    # 33660 + 16115 + 1275 + 18588.20 and 67320 + 27395.50 + 2167.50 + 15575.
    assert body["total"] == {"ytd": "69638.20", "projected": "112458.00"}


async def test_entered_bonus_withholding_replaces_the_modelled_leg(
    auth_client, db, world, frozen_today
):
    db.add(TaxInput(year=YEAR, key="w2_bonuses", value=Decimal("50000.0000")))
    db.add(TaxInput(year=YEAR, key="w2_bonus_withholding", value=Decimal("20000.0000")))
    await db.commit()
    body = await get_withholding(auth_client)

    # The entered actual is the whole leg, in both columns: 33660 + 16115 + 1275 + 20000
    # and 67320 + 27395.50 + 2167.50 + 20000.
    assert body["total"] == {"ytd": "71050.00", "projected": "116883.00"}


async def test_only_the_primarys_bonus_is_modelled(auth_client, db, married_world, frozen_today):
    """The leg is the PRIMARY's: its marginal FICA stacks on THEIR wage base and its
    supplemental tier is THEIRS, and in entered mode the partner's withholding is already
    counted once from their own two tracker keys. A partner's bonus summed in here would be
    taxed on the wrong wages and then counted twice."""
    me_id, partner_id = married_world
    db.add(TaxInput(year=YEAR, key="w2_bonuses", value=Decimal("50000.0000"), person_id=me_id))
    db.add(TaxInput(year=YEAR, key="w2_bonuses", value=Decimal("30000.0000"), person_id=partner_id))
    await db.commit()
    body = await get_withholding(auth_client)

    # 33660 salary + 24000 of the partner's entered withholding + a bonus leg on 50000
    # ALONE: 22% + 6.6% = 14300 plus 4288.20 of marginal FICA over 120000 of salary gross
    # (725 + 48600 x 0.062 + 550, the SS cap biting) = 18588.20. Summing the household's
    # 80000 would have made the leg 17600 + 5280 + (1160 + 3013.20 + 880) = 27933.20 and the
    # total 85593.20.
    assert body["total"]["ytd"] == "76248.20"


async def test_a_bonus_withholding_row_that_is_only_the_partners_does_not_zero_the_leg(
    auth_client, db, married_world, frozen_today
):
    # Every stored dollar of the override is the partner's, so the PRIMARY has entered
    # nothing — and a computed 0 would replace their modelled leg with "nothing was withheld
    # on your bonus" (33660 + 24000 = 57660.00 here, or 66660.00 if their 9000 were adopted
    # outright).
    me_id, partner_id = married_world
    db.add(TaxInput(year=YEAR, key="w2_bonuses", value=Decimal("50000.0000"), person_id=me_id))
    db.add(
        TaxInput(
            year=YEAR,
            key="w2_bonus_withholding",
            value=Decimal("9000.0000"),
            person_id=partner_id,
        )
    )
    await db.commit()
    body = await get_withholding(auth_client)

    assert body["total"]["ytd"] == "76248.20"  # the model, not the partner's row


async def test_supplemental_wages_past_a_million_warn_and_withhold_at_37_percent(
    auth_client, db, world, frozen_today
):
    db.add(TaxInput(year=YEAR, key="w2_bonuses", value=Decimal("1000000.0000")))
    await db.commit()
    body = await get_withholding(auth_client)

    # The bonus fills the $1M tier exactly, so every dollar of vest income above it is
    # withheld at 37% federal (plus the flat 10.23% CA): 50000 x 0.4723.
    assert body["vest"]["supplemental_ytd"] == "23615.00"
    assert any("37%" in w and "1,000,000" in w for w in body["warnings"])


# --- degradations ---


async def test_withholding_excludes_a_past_vest_with_no_bar_behind_it(
    auth_client, db, world, frozen_today
):
    # A single-tranche grant (cliff 1.0) vesting on 2026-01-21, older than every stored bar:
    # there is no price to value it with, so it leaves the income rather than counting as 0.
    await seed_grant(db, "Retention", 10, date(2026, 1, 21), cliff="1.0000")
    body = await get_withholding(auth_client)

    assert body["warnings"] == [
        "vest on 2026-01-21 has no stored price — excluded from the estimate"
    ]
    assert body["vest"]["income_ytd"] == "50000.00"  # unchanged: the 10 shares are not in it
    assert body["vest"]["income_projected"] == "85000.00"


async def test_withholding_skips_an_unschedulable_stored_grant(
    auth_client, db, world, frozen_today
):
    # Hand-written STRAIGHT to the table with a 30% cliff, which `_validated_grant` refuses
    # (it leaves 11.2 quarterly steps). The card must still answer for everything else.
    await seed_grant(db, "hand-edited cliff", 100, date(2026, 3, 18), cliff="0.3000")
    body = await get_withholding(auth_client)

    assert body["warnings"] == [
        "hand-edited cliff: stored grant cannot be scheduled — "
        "(1 - cliff_pct) must be a whole number of 6.25% steps"
    ]
    assert body["vest"]["income_ytd"] == "50000.00"  # the healthy grants are untouched
    assert body["liability_total"] == "115753.20"


async def test_withholding_excludes_future_vests_when_there_is_no_quote(
    auth_client, db, definitions, frozen_today
):
    # A ticker with history but no LatestPrice row: past vests still price off the bars, the
    # projection cannot value the future ones, and that is ONE warning, not one per vest.
    await seed_tax_year(db, YEAR, "600000.0000")
    await seed_profile(db)
    await seed_employer(db, quote=None)
    await seed_grants(db)
    body = await get_withholding(auth_client)

    assert body["warnings"] == [NO_QUOTE_WARNING]
    assert body["vest"]["income_ytd"] == "50000.00"
    assert body["vest"]["income_projected"] == "50000.00"  # nothing added for the future


async def test_withholding_without_an_employer_ticker_drops_the_whole_vest_leg(
    auth_client, db, definitions, frozen_today
):
    # No `espp_ticker` setting at all: the soft link breaks at its FIRST hop, so nothing can be
    # priced and every vest leaves the estimate. That is ONE root cause, not two per-date lines
    # plus a no-quote line restating it (the vest calendar makes the same call) — and the
    # salary side still answers in full.
    await seed_tax_year(db, YEAR, "600000.0000")
    await seed_profile(db)
    await seed_grants(db)
    body = await get_withholding(auth_client)

    assert body["warnings"] == [NO_TICKER_WARNING]
    assert body["vest"] == {
        "income_ytd": "0.00",
        "income_projected": "0.00",
        "supplemental_ytd": "0.00",
        "supplemental_projected": "0.00",
        "fica_ytd": "0.00",
        "fica_projected": "0.00",
    }
    # 12 and 24 x 2805.
    assert body["total"] == body["salary"] == {"ytd": "33660.00", "projected": "67320.00"}


async def test_withholding_without_paycheck_profiles_zeroes_the_salary_leg(
    auth_client, db, definitions, frozen_today
):
    await seed_tax_year(db, YEAR, "600000.0000")
    await seed_employer(db)
    await seed_grants(db)
    body = await get_withholding(auth_client)

    assert body["salary"] == {"ytd": "0.00", "projected": "0.00"}
    assert (body["checks_elapsed"], body["checks_total"]) == (0, 0)
    assert any("paycheck profile" in warning for warning in body["warnings"])
    # The vest legs are still real money and still estimated — against a gross of 0, so the
    # whole vest income sits in the first FICA bracket: 50000 x (0.0145 + 0.062 + 0.011).
    assert body["vest"]["fica_ytd"] == "4375.00"
    assert body["total"]["ytd"] == "20490.00"  # 0 + 16115.00 + 4375.00


@pytest.mark.parametrize("periods", [0, 100_000])
async def test_withholding_fences_a_hand_written_pay_period_count(
    auth_client, db, world, frozen_today, periods
):
    """The stored-data fence, mirroring `paycheck.py`'s: `gross = annual_salary / periods`.

    Written through the ORM rather than the API — every writer bounds this column, so only a
    hand edit (or a future importer) can produce either of these. A GET must degrade to a
    named warning, never the DivisionByZero 500 the same row causes one line into the
    waterfall. BOTH bounds bind here, where paycheck.py's own read only fences the floor:
    `check_dates` builds one date (and one `breakdown` call) PER CHECK, so a six-figure period
    count is not a slow answer, it is no answer at all.
    """
    profile = (await db.execute(select(PaycheckProfile))).scalars().one()
    profile.pay_periods_per_year = periods
    await db.commit()

    body = await get_withholding(auth_client)
    assert body["salary"] == {"ytd": "0.00", "projected": "0.00"}
    assert (body["checks_elapsed"], body["checks_total"]) == (0, 0)
    fenced = [w for w in body["warnings"] if "2025-01-01" in w]
    assert fenced == [
        "paycheck profile effective 2025-01-01 excluded: "
        "pay_periods_per_year must be between 1 and 366"
    ]
    # The rest of the card still computes, including the engine's liability.
    assert body["liability_total"] == "115753.20"
    assert body["vest"]["income_ytd"] == "50000.00"


async def test_withholding_names_the_fica_tables_it_had_to_walk_empty(
    auth_client, db, definitions, frozen_today
):
    # No FICA brackets stored at all: the marginal-FICA leg can only be 0, and the card says
    # so in the engine's own words rather than presenting a confident zero.
    income_only = {name: BRACKETS[name] for name in ("federal", "state", "capital_gains")}
    await seed_tax_year(db, YEAR, "600000.0000", jurisdictions=income_only)
    await seed_profile(db)
    await seed_employer(db)
    await seed_grants(db)
    body = await get_withholding(auth_client)

    assert body["warnings"] == [
        "no medicare brackets for 2026: medicare tax computed as 0",
        "no social_security brackets for 2026: social_security tax computed as 0",
        "no disability brackets for 2026: disability tax computed as 0",
    ]
    assert body["vest"]["fica_ytd"] == "0.00"
    assert body["vest"]["fica_projected"] == "0.00"
    assert body["vest"]["supplemental_ytd"] == "16115.00"  # the supplemental leg is unaffected


# --- safe harbor ---


async def test_withholding_safe_harbor_stands_on_the_current_year_leg_alone(
    auth_client, world, frozen_today
):
    """C4: 90% of the CURRENT year's liability is a statutory leg of its own, so a first
    year on the app — no prior return at all — still gets a harbor. No prior-year
    warning either: a missing prior year is the normal first-year case."""
    body = await get_withholding(auth_client)
    assert body["safe_harbor"] == {
        "prior_year": None,
        "prior_total_tax": None,
        "prior_agi": None,
        "multiplier": None,
        "threshold": None,
        "prior_filing_status": None,
        "current_year_threshold": "104177.88",  # 115753.20 x 0.90
        "effective_threshold": "104177.88",
        "met": False,  # projected 96883.00 < 104177.88
    }
    assert body["warnings"] == []


async def test_withholding_safe_harbor_is_110_pct_of_the_prior_year(
    auth_client, db, world, frozen_today
):
    await seed_tax_year(db, YEAR - 1, "400000.0000")
    body = await get_withholding(auth_client)
    prior = await auth_client.get(f"{YEARS}/{YEAR - 1}/summary")
    assert prior.status_code == 200, prior.text

    prior_tax = prior.json()["totals"]["total_tax"]
    assert prior_tax == "80653.20"  # 40000 + 20000 + 5800 + 10453.20 + 4400
    assert body["safe_harbor"] == {
        "prior_year": YEAR - 1,
        "prior_total_tax": prior_tax,
        "prior_agi": "400000.00",
        "multiplier": "1.10",
        "threshold": "88718.52",  # 80653.20 x 1.10, at cents
        "prior_filing_status": "single",
        "current_year_threshold": "104177.88",
        "effective_threshold": "88718.52",
        "met": True,  # projected withholding 96883.00 clears it
    }
    # 110% of the DISPLAYED prior figure, not of a full-precision one nobody can see: the two
    # numbers render side by side and the multiplication between them has to check out.
    assert Decimal(body["safe_harbor"]["threshold"]) == (
        Decimal(prior_tax) * Decimal("1.10")
    ).quantize(Decimal("0.01"))


async def test_the_110_pct_gate_is_judged_on_true_agi(auth_client, db, world, frozen_today):
    """§6654(d)(1)(C)(i)'s $150,000 gate reads AGI, and AGI includes long-term gains and
    qualified dividends — which `_federal_agi` deliberately does not (2026-09-09 taxes spec
    4f: it is the ORDINARY income the brackets walk, and the gains are stacked separately).

    140000 of wages with 20000 of long-term gain: ordinary AGI 140000 is UNDER the gate and
    would have selected the 100% multiplier, while the AGI a 1040 reports — 160000 — is over
    it. The harbor is 110% of the prior year, and the reported prior_agi is the figure the
    gate was actually judged on rather than a smaller one beside a 1.10 nobody can derive.
    """
    await seed_tax_year(db, YEAR - 1, "140000.0000")
    db.add(TaxInput(year=YEAR - 1, key="ltcg_brokerage", value=Decimal("20000.0000")))
    await db.commit()

    body = await get_withholding(auth_client)
    prior = (await auth_client.get(f"{YEARS}/{YEAR - 1}/summary")).json()
    # Ordinary AGI is the sheet's Total Income row, and it is BELOW the gate.
    assert prior["totals"]["total_income"] == "140000.00"
    assert Decimal(prior["totals"]["total_income"]) < Decimal("150000")
    assert prior["federal"]["agi"] == "160000.00"  # + the 20000 of netted gains

    harbor = body["safe_harbor"]
    assert harbor["prior_agi"] == "160000.00"
    assert harbor["multiplier"] == "1.10"  # 1.00 while the gate read ordinary AGI
    # 14000 federal + 8000 state + 2030 medicare + 8680 SS + 1540 SDI + 3000 CG.
    assert harbor["prior_total_tax"] == prior["totals"]["total_tax"] == "37250.00"
    assert harbor["threshold"] == "40975.00"  # 37250.00 x 1.10


async def test_withholding_safe_harbor_is_unavailable_when_the_prior_year_computes_nothing(
    auth_client, db, world, frozen_today
):
    # A bare tax_years row — the shape `_ensure_year` leaves behind, or a year created and
    # never filled in. 110% of nothing is nothing, and ANY withholding clears a zero
    # threshold, so a met=True badge here would be a false all-clear rather than a result.
    # The zero-threshold guard now silences only the PRIOR leg — the current-year leg
    # still stands.
    db.add(TaxYear(year=YEAR - 1))
    await db.commit()
    body = await get_withholding(auth_client)

    assert body["safe_harbor"]["current_year_threshold"] == "104177.88"
    assert body["safe_harbor"]["prior_year"] is None
    assert body["safe_harbor"]["met"] is False
    assert body["warnings"] == [
        f"prior year {YEAR - 1} has no computed tax — the prior-year safe-harbor leg is unavailable"
    ]
    # The rest of the card is unaffected — this is one missing comparison, not a degradation.
    assert body["liability_total"] == "115753.20"
    assert body["total"]["projected"] == "96883.00"


async def test_withholding_safe_harbor_not_met_when_the_prior_year_was_bigger(
    auth_client, db, world, frozen_today
):
    await seed_tax_year(db, YEAR - 1, "600000.0000")
    body = await get_withholding(auth_client)

    assert body["safe_harbor"]["prior_total_tax"] == "115753.20"
    assert body["safe_harbor"]["threshold"] == "127328.52"  # 115753.20 x 1.10
    assert body["safe_harbor"]["met"] is False
    assert Decimal(body["total"]["projected"]) < Decimal(body["safe_harbor"]["threshold"])
    # Both legs exist and the CURRENT one is smaller: 104177.88 < 127328.52 — the
    # statutory lesser-of binds on it, and met is judged there.
    assert body["safe_harbor"]["current_year_threshold"] == "104177.88"
    assert body["safe_harbor"]["effective_threshold"] == "104177.88"


async def test_withholding_safe_harbor_drops_to_100_pct_under_the_agi_gate(
    auth_client, db, world, frozen_today
):
    """The statutory gate that was never checked (audit §3.2): 110% is for prior-year AGI
    ABOVE 150000. Under it the safe harbor is 100% of last year's tax, full stop."""
    await seed_tax_year(db, YEAR - 1, "100000.0000")
    body = await get_withholding(auth_client)

    # 10000 + 5000 + 1450 + 6200 + 1100 = 23750.
    assert body["safe_harbor"] == {
        "prior_year": YEAR - 1,
        "prior_total_tax": "23750.00",
        "prior_agi": "100000.00",
        "multiplier": "1.00",
        "threshold": "23750.00",
        "prior_filing_status": "single",
        "current_year_threshold": "104177.88",
        "effective_threshold": "23750.00",
        "met": True,
    }


async def test_withholding_safe_harbor_gate_halves_for_married_filing_separately(
    auth_client, db, world, frozen_today
):
    """MFS's gate is 75000, so the same AGI that stays at 100% for a single filer takes
    the 110% multiplier here. The status read is the PRIOR year's — it is that return's
    AGI being tested."""
    await seed_tax_year(db, YEAR - 1, "100000.0000")
    for status in ("single", "married_separate"):
        resp = await auth_client.put(
            f"{YEARS}/{YEAR - 1}/brackets",
            json={
                "filing_status": status,
                "jurisdictions": {
                    name: [{"rate": rate, "threshold": threshold} for rate, threshold in table]
                    for name, table in BRACKETS.items()
                },
            },
        )
        assert resp.status_code == 200, resp.text
    assert (
        await auth_client.patch(f"{YEARS}/{YEAR - 1}", json={"filing_status": "married_separate"})
    ).status_code == 200

    body = await get_withholding(auth_client)
    assert body["safe_harbor"]["multiplier"] == "1.10"
    assert body["safe_harbor"]["threshold"] == "26125.00"  # 23750 x 1.10
    assert body["safe_harbor"]["effective_threshold"] == "26125.00"


async def test_withholding_refuses_a_liability_it_cannot_compute(
    auth_client, db, world, frozen_today
):
    """A married current year with no married tables: the withholding legs are still real
    (they come from profiles and vests), but the liability they are compared against is
    not — so it is null, with the reason named, rather than a single-filer number."""
    assert (
        await auth_client.patch(f"{YEARS}/{YEAR}", json={"filing_status": "married_joint"})
    ).status_code == 200

    body = await get_withholding(auth_client)
    assert body["filing_status"] == "married_joint"
    assert body["brackets_missing_for_status"] == [
        "federal",
        "state",
        "medicare",
        "social_security",
        "disability",
        "capital_gains",
    ]
    assert body["liability_total"] is None
    assert body["balance_projected"] is None
    assert any("married_joint bracket table" in warning for warning in body["warnings"])
    # The salary and supplemental legs are unaffected — they come from the stored profile
    # and the flat supplemental rates, not from brackets.
    assert body["salary"]["projected"] == "67320.00"
    assert body["vest"]["supplemental_projected"] == "27395.50"
    # The vest MARGINAL-FICA leg is a bracket walk, though, so with no married FICA tables
    # it degrades to 0 and names each one, exactly as an empty single-filer table does.
    # Falling back to the single tables here is the very substitution this plan forbids.
    assert body["vest"]["fica_projected"] == "0.00"
    for name in ("medicare", "social_security", "disability"):
        assert f"no {name} brackets for {YEAR}: {name} tax computed as 0" in body["warnings"]
    # 96883.00 - the 2167.50 vest-FICA leg. One missing comparison plus one excluded leg,
    # not an outage.
    assert body["total"]["projected"] == "94715.50"


# --- the two-earner tracker (2026-08-26 spec §5.6) ---

PARTNER_MISSING = (
    "partner withholding not entered — their W-2 withholding counts as 0 until you enter it"
)

# The married world's tables: the MFJ medicare tier at 250k is what makes the gap nonzero.
MFJ_BRACKETS: dict[str, list[tuple[str, str]]] = {
    "federal": [("0.1000", "0.00")],
    "state": [("0.0500", "0.00")],
    "medicare": [("0.0145", "0.00"), ("0.0235", "250000.00")],
    "social_security": [("0.0620", "0.00"), ("0.0000", "168600.00")],
    "disability": [("0.0110", "0.00")],
    "capital_gains": [("0.1500", "0.00")],
}


async def seed_household(db) -> tuple[int, int]:
    me = Person(name="Me", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([me, partner])
    await db.flush()
    await db.commit()
    return me.id, partner.id


async def seed_married_year(
    db,
    year: int,
    me_id: int,
    partner_id: int,
    *,
    status: str = "married_joint",
    partner_withholding: bool = True,
    jurisdictions: dict | None = None,
) -> None:
    """240k of primary W-2, 150k of partner W-2, and (optionally) the partner's two
    tracker-only withholding rows. Everything through the ORM: the person vocabulary of the
    inputs PUT belongs to another plan and this file must not depend on its shape."""
    db.add(TaxYear(year=year, filing_status=status))
    await db.flush()
    # Per PERSON, as components: each column materializes its own 24 x salary/24, which is
    # the whole point of the assembly door (taxes spec §1.4) — the partner's wage base is
    # their own rows rolled up, never a slice of the household's.
    db.add_all(
        [
            TaxInput(year=year, key="pay_periods", value=Decimal("24"), person_id=me_id),
            TaxInput(year=year, key="annual_salary", value=Decimal("240000"), person_id=me_id),
            TaxInput(year=year, key="pay_periods", value=Decimal("24"), person_id=partner_id),
            TaxInput(year=year, key="annual_salary", value=Decimal("150000"), person_id=partner_id),
        ]
    )
    if partner_withholding:
        db.add_all(
            [
                TaxInput(
                    year=year,
                    key="w2_fed_withholding",
                    value=Decimal("18000"),
                    person_id=partner_id,
                ),
                TaxInput(
                    year=year,
                    key="w2_state_withholding",
                    value=Decimal("6000"),
                    person_id=partner_id,
                ),
            ]
        )
    tables = MFJ_BRACKETS if jurisdictions is None else jurisdictions
    for name, table in tables.items():
        for index, (rate, threshold) in enumerate(table, start=1):
            db.add(
                TaxBracket(
                    year=year,
                    jurisdiction=name,
                    bracket_index=index,
                    rate=Decimal(rate),
                    threshold=Decimal(threshold),
                    filing_status=status,
                )
            )
    await db.commit()


@pytest.fixture
async def married_world(db, definitions):
    me_id, partner_id = await seed_household(db)
    await seed_married_year(db, YEAR, me_id, partner_id)
    await seed_profile(db)  # the primary's side, simulated exactly as on a single year
    return me_id, partner_id


async def test_withholding_reports_the_partner_leg_from_their_own_input_rows(
    auth_client, married_world, frozen_today
):
    body = await get_withholding(auth_client)
    assert body["filing_status"] == "married_joint"
    assert body["partner_wages"] == "150000.00"
    assert body["partner_withheld_fed"] == "18000.00"
    assert body["partner_withheld_state"] == "6000.00"
    # The primary's side is UNCHANGED — the same simulation the single fixture pins.
    assert body["salary"] == {"ytd": "33660.00", "projected": "67320.00"}
    assert body["checks_elapsed"] == 12
    assert PARTNER_MISSING not in body["warnings"]


async def test_partner_wage_base_is_computed_from_components(
    auth_client, db, married_world, frozen_today
):
    """The partner's wage base is `latest_w2_income + other_w2_income` AS COMPUTED from
    their own rows (2026-09-11 spec §1.4) — no total is stored for either of them, and one
    extra W-2 component row on the partner's column moves their side alone.
    """
    _me_id, partner_id = married_world
    db.add(
        TaxInput(year=YEAR, key="w2_stock_rsus_sold", value=Decimal("40000"), person_id=partner_id)
    )
    await db.commit()

    body = await get_withholding(auth_client)
    # 150000 of salary wages (20 x 180000/24... entered as 24 x 150000/24) + 40000 of RSUs.
    assert body["partner_wages"] == "190000.00"
    # The primary's simulated side is untouched: their column has no RSU row.
    assert body["salary"] == {"ytd": "33660.00", "projected": "67320.00"}


async def test_withholding_total_is_simulated_primary_plus_entered_partner(
    auth_client, married_world, frozen_today
):
    body = await get_withholding(auth_client)
    partner_total = Decimal(body["partner_withheld_fed"]) + Decimal(body["partner_withheld_state"])
    assert partner_total == Decimal("24000.00")
    # Entered, not simulated: the partner's figures are a running snapshot of the same kind
    # as their W-2 wages, so they count once in EACH leg (no vests in this world).
    assert body["total"]["ytd"] == "57660.00"  # 33660.00 + 24000.00
    assert body["total"]["projected"] == "91320.00"  # 67320.00 + 24000.00
    assert Decimal(body["balance_projected"]) == Decimal(body["liability_total"]) - Decimal(
        body["total"]["projected"]
    )


async def test_withholding_liability_is_still_the_summary_total_on_a_married_year(
    auth_client, married_world, frozen_today
):
    # Never hand-derived: the MFJ breakdown belongs to the engine, and this card's job is to
    # show the SAME number the summary panel above it shows.
    body = await get_withholding(auth_client)
    summary = await auth_client.get(f"{YEARS}/{YEAR}/summary")
    assert summary.status_code == 200, summary.text
    assert body["liability_total"] == summary.json()["totals"]["total_tax"]


async def test_withholding_names_the_additional_medicare_gap(
    auth_client, married_world, frozen_today
):
    # 240k + 150k = 390k combined. Owed: (390000 - 250000) x 0.9% = 1260. Withheld by the two
    # employers: only 240000 crosses ANY employer's own 200k, by 40000 -> 360. The 900.00
    # difference is the trap this card exists to name.
    body = await get_withholding(auth_client)
    assert body["additional_medicare_gap"] == "900.00"


async def test_the_additional_medicare_gap_leaves_espp_ordinary_income_out(
    auth_client, db, married_world, frozen_today
):
    """2026-09-23 spec §W6: the gap compares Medicare WAGES, and ESPP ordinary income is not
    Medicare wages. With the primary at 180k — under the employer's 200k floor, where an added
    wage dollar raises what the return owes but not what either employer withholds — storing
    10k of ESPP income moves the income tax and leaves the gap where it was:
    (180k + 150k - 250k) x 0.9 % = 720.00, not (190k + 150k - 250k) x 0.9 % = 810.00."""
    me_id, _partner_id = married_world
    salary = (
        await db.execute(
            select(TaxInput).where(
                TaxInput.year == YEAR,
                TaxInput.key == "annual_salary",
                TaxInput.person_id == me_id,
            )
        )
    ).scalar_one()
    salary.value = Decimal("180000")
    await db.commit()
    before = await get_withholding(auth_client)
    assert before["additional_medicare_gap"] == "720.00"
    db.add(
        TaxInput(year=YEAR, key="w2_espp_sale_component", value=Decimal("10000"), person_id=me_id)
    )
    await db.commit()
    after = await get_withholding(auth_client)
    assert after["additional_medicare_gap"] == "720.00"
    assert Decimal(after["liability_total"]) > Decimal(before["liability_total"])


async def test_withholding_warns_when_the_partner_withholding_is_not_entered(
    auth_client, db, definitions, frozen_today
):
    me_id, partner_id = await seed_household(db)
    await seed_married_year(db, YEAR, me_id, partner_id, partner_withholding=False)
    await seed_profile(db)
    body = await get_withholding(auth_client)

    assert body["partner_wages"] == "150000.00"
    assert body["partner_withheld_fed"] is None
    assert body["partner_withheld_state"] is None
    assert PARTNER_MISSING in body["warnings"]
    # Counted as 0, not guessed: the total is the primary's simulation alone.
    assert body["total"]["projected"] == "67320.00"


async def test_withholding_reports_missing_brackets_for_the_status(
    auth_client, db, definitions, frozen_today
):
    # MFJ selected before any MFJ table exists: the card must say WHICH tables are missing
    # rather than presenting confident zeros. The engine REFUSES outright (merged behaviour),
    # so the liability is null rather than 0 — and the partner leg is still reported, because
    # it comes from stored rows rather than from a bracket walk.
    me_id, partner_id = await seed_household(db)
    await seed_married_year(db, YEAR, me_id, partner_id, jurisdictions={})
    await seed_profile(db)
    body = await get_withholding(auth_client)

    assert body["brackets_missing_for_status"] == [
        "federal",
        "state",
        "medicare",
        "social_security",
        "disability",
        "capital_gains",
    ]
    assert body["liability_total"] is None
    assert body["balance_projected"] is None
    assert body["partner_wages"] == "150000.00"
    assert body["additional_medicare_gap"] == "0.00"  # no table, no tier, no gap
    # No liability, nothing to price a difference in (2026-09-23 spec §W3).
    assert body["reconciliation"] is None


async def test_withholding_on_a_separate_return_has_no_partner_leg(
    auth_client, db, definitions, frozen_today
):
    # MFS is ONE return for ONE person: `_engine_feed` leaves the partner's wages out of the
    # liability, so the card must leave them out of the withholding too. Reporting a spouse's
    # figures beside a liability that never saw them is the one way these two halves can lie.
    me_id, partner_id = await seed_household(db)
    await seed_married_year(db, YEAR, me_id, partner_id, status="married_separate")
    await seed_profile(db)
    body = await get_withholding(auth_client)

    assert body["filing_status"] == "married_separate"
    assert body["partner_wages"] is None
    assert body["partner_withheld_fed"] is None
    assert body["partner_withheld_state"] is None
    assert body["total"]["projected"] == "67320.00"  # the primary's simulation, alone
    assert PARTNER_MISSING not in body["warnings"]


async def test_withholding_single_year_carries_the_new_fields_as_silence(
    auth_client, world, frozen_today
):
    # The single path, byte-identical on every pre-existing figure (the rest of this file is
    # the pin); the additive fields say "there is no second earner here" rather than 0.
    body = await get_withholding(auth_client)
    assert body["filing_status"] == "single"
    assert body["partner_wages"] is None
    assert body["partner_withheld_fed"] is None
    assert body["partner_withheld_state"] is None
    assert body["additional_medicare_gap"] == "0.00"
    assert body["brackets_missing_for_status"] == []
    assert body["liability_total"] == "115753.20"
    assert body["total"] == {"ytd": "54063.20", "projected": "96883.00"}  # 33660 + 16115 + 4288.20
    assert body["warnings"] == []


# --- safe-harbor prior-year AGI gate (2026-08-26 spec §5.6; IRC 6654(d)(1)(C)) ---
#
# The gate itself shipped with the engine plan; what these pin is the gate ON A MARRIED YEAR
# — the wedding-year shape, where the reference return's status is not this year's — plus the
# `prior_filing_status` label the card needs to say so.


async def seed_prior_year(db, w2: str, status: str = "single") -> None:
    """A prior year the engine can price, at a chosen AGI and filing status."""
    db.add(TaxYear(year=YEAR - 1, filing_status=status))
    await db.flush()
    db.add_all(
        [
            TaxInput(year=YEAR - 1, key="pay_periods", value=Decimal("24")),
            TaxInput(year=YEAR - 1, key="annual_salary", value=Decimal(w2)),
        ]
    )
    for name, table in BRACKETS.items():
        for index, (rate, threshold) in enumerate(table, start=1):
            db.add(
                TaxBracket(
                    year=YEAR - 1,
                    jurisdiction=name,
                    bracket_index=index,
                    rate=Decimal(rate),
                    threshold=Decimal(threshold),
                    filing_status=status,
                )
            )
    await db.commit()


async def test_safe_harbor_uses_110_pct_above_the_prior_year_agi_gate(
    auth_client, db, married_world, frozen_today
):
    # Prior-year AGI 400,000 > 150,000: the high-earner multiplier applies, and the response
    # says WHICH multiplier it was rather than leaving the reader to divide.
    await seed_prior_year(db, "400000")
    body = await get_withholding(auth_client)
    harbor = body["safe_harbor"]
    assert harbor["multiplier"] == "1.10"
    assert harbor["prior_filing_status"] == "single"
    assert Decimal(harbor["threshold"]) == (
        Decimal(harbor["prior_total_tax"]) * Decimal("1.10")
    ).quantize(Decimal("0.01"))


async def test_safe_harbor_drops_to_100_pct_below_the_gate(
    auth_client, db, married_world, frozen_today
):
    # Prior-year AGI 100,000 <= 150,000: the statutory gate the card never checked. 100% of
    # the prior year's tax IS the safe harbor, and the threshold must be exactly that.
    await seed_prior_year(db, "100000")
    body = await get_withholding(auth_client)
    harbor = body["safe_harbor"]
    assert harbor["multiplier"] == "1.00"
    assert harbor["threshold"] == harbor["prior_total_tax"]


@pytest.mark.parametrize(
    ("w2", "multiplier"),
    [("80000", "1.10"), ("70000", "1.00")],
)
async def test_safe_harbor_halves_the_gate_for_a_prior_year_filed_separately(
    auth_client, db, married_world, frozen_today, w2, multiplier
):
    # The gate is 75,000 when the PRECEDING year was filed separately (6654(d)(1)(C)(ii) —
    # the preceding year's status, not this year's), so 80,000 clears it and 70,000 does not.
    await seed_prior_year(db, w2, status="married_separate")
    body = await get_withholding(auth_client)
    assert body["safe_harbor"]["multiplier"] == multiplier
    assert body["safe_harbor"]["prior_filing_status"] == "married_separate"


async def test_safe_harbor_flags_a_prior_year_filed_under_a_different_status(
    auth_client, db, married_world, frozen_today
):
    # The wedding-year case: this year is MFJ, the reference return is a single filer's. The
    # number is still the legal safe harbor — the card just has to be able to SAY so.
    await seed_prior_year(db, "400000")
    body = await get_withholding(auth_client)
    assert body["filing_status"] == "married_joint"
    assert body["safe_harbor"]["prior_filing_status"] == "single"


# --- the SIMULATED partner leg (2026-08-27 spec §4.2) ---

PARTNER_TRACKER_IGNORED = (
    "partner withholding simulated from their paycheck profile — the entered "
    "w2_fed_withholding / w2_state_withholding rows are ignored"
)


async def seed_partner_profile(db, partner_id: int) -> PaycheckProfile:
    """The partner's check: 150000 / 24 = 6250 gross, nothing pre-tax, 20% all-in ->
    1250.00 a check. A DIFFERENT effective_date from the primary's so the row is legal
    under either unique constraint, and early enough that no check predates it."""
    return await seed_profile(
        db,
        person_id=partner_id,
        effective_date=date(2025, 2, 1),
        annual_salary=Decimal("150000.00"),
        trad_401k_pct=Decimal("0"),
        withholding_pct=Decimal("0.200000000"),
        dental_vision_per_check=Decimal("0.00"),
        hsa_per_check=Decimal("0.00"),
    )


async def test_withholding_simulates_the_partner_when_they_have_a_profile(
    auth_client, db, married_world, frozen_today
):
    _me_id, partner_id = married_world
    await seed_partner_profile(db, partner_id)
    body = await get_withholding(auth_client)

    assert body["partner_source"] == "simulated"
    assert body["partner_salary"] == {
        "ytd": "15000.00",  # 12 of 24 paydays (Jan 15 … Jun 30) x 1250.00
        "projected": "30000.00",
        "checks_elapsed": 12,
        "checks_total": 24,
    }
    # The primary's leg is untouched — a partner profile must never land in their bucket.
    assert body["salary"] == {"ytd": "33660.00", "projected": "67320.00"}
    # Simulated on BOTH sides now, so the two legs no longer agree between ytd and
    # projected the way an entered snapshot does: 33660 + 15000 and 67320 + 30000.
    assert body["total"]["ytd"] == "48660.00"
    assert body["total"]["projected"] == "97320.00"
    # The gap is wage arithmetic and does not move.
    assert body["additional_medicare_gap"] == "900.00"


async def test_withholding_publishes_each_legs_counted_check_facts(
    auth_client, db, married_world, frozen_today
):
    """2026-09-23 spec §W1–§W2: one grid per simulated leg, summed over COUNTED checks only,
    with the start date and the exact sentence the card shows inline."""
    me_id, partner_id = married_world
    await seed_profile(
        db,
        person_id=partner_id,
        effective_date=date(2026, 3, 1),
        annual_salary=Decimal("150000.00"),
        trad_401k_pct=Decimal("0"),
        withholding_pct=Decimal("0.200000000"),
        dental_vision_per_check=Decimal("0.00"),
        hsa_per_check=Decimal("0.00"),
    )
    body = await get_withholding(auth_client)
    primary, partner = body["grids"]
    assert primary == {
        "role": "primary",
        "person_id": me_id,
        "name": "Me",
        "checks_elapsed": 12,  # Jan 15 … Jun 30
        "checks_total": 24,
        "first_check": "2026-01-15",
        "starts_on": None,
        "gross_projected": "240000.00",
        "trad_401k_projected": "12000.00",  # 24 x 500
        "roth_401k_projected": "0.00",
        "hsa_projected": "2400.00",  # 24 x 100
        "early_checks_note": None,
    }
    # The partner starts Mar 1: Mar 13 … Jun 30 (8) have landed, and 20 checks count at all
    # (Mar 13 … Dec 31) — Jan 15, Jan 30, Feb 13 and Feb 27 are fenced.
    assert (partner["role"], partner["person_id"], partner["name"]) == (
        "partner",
        partner_id,
        "Partner",
    )
    assert (partner["checks_elapsed"], partner["checks_total"]) == (8, 20)
    assert (partner["first_check"], partner["starts_on"]) == ("2026-03-13", "2026-03-01")
    assert partner["gross_projected"] == "125000.00"  # 20 x 6250
    assert partner["early_checks_note"] == (
        "Partner's checks on or before Mar 1, the first paycheck profile's start, count as $0 "
        "— add a profile for an earlier job or salary to include them"
    )
    assert partner["early_checks_note"] in body["warnings"]
    assert body["partner_salary"]["checks_total"] == 20
    assert body["partner_salary"]["projected"] == "25000.00"  # 20 x 1250, not 24 x 1250


async def test_a_single_year_publishes_one_grid_and_no_partner(auth_client, world, frozen_today):
    body = await get_withholding(auth_client)
    assert [grid["role"] for grid in body["grids"]] == ["primary"]
    assert body["grids"][0]["gross_projected"] == "240000.00"


async def test_a_partner_profile_ignores_their_tracker_rows_but_still_reports_them(
    auth_client, db, married_world, frozen_today
):
    # married_world seeds both tracker rows. They are STORED facts, so they stay on the
    # wire; they are simply not money in any total, and the note says which side won.
    _me_id, partner_id = married_world
    await seed_partner_profile(db, partner_id)
    body = await get_withholding(auth_client)

    assert body["partner_withheld_fed"] == "18000.00"
    assert body["partner_withheld_state"] == "6000.00"
    assert PARTNER_TRACKER_IGNORED in body["warnings"]
    assert PARTNER_MISSING not in body["warnings"]
    # 24000 of entered withholding is nowhere in the total (which would be 121320.00).
    assert body["total"]["projected"] == "97320.00"


async def test_a_partner_profile_on_a_separate_return_is_not_simulated(
    auth_client, db, definitions, frozen_today
):
    # MFS is ONE return for ONE person: the spouse's inputs are off it (the P2 pin), and
    # so is their paycheck. Their profile must neither simulate a leg nor — the real trap
    # — fall into the primary's bucket and inflate the primary's own salary withholding.
    me_id, partner_id = await seed_household(db)
    await seed_married_year(db, YEAR, me_id, partner_id, status="married_separate")
    await seed_profile(db, person_id=me_id)
    await seed_partner_profile(db, partner_id)
    body = await get_withholding(auth_client)

    assert body["partner_source"] == "entered"
    assert body["partner_salary"] is None
    assert body["partner_wages"] is None
    assert body["salary"] == {"ytd": "33660.00", "projected": "67320.00"}


async def test_withholding_without_a_partner_profile_is_the_entered_fallback(
    auth_client, married_world, frozen_today
):
    # THE pin: the P2 world, untouched. Every figure below is the one that file already
    # asserts — repeated here so a regression names the source flag as the cause.
    body = await get_withholding(auth_client)
    assert body["partner_source"] == "entered"
    assert body["partner_salary"] is None
    assert body["total"]["ytd"] == "57660.00"  # 33660 + 24000
    assert body["total"]["projected"] == "91320.00"


async def test_single_year_carries_the_source_flag_as_entered(
    auth_client, db, definitions, frozen_today
):
    await seed_tax_year(db, YEAR, "240000")
    await seed_profile(db)
    body = await get_withholding(auth_client)
    assert body["partner_source"] == "entered"
    assert body["partner_salary"] is None


async def test_withholding_fica_legs_walk_the_primarys_own_tables(
    auth_client, db, world, frozen_today
):
    """The bonus/vest marginal-FICA legs are the PRIMARY person's, so they walk the primary
    person's own per-worker tables when they have any (2026-09-11 spec §2.3).

    The year's default Disability table steepens above 130000 — an employer Voluntary Plan
    shape nobody else's payroll uses — while the primary is on a flat statutory 1.3%. The
    vest leg's marginal SDI is theirs: 650 on 50000 of vest income, not the default's 2110.
    """
    primary = (await db.execute(select(Person).where(Person.is_primary))).scalar_one()
    db.add(
        TaxBracket(
            year=YEAR,
            jurisdiction="disability",
            filing_status="single",
            bracket_index=2,
            rate=Decimal("0.0500"),
            threshold=Decimal("130000.00"),
        )
    )
    db.add(
        TaxBracket(
            year=YEAR,
            jurisdiction="disability",
            filing_status="single",
            person_id=primary.id,
            bracket_index=1,
            rate=Decimal("0.0130"),
            threshold=Decimal("0.00"),
        )
    )
    await db.commit()

    body = await get_withholding(auth_client)
    # 725 medicare + 3013.20 ss ((168600 - 120000) x 0.062), unchanged, plus 50000 x .013 of
    # SDI over the 120000 of salary gross — where the default table would have charged
    # 10000 x .011 + 40000 x .05 = 2110.
    assert body["vest"]["fica_ytd"] == "4388.20"


# --- the reconciliation (2026-09-23 spec §W3): your typed inputs against your records --------


def rows_of(body: dict) -> dict[str, dict]:
    """Rows keyed by (key) for a one-person return; the married tests key by person too."""
    return {row["key"]: row for row in body["reconciliation"]["rows"]}


async def primary_id(db) -> int:
    return (await db.execute(select(Person.id).where(Person.is_primary))).scalar_one()


async def set_input(db, key: str, value: str, person_id: int | None = None) -> None:
    """Rewrite one stored input in place (the ORM, not the PUT: these are fixtures)."""
    row = (
        await db.execute(
            select(TaxInput).where(
                TaxInput.year == YEAR,
                TaxInput.key == key,
                TaxInput.person_id.is_(None)
                if person_id is None
                else TaxInput.person_id == person_id,
            )
        )
    ).scalar_one()
    row.value = Decimal(value)
    await db.commit()


LIMIT_401K_NOTE = (
    "No 2026 401(k) elective limit is stored, so the 401(k) projection is not capped — enter "
    "it in Settings › Planning › Contribution limits"
)
LIMIT_HSA_SELF_NOTE = (
    "No 2026 HSA self-only limit is stored, so the HSA projection is not capped — enter it in "
    "Settings › Planning › Contribution limits"
)


async def test_the_reconciliation_lines_each_typed_input_up_with_its_record(
    auth_client, db, world, frozen_today
):
    """The single world: 600k typed against a 240k profile, no 401(k) / HSA / RSU typed at
    all, no limits stored. Every figure is the card's own — the grid's counted checks, the
    vest leg — beside the typed one."""
    body = await get_withholding(auth_client)
    rec = body["reconciliation"]
    rows = rows_of(body)
    assert list(rows) == ["salary", "trad_401k", "hsa", "rsu"]
    salary = rows["salary"]
    assert (salary["typed"], salary["projected"], salary["difference"]) == (
        "600000.00",
        "240000.00",
        "-360000.00",
    )
    assert salary["typed_keys"] == ["pay_periods", "annual_salary", "w2_salary_checkpoint"]
    assert salary["facts"]["typed_pay_periods"] == "24"
    assert salary["facts"]["typed_checkpoint"] is None
    assert (salary["facts"]["projected_checks"], salary["facts"]["projected_from"]) == (
        24,
        "2026-01-15",  # the year's first real payday
    )
    assert (rows["trad_401k"]["typed"], rows["trad_401k"]["projected"]) == (None, "12000.00")
    assert rows["trad_401k"]["facts"]["capped_at"] is None
    assert (rows["hsa"]["typed"], rows["hsa"]["projected"]) == (None, "2400.00")
    rsu = rows["rsu"]
    assert (rsu["source"], rsu["typed"], rsu["projected"]) == ("comp", None, "85000.00")
    assert rsu["facts"]["future_vest_income"] == "35000.00"  # 70 sh x the 500.00 quote
    assert rsu["apply"] == {
        "key": "w2_stock_rsus_sold",
        "person_id": await primary_id(db),
        "value": "85000.00",
    }
    assert [row["apply"] for row in rec["rows"] if row["key"] != "rsu"] == [None] * 3
    # Wages 360k above the records move the year's tax by far more than $250.
    assert Decimal(salary["tax_effect"]) < Decimal("-250")
    assert salary["flagged"] is True
    assert rec["flagged_count"] == sum(row["flagged"] for row in rec["rows"])
    assert rec["flag_above"] == "250.00"
    assert rec["notes"] == [LIMIT_401K_NOTE, LIMIT_HSA_SELF_NOTE, NEVER_RECONCILED_NOTE]
    # The headline is untouched: the balance stays the one on the typed inputs.
    assert body["balance_projected"] == "18870.20"


async def test_the_rsu_effect_is_the_what_ifs_delta_for_the_projection(
    auth_client, world, frozen_today
):
    """The one row the what-if can price the same way (its overrides fold onto the primary):
    the effect is its Δ total tax for w2_stock_rsus_sold = projected, to the cent."""
    body = await get_withholding(auth_client)
    rsu = rows_of(body)["rsu"]
    resp = await auth_client.post(
        "/api/v1/taxes/what-if",
        json={"year": YEAR, "overrides": {"w2_stock_rsus_sold": rsu["projected"]}},
    )
    assert resp.status_code == 200, resp.text
    assert rsu["tax_effect"] == resp.json()["delta"]["total_tax"]


async def test_liability_if_matched_is_the_liability_after_saving_every_projection(
    auth_client, db, world, frozen_today
):
    await set_input(db, "pay_periods", "6")  # typed wages 150k against the profile's 240k
    body = await get_withholding(auth_client)
    rec = body["reconciliation"]
    rows = rows_of(body)
    assert rows["salary"]["typed"] == "150000.00"
    # Save exactly what the rows project — the checkpoint takes the salary difference.
    resp = await auth_client.put(
        f"{YEARS}/{YEAR}/inputs",
        json={
            "values": {
                "w2_salary_checkpoint": "90000",
                "trad_401k_contributions": rows["trad_401k"]["projected"],
                "hsa_contributions": rows["hsa"]["projected"],
                "w2_stock_rsus_sold": rows["rsu"]["projected"],
            }
        },
    )
    assert resp.status_code == 200, resp.text
    summary = (await auth_client.get(f"{YEARS}/{YEAR}/summary")).json()
    assert rec["liability_if_matched"] == summary["totals"]["total_tax"]
    assert Decimal(rec["balance_if_matched"]) == Decimal(rec["liability_if_matched"]) - Decimal(
        body["total"]["projected"]
    )
    # ...and once they match, no shown effect is left and nothing is offered to apply.
    after = (await get_withholding(auth_client))["reconciliation"]
    assert all(row["tax_effect"] == "0.00" for row in after["rows"])
    assert all(row["apply"] is None for row in after["rows"])
    assert after["liability_if_matched"] == summary["totals"]["total_tax"]
    # The one flag left is the stateless RSU rule doing its job: the row matched today's 500
    # quote, but the month's reference close is the 06-17 bar of 600 — 17 % away, outside the
    # ±10 % band — so it still reads the difference until the quote comes back inside the band
    # or next month's reference close moves (§W3).
    assert [row["key"] for row in after["rows"] if row["flagged"]] == ["rsu"]


async def test_the_stored_limits_cap_the_401k_and_the_hsa(auth_client, db, world, frozen_today):
    """Payroll stops deferrals at the year's stored limits (§W3): 12,000 of traditional 401(k)
    meets a 10,000 limit, and 150 a check of HSA meets the self-only 4,400 less the
    employer's 2,000 deposit."""
    profile = (await db.execute(select(PaycheckProfile))).scalar_one()
    profile.hsa_per_check = Decimal("150.00")
    profile.hsa_employer_annual = Decimal("2000.00")
    db.add_all(
        [
            ContributionLimit(year=YEAR, key="limit_401k_elective", value=Decimal("10000")),
            ContributionLimit(year=YEAR, key="limit_hsa_self", value=Decimal("4400")),
        ]
    )
    await db.commit()
    rec = (await get_withholding(auth_client))["reconciliation"]
    rows = {row["key"]: row for row in rec["rows"]}
    assert (rows["trad_401k"]["projected"], rows["trad_401k"]["facts"]["capped_at"]) == (
        "10000.00",
        "10000.00",
    )
    assert (rows["hsa"]["projected"], rows["hsa"]["facts"]["capped_at"]) == ("2400.00", "2400.00")
    assert rec["notes"] == [NEVER_RECONCILED_NOTE]


async def test_the_rsu_apply_target_is_a_put_row_the_inputs_endpoint_takes_as_is(
    auth_client, db, world, frozen_today
):
    """The card writes the row's own (key, person, value) as a person-qualified PUT row
    (code-quality M2) — so that shape must land on the column the row was read from."""
    await set_rsu_typed(db, "120000")
    apply = rows_of(await get_withholding(auth_client))["rsu"]["apply"]
    assert apply is not None
    resp = await auth_client.put(f"{YEARS}/{YEAR}/inputs", json={"values": {}, "rows": [apply]})
    assert resp.status_code == 200, resp.text
    rsu = rows_of(await get_withholding(auth_client))["rsu"]
    assert (rsu["typed"], rsu["apply"]) == (apply["value"], None)


async def test_a_mid_year_raise_blends_the_401k_share_across_both_profiles(
    auth_client, db, definitions, frozen_today
):
    """§W3's mid-year raise (code-quality M4). Frozen at Jul 1: the 12 paydays before it (Jan 15
    … Jun 30) are the Jan 2025 profile's (10,000 gross, 10 % traditional), the 12 from Jul 15
    the raise's (12,000 gross, 5 % traditional + 5 % Roth). 19,200 traditional + 7,200 Roth
    over a 24,500 limit: the traditional share of the CAP is the year's blend, 19,200 / 26,400
    — not today's profile's 1/2 (12,250) and not the first one's all-traditional 24,500."""
    await seed_tax_year(db, YEAR, "600000.0000")
    await seed_profile(db, trad_401k_pct=Decimal("0.100000000"))
    await seed_profile(
        db,
        effective_date=date(2026, 7, 1),
        annual_salary=Decimal("288000.00"),
        trad_401k_pct=Decimal("0.050000000"),
        roth_401k_pct=Decimal("0.050000000"),
    )
    db.add(ContributionLimit(year=YEAR, key="limit_401k_elective", value=Decimal("24500")))
    await db.commit()
    rows = rows_of(await get_withholding(auth_client))
    # 12 x 10,000 + 12 x 12,000: each check at the profile in force on its date.
    assert rows["salary"]["projected"] == "264000.00"
    salary_facts = rows["salary"]["facts"]
    assert (salary_facts["projected_checks"], salary_facts["projected_from"]) == (24, "2026-01-15")
    # 12 x 1,000 + 12 x 600 = 19,200 traditional, 12 x 600 = 7,200 Roth:
    # 24,500 x 19,200 / 26,400 = 17,818.18… — the blended traditional share of the cap.
    assert (rows["trad_401k"]["projected"], rows["trad_401k"]["facts"]["capped_at"]) == (
        "17818.18",
        "24500.00",
    )


async def test_a_future_start_judges_the_hsa_cap_on_the_first_profile_to_start(
    auth_client, db, definitions, frozen_today
):
    """§W3's future-start profile (code-quality M4). Frozen at Jul 1, nothing is in force yet:
    `_in_force_today` falls back to the EARLIEST profile — the Sep 1 family one — for the HSA's
    coverage and deposit, not the later self-only one. 4 paydays at the Sep 1 profile (Sep 15 …
    Oct 30) + 4 at the Nov 1 one (Nov 13 … Dec 31), 1,000 each = 8,000, over the family room of
    8,750 less its 1,000 deposit: capped at 7,750 (the self-only room would have been 4,400 −
    2,000 = 2,400)."""
    await seed_tax_year(db, YEAR, "600000.0000")
    await seed_profile(
        db,
        effective_date=date(2026, 9, 1),
        hsa_per_check=Decimal("1000.00"),
        hsa_coverage="family",
        hsa_employer_annual=Decimal("1000.00"),
    )
    await seed_profile(
        db,
        effective_date=date(2026, 11, 1),
        hsa_per_check=Decimal("1000.00"),
        hsa_coverage="self",
        hsa_employer_annual=Decimal("2000.00"),
    )
    db.add_all(
        [
            ContributionLimit(year=YEAR, key="limit_hsa_self", value=Decimal("4400")),
            ContributionLimit(year=YEAR, key="limit_hsa_family", value=Decimal("8750")),
        ]
    )
    await db.commit()
    hsa = rows_of(await get_withholding(auth_client))["hsa"]
    assert (hsa["projected"], hsa["facts"]["capped_at"]) == ("7750.00", "7750.00")
    # The grid counts from the first check after the start (§W1): Sep 15 onward, 8 checks.
    assert (hsa["facts"]["projected_checks"], hsa["facts"]["projected_from"]) == (8, "2026-09-15")


async def test_two_earners_each_get_their_own_rows_and_the_partners_effect_is_a_save(
    auth_client, db, married_world, frozen_today
):
    """A partner row is priced by the inputs preview's own overlay — the what-if would fold it
    onto the primary — so its effect is exactly what saving that projection does."""
    me_id, partner_id = married_world
    await seed_profile(
        db,
        person_id=partner_id,
        effective_date=date(2026, 3, 1),
        annual_salary=Decimal("150000.00"),
        trad_401k_pct=Decimal("0"),
        withholding_pct=Decimal("0.200000000"),
        dental_vision_per_check=Decimal("0.00"),
        hsa_per_check=Decimal("0.00"),
    )
    await set_input(db, "pay_periods", "12", person_id=partner_id)  # typed 75k
    body = await get_withholding(auth_client)
    rows = body["reconciliation"]["rows"]
    assert [(row["person_id"], row["key"]) for row in rows] == [
        (me_id, "salary"),
        (me_id, "trad_401k"),
        (me_id, "hsa"),
        (partner_id, "salary"),
    ]
    partner = rows[-1]
    assert partner["person_name"] == "Partner"
    # 20 checks from Mar 13 at 6,250 — the start date zeroes Jan 15 … Feb 27 (§W1).
    assert (partner["typed"], partner["projected"]) == ("75000.00", "125000.00")
    assert partner["facts"]["projected_from"] == "2026-03-13"

    before = (await auth_client.get(f"{YEARS}/{YEAR}/summary")).json()["totals"]["total_tax"]
    # Saving the projection: the checkpoint takes the difference, 125000 - 75000.
    resp = await auth_client.put(
        f"{YEARS}/{YEAR}/inputs",
        json={"rows": [{"key": "w2_salary_checkpoint", "person_id": partner_id, "value": "50000"}]},
    )
    assert resp.status_code == 200, resp.text
    after = (await auth_client.get(f"{YEARS}/{YEAR}/summary")).json()["totals"]["total_tax"]
    assert Decimal(partner["tax_effect"]) == Decimal(after) - Decimal(before)


async def test_a_separate_return_reconciles_the_primary_alone(
    auth_client, db, definitions, frozen_today
):
    me_id, partner_id = await seed_household(db)
    await seed_married_year(db, YEAR, me_id, partner_id, status="married_separate")
    await seed_profile(db)
    await seed_partner_profile(db, partner_id)
    body = await get_withholding(auth_client)
    assert {row["person_id"] for row in body["reconciliation"]["rows"]} == {me_id}


async def test_a_third_person_on_a_joint_return_gets_no_false_no_profile_note(
    auth_client, db, definitions, frozen_today
):
    """Three people on one joint return (code-quality nit): the partners share one simulated
    leg, so neither gets rows of their own — and the partner WITH a profile must not be told
    they have none. The several-partners note says why; Kim, who has no profile, is told so."""
    me_id, partner_id = await seed_household(db)
    kim = Person(name="Kim", is_primary=False)
    db.add(kim)
    await db.commit()
    await seed_married_year(db, YEAR, me_id, partner_id)
    db.add(TaxInput(year=YEAR, key="annual_salary", value=Decimal("50000"), person_id=kim.id))
    await db.commit()
    await seed_profile(db)
    await seed_partner_profile(db, partner_id)
    notes = (await get_withholding(auth_client))["reconciliation"]["notes"]
    assert SEVERAL_PARTNERS_NOTE in notes
    assert not any(note.startswith("Partner has no paycheck profile") for note in notes)
    assert (
        "Kim has no paycheck profile, so their inputs are not reconciled — their withholding "
        "comes from the entered W-2 rows"
    ) in notes


async def test_a_partner_without_a_profile_gets_a_note_not_rows(
    auth_client, married_world, frozen_today
):
    me_id, _partner_id = married_world
    rec = (await get_withholding(auth_client))["reconciliation"]
    assert {row["person_id"] for row in rec["rows"]} == {me_id}
    assert (
        "Partner has no paycheck profile, so their inputs are not reconciled — their withholding "
        "comes from the entered W-2 rows"
    ) in rec["notes"]


async def test_only_the_lots_sold_this_year_make_the_espp_row(auth_client, db, world, frozen_today):
    """10 sh bought at 85 with a purchase-day FMV of 120, sold at 150 before the qualifying
    date: 350 of ordinary income and 300 of short-term gain. The unsold lot and last year's
    sale are not this year's income."""

    def lot(purchase: date, sold: date | None) -> EsppLot:
        return EsppLot(
            purchase_date=purchase,
            qualifying_date=date(2027, 9, 1),
            shares=Decimal("10.0000"),
            subscription_price=Decimal("100.00000"),
            purchase_fmv=Decimal("120.00000"),
            purchase_price=Decimal("85.00000"),
            sold_date=sold,
            sold_price=None if sold is None else Decimal("150.00000"),
        )

    db.add_all(
        [
            lot(date(2025, 8, 29), date(2026, 5, 1)),
            lot(date(2025, 2, 28), None),
            lot(date(2024, 8, 30), date(2025, 6, 2)),
        ]
    )
    await db.commit()
    espp = rows_of(await get_withholding(auth_client))["espp"]
    assert (espp["source"], espp["typed"], espp["projected"]) == ("espp", None, "650.00")
    assert espp["typed_keys"] == [
        "w2_espp_sale_component",
        "ltcg_espp_component",
        "stcg_espp_component",
    ]


# --- "no records" is unknown, never a $0 projection (review finding 4, 6) ---------------------

NO_GRANTS_NOTE = (
    "RSU income is not reconciled: no RSU grants are recorded — add them on Comp to project "
    "this year's vests"
)
RSU_PARTIAL_NOTE = (
    "RSU income is only partly projected — a vest without a price is left out — so its row "
    "offers no Apply"
)
NO_LOTS_NOTE = (
    "ESPP income is not reconciled: no ESPP lots are recorded — add them on the ESPP page"
)


async def test_no_rsu_grants_means_no_rsu_row_and_a_note_when_rsu_income_is_typed(
    auth_client, db, definitions, frozen_today
):
    """With no grants the app has no record of vests at all: a typed 120,000 against a $0
    "projection" would flag and offer to Apply $0.00 over a correct figure."""
    await seed_tax_year(db, YEAR, "600000.0000")
    await seed_profile(db)
    await seed_employer(db)
    rec = (await get_withholding(auth_client))["reconciliation"]
    assert "rsu" not in rows_of({"reconciliation": rec})
    assert NO_GRANTS_NOTE not in rec["notes"]  # nothing typed, nothing to say

    await set_rsu_typed(db, "120000")
    rec = (await get_withholding(auth_client))["reconciliation"]
    assert "rsu" not in rows_of({"reconciliation": rec})
    assert NO_GRANTS_NOTE in rec["notes"]


async def test_an_rsu_projection_missing_a_price_offers_no_apply_and_says_so(
    auth_client, db, definitions, frozen_today
):
    """No quote: the 70 shares still to come are left out of the projection, so the row's
    figure is short — it may still flag, but it never offers to write itself."""
    await seed_tax_year(db, YEAR, "600000.0000")
    await seed_profile(db)
    await seed_employer(db, quote=None)
    await seed_grants(db)
    await set_rsu_typed(db, "120000")
    rec = (await get_withholding(auth_client))["reconciliation"]
    rsu = rows_of({"reconciliation": rec})["rsu"]
    assert rsu["projected"] == "50000.00"  # the two past vests alone
    assert rsu["apply"] is None
    assert RSU_PARTIAL_NOTE in rec["notes"]


async def test_a_projection_of_zero_is_never_offered_as_a_write(
    auth_client, db, definitions, frozen_today
):
    """Grants that vest nothing this year project a real $0 — the row may flag a typed
    figure, but Apply never writes $0.00 over it (Open Inputs is the way)."""
    await seed_tax_year(db, YEAR, "600000.0000")
    await seed_profile(db)
    await seed_employer(db)
    await seed_grant(db, "Next year's grant", 400, date(2027, 3, 17))
    await set_rsu_typed(db, "120000")
    rsu = rows_of(await get_withholding(auth_client))["rsu"]
    assert (rsu["typed"], rsu["projected"]) == ("120000.00", "0.00")
    assert rsu["apply"] is None


async def test_no_espp_lots_means_no_espp_row_and_a_note_when_espp_income_is_typed(
    auth_client, db, world, frozen_today
):
    db.add(TaxInput(year=YEAR, key="w2_espp_sale_component", value=Decimal("2000")))
    await db.commit()
    rec = (await get_withholding(auth_client))["reconciliation"]
    assert "espp" not in rows_of({"reconciliation": rec})
    assert NO_LOTS_NOTE in rec["notes"]


async def test_a_lot_marked_sold_without_a_price_is_left_out_and_named(
    auth_client, db, world, frozen_today
):
    """Only the API pairs a sale date with a price (sold_price is nullable in the table): a
    hand-edited lot must cost its own row, never the whole GET."""
    db.add_all(
        [
            EsppLot(
                purchase_date=date(2025, 8, 29),
                qualifying_date=date(2027, 9, 1),
                shares=Decimal("10.0000"),
                subscription_price=Decimal("100.00000"),
                purchase_fmv=Decimal("120.00000"),
                purchase_price=Decimal("85.00000"),
                sold_date=date(2026, 5, 1),
                sold_price=None,
            ),
            EsppLot(
                purchase_date=date(2025, 2, 28),
                qualifying_date=date(2027, 3, 1),
                shares=Decimal("10.0000"),
                subscription_price=Decimal("100.00000"),
                purchase_fmv=Decimal("120.00000"),
                purchase_price=Decimal("85.00000"),
                sold_date=date(2026, 6, 1),
                sold_price=Decimal("150.00000"),
            ),
        ]
    )
    await db.commit()
    body = await get_withholding(auth_client)
    rec = body["reconciliation"]
    assert rows_of(body)["espp"]["projected"] == "650.00"  # the priced lot alone
    assert (
        "The ESPP lot bought on Aug 29, 2025 is marked sold on May 1, 2026 without a sale price, "
        "so it is left out of the ESPP row"
    ) in rec["notes"]


async def test_a_sold_lot_is_judged_on_the_plan_rule_not_an_early_stored_day(
    auth_client, db, world, frozen_today
):
    """2026-12-06 spec §2, rules A and H: a lot stored with its qualifying day one day early
    is decomposed on the rule's day. Granted Mon 2024-06-03, bought Fri 2024-08-30, stored as
    qualifying on Wed 2026-06-03 (the grant's anniversary itself) and sold that day at 150:
    a disqualifying disposition — ordinary (120 - 85) x 10 = 350.00, long-term capital
    1,500.00 - 1,200.00 = 300.00. Typed exactly that split, the row has nothing to apply and
    no tax effect; judged on the stored day it would read 150.00 ordinary + 500.00 capital."""
    db.add(EsppOffering(offering_start=date(2024, 6, 3), subscription_price=Decimal("100.00000")))
    db.add(
        EsppLot(
            purchase_date=date(2024, 8, 30),
            qualifying_date=date(2026, 6, 3),
            shares=Decimal("10.0000"),
            subscription_price=Decimal("100.00000"),
            purchase_fmv=Decimal("120.00000"),
            purchase_price=Decimal("85.00000"),
            sold_date=date(2026, 6, 3),
            sold_price=Decimal("150.00000"),
        )
    )
    db.add(TaxInput(year=YEAR, key="w2_espp_sale_component", value=Decimal("350")))
    db.add(TaxInput(year=YEAR, key="ltcg_espp_component", value=Decimal("300")))
    await db.commit()
    row = rows_of(await get_withholding(auth_client))["espp"]
    assert (row["projected"], row["tax_effect"]) == ("650.00", "0.00")


async def test_the_overlay_pricer_refuses_a_computed_total(db, world, frozen_today):
    """Every reconciliation overlay is a COMPONENT (code-quality suggestion): one laid on a
    computed total would be rebuilt away by the engine and price nothing, so it is caught as a
    programming error rather than read as "no effect"."""
    price = _overlay_pricer(await _engine_feed(db, YEAR))
    assert price([("w2_salary_checkpoint", None, Decimal("1000"))]) > Decimal("0")
    with pytest.raises(AssertionError, match="latest_w2_income"):
        price([("latest_w2_income", None, Decimal("1000"))])


async def test_the_reconciliation_writes_nothing(
    auth_client, db, world, frozen_today, forbid_writes
):
    """Compute-only (§W3), proven three ways: no ORM flush under the guard; the change log and
    the inputs keep their row counts; and the fingerprint of every table the GET reads — row
    CONTENTS, not only counts — is unchanged, so an unlogged in-place UPDATE is caught too. The
    likeliest silent regression is the projection overwriting the typed RSU figure, so an RSU
    figure is typed (an Apply is on offer), and it must still read 120000 afterwards."""
    await set_rsu_typed(db, "120000")
    # EVERY row of those tables, not the cache's narrowed cells: the cache only needs the rows
    # the GET reads, but a write the GET made anywhere in them must still show.
    tables = read_cache._fingerprint_statement(read_cache.WITHHOLDING_TABLES)

    async def counts() -> tuple[int, int]:
        change_log = (await db.execute(select(func.count()).select_from(ChangeLog))).scalar_one()
        inputs = (await db.execute(select(func.count()).select_from(TaxInput))).scalar_one()
        return change_log, inputs

    before = await counts()
    fingerprint = await read_cache._fingerprint(db, tables)
    with forbid_writes():
        body = await get_withholding(auth_client)
    assert body["reconciliation"]["rows"]
    assert rows_of(body)["rsu"]["apply"] is not None
    assert await counts() == before
    assert await read_cache._fingerprint(db, tables) == fingerprint
    typed = await db.execute(
        select(TaxInput.value).where(TaxInput.year == YEAR, TaxInput.key == "w2_stock_rsus_sold")
    )
    assert typed.scalar_one() == Decimal("120000")


async def test_the_calendars_internal_reads_carry_no_reconciliation(db, world, frozen_today):
    assert (await withholding_estimate(db, YEAR, PINNED_TODAY)).reconciliation is None


# --- the stateless RSU flag (2026-09-23 spec §W3): the month's reference close, a ±10 % band ---
#
# Frozen at 2026-07-01: 50,000 of vests are behind today, 70 shares are still to come. The
# newest close on or before Jul 1 is the 06-17 bar of 600; today's quote is 500.


async def set_rsu_typed(db, value: str) -> None:
    db.add(TaxInput(year=YEAR, key="w2_stock_rsus_sold", value=Decimal(value)))
    await db.commit()


async def rsu_row(auth_client) -> dict:
    return rows_of(await get_withholding(auth_client))["rsu"]


async def test_the_rsu_flag_reads_the_close_on_or_before_the_first_of_the_month(
    auth_client, world, frozen_today
):
    row = await rsu_row(auth_client)
    assert row["facts"]["reference_price"] == "600.0000"
    assert row["facts"]["reference_date"] == "2026-06-17"
    assert row["facts"]["quote_tolerance"] == "4200.00"  # 10 % of 70 sh x 600
    assert row["facts"]["future_vest_income"] == "35000.00"  # the SHOWN figure: today's quote


async def test_a_quote_move_inside_the_month_never_changes_the_rsu_flag(
    auth_client, db, world, frozen_today
):
    # Typed at the reference figure: 50,000 + 70 x 600.
    await set_rsu_typed(db, "92000")
    first = await rsu_row(auth_client)
    assert first["projected"] == "85000.00"  # shown on today's 500 quote
    assert first["flagged"] is False
    assert Decimal(first["tax_effect"]) != 0

    quote = (await db.execute(select(LatestPrice))).scalar_one()
    quote.price = Decimal("530.0000")  # +6 % within the month
    await db.commit()
    moved = await rsu_row(auth_client)
    assert moved["projected"] == "87100.00"
    assert moved["tax_effect"] != first["tax_effect"]
    assert moved["flagged"] is False
    assert moved["facts"]["reference_price"] == "600.0000"


async def test_a_new_reference_close_on_the_first_can_flag_the_rsu_row(
    auth_client, db, world, frozen_today
):
    await set_rsu_typed(db, "92000")
    security = (await db.execute(select(Security))).scalar_one()
    db.add(PriceHistory(security_id=security.id, price_date=date(2026, 7, 1), close=Decimal("800")))
    await db.commit()
    row = await rsu_row(auth_client)
    assert (row["facts"]["reference_price"], row["facts"]["reference_date"]) == (
        "800.0000",
        "2026-07-01",
    )
    # 50,000 + 70 x 800 = 106,000 against the typed 92,000: 14,000 less the 5,600 band.
    assert row["flagged"] is True


async def test_without_any_close_the_reference_is_todays_quote(
    auth_client, db, definitions, frozen_today
):
    await seed_tax_year(db, YEAR, "600000.0000")
    await seed_profile(db)
    await seed_employer(db, bars=[])  # a quote, but no history at all
    await seed_grants(db)
    row = await rsu_row(auth_client)
    assert (row["facts"]["reference_price"], row["facts"]["reference_date"]) == ("500.0000", None)


async def test_a_vest_moved_into_next_year_leaves_this_years_vest_leg(
    auth_client, world, frozen_today
):
    """The tracker schedules every grant through the company's vest-date exceptions (2026-12-06
    spec §2.4). Dec 9 2026 moved to Jan 5 2027 takes that day's two tranches — 25 sh of the
    Offer letter + 10 of the FY26 refresh — out of this year's projection: 35 sh x the 500
    quote = 17500 less, 85000 -> 67500. The past legs are untouched."""
    before = await get_withholding(auth_client)
    moved = await auth_client.post(
        "/api/v1/comp/vest-date-exceptions",
        json={"scheduled_date": "2026-12-09", "actual_date": "2027-01-05"},
    )
    assert moved.status_code == 201, moved.text
    after = await get_withholding(auth_client)
    assert (before["vest"]["income_projected"], after["vest"]["income_projected"]) == (
        "85000.00",
        "67500.00",
    )
    assert after["vest"]["income_ytd"] == before["vest"]["income_ytd"] == "50000.00"
