"""The ESPP sheet's math: the per-period chained 25k modeler, the lots table's computed
columns, and the plan-policy checks (2026-12-06 policy-conformance spec).

Pure module — no DB, no HTTP, no FastAPI. `today` is a PARAMETER wherever a rule needs
it, never read from a clock here, so the endpoint owns the clock (services/clock.py) and
the tests stay deterministic.

The helper names map to the sheet's functions one for one: `half_up2` is ROUND(x, 2),
`ceil2` is ROUNDUP(x, 2) and `floor_int` is INT(). The plan rounds every purchase price UP
to the cent (rule C), so `ceil2` prices the modeler's purchases AND a stored lot's default
price (spec §4). A price the user types is stored as typed: a lot bought before a stock
split carries its split-adjusted price, which can need all five places of the column.

Every quantize collapses signed zeros with `+ ZERO`: a tiny negative rounds to
Decimal("-0.00"), which pydantic would render as "-0.00" on the wire (tax_service._rate's
documented trick). Outputs use PLAIN quantize, never money.py's bounded quantizers — a
GET must never 422/500 on data that is already stored.

Preconditions (enforced at the API boundary, not here): subscription_price > 0 and
purchase_fmv > 0, so `purchase_price` is at least 0.01 and neither division can trap.
"""

import calendar
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, timedelta
from decimal import ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP, Decimal

from app.services.day_labels import long_day
from app.services.market_days import first_trading_day_on_or_after

ZERO = Decimal("0")
ONE = Decimal("1")
MONEY_QUANTUM = Decimal("0.01")
PCT_QUANTUM = Decimal("0.000001")
# The IRS §423 limit, spelled at money scale so the chained unused_25k stays 2dp.
ANNUAL_LIMIT = Decimal("25000.00")
# Rule D: the plan buys at most this many shares for one person on one purchase date.
MAX_SHARES_PER_PURCHASE = 120_000
# How far past a day the close lookup searches for the first trading day (spec §3).
CLOSE_SEARCH_DAYS = 10
# A period buys at its end: its purchase is the last trading day on or before its end,
# which a weekend or a holiday can put a few days early (stored Aug 31, bought Fri Aug 29;
# stored Feb 29, bought Fri Feb 27). A lot matches a stored period only within this window.
PURCHASE_WINDOW_DAYS = 10
# "Differs by more than half a cent" (spec §3, §4). Closes are stored at 4 dp and lot
# prices at 5 dp, so a stored price within this of the close IS that close.
HALF_CENT = Decimal("0.005")
# An offering stored within this many days after a purchase is that purchase's reset
# offering already, so the watch suggests nothing for it (spec §5).
RESET_WINDOW_DAYS = 45
# Rule F: a contribution rate is 0 (not participating) or 1–25 % of eligible pay. The API
# refuses anything else on WRITE; stored values are never rejected on read (spec §7).
ESPP_PCT_MIN = Decimal("0.01")
ESPP_PCT_MAX = Decimal("0.25")
ESPP_PCT_RANGE_MESSAGE = "ESPP contributions are 1–25% of eligible pay — or 0 to not participate"
# A recorded purchase with no stored period has no contribution inputs; they cross the wire
# at their columns' scale (Numeric(12,2), Numeric(10,9)), as a stored zero would.
PCT9_ZERO = Decimal("0.000000000")


def half_up2(value: Decimal) -> Decimal:
    """ROUND(x, 2)."""
    return value.quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP) + ZERO


def ceil2(value: Decimal) -> Decimal:
    """ROUNDUP(x, 2) — toward +inf, so an exact cent stays put."""
    return value.quantize(MONEY_QUANTUM, rounding=ROUND_CEILING) + ZERO


def floor_int(value: Decimal) -> int:
    """INT() — toward -inf, never to nearest."""
    return int(value.to_integral_value(rounding=ROUND_FLOOR))


def _pct6(value: Decimal) -> Decimal:
    return value.quantize(PCT_QUANTUM, rounding=ROUND_HALF_UP) + ZERO


# The espp lot price family — Numeric(14,5), the one place in the app that is not 4dp.
PRICE5_QUANTUM = Decimal("0.00001")


def price5(value: Decimal) -> Decimal:
    """HALF_UP at the lot price scale, signed zero collapsed (the module's wire rule)."""
    return value.quantize(PRICE5_QUANTUM, rounding=ROUND_HALF_UP) + ZERO


# --- plan dates (2026-12-06 spec §2, rules A, B, H) ---


def anniversary(day: date, years: int) -> date:
    """The same month and day `years` later — except Feb 29, which lands on Feb 28 in a
    year without one (spec §2), the one spelling every ESPP date rule shares."""
    try:
        return day.replace(year=day.year + years)
    except ValueError:  # Feb 29 → a non-leap year
        return day.replace(year=day.year + years, day=28)


def earliest_qualifying_day(purchase_date: date) -> date:
    """Rule H's purchase leg alone: more than 1 year after the purchase. Every qualifying
    date meets it, whether or not an offering is stored to derive the grant leg from."""
    return anniversary(purchase_date, 1) + timedelta(days=1)


def first_qualifying_day(purchase_date: date, grant_date: date) -> date:
    """Rule H: a qualifying disposition is a sale MORE than 2 years after the grant date AND
    more than 1 year after the purchase, so the first qualifying day is the later of the two
    anniversaries plus one day. `grant_date` is the covering offering's grant date — its
    first trading day, see grant_date()."""
    return max(
        anniversary(grant_date, 2) + timedelta(days=1), earliest_qualifying_day(purchase_date)
    )


def first_of_next_month(day: date) -> date:
    return date(day.year + 1, 1, 1) if day.month == 12 else date(day.year, day.month + 1, 1)


def first_trading_day_estimate(year: int, month: int) -> date:
    """The month's first trading day by the exchange's calendar (services/market_days) — the
    estimate for a month with no stored closes yet. It only labels a hypothetical offering
    (spec §5); no figure is priced from it."""
    return first_trading_day_on_or_after(date(year, month, 1))


# --- the words a warning prints ---


def price_text(value: Decimal) -> str:
    """'$52.30' — cents when the value is cent-exact, else every significant place, so a
    split-adjusted 7.65375 never prints as a rounded $7.65."""
    cents = value.quantize(MONEY_QUANTUM)
    if cents == value:
        return f"${cents:,.2f}"
    return f"${value.normalize():,f}"


def pct_text(value: Decimal) -> str:
    """'8%' for 0.080000000, '12.5%' for 0.125."""
    return f"{(value * 100).normalize():f}%"


class EmployerCloses:
    """The espp_ticker security's stored daily closes (price_history), by day. Built empty
    when the soft link dangles: every lookup then answers None and every check that needs a
    close stays quiet. A non-positive close (only a hand edit can store one) is dropped — it
    can price nothing."""

    def __init__(self, rows: Iterable[tuple[date, Decimal]] = ()) -> None:
        self._by_day = {day: close for day, close in rows if close > 0}
        self.oldest_day: date | None = min(self._by_day, default=None)
        self.newest_day: date | None = max(self._by_day, default=None)

    def close_on(self, day: date) -> Decimal | None:
        return self._by_day.get(day)

    def first_close_on_or_after(self, day: date) -> tuple[date, Decimal] | None:
        """(date, close) of the first stored close from `day` to `day` + 10 days — the
        first trading day on or after it (rule A) — or None."""
        for offset in range(CLOSE_SEARCH_DAYS + 1):
            candidate = day + timedelta(days=offset)
            close = self._by_day.get(candidate)
            if close is not None:
                return candidate, close
        return None

    def last_close_in(self, opens: date, day: date) -> tuple[date, Decimal] | None:
        """(date, close) of the last stored close from `opens` to `day`, both inclusive —
        a purchase window's purchase (rule B) — or None."""
        candidate = day
        while candidate >= opens:
            close = self._by_day.get(candidate)
            if close is not None:
                return candidate, close
            candidate -= timedelta(days=1)
        return None


def grant_date(offering_start: date, closes: EmployerCloses) -> date:
    """The grant date every qualifying date counts its 2 years from (rules A, H): the
    offering's first trading day on or after its stored start, by the exchange's calendar
    (services/market_days) — an offering stored on Sun Sep 1, 2030 was granted on Tue Sep 3,
    after Labor Day, whether or not any close is stored. A stored close on an earlier day
    wins, since the market plainly traded then (a closure the calendar does not know of
    cannot hide a trade). A MISSING close never moves the date: a gap in the history is not
    a holiday, and counting from the next close would push every qualifying date later."""
    by_calendar = first_trading_day_on_or_after(offering_start)
    found = closes.first_close_on_or_after(offering_start)
    if found is not None and found[0] < by_calendar:
        return found[0]
    return by_calendar


def running_avg_paid(lots) -> list[Decimal | None]:
    """Average price paid per share TO DATE, one figure per lot, over `lots` in chain order
    ((purchase_date, id) — the router's own ordering; 2026-09-07 spec §3.1).

    Sold lots stay in the walk: this is what the purchases cost on average as they happened —
    the price chart's stepped rule — never a tax basis, and the wire name says "paid". None
    only where the cumulative share count is zero, which the API forbids but a hand-edited
    row could store: a GET must never divide by it. Each lot's cost is half_up2(shares x
    price), the same cents `lot_metrics` reports as cost_basis, so the two never drift.
    """
    cumulative_cost = ZERO
    cumulative_shares = ZERO
    averages: list[Decimal | None] = []
    for lot in lots:
        cumulative_cost += half_up2(lot.shares * lot.purchase_price)
        cumulative_shares += lot.shares
        averages.append(
            None if cumulative_shares == 0 else price5(cumulative_cost / cumulative_shares)
        )
    return averages


# Accumulators start AT column scale so an empty block still serializes "0.0000" / "0.00"
# rather than a bare "0" (Pct9's lesson: the wire text is the Decimal's own str()).
SHARES_ZERO = Decimal("0.0000")
MONEY_ZERO = Decimal("0.00")
HELD_SUMMED = (
    "cost_basis",
    "fmv_value",
    "bargain_element",
    "lookback_component",
    "discount_component",
)


def position_totals(rows) -> dict[str, dict]:
    """The lots envelope's totals block (2026-09-07 spec §3.2): held and sold lots summed
    apart, from the (lot, lot_metrics(lot, …)) pairs the router already built.

    Held: the quote-dependent fields (market_value, gain_amount, gain_pct, appreciation) go
    None as soon as ONE held lot is unpriced — a partial sum would be a smaller number
    pretending to be the position — while the purchase-day facts always sum. gain_pct is
    gain / cost, a MONEY ratio; the per-lot gain_pct is the sheet's PRICE ratio, and the two
    agree only while every lot was bought at one price (the schema docstring says so too).
    Sold: a row with a sold_date but no price counts in `lots` and `shares` and in no money
    field, so proceeds and gain stay over one and the same priced subset. The SUMS are never
    re-rounded — every operand arrives at cents already, and the closing `+ ZERO` pass only
    collapses signed zeros; the two ratios (gain_pct at 6 dp, avg_paid at 5 dp) are the only
    quantizes in this function.
    """
    held: dict = {
        "lots": 0,
        "shares": SHARES_ZERO,
        "market_value": MONEY_ZERO,
        "gain_amount": MONEY_ZERO,
        "appreciation": MONEY_ZERO,
    }
    held.update({key: MONEY_ZERO for key in HELD_SUMMED})
    sold: dict = {
        "lots": 0,
        "shares": SHARES_ZERO,
        "cost_basis": MONEY_ZERO,
        "proceeds": MONEY_ZERO,
        "gain_amount": MONEY_ZERO,
    }
    unpriced_held = False
    for lot, metrics in rows:
        if metrics["is_sold"]:
            sold["lots"] += 1
            sold["shares"] += lot.shares
            if metrics["market_value"] is not None:
                sold["cost_basis"] += metrics["cost_basis"]
                sold["proceeds"] += metrics["market_value"]
                sold["gain_amount"] += metrics["gain_amount"]
            continue
        held["lots"] += 1
        held["shares"] += lot.shares
        for key in HELD_SUMMED:
            held[key] += metrics[key]
        if metrics["market_value"] is None:
            unpriced_held = True
        else:
            held["market_value"] += metrics["market_value"]
            held["gain_amount"] += metrics["gain_amount"]
            held["appreciation"] += metrics["appreciation"]
    if unpriced_held:
        held["market_value"] = held["gain_amount"] = held["appreciation"] = held["gain_pct"] = None
    else:
        held["gain_pct"] = (
            None if held["cost_basis"] == 0 else _pct6(held["gain_amount"] / held["cost_basis"])
        )
    held["avg_paid"] = None if held["shares"] == 0 else price5(held["cost_basis"] / held["shares"])
    for block in (held, sold):
        for key, value in block.items():
            if isinstance(value, Decimal):
                block[key] = value + ZERO
    return {"held": held, "sold": sold}


@dataclass(frozen=True)
class StoredPeriod:
    """One `espp_periods` row, as the router hands it over (already at column scale) — the
    PLANNER's input; `RowPlan` is the modeler's."""

    id: int
    label: str
    period_start: date
    period_end: date
    semi_annual_base: Decimal
    additional_payments: Decimal
    contribution_pct: Decimal


def last_weekday_on_or_before(day: date) -> date:
    """The last Mon–Fri on or before `day`: when a period's stored end is a weekend (its
    calendar end, Sun Aug 31), the purchase was the Friday before it."""
    while day.weekday() >= 5:  # 5 = Saturday, 6 = Sunday
        day -= timedelta(days=1)
    return day


def last_weekday_of(year: int, month: int) -> date:
    """The last Mon–Fri of a month — the documented approximation of "last trading day"
    (spec 2026-08-23 §3.2). No NYSE holiday falls on the last weekday of Feb or Aug, and
    the date is derivation/display only."""
    return last_weekday_on_or_before(date(year, month, calendar.monthrange(year, month)[1]))


def purchase_window(period_start: date, period_end: date) -> tuple[date, date]:
    """The days a period's purchase can fall on, both inclusive: on or before its end, at
    most 10 days before it, and never before its start. A weekend or a holiday puts the
    purchase a few days before a stored calendar end; a mistyped start never widens it."""
    return max(period_start, period_end - timedelta(days=PURCHASE_WINDOW_DAYS)), period_end


@dataclass(frozen=True)
class OfferingInfo:
    """One espp_offerings row, as the router hands it over. Input order does not matter:
    coverage takes the GREATEST offering_start on or before a PURCHASE date, and
    offering_start is UNIQUE, so no tie can exist."""

    offering_start: date
    subscription_price: Decimal


def covering_offering(
    offerings: Sequence[OfferingInfo], purchase_date: date
) -> OfferingInfo | None:
    """The offering a purchase belongs to: the latest offering_start on or before the
    purchase date (spec §3). Its offering_start is the grant date — the offering's first
    trading day, which can fall days after the 1st a period starts on, so coverage keys on
    the purchase, never on the period's calendar start. A reset offering that starts right
    after a February purchase covers the August purchase and not the February one."""
    return max(
        (o for o in offerings if o.offering_start <= purchase_date),
        key=lambda o: o.offering_start,
        default=None,
    )


@dataclass(frozen=True)
class RecordedLot:
    """One espp_lots row as the planner reads it: a purchase that happened (spec §6)."""

    purchase_date: date
    shares: Decimal
    subscription_price: Decimal
    purchase_fmv: Decimal
    purchase_price: Decimal


@dataclass(frozen=True)
class RowPlan:
    """One modeler row for the target year — a stored period verbatim, a recorded purchase,
    or a derived row filling an empty half-year slot (stored=False, period_id=None; it
    materializes only when the user saves it). subscription_price is None ONLY when nothing
    could price the row (no covering offering, no quote, no override) — the router turns
    that into the 422; run_modeler refuses it as a programming error."""

    # Constructor invariant, relied on by every consumer: stored == (period_id is not None).
    period_id: int | None
    stored: bool
    label: str
    period_start: date
    period_end: date
    semi_annual_base: Decimal
    additional_payments: Decimal
    contribution_pct: Decimal
    subscription_price: Decimal | None
    offering_start: date | None  # None = quote fallback or an override priced it
    # --- 2026-12-06 spec §5, §6. The defaults keep every older constructor (the calendar's,
    # the pace walk's, the tests') building exactly the row it always built.
    # "override" | "offering" | "latest_price" | "assumed_reset"; None = not planned here.
    subscription_source: str | None = None
    # This row's own FMV and where it came from: "lot" | "close" | "override" | "quote".
    # None until price_row_fmvs runs; run_modeler then falls back to its argument.
    purchase_fmv: Decimal | None = None
    fmv_source: str | None = None
    # A derived row: seeded from the latest stored period, not a fact.
    illustrative: bool = False
    # The purchase this row IS: a lot recorded in its purchase window (plan_year_rows'
    # `buys`: inside its dates, at most 10 days before its end), so a stored period's end may
    # be its calendar end, after the purchase.
    recorded: RecordedLot | None = None

    @property
    def contribution_known(self) -> bool:
        """Contributions live on stored periods. A recorded purchase with no stored period
        behind it knows its shares and prices, but not the cash that bought them."""
        return self.recorded is None or self.stored


def _resolve_subscription(
    offerings: list[OfferingInfo],
    purchase_date: date,
    latest_quote: Decimal | None,
    override: Decimal | None,
) -> tuple[Decimal | None, date | None]:
    """The covering offering's price (coverage keys on the purchase date, spec §3).
    Override beats everything and carries no offering provenance; a gap falls back to the
    quote; no quote leaves it unpriced."""
    if override is not None:
        return override, None
    covering = covering_offering(offerings, purchase_date)
    if covering is not None:
        return covering.subscription_price, covering.offering_start
    return latest_quote, None


def plan_year_rows(
    year: int,
    stored_rows: list[StoredPeriod],
    offerings: list[OfferingInfo],
    latest_quote: Decimal | None,
    subscription_override: Decimal | None,
    *,
    lots: Sequence[RecordedLot] = (),
    today: date | None = None,
) -> tuple[list[RowPlan], list[str]]:
    """The modeled year's rows: stored wins, recorded purchases are facts, derive to fill
    (spec 2026-08-23 §3.3, 2026-12-06 §6).

    `stored_rows` is EVERY stored period in chain order (period_end, id) — the whole list,
    not just the year's, because derived rows seed base/additional/pct from the latest
    stored period overall. Slots: H1 = period_end month 1–6 (the Feb purchase), H2 = 7–12
    (Aug). A half with more than one stored row is anomalous data and passes through
    verbatim with no derived filling — a GET never rejects what is stored.

    `lots` are the recorded purchases (any year; only `year`'s are read). A stored period
    of the year whose PURCHASE WINDOW holds a lot's purchase date — inside its dates and at
    most 10 days before its end — becomes a RECORDED row: the lot's shares, prices and
    subscription, the period's contributions and its own stored dates. A window, not
    equality: a period stored with its calendar end (Aug 31) still takes the purchase made
    on the last trading day (Aug 29). And not the period's whole span: a mistyped start
    never lets a period take the other half's purchase. A period buys once — in chain
    order, each takes the latest lot in its window bought after the lot the period before
    it took, so the chain never runs backwards — and a lot is used once. A half with no
    stored period takes one recorded row per lot bought in it that no stored period took. A
    half with neither is derived (illustrative) — unless the year has lots and the half's
    purchase is already behind `today`: nothing was bought then, so there is nothing to
    model. Callers that pass no lots (the calendar, the pace
    walk) get exactly the two rows they always got. A lot without a positive subscription
    price (the 25k limit divides by it; only a direct write or an imported 0 can store one)
    is left out with a warning, never a 500.
    """
    warnings: list[str] = []
    of_year = sorted(
        (lot for lot in lots if lot.purchase_date.year == year),
        key=lambda lot: lot.purchase_date,
    )
    year_lots = [lot for lot in of_year if lot.subscription_price > 0]
    year_rows = [row for row in stored_rows if row.period_end.year == year]

    def buys(row: StoredPeriod, lot: RecordedLot) -> bool:
        opens, ends = purchase_window(row.period_start, row.period_end)
        return opens <= lot.purchase_date <= ends

    # Which lot each stored period of the year bought, by period id. The latest lot in the
    # window is the one nearest the period's end — the purchase an exact end date would name.
    # Each claim is later than the one before it: overlapping windows (a mistyped start) must
    # never chain Feb 28's lot ahead of Feb 27's. A lot left behind says so (`unchained`).
    claims: dict[int, RecordedLot] = {}
    taken: set[date] = set()
    last_claimed: date | None = None
    for row in year_rows:
        candidates = [
            lot
            for lot in year_lots
            if (last_claimed is None or lot.purchase_date > last_claimed) and buys(row, lot)
        ]
        if candidates:
            claims[row.id] = candidates[-1]
            last_claimed = candidates[-1].purchase_date
            taken.add(last_claimed)

    def resolve(label: str, purchase_date: date) -> tuple[Decimal | None, date | None, str]:
        sub, off_start = _resolve_subscription(
            offerings, purchase_date, latest_quote, subscription_override
        )
        if subscription_override is not None:
            return sub, off_start, "override"
        if off_start is not None:
            return sub, off_start, "offering"
        if sub is not None:
            warnings.append(
                f"no offering covers {label}; subscription defaulted to the latest quote"
            )
        return sub, off_start, "latest_price"

    def recorded_row(
        lot: RecordedLot,
        *,
        period_id: int | None,
        label: str,
        period_start: date,
        period_end: date,
        base: Decimal,
        additional: Decimal,
        pct: Decimal,
    ) -> RowPlan:
        # A purchase that happened keeps its own subscription price: the override is a
        # what-if, and the past has none. The covering offering is provenance only.
        covering = covering_offering(offerings, lot.purchase_date)
        return RowPlan(
            period_id=period_id,
            stored=period_id is not None,
            label=label,
            period_start=period_start,
            period_end=period_end,
            semi_annual_base=base,
            additional_payments=additional,
            contribution_pct=pct,
            subscription_price=lot.subscription_price,
            offering_start=None if covering is None else covering.offering_start,
            subscription_source="offering",
            purchase_fmv=lot.purchase_fmv,
            fmv_source="lot",
            recorded=lot,
        )

    def planned(row: StoredPeriod) -> RowPlan:
        lot = claims.get(row.id)
        if lot is not None:
            # The stored period's own dates, not the purchase day: the modeler's Save sends
            # a row's dates back, and must never move a period stored with its calendar end.
            return recorded_row(
                lot,
                period_id=row.id,
                label=row.label,
                period_start=row.period_start,
                period_end=row.period_end,
                base=row.semi_annual_base,
                additional=row.additional_payments,
                pct=row.contribution_pct,
            )
        sub, off_start, source = resolve(row.label, row.period_end)
        return RowPlan(
            period_id=row.id,
            stored=True,
            label=row.label,
            period_start=row.period_start,
            period_end=row.period_end,
            semi_annual_base=row.semi_annual_base,
            additional_payments=row.additional_payments,
            contribution_pct=row.contribution_pct,
            subscription_price=sub,
            offering_start=off_start,
            subscription_source=source,
        )

    def unchained(rows: list[RowPlan]) -> list[RowPlan]:
        # A lot no row took is in no stored period's purchase window, or in one whose period
        # bought a later lot: the chain cannot use it, and silently modeling past it would
        # be a wrong number.
        used = {row.recorded.purchase_date for row in rows if row.recorded is not None}
        for lot in of_year:
            if lot.purchase_date in used:
                continue
            if lot.subscription_price <= 0:
                warnings.append(
                    f"the lot purchased {long_day(lot.purchase_date)} has no positive "
                    "subscription price, so the chain leaves it out — correct the lot's "
                    "subscription price"
                )
                continue
            holder = next((row for row in year_rows if buys(row, lot)), None)
            if holder is None:
                warnings.append(
                    f"the lot purchased {long_day(lot.purchase_date)} is on no period's "
                    "purchase date, so the chain leaves it out — set its period's end to "
                    "the purchase date"
                )
            else:
                warnings.append(
                    f"the lot purchased {long_day(lot.purchase_date)} is a second purchase "
                    f"for {holder.label}, so the chain leaves it out — a period buys once"
                )
        return rows

    h1 = [row for row in year_rows if row.period_end.month <= 6]
    h2 = [row for row in year_rows if row.period_end.month > 6]
    if len(h1) > 1 or len(h2) > 1:
        return unchained([planned(row) for row in year_rows]), warnings

    seed = stored_rows[-1] if stored_rows else None

    def derived(label: str, start: date, end: date) -> RowPlan:
        sub, off_start, source = resolve(label, end)
        return RowPlan(
            period_id=None,
            stored=False,
            label=label,
            period_start=start,
            period_end=end,
            semi_annual_base=seed.semi_annual_base if seed else ZERO,
            additional_payments=seed.additional_payments if seed else ZERO,
            contribution_pct=seed.contribution_pct if seed else ZERO,
            subscription_price=sub,
            offering_start=off_start,
            subscription_source=source,
            illustrative=True,
        )

    def half(stored_half: list[StoredPeriod], label: str, start: date, end: date) -> list[RowPlan]:
        if stored_half:
            return [planned(stored_half[0])]
        h1_half = end.month <= 6
        # A lot a stored period took is that period's purchase, never a second row here
        # (a period ending early in July can take a late-June lot across the month split).
        bought = [
            lot
            for lot in year_lots
            if (lot.purchase_date.month <= 6) == h1_half and lot.purchase_date not in taken
        ]
        if bought:
            # More than one lot in a half is unusual data; each keeps its own row, told
            # apart by its purchase day.
            return [
                recorded_row(
                    lot,
                    period_id=None,
                    label=label if len(bought) == 1 else f"{label} · {long_day(lot.purchase_date)}",
                    period_start=start,
                    period_end=lot.purchase_date,
                    base=MONEY_ZERO,
                    additional=MONEY_ZERO,
                    pct=PCT9_ZERO,
                )
                for lot in bought
            ]
        if of_year and today is not None and end < today:
            # Nothing to model — but say so: a purchase that happened and was never recorded
            # would otherwise vanish from the chain without a word. A lot of this half that
            # the chain left out (no positive subscription price, or claimed across the
            # month split) is recorded, and `unchained` or its row says what became of it.
            if not any((lot.purchase_date.month <= 6) == h1_half for lot in of_year):
                warnings.append(f"No lot is recorded for the {long_day(end)} purchase.")
            return []
        return [derived(label, start, end)]

    # The labels are the derived rows' identity in espp_periods (String(60)); the en dash
    # is the app's range separator.
    rows = [
        *half(h1, f"Sep {year - 1}–Feb {year}", date(year - 1, 9, 1), last_weekday_of(year, 2)),
        *half(h2, f"Mar–Aug {year}", date(year, 3, 1), last_weekday_of(year, 8)),
    ]
    if seed is None and any(row.illustrative for row in rows):
        # First, ahead of the rows' own warnings — the order the page has always shown.
        warnings.insert(
            0,
            "no stored purchase periods yet — derived rows are seeded at 0; "
            "edit and save them below",
        )
    return unchained(rows), warnings


@dataclass(frozen=True)
class PeriodResult:
    period: RowPlan
    eligible_earnings: Decimal
    # None only on a recorded purchase with no stored period (contribution_known False).
    contribution: Decimal | None
    available: Decimal | None
    purchase_price: Decimal
    shares_before_limit: int
    unused_25k: Decimal  # the limit remaining at the START of this period
    max_shares_25k: int
    over_limit: bool
    # A whole count — a recorded lot's stored shares are whole too, unless hand-typed.
    shares: int | Decimal
    cost: Decimal | None
    carry_forward_out: Decimal | None
    refund: Decimal | None
    value_25k: Decimal
    purchase_fmv: Decimal  # the FMV this row was priced at (its own, else the argument)


@dataclass(frozen=True)
class ModelerTotals:
    total_25k_value: Decimal
    out_of_pocket_cost: Decimal
    fmv_of_shares: Decimal
    remaining_25k: Decimal
    # 2026-09-07 spec §3.3 — the chain meter's labels and tiles, exposed so no client sums.
    total_shares: int | Decimal
    total_contribution: Decimal
    total_refund: Decimal
    # 2026-12-06 spec §6: the cash sums cover the rows whose contributions are known; this
    # says whether that was every row.
    contributions_complete: bool


@dataclass(frozen=True)
class ModelerResult:
    purchase_fmv: Decimal | None
    carry_forward: Decimal
    periods: list[PeriodResult]
    totals: ModelerTotals
    warnings: list[str] = field(default_factory=list)


def _whole(shares: Decimal) -> int | Decimal:
    """A stored share count as the chain counts shares: an int when whole (the wire then
    reads "441", not "441.0000"), else the exact Decimal a hand-typed fraction holds."""
    return int(shares) if shares == shares.to_integral_value() else shares.normalize()


def run_modeler(
    rows: list[RowPlan],
    purchase_fmv: Decimal | None,
    carry_forward: Decimal,
    discount: Decimal,
) -> ModelerResult:
    """The sheet's chained per-period model over ONE calendar year.

    The subscription price is PER ROW — offerings resolve it per purchase (2026-08-23
    spec §4), so a mid-cycle reset year chains two different prices. So is the FMV
    (2026-12-06 spec §6): a row priced by price_row_fmvs carries its own, and
    `purchase_fmv` is only the fallback for a row that carries none. `rows` must already
    be the target year's, in chain order; every row must be priced (the router 422s
    unpriced rows before calling). `discount` is the plan's fraction — 0.15 = 15 % off —
    and is the caller's to supply.

    The two branches are the whole model. Under the limit, the leftover cash CARRIES into
    the next period; at or over it, the purchase is capped and the leftover is REFUNDED
    instead (nothing carries). The cap is the smaller of `max_shares_25k` and the plan's
    120,000 shares per purchase date (rule D). The trigger is `>=`, not `>`, so a purchase
    that exactly exhausts the limit refunds its change.

    A RECORDED row is a fact, not a model: it takes the lot's shares and price, and its
    25k value is lot shares x lot subscription price, so the rows after it continue from
    what was bought. Its cash fields come from its stored period; without one they are
    None (contribution_known False) and nothing carries out of it. A recorded purchase
    worth more than the limit left warns, and the rows after it buy 0 shares and refund
    what was put in.
    """
    unused = ANNUAL_LIMIT
    carry = carry_forward
    results: list[PeriodResult] = []
    warnings: list[str] = []
    for row in rows:
        if row.subscription_price is None:
            raise ValueError(f"unpriced row {row.label!r} reached run_modeler")
        fmv = row.purchase_fmv if row.purchase_fmv is not None else purchase_fmv
        if fmv is None:
            raise ValueError(f"row {row.label!r} reached run_modeler without an FMV")
        eligible = row.semi_annual_base + row.additional_payments
        # The 25k limit is valued at the SUBSCRIPTION price, never at the discounted
        # purchase price — that is what makes max_shares_25k bite before the cash does.
        # Never below 0: a recorded purchase over the limit leaves `unused` negative, and
        # the rows after it then buy nothing rather than a negative count.
        max_shares = max(0, floor_int(unused / row.subscription_price))
        cap = min(max_shares, MAX_SHARES_PER_PURCHASE)
        if row.recorded is not None:
            lot = row.recorded
            purchase_price = lot.purchase_price
            shares: int | Decimal = _whole(lot.shares)
            value_25k = half_up2(lot.shares * lot.subscription_price)
            if unused >= 0 and value_25k > unused:
                # Said once, on the purchase that crosses the limit: the rows after it are
                # over because of it. A fact still counts in full (unused_25k and
                # remaining_25k go negative), so the typo shows where it is.
                warnings.append(
                    f"{row.label}: the recorded purchase counts {price_text(value_25k)} toward "
                    f"the {price_text(ANNUAL_LIMIT)} limit, more than the {price_text(unused)} "
                    "left — check the lot's shares and subscription price"
                )
            if row.contribution_known:
                contribution = half_up2(eligible * row.contribution_pct)
                available = contribution + carry
                shares_before_limit = (
                    floor_int(available / purchase_price) if purchase_price > 0 else int(shares)
                )
                over_limit = shares_before_limit >= cap
                # The lots table's own cost (lot_metrics' cost_basis), so the two never drift.
                cost = half_up2(lot.shares * purchase_price)
                left = available - cost
                if left < 0:
                    warnings.append(
                        f"{row.label}: the recorded purchase cost {price_text(cost)}, more "
                        f"than the {price_text(available)} its stored period put in — check "
                        "the period's pay and rate"
                    )
                    left = ZERO
                carry_next = ZERO if over_limit else left
                carry_out = half_up2(carry_next)
                refund = half_up2(left if over_limit else ZERO)
            else:
                contribution = available = cost = carry_out = refund = None
                shares_before_limit = int(shares)
                over_limit = lot.shares >= cap
                carry_next = ZERO
        else:
            # (1 - discount) x min(sub, fmv), rounded UP to a cent (rule C) — per period,
            # per its offering, at the plan's own rate (spec §1.5).
            purchase_price = ceil2((ONE - discount) * min(row.subscription_price, fmv))
            contribution = half_up2(eligible * row.contribution_pct)
            available = contribution + carry
            shares_before_limit = floor_int(available / purchase_price)
            over_limit = shares_before_limit >= cap
            shares = min(shares_before_limit, cap)
            cost = ceil2(Decimal(shares) * purchase_price)
            value_25k = half_up2(Decimal(shares) * row.subscription_price)
            # ONE expression for "what rolls into the next period": the reported
            # carry_forward_out and the chained `carry` must never be able to drift apart.
            carry_next = ZERO if over_limit else available - cost
            carry_out = half_up2(carry_next)
            refund = half_up2(available - cost if over_limit else ZERO)
        results.append(
            PeriodResult(
                period=row,
                eligible_earnings=eligible,
                contribution=contribution,
                available=available,
                purchase_price=purchase_price,
                shares_before_limit=shares_before_limit,
                unused_25k=unused,
                max_shares_25k=max_shares,
                over_limit=over_limit,
                shares=shares,
                cost=cost,
                carry_forward_out=carry_out,
                refund=refund,
                value_25k=value_25k,
                purchase_fmv=fmv,
            )
        )
        unused = unused - value_25k
        carry = carry_next

    total_value = half_up2(sum((row.value_25k for row in results), ZERO))
    return ModelerResult(
        purchase_fmv=purchase_fmv,
        carry_forward=carry_forward,
        periods=results,
        totals=ModelerTotals(
            total_25k_value=total_value,
            out_of_pocket_cost=half_up2(
                sum((row.cost for row in results if row.cost is not None), ZERO)
            ),
            # Each row's shares at ITS purchase FMV (spec §6) — r31's every-share-at-one-FMV
            # quirk retired with the single knob.
            fmv_of_shares=half_up2(
                sum((Decimal(row.shares) * row.purchase_fmv for row in results), ZERO)
            ),
            remaining_25k=half_up2(ANNUAL_LIMIT - total_value),
            total_shares=sum((row.shares for row in results), 0),
            total_contribution=half_up2(
                sum((row.contribution for row in results if row.contribution is not None), ZERO)
            ),
            total_refund=half_up2(
                sum((row.refund for row in results if row.refund is not None), ZERO)
            ),
            contributions_complete=all(row.period.contribution_known for row in results),
        ),
        warnings=warnings,
    )


def price_row_fmvs(
    rows: list[RowPlan],
    closes: EmployerCloses,
    fallback: Decimal | None,
    fallback_source: str,
) -> tuple[list[RowPlan], list[str]]:
    """Each row's own purchase FMV (rule B, spec §6): a recorded lot's FMV (already on the
    row); else, once the history reaches the purchase (the last weekday on or before the
    row's end), the last stored close in its purchase window — so a period stored with its
    calendar end, Sun Aug 31, prices at Fri Aug 29's close; else `fallback` — the typed FMV
    (`fallback_source` "override") or the latest quote ("quote"). The knob therefore moves
    only purchases that have not happened. A purchase the history has reached but holds no
    close for in its window (a gap) falls back too, and says so. A window whose last close
    is not the purchase day's (a gap at the purchase itself) still prices at that close —
    nearer the purchase than today's quote — and names the day it took."""
    priced: list[RowPlan] = []
    warnings: list[str] = []
    for row in rows:
        if row.recorded is not None:
            priced.append(row)
            continue
        opens, ends = purchase_window(row.period_start, row.period_end)
        purchase_day = last_weekday_on_or_before(row.period_end)
        reached = closes.newest_day is not None and purchase_day <= closes.newest_day
        found = closes.last_close_in(opens, ends) if reached else None
        if found is not None:
            day, close = found
            if day != purchase_day:
                warnings.append(
                    f"no stored close on {long_day(purchase_day)} for {row.label}; its FMV is "
                    f"the {long_day(day)} close"
                )
            priced.append(replace(row, purchase_fmv=close, fmv_source="close"))
            continue
        if reached:
            what = "typed FMV" if fallback_source == "override" else "latest quote"
            warnings.append(
                f"no stored close from {long_day(opens)} to {long_day(ends)} for {row.label}; "
                f"its FMV is the {what}"
            )
        priced.append(
            replace(
                row,
                purchase_fmv=fallback,
                fmv_source=None if fallback is None else fallback_source,
            )
        )
    return priced, warnings


def assume_resets(rows: list[RowPlan], today: date) -> list[RowPlan]:
    """The modeler's "assume a reset" toggle (spec §5) — never on unless asked, because the
    plan documents only link to the reset rule. In chain order: a purchase that has not
    happened, priced at the knob or the quote, whose FMV is below its subscription price
    moves the year's LATER purchases from the same offering into a hypothetical one —
    subscription price = that FMV, grant date = the first trading day of the next month
    (estimated: no close exists for it yet). Recorded purchases, typed subscription
    prices and a later offering the user already stored all keep their own price."""
    planned = list(rows)
    for index, row in enumerate(planned):
        if (
            row.recorded is not None
            or row.period_end < today
            or row.fmv_source not in ("override", "quote")
            or row.subscription_source == "override"
            or row.subscription_price is None
            or row.purchase_fmv is None
            or row.purchase_fmv >= row.subscription_price
        ):
            continue
        month = first_of_next_month(row.period_end)
        grant = first_trading_day_estimate(month.year, month.month)
        for later_index in range(index + 1, len(planned)):
            later = planned[later_index]
            if (
                later.recorded is None
                and later.subscription_source != "override"
                and later.offering_start == row.offering_start
            ):
                planned[later_index] = replace(
                    later,
                    subscription_price=row.purchase_fmv,
                    offering_start=grant,
                    subscription_source="assumed_reset",
                )
    return planned


def carry_into_year(
    year: int,
    stored_rows: list[StoredPeriod],
    offerings: list[OfferingInfo],
    lots: Sequence[RecordedLot],
    closes: EmployerCloses,
    latest_quote: Decimal | None,
    discount: Decimal,
    today: date,
) -> Decimal:
    """The carry into `year` (spec §6): the previous year's last carry_forward_out when it
    is known, else 0. Earlier years replay on stored facts alone — offerings or the quote
    for subscription prices; lots, closes or the quote for FMVs; no knobs, no assumed reset
    — because the carry is history the modeled year continues from, not a what-if. Not
    known: a derived (illustrative) last row, a recorded purchase with no stored period
    behind it, a year nothing can price, a year whose chain stops before its August
    purchase (February's leftover is what that purchase spent, not what carried on)."""
    data_years = {row.period_end.year for row in stored_rows} | {
        lot.purchase_date.year for lot in lots
    }
    carry = MONEY_ZERO
    for prior in range(min(data_years, default=year), year):
        rows, _ = plan_year_rows(
            prior, stored_rows, offerings, latest_quote, None, lots=lots, today=today
        )
        rows, _ = price_row_fmvs(rows, closes, latest_quote, "quote")
        if not rows or any(
            row.subscription_price is None or row.purchase_fmv is None for row in rows
        ):
            carry = MONEY_ZERO
            continue
        last = run_modeler(rows, purchase_fmv=None, carry_forward=carry, discount=discount)
        final = last.periods[-1]
        known = (
            final.period.period_end.month > 6  # the year's last row is its August purchase
            and not final.period.illustrative
            and final.carry_forward_out is not None
        )
        carry = final.carry_forward_out if known else MONEY_ZERO
    return carry


def lot_metrics(lot, current_price: Decimal | None, today: date) -> dict:
    """The `espp_lots` computed columns for one stored row.

    A lot is "sold" as soon as it carries a sold_date; the realized price then replaces
    the live quote for market_value/gain (and the countdown stops, because there is
    nothing left to hold). `current_price` is None whenever the espp_ticker soft link
    dangles at any hop — the market fields degrade to null and the date-only fields keep
    working, so the page still renders.

    Defensive on stored data (a GET must never 500), and each half-filled shape degrades
    DIFFERENTLY — the API rejects all three, so this is only about what is already stored:
      - sold_date set, sold_price null: still "sold", but unpriced — market_value,
        gain_amount and gain_pct go null and the countdown stays stopped.
      - sold_price set, sold_date null: read as UNSOLD (sold_date is the only flag), so
        the stored sale price is IGNORED and the row is priced off the live quote.
      - purchase_price == 0: only gain_pct goes null (its divisor); cost_basis,
        market_value and gain_amount all still compute.

    The five anatomy keys (fmv_value, bargain_element, lookback_component,
    discount_component, appreciation) are the lot's value on purchase day and its split —
    only `appreciation` needs a price, so only it can be None.
    """
    is_sold = lot.sold_date is not None
    price = lot.sold_price if is_sold else current_price
    cost_basis = half_up2(lot.shares * lot.purchase_price)

    market_value = gain_amount = gain_pct = None
    if price is not None:
        market_value = half_up2(lot.shares * price)
        # Difference of two already-quantized 2dp values, so this needs no rounding —
        # `+ ZERO` only guarantees no signed zero ever reaches the wire.
        gain_amount = (market_value - cost_basis) + ZERO
        if lot.purchase_price != 0:
            # The sheet's r16 shape: a PRICE ratio, not market_value/cost_basis.
            gain_pct = _pct6((price - lot.purchase_price) / lot.purchase_price)

    # The anatomy (2026-09-07 spec §3.1). The bargain element is the lot's value on purchase
    # day less what it cost — the plan discount PLUS the lookback (FMV above the subscription
    # price). It is split from the two stored prices, never from the discount setting: an
    # over-typed purchase_price then shows up honestly as a NEGATIVE discount component
    # rather than as a lie about the lookback.
    fmv_value = half_up2(lot.shares * lot.purchase_fmv)
    bargain_element = (fmv_value - cost_basis) + ZERO
    lookback_component = half_up2(lot.shares * max(lot.purchase_fmv - lot.subscription_price, ZERO))
    discount_component = (bargain_element - lookback_component) + ZERO
    # Realized for a sold lot (market_value is at the sale price), None while unpriced.
    appreciation = None if market_value is None else (market_value - fmv_value) + ZERO

    # A disposition is judged on the SALE date; an unsold lot is judged on today.
    reference_date = lot.sold_date if is_sold else today
    return {
        "cost_basis": cost_basis,
        "market_value": market_value,
        "gain_amount": gain_amount,
        "gain_pct": gain_pct,
        "fmv_value": fmv_value,
        "bargain_element": bargain_element,
        "lookback_component": lookback_component,
        "discount_component": discount_component,
        "appreciation": appreciation,
        "qualified": reference_date >= lot.qualifying_date,
        "days_until_qualified": (None if is_sold else max(0, (lot.qualifying_date - today).days)),
        "is_sold": is_sold,
    }


# --- plan-policy checks (2026-12-06 spec §2–§5, §7): warnings, never refusals on read ---


def qualifying_bounds(
    purchase_date: date, covering: OfferingInfo | None, closes: EmployerCloses
) -> tuple[date | None, date] | None:
    """(derived, earliest) for a stored purchase. `derived` is the first qualifying day from
    the covering offering's grant date (rules A, H), or None without an offering. `earliest`
    is the purchase leg alone, which needs no offering.

    Returns None when the rule's anniversaries do not exist: a purchase within a year and a
    day of date.max, which only a hand edit or an imported typo can store (writes stop at
    money.DATE_MAX). The check is then skipped, rather than 500 a read or crash an import."""
    try:
        earliest = earliest_qualifying_day(purchase_date)
        if covering is None:
            return None, earliest
        grant = grant_date(covering.offering_start, closes)
        return first_qualifying_day(purchase_date, grant), earliest
    except (ValueError, OverflowError):  # a year past date.max's, or the day after it
        return None


@dataclass(frozen=True)
class LotCheck:
    derived_qualifying_date: date | None
    suggested_fmv: Decimal | None
    warnings: list[str]


def lot_checks(
    lot, offerings: Sequence[OfferingInfo], closes: EmployerCloses, discount: Decimal
) -> LotCheck:
    """A stored lot against the rules (spec §2, §4). The stored row is the user's record (Form
    3922 is the authority), so each finding is a warning beside it, never a refusal:
      - the first qualifying day from the covering offering's grant date (rules A, H) — a
        stored date earlier than it would report a disqualifying sale as qualifying; with no
        covering offering, the purchase leg alone (more than 1 year after the purchase);
      - the purchase-date close (rule B) — when the stored FMV is off by more than half a
        cent, the close is offered as `suggested_fmv`;
      - the plan price ceil2((1 - discount) x min(sub, fmv)) (rule C) — quiet within a cent,
        so a pre-split lot's split-adjusted price never trips it."""
    bounds = qualifying_bounds(
        lot.purchase_date, covering_offering(offerings, lot.purchase_date), closes
    )
    derived = None if bounds is None else bounds[0]
    warnings: list[str] = []
    if derived is not None and lot.qualifying_date < derived:
        warnings.append(
            f"Qualifies on {long_day(derived)}, not {long_day(lot.qualifying_date)} — "
            "the rule is more than 1 and 2 years"
        )
    if bounds is not None and derived is None and lot.qualifying_date < bounds[1]:
        # Nothing to derive the grant leg from, but the purchase leg needs no offering.
        warnings.append(
            f"Qualifies no earlier than {long_day(bounds[1])}, not "
            f"{long_day(lot.qualifying_date)} — the rule is more than 1 year after the purchase"
        )
    suggested_fmv = None
    close = closes.close_on(lot.purchase_date)
    if close is not None and abs(lot.purchase_fmv - close) > HALF_CENT:
        suggested_fmv = price5(close)
        warnings.append(f"Purchase FMV is the close on the purchase date: {price_text(close)}")
    plan_price = ceil2((ONE - discount) * min(lot.subscription_price, lot.purchase_fmv))
    if abs(lot.purchase_price - plan_price) >= MONEY_QUANTUM:
        warnings.append(f"Purchase price at the plan discount is {price_text(plan_price)}")
    return LotCheck(derived, suggested_fmv, warnings)


@dataclass(frozen=True)
class OfferingCheck:
    suggested_start: date | None
    suggested_price: Decimal | None
    warnings: list[str]


def offering_checks(
    offering_start: date, subscription_price: Decimal, closes: EmployerCloses
) -> OfferingCheck:
    """Rule A (spec §3): the grant date is the offering's first trading day (grant_date — the
    exchange's calendar, so a start on a weekend or a holiday moves even with no history),
    and the subscription price is that day's close: checked against the stored close, and
    quiet when the history holds none for the grant day."""
    grant_day = grant_date(offering_start, closes)
    close = closes.close_on(grant_day)
    warnings: list[str] = []
    suggested_start = None
    if grant_day != offering_start:
        suggested_start = grant_day
        warnings.append(
            f"{long_day(offering_start)} was not a trading day — the offering's grant date "
            f"is its first trading day, {long_day(grant_day)}"
        )
    suggested_price = None
    if close is not None and abs(subscription_price - close) > HALF_CENT:
        suggested_price = price5(close)
        warnings.append(
            "Subscription price is the close on the grant date: "
            f"{price_text(close)} on {long_day(grant_day)}"
        )
    return OfferingCheck(suggested_start, suggested_price, warnings)


@dataclass(frozen=True)
class BelowSubscription:
    purchase_date: date
    subscription_price: Decimal
    quote: Decimal
    gap_pct: Decimal  # (subscription - quote) / subscription, 6 dp


@dataclass(frozen=True)
class ResetSuggestion:
    after_purchase: date
    offering_start: date
    subscription_price: Decimal | None


@dataclass(frozen=True)
class ResetWatch:
    below_subscription: BelowSubscription | None
    suggested_offerings: list[ResetSuggestion]


def purchase_dates(
    lot_dates: Iterable[date], period_ends: Iterable[date], today: date
) -> set[date]:
    """Every purchase the reset watch looks at: the recorded lots, the stored periods'
    purchase dates and the plan calendar's Feb/Aug purchases for this year and next. A
    period stored with a weekend end (its calendar end, Sun Aug 31) bought on the Friday
    before it, so on Sat Aug 30 that purchase is behind, never "the Aug 31 purchase"."""
    calendar_days = {
        last_weekday_of(year, month) for year in (today.year, today.year + 1) for month in (2, 8)
    }
    period_days = {last_weekday_on_or_before(day) for day in period_ends}
    return set(lot_dates) | period_days | calendar_days


def reset_watch(
    offerings: Sequence[OfferingInfo],
    purchases: Iterable[date],
    closes: EmployerCloses,
    quote: Decimal | None,
    today: date,
) -> ResetWatch:
    """Rule K (spec §5): the plan documents only LINK to the price-reset rule, so this
    watches and suggests — it never assumes a reset.
      - below_subscription: the next purchase (on or after `today`) and its covering
        subscription price, when the latest quote is below that price.
      - suggested_offerings: each past purchase whose stored close was below its covering
        subscription price, unless an offering already starts within 45 days after it. The
        suggestion is the first trading day on or after the 1st of the next month
        (grant_date: the exchange's calendar, so a gap in the history never names a later
        day) at that day's stored close (else None)."""
    days = sorted(set(purchases))
    below = None
    upcoming = [day for day in days if day >= today]
    if upcoming and quote is not None and quote > 0:
        covering = covering_offering(offerings, upcoming[0])
        if covering is not None and quote < covering.subscription_price:
            below = BelowSubscription(
                purchase_date=upcoming[0],
                subscription_price=covering.subscription_price,
                quote=quote,
                gap_pct=_pct6((covering.subscription_price - quote) / covering.subscription_price),
            )
    suggestions: list[ResetSuggestion] = []
    for day in days:
        if day >= today:
            continue
        covering = covering_offering(offerings, day)
        close = closes.close_on(day)
        if covering is None or close is None or close >= covering.subscription_price:
            continue
        window_end = day + timedelta(days=RESET_WINDOW_DAYS)
        if any(day < o.offering_start <= window_end for o in offerings):
            continue
        start = grant_date(first_of_next_month(day), closes)
        close_then = closes.close_on(start)
        suggestions.append(
            ResetSuggestion(
                after_purchase=day,
                offering_start=start,
                subscription_price=None if close_then is None else price5(close_then),
            )
        )
    return ResetWatch(below, suggestions)


def reset_watch_warning(below: BelowSubscription, ticker: str | None) -> str:
    """The modeler's line for below_subscription — the page banner's text without its
    pointer to the plan's price-reset page (spec §5)."""
    return (
        f"{ticker or 'The stock'} {price_text(below.quote)} is below your "
        f"{price_text(below.subscription_price)} subscription price. If the "
        f"{long_day(below.purchase_date)} purchase closes below it, the plan's reset rule may "
        "move you to the next offering"
    )


def period_rate_check(
    period_start: date,
    period_end: date,
    contribution_pct: Decimal,
    timeline: Sequence[tuple[date, Decimal]],
    today: date,
) -> tuple[Decimal | None, str | None]:
    """Spec §7: a period that has not purchased yet (period_end >= today) beside the ESPP
    participant's paycheck rate in force on the period's start. `timeline` is that
    person's (effective_date, espp_pct) pairs, any order. A profile that starts after the
    period does has funded none of it, so there is no fallback to the earliest one
    (pace_walk.in_force has one; this deliberately does not)."""
    if period_end < today:
        return None, None
    in_force = [pair for pair in timeline if pair[0] <= period_start]
    if not in_force:
        return None, None
    profile_pct = max(in_force, key=lambda pair: pair[0])[1]
    if profile_pct == contribution_pct:
        return profile_pct, None
    return profile_pct, (
        f"This period is stored at {pct_text(contribution_pct)} but your paycheck deducts "
        f"{pct_text(profile_pct)}"
    )
