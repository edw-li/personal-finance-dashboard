import { describe, expect, it } from 'vitest'
import {
  filingScenario,
  jointWins,
  missingFigures,
  missingTables,
  noDateMarried,
  noDateSingle,
  separateWins,
  tiedComparison,
  unmarriedByDate,
} from '../../testing/filingFixtures'
import type { ComparisonLines, FilingComparison } from '../../types/api'
import {
  HOUSEHOLD_SETTINGS,
  SEPARATE_CAUTION,
  STANDING_NOTES,
  cheaperStatus,
  deductionText,
  differenceText,
  extraDoors,
  filingHeadline,
  isRecommendedColumn,
  missingPieces,
  payrollNote,
  returnDeductionText,
  returnTitle,
  scenarioNotes,
  scenarioTiles,
  scenarioTitle,
  scenarioWarnings,
  statusWords,
} from './filingComparison'

// Every sentence, tile and cell of the Filing status view (2026-12-07 filing-status spec §12),
// read from invented comparisons.
const cents = (value: string) => Math.round(Number(value) * 100)
const KEYS: (keyof ComparisonLines)[] = [
  'federal',
  'capital_gains',
  'niit',
  'state',
  'medicare',
  'social_security',
  'disability',
]
const sumLines = (lines: ComparisonLines) => KEYS.reduce((sum, key) => sum + cents(lines[key]), 0)

describe('the invented comparisons', () => {
  it('add up: each column to its lines, and to its returns line by line', () => {
    const all = [
      jointWins(2024),
      separateWins(2024),
      tiedComparison(2024),
      missingFigures(2024),
      missingTables(2024),
      unmarriedByDate(2024),
      noDateSingle(2024),
      noDateMarried(2024),
    ]
    let columns = 0
    for (const c of all) {
      for (const s of c.scenarios) {
        const lines = s.lines
        if (s.total_tax === null || lines === null) continue
        columns += 1
        expect(sumLines(lines)).toBe(cents(s.total_tax))
        expect(s.returns.reduce((sum, r) => sum + cents(r.total_tax), 0)).toBe(cents(s.total_tax))
        for (const r of s.returns) expect(sumLines(r.lines)).toBe(cents(r.total_tax))
        for (const key of KEYS) {
          expect(s.returns.reduce((sum, r) => sum + cents(r.lines[key]), 0)).toBe(cents(lines[key]))
        }
      }
    }
    // Three columns each, but missingTables' separate column has no totals, and the two
    // unmarried years have one column each.
    expect(columns).toBe(19)
  })
})

describe('filingHeadline (spec §12.1)', () => {
  it('recommends filing jointly by the separate column’s difference', () => {
    expect(filingHeadline(jointWins(2024))).toEqual({
      lines: [{ text: 'File jointly for 2024: $1,250.00 less than filing separately.' }],
      caution: null,
      marriageDate: null,
    })
  })

  it('recommends filing separately, with the community-income caution', () => {
    expect(filingHeadline(separateWins(2024))).toEqual({
      lines: [{ text: 'File separately for 2024: $1,250.00 less than filing jointly.' }],
      caution: SEPARATE_CAUTION,
      marriageDate: null,
    })
  })

  it('sends an exact tie to filing jointly', () => {
    expect(filingHeadline(tiedComparison(2024)).lines).toEqual([
      { text: 'Filing jointly and separately cost the same for 2024, so file jointly.' },
    ])
  })

  it('asks for what a column is missing, with a door to that status’ tables', () => {
    expect(filingHeadline(missingFigures(2024)).lines).toEqual([
      {
        text: 'To compare, add the deductions & credits for Married filing separately in Tax tables.',
        tablesFor: 'married_separate',
      },
    ])
    expect(filingHeadline(missingTables(2024)).lines).toEqual([
      {
        text: 'To compare, add the Federal and State tables for Married filing separately in Tax tables.',
        tablesFor: 'married_separate',
      },
    ])
  })

  it('says Single is the only status before the marriage date', () => {
    expect(filingHeadline(unmarriedByDate(2024))).toEqual({
      lines: [{ text: 'You weren’t married on Dec 31, 2024, so Single is your only filing status.' }],
      caution: null,
      marriageDate: null,
    })
  })

  it('asks for the marriage date on a Single year that has none', () => {
    expect(filingHeadline(noDateSingle(2024))).toEqual({
      lines: [],
      caution: null,
      marriageDate: {
        text: 'Married on or before Dec 31, 2024? Set your marriage date in Settings to compare filing jointly and separately.',
        muted: false,
      },
    })
  })

  it('compares a married year without a date, and adds a muted aside', () => {
    expect(filingHeadline(noDateMarried(2024))).toEqual({
      lines: [{ text: 'File jointly for 2024: $1,250.00 less than filing separately.' }],
      caution: null,
      marriageDate: {
        text: 'Set your marriage date in Settings to confirm which statuses 2024 allows.',
        muted: true,
      },
    })
  })
})

describe('missingPieces', () => {
  it('names the tables first, then the deductions & credits', () => {
    expect(missingPieces(filingScenario('married_separate', { tables_missing: ['federal'] }))).toBe(
      'the Federal table',
    )
    expect(
      missingPieces(
        filingScenario('married_separate', { tables_missing: ['federal', 'state', 'capital_gains'] }),
      ),
    ).toBe('the Federal, State and Capital gains tables')
    expect(
      missingPieces(
        filingScenario('married_separate', {
          tables_missing: ['medicare'],
          figures_missing: ['standard_deduction'],
        }),
      ),
    ).toBe('the Medicare table and the deductions & credits')
    expect(missingPieces(filingScenario('married_separate'))).toBeNull()
  })
})

describe('differenceText (the Difference row)', () => {
  it('signs the server’s difference and keeps the cents', () => {
    expect(differenceText(filingScenario('married_separate', { difference: '1250.00' }))).toBe('+$1,250.00')
    expect(differenceText(filingScenario('single', { role: 'reference', difference: '-300.00' }))).toBe(
      '-$300.00',
    )
    expect(differenceText(filingScenario('married_joint', { difference: '0.00' }))).toBe('$0.00')
    expect(
      differenceText(filingScenario('married_separate', { comparable: false, difference: '1250.00' })),
    ).toBe('—')
  })
})

describe('scenarioTiles (spec §12.2)', () => {
  it('badges the recommendation and sets every other column against it', () => {
    expect(scenarioTiles(jointWins(2024))).toEqual([
      {
        status: 'married_joint',
        reference: false,
        label: 'Married filing jointly',
        value: '$60,000.00',
        delta: 'Your 2024 status',
        badge: 'Recommended',
      },
      {
        status: 'married_separate',
        reference: false,
        label: 'Married filing separately',
        value: '$61,250.00',
        delta: '+$1,250 vs. recommended',
      },
      {
        status: 'single',
        reference: true,
        label: 'If unmarried',
        value: '$61,550.00',
        unit: 'Two Single returns · not an option for 2024',
        delta: '+$1,550 vs. recommended',
      },
    ])
  })

  it('reads a cheaper reference as an amount less, and nothing more', () => {
    const c = jointWins(2024)
    c.scenarios[2] = { ...c.scenarios[2], total_tax: '59700.00', difference: '-300.00' }
    expect(scenarioTiles(c)[2].delta).toBe('$300 less than Married filing jointly')
  })

  it('reads a tie as the same', () => {
    expect(scenarioTiles(tiedComparison(2024))[1].delta).toBe('Same as Married filing jointly')
  })

  it('marks a column that is missing something, and badges nothing without a recommendation', () => {
    const figures = scenarioTiles(missingFigures(2024))
    expect(figures[1]).toEqual({
      status: 'married_separate',
      reference: false,
      label: 'Married filing separately',
      value: '$61,250.00',
      delta: 'Missing deductions & credits',
      tone: 'warn',
    })
    expect(figures.map((tile) => tile.badge)).toEqual([undefined, undefined, undefined])
    const tables = scenarioTiles(missingTables(2024))[1]
    expect([tables.value, tables.delta, tables.tone]).toEqual(['—', 'Missing tables', 'warn'])
  })

  it('gives an unmarried year one Single tile, unbadged', () => {
    expect(scenarioTiles(unmarriedByDate(2024))).toEqual([
      { status: 'single', reference: false, label: 'Single', value: '$36,250.00', delta: 'Your 2024 status' },
    ])
  })

  it('hides a difference the server sent for a column that is not comparable (wire 2)', () => {
    const c = jointWins(2024)
    // Only the reference's figures are missing: the server still sends its difference.
    c.scenarios[2] = { ...c.scenarios[2], figures_missing: ['standard_deduction'], comparable: false }
    expect(c.scenarios[2].difference).toBe('1550.00')
    expect(scenarioTiles(c)[2]).toMatchObject({ delta: 'Missing deductions & credits', tone: 'warn' })
    expect(differenceText(c.scenarios[2])).toBe('—')
  })

  it('marks the reference as the year’s own on a married year still filed Single (wire 4)', () => {
    const base = jointWins(2024, { filing_status: 'single' })
    const c = { ...base, scenarios: base.scenarios.map((s) => ({ ...s, is_current: s.role === 'reference' })) }
    expect(scenarioTiles(c).map((tile) => tile.delta)).toEqual([
      undefined,
      '+$1,250 vs. recommended',
      '+$1,550 vs. recommended · Your 2024 status',
    ])
  })

  it('marks no column on an unmarried year filed jointly; the headline stays the unmarried one (wire 4)', () => {
    const base = unmarriedByDate(2024)
    const c: FilingComparison = {
      ...base,
      filing_status: 'married_joint',
      scenarios: base.scenarios.map((s) => ({ ...s, is_current: false })),
    }
    expect(scenarioTiles(c)[0].delta).toBeUndefined()
    expect(cheaperStatus(c)).toBeNull()
    expect(filingHeadline(c).lines).toEqual([
      { text: 'You weren’t married on Dec 31, 2024, so Single is your only filing status.' },
    ])
  })
})

describe('the Deduction cells and the per-return headings (spec §12.3)', () => {
  it('reads each column’s deduction rule', () => {
    expect(jointWins(2024).scenarios.map(deductionText)).toEqual([
      'Standard',
      'Both standard',
      'Each return’s better one',
    ])
    expect(deductionText(missingTables(2024).scenarios[1])).toBe('—')
  })

  it('counts the returns behind a deduction rule', () => {
    const [, separate] = jointWins(2024).scenarios
    expect(deductionText({ ...separate, returns: separate.returns.slice(0, 1) })).toBe('Standard')
    expect(deductionText({ ...separate, returns: [...separate.returns, separate.returns[1]] })).toBe('All standard')
  })

  it('titles each return', () => {
    const [joint, separate] = jointWins(2024).scenarios
    expect(returnTitle(joint, joint.returns[0])).toBe('Joint return')
    expect(separate.returns.map((r) => returnTitle(separate, r))).toEqual(['Alex', 'Sam'])
    expect(returnTitle(separate, { ...separate.returns[0], name: null })).toBe('Primary’s return')
  })

  it('reads a return’s deduction with its amount', () => {
    const r = jointWins(2024).scenarios[0].returns[0]
    expect(returnDeductionText(r)).toBe('Standard · $30,000.00')
    expect(returnDeductionText({ ...r, deduction_method: 'itemized', deduction_amount: '31500.00' })).toBe(
      'Itemized · $31,500.00',
    )
    // Forced to itemize nothing under both_itemized (wire 8): the zero is the answer, not a gap.
    expect(returnDeductionText({ ...r, deduction_method: 'itemized', deduction_amount: '0.00' })).toBe('Itemized · $0.00')
  })
})

describe('column titles and the Recommended badge', () => {
  it('names the reference column for what it is', () => {
    expect(jointWins(2024).scenarios.map(scenarioTitle)).toEqual([
      'Married filing jointly',
      'Married filing separately',
      'If unmarried',
    ])
  })

  it('badges only a married year’s recommended option', () => {
    const c = jointWins(2024)
    expect(c.scenarios.map((s) => isRecommendedColumn(c, s))).toEqual([true, false, false])
    const u = unmarriedByDate(2024)
    expect(isRecommendedColumn(u, u.scenarios[0])).toBe(false)
  })
})

describe('extraDoors (the doors no headline line holds)', () => {
  it('gives the reference column its own door', () => {
    const c = jointWins(2024)
    c.scenarios[2] = {
      ...c.scenarios[2],
      figures_missing: ['standard_deduction'],
      comparable: false,
      difference: null,
    }
    expect(extraDoors(c, filingHeadline(c))).toEqual([
      { status: 'single', text: 'For the If unmarried column, add the deductions & credits for Single in Tax tables.' },
    ])
  })

  it('gives an unmarried year’s Single column a door', () => {
    const c = unmarriedByDate(2024)
    c.scenarios[0] = {
      ...c.scenarios[0],
      tables_missing: ['state'],
      computable: false,
      comparable: false,
      total_tax: null,
      difference: null,
      lines: null,
      returns: [],
    }
    expect(extraDoors(c, filingHeadline(c))).toEqual([
      { status: 'single', text: 'Add the State table for Single in Tax tables.' },
    ])
  })

  it('never repeats a door the headline already holds', () => {
    const c = missingFigures(2024)
    expect(extraDoors(c, filingHeadline(c))).toEqual([])
  })
})

describe('cheaperStatus (the Summary note, spec §13)', () => {
  it('names a cheaper recommendation and what it saves', () => {
    expect(cheaperStatus(separateWins(2024))).toEqual({ status: 'married_separate', saves: '1250.00' })
  })

  it('stays quiet when the year follows its recommendation, or nothing was compared', () => {
    expect(cheaperStatus(jointWins(2024))).toBeNull()
    expect(cheaperStatus(missingFigures(2024))).toBeNull()
    expect(cheaperStatus(noDateSingle(2024))).toBeNull()
    const unpriced = separateWins(2024)
    unpriced.scenarios[0] = { ...unpriced.scenarios[0], comparable: false }
    expect(cheaperStatus(unpriced)).toBeNull()
  })

  it('reads a married year still filed Single through its reference column', () => {
    const base = jointWins(2024, { filing_status: 'single' })
    const filedSingle = {
      ...base,
      scenarios: base.scenarios.map((s) => ({ ...s, is_current: s.filing_status === 'single' })),
    }
    expect(cheaperStatus(filedSingle)).toEqual({ status: 'married_joint', saves: '1550.00' })
    // …and stays quiet when that reference is priced but not comparable (its figures missing).
    const unfigured = {
      ...filedSingle,
      scenarios: filedSingle.scenarios.map((s) =>
        s.role === 'reference' ? { ...s, figures_missing: ['standard_deduction'], comparable: false } : s,
      ),
    }
    expect(cheaperStatus(unfigured)).toBeNull()
  })

  it('never claims a saving the year’s own column does not show', () => {
    // A marriage penalty: a married year still filed Single, and two Single returns cheaper.
    const base = jointWins(2024, { filing_status: 'single' })
    const penalty = {
      ...base,
      scenarios: base.scenarios.map((s) =>
        s.role === 'reference'
          ? { ...s, is_current: true, total_tax: '59700.00', difference: '-300.00' }
          : { ...s, is_current: false },
      ),
    }
    expect(cheaperStatus(penalty)).toBeNull()
    // An exact tie on a year filed separately: the tie goes to jointly, which saves nothing.
    const tied = tiedComparison(2024)
    const filedSeparately = {
      ...tied,
      filing_status: 'married_separate',
      scenarios: tied.scenarios.map((s) => ({ ...s, is_current: s.filing_status === 'married_separate' })),
    }
    expect(cheaperStatus(filedSeparately)).toBeNull()
  })

  it('stays quiet when no column is the year’s own', () => {
    // Unmarried by the marriage date but stored jointly: recommended Single, no column current.
    const unmarried = unmarriedByDate(2024)
    expect(
      cheaperStatus({
        ...unmarried,
        filing_status: 'married_joint',
        scenarios: unmarried.scenarios.map((s) => ({ ...s, is_current: false })),
      }),
    ).toBeNull()
    // A stored status the app does not know (the wire's filing_status is a plain str).
    const odd = jointWins(2024, { filing_status: 'head_of_household' })
    expect(cheaperStatus({ ...odd, scenarios: odd.scenarios.map((s) => ({ ...s, is_current: false })) })).toBeNull()
  })
})

describe('the notes (spec §12.3, §12.5)', () => {
  it('names each scenario note by its column', () => {
    const c = jointWins(2024)
    c.scenarios[1] = { ...c.scenarios[1], notes: ['Capital loss limited to $1,500 on Alex’s separate return.'] }
    expect(scenarioNotes(c)).toEqual([
      'Married filing separately: Capital loss limited to $1,500 on Alex’s separate return.',
    ])
  })

  it('keeps every column’s notes in column order, verbatim', () => {
    const c = jointWins(2024)
    // A state floor can land on any column, the joint one included.
    c.scenarios[0] = { ...c.scenarios[0], notes: ['State exemption credits limited to the state tax on the joint return.'] }
    c.scenarios[1] = {
      ...c.scenarios[1],
      notes: [
        'Capital loss limited to $1,500 on Alex’s separate return.',
        'State exemption credits limited to the state tax on Sam’s separate return.',
      ],
    }
    c.scenarios[2] = { ...c.scenarios[2], notes: ['State exemption credits limited to the state tax on Sam’s return.'] }
    expect(scenarioNotes(c)).toEqual([
      'Married filing jointly: State exemption credits limited to the state tax on the joint return.',
      'Married filing separately: Capital loss limited to $1,500 on Alex’s separate return.',
      'Married filing separately: State exemption credits limited to the state tax on Sam’s separate return.',
      'If unmarried: State exemption credits limited to the state tax on Sam’s return.',
    ])
  })

  it('explains payroll tables the year’s own status lacks', () => {
    expect(payrollNote(jointWins(2024))).toBeNull()
    expect(payrollNote(jointWins(2024, { payroll_tables_missing: ['disability'] }))).toBe(
      'No default Disability table for 2024 (Married filing jointly): every column counts it as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.',
    )
    expect(payrollNote(jointWins(2024, { payroll_tables_missing: ['social_security', 'disability'] }))).toBe(
      'No default Social Security and Disability tables for 2024 (Married filing jointly): every column counts them as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.',
    )
  })

  it('words a stored status the app does not know as itself', () => {
    expect(
      payrollNote({ ...jointWins(2024), filing_status: 'head_of_household', payroll_tables_missing: ['disability'] }),
    ).toBe(
      'No default Disability table for 2024 (head_of_household): every column counts it as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.',
    )
    expect(statusWords('married_separate')).toBe('Married filing separately')
  })

  it('names each engine warning once, by every column that raised it, verbatim', () => {
    const c = jointWins(2024)
    const spouse = 'missing inputs defaulted to 0: hsa_contributions'
    const deduction = 'No standard or itemized deduction entered for 2024 — federal tax is overstated'
    c.scenarios[1] = { ...c.scenarios[1], warnings: [spouse, deduction] }
    c.scenarios[2] = { ...c.scenarios[2], warnings: [spouse] }
    expect(scenarioWarnings(c)).toEqual([
      `Married filing separately and If unmarried: ${spouse}`,
      `Married filing separately: ${deduction}`,
    ])
    expect(scenarioWarnings(jointWins(2024))).toEqual([])
  })

  it('keeps three standing notes and the Settings door', () => {
    expect(STANDING_NOTES).toHaveLength(3)
    expect(HOUSEHOLD_SETTINGS).toBe('/settings?section=household#household')
  })
})
