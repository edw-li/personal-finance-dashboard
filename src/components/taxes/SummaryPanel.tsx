import { Fragment, useMemo } from 'react'
import { FILING_STATUS_LABELS, jurisdictionLabel } from '../../api/taxes'
import ChartCard from '../ChartCard'
import { useChartLink, type ChartLink } from '../useChartLink'
import { SELECTION_UNITS } from '../../charts/selectionUnits'
import InfoHint from '../InfoHint'
import StatTile from '../StatTile'
import TableScroll from '../TableScroll'
import { metricReceipt } from '../../utils/metricReceipt'
import type {
  FilingStatus,
  PersonWageTaxOut,
  TaxSummaryOut,
  WageTaxOut,
} from '../../types/api'
import { formatCurrency, formatPct } from '../../utils/format'
import { TAX_LABELS, waterfallCsv, waterfallOption } from './taxChartOptions'
import type { TaxSection } from './taxSections'
// Only this component's own sheet, like its two siblings: the app-wide vocabulary
// (.card/.eyebrow/.kpi-row/.empty-note/.error-banner) is panels.css, which the PAGE
// imports — and StatTile brings it along regardless.
import './taxes.css'

// The engine's own deduction sentence (backend/app/services/tax_service.py
// DEDUCTION_MISSING_WARNING). Matched on its opening rather than reconstructed, because the
// year is inside it: with neither deduction stored the engine taxes AGI in full, which is
// the largest single way a freshly created year can be wrong, and it must not read like the
// muted housekeeping list beside it (2026-09-09 spec 4e).
const DEDUCTION_WARNING_OPENING = 'No standard or itemized deduction entered for'

// D2 (2026-08-31): the summary sections rendered as FIGURES, not only as chart geometry.
// One rule per column: Base is the jurisdiction's income context (agi / w2_income /
// gains_amount), Taxable the field its rates are actually walked over (taxable_income /
// taxable_wages) — so for capital gains "Taxable" is the ordinary income the gains stack
// on top of, and for NIIT the surcharged base. `niit` is optional on the wire (stored
// pre-C payloads): absence renders the em-dash convention, never a zero.
const taxGroups = ['Federal', 'State', 'Payroll', 'Investments'] as const
type TaxGroup = typeof taxGroups[number]

interface DetailRow {
  group: TaxGroup
  label: string
  base: string | null
  taxable: string | null
  tax: string | null
  rate: string | null
  // The earners behind a PER-WORKER row, indented under it. Only Social Security and
  // Disability ever carry any (Medicare is household-wide by statute), and only when they
  // say something the row above cannot — see `earnerRows`.
  people?: PersonWageTaxOut[]
  // Whether a taxable base BELOW the earner's wages is explained as a cap. True for Social
  // Security alone: its shortfall is the statutory wage base the walk stopped at, while an
  // SDI base can differ from W-2 wages for reasons that are not a cap at all.
  capNote?: boolean
}

/**
 * The earners to draw under a per-worker row — and, just as often, none.
 *
 * A sub-row is an EXPLANATION: it exists because the row above is a sum of bases, caps and
 * tables that differ. One earner walking the year's own table explains nothing, so that year
 * renders exactly as it did before per-person tables existed (spec §2.7). `per_person` is
 * optional on the wire — stored summaries predate it — and absence reads the same as a
 * single default earner.
 */
function earnerRows(section: WageTaxOut): PersonWageTaxOut[] {
  const people = section.per_person ?? []
  return people.length >= 2 || people.some((person) => person.table === 'own') ? people : []
}

function jurisdictionRows(summary: TaxSummaryOut): DetailRow[] {
  const { federal, state, niit, medicare, social_security, disability, capital_gains } =
    summary
  return [
    { group: 'Federal', label: 'Federal', base: federal.agi, taxable: federal.taxable_income, tax: federal.tax, rate: federal.effective_rate },
    { group: 'State', label: 'State', base: state.agi, taxable: state.taxable_income, tax: state.tax, rate: state.effective_rate },
    { group: 'Investments', label: 'NIIT', base: niit?.gains_amount ?? null, taxable: niit?.taxable_income ?? null, tax: niit?.tax ?? null, rate: niit?.effective_rate ?? null },
    { group: 'Payroll', label: 'Medicare', base: medicare.w2_income, taxable: medicare.taxable_wages, tax: medicare.tax, rate: medicare.effective_rate },
    { group: 'Payroll', label: 'Social Security', base: social_security.w2_income, taxable: social_security.taxable_wages, tax: social_security.tax, rate: social_security.effective_rate, people: earnerRows(social_security), capNote: true },
    { group: 'Payroll', label: 'Disability', base: disability.w2_income, taxable: disability.taxable_wages, tax: disability.tax, rate: disability.effective_rate, people: earnerRows(disability) },
    { group: 'Investments', label: 'Capital gains', base: capital_gains.gains_amount, taxable: capital_gains.taxable_income, tax: capital_gains.tax, rate: capital_gains.effective_rate },
  ]
}

/** Count each jurisdiction once. Per-person rows only explain their parent. */
// The waterfall starts with gross and skips the optional NIIT step when it is zero.
// Match by label so the order in the jurisdiction table can differ from the waterfall.
const steps: Record<string, typeof TAX_LABELS[number]> = {
  Federal: 'Federal', State: 'State', Medicare: 'Medicare', 'Social Security': 'Soc. Sec.',
  Disability: 'SDI', 'Capital gains': 'Cap. gains', NIIT: 'NIIT',
}
function taxMark(rows: DetailRow[]) {
  return { seriesIndex: 1, dataIndex: rows.filter(row => Number(row.tax) > 0)
    .map(row => TAX_LABELS.indexOf(steps[row.label]) + 1) }
}

function TaxBreakdown({ rows, total, link }: { rows: DetailRow[]; total: string; link: ChartLink<TaxGroup> }) {
  const cents = Math.round(Number(total) * 100)
  if (!Number.isSafeInteger(cents) || cents <= 0) return null
  const amounts = { Federal: 0, State: 0, Payroll: 0, Investments: 0 }
  let lineCount = 0
  for (const row of rows) {
    if (row.tax === null) continue // Older summaries omit NIIT.
    const value = Math.round(Number(row.tax) * 100)
    if (!Number.isSafeInteger(value) || value < 0) return null
    amounts[row.group] += value
    lineCount++
  }
  // The API rounds each line and the overall total independently to cents.
  // For n lines the two sums can differ by at most floor(n / 2) cents.
  const lineCents = taxGroups.reduce((sum, group) => sum + amounts[group], 0)
  if (!Number.isSafeInteger(lineCents) || lineCents === 0) return null
  if (Math.abs(lineCents - cents) > Math.floor(lineCount / 2)) return null
  const parts = taxGroups.filter(group => amounts[group] > 0)
  return (
    <figure className="tax-breakdown" aria-label="Estimated tax by category" data-preview={link.active ?? undefined}>
      <div className="tax-breakdown-bar" aria-hidden="true">
        {parts.map(group => (
          <span key={group} data-tax-group={group} style={{ flexGrow: amounts[group] / lineCents }}
            {...link.row(group, taxMark(rows.filter(row => row.group === group)))} />
        ))}
      </div>
      <figcaption>
        {parts.map(group => (
          <span key={group} data-tax-group={group} tabIndex={0}
            {...link.row(group, taxMark(rows.filter(row => row.group === group)))}>
            {group} · {formatCurrency(amounts[group] / 100)}
          </span>
        ))}
      </figcaption>
    </figure>
  )
}

/**
 * The engine's answer for the selected year: tiles for the headline figures, the
 * per-jurisdiction table, and a waterfall walking gross income down to take-home.
 *
 * The SELECTED year's summary is the page's (it already owns the three-payload load and
 * its year guard). The all-years trend this card used to carry lives in CompositionPanel
 * (2026-08-31 audit split), so the page keeps its year-scoped answer cards contiguous.
 */
export default function SummaryPanel({
  summary,
  filingStatus,
  goTo,
  cheaper = null,
  cheaperBusy = false,
  openTables,
}: {
  summary: TaxSummaryOut
  /** The YEAR's status — what the missing-tables call-to-action names. */
  filingStatus: FilingStatus
  /** The page's view switch: the missing-tables call to action opens Tax tables through it
   *  (2026-09-13 polish spec §14), and the filing-status note opens Filing status. Absent → the
   *  sentences alone. */
  goTo?: (section: TaxSection) => void
  /** A cheaper status the year could be filed under, and what it saves (2026-12-07 filing-status
   *  spec §13): the page reads it off the comparison. Null or absent → no note. */
  cheaper?: { status: FilingStatus; saves: string } | null
  /** The comparison behind `cheaper` is being asked again (a save moved it): the note dims and
   *  says it is busy, as the Filing status view does, rather than read as settled. */
  cheaperBusy?: boolean
  /** Opens Tax tables on one status' tab: the missing-deduction alert's door (spec §13).
   *  Absent → the engine's sentence alone. */
  openTables?: (status: FilingStatus) => void
}) {
  // Non-empty means the engine REFUSED to compute this year against another status' tables
  // (design §5.3), and the payload then carries NO sections at all — the figures are absent,
  // not zero. Everything that reads one is gated on this.
  const missing = summary.brackets_missing_for_status ?? []

  // Memoized: EChart keys its setOption effect on [option] with notMerge, so a fresh object
  // every render replays the chart on unrelated state flips (AllocationPanel's note).
  const waterfall = useMemo(
    () => (missing.length > 0 ? null : waterfallOption(summary)),
    [summary, missing.length],
  )

  // Null exactly when the engine refused: the tiles read em-dashes (formatCurrency/formatPct
  // answer '—' for an absent value) rather than the zeros it declined to compute.
  const totals = missing.length > 0 ? null : summary.totals
  const rows = missing.length === 0 ? jurisdictionRows(summary) : []
  const taxLink = useChartLink<TaxGroup>(summary)
  const receipt = (id: 'gross_income' | 'total_tax' | 'take_home' | 'effective_rate', label: string, definition: string) => metricReceipt({
    id: `tax_${id}`, label, definition, value: totals?.[id] ?? null, unit: id === 'effective_rate' ? 'ratio' : 'USD',
    scope: `Household · ${FILING_STATUS_LABELS[filingStatus]}`, completeness: totals === null ? 'unavailable' : 'estimate',
    source_link: `/taxes?year=${summary.year}&section=inputs`, warnings: summary.warnings,
    window: { from: `${summary.year}-01-01`, to: `${summary.year}-12-31`, included: [], excluded: [] },
    components: id === 'effective_rate' || id === 'take_home' ? [{ label: 'Gross income', value: totals?.gross_income ?? null, unit: 'USD' }, { label: 'Total tax', value: totals?.total_tax ?? null, unit: 'USD' }] : [],
  })

  // One list on the wire, two registers on screen. Everything the engine says is still
  // shown, in the order it said it; the deduction sentence is simply not muted.
  const alerts = summary.warnings.filter((w) => w.startsWith(DEDUCTION_WARNING_OPENING))
  const notes = summary.warnings.filter((w) => !w.startsWith(DEDUCTION_WARNING_OPENING))

  return (
    <>
      <section className="card tax-estimate">
        <h2 className="eyebrow">
          Totals — {summary.year}
          <InfoHint text="The engine&apos;s answer for this year, computed from the stored inputs (the Inputs view) and tax tables." />
        </h2>
        <div className="kpi-row metric-strip">
          {/* Every figure is the engine's, rendered as it arrived (global rule 9). */}
          <StatTile
            label="Gross income"
            value={formatCurrency(totals?.gross_income)}
            evidence={receipt('gross_income', 'Gross income', 'Sum of the tax engine’s stored income components for the selected tax year, before taxes. This estimate follows the selected filing status and recorded inputs.')}
            hint="Every income component summed before any tax — the waterfall&apos;s opening bar."
          />
          <StatTile
            label="Total tax"
            badge={totals ? 'Estimated' : undefined}
            value={formatCurrency(totals?.total_tax)}
            evidence={receipt('total_tax', 'Total tax', 'Sum of the tax engine’s federal, state, payroll, capital-gains and NIIT lines where applicable, using the stored brackets and inputs for this year. This is estimated liability, not tax payments.')}
            hint="Every tax line summed: federal, state, Medicare, Social Security, SDI, capital gains — and NIIT when it applies."
          />
          {/* Same size as its three siblings: the hero treatment belongs to pages with ONE
              headline figure, and here it just made take-home shout over the row. */}
          <StatTile
            label="Take-home"
            value={formatCurrency(totals?.take_home)}
            evidence={receipt('take_home', 'Take-home', 'Gross annual income less estimated total tax. Payroll contributions and the cash timing of withholding are separate from this tax estimate.')}
            hint="Gross income minus total tax."
          />
          <StatTile
            label="Effective rate"
            value={formatPct(totals?.effective_rate, { signed: false })}
            evidence={receipt('effective_rate', 'Effective rate', 'Estimated total tax divided by gross annual income, calculated by the existing tax engine. It is distinct from the marginal rate on additional income.')}
            hint="Total tax ÷ gross income."
          />
        </div>
        {/* A cheaper status this year could use (2026-12-07 filing-status spec §13): one line, and a
            door to the comparison behind it; nothing when the year is already the cheapest. Under
            the tiles, not above them: the comparison usually lands after the Summary, and arriving
            here it pushes nothing the eye is already on. The amount is the year's whole column,
            every return in it, so the note names what was measured: a married year still filed
            Single against the reference column — two Single returns, never this one — and a year
            filed separately against both its returns, while the tiles above are the primary's
            return alone (spec §2.7). */}
        {cheaper !== null && (
          <p className={`tax-filing-note loading-dim${cheaperBusy ? ' is-loading' : ''}`} aria-busy={cheaperBusy || undefined}>
            {`${FILING_STATUS_LABELS[cheaper.status]} would cost ${formatCurrency(cheaper.saves)} less than ${filingStatus === 'single' ? 'two Single returns' : filingStatus === 'married_separate' ? 'two separate returns' : FILING_STATUS_LABELS[filingStatus]} for ${summary.year}.`}
            {goTo !== undefined && (
              <>
                {' '}
                <button
                  type="button"
                  className="button"
                  aria-label={`Compare filing statuses for ${summary.year}`}
                  onClick={() => goTo('filing')}
                >
                  Compare →
                </button>
              </>
            )}
          </p>
        )}

        {totals && <TaxBreakdown rows={rows} total={totals.total_tax} link={taxLink} />}
        {/* Gated with the waterfall: a refusal year carries NULL sections on the wire, and
            the missing-tables call to action below is that state's whole answer. */}
        {missing.length === 0 && (
          <div className="tax-section tax-jurisdiction-detail">
            <div className="tax-detail-heading">
              <h3 className="eyebrow">
                By jurisdiction
                <InfoHint text="Base is each jurisdiction&apos;s income context — AGI for the income taxes, W-2 wages for the payroll taxes, gains or net investment income for capital gains and NIIT. The federal AGI includes long-term gains and qualified dividends, which the brackets do not walk: those are taxed by the capital-gains row instead. Taxable is what each row&apos;s rates are actually walked over: for federal, ordinary income after the deduction; for capital gains, the ordinary income the gains stack on top of; for NIIT, the surcharged base. Social Security and Disability are per worker: each earner&apos;s row shows their own wage base, cap and table." />
              </h3>
              {rows.some(row => row.people?.length) && (
                <p className="tax-included-note">Each tax total includes the indented amounts below it.</p>
              )}
            </div>
            <TableScroll label="Tax by jurisdiction">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Jurisdiction</th>
                    <th className="num">Base</th>
                    <th className="num">Taxable</th>
                    <th className="num">Tax</th>
                    {/* "Eff. rate", NOT "Effective rate": the totals tile above already owns
                        that exact label, and two nodes spelling it would be ambiguous to a
                        reader and to getByText alike. */}
                    <th className="num">Eff. rate</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <Fragment key={row.label}>
                  <tr tabIndex={Number(row.tax) > 0 ? 0 : undefined}
                    {...(Number(row.tax) > 0 && taxLink.row(row.group, taxMark([row])))}>
                    <td data-tax-group={Number(row.tax) > 0 ? row.group : undefined}>{row.label}</td>
                        <td className="num">{formatCurrency(row.base)}</td>
                        <td className="num">{formatCurrency(row.taxable)}</td>
                        <td className="num">{formatCurrency(row.tax)}</td>
                        <td className="num">{formatPct(row.rate, { signed: false })}</td>
                      </tr>
                      {/* One line per earner, in the engine's column order. Index key: a fixed,
                          non-reordered list rendered straight from the payload (the warnings
                          note above), and `person_id` is null on a roster-less database. */}
                      {(row.people ?? []).map((person, index) => (
                    <tr key={index} className="tax-person-row" {...(Number(person.tax) > 0 && taxLink.row(row.group, taxMark([row])))}>
                          {/* The cell stays a plain <td> — a display:flex table cell drops out
                              of the accessibility tree — so the name, its note and its tag are
                              laid out by a span inside it, and the indent is the cell's own
                              padding (taxes.css). */}
                          <td>
                            <span className="tax-person-name">
                              {/* A null name is unreachable today: a person line only exists
                                  when the engine had a roster to build it from, and a
                                  roster-less database cannot hold a person's table. Rendered
                                  as nothing rather than invented if that ever changes. */}
                              <span>{person.name ?? ''}</span>
                              {/* A comparison, not money math: both figures are still the
                                  engine's own strings, rendered as they arrived (global rule
                                  9). The note names the base the walk stopped at, which IS the
                                  cap — and a taxable base of 0 is not a cap at all but the
                                  all-zero table of an exempt job (spec §2.2), which would
                                  otherwise read "capped at $0.00". */}
                              {row.capNote === true &&
                                Number(person.taxable_wages) > 0 &&
                                Number(person.taxable_wages) < Number(person.w2_income) && (
                                  <span className="drill-hint">
                                    capped at {formatCurrency(person.taxable_wages)}
                                  </span>
                                )}
                              <span className="badge">
                                {person.table === 'own' ? 'own table' : 'default'}
                              </span>
                            </span>
                          </td>
                          <td className="num">{formatCurrency(person.w2_income)}</td>
                          <td className="num">{formatCurrency(person.taxable_wages)}</td>
                          <td className="num">{formatCurrency(person.tax)}</td>
                          <td className="num">{formatPct(person.effective_rate, { signed: false })}</td>
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </div>
        )}

        {alerts.length > 0 && (
          // The advisory register (--warn), and role="alert" rather than a silent note: it
          // is saying the figures above are overstated, which is the one warning a reader
          // must not skim past.
          <div className="tax-warnings is-alert" role="alert">
            {alerts.map((warning, i) => (
              <p key={i}>{warning}</p>
            ))}
            {/* The way in (2026-12-07 filing-status spec §13): the deductions are entered on each
                status' tab in Tax tables now, and this opens the year's own. */}
            {openTables !== undefined && (
              <p>
                <button type="button" className="button" onClick={() => openTables(filingStatus)}>
                  Set the standard deduction in Tax tables
                </button>
              </p>
            )}
          </div>
        )}
        {notes.length > 0 && (
          // React text nodes, so the engine's sentences are escaped by construction. A
          // sparse year's "missing inputs defaulted to 0: …" names every absent key in one
          // line — it wraps (see taxes.css) rather than being clipped or summarised: the
          // list IS the message.
          <div className="tax-warnings">
            {notes.map((warning, i) => (
              // Index key: a fixed, non-reordered list rendered straight from the payload.
              <p key={i}>{warning}</p>
            ))}
          </div>
        )}

        {/* The refusal's call to action belongs to the figures card — it is what stands in
            for them. The waterfall does not: it is a chart card of its own (below). */}
        {missing.length > 0 && (
          <div className="tax-chart-block">
            <h3 className="eyebrow">
              No {FILING_STATUS_LABELS[filingStatus]} bracket tables for {summary.year}
              <InfoHint text="Bracket tables are stored per filing status. Until this year&apos;s status has its own, the engine has nothing to walk — so it reports the gap instead of computing against another status&apos; rates." />
            </h3>
            <div className="tax-brackets-missing" role="status">
              <p>
                {summary.year} is filed as {FILING_STATUS_LABELS[filingStatus]}, and these
                jurisdictions have no table for that status:
              </p>
              <p className="tax-brackets-missing-list">
                {missing.map(jurisdictionLabel).join(', ')}
              </p>
              {/* The way out differs by status. A married year has the single-filer
                  tables sitting right there, so the editor's clone is the answer; a SINGLE
                  year has nothing to clone from and is refusing because it is the year
                  being lived in (2026-09-09 spec 4g) — telling it to clone its own tables
                  would be nonsense. Either way the editor is the Tax tables VIEW, named as
                  such (2026-09-13 polish spec §14), and the button is the door. */}
              {filingStatus === 'single' ? (
                <p>
                  Enter {summary.year}&apos;s rates in Tax tables — the IRS and the Franchise Tax
                  Board publish them each autumn. A settled year that was imported without them
                  still computes; this one is the year you are living in, so a zero here would be
                  a wrong answer rather than a gap.
                </p>
              ) : (
                <p>
                  In Tax tables, pick the {FILING_STATUS_LABELS[filingStatus]} tab and clone{' '}
                  {summary.year}&apos;s single-filer tables — then edit the thresholds that move
                  with filing status.
                </p>
              )}
              {goTo !== undefined && (
                <button type="button" className="button" onClick={() => goTo('tables')}>
                  Open Tax tables
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* A SIBLING in the page grid, not a card nested in one: a ChartCard brings its own
          border, padding and h2, and inside the figures card that read as a box in a box. */}
      {missing.length === 0 && (
        <ChartCard
          inlineTools
          title={`Where ${summary.year}'s gross income went`}
          hint="Gross income walked down to take-home — each floating bar is one jurisdiction's bite."
          ariaLabel="Waterfall chart walking gross income down through each tax to take-home pay"
          option={waterfall}
          instanceRef={taxLink.instanceRef}
          onHover={({ name }) => taxLink.fromChart(rows.find(row => steps[row.label] === name && Number(row.tax) > 0)?.group)}
          onHoverEnd={taxLink.clearChart}
          empty="Nothing to chart yet — this year computes to zero until its inputs are filled in (the Inputs view)."
          exportName={`tax-waterfall-${summary.year}`}
          selectionUnit={SELECTION_UNITS.taxWaterfall}
          csv={() => waterfallCsv(summary)}
          height={320}
        />
      )}
    </>
  )
}
