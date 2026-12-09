import type { CardRow } from '../components/taxes/inputGroups'
import type { TaxInputItemOut, TaxInputsOut, TaxPersonOut } from '../types/api'

/** One server definition (backend/app/tax_keys.py): what the payload stamps on every item. */
interface Definition {
  key: string
  label: string
  section: 'ordinary_income' | 'deductions' | 'capital_gains'
  sort: number
  derived?: boolean
  perPerson?: boolean
  unit?: 'count' | 'percent'
  formula?: string
}

/**
 * Every tax input the server defines, as of 2026-12-08: the labels, sort orders and flags are
 * copied verbatim from backend/app/tax_keys.py (TAX_INPUT_DEFINITIONS, PER_PERSON_KEYS,
 * TAX_INPUT_UNITS, FORMULA_CAPTIONS), so a test over this fixture sees the form a real year
 * renders. Test-only, and never reached from the app bundle.
 */
export const TAX_INPUT_DEFINITIONS: readonly Definition[] = [
  { key: 'annual_salary', label: 'Annual Salary', section: 'ordinary_income', sort: 10, perPerson: true },
  { key: 'gross_paycheck', label: 'Gross Paycheck', section: 'ordinary_income', sort: 20, derived: true, perPerson: true, formula: 'Annual Salary ÷ 24' },
  {
    key: 'pay_periods',
    label: 'Pay periods (semi-monthly periods in the whole year — 24 for a full year, including those still to come)',
    section: 'ordinary_income',
    sort: 30,
    perPerson: true,
    unit: 'count',
  },
  { key: 'latest_w2_income', label: 'Latest W2 Income', section: 'ordinary_income', sort: 40, derived: true, perPerson: true, formula: 'Pay periods × Gross Paycheck' },
  {
    key: 'other_w2_income',
    label: 'Other W2 Income',
    section: 'ordinary_income',
    sort: 50,
    derived: true,
    perPerson: true,
    formula: 'RSUs sold + Bonuses + Salary checkpoint + ESPP sale component + Employer HSA + Other',
  },
  { key: 'w2_stock_rsus_sold', label: 'W2: Stock/RSUs Sold', section: 'ordinary_income', sort: 60, perPerson: true },
  { key: 'w2_bonuses', label: 'W2: Bonuses', section: 'ordinary_income', sort: 70, perPerson: true },
  { key: 'w2_salary_checkpoint', label: 'W2: Salary Checkpoint', section: 'ordinary_income', sort: 80, perPerson: true },
  { key: 'w2_espp_sale_component', label: 'W2: ESPP Sale Component', section: 'ordinary_income', sort: 90, perPerson: true },
  { key: 'w2_employer_hsa', label: 'W2: Employer HSA Contribution', section: 'ordinary_income', sort: 100, perPerson: true },
  { key: 'w2_other', label: 'W2: Other', section: 'ordinary_income', sort: 110, perPerson: true },
  { key: 'w2_fed_withholding', label: 'W2: Federal Withholding', section: 'ordinary_income', sort: 112, perPerson: true },
  { key: 'w2_state_withholding', label: 'W2: State Withholding', section: 'ordinary_income', sort: 114, perPerson: true },
  { key: 'w2_bonus_withholding', label: 'W-2: bonus withholding (actual, optional)', section: 'ordinary_income', sort: 116, perPerson: true },
  {
    key: 'stcg_total',
    label: 'Short Term Capital Gain/Loss',
    section: 'ordinary_income',
    sort: 120,
    derived: true,
    formula: 'Standard + ESPP short-term, netted against a long-term loss',
  },
  { key: 'stcg_standard', label: 'STCG: Standard Gain/Loss', section: 'ordinary_income', sort: 130 },
  { key: 'stcg_espp_component', label: 'STCG: ESPP Sale Component', section: 'ordinary_income', sort: 140 },
  { key: 'unqualified_dividends', label: 'Unqualified Dividends', section: 'ordinary_income', sort: 150, derived: true, formula: 'US Treasuries ETF + Other dividends' },
  { key: 'unq_div_us_treasuries_etf', label: 'Unq Div: US Treasuries ETF', section: 'ordinary_income', sort: 160 },
  { key: 'unq_div_state_exempt_pct', label: 'Treasury-fund dividends — state-exempt share (%)', section: 'ordinary_income', sort: 170, unit: 'percent' },
  { key: 'unq_div_other', label: 'Unq Div: Other Dividends', section: 'ordinary_income', sort: 180 },
  { key: 'interest_total', label: 'Interest', section: 'ordinary_income', sort: 190, derived: true, formula: 'Standard + US Treasuries' },
  { key: 'interest_standard', label: 'Interest: Standard', section: 'ordinary_income', sort: 200 },
  { key: 'interest_us_treasuries', label: 'Interest: US Treasuries', section: 'ordinary_income', sort: 210 },
  { key: 'other_income_1099', label: 'Other Income (e.g. 1099 MISC)', section: 'ordinary_income', sort: 220 },
  { key: 'trad_401k_contributions', label: 'Traditional 401k Contributions', section: 'deductions', sort: 10, perPerson: true },
  { key: 'hsa_contributions', label: 'HSA Contributions', section: 'deductions', sort: 20, perPerson: true },
  { key: 'hsa_contributions_employer', label: 'HSA Contributions (Employer)', section: 'deductions', sort: 30, perPerson: true },
  { key: 'capital_loss_deductions', label: 'Capital Loss Deductions', section: 'deductions', sort: 40 },
  { key: 'other_pretax_deductions', label: 'Other Pre-tax Deductions', section: 'deductions', sort: 50, derived: true, perPerson: true, formula: 'Dental + Vision' },
  { key: 'pretax_dental', label: 'Pre-tax: Dental', section: 'deductions', sort: 60, perPerson: true },
  { key: 'pretax_vision', label: 'Pre-tax: Vision', section: 'deductions', sort: 70, perPerson: true },
  {
    key: 'itemized_deduction',
    label: 'Itemized Deduction',
    section: 'deductions',
    sort: 90,
    derived: true,
    formula: 'SALT (capped) + Donations + Vehicle registration + Other',
  },
  { key: 'itemized_salt', label: 'Itemized: SALT Amount', section: 'deductions', sort: 100 },
  { key: 'itemized_donations', label: 'Itemized: Donations/Tithes', section: 'deductions', sort: 110 },
  { key: 'itemized_vehicle_reg', label: 'Itemized: Vehicle Registration Fees', section: 'deductions', sort: 120 },
  { key: 'itemized_sec199a_div', label: 'Sec 199A QBI deduction (20% of qualified REIT/PTP dividends)', section: 'deductions', sort: 130 },
  { key: 'itemized_other', label: 'Itemized: Other Items', section: 'deductions', sort: 140 },
  { key: 'ltcg_total', label: 'Long Term Capital Gain/Loss', section: 'capital_gains', sort: 10, derived: true, formula: 'Brokerage + ESPP long-term' },
  { key: 'ltcg_brokerage', label: 'LTCG: Brokerage Gain/Loss', section: 'capital_gains', sort: 20 },
  { key: 'ltcg_espp_component', label: 'LTCG: ESPP Sale Component', section: 'capital_gains', sort: 30 },
  { key: 'qualified_dividends', label: 'Qualified Dividends', section: 'capital_gains', sort: 40 },
  { key: 'other_capital_gains', label: 'Other Capital Gains', section: 'capital_gains', sort: 50 },
]

const SECTIONS = ['ordinary_income', 'deductions', 'capital_gains'] as const

/**
 * A whole year's `GET /taxes/{year}/inputs`, in the server's order, with INVENTED values: the
 * definition at position i holds (i + 1) × 100 (so Other W2 Income, the fifth, is $500.00), a
 * count 24 and a percent 50%. Two or more people make a married year: each per-person definition
 * then comes once per person, adjacent and primary first, as the server sends it. With one person,
 * a per-person item carries that person and a household item carries null.
 */
export function fullYearInputs(people: TaxPersonOut[] = [{ id: 1, name: 'Alex' }]): TaxInputsOut {
  const split = people.length >= 2
  const item = (definition: Definition, index: number, personId: number | null): TaxInputItemOut => ({
    key: definition.key,
    label: definition.label,
    sort_order: definition.sort,
    is_derived: definition.derived === true,
    unit: definition.unit ?? 'money',
    is_per_person: definition.perPerson === true,
    person_id: personId,
    value:
      definition.unit === 'count' ? '24.0000'
      : definition.unit === 'percent' ? '0.5000'
      : `${(index + 1) * 100}.0000`,
    suggested: null,
    suggestion_source: null,
    formula: definition.formula ?? null,
  })
  return {
    year: 2025,
    filing_status: split ? 'married_joint' : 'single',
    people,
    sections: SECTIONS.map((section) => ({
      section,
      items: TAX_INPUT_DEFINITIONS.flatMap((definition, index) => {
        if (definition.section !== section) return []
        if (definition.perPerson === true && split) return people.map((person) => item(definition, index, person.id))
        return [item(definition, index, definition.perPerson === true ? (people[0]?.id ?? null) : null)]
      }),
    })),
    married_at_year_end: split,
  }
}

/**
 * The lines one section of a payload hands the card model (inputGroups' cardsOf): one per key, in the
 * server's order — a per-person key's items grouped into one line, exactly as InputsForm's rowsOf
 * groups them before the cards are built. One copy, shared by the card model's tests and the form's,
 * so the two can never rebuild the rows differently. A section the payload does not have has none.
 */
export function cardRowsOf(inputs: TaxInputsOut, section: string): CardRow[] {
  const items = inputs.sections.find((candidate) => candidate.section === section)?.items ?? []
  const seen = new Set<string>()
  return items.flatMap((item) => {
    if (seen.has(item.key)) return []
    seen.add(item.key)
    return [{ key: item.key, label: item.label, computed: item.is_derived, formula: item.formula }]
  })
}
