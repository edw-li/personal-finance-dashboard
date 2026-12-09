/**
 * Taxes → Inputs as cards (2026-12-08 input pages redesign spec §2.2): which card each tax key
 * belongs to, the label a line SHOWS, and each card's estimated height for the two-stack split.
 * Presentation only — the form model's CELLS and their order (InputsForm's modelOf) are untouched: a
 * line only gained the per-person flag a card's head reads, and a section lost the person-header flag
 * the cards replaced. The cards are built by walking a section's rows in the SERVER's order, so the
 * boxes on screen always read in the model's order: the Enter walk and a positional paste agree with
 * what the eye sees.
 */

/** What a card needs of a line: the form's Row satisfies it. */
export interface CardRow {
  key: string
  label: string
  computed: boolean
  formula: string | null
}

/** One entry of the map. A totalled card names its total; a titled card names its title. */
export interface CardDef {
  id: string
  /** The server section the card lives in — a check the tests make, never a placement rule. */
  section: string
  title?: string
  note?: string
  /** The derived key whose figure closes the card (spec §2.3's Total row). */
  total?: string
  keys: readonly string[]
}

/**
 * The map (spec §2.2's table), in the server's own order. A key's card never moves it: a key whose
 * server section or order differs from this map's renders where the server put it, and splits its
 * card around it (cardsOf).
 */
export const CARD_DEFS: readonly CardDef[] = [
  {
    id: 'salary',
    section: 'ordinary_income',
    title: 'Salary',
    note: 'Base pay for the whole year — the paycheck lines below it are computed from it.',
    keys: ['annual_salary', 'gross_paycheck', 'pay_periods', 'latest_w2_income'],
  },
  {
    id: 'other_w2',
    section: 'ordinary_income',
    total: 'other_w2_income',
    keys: [
      'other_w2_income', 'w2_stock_rsus_sold', 'w2_bonuses', 'w2_salary_checkpoint',
      'w2_espp_sale_component', 'w2_employer_hsa', 'w2_other',
    ],
  },
  {
    id: 'withholding',
    section: 'ordinary_income',
    title: 'W-2 withholding',
    note: 'Read by Will I owe? only — the tax itself never uses them.',
    keys: ['w2_fed_withholding', 'w2_state_withholding', 'w2_bonus_withholding'],
  },
  { id: 'stcg', section: 'ordinary_income', total: 'stcg_total', keys: ['stcg_total', 'stcg_standard', 'stcg_espp_component'] },
  {
    id: 'unqualified_dividends',
    section: 'ordinary_income',
    total: 'unqualified_dividends',
    keys: ['unqualified_dividends', 'unq_div_us_treasuries_etf', 'unq_div_state_exempt_pct', 'unq_div_other'],
  },
  { id: 'interest', section: 'ordinary_income', total: 'interest_total', keys: ['interest_total', 'interest_standard', 'interest_us_treasuries'] },
  { id: 'other_income', section: 'ordinary_income', keys: ['other_income_1099'] },
  {
    id: 'retirement',
    section: 'deductions',
    title: 'Retirement & HSA',
    note: 'Pre-tax payroll contributions for the whole year.',
    keys: ['trad_401k_contributions', 'hsa_contributions', 'hsa_contributions_employer'],
  },
  { id: 'capital_loss', section: 'deductions', keys: ['capital_loss_deductions'] },
  {
    id: 'other_pretax',
    section: 'deductions',
    total: 'other_pretax_deductions',
    keys: ['other_pretax_deductions', 'pretax_dental', 'pretax_vision'],
  },
  {
    id: 'itemized',
    section: 'deductions',
    total: 'itemized_deduction',
    keys: [
      'itemized_deduction', 'itemized_salt', 'itemized_donations', 'itemized_vehicle_reg',
      'itemized_sec199a_div', 'itemized_other',
    ],
  },
  { id: 'ltcg', section: 'capital_gains', total: 'ltcg_total', keys: ['ltcg_total', 'ltcg_brokerage', 'ltcg_espp_component'] },
  { id: 'qualified', section: 'capital_gains', title: 'Qualified dividends & other gains', keys: ['qualified_dividends', 'other_capital_gains'] },
]

const DEF_OF = new Map<string, CardDef>(CARD_DEFS.flatMap((def) => def.keys.map((key) => [key, def] as const)))

/**
 * One card as drawn (spec §2.3):
 * - `totalled`: headed by a derived key's label and formula, its figure on a Total row at the foot;
 * - `titled`: the map's title and note;
 * - `single`: one entry line that heads the card itself (title null — the line's label is the title);
 * - `other`: "Other lines" — keys the map does not know, or a known run with neither its title nor
 *   its computed total (only a server reorder, or a total's key arriving editable, makes one).
 */
export interface Card<R extends CardRow> {
  /** Unique within the section: the def's id, then `${id}-2`, `${id}-3`… for later runs of it. */
  key: string
  /** The def's id, or 'other' for keys the map does not know. */
  id: string
  kind: 'totalled' | 'titled' | 'single' | 'other'
  title: string | null
  note: string | null
  /** The lines under the head, in the server's order — a totalled card's total is not among them. */
  rows: R[]
  total: R | null
}

/**
 * A section's rows as cards. A row joins the card its key maps to, and a NEW card starts whenever
 * the mapped card changes — so nothing is ever reordered, and a key the server moved splits its card
 * around it rather than being pulled back into it.
 */
export function cardsOf<R extends CardRow>(rows: readonly R[]): Card<R>[] {
  const runs: { def: CardDef | null; rows: R[] }[] = []
  for (const row of rows) {
    const def = DEF_OF.get(row.key) ?? null
    const last = runs.at(-1)
    if (last !== undefined && last.def === def) last.rows.push(row)
    else runs.push({ def, rows: [row] })
  }
  const seen = new Map<string, number>()
  return runs.map(({ def, rows: run }): Card<R> => {
    const id = def?.id ?? 'other'
    const n = (seen.get(id) ?? 0) + 1
    seen.set(id, n)
    const key = n === 1 ? id : `${id}-${n}`
    const totalKey = def?.total
    // A total is the SERVER's figure, so only a computed line closes a card. A line under a total's
    // key that arrived editable stays a line where the server put it: drawn at the foot as "Total",
    // its box would lead the Enter walk (DOM order) one way and a positional paste (model order,
    // which keeps it first) the other.
    const total = totalKey === undefined ? undefined : run.find((row) => row.key === totalKey && row.computed)
    if (total !== undefined) {
      return { key, id, kind: 'totalled', title: total.label, note: total.formula, rows: run.filter((row) => row !== total), total }
    }
    if (def?.title !== undefined) {
      return { key, id, kind: 'titled', title: def.title, note: def.note ?? null, rows: run, total: null }
    }
    if (def !== null && run.length === 1 && !run[0].computed) {
      return { key, id, kind: 'single', title: null, note: shortLabel(run[0].key, run[0].label).note, rows: run, total: null }
    }
    return { key, id, kind: 'other', title: 'Other lines', note: null, rows: run, total: null }
  })
}

// The prefixes a card's title already says (spec §2.4): one is stripped, never two.
const PREFIXES = ['W2: ', 'W-2: ', 'STCG: ', 'LTCG: ', 'Unq Div: ', 'Interest: ', 'Pre-tax: ', 'Itemized: ']

// A trailing parenthetical with a space in it is an aside ("(actual, optional)"); without one it is
// part of the name ("(Employer)", "(%)").
const TRAILING_NOTE = /^(.*\S)\s*\(([^()]*\s[^()]*)\)$/

// The one note the server label cannot give: grouped under Itemized Deduction, the QBI line would
// read as a term of its sum, and the engine adds it to the federal deduction on its own
// (fed_deduction = deduction_amount + itemized_sec199a_div).
const NOTE_OVERRIDES: Readonly<Partial<Record<string, string>>> = {
  itemized_sec199a_div:
    '20% of qualified REIT/PTP dividends — added to the federal deduction on its own, not part of the itemized total',
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * What a line SHOWS (spec §2.4). The server label stays the source, and stays every box's accessible
 * name: this is only the visible text — one prefix stripped, a spaced trailing parenthetical moved to
 * the note, the first letter upper-cased.
 */
export function shortLabel(key: string, label: string): { text: string; note: string | null } {
  const prefix = PREFIXES.find((candidate) => label.startsWith(candidate))
  const stripped = prefix === undefined ? label : label.slice(prefix.length)
  const parts = TRAILING_NOTE.exec(stripped)
  return {
    text: capitalized(parts === null ? stripped : parts[1]),
    note: NOTE_OVERRIDES[key] ?? (parts === null ? null : capitalized(parts[2])),
  }
}

/**
 * The note written to CORRECT a line's card (NOTE_OVERRIDES), or null. An aside lifted from the
 * server label is already in its box's accessible name — the full label — but this one is said
 * nowhere else, so InputsForm hands it to a screen reader as the box's description.
 */
export function overrideNote(key: string): string | null {
  return NOTE_OVERRIDES[key] ?? null
}

// A card's parts, in pixels at the comfortable density at 1440: a card's padding and title line; its
// note; the extra height of a head that holds a box; an entry row; an in-place computed row; a row's
// second line; the Total row with its divider. An estimate, not a measurement: it only has to choose
// the split the measured heights would — and it does. Calibrated in Edge on the production data,
// read-only (2026-12-08; spec §2.6, as bracketColumns.ts was): both years, both densities, 1440 and
// 1280 — every section's split on these weights matched its split on the cards' measured heights,
// 24 of 24, each card measuring 0.80–1.07 of its weight at comfortable and 0.72–0.94 at compact. So
// the first estimates stand.
const CARD = 62
const NOTE = 22
const HEAD_BOX = 14
const ROW = 38
const COMPUTED = 38
const ROW_NOTE = 18
const TOTAL = 48

/** The 1rem between two cards in a stack (panels.css .form-column): each stack is charged its own. */
export const CARD_GAP = 16

/** What a card shows, counted — the inputs of its weight. */
export interface CardShape {
  note: boolean
  /** A single-entry card's head holds its box, so the head is box-tall. */
  boxHead: boolean
  entries: number
  computed: number
  rowNotes: number
  total: boolean
}

export function cardShape(card: Card<CardRow>): CardShape {
  // A single-entry card's line IS its head: no line is drawn under it.
  const lines = card.kind === 'single' ? [] : card.rows
  return {
    note: card.note !== null,
    boxHead: card.kind === 'single',
    entries: lines.filter((row) => !row.computed).length,
    computed: lines.filter((row) => row.computed).length,
    rowNotes: lines.filter((row) => (row.computed ? row.formula !== null : shortLabel(row.key, row.label).note !== null)).length,
    total: card.total !== null,
  }
}

/** A card's estimated height (spec §2.6): what balancedSplit weighs. Fixed per year — it never moves while typing. */
export function cardWeight(card: Card<CardRow>): number {
  const shape = cardShape(card)
  return (
    CARD +
    (shape.note ? NOTE : 0) +
    (shape.boxHead ? HEAD_BOX : 0) +
    ROW * shape.entries +
    COMPUTED * shape.computed +
    ROW_NOTE * shape.rowNotes +
    (shape.total ? TOTAL : 0)
  )
}
