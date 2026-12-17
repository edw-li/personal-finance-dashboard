import { useState } from 'react'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import BudgetPanel from './BudgetPanel'
import { ConfirmProvider } from '../feedback/confirm'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { installRealisticFocus } from '../../testing/realisticFocus'

vi.mock('../../api/spending', () => ({
  putCategoryBudget: vi.fn(),
  deleteCategoryBudget: vi.fn(),
  fetchBudgetSuggestions: vi.fn(),
  seedBudgets: vi.fn(),
}))
vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn() }))
const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() }
vi.mock('../ToastProvider', () => ({ useToast: () => toast }))

import { undoBatch } from '../../api/lifecycle'
import {
  deleteCategoryBudget,
  fetchBudgetSuggestions,
  putCategoryBudget,
  seedBudgets,
} from '../../api/spending'
import type {
  BudgetSeedOut,
  BudgetSuggestion,
  CategoryBudgetEntry,
  BudgetSuggestionsOut,
  FlowsPartOut,
  SpendingMatrix,
} from '../../types/api'
import { flowsPart } from '../../testing/timeFixtures'

const matrix: SpendingMatrix = {
  months: ['2026-01-01', '2026-02-01'],
  categories: [
    { id: 1, name: 'Food', slug: 'food', sort_order: 1, is_active: true, kind: 'living' },
    { id: 2, name: 'Rent', slug: 'rent', sort_order: 2, is_active: true, kind: 'living' },
    { id: 3, name: 'Old', slug: 'old', sort_order: 3, is_active: false, kind: 'living' },
  ],
  series: [
    { category_id: 1, values: ['300.00', '450.00'], budgets: ['400.00', '400.00'] },
    { category_id: 2, values: ['2000.00', '2000.00'], budgets: [null, null] },
    { category_id: 3, values: [null, null], budgets: [null, null] },
  ],
  totals: ['2300.00', '2450.00'],
  net_pay: [null, null],
  savings_rate: [null, null],
  four_pct_rule: [null, null],
  total_budget: ['400.00', '400.00'],
}

// The same book with nothing budgeted: the card's empty state.
const blank: SpendingMatrix = {
  ...matrix,
  series: matrix.series.map((s) => ({ ...s, budgets: s.budgets.map(() => null) })),
  total_budget: [null, null],
}

const suggestions: BudgetSuggestionsOut = {
  window: { from: '2025-02-01', to: '2026-01-01', months: 12 },
  suggestions: [
    {
      category_id: 1,
      profile: 'variable',
      months: 12,
      mean: '412.35',
      median: '390.00',
      latest: '450.00',
      latest_month: '2026-01-01',
      cv: '0.2100',
      seed: '413.00',
      skip_reason: null,
    },
    {
      category_id: 2,
      profile: 'fixed',
      months: 12,
      mean: '1995.00',
      median: '2000.00',
      latest: '2000.00',
      latest_month: '2026-01-01',
      cv: '0.0100',
      seed: '2000.00',
      skip_reason: null,
    },
  ],
}

const seeded: BudgetSeedOut = {
  effective_month: '2026-01-01',
  window: suggestions.window,
  written: [
    { category_id: 1, amount: '413.00' },
    { category_id: 2, amount: '2000.00' },
  ],
  skipped: [{ category_id: 3, reason: 'dormant' }],
  batch_id: 'b-1',
}

const onBudgetsChanged = vi.fn()

// Browser focus rules (dialog surfaces spec §10.1, I7): the page under a dialog is inert and refuses the
// caret, so every focus assertion below is one a browser would make too.
let restoreFocus: () => void = () => {}

beforeEach(() => {
  restoreFocus = installRealisticFocus()
  vi.mocked(putCategoryBudget).mockResolvedValue([
    { effective_month: '2026-03-01', amount: '425.00' },
    { effective_month: '2026-09-01', amount: null },
  ])
  vi.mocked(deleteCategoryBudget).mockResolvedValue({ batchId: null })
  vi.mocked(fetchBudgetSuggestions).mockResolvedValue(suggestions)
  vi.mocked(seedBudgets).mockResolvedValue(seeded)
  vi.mocked(undoBatch).mockResolvedValue({} as never)
})

afterEach(() => {
  cleanup()
  restoreFocus()
  vi.clearAllMocks()
})

/** The card's surroundings as App.tsx nests them: the confirm questions, then the detail panel provider
 *  whose dialog layer holds the editor (2026-12-09 dialog surfaces spec #13). */
function AsInTheApp({ children }: { children: ReactNode }) {
  return <ConfirmProvider><DetailPanelProvider>{children}</DetailPanelProvider></ConfirmProvider>
}

function renderPanel(monthIndex: number) {
  return render(
    <AsInTheApp><BudgetPanel matrix={matrix} monthIndex={monthIndex} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>,
  )
}

const dialogOf = (name: string) => screen.getByRole('dialog', { name })
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull()

it.each([['nope', 'Enter a number, e.g. 80'], ['-1', "Budgets can't be negative"]])('keeps %s validation inside the editor and clears it on input', async (value, message) => {
  renderPanel(0)
  fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
  const amount = screen.getByLabelText('Food budget amount')
  expect(document.activeElement).toBe(amount)
  fireEvent.change(amount, { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'Save Food budget' }))
  const error = await screen.findByText(message)
  expect(error.closest('.budget-editor')).toBeTruthy()
  // In the dialog it answers, which stays open, its box revealed there (spec §10.3 I9).
  expect(dialogOf('Budget — Food').contains(error)).toBe(true)
  expect(document.activeElement).toBe(amount)
  expect(amount.getAttribute('aria-invalid')).toBe('true')
  fireEvent.change(amount, { target: { value: '80' } })
  expect(screen.queryByText(message)).toBeNull()
  expect(amount.getAttribute('aria-invalid')).toBeNull()
})

// The seed button is DISABLED until the suggestions GET answers; a click before that lands on
// a disabled button and seeds nothing (a race that shows on a loaded runner). Wait for it live.
async function seedWhenReady(): Promise<HTMLButtonElement> {
  const button = (await screen.findByRole('button', { name: 'Start from my averages' })) as HTMLButtonElement
  await waitFor(() => expect(button.getAttribute('aria-disabled')).not.toBe('true'))
  return button
}

function foodRow(): HTMLElement {
  return screen.getByText('Food').closest('.budget-row') as HTMLElement
}

/** A meter's marks as the card places them (2026-12-16 secondary tabs §6.1): inline custom properties. */
function marks(meter: HTMLElement) {
  return {
    fill: meter.style.getPropertyValue('--meter-fill'),
    tick: meter.style.getPropertyValue('--meter-limit'),
    cut: meter.style.getPropertyValue('--meter-cut'),
    limit: meter.querySelector('.budget-limit-tick'),
    over: meter.querySelector('.budget-fill')?.classList.contains('is-over'),
  }
}

// 2026-12-16 secondary tabs §6.1: bullet meters. The overflow tick is gone; the limit tick is every row's
// position channel. The meter's role, values and text are as they were.
it('meters a within-budget month: fill and limit tick on the list’s scale, calm summary', () => {
  renderPanel(0)
  const meter = screen.getByRole('meter', { name: 'Food spend vs budget' })
  expect(meter.getAttribute('aria-valuemin')).toBe('0')
  expect(meter.getAttribute('aria-valuemax')).toBe('100')
  expect(meter.getAttribute('aria-valuenow')).toBe('75') // 300 / 400
  expect(meter.getAttribute('aria-valuetext')).toBe('$300.00 of $400.00')
  // One row: the scale is its own budget, 400.
  expect(marks(meter)).toMatchObject({ fill: '75.00%', tick: '100.00%', cut: '', over: false })
  expect(marks(meter).limit?.getAttribute('aria-hidden')).toBe('true')
  expect(within(foodRow()).queryByText('Over budget')).toBeNull()
  expect(within(foodRow()).getByText('$300.00 / $400.00')).toBeDefined()
  expect(screen.getByText('0 of 1 budgeted categories over in Jan 2026')).toBeDefined()
})

it('meters an over month: the fill split at the limit, toned figures, summary counts it', () => {
  renderPanel(1)
  const meter = screen.getByRole('meter', { name: 'Food spend vs budget' })
  expect(meter.getAttribute('aria-valuenow')).toBe('100') // clamp: 450 / 400
  // The scale is the spend, 450: the limit stands at 400 / 450 of the track, and of the fill.
  expect(marks(meter)).toMatchObject({ fill: '100.00%', tick: '88.89%', cut: '88.89%', over: true })
  expect(within(foodRow()).getByText('Over budget')).toBeTruthy()
  expect(within(foodRow()).getByText('$450.00 / $400.00').className).toContain('delta-negative')
  expect(screen.getByText('1 of 1 budgeted categories over in Feb 2026')).toBeDefined()
})

it('puts every listed row on one dollar scale, under a key, and draws a row with no entry as its tick alone', () => {
  const data = {
    ...matrix,
    categories: [...matrix.categories, { id: 4, name: 'Travel', slug: 'travel', sort_order: 4, is_active: true, kind: 'living' as const }],
    series: [
      ...matrix.series.map(s => s.category_id === 2 ? { ...s, budgets: [null, '1800.00'] } : s),
      { category_id: 4, values: [null, null], budgets: ['500.00', '500.00'] },
    ],
  }
  render(<AsInTheApp><BudgetPanel matrix={data} monthIndex={1} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
  // The scale is the largest spend or budget listed: Rent's 2,000.
  expect(marks(screen.getByRole('meter', { name: 'Rent spend vs budget' }))).toMatchObject({ fill: '100.00%', tick: '90.00%', cut: '90.00%' })
  expect(marks(screen.getByRole('meter', { name: 'Food spend vs budget' }))).toMatchObject({ fill: '22.50%', tick: '20.00%', cut: '88.89%' })
  const empty = screen.getByRole('meter', { name: 'Travel spend vs budget' })
  expect(empty.getAttribute('aria-valuetext')).toBe('No entry')
  expect(marks(empty)).toMatchObject({ fill: '0.00%', tick: '25.00%', cut: '', over: false })
  const key = document.querySelector('.budget-key') as HTMLElement
  // A list, so a screen reader reads four items rather than one run-on string.
  expect(key.tagName).toBe('UL')
  expect(key.getAttribute('role')).toBe('list') // WebKit drops a bulletless ul's list semantics
  expect(within(key).getAllByRole('listitem').map(item => item.textContent)).toEqual([
    'Spent within the limit', 'Past the limit', 'Limit', 'One dollar scale for the list',
  ])
  // Above the list it reads.
  expect(key.nextElementSibling?.classList.contains('budget-rows')).toBe(true)
  // The near-limit filter lists rows of its own; with none listed there is no key.
  fireEvent.click(screen.getByRole('button', { name: /Near limit/ }))
  expect(document.querySelector('.budget-key')).toBeNull()
})

it('lists unbudgeted ACTIVE categories under "No budget yet", collapsed while budgets exist, without meters or inactive ones', () => {
  renderPanel(0)
  const section = screen.getByText('No budget yet (1)').closest('details') as HTMLElement
  expect(section).not.toBeNull()
  expect(section.hasAttribute('open')).toBe(false)
  expect(within(section).getByText('Rent')).toBeDefined()
  expect(within(section).getByRole('button', { name: 'Set Rent budget' })).toBeDefined()
  expect(within(section).queryByText('Old')).toBeNull()
  expect(screen.queryByRole('meter', { name: 'Rent spend vs budget' })).toBeNull()
  // A1: no accordion inside the accordion — the editor opens from the row's button.
  expect(document.querySelectorAll('details.budget-editor')).toHaveLength(0)
})

it('saves through the PUT (editor defaults to the FOCUSED month) and renders the returned history', async () => {
  renderPanel(0)
  fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
  // A5: the default is the month the meters read — matrix.months[monthIndex] — so a first
  // budget saved with the default visibly lands on the meters. (Fixture-dated, so this
  // test no longer depends on the day the suite runs.)
  const monthBox = screen.getByLabelText('Food budget effective from') as HTMLInputElement
  expect(monthBox.value).toBe('2026-01')
  // The amount box prefills with the month's resolved budget.
  const amountBox = screen.getByLabelText('Food budget amount') as HTMLInputElement
  expect(amountBox.value).toBe('400.00') // AmountInput's blurred echo of '400.00'
  fireEvent.change(amountBox, { target: { value: '425.00' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save Food budget' }))
  await waitFor(() =>
    expect(putCategoryBudget).toHaveBeenCalledWith(1, {
      amount: '425.00',
      effective_month: '2026-01-01',
    }),
  )
  // The response's history renders, null amount reading as the end marker.
  expect(await screen.findByText('Mar 2026 — $425.00')).toBeDefined()
  expect(screen.getByText('Sep 2026 — budget ends')).toBeDefined()
  expect(onBudgetsChanged).toHaveBeenCalled()
  // The re-dating hint is the editor's contract with history (spec §4.2) — since A5 it
  // rides IN the editor's control row, one line, naming the new default.
  expect(screen.getAllByText(/re-writes what that era/).length).toBeGreaterThan(0)
  expect(screen.getAllByText(/Defaults to Jan 2026/).length).toBeGreaterThan(0)
})

it('follows the focused month when the page drills elsewhere', () => {
  renderPanel(1)
  fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
  const monthBox = screen.getByLabelText('Food budget effective from') as HTMLInputElement
  expect(monthBox.value).toBe('2026-02')
  expect(screen.getAllByText(/Defaults to Feb 2026/).length).toBeGreaterThan(0)
})

it('a blank amount saves the null end-marker', async () => {
  renderPanel(0)
  fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
  fireEvent.change(screen.getByLabelText('Food budget amount'), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save Food budget' }))
  await waitFor(() =>
    expect(putCategoryBudget).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ amount: null }),
    ),
  )
})

it('deletes a history row through the DELETE and drops it from the list', async () => {
  renderPanel(0)
  fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
  fireEvent.change(screen.getByLabelText('Food budget amount'), { target: { value: '425.00' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save Food budget' }))
  await screen.findByText('Mar 2026 — $425.00')
  fireEvent.click(
    screen.getByRole('button', { name: 'Delete the Mar 2026 budget row for Food' }),
  )
  await waitFor(() => expect(deleteCategoryBudget).toHaveBeenCalledWith(1, '2026-03-01'))
  await waitFor(() => expect(screen.queryByText('Mar 2026 — $425.00')).toBeNull())
})

it('rejects a negative amount client-side without calling the API', () => {
  renderPanel(0)
  fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
  fireEvent.change(screen.getByLabelText('Food budget amount'), { target: { value: '-5' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save Food budget' }))
  expect(putCategoryBudget).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toMatch(/can't be negative/)
})

// --- seeded from averages (2026-09-07 spec §3) ---

it('offers Start from my averages in the empty state, seeds the FOCUSED month, refetches and toasts with Undo', async () => {
  render(<BudgetPanel matrix={blank} monthIndex={0} onBudgetsChanged={onBudgetsChanged} />)
  const button = (await screen.findByRole('button', {
    name: 'Start from my averages',
  })) as HTMLButtonElement
  await waitFor(() => expect(button.getAttribute('aria-disabled')).not.toBe('true'))
  const hint = screen.getByText(/Writes a budget for 2 living categories/).textContent ?? ''
  expect(hint).toMatch(/effective from Jan 2026/)
  expect(hint).toMatch(/Feb 2025–Jan 2026/)
  fireEvent.click(button)
  await waitFor(() => expect(seedBudgets).toHaveBeenCalledWith('2026-01-01'))
  await waitFor(() => expect(onBudgetsChanged).toHaveBeenCalledTimes(1))
  expect(toast.success).toHaveBeenCalledWith(
    'Seeded 2 budgets from averages, from Jan 2026',
    expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }),
  )
  expect(screen.getByText('skipped 1 — 1 never spent')).toBeDefined()
  // Undo replays the batch, clears the status line and refetches.
  const options = vi.mocked(toast.success).mock.calls[0][1] as { action: { onAction: () => void } }
  options.action.onAction()
  await waitFor(() => expect(undoBatch).toHaveBeenCalledWith('b-1'))
  await waitFor(() => expect(onBudgetsChanged).toHaveBeenCalledTimes(2))
  expect(screen.queryByText('skipped 1 — 1 never spent')).toBeNull()
})

it('a seed that changed nothing offers no Undo', async () => {
  vi.mocked(seedBudgets).mockResolvedValue({ ...seeded, written: [], batch_id: null })
  render(<BudgetPanel matrix={blank} monthIndex={0} onBudgetsChanged={onBudgetsChanged} />)
  fireEvent.click(await seedWhenReady())
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(
      'Seeded 0 budgets from averages, from Jan 2026',
      undefined,
    ),
  )
})

it('a refused seed Undo reports locally and hands focus back to the budget card', async () => {
  render(<BudgetPanel matrix={blank} monthIndex={0} onBudgetsChanged={onBudgetsChanged} />)
  const seedButton = await seedWhenReady()
  fireEvent.click(seedButton)
  const heading = screen.getByRole('heading', { name: /Budgets/ })
  await waitFor(() => expect(document.activeElement).toBe(heading))
  seedButton.focus()
  vi.mocked(undoBatch).mockRejectedValueOnce(new Error('Undo refused'))
  const options = vi.mocked(toast.success).mock.calls[0][1] as { action: { onAction: () => void } }
  options.action.onAction()
  await waitFor(() => expect(toast.error).toHaveBeenCalled())
  expect(document.activeElement).toBe(heading)
})

it('disables the seed with the reason under three complete months', async () => {
  vi.mocked(fetchBudgetSuggestions).mockResolvedValue({
    ...suggestions,
    window: { from: '2025-12-01', to: '2026-01-01', months: 2 },
  })
  render(<BudgetPanel matrix={blank} monthIndex={0} onBudgetsChanged={onBudgetsChanged} />)
  await screen.findByText(/needs at least three complete months of spending \(2 so far\)/)
  const button = screen.getByRole('button', { name: 'Start from my averages' }) as HTMLButtonElement
  expect(button.getAttribute('aria-disabled')).toBe('true')
})

it('degrades when the suggestions cannot load: seed disabled with the reason, editor intact, no chips', async () => {
  vi.mocked(fetchBudgetSuggestions).mockRejectedValue(new Error('boom'))
  render(<AsInTheApp><BudgetPanel matrix={blank} monthIndex={0} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
  await screen.findByText(/couldn't load the suggestions/)
  expect(
    screen.getByRole('button', { name: 'Start from my averages' }).getAttribute('aria-disabled'),
  ).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Set Food budget' }))
  expect(within(dialogOf('Budget — Food')).getByLabelText('Food budget amount')).toBeDefined()
  expect(screen.queryByRole('button', { name: /^Use Food/ })).toBeNull()
})

it('the editor shows suggestion chips, a chip fills the amount box, and one editor is open at a time, each keeping its draft', async () => {
  renderPanel(0)
  fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
  const food = dialogOf('Budget — Food')
  fireEvent.click(await within(food).findByRole('button', { name: 'Use Food median $390.00' }))
  expect((screen.getByLabelText('Food budget amount') as HTMLInputElement).value).toBe('390.00')
  fireEvent.click(within(food).getByRole('button', { name: 'Use Food suggested $413.00' }))
  expect((screen.getByLabelText('Food budget amount') as HTMLInputElement).value).toBe('413.00')
  // One editor at a time (spec §16): the page under a dialog is inert, so Food's closes before Rent's
  // opens (jsdom would let a click on an inert toggle through; a browser does not).
  fireEvent.click(within(food).getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('button', { name: 'Set Rent budget' }))
  expect(screen.queryByLabelText('Food budget amount')).toBeNull()
  const rent = dialogOf('Budget — Rent')
  expect(within(rent).getByRole('button', { name: 'Use Rent last month $2,000.00' })).toBeDefined()
  expect(within(rent).getByText(/^Steady — within 10% every month/)).toBeDefined()
  // Reopening Food brings back what was typed — the draft lives in `editors`, not in the DOM.
  fireEvent.click(within(rent).getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
  expect((within(dialogOf('Budget — Food')).getByLabelText('Food budget amount') as HTMLInputElement).value).toBe('413.00')
  expect(screen.queryByLabelText('Rent budget amount')).toBeNull()
})

it('re-seeding asks first, counting the budgets it rewrites, and only POSTs on Confirm', async () => {
  renderPanel(0) // Food budgeted at 400 (seed 413 → a rewrite); Rent unbudgeted (seed 2000 → new)
  fireEvent.click(await screen.findByRole('button', { name: 'Re-seed from averages' }))
  expect(seedBudgets).not.toHaveBeenCalled()
  expect(screen.getByText(/Rewrites 1 existing budget and sets 1 new one from Jan 2026\./)).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByText(/Rewrites 1 existing/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Re-seed from averages' }))
  fireEvent.click(screen.getByRole('button', { name: 'Re-seed budgets' }))
  await waitFor(() => expect(seedBudgets).toHaveBeenCalledWith('2026-01-01'))
  // The question is answered: the confirm line goes away with the POST, not with the response.
  await waitFor(() => expect(screen.queryByText(/Rewrites 1 existing/)).toBeNull())
})

it('a failed seed toasts and refetches nothing', async () => {
  vi.mocked(seedBudgets).mockRejectedValue(new Error('down'))
  render(<BudgetPanel matrix={blank} monthIndex={0} onBudgetsChanged={onBudgetsChanged} />)
  fireEvent.click(await seedWhenReady())
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to seed the budgets'))
  expect(onBudgetsChanged).not.toHaveBeenCalled()
})

it('hides Re-seed when every seed already stands', async () => {
  // Both seeds equal the resolved budgets -> the server would skip both as unchanged, so
  // there is nothing left to re-seed and the card does not offer it.
  const settled: SpendingMatrix = {
    ...matrix,
    series: [
      { category_id: 1, values: ['300.00', '450.00'], budgets: ['413.00', '413.00'] },
      { category_id: 2, values: ['2000.00', '2000.00'], budgets: ['2000.00', '2000.00'] },
      { category_id: 3, values: [null, null], budgets: [null, null] },
    ],
    total_budget: ['2413.00', '2413.00'],
  }
  render(<AsInTheApp><BudgetPanel matrix={settled} monthIndex={0} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
  fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
  await screen.findByRole('button', { name: 'Use Food median $390.00' }) // suggestions arrived
  expect(screen.queryByRole('button', { name: 'Re-seed from averages' })).toBeNull()
})

it('says Nothing to seed when every category is dormant', async () => {
  vi.mocked(fetchBudgetSuggestions).mockResolvedValue({
    ...suggestions,
    suggestions: suggestions.suggestions.map(
      (s): BudgetSuggestion => ({ ...s, seed: null, profile: 'dormant', skip_reason: 'dormant' }),
    ),
  })
  render(<BudgetPanel matrix={blank} monthIndex={0} onBudgetsChanged={onBudgetsChanged} />)
  await screen.findByText(/Nothing to seed — every category is dormant/)
  expect(
    screen.getByRole('button', { name: 'Start from my averages' }).getAttribute('aria-disabled'),
  ).toBe('true')
})

// --- 2026-09-23 spec §B5: the card opens where the budgets are -----------------------------

describe('the month the card reads (spec §B5)', () => {
  // The production shape that made the bug: budgets set from Sep 2026, the page's own focus
  // month still Aug 2026, today Sep 23 — the card said "No budgets yet" and offered to seed
  // a second, Aug-dated set.
  const SEP_BOOK: SpendingMatrix = {
    months: ['2026-07-01', '2026-08-01', '2026-09-01'],
    categories: matrix.categories,
    series: [
      { category_id: 1, values: ['300.00', '410.00', '0.00'], budgets: [null, null, '501.00'] },
      { category_id: 2, values: ['2072.23', '2072.23', '2072.23'], budgets: [null, null, '2164.00'] },
      { category_id: 3, values: [null, null, null], budgets: [null, null, null] },
    ],
    totals: ['2372.23', '2482.23', '2072.23'],
    net_pay: [null, null, null],
    savings_rate: [null, null, null],
    four_pct_rule: [null, null, null],
    total_budget: [null, null, '2665.00'],
  }
  const BLANK_BOOK: SpendingMatrix = {
    ...SEP_BOOK,
    series: SEP_BOOK.series.map((s) => ({ ...s, budgets: [null, null, null] })),
    total_budget: [null, null, null],
  }
  const onViewMonth = vi.fn()

  function pinToday(iso: string) {
    // Date only: Testing Library's waitFor still needs real timers.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${iso}T12:00:00`))
  }

  function renderBook(book: SpendingMatrix, monthIndex: number | null, defaultIndex = 1) {
    return render(
      <BudgetPanel
        matrix={book}
        monthIndex={monthIndex}
        defaultIndex={defaultIndex}
        onViewMonth={onViewMonth}
        onBudgetsChanged={onBudgetsChanged}
      />,
    )
  }

  const heading = () => screen.getByRole('heading', { level: 2 })

  beforeEach(() => pinToday('2026-09-23'))
  afterEach(() => vi.useRealTimers())

  it("with no month in the URL, opens on today's month when budgets are in force there", () => {
    renderBook(SEP_BOOK, null)
    expect(heading().textContent).toContain('Budgets — Sep 2026')
    expect(screen.getByRole('meter', { name: 'Food spend vs budget' })).toBeDefined()
    expect(screen.getByRole('meter', { name: 'Rent spend vs budget' })).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Start from my averages' })).toBeNull()
  })

  it("falls back to the latest earlier budgeted month when today's month is not entered yet", () => {
    pinToday('2026-10-05')
    renderBook(SEP_BOOK, null)
    expect(heading().textContent).toContain('Budgets — Sep 2026')
  })

  it("opens on the page's own month, with the seed, when no month has a budget", async () => {
    renderBook(BLANK_BOOK, null)
    expect(heading().textContent).toContain('Budgets — Aug 2026')
    const seed = (await screen.findByRole('button', {
      name: 'Start from my averages',
    })) as HTMLButtonElement
    await waitFor(() => expect(seed.disabled).toBe(false))
    fireEvent.click(seed)
    await waitFor(() => expect(seedBudgets).toHaveBeenCalledWith('2026-08-01'))
  })

  it('an explicit month always wins — and says where the budgets are instead of offering to seed', async () => {
    renderBook(SEP_BOOK, 1)
    expect(heading().textContent).toContain('Budgets — Aug 2026')
    expect(
      screen.getByText('No budgets in force for Aug 2026 — your 2 budgets start Sep 2026.'),
    ).toBeDefined()
    // The suggestions land, and still no seed: the book HAS budget rows, just not this month.
    await waitFor(() => expect(fetchBudgetSuggestions).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: 'Start from my averages' })).toBeNull()
    expect(screen.queryByText('No budgets yet.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'View Sep 2026' }))
    expect(onViewMonth).toHaveBeenCalledWith('2026-09-01')
    // The button that was pressed goes away with the month; the reader is handed the heading.
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })

  // Review nit: under "your 13 budgets start Sep 2026", a list headed "No budget yet" said the
  // opposite of the sentence above it.
  it('heads the list of categories as having no budget in force THAT month, not "no budget yet"', () => {
    renderBook(SEP_BOOK, 1)
    expect(screen.getByRole('heading', { name: 'No budget in force for Aug 2026 (2)' })).toBeDefined()
    expect(screen.queryByText(/No budget yet/)).toBeNull()
  })

  it('names budgets that ended, and budgets that resume, in their own words', () => {
    const ended: SpendingMatrix = {
      ...SEP_BOOK,
      series: [
        { ...SEP_BOOK.series[0], budgets: ['400.00', null, null] },
        { ...SEP_BOOK.series[1], budgets: [null, null, null] },
        SEP_BOOK.series[2],
      ],
    }
    renderBook(ended, 2)
    expect(
      screen.getByText('No budgets in force for Sep 2026 — your budgets were last in force in Jul 2026.'),
    ).toBeDefined()
    expect(screen.getByRole('button', { name: 'View Jul 2026' })).toBeDefined()
    cleanup()
    const gap: SpendingMatrix = {
      ...ended,
      series: [{ ...SEP_BOOK.series[0], budgets: ['400.00', null, '400.00'] }, ...ended.series.slice(1)],
    }
    renderBook(gap, 1)
    expect(
      screen.getByText('No budgets in force for Aug 2026 — your budgets resume Sep 2026.'),
    ).toBeDefined()
  })

  it('does not call a partial set "your N budgets"', () => {
    const staggered: SpendingMatrix = {
      ...SEP_BOOK,
      series: [
        { ...SEP_BOOK.series[0], budgets: [null, '400.00', '400.00'] },
        SEP_BOOK.series[1],
        SEP_BOOK.series[2],
      ],
    }
    renderBook(staggered, 0)
    expect(
      screen.getByText('No budgets in force for Jul 2026 — your budgets start Aug 2026.'),
    ).toBeDefined()
  })

  // Code review M11: one budget is "your budget", never "your 1 budget".
  it('names a single budget without counting it', () => {
    const single: SpendingMatrix = {
      ...SEP_BOOK,
      series: [SEP_BOOK.series[0], { ...SEP_BOOK.series[1], budgets: [null, null, null] }, SEP_BOOK.series[2]],
      total_budget: [null, null, '501.00'],
    }
    renderBook(single, 1)
    expect(
      screen.getByText('No budgets in force for Aug 2026 — your budget starts Sep 2026.'),
    ).toBeDefined()
  })

  it('each budgeted row says since when its budget has been in force', () => {
    const changed: SpendingMatrix = {
      ...SEP_BOOK,
      series: [
        { ...SEP_BOOK.series[0], budgets: ['450.00', '501.00', '501.00'] },
        SEP_BOOK.series[1],
        SEP_BOOK.series[2],
      ],
    }
    renderBook(changed, null)
    const row = (name: string) => screen.getByText(name).closest('.budget-row') as HTMLElement
    expect(within(row('Food')).getByText('since Aug 2026')).toBeDefined()
    expect(within(row('Rent')).getByText('since Sep 2026')).toBeDefined()
  })

  it('marks the month in progress as month to date, and a finished month not at all', () => {
    renderBook(SEP_BOOK, null)
    expect(within(heading()).getByText('Month to date')).toBeDefined()
    // Code review M2: the badge is a word of its own in the heading's accessible text, not
    // "Sep 2026Month to date" run together behind a margin.
    expect(screen.getByRole('heading', { level: 2, name: /^Budgets — Sep 2026 Month to date/ })).toBeDefined()
    expect(screen.getByText('0 of 2 budgeted categories over so far in Sep 2026')).toBeDefined()
    cleanup()
    pinToday('2026-10-05')
    renderBook(SEP_BOOK, 2)
    expect(screen.queryByText('Month to date')).toBeNull()
    expect(screen.getByText('0 of 2 budgeted categories over in Sep 2026')).toBeDefined()
  })

  it('a seed made from the default view keeps the card on the month it seeded', async () => {
    const view = renderBook(BLANK_BOOK, null)
    const seed = (await screen.findByRole('button', {
      name: 'Start from my averages',
    })) as HTMLButtonElement
    await waitFor(() => expect(seed.disabled).toBe(false))
    fireEvent.click(seed)
    await waitFor(() => expect(onBudgetsChanged).toHaveBeenCalledTimes(1))
    // The page refetches: budgets now resolve from Aug on — which also makes Sep (today's
    // month) budgeted. The card must not jump away from the month the reader just seeded.
    const seededBook: SpendingMatrix = {
      ...SEP_BOOK,
      series: SEP_BOOK.series.map((s, i) =>
        i < 2 ? { ...s, budgets: [null, i === 0 ? '413.00' : '2000.00', i === 0 ? '413.00' : '2000.00'] } : s,
      ),
    }
    const props = { defaultIndex: 1, onViewMonth, onBudgetsChanged }
    view.rerender(<BudgetPanel matrix={seededBook} monthIndex={null} {...props} />)
    expect(heading().textContent).toContain('Budgets — Aug 2026')
    // A month picked in the ribbon wins, and dropping it lands on the budgets' own month.
    view.rerender(<BudgetPanel matrix={seededBook} monthIndex={2} {...props} />)
    expect(heading().textContent).toContain('Budgets — Sep 2026')
    view.rerender(<BudgetPanel matrix={seededBook} monthIndex={null} {...props} />)
    expect(heading().textContent).toContain('Budgets — Sep 2026')
  })

  // 2026-12-16 secondary tabs spec §5: the pin is the one input of the card's month the page does
  // not hold, so the card says it — when it changes, and only then.
  it('says the month a write pinned it to, and nothing on unrelated re-renders', async () => {
    const onBudgetMonthPinned = vi.fn()
    const props = { defaultIndex: 1, onViewMonth, onBudgetsChanged, onBudgetMonthPinned }
    const view = render(<BudgetPanel matrix={BLANK_BOOK} monthIndex={null} {...props} />)
    expect(onBudgetMonthPinned.mock.calls).toEqual([[null]])
    const seed = (await screen.findByRole('button', { name: 'Start from my averages' })) as HTMLButtonElement
    await waitFor(() => expect(seed.disabled).toBe(false))
    fireEvent.click(seed)
    await waitFor(() => expect(onBudgetMonthPinned).toHaveBeenLastCalledWith('2026-08-01'))
    expect(onBudgetMonthPinned).toHaveBeenCalledTimes(2)
    // A fresh matrix, the same pin: nothing to say.
    view.rerender(<BudgetPanel matrix={{ ...BLANK_BOOK }} monthIndex={null} {...props} />)
    expect(onBudgetMonthPinned).toHaveBeenCalledTimes(2)
    // A ribbon pick drops the pin, and that is said.
    view.rerender(<BudgetPanel matrix={BLANK_BOOK} monthIndex={2} {...props} />)
    expect(onBudgetMonthPinned).toHaveBeenLastCalledWith(null)
    expect(onBudgetMonthPinned).toHaveBeenCalledTimes(3)
  })

  it('asks for a month when neither the URL, the budgets nor the page name one', () => {
    renderBook(BLANK_BOOK, null, -1)
    expect(screen.getByText('Select an entered month in the ribbon to review its budgets.')).toBeDefined()
    expect(screen.queryByRole('meter')).toBeNull()
  })

  // 2026-09-23 spec §T12 (controller): from Oct 1 September's spending — its rent, saved on Sep 7
  // — is PARTLY ENTERED. The card must not read it as a complete month ("0 of 13 over").
  describe('a month whose spending is not complete (2026-09-23 spec §T12)', () => {
    const partial = [flowsPart('2026-09-01', { spending: 'partial', overdue_from: '2026-10-16' })]
    const renderWith = (
      flowsDue: FlowsPartOut[],
      onDefaultMonth?: (month: string | null) => void,
      monthIndex: number | null = null,
    ) =>
      render(
        <BudgetPanel
          matrix={SEP_BOOK}
          monthIndex={monthIndex}
          defaultIndex={1}
          onViewMonth={onViewMonth}
          onBudgetsChanged={onBudgetsChanged}
          flowsDue={flowsDue}
          onDefaultMonth={onDefaultMonth}
        />,
      )

    it('reads a partly entered month as partly entered, with its due date — never as a complete month', () => {
      pinToday('2026-10-05')
      renderWith(partial)
      expect(within(heading()).getByText('Partly entered')).toBeDefined()
      expect(screen.getByRole('heading', { level: 2, name: /^Budgets — Sep 2026 Partly entered/ })).toBeDefined()
      expect(
        screen.getByText('0 of 2 budgeted categories over so far in Sep 2026 — its spending is partly entered (due by Oct 15)'),
      ).toBeDefined()
      expect(screen.queryByText('0 of 2 budgeted categories over in Sep 2026')).toBeNull()
    })

    it('reads a month with no spending as not entered yet, rather than as zero spent', () => {
      pinToday('2026-10-05')
      renderWith([flowsPart('2026-09-01', { take_home_entered: true, overdue_from: '2026-10-16' })])
      expect(within(heading()).getByText('Not entered yet')).toBeDefined()
      expect(
        screen.getByText('Sep 2026 spending is not entered yet (due by Oct 15) — the meters read only what is on file.'),
      ).toBeDefined()
    })

    // Once the month is overdue the card says the date has passed, like the ribbon and Needs
    // attention ("was due Oct 15"), rather than still promising one ahead (spec review M10).
    it('says "was due" once the month is overdue', () => {
      pinToday('2026-10-17')
      renderWith([flowsPart('2026-09-01', { spending: 'partial', overdue_from: '2026-10-16', overdue: true })])
      expect(
        screen.getByText('0 of 2 budgeted categories over so far in Sep 2026 — its spending is partly entered (was due Oct 15)'),
      ).toBeDefined()
      cleanup()
      renderWith([flowsPart('2026-09-01', { overdue_from: '2026-10-16', overdue: true })])
      expect(
        screen.getByText('Sep 2026 spending is not entered yet (was due Oct 15) — the meters read only what is on file.'),
      ).toBeDefined()
    })

    it('reads an entered month exactly as before', () => {
      pinToday('2026-10-05')
      renderWith([])
      expect(screen.queryByText('Partly entered')).toBeNull()
      expect(screen.getByText('0 of 2 budgeted categories over in Sep 2026')).toBeDefined()
    })

    // The scope row's default month is where the card OPENS with nothing picked (T8) — never the
    // month a ribbon pick put on screen, or "Back to latest" could never appear (spec review I1).
    it('tells the page the month it opens on with nothing picked — even while a pick is on screen', () => {
      pinToday('2026-10-05')
      const onDefaultMonth = vi.fn()
      renderWith([], onDefaultMonth)
      expect(onDefaultMonth).toHaveBeenLastCalledWith('2026-09-01')
      cleanup()
      const whilePicked = vi.fn()
      renderWith([], whilePicked, 0)
      expect(screen.getByRole('heading', { level: 2, name: /^Budgets — Jul 2026/ })).toBeDefined()
      expect(whilePicked).toHaveBeenLastCalledWith('2026-09-01')
    })
  })
})

// A1/W6 (2026-09-13 audit): with no budgets the whole job of the card is to get one set, so the
// list is open and plain, and the seed sentence sits beside its button.
it('shows the unbudgeted list as an open plain section when the book has no budgets, with the seed sentence and button on one row', async () => {
  render(<BudgetPanel matrix={blank} monthIndex={0} onBudgetsChanged={onBudgetsChanged} />)
  expect(screen.getByRole('heading', { name: 'No budget yet (2)' })).toBeDefined()
  expect(document.querySelector('.budget-unbudgeted')?.tagName).toBe('SECTION')
  expect(screen.getByRole('button', { name: 'Set Food budget' })).toBeDefined()
  expect(screen.getByRole('button', { name: 'Set Rent budget' })).toBeDefined()
  const row = screen.getByText('No budgets yet.').closest('.budget-seed-row') as HTMLElement
  expect(within(row).getByRole('button', { name: 'Start from my averages' })).toBeDefined()
  await screen.findByText(/Writes a budget for 2 living categories/)
})

it('shows Saved by Save, flashes its meter and restores a deleted history row through its batch', async () => {
  vi.mocked(deleteCategoryBudget).mockResolvedValue({ batchId: 'budget-delete' })
  renderPanel(0)
  fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
  const save = screen.getByRole('button', { name: 'Save Food budget' })
  expect(save.getAttribute('aria-disabled')).toBe('true')
  fireEvent.change(screen.getByLabelText('Food budget amount'), { target: { value: '425.00' } })
  fireEvent.click(save)
  const status = await screen.findByText(/Saved/)
  expect(status.closest('.budget-editor-form')).toBeTruthy()
  await waitFor(() => expect(foodRow().hasAttribute('data-flash')).toBe(true))
  const remove = screen.getByRole('button', { name: 'Delete the Mar 2026 budget row for Food' })
  remove.focus()
  fireEvent.click(remove)
  await waitFor(() => expect(screen.queryByText('Mar 2026 — $425.00')).toBeNull())
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Deleted the Mar 2026 budget row for Food', expect.anything()))
  const options = toast.success.mock.calls.find(([message]) => message === 'Deleted the Mar 2026 budget row for Food')?.[1] as { action: { onAction: () => void } }
  options.action.onAction()
  await screen.findByText('Mar 2026 — $425.00')
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Restored the Mar 2026 budget row for Food'))
  expect(undoBatch).toHaveBeenCalledWith('budget-delete')
  expect(putCategoryBudget).toHaveBeenCalledTimes(1)
  expect(document.activeElement).not.toBe(document.body)
})

// --- the editor in its dialog (2026-12-09 dialog surfaces spec #13, §10.3 I9) -------------------------

describe('the budget editor in its dialog (dialog surfaces spec #13)', () => {
  it('opens from the row’s Edit budget as a dialog named for its category, the amount box holding the caret', () => {
    renderPanel(0)
    const toggle = screen.getByRole('button', { name: 'Edit Food budget' })
    expect(toggle.getAttribute('aria-haspopup')).toBe('dialog')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    noDialog()
    fireEvent.click(toggle)
    const dialog = dialogOf('Budget — Food')
    expect(dialog.classList.contains('dialog-m')).toBe(true)
    // The editor is the dialog's, no longer the row's: its form, its chips' home, its history's place.
    const editor = dialog.querySelector('.budget-editor') as HTMLElement
    expect(editor.querySelector('form.budget-editor-form')).not.toBeNull()
    const entry = foodRow().closest('.budget-entry') as HTMLElement
    expect(entry.querySelector('.budget-editor')).toBeNull()
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Food budget amount'))
    // The toggle says its dialog is open; the row stays marked as the one being edited.
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(entry.getAttribute('aria-current')).toBe('true')
  })

  it('opens from an unbudgeted row’s Set budget too', () => {
    renderPanel(0)
    fireEvent.click(screen.getByRole('button', { name: 'Set Rent budget' }))
    expect(document.activeElement).toBe(within(dialogOf('Budget — Rent')).getByLabelText('Rent budget amount'))
  })

  it('closes on Escape and on ×, the caret back on the row’s toggle', () => {
    renderPanel(0)
    const toggle = screen.getByRole('button', { name: 'Edit Food budget' })
    fireEvent.click(toggle)
    fireEvent.keyDown(within(dialogOf('Budget — Food')).getByLabelText('Food budget effective from'), { key: 'Escape' })
    noDialog()
    expect(document.activeElement).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(toggle)
    fireEvent.click(within(dialogOf('Budget — Food')).getByRole('button', { name: 'Close' }))
    noDialog()
    expect(document.activeElement).toBe(toggle)

    // A fresh edit in the amount box: AmountInput claims the first Escape to put the box back (its modal
    // courtesy), and the second closes the dialog.
    fireEvent.click(toggle)
    const amount = within(dialogOf('Budget — Food')).getByLabelText('Food budget amount') as HTMLInputElement
    fireEvent.change(amount, { target: { value: '425' } })
    fireEvent.keyDown(amount, { key: 'Escape' })
    expect(dialogOf('Budget — Food').contains(amount)).toBe(true)
    expect(amount.value).toBe('400.00')
    fireEvent.keyDown(amount, { key: 'Escape' })
    noDialog()
    expect(document.activeElement).toBe(toggle)
  })

  // The toggle's focus used to blur the box as the editor closed, and the blur commits what was typed (an
  // "=" sum becomes its figure) into the category's draft. Under the dialog that focus waits, so the close
  // blurs the box itself (spec D16): × leaves the caret in the box here, as a click does in Safari.
  it('commits a typed figure into the category’s draft as it closes, as the toggle’s focus used to (D16)', () => {
    renderPanel(0)
    const toggle = screen.getByRole('button', { name: 'Edit Food budget' })
    fireEvent.click(toggle)
    const amount = within(dialogOf('Budget — Food')).getByLabelText('Food budget amount') as HTMLInputElement
    expect(document.activeElement).toBe(amount)
    fireEvent.change(amount, { target: { value: '=400+25' } })
    fireEvent.click(within(dialogOf('Budget — Food')).getByRole('button', { name: 'Close' }))
    noDialog()
    expect(document.activeElement).toBe(toggle)
    fireEvent.click(toggle)
    expect((within(dialogOf('Budget — Food')).getByLabelText('Food budget amount') as HTMLInputElement).value).toBe('425.00')
  })

  // 2026-12-09 dialog polish D33, replacing D6: a click on the backdrop puts the editor away as × does. It
  // asks nothing (D34): each category's editor is kept, the typed figure committed into its draft (D16).
  it('puts the editor away on a click on the backdrop, asking nothing, the typed figure kept in its draft (D33)', () => {
    renderPanel(0)
    const toggle = screen.getByRole('button', { name: 'Edit Food budget' })
    fireEvent.click(toggle)
    fireEvent.change(within(dialogOf('Budget — Food')).getByLabelText('Food budget amount'), { target: { value: '=400+25' } })
    const backdrop = document.querySelector('.dialog-backdrop') as HTMLElement
    fireEvent.pointerDown(backdrop)
    fireEvent.click(backdrop)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    noDialog()
    expect(document.activeElement).toBe(toggle)
    fireEvent.click(toggle)
    expect((within(dialogOf('Budget — Food')).getByLabelText('Food budget amount') as HTMLInputElement).value).toBe('425.00')
  })

  it('holds × and Escape while its save is on the wire', async () => {
    let finish!: (rows: CategoryBudgetEntry[]) => void
    vi.mocked(putCategoryBudget).mockReturnValue(new Promise((resolve) => { finish = resolve }))
    renderPanel(0)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
    const dialog = dialogOf('Budget — Food')
    fireEvent.change(within(dialog).getByLabelText('Food budget amount'), { target: { value: '425.00' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Food budget' }))
    const x = within(dialog).getByRole('button', { name: 'Close' })
    await waitFor(() => expect(x.getAttribute('aria-disabled')).toBe('true'))
    fireEvent.click(x)
    fireEvent.keyDown(within(dialog).getByLabelText('Food budget effective from'), { key: 'Escape' })
    expect(dialogOf('Budget — Food')).toBe(dialog)

    await act(async () => {
      finish([{ effective_month: '2026-01-01', amount: '425.00' }])
    })
    await waitFor(() => expect(x.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(x)
    noDialog()
  })

  it('stays open after Save and lists the history it wrote, the caret still inside', async () => {
    renderPanel(0)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
    const dialog = dialogOf('Budget — Food')
    fireEvent.change(within(dialog).getByLabelText('Food budget amount'), { target: { value: '425.00' } })
    const save = within(dialog).getByRole('button', { name: 'Save Food budget' })
    save.focus()
    fireEvent.click(save)
    expect(await within(dialog).findByText('Mar 2026 — $425.00')).toBeTruthy()
    expect(within(dialog).getByText('Sep 2026 — budget ends')).toBeTruthy()
    expect(await within(dialog).findByText(/Saved/)).toBeTruthy()
    expect(dialogOf('Budget — Food')).toBe(dialog)
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  // M14: a dialog that stays open after its save does not move the page behind the scrim. The save flashes its
  // row — a flash moves nothing — and scrolls nothing, from the click to the frame after the reload.
  it('never scrolls the page under the dialog during a save that keeps it open (spec §10.3 M14)', async () => {
    renderPanel(0)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
    const dialog = dialogOf('Budget — Food')
    fireEvent.change(within(dialog).getByLabelText('Food budget amount'), { target: { value: '425.00' } })
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true })
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    try {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Save Food budget' }))
      // The frame after the reload has run: it is the one that flashes the row.
      await waitFor(() => expect(foodRow().hasAttribute('data-flash')).toBe(true))
      expect(dialogOf('Budget — Food')).toBe(dialog)
      expect(scrollIntoView).not.toHaveBeenCalled()
      expect(scrollTo).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
      scrollTo.mockRestore()
    }
  })

  it('stays open, the caret with it, when a first budget moves its row into the meters; Escape finds the row where it went (spec §10.3 I9)', async () => {
    // Rent has no budget in `matrix`; the page's reload brings it back budgeted, in the meter list.
    const rentBudgeted: SpendingMatrix = {
      ...matrix,
      series: matrix.series.map((s) => (s.category_id === 2 ? { ...s, budgets: ['2100.00', '2100.00'] } : s)),
    }
    function Host() {
      const [book, setBook] = useState(matrix)
      return <AsInTheApp><BudgetPanel matrix={book} monthIndex={0} onBudgetsChanged={() => setBook(rentBudgeted)} /></AsInTheApp>
    }
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Set Rent budget' }))
    const dialog = dialogOf('Budget — Rent')
    fireEvent.change(within(dialog).getByLabelText('Rent budget amount'), { target: { value: '2100' } })
    const save = within(dialog).getByRole('button', { name: 'Save Rent budget' })
    save.focus()
    fireEvent.click(save)
    const moved = await screen.findByRole('button', { name: 'Edit Rent budget' })
    expect(screen.queryByRole('button', { name: 'Set Rent budget' })).toBeNull()
    // One dialog for the panel, not one per row: the move never closed it. And the editor keyed by its
    // category is the same editor: the very Save button that was pressed still holds the caret.
    expect(dialogOf('Budget — Rent')).toBe(dialog)
    expect(document.activeElement).toBe(save)
    fireEvent.keyDown(within(dialog).getByLabelText('Rent budget effective from'), { key: 'Escape' })
    noDialog()
    expect(document.activeElement).toBe(moved)
  })

  it('reveals the month box when the effective-from month is missing, inside the dialog', () => {
    renderPanel(0)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
    const dialog = dialogOf('Budget — Food')
    const month = within(dialog).getByLabelText('Food budget effective from') as HTMLInputElement
    fireEvent.change(within(dialog).getByLabelText('Food budget amount'), { target: { value: '425' } })
    fireEvent.change(month, { target: { value: '' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Food budget' }))
    expect(within(dialog).getByText('Pick an effective-from month')).toBeTruthy()
    expect(document.activeElement).toBe(month)
    expect(putCategoryBudget).not.toHaveBeenCalled()
  })

  it('deletes a history row inside the dialog and hands the caret to the amount box', async () => {
    renderPanel(0)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Food budget' }))
    const dialog = dialogOf('Budget — Food')
    fireEvent.change(within(dialog).getByLabelText('Food budget amount'), { target: { value: '425.00' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Food budget' }))
    const remove = await within(dialog).findByRole('button', { name: 'Delete the Mar 2026 budget row for Food' })
    remove.focus()
    fireEvent.click(remove)
    await waitFor(() => expect(within(dialog).queryByText('Mar 2026 — $425.00')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText('Food budget amount')))
    expect(dialogOf('Budget — Food')).toBe(dialog)
  })
})

it('ranks real dollar gaps and carries the exact month into category history', () => {
  const onHistory = vi.fn()
  const data = { ...matrix, series: matrix.series.map(s => s.category_id === 2 ? { ...s, budgets: [null, '1800'] } : s) }
  render(<AsInTheApp><BudgetPanel matrix={data} monthIndex={1} onHistory={onHistory} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
  expect(document.querySelector('.budget-inspect')?.textContent).toBe('Rent')
  expect(document.querySelector('.budget-gap')?.textContent).toBe('$200.00 over')
  fireEvent.click(screen.getByRole('button', { name: 'Open history →' }))
  expect(onHistory).toHaveBeenCalledWith(2, matrix.months[1])
  fireEvent.click(screen.getByRole('button', {name: 'Food'}))
  fireEvent.click(screen.getByRole('button', { name: 'Open history →' }))
  expect(onHistory).toHaveBeenLastCalledWith(1, matrix.months[1])
})

it('distinguishes missing entries from an entered zero against a zero limit', () => {
  const data = { ...matrix, series: matrix.series.map(s => s.category_id === 1 ? { ...s, budgets: ['0','0'], values: ['0',null] } : s) }
  render(<AsInTheApp><BudgetPanel matrix={data} monthIndex={1} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
  expect(screen.getByRole('meter').getAttribute('aria-valuetext')).toBe('No entry')
  const detail = screen.getByLabelText('Category detail')
  expect(within(detail).getByText('Missing')).toBeTruthy()
  expect(within(detail).getByText('$0.00')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Near limit/ }))
  expect(screen.queryByRole('meter')).toBeNull()
})

it('puts the detail inside the chosen row on small screens and lets it collapse', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width: 1100px') }))
  try {
    const data = { ...matrix, series: matrix.series.map(s => s.category_id === 2 ? { ...s, budgets: [null, '1800'] } : s) }
    render(<AsInTheApp><BudgetPanel matrix={data} monthIndex={1} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
    expect(screen.queryByLabelText('Category detail')).toBeNull()
    const food = screen.getByRole('button', { name: 'Food' })
    const rent = screen.getByRole('button', { name: 'Rent' })
    fireEvent.click(food)
    expect(food.closest('.budget-entry')?.contains(screen.getByLabelText('Category detail'))).toBe(true)
    fireEvent.click(rent)
    expect(rent.closest('.budget-entry')?.contains(screen.getByLabelText('Category detail'))).toBe(true)
    expect(food.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(rent)
    expect(screen.queryByLabelText('Category detail')).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('limits the list to five measured entries, keeping every category and dropping the cap on a short filter', () => {
  const categories = Array.from({ length: 7 }, (_, i) => ({
    ...matrix.categories[0], id: i + 1, name: 'Category ' + (i + 1), sort_order: i, slug: 'item-' + i,
  }))
  const data = {
    ...matrix, categories,
    series: categories.map(({ id }) => ({
      category_id: id, values: ['0', id <= 5 ? '95' : '30'], budgets: ['100', '100'],
    })),
  }
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 300, this.classList.contains('budget-entry') ? 60 : 0)
  })
  try {
    render(<AsInTheApp><BudgetPanel matrix={data} monthIndex={1} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
    const list = screen.getByRole('region', { name: 'Budgeted categories' })
    expect(list.tabIndex).toBe(0)
    expect(list.style.getPropertyValue('--budget-list-height')).toBe('300px')
    expect(within(list).getAllByRole('meter')).toHaveLength(7)
    fireEvent.click(within(list).getByRole('button', { name: 'Category 7' }))
    expect(screen.getByLabelText('Category detail').textContent).toContain('Category 7')
    fireEvent.click(screen.getByRole('button', { name: /Near limit/ }))
    expect(screen.getAllByRole('meter')).toHaveLength(5)
    expect(screen.queryByRole('region', { name: 'Budgeted categories' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All categories' }))
    expect(screen.getByLabelText('Category detail').textContent).toContain('Category 7')
  } finally {
    rect.mockRestore()
  }
})

// 2026-12-16 secondary tabs §6.2: the selection carries. jsdom has no layout, so the rows' offsets are
// given; the glide itself is budgets.css's (budgetsCss.test.ts).
describe('the selection carries (secondary tabs §6.2)', () => {
  const both = { ...matrix, series: matrix.series.map(s => s.category_id === 2 ? { ...s, budgets: [null, '1800.00'] } : s) }
  // Rent is over by most, so it lists first: Rent at 0, 48px tall; Food under it, 56px tall.
  function layOut() {
    const place = (el: HTMLElement) => el.classList.contains('budget-entry')
      ? (el.dataset.budgetCategory === '2' ? { top: 0, height: 48 } : { top: 48, height: 56 })
      : { top: 0, height: 0 }
    const top = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) { return place(this).top })
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return place(this).height })
    return () => { top.mockRestore(); height.mockRestore() }
  }

  it('stands a marker on the selected row, placed at once, and glides it to the next one', () => {
    const restore = layOut()
    try {
      render(<AsInTheApp><BudgetPanel matrix={both} monthIndex={1} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
      const list = document.querySelector('.budget-rows') as HTMLElement
      const marker = list.querySelector('.budget-marker') as HTMLElement
      expect(list.classList.contains('has-marker')).toBe(true)
      expect(marker.getAttribute('aria-hidden')).toBe('true')
      expect(marker.style.transform).toBe('translateY(0px)')
      expect(marker.style.height).toBe('48px')
      // The first placement is where the marker lives, not a move: no glide.
      expect(marker.hasAttribute('data-placed')).toBe(false)
      fireEvent.click(screen.getByRole('button', { name: 'Food' }))
      expect(marker.style.transform).toBe('translateY(48px)')
      expect(marker.style.height).toBe('56px')
      expect(marker.hasAttribute('data-placed')).toBe(true)
      // The list of rows without a budget selects nothing, and has no marker.
      expect(document.querySelectorAll('.budget-marker')).toHaveLength(1)
      // After the rows, so meters.css's :nth-child count for the arrival stagger starts at the first row.
      expect(list.firstElementChild?.classList.contains('budget-entry')).toBe(true)
    } finally {
      restore()
    }
  })

  it('re-measures when the listed rows change under the selection', () => {
    let restore = layOut()
    try {
      const { rerender } = render(<AsInTheApp><BudgetPanel matrix={both} monthIndex={1} selectedCategory={1} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
      const marker = document.querySelector('.budget-marker') as HTMLElement
      expect(marker.style.transform).toBe('translateY(48px)')
      // Rent's budget ends: Food is listed alone, and now first.
      restore()
      const top = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(0)
      restore = () => top.mockRestore()
      rerender(<AsInTheApp><BudgetPanel matrix={matrix} monthIndex={1} selectedCategory={1} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
      expect(marker.isConnected).toBe(true)
      expect(marker.style.transform).toBe('translateY(0px)')
    } finally {
      restore()
    }
  })

  it('places a marker afresh, without a glide, when the layout comes back side by side', () => {
    let narrow = false
    const listeners = new Set<() => void>()
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() { return narrow && query.includes('max-width: 1100px') },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }))
    const flip = (next: boolean) => act(() => {
      narrow = next
      listeners.forEach(listener => listener())
    })
    const restore = layOut()
    try {
      render(<AsInTheApp><BudgetPanel matrix={both} monthIndex={1} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
      fireEvent.click(screen.getByRole('button', { name: 'Food' }))
      expect(document.querySelector('.budget-marker')?.hasAttribute('data-placed')).toBe(true)
      flip(true)
      expect(document.querySelector('.budget-marker')).toBeNull()
      flip(false)
      const marker = document.querySelector('.budget-marker') as HTMLElement
      // A new marker lives where it lands; it does not glide in from the list's top.
      expect(marker.hasAttribute('data-placed')).toBe(false)
      expect(marker.style.transform).toBe('translateY(48px)')
    } finally {
      restore()
      vi.unstubAllGlobals()
    }
  })

  it('draws no marker in the narrow layout, where the detail opens inside its row', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width: 1100px') }))
    try {
      render(<AsInTheApp><BudgetPanel matrix={both} monthIndex={1} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
      fireEvent.click(screen.getByRole('button', { name: 'Food' }))
      expect(document.querySelector('.budget-marker')).toBeNull()
      expect(document.querySelector('.budget-rows.has-marker')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps the inspector’s month bars and headline as the same elements, so they can travel', () => {
    render(<AsInTheApp><BudgetPanel matrix={both} monthIndex={1} onBudgetsChanged={onBudgetsChanged} /></AsInTheApp>)
    const detail = screen.getByLabelText('Category detail')
    const bars = Array.from(detail.querySelectorAll<HTMLElement>('.category-track i'))
    const headline = detail.querySelector('strong') as HTMLElement
    expect(bars.map(bar => bar.style.width)).toEqual(['100%', '100%']) // Rent: 2,000 both months
    expect(headline.textContent).toBe('$2,000.00')
    fireEvent.click(screen.getByRole('button', { name: 'Food' }))
    const after = Array.from(detail.querySelectorAll<HTMLElement>('.category-track i'))
    expect(after).toHaveLength(2)
    after.forEach((bar, i) => expect(bar).toBe(bars[i]))
    expect(after.map(bar => bar.style.width)).toEqual(['66.66666666666666%', '100%']) // Food: 300, 450
    expect(screen.getByLabelText('Category detail')).toBe(detail)
    expect(detail.querySelector('strong')).toBe(headline)
    // The figure rolls: its picture is drawn, its one string read.
    expect(headline.querySelector('.figure-ink')).not.toBeNull()
    expect(headline.textContent).toBe('$450.00')
    expect(within(detail).getByText('$50.00 over budget')).toBeTruthy()
  })
})
