import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaxSummaryOut } from '../../types/api'
import SummaryPanel from './SummaryPanel'

// echarts needs a real canvas and is NEVER rendered in jsdom (house law): what the waterfall
// DRAWS is pinned in taxChartOptions.test.ts; this file only asks what the table says.
vi.mock('../EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: ({ ariaLabel }: { ariaLabel?: string }) =>
      createElement('div', { 'data-testid': 'echart', 'aria-label': ariaLabel }),
  }
})

// A single-earner year, and every figure hand-derivable from it: Medicare 1.45% of 420,000,
// Social Security 6.2% of a 304,500 capped base, SDI 1.3% of 420,000 — the shapes the
// sections carry, not the point of any test below.
function summaryFixture(over: Partial<TaxSummaryOut> = {}): TaxSummaryOut {
  const income = {
    agi: '420000.00', taxable_income: '400000.00', tax: '100000.00', effective_rate: '0.238095',
  }
  return {
    year: 2026,
    federal: income,
    state: income,
    medicare: {
      w2_income: '420000.00', taxable_wages: '420000.00', tax: '6090.00',
      effective_rate: '0.014500',
    },
    social_security: {
      w2_income: '420000.00', taxable_wages: '304500.00', tax: '18879.00',
      effective_rate: '0.044950',
    },
    disability: {
      w2_income: '420000.00', taxable_wages: '420000.00', tax: '5460.00',
      effective_rate: '0.013000',
    },
    capital_gains: {
      taxable_income: '400000.00', gains_amount: '0.00', tax: '0.00', effective_rate: null,
    },
    totals: {
      gross_income: '420000.00', total_income: '420000.00', total_tax: '130429.00',
      take_home: '289571.00', effective_rate: '0.310545',
    },
    warnings: [],
    ...over,
  }
}

// The married-joint version of the same year: Alex earns over the Social Security wage base
// and sits on an employer's voluntary Disability plan; Sam is under the base and on the
// state's default table. Every figure is the rate times the base beside it.
function twoEarnerSummary(): TaxSummaryOut {
  return summaryFixture({
    social_security: {
      w2_income: '420000.00', taxable_wages: '304500.00', tax: '18879.00',
      effective_rate: '0.044950',
      per_person: [
        {
          person_id: 1, name: 'Alex', w2_income: '300000.00', taxable_wages: '184500.00',
          tax: '11439.00', effective_rate: '0.038130', table: 'default',
        },
        {
          person_id: 4, name: 'Sam', w2_income: '120000.00', taxable_wages: '120000.00',
          tax: '7440.00', effective_rate: '0.062000', table: 'default',
        },
      ],
    },
    disability: {
      w2_income: '420000.00', taxable_wages: '420000.00', tax: '4560.00',
      effective_rate: '0.010857',
      per_person: [
        {
          person_id: 1, name: 'Alex', w2_income: '300000.00', taxable_wages: '300000.00',
          tax: '3000.00', effective_rate: '0.010000', table: 'own',
        },
        {
          person_id: 4, name: 'Sam', w2_income: '120000.00', taxable_wages: '120000.00',
          tax: '1560.00', effective_rate: '0.013000', table: 'default',
        },
      ],
    },
  })
}

const subRows = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('tr.tax-person-row')) as HTMLElement[]

afterEach(cleanup)

describe('Tax breakdown', () => {
  it('links payroll to its jurisdictions and returns to the focused category after hover', () => {
    const summary = summaryFixture()
    summary.totals.total_tax = '230429.01'
    const { container } = render(<SummaryPanel summary={summary} filingStatus="single" />)
    const figure = screen.getByRole('figure')
    const legend = within(figure).getByText('Payroll · $30,429.00')
    fireEvent.focus(legend)
    expect(screen.getByText('Medicare').closest('tr')?.dataset.related).toBe('true')
    expect(screen.getByText('Social Security').closest('tr')?.dataset.related).toBe('true')
    expect(figure.querySelector('.tax-breakdown-bar [data-related]')?.getAttribute('data-tax-group')).toBe('Payroll')
    const state = container.querySelector('td[data-tax-group="State"]')!
    fireEvent.mouseEnter(state)
    expect(figure.dataset.preview).toBe('State')
    fireEvent.mouseLeave(state)
    expect(figure.dataset.preview).toBe('Payroll')
    fireEvent.blur(legend)
    expect(container.querySelector('[data-related]')).toBeNull()
  })

  it.each([
    ['230429.01', '$230,429.01'],
    ['230428.99', '$230,428.99'],
  ])('shows the bar when rounding puts the reported total at %s and keeps the original figures', (total, displayed) => {
    const summary = summaryFixture()
    summary.totals.total_tax = total
    render(<SummaryPanel summary={summary} filingStatus="single" />)
    const figure = screen.getByRole('figure', { name: 'Estimated tax by category' })
    // The tile's figure: its one string sits inside the figure, under the picture that rolls.
    expect(screen.getByText(displayed, { selector: '.stat-value-figure *' })).toBeTruthy()
    expect(within(figure).getByText('Federal · $100,000.00')).toBeTruthy()
    expect(within(figure).getByText('State · $100,000.00')).toBeTruthy()
    expect(within(figure).getByText('Payroll · $30,429.00')).toBeTruthy()
    const segments = figure.querySelectorAll<HTMLElement>('.tax-breakdown-bar span')
    expect(Array.from(segments).reduce((sum, part) => sum + Number(part.style.flexGrow), 0)).toBeCloseTo(1, 6)
  })

  it('bounds rounding by the number of jurisdiction lines and excludes per-person detail', () => {
    const summary = twoEarnerSummary()
    summary.niit = { ...summary.capital_gains, tax: '0.01' }
    const panel = (total_tax: string) => (
      <SummaryPanel summary={{ ...summary, totals: { ...summary.totals, total_tax } }} filingStatus="married_joint" />
    )
    // Seven tax lines sum to $229,529.01. The four per-person rows add no rounding allowance.
    const view = render(panel('229529.04'))
    expect(screen.getByRole('figure')).toBeTruthy()
    view.rerender(panel('229529.05'))
    expect(screen.queryByRole('figure')).toBeNull()
    view.rerender(panel('229528.97'))
    expect(screen.queryByRole('figure')).toBeNull()
  })

  it('never draws an empty bar when every line rounds to zero', () => {
    const summary = summaryFixture()
    for (const row of [summary.federal, summary.state, summary.medicare, summary.social_security, summary.disability]) {
      row.tax = '0.00'
    }
    summary.totals.total_tax = '0.01'
    render(<SummaryPanel summary={summary} filingStatus="single" />)
    expect(screen.queryByRole('figure')).toBeNull()
  })

  it('counts each payroll line once, combines investment taxes, and keeps per-person detail', () => {
    const summary = twoEarnerSummary()
    summary.capital_gains = { ...summary.capital_gains, tax: '21.93' }
    summary.niit = { ...summary.capital_gains, tax: '10.09' }
    summary.totals.total_tax = '229561.02'
    render(<SummaryPanel summary={summary} filingStatus="married_joint" />)
    const figure = screen.getByRole('figure', { name: 'Estimated tax by category' })
    expect(within(figure).getByText('Payroll · $29,529.00')).toBeTruthy()
    expect(within(figure).getByText('Investments · $32.02')).toBeTruthy()
    expect(figure.querySelectorAll('.tax-breakdown-bar span')).toHaveLength(4)
    expect(document.querySelectorAll('.tax-jurisdiction-detail tbody tr')).toHaveLength(11)
  })

  it('supports older summaries and skips a misleading bar for zero, negative or inconsistent amounts', () => {
    const summary = summaryFixture()
    const panel = () => <SummaryPanel summary={{ ...summary }} filingStatus="single" />
    const view = render(panel())
    expect(screen.queryByRole('figure')).toBeNull()
    summary.totals.total_tax = '230429.00'
    view.rerender(panel())
    expect(screen.getByRole('figure').querySelectorAll('.tax-breakdown-bar span')).toHaveLength(3)
    summary.capital_gains.tax = '-100.00'
    summary.totals.total_tax = '230329.00'
    view.rerender(panel())
    expect(screen.queryByRole('figure')).toBeNull()
    summary.totals.total_tax = '0.00'
    view.rerender(panel())
    expect(screen.queryByRole('figure')).toBeNull()
    expect(screen.getByText('By jurisdiction')).toBeTruthy()
  })
})

describe('SummaryPanel — per-earner payroll rows', () => {
  it('renders one sub-row per earner under Social Security and Disability on a two-earner year', () => {
    const { container } = render(
      <SummaryPanel summary={twoEarnerSummary()} filingStatus="married_joint" />,
    )
    // Two per-worker jurisdictions, two earners: four lines, in the engine's column order
    // under the row each belongs to.
    const [alexSS, samSS, alexSDI, samSDI] = subRows(container)

    // Alex's Social Security: their OWN wage base and their own cap — the household row
    // above cannot say either, because it is the sum of two different bases.
    expect(within(alexSS).getByText('Alex')).toBeTruthy()
    expect(alexSS.textContent).toContain('$300,000.00')
    expect(alexSS.textContent).toContain('$184,500.00')
    expect(alexSS.textContent).toContain('$11,439.00')
    expect(alexSS.textContent).toContain('3.8%')
    expect(within(alexSS).getByText('capped at $184,500.00')).toBeTruthy()
    expect(within(alexSS).getByText('default')).toBeTruthy()

    // Sam is under the base: nothing was capped, so nothing says so.
    expect(within(samSS).getByText('Sam')).toBeTruthy()
    expect(samSS.textContent).toContain('$7,440.00')
    expect(samSS.textContent).toContain('6.2%')
    expect(samSS.textContent).not.toContain('capped at')

    // Disability: Alex walks a table of their own at 1%, Sam the year's default at 1.3% —
    // which is the whole reason the two rows cannot be one.
    expect(within(alexSDI).getByText('Alex')).toBeTruthy()
    expect(within(alexSDI).getByText('own table')).toBeTruthy()
    expect(alexSDI.textContent).toContain('$3,000.00')
    expect(alexSDI.textContent).toContain('1.0%')
    expect(within(samSDI).getByText('default')).toBeTruthy()
    expect(samSDI.textContent).toContain('1.3%')
    // The cap sentence belongs to Social Security alone: an SDI base that differs from W-2
    // wages is not a statutory wage base, and calling it one would be a guess.
    expect(alexSDI.textContent).not.toContain('capped at')
  })

  it('renders a sub-row for a single earner who uses their own table', () => {
    const { container } = render(
      <SummaryPanel
        summary={summaryFixture({
          disability: {
            w2_income: '420000.00', taxable_wages: '420000.00', tax: '4200.00',
            effective_rate: '0.010000',
            per_person: [
              {
                person_id: 1, name: 'Alex', w2_income: '420000.00',
                taxable_wages: '420000.00', tax: '4200.00', effective_rate: '0.010000',
                table: 'own',
              },
            ],
          },
        })}
        filingStatus="single"
      />,
    )
    // One earner, but the figure is NOT the year's default table: the line says whose rates
    // produced it, which is the only place that fact appears.
    const rows = subRows(container)
    expect(rows).toHaveLength(1)
    expect(within(rows[0]).getByText('Alex')).toBeTruthy()
    expect(within(rows[0]).getByText('own table')).toBeTruthy()
  })

  it('says nothing about a cap for an earner whose own table taxes nothing', () => {
    const { container } = render(
      <SummaryPanel
        summary={summaryFixture({
          social_security: {
            w2_income: '420000.00', taxable_wages: '0.00', tax: '0.00',
            effective_rate: '0.000000',
            per_person: [
              {
                person_id: 1, name: 'Alex', w2_income: '420000.00',
                taxable_wages: '0.00', tax: '0.00', effective_rate: '0.000000',
                table: 'own',
              },
            ],
          },
        })}
        filingStatus="single"
      />,
    )
    // An all-zero table is the SS-EXEMPT job (spec §2.2): it taxes nothing and reports no
    // taxable wages at all. A base of 0 is below the earner's wages, but it is not a wage
    // base the walk stopped at — "capped at $0.00" would name a cap that does not exist.
    const rows = subRows(container)
    expect(rows).toHaveLength(1)
    expect(within(rows[0]).getByText('Alex')).toBeTruthy()
    expect(within(rows[0]).getByText('own table')).toBeTruthy()
    expect(rows[0].textContent).not.toContain('capped at')
  })

  it('renders no sub-rows for a single earner on the default table', () => {
    const { container } = render(
      <SummaryPanel
        summary={summaryFixture({
          social_security: {
            w2_income: '420000.00', taxable_wages: '304500.00', tax: '18879.00',
            effective_rate: '0.044950',
            per_person: [
              {
                person_id: 1, name: 'Alex', w2_income: '420000.00',
                taxable_wages: '304500.00', tax: '18879.00', effective_rate: '0.044950',
                table: 'default',
              },
            ],
          },
        })}
        filingStatus="single"
      />,
    )
    // A sub-row is an EXPLANATION, and one earner on the year's own table has nothing to
    // explain: that year reads exactly as it did before per-person tables existed.
    expect(subRows(container)).toHaveLength(0)
    expect(screen.getByText('Social Security')).toBeTruthy()
    expect(screen.queryByText('Alex')).toBeNull()
  })

  it('renders no sub-rows for a stored payload that predates per_person', () => {
    // The pinned golden shape: the sections carry no list at all, and the table is the six
    // household rows it has always been.
    const { container } = render(
      <SummaryPanel summary={summaryFixture()} filingStatus="single" />,
    )
    expect(subRows(container)).toHaveLength(0)
    expect(screen.getByText('Social Security')).toBeTruthy()
    expect(screen.getByText('Disability')).toBeTruthy()
  })

  it('names the Tax tables view in the missing-tables call to action and offers a door into it', () => {
    const goTo = vi.fn()
    render(
      <SummaryPanel
        summary={summaryFixture({ brackets_missing_for_status: ['federal', 'state'] })}
        filingStatus="married_joint"
        goTo={goTo}
      />,
    )
    // Nothing on this tab is "below" any more (2026-09-13 polish spec §14; audit C1).
    expect(
      screen.getByText(/In Tax tables, pick the Married filing jointly tab and clone 2026/),
    ).toBeTruthy()
    expect(screen.queryByText(/Bracket tables.*below/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open Tax tables' }))
    expect(goTo).toHaveBeenCalledWith('tables')
  })

  it('renders the call to action without a door when the page hands no goTo', () => {
    render(
      <SummaryPanel
        summary={summaryFixture({ brackets_missing_for_status: ['federal'] })}
        filingStatus="single"
      />,
    )
    expect(screen.getByText(/Enter 2026's rates in Tax tables/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open Tax tables' })).toBeNull()
  })
})

describe('SummaryPanel — the filing-status note and the deduction door (2026-12-07 filing-status spec §13)', () => {
  const DEDUCTION = 'No standard or itemized deduction entered for 2026 — federal tax is overstated'

  it('names a cheaper status, and its door opens the comparison', () => {
    const goTo = vi.fn()
    render(
      <SummaryPanel
        summary={summaryFixture()}
        filingStatus="married_joint"
        goTo={goTo}
        cheaper={{ status: 'married_separate', saves: '1250.00' }}
      />,
    )
    const note = screen.getByText(
      'Married filing separately would cost $1,250.00 less than Married filing jointly for 2026.',
    )
    expect(note.classList.contains('tax-filing-note')).toBe(true)
    // At rest: nothing about it says it is being refreshed.
    expect(note.classList.contains('is-loading')).toBe(false)
    expect(note.getAttribute('aria-busy')).toBeNull()
    // Under the tiles, so its late arrival never pushes them down.
    expect(note.previousElementSibling?.className).toBe('kpi-row metric-strip')
    const compare = within(note).getByRole('button', { name: 'Compare filing statuses for 2026' })
    expect(compare.textContent).toBe('Compare →')
    fireEvent.click(compare)
    expect(goTo).toHaveBeenCalledWith('filing')
  })

  it('dims the note, and says it is busy, while the comparison behind it is asked again', () => {
    render(
      <SummaryPanel
        summary={summaryFixture()}
        filingStatus="married_joint"
        goTo={vi.fn()}
        cheaper={{ status: 'married_separate', saves: '1250.00' }}
        cheaperBusy
      />,
    )
    const note = document.querySelector('.tax-filing-note')
    expect(note?.classList.contains('loading-dim')).toBe(true)
    expect(note?.classList.contains('is-loading')).toBe(true)
    expect(note?.getAttribute('aria-busy')).toBe('true')
  })

  it('says nothing when the year is already on its cheapest status', () => {
    render(<SummaryPanel summary={summaryFixture()} filingStatus="married_joint" goTo={vi.fn()} />)
    expect(document.querySelector('.tax-filing-note')).toBeNull()
  })

  it('measures a married year still filed Single against two Single returns, without a view switch', () => {
    render(
      <SummaryPanel
        summary={summaryFixture()}
        filingStatus="single"
        cheaper={{ status: 'married_joint', saves: '1550.00' }}
      />,
    )
    const note = document.querySelector('.tax-filing-note')
    expect(note?.textContent).toBe('Married filing jointly would cost $1,550.00 less than two Single returns for 2026.')
    expect(note?.querySelector('button')).toBeNull()
  })

  it('measures a year filed separately against both its returns, not the one the tiles show', () => {
    // The tiles above are the primary's return alone (spec §2.7); the amount is the whole
    // separate column's, both returns — the same reason a Single year reads "two Single returns".
    render(
      <SummaryPanel
        summary={summaryFixture()}
        filingStatus="married_separate"
        cheaper={{ status: 'married_joint', saves: '1250.00' }}
      />,
    )
    const note = document.querySelector('.tax-filing-note')
    expect(note?.textContent).toBe('Married filing jointly would cost $1,250.00 less than two separate returns for 2026.')
  })

  it('gives the missing-deduction alert a door to the year’s own status tab', () => {
    const openTables = vi.fn()
    render(
      <SummaryPanel
        summary={summaryFixture({ warnings: [DEDUCTION] })}
        filingStatus="married_joint"
        openTables={openTables}
      />,
    )
    const alert = screen.getByRole('alert')
    // The engine's sentence stays verbatim, as the alert's first paragraph.
    expect(alert.querySelector('p')?.textContent).toBe(DEDUCTION)
    fireEvent.click(within(alert).getByRole('button', { name: 'Set the standard deduction in Tax tables' }))
    expect(openTables).toHaveBeenCalledWith('married_joint')
  })

  it('keeps the alert to the engine’s sentence when there is no door to offer', () => {
    render(<SummaryPanel summary={summaryFixture({ warnings: [DEDUCTION] })} filingStatus="single" />)
    expect(screen.getByRole('alert').textContent).toBe(DEDUCTION)
  })
})
