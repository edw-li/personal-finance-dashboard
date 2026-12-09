import { useEffect, useRef, useState } from 'react'
import type { ClipboardEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { previewTaxInputs, putTaxInputs } from '../../api/taxes'
import AmountInput from '../AmountInput'
import InfoHint from '../InfoHint'
import type {
  TaxInputItemOut,
  TaxInputRowIn,
  TaxInputSectionOut,
  TaxInputUnit,
  TaxInputsOut,
  TaxInputsUpdate,
  TaxPersonOut,
} from '../../types/api'
import { isAmount } from '../../utils/amount'
import { classifyPaste, matchLabel } from '../../utils/paste'
import { UNIT_KINDS, figureText, isEntry, isWholeCount, toBox, toWire } from './inputUnits'
import SuggestionChip from './SuggestionChip'
import { balancedSplit } from './bracketColumns'
import { CARD_GAP, cardWeight, cardsOf, overrideNote, shortLabel, type Card } from './inputGroups'
import {
  clearTaxDraft,
  inputsDraftKey,
  isStringRecord,
  resumeDraft,
  sameRecord,
  writeTaxDraft,
} from './taxDrafts'
import { FeedBanner } from '../shell/Feed'
import { SaveButton } from '../feedback/SaveButton'
import { useSaveState } from '../feedback/useSaveState'
import { revealEditor } from '../feedback/reveal'
import { MOTION_MS } from '../../theme/motion'
import './taxes.css'

// The three sections the seed ships (tax_keys.SECTIONS). A section added later still
// renders — the API appends unknown ones, so the fallback humanizes its key rather than
// dropping the rows.
const SECTION_LABELS: Record<string, string> = {
  ordinary_income: 'Ordinary income',
  deductions: 'Deductions',
  capital_gains: 'Capital gains',
}

function sectionLabel(name: string): string {
  return SECTION_LABELS[name] ?? name.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())
}

// Units (2026-09-09 spec §2) — the box ↔ wire rules live in ./inputUnits, shared with the
// What-if override row since 2026-09-23 (spec §B7 review), so both boxes speak one unit rule.

/** A computed line with no component entered: absent is not zero, so it shows neither. */
const NO_FIGURE = '—'

/** The one chip whose offer comes from outside the year (the paycheck profile, §W4). */
const SALARY_KEY = 'annual_salary'

/**
 * How long after the last keystroke the computed totals are re-asked for. The answer to a
 * half-typed number is noise, and a request per character would be noise on the wire; 300 ms
 * is the pause that says "that's the number" without the figure ever feeling stale.
 */
const PREVIEW_DEBOUNCE_MS = 300

/** One person's column, with the name it is headed by. */
interface Column {
  id: number
  name: string
}

/**
 * ONE cell: a key on the household row, or a key on one person's row. `id` is the
 * bare key for a household cell — byte-identical to the id a single-status year rendered
 * before columns existed — and `key:personId` for a person cell. Tax keys are snake_case
 * identifiers and can never contain a colon, so the scheme stays unambiguous; nothing may
 * look these ids up with a CSS SELECTOR (`#a:b` would need escaping), and nothing does — the
 * positional paste compares `input.id` as a plain string.
 */
interface Cell {
  id: string
  key: string
  /** The box this key is entered through — money unless the server says count/percent. */
  unit: TaxInputUnit
  personId: number | null
  /** The item's own label: what an error sentence and a keyed paste match on. */
  itemLabel: string
  /** null on a household cell; the column's name on a person cell. */
  personName: string | null
  /**
   * A DERIVED total (2026-09-11 spec §1.6): the engine's own figure for this column, which
   * has no stored row and cannot be typed over. It is rendered and pasted past, but it is
   * not an entry cell — it never enters `values`, the walk, the change count or the PUT
   * body, and the server 422s a write to it.
   */
  computed: boolean
  value: string | null
  suggested: string | null
}

/** One line of a card: a key, and the one-or-two cells it is shown through. */
interface Row {
  key: string
  label: string
  computed: boolean
  /** The server's caption for a computed line ("Annual Salary ÷ 24"), null on an editable
   *  one. The row's, not the cell's: both columns of a per-person total share one formula. */
  formula: string | null
  /** The definition is stored per PERSON (the payload's `is_per_person`): a card holding such a line is
   *  headed by the people's names on a married year (2026-12-08 input pages redesign spec §2.3). */
  perPerson: boolean
  cells: Cell[]
}

interface Section {
  name: string
  rows: Row[]
}

interface FormModel {
  columns: Column[]
  /** Two named columns, rather than the one every single-status year has always had. */
  split: boolean
  sections: Section[]
  /** Every EDITABLE box in render order — what Enter walks, what the diff counts and what
   *  the PUT body is built from. A computed cell is none of those things. */
  flatCells: Cell[]
  /** Every cell, computed ones included, in render order — the sheet's own column, which a
   *  positional paste has to line up against slot for slot. */
  allCells: Cell[]
}

/** The accessible name of one box. Two boxes carry the same item label, so they need more. */
function cellLabel(cell: Cell): string {
  return cell.personName === null ? cell.itemLabel : `${cell.itemLabel} — ${cell.personName}`
}

/** "Me"/"Partner" only when the roster carries no usable name for that column. */
function columnName(person: TaxPersonOut, index: number): string {
  const named = person.name.trim()
  if (named !== '') return named
  return index === 0 ? 'Me' : 'Partner'
}

/**
 * WHICH column a payload item addresses: its own person on a split year, the one unqualified
 * column otherwise. The GET's items and the preview's answer are read by the same rule, so a
 * preview figure can never land on a cell the GET would have spelled differently.
 */
function ownerOf(personId: number | null, split: boolean): number | null {
  return split && personId !== null ? personId : null
}

/** The id of the cell an item addresses, once its owner is resolved. */
function cellIdOf(key: string, owner: number | null): string {
  return owner === null ? key : `${key}:${owner}`
}

/**
 * One item's box. The server already narrowed the payload to the columns THIS year shows and
 * stamped each item with its `person_id`, so the only decision left here is whether to
 * QUALIFY it: with a single column — a year the household was not married at the end of, or a
 * roster-less database — the id stays the bare key and the write stays unqualified, which is
 * what keeps that year's DOM, paste targets and PUT body identical to today's.
 */
function cellOf(item: TaxInputItemOut, names: Map<number, string>, split: boolean): Cell {
  const personId = ownerOf(item.person_id, split)
  return {
    id: cellIdOf(item.key, personId),
    key: item.key,
    unit: item.unit,
    personId,
    itemLabel: item.label,
    personName: personId === null ? null : (names.get(personId) ?? null),
    computed: item.is_derived,
    value: item.value,
    suggested: item.suggested,
  }
}

/**
 * A section's items grouped into lines. The payload repeats a per-person key once per column
 * (adjacent, primary first), and a household key exactly once — so grouping by key on first
 * appearance preserves the server's order in both directions.
 */
function rowsOf(section: TaxInputSectionOut, names: Map<number, string>, split: boolean): Row[] {
  const rows: Row[] = []
  const byKey = new Map<string, Row>()
  for (const item of section.items) {
    let row = byKey.get(item.key)
    if (row === undefined) {
      row = {
        key: item.key,
        label: item.label,
        computed: item.is_derived,
        formula: item.formula,
        perPerson: item.is_per_person,
        cells: [],
      }
      byKey.set(item.key, row)
      rows.push(row)
    }
    row.cells.push(cellOf(item, names, split))
  }
  return rows
}

function modelOf(inputs: TaxInputsOut): FormModel {
  // `people` is the server's own column list, already primary-first and already narrowed —
  // everybody on the roster when the household was married at year-end, MFS years included
  // (2026-12-07 spec §9: the comparison fills both returns from here), the primary alone
  // otherwise. Two boxes therefore need nothing but two columns.
  const columns = inputs.people.map((person, index) => ({
    id: person.id,
    name: columnName(person, index),
  }))
  const split = columns.length >= 2
  const names = new Map(columns.map((column) => [column.id, column.name]))
  const sections = inputs.sections.map((section) => ({
    name: section.section,
    rows: rowsOf(section, names, split),
  }))
  const allCells = sections.flatMap((section) => section.rows.flatMap((row) => row.cells))
  return {
    columns,
    split,
    sections,
    flatCells: allCells.filter((cell) => !cell.computed),
    allCells,
  }
}

function valuesOf(cells: Cell[]): Record<string, string> {
  const values: Record<string, string> = {}
  // A null stored value is a BLANK field, never "0": blank is exactly what unsets it.
  // Everything else arrives in the unit its own box is typed in, so `values` and `baseline`
  // speak one vocabulary and an untouched percent row still diffs as unchanged.
  for (const cell of cells) values[cell.id] = toBox(cell.unit, cell.value)
  return values
}

/**
 * The computed figures, in WIRE units, keyed by the cell that shows them. Kept apart from
 * `values` because these are not entries: nothing diffs them, nothing saves them, and the
 * only thing that ever writes one is the server — the payload, a preview, or a save echo.
 */
function figuresOf(cells: Cell[]): Record<string, string | null> {
  const figures: Record<string, string | null> = {}
  for (const cell of cells) if (cell.computed) figures[cell.id] = cell.value
  return figures
}

/**
 * A list of (cell, wire value) pairs as the body both writes take. Split by COLUMN: household
 * cells — and every cell of a one-column year — ride the `values` map the server resolves
 * itself (a per-person key with no owner is the primary's); person cells name their row. With
 * no person rows the list is left off entirely, so a one-column year ships EXACTLY the body
 * this form shipped before columns existed. One function for both callers, because a save and
 * a preview that split their cells differently would quietly be asking about different forms.
 */
function bodyOf(entries: Array<[Cell, string | null]>): TaxInputsUpdate {
  const values: Record<string, string | null> = {}
  const rows: TaxInputRowIn[] = []
  for (const [cell, wire] of entries) {
    if (cell.personId === null) values[cell.key] = wire
    else rows.push({ key: cell.key, person_id: cell.personId, value: wire })
  }
  return rows.length === 0 ? { values } : { values, rows }
}

/**
 * The whole form as a PUT body. The preview endpoint takes exactly the save's shape and
 * overlays it on the stored rows, so it has to hear about EVERY editable cell rather than the
 * diff: a cell left out would be read at its stored value, and the totals would follow a form
 * that is no longer on screen. A cell whose text is not a valid entry is left out instead —
 * the server would 422 the whole call over one half-typed number, and the figures would freeze
 * until it was finished. Pure and module-level, so the save echo can build the body its own
 * values will render into and compare the two texts.
 */
function previewBodyOf(cells: Cell[], values: Record<string, string>): TaxInputsUpdate {
  return bodyOf(
    cells.flatMap((cell): Array<[Cell, string | null]> => {
      const text = (values[cell.id] ?? '').trim()
      if (text !== '' && !isEntry(cell.unit, text)) return []
      // Blank rides as null, exactly as it would in a save: the overlay unsets that input
      // for the length of the calculation, because absent is not zero.
      return [[cell, text === '' ? null : toWire(cell.unit, text)]]
    }),
  )
}

export default function InputsForm({
  inputs,
  onSaved,
  onDirtyChange,
}: {
  inputs: TaxInputsOut
  onSaved: (updated: TaxInputsOut) => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  const { columns, split, sections, flatCells, allCells } = modelOf(inputs)
  const draftKey = inputsDraftKey(inputs.year)
  // The Deductions pointer's door (2026-12-07 spec §9): Tax tables, on the YEAR's own status tab.
  // This payload's `filing_status` is the year row's (the server reads it there), so no prop is
  // needed. The page's own params ride along — the year above all, which a bare link would drop —
  // like every door on the page; the hash does not (it addresses an Inputs box).
  const location = useLocation()
  const tablesDoor = new URLSearchParams(location.search)
  tablesDoor.set('section', 'tables')
  tablesDoor.set('status', inputs.filing_status)

  // What the last sitting left unsaved (2026-09-23 spec §W9), read ONCE per mount: restored
  // while the server still returns the values it was typed over, dropped (and said so) once
  // they have changed. A pure read — the write effect below forgets a draft that is not put
  // back, because the boxes then match the server.
  const [resume] = useState(() =>
    resumeDraft(draftKey, valuesOf(flatCells), isStringRecord, sameRecord),
  )
  const [restored, setRestored] = useState(resume.kind === 'restored')
  const [dropped, setDropped] = useState(resume.kind === 'dropped')

  // `values` is what the user sees, `baseline` what the server last confirmed — the PUT
  // body is their diff, so an untouched cell is never sent (sending one blank would DELETE
  // a stored input the user never looked at). Both seed from a useState INITIALIZER, so a
  // prop replacement (the page refetching the same year) cannot overwrite typed work —
  // only a save echo, or a remount on a real year/status switch, re-adopts a baseline. A
  // restored draft seeds `values` alone: it is unsaved work, and the diff says so.
  const [values, setValues] = useState<Record<string, string>>(() =>
    resume.kind === 'restored' ? resume.edited : valuesOf(flatCells),
  )
  const [baseline, setBaseline] = useState<Record<string, string>>(() => valuesOf(flatCells))
  // The computed totals on screen, seeded from the payload and replaced only by the server:
  // a preview answer while typing, the echo when a save lands.
  const [figures, setFigures] = useState<Record<string, string | null>>(() => figuresOf(allCells))
  // A newer payload for this same form — the page painted from its cache, then its fetch
  // landed — re-judges a RESTORED draft on the draft's own terms (§W9; review finding 5): the
  // draft was checked against the values that were on screen, and if the server now returns
  // others, a restore would quietly revert them on the next Save. So they win, and the note
  // says so. Any other prop replacement is ignored, as it always was (typed work is kept).
  // Adjusted during render (the house rule for a prop the state follows — no effect setState).
  const [seenInputs, setSeenInputs] = useState(inputs)
  if (inputs !== seenInputs) {
    setSeenInputs(inputs)
    const fresh = valuesOf(flatCells)
    if (restored && !sameRecord(fresh, baseline)) {
      setValues(fresh)
      setBaseline(fresh)
      setFigures(figuresOf(allCells))
      setRestored(false)
      setDropped(true)
    }
  }
  const [error, setError] = useState<string | null>(null)
  // What the last paste did, narrated for everyone (spec §4.1) — one line, replaced by the
  // next paste and dropped by the save echo. The flashed ids are the cells it wrote.
  const [pasteNote, setPasteNote] = useState<string | null>(null)
  const [flashIds, setFlashIds] = useState<Set<string>>(new Set())
  // Which answer about the computed totals is the current one. Bumped by every preview AND
  // by every save echo, so "is this still the newest thing the server said?" is one
  // comparison — an out-of-order preview and a preview overtaken by a save are the same bug.
  const figureSeq = useRef(0)
  // This render's form, as the wire would carry it. The TEXT is what the preview below is
  // keyed on: two renders that would send the same bytes are the same question, so a blur
  // that only canonicalizes "$216,000" into "216000" asks nothing new.
  const bodyJson = JSON.stringify(previewBodyOf(flatCells, values))
  // The body the figures ON SCREEN describe: the mount seed's, then each landed preview's and
  // each save echo's. A form that still serializes to exactly that already agrees with its
  // figures, so previewing it would spend a request to be told what we were just told — and any
  // other form asks, including one typed (or discarded, §W9) back to the saved values after a
  // preview moved the figures away from them. A ref rather than a one-shot flag, because
  // StrictMode mounts effects twice in dev and a flag would be spent on the first pass and let
  // the second one ask. Seeded from the SERVER's values, not the boxes': a restored draft (§W9)
  // is a form the figures have not been asked about yet.
  const [mountBody] = useState(() => JSON.stringify(previewBodyOf(flatCells, valuesOf(flatCells))))
  const figuresBody = useRef(mountBody)

  const changed: Record<string, string | null> = {}
  const invalid: string[] = []
  const invalidCells: string[] = []
  // A number, but not a WHOLE one, in a count box — its own list because "Enter a number
  // for: Pay periods" would be nonsense advice to someone who just entered 20.5.
  const notWhole: string[] = []
  for (const cell of flatCells) {
    const next = (values[cell.id] ?? '').trim()
    if (next === (baseline[cell.id] ?? '')) continue
    changed[cell.id] = next === '' ? null : next
    // The COLUMN is named too: on a married year two boxes wear the same item label, and
    // "Enter a number for: HSA Contributions" would not say which one.
    if (next === '') continue
    if (!isAmount(next, { expressions: cell.unit === 'money' })) {
      invalid.push(cellLabel(cell))
      invalidCells.push(cell.id)
    } else if (!isWholeCount(cell.unit, next)) {
      notWhole.push(cellLabel(cell))
      invalidCells.push(cell.id)
    }
  }
  const changedCount = Object.keys(changed).length
  const saveState = useSaveState({ dirty: changedCount > 0 })
  const saving = saveState.status === 'saving'

  // The page guards a year switch (and a Retry, and a status flip) with a confirm, so it has
  // to know there is unsaved work here. Reported from an effect rather than from every
  // handler: an edit, an Apply, a blank-out and a save echo all land on the same diff.
  useEffect(() => {
    onDirtyChange?.(changedCount > 0)
  }, [changedCount, onDirtyChange])

  // The draft mirrors "what would be lost" continuously (§W9): written on every edit with the
  // baseline it was typed over, and forgotten the moment the boxes match the server again —
  // after a save, a discard, or typing a value back. No setState here.
  useEffect(() => {
    if (changedCount === 0) clearTaxDraft(draftKey)
    else writeTaxDraft(draftKey, { loaded: baseline, edited: values })
  }, [changedCount, values, baseline, draftKey])

  // A USER edit — a keystroke, an Apply chip, a paste: new work, so a note about a draft that
  // was discarded has said what it had to say (code-quality nit). The form's own writes (a save
  // echo, a discard, a re-judged payload) call setValues directly.
  const edit = (change: (current: Record<string, string>) => Record<string, string>) => {
    setError(null)
    saveState.clearError()
    setDropped(false)
    setValues(change)
  }

  // The restore banner's exit: the saved values back in every box, the draft forgotten. A
  // preview still in flight for the restored boxes is retired; the totals are asked about the
  // saved boxes the way any edit asks.
  const discardRestored = () => {
    setError(null)
    saveState.clearError()
    figureSeq.current += 1
    setValues(baseline)
    setRestored(false)
  }

  // Live totals (spec §1.7): a computed line follows its components as they are typed, and
  // the browser owns no formula — so every edit ASKS what the totals would be. Debounced
  // because a keystroke is not a question, and sequenced because the answers can arrive out
  // of order.
  useEffect(() => {
    if (figuresBody.current === bodyJson) return
    const timer = setTimeout(() => {
      const seq = ++figureSeq.current
      // Parsed back from the very text the effect was keyed on: what was compared is what
      // gets asked, with no second walk of the form to disagree with the first.
      previewTaxInputs(inputs.year, JSON.parse(bodyJson) as TaxInputsUpdate)
        .then((preview) => {
          // Stale, or overtaken by a save echo: the newest answer owns the screen, and an
          // older one describes a form that no longer exists.
          if (seq !== figureSeq.current) return
          figuresBody.current = bodyJson
          setFigures((current) => {
            const next = { ...current }
            for (const item of preview.derived)
              next[cellIdOf(item.key, ownerOf(item.person_id, split))] = item.value
            return next
          })
        })
        .catch(() => {
          // Silent by design: the figures keep the last thing the server said. A preview is
          // a courtesy — the Save path reports real failures, and a banner on every dropped
          // keystroke of a flaky connection would say nothing anyone can act on.
        })
    }, PREVIEW_DEBOUNCE_MS)
    return () => clearTimeout(timer)
    // Keyed on the BODY's text rather than on the values map. An object rebuilt every render
    // would re-arm the debounce on any state change at all (a paste note clearing itself
    // would cost a request), and its identity would also count a canonicalizing blur as a
    // new question. `inputs.year` and `split` cannot move without a remount, so naming them
    // costs nothing and leaves the dep list honest.
  }, [bodyJson, inputs.year, split])

  // The flash is a one-shot: the timer callback clears it, so the effect body itself never
  // sets state (a set here would re-run the effect on its own write).
  useEffect(() => {
    if (flashIds.size === 0) return
    const timer = setTimeout(() => setFlashIds(new Set()), MOTION_MS.flash)
    return () => clearTimeout(timer)
  }, [flashIds])

  const submit = () => {
    if (saving) return
    // "a number", not "a plain number": grouping, "$" and "=" arithmetic are all valid
    // entry now (spec §3.1/§3.2), so the older wording named a stricter rule than this
    // form enforces. Client-local sentences with no server twin, so they are ours to word;
    // the count rule gets its own, because it is asking for something different.
    const problems = [
      invalid.length > 0 ? `Enter a number for: ${invalid.join(', ')}` : '',
      notWhole.length > 0 ? `Enter a whole number of checks for: ${notWhole.join(', ')}` : '',
    ].filter((sentence) => sentence !== '')
    if (problems.length > 0) {
      setError(problems.join(' · '))
      const field = document.getElementById(`tax-input-${invalidCells[0]}`)
      if (field !== null) {
        // Person-qualified ids contain a colon; an attribute selector addresses the actual
        // column without interpreting it as a CSS pseudo-class.
        revealEditor(field.closest<HTMLElement>('.tax-input-row'), `[id="${field.id}"]`)
      }
      return
    }
    if (changedCount === 0) return
    setError(null)
    // The DIFF, through the same column splitter the preview builds its whole-form body
    // with: an untouched cell is never sent, because sending one blank would DELETE a stored
    // input the user never looked at.
    void saveState.run(() => putTaxInputs(
      inputs.year,
      bodyOf(
        flatCells.flatMap((cell): Array<[Cell, string | null]> => {
          // A changed cell is a string or an explicit null (blanked); undefined = untouched.
          const text = changed[cell.id]
          if (text === undefined) return []
          // The wire gets CANONICAL text, the on-screen diff above keeps counting the raw: a
          // save reached without a blur (Ctrl+Enter, a jsdom click) must not ship "$1,600"
          // or "=1200+400" to a Decimal column.
          return [[cell, text === null ? null : toWire(cell.unit, text)]]
        }),
      ),
    )
      .then((echo) => {
        // The echo is authoritative (4dp, fresh suggestions, and the totals recomputed from
        // what was just stored): adopt it as the shown value, the new baseline and the
        // figures, so a second save sends nothing. Bumping the sequence retires any preview
        // still in flight — it is an answer about a form the server has since been told
        // about — and adopting the body the echo's own values serialize to stops the echo's
        // write from asking the same question again.
        const { flatCells: echoCells, allCells: echoAll } = modelOf(echo)
        const echoValues = valuesOf(echoCells)
        figureSeq.current += 1
        figuresBody.current = JSON.stringify(previewBodyOf(echoCells, echoValues))
        setFigures(figuresOf(echoAll))
        setValues(echoValues)
        setBaseline(valuesOf(echoCells))
        // The note described a pending fill that the echo just replaced — it would be
        // narrating values that are no longer on screen.
        setPasteNote(null)
        // Saved: nothing restored is unsaved any more, and a dropped draft is history.
        setRestored(false)
        setDropped(false)
        onSaved(echo)
      })
    )
  }

  // Range paste (spec §4.1): this FORM owns the values record, so the scope container does
  // the filling — an AmountInput cannot write its siblings. A single-cell clipboard
  // classifies as null and falls through to native insertion, which the tolerant parse
  // already handles. Pasted text lands RAW, exactly as if typed: garbage shows the standard
  // .invalid, and canonicalAmount at the wire boundary is still what the server sees.
  const handlePaste = (e: ClipboardEvent<HTMLFormElement>) => {
    const plan = classifyPaste(e.clipboardData.getData('text/plain'))
    if (plan === null) return
    e.preventDefault()
    const target = (e.target as HTMLElement).closest<HTMLInputElement>('input[data-entry-cell]')
    const targetCell =
      target === null
        ? null
        : (allCells.find((cell) => `tax-input-${cell.id}` === target.id) ?? null)
    // The COLUMN a paste fills: the cells that share the pasted-into cell's person. A sheet
    // column is ONE person's numbers, so a paste into their box must walk THEIR rows and skip
    // the other column entirely. With no resolvable target (a paste onto the card rather than
    // into a box) the whole rendered order is the target, as it always was — and on a
    // one-column year every cell has a null person, so the two are the same list.
    //
    // COMPUTED cells are in this list (spec §1.7). The clipboard came from a sheet whose grey
    // cells occupy those rows, so the slots have to line up one for one; leaving them out
    // would shift every value below a total onto the wrong line.
    const column =
      targetCell === null
        ? allCells
        : allCells.filter((cell) => cell.personId === targetCell.personId)
    const fills: Record<string, string> = {}
    const flashed = new Set<string>()
    const unmatched: string[] = []
    let overflow = 0
    // An empty pasted cell SKIPS its target instead of blanking it: a blank here is the
    // wire's "unset this input", and a stray trailing tab must never delete a stored value.
    let blank = 0
    // Values that landed on a computed line. Counted rather than dropped in silence: the
    // grey cells travel with any copied sheet column, and a value that just vanished would
    // read like the paste lost it.
    let computedSkipped = 0
    // How many cells this paste could have reached — the denominator of the note below.
    // EDITABLE ones only: a computed cell is a slot to step over, never a target.
    let reachable = column.filter((cell) => !cell.computed).length
    if (plan.mode === 'positional') {
      // Fill from the pasted-into cell onward, down the column — across section boundaries,
      // the way Enter walks it.
      const startAt = targetCell === null ? 0 : Math.max(0, column.indexOf(targetCell))
      plan.values.forEach((value, i) => {
        const slot = startAt + i
        if (slot >= column.length) {
          overflow += 1
          return
        }
        // The slot is consumed whatever is in it — a skipped blank, and a total nobody may
        // write, must not shift the rest of the column up a row.
        if (column[slot].computed) {
          computedSkipped += 1
          return
        }
        if (value === '') {
          blank += 1
          return
        }
        fills[column[slot].id] = value
        flashed.add(column[slot].id)
      })
    } else {
      // Keyed paste matches the pasted-into COLUMN first, then the household rows — which are
      // unambiguous, one cell per key — so a mixed block dropped into a person's column fills
      // their per-person lines and the shared ones, and never the other person's. On a
      // one-column year both lists are the same cells, so the dedupe leaves exactly the flat
      // list this form matched against before columns existed.
      const seen = new Set<string>()
      const candidates = [...column, ...allCells.filter((cell) => cell.personId === null)].filter(
        (cell) => {
          if (seen.has(cell.id)) return false
          seen.add(cell.id)
          return true
        },
      )
      reachable = candidates.filter((cell) => !cell.computed).length
      // matchLabel keys on numeric ids, so the INDEX into candidates serves as one.
      const labelled = candidates.map((cell, i) => ({ id: i, name: cell.itemLabel }))
      for (const { label, value } of plan.rows) {
        const index = matchLabel(labelled, label)
        if (index === null) {
          unmatched.push(label)
        } else if (candidates[index].computed) {
          // Matched, and still not filled. Computed rows stay MATCHABLE so a line naming one
          // is answered by its own row rather than fuzzy-matching a neighbour, and it is
          // counted as skipped rather than unmatched: the label was right, the cell is
          // simply not one anybody may write.
          computedSkipped += 1
        } else if (value === '') {
          blank += 1
        } else {
          fills[candidates[index].id] = value
          flashed.add(candidates[index].id)
        }
      }
      overflow = plan.skipped
    }
    if (Object.keys(fills).length > 0) edit((current) => ({ ...current, ...fills }))
    setFlashIds(flashed)
    const parts = [`Pasted ${Object.keys(fills).length} of ${reachable} values`]
    if (unmatched.length > 0) {
      const shown = unmatched.slice(0, 4).join(', ')
      const more = unmatched.length > 4 ? `, +${unmatched.length - 4} more` : ''
      parts.push(`${unmatched.length} unmatched: ${shown}${more}`)
    }
    if (overflow > 0) parts.push(`${overflow} value${overflow === 1 ? '' : 's'} didn't fit`)
    if (blank > 0) parts.push(`${blank} blank${blank === 1 ? '' : 's'} skipped`)
    if (computedSkipped > 0)
      parts.push(`${computedSkipped} computed cell${computedSkipped === 1 ? '' : 's'} skipped`)
    setPasteNote(parts.join(' · '))
  }

  // ── The cards (2026-12-08 input pages redesign spec §2) ──────────────────────────────────────
  // Presentation only: every helper below draws cells the model already has, with the ids, names,
  // classes and handlers the flat grid gave them.

  // The id of a line's note when a screen reader needs it read: only a note written to CORRECT its
  // card (inputGroups' overrideNote — the QBI line's "not part of the itemized total"). An aside lifted
  // from the server label is already in its box's name, and describing the box with it would read it
  // twice. `tax-note-…`, outside the `tax-input-` id space, which names the cells alone.
  const noteIdOf = (row: Row) =>
    !row.computed && overrideNote(row.key) !== null ? `tax-note-${row.key}` : undefined

  // One cell: the server's figure on a computed line, a box on an entry line. A household line on
  // a married year takes both person tracks rather than leaving a hole under one name.
  const cellNode = (row: Row, cell: Cell) => {
    const wide = split && row.cells.length === 1 ? 'tax-input-wide' : ''
    if (cell.computed) {
      // The server's figure and nothing else: the payload's, then whatever the last preview or
      // save echo replaced it with. An <output> in the box's own track and metrics; its title says
      // where the number comes from AND where to change it, because it cannot answer an edit.
      const figure = figures[cell.id] ?? null
      return (
        <output
          key={cell.id}
          id={`tax-input-${cell.id}`}
          className={`tax-computed${wide === '' ? '' : ` ${wide}`}`}
          aria-label={`${cellLabel(cell)} (computed)`}
          title={row.formula === null ? undefined : `${row.formula} — edit the components`}
        >
          {figure === null ? NO_FIGURE : figureText(cell.unit, figure)}
        </output>
      )
    }
    const value = values[cell.id] ?? ''
    const classes = [
      value.trim() !== '' && !isEntry(cell.unit, value) ? 'invalid' : '',
      flashIds.has(cell.id) ? 'pasted-flash' : '',
      wide,
    ]
      .filter((name) => name !== '')
      .join(' ')
    return (
      <AmountInput
        key={cell.id}
        id={`tax-input-${cell.id}`}
        // Every box names itself with the FULL server label (with its person on a married year), so
        // the shortened visible label never becomes its accessible name (spec §2.4) — and the
        // visible text stays contained in it (WCAG 2.5.3). A note written to correct its card is
        // its description: extra to the name, never part of it.
        aria-label={cellLabel(cell)}
        aria-describedby={noteIdOf(row)}
        className={classes === '' ? undefined : classes}
        kind={UNIT_KINDS[cell.unit]}
        value={value}
        onValueChange={(next) => edit((current) => ({ ...current, [cell.id]: next }))}
      />
    )
  }

  // The line's offer, or nothing. The chip belongs to ONE cell: derived suggestions are the
  // primary person's (design §5.3), and the columns are ordered primary-first. A computed line has
  // no chip — the server sends it no suggestion, because there is nothing an Apply could write.
  const chipNode = (row: Row) => {
    if (row.computed) return null
    const suggestionCell = row.cells[0]
    const shown = values[suggestionCell.id] ?? ''
    // What Apply would write: the suggestion in BOX units, so a percent row whose stored 0.9753 is
    // showing as 97.53 is not offered its own value back.
    const applies =
      suggestionCell.suggested === null ? null : toBox(suggestionCell.unit, suggestionCell.suggested)
    // The salary chip is the paycheck profile's offer, offered only when the STORED salary differs
    // from it (2026-09-23 spec §W4) — numeric, because the two arrive at different quanta.
    const storedMatches =
      row.key === SALARY_KEY &&
      suggestionCell.suggested !== null &&
      suggestionCell.value !== null &&
      Number(suggestionCell.value) === Number(suggestionCell.suggested)
    if (suggestionCell.suggested === null || applies === shown || storedMatches) return null
    // On a line of its own under the row (spec §2.3): a chip appearing mid-keystroke may push the
    // rows BELOW down, but never moves the box being typed into.
    return (
      <span className="tax-suggestion">
        <SuggestionChip
          word="suggested"
          figure={figureText(suggestionCell.unit, suggestionCell.suggested)}
          label={row.label}
          onApply={() => edit((current) => ({ ...current, [suggestionCell.id]: applies ?? '' }))}
        />
      </span>
    )
  }

  // The line's name: its short label (spec §2.4), the full server label on hover. One box: a real
  // <label> pointing at it. Two boxes, or a computed figure (whose own name says "(computed)"):
  // plain text — each box names itself, and a <label> on an output would hand a query looking for a
  // box the bare label back.
  const nameNode = (row: Row) => {
    const { text } = shortLabel(row.key, row.label)
    return row.cells.length === 1 && !row.computed ? (
      <label htmlFor={`tax-input-${row.cells[0].id}`} title={row.label}>
        {text}
      </label>
    ) : (
      <span className="tax-input-name" title={row.label}>
        {text}
      </span>
    )
  }

  // One line: its name, the note under it — a computed line's formula, or the server label's own
  // aside — its box(es) or figure(s), and its chip.
  const rowNode = (row: Row) => {
    const note = row.computed ? row.formula : shortLabel(row.key, row.label).note
    return (
      <div key={row.key} className="tax-input-row">
        <span className="tax-input-label">{nameNode(row)}</span>
        {note !== null && (
          <span className="tax-input-note" id={noteIdOf(row)}>
            {note}
          </span>
        )}
        {row.cells.map((cell) => cellNode(row, cell))}
        {chipNode(row)}
      </div>
    )
  }

  // One card (spec §2.3): the head (the title, and in the value tracks the line's own box, the
  // people, or "Household"), the note, the lines, and a totalled card's Total at the foot.
  const cardNode = (card: Card<Row>) => {
    // A single-entry card is headed by its line — when the line is ONE box. A per-person line on a
    // married year has two, which need the names over them, so that card (only a server reorder
    // makes one) is drawn like any other, its line under its head.
    const lead = card.kind === 'single' && card.rows[0].cells.length === 1 ? card.rows[0] : null
    const note = card.kind === 'single' && lead === null ? null : card.note
    const total = card.total
    const perPerson = card.rows.some((row) => row.perPerson) || total?.perPerson === true
    return (
      <div key={card.key} className={`form-card tax-card${split ? ' is-split' : ''}`} data-tax-card={card.key}>
        {/* The head of a single-entry card is its line, so it is a .tax-input-row too: revealEditor
            and the #tax-input-… deep link's flash find a box's line by that class. */}
        <div className={lead === null ? 'tax-card-head' : 'tax-card-head tax-input-row'}>
          <h4 className="form-card-title">
            {lead !== null ? nameNode(lead) : (card.title ?? shortLabel(card.rows[0].key, card.rows[0].label).text)}
          </h4>
          {lead !== null
            ? lead.cells.map((cell) => cellNode(lead, cell))
            : split &&
              // aria-hidden: every box already carries its person (or none) in its own accessible
              // name, and announcing the head again would double every line.
              (perPerson ? (
                columns.map((column) => (
                  <span key={column.id} className="tax-input-person" aria-hidden="true">
                    {column.name}
                  </span>
                ))
              ) : (
                <span className="tax-input-person tax-input-household" aria-hidden="true">
                  Household
                </span>
              ))}
          {note !== null && (
            // A single-entry card's note is its line's: the id its box is described by, if any.
            <p className="form-card-note" id={lead === null ? undefined : noteIdOf(lead)}>
              {note}
            </p>
          )}
          {lead !== null && chipNode(lead)}
        </div>
        {lead === null && card.rows.map(rowNode)}
        {total !== null && (
          // The card's result: the derived key's own <output>s (same ids, names and titles), moved
          // from the top of the block to its foot. Its MODEL slot does not move — a positional paste
          // still counts it where the sheet's grey cell is.
          <div className="tax-input-row tax-total-row">
            <span className="tax-input-label">
              <span className="tax-input-name">Total</span>
            </span>
            {total.cells.map((cell) => cellNode(total, cell))}
          </div>
        )}
      </div>
    )
  }

  return (
    <section className="card tax-inputs">
      <h2 className="eyebrow">
        Tax inputs — {inputs.year}
        {/* The sheet's white/grey split is no longer the distinction that matters: a grey
            cell is now a COMPUTED line rather than an offer, so the copy names the two kinds
            of row the form actually has (2026-09-11 spec §1.7). */}
        <InfoHint text="The year&apos;s income and deduction line items. Computed lines total their components as you type; grey chips are offers you apply." />
      </h2>
      {/* The entry rules, above the cards they govern (2026-12-08 input pages redesign spec §2.1). */}
      <p className="drill-hint form-rules">
        Stored values feed the engine; computed lines follow their components. Clearing a
        field unsets that input. Enter the whole year’s figures, including paychecks and vests
        still to come.
      </p>
      {/* A married year with one column is a roster missing its second person: since
          2026-12-07 (spec §9) the columns list everyone once the household was married on Dec 31 —
          MFS years too, the comparison fills both returns from here — so the hint asks that YEAR
          fact, not the stored status (review M6): a year stored Single before the marriage date
          was entered still wants two columns, and one stored married whose date falls after it
          keeps its one column by design. A payload without the fact leaves the status to stand in. */}
      {(inputs.married_at_year_end ?? inputs.filing_status !== 'single') && !split && (
        <p className="drill-hint">
          One column: add the second person in Settings → Household to split the per-person
          lines (salary, W-2, 401k, HSA, pre-tax deductions) into two. Until then these values
          are stored against the primary person.
        </p>
      )}
      {/* Advisory, never an error: nothing failed — work was preserved (the wizard's draft
          note). Only while it is still unsaved work: typed back to the saved values, there is
          nothing restored left to discard. */}
      {restored && changedCount > 0 && (
        <div className="tax-draft-note" role="status">
          <span>Restored unsaved tax inputs for {inputs.year} — they are not saved yet.</span>
          <button type="button" className="button" onClick={discardRestored}>
            Discard restored entries
          </button>
        </div>
      )}
      {dropped && (
        <p className="tax-draft-note" role="status">
          Unsaved tax inputs for {inputs.year} were discarded: the saved values changed since you
          typed them.
        </p>
      )}
      {/* One entry scope for every cell the server sent: Enter/ArrowDown walks the column
          across section boundaries, and from the last cell lands on Save — so Enter here
          ADVANCES rather than submitting, and Ctrl+Enter is what saves (spec §3.4). */}
      <form
        data-entry-scope=""
        onPaste={handlePaste}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {sections.map((section) => {
          // The section's cards (spec §2.2) in two contiguous stacks, balanced on the cards'
          // estimated heights (§2.6). The split depends only on the model, which is fixed for the
          // year, so it never moves while typing.
          const cards = cardsOf(section.rows)
          const at = balancedSplit(cards.map(cardWeight), CARD_GAP)
          return (
            <div key={section.name} className="form-section">
              <h3 className="form-section-title">{sectionLabel(section.name)}</h3>
              {section.name === 'deductions' && (
                // The three published deduction rows left this form (2026-12-07 spec §9): they
                // depend on filing status, so each status' tab in Tax tables holds its own.
                <p className="drill-hint">
                  Standard deductions and exemption credits depend on filing status. Set them in{' '}
                  <Link to={{ pathname: '/taxes', search: `?${tablesDoor.toString()}` }} preventScrollReset>
                    Tax tables
                  </Link>
                  .
                </p>
              )}
              <div className="form-columns">
                <div className="form-column">{cards.slice(0, at).map(cardNode)}</div>
                {at < cards.length && <div className="form-column">{cards.slice(at).map(cardNode)}</div>}
              </div>
            </div>
          )
        })}
        {pasteNote && (
          <p className="drill-hint" role="status" aria-live="polite">
            {pasteNote}
          </p>
        )}
        {/* The save bar rides the viewport bottom while the form scrolls (2026-09-13 polish spec
            §12; audit W5: Save sat 1,842px under the first field). Count · Save · shortcut — the
            shortcut only while there is something it would save. `entry-footer` is the wizard's
            class NAME on purpose: panels.css exempts a card holding it from the reveal transform,
            which is what lets position: sticky work inside it (taxes.css carries its own copy of
            the rule — never an import of the wizard's sheet). */}
        <div className={`tax-form-actions entry-footer${changedCount > 0 ? ' is-dirty' : ''}`}>
          <FeedBanner error={error ?? saveState.error} />
          <span className="drill-hint" role={saveState.status === 'saved' || saving ? 'status' : undefined}>
            {saveState.status === 'saved'
              ? 'Saved just now'
              : saving ? 'Saving…'
              : changedCount === 0
              ? 'No changes yet'
              : `${changedCount} change${changedCount === 1 ? '' : 's'} to save`}
          </span>
          {/* No aria-label on the span: naming a generic role is prohibited, and the two <kbd>s
              already read as "Ctrl+Enter" (2026-09-13 review round). */}
          {changedCount > 0 && (
            <span className="drill-hint tax-save-shortcut">
              <kbd>Ctrl</kbd>+<kbd>Enter</kbd>
            </span>
          )}
          <SaveButton
            state={saveState}
            type="submit"
            data-entry-primary=""
            className="button button-primary"
          >
            Save inputs
          </SaveButton>
        </div>
      </form>
    </section>
  )
}
