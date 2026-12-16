import { useMemo, useState, type ReactNode } from 'react'
import { Banknote, Eye, ListFilter, PiggyBank } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { previewPaycheck } from '../../api/paycheck'
import CompareTable, { type CompareRow } from '../../sandbox/CompareTable'
import { compareDecimals } from '../../sandbox/decimal'
import { formatDelta } from '../../sandbox/DeltaChip'
import PreviewAmount from '../../sandbox/PreviewAmount'
import PresetRow from '../../sandbox/PresetRow'
import SandboxPanel from '../../sandbox/SandboxPanel'
import { readEntries, toWireDecimal } from '../../sandbox/scenarioUrl'
import SliderBox, { type SliderBoxProps } from '../../sandbox/SliderBox'
import { SEP, useSandbox, type PinResult, type SandboxSpec } from '../../sandbox/useSandbox'
import type {
  HsaCoverage,
  PaycheckBreakdownOut,
  PaycheckPreviewLines,
  PaycheckPreviewOut,
} from '../../types/api'
import { canonicalAmount, isAmount } from '../../utils/amount'
import { formatCurrency, formatDate } from '../../utils/format'
import { currentMonthIso } from '../../utils/months'
import AmountInput from '../AmountInput'
import Disclosure from '../Disclosure'
import Segmented from '../shell/Segmented'
import { usePhoneLayout } from '../shell/usePhoneLayout'
import PacePanel from './PacePanel'
import {
  ESPP_MAX_PCT,
  HSA_LIMIT_KEY,
  HSA_TIERS,
  KNOB_MAX,
  LIMIT_401K_ELECTIVE,
  LIMIT_ESPP_423,
  MAX_PAY_PERIODS,
  MIN_PAY_PERIODS,
  acceptKnob,
  applySeedFor,
  decodePaycheck,
  encodePaycheck,
  esppPlanReason,
  isEmptyPaycheck,
  labelForPaycheck,
  maxEsppPlan,
  paycheckPresets,
  toOverrides,
  type ApplySeed,
  type PaycheckKnob,
  type PaycheckScenario,
} from './paycheckScenario'
import './pace.css'

// The Paycheck "Try it" card (2026-09-03 planning-sandboxes spec §9). The scenario lives in
// the URL (`whatif=<knob>:<wire value>`); every figure on screen is the server's — the
// preview endpoint returns baseline, scenario and delta at three cadences, and the pace
// strip re-renders from `pace.scenario`. Apply never posts: it hands the PAGE a pre-filled
// profile form, and the form's own Add profile is the only write.
const UNITS = [
  { value: 'per_check', label: 'Per check' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'annual', label: 'Annual' },
] as const
type Unit = (typeof UNITS)[number]['value']

// Withholding and the dental/vision deduction are COSTS: a rise reads red.
const ROWS: CompareRow[] = [
  { key: 'gross', label: 'Gross', kind: 'money' },
  { key: 'trad_401k', label: 'Traditional 401(k)', kind: 'money' },
  { key: 'dental_vision', label: 'Dental & vision', kind: 'money', invert: true },
  { key: 'hsa', label: 'HSA', kind: 'money' },
  { key: 'taxable', label: 'Taxable', kind: 'money' },
  { key: 'withholding', label: 'Withholding', kind: 'money', invert: true },
  { key: 'post_tax', label: 'Post-tax', kind: 'money' },
  { key: 'roth_401k', label: 'Roth 401(k)', kind: 'money' },
  { key: 'after_tax_401k', label: 'After-tax 401(k)', kind: 'money' },
  { key: 'espp', label: 'ESPP', kind: 'money' },
  { key: 'net_pay', label: 'Net pay', kind: 'money' },
  { key: 'savings', label: 'Payroll savings', kind: 'money' },
]

const COVERAGE_OPTIONS: { value: HsaCoverage; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'self', label: 'Self only' },
  { value: 'family', label: 'Family' },
]

/** Every knob but the coverage tier: a decimal the URL can carry, so one `knob` handler and
 *  one "equals actual" comparison covers all of them. */
type NumericKnob = Exclude<PaycheckKnob, 'hsa_coverage'>

/**
 * The wire spelling of a box's or slider's canonical text, or null when the codec would
 * refuse it.
 *
 * SliderBox and BoxKnob canonicalize with `canonicalAmount`, which is deliberately tolerant
 * and IDEMPOTENT: "200000." and "+15" come back verbatim rather than normalized. Writing
 * either into the URL would put an entry there that `decodePaycheck` drops on the very next
 * render — the knob would snap back to "actual" with nothing said. `toWireDecimal` is the
 * grammar's own normalizer for exactly those spellings (SliderBox runs it too, since the
 * unsigned form is also what `decimal.ts` can compare without throwing); this adds the
 * PER-KNOB fence on top, and anything it still refuses is not written at all.
 */
function wireOf(key: NumericKnob, raw: string): string | null {
  const text = toWireDecimal(raw)
  return text !== null && acceptKnob(key, text) ? text : null
}

function PaySlider(props: SliderBoxProps) {
  return <SliderBox {...props} inlineBaseline sourceLabel="From profile" baselineLabel="Reset to" />
}

function KnobGroup({ label, count, children, expanded = false }: {
  label: string
  count: number
  children: ReactNode
  expanded?: boolean
}) {
  const [open, setOpen] = useState(expanded || count > 0)
  // Presets and in-page links can change a knob behind a closed group.
  const [previous, setPrevious] = useState(count)
  if (previous !== count) {
    setPrevious(count)
    if (count > previous) setOpen(true)
  }
  return (
    <Disclosure className="pay-knob-group" open={open} onToggle={setOpen}
      summary={<><span>{label}</span>{count > 0 && <small>{count} changed</small>}</>}>
      {children}
    </Disclosure>
  )
}

export default function TryItPanel({
  profileId,
  personId,
  breakdown,
  onApply,
  defaultOpen = false,
}: {
  /** The page's two selectors — exactly what GET /breakdown was asked with. */
  profileId: number | null
  personId: number | null
  /** The check on screen: its profile is the base, its pace rows carry the limits. */
  breakdown: PaycheckBreakdownOut
  /** Apply: the page pre-fills its profile form with this seed. */
  onApply: (seed: ApplySeed) => void
  /** The Try changes tab mounts this card as its sole content (2026-09-13 polish spec §8): open
   *  from the first paint, with no open/close toggle. The URL-entries latch below still runs. */
  defaultOpen?: boolean
}) {
  const [params] = useSearchParams()
  // Arriving with entries opens the panel (spec §6); a tab that IS the sandbox opens it too
  // (2026-09-13 polish spec §8); otherwise closed by default (§8.1).
  const entriesKey = readEntries(params).join(SEP)
  const [open, setOpen] = useState(defaultOpen || entriesKey !== '')
  // ...and so does a navigation INTO a scenario link while the page is already mounted —
  // the assistant's deep links and the Portfolio drill-in are exactly that (spec §6, §12).
  // Adjusted DURING render, never from an effect body (the house rule): React re-renders
  // immediately, so nothing paints closed.
  //
  // The latch is the ENTRIES, not merely whether there are any: "arriving with entries opens
  // the panel and runs" is about the scenario, so a SECOND link — the assistant's next
  // answer — is a second arrival and opens the card again. A card the user closed by hand
  // still stays closed while the URL sits on the entries it was closed on; only a different
  // scenario re-opens it. Every key the sandbox does not own (owner, month) is absent from
  // this key, so switching one of those cannot re-open anything.
  const [arrivedAt, setArrivedAt] = useState(entriesKey)
  if (entriesKey !== arrivedAt) {
    setArrivedAt(entriesKey)
    if (entriesKey !== '') setOpen(true)
  }
  const phone = usePhoneLayout()
  const [changesOnly, setChangesOnly] = useState(true)
  const [typing, setTyping] = useState(false)
  const [unit, setUnit] = useState<Unit>('per_check')
  const profile = breakdown.profile

  const spec = useMemo<SandboxSpec<PaycheckScenario, PaycheckPreviewOut>>(
    () => ({
      page: 'paycheck',
      decode: decodePaycheck,
      encode: encodePaycheck,
      isEmpty: isEmptyPaycheck,
      preview: (scenario) =>
        previewPaycheck({ profile_id: profileId, person_id: personId, overrides: toOverrides(scenario) }),
      baselineOf: (result) => result,
      // A pinned row, an owner switch or a write that changes the profile in force all
      // re-run the pins against the check now on screen.
      dataKey: `${profileId ?? 'current'}:${personId ?? 'primary'}:${profile.id}`,
      enabled: open,
      labelFor: labelForPaycheck,
    }),
    [profileId, personId, profile.id, open],
  )
  const sandbox = useSandbox(spec)
  const { scenario, result } = sandbox

  /** The profile's own figure for a knob — the baseline every control resets to. */
  const actualFor = (key: NumericKnob): string =>
    key === 'pay_periods_per_year' ? String(profile.pay_periods_per_year) : profile[key]

  const knob = (key: NumericKnob) => (next: string, commit: boolean) => {
    const wire = next === '' ? '' : wireOf(key, next)
    // A spelling the codec would drop is not written: the URL never learns a value it
    // refuses, and the control keeps whatever it is showing.
    if (wire === null) return
    // ONE meaning for "actual" across every control (the coverage toggle's rule, promoted):
    // a value back ON the profile's own figure DELETES the entry rather than restating it,
    // so `?whatif=` carries only what differs and the badge reads "derived" again. Numeric,
    // not textual — "0.13" and "0.130000000" are the same knob position.
    const drop = wire === '' || compareDecimals(wire, actualFor(key)) === 0
    sandbox.set(
      (current) => {
        const draft = { ...current }
        if (drop) delete draft[key]
        else draft[key] = wire
        return draft
      },
      { immediate: commit },
    )
  }

  // A 2xx body is not a SHAPE guarantee (an older server, a proxy that trimmed the payload), and
  // since 2026-09-13 §8 this card is the whole Try changes tab — it renders on the tab's first
  // paint, with no toggle to leave it shut. An unguarded second-level read therefore does not
  // merely break the card: it throws during render, RouteBoundary blanks the entire Paycheck
  // route (tab strip included) and a reload lands on the same payload (lane V, 2026-09-13). So
  // the payload is read as the wire may actually deliver it, and a body without the lines this
  // card draws degrades to one sentence.
  const wire = result as Partial<PaycheckPreviewOut> | null
  const pace = wire?.pace
  const warnings = wire?.warnings ?? []

  // The scenario's own salary/periods/coverage size the presets; limits come from the pace
  // rows already in the payload — the scenario's first (its coverage may differ), then the
  // check's own. null → the chip is disabled with a sentence naming what to enter.
  const paceRow = (key: string) => {
    for (const rows of [pace?.scenario, pace?.baseline, breakdown.pace]) {
      const row = rows?.find((r) => r.key === key)
      if (row !== undefined && row.limit !== null) return row
    }
    return null
  }
  const limitFor = (key: string): string | null => paceRow(key)?.limit ?? null
  // The practical cap off the SAME row the limit came from, so a chip can never mix one
  // row's statutory cap with another's practical one.
  const softLimitFor = (key: string): string | null => paceRow(key)?.soft_limit ?? null
  // The payday walk rides EVERY row it fed, so the first row carrying it answers for the
  // whole strip — a cap nobody has entered must not hide how much year is left (a null here
  // is "the server did not walk this payload", which the chips word differently).
  const walkedRow = () => {
    for (const rows of [pace?.scenario, pace?.baseline, breakdown.pace]) {
      const row = rows?.find((r) => r.remaining_checks !== null && r.remaining_checks !== undefined)
      if (row !== undefined) return row
    }
    return null
  }
  const coverage = (scenario.hsa_coverage as HsaCoverage | undefined) ?? profile.hsa_coverage
  const hsaKey = coverage === 'none' ? null : HSA_LIMIT_KEY[coverage]
  // 2026-09-23 spec §B1: the server says whether this person's strip grades the household's
  // stored ESPP purchases. Absent (a pre-batch payload) is today's behaviour: a participant.
  const esppParticipant = breakdown.espp_participant ?? true
  const esppParticipants = breakdown.espp_participants ?? []
  // Max ESPP's whole-percent election (2026-12-06 spec §7), off the same cap and salary the chip
  // sizes from, so the line under the chips and the chip's title can never disagree.
  const esppCap = softLimitFor(LIMIT_ESPP_423) ?? limitFor(LIMIT_ESPP_423)
  const esppPlan =
    esppParticipant && esppCap !== null
      ? maxEsppPlan(scenario.annual_salary ?? profile.annual_salary, esppCap)
      : null
  const atEsppPlan =
    esppPlan !== null &&
    scenario.espp_pct !== undefined &&
    compareDecimals(scenario.espp_pct, esppPlan.pct) === 0
  const presets = paycheckPresets(
    {
      salary: scenario.annual_salary ?? profile.annual_salary,
      coverage,
      esppPct: scenario.espp_pct ?? profile.espp_pct,
      rothPct: scenario.roth_401k_pct ?? profile.roth_401k_pct,
      limitFor,
      softLimitFor,
      // Off the same rows the limits come from, so a chip and the meter under it were
      // always talking about one payload (2026-09-09 audit item 5).
      toCapRate: paceRow(LIMIT_401K_ELECTIVE)?.to_cap_rate ?? null,
      toCapPerCheck: hsaKey === null ? null : (paceRow(hsaKey)?.to_cap_per_check ?? null),
      remainingChecks: walkedRow()?.remaining_checks ?? null,
      esppParticipant,
      esppParticipants,
    },
    (patch) => sandbox.set(patch, { immediate: true }),
  )

  const current = wire?.[unit]
  const block = current && [current.baseline, current.scenario, current.delta].every(lines =>
    lines && [lines.net_pay, lines.savings].every(value =>
      typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)),
    ),
  ) ? current : null
  // A payload that came back without this card's two halves: the compare slot says so instead of
  // drawing half a table.
  const previewUnusable = result !== null && (block === null || pace?.scenario === undefined)
  const pinSide = (r: PinResult<PaycheckPreviewOut>): PinResult<PaycheckPreviewLines> => {
    if (r === 'pending' || 'error' in r) return r
    // A pin is its own request, so it carries its own shape risk — and a pin column that cannot
    // be drawn is exactly what CompareTable's error face is for.
    return (r as Partial<PaycheckPreviewOut>)[unit]?.scenario ?? { error: 'Preview unavailable' }
  }
  const pending = sandbox.busy || typing
  const failed = sandbox.stale || sandbox.error || previewUnusable
  const baselineOnly = sandbox.empty && sandbox.pins.length === 0 && !sandbox.stale && !sandbox.busy
  const changed = (key: string) => {
    if (!block || baselineOnly) return false
    const k = key as keyof PaycheckPreviewLines
    return Number(block.delta[k] ?? 0) !== 0 || sandbox.pins.some(pin => {
      const p = pinSide(sandbox.pinResults[pin.id])
      return p !== 'pending' && !('error' in p) && Number(p[k]) !== Number(block.baseline[k])
    })
  }
  const changedRows = ROWS.filter(row => changed(row.key))
  const effects = block && !baselineOnly ? ROWS.flatMap(({ key, label }) => {
    // Only mutually exclusive inputs to take-home. Taxable, post-tax and savings are subtotals.
    if (['taxable', 'post_tax', 'net_pay', 'savings'].includes(key)) return []
    const amount = Number(block.delta[key as keyof PaycheckPreviewLines]) * (key === 'gross' ? 1 : -1)
    return Number.isFinite(amount) && amount !== 0 ? [{ label, amount }] : []
  }) : []
  const scale = Math.max(...effects.map(e => Math.abs(e.amount)), .01)
  const count = (...keys: PaycheckKnob[]) => keys.filter(key => scenario[key] !== undefined).length
  const reasons = presets.filter(p => p.disabled && p.title && (esppParticipant || !p.id.endsWith('espp')))
  const shortcuts = (
    <>
      <PresetRow presets={presets} />
      {reasons.length > 0 && (
        <Disclosure summary="Why some presets are unavailable">
          {reasons.map(p => <p key={p.id} className="drill-hint"><b>{p.label}</b> · {p.title}</p>)}
        </Disclosure>
      )}
    </>
  )
  const impact = effects.length > 0 && (
    <div className="pay-effects" aria-label="Contributions to take-home change">
      {!phone && <strong>Why take-home changed</strong>}
      {effects.map(({ label, amount }) => (
        <div key={label}>
          <span>{label}</span>
          <span className="pay-impact-axis" aria-hidden="true">
            <i style={{
              width: `${49 * Math.abs(amount) / scale}%`,
              left: `${50 + Math.min(0, 49 * amount / scale)}%`,
              background: amount < 0 ? 'var(--chart-2)' : 'var(--chart-1)',
            }} />
          </span>
          <span className="num">{amount > 0 ? '+' : ''}{formatCurrency(amount)}</span>
        </div>
      ))}
    </div>
  )
  const nextMonth = applySeedFor(profile, scenario, currentMonthIso()).effective_date

  return (
    <SandboxPanel
      eyebrow={`Try changes — effective ${formatDate(profile.effective_date)}`}
      hint="Move a percentage or an amount and see the check the server computes for it, against the profile named in this card's title — nothing is saved."
      open={open}
      onToggle={() => setOpen((o) => !o)}
      defaultOpen={defaultOpen}
      sandbox={sandbox}
      closedHint={
        <p className="drill-hint">
          Try a different 401(k) percentage, HSA amount or withholding rate without writing a
          profile — nothing is saved until you choose to save it as one.
        </p>
      }
      presets={
        <>
          {phone ? <Disclosure summary="Quick changes">{shortcuts}</Disclosure> : shortcuts}
          {/* Said on the card, not only in the chips' titles (2026-09-23 spec §B1): a disabled
              chip whose reason is hover-only reads as broken. */}
          {!esppParticipant && <p className="drill-hint">{esppPlanReason(esppParticipants)}</p>}
          {/* Why Max ESPP stopped where it did, said on the card once the scenario sits on its
              rate (2026-12-06 spec §7) — a hover-only reason is invisible to most readers. */}
          {esppPlan !== null && atEsppPlan && <p className="drill-hint">{esppPlan.reason}</p>}
        </>
      }
      compareAlongside
      summary={
        <div className="pay-impact">
          <div className="sandbox-summary-head">
            <h2 className="eyebrow"><Eye size={18} aria-hidden="true" />{baselineOnly ? 'Actual paycheck' : 'Paycheck preview'}</h2>
            <Segmented variant="toggle" size="sm" ariaLabel="Compare unit" options={UNITS} value={unit} onChange={setUnit} />
          </div>
          <div className="pay-impact-value" role="status">
            {(pending || failed) && <span className="drill-hint">{pending ? 'Updating preview…' : 'No current preview'}</span>}
            {block && !previewUnusable && (
              <div className="sandbox-readout">
                {(['net_pay', 'savings'] as const).map(key => (
                  <div key={key}>
                    <span className="sandbox-readout-label">
                      {key === 'net_pay' ? <><Banknote size={16} aria-hidden="true" /> Take-home</> : <><PiggyBank size={16} aria-hidden="true" /> Payroll savings</>}
                    </span>
                    <PreviewAmount value={baselineOnly ? block.baseline[key] : block.scenario[key]} />
                    {!baselineOnly && <div className="pay-from">
                      <b>{formatDelta(block.delta[key], 'money')}</b> <span>from {formatCurrency(block.baseline[key])}</span>
                    </div>}
                  </div>
                ))}
              </div>
            )}
          </div>
          {phone && impact && <Disclosure summary="Why take-home changed">{impact}</Disclosure>}
        </div>
      }
      detail={!sandbox.empty && !previewUnusable && pace?.scenario && (
        <div className="pay-pace" aria-busy={pending}>
          {failed && <p className="drill-hint">Contribution pace reflects the last successful preview.</p>}
          <PacePanel items={pace.scenario} />
        </div>
      )}
      staleNoun="this scenario"
      skeletonHeight={220}
      compare={
        previewUnusable ? (
          <p className="empty-note">
            Preview unavailable — the server answered without the lines this card draws. Nothing
            was saved, and the check above is unchanged.
          </p>
        ) : block !== null && result !== null ? (
          <>
            {!phone && impact}
            <div className="pay-compare-actions">
              <strong>Pay breakdown</strong>
              {changedRows.length > 0 && (
                <button className="sandbox-link" type="button" onClick={() => setChangesOnly(!changesOnly)}>
                  <ListFilter size={16} aria-hidden="true" />
                  {changesOnly ? `Show all ${ROWS.length} rows` : 'Changed rows only'}
                </button>
              )}
            </div>
            <CompareTable<PaycheckPreviewLines>
              baselineOnly={baselineOnly}
              rows={changesOnly && changedRows.length ? changedRows : ROWS}
              highlight={changed}
              baseline={block.baseline}
              scenario={block.scenario}
              valueOf={(side, key) => side[key as keyof PaycheckPreviewLines]}
              delta={(key) => block.delta[key as keyof PaycheckPreviewLines]}
              pins={sandbox.pins.map((pin) => ({ id: pin.id, label: pin.label, result: pinSide(sandbox.pinResults[pin.id]) }))}
              onUnpin={sandbox.unpin}
            />
            {/* The engine's advisory sentences, in the waterfall's own shape — the rule lives
                in PaycheckPage.css, which the one page that mounts this card always loads. */}
            {warnings.length > 0 && (
              <div className="paycheck-warnings">
                {warnings.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
              </div>
            )}
          </>
        ) : null
      }
      apply={
        <>
          <span className="drill-hint">Preview only. Review the new profile before saving.</span>
          <button
            type="button"
            className="button button-primary"
            // The page opens its New profile form in a dialog on it (2026-12-09 dialog surfaces spec §4 row #10).
            aria-haspopup="dialog"
            onClick={() => onApply(applySeedFor(profile, scenario, currentMonthIso()))}
          >
            Save as profile effective {formatDate(nextMonth)}…
          </button>
        </>
      }
    >
      {/* Let the controlled inputs read their native values before re-rendering the
          preview. A capture-phase render can restore the old value before onChange. */}
      <div className="pay-controls"
        onInput={e => { if (e.target instanceof HTMLInputElement) setTyping(true) }}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') setTyping(false) }}
        onBlur={() => setTyping(false)} onKeyUp={e => {
          if (e.target instanceof HTMLInputElement && e.target.type === 'range') setTyping(false)
        }}
        onMouseUp={() => setTyping(false)} onTouchEnd={() => setTyping(false)}>
        <KnobGroup label="Retirement" expanded count={count('trad_401k_pct', 'roth_401k_pct', 'after_tax_401k_pct')}>
          {/* Every ceiling is KNOB_MAX's — the same number the presets clamp to, so a chip can
              never park a thumb off its own track. */}
          <PaySlider id="tryit-trad" label="Traditional 401(k)" kind="percent" value={scenario.trad_401k_pct ?? ''} actual={profile.trad_401k_pct} min="0" max={KNOB_MAX.trad_401k_pct} step="0.005" onChange={knob('trad_401k_pct')} />
          <PaySlider id="tryit-roth" label="Roth 401(k)" kind="percent" value={scenario.roth_401k_pct ?? ''} actual={profile.roth_401k_pct} min="0" max={KNOB_MAX.roth_401k_pct} step="0.005" onChange={knob('roth_401k_pct')} />
          <PaySlider id="tryit-after" label="After-tax 401(k)" kind="percent" value={scenario.after_tax_401k_pct ?? ''} actual={profile.after_tax_401k_pct} min="0" max={KNOB_MAX.after_tax_401k_pct} step="0.005" onChange={knob('after_tax_401k_pct')} />
        </KnobGroup>
        <KnobGroup label="Other contributions" expanded count={count('espp_pct', 'hsa_per_check', 'hsa_coverage')}>
          <PaySlider id="tryit-espp" label="ESPP" kind="percent" hint="Plan range: 1–25% of eligible pay" value={scenario.espp_pct ?? ''} actual={profile.espp_pct} min="0" max={ESPP_MAX_PCT} step="0.01" onChange={knob('espp_pct')} />
          <PaySlider id="tryit-hsa" label="HSA per check" kind="money" value={scenario.hsa_per_check ?? ''} actual={profile.hsa_per_check} min="0" max={KNOB_MAX.hsa_per_check} step="5" onChange={knob('hsa_per_check')} />
          <div className="slider-box">
            <div className="slider-box-head">
              <span>HSA coverage</span>
            </div>
            <Segmented
              variant="toggle"
              size="sm"
              ariaLabel="HSA coverage"
              options={COVERAGE_OPTIONS}
              value={coverage}
              onChange={(value) =>
                sandbox.set(
                  (current) => {
                    const draft = { ...current }
                    // Back on the stored tier is "not a knob any more", not a knob that agrees
                    // with the profile: the URL carries only what DIFFERS from the actual check.
                    if (value === profile.hsa_coverage) delete draft.hsa_coverage
                    else draft.hsa_coverage = value
                    return draft
                  },
                  { immediate: true },
                )
              }
            />
            {coverage !== profile.hsa_coverage && <button type="button" className="slider-box-actual"
              onClick={() => sandbox.set(current => { const draft = { ...current }; delete draft.hsa_coverage; return draft }, { immediate: true })}>
              Reset to {COVERAGE_OPTIONS.find(o => o.value === profile.hsa_coverage)?.label}
            </button>}
          </div>
        </KnobGroup>
        <KnobGroup label="Pay and withholding" count={count('withholding_pct', 'annual_salary', 'pay_periods_per_year')}>
          <PaySlider
            id="tryit-withholding"
            label="Withholding"
            kind="percent"
            hint="The profile's one all-in rate — express a W-4 change here. The Taxes page's withholding card names the per-check remedy."
            value={scenario.withholding_pct ?? ''}
            actual={profile.withholding_pct}
            min="0"
            max={KNOB_MAX.withholding_pct}
            step="0.001"
            onChange={knob('withholding_pct')}
          />
          {/* Both boxes validate through the CODEC's own fence, never a looser Number() test:
              "200000.", "+200000" and ".5" all pass Number() but are refused on arrival, and a
              box that accepted one of them would revert to actual without a word. */}
          <BoxKnob
            id="tryit-salary"
            label="Annual salary"
            kind="money"
            value={scenario.annual_salary ?? ''}
            actual={profile.annual_salary}
            validate={(text) =>
              acceptKnob('annual_salary', text)
                ? null
                : 'Annual salary must be a plain positive amount, like 200000'
            }
            onCommit={knob('annual_salary')}
          />
          <BoxKnob
            id="tryit-periods"
            label="Pay periods per year"
            kind="plain"
            value={scenario.pay_periods_per_year ?? ''}
            actual={String(profile.pay_periods_per_year)}
            validate={(text) =>
              acceptKnob('pay_periods_per_year', text)
                ? null
                : `pay_periods_per_year must be a whole number between ${MIN_PAY_PERIODS} and ${MAX_PAY_PERIODS}`
            }
            onCommit={knob('pay_periods_per_year')}
          />
        </KnobGroup>
        <KnobGroup label="Employer match (advanced)" count={count('match_rate_1', 'match_band_1', 'match_rate_2', 'match_band_2')}>
            <div className="sandbox-disclosure-grid">
              <PaySlider id="tryit-match-rate-1" label="First match rate" kind="percent" value={scenario.match_rate_1 ?? ''} actual={profile.match_rate_1} min="0" max={KNOB_MAX.match_rate_1} step="0.05" onChange={knob('match_rate_1')} />
              <BoxKnob id="tryit-match-band-1" label="First match band" kind="money" value={scenario.match_band_1 ?? ''} actual={profile.match_band_1} validate={(text) => (acceptKnob('match_band_1', text) ? null : 'First match band must be a plain amount, like 6000')} onCommit={knob('match_band_1')} />
              <PaySlider id="tryit-match-rate-2" label="Second match rate" kind="percent" value={scenario.match_rate_2 ?? ''} actual={profile.match_rate_2} min="0" max={KNOB_MAX.match_rate_2} step="0.05" onChange={knob('match_rate_2')} />
              <BoxKnob id="tryit-match-band-2" label="Second match band" kind="money" value={scenario.match_band_2 ?? ''} actual={profile.match_band_2} validate={(text) => (acceptKnob('match_band_2', text) ? null : 'Second match band must be a plain amount, like 11000')} onCommit={knob('match_band_2')} />
            </div>
        </KnobGroup>
        <Disclosure summary="How these inputs work">
          <p className="drill-hint">
            Dental &amp; vision flows through unchanged. Percentages are of gross;{' '}
            <Link to="/taxes">the Taxes withholding card</Link> says what a rate change does to the
            year. Coverage tiers: {HSA_TIERS.join(' · ')}.
          </p>
        </Disclosure>
      </div>
    </SandboxPanel>
  )
}

/** A box-only knob (salary, periods): commits on blur/Enter, the router's fences in the
 *  box's own words, a caption that resets to actual. Money boxes canonicalize ("$200,000" →
 *  "200000") the way the profile form does; the typed text is control-local. */
function BoxKnob({
  id,
  label,
  kind,
  value,
  actual,
  validate,
  onCommit,
}: {
  id: string
  label: string
  kind: 'money' | 'plain'
  value: string
  actual: string
  validate: (canonical: string) => string | null
  onCommit: (next: string, commit: boolean) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const text = draft.trim()
    setDraft(null)
    if (text === '') {
      setError(null)
      onCommit('', true)
      return
    }
    if (!isAmount(text, { expressions: false })) {
      setError(`${label} must be a number`)
      return
    }
    const canonical = canonicalAmount(text, { expressions: false })
    const problem = validate(canonical)
    if (problem !== null) {
      setError(problem)
      return
    }
    setError(null)
    onCommit(canonical, true)
  }
  return (
    <div className="slider-box">
      <div className="slider-box-head">
        <label htmlFor={id}>{label}</label>
        {value === '' && <span className="sandbox-badge">From profile</span>}
      </div>
      {/* The wrapper hears the box's blur/Enter; AmountInput's own commit has not reached
          state yet, so `draft` is the TYPED text — which this canonicalizes itself. */}
      <div
        className="slider-box-row"
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit()
          }
        }}
      >
        <AmountInput
          id={id}
          kind={kind}
          aria-label={label}
          aria-describedby={error !== null ? `${id}-error` : undefined}
          value={draft ?? value}
          placeholder={kind === 'money' ? formatCurrency(actual) : actual}
          onValueChange={setDraft}
        />
        {value !== '' && <button
          type="button"
          className="slider-box-actual"
          onClick={() => {
            setError(null)
            onCommit('', true)
          }}
        >
          Reset to {kind === 'money' ? formatCurrency(actual) : actual}
        </button>}
      </div>
      {error !== null && (
        <p id={`${id}-error`} className="sandbox-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
