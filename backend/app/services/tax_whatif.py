"""What-if scenario math over the tax engine's input vocabulary.

Pure module — no DB, no HTTP (tax_service's posture). Every scenario delta lands on ONE
key, the COMPONENT (2026-09-11 spec §1.4): the totals the engine reads are computed from
the components now, so a sale that also bumped `ltcg_total` would either be discarded (the
engine rebuilds it) or, worse, read as a figure some other reader could trust. One leg, one
row, exactly the row the user would have typed. Overrides apply LAST, as absolute
replacements, so an override of a key a sale also touched wins (the response's
changed_inputs makes that visible); an override OF a computed total is a 422 upstream.

ESPP decomposition restores the sheet's importer-ignored "ESPP Taxation Calculator":
disposition from the stored qualifying_date, judged on the leg's own sale date (2026-12-06
spec §9), the disqualified bargain element from the
purchase-date FMV, and the qualified ordinary income capped by IRC §423(c) — the lesser of the
actual gain and the plan discount on the OFFERING-date FMV (2026-09-23 spec §W5). The app
stores that FMV as the lot's subscription price (the undiscounted offering-start close,
`api/espp.py`'s purchase price is (1 − d) × min(subscription, purchase FMV)), so the cap is
exact: shares × subscription × discount. Ordinary income lands in `w2_espp_sale_component`,
which the engine counts as W-2 income-tax wages and NOT as Medicare / Social Security / SDI
wages (§W6; IRC §3121(a)(22)).
"""

from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from app.services.espp_calc import anniversary

ZERO = Decimal("0")
MONEY_Q = Decimal("0.01")


def first_anniversary(purchase: date) -> date:
    """The purchase date's first anniversary.

    February 29 has no anniversary in a non-leap year: there it is February 28 (2026-12-06
    spec §2, rule H), the anniversary the first-qualifying-day rule counts from too. It was
    March 1 (2026-09-09 spec 4i). `is_long_term` still wants a sale STRICTLY after it, so a
    Feb 29 purchase turns long-term on March 1. The one spelling of the rule is
    services/espp_calc.anniversary, which the qualifying dates count from too.
    """
    return anniversary(purchase, 1)


def is_long_term(purchase: date, sale: date) -> bool:
    """Long-term when the sale is STRICTLY AFTER the first anniversary (2026-09-09 spec 4i).

    This was `(sale - purchase).days > 365`, which is the right answer only when the
    holding period misses February 29: a lot bought 2027-03-01 and sold 2028-03-01 is 366
    days old and was called long-term, though it had been held exactly one year to the day
    and the statute wants one year AND a day. A calendar rule cannot drift with the
    calendar.
    """
    return sale > first_anniversary(purchase)


DATELESS_TERM_WARNING = "{ticker}: acquisition dates unknown — treated as long-term"

# delta kind -> the COMPONENT key it moves. The total each one rolls up into is the
# engine's business (tax_service.materialize_*), which is why it is not named here.
DELTA_KEYS: dict[str, str] = {
    "brokerage_long": "ltcg_brokerage",
    "brokerage_short": "stcg_standard",
    "espp_ordinary": "w2_espp_sale_component",
    "espp_long": "ltcg_espp_component",
    "espp_short": "stcg_espp_component",
}


@dataclass
class SaleDetail:
    security_id: int
    ticker: str
    shares: Decimal
    price: Decimal
    proceeds: Decimal
    cost_basis: Decimal
    gain: Decimal
    term: str  # 'long' | 'short'
    warnings: list[str] = field(default_factory=list)


@dataclass
class EsppSaleDetail:
    lot_id: int
    purchase_date: date
    shares: Decimal
    # The day the leg sells: the disposition and the capital term are judged on it.
    sale_date: date
    sale_price: Decimal
    proceeds: Decimal
    # The TAX basis (rule I): the purchase cost plus the ordinary income the sale reports.
    # The 1099-B reports the cost alone; Form 8949 adjusts it.
    adjusted_basis: Decimal
    ordinary_income: Decimal
    capital_gain: Decimal
    term: str  # 'long' | 'short'
    disposition: str  # 'qualified' | 'disqualified'
    warnings: list[str] = field(default_factory=list)


def classify_sale(
    *,
    security_id: int,
    ticker: str,
    shares: Decimal,
    price: Decimal,
    held_shares: Decimal,
    held_cost_basis: Decimal,
    has_dateless: bool,
    term: str | None,
) -> SaleDetail:
    """Average-cost classification (the app's only basis method). The caller has already
    validated shares/price positive and shares <= held_shares (422s are the router's)."""
    avg = held_cost_basis / held_shares if held_shares > 0 else ZERO
    basis = (shares * avg).quantize(MONEY_Q, rounding=ROUND_HALF_UP)
    proceeds = (shares * price).quantize(MONEY_Q, rounding=ROUND_HALF_UP)
    detail = SaleDetail(
        security_id=security_id,
        ticker=ticker,
        shares=shares,
        price=price,
        proceeds=proceeds,
        cost_basis=basis,
        gain=proceeds - basis,
        term=term or "long",
    )
    if term is None and has_dateless:
        detail.warnings.append(DATELESS_TERM_WARNING.format(ticker=ticker))
    return detail


def decompose_espp(
    *,
    lot_id: int,
    purchase_date: date,
    qualifying_date: date,
    shares: Decimal,
    subscription_price: Decimal,
    purchase_fmv: Decimal,
    purchase_price: Decimal,
    sale_price: Decimal,
    sale_date: date,
    discount: Decimal,
) -> EsppSaleDetail:
    """One leg sold on `sale_date` (2026-12-06 spec §9): qualified from the stored first
    qualifying day on, once the holding is long-term too, and the capital term always from
    the holding since purchase.

    Rule I: `adjusted_basis` = price x shares + ordinary income, and the capital leg is
    proceeds - adjusted_basis in both branches, so the three figures a leg shows reconcile
    to the cent (and ordinary + capital = proceeds - cost). Rounding the capital leg on its
    own could leave it a cent off them.
    """
    proceeds = (shares * sale_price).quantize(MONEY_Q, rounding=ROUND_HALF_UP)
    cost = (shares * purchase_price).quantize(MONEY_Q, rounding=ROUND_HALF_UP)
    held_long = is_long_term(purchase_date, sale_date)
    # Rule H: more than two years past the grant (the stored first qualifying day) AND more
    # than one past the purchase. The second test holds by construction for a day derived
    # under the rule; it is what keeps a day stored before it from qualifying a short holding.
    qualified = sale_date >= qualifying_date and held_long
    warnings: list[str] = []
    if qualified:
        total_gain = (shares * (sale_price - purchase_price)).quantize(
            MONEY_Q, rounding=ROUND_HALF_UP
        )
        # §423(c): the discount on the offering-date FMV — which IS the stored subscription
        # price. `discount` is the plan-wide setting, bounded to [0, 0.15] by its writer and
        # its reader (§W5: a d/(1 − d) ratio here overstated ordinary income by 1/(1 − d)).
        cap = (shares * subscription_price * discount).quantize(MONEY_Q, rounding=ROUND_HALF_UP)
        ordinary = min(total_gain, cap)
        if ordinary < 0:
            # A qualified LOSS has no ordinary component. Cents-exponent zero, not the
            # module's raw ZERO: this figure serializes verbatim, and "0" beside a column
            # of "x.xx" strings would be the one odd cell (Tasks 1-2 review note).
            ordinary = ZERO.quantize(MONEY_Q)
    else:
        ordinary = (shares * (purchase_fmv - purchase_price)).quantize(
            MONEY_Q, rounding=ROUND_HALF_UP
        )
    adjusted_basis = cost + ordinary
    return EsppSaleDetail(
        lot_id=lot_id,
        purchase_date=purchase_date,
        shares=shares,
        sale_date=sale_date,
        sale_price=sale_price,
        proceeds=proceeds,
        adjusted_basis=adjusted_basis,
        ordinary_income=ordinary,
        capital_gain=proceeds - adjusted_basis,
        term="long" if held_long else "short",
        disposition="qualified" if qualified else "disqualified",
        warnings=warnings,
    )


def apply_scenario(
    stored: dict[str, Decimal],
    sales: list[SaleDetail],
    espp_sales: list[EsppSaleDetail],
    overrides: dict[str, Decimal | None],
) -> tuple[dict[str, Decimal], list[str]]:
    """(scenario inputs, aggregated warnings). Deltas first (one component per leg),
    overrides last as replacements; a null override sets the key to 0 — 'absent' semantics
    without churning the engine's missing-key warning.

    The totals in `stored` ride along untouched and stale, which is safe and deliberate:
    `compute_breakdown` rebuilds every one of them from the components this function just
    moved, so the scenario's tax follows the leg without this module owning a formula.
    """
    scenario = dict(stored)

    def bump(kind: str, amount: Decimal) -> None:
        if amount == 0:
            return
        component = DELTA_KEYS[kind]
        scenario[component] = scenario.get(component, ZERO) + amount

    warnings: list[str] = []
    for sale in sales:
        bump("brokerage_long" if sale.term == "long" else "brokerage_short", sale.gain)
        warnings.extend(sale.warnings)
    for lot in espp_sales:
        bump("espp_ordinary", lot.ordinary_income)
        bump("espp_long" if lot.term == "long" else "espp_short", lot.capital_gain)
        warnings.extend(lot.warnings)
    for key, value in overrides.items():
        scenario[key] = ZERO if value is None else value
    return scenario, warnings
