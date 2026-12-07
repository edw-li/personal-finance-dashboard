"""Pure what-if scenario math: sale classification, ESPP decomposition, key mapping.

No DB, no HTTP — the service is `tax_service`'s posture, so every figure below is
hand-computed from the spec's formulas (§3, §4, §5) and pinned as an exact Decimal.
`today` is a parameter, never a clock read, so nothing here depends on the day the suite
runs; only the router reads the clock (`clock.product_today()`).

The dual-key assertions in the last two tests are the load-bearing ones: the engine reads
the TOTAL keys, so a delta that moved only its component key would compute a scenario
identical to the baseline and the whole feature would silently answer "no change".
"""

from datetime import date, timedelta
from decimal import Decimal

from app.services.tax_whatif import (
    DATELESS_TERM_WARNING,
    ZERO,
    EsppSaleDetail,
    SaleDetail,
    apply_scenario,
    classify_sale,
    decompose_espp,
    first_anniversary,
    is_long_term,
)

D = Decimal

PURCHASE = date(2026, 2, 28)
QUALIFYING = date(2028, 2, 28)  # the stored lot already encodes the 2y/1y rule
TODAY = date(2026, 8, 20)  # 173 days past purchase: disqualified, short-term


def espp(
    *,
    sale_price: str,
    today: date = TODAY,
    purchase_date: date = PURCHASE,
    shares: str = "10",
    subscription_price: str = "100",
    purchase_fmv: str = "120",
    purchase_price: str = "85",
    discount: str = "0.15",
    qualifying_date: date | None = None,
) -> EsppSaleDetail:
    """One lot's decomposition. Defaults are the spec's worked example, the 15 % plan."""
    return decompose_espp(
        lot_id=7,
        purchase_date=purchase_date,
        # Two years past the purchase, the way a stored lot encodes the 2y/1y rule — unless the
        # test names the stored lot's own date (a Feb 29 purchase has no "same day" two years on).
        qualifying_date=qualifying_date or purchase_date.replace(year=purchase_date.year + 2),
        shares=D(shares),
        subscription_price=D(subscription_price),
        purchase_fmv=D(purchase_fmv),
        purchase_price=D(purchase_price),
        sale_price=D(sale_price),
        sale_date=today,  # the leg's sale day: the disposition and the term are judged on it
        discount=D(discount),
    )


# --- brokerage classification ---


def test_classify_sale_average_cost():
    """avg = 5000 / 100 = 50; 40 shares out at 62.50 realize 500.00 of gain."""
    detail = classify_sale(
        security_id=12,
        ticker="NVDA",
        shares=D("40"),
        price=D("62.50"),
        held_shares=D("100"),
        held_cost_basis=D("5000"),
        has_dateless=False,
        term=None,
    )
    assert str(detail.proceeds) == "2500.00"
    assert str(detail.cost_basis) == "2000.00"
    assert str(detail.gain) == "500.00"
    assert detail.term == "long"  # the default, and no warning without dateless rows
    assert detail.warnings == []
    assert (detail.security_id, detail.ticker) == (12, "NVDA")


def test_classify_sale_dateless_default_warns():
    """The imported book has no acquisition dates, so the default term is an ASSUMPTION —
    it says so. An explicit term is the user's own word and never warns."""
    defaulted = classify_sale(
        security_id=12,
        ticker="NVDA",
        shares=D("40"),
        price=D("62.50"),
        held_shares=D("100"),
        held_cost_basis=D("5000"),
        has_dateless=True,
        term=None,
    )
    assert defaulted.term == "long"
    assert defaulted.warnings == [DATELESS_TERM_WARNING.format(ticker="NVDA")]
    assert defaulted.warnings == ["NVDA: acquisition dates unknown — treated as long-term"]

    stated = classify_sale(
        security_id=12,
        ticker="NVDA",
        shares=D("40"),
        price=D("62.50"),
        held_shares=D("100"),
        held_cost_basis=D("5000"),
        has_dateless=True,
        term="short",
    )
    assert stated.term == "short"
    assert stated.warnings == []


# --- ESPP decomposition ---


def test_decompose_disqualified_gain():
    """Bargain element at PURCHASE is the W-2 income; the rest is capital."""
    detail = espp(sale_price="150")
    assert detail.disposition == "disqualified"
    assert str(detail.ordinary_income) == "350.00"  # (120 - 85) x 10
    assert str(detail.capital_gain) == "300.00"  # (150 - 120) x 10
    assert str(detail.proceeds) == "1500.00"
    assert detail.term == "short"  # 173 days held
    assert detail.warnings == []  # the FMV caveat is the QUALIFIED branch's
    assert (detail.lot_id, detail.purchase_date) == (7, PURCHASE)


def test_decompose_disqualified_long_term_boundary():
    """One year AND a day: the anniversary itself is still short, the next day crosses.

    PURCHASE is 2026-02-28 and the year after it has no February 29, so day 365 IS the
    anniversary and these two pins read the same under the day count they were written for
    and the anniversary rule that replaced it (2026-09-09 spec 4i). The leap cases below
    are where the two disagree.
    """
    assert espp(sale_price="150", today=PURCHASE + timedelta(days=366)).term == "long"
    assert espp(sale_price="150", today=PURCHASE + timedelta(days=365)).term == "short"
    assert PURCHASE + timedelta(days=365) == first_anniversary(PURCHASE)
    # Both dates are still short of the qualifying date, so the branch is unchanged.
    assert espp(sale_price="150", today=PURCHASE + timedelta(days=366)).disposition == (
        "disqualified"
    )


def test_long_term_is_the_anniversary_not_a_day_count():
    """4i (2026-09-09 spec): GOLDEN MOVED where the holding period spans February 29.

    `(sale - purchase).days > 365` called a lot bought 2027-03-01 and sold 2028-03-01
    long-term, because 2028 is a leap year and the span is 366 days — but it had been held
    exactly one year to the day, and the statute wants one year and a day. The rule is a
    calendar one now, so it cannot drift with the calendar.
    """
    bought = date(2027, 3, 1)
    assert (date(2028, 3, 1) - bought).days == 366  # the day count that used to say "long"
    assert not is_long_term(bought, date(2028, 3, 1))
    assert is_long_term(bought, date(2028, 3, 2))
    # The ESPP decomposition reads the same rule.
    assert espp(sale_price="150", purchase_date=bought, today=date(2028, 3, 1)).term == "short"
    assert espp(sale_price="150", purchase_date=bought, today=date(2028, 3, 2)).term == "long"


def test_february_29_has_its_anniversary_on_february_28():
    """2026-12-06 spec §2 (rule H): a leap-day purchase's anniversary in a non-leap year is
    February 28, the same anniversary the first-qualifying-day rule counts from (it was
    March 1). Long-term still means STRICTLY after it, so the sale must be March 1 or later."""
    leap_day = date(2028, 2, 29)  # a Tuesday, the last weekday of February 2028
    assert first_anniversary(leap_day) == date(2029, 2, 28)
    assert not is_long_term(leap_day, date(2029, 2, 28))
    assert is_long_term(leap_day, date(2029, 3, 1))
    # The decomposition reads the same rule. An offering granted Wed 2027-09-01 puts the
    # first qualifying day at max(2029-09-01, 2029-02-28) + 1 = 2029-09-02, so both sales
    # below are disqualifying and only the capital term moves.
    for sale_day, term in ((date(2029, 2, 28), "short"), (date(2029, 3, 1), "long")):
        detail = espp(
            sale_price="150",
            purchase_date=leap_day,
            qualifying_date=date(2029, 9, 2),
            today=sale_day,
        )
        assert (detail.disposition, detail.term) == ("disqualified", term)
    # And a purchase whose anniversary year IS a leap year keeps its own date.
    assert first_anniversary(date(2027, 2, 28)) == date(2028, 2, 28)
    assert is_long_term(date(2027, 2, 28), date(2028, 2, 29))


def test_decompose_disqualified_capital_loss():
    """A sale below the purchase-date FMV is a capital LOSS, and it flows negative into
    the engine's netting — the ordinary bargain element is unaffected by it."""
    detail = espp(sale_price="110")
    assert str(detail.ordinary_income) == "350.00"
    assert str(detail.capital_gain) == "-100.00"  # (110 - 120) x 10


def test_decompose_qualified_clamped_by_discount():
    """IRC §423(c): the lesser of the gain and the discount on the OFFERING-date FMV. The
    stored subscription price IS that FMV (the app stores the undiscounted offering-start
    close), so the cap is 10 x 100 x 15 % = 150.00 — not the 176.47 a "subscription is
    already discounted" reading gave (2026-09-23 spec §W5)."""
    detail = espp(sale_price="150", today=QUALIFYING)
    assert detail.disposition == "qualified"
    assert str(detail.ordinary_income) == "150.00"  # total gain 650.00 exceeds the cap
    assert str(detail.capital_gain) == "500.00"  # 650.00 - 150.00
    assert detail.term == "long"
    # Nothing is approximated any more: the offering-date FMV is stored.
    assert detail.warnings == []


def test_decompose_qualified_clamped_by_gain():
    """The other end of the min(): a small gain is ordinary in full, nothing capital."""
    detail = espp(sale_price="90", today=QUALIFYING)
    assert str(detail.ordinary_income) == "50.00"  # (90 - 85) x 10, below the 150.00 cap
    assert str(detail.capital_gain) == "0.00"
    assert detail.term == "long"


def test_decompose_qualified_loss_has_no_ordinary():
    """A qualified LOSS has no bargain element to report: the clamp floors it at zero and
    the whole loss stays capital. The zero carries the CENTS exponent — this figure
    serializes verbatim into a column of "x.xx" strings (Tasks 1-2 review note)."""
    detail = espp(sale_price="80", today=QUALIFYING)
    assert detail.ordinary_income == ZERO
    assert str(detail.ordinary_income) == "0.00"
    assert str(detail.capital_gain) == "-50.00"  # (80 - 85) x 10


def test_each_leg_carries_its_sale_date_and_adjusted_basis():
    """2026-12-06 spec §9 (rule I): the tax basis is the purchase cost plus the ordinary
    income the sale reports, so proceeds less it is the capital leg; and the disposition is
    judged on the leg's own sale date."""
    disqualified = espp(sale_price="150")
    assert disqualified.sale_date == TODAY
    assert str(disqualified.adjusted_basis) == "1200.00"  # 10 x 85 = 850.00 + 350.00 ordinary
    # 1500.00 - 1200.00 = 300.00
    assert disqualified.proceeds - disqualified.adjusted_basis == disqualified.capital_gain
    qualified = espp(sale_price="150", today=QUALIFYING)
    assert qualified.sale_date == QUALIFYING
    assert str(qualified.adjusted_basis) == "1000.00"  # 850.00 + the 150.00 capped ordinary
    # 1500.00 - 1000.00 = 500.00
    assert qualified.proceeds - qualified.adjusted_basis == qualified.capital_gain
    loss = espp(sale_price="80", today=QUALIFYING)
    assert str(loss.adjusted_basis) == "850.00"  # a qualified loss reports no ordinary income
    # The day before the first qualifying day is still a disqualifying sale.
    day_before = espp(sale_price="150", today=QUALIFYING - timedelta(days=1))
    assert day_before.disposition == "disqualified"


def test_the_three_shown_figures_reconcile_to_the_cent():
    """Rule I: capital = proceeds - basis, in both branches. Rounding the capital leg on its
    own could leave the shown proceeds, basis and capital a cent apart: 1 share sold at
    10.0060, bought at 8.004, offered at 9.4165, rounds to proceeds 10.01 and cost 8.00."""
    odd = {"shares": "1", "subscription_price": "9.4165", "purchase_price": "8.004"}
    # Qualified: ordinary = min(2.002 -> 2.00, 9.4165 x 15 % = 1.412475 -> 1.41) = 1.41.
    qualified = espp(sale_price="10.0060", today=QUALIFYING, purchase_fmv="9.005", **odd)
    assert qualified.disposition == "qualified"
    assert (str(qualified.proceeds), str(qualified.adjusted_basis)) == ("10.01", "9.41")
    assert str(qualified.ordinary_income) == "1.41"
    assert str(qualified.capital_gain) == "0.60"  # 10.01 - 9.41, not 2.00 - 1.41 = 0.59
    # Disqualified: ordinary = (9.005 - 8.004) = 1.001 -> 1.00.
    disqualified = espp(sale_price="10.0060", purchase_fmv="9.005", **odd)
    assert disqualified.disposition == "disqualified"
    assert (str(disqualified.proceeds), str(disqualified.adjusted_basis)) == ("10.01", "9.00")
    assert str(disqualified.ordinary_income) == "1.00"
    assert str(disqualified.capital_gain) == "1.01"  # 10.01 - 9.00, not 1.001 -> 1.00
    for leg in (qualified, disqualified):
        assert leg.proceeds - leg.adjusted_basis == leg.capital_gain


def test_a_qualifying_day_stored_too_early_never_qualifies_a_short_holding():
    """Rule H wants MORE than a year past the purchase as well as more than two past the
    grant. A stored first qualifying day from before that rule, here the purchase's first
    anniversary itself, cannot qualify a sale that is not yet long-term: the leg is
    disqualified, and its term is read from the holding rather than assumed."""
    anniversary = first_anniversary(PURCHASE)  # 2027-02-28
    on_it = espp(sale_price="150", qualifying_date=anniversary, today=anniversary)
    assert (on_it.disposition, on_it.term) == ("disqualified", "short")
    assert str(on_it.ordinary_income) == "350.00"  # the disqualified bargain element
    day_after = anniversary + timedelta(days=1)
    after_it = espp(sale_price="150", qualifying_date=anniversary, today=day_after)
    assert (after_it.disposition, after_it.term) == ("qualified", "long")


# --- key mapping ---


def test_apply_scenario_bumps_the_component_and_leaves_the_total_to_the_engine():
    """Every delta lands on ONE key — the component. The totals beside it are the engine's
    to rebuild (2026-09-11 spec §1.4), so this module must not touch them."""
    stored = {
        "ltcg_brokerage": D("1000.00"),
        "ltcg_total": D("1000.00"),
        "other_w2_income": D("2000.00"),
        "annual_salary": D("150000.00"),  # untouched by any leg
    }
    sale = SaleDetail(
        security_id=12,
        ticker="NVDA",
        shares=D("40"),
        price=D("62.50"),
        proceeds=D("2500.00"),
        cost_basis=D("2000.00"),
        gain=D("500.00"),
        term="long",
    )
    lot = EsppSaleDetail(
        lot_id=7,
        purchase_date=PURCHASE,
        shares=D("10"),
        sale_date=TODAY,
        sale_price=D("150"),
        proceeds=D("1500.00"),
        adjusted_basis=D("1200.00"),  # 10 x 85 = 850.00 + the 350.00 ordinary
        ordinary_income=D("350.00"),
        capital_gain=D("300.00"),
        term="short",
        disposition="disqualified",
    )

    scenario, warnings = apply_scenario(stored, [sale], [lot], {})

    assert str(scenario["ltcg_brokerage"]) == "1500.00"  # component += 500
    assert str(scenario["w2_espp_sale_component"]) == "350.00"  # absent key starts at 0
    assert str(scenario["stcg_espp_component"]) == "300.00"
    # The totals ride along stale and are rebuilt downstream — proving the leg did not
    # write them is the point of this test.
    assert scenario["ltcg_total"] == D("1000.00")
    assert scenario["other_w2_income"] == D("2000.00")
    assert "stcg_total" not in scenario
    assert scenario["annual_salary"] == D("150000.00")
    assert warnings == []
    assert stored["ltcg_total"] == D("1000.00")  # the caller's dict is never mutated


def test_apply_scenario_overrides_win_and_null_zeroes():
    """Overrides are absolute replacements applied LAST, so one lands on top of a key the
    sale delta just moved; a null override means "treat this key as absent" -> 0."""
    stored = {"ltcg_total": D("1000.00"), "qualified_dividends": D("719.81")}
    sale = SaleDetail(
        security_id=12,
        ticker="NVDA",
        shares=D("40"),
        price=D("62.50"),
        proceeds=D("2500.00"),
        cost_basis=D("2000.00"),
        gain=D("500.00"),
        term="long",
        warnings=["NVDA: acquisition dates unknown — treated as long-term"],
    )

    scenario, warnings = apply_scenario(
        stored,
        [sale],
        [],
        {"ltcg_brokerage": D("42.00"), "qualified_dividends": None},
    )

    assert str(scenario["ltcg_brokerage"]) == "42.00"  # the override, not the bumped 500
    assert str(scenario["ltcg_total"]) == "1000.00"  # untouched: the engine rebuilds it
    assert scenario["qualified_dividends"] == ZERO
    assert warnings == ["NVDA: acquisition dates unknown — treated as long-term"]


def test_qualified_ordinary_cap_follows_the_plan_discount():
    # A 10 % plan caps the ordinary income at 10 % of the offering-date FMV: 10 x 100 x 10 %.
    detail = espp(sale_price="150", today=QUALIFYING, discount="0.10")
    assert str(detail.ordinary_income) == "100.00"
    assert str(detail.capital_gain) == "550.00"


def test_the_feb_29_2024_lot_matches_the_espp_pages_discount_component():
    """The audit's lot: 260 sh at an offering-date close of 48.509, paid 41.23265. Any sale
    whose gain covers the cap yields 260 x 48.509 x 15 % = 1,891.85 of ordinary income — the
    ESPP page's own discount component — and a loss yields none."""
    lot = {
        "today": date(2026, 9, 23),
        "purchase_date": date(2024, 2, 29),
        "qualifying_date": date(2025, 9, 1),  # the stored lot's, 2 years past its offering
        "shares": "260",
        "subscription_price": "48.509",
        "purchase_fmv": "79.112",
        "purchase_price": "41.23265",
    }
    sold = espp(sale_price="228.87", **lot)
    assert sold.disposition == "qualified"
    assert str(sold.ordinary_income) == "1891.85"
    assert str(sold.capital_gain) == "46893.86"  # 48,785.71 of gain less the ordinary slice
    loss = espp(sale_price="40", **lot)
    assert str(loss.ordinary_income) == "0.00"
