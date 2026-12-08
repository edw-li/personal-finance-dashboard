// The Filing status view's words (2026-12-07 filing-status spec §12): the headline, the tiles,
// the table's cells, the doors and the notes are pure functions of the server's comparison,
// tested without a DOM (filingComparison.test.ts). Money is the server's 2dp strings rendered
// verbatim (global rule 9): the browser's only arithmetic is the sign of a difference.
import { FILING_STATUSES, FILING_STATUS_LABELS, jurisdictionLabel } from '../../api/taxes'
import type {
  ComparisonLines,
  ComparisonReturn,
  ComparisonScenario,
  FilingComparison,
  FilingStatus,
} from '../../types/api'
import { formatCurrency, formatCurrencyWhole } from '../../utils/format'

/** Where the marriage date is entered: Settings → Household (the guide's own address for it). */
export const HOUSEHOLD_SETTINGS = '/settings?section=household#household'

/** The breakdown's tax lines, in the spec's row order (§12.3). */
export const LINE_ROWS: readonly { key: keyof ComparisonLines; label: string }[] = [
  { key: 'federal', label: 'Federal income tax' },
  { key: 'capital_gains', label: 'Capital gains tax' },
  { key: 'niit', label: 'Net investment income tax' },
  { key: 'state', label: 'State income tax' },
  { key: 'medicare', label: 'Medicare' },
  { key: 'social_security', label: 'Social Security' },
  { key: 'disability', label: 'State disability (SDI)' },
]

/** The notes under the comparison (§12.5). The view shows them on married years only: all three
 *  are about separate returns, and an unmarried year has no such column. */
export const STANDING_NOTES: readonly string[] = [
  'Household lines (investments, itemized deductions, 1099 income) sit on the primary’s return in the separate columns.',
  'California community-property splitting isn’t modeled. Credits the app doesn’t model (education, dependent care, earned income) are mostly unavailable on separate returns, which would only add to filing jointly’s advantage.',
  'Filing separately can still be right for reasons the app can’t see: medical costs above 7.5% of AGI, income-driven student-loan payments, or keeping tax liabilities separate.',
]

/** The second headline line under a recommendation to file separately (§12.1). */
export const SEPARATE_CAUTION =
  'This doesn’t split community income between your returns as California requires; confirm with a tax preparer before filing separately.'

/** Is this one of the three statuses the app files under? The year's own status arrives as a
 *  plain string (FilingComparisonOut.filing_status: str — an odd stored value is served, not
 *  refused), so it is checked before it is labelled or linked to. */
export function isFilingStatus(status: string): status is FilingStatus {
  return (FILING_STATUSES as readonly string[]).includes(status)
}

/** A status in words; one the app does not know reads as itself, never "undefined". */
export function statusWords(status: string): string {
  return isFilingStatus(status) ? FILING_STATUS_LABELS[status] : status
}

/** A column's title: the reference column is named for what it is, not for its status (§12.2). */
export function scenarioTitle(s: ComparisonScenario): string {
  return s.role === 'reference' ? 'If unmarried' : s.label
}

// "A", "A and B", "A, B and C".
function listOf(items: string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/** What a column lacks, as one phrase ("the Federal and State tables and the deductions &
 *  credits"), or null when it lacks nothing. */
export function missingPieces(s: ComparisonScenario): string | null {
  const pieces: string[] = []
  if (s.tables_missing.length > 0) {
    const names = s.tables_missing.map(jurisdictionLabel)
    pieces.push(`the ${listOf(names)} table${names.length === 1 ? '' : 's'}`)
  }
  if (s.figures_missing.length > 0) pieces.push('the deductions & credits')
  return pieces.length === 0 ? null : pieces.join(' and ')
}

// The sign of a server difference: the one piece of arithmetic the browser does on money.
const sign = (value: string) => Math.sign(Number(value))
const unsigned = (value: string) => value.replace(/^-/, '')

/** The table's Difference cell: signed, with the cents; an em dash where the column takes no
 *  part in the comparison. */
export function differenceText(s: ComparisonScenario): string {
  if (!s.computable || !s.comparable || s.difference === null) return '—'
  return sign(s.difference) > 0 ? `+${formatCurrency(s.difference)}` : formatCurrency(s.difference)
}

/** Does this column carry the Recommended badge? Only a married year's recommended option: an
 *  unmarried year's one column has nothing it is recommended over. */
export function isRecommendedColumn(c: FilingComparison, s: ComparisonScenario): boolean {
  return c.married_at_year_end && s.role === 'option' && c.recommended === s.filing_status
}

/** One headline sentence; `tablesFor` puts a door to that status' Tax tables tab beside it. */
export interface HeadlineLine {
  text: string
  tablesFor?: FilingStatus
}

export interface FilingHeadline {
  lines: HeadlineLine[]
  /** The second line under a recommendation to file separately. */
  caution: string | null
  /** The marriage-date nudge, with its Settings door; `muted` when it is an aside. */
  marriageDate: { text: string; muted: boolean } | null
}

/** The headline (§12.1), composed from the response. */
export function filingHeadline(c: FilingComparison): FilingHeadline {
  if (!c.married_at_year_end) {
    if (c.married_basis === 'marriage_date') {
      return {
        lines: [{ text: `You weren’t married on Dec 31, ${c.year}, so Single is your only filing status.` }],
        caution: null,
        marriageDate: null,
      }
    }
    return {
      lines: [],
      caution: null,
      marriageDate: {
        text: `Married on or before Dec 31, ${c.year}? Set your marriage date in Settings to compare filing jointly and separately.`,
        muted: false,
      },
    }
  }
  const marriageDate =
    c.married_basis === 'filing_status'
      ? { text: `Set your marriage date in Settings to confirm which statuses ${c.year} allows.`, muted: true }
      : null
  const option = (status: FilingStatus) =>
    c.scenarios.find((s) => s.role === 'option' && s.filing_status === status)
  const joint = option('married_joint')
  const separate = option('married_separate')
  if (c.recommended === 'married_joint' && separate !== undefined && separate.difference !== null) {
    const text =
      sign(separate.difference) === 0
        ? `Filing jointly and separately cost the same for ${c.year}, so file jointly.`
        : `File jointly for ${c.year}: ${formatCurrency(separate.difference)} less than filing separately.`
    return { lines: [{ text }], caution: null, marriageDate }
  }
  if (c.recommended === 'married_separate' && joint !== undefined && joint.difference !== null) {
    return {
      lines: [
        { text: `File separately for ${c.year}: ${formatCurrency(joint.difference)} less than filing jointly.` },
      ],
      caution: SEPARATE_CAUTION,
      marriageDate,
    }
  }
  // No recommendation: say what each option needs before it can be compared.
  const lines: HeadlineLine[] = []
  for (const s of c.scenarios) {
    if (s.role !== 'option' || s.comparable) continue
    const what = missingPieces(s)
    if (what !== null) {
      lines.push({ text: `To compare, add ${what} for ${s.label} in Tax tables.`, tablesFor: s.filing_status })
    }
  }
  return { lines, caution: null, marriageDate }
}

/** A door the headline does not already hold: the reference column's, or an unmarried year's. */
export interface TablesDoorLine {
  status: FilingStatus
  text: string
}

export function extraDoors(c: FilingComparison, headline: FilingHeadline): TablesDoorLine[] {
  const named = new Set(headline.lines.map((line) => line.tablesFor))
  const doors: TablesDoorLine[] = []
  for (const s of c.scenarios) {
    const what = missingPieces(s)
    if (what === null) continue
    if (s.role === 'reference') {
      doors.push({
        status: s.filing_status,
        text: `For the If unmarried column, add ${what} for ${FILING_STATUS_LABELS[s.filing_status]} in Tax tables.`,
      })
    } else if (!named.has(s.filing_status)) {
      doors.push({ status: s.filing_status, text: `Add ${what} for ${s.label} in Tax tables.` })
    }
  }
  return doors
}

/** One StatTile per column (§12.2). */
export interface ScenarioTile {
  status: FilingStatus
  reference: boolean
  label: string
  value: string
  /** The reference tile's subtitle, on StatTile's unit line. */
  unit?: string
  delta?: string
  tone?: 'warn'
  badge?: string
}

export function scenarioTiles(c: FilingComparison): ScenarioTile[] {
  const recommendedLabel = c.recommended === null ? null : FILING_STATUS_LABELS[c.recommended]
  return c.scenarios.map((s): ScenarioTile => {
    const missing = !s.computable ? 'Missing tables' : !s.comparable ? 'Missing deductions & credits' : null
    const clauses: string[] = []
    if (missing !== null) {
      clauses.push(missing)
    } else if (
      !(s.role === 'option' && s.filing_status === c.recommended) &&
      s.difference !== null &&
      recommendedLabel !== null
    ) {
      // Whole dollars on a tile (the house tile rule); the table keeps the cents. A cheaper
      // reference says by how much and nothing more: the tile never suggests filing Single.
      const d = sign(s.difference)
      clauses.push(
        d > 0
          ? `+${formatCurrencyWhole(s.difference)} vs. recommended`
          : d < 0
            ? `${formatCurrencyWhole(unsigned(s.difference))} less than ${recommendedLabel}`
            : `Same as ${recommendedLabel}`,
      )
    }
    if (s.is_current) clauses.push(`Your ${c.year} status`)
    return {
      status: s.filing_status,
      reference: s.role === 'reference',
      label: scenarioTitle(s),
      value: formatCurrency(s.total_tax),
      unit: s.role === 'reference' ? `Two Single returns · not an option for ${c.year}` : undefined,
      delta: clauses.length > 0 ? clauses.join(' · ') : undefined,
      tone: missing !== null ? 'warn' : undefined,
      badge: isRecommendedColumn(c, s) ? 'Recommended' : undefined,
    }
  })
}

/** The Deduction row (§12.3). "Both" is a couple's two returns; one return reads its own method,
 *  and a roster of three or more reads "All". */
export function deductionText(s: ComparisonScenario): string {
  if (!s.computable || s.returns.length === 0) return '—'
  if (s.returns.length === 1) return s.returns[0].deduction_method === 'itemized' ? 'Itemized' : 'Standard'
  const all = s.returns.length === 2 ? 'Both' : 'All'
  if (s.deduction_rule === 'both_standard') return `${all} standard`
  if (s.deduction_rule === 'both_itemized') return `${all} itemized`
  return 'Each return’s better one'
}

/** A return's column heading in "Show each return". */
export function returnTitle(s: ComparisonScenario, r: ComparisonReturn): string {
  if (s.filing_status === 'married_joint') return 'Joint return'
  return r.name ?? 'Primary’s return'
}

/** A return's deduction: its method and amount. */
export function returnDeductionText(r: ComparisonReturn): string {
  return `${r.deduction_method === 'itemized' ? 'Itemized' : 'Standard'} · ${formatCurrency(r.deduction_amount)}`
}

/** The Summary's one-line note (§13): a recommendation that differs from the year's status, and
 *  what it saves against the year's own column. Null when the year already follows it, or when
 *  the year's own column was not compared. */
export function cheaperStatus(c: FilingComparison): { status: FilingStatus; saves: string } | null {
  if (c.recommended === null || c.recommended === c.filing_status) return null
  const current = c.scenarios.find((s) => s.is_current)
  if (current === undefined || !current.comparable || current.difference === null) return null
  if (sign(current.difference) <= 0) return null
  return { status: c.recommended, saves: current.difference }
}

/** Scenario notes, each named by its column, in column order and verbatim (§12.3): one per return
 *  whose state line was floored at 0 (on any column, the joint one included) and the capital-loss
 *  clamp on a separate return. */
export function scenarioNotes(c: FilingComparison): string[] {
  return c.scenarios.flatMap((s) => s.notes.map((note) => `${scenarioTitle(s)}: ${note}`))
}

/** The engine's own warnings (spec §11.5: each once across a column's returns), each sentence
 *  once across the columns, named by every column that raised it, in column order. Verbatim,
 *  never reworded — the Summary shows the year's own the same way. These add what only the
 *  comparison runs: a spouse's own missing inputs on the separate returns, and advisories
 *  about one status' tables. */
export function scenarioWarnings(c: FilingComparison): string[] {
  const raisedBy = new Map<string, string[]>()
  for (const s of c.scenarios) {
    for (const warning of s.warnings) {
      const columns = raisedBy.get(warning) ?? []
      if (!columns.includes(scenarioTitle(s))) columns.push(scenarioTitle(s))
      raisedBy.set(warning, columns)
    }
  }
  return Array.from(raisedBy, ([warning, columns]) => `${listOf(columns)}: ${warning}`)
}

/** DEFAULT payroll tables the year's own status lacks (wire 7). Every column walks the year
 *  status' payroll tables, so the line is the same in every column — $0 for anyone without a
 *  table of their own (a person with one still walks it) — and the differences hold. */
export function payrollNote(c: FilingComparison): string | null {
  if (c.payroll_tables_missing.length === 0) return null
  const labels = c.payroll_tables_missing.map(jurisdictionLabel)
  const one = labels.length === 1
  return `No default ${listOf(labels)} table${one ? '' : 's'} for ${c.year} (${statusWords(c.filing_status)}): every column counts ${one ? 'it' : 'them'} as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.`
}
