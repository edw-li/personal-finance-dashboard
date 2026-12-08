// Invented filing-status comparisons (2026-12-07 filing-status spec §11) for the Filing status
// view's tests. Every figure is made up, and they add up: each column's lines sum to its total,
// and its returns sum to it line by line (filingComparison.test.ts checks). Alex and Sam are the
// house test pair; both marriage dates sit far from the years under test.
import type {
  ComparisonLines,
  ComparisonReturn,
  ComparisonScenario,
  FilingComparison,
  FilingStatus,
} from '../types/api'

const LABELS: Record<FilingStatus, string> = {
  single: 'Single',
  married_joint: 'Married filing jointly',
  married_separate: 'Married filing separately',
}

// Social Security and Disability come from the year's own status in every column (spec §11.2),
// so every column carries the same two. Medicare walks each column's own status table; it is
// the same here only to keep the invented figures simple.
const PAYROLL = { medicare: '2900.00', social_security: '12400.00', disability: '2200.00' }

/** The cheaper option's lines: 60,000.00 in all. */
const CHEAPER_LINES: ComparisonLines = {
  federal: '31000.00',
  capital_gains: '0.00',
  niit: '0.00',
  state: '11500.00',
  ...PAYROLL,
}
/** The dearer option's lines: 61,250.00 in all. */
const DEARER_LINES: ComparisonLines = {
  federal: '32000.00',
  capital_gains: '0.00',
  niit: '0.00',
  state: '11750.00',
  ...PAYROLL,
}
/** Two Single returns' lines: 61,550.00 in all. */
const REFERENCE_LINES: ComparisonLines = {
  federal: '32200.00',
  capital_gains: '0.00',
  niit: '0.00',
  state: '11850.00',
  ...PAYROLL,
}

// One person's lines: half the household's Medicare and Social Security each.
function personLines(federal: string, state: string, disability: string): ComparisonLines {
  return {
    federal,
    capital_gains: '0.00',
    niit: '0.00',
    state,
    medicare: '1450.00',
    social_security: '6200.00',
    disability,
  }
}

function personReturn(
  person_id: number | null,
  name: string | null,
  total_tax: string,
  lines: ComparisonLines,
  agi: string,
  deduction_amount: string,
): ComparisonReturn {
  return { person_id, name, total_tax, lines, agi, deduction_method: 'standard', deduction_amount }
}

const JOINT_RETURN = personReturn(null, null, '60000.00', CHEAPER_LINES, '290000.00', '30000.00')

/** Separate returns adding up to DEARER_LINES: 36,250.00 + 25,000.00. */
const SEPARATE_DEARER = [
  personReturn(1, 'Alex', '36250.00', personLines('20000.00', '7000.00', '1600.00'), '180000.00', '15000.00'),
  personReturn(2, 'Sam', '25000.00', personLines('12000.00', '4750.00', '600.00'), '110000.00', '15000.00'),
]
/** Separate returns adding up to CHEAPER_LINES: 35,650.00 + 24,350.00. */
const SEPARATE_CHEAPER = [
  personReturn(1, 'Alex', '35650.00', personLines('19500.00', '6900.00', '1600.00'), '180000.00', '15000.00'),
  personReturn(2, 'Sam', '24350.00', personLines('11500.00', '4600.00', '600.00'), '110000.00', '15000.00'),
]
/** Two Single returns adding up to REFERENCE_LINES: 36,400.00 + 25,150.00. */
const REFERENCE_RETURNS = [
  personReturn(1, 'Alex', '36400.00', personLines('20100.00', '7050.00', '1600.00'), '180000.00', '15000.00'),
  personReturn(2, 'Sam', '25150.00', personLines('12100.00', '4800.00', '600.00'), '110000.00', '15000.00'),
]

/** One column with nothing missing and nothing computed yet; `over` fills it in. */
export function filingScenario(
  status: FilingStatus,
  over: Partial<ComparisonScenario> = {},
): ComparisonScenario {
  return {
    filing_status: status,
    label: LABELS[status],
    role: 'option',
    is_current: false,
    tables_missing: [],
    figures_missing: [],
    computable: true,
    comparable: true,
    total_tax: null,
    difference: null,
    lines: null,
    deduction_rule: 'each_best',
    returns: [],
    notes: [],
    warnings: [],
    ...over,
  }
}

// The year's own column on a married year filed jointly.
function jointColumn(over: Partial<ComparisonScenario> = {}): ComparisonScenario {
  return filingScenario('married_joint', {
    is_current: true,
    total_tax: '60000.00',
    lines: CHEAPER_LINES,
    returns: [JOINT_RETURN],
    ...over,
  })
}

// The unmarried reference: two Single returns, never an option on a married year.
function referenceColumn(difference: string | null): ComparisonScenario {
  return filingScenario('single', {
    role: 'reference',
    total_tax: '61550.00',
    difference,
    lines: REFERENCE_LINES,
    returns: REFERENCE_RETURNS,
  })
}

function married(year: number, over: Partial<FilingComparison>): FilingComparison {
  return {
    year,
    filing_status: 'married_joint',
    married_at_year_end: true,
    married_basis: 'marriage_date',
    marriage_date: '2020-06-14',
    recommended: 'married_joint',
    payroll_tables_missing: [],
    scenarios: [],
    ...over,
  }
}

/** A married year filed jointly, where jointly is 1,250.00 cheaper than separately. */
export function jointWins(year: number, over: Partial<FilingComparison> = {}): FilingComparison {
  return married(year, {
    scenarios: [
      jointColumn({ difference: '0.00' }),
      filingScenario('married_separate', {
        total_tax: '61250.00',
        difference: '1250.00',
        lines: DEARER_LINES,
        deduction_rule: 'both_standard',
        returns: SEPARATE_DEARER,
      }),
      referenceColumn('1550.00'),
    ],
    ...over,
  })
}

/** A married year filed jointly, where separately is 1,250.00 cheaper. */
export function separateWins(year: number): FilingComparison {
  return married(year, {
    recommended: 'married_separate',
    scenarios: [
      jointColumn({
        total_tax: '61250.00',
        difference: '1250.00',
        lines: DEARER_LINES,
        returns: [{ ...JOINT_RETURN, total_tax: '61250.00', lines: DEARER_LINES }],
      }),
      filingScenario('married_separate', {
        total_tax: '60000.00',
        difference: '0.00',
        lines: CHEAPER_LINES,
        deduction_rule: 'both_standard',
        returns: SEPARATE_CHEAPER,
      }),
      referenceColumn('1550.00'),
    ],
  })
}

/** Both married options cost exactly the same: the tie goes to filing jointly (spec §11). */
export function tiedComparison(year: number): FilingComparison {
  return married(year, {
    scenarios: [
      jointColumn({ difference: '0.00' }),
      filingScenario('married_separate', {
        total_tax: '60000.00',
        difference: '0.00',
        lines: CHEAPER_LINES,
        deduction_rule: 'both_standard',
        returns: SEPARATE_CHEAPER,
      }),
      referenceColumn('1550.00'),
    ],
  })
}

/** The separate option has its tables but not its deductions & credits: priced, not compared. */
export function missingFigures(year: number): FilingComparison {
  return married(year, {
    recommended: null,
    scenarios: [
      jointColumn(),
      filingScenario('married_separate', {
        figures_missing: ['standard_deduction'],
        comparable: false,
        total_tax: '61250.00',
        lines: DEARER_LINES,
        deduction_rule: 'both_standard',
        returns: SEPARATE_DEARER,
      }),
      referenceColumn(null),
    ],
  })
}

/** The separate option lacks two tables: no totals at all. */
export function missingTables(year: number): FilingComparison {
  return married(year, {
    recommended: null,
    scenarios: [
      jointColumn(),
      filingScenario('married_separate', {
        tables_missing: ['federal', 'state'],
        computable: false,
        comparable: false,
        deduction_rule: 'both_standard',
      }),
      referenceColumn(null),
    ],
  })
}

function single(year: number, over: Partial<FilingComparison>): FilingComparison {
  const alex = SEPARATE_DEARER[0]
  return {
    year,
    filing_status: 'single',
    married_at_year_end: false,
    married_basis: 'marriage_date',
    marriage_date: '2027-04-10',
    recommended: 'single',
    payroll_tables_missing: [],
    scenarios: [
      filingScenario('single', {
        is_current: true,
        total_tax: alex.total_tax,
        difference: '0.00',
        lines: alex.lines,
        returns: [alex],
      }),
    ],
    ...over,
  }
}

/** A year before the marriage date: Single is the only status. */
export function unmarriedByDate(year: number): FilingComparison {
  return single(year, {})
}

/** No marriage date entered and the year filed Single: the server takes the status's word. */
export function noDateSingle(year: number): FilingComparison {
  return single(year, { married_basis: 'filing_status', marriage_date: null })
}

/** No marriage date entered and the year filed jointly: compared, with a nudge to enter the date. */
export function noDateMarried(year: number): FilingComparison {
  return jointWins(year, { married_basis: 'filing_status', marriage_date: null })
}
