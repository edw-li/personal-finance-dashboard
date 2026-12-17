import { act, cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react'
import { useState, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { TaxInputsOut, WithholdingOut } from '../../types/api'
import WithholdingPanel from './WithholdingPanel'
import { ConfirmProvider } from '../feedback/confirm'

// Every case mounts inside a router: the nudge under the unsplit card links to the Paycheck
// page, and a <Link> outside a Router throws.
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: ({ children }) => <MemoryRouter><ConfirmProvider>{children}</ConfirmProvider></MemoryRouter> })

// The two calls this card makes: its own feed, and (D4) the inputs PUT the Apply chip fires.
// JURISDICTIONS and the other taxes helpers stay real — nothing here touches them, but the
// page-level module is shared (TaxesPage.test.tsx's mock).
vi.mock('../../api/taxes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/taxes')>()),
  fetchWithholding: vi.fn(),
  putTaxInputs: vi.fn(),
  putTaxInputsLogged: vi.fn(),
}))
import { fetchWithholding, putTaxInputs, putTaxInputsLogged } from '../../api/taxes'

// A promise this file settles by hand — the only way to hold two loads in flight at once and
// choose which one answers first (TaxesPage.test.tsx's).
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * The wire payload of GET /taxes/years/{year}/withholding, and an internally CONSISTENT one:
 * salary 88,000.00 + vest supplemental 15,470.40 (48,000 x 0.3223) + vest FICA 1,116.18 is the
 * 104,586.58 projected total, and 123,456.78 of liability less that total is the 18,870.20
 * balance. The safe harbor is the LESSER of its two statutory legs — 110% of the prior
 * year's 110,000.00 is 121,000.00, 90% of this year's 123,456.78 is 111,111.10, so the
 * current-year leg binds — and the projection does not reach it, so `met` is false, exactly
 * as the server would compute it.
 */
function fixture(overrides: Partial<WithholdingOut> = {}): WithholdingOut {
  return {
    year: 2026,
    filing_status: 'single',
    liability_total: '123456.78',
    salary: { ytd: '58666.67', projected: '88000.00' },
    vest: {
      income_ytd: '31500.00',
      income_projected: '48000.00',
      supplemental_ytd: '10152.45',
      supplemental_projected: '15470.40',
      fica_ytd: '456.75',
      fica_projected: '1116.18',
    },
    total: { ytd: '69275.87', projected: '104586.58' },
    balance_projected: '18870.20',
    checks_elapsed: 16,
    checks_total: 24,
    partner_wages: null,
    partner_withheld_fed: null,
    partner_withheld_state: null,
    partner_source: 'entered',
    partner_salary: null,
    additional_medicare_gap: '0.00',
    brackets_missing_for_status: [],
    // The ordinary state: nobody has typed the two paystub rates yet.
    jurisdictions: null,
    safe_harbor: {
      prior_year: 2025,
      prior_total_tax: '110000.00',
      prior_agi: '400000.00',
      multiplier: '1.10',
      threshold: '121000.00',
      prior_filing_status: 'single',
      current_year_threshold: '111111.10',
      effective_threshold: '111111.10',
      met: false,
    },
    warnings: [],
    ...overrides,
  }
}

/**
 * The same payload with the split available — the server's own figures from
 * test_withholding_api's `split_world`: a federal refund, a California shortfall, and a
 * payroll leg that is informational only (no remedy, no harbor).
 */
function withSplit(overrides: Partial<WithholdingOut> = {}): WithholdingOut {
  return fixture({
    jurisdictions: {
      federal: {
        liability: '60000.00',
        withheld_ytd: '31570.00',
        withheld_projected: '63580.00',
        balance: '-3580.00',
        // The formula is max(balance, 0) over the checks left, so a refund reads 0.00 —
        // and the card must not turn that into an instruction.
        remedy_per_check: '0.00',
        safe_harbor: {
          prior_year: 2025,
          prior_total_tax: '40000.00',
          prior_agi: '400000.00',
          multiplier: '1.10',
          threshold: '44000.00',
          prior_filing_status: 'single',
          current_year_threshold: '54000.00',
          effective_threshold: '44000.00',
          met: true,
        },
      },
      state: {
        liability: '30000.00',
        withheld_ytd: '11286.00',
        withheld_projected: '22159.50',
        balance: '7840.50',
        remedy_per_check: '603.12',
        safe_harbor: {
          prior_year: null,
          prior_total_tax: null,
          prior_agi: null,
          multiplier: null,
          threshold: null,
          prior_filing_status: null,
          current_year_threshold: '27000.00',
          effective_threshold: '27000.00',
          met: false,
        },
      },
      payroll: {
        liability: '25753.20',
        withheld_ytd: '8489.00',
        withheld_projected: '11143.50',
        balance: '14609.70',
        remedy_per_check: null,
        safe_harbor: null,
      },
    },
    ...overrides,
  })
}

/** The married payload the partner cases share. */
function married(overrides: Partial<WithholdingOut> = {}): WithholdingOut {
  return fixture({
    filing_status: 'married_joint',
    partner_wages: '150000.00',
    partner_withheld_fed: '18000.00',
    partner_withheld_state: '6000.00',
    additional_medicare_gap: '900.00',
    ...overrides,
  })
}

// The answer's parts (2026-12-16 secondary tabs spec §1): the three stat tiles became one
// verdict with its sum, a track and facts; these read them by their classes and roles.
function part(selector: string, root: ParentNode = document): HTMLElement {
  const node = root.querySelector(selector)
  if (node === null) throw new Error(`nothing matches ${selector}`)
  return node as HTMLElement
}
const verdict = (root: ParentNode = document) => part('.wio-verdict', root)
const words = (root: ParentNode = document) => part('.wio-words', root)
const sub = () => part('.wio-sub')
const action = () => document.querySelector<HTMLElement>('aside.wio-act')
const COMBINED_TRACK = 'Projected tax against projected withholding'
const track = (name = COMBINED_TRACK) => screen.getByRole('figure', { name })
const segments = (figure: HTMLElement) =>
  [...figure.querySelectorAll('.wio-seg')].map((segment) => segment.className.replace('wio-seg is-', ''))
const legend = (figure: HTMLElement) =>
  [...figure.querySelectorAll('figcaption > span')].map((key) => key.textContent)
const facts = () => [...document.querySelectorAll('.wio-facts')].map((line) => line.textContent)
const notes = () => [...document.querySelectorAll<HTMLElement>('.wio-notes > li')]
const leg = (title: string) =>
  screen.getByRole('heading', { name: new RegExp(`^${title}`) }).closest('.wio-leg') as HTMLElement
// The answer is up: the combined kicker (the split's reads "… by jurisdiction").
const loaded = () => screen.findByText('Projected balance')

// The panel's own Retry, named apart from the page's year-list one.
const retryButton = () =>
  screen.getByRole('button', { name: 'Retry loading the withholding estimate' })

beforeEach(() => {
  vi.mocked(putTaxInputsLogged).mockImplementation(async (year, body) => ({ data: await putTaxInputs(year, body), batchId: "vest-batch" }))
  vi.mocked(fetchWithholding).mockResolvedValue(fixture())
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('WithholdingPanel', () => {
  // Spec §1.2: the three tiles became one answer — the balance as the verdict, the tax and the
  // withholding in the sum under it, and the track's legend with every figure.
  it('loads the year on mount and draws the answer verbatim', async () => {
    render(<WithholdingPanel year={2026} />)
    // The heading is up from the first paint; the figures are what the request is for.
    expect(screen.getByText('Will I owe? — 2026')).toBeTruthy()
    expect(screen.getByText('Loading…')).toBeTruthy()

    await loaded()
    expect(screen.queryByText('Loading…')).toBeNull()
    expect(vi.mocked(fetchWithholding)).toHaveBeenCalledWith(2026)
    expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(1)

    // Every figure is the server's, formatted and never re-derived (global rule 9).
    expect(verdict().querySelector('.figure-text')?.textContent).toBe('$18,870.20')
    expect(sub().textContent).toBe('$123,456.78 projected tax − $104,586.58 projected withholding')
    expect(legend(track())).toEqual([
      'Withheld so far · $69,275.87',
      'Projected for the year · $104,586.58',
      'To pay at filing · $18,870.20',
      'Projected tax $123,456.78',
    ])
    // The kicker, the legend key and the total carry the three tiles' hints.
    expect(screen.getByRole('button', { name: 'About Liability minus projected withholding…' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'About Salary checks at your…' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'About The tax engine’s total…' })).toBeTruthy()
  })

  // 2026-09-25 polish spec §4.4 (TPC-18), moved into the sum line by spec §1.2.
  it('puts the effective rate in the sum line, and drops the parenthesis without one', async () => {
    render(<WithholdingPanel year={2026} effectiveRate="0.273" />)
    await loaded()
    expect(sub().textContent).toBe('$123,456.78 projected tax (27.3% effective) − $104,586.58 projected withholding')
    cleanup()
    render(<WithholdingPanel year={2026} effectiveRate={null} />)
    await loaded()
    expect(sub().textContent).toContain('projected tax (not computed) −')
    cleanup()
    render(<WithholdingPanel year={2026} />)
    await loaded()
    expect(sub().textContent).not.toContain('(')
  })

  it('nudges toward the paystub rates while the split is unavailable', async () => {
    render(<WithholdingPanel year={2026} />)
    const nudge = await screen.findByText(/Enter the federal and state rates from a paystub on your/)
    // Spec §1.5: the nudge is the action card's last block.
    expect(nudge.closest('aside.wio-act')).not.toBeNull()
    expect(screen.getByRole('link', { name: 'paycheck profile' }).getAttribute('href')).toBe(
      '/paycheck',
    )
    // The combined answer is the one on screen.
    expect(verdict().textContent).toContain('$18,870.20')
    expect(screen.queryByText('Projected balance by jurisdiction')).toBeNull()
  })

  // Spec §1.4: two verdicts lead, each with its words, tone, hint and own track.
  it('answers per jurisdiction when the rates are entered', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(withSplit())
    render(<WithholdingPanel year={2026} />)

    expect(await screen.findByText('Projected balance by jurisdiction')).toBeTruthy()
    // A federal refund and a California shortfall are two facts, each with its own words
    // and its own tone — which is the whole point of the split.
    const federal = leg('Federal')
    expect(verdict(federal).textContent).toContain('$3,580.00')
    expect(words(federal).textContent).toBe('▼refund expected')
    expect(words(federal).className).toContain('delta-positive')
    const california = leg('California')
    expect(verdict(california).textContent).toContain('$7,840.50')
    expect(words(california).textContent).toBe('▲to pay at filing')
    expect(words(california).className).toContain('delta-negative')
    // Each title keeps its tile's hint, which names the form a shortfall is fixed on.
    expect(within(federal).getByRole('button', { name: 'About Federal income tax —…' })).toBeTruthy()
    expect(within(california).getByRole('button', { name: 'About California income tax minus…' })).toBeTruthy()
    // Each leg has its own track on its own figures, the harbor named without "(approx.)".
    const federalTrack = track('Federal tax against federal withholding')
    expect(legend(federalTrack)).toEqual([
      'Withheld so far · $31,570.00',
      'Projected for the year · $63,580.00',
      'Refund expected · $3,580.00',
      'Federal tax $60,000.00',
    ])
    expect(federalTrack.textContent).toContain('Safe harbor $44,000.00 · covered')
    const stateTrack = track('California tax against California withholding')
    expect(legend(stateTrack)).toContain('To pay at filing · $7,840.50')
    expect(legend(stateTrack)).toContain('California tax $30,000.00')
    expect(stateTrack.textContent).toContain('Safe harbor $27,000.00 · not covered')
    expect(screen.queryByRole('figure', { name: COMBINED_TRACK })).toBeNull()
    // Payroll is informational: what will be withheld against what is owed, with its hint.
    expect(facts()).toContain('Payroll taxes $11,143.50 withheld · $25,753 owed')
    expect(screen.getByRole('button', { name: 'About Medicare, Social Security and…' })).toBeTruthy()
    // The combined answer gives way to them; the combined figures keep one line, verbatim.
    expect(screen.queryByText('Projected balance')).toBeNull()
    expect(facts()).toContain(
      'Combined: $123,456.78 tax · $104,586.58 projected withholding · $18,870.20 to pay at filing',
    )
    // ...and the nudge is gone, because there is nothing left to do about it.
    expect(screen.queryByText(/Enter the federal and state rates/)).toBeNull()
  })

  // Spec §1.5, split remedy: one line per leg with a positive remedy, one closing count.
  it('aims each remedy at the form that jurisdiction is actually fixed on', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(withSplit())
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Projected balance by jurisdiction')

    const card = action()!
    expect(within(card).getByRole('heading', { name: 'To close the gap' })).toBeTruthy()
    // The federal leg is a refund (remedy 0.00) and payroll has no form at all, so neither
    // asks for anything.
    expect([...card.querySelectorAll('.wio-act-main')].map((line) => line.textContent)).toEqual([
      'Add $603.12 per remaining paycheck',
    ])
    expect([...card.querySelectorAll('.wio-act-meta')].map((line) => line.textContent)).toEqual([
      'DE 4',
      '8 of 24 checks left this year',
    ])
    expect(within(card).queryByText(/W-4 line 4c/)).toBeNull()
  })

  it('names a positive federal shortfall on the W-4, not on the DE 4', async () => {
    // The mirror of the case above: this household under-withheld federally too, so both
    // legs owe and each line names its own form.
    const owing = withSplit()
    owing.jurisdictions = {
      ...owing.jurisdictions!,
      federal: {
        ...owing.jurisdictions!.federal,
        balance: '6500.00',
        remedy_per_check: '500.00',
      },
    }
    vi.mocked(fetchWithholding).mockResolvedValue(owing)
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Projected balance by jurisdiction')

    const card = action()!
    expect([...card.querySelectorAll('.wio-act-main')].map((line) => line.textContent)).toEqual([
      'Add $500.00 per remaining paycheck',
      'Add $603.12 per remaining paycheck',
    ])
    // Both forms name themselves; neither borrows the other's; one closing count.
    expect([...card.querySelectorAll('.wio-act-meta')].map((line) => line.textContent)).toEqual([
      'W-4 line 4c',
      'DE 4',
      '8 of 24 checks left this year',
    ])
    expect(words(leg('Federal')).textContent).toContain('to pay at filing')
  })

  it('draws no action card under a split whose checks are spent', async () => {
    const spent = withSplit({ checks_elapsed: 24 })
    spent.jurisdictions = {
      ...spent.jurisdictions!,
      state: { ...spent.jurisdictions!.state, remedy_per_check: null },
    }
    vi.mocked(fetchWithholding).mockResolvedValue(spent)
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Projected balance by jurisdiction')
    // Nothing to price, no remedy, no nudge: the aside is not rendered at all (spec §1.5).
    expect(action()).toBeNull()
    expect(screen.queryByText(/per remaining paycheck/)).toBeNull()
  })

  it('gives each jurisdiction its own safe-harbor sentence instead of the combined one', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(withSplit())
    render(<WithholdingPanel year={2026} />)

    expect(
      await screen.findByText(
        "Federal safe harbor: the lesser of 110% of 2025's federal tax ($44,000.00) and 90% of " +
          "this year's projected liability ($54,000.00) is $44,000.00 — the prior-year leg " +
          'binds; covered by projected withholding',
      ),
    ).toBeTruthy()
    // California here has only the current-year leg (a first year, or the $1M rule), so the
    // survivor's own figure IS the threshold and is named once. Where the prior leg DOES
    // exist, its noun is that jurisdiction's tax — "total tax" beside $44,000.00 of a
    // $110,000.00 return would read as an arithmetic error.
    expect(
      screen.getByText(
        "California safe harbor: 90% of this year's projected liability is $27,000.00 — NOT " +
          'covered by projected withholding',
      ),
    ).toBeTruthy()
    // The approximate all-in sentence is superseded, not stacked on top of them.
    expect(screen.queryByText(/Safe harbor \(approx\.\)/)).toBeNull()
  })

  it('shows the split with no figures when the engine refused the year', async () => {
    const refused = withSplit({ liability_total: null, balance_projected: null })
    refused.jurisdictions = {
      federal: {
        liability: null,
        withheld_ytd: '31570.00',
        withheld_projected: '63580.00',
        balance: null,
        remedy_per_check: null,
        safe_harbor: null,
      },
      state: {
        liability: null,
        withheld_ytd: '11286.00',
        withheld_projected: '22159.50',
        balance: null,
        remedy_per_check: null,
        safe_harbor: null,
      },
      payroll: {
        liability: null,
        withheld_ytd: '8489.00',
        withheld_projected: '11143.50',
        balance: null,
        remedy_per_check: null,
        safe_harbor: null,
      },
    }
    vi.mocked(fetchWithholding).mockResolvedValue(refused)
    render(<WithholdingPanel year={2026} />)

    await screen.findByText('Projected balance by jurisdiction')
    // Nothing is known, so the verdict says nothing rather than a confident "dead even".
    expect(verdict(leg('Federal')).textContent).toContain('—')
    expect(words(leg('Federal')).textContent).toBe('no liability to compare')
    expect(screen.queryAllByRole('figure')).toHaveLength(0)
    expect(screen.queryByText(/per remaining paycheck/)).toBeNull()
  })

  it('reads a POSITIVE balance as money to pay, in words and in the bad tone', async () => {
    render(<WithholdingPanel year={2026} />)
    await loaded()

    // The magnitude, unsigned — the judgment is carried by the words beside it.
    expect(verdict().textContent).toContain('$18,870.20')
    expect(verdict().textContent).not.toContain('-$18,870.20')
    // Owing is the BAD direction (colour), on a number that went UP (glyph): the two channels
    // deliberately disagree.
    expect(words().className).toContain('delta-negative')
    expect(words().textContent).toBe('▲to pay at filing')
  })

  it('reads a NEGATIVE balance as a refund, in the good tone', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(fixture({ balance_projected: '-2450.75' }))
    render(<WithholdingPanel year={2026} />)
    await loaded()

    expect(verdict().textContent).toContain('$2,450.75')
    expect(words().textContent).toBe('▼refund expected')
    expect(words().className).toContain('delta-positive')
  })

  it('reads a balance of exactly zero as neither, with no arrow at all', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(fixture({ balance_projected: '0.00' }))
    render(<WithholdingPanel year={2026} />)
    await loaded()

    expect(verdict().textContent).toContain('$0.00')
    // A green ▲ on a flat balance is a lie in every direction (utils/tone.ts's zero rule).
    expect(words().textContent).toBe('dead even')
    expect(words().className).not.toContain('delta-')
  })

  // Spec §1.2 facts line 1: today's drill hint without its first clause, which the legend says.
  it('writes the checks and vest income out of the payload', async () => {
    render(<WithholdingPanel year={2026} />)
    await loaded()
    expect(facts()).toEqual(['16 of 24 checks · vest income so far $31,500.00'])
  })

  // --- spec §1.2: the track, state by state ----------------------------------------------

  it('draws an owing year as withheld, to come and the gap, with the harbor tick not covered', async () => {
    render(<WithholdingPanel year={2026} />)
    await loaded()
    const figure = track()
    expect(segments(figure)).toEqual(['sofar', 'tocome', 'gap'])
    // flex-grow weights are ratios of the server's own strings; no figure is printed for them.
    const grows = [...figure.querySelectorAll<HTMLElement>('.wio-seg')].map((segment) => Number(segment.style.flexGrow))
    expect(grows[0]).toBeCloseTo(69275.87, 2)
    expect(grows[1]).toBeCloseTo(35310.71, 2)
    expect(grows[2]).toBeCloseTo(18870.2, 2)
    const label = part('.wio-tick-label', figure)
    expect(label.textContent).toBe('Safe harbor (approx.) $111,111.10 · not covered')
    expect(part('b', label).className).toBe('is-unmet')
    // 111,111.10 on the 123,456.78 scale is 90%: the label sits left of the tick.
    expect(label.className).toContain('is-left')
    expect(parseFloat(label.style.getPropertyValue('--at'))).toBeCloseTo(90, 3)
    // Segments and ticks are pictures; the legend carries the figures.
    expect(part('.wio-bar', figure).getAttribute('aria-hidden')).toBe('true')
    expect(part('.wio-tick', figure).getAttribute('aria-hidden')).toBe('true')
    expect(figure.querySelector('.wio-tick.is-liability')).toBeNull()
  })

  it('draws a refund past the liability in green, with a liability tick and a covered harbor', async () => {
    // Consistent invented figures: 102,450.75 withheld against 100,000.00 of tax.
    vi.mocked(fetchWithholding).mockResolvedValue(
      fixture({
        liability_total: '100000.00',
        total: { ytd: '69275.87', projected: '102450.75' },
        balance_projected: '-2450.75',
        safe_harbor: { ...fixture().safe_harbor!, current_year_threshold: '90000.00', effective_threshold: '90000.00', met: true },
      }),
    )
    render(<WithholdingPanel year={2026} />)
    await loaded()
    const figure = track()
    expect(segments(figure)).toEqual(['sofar', 'tocome', 'over-tocome'])
    expect(figure.querySelector('.wio-tick.is-liability')).not.toBeNull()
    expect(legend(figure)).toEqual([
      'Withheld so far · $69,275.87',
      'Projected for the year · $102,450.75',
      'Refund expected · $2,450.75',
      'Projected tax $100,000.00',
    ])
    const label = part('.wio-tick-label', figure)
    expect(label.textContent).toBe('Safe harbor (approx.) $90,000.00 · covered')
    expect(part('b', label).className).toBe('is-met')
    // No remedy on a refund: the action card only nudges.
    expect(within(action()!).getByRole('heading', { name: 'Sharpen this estimate' })).toBeTruthy()
  })

  it('draws an even year as two segments, with no balance key', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(
      fixture({ liability_total: '104586.58', balance_projected: '0.00', safe_harbor: null }),
    )
    render(<WithholdingPanel year={2026} />)
    await loaded()
    const figure = track()
    expect(segments(figure)).toEqual(['sofar', 'tocome'])
    expect(legend(figure)).toEqual([
      'Withheld so far · $69,275.87',
      'Projected for the year · $104,586.58',
      'Projected tax $104,586.58',
    ])
    expect(figure.querySelector('.wio-tick')).toBeNull()
    expect(figure.querySelector('.wio-tick-label')).toBeNull()
  })

  // --- spec §1.5: the action card --------------------------------------------------------

  it('promotes the remedy to the card’s call to action, with the nudge under a hairline', async () => {
    render(<WithholdingPanel year={2026} />)
    await loaded()
    const card = action()!
    expect(within(card).getByRole('heading', { name: 'To close the gap' })).toBeTruthy()
    // 18,870.20 over the 8 checks still to come (24 − 16): the display-only split.
    expect(part('.wio-act-main', card).textContent).toBe('Add $2,358.78 per remaining paycheck')
    expect(part('.wio-act-meta', card).textContent).toBe('W-4 line 4c · 8 of 24 checks left this year')
    expect(part('.wio-act-alt', card).className).toContain('has-rule')
  })

  it('only nudges once the checks are spent, with no hairline above it', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(fixture({ checks_elapsed: 24 }))
    render(<WithholdingPanel year={2026} />)
    await loaded()
    const card = action()!
    expect(within(card).getByRole('heading', { name: 'Sharpen this estimate' })).toBeTruthy()
    expect(card.querySelector('.wio-act-main')).toBeNull()
    expect(part('.wio-act-alt', card).className).not.toContain('has-rule')
  })

  it('says the safe-harbor threshold was NOT covered when the server says so', async () => {
    render(<WithholdingPanel year={2026} />)
    expect(
      await screen.findByText(
        "Safe harbor (approx.): the lesser of 110% of 2025's total tax ($121,000.00) and 90% of this year's projected liability ($111,111.10) is $111,111.10 — the current-year leg binds; NOT covered by projected withholding",
      ),
    ).toBeTruthy()
  })

  it('says covered when the projection clears the threshold', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(
      fixture({
        safe_harbor: {
          prior_year: 2025,
          prior_total_tax: '90000.00',
          prior_agi: '400000.00',
          multiplier: '1.10',
          threshold: '99000.00',
          prior_filing_status: 'single',
          current_year_threshold: '111111.10',
          effective_threshold: '99000.00',
          met: true,
        },
      }),
    )
    render(<WithholdingPanel year={2026} />)
    expect(
      await screen.findByText(
        "Safe harbor (approx.): the lesser of 110% of 2025's total tax ($99,000.00) and 90% of this year's projected liability ($111,111.10) is $99,000.00 — the prior-year leg binds; covered by projected withholding",
      ),
    ).toBeTruthy()
  })

  it('renders the current-year leg alone when there is no prior return', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(
      fixture({
        safe_harbor: {
          prior_year: null,
          prior_total_tax: null,
          prior_agi: null,
          multiplier: null,
          threshold: null,
          prior_filing_status: null,
          current_year_threshold: '111111.10',
          effective_threshold: '111111.10',
          met: false,
        },
      }),
    )
    render(<WithholdingPanel year={2026} />)
    expect(
      await screen.findByText(
        "Safe harbor (approx.): 90% of this year's projected liability is $111,111.10 — NOT covered by projected withholding",
      ),
    ).toBeTruthy()
    // No prior return -> no wedding-year note either.
    expect(screen.queryByText(/still the legal safe harbor/)).toBeNull()
  })

  it('renders the prior-year leg alone when the engine refused this year', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(
      fixture({
        liability_total: null,
        balance_projected: null,
        safe_harbor: {
          prior_year: 2025,
          prior_total_tax: '110000.00',
          prior_agi: '400000.00',
          multiplier: '1.10',
          threshold: '121000.00',
          prior_filing_status: 'single',
          current_year_threshold: null,
          effective_threshold: '121000.00',
          met: false,
        },
      }),
    )
    render(<WithholdingPanel year={2026} />)
    expect(
      await screen.findByText(
        "Safe harbor (approx.): 110% of 2025's total tax is $121,000.00 — NOT covered by projected withholding",
      ),
    ).toBeTruthy()
  })

  it('renders NOTHING about safe harbor when the server sent none', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(fixture({ safe_harbor: null }))
    render(<WithholdingPanel year={2026} />)
    await loaded()

    // A missing prior year is the normal first-year case and arrives with no warning of its
    // own — so there is no absence here to explain, and inventing copy for it would be this
    // card answering a question the server never asked.
    expect(screen.queryByText(/safe harbor/i)).toBeNull()
  })

  it('nudges the W-2 inputs only while the year has vest income to declare', async () => {
    render(<WithholdingPanel year={2026} />)
    expect(
      await screen.findByText(
        // The inputs form the reader has to fix this in lives on the Inputs tab — named, never "below".
        "This year's vests imply ≈$48,000.00 of W-2 income at vest prices — make sure your W-2 inputs in the Inputs view include it.",
      ),
    ).toBeTruthy()
    cleanup()

    // No vests this year (or every one of them excluded): there is nothing for the W-2 inputs
    // to be missing, and a "≈$0.00" nudge would be noise.
    vi.mocked(fetchWithholding).mockResolvedValue(
      fixture({
        vest: {
          income_ytd: '0.00',
          income_projected: '0.00',
          supplemental_ytd: '0.00',
          supplemental_projected: '0.00',
          fica_ytd: '0.00',
          fica_projected: '0.00',
        },
      }),
    )
    render(<WithholdingPanel year={2026} />)
    await loaded()
    expect(screen.queryByText(/vests imply/)).toBeNull()
  })

  it('always says how the estimate was made', async () => {
    render(<WithholdingPanel year={2026} />)
    // Every assumption that moves the balance above it: the check grid, the FICA stacking, and
    // the quote the future half is valued at — the last one is why the balance moves with the
    // stock. The lean is worded as a tendency, not a promise (additional-Medicare convexity
    // can run the other way, and an even grid is direction-neutral). The supplemental rates
    // name BOTH tiers and both California rates, because a card that only ever says 22% is
    // wrong for anyone whose vests and bonuses pass a million.
    expect(
      await screen.findByText(
        /Semi-monthly checks are priced on the real paydays \(the 15th and the last day of the month, moved back to a business day\); other pay cadences use an even calendar grid\. Vest FICA stacks on top of salary rather than by date — an approximation that tends to err toward owing more\. Future vests are valued at the latest quote\. Supplemental rates: 22% federal, rising to 37% above \$1,000,000 of vests and bonuses in a year; California 10\.23% on vests and 6\.6% on bonuses\./,
      ),
    ).toBeTruthy()
  })

  it('renders every server warning as a sentence, beside the estimate rather than over it', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(
      fixture({
        warnings: [
          'vest on 2026-02-18 has no stored price — excluded from the estimate',
          'no usable paycheck profile — salary withholding estimated as 0',
        ],
      }),
    )
    render(<WithholdingPanel year={2026} />)

    expect(
      await screen.findByText('Vest on 2026-02-18 has no stored price — excluded from the estimate.'),
    ).toBeTruthy()
    expect(
      screen.getByText('No usable paycheck profile — salary withholding estimated as 0.'),
    ).toBeTruthy()
    // The estimate CAME BACK: these are asterisks on it, not a failure of it.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(sub().textContent).toContain('$123,456.78')
  })

  it('shows ONLY the banner when the first load fails, and refetches on Retry', async () => {
    vi.mocked(fetchWithholding)
      .mockRejectedValueOnce(new ApiError('withholding unavailable', 503))
      .mockResolvedValue(fixture())
    render(<WithholdingPanel year={2026} />)

    expect(await screen.findByText('withholding unavailable')).toBeTruthy()
    // Nothing behind it to be stale, and no "Loading…" under a request that already answered.
    expect(screen.queryByText(/may be showing earlier figures/)).toBeNull()
    expect(screen.queryByText('Loading…')).toBeNull()
    expect(document.querySelector('.wio')).toBeNull()

    fireEvent.click(retryButton())
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(2))
    await loaded()
    expect(sub().textContent).toContain('$123,456.78')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps the figures on screen when a RELOAD fails, and says they may be old', async () => {
    vi.mocked(fetchWithholding)
      .mockResolvedValueOnce(fixture())
      .mockRejectedValue(new ApiError('withholding unavailable', 503))
    // The year prop is the panel's other reload door: the page keys this card by year today,
    // so a switch remounts it — but the effect follows the prop, and a load that fails over a
    // card with figures on it must not blank them.
    const { rerender } = render(<WithholdingPanel year={2026} />)
    await loaded()

    rerender(<WithholdingPanel year={2027} />)
    expect(
      await screen.findByText('withholding unavailable — may be showing earlier figures.'),
    ).toBeTruthy()
    // Still there, dimmed but not dropped — a reload that failed did not make them untrue.
    expect(sub().textContent).toContain('$123,456.78')
    expect(vi.mocked(fetchWithholding)).toHaveBeenLastCalledWith(2027)
  })

  it('lets only the newest load land', async () => {
    const slow = deferred<WithholdingOut>()
    const fast = deferred<WithholdingOut>()
    vi.mocked(fetchWithholding)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    const { rerender } = render(<WithholdingPanel year={2026} />)
    rerender(<WithholdingPanel year={2027} />)
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(2))

    await act(async () => {
      fast.resolve(fixture({ year: 2027, liability_total: '99999.99' }))
    })
    await loaded()
    expect(sub().textContent).toContain('$99,999.99')

    // The first load answers LAST, carrying a year the card has already moved past.
    await act(async () => {
      slow.resolve(fixture({ liability_total: '11111.11' }))
    })
    expect(screen.queryAllByText('$11,111.11')).toHaveLength(0)
    expect(sub().textContent).toContain('$99,999.99')
  })

  // Spec §1.2 facts line 2: the partner block became one facts line with a badge.
  it('says nothing about a partner on a single year', async () => {
    render(<WithholdingPanel year={2026} />)
    await loaded()
    expect(screen.queryByText(/^Includes/)).toBeNull()
    expect(screen.queryByText(/your partner/)).toBeNull()
    expect(screen.queryByText(/Additional Medicare gap/)).toBeNull()
  })

  it('shows the partner figures and says which side is entered rather than simulated', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(married())
    render(<WithholdingPanel year={2026} />)
    await loaded()

    const line = screen.getByText(/^Includes/)
    expect(line.textContent).toBe(
      'Includes your partner entered, not simulated W-2 wages $150,000.00 · Federal withheld $18,000.00 · State withheld $6,000.00',
    )
    expect(part('.badge', line).textContent).toBe('entered, not simulated')
    // The card is read-only: the inputs form owns these three rows (they are seeded per-person
    // definitions, so it already renders an editable cell for each), and two write paths to
    // one row would race each other.
    expect(
      screen.getByText(
        /Your side is simulated from paycheck profiles; your partner’s is entered\. Edit all three in Inputs\./,
      ),
    ).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('says "not entered" rather than $0.00 for a withholding row the server left null', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(
      married({ partner_withheld_fed: null, partner_withheld_state: null }),
    )
    render(<WithholdingPanel year={2026} />)
    await loaded()
    // Blank and zero say very different things about a withholding figure.
    expect(within(screen.getByText(/^Includes/)).getAllByText('not entered')).toHaveLength(2)
  })

  // Spec §1.7: the trap is the first side finding, in the accent register, with its hint.
  it('explains the Additional-Medicare trap in one sentence when the gap is positive', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(married())
    render(<WithholdingPanel year={2026} />)
    await loaded()

    const [trap] = notes()
    expect(trap.textContent).toBe(
      'Additional Medicare gap ≈$900.00: each employer withholds the 0.9% surtax only above $200,000 of its own wages, but this return owes it on its combined wages above a lower threshold — wages that stay under the per-employer line still leave this much unwithheld.',
    )
    expect(trap.className).not.toContain('is-warn')
    expect(within(trap).getByRole('button', { name: 'About Form 8959. Close it…' })).toBeTruthy()
  })

  it('stays quiet about the gap when it is zero or negative', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(married({ additional_medicare_gap: '0.00' }))
    render(<WithholdingPanel year={2026} />)
    await loaded()
    expect(screen.queryByText(/Additional Medicare gap/)).toBeNull()
    cleanup()

    // Over-withholding is not a trap to shout about — the figure stays in the payload and
    // out of the copy.
    vi.mocked(fetchWithholding).mockResolvedValue(married({ additional_medicare_gap: '-450.00' }))
    render(<WithholdingPanel year={2026} />)
    await loaded()
    expect(screen.queryByText(/Additional Medicare gap/)).toBeNull()
  })

  // Spec §1.3 and §1.5: the missing tables are the action card's first block.
  it('calls the reader to the brackets editor when the status has no tables', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(
      married({
        brackets_missing_for_status: ['federal', 'medicare'],
        liability_total: null,
        balance_projected: null,
      }),
    )
    render(<WithholdingPanel year={2026} />)

    const call = await screen.findByText(
      /No federal, medicare bracket table for this year’s filing status — the tax engine cannot price the year until they exist\. Add them in Tax tables, or clone another year’s and edit the thresholds\./,
    )
    const card = action()!
    expect(card.contains(call)).toBe(true)
    expect(within(card).getByRole('heading', { name: 'To price this year' })).toBeTruthy()
    // No goTo: the sentence alone.
    expect(within(card).queryByRole('button', { name: 'Open Tax tables' })).toBeNull()
    // The nudge still closes the card, under a hairline.
    expect(part('.wio-act-alt', card).className).toContain('has-rule')
  })

  it('refuses to call a year with no liability "dead even"', async () => {
    // The server sends null for both figures when it REFUSED to price the year, and a bare
    // Number(null) is 0 — which this card used to render as a confident "dead even" beside a
    // $0.00 balance. Nothing is known here, and the answer has to say nothing (spec §1.3).
    vi.mocked(fetchWithholding).mockResolvedValue(
      married({
        brackets_missing_for_status: ['federal', 'medicare'],
        liability_total: null,
        balance_projected: null,
      }),
    )
    render(<WithholdingPanel year={2026} />)
    await loaded()

    expect(verdict().textContent).toBe('—no liability to compare')
    expect(words().className).not.toContain('delta-')
    expect(verdict().textContent).not.toContain('$0.00')
    // No track: there is no tax to draw the withholding against.
    expect(screen.queryByRole('figure')).toBeNull()
    // The withholding leg is still real money and still shown: it came from profiles and
    // vests, not from the bracket tables the engine is missing.
    expect(sub().textContent).toBe('$104,586.58 projected withholding · $69,276 so far')
    expect(within(sub()).getByRole('button', { name: 'About Salary checks at your…' })).toBeTruthy()
    expect(facts()[0]).toBe('16 of 24 checks · vest income so far $31,500.00')
    // Nothing of the old tiles is lost (spec §0.2): the tax total's hint rides on the words.
    expect(within(words()).getByRole('button', { name: 'About The tax engine’s total…' })).toBeTruthy()
  })

  // A fresh year — no tax and nothing withheld yet — has no bar to draw, but its legend and both
  // hints still stand (review I2); only a refused year (no liability at all) drops them.
  it('keeps the legend and its hints when there is nothing to draw the bar on', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(
      fixture({
        liability_total: '0.00',
        total: { ytd: '0.00', projected: '0.00' },
        balance_projected: '0.00',
        safe_harbor: null,
      }),
    )
    render(<WithholdingPanel year={2026} />)
    await loaded()
    const figure = track()
    expect(legend(figure)).toEqual([
      'Withheld so far · $0.00',
      'Projected for the year · $0.00',
      'Projected tax $0.00',
    ])
    expect(within(figure).getByRole('button', { name: 'About Salary checks at your…' })).toBeTruthy()
    expect(within(figure).getByRole('button', { name: 'About The tax engine’s total…' })).toBeTruthy()
    expect(figure.querySelector('.wio-bar')).toBeNull()
    expect(figure.querySelector('.wio-tick')).toBeNull()
  })

  it('renders the safe-harbor multiplier the server applied, not a hardcoded 110%', async () => {
    // Below the IRC 6654(d)(1)(C) AGI gate the safe harbor is a plain 100% of last year's
    // tax. The old copy said "110%" whatever the wire carried, which read as an arithmetic
    // error next to a threshold that equals the prior-year figure.
    vi.mocked(fetchWithholding).mockResolvedValue(
      fixture({
        safe_harbor: {
          prior_year: 2025,
          prior_total_tax: '110000.00',
          prior_agi: '100000.00',
          multiplier: '1.00',
          threshold: '110000.00',
          prior_filing_status: 'single',
          current_year_threshold: '111111.10',
          effective_threshold: '110000.00',
          met: false,
        },
      }),
    )
    render(<WithholdingPanel year={2026} />)
    expect(
      await screen.findByText(
        "Safe harbor (approx.): the lesser of 100% of 2025's total tax ($110,000.00) and 90% of this year's projected liability ($111,111.10) is $110,000.00 — the prior-year leg binds; NOT covered by projected withholding",
      ),
    ).toBeTruthy()
  })

  it('labels a safe harbor that references a return filed under another status', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(married())
    render(<WithholdingPanel year={2026} />)

    // The wedding-year note: the number is still the legal safe harbor, only the household
    // behind it changed — a labelling matter, never a math one.
    expect(
      await screen.findByText(
        /That reference return was filed as single — still the legal safe harbor, just a different household\./,
      ),
    ).toBeTruthy()
  })

  it('says nothing about the reference status when it matches this year', async () => {
    render(<WithholdingPanel year={2026} />)
    await loaded()
    expect(screen.queryByText(/still the legal safe harbor/)).toBeNull()
  })

  /** The married payload with the partner SIMULATED — a profile exists, so the tracker
      rows are stored history and the leg is the card's answer. */
  function simulated(overrides: Partial<WithholdingOut> = {}): WithholdingOut {
    return married({
      partner_source: 'simulated',
      partner_salary: {
        ytd: '13750.00',
        projected: '30000.00',
        checks_elapsed: 11,
        checks_total: 24,
      },
      ...overrides,
    })
  }

  it('says the partner is SIMULATED and shows their leg instead of the tracker rows', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(simulated())
    render(<WithholdingPanel year={2026} />)
    await loaded()

    const line = screen.getByText(/^Includes/)
    expect(within(line).getByText('simulated').className).toBe('badge')
    // No grid names them: "your partner".
    expect(line.textContent).toMatch(/^Includes your partner/)
    // Their wages still come from the W-2 inputs — only the WITHHOLDING side moved.
    expect(within(line).getByText('$150,000.00')).toBeTruthy()
    expect(within(line).getByText('Withheld so far')).toBeTruthy()
    expect(within(line).getByText('$13,750.00')).toBeTruthy()
    // "Projected for the year", not "Projected withholding": the latter names the HOUSEHOLD
    // total, and one card must not spell two different figures the same way.
    expect(within(line).getByText('Projected for the year')).toBeTruthy()
    expect(within(line).getByText('$30,000.00')).toBeTruthy()
    // The two tracker rows are GONE from the facts — one source of truth at a time.
    expect(within(line).queryByText('Federal withheld')).toBeNull()
    expect(within(line).queryByText('State withheld')).toBeNull()
    expect(screen.queryByText('$18,000.00')).toBeNull()
  })

  // Spec §1.8: the provenance sentence moved into the disclosure, and the count includes it.
  it('names the provenance of the simulated partner leg in the disclosure', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(simulated())
    render(<WithholdingPanel year={2026} />)

    const provenance = await screen.findByText(
      /Simulated from their paycheck profile — 11 of 24 checks at their all-in withholding %\. Their entered W-2 withholding rows are ignored while that profile exists\./,
    )
    expect(provenance.closest('details.withholding-method')).not.toBeNull()
    // Safe harbor + the wedding-year reference note + provenance + assumptions.
    expect(screen.getByText('How this is estimated (4 notes)')).toBeTruthy()
    // The entered-mode sentence is not also on screen.
    expect(screen.queryByText(/your partner’s is entered/)).toBeNull()
  })

  it('keeps the entered fallback when there is no partner profile', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(married())
    render(<WithholdingPanel year={2026} />)
    await loaded()

    const line = screen.getByText(/^Includes/)
    expect(within(line).getByText('entered, not simulated').className).toBe('badge')
    expect(within(line).getByText('Federal withheld')).toBeTruthy()
    expect(within(line).getByText('State withheld')).toBeTruthy()
    expect(within(line).queryByText('Withheld so far')).toBeNull()
    expect(screen.queryByText(/Simulated from their paycheck profile/)).toBeNull()
    // The entered paragraph is a side finding (spec §1.7), in the accent register.
    const entered = notes().find((item) => item.textContent?.startsWith('Your side is simulated'))
    expect(entered?.className).not.toContain('is-warn')
  })

  // --- D4: per-check remedy + vest→W2 Apply (design 2026-08-31) --------------------------

  // The card's one Apply: the RSU row's, inside the reconciliation table (2026-09-23 spec §W4).
  const applyChip = () =>
    within(recon()).getByRole('button', { name: 'Apply vest income to W-2 inputs' }) as HTMLButtonElement
  const inputsEcho = { year: 2026, filing_status: 'single' as const, people: [], sections: [] }

  it("computes the per-check remedy from the payload's own fields", async () => {
    // Derived from fixture() itself: balance_projected 18,870.20 over the 24 − 16 = 8 checks
    // still to come is 2,358.775, which formatCurrency rounds half-away-from-zero to 2,358.78.
    render(<WithholdingPanel year={2026} />)
    await loaded()
    expect(part('.wio-act-main').textContent).toBe('Add $2,358.78 per remaining paycheck')
  })

  it('stays quiet about a remedy on a refund, and with no checks left', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(fixture({ balance_projected: '-2450.75' }))
    render(<WithholdingPanel year={2026} />)
    await loaded()
    expect(screen.queryByText(/per remaining paycheck/)).toBeNull()
    cleanup()

    // Still owing, but the year's checks are spent: there is no paycheck to put it on.
    vi.mocked(fetchWithholding).mockResolvedValue(fixture({ checks_elapsed: 24 }))
    render(<WithholdingPanel year={2026} />)
    await loaded()
    expect(screen.queryByText(/per remaining paycheck/)).toBeNull()
  })

  it('Apply on the RSU row hands the echo to the page and reloads the card', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    vi.mocked(putTaxInputs).mockResolvedValue(inputsEcho)
    const onApplied = vi.fn()
    render(<WithholdingPanel year={2026} inputsDirty={false} onVestApplied={onApplied} />)
    await screen.findByText('Your inputs vs your records')
    fireEvent.click(applyChip())

    await waitFor(() => expect(vi.mocked(putTaxInputs)).toHaveBeenCalledTimes(1))
    expect(onApplied).toHaveBeenCalledWith(inputsEcho, 'vest-batch', 'Set RSU income to $171,235')
    // The liability this card compares against just moved with the input it wrote.
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(2))
  })

  it('offers no Apply without a reconciliation — the vest sentence stands alone', async () => {
    // A year the engine refuses (Change… → MFS with no MFS tables) or an older payload: nothing
    // has checked the vest figure against the stored input or its completeness, so there is
    // nothing to offer — the one Apply lives on the RSU row, and only while the figures differ
    // (2026-09-23 spec §W4). The sentence still points at the Inputs view.
    render(<WithholdingPanel year={2026} inputsDirty={false} onVestApplied={vi.fn()} />)
    expect(await screen.findByText(/^This year's vests imply ≈\$48,000\.00 of W-2 income/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Apply vest income to W-2 inputs' })).toBeNull()
    cleanup()

    vi.mocked(fetchWithholding).mockResolvedValue(
      married({ brackets_missing_for_status: ['federal'], liability_total: null, balance_projected: null }),
    )
    render(<WithholdingPanel year={2026} inputsDirty={false} onVestApplied={vi.fn()} />)
    await screen.findByText(/bracket table for this year’s filing status/)
    expect(screen.queryByRole('button', { name: 'Apply vest income to W-2 inputs' })).toBeNull()
  })

  it('asks before clobbering unsaved input edits below, and respects a no', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    vi.mocked(putTaxInputs).mockResolvedValue(inputsEcho)
    const nativeConfirm = vi.spyOn(window, 'confirm')
    render(<WithholdingPanel year={2026} inputsDirty={true} onVestApplied={vi.fn()} />)
    await screen.findByText('Your inputs vs your records')
    act(() => applyChip().focus())
    fireEvent.click(applyChip())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(vi.mocked(putTaxInputsLogged)).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(applyChip()))
    fireEvent.click(applyChip())
    fireEvent.click(screen.getByRole('button', { name: 'Apply vest income' }))
    await waitFor(() => expect(vi.mocked(putTaxInputsLogged)).toHaveBeenCalledTimes(1))
    expect(nativeConfirm).not.toHaveBeenCalled()
    nativeConfirm.mockRestore()
  })

  it('keeps focus on a different control chosen while vest Apply is pending', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    const pending = deferred<TaxInputsOut>()
    vi.mocked(putTaxInputs).mockReturnValueOnce(pending.promise)
    render(<WithholdingPanel year={2026} onVestApplied={vi.fn()} goTo={vi.fn()} />)
    await screen.findByText('Your inputs vs your records')
    act(() => applyChip().focus())
    fireEvent.click(applyChip())
    const other = screen.getByRole('button', { name: 'Open Inputs — Salary wages, Grace' })
    act(() => other.focus())
    await act(async () => { pending.resolve(inputsEcho) })
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    expect(document.activeElement).toBe(other)
  })

  it('lands an Apply failure on its own error line, figures kept', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    vi.mocked(putTaxInputs).mockRejectedValue(new ApiError('inputs unavailable', 503))
    render(<WithholdingPanel year={2026} inputsDirty={false} onVestApplied={vi.fn()} />)
    await screen.findByText('Your inputs vs your records')
    fireEvent.click(applyChip())

    expect((await screen.findByText('inputs unavailable')).closest('.recon-actions')).not.toBeNull()
    // The estimate on screen is still true — and no reload was spent on a write that failed.
    expect(sub().textContent).toContain('$123,456.78')
    expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(1)
  })

  it('folds the methodology behind one disclosure that counts its notes, and leaves the actions in the open', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(
      fixture({ warnings: ['partner checks before their first profile’s effective date use that profile'] }),
    )
    // onVestApplied given — and still no Apply: without a reconciliation there is none (§W4).
    render(<WithholdingPanel year={2026} onVestApplied={vi.fn()} />)
    await loaded()

    // Safe harbor + assumptions + one server note = three notes (2026-09-13 polish spec §11).
    const summary = screen.getByText('How this is estimated (3 notes)')
    const details = summary.closest('details') as HTMLDetailsElement
    expect(details.classList.contains('disclosure')).toBe(true)
    expect(details.contains(screen.getByText(/^Safe harbor \(approx\.\):/))).toBe(true)
    expect(details.contains(screen.getByText(/Semi-monthly checks are priced on the real paydays/))).toBe(true)
    // The server fragment is printed as a sentence: capital first letter, terminal period (§14).
    expect(
      details.contains(
        screen.getByText('Partner checks before their first profile’s effective date use that profile.'),
      ),
    ).toBe(true)
    // The facts, the remedy and the vest sentence stay outside it.
    expect(details.contains(screen.getByText(/16 of 24 checks/))).toBe(false)
    expect(details.contains(screen.getByText(/per remaining paycheck/))).toBe(false)
    expect(details.contains(screen.getByText(/vests imply/))).toBe(false)
    expect(screen.queryByRole('button', { name: 'Apply vest income to W-2 inputs' })).toBeNull()
  })

  it('calls the page’s goTo from the Inputs and Tax tables doors', async () => {
    const goTo = vi.fn()
    vi.mocked(fetchWithholding).mockResolvedValue(
      married({ brackets_missing_for_status: ['federal'], liability_total: null, balance_projected: null }),
    )
    render(<WithholdingPanel year={2026} goTo={goTo} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open Tax tables' }))
    expect(goTo).toHaveBeenCalledWith('tables')
    fireEvent.click(screen.getByRole('button', { name: 'Open Inputs' }))
    expect(goTo).toHaveBeenCalledWith('inputs', { key: 'w2_fed_withholding', person: 'partner' })
  })
})

// --- "Your inputs vs your records" (2026-09-23 spec §W3–§W4) ----------------------------------

const NO_FACTS = {
  typed_pay_periods: null,
  typed_checkpoint: null,
  projected_checks: null,
  projected_from: null,
  capped_at: null,
  future_vest_income: null,
  quote_tolerance: null,
  reference_price: null,
  reference_date: null,
}

const EDWARD_GRID = {
  role: 'primary' as const,
  person_id: 1,
  name: 'Edward',
  checks_elapsed: 17,
  checks_total: 24,
  first_check: '2026-01-16',
  starts_on: null,
  gross_projected: '188930.00',
  trad_401k_projected: '24560.90',
  roth_401k_projected: '0.00',
  hsa_projected: '2400.00',
  early_checks_note: null,
}

const GRACE_NOTE =
  "Grace's checks on or before Sep 1, the first paycheck profile's start, count as $0 — add a profile for an earlier job or salary to include them"

const GRACE_GRID = {
  role: 'partner' as const,
  person_id: 2,
  name: 'Grace',
  checks_elapsed: 1,
  checks_total: 8,
  first_check: '2026-09-16',
  starts_on: '2026-09-01',
  gross_projected: '8000.00',
  trad_401k_projected: '800.00',
  roth_401k_projected: '0.00',
  hsa_projected: '600.00',
  early_checks_note: GRACE_NOTE,
}

/** The real 2026-09-23 copy's shape: Edward's four rows, Grace's three, five flagged. */
function reconciled(overrides: Partial<WithholdingOut> = {}): WithholdingOut {
  return fixture({
    filing_status: 'married_joint',
    partner_wages: '10750.00',
    partner_source: 'simulated',
    partner_salary: { ytd: '243.75', projected: '1950.00', checks_elapsed: 1, checks_total: 8 },
    grids: [EDWARD_GRID, GRACE_GRID],
    warnings: [GRACE_NOTE],
    reconciliation: {
      rows: [
        {
          key: 'salary', person_id: 1, person_name: 'Edward', label: 'Salary wages', source: 'paycheck',
          typed: '184441.67', typed_keys: ['pay_periods', 'annual_salary', 'w2_salary_checkpoint'],
          projected: '188930.00', difference: '4488.33', tax_effect: '1600.09', flagged: true,
          facts: { ...NO_FACTS, typed_pay_periods: '20', typed_checkpoint: '27000.00', projected_checks: 24, projected_from: '2026-01-16' },
          apply: null,
        },
        {
          key: 'trad_401k', person_id: 1, person_name: 'Edward', label: 'Traditional 401(k)', source: 'paycheck',
          typed: '21965.82', typed_keys: ['trad_401k_contributions'], projected: '24500.00',
          difference: '2534.18', tax_effect: '-843.88', flagged: true,
          facts: { ...NO_FACTS, projected_checks: 24, projected_from: '2026-01-16', capped_at: '24500.00' },
          apply: null,
        },
        {
          key: 'hsa', person_id: 1, person_name: 'Edward', label: 'HSA (paycheck)', source: 'paycheck',
          typed: '2300.00', typed_keys: ['hsa_contributions'], projected: '2400.00',
          difference: '100.00', tax_effect: '-26.35', flagged: false,
          facts: { ...NO_FACTS, projected_checks: 24, projected_from: '2026-01-16' },
          apply: null,
        },
        {
          key: 'rsu', person_id: 1, person_name: 'Edward', label: 'RSU income', source: 'comp',
          typed: '120000.00', typed_keys: ['w2_stock_rsus_sold'], projected: '171235.24',
          difference: '51235.24', tax_effect: '18265.36', flagged: true,
          facts: { ...NO_FACTS, future_vest_income: '48520.44', quote_tolerance: '4609.73', reference_price: '217.4400', reference_date: '2026-09-01' },
          apply: { key: 'w2_stock_rsus_sold', person_id: 1, value: '171235.24' },
        },
        {
          key: 'salary', person_id: 2, person_name: 'Grace', label: 'Salary wages', source: 'paycheck',
          typed: '10000.00', typed_keys: ['pay_periods', 'annual_salary', 'w2_salary_checkpoint'],
          projected: '8000.00', difference: '-2000.00', tax_effect: '-863.00', flagged: true,
          facts: { ...NO_FACTS, typed_pay_periods: '10', projected_checks: 8, projected_from: '2026-09-16' },
          apply: null,
        },
        {
          key: 'trad_401k', person_id: 2, person_name: 'Grace', label: 'Traditional 401(k)', source: 'paycheck',
          typed: null, typed_keys: ['trad_401k_contributions'], projected: '800.00',
          difference: '800.00', tax_effect: '-266.40', flagged: true,
          facts: { ...NO_FACTS, projected_checks: 8, projected_from: '2026-09-16' },
          apply: null,
        },
        {
          key: 'hsa', person_id: 2, person_name: 'Grace', label: 'HSA (paycheck)', source: 'paycheck',
          typed: null, typed_keys: ['hsa_contributions'], projected: '600.00',
          difference: '600.00', tax_effect: '-195.30', flagged: false,
          facts: { ...NO_FACTS, projected_checks: 8, projected_from: '2026-09-16' },
          apply: null,
        },
      ],
      flagged_count: 5,
      liability_if_matched: '104408.99',
      balance_if_matched: '-5004.21',
      flag_above: '250.00',
      notes: [
        "Never reconciled: dental and vision, the employer's HSA deposit, bonuses, dividends and interest, and brokerage gains — check those against your W-2 and 1099s by hand.",
      ],
    },
    ...overrides,
  })
}

const recon = () => {
  const node = screen.getByText('Your inputs vs your records').closest('.wio-recon')
  if (node === null) throw new Error('no reconciliation section')
  return node as HTMLElement
}

const reconRow = (person: string, label: string) =>
  within(recon()).getByRole('row', { name: new RegExp(`^${label.replace(/[()]/g, '\\$&')} — ${person}`) })

const toggle = () => within(recon()).getByRole('button', { name: /matching lines?$/ })

describe('WithholdingPanel — your inputs vs your records (2026-09-23 spec §W4)', () => {
  it('leads with how many inputs differ and what matching them would leave', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    const lead = within(recon()).getByText(
      '5 inputs differ from your records by more than $250 of tax (this month’s reference price for unvested RSUs)',
    )
    expect(lead.className).toContain('is-flagged')
    // Spec §1.6: the head row sets the label apart from its value, bold in its tone.
    const matched = part('.wio-matched', recon())
    expect(matched.textContent).toBe('Balance if they matched your records refund ≈ $5,004')
    expect(part('b', matched).className).toContain('delta-positive')
    // The headline is unchanged: the balance on the typed inputs.
    expect(verdict().textContent).toContain('$18,870.20')
  })

  it('says why an RSU row matched at today’s quote still differs: the month’s reference close (review finding 3)', async () => {
    const base = reconciled()
    const rows = base.reconciliation!.rows.map((row) =>
      row.key === 'rsu'
        ? { ...row, typed: '171235.24', difference: '0.00', tax_effect: '0.00', flagged: true, apply: null }
        : row,
    )
    vi.mocked(fetchWithholding).mockResolvedValue({
      ...base,
      reconciliation: { ...base.reconciliation!, rows },
    })
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    const rsu = reconRow('Edward', 'RSU income')
    expect(
      within(rsu).getByText(
        'flag judged at the Sep 1 close ($217.44 a share), beyond ±$4,610 of the unvested vests',
      ),
    ).toBeTruthy()
    // Not "no change" beside a flag: the figures shown are on today's quote.
    expect(within(rsu).getByText('no change at today’s quote')).toBeTruthy()
    expect(within(rsu).queryByText('no change')).toBeNull()
    // And no bar: under half a dollar.
    expect(rsu.querySelector('.wio-div > span')).toBeNull()
  })

  it('groups the rows by person, each with both sides and what they are built from', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    // Edward's paycheck rows disagree (a capped 401(k)): his header is his name alone.
    expect(within(recon()).getByRole('rowheader', { name: 'Edward' })).toBeTruthy()
    // Spec §1.6: Grace's three paycheck rows share one projection, printed once in her header.
    expect(
      within(recon()).getByRole('rowheader', { name: 'Grace Paycheck projects 8 checks from Sep 16' }),
    ).toBeTruthy()

    const salary = reconRow('Edward', 'Salary wages')
    expect(salary.textContent).toContain('$184,441.67')
    expect(salary.textContent).toContain('20 pay periods + $27,000 checkpoint')
    expect(salary.textContent).toContain('Paycheck projects')
    expect(salary.textContent).toContain('$188,930.00')
    expect(salary.textContent).toContain('24 checks from Jan 16')
    expect(salary.textContent).toContain('+$4,488.33')
    expect(salary.textContent).toContain('≈ +$1,600')
    expect(salary.textContent).not.toContain(' tax')

    expect(reconRow('Edward', 'Traditional 401(k)').textContent).toContain(
      'capped at the 2026 limit ($24,500)',
    )
    const rsu = reconRow('Edward', 'RSU income')
    expect(rsu.textContent).toContain('Comp projects')
    expect(rsu.textContent).toContain('vests at their vest-day close, later ones at today’s quote')
    expect(rsu.textContent).toContain('≈ +$18,265')

    // The shared detail and the source words leave Grace's rows for her header.
    const graceSalary = reconRow('Grace', 'Salary wages')
    expect(graceSalary.textContent).not.toContain('Paycheck projects')
    expect(graceSalary.textContent).not.toContain('8 checks from Sep 16')
    expect(graceSalary.textContent).toContain('$8,000.00')
    expect(graceSalary.textContent).toContain('−$2,000.00')
    expect(reconRow('Grace', 'Traditional 401(k)').textContent).toContain('not entered')
  })

  it('heads a nameless household’s rows with its shared paycheck detail', async () => {
    const base = reconciled()
    const rows = base.reconciliation!.rows
      .filter((row) => row.person_id === 2)
      .map((row) => ({ ...row, person_id: null, person_name: null }))
    vi.mocked(fetchWithholding).mockResolvedValue({
      ...base,
      reconciliation: { ...base.reconciliation!, rows, flagged_count: 2 },
    })
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    expect(
      within(recon()).getByRole('rowheader', { name: 'You Paycheck projects 8 checks from Sep 16' }),
    ).toBeTruthy()
  })

  // Spec §1.6: only the lines that differ show at rest; a toggle under the table shows the rest.
  it('shows only the differing lines at rest, and the matching ones on the toggle', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    const shownRows = () =>
      within(recon()).getAllByRole('row').map((row) => row.getAttribute('aria-label')).filter(Boolean)
    expect(shownRows()).toEqual([
      'Salary wages — Edward',
      'Traditional 401(k) — Edward',
      'RSU income — Edward',
      'Salary wages — Grace',
      'Traditional 401(k) — Grace',
    ])
    const button = toggle()
    expect(button.textContent).toBe('Show 2 matching lines')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    const controlled = document.getElementById(button.getAttribute('aria-controls')!)
    expect(controlled?.querySelector('table')).not.toBeNull()

    fireEvent.click(button)
    expect(shownRows()).toHaveLength(7)
    expect(button.textContent).toBe('Hide 2 matching lines')
    expect(button.getAttribute('aria-expanded')).toBe('true')
    // A matching row, when shown, is quiet: no amber rule and no hidden "differs".
    const quiet = reconRow('Edward', 'HSA (paycheck)')
    expect(quiet.className).toContain('is-quiet')
    expect(quiet.className).not.toContain('is-flagged')
    expect(within(quiet).queryByText('differs')).toBeNull()

    fireEvent.click(button)
    expect(shownRows()).toHaveLength(5)
  })

  it('hides a person whose every line matches, with their rows', async () => {
    const base = reconciled()
    const rows = base.reconciliation!.rows.map((row) => (row.person_id === 2 ? { ...row, flagged: false } : row))
    vi.mocked(fetchWithholding).mockResolvedValue({
      ...base,
      reconciliation: { ...base.reconciliation!, rows, flagged_count: 3 },
    })
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    expect(within(recon()).queryByRole('rowheader', { name: /^Grace/ })).toBeNull()
    expect(toggle().textContent).toBe('Show 4 matching lines')
    fireEvent.click(toggle())
    expect(within(recon()).getByRole('rowheader', { name: /^Grace/ })).toBeTruthy()
  })

  it('shows no table at rest when no line differs, and has no toggle when every line does', async () => {
    const base = reconciled()
    const calm = base.reconciliation!.rows.map((row) => ({ ...row, flagged: false, apply: null }))
    vi.mocked(fetchWithholding).mockResolvedValue({
      ...base,
      reconciliation: { ...base.reconciliation!, rows: calm, flagged_count: 0 },
    })
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    const lead = within(recon()).getByText('Every input is within $250 of tax of your records')
    expect(lead.className).not.toContain('is-flagged')
    const wrapper = document.getElementById(toggle().getAttribute('aria-controls')!) as HTMLElement
    expect(wrapper.hidden).toBe(true)
    expect(toggle().textContent).toBe('Show 7 matching lines')
    fireEvent.click(toggle())
    expect(wrapper.hidden).toBe(false)
    cleanup()

    const loud = base.reconciliation!.rows.map((row) => ({ ...row, flagged: true }))
    vi.mocked(fetchWithholding).mockResolvedValue({
      ...base,
      reconciliation: { ...base.reconciliation!, rows: loud, flagged_count: 7 },
    })
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    expect(within(recon()).getAllByRole('row').filter((row) => row.getAttribute('aria-label'))).toHaveLength(7)
    expect(within(recon()).queryByRole('button', { name: /matching line/ })).toBeNull()
  })

  it('puts a flagged row in the warn register, in words as well as colour', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    const flagged = reconRow('Edward', 'Salary wages')
    expect(flagged.className).toContain('is-flagged')
    // The word is for assistive tech; the amber rule carries it on screen.
    const word = within(flagged).getByText('differs')
    expect(word.className).toBe('visually-hidden')
  })

  // Spec §1.6: one scale for the table (the largest absolute effect), green left when a line
  // lowers tax, red right when it raises it.
  it('draws each tax effect as a diverging bar on the table’s one scale', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    const bar = (row: HTMLElement) => row.querySelector<HTMLElement>('.wio-div > span')
    const rsu = bar(reconRow('Edward', 'RSU income'))!
    // The RSU row's 18,265.36 is the table's largest: a full half, raising tax.
    expect(rsu.className).toBe('is-up')
    expect(rsu.style.getPropertyValue('--w')).toBe('100%')
    const graceSalary = bar(reconRow('Grace', 'Salary wages'))!
    expect(graceSalary.className).toBe('is-down')
    expect(Number(graceSalary.style.getPropertyValue('--w').replace('%', ''))).toBeCloseTo((863 / 18265.36) * 100, 3)
    expect(part('.wio-div', reconRow('Grace', 'Salary wages')).getAttribute('aria-hidden')).toBe('true')
    // The column keeps its name; the axis words are pictures too.
    expect(within(recon()).getByRole('columnheader', { name: 'Tax effect' })).toBeTruthy()
  })

  it('offers Apply only on a differing RSU row, and it writes the row’s own apply target', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    vi.mocked(putTaxInputs).mockResolvedValue({ year: 2026, filing_status: 'married_joint', people: [], sections: [] })
    const onApplied = vi.fn()
    render(<WithholdingPanel year={2026} onVestApplied={onApplied} />)
    await screen.findByText('Your inputs vs your records')
    const chips = within(recon()).getAllByRole('button', { name: /^Apply/ })
    expect(chips).toHaveLength(1)
    // The title names the row and whose it is — never a hard-coded input or "the primary".
    expect(chips[0].title).toBe('Set RSU income to $171,235.24 for Edward')
    // The vest sentence moved INTO the row: it is not repeated under the card.
    expect(screen.queryByText(/vests imply/)).toBeNull()
    fireEvent.click(chips[0])
    // The server's own (key, person, value), person-qualified — never a primary shorthand the
    // browser assumes (code-quality M2).
    await waitFor(() =>
      expect(vi.mocked(putTaxInputs)).toHaveBeenCalledWith(2026, {
        values: {},
        rows: [{ key: 'w2_stock_rsus_sold', person_id: 1, value: '171235.24' }],
      }),
    )
    expect(onApplied).toHaveBeenCalledTimes(1)
  })

  it('hands focus from a landed Apply to its row’s Open Inputs button', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    vi.mocked(putTaxInputs).mockResolvedValue({ year: 2026, filing_status: 'married_joint', people: [], sections: [] })
    const goTo = vi.fn()
    render(<WithholdingPanel year={2026} onVestApplied={vi.fn()} goTo={goTo} />)
    await screen.findByText('Your inputs vs your records')
    const chip = within(recon()).getByRole('button', { name: 'Apply vest income to W-2 inputs' })
    act(() => chip.focus())
    fireEvent.click(chip)
    const door = within(reconRow('Edward', 'RSU income')).getByRole('button', { name: 'Open Inputs — RSU income, Edward' })
    await waitFor(() => expect(document.activeElement).toBe(door))
    // The Apply click did not also open Inputs through the row.
    expect(goTo).not.toHaveBeenCalled()
  })

  // Review I1: the reload after an Apply usually brings the RSU row back matching; with the
  // toggle closed it would vanish under the focused chevron. A row just applied stays shown.
  it('keeps a just-applied row on screen, focus on its door, until the toggle is pressed', async () => {
    const applied = reconciled()
    const rows = applied.reconciliation!.rows.map((row) =>
      row.key === 'rsu'
        ? { ...row, typed: '171235.24', difference: '0.00', tax_effect: '0.00', flagged: false, apply: null }
        : row,
    )
    vi.mocked(fetchWithholding)
      .mockResolvedValueOnce(reconciled())
      .mockResolvedValue({ ...applied, reconciliation: { ...applied.reconciliation!, rows, flagged_count: 4 } })
    vi.mocked(putTaxInputs).mockResolvedValue({ year: 2026, filing_status: 'married_joint', people: [], sections: [] })
    render(<WithholdingPanel year={2026} onVestApplied={vi.fn()} goTo={vi.fn()} />)
    await screen.findByText('Your inputs vs your records')
    const chip = within(recon()).getByRole('button', { name: 'Apply vest income to W-2 inputs' })
    act(() => chip.focus())
    fireEvent.click(chip)
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(2))
    await within(recon()).findByText('4 inputs differ from your records by more than $250 of tax')
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })

    const rsu = reconRow('Edward', 'RSU income')
    expect(rsu.className).toContain('is-quiet')
    expect(document.activeElement).toBe(within(rsu).getByRole('button', { name: 'Open Inputs — RSU income, Edward' }))
    // The count names only the matching lines that are hidden: the kept one is not among them.
    expect(toggle().textContent).toBe('Show 2 matching lines')

    // The toggle then behaves as ever: everything, then the differing lines alone.
    fireEvent.click(toggle())
    expect(toggle().textContent).toBe('Hide 3 matching lines')
    expect(reconRow('Grace', 'HSA (paycheck)')).toBeTruthy()
    fireEvent.click(toggle())
    expect(toggle().textContent).toBe('Show 3 matching lines')
    expect(within(recon()).queryByRole('row', { name: /^RSU income — Edward/ })).toBeNull()
  })

  // Re-review of D: on the real page the card's own Apply bumps refreshKey (onVestApplied →
  // onInputsSaved → setWithholdingRefresh). The kept row and its focused door must survive that.
  it('keeps the applied row and its focused door when the page bumps refreshKey for the Apply', async () => {
    const applied = reconciled()
    const rows = applied.reconciliation!.rows.map((row) =>
      row.key === 'rsu'
        ? { ...row, typed: '171235.24', difference: '0.00', tax_effect: '0.00', flagged: false, apply: null }
        : row,
    )
    vi.mocked(fetchWithholding)
      .mockResolvedValueOnce(reconciled())
      .mockResolvedValue({ ...applied, reconciliation: { ...applied.reconciliation!, rows, flagged_count: 4 } })
    vi.mocked(putTaxInputs).mockResolvedValue({ year: 2026, filing_status: 'married_joint', people: [], sections: [] })
    function Host() {
      const [refreshKey, setRefreshKey] = useState(0)
      return (
        <WithholdingPanel
          year={2026}
          refreshKey={refreshKey}
          onVestApplied={() => setRefreshKey((n) => n + 1)}
          goTo={vi.fn()}
        />
      )
    }
    render(<Host />)
    await screen.findByText('Your inputs vs your records')
    const chip = within(recon()).getByRole('button', { name: 'Apply vest income to W-2 inputs' })
    act(() => chip.focus())
    fireEvent.click(chip)
    await within(recon()).findByText('4 inputs differ from your records by more than $250 of tax')
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })

    const rsu = reconRow('Edward', 'RSU income')
    expect(rsu.className).toContain('is-quiet')
    expect(document.activeElement).toBe(within(rsu).getByRole('button', { name: 'Open Inputs — RSU income, Edward' }))
  })

  // Review M2: a drag or double-click that selects a figure ends in a click; it is not a door.
  it('does not open Inputs from a row click that selected text or began on a control', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    const goTo = vi.fn()
    render(<WithholdingPanel year={2026} goTo={goTo} />)
    await screen.findByText('Your inputs vs your records')
    const figure = within(reconRow('Edward', 'Salary wages')).getByText('$184,441.67')
    const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '$184,441.67' } as Selection)
    try {
      fireEvent.click(figure)
    } finally {
      selection.mockRestore()
    }
    expect(goTo).not.toHaveBeenCalled()
    // A control the row might hold — a role=button, a label — keeps its click to itself.
    const salary = reconRow('Edward', 'Salary wages')
    for (const markup of ['<span role="button">x</span>', '<label>x</label>']) {
      const cell = salary.querySelector('td')!
      cell.insertAdjacentHTML('beforeend', markup)
      fireEvent.click(cell.lastElementChild!)
      cell.lastElementChild!.remove()
    }
    expect(goTo).not.toHaveBeenCalled()
    fireEvent.click(figure)
    expect(goTo).toHaveBeenCalledTimes(1)
  })

  // Review M5: the header names a paycheck projection only above a paycheck row it can describe.
  it('keeps the paycheck detail off a header whose paycheck rows are all hidden', async () => {
    const base = reconciled()
    const rows = base.reconciliation!.rows
    // Grace: a flagged Comp row, her paycheck rows matching (hidden) — the header is her name alone.
    const comp = { ...rows[3], person_id: 2, person_name: 'Grace', flagged: true, apply: null }
    const grace = [comp, ...rows.filter((row) => row.person_id === 2).map((row) => ({ ...row, flagged: false }))]
    vi.mocked(fetchWithholding).mockResolvedValue({
      ...base,
      reconciliation: { ...base.reconciliation!, rows: [...rows.filter((row) => row.person_id === 1), ...grace], flagged_count: 4 },
    })
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    expect(within(recon()).getByRole('rowheader', { name: 'Grace' })).toBeTruthy()
    // Shown, her paycheck rows bring the shared detail back to the header, and print it once there.
    fireEvent.click(toggle())
    expect(
      within(recon()).getByRole('rowheader', { name: 'Grace Paycheck projects 8 checks from Sep 16' }),
    ).toBeTruthy()
    expect(reconRow('Grace', 'Salary wages').textContent).not.toContain('8 checks from Sep 16')
  })

  it('titles the Apply for "you" when the row names nobody (a roster-less book)', async () => {
    const payload = reconciled()
    const rows = payload.reconciliation!.rows.map((row) =>
      row.key === 'rsu' ? { ...row, person_id: null, person_name: null } : row,
    )
    vi.mocked(fetchWithholding).mockResolvedValue({
      ...payload,
      reconciliation: { ...payload.reconciliation!, rows },
    })
    render(<WithholdingPanel year={2026} onVestApplied={vi.fn()} />)
    await screen.findByText('Your inputs vs your records')
    const chip = within(recon()).getByRole('button', { name: 'Apply vest income to W-2 inputs' })
    expect(chip.title).toBe('Set RSU income to $171,235.24 for you')
  })

  it('has no Apply once the RSU row matches', async () => {
    const payload = reconciled()
    const rows = payload.reconciliation!.rows.map((row) =>
      row.key === 'rsu'
        ? { ...row, typed: '171235.24', difference: '0.00', tax_effect: '0.00', flagged: false, apply: null }
        : row,
    )
    vi.mocked(fetchWithholding).mockResolvedValue({
      ...payload,
      reconciliation: { ...payload.reconciliation!, rows, flagged_count: 4 },
    })
    render(<WithholdingPanel year={2026} onVestApplied={vi.fn()} />)
    await screen.findByText('Your inputs vs your records')
    fireEvent.click(toggle())
    expect(within(recon()).queryByRole('button', { name: /^Apply/ })).toBeNull()
    expect(within(recon()).getByText('4 inputs differ from your records by more than $250 of tax')).toBeTruthy()
  })

  // Spec §1.6: the chevron keeps today's name; the row is a pointer target for the same action.
  it('opens Inputs from each row’s button and from the row itself', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    const goTo = vi.fn()
    render(<WithholdingPanel year={2026} goTo={goTo} />)
    await screen.findByText('Your inputs vs your records')
    fireEvent.click(toggle())
    fireEvent.click(
      within(reconRow('Grace', 'HSA (paycheck)')).getByRole('button', {
        name: 'Open Inputs — HSA (paycheck), Grace',
      }),
    )
    expect(goTo).toHaveBeenCalledTimes(1)
    expect(goTo).toHaveBeenCalledWith('inputs', { key: 'hsa_contributions', personId: 2 })

    // A click anywhere else on the row does what the button does.
    goTo.mockClear()
    fireEvent.click(within(reconRow('Edward', 'Salary wages')).getByText('$184,441.67'))
    expect(goTo).toHaveBeenCalledTimes(1)
    expect(goTo).toHaveBeenCalledWith('inputs', { key: 'pay_periods', personId: 1 })
    expect(reconRow('Edward', 'Salary wages').className).toContain('is-door')
    // The text chip is gone.
    expect(within(recon()).queryByRole('button', { name: 'Open Inputs' })).toBeNull()
  })

  it('makes no row a door without the page’s goTo', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    const row = reconRow('Edward', 'Salary wages')
    expect(row.className).not.toContain('is-door')
    expect(within(recon()).queryByRole('button', { name: /^Open Inputs/ })).toBeNull()
  })

  it('keys its notes by position, so two identical notes both render without a key clash (code-quality nit)', async () => {
    // Two hand-edited lots sold the same day without a price say the same sentence twice.
    const note =
      'The ESPP lot bought on Aug 29, 2025 is marked sold on May 1, 2026 without a sale price, so it is left out of the ESPP row'
    const base = reconciled()
    vi.mocked(fetchWithholding).mockResolvedValue({
      ...base,
      reconciliation: { ...base.reconciliation!, notes: [note, note] },
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      render(<WithholdingPanel year={2026} />)
      await screen.findByText('Your inputs vs your records')
      expect(within(recon()).getAllByText(note)).toHaveLength(2)
      expect(errors.mock.calls.some((call) => String(call[0]).includes('same key'))).toBe(false)
    } finally {
      errors.mockRestore()
    }
  })

  it('says what is never reconciled, beside the toggle', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    const note = within(recon()).getByText(/^Never reconciled: dental and vision/)
    expect(note.closest('.wio-recon-foot')?.contains(toggle())).toBe(true)
  })

  // Spec §1.2 facts line 2, §1.7 and §1.8: the partner's figures in the facts, the start-date
  // sentence a side finding with its door, the provenance and the rule in the disclosure.
  it('tells the partner story from their own start: facts, a finding, and the method', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    expect(screen.getByText(/^Includes/).textContent).toMatch(/^Includes Grace simulated W-2 wages/)

    const finding = notes().find((item) => item.textContent?.startsWith(GRACE_NOTE))!
    expect(finding.className).toContain('is-warn')
    expect(within(finding).getByText(`${GRACE_NOTE}.`)).toBeTruthy()
    expect(within(finding).getByRole('link', { name: 'Paycheck profiles' }).getAttribute('href')).toBe(
      '/paycheck?section=profiles',
    )

    const details = screen.getByText(/^How this is estimated/).closest('details') as HTMLDetailsElement
    expect(
      within(details).getByText(
        /^Simulated from Grace's paycheck profile — 1 of 8 checks since Sep 1 at their all-in withholding %\./,
      ),
    ).toBeTruthy()
    expect(
      within(details).getByText(
        'Each check is priced by the paycheck profile in force on its date. For a raise or a new job, add a profile with its start date.',
      ),
    ).toBeTruthy()
    // The §W1 sentence is a finding — and only there.
    expect(details.textContent).not.toContain("first paycheck profile's start")
    // Safe harbor + the wedding-year reference note (the fixture's prior return was filed
    // single) + provenance + the rule + assumptions — the start-date note left the count.
    expect(screen.getByText('How this is estimated (5 notes)')).toBeTruthy()
  })

  it('lists the side findings in one register, in order', async () => {
    const note =
      "Edward's checks on or before Mar 1, the first paycheck profile's start, count as $0 — add a profile for an earlier job or salary to include them"
    vi.mocked(fetchWithholding).mockResolvedValue(
      reconciled({
        additional_medicare_gap: '120.00',
        grids: [{ ...EDWARD_GRID, starts_on: '2026-03-01', early_checks_note: note }, GRACE_GRID],
        warnings: [note, GRACE_NOTE],
      }),
    )
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    const items = notes()
    expect(items.map((item) => item.className)).toEqual(['', 'is-warn', 'is-warn'])
    expect(items[0].textContent).toMatch(/^Additional Medicare gap ≈\$120\.00:/)
    expect(items[1].textContent).toMatch(/^Edward's checks on or before Mar 1/)
    expect(items[2].textContent).toMatch(/^Grace's checks on or before Sep 1/)
    // The rule sentence goes once into the disclosure, however many grids start late.
    expect(
      screen.getAllByText(
        'Each check is priced by the paycheck profile in force on its date. For a raise or a new job, add a profile with its start date.',
      ),
    ).toHaveLength(1)
    expect(screen.getByText('How this is estimated (5 notes)')).toBeTruthy()
  })

  it('tells the legend’s Projected tax what the typed inputs have to be', async () => {
    vi.mocked(fetchWithholding).mockResolvedValue(reconciled())
    render(<WithholdingPanel year={2026} />)
    await screen.findByText('Your inputs vs your records')
    expect(
      within(part('.wio-legend-total')).getByRole('button', { name: 'About The tax engine’s total…' }),
    ).toBeTruthy()
  })
})
