import { describe, expect, it } from 'vitest'
import { cardRowsOf, fullYearInputs } from '../../testing/taxInputsFixtures'
import { CARD_DEFS, cardShape, cardWeight, cardsOf, shortLabel, type Card, type CardRow } from './inputGroups'

// The rows a section of the full year hands cardsOf: one per key, in the server's order — the
// shared fixture helper, which groups a per-person key's items into one row as InputsForm does.
const rowsOf = (section: string): CardRow[] => cardRowsOf(fullYearInputs(), section)

const entry = (key: string, label = key): CardRow => ({ key, label, computed: false, formula: null })

describe('shortLabel (2026-12-08 input pages redesign spec §2.4)', () => {
  it.each<[string, string, string, string | null]>([
    ['w2_bonuses', 'W2: Bonuses', 'Bonuses', null],
    ['w2_bonus_withholding', 'W-2: bonus withholding (actual, optional)', 'Bonus withholding', 'Actual, optional'],
    [
      'pay_periods',
      'Pay periods (semi-monthly periods in the whole year — 24 for a full year, including those still to come)',
      'Pay periods',
      'Semi-monthly periods in the whole year — 24 for a full year, including those still to come',
    ],
    ['other_income_1099', 'Other Income (e.g. 1099 MISC)', 'Other Income', 'E.g. 1099 MISC'],
    // A parenthetical with no space in it is part of the name, not an aside.
    ['hsa_contributions_employer', 'HSA Contributions (Employer)', 'HSA Contributions (Employer)', null],
    ['unq_div_state_exempt_pct', 'Treasury-fund dividends — state-exempt share (%)', 'Treasury-fund dividends — state-exempt share (%)', null],
    ['stcg_standard', 'STCG: Standard Gain/Loss', 'Standard Gain/Loss', null],
    ['ltcg_brokerage', 'LTCG: Brokerage Gain/Loss', 'Brokerage Gain/Loss', null],
    ['unq_div_other', 'Unq Div: Other Dividends', 'Other Dividends', null],
    ['interest_standard', 'Interest: Standard', 'Standard', null],
    ['pretax_dental', 'Pre-tax: Dental', 'Dental', null],
    ['itemized_salt', 'Itemized: SALT Amount', 'SALT Amount', null],
    ['annual_salary', 'Annual Salary', 'Annual Salary', null],
  ])('%s — "%s" shows as "%s"', (key, label, text, note) => {
    expect(shortLabel(key, label)).toEqual({ text, note })
  })

  it('strips one prefix, never two', () => {
    expect(shortLabel('odd_key', 'W2: Interest: Odd').text).toBe('Interest: Odd')
  })

  // The card would otherwise suggest the QBI line is a term of the itemized sum; the engine adds it to
  // the federal deduction on its own (fed_deduction = deduction_amount + itemized_sec199a_div).
  it('gives the QBI line the one note its server label cannot', () => {
    expect(shortLabel('itemized_sec199a_div', 'Sec 199A QBI deduction (20% of qualified REIT/PTP dividends)')).toEqual({
      text: 'Sec 199A QBI deduction',
      note: '20% of qualified REIT/PTP dividends — added to the federal deduction on its own, not part of the itemized total',
    })
  })
})

describe('cardsOf — the cards, in the server’s order (spec §2.2)', () => {
  it('maps every key a year sends, each section’s cards in the map’s order', () => {
    for (const section of ['ordinary_income', 'deductions', 'capital_gains']) {
      expect(cardsOf(rowsOf(section)).map((card) => card.key), section).toEqual(
        CARD_DEFS.filter((definition) => definition.section === section).map((definition) => definition.id),
      )
    }
  })

  it('titles and notes the Ordinary income cards as the spec’s table does', () => {
    expect(cardsOf(rowsOf('ordinary_income')).map((card) => [card.kind, card.title, card.note])).toEqual([
      ['titled', 'Salary', 'Base pay for the whole year — the paycheck lines below it are computed from it.'],
      ['totalled', 'Other W2 Income', 'RSUs sold + Bonuses + Salary checkpoint + ESPP sale component + Employer HSA + Other'],
      ['titled', 'W-2 withholding', 'Read by Will I owe? only — the tax itself never uses them.'],
      ['totalled', 'Short Term Capital Gain/Loss', 'Standard + ESPP short-term, netted against a long-term loss'],
      ['totalled', 'Unqualified Dividends', 'US Treasuries ETF + Other dividends'],
      ['totalled', 'Interest', 'Standard + US Treasuries'],
      ['single', null, 'E.g. 1099 MISC'],
    ])
  })

  it('titles the Deductions and Capital gains cards', () => {
    expect(cardsOf(rowsOf('deductions')).map((card) => [card.kind, card.title, card.note])).toEqual([
      ['titled', 'Retirement & HSA', 'Pre-tax payroll contributions for the whole year.'],
      ['single', null, null],
      ['totalled', 'Other Pre-tax Deductions', 'Dental + Vision'],
      ['totalled', 'Itemized Deduction', 'SALT (capped) + Donations + Vehicle registration + Other'],
    ])
    expect(cardsOf(rowsOf('capital_gains')).map((card) => [card.kind, card.title, card.note])).toEqual([
      ['totalled', 'Long Term Capital Gain/Loss', 'Brokerage + ESPP long-term'],
      ['titled', 'Qualified dividends & other gains', null],
    ])
  })

  it('moves a total to its card’s foot, and leaves an in-place computed line where it is', () => {
    const [salary, otherW2] = cardsOf(rowsOf('ordinary_income'))
    expect(otherW2.total?.key).toBe('other_w2_income')
    expect(otherW2.rows.map((row) => row.key)).toEqual([
      'w2_stock_rsus_sold', 'w2_bonuses', 'w2_salary_checkpoint', 'w2_espp_sale_component', 'w2_employer_hsa', 'w2_other',
    ])
    expect(salary.total).toBeNull()
    expect(salary.rows.map((row) => row.key)).toEqual(['annual_salary', 'gross_paycheck', 'pay_periods', 'latest_w2_income'])
  })

  it('puts a key the map does not know in an "Other lines" card, where the server put it', () => {
    const rows = rowsOf('capital_gains')
    rows.splice(3, 0, entry('imported_gain', 'Imported gain'))
    const cards = cardsOf(rows)
    expect(cards.map((card) => card.key)).toEqual(['ltcg', 'other', 'qualified'])
    expect(cards[1]).toMatchObject({ id: 'other', kind: 'other', title: 'Other lines', note: null, total: null })
    expect(cards[1].rows.map((row) => row.key)).toEqual(['imported_gain'])
  })

  it('never reorders a key the server moved: its card splits around it', () => {
    const rows = rowsOf('ordinary_income')
    const [moved] = rows.splice(rows.findIndex((row) => row.key === 'w2_bonuses'), 1)
    rows.push(moved)
    const cards = cardsOf(rows)
    expect(cards.at(-1)).toMatchObject({ key: 'other_w2-2', id: 'other_w2', kind: 'single', title: null })
    // The boxes, card by card, are exactly the server's entry order.
    const entries = (list: readonly CardRow[]) => list.filter((row) => !row.computed).map((row) => row.key)
    expect(entries(cards.flatMap((card) => card.rows))).toEqual(entries(rows))
  })

  it('reads a run without its total by what it has left', () => {
    const cards = cardsOf(rowsOf('ordinary_income').filter((row) => row.key !== 'interest_total'))
    expect(cards.find((card) => card.id === 'interest')).toMatchObject({ kind: 'other', title: 'Other lines', total: null })
    expect(cardsOf([entry('w2_bonuses', 'W2: Bonuses')])[0]).toMatchObject({ key: 'other_w2', kind: 'single', title: null, note: null })
  })

  it('takes a total only when the server computes it — an editable line under a total’s key stays in place', () => {
    const rows = rowsOf('ordinary_income').map((row) =>
      row.key === 'other_w2_income' ? { ...row, computed: false, formula: null } : row,
    )
    const cards = cardsOf(rows)
    expect(cards.find((card) => card.id === 'other_w2')).toMatchObject({ kind: 'other', title: 'Other lines', total: null })
    // Card by card, each total at its foot as InputsForm draws it: the entry lines in the server's order.
    const drawn = cards.flatMap((card) => [...card.rows, ...(card.total === null ? [] : [card.total])])
    const entries = (list: readonly CardRow[]) => list.filter((row) => !row.computed).map((row) => row.key)
    expect(entries(drawn)).toEqual(entries(rows))
  })
})

// The map stays honest (backend/tests/test_tax_keys.py pins it against the server's definitions).
describe('CARD_DEFS — the map itself (spec §2.2)', () => {
  // DEF_OF keys the map by key: a key in two cards would silently join whichever came last.
  it('maps every key to one card only', () => {
    const keys = CARD_DEFS.flatMap((definition) => definition.keys)
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([])
  })

  // cardsOf looks a card's total up among the card's own run: a total named outside its keys could
  // never close the card.
  it('closes each totalled card on one of its own keys', () => {
    const totalled = CARD_DEFS.filter((definition) => definition.total !== undefined)
    expect(totalled.length).toBeGreaterThan(0)
    for (const definition of totalled) expect(definition.keys, definition.id).toContain(definition.total)
  })
})

describe('the cards’ weights (spec §2.6)', () => {
  it('reads a card’s shape from what it shows', () => {
    const cards = cardsOf(rowsOf('ordinary_income'))
    expect(cardShape(cards[0])).toEqual({ note: true, boxHead: false, entries: 2, computed: 2, rowNotes: 3, total: false })
    expect(cardShape(cards[1])).toEqual({ note: true, boxHead: false, entries: 6, computed: 0, rowNotes: 0, total: true })
    // A single-entry card's line is its head: no line under it, the box in the head.
    expect(cardShape(cards[6])).toEqual({ note: true, boxHead: true, entries: 0, computed: 0, rowNotes: 0, total: false })
  })

  it('weighs a card heavier for every part it adds', () => {
    const card = (rows: CardRow[], extra: Partial<Card<CardRow>> = {}): Card<CardRow> => ({
      key: 'x', id: 'x', kind: 'titled', title: 'X', note: null, rows, total: null, ...extra,
    })
    const plain = cardWeight(card([entry('a')]))
    expect(cardWeight(card([entry('a'), entry('b')]))).toBeGreaterThan(plain)
    expect(cardWeight(card([entry('a')], { note: 'What it holds' }))).toBeGreaterThan(plain)
    expect(cardWeight(card([entry('a', 'A (with an aside)')]))).toBeGreaterThan(plain)
    expect(cardWeight(card([entry('a'), { key: 'c', label: 'C', computed: true, formula: 'A + B' }]))).toBeGreaterThan(
      cardWeight(card([entry('a'), { key: 'c', label: 'C', computed: true, formula: null }])),
    )
    expect(
      cardWeight(card([entry('a')], { kind: 'totalled', total: { key: 't', label: 'T', computed: true, formula: 'A' } })),
    ).toBeGreaterThan(plain)
  })
})
