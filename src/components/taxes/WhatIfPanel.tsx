import { ChevronRight, Eye, Layers, Plus, SlidersHorizontal, TrendingUp } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import BusyButton from '../feedback/BusyButton'
import Segmented from '../shell/Segmented'
import { fetchLots } from '../../api/espp'
import { fetchLimits } from '../../api/limits'
import { fetchHoldings } from '../../api/portfolio'
import { runWhatIf } from '../../api/whatif'
import CompareTable from '../../sandbox/CompareTable'
import { formatDelta, inverted } from '../../sandbox/DeltaChip'
import { compareDecimals, trimZeros } from '../../sandbox/decimal'
import PresetRow from '../../sandbox/PresetRow'
import SandboxPanel from '../../sandbox/SandboxPanel'
import {
  isWireDecimal,
  legacyLotId,
  legacyTicker,
  readEntries,
  type EsppEntry,
  type SaleEntry,
} from '../../sandbox/scenarioUrl'
import { SEP, useSandbox, type PinResult, type SandboxSpec } from '../../sandbox/useSandbox'
import type {
  ChangedInput,
  EsppLotOut,
  EsppLotsResponse,
  HoldingOut,
  HoldingsResponse,
  LimitsOut,
  TaxBracketsOut,
  TaxInputUnit,
  TaxInputsOut,
  TaxSummaryOut,
  WhatIfOut,
} from '../../types/api'
import { formatCurrency, formatCurrencyWhole, formatDate, formatPct, formatPoints, formatShares } from '../../utils/format'
import { useProductToday } from '../../utils/productToday'
import { toneOf } from '../../utils/tone'
import type { Tone } from '../../utils/tone'
import AmountInput from '../AmountInput'
import ChartCard from '../ChartCard'
import { SELECTION_UNITS } from '../../charts/selectionUnits'
import Disclosure from '../Disclosure'
import SavedTaxYear from './SavedTaxYear'
import InfoHint from '../InfoHint'
import { FeedBanner } from '../shell/Feed'
import StatTile from '../StatTile'
import TableScroll from '../TableScroll'
import { UNIT_KINDS, figureText, isEntry, toBox, toWire } from './inputUnits'
import { canAddRow, unfinishedCount, useOverrideRows } from './overrideRows'
import { whatIfDeltaBarOption } from './taxChartOptions'
import {
  COMPARE_ROWS,
  decodeTax,
  defaultEsppSaleDate,
  deltaValue,
  encodeTax,
  isEmptyTax,
  labelForTax,
  storedHouseholdValue,
  summaryValue,
  taxPresets,
  toWhatIfBody,
  type TaxPresetPatch,
  type TaxScenario,
} from './taxScenario'
// This component's own sheet, like its three siblings: the app-wide vocabulary
// (.card/.eyebrow/.kpi-row/.data-table/.error-banner/.empty-note) is panels.css, which the
// PAGE imports — and StatTile brings it along regardless.
import './taxes.css'

// The API's own ceiling (schemas/taxes.py: WhatIfIn.sales / .espp_sales max_length=20).
const MAX_LEGS = 20
// The endpoint folds the portfolio on every call (spec §10).
const DEBOUNCE_MS = 400

/** One option of the override select — the definition table's own label + key. TaxesPage
 *  dedupes per-person repeats before handing these down: overrides address the HOUSEHOLD
 *  key map (the endpoint applies them after aggregation), so a key appears once. */
export interface OverrideDefinition {
  key: string
  label: string
}

// The whole position at the latest quote: the common question is "what if I sold this",
// and every figure is the holdings feed's own text, never re-derived. An unpriced holding
// carries NO price, which is the omit case — and the server then 422s by ticker.
function saleLegFor(holding: HoldingOut): SaleEntry {
  return {
    security_id: holding.security_id,
    shares: holding.shares,
    term: 'long',
    ...(holding.price === null ? {} : { price: holding.price }),
  }
}

// A new leg sells the whole lot on the default day (2026-12-06 spec §9). Both are omitted, so
// the URL stays `espp:<lot>:<price>`; the price is prefilled from the quote the lots table
// itself was priced at.
function esppLegFor(lot: EsppLotOut, quote: string | null): EsppEntry {
  return { lot_id: lot.id, ...(quote === null ? {} : { sale_price: quote }) }
}

/** A value box's refusal, in the input's own unit (percents are percents, counts whole). */
const INVALID_WORDS: Record<TaxInputUnit, string> = {
  money: 'enter a number like 210000',
  percent: 'enter a percent like 97.53',
  count: 'enter a whole number like 26',
}

/**
 * Δ tax splits StatTile's three channels, because MORE tax is a WORSE outcome (Overview's
 * spending tile, and the same inversion): the GLYPH follows the number, the COLOUR follows
 * good/bad, and the tile's words carry the judgment. Left to derive the glyph from the
 * tone, a scenario that RAISED the tax would print ▼ on a number that went up.
 */
function directionOf(tone: Tone): 'up' | 'down' | undefined {
  return tone === 'positive' ? 'up' : tone === 'negative' ? 'down' : undefined
}

/**
 * The tax sandbox (2026-09-03 planning-sandboxes spec §10): prospective brokerage sales, ESPP
 * lot sales and input overrides run LIVE against the stored year — baseline vs. scenario vs.
 * delta, compared side by side with up to three pins. The scenario lives in the URL
 * (`whatif=sale:…`, `espp:…`, `<input_key>:…`); the text boxes hold a draft only while
 * focused. NOTHING is stored: the endpoint reads the year's inputs and brackets, runs the
 * engine twice and answers. Apply (overrides only) is the PAGE's write, handed up.
 *
 * Own feeds, own failure surface (SummaryPanel's posture), all three LAZY: the page is
 * already long and these are three GETs for a card the user may never open.
 */
export default function WhatIfPanel({
  year,
  definitions = [],
  inputs = null,
  brackets = null,
  summary = null,
  onApplyOverrides,
  applyBusy = false,
  applyError = null,
  defaultOpen = false,
}: {
  year: number
  /** The year payload's input definitions (deduped by key, payload order) — the override
   *  rows' key select. Optional so fetch-free mounts need no list; with none, Add override
   *  stays shut. */
  definitions?: OverrideDefinition[]
  /** The year's payloads, for the presets (employer HSA, the CG table, the gains stack). */
  inputs?: TaxInputsOut | null
  brackets?: TaxBracketsOut | null
  summary?: TaxSummaryOut | null
  /** The page's write door: confirm before → after, PUT the inputs, remount the form. Absent
   *  → no Apply slot. */
  onApplyOverrides?: (overrides: Record<string, string | null>, changed: ChangedInput[], anchor: HTMLElement) => void
  applyBusy?: boolean
  applyError?: string | null
  /** The What-if tab mounts this card as its sole content (2026-09-13 polish spec §8): open from
   *  the first paint, no open/close toggle. The three feeds still load lazily — on this mount,
   *  which LocalSectionPanel only performs on the tab's first visit. */
  defaultOpen?: boolean
}) {
  const [params] = useSearchParams()
  // The legacy deep links (`?whatif=TICKER`, `?whatif-lot=<id>`), pinned at MOUNT — the hook's
  // arrival normalization drops the colon-less value on its first effect, so it is read here,
  // in the initializer, before that runs. A ticker or lot id only means something against a
  // feed, so the rewrite rides the feeds' promise callback.
  const [legacy] = useState(() => ({ ticker: legacyTicker(params), lotId: legacyLotId(params) }))
  // Arriving with a scenario opens the card (spec §6); so does a tab that IS the sandbox
  // (2026-09-13 polish spec §8); otherwise it mounts closed (§8.1).
  const entriesKey = readEntries(params).join(SEP)
  const [open, setOpen] = useState(
    defaultOpen || entriesKey !== '' || legacy.ticker !== null || legacy.lotId !== null,
  )
  // ...and so does a navigation INTO a scenario link while the page is already mounted. The
  // assistant's "Open in what-if" is exactly that, and when it names the year already on
  // screen the page does NOT remount this card — read only in the initializer, `enabled`
  // would stay false and the link would change the URL and nothing else.
  //
  // Adjusted DURING render, never from an effect body (the house rule): React re-renders
  // immediately, so nothing paints closed.
  //
  // The latch is the ENTRIES, not merely whether there are any: a SECOND link — the
  // assistant's next answer, a second drill-in from Portfolio — is a second arrival and
  // opens the card again. A card closed by hand stays closed while the URL sits on the
  // entries it was closed on. `?year=` is not in the key, so a year chip cannot re-open it
  // (lane P's TryItPanel, same shape).
  const [arrivedAt, setArrivedAt] = useState(entriesKey)
  if (entriesKey !== arrivedAt) {
    setArrivedAt(entriesKey)
    if (entriesKey !== '') setOpen(true)
  }
  // null = the feed has not answered yet (never [] — an empty book is a real answer, and
  // the two say different things under the form).
  const [search, setSearch] = useState('')
  const [holdings, setHoldings] = useState<HoldingsResponse | null>(null)
  const [lots, setLots] = useState<EsppLotsResponse | null>(null)
  const [limits, setLimits] = useState<LimitsOut | null>(null)
  const [feedError, setFeedError] = useState<string | null>(null)
  // The box's own refusal (an oversell, a garbled value): the request is WITHHELD and the URL
  // keeps the last valid scenario, so `stale` stays false (spec §10).
  const [formError, setFormError] = useState<string | null>(null)
  // The feeds are fetched ONCE per mount. The ref — not `holdings === null` — is the guard,
  // so a set that FAILED does not re-fire on every re-open.
  const feedsRef = useRef(false)

  const held = holdings?.holdings ?? []

  const spec = useMemo<SandboxSpec<TaxScenario, WhatIfOut>>(
    () => ({
      page: 'taxes',
      decode: decodeTax,
      encode: encodeTax,
      isEmpty: isEmptyTax,
      preview: (scenario) => runWhatIf(toWhatIfBody(year, scenario)),
      baselineOf: (result) => result,
      dataKey: String(year),
      debounceMs: DEBOUNCE_MS,
      enabled: open,
      // The pin label names tickers when the feed has landed; `holdings` lands once per
      // mount, so a re-created spec is cheap.
      labelFor: (scenario) =>
        labelForTax(
          scenario,
          (securityId) => holdings?.holdings.find((h) => h.security_id === securityId)?.ticker ?? null,
        ),
    }),
    [year, open, holdings],
  )
  const sandbox = useSandbox(spec)
  const { scenario, result } = sandbox

  const patch = (change: (current: TaxScenario) => TaxScenario, immediate: boolean) => {
    setFormError(null) // the sentence described the legs as they WERE
    sandbox.set(change, { immediate })
  }

  // ── Input-override rows (spec §B7; the model and its transitions are overrideRows.ts): the
  // URL's complete overrides plus the rows the reader has not finished.
  const labelOf = (key: string) => definitions.find((d) => d.key === key)?.label ?? key
  const storedOf = (key: string) => storedHouseholdValue(inputs, key)
  // The input's own unit, off the year's items: the box and the note speak it (a percent as a
  // percent, a count as a whole number — the house rule), while the wire keeps the engine's
  // form, so a percent travels as the fraction it multiplies by. Money when nothing says.
  const unitOf = (key: string): TaxInputUnit => {
    for (const section of inputs?.sections ?? [])
      for (const item of section.items) if (item.key === key) return item.unit
    return 'money'
  }
  const overrideRows = useOverrideRows(
    scenario.overrides,
    { storedOf, labelOf },
    (change) => patch(change, true),
    setFormError,
  )
  const rows = overrideRows.state.rows
  const overrideKeys = Object.keys(scenario.overrides)

  // A plain function over stable setters (TaxesPage's `loadYears`), called from both doors
  // into the card. Promise callbacks only — no setState in an effect's synchronous body
  // (react-hooks 7).
  const loadFeeds = () => {
    if (feedsRef.current) return
    feedsRef.current = true
    Promise.all([fetchHoldings(), fetchLots(), fetchLimits(year)])
      .then(([heldRes, lotsRes, limitsRes]) => {
        setHoldings(heldRes)
        setLots(lotsRes)
        setLimits(limitsRes)
        // Alias normalization (spec §6): resolve the legacy ticker / lot against the feed and
        // rewrite the URL to the new entries in ONE replace that also drops `whatif-lot`. A
        // name that matches nothing (sold since the link was made) seeds nothing — the open
        // card with its empty legs is the honest answer, not an error.
        const additions: { sale?: SaleEntry; espp?: EsppEntry } = {}
        if (legacy.ticker !== null) {
          const ticker = legacy.ticker.toUpperCase()
          const match = heldRes.holdings.find((h) => h.ticker.toUpperCase() === ticker)
          if (match !== undefined) additions.sale = saleLegFor(match)
        }
        if (legacy.lotId !== null) {
          const lot = lotsRes.lots.find((row) => row.id === legacy.lotId && !row.is_sold)
          if (lot !== undefined) additions.espp = esppLegFor(lot, lotsRes.current_price)
        }
        if (legacy.ticker !== null || legacy.lotId !== null) {
          const sale = additions.sale
          const espp = additions.espp
          sandbox.set(
            (current) => ({
              ...current,
              sales:
                sale === undefined
                  ? current.sales
                  : [...current.sales.filter((s) => s.security_id !== sale.security_id), sale],
              // Appended, never deduped against a leg on the same lot: one lot may sell in
              // several legs (2026-12-06 spec §9), and the server's oversell fence sums them.
              espp: espp === undefined ? current.espp : [...current.espp, espp],
            }),
            { immediate: true, drop: ['whatif-lot'] },
          )
        }
      })
      .catch((err: unknown) => {
        setFeedError(
          err instanceof ApiError ? err.message : 'Failed to load holdings, ESPP lots and limits',
        )
      })
  }

  useEffect(() => {
    // EVERY open — the arrival mount, the toggle, and the render adjust above that follows an
    // in-page link — goes through here, so there is one door and `feedsRef` inside loadFeeds
    // is what makes it once-per-mount. loadFeeds reads no reactive value beyond its setters
    // and refs.
    if (open) loadFeeds()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on `open` alone (PortfolioPage's `load`)
  }, [open])

  const unsoldLots = lots?.lots.filter((lot) => !lot.is_sold) ?? []
  // The default ESPP sale day (2026-12-06 spec §9), the server's own rule: inside the what-if
  // year when that year is the current one or later. Each leg's date box shows it (floored at its
  // lot's purchase, as the server floors it), and it is never written to the URL: the server
  // picks the same day when the field is omitted.
  const today = useProductToday()
  // Feed state can land before the router commits a legacy alias's replacement. Keep the
  // first body together until that normalized scenario has answered, rather than painting
  // an empty form and moving its result twice. The codec also drops an unusable legacy leg.
  const legacyHolding = held.find((holding) => holding.ticker.toUpperCase() === legacy.ticker?.toUpperCase())
  const legacyLot = unsoldLots.find((lot) => lot.id === legacy.lotId)
  const legacyEntries = encodeTax(decodeTax(encodeTax({
    sales: legacyHolding === undefined ? [] : [saleLegFor(legacyHolding)],
    espp: legacyLot === undefined ? [] : [esppLegFor(legacyLot, lots?.current_price ?? null)],
    overrides: {},
  })))
  const normalizingLegacy = legacyEntries.some((entry) => !sandbox.entries.includes(entry))
  const [initialPhase, setInitialPhase] = useState<'feeds' | 'preview' | 'ready'>('feeds')
  if (initialPhase !== 'ready' && feedError !== null) {
    setInitialPhase('ready') // A failed feed must expose Retry.
  } else if (initialPhase === 'feeds' && holdings !== null && !normalizingLegacy) {
    // Retire the alias handoff once observed: Reset can change the URL while its run waits.
    setInitialPhase('preview')
  } else if (initialPhase === 'preview' && !sandbox.busy) {
    setInitialPhase('ready') // Later runs keep the working body mounted.
  }
  const holdingFor = (securityId: number) => held.find((h) => h.security_id === securityId)
  // Deliberately NOT counting the override rows: legCount feeds the MAX_LEGS fence, which is
  // the server's per-LIST sales/ESPP cap — the overrides are a dict, with no such cap.
  const legCount = scenario.sales.length + scenario.espp.length

  const toggle = () => setOpen((o) => !o)

  // The feeds are fetched once per mount, so without this door a single blip would leave the
  // card dead until a year switch remounted it — the house rule that a recoverable banner
  // carries its own Retry (TaxesPage's).
  const retryFeeds = () => {
    feedsRef.current = false
    setFeedError(null)
    loadFeeds()
  }

  // The first held security not already in a leg: two rows for one ticker are almost always
  // a mis-click, and the server classifies each leg against the FULL position — so the pair
  // would sell the same shares twice without ever tripping the oversell fence.
  const nextHolding = () => held.find((h) => !scenario.sales.some((s) => s.security_id === h.security_id))
  // A lot no leg sells yet, when there is one; else the first unsold lot. One lot may sell in
  // several legs (2026-12-06 spec §9) — 4 shares now, 6 after the qualifying day — so a lot that
  // already has a leg never blocks Add, and the server's oversell fence judges the legs' sum.
  const nextLot = () =>
    unsoldLots.find((lot) => !scenario.espp.some((e) => e.lot_id === lot.id)) ?? unsoldLots[0]
  const canAddOverride = canAddRow(overrideRows.state, definitions.map((d) => d.key))

  // A new leg may land above the initiating button. Focus only for a direct Add,
  // never on a deep link, a refresh, or an unrelated preview completing.
  const focusLeg = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (focusLeg.current === null) return
    document.getElementById(focusLeg.current)?.focus()
    focusLeg.current = null
  }, [scenario.sales.length, scenario.espp.length])
  const addSale = () => {
    focusLeg.current = `whatif-sale-security-${scenario.sales.length}`
    const holding = nextHolding()
    if (holding !== undefined) patch((s) => ({ ...s, sales: [...s.sales, saleLegFor(holding)] }), true)
  }
  const addEsppSale = () => {
    focusLeg.current = `whatif-espp-lot-${scenario.espp.length}`
    const lot = nextLot()
    if (lot !== undefined) patch((s) => ({ ...s, espp: [...s.espp, esppLegFor(lot, lots?.current_price ?? null)] }), true)
  }

  const setSale = (index: number, change: Partial<SaleEntry>, immediate: boolean) =>
    patch((s) => ({ ...s, sales: s.sales.map((leg, i) => (i === index ? { ...leg, ...change } : leg)) }), immediate)
  // Switching the ticker re-prefills the amounts with it: the old row's share count belongs
  // to the old position, and leaving it there is an oversell one keystroke from happening.
  const setSaleSecurity = (index: number, securityId: number) => {
    const holding = holdingFor(securityId)
    if (holding === undefined) return
    patch(
      (s) => ({ ...s, sales: s.sales.map((leg, i) => (i === index ? { ...saleLegFor(holding), term: leg.term } : leg)) }),
      true,
    )
  }
  const removeSale = (index: number) => patch((s) => ({ ...s, sales: s.sales.filter((_, i) => i !== index) }), true)
  // Switching the lot drops a typed share count (the lane's decision 17): it belonged to the old
  // lot, and keeping it is an oversell one click from happening. The price and the day stay.
  const setEsppLot = (index: number, lotId: number) =>
    patch(
      (s) => ({
        ...s,
        espp: s.espp.map((leg, i) => {
          if (i !== index) return leg
          const next: EsppEntry = { ...leg, lot_id: lotId }
          delete next.shares
          return next
        }),
      }),
      true,
    )
  // One optional field of one ESPP leg: a value writes it, undefined deletes it — the omit case,
  // which the server reads as its default (spec §9: the whole lot, the default day).
  const setEsppField = (index: number, key: 'shares' | 'sale_date', value: string | undefined, immediate: boolean) =>
    patch(
      (s) => ({
        ...s,
        espp: s.espp.map((leg, i) => {
          if (i !== index) return leg
          const next: EsppEntry = { ...leg }
          if (value === undefined) delete next[key]
          else next[key] = value
          return next
        }),
      }),
      immediate,
    )
  const removeEspp = (index: number) => patch((s) => ({ ...s, espp: s.espp.filter((_, i) => i !== index) }), true)

  // Reset to actual empties the scenario AND the unfinished rows: the card goes back to what the
  // stored year says, not to a form still holding half-made overrides.
  const panelSandbox = {
    ...sandbox,
    reset: () => {
      setSearch('')
      setFormError(null)
      overrideRows.clear()
      sandbox.reset()
    },
  }

  const applyPreset = (change: TaxPresetPatch) => {
    if ('overrides' in change) patch((s) => ({ ...s, overrides: { ...s.overrides, ...change.overrides } }), true)
    else
      patch(
        (s) => ({ ...s, sales: [...s.sales.filter((leg) => leg.security_id !== change.sale.security_id), change.sale] }),
        true,
      )
  }
  const context = { year, limits, inputs, holdings: holdings === null ? null : held, brackets, summary }
  const presets = taxPresets(context, applyPreset)
  const query = search.trim().toLowerCase()
  const matches = held.filter(h => !query || h.ticker.toLowerCase().includes(query) || h.name?.toLowerCase().includes(query))
  // Search only the sell shortcuts. The other presets always operate on the complete portfolio.
  const sales = (query ? taxPresets({ ...context, holdings: matches }, applyPreset) : presets)
    .filter(p => p.id.startsWith('sell-'))
    .map(p => legCount < MAX_LEGS || scenario.sales.some(leg => p.id === 'sell-' + leg.security_id)
      ? p : { ...p, disabled: true, title: 'Remove a sale to make room for another.' })

  // A 2xx body is not a SHAPE guarantee (an older server, a proxy that trimmed the payload), and
  // since 2026-09-13 §8 this card is the whole What-if tab — it renders on the tab's first paint,
  // with no toggle to leave it shut. An unguarded second-level read therefore does not merely
  // break the card: it throws during render, RouteBoundary blanks the entire Taxes route (tab
  // strip included) and a reload lands on the same payload (lane V, 2026-09-13). So the payload
  // is read as the wire may actually deliver it, and a body without the two halves this card
  // compares degrades to one sentence.
  const wire = result as Partial<WhatIfOut> | null
  const previewUnusable =
    result !== null &&
    (wire?.delta === undefined || wire.baseline === undefined || wire.scenario === undefined)
  const warnings = wire?.warnings ?? []
  const saleDetails = wire?.sale_details ?? []
  const esppSaleDetails = wire?.espp_sale_details ?? []
  const changedInputs = wire?.changed_inputs ?? []
  // A sale in cash terms (2026-09-23 spec §W7): present only when the scenario sells something.
  const saleSummary = wire?.sale_summary ?? null
  // A sale at a loss LOWERS the year's tax (code-quality M6): the tiles say "Tax saved" and
  // "After-tax loss" with positive figures rather than a negative tax due or a negative gain.
  const taxSaved = saleSummary !== null && Number(saleSummary.tax_due) < 0
  const taxWord = taxSaved ? 'Tax saved' : 'Tax due'
  const afterTaxLoss = saleSummary !== null && Number(saleSummary.after_tax_gain) < 0
  const lossBeforeTax = saleSummary !== null && Number(saleSummary.gain) < 0

  const taxTone = result === null || previewUnusable ? 'neutral' : toneOf(result.delta.total_tax)
  const takeHomeTone =
    result === null || previewUnusable ? 'neutral' : toneOf(result.delta.take_home)
  // A pin column compares SUMMARIES; the payload's own baseline half is the same for every
  // column, so a pin contributes its scenario side.
  const pinSide = (r: PinResult<WhatIfOut>): PinResult<TaxSummaryOut> => {
    if (r === 'pending' || 'error' in r) return r
    // A pin is its own request, so it carries its own shape risk — and a pin column that cannot
    // be drawn is exactly what CompareTable's error face is for.
    return (r as Partial<WhatIfOut>).scenario ?? { error: 'Preview unavailable' }
  }
  // The sale row's and the Δ row's bare tiles, given lines from the payload (2026-09-25 polish spec
  // §4.4): how many sales, the tax as a share of the gain, the cash kept of the proceeds, and the
  // rate's move — display-only ratios and differences of the server's own figures.
  const salesCount = saleDetails.length + esppSaleDetails.length
  const ratio = (part: string, whole: string) => Math.abs(Number(part)) / Math.abs(Number(whole))
  // The move between the two DISPLAYED rates (formatPct's own rounding), so the line agrees with the
  // "a% → b%" beside it; nothing to say when either rate is unknown (the engine refused).
  const shownPct = (rate: string) => Number((Number(rate) * 100).toFixed(1))
  const baselineRate = result === null || previewUnusable ? null : result.baseline.totals.effective_rate
  const scenarioRate = result === null || previewUnusable ? null : result.scenario.totals.effective_rate
  const rateMove = baselineRate == null || scenarioRate == null ? null : shownPct(scenarioRate) - shownPct(baselineRate)
  const overrideCount = overrideKeys.length
  const applyHintId = useId()
  // Apply is enabled only for COMPLETE rows (spec §B7): a row still outside the scenario would
  // read as part of "Apply N overrides" while writing nothing — so it holds the button, and the
  // sentence under it says which row is in the way.
  const unfinished = unfinishedCount(overrideRows.state)
  const unfinishedSentence =
    unfinished === 1
      ? 'Finish or remove the override row that is not in the scenario yet — Apply writes complete rows only.'
      : `Finish or remove the ${unfinished} override rows that are not in the scenario yet — Apply writes complete rows only.`
  // "The result on screen IS this URL's answer": nothing in flight, nothing withheld, no
  // refusal standing. Apply reads both halves, so both have to describe one scenario.
  const settled =
    result !== null &&
    // Apply writes the year's inputs from this payload: a body the card could not even draw is
    // not one to PUT from.
    !previewUnusable &&
    !sandbox.busy &&
    !sandbox.stale &&
    sandbox.error === null &&
    formError === null

  const starting = sandbox.empty && rows.length === 0 && sandbox.pins.length === 0
  const breakdown = useRef<HTMLDivElement>(null)
  const comparison = result && !previewUnusable && (
    <CompareTable<TaxSummaryOut>
      rows={COMPARE_ROWS}
      baseline={result.baseline}
      scenario={result.scenario}
      valueOf={summaryValue}
      delta={(key) => deltaValue(result.delta, key)}
      pins={sandbox.pins.map((pin) => ({
        id: pin.id,
        label: pin.label,
        result: pinSide(sandbox.pinResults[pin.id]),
      }))}
      onUnpin={sandbox.unpin}
    />
  )
  const readout = !starting && result && !previewUnusable && (
    <div className="whatif-impact">
      <div className="sandbox-summary-head">
        <h2 className="eyebrow"><Eye size={18} aria-hidden="true" />Scenario preview</h2>
        <button className="sandbox-link whatif-jump" type="button" onClick={() => {
          breakdown.current?.focus({ preventScroll: true })
          breakdown.current?.scrollIntoView({ block: 'start' })
        }}>See breakdown</button>
        <span className="drill-hint" role="status">
          {sandbox.busy ? 'Updating preview…' : !settled ? 'Showing the last completed scenario'
            : unfinished > 0 ? 'Unfinished overrides excluded' : `All edits vs. saved ${year} inputs`}
        </span>
      </div>
      <div className="sandbox-readout" aria-live="polite" aria-busy={sandbox.busy}>
        <StatTile
          label="Total tax change"
          value={formatDelta(result.delta.total_tax, 'money')}
          delta={`${formatCurrency(result.baseline.totals.total_tax)} → ${formatCurrency(result.scenario.totals.total_tax)}`}
          tone={inverted(taxTone)}
          direction={directionOf(taxTone)}
          hint="Scenario total tax minus baseline — positive means the scenario owes more."
        />
        {saleSummary !== null ? (
          <StatTile
            label="Net sale cash"
            value={formatCurrency(saleSummary.net_cash)}
            delta={
              Number(saleSummary.proceeds) === 0
                ? 'no proceeds'
                : `${formatPct(ratio(saleSummary.net_cash, saleSummary.proceeds), { signed: false })} of proceeds`
            }
            tone="neutral"
            hint={`Proceeds ${taxSaved ? 'plus the tax saved' : 'minus tax due'} — the cash the sales leave you.`}
          />
        ) : (
          <StatTile
            label="Take-home change"
            value={formatDelta(result.delta.take_home, 'money')}
            delta={`${formatCurrencyWhole(result.baseline.totals.take_home)} → ${formatCurrencyWhole(
              result.scenario.totals.take_home,
            )}`}
            tone={takeHomeTone}
            hint="Scenario take-home minus baseline."
          />
        )}
      </div>
    </div>
  )

  const actions = [
    { label: 'Add sale', icon: TrendingUp, type: 'sale',
      disabled: legCount >= MAX_LEGS || nextHolding() === undefined,
      help: held.length === 0 ? 'No holdings available' : 'Choose a holding, shares, price and term' },
    { label: 'Add ESPP sale', icon: Layers, type: 'lot',
      disabled: legCount >= MAX_LEGS || nextLot() === undefined,
      help: unsoldLots.length === 0 ? 'No unsold lots available' : 'Choose a lot, share count and sale date' },
    { label: 'Add override', icon: SlidersHorizontal, type: 'override',
      disabled: !canAddOverride,
      help: definitions.length === 0 ? 'No inputs available' : 'Try a different household input' },
  ]
  const shortcuts = (
    <div className="scenario-start">
      <h3 className="eyebrow">Contributions</h3>
      <PresetRow presets={presets.filter(p => p.id.startsWith('max'))} ariaLabel="Contribution presets" />
      <div className="scenario-investments">
        <h3 className="eyebrow">Investments</h3>
        {held.length > 0 && <input className="field-input" type="search" aria-label="Find a holding"
          placeholder="Ticker or security name" value={search} onChange={event => setSearch(event.target.value)} />}
      </div>
      {held.length > 0 && <div className="drill-hint" aria-live="polite">
        {matches.length === 0 ? 'No holdings match your search.' : sales.length < matches.length
          ? `Showing ${sales.length} of ${matches.length} positions. Search to narrow the list.`
          : 'Pick a position to preview a sale. You can adjust shares below.'}
      </div>}
      <PresetRow presets={sales} ariaLabel="Sell a holding" />
      <PresetRow presets={presets.filter(p => p.id === 'realize15')} ariaLabel="Capital gains preset" />
    </div>
  )

  return (
    <SandboxPanel
      eyebrow={`What-if — ${year}`}
      hint="Model prospective sales or input changes against this year's stored return — nothing is saved."
      open={open}
      onToggle={toggle}
      defaultOpen={defaultOpen}
      toggleLabels={{ open: 'Open what-if', close: 'Close what-if' }}
      sandbox={panelSandbox}
      // An unfinished override row sits outside the scenario, but Reset still has it to clear.
      canReset={!sandbox.empty || rows.length > 0}
      closedHint={
        <p className="drill-hint">
          Model prospective share sales against {year}&apos;s stored inputs — nothing is saved, and the
          stored year is never touched.
        </p>
      }
      compareAlongside
      summary={readout}
      staleNoun="this scenario"
      skeletonHeight={220}
      initialLoading={initialPhase === 'ready' ? undefined : holdings === null
        ? 'Loading holdings, ESPP lots and limits…'
        : 'Running the scenario…'}
      compare={
        result === null ? null : previewUnusable ? (
          <p className="empty-note">
            Preview unavailable — the server answered without the two halves this card compares.
            Nothing was saved, and the stored year is untouched.
          </p>
        ) : (
          <div className="whatif-result" ref={breakdown} tabIndex={-1}>
            {starting ? (
              <>
                <SavedTaxYear year={year} summary={result.baseline} />
                <Disclosure summary="Full comparison">{comparison}</Disclosure>
              </>
            ) : (
              <>
                {saleSummary !== null ? (
                  <>
                    <div className="whatif-cash">
                      <StatTile
                        label="Proceeds"
                        value={formatCurrency(saleSummary.proceeds)}
                        delta={`${salesCount} ${salesCount === 1 ? 'sale' : 'sales'}`}
                        tone="neutral"
                        hint="What the shares in this scenario sell for, before tax."
                      />
                      <StatTile
                        label={taxSaved ? 'Tax saved on sales' : 'Tax due on sales'}
                        value={formatCurrency(Math.abs(Number(saleSummary.tax_due)))}
                        delta={
                          Number(saleSummary.gain) === 0
                            ? 'no gain to tax'
                            : `${formatPct(ratio(saleSummary.tax_due, saleSummary.gain), { signed: false })} of the ${lossBeforeTax ? 'loss' : 'gain'}`
                        }
                        tone="neutral"
                        hint={
                          taxSaved
                            ? `The tax the sales take off ${year} as stored — the loss offsets other income.`
                            : `The tax the sales add to ${year} as stored.`
                        }
                      />
                      <StatTile
                        label={afterTaxLoss ? 'After-tax loss' : 'After-tax gain'}
                        value={formatCurrency(Math.abs(Number(saleSummary.after_tax_gain)))}
                        delta={`${formatCurrencyWhole(Math.abs(Number(saleSummary.gain)))} ${
                          lossBeforeTax ? 'loss' : 'gain'
                        } before tax`}
                        tone={toneOf(saleSummary.after_tax_gain)}
                        hint={`The gain — brokerage gains plus ESPP income — ${
                          taxSaved ? 'plus the tax saved' : 'minus tax due'
                        }.`}
                      />
                    </div>
                    {overrideCount > 0 && (
                      <p className="drill-hint">
                        {taxWord} and net cash cover sales only. The total tax change includes overrides.
                      </p>
                    )}
                  </>
                ) : (
                  <div className="whatif-rate">
                    <StatTile
                      label="Effective rate"
                      value={`${formatPct(result.baseline.totals.effective_rate, {
                        signed: false,
                      })} → ${formatPct(result.scenario.totals.effective_rate, { signed: false })}`}
                      delta={
                        rateMove === null
                          ? undefined
                          : Math.abs(rateMove) < 0.05
                            ? 'no change'
                            : `${formatPoints(Math.abs(rateMove))} ${rateMove > 0 ? 'higher' : 'lower'}`
                      }
                      tone="neutral"
                      hint="Overall effective rate, baseline → scenario."
                    />
                  </div>
                )}
                <ChartCard
                  inlineTools
                  title="Δ by jurisdiction"
                  hint="Each tax line's scenario minus baseline — bars to the left are less tax."
                  ariaLabel="Change in tax by jurisdiction, scenario minus baseline"
                  option={whatIfDeltaBarOption(result.delta)}
                  empty="Nothing moved — every jurisdiction computes to the stored year."
                  exportName="whatif-delta"
                  selectionUnit={SELECTION_UNITS.whatIfDeltaBar}
                  height={220}
                />
                <h3 className="whatif-breakdown-title">All tax lines</h3>
                {comparison}
              </>
            )}
            {warnings.length > 0 && (
              // Advisory, never an error banner: the scenario RAN — these are the honest
              // asterisks on what it ran with (the engine's own register).
              <div className="tax-warnings">
                {warnings.map((warning, i) => (
                  <p key={i}>{warning}</p>
                ))}
              </div>
            )}
            {saleDetails.length > 0 && (
              <div className="tax-section">
                <h3 className="eyebrow">Sale legs</h3>
                <TableScroll label="Sale legs">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Ticker</th>
                        <th className="num">Shares</th>
                        <th className="num">Price</th>
                        <th className="num">Proceeds</th>
                        <th className="num">Cost basis</th>
                        <th className="num">Gain</th>
                        <th>Term</th>
                      </tr>
                    </thead>
                    <tbody>
                      {saleDetails.map((detail, i) => (
                        <tr key={i}>
                          <td>{detail.ticker}</td>
                          <td className="num">{formatShares(detail.shares)}</td>
                          <td className="num">{formatCurrency(detail.price)}</td>
                          <td className="num">{formatCurrency(detail.proceeds)}</td>
                          <td className="num">{formatCurrency(detail.cost_basis)}</td>
                          <td className="num">{formatCurrency(detail.gain)}</td>
                          <td>{detail.term}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              </div>
            )}
            {esppSaleDetails.length > 0 && (
              <div className="tax-section">
                <h3 className="eyebrow">ESPP legs</h3>
                <TableScroll label="ESPP legs">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Lot</th>
                        <th>Sale date</th>
                        <th className="num">Shares</th>
                        <th className="num">Sale price</th>
                        <th className="num">Proceeds</th>
                        <th className="num">Ordinary income</th>
                        <th className="num">Adjusted basis</th>
                        <th className="num">Capital gain</th>
                        <th>Term</th>
                        <th>Disposition</th>
                      </tr>
                    </thead>
                    <tbody>
                      {esppSaleDetails.map((detail, i) => (
                        <tr key={i}>
                          <td>{formatDate(detail.purchase_date)}</td>
                          <td>{formatDate(detail.sale_date)}</td>
                          <td className="num">{formatShares(detail.shares)}</td>
                          <td className="num">{formatCurrency(detail.sale_price)}</td>
                          <td className="num">{formatCurrency(detail.proceeds)}</td>
                          <td className="num">{formatCurrency(detail.ordinary_income)}</td>
                          <td className="num">{formatCurrency(detail.adjusted_basis)}</td>
                          <td className="num">{formatCurrency(detail.capital_gain)}</td>
                          <td>{detail.term}</td>
                          <td>{detail.disposition}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              </div>
            )}
          </div>
        )
      }
      apply={
        onApplyOverrides !== undefined && overrideCount > 0 ? (
          <>
            {/* The confirmation quotes `changed_inputs` from the run ON SCREEN while the PUT
                sends the URL's overrides — and between a keystroke and the 400 ms tick, or
                after a refusal, those are two different scenarios: 210000's before → after
                would be confirmed and 220000 written. Gated on a SETTLED run, so the numbers
                confirmed are the numbers written. */}
            <BusyButton
              type="button"
              className="button button-primary"
              // Disabled says THAT it cannot run; the sentence beside it says why, so the button
              // names it — a disabled control is otherwise mute to a screen reader (BudgetPanel).
              aria-describedby={applyHintId}
              busy={applyBusy}
              inert={!settled || unfinished > 0}
              title={
                unfinished > 0
                  ? unfinishedSentence
                  : settled
                    ? undefined
                    : 'Waiting for this scenario to finish running'
              }
              onClick={event => onApplyOverrides({ ...scenario.overrides }, changedInputs, event.currentTarget)}
            >
              Apply {overrideCount} override{overrideCount === 1 ? '' : 's'} to {year}
            </BusyButton>
            {applyError !== null && <span role="alert" className="feedback-status is-error">{applyError}</span>}
            <span id={applyHintId} className="drill-hint">
              {unfinished > 0
                ? unfinishedSentence
                : 'Overrides only — sale and ESPP legs are hypothetical and are never applied.'}
            </span>
          </>
        ) : undefined
      }
    >
      <div className="whatif-controls">
        <FeedBanner error={feedError} retry={retryFeeds} />
        {/* All three feeds land together (one Promise.all) or none does, so one null is the
            whole "still waiting" question — and a set that FAILED leaves the banner above as
            the card's only content: there is nothing to build a leg out of, and a form of
            empty selects would read as "you hold nothing". */}
        {holdings === null && feedError === null && (
          <p className="empty-note">Loading holdings, ESPP lots and limits…</p>
        )}
        {holdings !== null && (
          <>
            {starting && <p className="drill-hint">Choose a change to preview against {year}. Nothing is saved.</p>}
            <div className="whatif-legs">
              {/* Position IS the identity here (a leg has no id of its own), and every field is
                  controlled from the URL's scenario — so an index key cannot strand a typed
                  value in a reused row (BracketsEditor's note). */}
              {scenario.sales.map((leg, index) => {
                const holding = holdingFor(leg.security_id)
                const ticker = holding?.ticker ?? `#${leg.security_id}`
                return (
                  <div key={index} className="whatif-form">
                    <div className="whatif-leg-head">
                      <strong>Sale {index + 1} · {ticker}</strong>
                      <span>{formatShares(holding?.shares)} held</span>
                    </div>
                    <div className="whatif-fields">
                      <label>
                        Sell
                        <select
                          id={`whatif-sale-security-${index}`}
                          className="field-input whatif-select"
                          value={String(leg.security_id)}
                          onChange={(e) => setSaleSecurity(index, Number(e.target.value))}
                        >
                          {/* A link made before the position was sold names an id nobody holds; the
                              row says so rather than silently reading as another ticker. */}
                          {holding === undefined && <option value={String(leg.security_id)}>{ticker} (not held)</option>}
                          {held.map((h) => (
                            <option key={h.security_id} value={String(h.security_id)}>
                              {h.ticker}
                            </option>
                          ))}
                        </select>
                      </label>
                      <DraftInput
                        label="Shares"
                        ariaLabel={`Sale ${index + 1} shares`}
                        value={leg.shares}
                        validate={(text) => {
                          const shares = text.trim()
                          // The CODEC's fence, never a looser Number() test: ".5", "+5" and
                          // "5." all pass Number() but parseSale refuses them on arrival, so a
                          // box that took one would write an entry the next decode drops — the
                          // leg would vanish without a word (lane P's BoxKnob, same lesson).
                          if (shares === '' || !isWireDecimal(shares) || !(Number(shares) > 0))
                            return `${ticker}: shares must be a number greater than 0, like 12.5`
                          // The server's own sentence (api/taxes.py's oversell 422) — one vocabulary.
                          if (holding !== undefined && Number(shares) > Number(holding.shares))
                            return `selling ${shares} ${ticker} — only ${holding.shares} held`
                          return null
                        }}
                        onCommit={(text, immediate) => setSale(index, { shares: text.trim() }, immediate)}
                        onInvalid={setFormError}
                      />
                      <DraftInput
                        label="Price"
                        ariaLabel={`Sale ${index + 1} price`}
                        placeholder="latest"
                        value={leg.price ?? ''}
                        validate={(text) => {
                          const price = text.trim()
                          return price !== '' && (!isWireDecimal(price) || !(Number(price) > 0))
                            ? `${ticker}: price must be a number greater than 0, or blank — like 62.50`
                            : null
                        }}
                        onCommit={(text, immediate) => {
                          const price = text.trim()
                          patch(
                            (s) => ({
                              ...s,
                              sales: s.sales.map((row, i) => {
                                if (i !== index) return row
                                const next = { ...row }
                                if (price === '') delete next.price // the omit case: the latest quote
                                else next.price = price
                                return next
                              }),
                            }),
                            immediate,
                          )
                        }}
                        onInvalid={setFormError}
                      />
                    </div>
                    <span className="whatif-term">Term</span>
                    <Segmented variant="toggle" size="sm" ariaLabel={`Sale ${index + 1} term`} value={leg.term}
                      onChange={term => setSale(index, { term }, true)}
                      options={[{ value: 'long', label: 'Long' }, { value: 'short', label: 'Short' }]} />

                    <button
                      type="button"
                      className="sandbox-link whatif-remove"
                      aria-label={`Remove sale ${index + 1}`}
                      onClick={() => removeSale(index)}
                    >
                      Remove
                    </button>
                  </div>
                )
              })}
              {scenario.espp.map((leg, index) => {
                const lot = unsoldLots.find((row) => row.id === leg.lot_id)
                const saleDay = defaultEsppSaleDate(year, today, lot?.purchase_date)
                return (
                  <div key={index} className="whatif-form">
                    <div className="whatif-leg-head"><strong>ESPP sale {index + 1}</strong></div>
                    <div className="whatif-fields whatif-lot-fields">
                      <label>
                        ESPP lot
                        <select
                          id={`whatif-espp-lot-${index}`}
                          className="field-input whatif-select"
                          value={String(leg.lot_id)}
                          onChange={(e) => setEsppLot(index, Number(e.target.value))}
                        >
                          {lot === undefined && (
                            <option value={String(leg.lot_id)}>Lot {leg.lot_id} (not available)</option>
                          )}
                          {unsoldLots.map((row) => (
                            <option key={row.id} value={String(row.id)}>
                              {formatDate(row.purchase_date)} — {formatShares(row.shares)} sh
                            </option>
                          ))}
                        </select>
                      </label>
                      <DraftInput
                        label="Price"
                        ariaLabel={`ESPP sale ${index + 1} price`}
                        placeholder="latest"
                        value={leg.sale_price ?? ''}
                        validate={(text) => {
                          const price = text.trim()
                          return price !== '' && (!isWireDecimal(price) || !(Number(price) > 0))
                            ? `Lot ${lot === undefined ? leg.lot_id : formatDate(lot.purchase_date)}: sale price must be a number greater than 0, or blank — like 150.00`
                            : null
                        }}
                        onCommit={(text, immediate) => {
                          const price = text.trim()
                          patch(
                            (s) => ({
                              ...s,
                              espp: s.espp.map((row, i) => {
                                if (i !== index) return row
                                const next = { ...row }
                                if (price === '') delete next.sale_price
                                else next.sale_price = price
                                return next
                              }),
                            }),
                            immediate,
                          )
                        }}
                        onInvalid={setFormError}
                      />
                      <DraftInput
                        label="Shares"
                        ariaLabel={`ESPP sale ${index + 1} shares`}
                        placeholder="whole lot"
                        // The lot's own count until one is typed: the default, shown (spec §9).
                        value={leg.shares ?? (lot === undefined ? '' : trimZeros(lot.shares))}
                        validate={(text) => {
                          const shares = text.trim()
                          if (shares === '') return null // blank is the whole lot
                          const name = lot === undefined ? String(leg.lot_id) : formatDate(lot.purchase_date)
                          // The codec's fence (parseEspp), never a looser Number() test.
                          if (!isWireDecimal(shares) || !(Number(shares) > 0))
                            return `Lot ${name}: shares must be a number greater than 0, or blank for the whole lot — like 12.5`
                          // The server's oversell refusal, in this box's words — for THIS leg. A lot
                          // sold in several legs is judged on their sum by the server, whose 422
                          // names it: a client sum would deadlock two whole-lot legs.
                          if (lot !== undefined && compareDecimals(shares, lot.shares) > 0)
                            return `Lot ${name}: selling ${shares} shares — only ${formatShares(lot.shares)} in the lot`
                          return null
                        }}
                        onCommit={(text, immediate) => {
                          const shares = text.trim()
                          // Blank, or the lot's own count, is the default and leaves the URL (decision 17).
                          const whole = shares === '' || (lot !== undefined && compareDecimals(shares, lot.shares) === 0)
                          setEsppField(index, 'shares', whole ? undefined : shares, immediate)
                        }}
                        onInvalid={setFormError}
                      />
                      <label>
                        Sale date
                        <input
                          type="date"
                          className="field-input"
                          aria-label={`ESPP sale ${index + 1} date`}
                          // The default day until another is picked (spec §9). Picking the default
                          // again, or clearing the box, leaves the URL (decision 12). Never clamped to
                          // the what-if year: a day past it is the reader's to pick, and the server
                          // says which year's return counts it.
                          value={leg.sale_date ?? saleDay}
                          onChange={(e) => {
                            const picked = e.target.value
                            setEsppField(index, 'sale_date', picked === '' || picked === saleDay ? undefined : picked, true)
                          }}
                        />
                      </label>
                    </div>
                    <button
                      type="button"
                      className="sandbox-link whatif-remove"
                      aria-label={`Remove ESPP sale ${index + 1}`}
                      onClick={() => removeEspp(index)}
                    >
                      Remove
                    </button>
                  </div>
                )
              })}
            </div>

            {rows.length > 0 && (
              <div className="tax-section whatif-overrides">
                <h3 className="eyebrow">
                  Input overrides
                  <InfoHint text="Absolute replacements applied AFTER the sale legs. An override addresses the household key map — on a married year a per-person line is replaced as one combined figure, the same aggregation the engine applies." />
                </h3>
                <div className="whatif-legs">
                  {rows.map((row, index) => {
                    const key = row.key
                    const label = key === null ? 'This override' : labelOf(key)
                    const cleared = row.committed && row.cleared
                    const stored = key === null ? null : storedOf(key)
                    const unit = key === null ? 'money' : unitOf(key)
                    const pickerId = `whatif-override-key-${row.id}`
                    return (
                      // The row's own id, never its key or position: a row keeps its DOM — and the
                      // reader's focus — while it joins or leaves the scenario.
                      <div key={row.id} className="whatif-form">
                        <div className="whatif-leg-head"><strong>{label}</strong></div>
                        <div className="whatif-fields whatif-override-fields">
                          <label>
                            Override
                            <select
                              id={pickerId}
                              className="field-input whatif-select"
                              value={key ?? ''}
                              // The picker Add override just made is where the next keystroke belongs.
                              autoFocus={row.id === overrideRows.state.focusId}
                              onChange={(e) => overrideRows.choose(row.id, e.target.value)}
                            >
                              {key === null && (
                                <option value="" disabled>
                                  Choose an input…
                                </option>
                              )}
                              {key !== null && !definitions.some((d) => d.key === key) && <option value={key}>{key}</option>}
                              {definitions.map((d) => (
                                <option
                                  key={d.key}
                                  value={d.key}
                                  // One row per key: another row's key is shown but cannot be picked.
                                  disabled={rows.some((other) => other.id !== row.id && other.key === d.key)}
                                >
                                  {d.label} ({d.key})
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            New value
                            <DraftAmount
                              ariaLabel={`Override ${index + 1} value`}
                              unit={unit}
                              value={cleared ? '' : row.draft}
                              disabled={key === null || cleared}
                              // Short enough for the 110px box: "choose an input" truncated to "choose an i…".
                              placeholder={key === null ? 'pick input' : cleared ? 'cleared' : 'amount'}
                              onCommit={(canonical) => overrideRows.commit(row.id, canonical)}
                              onInvalid={() =>
                                setFormError(`${label}: ${INVALID_WORDS[unit]} — or tick “Clear this input”`)
                              }
                            />
                          </label>
                        </div>
                        {key !== null && <span className="whatif-stored">Saved {stored === null ? '—' : figureText(unit, stored)}</span>}
                        <label className="whatif-clear">
                          <input
                            type="checkbox"
                            // Numbered like the row's value box and Remove button, the visible words
                            // first: two rows must not read as two identical checkboxes.
                            aria-label={`Clear this input (override ${index + 1})`}
                            checked={cleared}
                            disabled={key === null}
                            onChange={(e) => overrideRows.toggleClear(row.id, e.target.checked)}
                          />
                          Clear this input
                        </label>
                        <button
                          type="button"
                          className="sandbox-link whatif-remove"
                          aria-label={`Remove override ${index + 1}`}
                          onClick={() => overrideRows.remove(row.id)}
                        >
                          Remove
                        </button>
                        {key !== null && !row.committed && (
                          <span className="drill-hint whatif-override-note">
                            Not in the scenario yet —{' '}
                            {stored === null
                              ? 'nothing is stored for it; enter a value'
                              : `change it from the stored ${figureText(unit, stored)}`}{' '}
                            or tick Clear this input.
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            <div className={starting ? 'whatif-starters' : 'whatif-actions'}>
              {actions.map(({ label, icon: Icon, type, disabled, help }) => (
                <button key={label} type="button" disabled={disabled} aria-label={label}
                  onClick={type === 'sale' ? addSale : type === 'lot' ? addEsppSale : overrideRows.add}
                  className={starting ? 'whatif-choice' : 'button'}>
                  {starting ? (
                    <>
                      <Icon size={20} aria-hidden="true" />
                      <span>{label}<small>{help}</small></span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </>
                  ) : <><Plus size={14} aria-hidden="true" />{label}</>}
                </button>
              ))}
            </div>
            <FeedBanner error={formError} />
            {legCount > 0 && (
              <p className="drill-hint">
                A blank price uses the latest quote. At most {MAX_LEGS} legs. Edits run as you type.
                {scenario.sales.length > 0 && ' Choose the term carefully. Imported transactions have no dates to verify it.'}
              </p>
            )}
            {starting ? shortcuts : (
              <Disclosure className="whatif-more" summary="Presets and holding search"
                key={legCount + rows.length > 1 ? 'multiple' : 'single'}
                defaultOpen={legCount + rows.length <= 1}>
                {shortcuts}
              </Disclosure>
            )}
            <Disclosure className="whatif-more" summary="How sales and overrides work">
              <p className="drill-hint">
                Sales are classified at average cost, the app&apos;s only basis method, and ESPP ordinary income
                lands in Other W2 Income. Long/short is your call: imported transactions carry no dates, so the
                app cannot verify a holding period. Nothing here is stored.
              </p>
              <p className="drill-hint">
                Overrides apply after sales and use household totals. Change the stored amount to include an
                input, or choose Clear this input to model it as zero. Removing a row cancels the change.
              </p>
            </Disclosure>
          </>
        )}
        {!starting && result !== null && !previewUnusable && (
          <div className="tax-section scenario-moved" aria-busy={sandbox.busy}>
            <h3 className="eyebrow">Inputs this scenario moved</h3>
            {!settled && <p className="drill-hint">Showing the last completed scenario.</p>}
            {changedInputs.length === 0 ? (
              <p className="empty-note">Nothing moved — this scenario computes to the stored year.</p>
            ) : (
              <ul className="whatif-changed">
                {changedInputs.map((changed) => (
                  // An em dash, not a colon: the label is the definition table's own text
                  // and often carries a colon already ("LTCG: Brokerage Gain/Loss").
                  // Each figure in its key's own unit (2026-09-23 spec §W10): "97.53% → 95%",
                  // "24 → 20" — an absent unit is an older payload's money.
                  <li key={changed.key}>
                    {changed.label} — {figureText(changed.unit ?? 'money', changed.before)} →{' '}
                    {figureText(changed.unit ?? 'money', changed.after)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </SandboxPanel>
  )
}

/** A leg text box: the typed text is control-local while focused (AmountInput's posture); a
 *  keystroke commits valid text debounced, blur/Enter commit at once, invalid text raises the
 *  panel's sentence and commits nothing — the URL keeps the last valid scenario. */
function DraftInput({
  label,
  ariaLabel,
  placeholder,
  value,
  validate,
  onCommit,
  onInvalid,
}: {
  label: string
  ariaLabel: string
  placeholder?: string
  value: string
  validate: (text: string) => string | null
  onCommit: (text: string, immediate: boolean) => void
  onInvalid: (sentence: string) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const push = (text: string, immediate: boolean) => {
    const problem = validate(text)
    if (problem !== null) {
      // Judged on blur/Enter only: "1" on the way to "12.5" is not a mistake, and a sentence
      // per keystroke would flicker under the form (lane P's BoxKnob). The request is
      // withheld either way — `push` returns without committing.
      if (immediate) onInvalid(problem)
      return
    }
    onCommit(text, immediate)
  }
  const settle = () => {
    if (draft === null) return
    push(draft, true)
    setDraft(null)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      settle()
    }
  }
  return (
    <label>{label}
      <input
        aria-label={ariaLabel}
        className="field-input"
        inputMode="decimal"
        placeholder={placeholder}
        value={draft ?? value}
        onChange={(e) => {
          setDraft(e.target.value)
          push(e.target.value, false)
        }}
        onBlur={settle}
        onKeyDown={onKeyDown}
      />
    </label>
  )
}

/** The override value box: AmountInput's tolerant grammar ("$1,600") canonicalized at commit
 *  (InputsForm's boundary). A blank commits null, which the ROW reads as "no change" — clearing
 *  an input is the row's explicit checkbox since 2026-09-23 (spec §B7), never an empty box.
 *  `value` and the commit are WIRE values; the box shows and takes the input's own unit
 *  (inputUnits.ts, the Inputs form's rule), so "97.53%" in the box is "0.9753" on the wire. */
function DraftAmount({
  ariaLabel,
  unit = 'money',
  value,
  disabled = false,
  placeholder,
  onCommit,
  onInvalid,
}: {
  ariaLabel: string
  unit?: TaxInputUnit
  value: string
  disabled?: boolean
  placeholder?: string
  onCommit: (canonical: string | null, immediate: boolean) => void
  onInvalid: () => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  // AmountInput canonicalizes on ITS OWN blur, which fires before this wrapper's: the ref is
  // what settle() reads, so the canonical text lands even though `draft` has not re-rendered.
  const draftRef = useRef<string | null>(null)
  const settle = () => {
    const text = draftRef.current
    if (text === null) return
    draftRef.current = null
    setDraft(null)
    const trimmed = text.trim()
    if (trimmed === '') {
      onCommit(null, true)
      return
    }
    // isEntry is the TOLERANT grammar ("$1,600", "97.53%") plus the count's whole-number rule;
    // toWire strips the dressing (and shifts a percent to its fraction) but passes ".5", "+5"
    // and "5." through unchanged — and formatOverride would then write an entry parseOverride
    // refuses. Gate on the codec's own accept, like the leg boxes above.
    const wire = isEntry(unit, trimmed) ? toWire(unit, trimmed) : ''
    if (!isWireDecimal(wire)) {
      onInvalid()
      return
    }
    onCommit(wire, true)
  }
  return (
    <span
      onBlur={settle}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          settle()
        }
      }}
    >
      <AmountInput
        aria-label={ariaLabel}
        kind={UNIT_KINDS[unit]}
        value={draft ?? toBox(unit, value)}
        disabled={disabled}
        placeholder={placeholder}
        onValueChange={(next) => {
          draftRef.current = next
          setDraft(next)
        }}
      />
    </span>
  )
}
