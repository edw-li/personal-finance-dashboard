import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Plus, X } from 'lucide-react'
import { ApiError } from '../../api/client'
import {
  cloneBrackets,
  fetchTaxBrackets,
  FILING_STATUS_LABELS,
  FILING_STATUSES,
  JURISDICTIONS,
  jurisdictionLabel,
  PER_WORKER_JURISDICTIONS,
  putTaxBrackets,
} from '../../api/taxes'
import type { Jurisdiction } from '../../api/taxes'
import AmountInput from '../AmountInput'
import { balancedSplit, groupWeight } from './bracketColumns'
import InfoHint from '../InfoHint'
import { SegmentedGroup } from '../shell/Segmented'
import type {
  BracketCloneReviewFlags,
  FilingStatus,
  TaxBracketOut,
  TaxBracketsOut,
  TaxPersonOut,
} from '../../types/api'
import { canonicalAmount, parseAmount, quantize } from '../../utils/amount'
import { formatCurrency } from '../../utils/format'
import { isPlainDecimal, shiftPoint } from '../../utils/percent'
import { FeedBanner } from '../shell/Feed'
import BusyButton from '../feedback/BusyButton'
import { useConfirm } from '../feedback/confirm'
import { useLatest } from '../reorder/useLatest'
import BracketForm from './BracketForm'
import StatusFiguresCard from './StatusFiguresCard'
import {
  bracketsDraftKey,
  clearTaxDraft,
  resumeDraft,
  sameRecord,
  writeTaxDraft,
} from './taxDrafts'
import './taxes.css'

// The six jurisdictions' human names live in src/api/taxes.ts beside JURISDICTIONS, so this
// editor's headings and the summary panel's missing-tables call-to-action can never name the
// same table differently. Aliased rather than re-spelled at ~10 call sites.
const label = jurisdictionLabel

// Mirrors the API's own ceiling (app/api/taxes.py MAX_BRACKETS).
const MAX_BRACKETS = 12

// The 1rem between two tables in a column (panels.css .form-column): the split charges each column
// its own, so a column of many short tables is not mistaken for a short column.
const STACK_GAP = 16

// The two kinds of table, each a section of its own cards (2026-12-08 tax-tables redesign spec §2.7):
// the income taxes, Capital gains beside the Federal computation it belongs to, then the payroll
// taxes, Social Security first as FICA reads. Every JURISDICTIONS name sits in exactly one section;
// an importer's extra jurisdiction gets a third, read-only one.
const SECTIONS: readonly { id: string; title: string; names: readonly Jurisdiction[] }[] = [
  { id: 'income', title: 'Income tax', names: ['federal', 'capital_gains', 'state'] },
  { id: 'payroll', title: 'Payroll taxes', names: ['social_security', 'medicare', 'disability'] },
]

// What the engine applies each table to (app/services/tax_service.py), one muted line under its title
// (spec §2.8): ordinary taxable income for Federal; state taxable income, less the exemption credits,
// for State; the netted long-term and other capital gains with the qualified dividends (`_cg_amount`)
// stacked on ordinary taxable income for Capital gains; the return's combined wages for Medicare;
// each earner's own wages for the per-worker two, where Social Security's wage base is the last
// row's 0% (`_wage_cap`).
const TABLE_NOTES: Record<Jurisdiction, string> = {
  federal: 'Applies to ordinary taxable income.',
  capital_gains: 'Net capital gains and qualified dividends, stacked on ordinary taxable income.',
  state: 'Applies to state taxable income; exemption credits come off the tax.',
  social_security: 'Applies to each earner’s wages; a last 0% row sets the wage base.',
  medicare: 'Applies to all wages on the return, combined.',
  disability: 'Applies to each earner’s wages.',
}

// The key the deductions & credits card's save holds the editor's single flight under. Never a
// table's: a table key is a jurisdiction name, or one with ":<person id>" after it.
const FIGURES_SAVE_KEY = ':figures'

interface RowState {
  rate: string // percent form — "37", never "0.3700"
  threshold: string
}

function rowsOf(rows: TaxBracketOut[]): RowState[] {
  return rows.map((row) => ({ rate: shiftPoint(row.rate, 2), threshold: row.threshold }))
}

/**
 * The key a table's rows, its error and its in-flight save are all filed under: the
 * jurisdiction ALONE for the default table everyone walks, and jurisdiction + person for one
 * earner's own copy. One vocabulary across the three maps, so a person's 422 can never
 * surface under the default table beside it.
 */
function tableKey(name: string, personId?: number): string {
  return personId === undefined ? name : `${name}:${personId}`
}

function tablesOf(brackets: TaxBracketsOut): Record<string, RowState[]> {
  const tables: Record<string, RowState[]> = {}
  for (const [name, rows] of Object.entries(brackets.jurisdictions)) tables[name] = rowsOf(rows)
  // A person's own tables ride beside the defaults under their own keys. An EMPTY list is
  // NOT a table — that earner simply falls back to the default — so it gets no slot at all,
  // which is what keeps "Add a table for …" on screen for them.
  //
  // `people` and `per_person` are REQUIRED on TaxBracketsOut — that is the contract — and
  // the `?? []` here and at the three other read sites below covers ONE window: this lane
  // merges before the server lane, so a browser held open against a server that predates
  // them would hand this file an absent field rather than an empty list.
  for (const person of brackets.per_person ?? []) {
    for (const [name, rows] of Object.entries(person.jurisdictions)) {
      if (rows.length > 0) tables[tableKey(name, person.person_id)] = rowsOf(rows)
    }
  }
  return tables
}

/** A draft's tables as the boxes hold them — the shape check a stored draft must pass. */
function isTables(value: unknown): value is Record<string, RowState[]> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (rows) =>
        Array.isArray(rows) &&
        rows.every(
          (row: unknown) =>
            typeof row === 'object' &&
            row !== null &&
            typeof (row as RowState).rate === 'string' &&
            typeof (row as RowState).threshold === 'string',
        ),
    )
  )
}

// The status a draft note names, short: "tax tables for 2026 (MFJ)" (2026-09-23 spec §W9).
const STATUS_SHORT: Record<FilingStatus, string> = {
  single: 'Single',
  married_joint: 'MFJ',
  married_separate: 'MFS',
}

// Dirty is a text comparison of the tables on screen against the payload they came from, and
// a seeded draft is APPENDED to them while the payload lists it in roster order — so the two
// are serialized key-sorted. Identical rows must not read as unsaved work merely because
// they were built in a different order.
function serialize(tables: Record<string, RowState[]>): string {
  return JSON.stringify(
    Object.entries(tables).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  )
}

/**
 * The tab set (2026-12-07 spec §10.1): 'single' ALWAYS (the column default, the only status the
 * importer writes and the source every clone copies from), the year's own status (the one the
 * engine walks, even before it has tables), any status that already has rows — so an MFJ table
 * entered ahead of the wedding stays reachable from a year still filed single — and both married
 * statuses whenever the household was married on Dec 31, so either return can be set up (and
 * compared) before the year is filed under it. And the tab on screen, the payload's own status,
 * whatever the list says (2026-12-08 redesign spec §2.2): a save or an Undo that empties it marks
 * it "not set up" rather than taking the pressed tab off the bar.
 */
function tabsOf(payload: TaxBracketsOut, yearStatus: FilingStatus): FilingStatus[] {
  return FILING_STATUSES.filter(
    (status) =>
      status === 'single' ||
      status === yearStatus ||
      status === payload.filing_status ||
      payload.statuses_with_rows.includes(status) ||
      payload.married_at_year_end,
  )
}

// Where the deductions & credits card's Undo puts focus once the card that offered it has gone
// (review M4): the pressed tab, the control every tab has, which says which status is on screen.
// Found through the document, so it is found even when a year switch has remounted the editor —
// as TaxesPage's own Undo falls back to the pressed scope button.
function pressedTab(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.bracket-status-tabs button[aria-pressed="true"]')
}

// A tab load's failure, for the banner: the server's sentence when it gave one.
function tabLoadError(status: FilingStatus, err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : `Failed to load the ${FILING_STATUS_LABELS[status]} bracket tables`
}

/**
 * One editable rate table: the grid, and nothing around it. A default block and a person's
 * card wear different heads and different buttons, but the rows between them are the same
 * rows — and `title` is what every accessible name in here is built from, so a person's
 * cells are never confused with the default's by a reader or by a query.
 */
function BracketRows({
  title,
  rows,
  onCell,
  onRemoveRow,
}: {
  title: string
  rows: RowState[]
  onCell: (index: number, field: keyof RowState, value: string) => void
  onRemoveRow: (index: number) => void
}) {
  if (rows.length === 0) return <p className="empty-note">No brackets for {title}.</p>
  return (
    <table className="data-table bracket-table">
      <thead>
        <tr>
          <th>#</th>
          <th className="num">Rate %</th>
          <th className="num">Threshold</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {/* Position IS the identity here — the server renumbers bracket_index on every
            replace — and both inputs are controlled from this array, so an index key cannot
            strand a typed value in a reused row. */}
        {rows.map((row, index) => {
          // Parsed for the live echo below, which is the one thing on screen that reads the
          // threshold MID-KEYSTROKE — so it has to speak every form the box accepts, not
          // just the plain decimals the wire ends up carrying.
          const parsedThreshold = parseAmount(row.threshold)
          return (
            <tr key={index}>
              <td>{index + 1}</td>
              <td className="num bracket-rate-cell">
                {/* The column header carries the visible label; a per-cell one would repeat
                    it on every row, so the accessible name is an aria-label — and with no
                    <label htmlFor> to point at it, an id here would be dead weight. */}
                <AmountInput
                  aria-label={`${title} bracket ${index + 1} rate (%)`}
                  kind="percent"
                  value={row.rate}
                  onValueChange={(next) => onCell(index, 'rate', next)}
                />
              </td>
              <td className="num bracket-threshold-cell">
                <AmountInput
                  aria-label={`${title} bracket ${index + 1} threshold`}
                  value={row.threshold}
                  onValueChange={(next) => onCell(index, 'threshold', next)}
                />
                {/* Money echo of what is being typed, in any accepted NON-EXPRESSION form
                    ("$1,234" reads back "$1,234.00" before any blur); skipped while the text
                    is not a number yet, so a half-typed value never reads "$NaN", and an "="
                    entry echoes nothing until it commits — nothing evaluates live anywhere
                    in this layer. The blurred in-input echo does not cover this: it only
                    appears once the cell is left. */}
                {/* Shown only while its box has focus (taxes.css .bracket-echo): blurred, the box
                    itself reads back the money, and a second copy under every threshold was the
                    busiest thing on the card (2026-12-08 redesign spec §2.8). */}
                <span className="drill-hint bracket-echo">
                  {parsedThreshold ? formatCurrency(parsedThreshold.canonical) : ''}
                </span>
              </td>
              <td className="bracket-row-action">
                {/* An × with the row's full name (2026-12-08 redesign spec §2.8): a word repeated on
                    every row read as a column of its own. The title is both the pointer's tooltip
                    and the name a reader hears — one attribute, because an aria-label beside it
                    would hand the title to every row's button a second time, as its description. */}
                <button
                  type="button"
                  className="button bracket-row-remove"
                  title={`Remove ${title} bracket ${index + 1}`}
                  onClick={() => onRemoveRow(index)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/**
 * A status tab's mark (2026-12-08 redesign spec §2.2): drawn as a pill, and read as the words in
 * parentheses — so the button's name is still "Married filing jointly (this year’s status)", the
 * name the guide, the page and the tests know it by. ONE hidden run carries the spoken form and the
 * pill is hidden from readers: split into hidden "(" and ")" around the pill's words, the name came
 * out "( this year’s status )", because an absolutely positioned span computes as a block and a
 * block is spaced off its neighbours in a computed name.
 */
function TabMark({ words, quiet = false }: { words: string; quiet?: boolean }) {
  return (
    <>
      <span className="visually-hidden"> ({words})</span>
      <span className={quiet ? 'bracket-tab-mark is-quiet' : 'bracket-tab-mark'} aria-hidden="true">
        {words}
      </span>
    </>
  )
}

/**
 * The API's own checks, run before the request: first threshold 0, strictly ascending
 * afterwards, rate within range (stated in percent, because that is what is on screen).
 * The messages that have a server twin are worded identically — one vocabulary.
 *
 * Every comparison is made on the QUANTIZED value (utils/amount's quantize, the server's
 * ROUND_HALF_UP), because that is the number the server compares: a percent survives 2
 * decimals (the rate column keeps 4 as a fraction) and a threshold 2. The API quantizes
 * BEFORE it checks the bracket rules (app/api/taxes.py: quantize_price at 4dp for the
 * rate, quantize_money at 2dp for the threshold, then first-is-0 and strictly-ascending),
 * so validating the raw text would disagree with it in both directions: "100.001" and
 * "100.002" both land on 100.00 and are NOT ascending, while a first threshold of "0.001"
 * lands on 0.00 and IS legal. Same digits, same verdict.
 */
function validate(name: string, rows: RowState[]): string | null {
  if (rows.length > MAX_BRACKETS) {
    return `${name}: at most ${MAX_BRACKETS} brackets per jurisdiction`
  }
  let previous = 0
  for (const [index, row] of rows.entries()) {
    const position = `${name}[${index + 1}]`
    // The shape shiftPoint will actually convert, and the gate the server does NOT stand
    // behind: Decimal("1e-3") is a legal 0.001, so an exponent-notation rate would be
    // stored as 0.1% with no 422 anywhere (src/utils/percent.ts's isPlainDecimal).
    if (!isPlainDecimal(row.rate)) return `${position}: rate must be a number`
    const rate = Number(quantize(row.rate, 2))
    if (rate < 0 || rate > 100) return `${position}: rate must be between 0% and 100%`
    if (!isPlainDecimal(row.threshold)) {
      return `${position}: threshold must be a number`
    }
    const threshold = Number(quantize(row.threshold, 2))
    if (index === 0) {
      if (threshold !== 0) return `${name}: the first bracket threshold must be 0`
    } else if (threshold <= previous) {
      return `${name}: thresholds must be strictly ascending`
    }
    previous = threshold
  }
  return null
}

export default function BracketsEditor({
  brackets,
  yearStatus = brackets.filing_status,
  initialStatus,
  onTabShown,
  onSaved,
  onDirtyChange,
}: {
  brackets: TaxBracketsOut
  /**
   * The YEAR's own status: always a tab, even before it has a single row. Defaults to the
   * payload's status, which IS the year's on every page load — the page passes it explicitly
   * so the tab survives the render in which the row has flipped but the payload has not.
   */
  yearStatus?: FilingStatus
  /**
   * The tab to open first (`?section=tables&status=…`, 2026-12-07 filing-status spec), when it is
   * one this year shows and not the payload's own. Read ONCE, at mount, like `brackets` itself: a
   * page that wants a later value honoured remounts the editor.
   */
  initialStatus?: FilingStatus
  /**
   * Lane D's (2026-12-07 filing-status spec §12.1): told the tab on screen whenever it changes —
   * null while a tab load holds the flight (the tab being left is not the one about to show) and
   * at unmount. The page refuses an ask for the tab already shown rather than remount over it.
   * A clone fills the tab it is on, so a clone in flight still reports that tab.
   */
  onTabShown?: (status: FilingStatus | null) => void
  onSaved: (updated: TaxBracketsOut) => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  // The tab on screen, and the payload behind it. Both seed from the page's prop and are
  // then this editor's own: a tab press fetches, a save re-syncs. A useState INITIALIZER, so
  // a prop replacement (the page refetching the SAME year and status) leaves half-typed
  // tables alone; only a save echo, a tab switch, or a remount re-adopts the server's rows.
  const [activeStatus, setActiveStatus] = useState<FilingStatus>(brackets.filing_status)
  const [payload, setPayload] = useState<TaxBracketsOut>(brackets)
  // The tab a link asked for, when it is not the one the payload already is and the year shows it:
  // loaded once, at mount (the effect after openStatus), through the same adoption a press uses.
  // Until it lands the tabs wait, exactly as they do for a press.
  const [initialTab] = useState<FilingStatus | null>(() =>
    initialStatus !== undefined &&
    initialStatus !== brackets.filing_status &&
    tabsOf(brackets, yearStatus).includes(initialStatus)
      ? initialStatus
      : null,
  )
  // What the last sitting left unsaved on this tab (2026-09-23 spec §W9), read once per mount
  // (and once per tab load, below): restored while the server still returns the tables it was
  // typed over, dropped with a note once they have changed. A pure read — the write effect
  // forgets a draft that is not put back, because the boxes then match the server.
  const [mountResume] = useState(() =>
    resumeDraft(
      bracketsDraftKey(brackets.year, brackets.filing_status),
      tablesOf(brackets),
      isTables,
      sameRecord,
    ),
  )
  const [tables, setTables] = useState<Record<string, RowState[]>>(() =>
    mountResume.kind === 'restored' ? mountResume.edited : tablesOf(brackets),
  )
  // Which tab's draft the note is about, and what became of it.
  const [draftNote, setDraftNote] = useState<{
    status: FilingStatus
    kind: 'restored' | 'dropped'
  } | null>(
    mountResume.kind === 'none' ? null : { status: brackets.filing_status, kind: mountResume.kind },
  )
  // Single-flight across the whole editor: one jurisdiction saves at a time, and the
  // in-flight table's key is what disables the others' buttons — the tabs included, since a
  // tab switch replaces the very tables a save is about to re-sync. `removing` is which
  // button started it, so only that one wears the progress word.
  const [saving, setSaving] = useState<{ key: string; removing: boolean } | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  // The tab machinery's own flight and banner — a failed tab load is not a jurisdiction's
  // error, and putting it in `errors` would file it under a table nobody asked about.
  const [tabBusy, setTabBusy] = useState(initialTab !== null)
  const [tabAction, setTabAction] = useState<FilingStatus | 'clone' | null>(initialTab)
  const [tabError, setTabError] = useState<string | null>(null)
  // The deductions & credits card's own unsaved work, as it reports it: one half of `unsaved`.
  const [figuresDirty, setFiguresDirty] = useState(false)
  const confirm = useConfirm()
  const sectionRef = useRef<HTMLElement>(null)
  const latest = useLatest({ activeStatus, saving, tabBusy })
  // Tabs can be clicked faster than a fetch comes back; only the newest may land.
  const tabSeqRef = useRef(0)
  // What the last clone said about the tables it just wrote — advisory, and only about THIS
  // tab: cleared when another status is opened, and per-table when that table is saved (a
  // reviewed table has nothing left to be told about).
  const [reviewFlags, setReviewFlags] = useState<BracketCloneReviewFlags | null>(null)
  // A newer payload for the tab on screen re-judges a RESTORED draft (§W9; review finding 5),
  // exactly as InputsForm does: the tables the draft was checked against are replaced by what
  // the server now returns, and a restore over different ones would revert them on Save. Its
  // figures are taken as they stand (2026-12-07 review I2) — the card's untouched boxes follow
  // them and its typed ones stay: that is how an Undo's re-read reaches an editor remounted since
  // the save it reverts (the page adopts the re-read; this editor is the new one). Any other
  // change to the tables is ignored, as it always was. Adjusted during render.
  const [seenBrackets, setSeenBrackets] = useState(brackets)
  if (brackets !== seenBrackets) {
    setSeenBrackets(brackets)
    if (
      draftNote?.kind === 'restored' &&
      draftNote.status === activeStatus &&
      brackets.filing_status === activeStatus &&
      serialize(tablesOf(brackets)) !== serialize(tablesOf(payload))
    ) {
      setPayload(brackets)
      setTables(tablesOf(brackets))
      setErrors({})
      setDraftNote({ status: activeStatus, kind: 'dropped' })
    } else if (brackets.filing_status === activeStatus && brackets.figures !== payload.figures) {
      setPayload((current) => ({ ...current, figures: brackets.figures }))
    }
  }

  // JURISDICTIONS is a readonly tuple, so its .includes() takes the literal union — the
  // house cast (MonthlyUpdatePage's `STEPS.includes(stepParam as Step)`). An importer can
  // write a jurisdiction this API refuses, and a GET still returns it.
  const extras = Object.keys(payload.jurisdictions)
    .filter((name) => !JURISDICTIONS.includes(name as Jurisdiction))
    .sort()

  // The roster a return under THIS tab's status covers, and therefore the strip under each
  // per-worker table: everybody on a married-joint tab, the primary alone on a single one.
  const people = payload.people ?? []
  // The first per-worker jurisdiction ON SCREEN that draws a strip — where the one helper sentence
  // goes. Read in the sections' order, the order the cards are drawn in.
  const firstStripName =
    people.length === 0
      ? null
      : (SECTIONS.flatMap((section) => section.names).find((name) => PER_WORKER_JURISDICTIONS.includes(name)) ?? null)

  const tabs = tabsOf(payload, yearStatus)

  // Unsaved work = the editable tables no longer read like the payload they came from.
  // Compared as text because that IS what is in the boxes ("10." is not yet "10"), and the
  // page turns this into the confirm that guards a year switch.
  const dirty = serialize(tables) !== serialize(tablesOf(payload))
  // The page's discard gate asks about BOTH halves of a tab: the tables, and the deductions &
  // credits card's typed-but-unsaved figures (2026-12-07 spec §10.2). The draft below stays the
  // tables' alone — the card's three boxes keep no draft.
  const unsaved = dirty || figuresDirty
  useEffect(() => {
    onDirtyChange?.(unsaved)
  }, [unsaved, onDirtyChange])

  // The tab's draft mirrors "what would be lost" continuously (§W9): the tables on screen
  // with the payload they were typed over, forgotten the moment they match it again — after a
  // save, a clone, a discard. Filed under the ACTIVE status, which moves in the same batch as
  // the payload and the tables, so a tab switch never files one status' rows under another.
  useEffect(() => {
    const key = bracketsDraftKey(brackets.year, activeStatus)
    if (!dirty) clearTaxDraft(key)
    else writeTaxDraft(key, { loaded: tablesOf(payload), edited: tables })
  }, [dirty, tables, payload, activeStatus, brackets.year])

  // The restore note's exit: the saved tables back, the draft forgotten.
  const discardRestored = () => {
    setTables(tablesOf(payload))
    setErrors({})
    setDraftNote(null)
  }

  // A loaded tab becomes the tab on screen — a press's load and the mount's requested one alike:
  // that status' draft comes back on the same terms as a mount's (§W9). Setters only, so it is
  // stable and the mount effect below can name it.
  const adoptTab = useCallback((status: FilingStatus, next: TaxBracketsOut) => {
    const resumed = resumeDraft(
      bracketsDraftKey(next.year, status),
      tablesOf(next),
      isTables,
      sameRecord,
    )
    setActiveStatus(status)
    setPayload(next)
    setTables(resumed.kind === 'restored' ? resumed.edited : tablesOf(next))
    setDraftNote(resumed.kind === 'none' ? null : { status, kind: resumed.kind })
  }, [])

  // One tab's load, for a press and for the tab a link asked for alike (review M8): every write
  // waits for the answer, and only the newest load may land — a later press, or the second run of
  // a StrictMode double mount. The caller opens the flight (`tabBusy`, `tabAction`) — a press in its
  // handler, the link's tab through the state's initial values — so nothing here sets state before
  // the answer, and the mount effect below can call it (react-hooks' set-state-in-effect).
  const loadTab = useCallback(
    (status: FilingStatus) => {
      const seq = ++tabSeqRef.current
      fetchTaxBrackets(brackets.year, status)
        .then((next) => {
          if (seq === tabSeqRef.current) adoptTab(status, next)
        })
        .catch((err: unknown) => {
          if (seq === tabSeqRef.current) setTabError(tabLoadError(status, err))
        })
        .finally(() => {
          if (seq === tabSeqRef.current) setTabBusy(false)
        })
    },
    [brackets.year, adoptTab],
  )

  // Switching tabs replaces every table on screen, so it asks the same question the page's
  // reload doors ask — and it asks it BEFORE the request, so a declined confirm cannot leave
  // a fetch in flight against a tab nobody opened. A save in flight closes the door too (the
  // buttons are disabled, and this is the keyboard's half of that): its echo re-syncs the
  // table it wrote and re-seats `payload`, which would land on — and mislabel — whichever
  // status' tables the tab switch had meanwhile put on screen.
  const openStatus = async (status: FilingStatus, anchor: HTMLElement) => {
    if (status === activeStatus || tabBusy || saving !== null) return
    if (dirty || figuresDirty) {
      // Named by what would be lost: the tables, the card's figures, or both (spec §10.2).
      const lost =
        dirty && figuresDirty
          ? 'deductions & credits and bracket changes'
          : figuresDirty
            ? 'deductions & credits'
            : 'bracket changes'
      if (!await confirm({
        anchor,
        title: `Discard unsaved ${FILING_STATUS_LABELS[activeStatus]} ${lost} for ${brackets.year}?`,
        body: figuresDirty
          ? 'Everything on this tab will be replaced by the stored values.'
          : 'The tables on this tab will be replaced by the stored values.',
        confirmLabel: 'Discard changes',
        tone: 'default',
      })) return
      if (latest.current.activeStatus !== activeStatus || latest.current.tabBusy || latest.current.saving !== null) return
      // Discarded on purpose: the tab being left keeps no draft to resurrect later (§W9).
      clearTaxDraft(bracketsDraftKey(brackets.year, activeStatus))
    }
    setTabBusy(true)
    setTabAction(status)
    setTabError(null)
    // Both belong to the tab being left: a jurisdiction's error describes a table that is
    // about to be replaced, and the review badges describe a clone into another status.
    setErrors({})
    setReviewFlags(null)
    setDraftNote(null)
    loadTab(status)
  }

  // The requested tab's load (initialTab), through the load a press uses. The flight was opened by
  // the state's initial values, so the effect only sends the request.
  useEffect(() => {
    if (initialTab !== null) loadTab(initialTab)
  }, [initialTab, loadTab])

  // The tab on screen, for the page (lane D, `onTabShown`): a press's or a link's load in flight
  // shows nothing yet, while a clone fills the tab it is on.
  const shownTab = tabBusy && tabAction !== 'clone' ? null : activeStatus
  useEffect(() => {
    onTabShown?.(shownTab)
    return () => onTabShown?.(null)
  }, [shownTab, onTabShown])

  // A status tab with no rows at all. Six empty tables are not an editing surface — they are
  // 42 rows of hand transcription — so the tab offers the clone instead.
  const isEmpty = Object.values(payload.jurisdictions).every((rows) => rows.length === 0)

  // A status with no rows at all — no table, the default's or a person's, and no deductions &
  // credits — wears "not set up" on its tab (2026-12-08 redesign spec §2.2). The tab on screen
  // answers from its own saved payload, so a clone, a save or a figures save moves the mark at once;
  // every other tab from the year's list, which each payload carries fresh.
  const tabUnset = (status: FilingStatus): boolean =>
    status === activeStatus
      ? isEmpty &&
        (payload.per_person ?? []).every((entry) => Object.values(entry.jurisdictions).every((rows) => rows.length === 0)) &&
        (payload.figures ?? []).every((figure) => figure.value === null)
      : !payload.statuses_with_rows.includes(status)

  // The sections on screen (2026-12-08 redesign spec §2.7): the two of SECTIONS, then the importer's
  // extras when there are any — tagged, so each draws its own kind of card.
  const sections: (
    | { kind: 'tables'; id: string; title: string; names: readonly Jurisdiction[] }
    | { kind: 'imported'; id: string; title: string; names: readonly string[] }
  )[] = [
    ...SECTIONS.map((section) => ({ kind: 'tables' as const, ...section })),
    ...(extras.length > 0 ? [{ kind: 'imported' as const, id: 'imported', title: 'Other (imported)', names: extras }] : []),
  ]

  // Two independent columns per section (2026-09-25 polish spec §3.5, TPC-12d): a short card no
  // longer leaves a ragged hole beside a tall one. Each split is read off the SAVED tables and held
  // for this tab — and re-read when a clone fills an empty one — so rows added while editing grow
  // their column in place, and a save never moves a table, or the Save under the pointer, to the
  // other side.
  const splitKey = `${activeStatus}:${isEmpty ? 'empty' : 'rows'}`
  const weightOf = (name: string): number =>
    groupWeight(
      (payload.jurisdictions[name] ?? []).length,
      PER_WORKER_JURISDICTIONS.includes(name) && people.length > 0
        ? {
            helper: name === firstStripName,
            people: people.map(
              (person) =>
                (payload.per_person ?? []).find((entry) => entry.person_id === person.id)?.jurisdictions[name]?.length ?? 0,
            ),
          }
        : undefined,
    )
  const splitAll = () => sections.map((section) => balancedSplit(section.names.map(weightOf), STACK_GAP))
  const [split, setSplit] = useState(() => ({ key: splitKey, at: splitAll() }))
  if (split.key !== splitKey) setSplit({ key: splitKey, at: splitAll() })
  // A section's two stacks. Keyed, so each keeps its identity across renders; a card changes stacks
  // only when the split itself moves (a tab switch, a clone). A section the held split has no entry
  // for (an extra jurisdiction arriving mid-tab) is one stack until the split is next read.
  const columns = (groups: ReactNode[], at: number = groups.length) => [
    <div key="first" className="form-column bracket-column">
      {groups.slice(0, at)}
    </div>,
    ...(at < groups.length
      ? [
          <div key="second" className="form-column bracket-column">
            {groups.slice(at)}
          </div>,
        ]
      : []),
  ]

  // Seeds this status from the SAME year's single tables (design §5.5: the clone source is
  // always single). 409 when the target already has rows, which `isEmpty` already prevents —
  // it lands in the banner verbatim if the server disagrees.
  const clone = () => {
    if (tabBusy || saving !== null) return
    const seq = ++tabSeqRef.current
    setTabBusy(true)
    setTabAction('clone')
    setTabError(null)
    cloneBrackets(brackets.year, brackets.year, activeStatus)
      .then((next) => {
        if (seq !== tabSeqRef.current) return
        setPayload(next)
        setTables(tablesOf(next))
        setDraftNote(null)
        setReviewFlags(next.review_flags)
        // The year's bracket count moved, and when this IS the year's status the summary
        // moved with it: the page owns both refreshes, through the same door a save uses.
        onSaved(next)
      })
      .catch((err: unknown) => {
        if (seq !== tabSeqRef.current) return
        setTabError(err instanceof ApiError ? err.message : 'Clone failed')
      })
      .finally(() => {
        if (seq === tabSeqRef.current) setTabBusy(false)
      })
  }

  // Advisory badges from the clone response. Social Security's wage base and SDI's rate/cap
  // are per-person parameters that do not move with filing status, so the copy IS the answer;
  // federal, state, capital gains and Medicare's additional tier are status thresholds and
  // are only a starting shape.
  const badgeFor = (name: string) => {
    if (reviewFlags === null) return null
    if (reviewFlags.review.includes(name)) {
      return <span className="badge badge-review">review thresholds</span>
    }
    if (reviewFlags.verbatim_ok.includes(name)) {
      return <span className="badge">copied verbatim — usually correct</span>
    }
    return null
  }

  // The figures card's half of the single flight (review M3): its save and the Undo its toast
  // offers claim the flight here, and hand it back. Answered from this editor's live state, never
  // from the card's last props, because the toast outlives a card a tab switch took away: refused
  // while another write or a tab load holds the flight. An editor that has itself gone — a year
  // switch; React has let go of its section — holds no flight to refuse or to take. A release only
  // ever lets go of the figures' own claim.
  const figuresFlight = (claim: boolean): boolean => {
    if (!claim) {
      setSaving((current) => (current?.key === FIGURES_SAVE_KEY ? null : current))
      return true
    }
    if (sectionRef.current === null) return true
    if (latest.current.saving !== null || latest.current.tabBusy) return false
    setSaving({ key: FIGURES_SAVE_KEY, removing: false })
    return true
  }

  // A figures save — or the payload its Undo re-read — landed (2026-12-07 spec §10.2). Only THAT
  // status' figures move, and only while it is the tab on screen: an Undo pressed after a tab
  // switch belongs to a card that has gone. The year's list of statuses with rows is the year's, so
  // any echo for the year brings it fresh: an Undo that emptied another tab's status marks that tab
  // "not set up" again at once (2026-12-08 redesign spec §2.2), and the tab on screen stays on the
  // bar whatever the list says (tabsOf). The tables' dirty baseline is the table saves' business,
  // so the rest of the payload stays. A save of the figures answers the clone's note about them,
  // and the page refreshes what the figures feed (the estimate, the year's chips) through the door
  // a table save uses.
  const adoptFigures = (echo: TaxBracketsOut) => {
    setPayload((current) =>
      current.year !== echo.year
        ? current
        : {
            ...current,
            statuses_with_rows: echo.statuses_with_rows,
            ...(current.filing_status === echo.filing_status ? { figures: echo.figures } : {}),
          },
    )
    if (latest.current.activeStatus === echo.filing_status) {
      setReviewFlags((current) => (current?.figures ? { ...current, figures: null } : current))
    }
    onSaved(echo)
  }

  // A table's error describes it as it was when Save was pressed; the first keystroke
  // anywhere in it may be the fix, so the stale sentence goes then and there. Every helper
  // below takes a table KEY (see tableKey): the default's is the jurisdiction name itself.
  const clearError = (key: string) =>
    setErrors((current) => (current[key] ? { ...current, [key]: '' } : current))

  // Any edit is new work: a note about a DISCARDED draft has said what it had to say
  // (code-quality nit). A restored draft's note stays — it is still unsaved.
  const clearDroppedNote = () =>
    setDraftNote((note) => (note?.kind === 'dropped' ? null : note))

  const setRow = (key: string, index: number, field: keyof RowState, value: string) => {
    clearDroppedNote()
    clearError(key)
    setTables((current) => ({
      ...current,
      [key]: (current[key] ?? []).map((row, i) => (i === index ? { ...row, [field]: value } : row)),
    }))
  }

  const addRow = (key: string) => {
    clearDroppedNote()
    clearError(key)
    setTables((current) => {
      const rows = current[key] ?? []
      // The API demands a 0 first threshold, so the first row is seeded with one.
      return { ...current, [key]: [...rows, { rate: '', threshold: rows.length === 0 ? '0' : '' }] }
    })
  }

  const removeRow = (key: string, index: number) => {
    clearDroppedNote()
    clearError(key)
    setTables((current) => ({
      ...current,
      [key]: (current[key] ?? []).filter((_, i) => i !== index),
    }))
  }

  // Seeds a DRAFT of one person's table from the default rows AS THEY STAND on screen: a
  // person's table is nearly always the default with one number moved, so a blank grid would
  // be a transcription job. Client-side only — nothing is written until its own Save.
  const addPersonTable = (name: string, personId: number) => {
    clearDroppedNote()
    setTables((current) => ({
      ...current,
      [tableKey(name, personId)]: (current[name] ?? []).map((row) => ({ ...row })),
    }))
  }

  // The draft's own way out. No request and no confirm: the server was never told about it,
  // so there is nothing to delete and nothing to warn about.
  const discardPersonTable = (key: string) => {
    clearError(key)
    setTables((current) => {
      const next = { ...current }
      delete next[key]
      return next
    })
    requestAnimationFrame(() => sectionRef.current?.querySelector<HTMLElement>(`[data-bracket-key="${key}"] button`)?.focus({ preventScroll: true }))
  }

  /**
   * Does the SERVER hold this person's table? A draft exists only on screen — `Add a table
   * for …` seeds one from the default rows and nothing is written until its own Save — so
   * its way out is a discard rather than a delete nobody has been told to do. `submit` and
   * the card's buttons ask the same question, from the same place.
   */
  const hasStoredTable = (name: string, personId: number) =>
    (payload.per_person ?? []).some(
      (entry) => entry.person_id === personId && (entry.jurisdictions[name] ?? []).length > 0,
    )

  /**
   * The write itself, and the confirm that guards an empty one. An empty table is a
   * DELETE-ALL — the PUT replaces the (jurisdiction, status, person) wholesale — and removing
   * the last row leaves Save one stray click from dropping a year's table; `Remove — use the
   * default` comes through here with `[]` on purpose, so there is ONE delete path. The status
   * is named in the question because the same jurisdiction has one table per status, and a
   * person is named because it is THEIR table, not the year's, that is about to go.
   *
   * `removing` says which BUTTON is in flight, and nothing else: the request is the same one
   * either way, but a Save that reads "Saving…" while the user pressed Remove names the
   * wrong act.
   */
  const submit = async (
    name: string,
    person: TaxPersonOut | undefined,
    rows: RowState[],
    anchor: HTMLElement,
    removing = false,
  ): Promise<boolean> => {
    if (saving !== null || tabBusy) return false
    const key = tableKey(name, person?.id)
    // An empty DRAFT is not a deletion: the server was never told about this table, so there
    // is nothing to ask about and nothing to write — Save does here exactly what `Discard
    // draft` does. Reachable from a person's Save under a default table that has no rows
    // itself, where the seeded draft opens empty.
    if (person !== undefined && rows.length === 0 && !hasStoredTable(name, person.id)) {
      discardPersonTable(key)
      return false
    }
    const status = FILING_STATUS_LABELS[activeStatus]
    const question =
      person === undefined
        ? `Delete all ${label(name)} brackets for ${brackets.year} (${status})?`
        : `Delete ${person.name}'s ${label(name)} table for ${brackets.year} (${status})? ` +
          'They fall back to the default.'
    if (rows.length === 0) {
      if (!await confirm({ anchor, title: question, body: 'This table cannot be restored with Undo.', confirmLabel: 'Delete table' })) return false
      if (latest.current.activeStatus !== activeStatus || latest.current.tabBusy || latest.current.saving !== null) return false
    }
    setSaving({ key, removing })
    setErrors((current) => ({ ...current, [key]: '' }))
    // ONLY this jurisdiction, only this STATUS, and only this table: the PUT is a full
    // replace per (jurisdiction, status, person) present in the body, so shipping all six —
    // or leaving the status off, which the server would read as 'single' — would rewrite
    // tables the user never opened. `person_id` is OMITTED for a default save, so that wire
    // is byte-identical to the one that shipped before person tables existed.
    return putTaxBrackets(brackets.year, {
      filing_status: activeStatus,
      ...(person === undefined ? {} : { person_id: person.id }),
      jurisdictions: {
        [name]: rows.map((row) => ({
          rate: shiftPoint(row.rate, -2),
          threshold: row.threshold,
        })),
      },
    })
      .then((echo) => {
        // Re-sync THIS table only (the server renumbered and quantized it); another
        // jurisdiction may be half-edited and must not be thrown away. The payload moves with
        // it so the dirty baseline stays the server's answer rather than the pre-save one.
        setTables((current) => {
          const next = { ...current }
          const echoed =
            person === undefined
              ? (echo.jurisdictions[name] ?? [])
              : ((echo.per_person ?? []).find((entry) => entry.person_id === person.id)
                  ?.jurisdictions[name] ?? [])
          // No rows for a person is no TABLE: the slot goes, and the strip offers to add one
          // again. A default table keeps its (empty) slot — the six always exist.
          if (person !== undefined && echoed.length === 0) delete next[key]
          else next[key] = rowsOf(echoed)
          return next
        })
        setPayload(echo)
        // A dropped draft is history once something is saved; a restored one stays named for
        // as long as any of it is still unsaved (the note reads `dirty`).
        setDraftNote((current) => (current?.kind === 'dropped' ? null : current))
        // The badge asked for a review of the DEFAULT table; a person's copy of it is not
        // that review, so it leaves the badge standing.
        if (person === undefined) {
          setReviewFlags((current) =>
            current === null
              ? null
              : {
                  // The figures' note is the card's to retire, by a save of the figures.
                  ...current,
                  verbatim_ok: current.verbatim_ok.filter((j) => j !== name),
                  review: current.review.filter((j) => j !== name),
                },
          )
        }
        onSaved(echo)
        if (person !== undefined && rows.length === 0) {
          requestAnimationFrame(() => sectionRef.current?.querySelector<HTMLElement>(`[data-bracket-key="${key}"] button`)?.focus())
        }
        return true
      })
      .catch((err: unknown) => {
        setErrors((current) => ({
          ...current,
          [key]: err instanceof ApiError ? err.message : 'Save failed',
        }))
        return false
      })
      .finally(() => setSaving(null))
  }

  const save = async (name: string, anchor: HTMLElement, person?: TaxPersonOut): Promise<boolean> => {
    // Canonicalize BEFORE validating: a save reached without a blur (Ctrl+Enter, a jsdom
    // click) would otherwise hand "$100,000" to isPlainDecimal and be refused for a shape
    // the entry layer accepts. Garbage comes back verbatim, so it still trips the same
    // worded errors below, and the PUT ships exactly what validate() judged.
    // The rate cell is kind="percent", whose component refuses "=" outright, so the save
    // must not evaluate what the cell itself marked invalid — left to the money default,
    // "=1/8" would quantize to 0.13 and store a 0.13% rate nobody typed. The threshold IS a
    // money cell, so an expression there is legitimate and keeps the default.
    const key = tableKey(name, person?.id)
    const rows = (tables[key] ?? []).map((row) => ({
      rate: canonicalAmount(row.rate, { expressions: false }),
      threshold: canonicalAmount(row.threshold),
    }))
    // The sentence names the JURISDICTION whichever table it came from, because the server's
    // twin does: one table per person does not make a second vocabulary.
    const message = validate(name, rows)
    if (message !== null) {
      setErrors((current) => ({ ...current, [key]: message }))
      return false
    }
    return submit(name, person, rows, anchor)
  }

  /**
   * One earner's card in the strip under a per-worker table: their own rows editor when they
   * have a table (stored or a draft), and the offer to start one when they do not.
   */
  const personCard = (name: string, person: TaxPersonOut) => {
    const key = tableKey(name, person.id)
    const rows = tables[key]
    const title = `${label(name)} — ${person.name}`
    const stored = hasStoredTable(name, person.id)
    if (rows === undefined) {
      return (
        <div key={person.id} className="bracket-person" data-bracket-key={key}>
          {/* The visible text is short because the same words sit under both per-worker
              tables, so the jurisdiction is APPENDED to it for a reader rather than
              replacing it in an aria-label: a spoken name that does not contain the words
              on the button is a name voice control cannot be told (WCAG 2.5.3). The three
              strip buttons all carry their context the same way. */}
          <button
            type="button"
            className="button form-add bracket-person-add"
            onClick={() => addPersonTable(name, person.id)}
          >
            <Plus size={14} aria-hidden="true" />
            Add a table for {person.name}
            <span className="visually-hidden"> — {label(name)}</span>
          </button>
        </div>
      )
    }
    return (
      <BracketForm
        key={`${activeStatus}:${person.id}`}
        className="form-inset bracket-person"
        tableKey={key}
        title={title}
        dirty={JSON.stringify(rows) !== JSON.stringify(tablesOf(payload)[key])}
        busy={saving !== null || tabBusy}
        removing={saving?.key === key && saving.removing}
        canAdd={rows.length < MAX_BRACKETS}
        error={errors[key]}
        onAdd={() => addRow(key)}
        onSave={anchor => save(name, anchor, person)}
        onRemove={stored ? anchor => submit(name, person, [], anchor, true) : undefined}
        onDiscard={stored ? undefined : () => discardPersonTable(key)}
      >
        <h5 className="form-inset-title bracket-person-head">{title}</h5>
        <BracketRows
          title={title}
          rows={rows}
          onCell={(index, field, value) => setRow(key, index, field, value)}
          onRemoveRow={(index) => removeRow(key, index)}
        />
      </BracketForm>
    )
  }

  // One jurisdiction's card (2026-12-08 redesign spec §2.8): the default table under its title and
  // the line saying what the engine applies it to, then — for Social Security and SDI — the strip of
  // per-person tables that qualify it. One stack entry, so a strip never leaves its table.
  const tableCard = (name: Jurisdiction) => {
    const rows = tables[name] ?? []
    const message = errors[name]
    const perWorker = PER_WORKER_JURISDICTIONS.includes(name)
    // Social Security and SDI are per-WORKER taxes: the table here is the default, and
    // each earner the return covers may carry their own beneath it.
    const strip = perWorker && people.length > 0
    // One scope PER jurisdiction, matching the one Save each table has: Enter walks
    // this table's rate/threshold cells and stops at its own Save, never wandering into
    // the next jurisdiction's rows. A person's card is a scope of its own for the same
    // reason — and a SIBLING of this form rather than a child, because forms do not nest.
    // The group is one stack entry: the table and the strip that qualifies it stay together
    // (2026-09-13 polish spec §12).
    return (
      <div key={name} className="form-card bracket-group">
        <BracketForm
          key={`${activeStatus}:${name}`}
          className="bracket-block"
          tableKey={name}
          title={label(name)}
          dirty={JSON.stringify(rows) !== JSON.stringify(tablesOf(payload)[name] ?? [])}
          busy={saving !== null || tabBusy}
          canAdd={rows.length < MAX_BRACKETS}
          error={message}
          onAdd={() => addRow(name)}
          onSave={anchor => save(name, anchor)}
        >
          <h4 className="form-card-title bracket-card-title">
            {label(name)} brackets
            {perWorker ? ' — default for everyone' : ''}
            {badgeFor(name)}
          </h4>
          <p className="form-card-note bracket-card-note">{TABLE_NOTES[name]}</p>
          <BracketRows
            title={label(name)}
            rows={rows}
            onCell={(index, field, value) => setRow(name, index, field, value)}
            onRemoveRow={(index) => removeRow(name, index)}
          />
        </BracketForm>
        {strip && (
          <div className="bracket-person-strip">
            {/* The per-worker helper sentence, once, above the FIRST strip (2026-09-13
                polish spec §14; audit C3: it printed twice, verbatim, 300px apart). */}
            {name === firstStripName && (
              <p className="drill-hint">
                Per-worker tax: the default applies to anyone without their own table. Add
                one for an earner on an employer&apos;s voluntary plan, or in a job exempt
                from Social Security.
              </p>
            )}
            {people.map((person) => personCard(name, person))}
          </div>
        )}
      </div>
    )
  }

  // An importer-written jurisdiction: shown, never written (the API only writes the six).
  const extraCard = (name: string) => (
    <div key={name} className="form-card bracket-group">
      <div className="bracket-block">
        <h4 className="form-card-title bracket-card-title">{label(name)} brackets</h4>
        <p className="form-card-note bracket-card-note">
          Imported jurisdiction — the API only writes the six above, so this table is
          read-only here.
        </p>
        <table className="data-table bracket-table">
          <thead>
            <tr>
              <th>#</th>
              <th className="num">Rate %</th>
              <th className="num">Threshold</th>
            </tr>
          </thead>
          <tbody>
            {(tables[name] ?? []).map((row, index) => (
              <tr key={index}>
                <td>{index + 1}</td>
                <td className="num">{row.rate}</td>
                <td className="num">{formatCurrency(row.threshold)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )

  return (
    <section ref={sectionRef} className="card">
      <h2 className="eyebrow">
        Bracket tables — {brackets.year}
        <InfoHint text="The rate tables the engine walks, one per jurisdiction; thresholds are inclusive floors and must ascend from 0. Social Security and Disability may also carry a table per person." />
      </h2>
      {/* One tab per status this year can be filed as. The same six tables exist behind each
          one — a full replace is per (jurisdiction, status) — so the tab is what decides
          which of them a Save rewrites. "Tables for status", and the year's own status marked
          (2026-09-23 spec §W8): the YEAR's filing status is the scope row's Change… dialog;
          this control only picks the tables this card edits. First under the title, on a band
          of its own, with an empty status marked "not set up" (2026-12-08 redesign spec §2.2):
          the card's own question — whose tables are these? — is answered before anything else. */}
      <div className="form-bar bracket-status-row">
        {/* The label and its hint travel together, so a narrow page that wraps the tabs under them
            never strands the (i) on a line of its own. */}
        <span className="form-bar-head bracket-status-head">
          <span className="form-bar-label bracket-status-label">Tables for status</span>
          <InfoHint text="Which status' tables this card's Saves rewrite. The year's own filing status — the tables the engine walks — is changed with Change… in the scope row at the top of the page." />
        </span>
        {/* No sliding indicator: the pressed tab's ink is the accent's own, which on the bare bar
            would blink out while an indicator slid under it — so each button paints its own fill,
            in the frame it is pressed. */}
        <SegmentedGroup
          variant="toggle"
          className="form-tabs bracket-status-tabs"
          animateIndicator={false}
          role="group"
          aria-label="Tables for status"
        >
          {tabs.map((status) => (
            <BusyButton
              key={status}
              type="button"
              className={status === activeStatus ? 'button active' : 'button'}
              aria-pressed={status === activeStatus}
              busy={tabBusy && tabAction === status}
              inert={tabBusy || saving !== null}
              onClick={event => { void openStatus(status, event.currentTarget) }}
            >
              {FILING_STATUS_LABELS[status]}
              {status === yearStatus && <TabMark words="this year’s status" />}
              {tabUnset(status) && <TabMark words="not set up" quiet />}
            </BusyButton>
          ))}
        </SegmentedGroup>
      </div>
      <FeedBanner error={tabError} />
      {/* Advisory, never an error: nothing failed — work was preserved (the wizard's note). */}
      {draftNote?.kind === 'restored' && draftNote.status === activeStatus && dirty && (
        <div className="tax-draft-note" role="status">
          <span>
            Restored unsaved tax tables for {brackets.year} ({STATUS_SHORT[activeStatus]}) — they
            are not saved yet.
          </span>
          <button type="button" className="button" onClick={discardRestored}>
            Discard restored entries
          </button>
        </div>
      )}
      {draftNote?.kind === 'dropped' && draftNote.status === activeStatus && (
        <p className="tax-draft-note" role="status">
          Unsaved tax tables for {brackets.year} ({STATUS_SHORT[activeStatus]}) were discarded: the
          saved values changed since you typed them.
        </p>
      )}
      {/* The clone, ahead of the deductions & credits it also fills (2026-12-08 redesign spec
          §2.4): on an empty married tab it is the first thing to do. */}
      {activeStatus !== 'single' && isEmpty && (
        <div className="bracket-clone">
          <p className="drill-hint">
            No {FILING_STATUS_LABELS[activeStatus]} tables for {brackets.year} yet. Copying
            this year&apos;s single-filer tables gives every jurisdiction the right shape —
            Social Security and Disability are per-person parameters and come across correct,
            including any per-person tables, while the thresholds that move with filing status
            are then edited below. Single&apos;s deductions &amp; credits come across too when
            this status has none of its own.
          </p>
          <BusyButton type="button" className="button button-primary" busy={tabBusy && tabAction === 'clone'} inert={tabBusy || saving !== null} onClick={clone}>
            Clone from {brackets.year} single tables
          </BusyButton>
        </div>
      )}
      {/* The status' deductions & credits (2026-12-07 spec §10.2), at the top of every tab: the
          three published figures that move with filing status, saved on their own and undoable.
          Keyed by the tab, so a switch starts the card afresh from that status' payload. The
          server always sends the three; an empty list (a server from before them) draws no card. */}
      {(payload.figures ?? []).length > 0 && (
        <StatusFiguresCard
          key={activeStatus}
          year={brackets.year}
          status={activeStatus}
          figures={payload.figures}
          cloneFlag={reviewFlags?.figures ?? null}
          busy={saving !== null || tabBusy}
          // A tab load replaces the card (review M1); a clone's answer does not — its figures land
          // in the boxes nobody typed in — so a clone leaves the card open.
          loading={tabBusy && tabAction !== 'clone'}
          onSavingChange={figuresFlight}
          onDirtyChange={setFiguresDirty}
          onSaved={adoptFigures}
          fallbackFocus={pressedTab}
        />
      )}
      {/* The entry rules, over the tables they govern (2026-12-08 redesign spec §2.6). */}
      <p className="drill-hint form-rules bracket-rules">
        Rates are entered as percents (37 = 37%) and stored as fractions with 4 decimal
        places, so a percent keeps 2 (37.005 saves as 37.01%); thresholds keep 2 as well.
        Every table starts at a 0 threshold and climbs; saving an empty table deletes that
        jurisdiction&apos;s rows. Each table saves on its own.
      </p>
      {sections.map((section, index) => (
        <div key={section.id} className="form-section bracket-section">
          <h3 className="form-section-title bracket-section-title">{section.title}</h3>
          <div className="form-columns bracket-columns">
            {columns(
              section.kind === 'imported' ? section.names.map(extraCard) : section.names.map(tableCard),
              split.at[index],
            )}
          </div>
        </div>
      ))}
    </section>
  )
}
