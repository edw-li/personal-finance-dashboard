export interface TokenResponse {
  access_token: string
  token_type: string
}

export interface MeResponse {
  email: string
}

export type AccountGroup =
  | 'cash'
  | 'pre_tax'
  | 'post_tax'
  | 'taxable'
  | 'equity'
  | 'other'
  | 'liability'

export interface AccountOut {
  id: number
  name: string
  slug: string
  group: AccountGroup
  sort_order: number
  is_active: boolean
  is_component: boolean
  parent_account_id: number | null
  /** NULL = joint/household, never "unknown" — the migration backfilled every row. */
  person_id: number | null
}

export interface AccountCreate {
  name: string
  group: AccountGroup
  /** Omitted = appended after the last account (2026-09-23 reorder spec §3.3). */
  sort_order?: number
  is_component?: boolean
  /** Omitted or null = joint; the API never guesses the primary person. */
  person_id?: number | null
  parent_account_id?: number | null
}

export interface AccountUpdate {
  name?: string
  group?: AccountGroup
  sort_order?: number
  is_active?: boolean
  is_component?: boolean
  /** Explicit null RETAGS to joint; an omitted key leaves the owner alone. */
  person_id?: number | null
  /** Explicit null UNLINKS the parent; an omitted key leaves it alone. */
  parent_account_id?: number | null
}

export interface BalanceEntry {
  account_id: number
  balance: string
}

/** One EXCLUSIVE owner column of the timeseries — `name` is null for the joint
 *  (NULL-owned) row; the UI supplies the word "Joint". Values are aligned with `months`
 *  and sum to `net_worth` month by month, which is why they can be stacked. */
export interface OwnerSeries {
  person_id: number | null
  name: string | null
  values: string[]
}

export interface OwnerTotal {
  person_id: number | null
  name: string | null
  total: string
}

export interface NetWorthTimeseries {
  months: string[]
  accounts: AccountOut[]
  series: { account_id: number; values: (string | null)[] }[]
  group_totals: Record<AccountGroup, string[]>
  net_worth: string[]
  mom_pct: (string | null)[]
  /** Snapshot notes aligned with months — the chart's annotation layer (user text). */
  notes: (string | null)[]
  /** Per-owner net worth, primary person first and Joint last — the "By owner" stack. */
  owner_series: OwnerSeries[]
  /** 2026-09-23 spec §K2 — aligned with `months` after the quarterly filter: the day each snapshot
   *  describes (null = unknown), its stored recorded date, and whether it is provisional.
   *  OPTIONAL like `NetWorthSummary.period`: fixtures written before keep compiling. */
  as_of?: (string | null)[]
  recorded_on?: (string | null)[]
  provisional?: boolean[]
}

export interface GroupSummary {
  group: AccountGroup
  total: string
  mom_delta: string | null
}

export interface NetWorthSummary {
  month: string | null
  net_worth: string | null
  mom_delta: string | null
  mom_pct: string | null
  groups: GroupSummary[]
  /** The latest snapshot split by owner instead of by group; empty with no snapshots. */
  owner_totals: OwnerTotal[]
  /** Which grain `mom_delta`/`mom_pct` compare (2026-09-09 audit item 23) — the tiles say
   *  "vs prior month" or "vs prior quarter" from this and never from their own guess.
   *  OPTIONAL for the reason `MoneyFlowTaxes.niit` documents: the live server always sends
   *  it, and a fixture written before this program keeps compiling. Absent reads as month. */
  period?: 'month' | 'quarter'
  /** 2026-09-23 spec §K2 — the viewed snapshot's date and standing, and the snapshot its delta
   *  compares with. Build the labels with utils/asOf.ts. OPTIONAL like `period`. */
  as_of?: string | null
  recorded_on?: string | null
  provisional?: boolean
  previous?: SnapshotStateOut | null
  days_since_previous?: number | null
}

/** Which months each hand-entered feed covers — ascending first-of-month ISO dates
 *  (GET /coverage, 2026-09-03 shell spec §7, extended by the 2026-09-04 honest-numbers
 *  spec §3). `spending` now lists ENTERED months only — a month with at least one non-zero
 *  amount OR a net-pay row; a month saved as all $0.00 with no net pay is `spending_empty`,
 *  and a month inside the balances window with no rows at all is `spending_missing`. The
 *  four added fields are OPTIONAL for the reason `MoneyFlowTaxes.niit` documents: the live
 *  server always sends them, and a fixture written before this program keeps compiling. */
export interface CoverageOut {
  review_months?: import('../api/monthReview').MonthReview[]
  default_month?: string | null
  adopted_on?: string | null
  eligible_spending?: string[]
  eligible_savings?: string[]
  balances: string[]
  spending: string[]
  net_pay: string[]
  /** Saved with every category $0.00 and no take-home. NOT windowed by the server (a
   *  zero-filled month outside the balances window is still on file), so a reader that
   *  NAMES one filters it — `insideBalancesWindow` in components/overview/freshness.ts. */
  spending_empty?: string[]
  /** Inside the window, no spending rows at all. */
  spending_missing?: string[]
  /** Inside the window, no monthly-cashflow row. */
  net_pay_missing?: string[]
  /** The newest month of each feed; `null` where that feed has none. */
  latest?: {
    balances: string | null
    spending: string | null
    net_pay: string | null
  }
  /** The monthly update's two parts, due and overdue (2026-09-23 spec §K3); null on an empty
   *  book. OPTIONAL for the same reason as the fields above. */
  time?: TimeStatusOut | null
}

/** A snapshot's date and standing (2026-09-23 spec §0.4(b)): `month` is its key — the balances
 *  on that 1st; `as_of` the day its figures describe (null = date unknown); `provisional` while it
 *  was recorded before its date or its month is still ahead. Build labels with utils/asOf.ts. */
export interface SnapshotStateOut {
  month: string
  as_of: string | null
  recorded_on: string | null
  provisional: boolean
}

/** An ended month's spending (spec §K3): saved DURING the month it is partial until saved again
 *  after it ends or confirmed complete; a take-home save never completes it. */
export type SpendingState = 'missing' | 'partial' | 'entered'

/** The balances part: the current month's balances, due on its 1st (spec §0.4(c)). */
export interface BalancesPartOut {
  month: string
  status: 'final' | 'provisional' | 'missing'
  due_on: string
  overdue_from: string
  overdue: boolean
  snapshot: SnapshotStateOut | null
}

/** An ended month's spending and take-home (spec §0.4(c)). "Due by" = the day before
 *  `overdue_from`. */
export interface FlowsPartOut {
  month: string
  spending: SpendingState
  spending_entered: boolean
  spending_saved_on: string | null
  take_home_entered: boolean
  due_on: string
  overdue_from: string
  overdue: boolean
}

/** GET /coverage `time` — what is due and overdue on the server's day (spec §0.4(c)). */
export interface TimeStatusOut {
  today: string
  current_month: string
  reminder_day: number
  current_snapshot: SnapshotStateOut | null
  previous_snapshot: SnapshotStateOut | null
  balances: BalancesPartOut
  /** Ended months whose spending is not entered or whose take-home is missing, newest first. */
  flows_due: FlowsPartOut[]
  /** Earlier months whose snapshot is still provisional, newest first (legacy months left out). */
  provisional_past: SnapshotStateOut[]
  /** EVERY snapshot month whose balances are provisional (snapshot_state's flag — recorded before
   *  their 1st, or the month still ahead), legacy months included, ascending: what the month ribbon
   *  hatches (2026-09-23 spec §T8). OPTIONAL, unlike its siblings: a payload from before the field
   *  (a replayed cache, an older fixture) lacks it, and the ribbon then falls back. */
  provisional_months?: string[]
  last_complete_month: string | null
}

export interface MonthBalances {
  month: string
  exists: boolean
  recorded_on: string | null
  notes: string | null
  balances: BalanceEntry[]
  /** 2026-09-23 spec §K2 — what the wizard's "Balances as of …" line reads. OPTIONAL. */
  as_of?: string | null
  provisional?: boolean
}

export interface MonthUpsertResult {
  month: string
  snapshot_created: boolean
  created: number
  updated: number
  unchanged: number
  /** The change batch this save wrote — null when nothing changed. */
  batch_id?: string | null
  /** 2026-09-04 honest-numbers spec §5: the parents the server DERIVED from the components
   *  in this payload (an account with components has no balance of its own). Echoed because
   *  the client deliberately does not send those rows — this is how it learns what landed.
   *  `BalanceEntry` and not a new shape: it is the same account_id/balance pair. */
  derived?: BalanceEntry[]
}

/** The `PUT /net-worth/months/{m}` body. `notes: null` CLEARS a saved note; an omitted
 *  `notes` leaves it alone. A parent account with components is derived server-side (spec
 *  §5) and must be LEFT OUT — a mismatching parent entry is refused with a 422. */
export interface MonthUpsert {
  recorded_on?: string
  notes?: string | null
  balances: BalanceEntry[]
}

/**
 * What a category's money IS (2026-09-04 honest-numbers spec §1). `living`: money that left
 * the household — food, housing, a loan payment you must fund each month. `tax`: an
 * income-tax payment made from take-home (the April bill, estimated payments); payroll
 * withholding is NOT here, it never reaches net pay. `transfer`: money that stayed yours —
 * a brokerage or savings deposit, extra principal — part of net worth, not spend.
 *
 * REQUIRED on the way out: the column is NOT NULL with a `'living'` server default, so every
 * row on the wire carries it. An optional field here would let a consumer quietly read a
 * missing kind as living and hide a wire bug behind a plausible number.
 */
export type CategoryKind = 'living' | 'tax' | 'transfer'

export interface CategoryOut {
  id: number
  name: string
  slug: string
  sort_order: number
  is_active: boolean
  kind: CategoryKind
}

export interface CategoryCreate {
  name: string
  /** Omitted = appended after the last category (2026-09-23 reorder spec §3.3). */
  sort_order?: number
  /** Omitted = `living`, the column's server default. */
  kind?: CategoryKind
}

export interface CategoryUpdate {
  name?: string
  sort_order?: number
  is_active?: boolean
  /** Applies to ALL history: every figure that reads it moves retroactively (spec §1, §6). */
  kind?: CategoryKind
}

export interface AmountEntry {
  category_id: number
  amount: string
}

export interface SpendingMatrix {
  cash_outflow?: string[]
  comparison_average?: (string | null)[]
  comparison_count?: number[]
  review_state?: import('../api/monthReview').ReviewState[]
  eligible_spending?: boolean[]
  eligible_savings?: boolean[]
  default_month?: string | null
  months: string[]
  categories: CategoryOut[]
  // budgets: the category's RESOLVED budget per month (greatest effective_month <= M,
  // spec §2), aligned with months; null = unbudgeted that month.
  series: { category_id: number; values: (string | null)[]; budgets: (string | null)[]; comparison_average?: (string | null)[]; comparison_count?: number[] }[]
  totals: string[]
  net_pay: (string | null)[]
  /** The CASH rate — (net pay − living spend − tax paid) ÷ net pay (2026-09-04
   *  honest-numbers spec §2). Same name, same arithmetic wherever every category is living. */
  savings_rate: (string | null)[]
  four_pct_rule: (string | null)[]
  /** Sum of the resolved category budgets per month; null when NO category has one. */
  total_budget: (string | null)[]
  // The honest-numbers additions (spec §2), each aligned with `months`. Optional for the
  // reason `MoneyFlowTaxes.niit` documents: the live server always sends them.
  living_total?: string[]
  tax_total?: string[]
  transfer_total?: string[]
  cash_savings?: (string | null)[]
  payroll_savings?: (string | null)[]
  total_savings?: (string | null)[]
  total_savings_rate?: (string | null)[]
}

export interface SpendingMonth {
  month: string
  exists: boolean
  net_pay: string | null
  /** Saved member amounts; absent/null for historical aggregate-only entries. */
  net_pay_by_person?: Record<number, string> | null
  amounts: AmountEntry[]
  /** Budgets RESOLVED for this month — only categories with one appear (wizard subtext). */
  budgets: AmountEntry[]
}

export interface CategoryBudgetEntry {
  effective_month: string
  /** null = the dated "budget ends here" marker (spec §2), not a missing value. */
  amount: string | null
}

// --- budgets seeded from averages (2026-09-07 spec §2) ---

export type BudgetProfile = 'dormant' | 'sparse' | 'fixed' | 'episodic' | 'variable'
export type BudgetSkipReason = 'kind' | 'dormant' | 'sparse'

/** One category's window figures and the seed the one-click action would write. Figures are
 *  null when there is nothing to compute (no rows in the window); `seed` is null with a
 *  `skip_reason` for a non-living kind, a dormant category or fewer than three months. */
export interface BudgetSuggestion {
  category_id: number
  profile: BudgetProfile
  months: number
  mean: string | null
  median: string | null
  latest: string | null
  latest_month: string | null
  cv: string | null
  seed: string | null
  skip_reason: BudgetSkipReason | null
}

export interface BudgetSuggestionsOut {
  /** The projection's window echo, reused; null when nothing is entered yet. */
  window: DerivedWindowOut | null
  suggestions: BudgetSuggestion[]
}

export interface BudgetSeedOut {
  effective_month: string
  window: DerivedWindowOut | null
  written: AmountEntry[]
  /** `unchanged`: the budget already resolved to the seed that month — nothing written. */
  skipped: { category_id: number; reason: BudgetSkipReason | 'unchanged' }[]
  /** The change batch; null when nothing changed (then there is no Undo to offer). */
  batch_id: string | null
}

export interface SpendingUpsertResult {
  month: string
  created: number
  updated: number
  unchanged: number
  net_pay_set: boolean
  /** Categories the body listed at $0.00 that had NO stored row for the month, and were
   *  therefore not written (2026-09-09 audit item 1) — a blank box, not an entry. Zero
   *  whenever `confirm_zero` is set, because that body means its zeros. */
  skipped_blank: number
  /** An explicit `net_pay: null` deleted the month's cashflow row (the blank-clears rider). */
  net_pay_cleared: boolean
  /** The change batch this save wrote — null when nothing changed. */
  batch_id?: string | null
}

/** The `PUT /spending/months/{m}` body (2026-09-04 honest-numbers spec §4). `net_pay` is
 *  tri-state: omitted leaves the saved value alone, a string upserts it, an explicit null
 *  CLEARS the month's cashflow row. `confirm_zero` is the wizard's "Record this month as $0"
 *  checkbox and nothing else — without it the server refuses an all-zero body with no
 *  take-home (422), which is what stops a balances-only visit from writing a month of
 *  implicit zeros that every chart would then read as a real month of spending nothing. */
export interface SpendingMonthUpsert {
  net_pay?: string | null
  net_pay_by_person?: Record<number, string> | null
  amounts: AmountEntry[]
  confirm_zero?: boolean
}

export interface YearRollup {
  year: number
  by_category: { category_id: number; total: string }[]
  total: string
  net_pay_total: string | null
  /** The CASH rate — (net pay − living spend − tax paid) ÷ net pay over the matched months
   *  (2026-09-04 honest-numbers spec §2). The name is unchanged, and so is the arithmetic
   *  wherever every category is living. */
  savings_rate: string | null
  // The honest-numbers additions (spec §2), all over MATCHED months. Optional for the
  // reason `MoneyFlowTaxes.niit` documents: the live server always sends them.
  living_total?: string
  tax_total?: string
  transfer_total?: string
  cash_savings?: string | null
  payroll_savings?: string | null
  total_savings?: string | null
  total_savings_rate?: string | null
  /** Months with BOTH entered spending and a net-pay row — the window every figure above
   *  was computed over. */
  months_matched?: number
}

export interface SpendingYearly {
  years: YearRollup[]
}

export type HoldingType = 'etf' | 'mutual_fund' | 'stock' | 'private'
export type TransactionType = 'buy' | 'sell' | 'split'
export type TransactionSource = 'import' | 'ui'
export type AllocationDimension = 'industry' | 'type' | 'account'

export interface SecurityOut {
  id: number
  ticker: string
  name: string
  industry: string | null
  holding_type: HoldingType
  is_manual_priced: boolean
  is_active: boolean
  annual_dividend: string | null
  ex_div_date: string | null
}

export interface SecurityCreate {
  ticker: string
  name: string
  industry?: string | null
  holding_type: HoldingType
  is_manual_priced?: boolean
  annual_dividend?: string | null
  ex_div_date?: string | null
}

export type SecurityUpdate = Partial<Omit<SecurityCreate, 'ticker'>> & {
  is_active?: boolean
}

export interface TransactionOut {
  id: number
  security_id: number
  account: string
  type: TransactionType
  txn_date: string | null
  shares: string
  price: string
  fees: string | null
  split_factor: string | null
  sort_index: number
  source: TransactionSource
  notes: string | null
}

export interface TransactionCreate {
  security_id: number
  account: string
  type: TransactionType
  txn_date?: string | null
  shares?: string | null
  price?: string | null
  fees?: string | null
  split_factor?: string | null
  notes?: string | null
}

export type TransactionUpdate = Partial<Omit<TransactionCreate, 'security_id'>>

/** One position whose figures a replay-order change moved (2026-09-23 reorder spec §3.2).
 *  The server quantizes before it answers — shares are 6-dp strings, money 2-dp strings —
 *  so the browser shows them as sent and never recomputes one. `warnings_added` holds only
 *  the lines the new order introduced. */
export interface PositionChange {
  security_id: number
  ticker: string
  account: string
  shares_before: string
  shares_after: string
  cost_basis_before: string
  cost_basis_after: string
  realized_gl_before: string
  realized_gl_after: string
  warnings_added: string[]
}

/** PUT /portfolio/transactions/order's answer: the rows the scope shows, in their new order,
 *  and every position whose figures changed, ordered by (ticker, account) — empty when a
 *  move re-folded nothing. */
export interface TransactionOrderOut {
  transactions: TransactionOut[]
  changed_positions: PositionChange[]
}

export interface DividendOut {
  id: number
  security_id: number
  account: string | null
  pay_date: string
  amount: string
  // Ownership: 'auto' rows belong to the refresh (rewritten every run inside its window,
  // and a delete comes back next run); 'manual' rows are the user's alone. The three
  // event fields are the auto path's provenance — always null on a manual row, and on
  // auto rows pay_date equals ex_date (Yahoo's chart feed carries no payment date).
  source: string
  ex_date: string | null
  per_share: string | null
  shares_held: string | null
  notes: string | null
}

export interface DividendCreate {
  security_id: number
  account?: string | null
  pay_date: string
  amount: string
  notes?: string | null
}

/**
 * The dividends PATCH body — createDividend's minus the immutable security_id, the same
 * formula TransactionUpdate applies above; `updateDividend` in src/api/portfolio.ts is
 * its consumer. (The server refuses an explicit null for amount/pay_date — 422 — so a
 * sparse caller may omit them but must not blank them.)
 */
export type DividendUpdate = Partial<Omit<DividendCreate, 'security_id'>>

export interface HoldingOut {
  security_id: number
  ticker: string
  name: string
  industry: string | null
  holding_type: HoldingType
  is_manual_priced: boolean
  shares: string
  avg_cost: string | null
  cost_basis: string
  price: string | null
  quoted_at: string | null
  price_source: 'yfinance' | 'manual' | null
  day_change_pct: string | null
  day_change_amount: string | null
  market_value: string | null
  weight_pct: string | null
  unrealized_gl: string | null
  unrealized_gl_pct: string | null
  realized_gl: string
  dividends_collected: string
  annual_dividend: string | null
  annual_income: string | null
  yield_pct: string | null
  yoc_pct: string | null
  xirr_pct: string | null
  accounts: string[]
  warnings: string[]
}

export interface HoldingsTotals {
  market_value: string
  cost_basis: string
  unrealized_gl: string
  unrealized_gl_pct: string | null
  day_change_amount: string | null
  day_change_pct: string | null
  realized_gl: string
  dividends_collected: string
  annual_income: string
  unpriced_count: number
}

export interface HoldingsResponse {
  /** OLDEST quote timestamp — the staleness clock ("Prices as of", attention strip). */
  as_of: string | null
  /** NEWEST quote timestamp — dates the performance chart's live ping. Never swap the
   * two: a stale manual quote in as_of would drag the ping behind the weekly series'
   * end and silently retire it. */
  latest_quote_at: string | null
  totals: HoldingsTotals
  holdings: HoldingOut[]
}

export interface AllocationSlice {
  key: string
  market_value: string
  weight_pct: string
  holdings: number
}

export interface AllocationResponse {
  by: AllocationDimension
  total_market_value: string
  slices: AllocationSlice[]
}

// GET /portfolio/history — parallel arrays (NetWorthTimeseries posture); index i across
// all five lists is one weekly imported point. sp500 is the sheet's baseline: the
// STARTING balance benchmarked into VOO shares. benchmark is the contribution-matched
// leg, derived server-side at read time — every inferred contribution buys VOO instead.
// Entries are Decimal strings wherever computable; all-null only when VOO has no bars.
export interface PortfolioHistory {
  dates: string[]
  market_value: string[]
  cost_basis: string[]
  sp500: string[]
  benchmark: (string | null)[]
}

// GET /portfolio/dividend-events — display-only historical ex-dividend feed (2026-08-28):
// provider-known dates and per-share amounts from BEFORE the auto-ingest's 370-day window
// (the ledger owns everything inside it). Deliberately NO dollar amount: shares held on an
// old ex-date are unknowable from the dateless imported book, so these annotate the
// performance chart and never join dividend_payments or any money figure.
export interface DividendEventOut {
  security_id: number
  ex_date: string
  per_share: string
}

export interface RealizedRow {
  security_id: number
  ticker: string
  name: string
  realized_gl: string
}

export interface RealizedResponse {
  total: string
  rows: RealizedRow[]
}

// GET /portfolio/accounts — the labels behind every transaction's and dividend's `account`
// string, with their owner. person_id null = JOINT (the net-worth convention, never
// "unknown": the migration backfilled every pre-existing label to the primary person).
// Labels are immutable this batch — they are the positions' identity.
export interface PortfolioAccountOut {
  id: number
  label: string
  person_id: number | null
}

// PATCH /portfolio/accounts/{id} — person_id ONLY, and always explicitly: an omitted key
// means "leave the owner alone" server-side, so retagging to joint must send null.
export interface PortfolioAccountUpdate {
  person_id: number | null
}

export interface RefreshResult {
  updated: string[]
  failed: Record<string, string>
  skipped_manual: string[]
  duration_ms: number
  dividends_ingested: number
}

// GET /prices/refresh-status — the persisted outcome of the most recent refresh run
// (manual or scheduled) plus the live scheduler's next fire.
export interface LastRefresh {
  at: string
  trigger: string
  updated: number
  failed: Record<string, string>
  skipped_manual: number
  history_appended: boolean
  // Optional, not required: a payload stored before the dividend feature shipped carries
  // none of these keys and the server echoes nulls for it (stale-deploy armor).
  dividends_ingested?: number | null
  dividends_removed?: number | null
  dividends_skipped_overlap?: number | null
}

export interface RefreshStatus {
  /** null before the first recorded run. */
  last: LastRefresh | null
  /** null when no scheduler is running (SCHEDULER_ENABLED=0). */
  next_run_at: string | null
}

// GET /system/status — the Settings System card's and the Overview snapshot's feed: the
// refresh-status shape (verbatim; one composition server-side) plus scheduler, database,
// backup and environment facts. PortfolioPage keeps reading /prices/refresh-status.
export interface SystemPricesStatus extends RefreshStatus {
  scheduler_running: boolean
}

export interface SystemDatabaseStatus {
  size_bytes: number
  /** null when the alembic_version table is absent or empty (create_all-built schemas). */
  alembic_head: string | null
}

export interface BackupStatus {
  last_success_at: string
  object_key: string
  /** du -h's human string ("1.2M") exactly as backup_db.sh recorded it — not bytes. */
  size: string
  /** Verify-phase fields (2026-09-03 data-lifecycle spec §8) — absent on markers an older
   *  script wrote; `verified === false` carries `verify_error`. */
  size_bytes?: number | null
  encrypted?: boolean | null
  retention_days?: number | null
  verified?: boolean | null
  verified_at?: string | null
  row_counts?: Record<string, number> | null
  verify_error?: string | null
}

export interface BackupRun {
  at: string
  ok: boolean
  /** The uploaded object key — absent on failed runs. */
  object?: string | null
  error?: string | null
  /** Absent on runs the script wrote before the verify phase. */
  verified?: boolean | null
}

export interface RefreshRun {
  at: string
  trigger: string
  updated: number
  failed_count: number
}

export interface SystemStatus {
  prices: SystemPricesStatus
  database: SystemDatabaseStatus
  /** null until backup_db.sh records its first marker (or while the row is malformed). */
  backup: BackupStatus | null
  /** Last-10 run trails, newest first. Optional, not required: a stale deploy's payload
   *  lacks them and must still parse (the LastRefresh armor); consumers `?? []`. */
  backup_runs?: BackupRun[]
  refresh_runs?: RefreshRun[]
  /** settings.environment verbatim — 'dev' | 'prod' in practice; never a reason to reject. */
  environment: string
}

export interface PricePoint {
  d: string
  c: string
}

// GET /prices/history/{ticker}?days= — daily closes, oldest first (the holding drill-in's
// chart feed; the sparklines endpoint is the weekly-downsampled cousin).
export interface PriceHistoryResponse {
  ticker: string
  points: PricePoint[]
}

// Partial: a held security with no bars is ABSENT (not []) — consumers must `?? []`
// (Task 12 review M1).
export type SparklinesResponse = Partial<Record<string, PricePoint[]>>

export interface LatestPriceOut {
  security_id: number
  price: string
  quoted_at: string
  source: 'yfinance' | 'manual'
}

// --- taxes ---
// Money, rates and effective rates are pydantic Decimals on the wire — JSON strings, at
// the quantum the router picked: inputs 4dp, bracket rates 4dp, thresholds 2dp, summary
// money 2dp, effective rates 6dp.

// How ONE year is filed, and which of a year's bracket tables a request means. Mirrors the
// backend's `FilingStatus` Literal (app/schemas/taxes.py), whose columns
// (`tax_years.filing_status`, `tax_brackets.filing_status`) are NOT NULL default 'single' —
// so every row that existed before the marriage migrations is a single filer and history is
// untouched.
export type FilingStatus = 'single' | 'married_joint' | 'married_separate'

export interface TaxYearOut {
  year: number
  notes: string | null
  filing_status: FilingStatus
  input_count: number
  bracket_count: number
}

/** What filing a year under one status would mean (2026-09-23 spec §W8) — the server's rules. */
export interface TaxStatusOption {
  status: FilingStatus
  label: string
  people: TaxPersonOut[]
  tables_missing: string[]
  computable: boolean
  /** Whose withholding the Will I owe? card would count under this status — the card's own
   *  rule; empty off the card's year. Optional on older payloads (none then moves). */
  withholding_people?: TaxPersonOut[]
  /** Whether the year may be filed under this status (2026-12-07 spec §5): not Single for a
   *  household married on Dec 31, not MFJ or MFS for one whose marriage date is after the year.
   *  Optional on older payloads — and absent means available. */
  available?: boolean
  /** The server's sentence for an unavailable status, shown under its disabled radio; null while
   *  available. */
  unavailable_reason?: string | null
}

export interface TaxStatusOptions {
  year: number
  current: FilingStatus
  options: TaxStatusOption[]
  /** Was the household married on Dec 31 of the year (2026-12-07 spec §4)? Optional on older
   *  payloads. */
  married_at_year_end?: boolean
  /** What decided it: the marriage date in Settings → Household, or — with none entered — the
   *  year's own status. */
  married_basis?: 'marriage_date' | 'filing_status'
}

// PATCH /taxes/years/{year} — the year row's one mutable field. Flipping it changes which
// bracket tables the engine walks, and therefore every figure on the page: the caller reloads
// the year afterwards. The Inputs columns follow whether the household was married on Dec 31
// (2026-12-07 spec §4, §9), which the status decides only while no marriage date is entered.
export interface TaxYearUpdate {
  filing_status: FilingStatus
}

// One person on a year's payload, in render order (primary first). Not the household roster
// as such: each list is narrowed by its own payload's rule, documented where it is used — the
// Inputs columns by the year-end marriage fact (2026-12-07 spec §9), a status option and a tax
// tables tab by the people that status' return covers.
export interface TaxPersonOut {
  id: number
  name: string
}

/**
 * Which BOX a tax input is entered through (the server's `tax_keys.unit_for`). Money is the
 * default and all but two of the rows; a count is a whole number of paychecks; a percent shows
 * 97.53% over a stored 0.9753 — the wire is always the fraction the engine multiplies by.
 */
export type TaxInputUnit = 'money' | 'count' | 'percent'

export interface TaxInputItemOut {
  key: string
  label: string
  sort_order: number
  is_derived: boolean
  // The entry unit for this key. Stamped on every item by the router, so it is never absent.
  unit: TaxInputUnit
  // Definition flag (`tax_input_definitions.is_per_person`): this key is stored once per
  // PERSON — salary, the W-2 family, 401k, HSA, pre-tax deductions and the two tracker-only
  // withholding keys — so the payload repeats the item once per person column. Household
  // keys (interest, dividends, itemized deductions, LTCG…) appear exactly once.
  is_per_person: boolean
  // WHICH column this item belongs to. Null for a household key, and also for a per-person
  // key on a database with no people roster — the pre-household spelling of "the primary".
  person_id: number | null
  // On a DERIVED key this is the computed figure for this column — the engine's own total,
  // never a stored row (2026-09-11 spec §1.5: the nine derived keys have no `tax_inputs`
  // rows at all) — and null when none of its components is entered in that column.
  value: string | null
  // The sheet's gray-cell formula for this key, when it has one, computed from THIS column's
  // own values. Advisory: the UI offers a chip, nothing is ever applied server-side.
  // Present-ness (not is_derived) is what a chip renders on. Always null on a derived key:
  // a computed total is shown, not offered.
  suggested: string | null
  // Where `suggested` came from when it is NOT this key's sheet formula. Always null since
  // 2026-12-07 (filing-status spec §9): the one source it ever named — "last year's", for the
  // deduction rows carried forward — moved with those rows to Tax tables (StatusFigure.last_year).
  // Still on the wire, so still in the type.
  suggestion_source: string | null
  // The server's human caption for a computed line ("Annual Salary ÷ 24"), null on an
  // editable one. Presentation owned by the code that owns the formula (tax_keys'
  // FORMULA_CAPTIONS), exactly as `label` and `unit` are — the browser never spells a
  // formula of its own, because it never runs one.
  formula: string | null
}

export interface TaxInputSectionOut {
  section: string
  items: TaxInputItemOut[]
}

export interface TaxInputsOut {
  year: number
  // The YEAR's own status (the year row's) — the tab the Deductions pointer opens in Tax tables.
  // The columns no longer follow it alone (2026-12-07 spec §9).
  filing_status: FilingStatus
  // The person columns, primary first: everyone on the roster when the household was married on
  // Dec 31 — MFS years too, so both returns can be filled — and the primary alone otherwise.
  // Empty on a roster-less database, which reproduces the pre-household payload exactly.
  people: TaxPersonOut[]
  sections: TaxInputSectionOut[]
  // Was the household married on Dec 31 of the year (spec §4)? The YEAR fact the columns follow,
  // and what the one-column hint asks. Optional: on a payload without it the year's status stands
  // in — married unless Single — as the server's own rule does when no marriage date is entered.
  married_at_year_end?: boolean
}

// One computed total, for one column. `person_id` is null on a household key and on a
// per-person key of a roster-less database — the same spelling `TaxInputItemOut` uses, so a
// response item addresses exactly one rendered cell.
export interface DerivedPreviewItemOut {
  key: string
  person_id: number | null
  value: string | null
}

// POST /taxes/years/{year}/inputs/preview — what the nine derived totals WOULD be if the
// body were saved. The body is the PUT's own shape, overlaid on the stored rows in memory:
// no write, no ChangeBatch, no change-log entry. Only the derived items come back, because
// everything else on the payload is what the caller just sent.
export interface DerivedPreviewOut {
  year: number
  filing_status: FilingStatus
  derived: DerivedPreviewItemOut[]
}

// One person-qualified write. `person_id` null on a per-person key means "the primary
// person" — which is what every client that predates this batch says by saying nothing.
export interface TaxInputRowIn {
  key: string
  person_id: number | null
  value: string | null
}

// PUT body — keys unknown to the definition table are a 422, and a null VALUE unsets
// (deletes) that stored input rather than storing a 0. `values` is the household/primary
// shorthand every shipped client sends; `rows` is its person-qualified form. The two are
// merged server-side, and the same (key, person) twice is a 422.
export interface TaxInputsUpdate {
  values: Record<string, string | null>
  rows?: TaxInputRowIn[]
}

export interface TaxBracketOut {
  bracket_index: number
  rate: string
  threshold: string
}

// The PUT element. `bracket_index` is renumbered server-side on every replace and a
// round-tripped one is ignored, so an edited TaxBracketOut VARIABLE can be handed straight
// back (a fresh object literal carrying bracket_index trips excess-property checking).
export interface TaxBracketIn {
  rate: string
  threshold: string
}

// One earner's own per-worker tables. Only social_security and disability may carry a person
// (the server's `tax_keys.PER_WORKER_JURISDICTIONS`), and a jurisdiction that person has no
// table for arrives as an EMPTY list — which is also what deletes one on the way back.
export interface PersonBracketsOut {
  person_id: number
  name: string
  jurisdictions: Record<string, TaxBracketOut[]>
}

// A Record, not a fixed key set: the six known jurisdictions are always present, and an
// importer-written extra one survives a read. `JURISDICTIONS` (src/api/taxes.ts) names the known
// six; the Tax tables editor draws them in its own sections' order and whatever else came back
// after them, read-only.
export interface TaxBracketsOut {
  year: number
  // WHICH status' tables these are. The GET defaults to 'single' rather than the year's own
  // status, so a caller that cares always names one.
  filing_status: FilingStatus
  // Every status this YEAR has at least one stored bracket row or deductions & credits figure
  // for, sorted — the editor's tab set, so an MFJ table entered ahead of the wedding stays
  // reachable from a year still filed single. A tab it leaves out wears "not set up", except the
  // tab on screen, which answers from its own payload.
  statuses_with_rows: FilingStatus[]
  // The DEFAULT tables: what everyone on the return walks unless they have their own.
  jurisdictions: Record<string, TaxBracketOut[]>
  // The roster a return under THIS payload's status covers — everybody under married-joint,
  // the primary alone under single and MFS. Empty on a roster-less database.
  people: TaxPersonOut[]
  // One entry per person above: the per-worker tables that earner walks INSTEAD of the
  // defaults. Always present, so a person with no table of their own is an entry of empty
  // lists rather than an absence.
  per_person: PersonBracketsOut[]
  // THIS status' deductions & credits for the year (2026-12-07 filing-status spec §10.2): always
  // the three, in STATUS_FIGURE_KEYS order (backend app/tax_keys.py), each with its stored value
  // and the same status' figure for the year before.
  figures: StatusFigure[]
  // Was the household married on Dec 31 of the year (spec §4)? A YEAR fact, the same on every
  // status' payload: it puts both married tabs in the editor (spec §10.1).
  married_at_year_end: boolean
}

// Per-jurisdiction FULL REPLACE within ONE status: a jurisdiction absent from the body is
// untouched, and so is every other status' copy of it; an empty array deletes that table.
// Unknown jurisdiction names are a 422.
export interface TaxBracketsUpdate {
  filing_status: FilingStatus
  jurisdictions: Record<string, TaxBracketIn[]>
  // WHOSE tables the body replaces: omitted or null is the year+status default, for everyone;
  // a person id is that earner's own copy, and then the body may name only social_security
  // and disability (422 otherwise, as is a person who is not on that status' return).
  person_id?: number | null
}

// Which cloned tables are usually right as they landed, and which need edits. Social
// Security's wage base and SDI's rate/cap are per-person parameters that do not move with
// filing status, so the copy IS the answer; federal, state, capital gains and Medicare's
// additional tier are per-return thresholds and only a starting shape. The classification is
// FIXED (a property of the tax code), not derived from what the source happened to hold.
export interface BracketCloneReviewFlags {
  verbatim_ok: string[]
  review: string[]
  // What the clone did to the DEDUCTIONS & CREDITS (2026-12-07 spec §10.3), which it copies from
  // the source year's Single figures into a status that has none: 'verbatim_ok' only for a year's
  // own Single figures into MFS (separate figures equal Single's), 'review' otherwise (joint
  // figures are normally twice Single's; another year's belong to that year), null — or absent,
  // from an older server — when it copied none.
  figures?: 'verbatim_ok' | 'review' | null
}

export interface TaxBracketsCloneOut extends TaxBracketsOut {
  review_flags: BracketCloneReviewFlags
}

// The three published figures that move with filing status (2026-12-07 filing-status spec §6.1):
// stored per (year, status) in their own table, never among the inputs. Mirrors the backend's
// STATUS_FIGURE_KEYS (app/tax_keys.py), whose order every payload keeps.
export type StatusFigureKey =
  | 'standard_deduction'
  | 'state_standard_deduction'
  | 'state_exemption_credits'

export interface StatusFigure {
  key: StatusFigureKey
  label: string
  // The stored figure for (year, this status), 4dp; null when none is stored.
  value: string | null
  // The same status' figure for the year before, 4dp — what the "last year's" chip offers an
  // empty box. Null when that year holds none.
  last_year: string | null
}

// PUT /taxes/years/{year}/figures. Only the keys named are touched, and null deletes that figure;
// an unknown key, a negative value or one past the money bound is a 422.
export interface StatusFiguresUpdate {
  filing_status: FilingStatus
  figures: Partial<Record<StatusFigureKey, string | null>>
}

export interface IncomeTaxOut {
  agi: string
  taxable_income: string
  tax: string
  effective_rate: string | null
}

// One earner's line of a per-worker payroll tax: their own wage base, their own cap (the
// capped base IS `taxable_wages` for Social Security) and which table they walked — 'own' is
// that person's stored table, 'default' the year's. Both names are null on a roster-less
// database, where the engine still reports the single bundle it synthesized.
export interface PersonWageTaxOut {
  person_id: number | null
  name: string | null
  w2_income: string
  taxable_wages: string
  tax: string
  effective_rate: string | null
  table: 'own' | 'default'
}

export interface WageTaxOut {
  w2_income: string
  taxable_wages: string
  tax: string
  effective_rate: string | null
  // The earners behind the total, in the engine's column order — social_security and
  // disability only (Medicare is household-wide by statute and carries none). OPTIONAL for
  // `brackets_missing_for_status`'s reason below: the pinned golden TaxSummaryOut fixtures
  // predate it, so a reader takes `?? []`.
  per_person?: PersonWageTaxOut[]
}

export interface CapitalGainsTaxOut {
  taxable_income: string // the ordinary income the gains stack on top of
  gains_amount: string
  tax: string
  effective_rate: string | null // null when there are no gains (the sheet's #DIV/0!)
}

export interface TaxTotalsOut {
  gross_income: string
  total_income: string
  total_tax: string
  take_home: string
  effective_rate: string | null
}

export interface TaxSummaryOut {
  year: number
  // Jurisdictions with NO bracket table for this year's filing status. Always empty for a
  // single-filer year (a partial single year has always computed, with per-jurisdiction
  // warnings, and stored history depends on that). Non-empty means the engine REFUSED to
  // compute rather than walk another status' thresholds — and then **every section below is
  // null on the wire**, so a reader must check this FIRST and never touch a figure.
  //
  // Typed optional rather than required on purpose: the field only started being reported
  // with the marriage batch, and requiring it would break the pinned golden `TaxSummaryOut`
  // fixtures in taxChartOptions.test.ts / overviewChartOptions.test.ts that predate it. The
  // sections stay non-nullable for the same reason — the trend feed keeps refusal years OUT
  // of `years` entirely (see `incomplete` below), so the ONLY payload that can carry nulls
  // is GET /years/{y}/summary, which SummaryPanel guards on this list.
  brackets_missing_for_status?: string[]
  federal: IncomeTaxOut
  state: IncomeTaxOut
  medicare: WageTaxOut
  social_security: WageTaxOut
  disability: WageTaxOut
  capital_gains: CapitalGainsTaxOut
  // NIIT (2026-08-31): capital_gains' wire shape — gains_amount is net investment
  // income, taxable_income the surcharged base. OPTIONAL for brackets_missing_for_status's
  // reason above: pinned fixtures predate the section, and an absent section reads as
  // zero everywhere it is charted.
  niit?: CapitalGainsTaxOut
  totals: TaxTotalsOut
  warnings: string[]
}

// A year the trend feed had to skip — named so the page can offer the fix.
export interface TaxIncompleteYearOut {
  year: number
  filing_status: FilingStatus
  brackets_missing_for_status: string[]
}

export interface TaxSummariesOut {
  years: TaxSummaryOut[]
  // Kept OUT of `years` on purpose: that list is consumed positionally by the chart builders
  // and a null-sectioned entry would be a landmine in every consumer. Optional here so the
  // repo's existing `{ years: [...] }` fixtures keep compiling; read it with `?? []`.
  incomplete?: TaxIncompleteYearOut[]
}

// --- taxes: filing-status comparison ---
// GET /taxes/years/{year}/filing-comparison (2026-12-07 filing-status spec §11): the year priced
// under each status it can use, from the same stored inputs. Money arrives as 2dp Decimal strings
// and is rendered verbatim — the browser takes no difference of its own.

/** One column's tax, line by line — summed over its returns. The state line is floored at 0 on
 *  every return (its credits are nonrefundable), so no line here is negative. */
export interface ComparisonLines {
  federal: string
  capital_gains: string
  niit: string
  state: string
  medicare: string
  social_security: string
  disability: string
}

/** One return behind a column: the joint return, or one person's separate (or Single) return. */
export interface ComparisonReturn {
  /** null on the joint return, and on a roster-less database's one return. */
  person_id: number | null
  name: string | null
  total_tax: string
  lines: ComparisonLines
  /** The federal line's AGI; it can be negative. */
  agi: string
  deduction_method: 'standard' | 'itemized'
  deduction_amount: string
}

/** One column: an option the year can be filed under, or the unmarried reference. */
export interface ComparisonScenario {
  filing_status: FilingStatus
  /** FILING_STATUS_LABELS[status]; the reference column is labelled by the client. */
  label: string
  role: 'option' | 'reference'
  /** The year's own status. */
  is_current: boolean
  /** Status-sensitive tables this status lacks, in the server's order: federal, state, medicare, capital_gains. */
  tables_missing: string[]
  /** Deductions & credits keys this status lacks. */
  figures_missing: string[]
  /** False when any table is missing: no totals at all. */
  computable: boolean
  /** False when anything is missing: the column takes no part in the recommendation. */
  comparable: boolean
  total_tax: string | null
  /** This total minus the recommended total; null without a recommendation or a total. Negative
   *  only on the reference (two Single returns cheaper: a marriage penalty). Can be set on a
   *  column that is not comparable (the reference with its figures missing); the view never
   *  shows it there. */
  difference: string | null
  lines: ComparisonLines | null
  deduction_rule: 'each_best' | 'both_standard' | 'both_itemized'
  returns: ComparisonReturn[]
  /** Sentences about this column, rendered verbatim: one per return whose state line was floored
   *  at 0 (on any column, the joint one included) and the capital-loss clamp on a separate return. */
  notes: string[]
  /** Engine warnings, de-duplicated across the column's returns; a spouse's separate return
   *  names only that spouse's own missing per-person inputs. */
  warnings: string[]
}

export interface FilingComparison {
  year: number
  /** The year's own STORED status: a plain string on the wire (an odd stored value is served
   *  rather than refused). Check it with isFilingStatus before labelling or linking it. */
  filing_status: string
  married_at_year_end: boolean
  /** What decided `married_at_year_end`: the marriage date, or the status when none is entered. */
  married_basis: 'marriage_date' | 'filing_status'
  marriage_date: string | null
  /** The cheaper of MFJ and MFS when both are comparable (a tie goes to MFJ); 'single' on an
   *  unmarried year; null otherwise. */
  recommended: FilingStatus | null
  /** Social Security / disability DEFAULT tables the year's own status lacks. Every column walks the year status' payroll, so the line is the same in every column — $0 for anyone without a table of their own. */
  payroll_tables_missing: string[]
  /** Married: [married_joint, married_separate, single (reference)]. Otherwise: [single]. */
  scenarios: ComparisonScenario[]
}

// --- taxes: what-if ---
// POST /taxes/what-if — a scenario run against a STORED year; nothing is written. The
// request halves mirror backend/app/schemas/taxes.py's WhatIfIn field-for-field (an
// omitted `price`/`sale_price` means "use the latest quote", and an omitted `term` means
// "long", with a warning when the lot's acquisition dates are unknown). Money and rates
// arrive as Decimal strings at the summary's own quanta — money 2dp, effective rates 6dp
// — and are rendered verbatim, never re-derived from the two summaries.

export interface SaleLegIn {
  security_id: number
  shares: string
  price?: string
  term?: 'long' | 'short'
}

export interface EsppSaleIn {
  lot_id: number
  sale_price?: string
  // 2026-12-06 spec §9: a slice of the lot (default: the whole lot), sold on a given day (default:
  // today in the current year, else Jan 1 of the what-if year — never earlier than today).
  shares?: string
  sale_date?: string
}

export interface WhatIfDelta {
  total_tax: string
  take_home: string
  federal_tax: string
  state_tax: string
  medicare_tax: string
  social_security_tax: string
  disability_tax: string
  capital_gains_tax: string
  // NIIT delta (2026-09-03 planning-sandboxes spec §13). OPTIONAL: pinned fixtures and the
  // assistant's compact result predate it; null when either summary has no NIIT block.
  niit_tax?: string | null
  // A fraction delta (scenario − baseline); null when either side has no rate at all.
  effective_rate: string | null
}

export interface ChangedInput {
  key: string
  label: string
  // In the key's own unit and precision (2026-09-23 spec §W10): money at cents, a count whole,
  // a percent as the 4dp FRACTION the engine multiplies by ("0.9753"). "0.00" / "0" when the
  // key had no stored row. Render through `inputUnits.figureText(unit, value)`.
  before: string
  after: string
  /** Optional on the wire's older payloads; absent reads as money. */
  unit?: TaxInputUnit
}

export interface SaleDetailOut {
  security_id: number
  ticker: string
  shares: string
  price: string
  proceeds: string
  cost_basis: string
  gain: string
  term: string
  warnings: string[]
}

export interface EsppSaleDetailOut {
  lot_id: number
  purchase_date: string
  shares: string
  sale_price: string
  proceeds: string
  ordinary_income: string
  capital_gain: string
  term: string
  disposition: string
  warnings: string[]
  // 2026-12-06 spec §9. OPTIONAL: a pre-batch payload has neither, and the legs table dashes them.
  sale_date?: string
  adjusted_basis?: string // price × shares + ordinary income — the basis Form 8949 reports
}

/**
 * A scenario's sales in CASH terms (2026-09-23 spec §W7) — present only when it sells
 * something. `tax_due` is the tax the SALES add (the overrides left out: it equals
 * `delta.total_tax` exactly when the scenario has none); `net_cash` = proceeds − tax due,
 * `after_tax_gain` = gain − tax due.
 */
export interface SaleSummary {
  proceeds: string
  gain: string
  tax_due: string
  net_cash: string
  after_tax_gain: string
}

export interface WhatIfOut {
  year: number
  baseline: TaxSummaryOut
  scenario: TaxSummaryOut
  delta: WhatIfDelta
  changed_inputs: ChangedInput[]
  sale_details: SaleDetailOut[]
  espp_sale_details: EsppSaleDetailOut[]
  warnings: string[]
  /** Null for an overrides-only scenario; optional on older payloads (§W7). */
  sale_summary?: SaleSummary | null
}

// --- taxes: the "Will I owe?" tracker ---
// GET /taxes/years/{year}/withholding — the CURRENT year only (any other year is a 422,
// even a stored one) and computed end to end at read time from paycheck profiles, RSU
// grants, employer prices and the bracket tables; nothing in it is persisted. Money is 2dp
// Decimal strings. Every input is a soft link that can break — a missing ticker, no bar
// behind a past vest, no current quote, an unschedulable grant, an unusable profile — and
// each break EXCLUDES that piece from the estimate and names itself in `warnings` rather
// than failing the read, so the warnings are part of the number, not decoration.

/** Withholding received so far vs the full-year estimate — the shape both legs below wear. */
export interface WithholdingLegOut {
  ytd: string
  projected: string
}

/**
 * One simulated leg's check grid, summed over its COUNTED checks (2026-09-23 spec §W1–§W2): a
 * grid check on or before the person's first paycheck profile pays nothing and is not counted.
 * `starts_on` is that first profile's date when it left checks out; `early_checks_note` is the
 * exact sentence `warnings` carries for it, shown beside the figure and kept out of the folded
 * notes by equality.
 */
export interface WithholdingGrid {
  role: 'primary' | 'partner'
  person_id: number | null
  name: string | null
  checks_elapsed: number
  checks_total: number
  first_check: string | null
  starts_on: string | null
  gross_projected: string
  trad_401k_projected: string
  roth_401k_projected: string
  hsa_projected: string
  early_checks_note: string | null
}

/** The one write the strip offers: the RSU row's chip, only when the figures differ. */
export interface ReconciliationApply {
  key: string
  person_id: number | null
  value: string
}

/** What a row's two figures were built from — null on the rows each does not describe. */
export interface ReconciliationFacts {
  typed_pay_periods: string | null
  typed_checkpoint: string | null
  projected_checks: number | null
  projected_from: string | null // the first counted check
  capped_at: string | null // 401(k) / HSA: the cap that stopped the projection
  future_vest_income: string | null // RSU: the not-yet-vested part at today's quote
  quote_tolerance: string | null // RSU: the income band that never flags
  reference_price: string | null // RSU: the flag's price (close on or before the 1st)
  reference_date: string | null // RSU: that close's date (null: the latest quote)
}

/**
 * One typed input against what the app's own records project (2026-09-23 spec §W3). `typed`
 * null = "not entered"; `tax_effect` is the liability with this projection laid over the
 * stored rows minus the typed liability (positive = more tax); `flagged` is |effect| > 250 —
 * for RSU, judged at the month's reference close inside a ±10 % band.
 */
export interface ReconciliationRow {
  key: 'salary' | 'trad_401k' | 'hsa' | 'rsu' | 'espp'
  person_id: number | null
  person_name: string | null
  label: string
  source: 'paycheck' | 'comp' | 'espp'
  typed: string | null
  typed_keys: string[]
  projected: string
  difference: string
  tax_effect: string
  flagged: boolean
  facts: ReconciliationFacts
  apply: ReconciliationApply | null
}

/** Your typed inputs against your records (§W3). Compute-only; the headline stays typed. */
export interface Reconciliation {
  rows: ReconciliationRow[]
  flagged_count: number
  liability_if_matched: string | null
  balance_if_matched: string | null // liability if matched − projected withholding
  flag_above: string
  notes: string[]
}

/** The partner's SIMULATED salary leg — the primary's leg shape plus its own check grid. */
export interface WithholdingPartnerLeg {
  ytd: string
  projected: string
  checks_elapsed: number
  checks_total: number
}

export interface WithholdingOut {
  year: number
  // 'single' | 'married_joint' | 'married_separate' — a plain string on the wire (the
  // backend validates it Python-side, like `group`), so the card compares rather than
  // switches on a union it would have to keep in lockstep.
  filing_status: string
  // The engine's liability for the year — the same figure TaxSummaryOut.totals.total_tax
  // carries, verbatim. NULL exactly when the engine REFUSED: a married year with no bracket
  // table for its filing status (see `brackets_missing_for_status`). The withholding legs
  // below are still real — they come from profiles, grants and prices — but there is
  // nothing honest to compare them against, and the card must say so rather than compare
  // against a zero.
  liability_total: string | null
  // The salary leg is all-in: the user's withholding_pct already carries its FICA, so no
  // salary-side FICA is added anywhere.
  salary: WithholdingLegOut
  vest: {
    // The vest BASE (fmv x shares) the two tax legs below were computed on — reported so
    // the card can show its own inputs.
    income_ytd: string
    income_projected: string
    supplemental_ytd: string
    supplemental_projected: string
    fica_ytd: string
    fica_projected: string
  }
  total: WithholdingLegOut
  // liability_total - total.projected: POSITIVE means "will owe", negative is a refund.
  // NULL whenever `liability_total` is — a subtraction with no minuend. Never read this
  // through a bare Number(): null would arrive as a confident 0, i.e. "dead even".
  balance_projected: string | null
  // Paychecks received / expected this year — the progress denominator for the salary leg.
  checks_elapsed: number
  checks_total: number
  // The partner leg — `partner_source` below says which of its two modes is in force.
  // NULL is a different silence from "0.00" in all three: `partner_wages` is null when this
  // year's return covers one person (single, MFS, or a household with no partner row) and
  // "0.00" when a partner is on the return with no W-2 entered; the two withheld fields are
  // null when nothing is stored — the state the server also warns about — and "0.00" only
  // when a zero was really entered.
  partner_wages: string | null
  partner_withheld_fed: string | null
  partner_withheld_state: string | null
  // 'simulated' exactly when the partner has a paycheck profile, 'entered' otherwise (the
  // 2026-08-26 fallback). In 'simulated' the two withheld fields above are still stored
  // facts on the wire, but they are money in no total and a warning says so.
  partner_source: string
  // Null in 'entered' mode: a leg that was never simulated has no figures, and '0.00'
  // would read as "simulated, and it came to nothing".
  partner_salary: WithholdingPartnerLeg | null
  // SIGNED. Positive is the under-withholding trap (each employer withholds the 0.9% surtax
  // only above $200k of its own wages; a joint return owes it above a lower combined
  // threshold), negative is over-withholding, "0.00" is one earner or no surtax tier.
  additional_medicare_gap: string
  // Jurisdictions with no bracket table for THIS filing status — a call to action, never a
  // silent zero. Non-empty is exactly the state in which the two fields above are null.
  brackets_missing_for_status: string[]
  // Null only when NEITHER statutory leg exists (no computable prior year AND the engine
  // refused this year). The prior-leg fields are null together when that leg is missing
  // (first year, refused prior year, or a prior total <= 0 — the last two warn).
  safe_harbor: WithholdingSafeHarbor | null
  // The per-jurisdiction split (2026-09-09 audit item 3). NULL when the profile in force on
  // some check of the year's grid carries no federal or no state rate — half a year's
  // federal figure is not a federal figure. Every field above keeps its combined meaning
  // either way.
  jurisdictions: {
    federal: WithholdingJurisdiction // income tax incl. capital gains and NIIT
    state: WithholdingJurisdiction // California
    payroll: WithholdingJurisdiction // medicare + social security + SDI, informational
  } | null
  warnings: string[]
  /** Each simulated leg's counted-check facts (2026-09-23 spec §W2); optional on older payloads. */
  grids?: WithholdingGrid[]
  /** Null when the engine refused the year; optional on older payloads (§W3, contract §0.4(f)). */
  reconciliation?: Reconciliation | null
}

/** The statutory harbor: the LESSER of the two legs, and which of them exist. */
export interface WithholdingSafeHarbor {
  prior_year: number | null
  prior_total_tax: string | null
  prior_agi: string | null // the AGI the statutory gate was tested against
  multiplier: string | null // 1.10 above the IRC 6654(d)(1)(C) AGI gate, 1.00 at/below
  threshold: string | null // prior_total_tax x multiplier
  prior_filing_status: string | null
  current_year_threshold: string | null // 90% of this year's liability; null on refusal
  effective_threshold: string // min of the legs that exist — `met` is judged on it
  met: boolean // projected withholding >= effective_threshold
}

/** One jurisdiction of the split: what it will owe, what will be withheld, what to do. */
export interface WithholdingJurisdiction {
  // Null together, exactly when the engine refused the year — the withheld figures are
  // still real, but there is nothing honest to compare them against.
  liability: string | null
  withheld_ytd: string
  withheld_projected: string
  balance: string | null // liability - withheld_projected; positive = will owe
  // max(balance, 0) over the checks still to come — "0.00" on a refund. NULL on the PAYROLL
  // leg always (FICA is not a W-4 line) and once the year's checks are spent.
  remedy_per_check: string | null
  safe_harbor: WithholdingSafeHarbor | null // null on payroll: FICA has no harbor
}

// --- espp ---
// espp_lots prices are 5dp (the one place in the app that is not 4dp), shares 4dp,
// period money 2dp, contribution_pct 9dp ("0.130000000"), modeler money 2dp and
// gain_pct 6dp. Modeler share COUNTS are Decimals too, so they arrive as strings ("78")
// even though the chain's INT() keeps them whole.

export interface EsppLotOut {
  id: number
  purchase_date: string
  qualifying_date: string
  shares: string
  subscription_price: string
  purchase_fmv: string
  purchase_price: string
  sold_date: string | null
  sold_price: string | null
  notes: string | null
  // --- computed (espp_calc.lot_metrics); the market fields are null when the
  // espp_ticker soft link dangles, or when a sold row is missing its price.
  // days_until_qualified is null for sold lots.
  cost_basis: string
  market_value: string | null
  gain_amount: string | null
  gain_pct: string | null
  qualified: boolean
  days_until_qualified: number | null
  is_sold: boolean
  // --- the anatomy (2026-09-07 spec §3.1). OPTIONAL on this side: a warm snapshot written
  // before this batch is a legal payload to paint from, and the strip and the lot chart treat
  // their absence as "not loaded yet" until the mount's own fetch lands.
  fmv_value?: string
  bargain_element?: string
  lookback_component?: string
  discount_component?: string
  appreciation?: string | null
  // Average paid per share over every lot bought up to and including this one, 5dp — the
  // price chart's stepped rule, never a tax basis. Null only for a stored zero-share chain.
  avg_paid_to_date?: string | null
  // --- the policy checks (2026-12-06 spec §2, §4). OPTIONAL like the anatomy above: a warm
  // snapshot from before the batch has none, and the page then lists no checks.
  // The first qualifying day the covering offering implies; null when no offering covers it.
  derived_qualifying_date?: string | null
  // The stored close on purchase_date, 5dp — set only when the stored FMV is more than half a
  // cent off it (espp_calc.lot_checks); null otherwise, or when the history does not reach it.
  suggested_fmv?: string | null
  warnings?: string[]
}

export interface EsppLotCreate {
  purchase_date: string
  // OMITTED on create = the server derives the first qualifying day from the covering offering
  // (2026-12-06 spec §2); a typed date earlier than that is a 422, a later one is kept.
  qualifying_date?: string
  shares: string
  subscription_price: string
  purchase_fmv: string
  // Omitted (or null) means "derive it" — the server prices the plan discount on the lower of
  // subscription_price and purchase_fmv, rounded UP to the cent (2026-12-06 spec §4).
  purchase_price?: string | null
  // The disposition pair must be set (or cleared) together.
  sold_date?: string | null
  sold_price?: string | null
  notes?: string | null
}

// PATCH: the NOT NULL columns take a value or are omitted — an explicit null on one of
// them is a server-side no-op, so it is not in the type. `purchase_price: null` is the
// exception that DOES mean something: re-derive the 85% default from the merged row.
// The sold pair and notes are nullable columns, where null really clears.
export type EsppLotUpdate = Partial<EsppLotCreate>

// The position totals (2026-09-07 spec §3.2): held and sold lots summed apart by the server.
// The held block's four quote-dependent fields are null as soon as one held lot is unpriced;
// gain_pct here is gain / cost (a money ratio), unlike EsppLotOut.gain_pct (a price ratio).
export interface EsppHeldTotals {
  lots: number
  shares: string
  cost_basis: string
  fmv_value: string
  market_value: string | null
  gain_amount: string | null
  gain_pct: string | null
  bargain_element: string
  lookback_component: string
  discount_component: string
  appreciation: string | null
  avg_paid: string | null
}

export interface EsppSoldTotals {
  lots: number
  shares: string
  cost_basis: string
  proceeds: string
  gain_amount: string
}

export interface EsppLotTotals {
  held: EsppHeldTotals
  sold: EsppSoldTotals
}

export interface EsppLotsResponse {
  // The quote the whole table was priced against. current_price/quoted_at are null at
  // every break in the soft link; espp_ticker itself is null only when the SETTING is
  // missing (a configured ticker echoes even if no security/price row exists).
  espp_ticker: string | null
  current_price: string | null
  quoted_at: string | null
  lots: EsppLotOut[]
  // OPTIONAL: absent on a warm snapshot from before this batch (the strip ghosts until the
  // mount's fetch lands).
  totals?: EsppLotTotals
  // 2026-12-06 spec §5 — the Summary banner's source. OPTIONAL: absent before the batch.
  reset_watch?: EsppResetWatchOut
}

export interface EsppOfferingOut {
  id: number
  offering_start: string
  // Numeric(14,5) — render verbatim (kind="plain" column), never formatCurrency's 2dp.
  subscription_price: string
  notes: string | null
  // --- the first-trading-day checks (2026-12-06 spec §3). OPTIONAL: absent before the batch.
  warnings?: string[]
  suggested_start?: string | null // the first trading day, when the stored start was not one
  // The close on the (suggested) grant date, 5dp — set only when the stored price is more than
  // half a cent off it (espp_calc.offering_checks).
  suggested_price?: string | null
}

export interface EsppOfferingCreate {
  offering_start: string
  subscription_price: string
  notes?: string | null
}

// offering_start / subscription_price are NOT NULL (value or omit); notes: null clears.
export type EsppOfferingUpdate = Partial<EsppOfferingCreate>

export interface EsppPeriodOut {
  id: number
  label: string
  period_start: string
  period_end: string
  semi_annual_base: string
  additional_payments: string
  contribution_pct: string // 9dp
  // --- the paycheck comparison (2026-12-06 spec §7), set only on a period that has not purchased.
  profile_pct?: string | null // 9dp: the ESPP participant's profile in force at period_start
  rate_warning?: string | null
}

export interface EsppPeriodCreate {
  label: string
  period_start: string
  period_end: string
  semi_annual_base: string
  additional_payments?: string
  contribution_pct: string
}

// Every stored column here is NOT NULL, so a field is either sent with a value or left
// out — an explicit null is a server-side no-op and has no place in the type.
export type EsppPeriodUpdate = Partial<EsppPeriodCreate>

// --- the price reset watch (2026-12-06 spec §5) and per-purchase FMV provenance (§6)

export type EsppFmvSource = 'lot' | 'close' | 'override' | 'quote'

// The next purchase's covering subscription price against the latest quote, when the quote is lower.
export interface EsppResetBelow {
  purchase_date: string
  subscription_price: string
  quote: string
  gap_pct: string // (subscription − quote) ÷ subscription, 6dp — a POSITIVE fraction
}

// One past purchase that closed below its subscription price with no offering starting after it.
export interface EsppResetSuggestion {
  after_purchase: string
  offering_start: string // the first trading day on or after the 1st of the next month
  subscription_price: string | null // that day's close; null when the history lacks it
}

export interface EsppResetWatchOut {
  below_subscription: EsppResetBelow | null
  suggested_offerings: EsppResetSuggestion[]
}

// One modeled row — a stored espp_periods row verbatim, or a derived slot-filler
// (stored=false, id=null) that materializes only when saved via POST /espp/periods.
export interface EsppModelerPeriod {
  id: number | null
  stored: boolean
  label: string
  period_start: string
  period_end: string
  semi_annual_base: string
  additional_payments: string
  contribution_pct: string // 9dp fraction
  // The price this row was chained at + provenance (offering_start null = quote/override).
  subscription_price: string
  offering_start: string | null
  // --- computed chain (espp_calc.run_modeler). The five cash figures are null ONLY on a recorded
  // purchase whose contributions were never stored (contribution_known false, spec §6).
  eligible_earnings: string
  contribution: string | null
  available: string | null
  purchase_price: string
  shares_before_limit: string
  unused_25k: string // remaining limit at the START of this period
  max_shares_25k: string
  over_limit: boolean
  shares: string
  cost: string | null
  carry_forward_out: string | null
  refund: string | null
  value_25k: string
  // --- per purchase since 2026-12-06 spec §6. OPTIONAL: a warm snapshot from before the batch
  // has none, and the table then prints the year's FMV with no provenance.
  purchase_fmv?: string // this row's own FMV, at its source's scale (a lot's 5dp, the quote's 4dp)
  fmv_source?: EsppFmvSource
  // A lot was bought inside this row's dates (period_start <= purchase date <= period_end): shares
  // and price are the lot's. A stored row keeps its stored period_end, which may FOLLOW the
  // purchase (a calendar end) — no field carries the purchase date itself.
  recorded?: boolean
  contribution_known?: boolean
  // A derived row — neither stored nor recorded — seeded from the latest stored period
  // (espp_calc.plan_year_rows marks every derived row, a slot-filler beside a stored one too).
  illustrative?: boolean
  subscription_source?: 'override' | 'offering' | 'latest_price' | 'assumed_reset'
}

export interface EsppModelerTotals {
  total_25k_value: string
  out_of_pocket_cost: string
  fmv_of_shares: string
  remaining_25k: string // 25000 - total_25k_value, for the gauge
  // 2026-09-07 spec §3.3 — the chain meter's labels and tiles. OPTIONAL: absent on a warm
  // snapshot from before this batch; the meter draws its contributions row only when present.
  total_shares?: string
  total_contribution?: string
  total_refund?: string
  // 2026-12-06 spec §6: false when a recorded purchase's contributions are unknown — the
  // contribution and refund totals then sum the known periods only.
  contributions_complete?: boolean
}

export interface EsppModelerOut {
  year: number
  espp_ticker: string | null
  // LEGACY (stale-tab armor): "params" iff both prices overridden, "mixed" when the rows' FMVs
  // came from different places. New UI reads the two source fields below.
  price_source: 'params' | 'latest_price' | 'mixed'
  subscription_source: 'override' | 'offering' | 'latest_price' | 'mixed'
  // A summary of the rows' own fmv_source: "mixed" also covers rows priced from lots or closes
  // alone (2026-12-06 spec §6) — the rows say which.
  fmv_source: 'override' | 'latest_price' | 'mixed'
  // Provenance, not data: null whenever no stored quote is behind the numbers.
  quoted_at: string | null
  // The override echo — null when offerings/quote drive per-period (blank knob = smart
  // default; the box is never seeded from this).
  subscription_price: string | null
  purchase_fmv: string
  carry_forward: string
  /** The plan discount these purchase prices were computed with (spec §1.5), a fraction. */
  discount_pct: string
  // Server-owned year-chip list (stored ∪ offering-covered ∪ {now, now+1}), sorted.
  available_years: number[]
  warnings: string[]
  periods: EsppModelerPeriod[]
  totals: EsppModelerTotals
  // 2026-12-06 spec §5. OPTIONAL: absent before the batch. The echo is true only when the
  // assumption was APPLIED — a typed subscription price prices every row, so it switches it off.
  assume_reset?: boolean
  reset_watch?: EsppResetWatchOut
}

// --- paycheck ---

/**
 * HSA coverage tier (2026-08-27 spec §3.2) — decides WHICH annual HSA cap applies to this
 * person, so it is per profile, not per household. Stored NOT NULL with server_default
 * 'self'; the backfill gave every pre-batch row 'self'.
 */
export type HsaCoverage = 'none' | 'self' | 'family'

export interface PaycheckProfileOut {
  id: number
  /** Whose profile this is (spec §3.1). NOT NULL server-side; legacy rows backfilled to
   *  the primary person, so this is always a real id, never null. */
  person_id: number
  effective_date: string
  annual_salary: string
  pay_periods_per_year: number
  // The five pcts are Numeric(10,9) — 9dp strings, e.g. "0.130000000".
  trad_401k_pct: string
  roth_401k_pct: string
  after_tax_401k_pct: string
  espp_pct: string
  withholding_pct: string
  dental_vision_per_check: string
  hsa_per_check: string
  hsa_coverage: HsaCoverage
  // The employer 401(k) match policy, per person and effective-dated (spec §2.1). Rates are
  // 9dp fractions ("1.000000000" = a full match); bands are dollars of elective deferral.
  // Zero bands mean "no match". NOT NULL server-side, server_default '0'.
  match_rate_1: string
  match_band_1: string
  match_rate_2: string
  match_band_2: string
  // The employer HSA policy, per person and effective-dated (2026-09-07 spec): a flat annual
  // deposit for the employee's own coverage plus a per-head add-on for each ADDITIONAL
  // covered individual. Money strings; zero means "no employer deposit". NOT NULL
  // server-side, server_default '0'.
  hsa_employer_annual: string
  hsa_employer_per_dependent: string
  hsa_dependents: number
  // The all-in `withholding_pct` split by jurisdiction (2026-09-09 audit item 3), each a 9dp
  // fraction of the same taxable base. NULL means "no figure from a paystub", NEVER 0%: the
  // Taxes card splits its balance only when BOTH are entered.
  fed_withholding_pct: string | null
  state_withholding_pct: string | null
  notes: string | null
  /** In force today (spec §2.3), the server's one rule. Absent on a pre-batch snapshot. */
  in_force?: boolean
}

/** `GET /paycheck/profiles` items (spec §2.3). The server stamps `in_force` on every ProfileOut
 *  route, but the LIST is where it is meaningful per person, so this type narrows the base's
 *  optional flag to required for the consumers that pick "the profile in force". */
export interface PaycheckProfileListItem extends PaycheckProfileOut {
  in_force: boolean
}

export interface PaycheckProfileCreate {
  effective_date: string
  annual_salary: string
  /** ABSENT = the primary person (spec §4.1's wire back-compat). The page omits it unless
   *  a partner chip is actually picked, which is what keeps the single-earner create
   *  byte-identical to the pre-batch one. */
  person_id?: number
  pay_periods_per_year?: number // the sheet's 24 (semi-monthly) is the default
  trad_401k_pct?: string
  roth_401k_pct?: string
  after_tax_401k_pct?: string
  espp_pct?: string
  withholding_pct?: string
  dental_vision_per_check?: string
  hsa_per_check?: string
  hsa_coverage?: HsaCoverage
  // The employer 401(k) match policy, per person and effective-dated (spec §2.1). Rates are
  // 9dp fractions ("1.000000000" = a full match); bands are dollars of elective deferral.
  // Zero bands mean "no match". NOT NULL server-side, server_default '0'.
  match_rate_1?: string
  match_band_1?: string
  match_rate_2?: string
  match_band_2?: string
  // The employer HSA policy, per person and effective-dated (2026-09-07 spec): a flat annual
  // deposit for the employee's own coverage plus a per-head add-on for each ADDITIONAL
  // covered individual. Money strings; zero means "no employer deposit". NOT NULL
  // server-side, server_default '0'.
  hsa_employer_annual?: string
  hsa_employer_per_dependent?: string
  hsa_dependents?: number
  // The withholding split (2026-09-09 audit item 3). These two are the only stored columns
  // besides `notes` whose explicit NULL really clears — a blank box means "no paystub
  // figure", and the form sends the whole row on both verbs.
  fed_withholding_pct?: string | null
  state_withholding_pct?: string | null
  notes?: string | null
}

// PATCH: every stored column except `notes` is NOT NULL, so those are sent with a value
// or omitted (an explicit null would be a server-side no-op). Only `notes: null` clears.
export type PaycheckProfileUpdate = Partial<PaycheckProfileCreate>

// One check in the sheet's waterfall order, plus the monthly roll-up. Every line is a
// 2dp display value of a full-precision chain, so the lines may not reconcile to
// `net_pay` by a cent — `net_pay` is the authoritative one, and none of these are ever
// re-derived on the client.
export interface PaycheckBreakdownOut {
  profile: PaycheckProfileOut
  gross: string
  trad_401k: string
  dental_vision: string
  hsa: string
  taxable: string
  withholding: string
  post_tax: string
  roth_401k: string
  after_tax_401k: string
  espp: string
  net_pay: string
  monthly_net: string
  /** This check's employer match — NOT a waterfall line: it is not part of the pay the
   *  eleven lines add up to (spec §2.3). */
  employer_match: string
  warnings: string[]
  pace: PaceItem[]
  /** Does THIS person's pace strip grade the household's stored ESPP purchases (2026-09-23
   *  spec §B1)? Absent on a payload from before that batch — read as true, today's behaviour. */
  espp_participant?: boolean
  /** The household's ESPP participants, primary first — whose plan the ESPP presets model. */
  espp_participants?: string[]
}

// --- paycheck: the "Try it" sandbox (POST /paycheck/preview, 2026-09-03 planning-sandboxes
// spec §13) ---
// Nothing is stored. `overrides` is the server's ProfileOverrides (extra keys 422): every
// field optional, in the WIRE vocabulary — fractions for the five pcts, money strings for
// the per-check amounts, the coverage tier as stored. The percent shift happens in
// SliderBox's box and nowhere else.

export interface PaycheckPreviewOverrides {
  annual_salary?: string
  pay_periods_per_year?: number
  trad_401k_pct?: string
  roth_401k_pct?: string
  after_tax_401k_pct?: string
  espp_pct?: string
  withholding_pct?: string
  dental_vision_per_check?: string
  hsa_per_check?: string
  hsa_coverage?: HsaCoverage
  match_rate_1?: string
  match_band_1?: string
  match_rate_2?: string
  match_band_2?: string
  hsa_employer_annual?: string
  hsa_employer_per_dependent?: string
  hsa_dependents?: number
}

export interface PaycheckPreviewIn {
  /** The base — the same two selectors GET /breakdown takes; both null = the primary's
   *  profile in force. */
  profile_id: number | null
  person_id: number | null
  overrides: PaycheckPreviewOverrides
}

/** The eleven waterfall lines plus `savings` (trad + Roth + after-tax + ESPP + HSA), each a
 *  2dp string; in a `delta` block each is the difference of two such figures. */
export interface PaycheckPreviewLines {
  gross: string
  trad_401k: string
  dental_vision: string
  hsa: string
  taxable: string
  withholding: string
  post_tax: string
  roth_401k: string
  after_tax_401k: string
  espp: string
  net_pay: string
  savings: string
}

export interface PaycheckPreviewBlock {
  baseline: PaycheckPreviewLines
  scenario: PaycheckPreviewLines
  delta: PaycheckPreviewLines
}

export interface PaycheckChangedField {
  key: keyof PaycheckPreviewOverrides
  label: string
  before: string
  after: string
}

export interface PaycheckPreviewOut {
  profile: PaycheckProfileOut
  per_check: PaycheckPreviewBlock
  monthly: PaycheckPreviewBlock
  annual: PaycheckPreviewBlock
  pace: { baseline: PaceItem[]; scenario: PaceItem[] }
  changed: PaycheckChangedField[]
  /** Scenario-side advisories only — the breakdown's own two sentences. */
  warnings: string[]
  /** PaycheckBreakdownOut's pair for the same person (2026-09-23 spec §B1). */
  espp_participant?: boolean
  espp_participants?: string[]
}

// --- comp ---
// A comp REVIEW is one employer "Total Pay" statement (2026-12-06 spec §4): it stores what the
// statement SAYS — in the statement's own units — and the server computes the rest on every read,
// including the checks of the statement against the grants. Grants store TODAY's units, because
// the vest engine vests grants.

export type GrantKind = 'new_hire' | 'refresh' | 'special'
export type ReviewCycle = 'standard' | 'accelerated' | 'off_cycle'
export type CheckStatus = 'match' | 'differs'
export type UnvestedCheckStatus = 'match' | 'differs' | 'incomplete'

/** One linked grant's RSU count against the statement's math (spec §4.3). Both counts are in
 *  today's units: the grant holds them, and the expectation is scaled by the review's split. */
export interface RsuCheckOut {
  grant_id: number
  label: string
  /** ceil(value ÷ conversion price) in statement units × the split factor — today's shares. */
  expected_shares: number
  shares: number
  status: CheckStatus
}

export interface UnvestedGrantOut {
  grant_id: number
  label: string
  unvested_shares: number
}

/** The statement's "total unvested" vs the dashboard's count on the same day (spec §4.3). */
export interface UnvestedCheckOut {
  as_of: string
  /** unvested_rsus × split_factor — today's units. */
  stated_shares: number
  dashboard_shares: number
  /** dashboard − stated. */
  difference: number
  /** 'incomplete' while any grant is left out of the sum: those are listed in `undated_grants`. */
  status: UnvestedCheckStatus
  by_grant: UnvestedGrantOut[]
  /** The grants left out: an undated one whose first vest is after the as-of day, named by its
   *  label (the fix is its grant date), or a hand-edited row the vest engine refuses, named
   *  "<label> (cannot be scheduled)" (the fix is its vesting). */
  undated_grants: string[]
}

export interface CompEventOut {
  id: number
  /** The review's name (unique) — "FY31 Focal". */
  label: string
  cycle: ReviewCycle
  level: string | null
  /** The calendar year the review took effect in — no longer unique: an accelerated focal can
   *  share its year with that year's standard one. */
  focal_year: number
  base_effective_date: string | null
  /** The equity effective date. */
  grant_date: string | null
  current_base: string
  new_base: string | null
  /** Statement units (pre-split when split_factor > 1). */
  unvested_rsus: string | null
  unvested_value: string | null
  unvested_as_of: string | null
  /** The focal grant's RSUs, statement units (specials excluded). */
  refresh_rsus: string | null
  /** The statement's conversion price, statement units. */
  grant_price: string | null
  /** 1 statement share = N shares today. */
  split_factor: number
  stated_annual_pay: string | null
  notes: string | null
  // --- computed (comp_calc.metrics): 2dp money, 6dp percentages, null wherever an input is
  // missing — and equity_delta_pct is also null on a zero denominator (nothing was unvested
  // before the review) or a ratio past 1e12.
  base_delta: string | null
  base_delta_pct: string | null
  /** = unvested_value, as stated (it already includes this review's grants). */
  unvested_equity: string | null
  /** The equity already on the table before this review: unvested_value − equity_delta, floored at 0. */
  unvested_before: string | null
  /** This review's new equity: its linked grants' values, specials included. */
  equity_delta: string | null
  equity_delta_pct: string | null
  /** (new_base ?? current_base) + the focal grants' value — specials are excluded, as the
   *  statement's own "Annual pay" excludes them. */
  annual_pay: string
  /** Against stated_annual_pay, within a dollar; null when the statement's figure is not entered. */
  annual_pay_status: CheckStatus | null
  // Total comp proxy = base + the stated unvested value. The "after" base is (new_base ??
  // current_base) — chart math deriving equity as tc_after - base must use that same selection
  // or a raise silently folds into the equity stack. The stated value already includes this
  // review's grants, so nothing is added on top of it (the old double count). Never null:
  // current_base is NOT NULL and every missing side contributes 0.
  tc_before: string
  tc_after: string
  /** The grants linked to this review (rsu_grants.comp_event_id). */
  grant_ids: number[]
  rsu_checks: RsuCheckOut[]
  unvested_check: UnvestedCheckOut | null
}

export interface CompEventCreate {
  /** Absent → "<focal_year> focal". */
  label?: string | null
  cycle?: ReviewCycle
  level?: string | null
  /** Absent → the year of base_effective_date; a 422 when both are missing. */
  focal_year?: number | null
  base_effective_date?: string | null
  grant_date?: string | null
  current_base: string
  new_base?: string | null
  unvested_rsus?: string | null
  unvested_value?: string | null
  unvested_as_of?: string | null
  refresh_rsus?: string | null
  grant_price?: string | null
  split_factor?: number
  stated_annual_pay?: string | null
  notes?: string | null
}

/** PATCH. Explicit nulls CLEAR the nullable columns (a raise that never happened, a grant that
 *  was withdrawn); label/cycle/focal_year/current_base/split_factor are NOT NULL, so a null there
 *  is a no-op. That split is the deliberate difference from EsppLotUpdate. */
export type CompEventUpdate = Partial<CompEventCreate>

// --- comp: RSU grants + the vesting schedule ---
// Grants store PARAMETERS only: vest rows are never persisted, so every read recomputes the
// schedule (a cliff, then step_pct per quarter) and the vested split moves on its own between
// reads. The grant carries its own schedule — its KIND is descriptive and implies none of it.
// Prices and percentages are 4dp Decimal strings — grant_price Numeric(14,4), cliff_pct and
// step_pct Numeric(7,4) in (0, 1] — while `shares` here is a whole-share INT, not a string,
// because the column is one (the seed candidates below are the exception).

export interface RsuGrantOut {
  id: number
  // Router-validated membership, exactly as AccountGroup/HoldingType narrow their own plain
  // String columns; anything else is a 422 on the way in.
  kind: GrantKind
  label: string // unique, <= 60 chars after trim — a duplicate is a 409
  focal_year: number | null
  shares: number
  grant_price: string
  first_vest_date: string
  cliff_pct: string
  step_pct: string
  // Shares-per-vest rounding: each vest floors the cumulative entitlement to a multiple of this,
  // and the final vest trues up. A grant made before a stock split vests in whole PRE-split
  // shares, so its quantum is the split factor (2026-12-06 spec §1); 1 = single shares.
  vest_quantum: number
  notes: string | null
  /** The equity effective date. */
  grant_date: string | null
  /** The statement's target value. */
  grant_value: string | null
  /** The broker's award ID — unique; a duplicate is a 409. */
  award_id: string | null
  /** The comp review this grant came from (ON DELETE SET NULL: deleting a review keeps it). */
  comp_event_id: number | null
  // --- computed (rsu_vesting), judged against the SERVER's day: never re-derive these on
  // the client, and never carry them across an edit — re-read the row instead.
  /** The grant's TERM in grid dates — a zero-share quarter still counts here. */
  vest_count: number
  vested_shares: number
  unvested_shares: number
  /** grant_date is still ahead: committed by the statement, not yet at the broker. */
  pending: boolean
  /** grant_value, else shares × grant_price (2dp). */
  value_at_grant: string | null
  /** Why the vest engine refuses this stored grant, in the server's words — always present,
   *  empty for every grant it can schedule. A refused grant still lists, with zero computed
   *  shares; these sentences are the reason. */
  warnings: string[]
}

// POST, and PATCH takes a Partial of it. The null split lands differently from CompEventCreate
// above: focal_year, notes, grant_date, grant_value, award_id and comp_event_id are the nullable
// columns, so only their explicit null CLEARS — on every other field a null is a server-side
// no-op (send a value or leave it out).
export interface RsuGrantCreate {
  kind: GrantKind
  label: string
  focal_year?: number | null
  shares: number
  grant_price: string
  first_vest_date: string
  cliff_pct: string
  /** Absent → "0.0625" (quarterly 6.25%). */
  step_pct?: string
  // Optional so older callers keep working: the server defaults an omitted value to 1.
  vest_quantum?: number
  notes?: string | null
  grant_date?: string | null
  grant_value?: string | null
  award_id?: string | null
  comp_event_id?: number | null
}

// PATCH, and the split is RsuGrantCreate's own (NOT CompEventUpdate's): kind, label, shares,
// grant_price, first_vest_date, cliff_pct, step_pct and vest_quantum are NOT NULL — send a value
// or omit, because an explicit null on one of them is a server-side no-op. The merged row is
// re-validated, so a PATCH gets a POST's rules and a delta body must still satisfy them.
export type RsuGrantUpdate = Partial<RsuGrantCreate>

// One tranche of one grant. A past vest is priced at the last stored close BEFORE its date — the
// prior trading day's close, the employer's taxable value (2026-12-06 spec §2.5); a future one is
// left unpriced here and valued at the latest quote by the tiles only. Both money fields are null
// when no such bar exists. A zero-share quarter (a small grant rounding to its quantum) is not a
// vest and is not in the list.
export interface VestOut {
  vest_date: string
  grant_id: number
  label: string
  shares: number
  fmv: string | null
  value: string | null // fmv x shares, 2dp
  /** The day of the close `fmv` is — so the UI can say "Dec 8 close". Null when unpriced or future. */
  fmv_date: string | null
  is_past: boolean
  /** The grid day a vest-date exception moved this vest from; null when it is on the grid. */
  moved_from: string | null
}

// One vest DATE across every grant — the table's summary row (2026-08-21 revision). Every
// past tranche on a day priced at the SAME close, so `fmv` is that one close (never an
// average) and `value` is close x summed shares — which can differ from the sum of the
// individually rounded tranche values by up to half a cent per tranche. Future days carry
// the latest quote x summed shares — an estimate, and `value_is_estimate` is how the row
// says so. Unpriced either way is null. The per-grant breakdown for a date is its `vests`
// entries.
export interface VestDayOut {
  vest_date: string
  is_past: boolean
  tranche_count: number
  shares: number
  fmv: string | null
  value: string | null
  value_is_estimate: boolean
  /** The grid day a vest-date exception moved this day from (spec §2.4). */
  moved_from: string | null
}

// A prefill for a comp review whose statement lists focal RSUs and a conversion price but has no
// linked grant yet — the chips above the grants form, never a row the server wrote. `shares` is
// refresh_rsus × split_factor at 4dp (a string, unlike the whole-share ints above); the grant
// writer is what enforces whole shares, so the chip's prefill has to land an integer in the box.
export interface SeedCandidateOut {
  comp_event_id: number
  review_label: string
  focal_year: number
  label: string
  kind: GrantKind
  shares: string
  /** The conversion price ÷ split_factor (4dp) — today's units. */
  grant_price: string
  /** The split factor: a pre-split grant vests in whole pre-split shares. */
  vest_quantum: number
  grant_date: string | null
  first_vest_date: string
}

// GET /comp/vesting-schedule — the whole Comp card set in one read-only payload, computed
// end to end. The ticker -> security -> quote/history chain is a soft link that breaks at any
// hop, so every price-dependent field is nullable and `warnings` names each break; a grant
// too broken to schedule is dropped from BOTH lists with a warning naming it.
export interface VestingScheduleOut {
  ticker: string | null
  latest_price: string | null
  quoted_at: string | null
  grants: RsuGrantOut[]
  vests: VestOut[] // chronological across grants, past and future together
  vest_days: VestDayOut[] // `vests` grouped by date — the table's rows (2026-08-21 revision)
  tiles: {
    next_vest: { vest_date: string; shares: number; est_value: string | null } | null
    unvested_shares: number
    unvested_value: string | null
    vested_this_year_shares: number
    // The PRICED SUBSET ONLY — a vest whose date has no stored close is in the share count
    // above and not in this figure. Null (not "0.00") when nothing vested this year could be
    // priced at all: those vests happened and their value is unknown, and a confident zero
    // would be a different claim.
    vested_this_year_income: string | null
  }
  seed_candidates: SeedCandidateOut[]
  // Informational only: a review's focal grants disagreeing with its statement is a hint, never
  // an error — the grant is the vesting truth. Kept apart from `warnings` so the UI can tone
  // them apart.
  drift_warnings: string[]
  warnings: string[]
}

// --- comp: vest-date exceptions (2026-12-06 spec §2.4) ---
// "The company vested on actual_date instead of the grid's scheduled_date": one row moves EVERY
// grant's tranche on that day, because a company vest day is shared by all grants.

export interface VestDateExceptionOut {
  id: number
  scheduled_date: string
  actual_date: string
  note: string | null
}

export interface VestDateExceptionCreate {
  scheduled_date: string
  actual_date: string
  note?: string | null
}

// PATCH: the two dates are NOT NULL (a null is a no-op); `note: null` clears.
export type VestDateExceptionUpdate = Partial<VestDateExceptionCreate>

// --- comp: recording a statement in one step (2026-12-06 spec §5) ---

export interface ReviewGrantIn {
  label: string
  kind: GrantKind
  /** Statement units. */
  shares: number
  grant_value?: string | null
  /** Null → the server suggests one. */
  first_vest_date?: string | null
  cliff_pct: string
  step_pct: string
  award_id?: string | null
  notes?: string | null
}

/** POST /comp/reviews and its /preview: the review's columns plus its grants (0–10). */
export interface ReviewIn extends CompEventCreate {
  grants: ReviewGrantIn[]
}

export interface VestPreviewOut {
  vest_date: string
  shares: number
}

export interface ReviewGrantPreviewOut {
  label: string
  kind: GrantKind
  /** Today's units — what Save will store. */
  shares: number
  grant_price: string
  vest_quantum: number
  first_vest_date: string
  /** Always the suggestion, even when a date was given — the form's "(suggested)" prefill. */
  suggested_first_vest_date: string
  /** Today's units; null without a stated value. */
  expected_shares: number | null
  shares_status: CheckStatus | null
  vest_count: number
  vests: VestPreviewOut[]
}

/** CompEventOut's computed half, as if the review were saved. */
export interface ReviewMetricsOut {
  base_delta: string | null
  base_delta_pct: string | null
  unvested_equity: string | null
  unvested_before: string | null
  equity_delta: string | null
  equity_delta_pct: string | null
  annual_pay: string
  annual_pay_status: CheckStatus | null
  tc_before: string
  tc_after: string
}

export interface ReviewPreviewOut {
  review: ReviewMetricsOut
  grants: ReviewGrantPreviewOut[]
  /** Existing grants plus these, as if saved. */
  unvested_check: UnvestedCheckOut | null
  /** What would block a save — a taken review name, grant name or award ID. Never a 409 here. */
  problems: string[]
}

export interface ReviewCreatedOut {
  event: CompEventOut
  grants: RsuGrantOut[]
}

// --- comp: the follow-ups a saved review implies (spec §5.4) ---

export interface PaycheckFollowUpOut {
  person_id: number
  person_name: string
  effective_date: string
  annual_salary: string
  /** A profile of that person already has this date AND salary. */
  exists: boolean
  /** That person's profile dated `effective_date`, whatever its salary; null when there is none.
   *  With `exists` false it is the profile to update — a POST of `body` would 409 on the date. */
  existing_profile_id: number | null
  /** That profile's annual salary — what an update overwrites; null exactly when
   *  `existing_profile_id` is. */
  existing_salary: string | null
  /** The person's profile in force on the effective date, copied with the new date and salary —
   *  ready for POST /paycheck/profiles as it stands. */
  body: PaycheckProfileCreate
}

export interface EsppFollowUpOut {
  period_id: number
  label: string
  start_date: string
  end_date: string
  /** The period's stored semi_annual_base. */
  current_base: string
  /** Eligible pay over the window with the raise from its effective date. */
  suggested_base: string
  contribution_pct: string
}

export interface ReviewFollowUpsOut {
  paycheck: PaycheckFollowUpOut | null
  espp_periods: EsppFollowUpOut[]
  /** The year whose tax inputs the raise moves — they stay manual, so this is a link, not a write. */
  tax_year: number | null
}

// --- calendar ---

export type CalendarEventType =
  | 'rsu_vest'
  | 'espp_purchase'
  | 'espp_qualify'
  | 'ex_dividend'
  | 'payday'
  | 'offering_start'
  | 'tax_deadline'
  | 'update_due'
  | 'custom'
  | 'card_fee'
  | 'card_credit'
  | 'card_anniversary'
  // 2026-12-06 ESPP policy spec §10: derived, "about" dates — ten days before each purchase, and the
  // 14th of the month before each period starts.
  | 'espp_withdrawal'
  | 'espp_enrollment'

/** The seven derived families plus custom — the eight chip palette slots (2026-09-03
 *  calendar spec §7). */
export type CalendarSource =
  | 'rsu'
  | 'espp'
  | 'dividend'
  | 'payroll'
  | 'tax'
  | 'card'
  | 'ritual'
  | 'custom'
export type CalendarDirection = 'in' | 'out' | 'neutral'
/** stored fact · stored parameter · quote or model */
export type CalendarBasis = 'confirmed' | 'scheduled' | 'estimated'
export type CalendarRecurrence = 'none' | 'weekly' | 'monthly' | 'yearly'

export interface CalendarItem {
  label: string
  amount: string | null
  person_id: number | null
  detail: string | null
}

// One forward-looking event with money (2026-09-03 calendar spec §6). `key` is
// "<source>:<entity_ref>:<date>" — stable identity, the ICS UID stem, the overrides
// handle. Same-day vests and paydays arrive FOLDED: one event, constituents in `items`.
export interface CalendarEvent {
  date: string // ISO YYYY-MM-DD
  type: CalendarEventType
  source: CalendarSource
  key: string
  entity_ref: string
  label: string // full sentence: drawer, list, ICS SUMMARY
  short_label: string // ≤ 24 chars for the chip
  detail: string | null
  amount: string | null // 2dp decimal string; null = unknowable, never 0
  direction: CalendarDirection
  basis: CalendarBasis
  items: CalendarItem[]
  href: string | null // null for custom events — they have no page
  id: number | null // custom rows only, the edit/delete handle
  /** Custom rows only. When not null the server has stamped " — <name>" onto `label`;
   *  anything that re-saves the row strips it first (calendarView.stripPersonSuffix). */
  person_id: number | null
  /** Custom rows that recur: the series the edit form must round-trip. */
  recurrence: CalendarRecurrence | null
  until: string | null
  series_start: string | null
  // --- the user's overlay (spec §13)
  done: boolean
  hidden: boolean
  note: string | null
  amount_overridden: boolean
}

export interface SourceHealth {
  source: CalendarSource
  status: 'ok' | 'partial' | 'off'
  note: string | null
}

/** One month's living-cost estimate (2026-09-23 spec §B2): the day-to-day spending dated events
 *  never include. `budget` = the living budgets in force that month; `average` = the Spending
 *  page's "Previous 12 months" living average over `months_in_average` eligible months. A month
 *  with neither is ABSENT from the list, never a zero. */
export interface CalendarLiving {
  month: string
  amount: string
  basis: 'budget' | 'average'
  months_in_average: number | null
}

export interface CalendarResponse {
  events: CalendarEvent[]
  sources: SourceHealth[]
  /** The employer quote every vest estimate rides (ISO datetime), or null. */
  quote_as_of: string | null
  /** Every month the window touches that has a living-cost estimate (2026-09-23 spec §B2).
   *  Absent on a payload from before that batch, which reads as "no estimate". */
  living?: CalendarLiving[]
}

// POST/PATCH body — full replace (the form always submits every field).
export interface CustomEventBody {
  date: string
  label: string
  detail: string | null
  /** null = household. */
  person_id: number | null
  amount: string | null
  direction: CalendarDirection
  recurrence: CalendarRecurrence
  /** Inclusive series end; only with a recurrence. */
  until: string | null
}

export interface CustomEventOut {
  id: number
  date: string
  /** As STORED — unstamped. The suffix is composed by GET /calendar, never persisted. */
  label: string
  detail: string | null
  person_id: number | null
  amount: string | null
  direction: CalendarDirection
  recurrence: CalendarRecurrence
  until: string | null
}

/** PUT /calendar/overrides/{key} — full replace. */
export interface CalendarOverrideBody {
  done: boolean
  hidden: boolean
  note: string | null
  amount: string | null
}

export interface CalendarOverrideOut extends CalendarOverrideBody {
  key: string
}

/** One subscription credential (GET/POST /calendar/feed-tokens). The plaintext token rides
 *  ONLY on the POST answer (`FeedTokenCreated`) — never on a list. */
export interface FeedTokenOut {
  id: number
  label: string
  created_at: string
  last_used_at: string | null
}

export interface FeedTokenCreated extends FeedTokenOut {
  token: string
}

// --- projection ---
// GET /projection — the FIRE modeler (the ESPP modeler's shape: knobs as query params,
// the echo is what the page's form seeds from). Money 2dp; rates 6dp when a param was
// quantized, verbatim seeds otherwise ("0.05" / "0.04").

/** One resolved retirement (GET /projection?retire=<person_id>:<YYYY-MM>, 2026-08-28
 *  spec §4.3). `month` is a first-of-month ISO date on the projection's own axis;
 *  `monthly_drop` is that person's take-home from the paycheck profile in force at
 *  request time — today's figure, not a projection of it. */
export interface RetirementEcho {
  person_id: number
  name: string
  month: string
  monthly_drop: string
}

/** One earner's monthly payroll-deducted savings (401(k) traditional/Roth/after-tax, ESPP,
 *  HSA) from the paycheck profile in force. */
export interface PayrollSavingOut {
  person_id: number
  name: string
  monthly: string
  employer_monthly: string
}

/** How a DERIVED monthly contribution was built (2026-09-03): cash savings — the trailing
 *  mean of (net pay − spend) — plus every earner's payroll deductions. Null when the knob
 *  was typed. */
export interface ContributionBreakdownOut {
  cash: string
  payroll: string
  employer: string
  total: string
  by_person: PayrollSavingOut[]
}

/** The window the data-derived knobs were computed over (2026-09-04 honest-numbers spec §3):
 *  the trailing months that are BOTH entered and paid. `from`/`to` are first-of-month ISO
 *  dates, `months` the count. A mean with no window named is a number the reader must trust. */
export interface DerivedWindowOut {
  from: string
  to: string
  months: number
}

/** One stretch of the plan between retirement months (2026-09-23 spec §R2). `monthly_contribution`
 *  is in the start month's dollars (the engine escalates it); `take_home_monthly` is the working
 *  earners' take-home, partly-retired phases only. */
export interface PhaseOut {
  from_month: string
  kind: 'working' | 'partly_retired' | 'retired'
  working_person_ids: number[]
  monthly_contribution: string
  monthly_withdrawal: string | null
  take_home_monthly: string | null
}

/** The withdrawal after the last retirement: annual spend each year, in today's dollars. */
export interface DrawdownOut {
  start_month: string
  annual_withdrawal: string
}

/** Does the money last through the plan-until year (2026-09-23 spec §R3)? From the same simulation
 *  as the FI dates; every figure null with `reason` when no withdrawal is modelled, and the
 *  probability block null with volatility 0 (the constant-return month alone speaks then). */
export interface MoneyLastsOut {
  plan_until: number
  probability: string | null
  verdict: 'on_track' | 'borderline' | 'at_risk' | null
  lasts_until_p10: string | null
  horizon_end: string
  deterministic_depleted_month: string | null
  reason: string | null
}

export interface VestYearOut {
  year: number
  gross: string
  after_withholding: string
}

/** Scheduled RSU vests (2026-09-23 spec §R4) — figures computed even when `included` is false, so
 *  the toggle can say what they would add; `excluded_reason` when nothing could be priced. */
export interface VestsOut {
  included: boolean
  price: string | null
  price_as_of: string | null
  withholding_rate: string
  next_12_months: string | null
  by_year: VestYearOut[]
  stops: string | null
  excluded_reason: string | null
}

export interface ProjectionOut {
  starting_balance: string
  /** The snapshot month the starting balance came from. */
  base_month: string
  /** The projection's t0 — the current calendar month. */
  start_month: string
  annual_return: string
  monthly_contribution: string
  annual_spend: string | null
  swr_pct: string
  years: number
  fi_target: string | null
  fi_ratio: string | null
  fi_month: string | null
  coast_fi_month: string | null
  // Parallel arrays: index i across all three is one month.
  months: string[]
  projected: string[]
  coast: string[]
  warnings: string[]
  // Monte Carlo. The three assumption echoes name what the run actually used, and a live
  // server always sends them (absent knobs default server-side) — they stay NULLABLE for
  // a stale backend, which the page reads as "no placeholder". `bands` and the probability
  // block are null whenever volatility was an explicit 0 (the fan's off switch).
  volatility: string | null
  inflation: string | null
  contribution_growth: string | null
  /** Keys "p10"/"p25"/"p50"/"p75"/"p90"; each list is parallel to `months`. */
  bands: Record<string, string[]> | null
  fi_probability: string | null
  fi_month_p10: string | null
  fi_month_p50: string | null
  fi_month_p90: string | null
  /** Echoed retirements, sorted by month. `[]` from a live server with no `retire`
   *  param; null/absent from a backend older than the dual-career batch — the `bands`
   *  posture, so every reader takes it as `?? []`. */
  retirements: RetirementEcho[] | null
  /** Present when the contribution was DERIVED, null when it was typed; absent from a
   *  backend older than 2026-09-03 — readers take it as `?? null`. */
  contribution_breakdown?: ContributionBreakdownOut | null
  /** The window `annual_spend` and the contribution's cash half were derived over. Null when
   *  nothing could be derived; absent from a backend older than 2026-09-04 — readers take it
   *  as `?? null`, the `bands` posture. */
  derived_window?: DerivedWindowOut | null
  /** 12 × the active living categories' budgets resolved for `start_month` (2026-09-07
   *  budget-seed spec §4) — the knobs card's "Use my budgets" preset. Null without budgets;
   *  absent from an older backend, read as `?? null`. */
  budget_annual_spend?: string | null
  budget_month?: string | null
  // 2026-09-23 correctness spec §R2–§R5. All optional: the `projection:default` snapshot cache
  // and pins replay payloads from before them, so readers take each as `?? null` / `?? []`.
  /** The date the starting balance describes (null = unknown), its recorded date, and whether it
   *  was recorded before its month began (§R5). */
  base_as_of?: string | null
  base_recorded_on?: string | null
  base_provisional?: boolean
  phases?: PhaseOut[]
  drawdown?: DrawdownOut | null
  /** The year the money has to last through, resolved, and where it came from (§R3). */
  plan_until?: number | null
  plan_until_source?: 'knob' | 'setting' | 'default' | null
  /** The Horizon (years) KNOB the run resolved (2026-09-24 re-review): `years` is the horizon it RAN,
   *  lengthened to reach the plan-until year, but the simulated paths are drawn on this one's
   *  months — send `years` back from here, never from the lengthened echo. */
  base_years?: number | null
  money_lasts?: MoneyLastsOut | null
  vests?: VestsOut | null
}

// --- import (mirrors backend/app/importer/report.py) ---

export interface ImportEntityCounts {
  creates: number
  updates: number
  skips: number
  deletes: number
}

export interface ImportSheetReport {
  entities: Record<string, ImportEntityCounts>
  warnings: string[]
  errors: string[]
  samples: string[]
  samples_truncated: number
}

// sheets always carries all nine keys (report.SHEET_KEYS), even when a sheet is clean.
export interface ImportReport {
  dry_run: boolean
  applied: boolean
  sheets: Record<string, ImportSheetReport>
  /** The restore point an apply saved before its first write (2026-09-23 spec §B3). Set
   *  whenever the apply got past the parse — `applied` false included, when an applier then
   *  reported errors and rolled back (the point was saved first and stays either way). null on
   *  a dry run, and when parse errors stopped the import before anything was saved. Absent on
   *  a report from before that batch. */
  restore_point?: string | null
}

// --- app settings ---

export interface AppSettingsOut {
  swr_pct: string
  espp_ticker: string | null
  price_refresh_cron: string
  /** Day of month (1–28) the monthly-update reminder lands on (2026-09-03 calendar spec §12). */
  calendar_update_due_day: number
  /** The plan's ESPP purchase discount as a plain-notation FRACTION ("0.15"), like swr_pct
   *  (2026-09-06 spec §1.5). 0.15 is the §423 ceiling and the server's fallback. */
  espp_discount_pct: string
  /** "Plan until (year)" — the Projection's lasting default (2026-09-23 spec §R11); null = unset.
   *  Optional for a server from before it. In the PUT an explicit null CLEARS it. */
  plan_until_year?: number | null
}

// PUT is PARTIAL (spec §3.5): the server reads it with exclude_unset, so an ABSENT key leaves
// the stored value and only a key that is actually sent is written. Three cards therefore
// write this endpoint while each sends nothing but its own fields — a card must never send
// null for a field it does not show, which would clear it. An explicit null for espp_ticker
// is the one deliberate exception: it is how the ticker is cleared, and it survives
// JSON.stringify where an undefined would be dropped and read as "keep".
export type AppSettingsUpdate = Partial<AppSettingsOut>

// --- overview: money flow ---
// GET /overview/money-flow?year= (2026-08-25 spec §5) — one server-composed, reconciled
// year; all money 2dp Decimal strings. Conservation is structural: the five sources sum
// to gross_income (other_income balances), and taxes.total + pre_tax_savings +
// take_home_cash + retained_equity == gross_income (retained_equity is the residual) —
// at 2dp the paycheck sankey's ±$0.01 reconciliation drift is tolerated.

/** One earner's slice of the salary source node. */
export interface MoneyFlowPersonSalary {
  name: string
  amount: string
}

export interface MoneyFlowSources {
  salary_and_bonus: string
  rsu_vests: string
  espp: string
  investment_income: string
  /** BALANCING node: engine gross minus the four named sources (1099 income, employer
   * HSA, w2_other, stored-total drift). A negative here made renderable false. */
  other_income: string
  /** EMPTY = today's single `Salary & bonus` node. Two or more entries (primary first)
   *  split it per earner and sum to `salary_and_bonus`, which stays the household total. */
  salary_people: MoneyFlowPersonSalary[]
}

export interface MoneyFlowTaxes {
  total: string
  federal: string
  state: string
  medicare: string
  social_security: string
  disability: string
  capital_gains: string
  // Optional for the same fixture reason; the server always sends it.
  niit?: string
}

export interface MoneyFlowCategory {
  name: string
  amount: string
}

export interface MoneyFlowOut {
  year: number
  /** Years with any stored tax inputs — the card's chip row. */
  available_years: number[]
  /** false + reason: render the SERVER's sentence verbatim instead of a chart. */
  renderable: boolean
  reason: string | null
  warnings: string[]
  sources: MoneyFlowSources
  gross_income: string
  taxes: MoneyFlowTaxes
  pre_tax_savings: string
  take_home_cash: string
  /** The take-home of the year's UNENTERED months, estimated as the mean of the entered ones
   *  × the number missing; '0.00' once all twelve are entered (2026-09-04 honest-numbers spec
   *  §3). The server has already subtracted it from `retained_equity`, so conservation still
   *  holds with this node in the chart. Optional for the reason `MoneyFlowTaxes.niit`
   *  documents: the live server always sends it. */
  take_home_pending?: string
  /** How many of the year's twelve months have net pay entered. */
  take_home_months_entered?: number
  /** Residual: gross − taxes − pre-tax − take-home (≈ vest shares kept + ESPP + timing). */
  retained_equity: string
  /** Top-7 by the MATCHED months' sum, biggest first, positive-only (2026-09-23 spec §C1). The
   *  card folds `category_totals` by the Spending page's own set instead (§C2). */
  categories: MoneyFlowCategory[]
  /** The folded positive remainder; null when nothing folded. */
  other_spend: string | null
  /** What the fold draws: the matched months' positive category totals. */
  total_spend: string
  /** SIGNED: the YTD card's cash saved over the matched months (take-home and spending both
   *  entered) — `take_home_matched + refunds − total_spend`. Negative draws a red Drawdown. */
  saved: string
  // The rest are the §C1 window fields — optional, as `niit` is: an older payload lacks them.
  /** Take-home of the matched months: the spending fan's funding. */
  take_home_matched?: string
  /** Minus the net-negative category totals — money back, an explicit inflow beside take-home. */
  refunds?: string
  matched_months?: string[]
  /** The months `take_home_pending` estimates (no take-home entered). */
  take_home_pending_months?: string[]
  /** Take-home of months with no spending: a named terminal node, not part of Saved. */
  take_home_unmatched?: string
  take_home_unmatched_months?: string[]
  /** Spending months with no take-home (the month in progress): left out, named in the footer. */
  spending_unmatched_months?: string[]
  spending_unmatched_total?: string
  /** Every living and tax category's matched-month total — transfers excluded (they stay yours,
   *  as the YTD card's cash saved has it) — signed, exact zeros omitted, biggest first. */
  category_totals?: MoneyFlowCategoryTotal[]
  /** The book's first take-home month; pending months before it predate tracking. */
  tracking_start?: string | null
}

/** One category over the money flow's matched months (2026-09-23 spec §C1). */
export interface MoneyFlowCategoryTotal {
  category_id: number
  name: string
  /** The kinds cash saved subtracts; a transfer is never listed. */
  kind: 'living' | 'tax'
  amount: string
}

// --- credit cards (2026-08-25 spec §2/§3) -----------------------------------------------

export type RewardsCurrency = 'cash' | 'points' | 'miles'

/** When a recurring credit resets (2026-09-03 calendar spec §6): the calendar year (Jan 1)
 *  or the card's opened_on anniversary. The calendar dates its reset event by this. */
export type CardCreditResetCadence = 'calendar' | 'anniversary'

export interface CardCreditOut {
  id: number
  label: string
  annual_value: string
  counts: boolean
  reset_cadence: CardCreditResetCadence
}

export interface CardCreditIn {
  label: string
  annual_value: string
  counts: boolean
  reset_cadence: CardCreditResetCadence
}

export interface CreditLimitEventOut {
  id: number
  effective_date: string
  limit_amount: string
  note: string | null
}

export interface CreditLimitEventIn {
  effective_date: string
  limit_amount: string
  note: string | null
}

export interface CreditCardOut {
  id: number
  name: string
  slug: string
  annual_fee: string
  rewards_currency: RewardsCurrency
  point_value_cents: string
  /** Owner; null = JOINT (either spouse can hold the card). Never "unknown": the migration
   *  backfilled every pre-existing card to the primary person. */
  person_id: number | null
  primary_holder: string | null
  authorized_users: string | null
  opened_on: string | null
  is_active: boolean
  account_id: number | null
  notes: string | null
  sort_order: number
  credits: CardCreditOut[]
  /** Latest limit event's amount; null when no events yet. */
  current_limit: string | null
  limit_events: CreditLimitEventOut[]
}

/** POST and PATCH body — full object, house style. */
export interface CreditCardIn {
  name: string
  annual_fee: string
  rewards_currency: RewardsCurrency
  point_value_cents: string
  person_id: number | null
  primary_holder: string | null
  authorized_users: string | null
  opened_on: string | null
  is_active: boolean
  account_id: number | null
  notes: string | null
  /** Omitted or null: a create appends after the last card; an edit keeps the stored
   *  value — the list's drag owns it (2026-09-23 reorder spec §3.3). */
  sort_order?: number | null
}

export interface RewardCategoryOut {
  id: number
  name: string
  slug: string
  sort_order: number
  is_active: boolean
  /** Manual annual-spend override; null = derive from the mapping (or unweighted). */
  annual_spend: string | null
  spending_category_id: number | null
  pinned_card_id: number | null
}

export interface RewardCategoryCreate {
  name: string
  /** Omitted = appended after the last row (2026-09-23 reorder spec §3.3). */
  sort_order?: number
  annual_spend?: string | null
  spending_category_id?: number | null
  pinned_card_id?: number | null
}

/** PATCH semantics: omitted = untouched; explicit null CLEARS a nullable column
 *  (annual_spend / spending_category_id / pinned_card_id). name/sort_order/is_active
 *  ignore null (NOT NULL columns). */
export interface RewardCategoryUpdate {
  name?: string
  sort_order?: number
  is_active?: boolean
  annual_spend?: string | null
  spending_category_id?: number | null
  pinned_card_id?: number | null
}

export interface RewardRateOut {
  id: number
  card_id: number
  category_id: number
  multiplier: string
  note: string | null
  monthly_cap: string | null
}

/** Bulk matrix save row. multiplier null DELETES the cell (back to N/A). */
export interface RewardRatePut {
  card_id: number
  category_id: number
  multiplier: string | null
  note: string | null
  monthly_cap: string | null
}

// --- household (2026-08-26 spec §5.1) ---

export interface PersonOut {
  id: number
  name: string
  /** Exactly one row carries it, database-enforced; the API never lets it change. */
  is_primary: boolean
}

export interface HouseholdOut {
  people: PersonOut[]
  marriage_date: string | null
}

export interface MarriageDateOut {
  marriage_date: string | null
}

// --- contribution limits ---

// The five DEFINITIONS always ride back, in the server's display order; `value` is null
// until the user enters that year's figure. The app ships no IRS numbers of its own
// (2026-08-27 spec §2), so null here means "not entered", never "zero".
export interface LimitItemOut {
  key: string
  label: string
  value: string | null
}

export interface LimitsOut {
  year: number
  items: LimitItemOut[]
}

// A PARTIAL map: an omitted key is left alone, an explicit null DELETES the year's row
// (back to "not entered") — the category-budgets tri-state.
export interface LimitsUpdate {
  values: Record<string, string | null>
}

/** One half of the ESPP purchase-year window (spec §1.3). `amount` is the server's figure;
 *  `source` says whether the user typed it or the paydays implied it. */
export interface PaceHalf {
  label: string
  start: string
  end: string
  amount: string
  source: 'entered' | 'estimated'
  /** How an ESTIMATED half was reached. Null on an entered one — a figure the user typed
   *  was not approximated from anything, so it has no basis to name. */
  basis: 'paydays' | 'months' | null
}

// One contribution line annualized from the profile in force, against the year's entered
// cap. `limit`/`ratio` are null together when nothing has been entered for that key —
// the strip then links to Settings rather than drawing a fabricated 100 %.
// The 2026-09-06 fields are OPTIONAL, not required-nullable: a warm snapshot written before
// that batch is a legal payload for this page to paint from.
export interface PaceItem {
  key: string
  label: string
  annualized: string
  limit: string | null
  ratio: string | null // 4dp fraction, e.g. "0.9500" — the tone was judged on THIS value
  tone: 'ok' | 'warn' | 'over'
  /** What `annualized` holds: a full-year projection, or the purchase-year window's total. */
  measure?: 'annualized' | 'window'
  /** ESPP only: the most contribution dollars the §423 cap buys at the plan discount. */
  soft_limit?: string | null
  soft_ratio?: string | null // 4dp — the tone and the printed percentage follow THIS one
  /** ESPP only (2026-12-06 spec §8): what the practical cap assumed — today's quote, when it is
   *  below the subscription price, or the subscription price. */
  soft_limit_basis?: 'quote' | 'subscription' | null
  window_label?: string | null
  halves?: PaceHalf[] | null
  /** Always null since 2026-09-23 spec §W1 — nothing borrows a profile any more. */
  backfilled_from?: string | null
  /** The first profile's date when paydays on or before it were left out (§W1). */
  starts_on?: string | null
  projected_full_year?: string | null
  projected_excess?: string | null
  /** ESPP only: the percentage the projection used, a 9dp fraction ("0.120000000"). */
  current_rate?: string | null
  /** 415(c) only: the employer match already inside `annualized` (spec §2.3). */
  employer_match?: string | null
  /** HSA only: the year's employer deposit already inside `annualized` (2026-09-07 spec). */
  employer_hsa?: string | null
  /** What is already behind today, against `annualized`'s projected year end (spec §2.6).
   *  Null/absent on a row the server did not walk — a pre-batch snapshot, or a pure caller —
   *  and the panel then draws exactly the one-figure meter it always drew. */
  so_far?: string | null
  /** The window's TAIL (2026-09-09 audit item 5): the paychecks left this year and the gross
   *  they pay. On every row the server walked, because it is one walk. */
  remaining_checks?: number | null
  remaining_gross?: string | null
  /** 401(k) elective row: the TOTAL rate (traditional + Roth, a 9dp fraction) over those
   *  remaining checks that lands exactly on the cap, given what has already gone in. 0 means
   *  there is no room left; null means the question has no answer here — nothing walked, no
   *  cap entered, or no paydays left. A client may SUBTRACT its own Roth rate from this; no
   *  other arithmetic on a limit belongs on this side of the wire. */
  to_cap_rate?: string | null
  /** The HSA row's twin, in per-check dollars: the EMPLOYEE amount that lands on the cap,
   *  with the employer's whole-year deposit already reserved out of it. */
  to_cap_per_check?: string | null
}

// --- assistant (2026-09-01 spec §3–§5) ---

export interface AssistantKeyStatus {
  configured: boolean
  source: 'env' | 'override' | null
}

export interface AssistantSettingsOut {
  key: AssistantKeyStatus
  default_model: string
}

// Tri-state api_key (the marriage-date rider): absent = unchanged, null = clear the
// override, string = set.
export interface AssistantSettingsUpdate {
  api_key?: string | null
  default_model?: string
}

export interface AssistantModelOut {
  key: string
  label: string
  available: boolean
  supports_tools: boolean
  default: boolean
  /** The live catalog id this registry key resolved to ("nvidia/…"), or null when the probe
   *  never got that far. Shown in the Settings probe list so a real-key verification can see
   *  WHAT matched, not just that something did. */
  catalog_id: string | null
}

export interface AssistantModelsOut {
  configured: boolean
  key_source: 'env' | 'override' | null
  // true = the catalog answered; false = key rejected/unreachable; null = no key.
  key_ok: boolean | null
  checked_at: string | null
  models: AssistantModelOut[]
}

// What the drawer snapshots at send time: the route, its URL params, and whatever the
// page published through useAssistantView.
export interface AssistantContextIn {
  route: string
  selection?: import('./metrics').ExplainSelectionRequest
  search: Record<string, string>
  // A list value is a repeated url param (`?whatif=a&whatif=b`), which `search` cannot
  // carry — URLSearchParams keeps only the last (2026-09-09 audit item 8).
  view: Record<string, string | number | string[] | null>
}

export interface AssistantPreviewSection {
  name: string
  rows: number
}

export interface AssistantPreviewOut {
  sections: AssistantPreviewSection[]
}

// --- data lifecycle (2026-09-03 spec §7–§11) ---

export interface RestoreSchema {
  snapshot_head: string | null
  server_head: string | null
  compatible: boolean
}

export interface RestoreTableDiff {
  current: number
  incoming: number
  /** Same canonical CSV sha256 on both sides. */
  identical: boolean
}

// POST /import/snapshot[?dry_run=] and /import/snapshot/stored/{name}.
export interface RestoreReport {
  dry_run: boolean
  applied: boolean
  /** The snapshot's own export instant — the Restore card asks for its DATE to be typed. */
  exported_at: string | null
  schema: RestoreSchema
  tables: Record<string, RestoreTableDiff>
  preserved_settings: string[]
  warnings: string[]
  errors: string[]
  restore_point: string | null
  batch_id: string | null
  run_id: number | null
}

// GET/POST /system/snapshots — the nightly stored ZIPs, newest first.
export interface SnapshotEntry {
  name: string
  at: string
  size_bytes: number
  alembic_head: string | null
  /** Head equals this server's — the only entries the Restore card offers to apply. */
  restorable: boolean
  /** Which list the file belongs to (2026-09-23 spec §B3): a stored snapshot (nightly or
   *  Snapshot now) or a restore point saved before a restore or import. Absent on a pre-batch
   *  payload, which only ever listed snapshots. */
  kind?: 'snapshot' | 'restore_point'
}

export type ChangeSource = 'ui' | 'import' | 'restore' | 'scheduler' | 'repair' | 'undo'
export type RunKind = 'import_xlsx' | 'restore' | 'snapshot' | 'restore_point' | 'undo'

export interface ActivityBatch {
  type: 'batch'
  batch_id: string
  at: string
  source: ChangeSource
  actor: string | null
  label: string
  month: string | null
  rows: number
  undoable: boolean
  undone_by: string | null
}

export interface ActivityRun {
  type: 'run'
  run_id: number
  at: string
  kind: RunKind
  ok: boolean
  dry_run: boolean
  filename: string | null
  size_bytes: number | null
  has_report: boolean
}

export type ActivityEntry = ActivityBatch | ActivityRun

// GET /activity?limit=&before= — batches and runs interleaved, newest first.
export interface ActivityPage {
  entries: ActivityEntry[]
  next_before: string | null
}

// GET /activity/runs/{id} — the stored report verbatim; narrow on run.kind.
export interface ActivityRunDetail {
  run: ActivityRun
  report: Record<string, unknown> | null
}

export interface PrefEntry {
  value: unknown
  updated_at: string
}

// GET/PATCH /prefs — registered keys only, absent when unset.
export interface PrefsOut {
  prefs: Record<string, PrefEntry>
}

export type HealthSeverity = 'ok' | 'info' | 'warn' | 'error'

export interface HealthFix {
  kind: 'link' | 'action'
  label: string
  to?: string | null
  /** 'delete_spending_month' (one per month in the check's `months`) | 'snapshot_now'.
   *  ('rewrite_itemized_deduction' went with the stored itemized total — 2026-09-11 spec
   *  §1.4: a computed line has nothing to rewrite.) */
  action?: string | null
}

export interface HealthCheck {
  id: string
  severity: HealthSeverity
  title: string
  detail: string
  count: number
  months: string[]
  /** The TAX YEARS a check is about, where it is about years rather than months. */
  years: number[]
  fix: HealthFix | null
}

// GET /system/health
export interface HealthOut {
  checked_at: string
  checks: HealthCheck[]
}
