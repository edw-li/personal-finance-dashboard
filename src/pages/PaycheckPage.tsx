import { ArrowRight, PanelRightClose, PanelRightOpen } from 'lucide-react'
import { todayIso } from '../utils/months'
import BusyButton from '../components/feedback/BusyButton'
import { SaveButton } from '../components/feedback/SaveButton'
import { SaveStatus } from '../components/feedback/SaveStatus'
import { blurActiveInside } from '../components/feedback/reveal'
import { useDeleteWithUndo } from '../components/feedback/useDeleteWithUndo'
import { FormAddSlot, FormInsetClose, FormInsetDiscard } from '../components/feedback/FormAddSlot'
import { useFormDialog } from '../components/feedback/useFormDialog'
import Dialog from '../components/dialog/Dialog'
import { useLatest } from '../components/reorder/useLatest'
import { useRecordFeedback } from '../components/portfolio/useRecordFeedback'
import { LocalSectionNav, LocalSectionPanel, useLocalSections } from '../components/shell/LocalSections'
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useArrivalValue } from '../components/useArrivalParam'
import { ApiError, describeLoadFailures, errorDetail } from '../api/client'
import {
  createProfile,
  deleteProfile,
  fetchBreakdown,
  fetchProfiles,
  updateProfile,
} from '../api/paycheck'
import { fetchHousehold } from '../api/household'
import { getSnapshot, setSnapshot } from '../api/snapshotCache'
import AmountInput from '../components/AmountInput'
import ChartCard from '../components/ChartCard'
import { useChartLink, type ChartLink } from '../components/useChartLink'
import { SELECTION_UNITS } from '../charts/selectionUnits'
import InfoHint from '../components/InfoHint'
import RowActions from '../components/RowActions'
import Disclosure from '../components/Disclosure'
import { useScrollEdges } from '../components/useScrollEdges'
import { prefersReducedMotion } from '../components/useReducedMotion'
import PacePanel from '../components/paycheck/PacePanel'
import type { ApplySeed } from '../components/paycheck/paycheckScenario'
import {
  DEDUCTION_COLORS,
  type PaycheckLine,
  paycheckSankeyCsv,
  paycheckSankeyOption,
} from '../components/paycheck/paycheckSankeyOptions'
import TryItPanel from '../components/paycheck/TryItPanel'
import Feed, { FeedBanner } from '../components/shell/Feed'
import PageFrame from '../components/shell/PageFrame'
import ScopeBar, { HOUSEHOLD_SNAPSHOT } from '../components/shell/ScopeBar'
import { FEED_SKELETON } from '../components/skeletonMetrics'
import { useScope } from '../components/shell/useScope'
import StatTile from '../components/StatTile'
import { GhostTile } from '../components/PageSkeleton'
import { useAssistantView } from '../components/assistant/viewState'
import { metricReceipt } from '../utils/metricReceipt'
import type {
  HouseholdOut,
  HsaCoverage,
  PaycheckBreakdownOut,
  PaycheckProfileCreate,
  PaycheckProfileOut,
} from '../types/api'
import { compareDecimals } from '../sandbox/decimal'
import { canonicalAmount, isAmount } from '../utils/amount'
import { formatCurrency, formatCurrencyWhole, formatDate, formatPct } from '../utils/format'
import { shiftPoint } from '../utils/percent'
import { ESPP_RATE_ADVISORY, ESPP_RATE_RANGE, isPlanRate } from '../utils/espp'
import '../components/panels.css'
import '../theme/refined.css'
import './PaycheckPage.css'

// The router's own bounds (app/api/paycheck.py MIN_PAY_PERIODS/MAX_PAY_PERIODS) — refuse a
// typo here rather than spending a request on the 422 that says the same thing. This is
// THE divide-by-zero guard: gross = annual_salary / pay_periods_per_year.
const MIN_PAY_PERIODS = 1
const MAX_PAY_PERIODS = 366
// The sheet's semi-monthly cadence, and the router's own default for a create.
const DEFAULT_PAY_PERIODS = '24'

// ── Breakdown ───────────────────────────────────────────────────────────────────────────

/**
 * The eleven lines of one check, in the sheet's own order, as a definition list: each
 * label is the term and the server's figure is its definition.
 *
 * Every line is a 2dp display value of a full-precision chain, so they do NOT reconcile to
 * `net_pay` by a cent (4486.26 - 236.16 - 865.93 = 3384.17 against a net of 3384.16).
 * `net_pay` is the authoritative one, which is why nothing here is ever added up on this
 * side of the wire (global rule 9).
 */
const WATERFALL: {
  key: PaycheckLine
  label: string
}[] = [
    { key: 'gross', label: 'Gross' },
    { key: 'trad_401k', label: 'Traditional 401(k)' },
    { key: 'dental_vision', label: 'Dental & vision' },
    { key: 'hsa', label: 'HSA' },
    { key: 'taxable', label: 'Taxable' },
    { key: 'withholding', label: 'Withholding' },
    { key: 'post_tax', label: 'Post-tax' },
    { key: 'roth_401k', label: 'Roth 401(k)' },
    { key: 'after_tax_401k', label: 'After-tax 401(k)' },
    { key: 'espp', label: 'ESPP' },
    { key: 'net_pay', label: 'Net pay' },
  ]

interface CheckPreview {
  data: PaycheckBreakdownOut
  nodes: PaycheckLine[]
  link: ChartLink<PaycheckLine>
}

function LinkedBreakdown({ data }: { data: PaycheckBreakdownOut }) {
  const option = useMemo(() => paycheckSankeyOption(data), [data])
  const link = useChartLink<PaycheckLine>(data)
  // The flow omits zero-value deductions and arranges the remaining nodes by depth.
  const nodes = (option?.series as { data: { kind: PaycheckLine }[] }[] | undefined)?.[0].data.map(node => node.kind) ?? []
  return (
    <div className="card-grid paycheck-summary-grid">
      <BreakdownPanel data={data} nodes={nodes} link={link} />
      <FlowPanel data={data} nodes={nodes} link={link} option={option} />
    </div>
  )
}

function BreakdownPanel({ data, nodes, link }: CheckPreview) {
  return (
    <section className="card span-6">
      {/* The panel names the profile it belongs to. That is what makes keeping a stale
          payload on a failed reload honest: the heading moves with the numbers, so one
          profile's waterfall can never be read as another's. */}
      <h2 className="eyebrow">
        Per-check breakdown — effective {formatDate(data.profile.effective_date)}
        <InfoHint text="One paycheck from gross to net in the sheet&apos;s order — pre-tax deductions, then withholding, then post-tax contributions. The net is authoritative; lines are display-rounded." />
      </h2>
      <p className="drill-hint">
        One paycheck at {data.profile.pay_periods_per_year} periods a year. Each line is
        rounded for display out of a full-precision chain, so they can disagree with the net
        by a cent — the net is the authoritative figure.
      </p>
      {/* No tile in here any more (2026-09-25 polish spec §4.5, TPC-01b): the monthly net and the
          employer match stand in the Summary's tile row above the card, and this list keeps NET PAY
          as its total. */}
      {data.warnings.length > 0 && (
        // React text nodes, so the server's sentences are escaped by construction. NOT an
        // error banner: the router raises these on a legal profile (each percentage is
        // individually valid), and an over-committed check is a thing the sheet models too.
        <div className="paycheck-warnings">
          {data.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      )}
      <dl className="paycheck-waterfall">
        {WATERFALL.map(({ key, label }) => {
          const color = DEDUCTION_COLORS.get(key)
          const index = nodes.indexOf(key)
          const kind = key === 'net_pay' ? 'is-net' : color ? 'is-deduction' : 'is-subtotal'
          return (
            <div key={key} className={`paycheck-line ${kind}`} tabIndex={index >= 0 ? 0 : undefined}
              {...(index >= 0 && link.row(key, { seriesIndex: 0, dataType: 'node', dataIndex: index }))}>
              <dt>
                {color && <span aria-hidden="true" className="metric-key" style={{ background: color }} />}
                {label}
              </dt>
              <dd>{formatCurrency(data[key])}</dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}

// ── The Summary's tile row ───────────────────────────────────────────────────────────────

/**
 * One strip over the breakdown (2026-09-25 polish spec §4.5; audit TPC-01): the household's take-home
 * beside the check on screen — what it comes to a month, its net and its match — where a lone household
 * tile sat over a hero tile nested inside the breakdown card. The household figure is the page's headline
 * when there is a household; otherwise the monthly net is. Each slot ghosts while its own feed is in
 * flight, so the row stands from the first paint and nothing below it moves when the answers land (the
 * 119px of TPC-04).
 */
function SummaryTiles({
  household,
  householdPending,
  check,
  checkPending,
  personName,
  still,
}: {
  /** Each person's in-force monthly net; the tile shows for two or more. */
  household: { name: string; monthlyNet: string }[] | null
  /** A household of two or more whose legs have not answered yet. */
  householdPending: boolean
  /** The check on screen — it follows the WHOSE chip and any pinned row. */
  check: PaycheckBreakdownOut | null
  checkPending: boolean
  /** Whose check it is, when there is more than one person to tell apart. */
  personName: string | null
  /** A cached paint: the monthly net shows still instead of counting up (spec §8). */
  still: boolean
}) {
  const showHousehold = household !== null && household.length > 1
  const householdSlot = showHousehold || householdPending
  if (!householdSlot && check === null && !checkPending) return null
  // The ONE place this page adds money up, and only because there is no server figure for it: each
  // leg is an AUTHORITATIVE per-person `monthly_net`, not a display-rounded view of a longer chain.
  // Two 2dp figures added in float and re-rounded to cents, so the tile never prints a float artefact.
  const householdTotal = showHousehold
    ? Math.round(household.reduce((acc, leg) => acc + Number(leg.monthlyNet), 0) * 100) / 100
    : null
  return (
    <div className="kpi-row paycheck-tiles metric-strip">
      {showHousehold ? (
        <StatTile
          label="Household take-home"
          hero
          value={formatCurrency(householdTotal)}
          // The legs under the total, in the tile's own delta line (2026-09-13 polish spec §10), whole
          // dollars (2026-09-25 §4.3). Neutral: a level, not a movement.
          delta={household.map((leg) => `${leg.name} ${formatCurrencyWhole(leg.monthlyNet)}`).join(' · ')}
          tone="neutral"
          evidence={metricReceipt({ id: 'household_take_home', label: 'Household take-home', value: householdTotal,
            definition: 'Sum of monthly net estimates for the paycheck profile currently in force for each person. A person without an in-force profile is omitted.',
            completeness: 'estimate', source_link: '/paycheck?section=summary',
            components: household.map(leg => ({ label: leg.name, value: leg.monthlyNet, unit: 'USD' })) })}
          hint="The monthly net of the profile IN FORCE for each person, added together. It ignores the chip and any pinned row — it is always the whole household — and a person with no profile in force is not counted. Each person has their own profile timeline. The waterfall, the flow beside it and the history in Profiles all follow the chip; the household figure does not — it is always both of you."
        />
      ) : householdPending ? (
        <GhostTile hero />
      ) : null}
      {check !== null ? (
        <>
          <StatTile
            label="Monthly net"
            hero={!householdSlot}
            value={formatCurrency(check.monthly_net)}
            delta={`${personName === null ? '' : `${personName} · `}${check.profile.pay_periods_per_year} checks a year`}
            tone="neutral"
            evidence={metricReceipt({ id: 'paycheck_monthly_net', label: 'Monthly net', value: check.monthly_net,
              definition: 'The paycheck calculator’s net per check multiplied by the profile’s annual check count and divided by twelve. This is a profile-based estimate, separate from monthly take-home entries.',
              scope: check.profile.person_id, as_of: check.profile.effective_date, completeness: 'estimate', warnings: check.warnings,
              source_link: `/paycheck?section=summary&profile=${check.profile.id}&owner=${check.profile.person_id}`,
              components: [{ label: 'Net per check', value: check.net_pay, unit: 'USD' }, { label: 'Checks per year', value: check.profile.pay_periods_per_year, unit: 'count' }] })}
            // Fresh paints only (spec §8). A decimal-string amount, so Number() for the ease.
            countUp={!still ? { value: Number(check.monthly_net), format: formatCurrency } : undefined}
            hint="Net pay per check × checks per year ÷ 12."
          />
          <StatTile
            label="Net pay per check"
            value={formatCurrency(check.net_pay)}
            delta={`of ${formatCurrencyWhole(check.gross)} gross`}
            tone="neutral"
            hint="What lands in the account from one check — the breakdown's authoritative last line."
          />
          <StatTile
            label="Employer match per check"
            value={formatCurrency(check.employer_match)}
            // NOT a waterfall line: the match never passes through the check, so the eleven lines
            // do not add it up — the tile says so.
            delta={Number(check.employer_match) === 0 ? 'no employer match' : 'not part of your pay'}
            tone="neutral"
            hint="The employer's 401(k) match on one check. It never passes through the check, so the breakdown's lines do not add it."
          />
        </>
      ) : checkPending ? (
        <>
          <GhostTile hero={!householdSlot} />
          <GhostTile />
          <GhostTile />
        </>
      ) : null}
    </div>
  )
}

// ── Flow ────────────────────────────────────────────────────────────────────────────────

/**
 * The waterfall drawn as a flow, from the SAME payload the table renders: gray nodes are the
 * check itself (gross, taxable, post-tax) and the net pay that reaches the account; colored
 * nodes are deductions, each on one fixed color — withholding on the tax hue, Traditional
 * 401(k) on the pre-tax-savings green and ESPP on its own hue, the registry colors they wear
 * across the app (charts/entities.ts, 2026-09-23 spec §C2). A null option is the builder's
 * negative guard (or an all-zero check) — the table is the always-correct surface, so this
 * card steps aside with a sentence instead of drawing a lie.
 */
function FlowPanel({ data, nodes, link, option }: CheckPreview & { option: ReturnType<typeof paycheckSankeyOption> }) {
  return (
    <ChartCard inlineTools
      title="Where each check goes"
      // The node legend rides the hint (2026-12-15 calmer chart cards), and only while there is a chart:
      // under the empty sentence it would explain node colours and a hover affordance for a sankey that
      // is not on the page (the table beside it is the surface to read instead).
      hint={`The table's own figures drawn as a flow — gross splits into pre-tax deductions and taxable, taxable into withholding and post-tax, post-tax into contributions and net pay. Amounts match the table exactly.${option === null ? '' : ' Gray is the check itself — gross, taxable, post-tax — and the net pay that reaches your account. Each colored node is a deduction on its own fixed color: withholding wears the tax color, Traditional 401(k) and ESPP their savings colors, as they do across the app. Hover a node to trace its flows.'}`}
      ariaLabel="Sankey flow of one paycheck from gross to net"
      option={option}
      empty="This profile's deductions exceed pay — see the table."
      exportName="paycheck-flow"
      instanceRef={link.instanceRef}
      onHover={({ dataType, dataIndex }) => link.fromChart(
        dataType === 'edge' || dataIndex === undefined ? undefined : nodes[dataIndex],
      )}
      onHoverEnd={link.clearChart}
      selectionUnit={SELECTION_UNITS.paycheckSankey}
      csv={() => paycheckSankeyCsv(data)}
      // The plot's FLOOR, under the breakdown's own height (2026-09-25 polish review): the pair's row is
      // then the list's, and the plot fills what is left (283px at 1440) instead of the list's card
      // standing a blank band under NET PAY beside a taller flow.
      height={280}
      // Half the summary grid, beside the waterfall it draws (2026-09-13 polish spec §12).
      span={6}
    />
  )
}

// ── Profiles ────────────────────────────────────────────────────────────────────────────

interface ProfileFormState {
  effective_date: string
  annual_salary: string
  pay_periods_per_year: string
  trad_401k_pct: string // percent form — "13", never "0.130000000"
  roth_401k_pct: string
  after_tax_401k_pct: string
  espp_pct: string
  withholding_pct: string
  dental_vision_per_check: string
  hsa_per_check: string
  hsa_coverage: HsaCoverage
  match_rate_1: string // percent form — "100" for a full match, never "1.000000000"
  match_band_1: string
  match_rate_2: string
  match_band_2: string
  hsa_employer_annual: string
  hsa_employer_per_dependent: string
  hsa_dependents: string // a plain count, never money — "2", not "$2.00"
  // The withholding split, in percent form like the five above. BLANK is not "0" here: it
  // is the stored NULL, i.e. no figure from a paystub (2026-09-09 audit item 3).
  fed_withholding_pct: string
  state_withholding_pct: string
  notes: string
}

type PctField =
  | 'trad_401k_pct'
  | 'roth_401k_pct'
  | 'after_tax_401k_pct'
  | 'espp_pct'
  | 'withholding_pct'

// One array drives the five inputs, the range check and the conversion, so they cannot
// drift. The labels are the BOX's vocabulary (percent), not the column's (fraction).
const PCT_FIELDS: { field: PctField; label: string }[] = [
  { field: 'trad_401k_pct', label: 'Traditional 401(k) %' },
  { field: 'roth_401k_pct', label: 'Roth 401(k) %' },
  { field: 'after_tax_401k_pct', label: 'After-tax 401(k) %' },
  { field: 'espp_pct', label: 'ESPP %' },
  { field: 'withholding_pct', label: 'Withholding %' },
]

type OptionalPctField = 'fed_withholding_pct' | 'state_withholding_pct'

// The all-in rate's per-jurisdiction split (2026-09-09 audit item 3): the same 0-100 box,
// but a BLANK one stores NULL rather than a zero. Its own table for exactly that reason —
// PCT_FIELDS' loop turns every blank into a real zero, which is the one thing these two
// must never say.
const OPTIONAL_PCT_FIELDS: { field: OptionalPctField; label: string }[] = [
  { field: 'fed_withholding_pct', label: 'Federal withholding %' },
  { field: 'state_withholding_pct', label: 'State withholding %' },
]

const WITHHOLDING_SPLIT_HINT =
  "From a paystub: federal (or state) withheld ÷ taxable wages. Optional — splits the Taxes page's balance by jurisdiction."

type MatchField = 'match_rate_1' | 'match_band_1' | 'match_rate_2' | 'match_band_2'

// ONE table in the order the policy applies, read by the boxes, the range check and the
// sentence — so the three cannot drift. The rates may NOT join PCT_FIELDS: that loop's
// fence is 0–100, and a match rate may double the deferral.
const MATCH_FIELDS: { field: MatchField; label: string; rate: boolean }[] = [
  { field: 'match_rate_1', label: 'First match rate %', rate: true },
  { field: 'match_band_1', label: 'First match band', rate: false },
  { field: 'match_rate_2', label: 'Second match rate %', rate: true },
  { field: 'match_band_2', label: 'Second match band', rate: false },
]

/** The policy in words (spec §2.3), read back from the FORM's own state — typed input, not a
 *  server figure re-derived. Zero bands are the stored way to say "no match". */
function matchWords(form: ProfileFormState): string {
  // The BAND boxes' own options — money, so "=" arithmetic is live, exactly as in submit's
  // belt below. Parsing them any other way would describe a figure that is not the one being
  // saved. A half-typed expression evaluates to nothing and travels verbatim, so Number()
  // gives NaN: that is a zero for the purpose of this sentence, never "$NaN" on screen.
  const num = (text: string) => {
    const value = Number(canonicalAmount(text.trim() || '0'))
    return Number.isFinite(value) ? value : 0
  }
  const band1 = num(form.match_band_1)
  const band2 = num(form.match_band_2)
  if (band1 <= 0 && band2 <= 0) return 'No employer match entered.'
  // The one-band and two-band forms are FRAGMENTS, so neither is punctuated; the sentence
  // above is a whole sentence and keeps its full stop.
  const first = `${form.match_rate_1.trim() || '0'}% of the first ${formatCurrency(String(band1))}`
  if (band2 <= 0) return first
  return `${first}, then ${form.match_rate_2.trim() || '0'}% of the next ${formatCurrency(String(band2))}`
}

type EmployerHsaField = 'hsa_employer_annual' | 'hsa_employer_per_dependent' | 'hsa_dependents'

// ONE table in the order the policy reads, driving the boxes, the checks and the sentence —
// the match's rule. `money` is false for exactly one box: the covered count is a count, so it
// gets neither a currency mask nor a money check.
const EMPLOYER_HSA_FIELDS: { field: EmployerHsaField; label: string; money: boolean }[] = [
  { field: 'hsa_employer_annual', label: 'Employer HSA per year', money: true },
  { field: 'hsa_employer_per_dependent', label: 'Per additional covered individual', money: true },
  { field: 'hsa_dependents', label: 'Additional individuals covered', money: false },
]

// A typo fence, not an opinion about family size — the server's own bound, in the box's
// vocabulary.
const MAX_HSA_DEPENDENTS = 20

/** The employer's HSA policy in words, read back from the FORM's own state (matchWords'
 *  rule): typed input, never a server figure re-derived. Both amounts zero is the stored way
 *  to say "no employer deposit", so that is the one sentence with a full stop.
 *
 *  The COVERAGE box is part of the policy (2026-09-09 audit item 29): the per-head term is
 *  earned under family coverage and nowhere else — `limit_check.employer_hsa`'s own rule —
 *  so under self-only the clause described money the server pays to nobody. */
function employerHsaWords(form: ProfileFormState): string {
  // The money boxes' own options, exactly as submit's belt reads them — parsing them any
  // other way would describe a figure that is not the one being saved. A half-typed "=5000+"
  // gives NaN, which is a zero here and never a "$NaN" on screen (matchWords' lesson).
  const num = (text: string) => {
    const value = Number(canonicalAmount(text.trim() || '0'))
    return Number.isFinite(value) ? value : 0
  }
  const annual = num(form.hsa_employer_annual)
  const perHead = num(form.hsa_employer_per_dependent)
  if (annual <= 0 && perHead <= 0) return 'No employer HSA contribution entered.'
  // No HDHP is no HSA, so NEITHER term arrives — `limit_check.employer_hsa` returns zero for
  // this tier before it looks at the policy at all. Saying "$2,000.00 a year for your
  // coverage" here would promise a deposit against an account the tier says does not exist.
  if (form.hsa_coverage === 'none') {
    return 'No employer HSA contribution applies without HSA coverage.'
  }
  const typed = Number(form.hsa_dependents.trim() || '0')
  const covered = Number.isFinite(typed) ? Math.trunc(typed) : 0
  const own = `${formatCurrency(String(annual))} a year for your coverage`
  // Self-only, nobody else covered, or nothing paid per head: the clause would describe
  // money that does not exist (matchWords' rule for a band nobody funds). A count left
  // behind on a row that has since dropped to self-only is ignored here exactly as the
  // server ignores it — the sentence promises what the deposit will actually be.
  if (form.hsa_coverage !== 'family' || perHead <= 0 || covered === 0) return own
  return `${own}, plus ${formatCurrency(String(perHead))} for each of ${covered} additional individual${covered === 1 ? '' : 's'}`
}

// The tier's own vocabulary, not the column's: the stored value is 'self', the box says
// "Self only" — the same distinction the percent boxes draw between 13 and 0.13.
const HSA_COVERAGES: { value: HsaCoverage; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'self', label: 'Self only' },
  { value: 'family', label: 'Family' },
]

const COVERAGE_LABELS = new Map<HsaCoverage, string>(
  HSA_COVERAGES.map((coverage) => [coverage.value, coverage.label]),
)

const EMPTY_PROFILE: ProfileFormState = {
  effective_date: '', annual_salary: '', pay_periods_per_year: DEFAULT_PAY_PERIODS,
  trad_401k_pct: '', roth_401k_pct: '', after_tax_401k_pct: '', espp_pct: '',
  withholding_pct: '', dental_vision_per_check: '', hsa_per_check: '',
  hsa_coverage: 'self',
  match_rate_1: '', match_band_1: '', match_rate_2: '', match_band_2: '',
  hsa_employer_annual: '', hsa_employer_per_dependent: '', hsa_dependents: '',
  fed_withholding_pct: '', state_withholding_pct: '',
  notes: '',
}

/** Every box of one stored row: the server's own quantized strings, percents shifted. */
function formFrom(profile: PaycheckProfileOut): ProfileFormState {
  return {
    effective_date: profile.effective_date,
    annual_salary: profile.annual_salary,
    pay_periods_per_year: String(profile.pay_periods_per_year),
    trad_401k_pct: shiftPoint(profile.trad_401k_pct, 2),
    roth_401k_pct: shiftPoint(profile.roth_401k_pct, 2),
    after_tax_401k_pct: shiftPoint(profile.after_tax_401k_pct, 2),
    espp_pct: shiftPoint(profile.espp_pct, 2),
    withholding_pct: shiftPoint(profile.withholding_pct, 2),
    dental_vision_per_check: profile.dental_vision_per_check,
    hsa_per_check: profile.hsa_per_check,
    hsa_coverage: profile.hsa_coverage,
    match_rate_1: shiftPoint(profile.match_rate_1, 2),
    match_band_1: profile.match_band_1,
    match_rate_2: shiftPoint(profile.match_rate_2, 2),
    match_band_2: profile.match_band_2,
    hsa_employer_annual: profile.hsa_employer_annual,
    hsa_employer_per_dependent: profile.hsa_employer_per_dependent,
    hsa_dependents: String(profile.hsa_dependents),
    // A stored NULL stays a BLANK box (shiftPoint('', 2) would be a zero): the split is
    // optional, and "not entered" has to survive the round trip.
    fed_withholding_pct:
      profile.fed_withholding_pct === null ? '' : shiftPoint(profile.fed_withholding_pct, 2),
    state_withholding_pct:
      profile.state_withholding_pct === null ? '' : shiftPoint(profile.state_withholding_pct, 2),
    notes: profile.notes ?? '',
  }
}

/**
 * The monthly comp-change ritual: a new profile is the current one with a new date on it.
 * Everything carries over except the two things that are ALWAYS about the new row — the
 * date it takes effect on, and its note.
 */
function newProfileForm(latest: PaycheckProfileOut | undefined): ProfileFormState {
  if (latest === undefined) return EMPTY_PROFILE
  return { ...formFrom(latest), effective_date: '', notes: '' }
}

function latestOf(profiles: PaycheckProfileOut[]): PaycheckProfileOut | undefined {
  // The router already orders by effective_date DESC; reducing makes the panel independent
  // of that (TaxesPage's `latestOf`). ISO dates, so a string compare IS the date compare.
  return profiles.length === 0
    ? undefined
    : profiles.reduce((a, b) => (b.effective_date > a.effective_date ? b : a))
}

/**
 * The profile history table and the one form that doubles as new-profile and row editor
 * (EsppPage's idiom). It owns its form state, and the page hands it a replaced `profiles`
 * array rather than remounting it — so a breakdown refetch or a failed reload cannot
 * destroy a half-typed row.
 */
const PROFILE_FIELDS: Record<Exclude<keyof ProfileFormState, 'effective_date'>, string> = {
  annual_salary: 'Salary', pay_periods_per_year: 'Checks per year',
  trad_401k_pct: 'Traditional 401(k)', roth_401k_pct: 'Roth 401(k)', after_tax_401k_pct: 'After-tax 401(k)',
  espp_pct: 'ESPP', withholding_pct: 'Withholding', fed_withholding_pct: 'Federal withholding',
  state_withholding_pct: 'State withholding', dental_vision_per_check: 'Dental and vision',
  hsa_per_check: 'HSA per check', hsa_coverage: 'Coverage', match_rate_1: 'First match rate',
  match_band_1: 'First match band', match_rate_2: 'Second match rate', match_band_2: 'Second match band',
  hsa_employer_annual: 'Employer HSA', hsa_employer_per_dependent: 'HSA per dependent',
  hsa_dependents: 'Dependents', notes: 'Notes',
}

type ProfileField = keyof typeof PROFILE_FIELDS

function profileDelta(key: ProfileField, before: string, after: string) {
  if (key === 'notes' || key === 'hsa_coverage' || !before || !after) return null
  const difference = Number(after) - Number(before)
  if (!Number.isFinite(difference) || difference === 0) return null
  const sign = difference > 0 ? '+' : '−'
  const amount = Math.abs(difference)
  if (key.endsWith('_pct') || key.startsWith('match_rate')) return sign + Number(amount.toFixed(7)) + ' pp'
  if (key === 'pay_periods_per_year' || key === 'hsa_dependents') return sign + amount
  return sign + formatCurrency(amount)
}

function profileRows(value: ProfileFormState, previous?: PaycheckProfileOut) {
  const before = previous && formFrom(previous)
  return (Object.keys(PROFILE_FIELDS) as ProfileField[]).map(key => {
    const percent = key.endsWith('_pct') || key.startsWith('match_rate')
    const format = (raw: string) => {
      if (raw === '' || raw == null) return 'Not entered'
      if (key === 'notes') return raw
      if (key === 'hsa_coverage') return COVERAGE_LABELS.get(raw as HsaCoverage) ?? raw
      const number = canonicalAmount(raw, { expressions: false })
      if (!number || !isAmount(number)) return raw
      if (percent) return `${Number(number)}%`
      return key === 'pay_periods_per_year' || key === 'hsa_dependents' ? number : formatCurrency(number)
    }
    const was = before && format(before[key])
    const now = format(value[key])
    return { key, label: PROFILE_FIELDS[key], was, now, changed: was !== now }
  })
}

function DraftChanges({ value, previous }: { value: ProfileFormState; previous?: PaycheckProfileOut }) {
  const rows = profileRows(value, previous)
  const changes = rows.filter(r => r.changed)
  const same = rows.filter(r => !r.changed)
  return <details className="profile-differences">
    <summary>{`Review settings · ${changes.length} changed · ${same.length} unchanged`}</summary>
    {previous && <p>Compared with {formatDate(previous.effective_date)}{value.effective_date && value.effective_date !== previous.effective_date &&
      ` · Takes effect ${formatDate(value.effective_date)}`}</p>}
    <dl>{changes.map(row => <div key={row.key}>
      <dt>{row.label}</dt><dd>{previous && <>{row.was} → </>}{row.now}</dd>
    </div>)}</dl>
    {same.length > 0 && <p>Unchanged · {same.map(r => r.label).join(', ')}</p>}
  </details>
}

function ProfileComparison({ profile, previous }: { profile: PaycheckProfileOut; previous?: PaycheckProfileOut }) {
  const value = formFrom(profile)
  const before = previous && formFrom(previous)
  const changes = previous ? profileRows(value, previous).filter(row => row.changed) : []
  return (
    <aside className="profile-comparison" aria-label="Profile comparison" id="profile-comparison">
      <div aria-live="polite" aria-atomic="true">
        <h3 className="form-card-title">{previous ? 'What changed' : 'Initial profile'}</h3>
        <p className="profile-comparison-date">
          {previous ? `${formatDate(profile.effective_date)} vs ${formatDate(previous.effective_date)}`
            : `Effective ${formatDate(profile.effective_date)}`}
        </p>
        {!previous ? <p className="drill-hint">This is the first profile for this person.</p>
          : changes.length === 0 ? <p className="drill-hint">No settings changed since the previous profile.</p>
          : <span className="visually-hidden">{changes.length} changed settings</span>}
      </div>
      {before && changes.length > 0 && (
        <dl key={profile.id} className="profile-comparison-list" tabIndex={0} aria-label="Changed settings">
          {changes.map(({ key, label, was, now }) => {
            const delta = profileDelta(key, before[key], value[key])
            return (
              <div key={key}>
                <dt>{label}{delta && <span className="profile-delta">{delta}</span>}</dt>
                <dd><span>{was}</span> <span aria-hidden="true">→</span><span className="visually-hidden"> to </span> <strong>{now}</strong></dd>
              </div>
            )
          })}
        </dl>
      )}
      {changes.some(row => row.key.endsWith('_pct') || row.key.startsWith('match_rate')) &&
        <p className="drill-hint">Rate changes are in percentage points (pp).</p>}
    </aside>
  )
}

function ProfilesPanel({
  profiles,
  personId,
  shownId,
  pinnedId,
  onSelect,
  onShowCurrent,
  onChanged,
  initialForm,
  openOnMount = false,
}: {
  profiles: PaycheckProfileOut[]
  /** The person the CHIPS picked, or null for "the default" (the primary, or a household
   *  with nobody to switch between). A create carries it; a PATCH never does — this form
   *  cannot move a stored profile from one person to another. */
  personId: number | null
  /** The profile the breakdown above is actually showing — the server's answer, not ours. */
  shownId: number | null
  /**
   * The profile the PAGE asked for, which is null while the server is choosing. The two
   * differ on exactly the case the "show the current profile" affordance exists for: a row
   * can be lit up because it was pinned, or because it is the one in force today.
   */
  pinnedId: number | null
  onSelect: (id: number) => void
  onShowCurrent: () => void
  /** `deletedId` is set only by a delete, so the page can drop a selection that just died. */
  onChanged: (deletedId?: number) => void | Promise<void>
  /** Apply from the Try it card: the values the New profile dialog opens on (a keyed remount, see the page). */
  initialForm?: ApplySeed
  /** The New profile dialog opens as the panel mounts (a keyed remount, see the page): an Apply's, which
   *  brings `initialForm`, or the Summary's "Add a profile" (spec D24), which brings none. */
  openOnMount?: boolean
}) {
  const latest = latestOf(profiles)
  // Inspection is independent of the profile pinned in Summary. Choose by id so a
  // refresh cannot move the comparison onto a different row, or across people.
  const [inspection, setInspection] = useState<number | null>(null)
  const [comparisonOpen, setComparisonOpen] = useState(true)
  const today = todayIso()
  const earliest = profiles.reduce<PaycheckProfileOut | undefined>((first, p) =>
    !first || p.effective_date < first.effective_date ? p : first, undefined)
  const inForce = profiles.find(profile => profile.in_force)
  const compared = profiles.find(profile => profile.id === inspection) ?? inForce
    ?? latestOf(profiles.filter(profile => profile.effective_date <= today)) ?? earliest
  const previous = compared && latestOf(profiles.filter(profile =>
    profile.person_id === compared.person_id && profile.effective_date < compared.effective_date))
  // Seeded from the FIRST payload and never re-seeded: the panel is not remounted on a
  // reload, so a replaced `profiles` array cannot clobber typed work (TaxesPage's editors).
  const [form, setForm] = useState<ProfileFormState>(() => initialForm ?? newProfileForm(latest))
  // An Apply mount's form holds the scenario tried, not a copy of a row: the dialog's mode words (its
  // subtitle) say so until the form is next refilled from a row (an Edit, its end, or a save's reseed).
  const [fromApply, setFromApply] = useState(initialForm !== undefined)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Single-flight across the panel (SecuritiesPanel's busy flag).
  const [busy, setBusy] = useState(false)
  const { formRef: editorRef, state: saveState, ...feedback } = useRecordFeedback(form, profiles, 'data-profile-id', newProfileForm(latest))
  const current = useLatest({ onChanged, editingId, profiles })
  const deleteWithUndo = useDeleteWithUndo()

  const fail = (field: keyof ProfileFormState, text: string) => {
    setError(text)
    feedback.refuse(`[name="${field}"], #paycheck-${field}`)
  }
  const focusNamedError = (text: string) => {
    const field = (Object.keys(form) as (keyof ProfileFormState)[]).find((key) => text.toLowerCase().includes(key))
    if (field) feedback.refuse(`[name="${field}"], #paycheck-${field}`)
  }
  // The history scroller's edge cue (data-scroll-more, 2026-09-13 polish spec §7) — the shared
  // hook; a null ref (no rows yet, no table) is a no-op.
  const scrollRef = useRef<HTMLDivElement>(null)
  useScrollEdges(scrollRef)
  function revealComparison() {
    requestAnimationFrame(() => {
      const table = scrollRef.current
      const panel = document.getElementById('profile-comparison')
      if (!table || !panel || !panel.offsetWidth) return
      const bounds = panel.getBoundingClientRect()
      // Bring a stacked comparison into view after a choice, leaving the table in reach.
      if (bounds.top >= table.getBoundingClientRect().bottom && bounds.bottom > window.innerHeight) {
        panel.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'instant' : 'smooth' })
      }
    })
  }

  function inspect(id: number) {
    setInspection(id)
    setComparisonOpen(true)
    revealComparison()
  }

  function jumpToColumns(group: string) {
    const viewport = scrollRef.current
    const column = viewport?.querySelector(`th[data-group="${group}"]`)
    const first = viewport?.querySelector('th.col-identity')
    if (!viewport || !column || !first) return
    const left = column.getBoundingClientRect().left - viewport.getBoundingClientRect().left
    const pinned = getComputedStyle(first).position === 'sticky' ? first.getBoundingClientRect().width : 0
    viewport.scrollTo({
      left: group === 'Pay' ? 0 : viewport.scrollLeft + left - pinned,
      behavior: prefersReducedMotion() ? 'instant' : 'smooth',
    })
  }

  const set = (field: keyof ProfileFormState) => (value: string) =>
    setForm((f) => ({ ...f, [field]: value }))

  // Its own setter rather than `set('hsa_coverage')`: this is the one box whose state is a
  // UNION rather than free text, and the generic setter's computed key would widen it to
  // string — a hand-fired change event could then park an unstored tier in state.
  const setCoverage = (value: string) => {
    const next = HSA_COVERAGES.find((coverage) => coverage.value === value)
    if (next !== undefined) setForm((f) => ({ ...f, hsa_coverage: next.value }))
  }

  const startEdit = (profile: PaycheckProfileOut) => {
    setEditingId(profile.id)
    const next = formFrom(profile)
    setForm(next)
    setFromApply(false)
    feedback.begin(next)
    setError(null)
    feedback.reveal('#paycheck-effective-date')
  }

  const stopEditing = (seed: PaycheckProfileOut | undefined) => {
    setEditingId(null)
    const next = newProfileForm(seed)
    setForm(next)
    setFromApply(false)
    feedback.begin(next)
  }

  const cancelEdit = () => {
    if (busy) return
    feedback.focusRow(editingId)
    stopEditing(latestOf(current.current.profiles))
    setError(null)
  }

  // The form's mode words (2026-12-08 manage tabs redesign spec §3.1), the dialog's subtitle now: the
  // row an edit changes, by its stored date; or what a new profile starts from — the scenario an Apply
  // brought, until the form is next refilled from a row, else a copy of the newest-dated row (`latest`),
  // and only when there is one to copy.
  const edited = editingId === null ? undefined : profiles.find((p) => p.id === editingId)
  const mode = editingId !== null
    ? (edited === undefined ? null : `effective ${formatDate(edited.effective_date)}`)
    : fromApply
      ? 'starts from the changes you tried'
      : (latest === undefined ? null : 'starts as a copy of the latest profile')

  // The list first, the form on demand — in a dialog (2026-12-09 dialog surfaces spec §4 row #10): "+ New
  // profile" under the history opens it for adding, and an Edit opens it for as long as the edit lasts.
  // The panel mounts only once the list has loaded (the page's Feed), so an empty `profiles` is a person
  // with no profile yet: the slot under the empty history is their way in, nothing opens by itself
  // (spec D10). A mount the page asks to open it (a keyed remount: an Apply, carrying `initialForm`, or
  // the Summary's "Add a profile", carrying none — spec D24) opens it, the caret on the date.
  const dialog = useFormDialog({
    id: 'paycheck:profile-form',
    formRef: editorRef,
    editing: editingId !== null,
    initiallyOpen: openOnMount,
    // The form's OWN save, never the panel's single-flight `busy` (which a delete also sets): an add's
    // saving → saved closes the dialog (spec D15) — the save reseeds the form and its clean baseline
    // together (feedback.saved), so the prefilled next profile reads clean and the status reaches
    // saved — and while it runs, Close, × and Escape hold, so its status is never put away unseen.
    status: saveState.status,
    dirty: feedback.dirty,
    title: editingId !== null ? 'Edit profile' : 'New profile',
    subtitle: mode ?? undefined,
    size: 'l',
    // × and Escape during an edit end it as Cancel does: the provider's Escape is the only one now.
    onCancelEdit: cancelEdit,
    focusOnOpen: '#paycheck-effective-date',
  })
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown, slotRef, dialogProps } = dialog

  const submit = () => {
    if (busy) return
    const salary = form.annual_salary.trim()
    const periodsText = form.pay_periods_per_year.trim()
    if (!form.effective_date || !salary || !periodsText) {
      // An empty string reaches the API as `""` and 422s as an opaque decimal-parse error
      // (TransactionsPanel's Task 14 review M2 lesson).
      fail(!form.effective_date ? 'effective_date' : !salary ? 'annual_salary' : 'pay_periods_per_year', 'Effective date, annual salary and pay periods are required')
      return
    }
    const periods = Number(periodsText)
    if (!Number.isInteger(periods) || periods < MIN_PAY_PERIODS || periods > MAX_PAY_PERIODS) {
      // The server's own sentence: a count is a count on both sides of the wire, so one
      // wording covers one rule.
      fail('pay_periods_per_year', `pay_periods_per_year must be between ${MIN_PAY_PERIODS} and ${MAX_PAY_PERIODS}`)
      return
    }
    for (const { field, label } of PCT_FIELDS) {
      const text = form[field].trim()
      // Blank is a real zero on this form (see `pct` below), so an empty box is not text
      // to refuse — but anything else that shiftPoint will not convert has to stop HERE.
      // "1e-3" is the case that matters: it would travel verbatim, parse server-side as a
      // perfectly legal Decimal 0.001, and store a tenth of a percent where the box said a
      // thousandth of one. There is no 422 behind this gate (isAmount's note).
      //
      // { expressions: false }, matching the kind="percent" box: the cell refuses a leading
      // "=" because the evaluator quantizes to 2dp and these columns are 9dp fractions
      // ("=1/8" would store 0.0013 for an eighth of a percent). The gate must refuse what
      // the cell marks invalid, or the belt below would evaluate it anyway.
      if (text !== '' && !isAmount(text, { expressions: false })) {
        // The InputsForm/BracketsEditor sentence, in this box's own vocabulary.
        fail(field, `${label} must be a number`)
        return
      }
      // The CANONICAL value: a tolerant entry arrives here exactly as typed, and
      // Number('1,205.50') is NaN — which is neither < 0 nor > 100, so it would pass this
      // range unremarked and the belt below would then ship 12.0550. Everything left
      // converts exactly, and an absurd 400-digit one that overflows to Infinity is caught
      // by the range, not waved through by a finiteness test.
      const value = Number(canonicalAmount(text, { expressions: false }))
      if (value < 0 || value > 100) {
        // NOT the server's "espp_pct must be between 0 and 1": that sentence is in the
        // STORED fraction's vocabulary, and this box is labelled "ESPP %" and holds 11 for
        // 11%. Quoting it would call a perfectly good 11 out of range and wave a 0.5
        // (half a percent) through.
        fail(field, `${label} must be between 0 and 100`)
        return
      }
      // The ESPP plan's own range (2026-12-06 spec §7), in the server's 422 words: 0, or 1–25 on
      // this box's scale. Blank is a real zero here, and zero is "not participating". With the
      // server's reach, no further: a rate meets the range only when it CHANGES — an edit's from
      // its own row, a new profile's from the profile in force on its date, which a raise copies
      // whole. A row stored outside it (an import, a save from before the rule) stays editable,
      // salary and all, and its rate rides into the next profile unchanged.
      if (field === 'espp_pct') {
        const rate = canonicalAmount(text || '0', { expressions: false })
        const stored = editingId !== null
          ? profiles.find((p) => p.id === editingId)?.espp_pct
          : latestOf(profiles.filter((p) => p.effective_date <= form.effective_date))?.espp_pct
        const unchanged = stored !== undefined && compareDecimals(shiftPoint(rate, -2), stored) === 0
        if (!unchanged && !isPlanRate(rate)) {
          fail(field, ESPP_RATE_RANGE)
          return
        }
      }
    }
    for (const { field, label } of OPTIONAL_PCT_FIELDS) {
      // Blank is the STORED NULL here, not a zero — but anything else obeys the five pcts'
      // rule word for word, including the refusal of exponents and "=" arithmetic.
      const text = form[field].trim()
      if (text === '') continue
      if (!isAmount(text, { expressions: false })) {
        fail(field, `${label} must be a number`)
        return
      }
      const value = Number(canonicalAmount(text, { expressions: false }))
      if (value < 0 || value > 100) {
        fail(field, `${label} must be between 0 and 100`)
        return
      }
    }
    for (const { field, label, rate } of MATCH_FIELDS) {
      const text = form[field].trim()
      // Percent boxes refuse expressions and exponents, exactly as the five pcts do.
      if (text !== '' && !isAmount(text, rate ? { expressions: false } : undefined)) {
        fail(field, `${label} must be a number`)
        return
      }
      const value = Number(canonicalAmount(text || '0', rate ? { expressions: false } : undefined))
      if (value < 0) {
        fail(field, `${label} must be >= 0`)
        return
      }
      if (rate && value > 200) {
        fail(field, `${label} must be between 0 and 200`)
        return
      }
    }
    for (const { field, label, money } of EMPLOYER_HSA_FIELDS) {
      const text = form[field].trim()
      if (!money) {
        // A count, not an amount: the pay-periods check's shape, in this box's own
        // vocabulary rather than the column's `hsa_dependents`.
        const covered = Number(text || '0')
        if (!Number.isInteger(covered) || covered < 0 || covered > MAX_HSA_DEPENDENTS) {
          fail(field, `${label} must be a whole number between 0 and ${MAX_HSA_DEPENDENTS}`)
          return
        }
        continue
      }
      // Money boxes: the match BANDS' rule, expressions and all.
      if (text !== '' && !isAmount(text)) {
        fail(field, `${label} must be a number`)
        return
      }
      if (Number(canonicalAmount(text || '0')) < 0) {
        fail(field, `${label} must be >= 0`)
        return
      }
    }
    setBusy(true)
    setError(null)
    // Blank is a real ZERO here, not "leave it alone": every box was prefilled from a row,
    // so clearing one is a decision. (It also cannot be omitted — the paycheck router
    // reads an explicit null as a no-op, so a blank that meant "stop contributing" would
    // silently keep contributing.)
    // Canonical BEFORE the shift, and with the box's own { expressions: false }: shiftPoint
    // hands back anything that is not already a plain decimal, so a no-blur "$13" would
    // travel as "$13" and 422 on the far side.
    const pct = (field: PctField) =>
      shiftPoint(canonicalAmount(form[field].trim() || '0', { expressions: false }), -2)
    // The split's own belt: a blank box travels as NULL, which is the one value that really
    // CLEARS these two server-side (every other column reads an explicit null as a no-op).
    const optionalPct = (field: OptionalPctField) => {
      const text = form[field].trim()
      return text === '' ? null : shiftPoint(canonicalAmount(text, { expressions: false }), -2)
    }
    // The FULL profile on both verbs (Task 4 review M6's BINDING): the router validates
    // the MERGED row, so a delta PATCH would 422 on a stored field this form never
    // touched. `notes` is the one column whose null really clears.
    const body: PaycheckProfileCreate = {
      effective_date: form.effective_date,
      // The wire belt: blur usually canonicalized already, but a submit reached without one
      // must not ship "$150,000" to a Decimal column. Money kind, so the default applies.
      annual_salary: canonicalAmount(salary),
      pay_periods_per_year: periods,
      trad_401k_pct: pct('trad_401k_pct'),
      roth_401k_pct: pct('roth_401k_pct'),
      after_tax_401k_pct: pct('after_tax_401k_pct'),
      espp_pct: pct('espp_pct'),
      withholding_pct: pct('withholding_pct'),
      // The '0' default stays OUTSIDE the belt, so a blank box is still a real zero rather
      // than an empty string canonicalized to one.
      dental_vision_per_check: canonicalAmount(form.dental_vision_per_check.trim() || '0'),
      hsa_per_check: canonicalAmount(form.hsa_per_check.trim() || '0'),
      // No belt: a select cannot hold anything outside the union (setCoverage refuses it),
      // and the column is NOT NULL with a server default, so it travels on both verbs like
      // every other stored column.
      hsa_coverage: form.hsa_coverage,
      // The same shift as the five pcts, because 75 / 100 is exact only as string math — and
      // blank is a real zero here too: every box was prefilled from a row, so clearing one
      // means "no match on that band", not "leave it alone".
      match_rate_1: shiftPoint(canonicalAmount(form.match_rate_1.trim() || '0', { expressions: false }), -2),
      match_band_1: canonicalAmount(form.match_band_1.trim() || '0'),
      match_rate_2: shiftPoint(canonicalAmount(form.match_rate_2.trim() || '0', { expressions: false }), -2),
      match_band_2: canonicalAmount(form.match_band_2.trim() || '0'),
      // The employer's HSA deposit: two money boxes with the bands' belt, and a COUNT that
      // travels as an int like pay_periods_per_year — never a money string.
      hsa_employer_annual: canonicalAmount(form.hsa_employer_annual.trim() || '0'),
      hsa_employer_per_dependent: canonicalAmount(
        form.hsa_employer_per_dependent.trim() || '0',
      ),
      // Number(), the SAME expression the check above validated as a whole number in range:
      // parseInt would read a "2e1" the check passed as 20 and ship 2.
      hsa_dependents: Number(form.hsa_dependents.trim() || '0'),
      fed_withholding_pct: optionalPct('fed_withholding_pct'),
      state_withholding_pct: optionalPct('state_withholding_pct'),
      notes: form.notes.trim() || null,
      // Create only, and only for an explicitly-picked person: an absent person_id resolves
      // to the primary server-side (spec §4.1), so the default create is byte-identical to
      // the pre-batch one. A PATCH omits it because the stored row already knows whose it
      // is — sending it would let a mis-click reassign someone's comp history.
      ...(editingId === null && personId !== null ? { person_id: personId } : {}),
    }
    const request = editingId !== null ? updateProfile(editingId, body) : createProfile(body)
    void saveState.run(() => request.then((echo) => {
      // Commit a focused AmountInput's old text before reseeding the next profile. The save blurs the
      // box itself, first (spec D16), so the box commits its text now, into the form it was typed in,
      // whatever takes the caret next — an add's date, inside the dialog, or an edit's row once the
      // dialog has closed — and never later, into the reseeded form.
      blurActiveInside(editorRef)
      if (editingId !== null) feedback.focusRow(editingId)
      else document.getElementById('paycheck-effective-date')?.focus()
      const next = newProfileForm(latestOf([...current.current.profiles.filter((p) => p.id !== echo.id), echo]))
      setForm(next)
      setFromApply(false)
      feedback.saved(next, echo.id, true)
      setEditingId(null)
      return current.current.onChanged()
    }).catch((err: unknown) => { focusNamedError(errorDetail(err)); throw err }))
      .finally(() => setBusy(false))
  }

  const remove = (profile: PaycheckProfileOut) => {
    if (busy) return
    setBusy(true)
    // The neighbour is read NOW, before the row goes (useRecordFeedback.focusAfterDelete).
    const fallback = feedback.focusAfterDelete(profile.id)
    void deleteWithUndo({
      name: `the profile effective ${formatDate(profile.effective_date)}`,
      row: feedback.row(profile.id),
      request: () => deleteProfile(profile.id),
      onDeleted: () => {
        if (current.current.editingId === profile.id) {
          stopEditing(latestOf(current.current.profiles.filter((p) => p.id !== profile.id)))
        }
        return current.current.onChanged(profile.id)
      },
      onRestored: () => current.current.onChanged(),
      restoredRow: () => feedback.row(profile.id),
      // The last fallback is the form's submit, which the closed form hides in the dialog holder: the
      // slot takes the caret instead (spec §1.2) — an emptied history's too, since it no longer opens
      // the form (2026-12-09 dialog surfaces spec D10).
      focusAfter: () => {
        const target = fallback()
        const form = editorRef.current
        return form !== null && form.hidden && target !== null && form.contains(target) ? slotRef.current : target
      },
    }).finally(() => setBusy(false))
  }

  // One render for the five percent boxes, split over two groups: Contributions renders PCT_FIELDS
  // without withholding_pct, then Withholding & benefits opens with withholding_pct. The boxes keep
  // PCT_FIELDS' order only because withholding_pct is its LAST entry: reorder PCT_FIELDS, or add a
  // box after it, and the DOM no longer follows the array. The DOM order itself is pinned box by box
  // (all 21) by the "keeps every box in today’s DOM order" test in PaycheckPage.test.tsx.
  const pctBox = ({ field, label }: { field: PctField; label: string }) =>
    field === 'espp_pct' ? (
      // The advisory sits OUTSIDE the label, under its box (the HSA count field's shape): a label's
      // text is its box's accessible name, and a sentence swallowed into it would rename the box.
      <div className="form-field" key={field}>
        <label className="form-field">
          {label}
          <AmountInput kind="percent" id={`paycheck-${field}`} value={form[field]} onValueChange={set(field)} />
        </label>
        {/* 2026-12-06 spec §7: when a rate can change, and what it never moves. */}
        <span className="form-field-note">{ESPP_RATE_ADVISORY}</span>
      </div>
    ) : (
      <label className="form-field" key={field}>
        {label}
        {/* State stays HUMAN-scale ("13" = 13%); the shift to the stored fraction
            happens at the wire, in submit's `pct`. */}
        <AmountInput kind="percent" id={`paycheck-${field}`} value={form[field]} onValueChange={set(field)} />
      </label>
    )

  return (
    <section className="card">
      <h2 className="eyebrow">
        Profile history
        <InfoHint text="A new profile starts as a copy of the latest one. Summary uses the profile in force today unless a date is pinned. Percentages are entered as percents (13 = 13%) and stored as fractions with nine decimal places; withholding is a tax rather than a contribution, so it is not part of the 100% check." />
      </h2>
      <p className="drill-hint form-rules">
        One row per comp change, newest first. Select a row to compare it with the previous profile.
        Choose its effective date to open Summary.
      </p>
      {profiles.length > 0 && (
        <div className="profile-toolbar">
          <div className="profile-jumps" role="group" aria-label="Jump to profile columns">
            <span>Jump to</span>
            {['Pay', 'Contributions', 'Withholding', 'Benefits', 'Notes'].map(group => (
              <button key={group} type="button" onClick={() => jumpToColumns(group)}>{group}</button>
            ))}
          </div>
          <button type="button" className="button profile-compare-toggle"
            aria-expanded={comparisonOpen} aria-controls={comparisonOpen ? 'profile-comparison' : undefined}
            onClick={() => {
              if (!comparisonOpen) revealComparison()
              setComparisonOpen(open => !open)
            }}>
            {comparisonOpen ? <PanelRightClose size={15} aria-hidden="true" /> : <PanelRightOpen size={15} aria-hidden="true" />}
            {comparisonOpen ? 'Hide comparison' : 'Show comparison'}
          </button>
        </div>
      )}
      <div className="profile-workspace" data-open={!!compared && comparisonOpen}>
        <div className="profile-ledger">
          {/* The scroll-edge observer needs the scroller mounted even when the list is empty. */}
          <div className="paycheck-scroll" ref={scrollRef} tabIndex={profiles.length ? 0 : undefined}
            role="region" aria-label="Profile history columns">
            {profiles.length > 0 && (
              <table className="data-table">
                <thead>
                  <tr>
                    {/* Sticky left, the actions sticky right (panels.css, spec §7): the identity and
                        the row's controls frame a scrollable middle at every width. */}
                    <th className="col-identity">Effective</th>
                    <th data-group="Pay" className="num">Salary</th>
                    <th className="num">Periods</th>
                    <th data-group="Contributions" className="num">Traditional</th>
                    <th className="num">Roth</th>
                    <th className="num">After-tax</th>
                    <th className="num">ESPP</th>
                    <th data-group="Withholding" className="num">Withholding</th>
                    <th className="num">Withholding (fed)</th>
                    <th className="num">Withholding (state)</th>
                    <th data-group="Benefits" className="num">Dental &amp; vision</th>
                    <th className="num">HSA</th>
                    <th>HSA coverage</th>
                    <th data-group="Notes">Notes</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {profiles.map((profile) => (
                    <tr
                      key={profile.id} data-profile-id={profile.id} aria-current={editingId === profile.id ? true : undefined}
                      className={profile.id === editingId ? 'is-editing' : undefined}
                      data-compared={compared?.id === profile.id || undefined}
                      onClick={event => {
                        // Following the date link, operating on a record, and copying text are
                        // independent of choosing a row to compare.
                        if ((event.target as Element).closest('button, input, a, .row-actions')) return
                        if (window.getSelection()?.isCollapsed === false) return
                        inspect(profile.id)
                      }}
                    >
                      <td className="col-identity">
                        <div className="profile-identity">
                          <input type="radio" name="compare-profile" checked={compared?.id === profile.id}
                            aria-label={`Compare profile effective ${formatDate(profile.effective_date)}`}
                            onChange={() => inspect(profile.id)}
                            onClick={() => { if (compared?.id === profile.id) inspect(profile.id) }} />
                          <button
                            type="button"
                            className="profile-summary-link"
                            aria-pressed={profile.id === shownId}
                            aria-label={`Show the breakdown for ${formatDate(profile.effective_date)}`}
                            aria-description="Opens the Summary tab"
                            title="Open in Summary"
                            onClick={() => onSelect(profile.id)}
                          >
                            {formatDate(profile.effective_date)}<ArrowRight size={13} aria-hidden="true" />
                          </button>
                          {(profile.in_force || profile.effective_date > today || pinnedId === profile.id) && (
                            <span className="profile-when" data-current={profile.in_force || undefined}>
                              {[profile.in_force ? 'In effect' : profile.effective_date > today ? 'Future' : null,
                                pinnedId === profile.id ? 'Pinned in Summary' : null].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="num">{formatCurrency(profile.annual_salary)}</td>
                      <td className="num">{profile.pay_periods_per_year}</td>
                      <td className="num">{formatPct(profile.trad_401k_pct, { signed: false })}</td>
                      <td className="num">{formatPct(profile.roth_401k_pct, { signed: false })}</td>
                      <td className="num">
                        {formatPct(profile.after_tax_401k_pct, { signed: false })}
                      </td>
                      <td className="num">{formatPct(profile.espp_pct, { signed: false })}</td>
                      <td className="num">
                        {formatPct(profile.withholding_pct, { signed: false })}
                      </td>
                      {/* An em dash on a null, by formatPct's own rule — never "0.0%": these
                          two are unentered until a paystub says otherwise, and a confident zero
                          would read as a rate somebody typed. */}
                      <td className="num">
                        {formatPct(profile.fed_withholding_pct, { signed: false })}
                      </td>
                      <td className="num">
                        {formatPct(profile.state_withholding_pct, { signed: false })}
                      </td>
                      <td className="num">{formatCurrency(profile.dental_vision_per_check)}</td>
                      <td className="num">{formatCurrency(profile.hsa_per_check)}</td>
                      {/* The stored tier in the plan's words. The map is total over the union,
                          so the `??` only ever answers a payload from a newer server. */}
                      <td>{COVERAGE_LABELS.get(profile.hsa_coverage) ?? profile.hsa_coverage}</td>
                      {/* The cell ellipsises a long note (PaycheckPage.css), so the full text
                          is the hover title — `undefined`, never null, or React would render a
                          literal title="null" on every unnoted row. */}
                      <td className="paycheck-notes-cell" title={profile.notes ?? undefined}>
                        {profile.notes ?? '—'}
                      </td>
                      {/* Edit on hover / focus, Delete in the row's menu (2026-12-16 secondary tabs UX
                          spec §3.4). The row's own click ignores this cell — the kebab and the open
                          menu inside it included. */}
                      <td className="row-actions">
                        <RowActions
                          name={`the profile effective ${formatDate(profile.effective_date)}`}
                          locked={busy}
                          primary={
                            <BusyButton
                              type="button"
                              className="button"
                              aria-label={`Edit the profile effective ${formatDate(
                                profile.effective_date,
                              )}`}
                              aria-haspopup="dialog"
                              data-edit inert={busy} onClick={() => startEdit(profile)}
                            >
                              Edit
                            </BusyButton>
                          }
                          danger={
                            <BusyButton
                              type="button"
                              className="button"
                              aria-label={`Delete the profile effective ${formatDate(
                                profile.effective_date,
                              )}`}
                              disabled={busy}
                              data-delete onClick={() => remove(profile)}
                            >
                              Delete
                            </BusyButton>
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {/* A SIBLING of the scroller, not a child of it: fifteen columns overflow the strip,
              and a control parked at the end of a horizontally scrolled one is a control the
              user has to go looking for sideways. It belongs to the table as a whole. */}
          {profiles.length > 0 && pinnedId !== null && (
            <button
              type="button"
              className="button paycheck-current"
              aria-label="Show the current profile"
              onClick={onShowCurrent}
            >
              Show the current profile
            </button>
          )}
          {/* "+ New profile" (2026-12-08 manage tabs redesign spec §1.1, §3.1): the slot under the
              history. It opens the form in a dialog and always stays, behind the scrim while the dialog
              is open: Close, Escape and × hand the caret back to it, from a dialog a remount opened too
              (an Apply's, the Summary's "Add a profile").
              While the form holds an unsaved add draft it reads "+ New profile · draft kept". The
              dialog's opening focus puts the caret on the date — the box an Edit focuses too (spec §1.2). */}
          <FormAddSlot inset={dialog} label="+ New profile" draftKept={feedback.dirty && editingId === null} />
        </div>
        {compared && comparisonOpen && <ProfileComparison profile={compared} previous={previous} />}
      </div>
      {/* The form in a large dialog (2026-12-09 dialog surfaces spec §4 row #10). Never unmounted: closed,
          it waits in the provider's hidden holder with its own `hidden` set (spec §10.1 C7), so its
          draft, its refs and its listeners stay where they are. The dialog's header carries the title
          and the mode words the inset's title row showed, and its body is the frame (spec §10). */}
      <Dialog {...dialogProps}>
        <form
          ref={editorRef}
          hidden={!shown}
          onChangeCapture={() => { setError(null); saveState.clearError() }}
          // The grammar's inset classes, its own frame neutralised in the dialog body (dialog.css); the
          // raised variant was the inline inset's lift off the card, which the dialog now draws.
          className="paycheck-form form-inset"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          {/* No title row of its own: the dialog's header carries what the form does (its title) and,
              muted, the row it edits or what a new one starts from (its subtitle) — the inset's h3 and
              mode words, which a dialog does not draw twice (spec §10). */}
          {/* Titled groups in the fields' own order (spec §1.3, §3.1): they add boundaries and never
              reorder — the DOM order of the boxes is exactly the one the form always had. */}
          <fieldset className="form-group">
            <legend className="form-group-title">Pay</legend>
            <div className="form-fields">
              <label className="form-field">
                Effective date
                <input
                  // The form's first entry field, so the save-success path can hand the caret
                  // back to it by id (spec §5.1's focus-return).
                  id="paycheck-effective-date"
                  className="field-input"
                  type="date"
                  name="effective_date" value={form.effective_date}
                  onChange={(e) => set('effective_date')(e.target.value)}
                />
              </label>
              {/* The figure boxes are AmountInputs: select-all on focus, canonical on blur, a
                  formatted echo while blurred (the percents echo "13%", the money boxes
                  "$150,000.00"). No data-entry-scope on this form — it is one profile, so Enter
                  stays the browser's own implicit submit. */}
              <label className="form-field">
                Annual salary
                <AmountInput id="paycheck-annual_salary" value={form.annual_salary} onValueChange={set('annual_salary')} />
              </label>
              <label className="form-field">
                Pay periods per year
                <input
                  className="field-input"
                  inputMode="numeric"
                  name="pay_periods_per_year" value={form.pay_periods_per_year}
                  onChange={(e) => set('pay_periods_per_year')(e.target.value)}
                />
              </label>
            </div>
          </fieldset>
          <fieldset className="form-group">
            <legend className="form-group-title">Contributions</legend>
            <div className="form-fields">
              {PCT_FIELDS.filter(({ field }) => field !== 'withholding_pct').map(pctBox)}
            </div>
          </fieldset>
          <fieldset className="form-group">
            <legend className="form-group-title">Withholding &amp; benefits</legend>
            <div className="form-fields">
              {PCT_FIELDS.filter(({ field }) => field === 'withholding_pct').map(pctBox)}
              <label className="form-field">
                Dental &amp; vision
                <AmountInput
                  id="paycheck-dental_vision_per_check" value={form.dental_vision_per_check}
                  onValueChange={set('dental_vision_per_check')}
                />
              </label>
              <label className="form-field">
                HSA
                <AmountInput id="paycheck-hsa_per_check" value={form.hsa_per_check} onValueChange={set('hsa_per_check')} />
              </label>
              <label className="form-field">
                HSA coverage
                {/* A tier, not a figure: the three stored values are the whole domain, so this is
                    a select and there is nothing to validate at submit. */}
                <select
                  className="field-input"
                  name="hsa_coverage" value={form.hsa_coverage}
                  onChange={(e) => setCoverage(e.target.value)}
                >
                  {HSA_COVERAGES.map(({ value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </fieldset>
          {/* One group around four boxes, because the match is a POLICY, not four unrelated
              columns — and the sentence under them reads it back in the order it applies. */}
          <fieldset className="form-group">
            <legend className="form-group-title">Employer 401(k) match</legend>
            <div className="form-fields">
              {MATCH_FIELDS.map(({ field, label, rate }) => (
                <label className="form-field" key={field}>
                  {label}
                  <AmountInput
                    kind={rate ? 'percent' : 'money'}
                    id={`paycheck-${field}`} value={form[field]}
                    onValueChange={set(field)}
                  />
                </label>
              ))}
            </div>
            <p className="form-field-note paycheck-match-words">{matchWords(form)}</p>
          </fieldset>
          {/* The match's twin, and the same shape around it: the employer's HSA deposit is a
              POLICY, not three unrelated columns, and the sentence reads it back in the order
              it applies. */}
          <fieldset className="form-group">
            <legend className="form-group-title">Employer HSA contribution</legend>
            <div className="form-fields">
              {EMPLOYER_HSA_FIELDS.map(({ field, label, money }) =>
                money ? (
                  <label className="form-field" key={field}>
                    {label}
                    <AmountInput id={`paycheck-${field}`} value={form[field]} onValueChange={set(field)} />
                  </label>
                ) : (
                  // The note sits OUTSIDE the label, under its box: a label's text is its accessible
                  // name, and a caveat swallowed into it would rename the box.
                  <div className="form-field" key={field}>
                    <label className="form-field">
                      {label}
                      {/* A count gets a plain box: a currency mask would print "$2.00" people. */}
                      <input
                        className="field-input"
                        inputMode="numeric"
                        name={field} value={form[field]}
                        onChange={(e) => set(field)(e.target.value)}
                      />
                    </label>
                    {/* Self-only coverage covers nobody else, so the per-head amount is only ever
                        earned under family coverage (spec §2.5). */}
                    <span className="form-field-note">Counts only with family coverage.</span>
                  </div>
                ),
              )}
            </div>
            <p className="form-field-note paycheck-match-words">{employerHsaWords(form)}</p>
          </fieldset>
          {/* The all-in rate's optional split, LAST and behind a disclosure (2026-09-13 polish
              spec §11; audit W8): it is blank for most rows until a paystub says otherwise, and
              sitting between the pay figures and the deductions it split the primary fields.
              Keyed on the row being edited, so a stored split opens it and a new row without one
              starts shut; defaultOpen is read once per key, which is exactly that. */}
          <Disclosure
            key={editingId ?? 'new'}
            summary="Withholding split (optional)"
            className="paycheck-split"
            defaultOpen={form.fed_withholding_pct !== '' || form.state_withholding_pct !== ''}
          >
            <div className="form-fields">
              {OPTIONAL_PCT_FIELDS.map(({ field, label }) => (
                <label className="form-field" key={field}>
                  {label}
                  <AmountInput kind="percent" id={`paycheck-${field}`} value={form[field]} onValueChange={set(field)} />
                </label>
              ))}
            </div>
            <p className="form-field-note paycheck-match-words">{WITHHOLDING_SPLIT_HINT}</p>
          </Disclosure>
          {/* Free text across the form's full width (spec §3.1); the grammar draws it in the UI font. */}
          <label className="form-field paycheck-notes">
            Notes
            <input
              className="field-input"
              name="notes" value={form.notes}
              onChange={(e) => set('notes')(e.target.value)}
            />
          </label>
          {shown && (latest || editingId !== null) && <DraftChanges value={form}
            previous={editingId !== null ? profiles.find(p => p.id === editingId) : latest} />}
          <div className="paycheck-form-actions form-inset-foot">
            <SaveButton type="submit" className="button button-primary" state={saveState} inert={busy && saveState.status !== 'saving'}>
              {editingId !== null ? 'Save profile' : 'Add profile'}
            </SaveButton>
            {editingId !== null && (
              <BusyButton
                type="button"
                className="button"
                aria-label="Cancel the profile edit"
                 onClick={cancelEdit} inert={busy}
              >
                Cancel
              </BusyButton>
            )}
            {/* Add mode (spec §1.2): closes the dialog, keeps the draft and hands the caret to the slot;
                named "Close the new profile form". Escape and the dialog's × do the same (useFormDialog). */}
            <FormInsetClose inset={dialog} what="new profile" />
            {/* Discard draft (2026-12-09 dialog polish spec §5): for the draft the slot calls kept. The new
                profile an add's save leaves — a copy of the latest, its date and note blank — read clean
                again (an Apply's scenario included), its refusals cleared. The clean seed moves with it, as
                an add's save moves it (`saved` with no row, DividendsPanel's carry-forward): `begin` would
                also drop a landing still pending — an edit saved a moment ago, its row held for this dialog. */}
            <FormInsetDiscard
              inset={dialog}
              draft={feedback.dirty && editingId === null}
              what="new profile"
              onDiscard={() => {
                const next = newProfileForm(latestOf(current.current.profiles))
                setForm(next)
                setFromApply(false)
                feedback.saved(next, null, false)
                setError(null)
                saveState.clearError()
              }}
            />
            {/* Every inset's foot reads the same way (spec §1.4): its buttons first — the submit, then
                Cancel or Close — then the status words, then a failed save's message on a line of its
                own (the grammar's .form-inset-foot .error-banner, panels.css). */}
            <SaveStatus state={saveState} />
            {/* A save that failed, not a feed that is behind: the bare alert, with no stale cue and
                nothing to retry — the form itself is the retry. */}
            <FeedBanner error={error} />
          </div>
        </form>
      </Dialog>
    </section>
  )
}

// ── Page ────────────────────────────────────────────────────────────────────────────────

// Per-profile, per-person snapshot key. null profile = whichever profile the server picks
// for today; null person = the primary — and the primary's key keeps its ORIGINAL,
// unsuffixed shape. A changed key would silently cold-start every first paint on this page
// for the single-earner household this app has had until now (2026-08-27 spec §1).
function breakdownKey(profileId: number | null, personId: number | null): string {
  const base = `paycheck:breakdown:${profileId ?? 'current'}`
  return personId === null ? base : `${base}:person:${personId}`
}

const PAGE_SECTIONS = [{"id":"summary","label":"Summary"},{"id":"changes","label":"Try changes"},{"id":"profiles","label":"Profiles"}] as const

export default function PaycheckPage() {
  const views = useLocalSections(PAGE_SECTIONS, 'summary', { resolveLegacy: ({ searchParams, hash }) => searchParams.has('profile') ? 'summary' : hash.includes('profile') ? 'profiles' : searchParams.has('scenario') || searchParams.has('whatif') || hash.includes('try') ? 'changes' : null })
  // The scope row's person chip IS this page's person picker (spec §6), so the URL — not a
  // piece of page state — is where the pick lives.
  const { scope } = useScope({ owner: true })
  const [searchParams] = useSearchParams()
  const profileArrival = searchParams.get('profile')
  const [profileArrivalNote, setProfileArrivalNote] = useState<string | null>(null)

  const [profiles, setProfiles] = useState<PaycheckProfileOut[] | null>(
    () => getSnapshot<PaycheckProfileOut[]>('paycheck:profiles') ?? null,
  )
  // Both *Error slots hold an `errorDetail` DETAIL, not a sentence: the page composes one
  // banner from them below, and the breakdown's 404 prose keeps the server's own words
  // (2026-09-05 motion spec §9).
  const [profilesError, setProfilesError] = useState<string | null>(null)
  const [profilesBusy, setProfilesBusy] = useState(true)

  const cachedBreakdown = getSnapshot<PaycheckBreakdownOut>(breakdownKey(null, null))
  const [breakdown, setBreakdown] = useState<PaycheckBreakdownOut | null>(
    cachedBreakdown ?? null,
  )
  // The check the page is actually SHOWING. The revalidation skip below is judged against
  // this, never against the snapshot cache: render and cache diverge across person
  // switches (a partner 404 nulls the render while the cache stays warm; a warm partner
  // key belongs to a different person than the one on screen), and skipping on the cache
  // stranded the page there (2026-08-28 bug).
  const shownBreakdown = useRef<PaycheckBreakdownOut | null>(cachedBreakdown ?? null)
  // ...kept in step with the render by an effect, never written by hand: the person adopt
  // runs DURING render (where a ref write would survive a discarded render), and a peeked
  // paint that left the ref behind made the identical live payload look like a change —
  // re-arming the count-up and the flow's entrance on a switch back to a person already
  // seen. A ref write in an effect body is not state, so react-hooks 7 does not apply.
  useEffect(() => {
    shownBreakdown.current = breakdown
  }, [breakdown])
  // false once a revalidation actually CHANGES the data — the flow may animate again.
  const [fromCache, setFromCache] = useState(cachedBreakdown !== undefined)
  const [breakdownError, setBreakdownError] = useState<string | null>(null)
  // The 404 branch is not a failure to recover from — it is "there is nothing to model
  // yet", so it gets its own flag rather than the error banner: an empty seed has no
  // profile to break down, and the answer is "Add a profile" — the New profile dialog, over the
  // Profiles tab (2026-12-09 dialog surfaces spec D24) — not a Retry.
  const [breakdownMissing, setBreakdownMissing] = useState(false)
  const [breakdownBusy, setBreakdownBusy] = useState(true)
  // An OBJECT, not a bare id: a fresh identity re-runs the load effect, so a write can
  // refetch the SAME waterfall (TaxesPage's `selection`). BOTH axes use null for "the
  // default" — null profile = whichever profile is in force, null person = the primary,
  // sent as no query param at all. That one convention is what keeps the single-earner
  // request, snapshot key and create body byte-identical to the pre-batch page.
  const [selection, setSelection] = useState<{
    profileId: number | null
    personId: number | null
  }>({ profileId: null, personId: null })
  // The chips' source. Fetched on its own, never folded into either load above: the
  // switcher is an affordance, and a household hiccup must not cost the waterfall
  // (NetWorthPage's isolated-fetch posture). null covers both "not loaded" and "failed".
  // Seeded from the row's OWN snapshot key so the page and the scope row agree on the first
  // paint: without it the chips could be up (ScopeBar paints from the snapshot) while the
  // page still believed there was nobody to switch between, and a chip press would do
  // nothing until this fetch answered.
  const [household, setHousehold] = useState<HouseholdOut | null>(
    () => getSnapshot<HouseholdOut>(HOUSEHOLD_SNAPSHOT) ?? null,
  )
  const [householdSettled, setHouseholdSettled] = useState(false)
  // One in-force breakdown per person, fetched on its OWN so a partner failure costs the
  // tile and nothing else. Deliberately NOT derived from the waterfall above: that one
  // follows the chips and any pinned row, while this figure is always "the profile in
  // force for each person" (spec §5). Only people who answered are in here.
  const [householdNets, setHouseholdNets] = useState<
    { name: string; monthlyNet: string }[] | null
  >(null)
  // Bumped by a profile write — a new profile can change whose profile is in force.
  const [householdNonce, setHouseholdNonce] = useState(0)
  // Apply from the Try it card (2026-09-03 planning-sandboxes spec §9): the seed pre-fills the
  // profile form by REMOUNTING the panel with it (the nonce rides its key) — an explicit user
  // action, so replacing a half-typed row is the asked-for outcome, and no effect ever
  // setStates to do it. The form's own Add profile stays the only write. The Summary's "Add a
  // profile" makes the same request with no seed (2026-12-09 dialog surfaces spec D24): the
  // remount opens the New profile dialog on the plain new-profile form, which a draft kept from
  // an earlier add gives way to, as it does to an Apply.
  //
  // `forKey` is the profile panel's key AT THE MOMENT OF THE CLICK. The panel remounts for
  // reasons of its own — a person chip, the household landing and flipping `switchable` —
  // and a seed with no owner attached would be handed to whichever form mounted next: one
  // person's scenario opening in another person's New profile dialog, the caret on its date,
  // as if they had asked for it (review I1).
  const [formRequest, setFormRequest] = useState<{
    /** Apply's scenario; none for "Add a profile". */
    seed?: ApplySeed
    nonce: number
    forKey: string
  } | null>(null)

  // Two INDEPENDENT loads: a breakdown 404 must not blank the profile table, so each
  // carries its own sequence guard, its own banner and its own busy flag.
  const profilesSeq = useRef(0)
  const breakdownSeq = useRef(0)
  const householdSeq = useRef(0)

  // Primary first, then everyone else by id — the order NetWorthPage's owner chips use, so
  // a person sits in the same place on both pages. The `?? []` lives INSIDE the memo: a
  // fresh literal in the dep list would re-sort on every render.
  const orderedPeople = useMemo(
    () =>
      [...(household?.people ?? [])].sort(
        (a, b) => Number(b.is_primary) - Number(a.is_primary) || a.id - b.id,
      ),
    [household],
  )
  // One earner means there is nothing to switch between: no chips, no household tile, no
  // person param, no filtered history — the page is the pre-batch one, pinned by test.
  const switchable = orderedPeople.length > 1
  // The person the page is ABOUT: the chip's pick, or the primary when nothing is picked.
  // Only ever compared against a row's person_id — the WIRE still gets selection.personId,
  // which stays null for the primary.
  const activePersonId = selection.personId ?? orderedPeople[0]?.id ?? null

  // Promise callbacks only — no setState in an effect's synchronous body (react-hooks 7).
  // The mount fetches are covered by the initial busy values; the handlers below flip them.
  const loadProfiles = () => {
    const seq = ++profilesSeq.current
    return fetchProfiles()
      .then((data) => {
        if (seq !== profilesSeq.current) return
        const previous = getSnapshot<PaycheckProfileOut[]>('paycheck:profiles')
        setSnapshot('paycheck:profiles', data)
        setProfilesError(null)
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(data)) return
        setProfiles(data)
      })
      .catch((err: unknown) => {
        if (seq !== profilesSeq.current) return
        // The previous payload is KEPT: a failed reload here describes the same profiles,
        // and dropping them would also destroy a half-typed row in the panel's form
        // (EsppPage's same-entity rule). The banner appends the stale cue only when a
        // table is actually still on screen.
        setProfilesError(errorDetail(err))
      })
      .finally(() => {
        if (seq === profilesSeq.current) setProfilesBusy(false)
      })
  }

  useEffect(() => {
    loadProfiles()
  }, [])

  // Once per visit, and deliberately not part of `loadProfiles`: setState lives in the
  // promise continuations, never in the effect's synchronous body (react-hooks 7).
  useEffect(() => {
    fetchHousehold()
      .then(setHousehold)
      .catch(() => {
        /* keep whatever the snapshot had, as ScopeBar does: the switcher is an affordance,
           and a household hiccup must not cost the waterfall */
      })
      .finally(() => setHouseholdSettled(true))
  }, [])

  // Two GETs on a two-person household, once per household load (and once per write), and
  // no requests at all for one person: the price of a figure that cannot drift with a chip
  // press. Sequence-guarded like the page's other two loads, because a save landing while
  // these are in flight would otherwise let the older pair overwrite the newer.
  useEffect(() => {
    if (orderedPeople.length < 2) return
    const seq = ++householdSeq.current
    Promise.all(
      orderedPeople.map((person, index) =>
        // Index 0 is the primary, whose param is omitted — the wire's back-compat default.
        fetchBreakdown(undefined, index === 0 ? undefined : person.id)
          .then((data) => ({ name: person.name, monthlyNet: data.monthly_net }))
          // A person with no profile in force 404s; a partner-side outage 5xxs. Both mean
          // "no figure for them", which is what keeps the tile absent rather than half a
          // household presented as a whole one (spec §6).
          .catch(() => null),
      ),
    ).then((legs) => {
      if (seq !== householdSeq.current) return
      setHouseholdNets(
        legs.filter((leg): leg is { name: string; monthlyNet: string } => leg !== null),
      )
    })
  }, [orderedPeople, householdNonce])

  // The chain lives inline rather than in a useCallback: this component owns nine setters,
  // and manual memoization React Compiler cannot preserve drops the whole component out of
  // compilation (MonthlyUpdatePage's note).
  useEffect(() => {
    const seq = ++breakdownSeq.current
    // A source link names one historical check. Verify its ownership before fetching
    // or painting a different in-force profile while the two rosters arrive.
    if (profileArrival !== null) return
    fetchBreakdown(selection.profileId ?? undefined, selection.personId ?? undefined)
      .then((data) => {
        if (seq !== breakdownSeq.current) return
        const key = breakdownKey(selection.profileId, selection.personId)
        setSnapshot(key, data)
        setBreakdownError(null)
        setBreakdownMissing(false)
        // Identical payload: nothing re-renders, the flow stays still (spec §1) — judged
        // against the RENDERED check, never the snapshot cache (see shownBreakdown).
        // A person switch that peeked a warm key IS skipped here, because the mirror
        // effect above has already moved the ref onto the peeked check: the flow and the
        // count-up stay still on a switch back to a person already seen.
        if (
          shownBreakdown.current !== null &&
          JSON.stringify(shownBreakdown.current) === JSON.stringify(data)
        )
          return
        setFromCache(false)
        setBreakdown(data)
      })
      .catch((err: unknown) => {
        if (seq !== breakdownSeq.current) return
        const missing = err instanceof ApiError && err.status === 404
        // A 404 is the one failure that DROPS the payload: the profile behind it is gone
        // (or there never was one), so there is nothing left for the waterfall to be about.
        // Anything else keeps it — the panel names its own profile, so a stale waterfall
        // under the cue below still says whose it is.
        if (missing) setBreakdown(null)
        setBreakdownMissing(missing)
        setBreakdownError(errorDetail(err))
      })
      .finally(() => {
        if (seq === breakdownSeq.current) setBreakdownBusy(false)
      })
  }, [selection, profileArrival])

  // "We are fetching" flips live in the handlers that cause a fetch, never in the effect.
  const reloadProfiles = () => {
    setProfilesBusy(true)
    setProfilesError(null)
    return loadProfiles()
  }

  /**
   * Point the waterfall somewhere and start a load for it. `next` is handed the selection
   * as it is AT THE MOMENT React applies it, never as it was when this was called — the
   * only caller that can be stale is the one that runs from a write's promise, and a row
   * pressed while that write was in flight must not be undone by it (review M1).
   *
   * Always a fresh object, so the load effect re-runs even when the id is unchanged.
   */
  const reselectWith = (next: (current: number | null) => number | null) => {
    setProfileArrivalNote(null)
    setBreakdownBusy(true)
    setBreakdownError(null)
    // Cleared TOGETHER with the error it is a flavour of: the empty state renders
    // `breakdownError` as prose, so leaving `missing` up with the error gone would print a
    // literal "null — add one below…" for the whole of the next load (EsppPage's note).
    setBreakdownMissing(false)
    // The person is CARRIED, never reset: this helper re-points the profile axis only
    // (a row press, a delete's fallback, a write's refetch), and dropping the chip's pick
    // here would silently walk the page back to the primary after every save.
    setSelection((current) => ({
      profileId: next(current.profileId),
      personId: current.personId,
    }))
  }

  const reselect = (profileId: number | null) => reselectWith(() => profileId)

  const selectProfile = (id: number) => {
    views.setSection('summary')
    // Re-pressing the row that is already shown must not refetch (MonthlyUpdatePage's
    // same-month lesson: the identity would change and the panel would blink).
    if (id === selection.profileId) return
    reselect(id)
  }

  const showCurrent = () => {
    views.setSection('summary')
    if (selection.profileId === null) return
    reselect(null)
  }

  /**
   * Move the whole page to a person. `null` is the primary — no param on the wire.
   *
   * The pinned profile is DROPPED: it belongs to the person being left, and asking for one
   * person's profile id under another's scope is either a 404 or, worse, someone else's
   * check under this person's name. The switch always lands on "whichever profile is in
   * force for them", which is the same place the page opens on.
   *
   * RENDER-SAFE: its only caller is the adopt block below, which runs during render, so
   * this is state setters and nothing else — `shownBreakdown` is mirrored from `breakdown`
   * by an effect, never written here (a ref written mid-render survives a discarded one).
   * The adopt block also owns the "already there" check, so there is no guard here to go
   * stale against a closure.
   */
  const selectPerson = (personId: number | null) => {
    setBreakdownBusy(true)
    setBreakdownError(null)
    setBreakdownMissing(false)
    // Already-seen person: paint their in-force check instantly and revalidate underneath
    // (the sibling pages' handler-side seed — Overview's showFlowYear, Calendar's
    // showMonth). A cold key keeps the old check dimmed under the busy flag, as before.
    const peeked = getSnapshot<PaycheckBreakdownOut>(breakdownKey(null, personId))
    if (peeked !== undefined) {
      setFromCache(true)
      setBreakdown(peeked)
    }
    // An applied scenario belongs to the person it was modelled for; leaving them drops it
    // (the same reason the pinned profile is dropped just above), and an "Add a profile" with it.
    // The key check at the mount below is the fence — this only keeps a parked request from
    // coming back on a switch home.
    setFormRequest(null)
    setSelection({ profileId: null, personId })
  }

  // The chip's pick arrives through the URL, so it is adopted DURING render — state setters
  // only, no effect (the CategoriesPanel idiom; a setState in an effect body is react-hooks 7).
  // null / joint / an unknown id all mean the primary, exactly what `selection.personId ===
  // null` has always meant on the wire, so a stale link or a remembered `joint` from another
  // page lands on the person this page has always opened with rather than on nothing.
  const primaryId = orderedPeople[0]?.id ?? null
  const wantedPersonId: number | null =
    !switchable ||
      typeof scope.owner !== 'number' ||
      scope.owner === primaryId ||
      !orderedPeople.some((p) => p.id === scope.owner)
      ? null
      : scope.owner
  if (wantedPersonId !== selection.personId) selectPerson(wantedPersonId)

  // Use the check actually on screen, including a retained same-person check while
  // another profile loads. Never attach that retained profile to a newly picked owner.
  const assistantOwner = wantedPersonId ?? primaryId ?? breakdown?.profile.person_id ?? null
  const assistantProfile = profileArrival === null && !breakdownMissing
    && breakdown?.profile.person_id === assistantOwner ? breakdown.profile : null
  useAssistantView({
    owner: assistantOwner,
    person: assistantOwner,
    profile: assistantProfile?.id ?? null,
    profileEffectiveDate: assistantProfile?.effective_date ?? null,
  })

  // The history table follows the chips — client-side, because the router answers with one
  // ordered list for every person (spec §4.1), so a chip press costs the table nothing.
  // UNFILTERED whenever there is nobody to switch between, which includes a FAILED
  // household fetch: with no person to filter by, an empty table would be a lie, and
  // today's whole list is the honest degradation (spec §6).
  const shownProfiles = useMemo(
    () =>
      profiles === null || !switchable
        ? (profiles ?? [])
        : profiles.filter((p) => p.person_id === activePersonId),
    [profiles, switchable, activePersonId],
  )
  // The person on screen has no profile yet: the Summary's empty state offers "Add a profile".
  const noProfiles = shownProfiles.length === 0

  const arriveOnProfile = useCallback((raw: string) => {
    const showCurrentFallback = (note: string) => {
      setProfileArrivalNote(note)
      setBreakdownBusy(true)
      setBreakdownError(null)
      setBreakdownMissing(false)
      setSelection({ profileId: null, personId: wantedPersonId })
    }
    if (!/^\d{1,10}$/.test(raw) || Number(raw) < 1) {
      showCurrentFallback('That profile link is invalid. Showing the current profile.')
      return
    }
    if (profilesBusy || !householdSettled) return false
    const requested = profiles?.find((profile) => profile.id === Number(raw))
    const ownerId = wantedPersonId ?? primaryId
    if (household === null || profiles === null) {
      showCurrentFallback('Could not verify this profile’s owner. Showing the current profile.')
      return
    }
    if (!requested || ownerId === null || requested.person_id !== ownerId) {
      showCurrentFallback('That profile is not available for the selected person. Showing the current profile.')
      return
    }
    setProfileArrivalNote(null)
    setBreakdownBusy(true)
    setBreakdownError(null)
    setBreakdownMissing(false)
    setSelection({ profileId: requested.id, personId: wantedPersonId })
  }, [profilesBusy, householdSettled, profiles, household, wantedPersonId, primaryId])
  useArrivalValue('profile', arriveOnProfile)

  // The profile panel's identity: the chip's pick, and whether the list is scoped yet (see
  // the mount below). A request to open the form — an Apply's seed, an "Add a profile" — is only
  // ever handed to the panel it was made FROM.
  const profilesKey = `${selection.personId ?? 'primary'}:${switchable ? 'scoped' : 'unscoped'}`
  const requestForPanel = formRequest?.forKey === profilesKey ? formRequest : null

  // Ask for the New profile dialog — an Apply, with its seed, or the Summary's "Add a profile", with
  // none (spec D24) — right after the press switches to the Profiles tab. The tab switch is a router
  // navigation, which BrowserRouter commits as a transition. The request joins it, so the keyed
  // remount — which opens the New profile dialog, the caret on its date — commits with the Profiles
  // tab showing, and the dialog opens over the tab it belongs to. Set at once, the remount committed
  // first, and the dialog opened over the tab the press came from a beat before the tab behind it
  // switched.
  const requestProfileForm = (seed?: ApplySeed) => {
    startTransition(() => {
      setFormRequest((current) => ({ seed, nonce: (current?.nonce ?? 0) + 1, forKey: profilesKey }))
    })
  }

  // The check the Summary shows — the Feed's data and busy, read once for the tile row as well.
  const summaryCheck = breakdownMissing || profileArrival !== null ? null : breakdown
  const summaryBusy = profileArrival !== null || (breakdownBusy && !breakdownMissing)

  // A profile write moves BOTH halves of the page: the list, and the waterfall (a deleted
  // profile takes its own breakdown with it, so the selection falls back to the server's
  // default rather than 404ing on an id that no longer exists).
  const onProfilesChanged = (deletedId?: number) => {
    const reloaded = reloadProfiles()
    // Decided on the CURRENT selection, not on the one this callback closed over when the
    // save was submitted: a row pressed DURING the write is the user's latest word, and
    // reading `selection.profileId` here would quietly revert it when the promise resolved.
    reselectWith((current) =>
      deletedId !== undefined && deletedId === current ? null : current,
    )
    // The tile's legs are the profiles IN FORCE, and this write may have changed which
    // those are (a new row dated today displaces the current one). A nonce rather than a
    // direct call: the effect above owns the sequence guard.
    setHouseholdNonce((n) => n + 1)
    return reloaded
  }

  // ONE banner for the page's two parallel loads (spec §9), with ONE Retry for whichever
  // parts failed: the user asked for the page, not for a feed.
  const loadBanner = describeLoadFailures([
    // A 404 is not recoverable here: the empty state carries it, and a Retry over "add a profile"
    // answers the wrong question.
    {
      noun: 'the breakdown',
      detail: breakdownMissing ? null : breakdownError,
      stale: breakdown !== null,
    },
    { noun: 'the profiles', detail: profilesError, stale: profiles !== null },
  ])
  const retryFailedLoads = () => {
    if (!breakdownMissing && breakdownError !== null) reselect(selection.profileId)
    if (profilesError !== null) reloadProfiles()
  }

  return (
    <div className="page paycheck-page refined-page">
      <PageFrame
        title="Paycheck"
        sections={<LocalSectionNav state={views} label="Paycheck views" />}
        // No All and no Joint: a paycheck belongs to ONE person (spec §6), and the chip that
        // used to live in `.paycheck-person-row` is this row now.
        scopeRow={<ScopeBar owner={{ joint: false, all: false }} />}
        // Nothing is loaded page-wide: the two feeds below own their own lifecycles, so the
        // frame is only the title row and the scope row — plus the cached-paint flag, which
        // every ChartCard under it reads to render still (spec §1).
        resource={{ status: 'ready', fromCache }}
      >
        {profileArrivalNote && <p className="hint" role="status">{profileArrivalNote}</p>}
        <FeedBanner error={loadBanner} retry={retryFailedLoads} />
        <div hidden={views.section !== 'summary'}>
          {/* Dimmed while a reload runs over figures already on screen (the ESPP strip's rule). */}
          <div className={`loading-dim${summaryCheck !== null && summaryBusy ? ' is-loading' : ''}`}>
            <SummaryTiles
              household={householdNets}
              householdPending={orderedPeople.length > 1 && householdNets === null}
              check={summaryCheck}
              checkPending={summaryCheck === null && summaryBusy}
              personName={switchable ? (orderedPeople.find((person) => person.id === summaryCheck?.profile.person_id)?.name ?? null) : null}
              still={fromCache}
            />
          </div>
        </div>
        <div hidden={views.section === 'profiles'}>
        <Feed
          data={summaryCheck}
          busy={views.section !== 'profiles' && summaryBusy}
          staleNoun="this breakdown"
          skeleton={{ height: FEED_SKELETON.paycheckBreakdown, label: 'Loading the breakdown…' }}
          empty={
            breakdownMissing ? (
              <section className="card">
                <h2 className="eyebrow">Per-check breakdown</h2>
                {/* The server's sentence, plus where to go next — and the two 404s mean
                    different things: "no paycheck profiles" is an empty database, while
                    "paycheck profile not found" is a pinned row that has since been deleted,
                    and telling THAT user to add a profile would be answering the wrong
                    question. */}
                <p className="empty-note">
                  {/* Judged on the FILTERED list: the person on screen may have no rows while
                      another person does, and "choose a profile below" beside an empty table
                      answers the wrong question (2026-08-28 bug report). */}
                  {shownProfiles.length > 0
                    ? `${breakdownError} — choose an available row in Profiles.`
                    : `${breakdownError} — add a profile to see the breakdown.`}
                </p>
                <button
                  type="button"
                  className="button"
                  // "Add a profile" opens the New profile dialog over Profiles (2026-12-09 dialog
                  // surfaces spec D24); "Choose a profile" is the tab alone, the table its answer.
                  aria-haspopup={noProfiles ? 'dialog' : undefined}
                  onClick={() => {
                    views.setSection('profiles')
                    // An explicit add, so it ends with the form in front of the reader, as it did
                    // inline: the same request as an Apply's, with no seed.
                    if (noProfiles) requestProfileForm()
                  }}
                >
                  {noProfiles ? 'Add a profile' : 'Choose a profile'}
                </button>
              </section>
            ) : undefined
          }
        >
          {(data) => (
            <>
              <LocalSectionPanel state={views} section="summary">
                {/* Breakdown beside its flow (2026-09-13 polish spec §12): the eleven lines and
                    the sankey that draws them are one story, read side by side; the pace strip
                    keeps the full width beneath. .card-grid collapses to one column under 1000px. */}
                <LinkedBreakdown data={data} />
                <PacePanel items={data.pace} />
              </LocalSectionPanel>
              <LocalSectionPanel state={views} section="changes">
                <TryItPanel
                  profileId={selection.profileId}
                  personId={selection.personId}
                  breakdown={data}
                  defaultOpen
                  onApply={(seed) => {
                    views.setSection('profiles')
                    requestProfileForm(seed)
                  }}
                />
              </LocalSectionPanel>
            </>
          )}
        </Feed>
        </div>
        <LocalSectionPanel state={views} section="profiles">
          <Feed
            data={profiles}
            busy={profilesBusy}
            staleNoun="the table"
            skeleton={{ height: FEED_SKELETON.paycheckProfiles, label: 'Loading profiles…' }}
          >
            {/* The render prop's argument is only proof that `profiles` is non-null: the table
              draws `shownProfiles`, the memo that scopes the one ordered list to the chip. */}
            {() => (
              /* Keyed by the CHIP's pick, and by whether the list is scoped yet. Switching
                 person must re-seed the carry-forward form from THAT person's latest row — a
                 half-typed row surviving the switch would be filed under the wrong person on
                 the next save. It reads `selection.personId` rather than the resolved
                 `activePersonId` so the primary's key is constant across a breakdown refetch
                 (the pre-batch behaviour: typed work survives). The `switchable` half is the
                 2026-09-03 fix: the profiles usually land BEFORE the household, so the panel
                 first mounts on the UNFILTERED list and seeds its form from whoever's row is
                 newest overall — the partner's, in production. Remounting once when the
                 household resolves re-seeds from the primary's own latest row; the only
                 typing that can be lost is whatever landed in that first instant. */
              <ProfilesPanel
                key={`${profilesKey}:${requestForPanel?.nonce ?? 0}`}
                profiles={shownProfiles}
                personId={selection.personId}
                shownId={breakdown?.profile.id ?? null}
                pinnedId={selection.profileId}
                onSelect={selectProfile}
                onShowCurrent={showCurrent}
                onChanged={onProfilesChanged}
                initialForm={requestForPanel?.seed}
                openOnMount={requestForPanel !== null}
              />
            )}
          </Feed>
        </LocalSectionPanel>
      </PageFrame>
    </div>
  )
}
