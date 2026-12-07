# ESPP policy conformance — design

**Date:** 2026-12-06 · **Status:** approved (the user pre-approved the recommended design) · **Base:** main after
the comp-review-statements batch merges.

**Source:** the employer's ESPP documents (policy deck, limits page, tax page), audited rule by rule against
the dashboard. The audit, the rule checklist (R1–R30) and the worked examples live outside the repo. Every
number in this spec is invented or is plain arithmetic on invented inputs. **The repo is public: plans and
tests use invented figures only.**

## 0. Why

The audit ran the documents' worked examples through the dashboard's functions. The $25k-limit chain, the
85%-of-the-lower-price rule and the qualifying/disqualifying tax formulas reproduce them exactly. The
problems are around them:

- **Dates.** The qualifying date is set to the anniversary, but the documents say *more than* 1 and 2 years.
  The offering's grant date is its first trading day, but the dashboard keys coverage on a period's
  calendar start. A Feb 29 purchase gets three different anniversaries.
- **Prices people type.** The dashboard stores an unrounded purchase price where the plan rounds up to the
  cent. It never checks a typed purchase FMV or subscription price against the stored closes.
- **The price reset.** The stock can trade below the offering's subscription price, and nothing notices.
  The documents only link to the reset rule; they do not define it.
- **Planning numbers.** The modeler prices purchases that already happened at today's quote. Past years
  ignore the recorded lots. The pace "practical cap" assumes the price never falls below the subscription
  price. The pace row shows a closed window from September to December.
- **Ranges and copy.** The rate slider stops at 15% and calls it the §423 ceiling, but the plan allows 1–25%;
  15% is the maximum *discount*. Nothing compares a stored period's rate with the paycheck's rate.
  "Cost basis" is the 1099-B basis, not the tax basis.
- **Missing pieces.** There is no withdrawal deadline or open-enrollment date on the calendar. The what-if
  always sells the whole lot, today. There is no 120,000-share cap.

## 1. Rules this design implements (paraphrased)

| # | Rule |
|---|---|
| A | An offering's grant (subscription) date is the **first trading day** of the offering period. Its subscription price is that day's close. |
| B | A purchase happens on the **last trading day** of February and August. Purchase FMV = that day's close. |
| C | Purchase price = 85% of the lower of the subscription price and the purchase FMV, **rounded up to the cent**. |
| D | Shares = floor(contributions ÷ price). A sub-share residual carries to the next purchase of the year. At most 120,000 shares per purchase date. |
| E | $25,000 per calendar year, valued at **subscription price × shares**, across both purchases. At the cap the excess is refunded, not carried. |
| F | Contribution rate: **1–25%** of eligible pay. Eligible pay = base plus overtime, commissions and performance-based variable cash. A signing bonus and equity income are excluded. |
| G | Rate changes: increase or decrease in **open enrollment** (about the 14th–28th of the month before a period starts). Outside it, **one decrease** per purchase period. Withdraw up to **10 days before** a purchase. A rate change never moves the subscription date or price. |
| H | Qualifying disposition: sold **more than** 2 years after the grant date **and more than** 1 year after the purchase. The first qualifying day is the later anniversary **plus one day**. A Feb 29 anniversary in a non-leap year is Feb 28. |
| I | QD ordinary income = min(discount × subscription × shares, (sale − price) × shares), floored at 0. DD ordinary income = (FMV − price) × shares. Basis = price × shares + ordinary income. Capital = proceeds − basis. A DD's capital term follows the holding from purchase. |
| J | The W-2 carries the ordinary income. The 1099-B reports the purchase price as basis; Form 8949 adjusts it. Form 3922 records the purchase. Sales carry no withholding. |
| K | **Price reset:** referenced but not defined by the documents. The common rule is a reset after a purchase whose close is below the subscription price, into the next offering at its lower price. The dashboard **watches and suggests**; it never assumes a reset unless asked (§5). |

Rules that already hold and stay pinned: C in the modeler, D (floor, carry), E (the chain), I, J's wage
treatment (ordinary income is W-2 wages, kept out of the FICA/Medicare/SDI bases), and no tax at grant or
purchase.

## 2. Qualifying dates (H)

- **One server helper** in `app/services/espp_calc.py`:
  `first_qualifying_day(purchase_date, grant_date) = max(anniv(grant_date, 2), anniv(purchase_date, 1)) + 1 day`.
  `anniv(d, n)` is the same month/day n years later, except that Feb 29 lands on Feb 28 in a non-leap year.
  Examples (invented):
  - purchase 2031-08-29, grant 2030-09-03 → max(2032-09-03, 2032-08-29) + 1 = **2032-09-04**;
  - purchase 2032-02-27, grant 2030-09-03 → max(2032-09-03, 2033-02-27) + 1 = **2033-02-28**;
  - purchase 2032-02-29, grant 2031-09-02 → max(2033-09-02, 2033-02-28) + 1 = **2033-09-03**;
  - purchase 2032-02-29, grant 2030-03-01 → max(2032-03-01, 2033-02-28) + 1 = **2033-03-01**.
- **The covering offering** of a lot is the latest offering with `offering_start <= purchase_date` (unchanged).
  Its `offering_start` is the grant date.
- **`POST /espp/lots`:** `qualifying_date` becomes optional.
  - Blank: derived from the covering offering.
  - Blank with no covering offering: 422 "Add the offering this purchase belongs to, or type the qualifying date".
  - A typed date **earlier** than the derived one: 422 "The first qualifying day is {date}: more than 2 years after
    the offering's first trading day and more than 1 year after the purchase".
  - A later typed date is kept, because the user's broker record wins when it is stricter.
- **`PATCH /espp/lots/{id}`:** the check runs only when the body carries `qualifying_date` or `purchase_date`.
  A stored early date never blocks an unrelated edit.
- **`GET /espp/lots`:** each lot gains `derived_qualifying_date: date | null` and `warnings: list[str]`.
  When the stored date is earlier than the derived one, a warning reads "Qualifies on {derived}, not {stored} — the
  rule is *more than* 1 and 2 years".
- **The importer** (`parse_espp` / `apply_espp`): a sheet date earlier than the derived one is replaced by the
  derived date, with a report warning naming both. A later or equal date is kept.
- **`tax_whatif.first_anniversary`:** Feb 29 maps to **Feb 28** of a non-leap year (today: Mar 1). `is_long_term`
  keeps `sale > anniversary`, so a Feb 29 purchase turns long-term on **Mar 1**.
- **Frontend prefill** uses the same rule. `firstQualifyingDay` lives in `src/utils/espp.ts` and is fenced by the
  same four cases. `addYearsIso` already clamps Feb 29 to Feb 28; the +1 day is new.
- `lot_metrics` keeps `qualified = reference_date >= qualifying_date`: the stored date is the first qualifying day.

## 3. Offerings: first trading day, coverage, checks (A, B)

- **Coverage keys on the purchase date.** `_resolve_subscription` picks the latest offering with
  `offering_start <= period_end`. The period's start no longer matters. A reset offering that starts right after
  a February purchase covers the August purchase and not the February one.
- **Close lookups.** One helper reads the employer's stored closes (`price_history` for the `espp_ticker`
  security):
  - `close_on(day)`: the close on that day, or null.
  - `first_close_on_or_after(day)`: (date, close) or null, searching at most 10 days ahead.
- **Offering warnings** in `GET /espp/offerings` gain `warnings: list[str]` and
  `suggested_start: date | null`, `suggested_price: Decimal | null`:
  - The start has no close (a non-trading day), but a later day within 10 days has one: "{start} was not a
    trading day — the offering's grant date is its first trading day, {suggested_start}".
  - The subscription price differs from the close on the (suggested) grant date by more than half a cent:
    "Subscription price is the close on the grant date: {close} on {date}".
  - No stored close near the start: no warning, because the history does not reach back that far.
- **The close chip** on the offering form offers the first close **on or after** the typed date, labelled "first
  trading day close".
- **Copy:** the guide and the drill-hint drop "the enrollment date" and "the latest offering starting on or before
  them". Instead: "Offering start = the offering's first trading day (not the enrollment window). Each purchase is
  priced from the offering covering its purchase date."

## 4. Lots: rounding and FMV checks (B, C)

- **Default purchase price:** a blank `purchase_price` derives to `ceil2((1 − discount) × min(subscription, fmv))`.
  Today the default keeps 5 dp unrounded. A typed price is kept, because a pre-split lot carries a split-adjusted
  price with more than 2 dp. The column stays Numeric(14,5).
- **Lot warnings** (same `warnings` list as §2):
  - The FMV differs from the stored close on `purchase_date` by more than half a cent: "Purchase FMV is the close
    on the purchase date: {close}". The lot also gains `suggested_fmv: Decimal | null`.
  - The purchase price differs from the derived rounded-up price by **0.01 or more**: "Purchase price at the plan
    discount is {derived}". A pre-split lot's split-adjusted price stays within a cent, so it is quiet.
- **Create and update stay permissive** for FMV and price: a warning in the response, never a 422. The user's
  Form 3922 is the authority.

## 5. Price reset watch (K)

- **Pure function** `reset_watch(offerings, purchases, closes, quote, today)` in `espp_calc.py`. It returns:
  - `below_subscription`: the next purchase's covering subscription price and the latest quote, when
    quote < subscription price. Fields: `purchase_date`, `subscription_price`, `quote`, `gap_pct`.
  - `suggested_offerings`: for each past purchase whose stored close is below its covering subscription
    price, when no offering starts within the 45 days after it, one suggestion. Fields: `after_purchase`,
    `offering_start` = the first trading day on or after the 1st of the following month (from the closes;
    else that 1st), `subscription_price` = that day's close (or null).
- **Where it shows** (`GET /espp/modeler` and `GET /espp/lots` both carry `reset_watch`):
  - an ESPP page banner (Summary view). Wording: "{ticker} {quote} is below your {subscription} subscription
    price. If the {date} purchase closes below it, the plan's reset rule may move you to the next offering —
    check your plan's price-reset page";
  - for each suggestion, an "Add reset offering" action that opens the offering form prefilled;
  - a modeler warning (same text, shorter).
- **Modeler "assume a reset" toggle** (`GET /espp/modeler?assume_reset=true`). For each future purchase in the
  modeled year whose FMV (knob or quote) is below its covering subscription price, the later purchases of that
  year price from a hypothetical offering. Its subscription price = that FMV and its grant date = the first
  trading day of the next month. Those rows say `subscription_source: "assumed_reset"`. Off by default; the
  toggle's hint says the rule is the plan's, not the documents'.
- **Overview attention item** when `below_subscription` is set and the next purchase is within 75 days: "Your
  ESPP may reset after the {date} purchase".

## 6. Modeler: per-purchase FMV, recorded purchases (B, D, E)

- **Each row has its own FMV.** `RowPlan.purchase_fmv` and `RowPlan.fmv_source`
  (`"lot" | "close" | "override" | "quote"`). Resolution:
  1. a recorded lot on the row's purchase date → the lot's FMV (`"lot"`);
  2. else a purchase date on or before the newest stored close → that day's close (`"close"`);
  3. else the `fmv` override (`"override"`) or the latest quote (`"quote"`).
  The `fmv` query knob therefore affects only purchases that have not happened.
- **Recorded purchases are actual rows.** A row whose purchase date has a lot takes the lot's shares, price and
  subscription price. `value_25k` = lot shares × lot subscription price. Its contribution, available cash,
  cost, carry and refund come from the stored period when one exists. Otherwise they are null and the row says
  `recorded: true, contribution_known: false`.
  - The chain's unused limit decreases by the recorded value either way, so future rows continue from the truth.
  - Totals: `total_shares` and the year's 25k usage include recorded rows. `total_contribution` and
    `total_refund` sum the known ones only, and `totals.contributions_complete` says whether all were known.
- **A year with no stored periods but with lots** builds its rows from the lots (one row per lot purchase in
  that year) instead of deriving illustrative rows from the latest stored period. A year with neither keeps the
  derived rows, and they say `illustrative: true`.
- **Carry into a year** defaults to the previous year's last `carry_forward_out` when it is known, else 0.
- **Share cap:** `shares = min(shares, 120000)`.
- **`price_source` / `fmv_source`** at the payload level become summaries: `"mixed"` when rows differ.

## 7. Contribution rate (F, G)

- **Range.** A paycheck profile's `espp_pct` and an ESPP period's `contribution_pct` are 0 (not participating) or
  0.01–0.25. Anything else is a 422: "ESPP contributions are 1–25% of eligible pay — or 0 to not participate".
  Applied on write only; stored values are never rejected on read.
- **Slider:** `ESPP_MAX_PCT = '0.25'`, step 0.01, hint "Plan range: 1–25% of eligible pay". **Max ESPP** floors to
  a whole percent. Its reason line names the refund the next whole percent would trigger.
- **Period vs paycheck.** `GET /espp/periods` gains `profile_pct: Pct9 | null` and `rate_warning: str | null` on
  each period that has not purchased yet (`period_end >= today`). `profile_pct` is the ESPP participant's profile
  in force on the period's start. `rate_warning` is set when the two differ: "This period is stored at 8% but
  your paycheck deducts 10%". The UI offers "Use 10%", which PATCHes the period. The pace and the calendar keep
  their sources; the warning makes the gap visible.
- **Paycheck profile form:** an advisory under the ESPP field: "Raise your rate in open enrollment for the next
  period; outside it you may lower it once per period. A change never moves your subscription price."

## 8. Pace (E)

- **Practical cap with the quote.** `espp_pace_item(..., subscription_price, quote)`. When both are known:
  `soft_limit = limit × ceil2((1 − d) × min(sub, quote)) ÷ sub`, else today's `limit × (1 − d)`. The pace row's
  copy says which: "at today's price" or "while the price stays above your subscription price".
- **Window from September.** `_pace_rows` models purchase year `today.year + 1` from Sep 1, the window
  today's paychecks fund. Through August it stays `today.year`.

## 9. Tax what-if (H, I)

- `EsppSaleIn` gains `shares: Decimal | None` (default: the whole lot; must be > 0 and ≤ the lot's shares) and
  `sale_date: date | None`. The default sale date is today when the what-if year is the current one, else
  Jan 1 of that year, but never earlier than today, nor before the lot's purchase date.
- A leg whose sale date, typed or defaulted, falls outside the what-if year still counts in that year's
  return, so the leg's `warnings` (and the response's) say so: "Lot 7 sells on Sep 3, 2027 — in 2027; this
  what-if counts it in 2026's return."
- `decompose_espp` judges QD/DD and the capital term on `sale_date`. Each ESPP detail gains `shares`,
  `sale_date` and `adjusted_basis` (= price × shares + ordinary income).
- The what-if panel gets a sale-date field and a shares field per ESPP leg, prefilled with the defaults.
- **Not in this batch:** recording a partial sale. `espp_lots.purchase_date` is unique, so one lot cannot
  become two rows; that needs a sales table and a migration (follow-up).

## 10. Calendar (G)

New derived events from `espp_events`, for each purchase (stored or derived):
- **`espp_withdrawal`** on purchase date − 10 days: "ESPP withdrawal deadline (about)". Detail: "Last day to
  withdraw before the {date} purchase". Basis `"estimated"`.
- **`espp_enrollment`** on the 14th of the month before each period starts (Feb 14 for March, Aug 14 for
  September): "ESPP open enrollment (about)". Detail: "Open enrollment runs about the 14th–28th: the time to
  raise your rate for the period starting {date}". Basis `"estimated"`.
- Frontend: labels, colors and priorities in `calendarView.ts`, grouped with the ESPP events.

## 11. Copy and guide (J, F)

- Lots table: **"Cost basis" → "Purchase cost"**, hint "What the 1099-B reports as basis. Your tax basis adds the
  sale's ordinary income — Form 8949 adjusts it; Form 3922 records the purchase". Same in the position strip.
- Modeler "Additional" column hint: "Eligible variable cash in this period — overtime, commissions,
  performance bonuses. Not a signing bonus or stock income."
- Guide (`pages-income.tsx` ESPP card): first qualifying day, the first trading day, the reset watch, the rate
  range, the withdrawal deadline, and the purchase cost vs tax basis. Glossary: **First qualifying day**,
  **Grant date (ESPP)**, **Price reset**, **Open enrollment**, **Form 3922**, **Form 8949 adjustment**.
- `withholding_calc.py`: the CA supplemental constant's comment drops "ESPP" (sales carry no withholding).

## 12. Production data corrections (after deploy, through the API, logged)

All of these are recomputed from the rules and the stored closes. The figures live in the scratchpad script
only, never in the repo:
1. The second offering's start moves to its first trading day (the stored date was a market holiday). Its
   subscription price already equals that day's close.
2. Four older lots' qualifying dates move one day later, to the first qualifying day. Each stored date fell on a
   non-trading day, so no past sale classification changes.
3. Four older lots' purchase prices round up to the cent. A lot bought before the split gets its split-adjusted
   rounded price.
4. Two lots' purchase FMVs take the purchase-date close. One stored the prior day's close; the other matches no
   close.
5. Nothing else. The open period stored at a rate different from the paycheck is **reported** (the page shows the
   warning with a one-click fix); it is the user's election.

The final report lists every before/after and asks the user to confirm items 3 and 4 against Form 3922.

## 13. Lanes

- **E1 · backend ESPP core** (`espp_calc.py`, `api/espp.py`, `schemas/espp.py`, `importer/parsers.py`,
  `importer/apply.py` ESPP part, tests): §2 (helper, lot derivation and checks, importer), §3, §4, §5 (watch and
  modeler toggle), §6, the period half of §7 (range, `profile_pct`, `rate_warning`).
- **E2 · backend taxes, pace, calendar, paycheck** (`tax_whatif.py`, `api/taxes.py` what-if,
  `schemas/taxes.py`, `espp_pace.py`, `api/paycheck.py`, `services/calendar/generators/espp.py` + calendar
  registration, `assistant_evidence.py` copy, `withholding_calc.py` comment, tests): the Feb 29 part of §2,
  the profile half of §7, §8, §9, §10.
- **E3 · frontend** (`src/pages/EsppPage.tsx`, `src/components/espp/*`, `src/utils/espp.ts` (new),
  `src/components/paycheck/{paycheckScenario.ts,TryItPanel.tsx,PacePanel.tsx}`, `src/pages/PaycheckPage.tsx`
  advisory, `src/components/taxes/WhatIfPanel.tsx` + `taxScenario.ts` + `src/sandbox/scenarioUrl.ts`,
  `src/components/calendar/calendarView.ts`, `src/components/overview/attention.ts`, `src/api/espp.ts`,
  `src/types/api.ts`, guide content): every UI piece above, built against the contract in §14.

E1 and E2 touch disjoint files. E3 builds against §14 with fixtures, as the comp UI lane did.

## 14. Wire contract (must match exactly)

- `LotOut` += `derived_qualifying_date: date | null`, `suggested_fmv: Decimal | null`, `warnings: list[str]`.
- `LotIn.qualifying_date: date | None = None`.
- `OfferingOut` += `warnings: list[str]`, `suggested_start: date | null`, `suggested_price: Decimal | null`.
- `PeriodOut` += `profile_pct: Pct9 | null`, `rate_warning: str | null`.
- `ResetWatchOut = { below_subscription: {purchase_date, subscription_price, quote, gap_pct} | null,
  suggested_offerings: [{after_purchase, offering_start, subscription_price: Decimal | null}] }`. It appears on
  `LotsOut.reset_watch` and `ModelerOut.reset_watch`.
- `ModelerPeriodOut` += `purchase_fmv: Decimal`, `fmv_source: "lot"|"close"|"override"|"quote"`,
  `recorded: bool`, `contribution_known: bool`, `illustrative: bool`. `contribution`, `available`, `cost`,
  `carry_forward_out` and `refund` become nullable (null only when `contribution_known` is false).
  `subscription_source` per row gains `"assumed_reset"`.
- `ModelerTotalsOut` += `contributions_complete: bool`. `ModelerOut.fmv_source` and `price_source` gain
  `"mixed"`. `ModelerOut` += `assume_reset: bool`. New query param `assume_reset`.
- `EsppSaleIn` += `shares: Decimal | None`, `sale_date: date | None`. The ESPP detail out
  += `shares`, `sale_date`, `adjusted_basis`.
- `PaceItemOut` += `soft_limit_basis: "quote" | "subscription"`.
- Calendar event types += `espp_withdrawal`, `espp_enrollment`.

## 15. Verification

- Unit pins for every rule with invented figures. The four §2 cases. A rounding case where ceil and half-up
  differ. A chain where the cap binds. A reset case. A Feb 29 case in each of the qualifying-day helper,
  `first_anniversary` and the frontend helper.
- **Scratchpad replay** (outside the repo): the audit's script re-run on the merged tree. The documents' worked
  examples must still reproduce. The production copy's 2026 chain must equal the recorded lots (shares, price,
  25k usage and the refund the recorded contributions imply). Past years' 25k usage must equal the lots'.
- **Browser smoke** of the ESPP page (all three views, the banner, the warnings and their chips), Paycheck
  (slider, Max ESPP, pace row), Taxes what-if (sale date, shares), and Calendar (February), in both themes, on
  the production copy. Zero console errors.

## 16. Out of scope

- Recording partial-lot sales (needs a sales table).
- Applying the ESPP rate to modelled bonuses (no bonuses in the data; the modeler's "Additional" column covers
  it).
- Gifts as dispositions.
- Pennsylvania's tax at purchase.
