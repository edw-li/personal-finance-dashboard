import { LocalSectionNav, LocalSectionPanel, useLocalSections } from '../components/shell/LocalSections'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ApiError, describeError } from '../api/client'
import { undoBatch } from '../api/lifecycle'
import {
  cloneBrackets,
  deleteTaxYear,
  fetchFilingComparison,
  fetchTaxBrackets,
  fetchTaxInputs,
  fetchTaxSummary,
  fetchTaxYears,
  FILING_STATUSES,
  FILING_STATUS_LABELS,
  patchTaxYear,
  putTaxInputs,
  putTaxInputsLogged,
} from '../api/taxes'
import { getSnapshot, onSnapshotChange, setSnapshot } from '../api/snapshotCache'
import { TAX_FLAG_SNAPSHOT } from '../components/shell/navTasks'
import type { TaxFlag } from '../components/shell/navTasks'
import { useAssistantView } from '../components/assistant/viewState'
import Feed, { FeedBanner } from '../components/shell/Feed'
import PageFrame from '../components/shell/PageFrame'
import Segmented from '../components/shell/Segmented'
import BracketsEditor from '../components/taxes/BracketsEditor'
import CompositionPanel from '../components/taxes/CompositionPanel'
import FilingStatusMenu from '../components/taxes/FilingStatusMenu'
import FilingStatusPanel from '../components/taxes/FilingStatusPanel'
import { cheaperStatus } from '../components/taxes/filingComparison'
import InputsForm from '../components/taxes/InputsForm'
import { figureText } from '../components/taxes/inputUnits'
import MarginalPanel from '../components/taxes/MarginalPanel'
import SummaryPanel from '../components/taxes/SummaryPanel'
import { clearTaxDraft, clearYearDrafts, inputsDraftKey } from '../components/taxes/taxDrafts'
import type { TaxNavigate } from '../components/taxes/taxSections'
import { defaultTaxYear, latestTaxYear } from '../components/taxes/taxYears'
import TaxYearMenu from '../components/taxes/TaxYearMenu'
import WhatIfPanel from '../components/taxes/WhatIfPanel'
// TYPE-only, and deliberately its own statement: the page test mocks this module's RUNTIME
// with a default-only factory, so a value import of anything else would crash there. An
// `import type` is erased before the mock ever sees it.
import type { OverrideDefinition } from '../components/taxes/WhatIfPanel'
import WithholdingPanel from '../components/taxes/WithholdingPanel'
import { useToast } from '../components/ToastProvider'
import { useConfirm } from '../components/feedback/confirm'
import { flashElement } from '../components/feedback/reveal'
import { useLatest } from '../components/reorder/useLatest'
import { useArrivalParam } from '../components/useArrivalParam'
import { currentYear } from '../utils/months'
import { useProductToday } from '../utils/productToday'
import type {
  ChangedInput,
  FilingComparison,
  FilingStatus,
  TaxBracketsOut,
  TaxInputsOut,
  TaxSummaryOut,
  TaxYearOut,
} from '../types/api'
import '../components/panels.css'
import '../theme/refined.css'
import './TaxesPage.css'

// The router's own century guard (app/api/taxes.py YEAR_MIN/YEAR_MAX) — refuse a typo
// here rather than spending a request on a 422.
const YEAR_MIN = 1900
const YEAR_MAX = 2100

// The three payloads of ONE year, replaced together: a half-updated page would show one
// year's brackets under another year's totals.
interface YearDetail {
  inputs: TaxInputsOut
  brackets: TaxBracketsOut
  summary: TaxSummaryOut
}

/**
 * The identity that must REMOUNT the two editors, taken from the PAYLOADS rather than from
 * the page's idea of the year's status.
 *
 * Their state is keyed by cell id — (key, person) in the inputs form, (jurisdiction, status)
 * in the brackets editor — and seeds from a useState INITIALIZER, so a namespace change that
 * does not remount them leaves every new box reading blank. The page's own `filingStatus`
 * cannot be that key: a status flip replaces the year ROW (and the selector) one render
 * BEFORE the new payloads land, so keying on it would remount the editors against the OLD
 * payloads and then leave them mounted when the real ones arrive. The payload's own status
 * and column list move exactly when its cell ids do.
 */
function inputsKey(inputs: TaxInputsOut): string {
  const columns = inputs.people.map((person) => person.id).join('.')
  return `inputs-${inputs.year}-${inputs.filing_status}-${columns}`
}

function bracketsKey(brackets: TaxBracketsOut): string {
  return `brackets-${brackets.year}-${brackets.filing_status}`
}

// D1: the override select's option list — every definition ONCE, payload order, label from
// the definition table. Per-person keys repeat once per column in the payload; overrides
// address the HOUSEHOLD key map, so the dedupe is the semantics, not a display nicety.
/** The keys the definition table stores once per PERSON (`is_per_person`), mapped to the
 *  label the form shows for them. The what-if overrides the SUMMED household figure, so on a
 *  multi-column year these are the keys Apply cannot write. */
function perPersonLabels(inputs: TaxInputsOut): Map<string, string> {
  const labels = new Map<string, string>()
  for (const section of inputs.sections)
    for (const item of section.items)
      if (item.is_per_person && !labels.has(item.key)) labels.set(item.key, item.label)
  return labels
}

function overrideDefinitions(inputs: TaxInputsOut): OverrideDefinition[] {
  const seen = new Set<string>()
  const definitions: OverrideDefinition[] = []
  for (const section of inputs.sections)
    for (const item of section.items) {
      // A computed total is not an overridable key (2026-09-11 spec §1.4): the engine
      // rebuilds it from its components whatever it is handed, and the scenario endpoint
      // 422s one by name. Offering it here would be a menu entry whose only outcome is a
      // server sentence — the components are what a what-if moves.
      if (item.is_derived || seen.has(item.key)) continue
      seen.add(item.key)
      definitions.push({ key: item.key, label: item.label })
    }
  return definitions
}

// One snapshot per (year, filing status): the brackets GET names a status, so the same
// year under a different status is a DIFFERENT payload.
function detailKey(year: number, filingStatus: FilingStatus): string {
  return `taxes:detail:${year}:${filingStatus}`
}

// The year's filing-status comparison, per (year, status) like the detail: the answer is stamped
// with the status it was asked under, and so is its snapshot.
function comparisonKey(year: number, filingStatus: FilingStatus): string {
  return `taxes:comparison:${year}:${filingStatus}`
}

// Five views (2026-12-07 filing-status spec §12): Filing status sits beside the Summary it
// qualifies, and What-if moves to the end. The legacy resolver below still lands the what-if
// params on What-if, and guideContent.test.ts reads this literal for the guide's `views`.
const PAGE_SECTIONS = [{"id":"summary","label":"Summary"},{"id":"filing","label":"Filing status"},{"id":"inputs","label":"Inputs"},{"id":"tables","label":"Tax tables"},{"id":"whatif","label":"What-if"}] as const

// The standing MFS caveat (2026-12-07 filing-status spec §13), naming whose separate return the
// Summary shows: the inputs payload lists the primary first, and "the primary’s" stands in
// without a roster or before the year's payloads land.
function mfsCaveat(primary: string | null): string {
  const whose = primary === null ? 'the primary’s' : `${primary}’s`
  return (
    'California is a community-property state; a true separate return splits community income 50/50 ' +
    `(Form 8958), which this calculator does not model. Summary shows ${whose} separate return; ` +
    'Filing status compares both returns.'
  )
}

function subscribeTaxFlag(change: () => void): () => void {
  return onSnapshotChange((key) => { if (key === TAX_FLAG_SNAPSHOT) change() })
}
const readTaxFlag = (): TaxFlag | null => getSnapshot<TaxFlag>(TAX_FLAG_SNAPSHOT) ?? null

export default function TaxesPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const views = useLocalSections(PAGE_SECTIONS, 'summary', { resolveLegacy: ({ searchParams, hash }) => searchParams.has('whatif') || searchParams.has('whatif-lot') || searchParams.has('sale_ticker') || searchParams.has('espp_lot') ? 'whatif' : hash.includes('bracket') ? 'tables' : hash.includes('input') ? 'inputs' : null })
  // The Inputs tab's "N differ" (2026-12-16 secondary tabs §5): the count the shell's sidebar
  // mark already reads and caches, never a request of this page's — read straight from the cache,
  // so a failed read (which leaves no count there) clears the tab as it clears the mark.
  const taxFlag = useSyncExternalStore(subscribeTaxFlag, readTaxFlag)
  // The selected tax year lives in the URL (2026-09-03 sandbox lane T). Every card on this
  // page answers for ONE year — the what-if card most of all, whose entries mean nothing
  // against the wrong one — so a shared address has to name it, and the assistant's
  // "Open in what-if" link emits /taxes?whatif=…&year=YYYY.
  //
  // NOT the same key as CompositionPanel's drill, which is ?comp=: that card's resting
  // state is "no drill at all", which a selected year cannot express.
  const [searchParams, setSearchParams] = useSearchParams()
  const yearParam = Number(searchParams.get('year'))
  // A garbled or hand-edited ?year= is nobody's year: null falls back to the default year, the
  // way a bare /taxes does, rather than banner-ing about a URL nobody typed. Number(null) and
  // Number('') are both 0, which the > 0 fence sends the same way as NaN.
  const urlYear = Number.isInteger(yearParam) && yearParam > 0 ? yearParam : null
  // The year the page was ARRIVED at, pinned: `loadYears` runs from a mount effect and must
  // open the year the link named, not whatever the param has since become.
  const [arrivalYear] = useState(urlYear)
  // Whether the page still stands where it arrived — cleared by the first year the user picks
  // (enterYear), so the missing-year notice below speaks only about the arrival.
  const [arrivalNoted, setArrivalNoted] = useState(true)

  // The seeded selection replicates loadYears' pick (the URL's year, else the default year:
  // the newest one with inputs, see defaultTaxYear), and the seeded detail reads that year's
  // key using ITS OWN filing status from the cached row.
  const cachedYears = getSnapshot<TaxYearOut[]>('taxes:years')
  // The NEWEST year, inputs or not: it seeds the new-year box below (newest + 1), which must
  // not offer to create a year that already exists.
  const cachedLatest = cachedYears !== undefined ? latestTaxYear(cachedYears) : undefined
  // Only a year the cached list actually carries can be seeded — the row is where the
  // filing status the detail snapshot is keyed by comes from.
  const cachedPick =
    cachedYears === undefined
      ? undefined
      : (cachedYears.find((y) => y.year === arrivalYear) ?? defaultTaxYear(cachedYears))
  const [years, setYears] = useState<TaxYearOut[]>(cachedYears ?? [])
  // An OBJECT, not a bare number: a fresh identity re-runs the load effect, so selecting
  // the year that is already selected (right after cloning into it) still refetches.
  const [selection, setSelection] = useState<{ year: number } | null>(
    cachedPick ? { year: cachedPick.year } : null,
  )
  const [detail, setDetail] = useState<YearDetail | null>(() =>
    cachedPick
      ? (getSnapshot<YearDetail>(detailKey(cachedPick.year, cachedPick.filing_status)) ?? null)
      : null,
  )
  const [loading, setLoading] = useState(cachedYears === undefined) // the year list
  // A FIRST list load that failed must not also claim the database is empty: the empty
  // state belongs to a load that actually came back (PortfolioPage's null-holdings rule).
  const [loadedOnce, setLoadedOnce] = useState(cachedYears !== undefined)
  const [busy, setBusy] = useState(true) // the selected year's three payloads
  // Two buckets, because they mean two different things on screen: `error` is about the
  // year LIST (the page's own lifecycle — a first-load failure IS the page, a later one
  // rides the frame's "showing earlier data" line), while `yearError` is about the selected
  // year and the actions taken on it — a detail load, a filing-status PATCH, a totals
  // refresh, a delete. Those are not staleness; they are refusals, and they keep the
  // assertive banner beside the year they belong to.
  const [error, setError] = useState<string | null>(null)
  const [yearError, setYearError] = useState<string | null>(null)
  const [newYear, setNewYear] = useState(() =>
    cachedYears !== undefined
      ? String(cachedLatest ? cachedLatest.year + 1 : currentYear())
      : '',
  )
  const [creating, setCreating] = useState(false)
  // The status PATCH is single-flight of its own: it is not a "load", so it must not ride the
  // detail `busy` flag, and a second press mid-flight would race two reloads of one year.
  const [statusSaving, setStatusSaving] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  // What the two editors report about their own unsaved work — a reload destroys it, so
  // every path that reloads asks first.
  const [inputsDirty, setInputsDirty] = useState(false)
  const inputsDirtyRef = useLatest(inputsDirty)
  const [bracketsDirty, setBracketsDirty] = useState(false)
  // A save (or a filing-status flip) moves the engine's answer for one year, which moves
  // that year's column in the panel's ALL-years trend too. The panel owns that feed, so
  // the page just counts the changes and lets the panel refetch on the new value —
  // cheaper than hoisting a second load chain into this component's eleven setters.
  const [trendRefresh, setTrendRefresh] = useState(0)
  // D4: bumped when an inputs write lands from OUTSIDE the form (the withholding card's
  // Apply). The form deliberately ignores prop replacement to protect typed work, so an
  // external echo must REMOUNT it — this rides its key. The chip confirmed any discard
  // before PUTting, so the remount never eats work silently.
  const [inputsEpoch, setInputsEpoch] = useState(0)
  const [applyBusy, setApplyBusy] = useState(false)
  const [applyError, setApplyError] = useState<string | null>(null)
  const applyFlight = useRef(false)
  // The Will I owe? card reads the year's inputs, tables and status on the server, and stays
  // mounted while the other views are open: every write that moves them bumps this, and the
  // card reloads its feed (2026-09-23 spec §W4 — the strip must show a fix made in Inputs). Bumped
  // in the same batch as the card's own post-Apply reload, so an Apply spends one request.
  const [withholdingRefresh, setWithholdingRefresh] = useState(0)
  // The year's filing-status comparison (2026-12-07 filing-status spec §12): the Filing status
  // view's feed, and the Summary note's. Stamped with the status it was ASKED under, so an answer
  // that outlived a status flip is never shown as the new status' (see `filing` below). Seeded like
  // the detail, from the snapshot of the year and status the page opens on. Marked `stale` when a
  // load meant to replace it fails, until a fresh answer lands: a save may have moved its amount.
  const [comparison, setComparison] = useState<{
    status: FilingStatus
    data: FilingComparison
    stale?: boolean
  } | null>(() => {
    if (!cachedPick) return null
    const data = getSnapshot<FilingComparison>(comparisonKey(cachedPick.year, cachedPick.filing_status))
    return data === undefined ? null : { status: cachedPick.filing_status, data }
  })
  // Its own failure, stamped the same way. It is the comparison's banner, never the year's.
  const [comparisonError, setComparisonError] = useState<{
    year: number
    status: FilingStatus
    message: string
  } | null>(null)
  // A refetch is in flight — after a save, or from the comparison banner's Retry: the panel dims
  // over the answer it replaces, and so does the Summary's note, unless that answer is `stale`.
  const [comparisonRefreshing, setComparisonRefreshing] = useState(false)
  // Only the newest comparison request may land — two saves in a row are two requests.
  const comparisonSeqRef = useRef(0)
  // Year chips can be clicked faster than three requests come back — a slow earlier year
  // must never overwrite a later one (PortfolioPage's guard).
  const seqRef = useRef(0)
  // The totals refetch runs its own race: two saves in a row are two summaries in flight,
  // and only the newest may land (or raise a banner). loadYear bumps it too, so a refresh
  // started under the previous year cannot report anything at all.
  const summarySeqRef = useRef(0)
  // The year the page belongs to RIGHT NOW, readable from a callback that a since-unmounted
  // editor is still holding (its closure remembers the year it was rendered for).
  const currentYearRef = useRef<number | null>(null)
  useEffect(() => () => { currentYearRef.current = null }, [])
  // The `?status=` ask (arriveOnStatus, below): the tab the last honoured ask opens, and how many
  // asks have been honoured — the count rides the editor's key, so asking again remounts it.
  // Declared here, above enterYear, because enterYear drops the ask and runs during render.
  const [ask, setAsk] = useState<FilingStatus | null>(null)
  const [askSeq, setAskSeq] = useState(0)
  // An ask refused over unsaved tables: the tab it asked for, so the Tax tables view can say why
  // the editor stayed where it was (the line above the editor). It lives and dies like an ask —
  // a year switch, a failed load and the tables moving drop it — and it also goes once the
  // tables are clean (saved or discarded: it has said its piece, and must not come back with the
  // next keystroke), once its tab is on screen, and when a later ask is answered.
  const [refusedAsk, setRefusedAsk] = useState<FilingStatus | null>(null)

  // Everything entering a year does EXCEPT the URL write. Two callers: `loadYear` below
  // (which writes ?year= too) and the in-page navigate above, which arrives with the URL
  // already moved and must not write it back. Setters and a pure snapshot read only — no ref
  // writes, because the render-adjust path calls it during render.
  const enterYear = (year: number) => {
    setBusy(true)
    setError(null)
    // The user moved the page to a year themselves: the arrival notice has said its piece.
    setArrivalNoted(false)
    setYearError(null)
    // The comparison's banner is about the year being left.
    setComparisonError(null)
    // A create error is about the form above, and the form's own state moved on the moment
    // the user navigated — leaving the sentence there would answer a question nobody asked.
    setCreateError(null)
    setApplyError(null)
    // An ask belongs to the tables it was made over (2026-12-07 spec §12.1), so every door into a
    // year drops it — a cold arrival's too, when the year moves before its payload lands. The ask
    // alone: the count stays, so the editor is not remounted over the year being left, and the
    // next payload's own key opens it on that year's own tab.
    setAsk(null)
    setRefusedAsk(null)
    // Already-seen year: paint its detail instantly and revalidate underneath.
    const status = years.find((y) => y.year === year)?.filing_status ?? 'single'
    const peeked = getSnapshot<YearDetail>(detailKey(year, status))
    if (peeked !== undefined) setDetail(peeked)
    setSelection({ year })
  }

  // Guarded adjust-during-render, never a setState in an effect body (react-hooks 7): the
  // URL moved to a year this page is not showing — an in-page navigate from the assistant's
  // what-if link, or the palette, while /taxes is already mounted — so the page follows in
  // the SAME commit rather than painting the old year first. Only a CHANGE in the param
  // does this: the doors below write it themselves, and re-running every render would fight
  // the chips. A year the list does not carry is left alone, exactly as on arrival.
  //
  // Deliberately no discard confirm: `window.confirm` is a side effect, and render is not
  // where one may be asked. A navigate is not a chip click — the address bar has already
  // moved on, and refusing it would leave the URL lying about what is on screen.
  const [seenYearParam, setSeenYearParam] = useState(urlYear)
  if (urlYear !== seenYearParam) {
    setSeenYearParam(urlYear)
    if (urlYear !== null && urlYear !== selection?.year && years.some((y) => y.year === urlYear)) {
      // The SAME bookkeeping the chips get — this is a year switch, and half of one would
      // leave a create sentence and a stale snapshot behind it. `enterYear` is loadYear
      // minus the URL write, which this path must not do: the address bar already moved.
      enterYear(urlYear)
    }
  }

  const selectedYear = selection?.year ?? null
  // A link can name a year this book has no tax year for — the comp follow-ups' "Review 2031
  // tax inputs" before anyone made 2031. loadYears opens the default year instead and leaves the URL
  // alone; this says so, rather than showing another year in silence, until a door of the
  // user's own moves the page (enterYear) — or the year is made and the list carries it.
  const missingArrival =
    arrivalNoted && arrivalYear !== null && selectedYear !== null && years.length > 0 && !years.some((y) => y.year === arrivalYear)
      ? arrivalYear
      : null
  // "Yet" only for a year after the book's newest: a past year missing is not waiting on anyone.
  const arrivalAhead = missingArrival !== null && missingArrival > (latestTaxYear(years)?.year ?? missingArrival)
  // The selected year's ROW, so the selector reads the same list the chips do — one source
  // for "how is this year filed". A year the list has not caught up with (the optimistic
  // chip a create just pushed) reads as 'single', which is the column's own default.
  const filingStatus: FilingStatus =
    years.find((y) => y.year === selectedYear)?.filing_status ?? 'single'
  // A refresh asks under the status as it stands when it is asked, not the one its handler was
  // rendered with: a save's echo can land after a status flip.
  const filingStatusRef = useLatest(filingStatus)
  // A year and status this tab has compared before paints its answer at once and revalidates
  // underneath, like the year's detail (2026-08-27 spec §1): peeked whenever the pair moves — a
  // chip, the in-page navigate, a status change or its Undo alike — and stamped with the status
  // it is keyed by, so the rule below is unchanged. A write to /taxes drops every taxes snapshot,
  // so a status change, which is one, usually finds none. Adjusted during render (react-hooks 7).
  const comparisonScope = selectedYear === null ? null : comparisonKey(selectedYear, filingStatus)
  const [seenComparisonScope, setSeenComparisonScope] = useState(comparisonScope)
  if (comparisonScope !== seenComparisonScope) {
    setSeenComparisonScope(comparisonScope)
    const peeked = comparisonScope === null ? undefined : getSnapshot<FilingComparison>(comparisonScope)
    if (peeked !== undefined) setComparison({ status: filingStatus, data: peeked })
  }
  // The comparison on screen: only an answer asked under the year's CURRENT status, for the
  // selected year, while that year's own payloads are up. A year switch or a status flip shows
  // the ghost until the new answer lands — or its snapshot, above — never the previous one.
  const filing =
    comparison !== null &&
    comparison.status === filingStatus &&
    comparison.data.year === selectedYear &&
    detail !== null &&
    detail.summary.year === selectedYear
      ? comparison.data
      : null
  // The answer on screen failed its last refresh. The Summary's note stays away until a fresh one
  // lands — through a Retry's flight too, which clears the banner but not the doubt.
  const filingStale = filing !== null && comparison?.stale === true
  const filingError =
    comparisonError !== null && comparisonError.year === selectedYear && comparisonError.status === filingStatus
      ? comparisonError.message
      : null
  // The ghost while nothing is up and nothing failed; the dim over an answer being refreshed —
  // and over a stale answer up without its banner, which always has a load out: every path that
  // clears the banner starts one (a year door, the Retry), and an answer landing clears the mark.
  const filingBusy =
    filing === null ? filingError === null : comparisonRefreshing || (filingStale && filingError === null)
  // Only while the editors are mounted: a failed load unmounts them, and their last
  // reported flag must not outlive them into a spurious confirm.
  const dirty = detail !== null && (inputsDirty || bracketsDirty)
  // The tab the editor shows, as it reports it (`onTabShown`): null while a pressed or linked tab
  // is loading — the tab it leaves is not the one about to show — and while no editor is mounted.
  // A ref: only the ask reads it, and nothing on screen follows it.
  const shownTabRef = useRef<FilingStatus | null>(null)
  const onTabShown = useCallback((status: FilingStatus | null) => {
    shownTabRef.current = status
    // A refused ask's tab, opened some other way (pressed after a discard): nothing left to open.
    if (status !== null) setRefusedAsk((current) => (current === status ? null : current))
  }, [])
  // `?status=` (2026-12-07 filing-status spec §12.1, §13): the Filing status view's doors, the
  // Summary's deduction door and the Inputs view's pointer open Tax tables on one status' tab.
  // The param is consumed on arrival (replace: Back and reload never replay it; an unknown value
  // is stripped) and honoured only on the Tax tables view, for a tab the editor is not already
  // showing, over an editor with nothing unsaved — refused over unsaved work, it leaves a line
  // above the editor saying why (`refusedAsk`). Honouring it REMOUNTS the editor onto the asked
  // tab — `initialStatus` is read once, at mount — and a remount drops what the editor holds:
  // typed deductions & credits, a clone's review notes. Each honoured ask bumps `askSeq`, which
  // rides the editor's key, so asking again for a tab the editor has left still remounts.
  const arriveOnStatus = useCallback(
    (status: FilingStatus) => {
      if (views.section !== 'tables') return
      // Each ask the Tax tables view hears replaces the last refusal's line: refused over
      // unsaved work, it names the tab it asked for; answered, it clears.
      setRefusedAsk(bracketsDirty && status !== shownTabRef.current ? status : null)
      // Already on screen: there is nothing to open, and a remount would only lose things.
      if (status === shownTabRef.current) return
      if (bracketsDirty) return
      setAsk(status)
      setAskSeq((n) => n + 1)
    },
    [views.section, bracketsDirty],
  )
  useArrivalParam('status', FILING_STATUSES, arriveOnStatus)
  // An ask belongs to the tables it was made over. Every door into a year drops it (enterYear),
  // and so does a load that fails; this catches the tables moving under no door at all — a status
  // change's Undo, through the list reload. The first payload a cold arrival waits for keeps it:
  // that is the payload it was made for. Adjusted during render, never in an effect (react-hooks 7).
  const tablesKey = detail === null ? null : bracketsKey(detail.brackets)
  const [askTables, setAskTables] = useState(tablesKey)
  if (tablesKey !== askTables) {
    setAskTables(tablesKey)
    if (askTables !== null && ask !== null) setAsk(null)
    if (askTables !== null && refusedAsk !== null) setRefusedAsk(null)
  }
  // A refusal's line asks for a save or a discard: once the tables are clean it has been
  // answered, and goes for good. Adjusted during render, like the guard above.
  if (refusedAsk !== null && !bracketsDirty) setRefusedAsk(null)
  // The Will I owe? card answers for the SERVER's year only (its endpoint refuses any other —
  // 2026-09-23 spec §W11), so the card's mount and the status dialog's "withholding joins /
  // leaves the card" line read one value, and on New Year's Eve evening in Pacific time it is the
  // product clock's new year, not the browser's old one. Subscribed: a tab left open across
  // midnight re-renders on the first response that names the new day.
  useProductToday()
  const cardYear = currentYear()
  // The count answers for the current year only, so the badge speaks only while that year is open.
  const differ = selectedYear === cardYear && taxFlag !== null && taxFlag.year === cardYear ? taxFlag.count : 0
  const tabBadges = differ > 0 ? {
    inputs: {
      text: `${differ} ${differ === 1 ? 'differs' : 'differ'}`,
      tone: 'warn' as const,
      description: `${differ} ${differ === 1 ? 'input differs' : 'inputs differ'} from your records`,
    },
  } : undefined
  const toast = useToast()
  const confirm = useConfirm()
  const pageRef = useRef<HTMLDivElement>(null)
  const actionAnchor = (anchor?: HTMLElement | null): HTMLElement => {
    if (anchor !== undefined && anchor !== null) return anchor
    const focused = document.activeElement
    if (focused instanceof HTMLElement && focused !== document.body) return focused
    return pageRef.current?.querySelector<HTMLElement>('.tax-scope-bar button[aria-pressed="true"]') ?? pageRef.current ?? document.body
  }
  // A toast's Undo runs long after the render that offered it; the unsaved-work question it
  // asks has to be about the editors as they are THEN.
  const dirtyRef = useRef(dirty)
  useEffect(() => {
    dirtyRef.current = dirty
  }, [dirty])

  // A reload or a closed tab would take typed work with it (2026-09-23 spec §W9): while either
  // editor holds some, the browser asks its own "Leave site?" first. The drafts are the net
  // under a navigation it cannot ask about (an in-app route change, a login redirect); this is
  // the question where one can be asked. Registered only while dirty, so a clean page never
  // makes the browser hesitate.
  useEffect(() => {
    if (!dirty) return
    const hold = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      // The legacy half: engines that predate preventDefault() on this event ask only when
      // returnValue is set (code-quality suggestion).
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', hold)
    return () => window.removeEventListener('beforeunload', hold)
  }, [dirty])

  // The assistant answers against the year on screen (2026-09-01 spec §6).
  useAssistantView({ year: selectedYear, filingStatus })

  // The year list alone: no selection change, no busy flip, nothing that blinks. It is the
  // reconciler behind an optimistic create and behind the chip counts a save moves, and
  // each caller decides for itself what a rejection means.
  const reconcileYears = () => fetchTaxYears().then((list) => setYears(list))

  // Counts on the chips are decoration. A save that SUCCEEDED must not end at an error
  // banner because the refresh of its side effects did not, so this one swallows.
  const refreshYearCounts = () => {
    reconcileYears().catch(() => undefined)
  }

  // Promise callbacks only: no setState in an effect's synchronous body (react-hooks 7).
  // The mount fetch is covered by the initial loading/busy values; the retry button flips
  // them itself. Re-created per render but reading no reactive value beyond the setters,
  // so exhaustive-deps has nothing to report (PortfolioPage's `load`) — which is why the
  // year to open is a PARAMETER rather than a closed-over one.
  const loadYears = (prefer: number | null) => {
    fetchTaxYears()
      .then((list) => {
        const previous = getSnapshot<TaxYearOut[]>('taxes:years')
        setSnapshot('taxes:years', list)
        setLoadedOnce(true)
        setError(null)
        // Identical list: everything on screen already came from the same seed (spec §1).
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(list)) {
          if (!latestTaxYear(list)) setBusy(false) // seeded-empty case: nothing to load
          return
        }
        setYears(list)
        const latest = latestTaxYear(list)
        setNewYear(String(latest ? latest.year + 1 : currentYear()))
        // The preferred year wins when the list carries it; anything else — absent, garbled,
        // a year that is gone — falls back to the default year (the newest with inputs, so a
        // year that only has next year's tables typed in does not open as a page of zeros) and
        // is LEFT in the URL rather than corrected here. This page writes the param from its own doors only: a write from
        // a load continuation could land in the same tick as the what-if card's own URL
        // write, and whichever setSearchParams ran last would silently drop the other
        // (useSandbox's "one URL writer per tick").
        const picked = list.find((y) => y.year === prefer) ?? defaultTaxYear(list)
        if (picked) {
          setSelection({ year: picked.year })
        } else {
          // Fresh database: there is nothing to load, so release the detail flag here —
          // the new-year form IS the page.
          setBusy(false)
        }
      })
      .catch((err: unknown) => {
        setError(describeError(err, 'the tax years'))
        setBusy(false)
      })
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    // `arrivalYear` is pinned at mount, so this still runs exactly once.
    loadYears(arrivalYear)
  }, [arrivalYear])

  // The year's comparison, asked under `status` and stamped with it. Setters and a ref only,
  // like loadYears, so the load effect below can call it without listing it. A failure is the
  // comparison's own banner: the year's payloads and editors are not touched.
  const loadComparison = (year: number, status: FilingStatus) => {
    const seq = ++comparisonSeqRef.current
    fetchFilingComparison(year)
      .then((data) => {
        if (seq !== comparisonSeqRef.current) return
        setSnapshot(comparisonKey(year, status), data)
        // Identical to the answer on screen (a revalidated snapshot): nothing re-renders — unless
        // it was marked stale, which only a fresh answer clears.
        setComparison((current) =>
          current !== null &&
          current.status === status &&
          current.stale !== true &&
          JSON.stringify(current.data) === JSON.stringify(data)
            ? current
            : { status, data },
        )
        setComparisonError(null)
      })
      .catch((err: unknown) => {
        if (seq !== comparisonSeqRef.current) return
        // The answer this load was meant to replace stays up, marked: its amount is unconfirmed.
        setComparison((current) =>
          current !== null && current.status === status && current.data.year === year && current.stale !== true
            ? { ...current, stale: true }
            : current,
        )
        setComparisonError({ year, status, message: describeError(err, `the ${year} filing-status comparison`) })
      })
      .finally(() => {
        if (seq === comparisonSeqRef.current) setComparisonRefreshing(false)
      })
  }

  // The chain lives inline rather than in a useCallback: this component owns eleven
  // setters, and manual memoization React Compiler cannot preserve drops the whole
  // component out of compilation (MonthlyUpdatePage's note).
  // `filingStatus` is a second reload key, not just a read: the brackets GET names a status
  // (its server-side default is 'single', NOT the year's own), so the tables on screen would
  // otherwise be single's under a married year. Both it and `selection` move in ONE batched
  // render on a status flip, so the pair re-runs this effect exactly once.
  useEffect(() => {
    if (selection === null) return
    const year = selection.year
    currentYearRef.current = year
    // Any totals refresh still in flight belongs to the year being LEFT. Here rather than in
    // the handlers, so every door into a year gets it — including the render adjust above,
    // where a ref write would be illegal — and so a filing-status flip drops one too.
    summarySeqRef.current += 1
    // The comparison follows every door into a year, and a status flip (2026-12-07 spec §12).
    loadComparison(year, filingStatus)
    const seq = ++seqRef.current
    Promise.all([
      fetchTaxInputs(year),
      fetchTaxBrackets(year, filingStatus),
      fetchTaxSummary(year),
    ])
      .then(([inputs, brackets, summary]) => {
        if (seq !== seqRef.current) return
        const payload: YearDetail = { inputs, brackets, summary }
        setSnapshot(detailKey(year, filingStatus), payload)
        // Identical to what is on screen: nothing re-renders (spec §1). The rule: a skip must match
        // the screen, never a snapshot, which a mutation may or may not have dropped. The case that
        // reaches it: another session flips the year's status back to one this tab has seen, and
        // this tab's list revalidation reloads the year under it. That status' old snapshot still
        // matches the payload while the screen holds the other status' totals and tables. This
        // tab's own change and its Undo cannot set that up — the PATCH drops every taxes snapshot,
        // and the Undo's POST /activity the whole cache, before their callers go on — so the page
        // tests that pin it model a cache that was never invalidated (their client is mocked).
        setDetail((current) =>
          current !== null && JSON.stringify(current) === JSON.stringify(payload) ? current : payload,
        )
        // No setError(null) here: every path that selects a year already cleared the
        // banner, and clearing it again would wipe a message raised meanwhile by the
        // list reconcile that runs ALONGSIDE this load (the create flow's).
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        // Drop the previous year's data: left on screen it would read as this year's.
        setDetail(null)
        // …and an ask still waiting for this payload (a cold arrival's): the load never brought
        // the tables it was made for. Most doors to a later payload drop it in enterYear, but one
        // does not: a revalidated year list that differs from its cached copy re-selects the year
        // in loadYears, and with no tables ever up the tables-key adjust has nothing to drop it on.
        setAsk(null)
        // A refused ask's line needs a mounted editor holding unsaved tables, and the tables-key
        // adjust drops it when those tables go: this one is a defensive backstop only.
        setRefusedAsk(null)
        setYearError(describeError(err, `tax year ${year}`))
      })
      .finally(() => {
        if (seq === seqRef.current) setBusy(false)
      })
  }, [selection, filingStatus])

  // The selected year is mirrored into the URL from this page's own doors only — a chip, a
  // create, a status flip, a retry, a delete — and never from an effect or an arrival. The
  // what-if card writes the SAME search string for its entries, and whichever
  // setSearchParams runs last in a tick wins outright (useSandbox's note), so keeping these
  // writes in handlers and promise continuations is what keeps the two from clobbering.
  //
  // `pendingRef` carries the uncommitted params until the URL catches up: react-router's
  // setter — functional form included — hands back the RENDER's params, so two writes in
  // one tick would each start from the same snapshot and the second would drop the first
  // (useScope's coalescer, same shape). `base` is the URL the write was computed from.
  const yearWriteRef = useRef<{ base: string; next: URLSearchParams } | null>(null)
  useEffect(() => {
    // Landed (the URL is what we wrote) or superseded (it moved elsewhere): either way the
    // ref is no longer ahead of the URL. Only "still at the base" means in flight.
    const pending = yearWriteRef.current
    if (pending && searchParams.toString() !== pending.base) yearWriteRef.current = null
  }, [searchParams])

  const writeYearParam = (year: number | null) => {
    const seed = yearWriteRef.current?.next ?? searchParams
    const next = new URLSearchParams(seed)
    if (year === null) next.delete('year')
    else next.set('year', String(year))
    // Nothing to write: no location.key churn, and no phantom pending entry whose base
    // equals the URL — that one would never clear (useScope's note).
    if (next.toString() === seed.toString()) return
    yearWriteRef.current =
      next.toString() === searchParams.toString() ? null : { base: searchParams.toString(), next }
    // Replace, never push (the drill-param convention): Back leaves the page rather than
    // walking every year the user looked at.
    setSearchParams(next, { replace: true })
  }

  // The "we are fetching" flip lives in the handlers that cause a fetch, never in the
  // effect above.
  const loadYear = (year: number) => {
    // The one door onto a year, so the one place the URL learns which year that is.
    writeYearParam(year)
    enterYear(year)
  }

  // The house confirm (TransactionsPanel's delete): a reload replaces both editors'
  // payloads, so unsaved work is gone the moment one starts. Accepted, it is gone on purpose —
  // so the year's drafts go too, rather than resurrecting on the next visit (§W9).
  const confirmDiscard = async (anchor?: HTMLElement | null) => {
    const year = currentYearRef.current
    const seq = seqRef.current
    if (!dirtyRef.current) return true
    if (!await confirm({
      anchor: actionAnchor(anchor),
      title: `Discard unsaved changes for ${year}?`,
      body: 'The stored inputs and tax tables will replace the edits in this view.',
      confirmLabel: 'Discard changes',
      tone: 'default',
    })) return false
    if (year !== currentYearRef.current || seq !== seqRef.current) return false
    if (year !== null) clearYearDrafts(year)
    return true
  }

  const selectYear = async (year: number) => {
    // Re-clicking the selected chip must not refetch (MonthlyUpdatePage's same-month
    // lesson: the identity would change and the whole page would blink).
    if (year === selection?.year) return
    const anchor = Array.from(pageRef.current?.querySelectorAll<HTMLButtonElement>('[aria-label="Tax year"] button') ?? [])
      .find(button => button.textContent === String(year))
    if (dirtyRef.current && !await confirmDiscard(anchor)) return
    loadYear(year)
  }

  // Where focus goes after an action whose own control has gone — a toast's Undo, the Change button
  // the comparison unmounts: the scope row's selected chip, a frame later, unless the user has
  // already moved focus somewhere of their own (it is still on the anchor, or fell to the body).
  const landOnYearChip = (anchor: HTMLElement) => {
    requestAnimationFrame(() => {
      if (document.activeElement !== anchor && document.activeElement !== document.body) return
      pageRef.current?.querySelector<HTMLElement>('.tax-scope-bar button[aria-pressed="true"]')?.focus({ preventScroll: true })
    })
  }

  // The status change's Undo (2026-09-23 spec §W8): the activity log restores the row, and
  // the list reload carries the restored status into `filingStatus` — which is a key of the
  // load effect, so the year reloads under it without touching the URL from a stale closure.
  // A reload replaces both editors, so typed work is asked about first, like every door — but
  // only when that year is the one on screen (nothing else reloads), and an accepted answer
  // forgets its drafts as `confirmDiscard` does (§W9). Single-flight with the dialog's confirm.
  const undoFilingStatus = async (year: number, restored: FilingStatus, batchId: string) => {
    const anchor = actionAnchor()
    if (currentYearRef.current === year && dirtyRef.current) {
      if (!await confirmDiscard()) return false
    }
    setStatusSaving(true)
    return undoBatch(batchId)
      .then(() => {
        toast.success(`Undone — ${year} is filed ${FILING_STATUS_LABELS[restored]} again.`)
        setTrendRefresh((n) => n + 1)
        setWithholdingRefresh((n) => n + 1)
        return reconcileYears().catch((err: unknown) => {
          setError(describeError(err, 'the tax years'))
        })
      })
      .catch((err: unknown) => {
        toast.error(err instanceof ApiError ? err.message : 'Undo failed')
      })
      .finally(() => {
        setStatusSaving(false)
        landOnYearChip(anchor)
      })
  }

  // The FIFTH reload door (chips, Retry, create, delete, status). Everything the engine
  // reads moves with the status — bracket tables and deductions & credits are stored per
  // status, and the summary is computed against the status-selected ones (the inputs' columns
  // follow the marriage at year-end, not the status, since the 2026-12-07 filing-status spec
  // §9) — so it goes through the SAME discard gate and the same loadYear(), whose fresh
  // `{year}` object (together with the row this replaces) is what re-runs the load effect for
  // the year already on screen. Reached through the Change… dialog's confirm (2026-09-23 spec
  // §W8) and the Filing status view's Change button (2026-12-07 spec §12.4), and change-logged:
  // the Undo rides the standard toast.
  const changeFilingStatus = async (next: FilingStatus, anchor: HTMLElement) => {
    if (selectedYear === null || next === filingStatus || statusSaving) return false
    if (dirtyRef.current && !await confirmDiscard(anchor)) return false
    const year = selectedYear
    const previous = filingStatus
    setStatusSaving(true)
    setError(null)
    setYearError(null)
    return patchTaxYear(year, { filing_status: next })
      .then(({ year: row, batchId }) => {
        // The echo is authoritative, and replacing the row HERE means the selector follows
        // even if no list reload ever happens.
        setYears((current) => current.map((y) => (y.year === row.year ? row : y)))
        if (currentYearRef.current === year) loadYear(year)
        // The flip moves the engine's answer for this year (possibly to a refusal), which
        // moves the year's column in the all-years trend — a status change is a save as far
        // as CompositionPanel's feed is concerned (2026-08-31 review round).
        setTrendRefresh((n) => n + 1)
        setWithholdingRefresh((n) => n + 1)
        // The change log's own words. No batch, no Undo (the wizard's contract).
        const done = `Changed ${year} filing status to ${FILING_STATUS_LABELS[row.filing_status]}`
        toast.success(
          done,
          batchId === null
            ? undefined
            : {
                action: {
                  label: 'Undo',
                  onAction: () => undoFilingStatus(year, previous, batchId),
                },
              },
        )
        return true
      })
      .catch((err: unknown) => {
        // A 422 (an unknown status) or a 404 (the year went away) lands here verbatim. The
        // selection is untouched, so the control still reads the row the server has.
        setYearError(
          err instanceof ApiError ? err.message : `Failed to set the filing status for ${year}`,
        )
        return false
      })
      .finally(() => setStatusSaving(false))
  }

  // The Filing status view's Change (2026-12-07 filing-status spec §12.4). Its button unmounts
  // with the answer it read — the ghost stands in while the comparison is asked again under the
  // new status — so a change that went through hands focus to the scope row's selected chip,
  // where the status Undo lands it too, unless the user has already moved it somewhere else.
  const changeFromComparison = async (next: FilingStatus, anchor: HTMLElement) => {
    const changed = await changeFilingStatus(next, anchor)
    if (changed) landOnYearChip(anchor)
    return changed
  }

  // Saving inputs or brackets moves the engine's answer, so the totals line is refetched.
  // Guarded twice: by SEQUENCE, so two saves in a row cannot let the slower one's totals
  // land last (or its failure raise a banner over the newer one's success), and by YEAR,
  // so an echo that outlives a year switch cannot be read as the new year's.
  const refreshSummary = (year: number) => {
    const seq = ++summarySeqRef.current
    fetchTaxSummary(year)
      .then((summary) => {
        if (seq !== summarySeqRef.current) return
        setDetail((current) =>
          current !== null && current.summary.year === summary.year
            ? { ...current, summary }
            : current,
        )
        // Only here: a refresh that the guards above dropped changed nothing on screen,
        // and refetching the trend for it would be a request with nothing to show.
        setTrendRefresh((n) => n + 1)
      })
      .catch((err: unknown) => {
        if (seq !== summarySeqRef.current) return
        setYearError(err instanceof ApiError ? err.message : 'Failed to refresh the totals')
      })
  }

  // A save moved the engine's answer for `year`: the comparison is asked again under the
  // year's status as it stands NOW, and the panel dims over the answer it replaces.
  const refreshComparison = (year: number) => {
    setComparisonRefreshing(true)
    loadComparison(year, filingStatusRef.current)
  }

  // The comparison banner's Retry: the year's payloads are fine, so only the comparison reloads.
  const retryComparison = () => {
    if (selectedYear === null) return
    setComparisonError(null)
    refreshComparison(selectedYear)
  }

  // A save that outlived a year switch echoes for a year nobody is looking at: the updaters
  // below drop it, and so must its side effects — refetching that year's totals would spend
  // a request whose only possible outcomes are "ignored" and "a banner about a dead year".
  const isStaleEcho = (year: number) => year !== currentYearRef.current

  const onInputsSaved = (echo: TaxInputsOut) => {
    setDetail((current) =>
      current !== null && current.inputs.year === echo.year ? { ...current, inputs: echo } : current,
    )
    if (isStaleEcho(echo.year)) return
    setWithholdingRefresh((n) => n + 1)
    refreshSummary(echo.year)
    // Every column prices the same stored inputs, so the comparison moves with them.
    refreshComparison(echo.year)
    // The chips carry input/bracket counts, and this save just moved one of them.
    refreshYearCounts()
  }

  // The withholding card wrote the year's inputs from outside the form: the same landing
  // chain a save takes, plus the remount the form's protect-typed-work rule makes necessary.
  const onVestApplied = (echo: TaxInputsOut, batchId?: string | null, message?: string) => {
    if (message !== undefined) toast.success(message, batchId ? {
      action: { label: 'Undo', onAction: () => undoAppliedInputs(echo.year, batchId) },
    } : undefined)
    if (isStaleEcho(echo.year)) return
    // Its confirm named the discard of any unsaved edits, and it was accepted: the draft goes
    // with them, or the remount would call the Apply's own write "the saved values changed
    // since you typed them" (§W9).
    clearTaxDraft(inputsDraftKey(echo.year))
    setInputsEpoch((n) => n + 1)
    onInputsSaved(echo) // adopts the echo, refreshes the totals and the chip counts
  }

  const undoAppliedInputs = async (year: number, batchId: string): Promise<boolean> => {
    const anchor = actionAnchor()
    if (currentYearRef.current === year && inputsDirtyRef.current) {
      const seq = seqRef.current
      if (!await confirm({ anchor: actionAnchor(), title: `Discard unsaved inputs for ${year}?`, body: 'Undo restores the saved inputs and replaces the edits in the Inputs view.', confirmLabel: 'Undo and discard edits', tone: 'default' })) return false
      if (currentYearRef.current !== year || seqRef.current !== seq) return false
    }
    let undone = false
    try {
      await undoBatch(batchId)
      undone = true
      const echo = await fetchTaxInputs(year)
      onVestApplied(echo)
      toast.success(`Restored the inputs for ${year}.`)
      return true
    } catch (err) {
      if (undone) throw new Error(`The inputs for ${year} were restored, but their refresh failed. Reload the year to see them.`)
      throw err
    } finally {
      // Both success and refusal consume this toast action. Its anchor must give focus
      // to a surviving control before the toast leaves; a declined confirmation returns
      // above and keeps the action available for another attempt.
      landOnYearChip(anchor)
    }
  }

  // The what-if's Apply (2026-09-03 planning-sandboxes spec §8.6, §10): OVERRIDES only —
  // sale and ESPP legs are hypothetical and have nowhere to be written. One house-register
  // confirmation lists before → after from the scenario's own `changed_inputs` (the server's
  // numbers, not the panel's), then the EXISTING inputs PUT and the same landing chain the
  // withholding card's Apply uses: adopt the echo, remount the form, refresh the totals and
  // the chip counts. Never a new write path, and the unsaved-edits warning rides the same
  // sentence rather than asking twice.
  const applyOverrides = async (overrides: Record<string, string | null>, changed: ChangedInput[], anchor?: HTMLElement) => {
    if (selectedYear === null || detail === null || applyFlight.current) return
    const year = selectedYear
    const inputs = detail.inputs
    const keys = Object.keys(overrides)
    // The engine reads ONE household figure per key, so the what-if applies an override to
    // the SUM (services/tax_whatif.apply_scenario) — but a per-person key is stored once per
    // person, and this PUT's `values` shorthand writes the PRIMARY's row alone. On a
    // two-column year `annual_salary: 210000` previews a 210k household while the write
    // would leave the partner's 150k standing: 360k stored under a 210k answer, silently.
    // Every preset key (salary, 401(k), HSA) is per-person, so this is the common case, not
    // the exotic one. There is no split this page could invent — a 210k household could be
    // any pair — so it refuses and names the form that CAN say which person.
    const perPerson = perPersonLabels(inputs)
    const split = keys.filter((key) => perPerson.has(key))
    if (inputs.people.length > 1 && split.length > 0) {
      const named = split.map((key) => perPerson.get(key) ?? key).join(', ')
      setApplyError(
        `${named} ${split.length === 1 ? 'is' : 'are'} stored per person, and ${year} is filed with ` +
        `${inputs.people.length} columns — the scenario ran against their total. Edit ` +
        `${split.length === 1 ? 'it' : 'them'} in Tax inputs — ${year}, which says which person.`,
      )
      return
    }
    // Only the keys being written: the endpoint reports every input its run moved, including
    // the engine's own derived rows, and listing those would promise writes nobody asked for.
    const lines = changed
      .filter((row) => keys.includes(row.key))
      // Each figure in its key's own unit (2026-09-23 spec §W10): "97.53% → 95%", "24 → 20".
      .map((row) => {
        const unit = row.unit ?? 'money'
        return `${row.label}: ${figureText(unit, row.before)} → ${figureText(unit, row.after)}`
      })
    const sentence = `This writes ${keys.length} input${keys.length === 1 ? '' : 's'} to ${year}'s stored return and reloads the Inputs view${
      inputsDirty ? ', discarding its unsaved edits' : ''
      }. Continue?`
    const seq = seqRef.current
    if (!await confirm({ anchor: actionAnchor(anchor), title: `Apply ${keys.length} override${keys.length === 1 ? '' : 's'} to ${year}?`, body: <span className="tax-apply-confirm">{[sentence, ...lines].join('\n')}</span>, confirmLabel: 'Apply overrides', tone: 'default' })) return
    if (isStaleEcho(year) || seq !== seqRef.current || applyFlight.current) return
    applyFlight.current = true
    setApplyBusy(true)
    setApplyError(null)
    try {
      const { data, batchId } = await putTaxInputsLogged(year, { values: overrides })
      onVestApplied(data, batchId, `Applied ${keys.length} override${keys.length === 1 ? '' : 's'} to ${year}`)
    } catch (err: unknown) {
      if (!isStaleEcho(year)) setApplyError(err instanceof ApiError ? err.message : `Failed to apply the overrides to ${year}`)
    } finally {
      applyFlight.current = false
      setApplyBusy(false)
    }
  }

  const onBracketsSaved = (echo: TaxBracketsOut) => {
    setDetail((current) =>
      current !== null &&
        current.brackets.year === echo.year &&
        // `detail.brackets` is the tables the ENGINE reads — the year's own status'. The editor
        // has status TABS, so a save (or a clone) can legitimately answer for another status:
        // adopting that here would put tables the engine never walks under the year's heading
        // AND change bracketsKey mid-edit, remounting the editor over its own work.
        current.brackets.filing_status === echo.filing_status
        ? { ...current, brackets: echo }
        : current,
    )
    if (isStaleEcho(echo.year)) return
    // Only the year's OWN status' tables are the ones the engine walks.
    if (echo.filing_status === filingStatus) setWithholdingRefresh((n) => n + 1)
    refreshSummary(echo.year)
    // …but the comparison walks every status' tables and deductions & credits: a table save on
    // any tab, a clone, a figures save and its Undo's re-read each move one of its columns.
    refreshComparison(echo.year)
    refreshYearCounts()
  }

  /**
   * Create the year in the box. Resolves TRUE when the year now exists (TaxYearMenu closes its
   * dialog on it), FALSE when nothing was created — a refused year, a declined discard, a 409.
   * Everything after the request resolves is bookkeeping around a year that EXISTS, so none of it
   * may ever be reported as a create failure.
   */
  const createYear = async (anchor: HTMLElement): Promise<boolean> => {
    const year = Number(newYear.trim())
    if (!Number.isInteger(year) || year < YEAR_MIN || year > YEAR_MAX) {
      setCreateError(`Enter a year between ${YEAR_MIN} and ${YEAR_MAX}`)
      return false
    }
    // Third of the reload doors (chips, Retry, create, delete, status): creating a year jumps
    // to it and remounts the editors, so it needs the same discard gate — and it must sit
    // before the request so a declined confirm can't orphan a created year.
    if (dirtyRef.current && !await confirmDiscard(anchor)) return false
    // Seed from the newest year that actually HAS brackets. With none — a fresh database,
    // or a year list imported inputs-first — an empty inputs PUT is what creates the
    // tax_years row (both PUTs auto-create it; that IS the "new year" affordance).
    const source = latestTaxYear(years.filter((y) => y.bracket_count > 0))
    setCreating(true)
    setCreateError(null)
    const request = source
      ? cloneBrackets(year, source.year)
      : putTaxInputs(year, { values: {} })
    return request
      .then(() => {
        // The year EXISTS from here on, so nothing past this point may be reported as a
        // create failure: a second Create against a year that now has brackets answers 409
        // forever.
        setNewYear(String(year + 1))
        // Show it immediately, with placeholder counts the reconcile below overwrites — a
        // failed list reload otherwise leaves the page sitting on the OLD year with no
        // trace of the one that was just made.
        setYears((current) =>
          current.some((y) => y.year === year)
            ? current
            : [
                ...current,
                // 'single' is the column's own default, so the placeholder cannot claim a
                // status the row does not have; the reconcile below replaces it either way.
                // `satisfies`, not a bare literal: inside the array the status would widen
                // to plain `string` and stop being a FilingStatus.
                {
                  year,
                  notes: null,
                  input_count: 0,
                  bracket_count: 0,
                  filing_status: 'single',
                } satisfies TaxYearOut,
              ].sort((a, b) => a.year - b.year),
        )
        loadYear(year)
        // The main banner owns this one, because the main banner is the thing with Retry.
        return reconcileYears()
          .catch((err: unknown) => {
            setError(describeError(err, 'the tax years'))
          })
          .then(() => true)
      })
      .catch((err: unknown) => {
        // 409 (the target already has brackets) and 404 (the source has none) both land
        // here verbatim — the year list is untouched, so nothing jumps.
        setCreateError(err instanceof ApiError ? err.message : 'Could not create the tax year')
        return false
      })
      .finally(() => setCreating(false))
  }

  // The FOURTH reload door (chips, Retry, create, delete). The question — "Delete tax year 2024?
  // All of its inputs, brackets and deductions & credits will be deleted." — is asked by the
  // delete door in the year menu's dialog (TaxYearMenu's anchored confirm, 2026-09-13 polish spec
  // §11; a dialog since 2026-12-09), so by the time this runs it has been answered. No
  // confirmDiscard() either: deleting the year throws away the SAVED inputs, brackets and
  // deductions & credits as well as the typed ones, so "discard unsaved changes?" is a weaker
  // question with nothing left to add. One question, never two.
  const deleteYear = () => {
    if (selectedYear === null) return
    const year = selectedYear
    // Everything still in flight belongs to a year that is going away: the detail seq (a
    // load that would repopulate the editors from a 404) and the totals seq (a refresh
    // whose only possible outcome is a banner about a year nobody can look at).
    const seq = ++seqRef.current
    summarySeqRef.current += 1
    // Nulled HERE, with the seq bumps, and not in the .then: the switch door (loadYear) does
    // its ref work synchronously at click time, and two tests pin that a save echoing after
    // a switch never banners. The delete door upholds the same invariant — a save echoing
    // back MID-delete must not spend a summary refresh or a list GET on the dying year.
    currentYearRef.current = null
    setBusy(true)
    setError(null)
    setYearError(null)
    // An editor save that is still in flight and COMMITS after this request recreates the
    // year server-side (both PUTs `_ensure_year`; a deletion is not a tombstone). Accepted
    // single-user TOCTOU class: the next list load shows the year again, and the user
    // deletes it again.
    deleteTaxYear(year)
      .then(() => {
        // Gone on the server whoever is looking at the page by now, so the chip goes
        // unguarded — the create path's optimistic list edit, inverted. Its drafts describe
        // a year that no longer exists (§W9).
        setYears((current) => current.filter((y) => y.year !== year))
        clearYearDrafts(year)
        if (seq !== seqRef.current) return
        // No year is selected any more — the ref that says which year the page belongs to
        // was nulled at click time, above — so the URL must stop naming one too.
        writeYearParam(null)
        setSelection(null)
        setDetail(null)
        setInputsDirty(false)
        setBracketsDirty(false)
        // The panel unmounts with the selection and refetches when a year is next selected,
        // so this is the counter staying honest rather than the thing that redraws it.
        setTrendRefresh((n) => n + 1)
        // The year EXISTS no more from here on, so nothing past this point may be reported
        // as a delete failure: the main banner owns it, because the main banner has Retry.
        return reconcileYears().catch((err: unknown) => {
          setError(describeError(err, 'the tax years'))
        })
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        // The delete failed, so the year is still the page's: put the ref back, or every
        // later save echo would read as stale. INSIDE the seq guard — outside it, a newer
        // load's year would be clobbered by this dead one.
        currentYearRef.current = year
        // A 404 (someone deleted it first) lands here verbatim. The selection is untouched,
        // so Retry still means "reload the year I am looking at".
        setYearError(err instanceof ApiError ? err.message : `Failed to delete tax year ${year}`)
      })
      .finally(() => {
        if (seq === seqRef.current) setBusy(false)
      })
  }

  const retry = async () => {
    if (dirtyRef.current && !await confirmDiscard()) return
    setError(null)
    setYearError(null)
    if (selectedYear === null) {
      setLoading(true)
      setBusy(true)
      // Still the year the link named: nothing has been selected for the user to have
      // moved off, so a retry means "try that one again".
      loadYears(arrivalYear)
      return
    }
    loadYear(selectedYear)
    // The banner may have come from the LIST (a create whose reload failed leaves an
    // un-reconciled placeholder chip), so retry that too rather than only the detail.
    reconcileYears().catch((err: unknown) => {
      setError(describeError(err, 'the tax years'))
    })
  }

  // The panels' doors into other views (2026-09-13 polish spec §14): "Open Tax tables" in the
  // summary's missing-tables call to action, "Open Inputs" / "Open Tax tables" on the withholding
  // card. The same setter the tab strip uses, so a door pushes ?section= exactly as a tab does.
  const goTo: TaxNavigate = (section, target) => {
    if (target === undefined || detail === null) { views.setSection(section); return }
    const people = detail.inputs.people
    const personId = target.person === 'partner' ? people[1]?.id : target.personId
    const items = detail.inputs.sections.flatMap(part => part.items)
    const item = items.find(input => input.key === target.key && (personId == null || input.person_id === personId))
    if (item === undefined) { views.setSection(section); return }
    const owner = people.length > 1 && item.is_per_person ? item.person_id : null
    const id = `tax-input-${target.key}${owner == null ? '' : `:${owner}`}`
    const next = new URLSearchParams(searchParams)
    next.set('section', section)
    navigate({ pathname: location.pathname, search: `?${next.toString()}`, hash: `#${encodeURIComponent(id)}` }, { preventScrollReset: true })
  }
  // The Filing status view's doors, and the Summary's missing-deduction door (2026-12-07 spec
  // §12.1, §13): Tax tables on one status' tab. A push like a tab's, keeping the page's params —
  // the year among them — and dropping any input anchor.
  const openTables = (status: FilingStatus) => {
    const next = new URLSearchParams(searchParams)
    next.set('section', 'tables')
    next.set('status', status)
    navigate({ pathname: location.pathname, search: `?${next.toString()}` }, { preventScrollReset: true })
  }
  useEffect(() => {
    if (views.section !== 'inputs' || !location.hash.startsWith('#tax-input-')) return
    let id: string
    try { id = decodeURIComponent(location.hash.slice(1)) } catch { return }
    let observer: MutationObserver | null = null
    const flash = () => {
      const field = document.getElementById(id)
      if (field === null || field.closest('[hidden]')) return false
      flashElement(field.closest<HTMLElement>('.tax-input-row') ?? field)
      observer?.disconnect()
      return true
    }
    const frame = requestAnimationFrame(() => {
      if (!flash() && pageRef.current) {
        observer = new MutationObserver(flash)
        observer.observe(pageRef.current, { childList: true, subtree: true })
      }
    })
    return () => { cancelAnimationFrame(frame); observer?.disconnect() }
  }, [views.section, location.hash, location.key])

  // The scope row (2026-09-13 polish spec §12; audit S1): the year and its filing status are what
  // every card on this page answers FOR, so they live in the sticky row Paycheck's person chips
  // use — not in a body card that cost 202px on every view. Only once there are years: a fresh
  // database has nothing to scope, and the frame draws no row for `undefined`.
  const scopeRow =
    years.length === 0 ? undefined : (
      <div className="scope-bar tax-scope-bar">
        <div className="scope-bar-group">
          {/* The group already announces itself as "Tax year": this word is the sighted label
              for the same thing (ScopeBar's own idiom). */}
          <span className="eyebrow" aria-hidden="true">
            Year
          </span>
          <Segmented
            variant="chips"
            ariaLabel="Tax year"
            options={years.map((y) => ({
              value: String(y.year),
              label: String(y.year),
              title: `${y.input_count} inputs · ${y.bracket_count} brackets`,
            }))}
            value={selectedYear === null ? '' : String(selectedYear)}
            onChange={(value) => selectYear(Number(value))}
          />
        </div>
        {/* The status of the SELECTED year, beside the year it belongs to — plain text with a
            Change… door (2026-09-23 spec §W8), never a toggle that PATCHes on one click. The
            dialog confirms only while the year is not loading or already being PATCHed. */}
        {selectedYear !== null && (
          <FilingStatusMenu
            key={selectedYear}
            year={selectedYear}
            status={filingStatus}
            disabled={statusSaving || busy}
            saving={statusSaving}
            yearError={yearError}
            onChange={changeFilingStatus}
          />
        )}
      </div>
    )

  return (
    <div ref={pageRef} className="page taxes-page refined-page">
      <PageFrame
        title="Taxes"
        // The page's primary action lives in the title row (PageFrame's own note), never in the
        // scope row and never in a body card: create the next year, or delete the selected one.
        actions={
          <TaxYearMenu
            newYear={newYear}
            onNewYearChange={(value) => {
              setNewYear(value)
              // The create sentence described the year that WAS in the box.
              setCreateError(null)
            }}
            onCreate={createYear}
            creating={creating}
            createError={createError}
            disabled={loading}
            yearMin={YEAR_MIN}
            yearMax={YEAR_MAX}
            createHint="Copies the newest year’s Single tables and deductions & credits; update both for the new year in Tax tables."
            selectedYear={selectedYear}
            onDelete={deleteYear}
            deleteDisabled={busy || creating}
          />
        }
        // Standing, never dismissible: MFS brackets without Form-8958 community-income splitting
        // are wrong in California, and the sentence has to sit wherever the number does (audit
        // §3.2, design decision log "MFS"). The frame's subheader is where a page-wide caveat
        // goes — under the title, above the sticky row that names the status it is about. Since
        // 2026-12-07 (filing-status spec §13) it names whose separate return the Summary shows,
        // and that the Filing status view compares both.
        subheader={
          selectedYear !== null && filingStatus === 'married_separate' ? (
            <p className="filing-status-caveat" role="note">
              {mfsCaveat(detail?.inputs.people[0]?.name ?? null)}
            </p>
          ) : undefined
        }
        sections={<LocalSectionNav state={views} label="Taxes views" badges={tabBadges} />}
        scopeRow={scopeRow}
        resource={{
          // The years LIST is this page's lifecycle; a year's detail is the feed below it.
          // A first-load failure leaves no year selected and nothing to look at, so it is
          // the frame's own error state — with the Retry that reloads the list itself, or
          // the page dead-ends at the banner. With years already on screen the same message
          // rides the frame's stale line instead, over a body that still works.
          status: loading ? 'loading' : error !== null && years.length === 0 ? 'error' : 'ready',
          error,
          // Deliberately NO frame-level `busy`: the year detail is the only thing a load
          // moves, and this page's own `.taxes-page .loading-dim.is-loading` sets
          // pointer-events: none — a page-wide dim would take the year chips and the
          // year menu out of reach for the length of every year load. The Feed below
          // owns the dim, over exactly the editors that rule was written for.
          retry,
        }}
        // No KPI row on this page, so the ghost must not draw one: the two cards are the
        // totals strip and the panel under it.
        skeleton={{
          tiles: 0,
          cards: [
            { span: 12, height: 90 },
            { span: 12, height: 320 },
          ],
        }}
      >
        {/* loadedOnce, not !loading: a FIRST load that failed knows nothing about whether
            there are years, and "No tax years yet" under an error banner reads as an
            answer. The way to make one is the title row's "New tax year…". */}
        {loadedOnce && years.length === 0 && (
          <p className="empty-note">No tax years yet — create one to start.</p>
        )}

        {/* The selected year's own failures — a load, a status flip, a totals refresh, a
            delete — stay an assertive banner beside the year they are about, never the
            frame's "showing earlier data" line, which is the year LIST's grammar. */}
        {missingArrival !== null && (
          <p className="drill-hint" role="status">
            {arrivalAhead
              ? `${missingArrival} has no tax year yet — showing ${selectedYear}. Add it with New tax year… above.`
              : `${missingArrival} has no tax year — showing ${selectedYear}.`}
          </p>
        )}
        <FeedBanner error={yearError} retry={retry} />
        <Feed
          data={detail}
          // A seeded-empty revisit has no year to ghost for: the list answers instantly
          // from the snapshot and there is nothing under the empty note.
          busy={busy && years.length > 0}
          staleNoun="the year"
          skeleton={{ height: 320, label: 'Loading the year…' }}
          // Only a delete gets here: every other path either selects a year or has no years
          // to select. Without it the page ends at the empty body with nothing saying the
          // chips in the scope row are waiting for a click.
          empty={
            selection === null && years.length > 0 ? (
              <p className="empty-note">Select a tax year above.</p>
            ) : undefined
          }
        >
          {(d) => (
            <>
              <LocalSectionPanel state={views} section="summary">
                <SummaryPanel
                  summary={d.summary}
                  filingStatus={filingStatus}
                  goTo={goTo}
                  // Never a stale amount: nothing while the answer up failed its last refresh (it
                  // may be the one a save just moved) — a Retry's flight included — or while the
                  // comparison's banner is up; dimmed while a refetch is out over a sound answer.
                  cheaper={filing === null || filingError !== null || filingStale ? null : cheaperStatus(filing)}
                  cheaperBusy={comparisonRefreshing}
                  openTables={openTables}
                />
                {d.summary.year === cardYear && (
                  <WithholdingPanel
                    key={`withholding-${d.summary.year}`}
                    year={d.summary.year}
                    inputsDirty={inputsDirty}
                    onVestApplied={onVestApplied}
                    goTo={goTo}
                    refreshKey={withholdingRefresh}
                    // Projected tax's second line (2026-09-25 polish spec §4.4): the same engine total's rate.
                    effectiveRate={d.summary.totals?.effective_rate ?? null}
                  />
                )}
                <MarginalPanel summary={d.summary} brackets={d.brackets} />
                <CompositionPanel refreshKey={trendRefresh} />
              </LocalSectionPanel>
              <LocalSectionPanel state={views} section="filing">
                {/* The year priced under each status it can use (2026-12-07 filing-status spec
                    §12). The feed is the page's: the Summary's note reads the same answer. */}
                <FilingStatusPanel
                  comparison={filing}
                  busy={filingBusy}
                  error={filingError}
                  onRetry={retryComparison}
                  onChangeStatus={changeFromComparison}
                  changing={statusSaving}
                  locked={statusSaving || busy}
                  onOpenTables={openTables}
                />
              </LocalSectionPanel>
              <LocalSectionPanel state={views} section="whatif">
                {/* The What-if tab IS the sandbox (2026-09-13 polish spec §8): open on arrival. */}
                <WhatIfPanel
                  key={`whatif-${d.summary.year}`}
                  year={d.summary.year}
                  definitions={overrideDefinitions(d.inputs)}
                  inputs={d.inputs}
                  brackets={d.brackets}
                  summary={d.summary}
                  onApplyOverrides={applyOverrides}
                  applyBusy={applyBusy}
                  applyError={applyError}
                  defaultOpen
                />
              </LocalSectionPanel>
              <LocalSectionPanel state={views} section="inputs">
                <InputsForm
                  key={`${inputsKey(d.inputs)}:${inputsEpoch}`}
                  inputs={d.inputs}
                  onSaved={onInputsSaved}
                  onDirtyChange={setInputsDirty}
                />
              </LocalSectionPanel>
              <LocalSectionPanel state={views} section="tables">
                {/* A door refused over unsaved work (spec §12.1) says why the editor stayed on
                    the tab holding it, rather than leave the user to type into the wrong one. */}
                {refusedAsk !== null && bracketsDirty && (
                  <p className="drill-hint" role="status">
                    {`Tax tables has unsaved changes — save or discard them, then open the ${FILING_STATUS_LABELS[refusedAsk]} tab.`}
                  </p>
                )}
                <BracketsEditor
                  // An honoured `?status=` ask (above) remounts the editor onto the asked tab:
                  // `initialStatus` is read once, at mount, so the count of asks rides the key. A
                  // dropped ask leaves the count alone — a drop never remounts by itself.
                  key={`${bracketsKey(d.brackets)}:ask-${askSeq}`}
                  brackets={d.brackets}
                  yearStatus={filingStatus}
                  initialStatus={ask ?? undefined}
                  onTabShown={onTabShown}
                  onSaved={onBracketsSaved}
                  onDirtyChange={setBracketsDirty}
                />
              </LocalSectionPanel>
            </>
          )}
        </Feed>
      </PageFrame>
    </div>
  )
}
