// Invented ESPP figures for the 2026-12-06 policy-conformance lane
// (docs/superpowers/specs/2026-12-06-espp-policy-conformance-design.md). The repo is public: every
// figure here is made up, and the comments are the whole derivation.
//
// The plan: employer ticker ACME, a 15% discount on the lower of the subscription price and the
// purchase FMV, rounded UP to the cent.
// Calendar facts used:
// - 2030-09-02 and 2031-09-01 are Labor Day (Mondays);
// - 2031-03-01 is a Saturday, 2031-08-31 a Sunday;
// - 2031-02-28, 2031-08-29 and 2032-02-27 are Fridays (the last trading days of their months);
// - 2032-03-01 is a Monday.
//
// Wire shapes follow the backend as built (lane E1), not a tidier ideal:
// - the latest quote is Numeric(14,4), so it arrives as '92.1000' wherever it is echoed raw;
// - stored prices are Numeric(14,5) ('104.50000'), and a RECORDED modeler row's purchase_price is
//   the lot's stored 5dp price, while a planned row's is the 2dp ceil2 result;
// - the checks' sentences name days as "Sep 4, 2032" and prices as "$95.60".
import type {
  EsppLotOut,
  EsppLotsResponse,
  EsppModelerOut,
  EsppModelerPeriod,
  EsppOfferingOut,
  EsppPeriodOut,
  EsppResetWatchOut,
  PricePoint,
} from '../types/api'

// Offering 1 starts on its first trading day, Tue 2030-09-03, at that day's close.
export const ACME_OFFERING: EsppOfferingOut = {
  id: 21,
  offering_start: '2030-09-03',
  subscription_price: '104.50000',
  notes: null,
  warnings: [],
  suggested_start: null,
  suggested_price: null,
}

// The same offering as a user might have typed it: on the Labor Day holiday, at a price that is no
// close. Both of the server's checks fire.
export const HOLIDAY_OFFERING: EsppOfferingOut = {
  id: 22,
  offering_start: '2030-09-02',
  subscription_price: '104.00000',
  notes: null,
  warnings: [
    "Sep 2, 2030 was not a trading day — the offering's grant date is its first trading day, Sep 3, 2030",
    'Subscription price is the close on the grant date: $104.50 on Sep 3, 2030',
  ],
  suggested_start: '2030-09-03',
  suggested_price: '104.50000',
}

// Fri, (Mon holiday), Tue, Wed.
export const ACME_BARS: PricePoint[] = [
  { d: '2030-08-30', c: '103.20' },
  { d: '2030-09-03', c: '104.50' },
  { d: '2030-09-04', c: '105.10' },
]

// "Today" for the payloads below is Fri 2031-11-14 (quoted_at); the quote is 92.10.

// Feb 2031 purchase: 60 sh, FMV 96.80 < sub 104.50, price = ceil2(0.85 × 96.80) = 82.28.
// cost 60 × 82.28 = 4936.80; market 60 × 92.10 = 5526.00; gain 589.20; gain_pct 9.82 / 82.28.
// First qualifying day: max(2032-09-03, 2032-02-28) + 1 = 2032-09-04, 295 days after 2031-11-14.
// fmv_value 60 × 96.80 = 5808.00; bargain 5808.00 − 4936.80 = 871.20, all discount (sub > FMV);
// appreciation 5526.00 − 5808.00 = −282.00.
// Stored right: the FMV is the purchase-day close, so the server suggests nothing (suggested_fmv is
// set only when the stored FMV is more than half a cent off it).
export const ACME_FEB_LOT: EsppLotOut = {
  id: 30,
  purchase_date: '2031-02-28',
  qualifying_date: '2032-09-04',
  shares: '60.0000',
  subscription_price: '104.50000',
  purchase_fmv: '96.80000',
  purchase_price: '82.28000',
  sold_date: null,
  sold_price: null,
  notes: null,
  cost_basis: '4936.80',
  market_value: '5526.00',
  gain_amount: '589.20',
  gain_pct: '0.119348',
  qualified: false,
  days_until_qualified: 295,
  is_sold: false,
  fmv_value: '5808.00',
  bargain_element: '871.20',
  lookback_component: '0.00',
  discount_component: '871.20',
  appreciation: '-282.00',
  avg_paid_to_date: '82.28000',
  derived_qualifying_date: '2032-09-04',
  suggested_fmv: null,
  warnings: [],
}

// Aug 2031 purchase, stored with two mistakes the checks catch:
// - the qualifying date at the bare anniversary, 2032-09-03 (the first qualifying day is 2032-09-04);
// - an FMV of 95.20 where the purchase-day close was 95.60.
// Priced as stored: ceil2(0.85 × 95.20) = 80.92 (exact), so the plan-price check stays quiet.
// cost 40 × 80.92 = 3236.80; market 40 × 92.10 = 3684.00; gain 447.20; gain_pct 11.18 / 80.92;
// 294 days to 2032-09-03. fmv_value 3808.00; bargain 571.20; appreciation −124.00;
// avg paid (4936.80 + 3236.80) / 100.
export const ACME_AUG_LOT: EsppLotOut = {
  id: 31,
  purchase_date: '2031-08-29',
  qualifying_date: '2032-09-03',
  shares: '40.0000',
  subscription_price: '104.50000',
  purchase_fmv: '95.20000',
  purchase_price: '80.92000',
  sold_date: null,
  sold_price: null,
  notes: null,
  cost_basis: '3236.80',
  market_value: '3684.00',
  gain_amount: '447.20',
  gain_pct: '0.138161',
  qualified: false,
  days_until_qualified: 294,
  is_sold: false,
  fmv_value: '3808.00',
  bargain_element: '571.20',
  lookback_component: '0.00',
  discount_component: '571.20',
  appreciation: '-124.00',
  avg_paid_to_date: '81.73600',
  derived_qualifying_date: '2032-09-04',
  suggested_fmv: '95.60000',
  warnings: [
    'Qualifies on Sep 4, 2032, not Sep 3, 2032 — the rule is more than 1 and 2 years',
    'Purchase FMV is the close on the purchase date: $95.60',
  ],
}

// Next purchase Fri 2032-02-27; quote 92.10 < 104.50; gap = (104.50 − 92.10) / 104.50 = 12.40 / 104.50
// = 0.118660 — a POSITIVE fraction: how far below the subscription price the quote sits.
// Both past purchases closed below 104.50 with no offering after them. The next offerings would
// start on the first trading days of March and September 2031: Mon 03-03 (03-01 is a Saturday)
// and Tue 09-02 (09-01 is Labor Day).
export const ACME_WATCH: EsppResetWatchOut = {
  below_subscription: {
    purchase_date: '2032-02-27',
    subscription_price: '104.50000',
    quote: '92.1000',
    gap_pct: '0.118660',
  },
  suggested_offerings: [
    { after_purchase: '2031-02-28', offering_start: '2031-03-03', subscription_price: '97.40000' },
    { after_purchase: '2031-08-29', offering_start: '2031-09-02', subscription_price: '95.10000' },
  ],
}

// Held totals: shares 100; cost 4936.80 + 3236.80 = 8173.60; fmv 5808.00 + 3808.00 = 9616.00;
// market 5526.00 + 3684.00 = 9210.00; gain 1036.40 (÷ 8173.60 = 0.126798); bargain 1442.40;
// appreciation −406.00; avg paid 81.73600.
export const ACME_LOTS: EsppLotsResponse = {
  espp_ticker: 'ACME',
  current_price: '92.1000',
  quoted_at: '2031-11-14T21:00:00Z',
  lots: [ACME_FEB_LOT, ACME_AUG_LOT],
  totals: {
    held: {
      lots: 2,
      shares: '100.0000',
      cost_basis: '8173.60',
      fmv_value: '9616.00',
      market_value: '9210.00',
      gain_amount: '1036.40',
      gain_pct: '0.126798',
      bargain_element: '1442.40',
      lookback_component: '0.00',
      discount_component: '1442.40',
      appreciation: '-406.00',
      avg_paid: '81.73600',
    },
    sold: { lots: 0, shares: '0.0000', cost_basis: '0.00', proceeds: '0.00', gain_amount: '0.00' },
  },
  reset_watch: ACME_WATCH,
}

// --- the 2031 modeler year: both purchases recorded as lots

// Recorded, no stored period behind it: the row spans the half's start to the lot's purchase date,
// and the cash fields are null (contributions were never stored). The limit row still counts it:
// value_25k = 60 × 104.50 = 6270.00; max = floor(25000 / 104.50) = 239. The price is the lot's own,
// at its stored 5dp.
export const ACME_ROW_FEB_2031: EsppModelerPeriod = {
  id: null,
  stored: false,
  label: 'Sep 2030–Feb 2031',
  period_start: '2030-09-01',
  period_end: '2031-02-28',
  semi_annual_base: '0.00',
  additional_payments: '0.00',
  contribution_pct: '0.000000000',
  subscription_price: '104.50000',
  offering_start: '2030-09-03',
  eligible_earnings: '0.00',
  contribution: null,
  available: null,
  purchase_price: '82.28000',
  shares_before_limit: '60',
  unused_25k: '25000.00',
  max_shares_25k: '239',
  over_limit: false,
  shares: '60',
  cost: null,
  carry_forward_out: null,
  refund: null,
  value_25k: '6270.00',
  purchase_fmv: '96.80000',
  fmv_source: 'lot',
  recorded: true,
  contribution_known: false,
  illustrative: false,
  subscription_source: 'offering',
}

// Recorded AND stored (period 52). The period was stored with its calendar end, Sun 2031-08-31: it
// takes the Fri 2031-08-29 purchase because the purchase falls inside its dates, and the row keeps
// the stored end — no field carries the purchase date itself.
// 10% of 32368.00 = 3236.80 buys floor(3236.80 / 80.92) = 40 sh for exactly 3236.80. Unused at the
// start = 25000 − 6270 = 18730.00; max floor(18730 / 104.50) = 179; value 40 × 104.50 = 4180.00.
export const ACME_ROW_AUG_2031: EsppModelerPeriod = {
  id: 52,
  stored: true,
  label: 'Mar–Aug 2031',
  period_start: '2031-03-01',
  period_end: '2031-08-31',
  semi_annual_base: '32368.00',
  additional_payments: '0.00',
  contribution_pct: '0.100000000',
  subscription_price: '104.50000',
  offering_start: '2030-09-03',
  eligible_earnings: '32368.00',
  contribution: '3236.80',
  available: '3236.80',
  purchase_price: '80.92000',
  shares_before_limit: '40',
  unused_25k: '18730.00',
  max_shares_25k: '179',
  over_limit: false,
  shares: '40',
  cost: '3236.80',
  carry_forward_out: '0.00',
  refund: '0.00',
  value_25k: '4180.00',
  purchase_fmv: '95.20000',
  fmv_source: 'lot',
  recorded: true,
  contribution_known: true,
  illustrative: false,
  subscription_source: 'offering',
}

// Totals: 25k used 6270 + 4180 = 10450.00, left 14550.00; shares 100; FMV 9616.00 (as the lots).
// Known contributions only: 3236.80 out of pocket and contributed, 0.00 refunded.
// A lot-only year: every FMV is a lot's, so the payload's summaries say "mixed" and, with nothing
// priced from the quote, quoted_at is null. The top-level purchase_fmv still echoes the quote.
export const ACME_MODELER_2031: EsppModelerOut = {
  year: 2031,
  espp_ticker: 'ACME',
  price_source: 'mixed',
  subscription_source: 'offering',
  fmv_source: 'mixed',
  quoted_at: null,
  subscription_price: null,
  purchase_fmv: '92.1000',
  carry_forward: '0.00',
  discount_pct: '0.15',
  available_years: [2031, 2032],
  warnings: [],
  periods: [ACME_ROW_FEB_2031, ACME_ROW_AUG_2031],
  totals: {
    total_25k_value: '10450.00',
    out_of_pocket_cost: '3236.80',
    fmv_of_shares: '9616.00',
    remaining_25k: '14550.00',
    total_shares: '100',
    total_contribution: '3236.80',
    total_refund: '0.00',
    contributions_complete: false,
  },
  assume_reset: false,
  reset_watch: ACME_WATCH,
}

// The same year with the February lot typed as 600 shares for 60. A recorded purchase is a fact
// and counts in full, so the room goes NEGATIVE (only max_shares_25k is clamped at 0): 600 × 104.50 =
// 62700.00 against the 25000.00 left warns once, on the purchase that crosses the limit, in the
// API's words. August then starts 25000 − 62700 = −37700.00 past the limit — over_limit, max 0 —
// yet still counts its 40 real shares, 4180.00. Used 62700 + 4180 = 66880.00; room 25000 − 66880 =
// −41880.00; FMV 600 × 96.80 + 40 × 95.20 = 61888.00.
export const ACME_OVER_LIMIT_WARNING =
  "Sep 2030–Feb 2031: the recorded purchase counts $62,700.00 toward the $25,000.00 limit, more than the $25,000.00 left — check the lot's shares and subscription price"

export const ACME_MODELER_2031_OVER: EsppModelerOut = {
  ...ACME_MODELER_2031,
  warnings: [ACME_OVER_LIMIT_WARNING],
  periods: [
    { ...ACME_ROW_FEB_2031, shares_before_limit: '600', shares: '600', over_limit: true, value_25k: '62700.00' },
    { ...ACME_ROW_AUG_2031, unused_25k: '-37700.00', max_shares_25k: '0', over_limit: true },
  ],
  totals: {
    ...ACME_MODELER_2031.totals,
    total_25k_value: '66880.00',
    fmv_of_shares: '61888.00',
    remaining_25k: '-41880.00',
    total_shares: '640',
  },
}

// --- the 2032 modeler year: both purchases still ahead, priced at the quote

// Stored period 53 at 10% of 33000.00 = 3300.00. Price = ceil2(0.85 × min(104.50, 92.10)) =
// ceil2(78.285) = 78.29; floor(3300.00 / 78.29) = 42 sh for 3288.18; carry 11.82; value 42 × 104.50 =
// 4389.00.
export const ACME_ROW_FEB_2032: EsppModelerPeriod = {
  id: 53,
  stored: true,
  label: 'Sep 2031–Feb 2032',
  period_start: '2031-09-01',
  period_end: '2032-02-27',
  semi_annual_base: '33000.00',
  additional_payments: '0.00',
  contribution_pct: '0.100000000',
  subscription_price: '104.50000',
  offering_start: '2030-09-03',
  eligible_earnings: '33000.00',
  contribution: '3300.00',
  available: '3300.00',
  purchase_price: '78.29',
  shares_before_limit: '42',
  unused_25k: '25000.00',
  max_shares_25k: '239',
  over_limit: false,
  shares: '42',
  cost: '3288.18',
  carry_forward_out: '11.82',
  refund: '0.00',
  value_25k: '4389.00',
  purchase_fmv: '92.1000',
  fmv_source: 'quote',
  recorded: false,
  contribution_known: true,
  illustrative: false,
  subscription_source: 'offering',
}

// Derived slot-filler (no id), seeded from the latest stored period, so illustrative:
// 3300.00 + carry 11.82 = 3311.82 available; floor(3311.82 / 78.29) = 42 for 3288.18; carry 23.64.
// Unused 25000 − 4389 = 20611.00; max floor(20611 / 104.50) = 197.
export const ACME_ROW_AUG_2032: EsppModelerPeriod = {
  ...ACME_ROW_FEB_2032,
  id: null,
  stored: false,
  label: 'Mar–Aug 2032',
  period_start: '2032-03-01',
  period_end: '2032-08-31',
  available: '3311.82',
  unused_25k: '20611.00',
  max_shares_25k: '197',
  carry_forward_out: '23.64',
  illustrative: true,
}

// The server's reset line for a year at or after the watched purchase: the Summary banner's
// sentence without its pointer to the plan's price-reset page.
export const ACME_RESET_WARNING =
  "ACME $92.10 is below your $104.50 subscription price. If the Feb 27, 2032 purchase closes below it, the plan's reset rule may move you to the next offering"

// Totals: 25k used 4389 × 2 = 8778.00, left 16222.00; 84 sh; cost 3288.18 × 2 = 6576.36;
// FMV 84 × 92.10 = 7736.40; contributed 6600.00.
export const ACME_MODELER_2032: EsppModelerOut = {
  ...ACME_MODELER_2031,
  year: 2032,
  price_source: 'latest_price',
  fmv_source: 'latest_price',
  quoted_at: '2031-11-14T21:00:00Z',
  warnings: [ACME_RESET_WARNING],
  periods: [ACME_ROW_FEB_2032, ACME_ROW_AUG_2032],
  totals: {
    total_25k_value: '8778.00',
    out_of_pocket_cost: '6576.36',
    fmv_of_shares: '7736.40',
    remaining_25k: '16222.00',
    total_shares: '84',
    total_contribution: '6600.00',
    total_refund: '0.00',
    contributions_complete: true,
  },
}

// assume_reset=true: the Feb 2032 FMV (92.10) is below 104.50, so the August purchase prices from an
// assumed offering at 92.10 (the quote, echoed at its 4dp) granted Mon 2032-03-01. Same price (78.29)
// and shares (42), but the limit counts 42 × 92.10 = 3868.20 and max = floor(20611 / 92.10) = 223.
// Used 4389 + 3868.20 = 8257.20, left 16742.80. The rows' sources now differ: "mixed".
export const ACME_MODELER_2032_RESET: EsppModelerOut = {
  ...ACME_MODELER_2032,
  subscription_source: 'mixed',
  assume_reset: true,
  periods: [
    ACME_ROW_FEB_2032,
    {
      ...ACME_ROW_AUG_2032,
      subscription_price: '92.1000',
      offering_start: '2032-03-01',
      subscription_source: 'assumed_reset',
      max_shares_25k: '223',
      value_25k: '3868.20',
    },
  ],
  totals: { ...ACME_MODELER_2032.totals, total_25k_value: '8257.20', remaining_25k: '16742.80' },
}

// Period 53 as GET /espp/periods lists it: stored at 10%, while the paycheck deducts 7%.
export const ACME_RATE_PERIOD: EsppPeriodOut = {
  id: 53,
  label: 'Sep 2031–Feb 2032',
  period_start: '2031-09-01',
  period_end: '2032-02-27',
  semi_annual_base: '33000.00',
  additional_payments: '0.00',
  contribution_pct: '0.100000000',
  profile_pct: '0.070000000',
  rate_warning: 'This period is stored at 10% but your paycheck deducts 7%',
}
