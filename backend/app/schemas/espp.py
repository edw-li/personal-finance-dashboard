"""Wire shapes for the ESPP module (spec §5).

Money, prices and percentages cross the wire as pydantic Decimals — JSON strings, so the
frontend never sees a float. The router owns every quantum: shares 4dp, espp prices 5dp,
period money 2dp, contribution_pct 9dp, modeler money 2dp, gain_pct 6dp.

Share COUNTS in the modeler are Decimals too, so they serialize as `"78"` rather than
`78`: the plan pins those wire values as strings, and it keeps every numeric field in
this module one type on the frontend. They are always whole numbers (the sheet's INT()).
"""

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer

# A zero at Numeric(10,9) scale comes back from the driver as Decimal("0E-9"), and
# pydantic's JSON encoder renders `str(...)` verbatim — so a 0% period would hit the wire
# as `"0E-9"`, which no JS decimal parser reads as a number. `format(v, "f")` forces plain
# notation, and `when_used="json"` keeps python-mode dumps on the real Decimal.
Pct9 = Annotated[
    Decimal, PlainSerializer(lambda v: format(v, "f"), return_type=str, when_used="json")
]


class LotIn(BaseModel):
    purchase_date: date
    # Omitted means "the first qualifying day" — the router derives it from the covering
    # offering (2026-12-06 spec §2); a typed date earlier than that is a 422.
    qualifying_date: date | None = None
    shares: Decimal
    subscription_price: Decimal
    purchase_fmv: Decimal
    # Omitted means "the plan's price" — the router derives
    # ceil2((1 - discount) x min(subscription_price, purchase_fmv)), stored at 5 dp.
    purchase_price: Decimal | None = None
    sold_date: date | None = None
    sold_price: Decimal | None = None
    notes: str | None = None


class LotUpdate(BaseModel):
    purchase_date: date | None = None
    qualifying_date: date | None = None
    shares: Decimal | None = None
    subscription_price: Decimal | None = None
    purchase_fmv: Decimal | None = None
    # Explicit null re-derives the plan's price from the merged row (the column is NOT
    # NULL, so a null can never mean "store nothing" here).
    purchase_price: Decimal | None = None
    sold_date: date | None = None
    sold_price: Decimal | None = None
    notes: str | None = None


class LotOut(BaseModel):
    id: int
    purchase_date: date
    qualifying_date: date
    shares: Decimal
    subscription_price: Decimal
    purchase_fmv: Decimal
    purchase_price: Decimal
    sold_date: date | None
    sold_price: Decimal | None
    notes: str | None
    # --- computed (espp_calc.lot_metrics); market fields are null when the espp_ticker
    # soft link dangles, or when a sold row is missing its price.
    cost_basis: Decimal
    market_value: Decimal | None
    gain_amount: Decimal | None
    gain_pct: Decimal | None
    qualified: bool
    days_until_qualified: int | None
    is_sold: bool
    # --- the anatomy (2026-09-07 spec §3.1): the lot's value on purchase day and its split.
    # Only `appreciation` needs a price, so only it can be null.
    fmv_value: Decimal
    bargain_element: Decimal
    lookback_component: Decimal
    discount_component: Decimal
    appreciation: Decimal | None
    # Average price paid per share over every lot bought up to and including this one, 5 dp —
    # the price chart's stepped rule (espp_calc.running_avg_paid). Null only for a stored
    # zero-share chain, which the API forbids.
    avg_paid_to_date: Decimal | None
    # --- the plan-policy checks (2026-12-06 spec §2, §4; espp_calc.lot_checks). Findings,
    # never refusals: the stored row is the user's record.
    # The first qualifying day from the covering offering; null without one.
    derived_qualifying_date: date | None
    # The purchase-date close (5 dp), set only when the stored FMV is off by > half a cent.
    suggested_fmv: Decimal | None
    warnings: list[str]


class HeldTotalsOut(BaseModel):
    """The unsold lots summed. The four quote-dependent fields are null as soon as one held
    lot is unpriced; the purchase-day facts always sum. gain_pct is gain / cost — a MONEY
    ratio, unlike LotOut.gain_pct, which is the sheet's price ratio."""

    lots: int
    shares: Decimal
    cost_basis: Decimal
    fmv_value: Decimal
    market_value: Decimal | None
    gain_amount: Decimal | None
    gain_pct: Decimal | None
    bargain_element: Decimal
    lookback_component: Decimal
    discount_component: Decimal
    appreciation: Decimal | None
    avg_paid: Decimal | None


class SoldTotalsOut(BaseModel):
    """Lots carrying a sale. A sold row missing its price counts in lots and shares only."""

    lots: int
    shares: Decimal
    cost_basis: Decimal
    proceeds: Decimal
    gain_amount: Decimal


class LotTotalsOut(BaseModel):
    held: HeldTotalsOut
    sold: SoldTotalsOut


class BelowSubscriptionOut(BaseModel):
    """The next purchase while the latest quote sits below its subscription price."""

    purchase_date: date
    subscription_price: Decimal
    quote: Decimal
    gap_pct: Decimal  # (subscription - quote) / subscription, 6 dp


class ResetSuggestionOut(BaseModel):
    """A reset offering the stored closes say may be missing — the "Add reset offering"
    prefill. subscription_price is null when no close is stored for that day yet."""

    after_purchase: date
    offering_start: date
    subscription_price: Decimal | None


class ResetWatchOut(BaseModel):
    """The price-reset watch (2026-12-06 spec §5): it suggests, it never assumes."""

    below_subscription: BelowSubscriptionOut | None
    suggested_offerings: list[ResetSuggestionOut]


class LotsOut(BaseModel):
    # The quote the whole table was priced against — null at every break in the link.
    espp_ticker: str | None
    current_price: Decimal | None
    quoted_at: datetime | None
    lots: list[LotOut]
    # Always present. Both blocks are all zeros at column scale on an empty book, and the two
    # ratios (`gain_pct`, `avg_paid`) are null there — a division by nothing has no honest
    # figure (spec §3.2).
    totals: LotTotalsOut
    reset_watch: ResetWatchOut


class OfferingIn(BaseModel):
    offering_start: date
    subscription_price: Decimal
    notes: str | None = None


class OfferingUpdate(BaseModel):
    # offering_start / subscription_price are NOT NULL: send a value or omit (an explicit
    # null is a no-op). notes is the nullable one — its explicit null CLEARS.
    offering_start: date | None = None
    subscription_price: Decimal | None = None
    notes: str | None = None


class OfferingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    offering_start: date
    subscription_price: Decimal
    notes: str | None
    # Rule A against the stored closes (2026-12-06 spec §3; espp_calc.offering_checks): the
    # grant date is the first trading day, the subscription price that day's close.
    warnings: list[str]
    suggested_start: date | None
    suggested_price: Decimal | None


class PeriodIn(BaseModel):
    label: str = Field(min_length=1, max_length=60)
    period_start: date
    period_end: date
    semi_annual_base: Decimal
    additional_payments: Decimal = Decimal("0")
    contribution_pct: Decimal


class PeriodUpdate(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=60)
    period_start: date | None = None
    period_end: date | None = None
    semi_annual_base: Decimal | None = None
    additional_payments: Decimal | None = None
    contribution_pct: Decimal | None = None


class PeriodOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    label: str
    period_start: date
    period_end: date
    semi_annual_base: Decimal
    additional_payments: Decimal
    contribution_pct: Pct9
    # 2026-12-06 spec §7, on a period that has not purchased yet (null otherwise): the ESPP
    # participant's paycheck rate in force on the period's start, and the sentence when the
    # stored rate differs from it.
    profile_pct: Pct9 | None
    rate_warning: str | None


class ModelerPeriodOut(BaseModel):
    # Stored inputs, echoed so the card renders without a second call. id is None on a
    # DERIVED row (stored=False): it fills an empty half-year slot and materializes only
    # when the user saves it (POST /espp/periods).
    id: int | None
    stored: bool
    label: str
    period_start: date
    period_end: date
    semi_annual_base: Decimal
    additional_payments: Decimal
    contribution_pct: Pct9
    # The price THIS row was chained at, plus its provenance: offering_start is None when
    # the row fell back to the latest quote or an override priced it. "assumed_reset" is
    # the modeler's hypothetical offering (?assume_reset=true, 2026-12-06 spec §5).
    subscription_price: Decimal
    offering_start: date | None
    subscription_source: Literal["override", "offering", "latest_price", "assumed_reset"]
    # The FMV THIS row was priced at (spec §6): a recorded lot's, the purchase-date close,
    # the typed knob or the latest quote.
    purchase_fmv: Decimal
    fmv_source: Literal["lot", "close", "override", "quote"]
    # A recorded purchase is a fact: the lot's shares, prices and 25k value. Its cash
    # fields come from its stored period; without one contribution_known is false and
    # contribution, available, cost, carry_forward_out and refund are null.
    recorded: bool
    contribution_known: bool
    # A derived row, seeded from the latest stored period rather than stored or recorded.
    illustrative: bool
    # --- computed chain (espp_calc.run_modeler)
    eligible_earnings: Decimal
    contribution: Decimal | None
    available: Decimal | None
    purchase_price: Decimal
    shares_before_limit: Decimal
    unused_25k: Decimal  # remaining limit at the START of this period
    max_shares_25k: Decimal
    over_limit: bool
    shares: Decimal
    cost: Decimal | None
    carry_forward_out: Decimal | None
    refund: Decimal | None
    value_25k: Decimal


class ModelerTotalsOut(BaseModel):
    total_25k_value: Decimal
    out_of_pocket_cost: Decimal
    fmv_of_shares: Decimal
    remaining_25k: Decimal  # 25000 - total_25k_value, for the gauge
    # 2026-09-07 spec §3.3: the meter's labels and tiles, so the client sums nothing. Share
    # counts are Decimals on this wire, like the periods' — the module's one numeric type.
    total_shares: Decimal
    # The cash sums cover the rows whose contributions are known (2026-12-06 spec §6);
    # false when a recorded purchase had no stored period behind it.
    total_contribution: Decimal
    total_refund: Decimal
    contributions_complete: bool


class ModelerOut(BaseModel):
    year: int
    espp_ticker: str | None
    # LEGACY, kept one deploy cycle as stale-tab armor (spec §5.2): "params" iff BOTH
    # prices were overridden, "mixed" when the rows' FMVs came from different places, else
    # "latest_price". New UI reads the two sources below.
    price_source: Literal["params", "latest_price", "mixed"]
    # Summaries of the rows' own sources: the shared one, else "mixed" (2026-12-06 spec §6).
    # fmv_source "mixed" also covers rows priced from lots and closes — the rows say which.
    subscription_source: Literal["override", "offering", "latest_price", "mixed"]
    fmv_source: Literal["override", "latest_price", "mixed"]
    # Non-null whenever any value fell back to the stored quote.
    quoted_at: datetime | None
    # The OVERRIDE echo — null when offerings/quote drive per-period (the knob box's
    # blank-means-smart-default posture).
    subscription_price: Decimal | None
    purchase_fmv: Decimal
    carry_forward: Decimal
    # The plan discount these purchase prices were computed with (2026-09-06 spec §1.5), so
    # the page prints the figure it was priced with instead of a hardcoded 15 %.
    discount_pct: Decimal
    # Server-owned year-chip list: stored period years ∪ recorded purchase years ∪
    # offering-covered purchase years ∪ {current, current + 1}, sorted (the frontend has no
    # other source once fetchPeriods is gone).
    available_years: list[int]
    warnings: list[str]
    periods: list[ModelerPeriodOut]
    totals: ModelerTotalsOut
    # True when the "assume a reset" toggle was APPLIED (spec §5) — a typed
    # subscription_price prices every row, so it switches the assumption off.
    assume_reset: bool
    reset_watch: ResetWatchOut
