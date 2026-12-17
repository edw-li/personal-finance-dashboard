import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type {
  CreditCardOut,
  RewardCategoryOut,
  RewardRateOut,
  SpendingMatrix,
} from '../types/api'
import { ApiError, invalidateForMutation } from '../api/client'
import type { OwnerScope } from '../api/netWorth'
import { clearSnapshots, getSnapshot, setSnapshot } from '../api/snapshotCache'
import CreditCardsPage from './CreditCardsPage'
import { INK, PALETTE } from '../charts/theme'
import { expectInDocumentOrder } from '../testing/domOrder'
import { installRealisticFocus } from '../testing/realisticFocus'
import { setServerToday } from '../utils/productToday'

vi.mock('../api/creditCards', () => ({
  fetchCreditCards: vi.fn(),
  fetchRewardCategories: vi.fn(),
  fetchRewardRates: vi.fn(),
  putRewardRates: vi.fn(),
  createCreditCard: vi.fn(),
  updateCreditCard: vi.fn(),
  updateCreditCardLogged: vi.fn(),
  deleteCreditCard: vi.fn(),
  createCardCredit: vi.fn(),
  updateCardCredit: vi.fn(),
  deleteCardCredit: vi.fn(),
  createLimitEvent: vi.fn(),
  deleteLimitEvent: vi.fn(),
  createRewardCategory: vi.fn(),
  updateRewardCategory: vi.fn(),
  updateRewardCategoryLogged: vi.fn(),
  deleteRewardCategory: vi.fn(),
  // The two reorder PUTs (lane R1). Every reorder test answers them or leaves them pending.
  reorderCreditCards: vi.fn(),
  reorderRewardCategories: vi.fn(),
}))
vi.mock('../api/lifecycle', () => ({ undoBatch: vi.fn() }))
vi.mock('../api/spending', () => ({ fetchCategories: vi.fn(), fetchMatrix: vi.fn() }))
vi.mock('../api/netWorth', () => ({
  fetchAccounts: vi.fn(),
  fetchSummary: vi.fn(),
  fetchMonthBalances: vi.fn(),
}))
vi.mock('../api/household', () => ({ fetchHousehold: vi.fn() }))
// ECharts never renders in jsdom (house law): the stub exposes the slices these tests
// pin — series names and colours for the two chart cards — via data-* attributes.
vi.mock('../components/EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: ({
      option,
      ariaLabel,
      animateEntrance = true,
    }: {
      option: { series?: { name?: string; color?: string }[] }
      ariaLabel?: string
      animateEntrance?: boolean
    }) =>
      createElement('div', {
        'data-testid': 'echart',
        'aria-label': ariaLabel,
        'data-series-names': (option.series ?? []).map((s) => s.name ?? '').join('|'),
        // The credit-line chart keys each colour to its card (2026-09-23 drag-to-reorder §7).
        'data-series-colors': (option.series ?? []).map((s) => s.color ?? '').join('|'),
        // A cached paint must render still (2026-08-27 spec §1).
        'data-animate': String(animateEntrance),
      }),
  }
})

import {
  createCardCredit,
  createCreditCard,
  createRewardCategory,
  deleteCardCredit,
  deleteLimitEvent,
  deleteCreditCard,
  deleteRewardCategory,
  fetchCreditCards,
  fetchRewardCategories,
  fetchRewardRates,
  putRewardRates,
  reorderCreditCards,
  reorderRewardCategories,
  updateCardCredit,
  updateCreditCard,
  updateCreditCardLogged,
  updateRewardCategory,
  updateRewardCategoryLogged,
} from '../api/creditCards'
import { fetchHousehold } from '../api/household'
import { undoBatch } from '../api/lifecycle'
import { fetchAccounts, fetchMonthBalances, fetchSummary } from '../api/netWorth'
import { fetchCategories, fetchMatrix } from '../api/spending'
import ToastProvider from '../components/ToastProvider'
import DetailPanelProvider from '../components/details/DetailPanelProvider'
import { ConfirmProvider } from '../components/feedback/confirm'
import CardsPanel from '../components/creditcards/CardsPanel'
import type { CardsPanelHandle } from '../components/creditcards/CardsPanel'
import CategoriesPanel from '../components/creditcards/CategoriesPanel'

// --- fixtures: the valuation-flip scenario straight from the spec -----------------------
// VX: 2x miles @1.7¢ on Groceries (3.4%) — beats Savor's 3x cash (3.0%).
// Dining: Savor 3x vs RH 3x — a true tie; VX's 1x portal cell loses.

function vx(over: Partial<CreditCardOut> = {}): CreditCardOut {
  return {
    id: 1, name: 'Venture X', slug: 'venture-x', annual_fee: '395.00',
    rewards_currency: 'miles', point_value_cents: '1.7000', primary_holder: 'Ed',
    authorized_users: 'P2', opened_on: '2023-05-12', is_active: true, account_id: null,
    person_id: 1, notes: null, sort_order: 0,
    credits: [
      { id: 11, label: '$300 travel credit', annual_value: '300.00', counts: true,
        reset_cadence: 'calendar' },
    ],
    current_limit: '30000.00',
    limit_events: [
      { id: 21, effective_date: '2023-05-12', limit_amount: '20000.00', note: 'opened' },
      { id: 22, effective_date: '2026-01-15', limit_amount: '30000.00', note: null },
    ],
    ...over,
  }
}

const SAVOR: CreditCardOut = {
  id: 2, name: 'SavorOne', slug: 'savorone', annual_fee: '0.00', rewards_currency: 'cash',
  point_value_cents: '1.0000', primary_holder: 'Ed', authorized_users: null, opened_on: null,
  is_active: true, account_id: null, person_id: 1, notes: null, sort_order: 1, credits: [],
  current_limit: '10000.00',
  limit_events: [{ id: 23, effective_date: '2024-02-01', limit_amount: '10000.00', note: null }],
}

const RH: CreditCardOut = {
  id: 3, name: 'RH Gold', slug: 'rh-gold', annual_fee: '0.00', rewards_currency: 'cash',
  point_value_cents: '1.0000', primary_holder: 'Ed', authorized_users: null, opened_on: null,
  is_active: true, account_id: null, person_id: 2, notes: null, sort_order: 2, credits: [],
  current_limit: null, limit_events: [],
}

const CATEGORIES: RewardCategoryOut[] = [
  { id: 10, name: 'Groceries', slug: 'groceries', sort_order: 0, is_active: true,
    annual_spend: '7800.00', spending_category_id: null, pinned_card_id: null },
  { id: 11, name: 'Dining', slug: 'dining', sort_order: 1, is_active: true,
    annual_spend: '6000.00', spending_category_id: null, pinned_card_id: null },
  { id: 12, name: 'Rent', slug: 'rent', sort_order: 2, is_active: true,
    annual_spend: null, spending_category_id: null, pinned_card_id: null },
]

const RATES: RewardRateOut[] = [
  { id: 31, card_id: 1, category_id: 10, multiplier: '2.00', note: null, monthly_cap: null },
  { id: 32, card_id: 2, category_id: 10, multiplier: '3.00', note: null, monthly_cap: null },
  { id: 33, card_id: 2, category_id: 11, multiplier: '3.00', note: null, monthly_cap: null },
  { id: 34, card_id: 3, category_id: 11, multiplier: '3.00', note: null, monthly_cap: null },
  { id: 35, card_id: 1, category_id: 11, multiplier: '1.00', note: 'portal', monthly_cap: null },
]

const EMPTY_MATRIX = {
  months: [], categories: [], series: [], totals: [], net_pay: [], savings_rate: [],
  four_pct_rule: [], total_budget: [],
} as unknown as SpendingMatrix

const PEOPLE = [
  { id: 1, name: 'Ed', is_primary: true },
  { id: 2, name: 'Sam', is_primary: false },
]

function seedHappyPath() {
  vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR, RH])
  vi.mocked(fetchRewardCategories).mockResolvedValue(CATEGORIES)
  vi.mocked(fetchRewardRates).mockResolvedValue(RATES)
  vi.mocked(fetchCategories).mockResolvedValue([])
  vi.mocked(fetchMatrix).mockResolvedValue(EMPTY_MATRIX)
  vi.mocked(fetchAccounts).mockResolvedValue([])
  vi.mocked(fetchHousehold).mockResolvedValue({ people: PEOPLE, marriage_date: null })
  vi.mocked(fetchSummary).mockResolvedValue({
    month: null, net_worth: null, mom_delta: null, mom_pct: null, groups: [], owner_totals: [],
  })
  vi.mocked(fetchMonthBalances).mockResolvedValue({
    month: '2026-08-01', exists: false, recorded_on: null, notes: null, balances: [],
  })
}

function LocationProbe() {
  const location = useLocation()
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>
}

/** The page as the app mounts it: under the detail panel provider, which holds the dialog layer the
 *  Manage forms open in (2026-12-09 dialog surfaces spec §3.1). */
function renderPage(entry = '/credit-cards') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <DetailPanelProvider>
        <CreditCardsPage />
        <LocationProbe />
      </DetailPanelProvider>
    </MemoryRouter>,
  )
}

/** The drill-in's verdict: a labelled region (the tile, the reason and the closing line). */
const verdictRegion = () => screen.getByRole('region', { name: 'Verdict' })
/** Its "what closing would change" sentence. */
const closingLine = () => within(verdictRegion()).getByText(/^Closing it/)

/** The Categories & weights row for one category name (not the matrix's own table). */
function categoriesRow(name: string): HTMLElement {
  const row = Array.from(document.querySelectorAll('.categories-table tbody tr')).find((tr) =>
    Array.from(tr.querySelectorAll('td')).some((td) => td.textContent === name),
  )
  if (!row) throw new Error(`no categories row for ${name}`)
  return row as HTMLElement
}

/** The matrix row <tr> whose first cell starts with the category name. */
function matrixRow(name: string): HTMLElement {
  const cell = screen
    .getAllByRole('cell')
    .find((td) => td.textContent?.startsWith(name) && td.closest('.rewards-matrix'))
  if (!cell) throw new Error(`no matrix row for ${name}`)
  return cell.closest('tr') as HTMLElement
}

// ── Drag-to-reorder helpers (2026-09-23 drag-to-reorder spec §7) ─────────────────────────────

// Lane R1's stale-list sentences (spec §8.3).
const STALE_CATEGORIES =
  'The reward categories changed since this list was loaded — nothing was moved.'
const STALE_CARDS = 'The cards changed since this list was loaded — nothing was moved.'

/** The page inside a ToastProvider, on Manage — the reorder toasts and their Undo live there. Nested
 *  as App.tsx nests them: the toasts outside the detail panel provider, so a toast stands over a
 *  dialog and stays live while the page under the dialog is inert; the confirm provider between them,
 *  which asks before an unsaved edit is put away (2026-12-09 dialog polish D35). */
function renderManage(entry = '/credit-cards?section=manage') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider>
        <ConfirmProvider>
          <DetailPanelProvider>
            <CreditCardsPage />
          </DetailPanelProvider>
        </ConfirmProvider>
      </ToastProvider>
    </MemoryRouter>,
  )
}

/** A row's grip, by the name it is announced with ("Reorder Venture X"). */
const grip = (name: string) => screen.getByRole('button', { name: `Reorder ${name}` })

/** The keyboard path (spec §2.4): focus the grip, Space lifts, `key` moves one place, Space
 *  drops. */
function keyboardMove(name: string, key: 'ArrowUp' | 'ArrowDown'): void {
  grip(name).focus()
  fireEvent.keyDown(grip(name), { key: ' ' })
  fireEvent.keyDown(grip(name), { key })
  fireEvent.keyDown(grip(name), { key: ' ' })
}

/** Unhandled rejections raised during the test, collected rather than failing the run: vitest
 *  steps aside when another listener exists. A throw in a save's success path must surface as
 *  one of these — a bug, loud on the console — never as a failed-save toast (lane R3 review). */
function collectRejections(): unknown[] {
  const reasons: unknown[] = []
  const listener = (reason: unknown) => {
    reasons.push(reason)
  }
  process.on('unhandledRejection', listener)
  onTestFinished(() => {
    process.off('unhandledRejection', listener)
  })
  return reasons
}

/** CategoriesPanel on its own, so a test can hand it a new onChanged between renders — the
 *  page's own `load` never changes, so only a direct render shows which one a late answer calls.
 *  Returns the rerender. */
function renderCategoriesPanel(onChanged: () => void): (next: () => void) => void {
  const panel = (callback: () => void) => (
    <ToastProvider>
      <CategoriesPanel
        categories={CATEGORIES}
        cards={[vx(), SAVOR, RH]}
        spendingCategories={[]}
        suggested={new Map()}
        enteredMonths={new Map()}
        onChanged={callback}
      />
    </ToastProvider>
  )
  const view = render(panel(onChanged))
  return (next) => view.rerender(panel(next))
}

/** CardsPanel on its own, for the same reason as renderCategoriesPanel. One `cards` array for
 *  every render, as the page hands down until its next fetch. Returns the rerender. */
function renderCardsPanel(onChanged: () => void): (next: () => void) => void {
  const cards = [vx(), SAVOR, RH]
  const panel = (callback: () => void) => (
    <ToastProvider>
      <CardsPanel cards={cards} accounts={[]} people={PEOPLE} onChanged={callback} />
    </ToastProvider>
  )
  const view = render(panel(onChanged))
  return (next) => view.rerender(panel(next))
}

/** CardsPanel on its own under the dialog provider, as the page mounts it, for a test that changes
 *  what the page hands down while a dialog is open: the owner scope a Back/Forward step writes (the
 *  scope chips themselves sit under the dialog's scrim). Returns the rerender for a new scope. */
function renderRosterInDialogs(owner: OwnerScope = null): (next: OwnerScope) => void {
  const cards = [vx(), SAVOR, RH]
  const panel = (scope: OwnerScope) => (
    <ToastProvider>
      <DetailPanelProvider>
        <CardsPanel cards={cards} accounts={[]} people={PEOPLE} owner={scope} onChanged={() => {}} />
      </DetailPanelProvider>
    </ToastProvider>
  )
  const view = render(panel(owner))
  return (next) => view.rerender(panel(next))
}

/** CategoriesPanel on its own under the dialog provider, as the page mounts it, for a test that changes
 *  the rows the page hands down while a dialog is open: a reload a toast's Undo makes (the rows' own
 *  buttons sit under the dialog's scrim). Returns the rerender for new rows. */
function renderCategoriesInDialogs(categories: RewardCategoryOut[] = CATEGORIES): (next: RewardCategoryOut[]) => void {
  const cards = [vx(), SAVOR, RH]
  const panel = (rows: RewardCategoryOut[]) => (
    <ToastProvider>
      <DetailPanelProvider>
        <CategoriesPanel
          categories={rows}
          cards={cards}
          spendingCategories={[]}
          suggested={new Map()}
          enteredMonths={new Map()}
          onChanged={() => {}}
        />
      </DetailPanelProvider>
    </ToastProvider>
  )
  const view = render(panel(categories))
  return (next) => view.rerender(panel(next))
}

/** A table's row ids, top to bottom, as rendered. */
const rowIds = (table: '.roster-table' | '.categories-table') =>
  [...document.querySelectorAll(`${table} tbody tr`)].map((row) => row.getAttribute('data-reorder-id'))

// ── The Manage forms, in dialogs (2026-12-09 dialog surfaces spec §4 #4–#5, §3.3, §10) ───────────
// No jest-dom: shown is the `hidden` property, and focus is document.activeElement. A closed form
// is still mounted (keepMounted), waiting in the provider's hidden holder, so a label query finds
// its boxes even then.

/** The card roster's add/edit form: in its dialog while open, parked in the dialog holder while closed. */
const rosterForm = () => document.querySelector<HTMLFormElement>('form.roster-form')!
/** Categories & weights' add/edit form, likewise. */
const categoriesForm = () => document.querySelector<HTMLFormElement>('form.categories-form')!
/** A "+ New …" slot by its whole name ("+ New card", "+ New card · draft kept"). */
const slot = (name: string) => screen.getByRole('button', { name, hidden: true })
/** Press a view's "+ New …" slot and answer the form its dialog shows. */
function openDialog(thing: 'card' | 'category'): HTMLFormElement {
  fireEvent.click(screen.getByRole('button', { name: `+ New ${thing}` }))
  return thing === 'card' ? rosterForm() : categoriesForm()
}
/** The open dialog, by its title. */
const dialogOf = (title: string) => screen.getByRole('dialog', { name: title })
/** No dialog is open. */
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull()
/** The form waits closed in the provider's holder: mounted, and never in the page. */
const parked = (form: HTMLFormElement) => form.closest('.dialog-holder') !== null
/** An open dialog's ×, named "Close" (<Dialog>'s own name for it). */
const dialogX = (title: string) => within(dialogOf(title)).getByRole('button', { name: 'Close' })
/** Escape where the caret is: the provider's Escape, the only one a dialog has (spec §3.3). */
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
/** A press outside the dialog: both halves land on the backdrop (review decision M13). */
function pressBackdrop(): void {
  const backdrop = document.querySelector<HTMLElement>('.dialog-layer > .dialog-backdrop')!
  fireEvent.pointerDown(backdrop)
  fireEvent.click(backdrop)
}
/** Browser focus rules for a describe's tests (review decision I7): a parked field, or the page under
 *  a dialog, refuses the caret, so a focus landing passes only where a browser's would. */
function withRealisticFocus(): void {
  let restore: () => void = () => {}
  beforeEach(() => {
    restore = installRealisticFocus()
  })
  afterEach(() => restore())
}
/** A label's own words: its first text node, without the option text a select inside it adds. */
const labelWords = (label: Element) => label.firstChild?.textContent?.trim()
/** A foot's children in DOM order, each by the words it is known by: a button by its accessible
 *  name, the status text by its own words. */
const footOrder = (foot: Element) =>
  [...foot.children].map((child) => child.getAttribute('aria-label') ?? child.textContent)

/** A tiny server for the reward categories: the GET answers the stored order; the reorder PUT
 *  stores the order it is sent — renumbered 0…n−1, as lane R1's route does — and answers with it.
 *  Every GET answers fresh rows, as a parsed response does: the page's state (and a panel's
 *  saved order, which retires on new props) must never ride on a reused array. */
function serveCategories(initial: RewardCategoryOut[] = CATEGORIES): void {
  let stored = initial
  vi.mocked(fetchRewardCategories).mockImplementation(async () =>
    stored.map((category) => ({ ...category })),
  )
  vi.mocked(reorderRewardCategories).mockImplementation(async (ids) => {
    const byId = new Map(stored.map((category) => [category.id, category]))
    stored = ids.flatMap((id, index) => {
      const category = byId.get(id)
      return category === undefined ? [] : [{ ...category, sort_order: index }]
    })
    return stored
  })
}

/** A tiny server for the card list: the GET answers the stored order (fresh rows every time,
 *  as serveCategories'); the reorder PUT stores the order it is sent — renumbered 0…n−1, as lane
 *  R1's route does — and answers with it. */
function serveCards(initial: CreditCardOut[] = [vx(), SAVOR, RH]): void {
  let stored = initial
  vi.mocked(fetchCreditCards).mockImplementation(async () => stored.map((card) => ({ ...card })))
  vi.mocked(reorderCreditCards).mockImplementation(async (ids) => {
    const byId = new Map(stored.map((card) => [card.id, card]))
    stored = ids.flatMap((id, index) => {
      const card = byId.get(id)
      return card === undefined ? [] : [{ ...card, sort_order: index }]
    })
    return stored
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  clearSnapshots()
  // The shared scope remembers a deliberate owner pick in localStorage, and jsdom keeps it
  // alive across tests in this file — without this, one test's chip click would filter the
  // next test's page before it has rendered a single chip.
  localStorage.clear()
  seedHappyPath()
  vi.mocked(updateCreditCardLogged).mockImplementation(async (id, body) => ({ data: await updateCreditCard(id, body), batchId: 'archive-batch' }))
  vi.mocked(updateRewardCategoryLogged).mockImplementation(async (id, body) => ({ data: await updateRewardCategory(id, body), batchId: 'hide-batch' }))
  vi.mocked(undoBatch).mockResolvedValue({ batch_id: 'undone', label: 'Restored' } as Awaited<ReturnType<typeof undoBatch>>)
  // jsdom has no layout: a keyboard lift measures every row at y=0, so lane R0's hook asks the
  // page to scroll the landing slot clear of the top edge — and jsdom implements no scrollBy.
  window.scrollBy = vi.fn()
})

// clearAllMocks keeps a mock's …Once queue: a test that stops before its held save or delete is called
// (an early assertion failing) would hand its queued answers — a never-resolving promise among them —
// to the next test that writes, so one defect would fail twice, the second time misleadingly. The six
// write calls are reset after every test, as CompPage's and PaycheckPage's are; none has a default to
// put back.
afterEach(() => {
  for (const write of [createCreditCard, updateCreditCard, deleteCreditCard, createRewardCategory, updateRewardCategory, deleteRewardCategory]) {
    vi.mocked(write).mockReset()
  }
})

/** The six-fetch payload the page stores under its snapshot key. */
function snapshotFixture(cards: CreditCardOut[] = [vx(), SAVOR, RH]) {
  return {
    cards,
    categories: CATEGORIES,
    rates: RATES,
    spendingCategories: [],
    matrix: EMPTY_MATRIX,
    accounts: [],
  }
}
afterEach(cleanup)

describe('CreditCardsPage', () => {
  it('defaults to the multiplier view with green driven by effective return', async () => {
    renderPage()
    await screen.findByText('Rewards matrix — best card per category')
    const groceries = matrixRow('Groceries')
    const cells = Array.from(groceries.querySelectorAll('td[data-best]'))
    // Multiplier view shows "2x"/"3x"; green sits on VX's 2x (3.4%), NOT Savor's 3x.
    expect(cells).toHaveLength(1)
    expect(cells[0].textContent).toContain('2x')
    expect(groceries.textContent).toContain('3x')
    // No jest-dom in this repo — assert attributes directly.
    expect(screen.getByRole('button', { name: 'Multiplier' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
  })

  it('the toggle switches every cell to effective % and back', async () => {
    renderPage()
    await screen.findByText('Rewards matrix — best card per category')
    fireEvent.click(screen.getByRole('button', { name: 'Effective %' }))
    const groceries = matrixRow('Groceries')
    // formatPct defaults to ONE decimal: '3.4%', never '3.40%'.
    expect(groceries.textContent).toContain('3.4%')
    expect(groceries.textContent).toContain('3.0%')
    fireEvent.click(screen.getByRole('button', { name: 'Multiplier' }))
    expect(matrixRow('Groceries').textContent).not.toContain('3.4%')
  })

  it('ties mark every co-best cell and badge them', async () => {
    renderPage()
    await screen.findByText('Rewards matrix — best card per category')
    const dining = matrixRow('Dining')
    expect(dining.querySelectorAll('td[data-best]')).toHaveLength(2)
    expect(dining.querySelectorAll('td[data-tie]')).toHaveLength(2)
    expect(dining.textContent).toContain('tie')
  })

  it('opens reward conditions in a dismissible bubble', async () => {
    renderPage()
    await screen.findByText('Rewards matrix — best card per category')
    const trigger = screen.getAllByRole('button', { name: /Reward condition for/ })[0]
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog').textContent).toContain('portal')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('the footer allocates estimated $/yr and dashes unweighted categories out', async () => {
    renderPage()
    await screen.findByText('Est. $/yr won')
    // Groceries 7800×3.4% = 265.20 to VX; Dining 6000×3% = 180 to the tie winner
    // (equal $0 fees → wins 0=0 → name: 'RH Gold' < 'SavorOne'). Rent is unweighted.
    const footer = screen.getByText('Est. $/yr won').closest('tr') as HTMLElement
    expect(footer.textContent).toContain('$265.20')
    expect(footer.textContent).toContain('$180.00')
    const rent = matrixRow('Rent')
    expect(rent.textContent).toContain('no weight')
  })

  it('KPIs: total line, optimal, net after fees, count', async () => {
    renderPage()
    await screen.findByText('Total credit line')
    expect(screen.getByText('$40,000.00')).toBeTruthy() // 30k + 10k, RH has none
    expect(screen.getByText('$445.20/yr')).toBeTruthy() // 265.20 + 180
    expect(screen.getByText('$350.20/yr')).toBeTruthy() // 445.20 + 300 − 395
    expect(screen.getByText('Active cards')).toBeTruthy()
  })

  it('estimates are labeled as estimates', async () => {
    renderPage()
    await screen.findByText('Optimal rewards (est.)')
    expect(screen.getByText('Net after fees (est.)')).toBeTruthy()
    expect(screen.getByText('Is each card worth keeping? (est.)')).toBeTruthy()
  })

  // 2026-09-23 spec §B6: "droppable" named every card with a net of $0 or less — no-fee cards
  // that only TIE another card's rate included. Three verdicts replace it.
  it('sorts the lineup into three verdicts, naming ties and the unweighted rows left out', async () => {
    renderPage()
    const summary = await screen.findByRole('list', { name: 'Card verdicts' })
    const group = (label: string) =>
      within(summary)
        .getAllByRole('listitem')
        .find((item) => item.textContent?.startsWith(label)) as HTMLElement
    // VX: $31.20 marginal + $300 credits − $395 fee = −$63.80 → its fee outweighs what it adds.
    expect(group('Costs you money').textContent).toContain('Venture X (−$63.80/yr)')
    // SavorOne and RH Gold each only tie the other on Dining: $0 marginal, no fee.
    const free = group('Free to keep — no extra rewards').textContent
    expect(free).toContain('SavorOne (ties RH Gold on Dining)')
    expect(free).toContain('RH Gold (ties SavorOne on Dining)')
    expect(within(summary).queryByText(/^Earns its keep/)).toBeNull()
    expect(summary.parentElement?.textContent).toContain('Excludes 1 unweighted category')
    expect(screen.queryByText(/Droppable|droppable/)).toBeNull()
  })

  // Review of spec §B6: ties are the reason for a FEE card's $0 marginal too.
  it('names the tie for fee cards as well — two fee cards that tie each other each name the other', async () => {
    const feeCard = (id: number, name: string, slug: string): CreditCardOut => ({
      ...SAVOR, id, name, slug, annual_fee: '95.00',
    })
    vi.mocked(fetchCreditCards).mockResolvedValue([feeCard(8, 'Card A', 'card-a'), feeCard(9, 'Card B', 'card-b')])
    vi.mocked(fetchRewardCategories).mockResolvedValue([CATEGORIES[0]])
    vi.mocked(fetchRewardRates).mockResolvedValue([
      { id: 41, card_id: 8, category_id: 10, multiplier: '3.00', note: null, monthly_cap: null },
      { id: 42, card_id: 9, category_id: 10, multiplier: '3.00', note: null, monthly_cap: null },
    ])
    renderPage()
    const summary = await screen.findByRole('list', { name: 'Card verdicts' })
    const costs = within(summary)
      .getAllByRole('listitem')
      .find((item) => item.textContent?.startsWith('Costs you money')) as HTMLElement
    expect(costs.textContent).toContain('Card A (−$95.00/yr; ties Card B on Groceries)')
    expect(costs.textContent).toContain('Card B (−$95.00/yr; ties Card A on Groceries)')
    cleanup()
    renderPage('/credit-cards?card=card-a')
    await screen.findByText('Worth keeping? (est.)')
    expect(verdictRegion().textContent).toContain(
      'its $95.00 fee buys no extra rewards — it ties Card B on Groceries',
    )
  })

  it('with no weighted categories the page explains setup instead of declaring cards droppable', async () => {
    // Production on 2026-09-03: every reward category unmapped and unweighted, so the
    // optimizer valued every card at $0 and called five of six "droppable".
    vi.mocked(fetchRewardCategories).mockResolvedValue(
      CATEGORIES.map((c) => ({ ...c, annual_spend: null, spending_category_id: null })),
    )
    renderPage()
    await screen.findByText('Est. $/yr won')

    expect(screen.queryByRole('list', { name: 'Card verdicts' })).toBeNull()
    expect(screen.queryByText(/Costs you money|Free to keep/)).toBeNull()
    const setup = screen.getByText(/No spend weights yet/)
    expect(setup.textContent).toContain('Categories & weights')
    // The two $ tiles have nothing honest to say: a dash, not "$0.00/yr".
    const optimal = screen.getByText('Optimal rewards (est.)').closest('.stat-tile') as HTMLElement
    expect(optimal.querySelector('.stat-value')?.textContent).toBe('—')
    const net = screen.getByText('Net after fees (est.)').closest('.stat-tile') as HTMLElement
    expect(net.querySelector('.stat-value')?.textContent).toBe('—')
    // The matrix itself still renders — the green set needs no weights.
    expect(matrixRow('Groceries').textContent).toContain('no weight')
  })

  it('clicking a card column opens the drill-in and writes ?card=', async () => {
    renderPage()
    await screen.findByText('Rewards matrix — best card per category')
    fireEvent.click(screen.getByRole('button', { name: 'Open Venture X details' }))
    // `owner=all` is the shared scope's arrival normalization — every view is shareable.
    expect(screen.getByTestId('location').textContent).toBe(
      '/credit-cards?owner=all&card=venture-x',
    )
    await screen.findByText('Worth keeping? (est.)')
    expect(screen.getByText('AF $395.00')).toBeTruthy()
    // Matrix is gone while drilled.
    expect(screen.queryByText('Est. $/yr won')).toBeNull()
  })

  it('?card= deep-link arrives drilled; closing returns and clears the URL', async () => {
    renderPage('/credit-cards?card=venture-x')
    await screen.findByText('Worth keeping? (est.)')
    fireEvent.click(screen.getByRole('button', { name: 'Back to the matrix' }))
    await screen.findByText('Rewards matrix — best card per category')
    // The drill param is gone; the scope param the frame normalized in stays.
    expect(screen.getByTestId('location').textContent).toBe('/credit-cards?owner=all')
  })

  it('a garbled ?card= slug falls back to the matrix view', async () => {
    renderPage('/credit-cards?card=nope')
    await screen.findByText('Rewards matrix — best card per category')
  })

  it('the drill-in spells the marginal breakdown and the verdict it adds up to', async () => {
    renderPage('/credit-cards?card=venture-x')
    await screen.findByText('Worth keeping? (est.)')
    // VX marginal: Groceries falls back to Savor 3% → 265.20−234 = 31.20; Dining
    // unchanged. Net = 31.20 + 300 − 395 = −63.80 → it costs money.
    expect(screen.getByText(/\$31\.20 marginal/)).toBeTruthy()
    const verdict = verdictRegion()
    expect(verdict.textContent).toContain('Costs you money')
    expect(verdict.textContent).toContain(
      'its $395.00 fee is more than the $31.20 of rewards and $300.00 of credits it brings',
    )
    expect(screen.queryByText(/droppable/)).toBeNull()
    // What closing would change: the whole lineup's line, VX's $30,000 out of $40,000. The
    // summary has no snapshot month, so no utilization is claimed.
    const closing = closingLine()
    expect(closing.textContent).toContain('total credit line $40,000.00 → $10,000.00')
    expect(closing.textContent).not.toContain('utilization')
  })

  it('a free card says it costs nothing, names the card it ties, and what closing gives up', async () => {
    renderPage('/credit-cards?card=savorone')
    await screen.findByText('Worth keeping? (est.)')
    const verdict = verdictRegion()
    expect(verdict.textContent).toContain('Free to keep — no extra rewards')
    expect(verdict.textContent).toContain('ties RH Gold on Dining')
    expect(verdict.textContent).toContain('no annual fee')
    expect(closingLine().textContent).toContain(
      'total credit line $40,000.00 → $30,000.00',
    )
    // The tile's second line IS the verdict, in its tone: neutral, not the red of a card to drop.
    const tile = screen.getByText('Net value per year').closest('.stat-tile') as HTMLElement
    const delta = tile.querySelector('.stat-delta') as HTMLElement
    expect(delta.textContent).toBe('Free to keep — no extra rewards')
    expect(delta.className).toContain('stat-delta-neutral')
  })

  it('prices household utilization before and after when every card’s balance is known', async () => {
    vi.mocked(fetchCreditCards).mockResolvedValue([
      vx({ account_id: 7 }),
      { ...SAVOR, account_id: 8 },
      RH,
    ])
    setServerToday('2026-08-20')
    vi.mocked(fetchSummary).mockResolvedValue({
      month: '2026-08-01', net_worth: null, mom_delta: null, mom_pct: null, groups: [], owner_totals: [],
      as_of: '2026-08-01', recorded_on: '2026-08-01', provisional: false, previous: null, days_since_previous: null,
    })
    vi.mocked(fetchMonthBalances).mockResolvedValue({
      month: '2026-08-01', exists: true, recorded_on: '2026-08-01', notes: null,
      balances: [
        { account_id: 7, balance: '-1200.00' },
        { account_id: 8, balance: '-400.00' },
      ],
    })
    renderPage('/credit-cards?card=venture-x')
    await screen.findByText('Worth keeping? (est.)')
    // $1,600 owed over $40,000 = 4.0%; the same $1,600 over the $10,000 left = 16.0% — named by
    // the day the balances describe (2026-09-23 spec §T9).
    await waitFor(() =>
      expect(closingLine().textContent).toContain(
        'household utilization 4.0% → 16.0% with the same balances (as of Aug 1)',
      ),
    )
    // The card's own line reads the same snapshot, the current one.
    expect(document.querySelector<HTMLElement>('[data-utilization] .proportion-track > span')?.style.width).toBe('4%')
    expect(document.querySelector('[data-utilization]')?.textContent).toBe(
      '$1,200.00 of $30,000.00 = 4.0% (as of Aug 1) — balances are stored negative; this reads the current net-worth snapshot.',
    )
  })

  it('names Oct 1 balances typed early on Sep 22 as provisional, in both utilization lines', async () => {
    setServerToday('2026-09-23')
    vi.mocked(fetchCreditCards).mockResolvedValue([
      vx({ account_id: 7 }),
      { ...SAVOR, account_id: 8 },
      RH,
    ])
    vi.mocked(fetchSummary).mockResolvedValue({
      month: '2026-10-01', net_worth: null, mom_delta: null, mom_pct: null, groups: [], owner_totals: [],
      as_of: '2026-09-22', recorded_on: '2026-09-22', provisional: true,
      previous: { month: '2026-09-01', as_of: '2026-09-01', recorded_on: '2026-09-01', provisional: false },
      days_since_previous: 21,
    })
    vi.mocked(fetchMonthBalances).mockResolvedValue({
      month: '2026-10-01', exists: true, recorded_on: '2026-09-22', notes: null,
      balances: [
        { account_id: 7, balance: '-1200.00' },
        { account_id: 8, balance: '-400.00' },
      ],
    })
    renderPage('/credit-cards?card=venture-x')
    await screen.findByText('Worth keeping? (est.)')
    await waitFor(() =>
      expect(closingLine().textContent).toContain('with the same balances (as of Sep 22 · provisional)'),
    )
    expect(document.querySelector('[data-utilization]')?.textContent).toBe(
      '$1,200.00 of $30,000.00 = 4.0% (as of Sep 22 · provisional) — balances are stored negative; this reads the current net-worth snapshot.',
    )
    // The balances asked for are the current snapshot's — the summary's month.
    expect(fetchMonthBalances).toHaveBeenCalledWith('2026-10-01')
  })

  it('saving edited multipliers PUTs only changed cells and re-renders from the echo', async () => {
    vi.mocked(putRewardRates).mockResolvedValue([
      ...RATES.filter((r) => r.id !== 31),
      { id: 31, card_id: 1, category_id: 10, multiplier: '5.00', note: null, monthly_cap: null },
    ])
    renderPage()
    await screen.findByText('Rewards matrix — best card per category')
    fireEvent.click(screen.getByRole('button', { name: 'Edit multipliers' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit Groceries on Venture X' }))
    const box = screen.getByLabelText('Multiplier') as HTMLInputElement
    fireEvent.focus(box)
    fireEvent.change(box, { target: { value: '5' } })
    fireEvent.blur(box)
    fireEvent.click(screen.getByRole('button', { name: 'Save multipliers' }))
    await waitFor(() => expect(putRewardRates).toHaveBeenCalledTimes(1))
    expect(vi.mocked(putRewardRates).mock.calls[0][0]).toEqual([
      { card_id: 1, category_id: 10, multiplier: '5', note: null, monthly_cap: null },
    ])
    await screen.findByText('5x')
  })

  it('roster edit preserves is_active and sort_order on the full-replace PATCH', async () => {
    // The full-replace risk (final review M1): an edit must never silently unarchive
    // a card or reset its ordering — those fields have no form boxes.
    vi.mocked(updateCreditCard).mockResolvedValue(vx())
    vi.mocked(fetchCreditCards).mockResolvedValue([
      vx({ is_active: false, sort_order: 7 }),
      SAVOR,
      RH,
    ])
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Card roster')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Venture X' }))
    // An Edit opens the form in its dialog (2026-12-09 dialog surfaces spec §4 #4).
    expect(dialogOf('Edit card')).toBeTruthy()
    expect(rosterForm().hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Venture X Prime' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save card' }))
    await waitFor(() => expect(updateCreditCard).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateCreditCard).mock.calls[0]).toEqual([
      1,
      expect.objectContaining({ name: 'Venture X Prime', is_active: false, sort_order: 7 }),
    ])
  })

  it('roster add flow POSTs the full card body with defaults filled', async () => {
    vi.mocked(createCreditCard).mockResolvedValue(vx())
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Card roster')
    // The add form opens on demand, in its dialog (2026-12-09 dialog surfaces spec §4 #4).
    expect(openDialog('card').hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'BILT' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
    await waitFor(() => expect(createCreditCard).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createCreditCard).mock.calls[0][0]).toMatchObject({
      name: 'BILT',
      annual_fee: '0',
      rewards_currency: 'cash',
      point_value_cents: '1',
      is_active: true,
    })
    // No position: the server appends a new card after the last one (2026-09-23 reorder spec
    // §3.3, §7) — a 0 here would put it first.
    expect(vi.mocked(createCreditCard).mock.calls[0][0]).not.toHaveProperty('sort_order')
  })

  it('toggling a credit\'s "counts" PATCHes the full credit body', async () => {
    vi.mocked(updateCardCredit).mockResolvedValue({
      id: 11, label: '$300 travel credit', annual_value: '300.00', counts: false,
      reset_cadence: 'calendar',
    })
    renderPage('/credit-cards?card=venture-x')
    await screen.findByText('Worth keeping? (est.)')
    fireEvent.click(
      screen.getByRole('button', { name: '$300 travel credit counts toward the math' }),
    )
    await waitFor(() =>
      expect(updateCardCredit).toHaveBeenCalledWith(11, {
        label: '$300 travel credit',
        annual_value: '300.00',
        counts: false,
        reset_cadence: 'calendar',
      }),
    )
  })

  it('flips a credit\'s reset cadence with a full-body PATCH', async () => {
    vi.mocked(updateCardCredit).mockResolvedValue({
      id: 11, label: '$300 travel credit', annual_value: '300.00', counts: true,
      reset_cadence: 'anniversary',
    })
    renderPage('/credit-cards?card=venture-x')
    fireEvent.click(
      await screen.findByRole('button', {
        name: '$300 travel credit resets on the card anniversary',
      }),
    )
    await waitFor(() =>
      expect(updateCardCredit).toHaveBeenCalledWith(11, {
        label: '$300 travel credit',
        annual_value: '300.00',
        counts: true,
        reset_cadence: 'anniversary',
      }),
    )
  })

  it('adding a credit sends the calendar cadence by default', async () => {
    vi.mocked(createCardCredit).mockResolvedValue({
      id: 12, label: 'Lounge', annual_value: '100.00', counts: true, reset_cadence: 'calendar',
    })
    renderPage('/credit-cards?card=venture-x')
    fireEvent.change(await screen.findByLabelText('Credit label'), {
      target: { value: 'Lounge' },
    })
    fireEvent.change(screen.getByLabelText('Credit annual value'), { target: { value: '100' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add credit' }))
    await waitFor(() =>
      expect(createCardCredit).toHaveBeenCalledWith(1, {
        label: 'Lounge',
        annual_value: '100',
        counts: true,
        reset_cadence: 'calendar',
      }),
    )
  })

  it('keeps the event month and chart mode when returning from credit line details', async () => {
    renderPage('/credit-cards?section=lines')
    const month = await screen.findByLabelText('Inspect credit limits for month')
    fireEvent.click(within(screen.getByRole('group', { name: 'Credit line view' })).getByText('Total'))
    fireEvent.change(month, { target: { value: '2023-05-01' } })
    const event = screen.getByRole('button', { name: 'Venture X' })
    fireEvent.click(event)
    fireEvent.click(screen.getByRole('button', { name: 'Back to Credit lines' }))
    expect((screen.getByLabelText('Inspect credit limits for month') as HTMLSelectElement).value).toBe('2023-05-01')
    expect(within(screen.getByRole('group', { name: 'Credit line view' })).getByText('Total').closest('button')?.getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Venture X' })))
  })

  it('the roster nudges for active cards without an opened date', async () => {
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Card roster')
    // SavorOne and RH Gold both carry opened_on: null in the fixtures; Venture X is dated.
    expect(screen.getByText(/2 active cards have no opened date/)).toBeTruthy()
    expect(
      screen.getByText(/fees, anniversaries and credit resets reach the calendar/),
    ).toBeTruthy()
  })

  it('an auto weight names the ENTERED months behind it (2026-09-09 audit item 6)', async () => {
    // Three columns, February never entered. The weight is the TWO-month annualization
    // ($300 × 12 / 2), and the caption says so — an unentered month is not a $0 month.
    vi.mocked(fetchRewardCategories).mockResolvedValue([
      { ...CATEGORIES[0], annual_spend: null, spending_category_id: 7 },
      { ...CATEGORIES[1], annual_spend: null, spending_category_id: 7 },
    ])
    vi.mocked(fetchCategories).mockResolvedValue([
      { id: 7, name: 'Food', slug: 'food', sort_order: 0, is_active: true, kind: 'spending' },
    ] as never)
    vi.mocked(fetchMatrix).mockResolvedValue({
      months: ['2026-01-01', '2026-02-01', '2026-03-01'],
      categories: [],
      series: [
        { category_id: 7, values: ['100.00', null, '200.00'], budgets: [null, null, null] },
      ],
      totals: [], net_pay: [], savings_rate: [], four_pct_rule: [], total_budget: [],
    } as unknown as SpendingMatrix)
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Categories & weights')
    // Two rows share the one pool of Food dollars, so each carries half of it — and the
    // caption keeps the share and the denominator as separate clauses.
    const shared = categoriesRow('Groceries').textContent
    expect(shared).toContain('$900.00')
    expect(shared).toContain('auto · 1/2 share · from 2 entered months')
    vi.mocked(fetchRewardCategories).mockResolvedValue([
      { ...CATEGORIES[0], annual_spend: null, spending_category_id: 7 },
    ])
    cleanup()
    // A DIFFERENT book below (one reward category, not two), so it must not inherit the last
    // one's snapshot: the page seeds its state from the module-level cache (CreditCardsPage.tsx's
    // `getSnapshot(SNAPSHOT_KEY)`), which beforeEach clears between TESTS but not between two
    // renders inside one. Without this the second render painted the first's "$900.00 · 1/2
    // share" row, 'Categories & weights' resolved off that stale paint, and the assertion below
    // raced the new fetch — losing whenever full-suite scheduling delayed it.
    clearSnapshots()
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Categories & weights')
    // findBy/waitFor, not a bare read: the row is what the fetch answers, so it is awaited.
    await waitFor(() => expect(categoriesRow('Groceries').textContent).toContain('$1,800.00'))
    expect(categoriesRow('Groceries').textContent).toContain('auto · from 2 entered months')
  })

  it('reordering a category is one PUT of the whole new order, and a second move before the refetch diffs against the optimistic order', async () => {
    // Rent is hidden: it keeps its place and rides in every PUT (spec §9).
    serveCategories([CATEGORIES[0], CATEGORIES[1], { ...CATEGORIES[2], is_active: false }])
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Categories & weights')
    // The page's reload never lands in this test: every move below has only the rows on screen
    // to go by, never the props the page loaded with.
    vi.mocked(fetchRewardCategories).mockReturnValue(new Promise<never>(() => {}))
    // Lift-and-drop from the keyboard (2026-09-23 drag-to-reorder spec §2.4): Space lifts
    // Groceries, ↓ moves it one place, Space drops it.
    keyboardMove('Groceries', 'ArrowDown')
    // ONE PUT, carrying every reward category in the new order (spec §7).
    expect(reorderRewardCategories).toHaveBeenCalledTimes(1)
    expect(reorderRewardCategories).toHaveBeenLastCalledWith([11, 10, 12])
    // Optimistic: the list re-renders in the new order before any refetch lands.
    expect(rowIds('.categories-table')).toEqual(['11', '10', '12'])
    // The grips wake when the PUT answers.
    await waitFor(() => expect(grip('Groceries').getAttribute('aria-disabled')).toBeNull())
    // Regression (the live-check find this test was first written for): a SECOND move before
    // the refetch lands must diff against the optimistic order, not the loaded one — moving
    // Groceries back up is a real move, never a silent no-op.
    keyboardMove('Groceries', 'ArrowUp')
    expect(reorderRewardCategories).toHaveBeenCalledTimes(2)
    expect(reorderRewardCategories).toHaveBeenLastCalledWith([10, 11, 12])
    // The per-row PATCH chain is gone: a reorder never PATCHes a row.
    expect(updateRewardCategory).not.toHaveBeenCalled()
  })

  it('empty state: no categories → the seed button renders', async () => {
    vi.mocked(fetchCreditCards).mockResolvedValue([])
    vi.mocked(fetchRewardCategories).mockResolvedValue([])
    vi.mocked(fetchRewardRates).mockResolvedValue([])
    renderPage('/credit-cards?section=manage')
    await screen.findByText("Start with the spreadsheet's categories")
    expect(screen.getByText(/No cards yet/)).toBeTruthy()
  })

  it('credit line history draws per-card steps plus the total', async () => {
    renderPage('/credit-cards?section=lines')
    await screen.findByText('Credit line history')
    // The selected task carries its own chart description and export controls.
    expect(screen.queryByLabelText(/Horizontal bars of each card/)).toBeNull()
    expect(screen.getByLabelText(/Step chart of credit limits/)).toBeTruthy()
    expect(screen.getAllByRole('group', { name: /Export/ })).toHaveLength(1)
    const charts = screen.getAllByTestId('echart')
    const line = charts.find((el) =>
      (el.getAttribute('data-series-names') ?? '').includes('Total line'),
    )
    expect(line).toBeTruthy()
    expect(line!.getAttribute('data-series-names')).toBe('Venture X|SavorOne|Total line')
  })

  it('inactive cards leave the matrix and the math', async () => {
    vi.mocked(fetchCreditCards).mockResolvedValue([vx({ is_active: false }), SAVOR, RH])
    renderPage()
    await screen.findByText('Rewards matrix — best card per category')
    expect(screen.queryByRole('button', { name: 'Open Venture X details' })).toBeNull()
    // With VX gone, Savor's 3x owns Groceries.
    const groceries = matrixRow('Groceries')
    expect(groceries.querySelectorAll('td[data-best]')).toHaveLength(1)
  })

  it('surfaces a load failure with Retry', async () => {
    vi.mocked(fetchCreditCards).mockRejectedValue(new Error('boom'))
    renderPage()
    await screen.findByRole('alert')
    expect(screen.getByText("Couldn't load credit cards — boom")).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })
})

describe('CreditCardsPage — snapshot cache (2026-08-27 spec §1)', () => {
  it('paints instantly from a seeded snapshot and still revalidates', () => {
    setSnapshot('credit-cards', snapshotFixture())
    // Never-resolving fetches: whatever is on screen came from the seed alone.
    vi.mocked(fetchCreditCards).mockReturnValue(new Promise(() => {}))
    vi.mocked(fetchRewardCategories).mockReturnValue(new Promise(() => {}))
    vi.mocked(fetchRewardRates).mockReturnValue(new Promise(() => {}))
    const { container } = renderPage()
    expect(screen.getByText('Rewards matrix — best card per category')).toBeTruthy()
    expect(matrixRow('Groceries')).toBeTruthy()
    expect(screen.queryByText(/Loading/)).toBeNull()
    // Revalidating under the house dim, and the request really went out.
    expect(container.querySelector('.loading-dim.is-loading')).not.toBeNull()
    expect(vi.mocked(fetchCreditCards)).toHaveBeenCalledTimes(1)
    // A cached paint renders its charts still.
    expect(
      screen.getAllByTestId('echart').every((el) => el.getAttribute('data-animate') === 'false'),
    ).toBe(true)
  })

  it('a changed revalidation payload updates the page and re-arms the charts', async () => {
    setSnapshot('credit-cards', snapshotFixture())
    vi.mocked(fetchCreditCards).mockResolvedValue([
      vx({ name: 'Venture X (renamed)' }),
      SAVOR,
      RH,
    ])
    const { container } = renderPage()
    expect(screen.getAllByText('Venture X').length).toBeGreaterThan(0)
    expect(await screen.findAllByText('Venture X (renamed)')).toBeTruthy()
    await waitFor(() =>
      expect(container.querySelector('.loading-dim.is-loading')).toBeNull(),
    )
    expect(
      screen.getAllByTestId('echart').every((el) => el.getAttribute('data-animate') === 'true'),
    ).toBe(true)
  })

  it('leaves the charts still when the revalidation payload is identical', async () => {
    setSnapshot('credit-cards', snapshotFixture())
    const { container } = renderPage()
    // The dim lifting is the revalidation landing — .finally runs on every resolution.
    await waitFor(() => expect(container.querySelector('.loading-dim.is-loading')).toBeNull())
    expect(
      screen.getAllByTestId('echart').every((el) => el.getAttribute('data-animate') === 'false'),
    ).toBe(true)
  })
})

describe('CreditCardsPage — card ownership', () => {
  // The bar answers "Whose" itself now, so the page's cards-specific sentence has to be the
  // bar's ownerHint: standing beside it as a second InfoHint put two ⓘ in one row, each
  // giving a different answer to the same question.
  it('answers Whose exactly once, in the words the cards need', async () => {
    const { container } = renderPage()
    await screen.findByRole('group', { name: 'Whose' })
    const scopeRow = container.querySelector('.page-frame-scope') as HTMLElement
    expect(scopeRow.querySelectorAll('.info-hint').length).toBe(1)
    // The button is named by its first four words now (motion spec §8), and the shell's
    // default answer opens with the very same four — so the cards words only show in the bubble.
    fireEvent.click(scopeRow.querySelector('button.info-hint') as HTMLElement)
    const sentence = screen.getByRole('tooltip').textContent ?? ''
    expect(sentence).toContain("Each person's view includes only their own cards")
    // ...and not the shell's generic default, which says "accounts".
    expect(sentence).not.toContain('their own accounts')
  })

  it('shows the owner per row and defaults a NEW card to the primary person', async () => {
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Card roster')
    const roster = document.querySelector('.roster-table') as HTMLElement
    // The grip column comes first (2026-09-23 drag-to-reorder spec §7): Owner is the third cell.
    const owners = Array.from(roster.querySelectorAll('tbody tr')).map(
      (tr) => tr.querySelectorAll('td')[2].textContent,
    )
    expect(owners).toEqual(['Ed', 'Ed', 'Sam'])
    // The fresh form follows the roster once /household lands — Joint must be a CHOICE.
    // `selector` keeps this on the form's own select — the shared scope row's chips are
    // labelled "Whose", but the selector is the durable way to name this box. The add form opens
    // on demand, in its dialog (2026-12-09 dialog surfaces spec §4 #4), so it is opened first.
    expect(openDialog('card').hidden).toBe(false)
    const select = screen.getByLabelText('Owner', { selector: 'select' }) as HTMLSelectElement
    expect(select.value).toBe('1')
  })

  it('sends person_id on create and leaves primary_holder alone', async () => {
    vi.mocked(createCreditCard).mockResolvedValue(vx())
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Card roster')
    expect(openDialog('card').hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Blue Cash' } })
    fireEvent.change(screen.getByLabelText('Owner', { selector: 'select' }), {
      target: { value: '2' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
    await waitFor(() => expect(createCreditCard).toHaveBeenCalled())
    const body = vi.mocked(createCreditCard).mock.calls[0][0]
    expect(body.person_id).toBe(2)
    // The form has no holder box any more; a new card simply has no embossed name yet.
    expect(body.primary_holder).toBeNull()
  })

  it('ARCHIVE rebuilds the whole card verbatim — person_id must survive', async () => {
    vi.mocked(updateCreditCard).mockResolvedValue(RH)
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Card roster')
    fireEvent.click(screen.getByRole('button', { name: 'Archive RH Gold' }))
    await waitFor(() => expect(updateCreditCard).toHaveBeenCalled())
    const [id, body] = vi.mocked(updateCreditCard).mock.calls[0]
    expect(id).toBe(3)
    expect(body.is_active).toBe(false)
    // The audit's §3.6 hazard, pinned: a column missing from this rebuild silently CLEARS
    // — and a cleared person_id reads as "joint", which is a different card.
    expect(body.person_id).toBe(2)
    expect(body.primary_holder).toBe('Ed')
  })

  it('UNDO after delete re-POSTs the card verbatim — person_id must survive', async () => {
    vi.mocked(deleteCreditCard).mockResolvedValue({ batchId: 'delete-batch' })
    vi.mocked(createCreditCard).mockResolvedValue(RH)
    render(
      <MemoryRouter initialEntries={['/credit-cards?section=manage']}>
        <ToastProvider>
          <CreditCardsPage />
        </ToastProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Card roster')
    fireEvent.click(screen.getByRole('button', { name: 'Delete RH Gold' }))
    const undo = await screen.findByRole('button', { name: 'Undo' })
    fireEvent.click(undo)
    await waitFor(() => expect(undoBatch).toHaveBeenCalledWith('delete-batch'))
    expect(createCreditCard).not.toHaveBeenCalled()
  })
})

describe('CreditCardsPage — owner chips and the household advantage', () => {
  it('partitions person and shared cards in Manage and starts All despite an old saved owner', async () => {
    localStorage.setItem('finance.scope', JSON.stringify({ owner: 2 }))
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), { ...SAVOR, person_id: null }, RH])
    renderPage('/credit-cards?section=manage')
    await screen.findByRole('button', { name: 'Edit Venture X' })
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true')
    const rowNames = () => [...document.querySelectorAll('.roster-table tbody tr')].map(row => row.querySelector('button[aria-label^="Edit "]')?.getAttribute('aria-label')?.slice(5))
    expect(rowNames()).toEqual(['Venture X', 'SavorOne', 'RH Gold'])
    for (const [owner, expected] of [['Ed', 'Venture X'], ['Sam', 'RH Gold'], ['Joint', 'SavorOne']]) {
      fireEvent.click(screen.getByRole('button', { name: owner }))
      expect(rowNames()).toEqual([expected])
    }
    // The add form opens on demand, in its dialog (2026-12-09 dialog surfaces spec §4 #4); the scope
    // chips sit under its scrim, so it is put away before the next chip.
    const form = openDialog('card')
    expect(form.hidden).toBe(false)
    expect((screen.getByLabelText('Owner', { selector: 'select' }) as HTMLSelectElement).value).toBe('')
    fireEvent.click(within(form).getByRole('button', { name: 'Close the new card form' }))
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(rowNames()).toHaveLength(3)
  })

  it('scopes the matrix, KPIs, credit lines and Manage roster to the chosen owner', async () => {
    renderPage()
    await screen.findByText('Rewards matrix — best card per category')
    // All: three cards in the matrix header, and the KPI count agrees.
    expect(screen.getByRole('button', { name: 'Open RH Gold details' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Sam' }))
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Open SavorOne details' })).toBeNull(),
    )
    // Sam's view contains only Sam's cards.
    expect(screen.getByRole('button', { name: 'Open RH Gold details' })).toBeTruthy()
    const activeTile = screen
      .getAllByText('Active cards')[0]
      .closest('.stat-tile') as HTMLElement
    expect(activeTile.querySelector('.stat-value')?.textContent).toBe('1')
    // The credit-line chart only has series for cards in scope (RH Gold has no events at
    // all, so the card falls back to its empty note).
    fireEvent.click(screen.getByRole('tab', { name: 'Credit lines' }))
    expect(screen.getByText(/No limit history yet/)).toBeTruthy()
    expect(screen.getByTestId('location').textContent).toContain('owner=2')
    fireEvent.click(screen.getByRole('tab', { name: 'Manage' }))
    expect(screen.queryByRole('button', { name: 'Edit SavorOne' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Edit RH Gold' })).toBeTruthy()
    // The add form's dialog covers the chips and the tabs: it is put away before them.
    const form = openDialog('card')
    expect(form.hidden).toBe(false)
    expect((screen.getByLabelText('Owner', { selector: 'select' }) as HTMLSelectElement).value).toBe('2')
    fireEvent.click(within(form).getByRole('button', { name: 'Close the new card form' }))
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(screen.getByRole('button', { name: 'Edit SavorOne' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Rewards' }))

    fireEvent.click(screen.getByRole('button', { name: 'Joint' }))
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Open RH Gold details' })).toBeNull(),
    )
  })

  it('hides the chips entirely for a one-person household', async () => {
    vi.mocked(fetchHousehold).mockResolvedValue({
      people: [{ id: 1, name: 'Ed', is_primary: true }],
      marriage_date: null,
    })
    renderPage()
    await screen.findByRole('heading', { name: /Rewards matrix/ })
    expect(screen.queryByRole('group', { name: 'Whose' })).toBeNull()
  })

  it('badges each matrix column with its owner', async () => {
    renderPage()
    const header = await screen.findByRole('button', { name: 'Open RH Gold details' })
    expect(header.textContent).toContain('Sam')
    const joint = await screen.findByRole('button', { name: 'Open Venture X details' })
    expect(joint.textContent).toContain('Ed')
  })

  it('shows the advantage tile only when merging genuinely wins', async () => {
    renderPage()
    await screen.findByRole('heading', { name: /Rewards matrix/ })
    // The fixture: Ed holds VX + SavorOne, Sam holds RH Gold (3x Dining, no fee). Ed alone
    // already wins Dining with SavorOne's 3x, so RH Gold adds nothing — no tile.
    expect(screen.queryByText('Household wallet advantage')).toBeNull()

    cleanup()
    // Another new book, same reason as above: the page would otherwise paint the previous
    // lineup's snapshot before this one's cards land.
    clearSnapshots()
    // Give Sam a card that wins a category nobody else can: 5x Groceries at 1¢ = 5%.
    const winner: CreditCardOut = { ...RH, id: 4, name: 'Sam Grocery', slug: 'sam-grocery' }
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR, winner])
    vi.mocked(fetchRewardRates).mockResolvedValue([
      ...RATES,
      { id: 36, card_id: 4, category_id: 10, multiplier: '5.00', note: null, monthly_cap: null },
    ])
    renderPage()
    await screen.findByRole('heading', { name: /Rewards matrix/ })
    const tile = (await screen.findByText('Household wallet advantage')).closest(
      '.stat-tile',
    ) as HTMLElement
    // Hand-checked against the fixture. Groceries weighs 7,800 and Dining 6,000; VX is
    // 2x @1.7¢ (3.4%) with a $300 counted credit and a $395 fee, SavorOne 3x @1¢, Sam
    // Grocery 5x @1¢. RATES' card_id 3 cell is inert here — RH Gold is not in this lineup.
    //   household {VX, Savor, Sam}: 390 (Sam wins Groceries) + 180 (Savor wins Dining)
    //                               = 570, +300 credit −395 fee = 475
    //   Ed's wallet {VX, Savor}:     265.20 + 180 = 445.20, +300 −395 = 350.20
    //   Sam's wallet {Sam Grocery}:  390 + 0 = 390, no credit, no fee = 390
    // The BEST single wallet is SAM's, not Ed's — a fee-free card that wins outright beats
    // a wallet whose $395 fee eats its lead. So the merge is worth 475 − 390 = $85.00/yr.
    expect(tile.querySelector('.stat-value')?.textContent).toBe('$85.00/yr')
    expect(tile.textContent).toContain('beats the best single wallet')
    // Five tiles are a five-tile row (2026-09-25 polish spec §4.2): 3 + 2 below 1000px, never 4 + 1.
    expect(tile.closest('.kpi-row')?.className).toBe('kpi-row kpi-row-5 metric-strip')
  })
})

describe('CreditCardsPage — task views', () => {
  // Browser focus rules: the caret the header's press lands must land in the live dialog, never in a
  // parked or inert box jsdom would otherwise take it to.
  withRealisticFocus()

  it('opens rewards first and makes line history and management reachable', async () => {
    seedHappyPath()
    renderPage()
    const matrix = await screen.findByRole('heading', { name: /Rewards matrix/ })
    const value = screen.getByRole('heading', { name: /worth keeping/i })
    expectInDocumentOrder(matrix, value)
    expect(screen.queryByRole('heading', { name: /Card roster/ })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Credit lines' }))
    expect(screen.getByRole('heading', { name: /Credit line history/ })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /Rewards matrix/ })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Manage' }))
    const roster = screen.getByRole('heading', { name: /Card roster/ })
    const categories = screen.getByRole('heading', { name: /Categories & weights/ })
    expectInDocumentOrder(roster, categories)
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
  })

  it('retains an unfinished card draft across tasks and Add card opens management', async () => {
    renderPage()
    await screen.findByRole('heading', { name: /Rewards matrix/ })
    fireEvent.click(screen.getByRole('button', { name: '+ Add card' }))
    // The press opens the roster's form in its dialog and lands the caret in its name box (2026-12-08
    // manage tabs redesign spec §1.6; 2026-12-09 dialog surfaces spec §4 #4).
    const name = await screen.findByLabelText('Card name')
    await waitFor(() => expect(document.activeElement).toBe(name))
    expect(dialogOf('New card')).toBeTruthy()
    fireEvent.change(name, { target: { value: 'Travel card draft' } })
    // The tabs sit under the dialog's scrim: the add is put away first, its draft kept.
    fireEvent.click(within(rosterForm()).getByRole('button', { name: 'Close the new card form' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Rewards' }))
    expect(screen.queryByRole('heading', { name: /Card roster/ })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Manage' }))
    // Back on Manage the slot says the draft is kept, and the form opens on it as typed.
    fireEvent.click(slot('+ New card · draft kept'))
    expect(dialogOf('New card')).toBeTruthy()
    expect((screen.getByLabelText('Card name') as HTMLInputElement).value).toBe('Travel card draft')
    expect(createCreditCard).not.toHaveBeenCalled()
  })
})

describe('CreditCardsPage — shell scope (2026-09-03 spec §5–§6)', () => {
  it('filters by the URL owner without refetching', async () => {
    renderPage('/credit-cards?owner=2')
    await screen.findByText('Credit cards')
    await waitFor(() => expect(screen.getByRole('group', { name: 'Whose' })).toBeTruthy())
    // Sam owns RH Gold alone — the URL alone put the page in that scope.
    expect(screen.queryByRole('button', { name: 'Open SavorOne details' })).toBeNull()
    const calls = vi.mocked(fetchCreditCards).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Joint' }))
    expect(screen.getByTestId('location').textContent).toContain('owner=joint')
    // The data invariant (spec §6): owner is a CLIENT-side filter here, never a refetch.
    expect(vi.mocked(fetchCreditCards).mock.calls.length).toBe(calls)
    // The page's own chip row is gone — the shared scope row is the only owner control.
    expect(document.querySelector('.cards-owner-row')).toBeNull()
  })

  it('renders through PageFrame with the add action in the title row', async () => {
    renderPage('/credit-cards')
    await screen.findByText('Credit cards')
    expect(
      screen.getByRole('button', { name: '+ Add card' }).closest('.page-frame-actions'),
    ).toBeTruthy()
    expect(document.querySelector('.page-header')).toBeNull()
  })
})

// ── Tiles per view + ghost parity (2026-09-13 polish §9, §12 — S5/S7) ────────────────────
describe('CreditCardsPage — tiles per view', () => {
  it('shows the tiles on Rewards and Credit lines but not on Manage', async () => {
    seedHappyPath()
    renderPage()
    await screen.findByText('Total credit line')
    fireEvent.click(screen.getByRole('tab', { name: 'Credit lines' }))
    expect(screen.getByText('Total credit line')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Manage' }))
    expect(screen.queryByText('Total credit line')).toBeNull()
    expect(document.querySelector('.loading-dim > .kpi-row')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Rewards' }))
    expect(screen.getByText('Total credit line')).toBeTruthy()
  })

  it('ghosts four tiles without a delta line while the first payload is in flight', () => {
    seedHappyPath()
    vi.mocked(fetchCreditCards).mockReturnValue(new Promise(() => {}))
    const { container } = renderPage()
    expect(container.querySelectorAll('.page-skeleton .skeleton-tile')).toHaveLength(4)
    expect(container.querySelector('.page-skeleton .skeleton-delta')).toBeNull()
  })
})

// ── Drag to reorder (2026-09-23 drag-to-reorder spec §7) ──────────────────────────────────────

describe('CreditCardsPage — the credit-line colours follow the card, not its place', () => {
  it('keys each line to its card id: a card moved up the list keeps its colour', async () => {
    // SavorOne stands first — as it would after a drag — and still wears slot 1 (id 2), while
    // Venture X keeps slot 0 (id 1). The series order is the list's.
    vi.mocked(fetchCreditCards).mockResolvedValue([SAVOR, vx(), RH])
    renderPage('/credit-cards?section=lines')
    await screen.findByText('Credit line history')
    const line = screen
      .getAllByTestId('echart')
      .find((el) => (el.getAttribute('data-series-names') ?? '').includes('Total line'))
    expect(line?.getAttribute('data-series-names')).toBe('SavorOne|Venture X|Total line')
    expect(line?.getAttribute('data-series-colors')).toBe(`${PALETTE[1]}|${PALETTE[0]}|${INK}`)
  })

  // Spec §7 as amended at the lane's code review: the rank counts the household's ACTIVE cards,
  // every person's included — so a person scope that draws fewer cards repaints none of them,
  // and an archived card holds no slot (ids only grow: archived cards holding slots for ever
  // would turn a new card grey with seven lines drawn).
  it('keeps a card in one colour across person scopes, and an archived card holds no slot', async () => {
    const rhWithLine: CreditCardOut = {
      ...RH,
      current_limit: '5000.00',
      limit_events: [{ id: 24, effective_date: '2025-03-01', limit_amount: '5000.00', note: null }],
    }
    // Venture X (id 1) is archived: it draws no line and takes no rank — SavorOne is first.
    vi.mocked(fetchCreditCards).mockResolvedValue([vx({ is_active: false }), SAVOR, rhWithLine])
    renderPage('/credit-cards?section=lines')
    await screen.findByText('Credit line history')
    const line = () => screen.getByLabelText(/Step chart of credit limits/)
    await waitFor(() =>
      expect(line().getAttribute('data-series-names')).toBe('SavorOne|RH Gold|Total line'),
    )
    expect(line().getAttribute('data-series-colors')).toBe(`${PALETTE[0]}|${PALETTE[1]}|${INK}`)
    // Sam's scope draws RH Gold alone — in the colour the household view gave it.
    fireEvent.click(await screen.findByRole('button', { name: 'Sam' }))
    await waitFor(() => expect(line().getAttribute('data-series-names')).toBe('RH Gold'))
    expect(line().getAttribute('data-series-colors')).toBe(PALETTE[1])
  })

  // One rank, one hue (spec §7 as amended at lane R5's review): the drill-in ranked its one card
  // alone and drew every card in the first slot, so a card that is orange on the page chart
  // turned blue the moment it was opened.
  it("draws a card's drill-in line in the colour its page-chart line wears", async () => {
    renderPage('/credit-cards?section=lines')
    await screen.findByText('Credit line history')
    const pageChart = screen.getByLabelText(/Step chart of credit limits/)
    const names = (pageChart.getAttribute('data-series-names') ?? '').split('|')
    const colors = (pageChart.getAttribute('data-series-colors') ?? '').split('|')
    const savor = colors[names.indexOf('SavorOne')]
    expect(savor).toBe(PALETTE[1])
    cleanup()
    renderPage('/credit-cards?card=savorone')
    await screen.findByText('Worth keeping? (est.)')
    const drill = screen.getByLabelText("Step chart of SavorOne's credit limit over time")
    expect(drill.getAttribute('data-series-colors')).toBe(savor)
  })
})

describe('CreditCardsPage — reorder Categories & weights (2026-09-23 drag-to-reorder spec §7)', () => {
  beforeEach(() => {
    vi.mocked(reorderRewardCategories).mockReset()
  })

  it('puts a grip first on every row — hidden ones too — on a reorderable table', async () => {
    // One range, no carried rows: lane R0's development-only contract check stays silent.
    const errors = vi.spyOn(console, 'error')
    onTestFinished(() => errors.mockRestore())
    serveCategories([CATEGORIES[0], CATEGORIES[1], { ...CATEGORIES[2], is_active: false }])
    renderManage()
    await screen.findByText('Categories & weights')
    const table = document.querySelector('.categories-table') as HTMLTableElement
    expect(table.className).toBe('data-table categories-table reorder-table')
    const head = table.querySelector('thead tr')?.firstElementChild
    expect(head?.className).toBe('reorder-grip-cell')
    expect(head?.getAttribute('aria-hidden')).toBe('true')
    for (const row of table.querySelectorAll('tbody tr')) {
      expect(row.firstElementChild?.className).toBe('reorder-grip-cell')
    }
    expect(
      [...table.querySelectorAll('tbody .reorder-grip')].map((button) =>
        button.getAttribute('aria-label'),
      ),
    ).toEqual(['Reorder Groceries', 'Reorder Dining', 'Reorder Rent'])
    // A hidden row keeps its place and moves like any other (spec §9).
    expect((grip('Rent') as HTMLButtonElement).disabled).toBe(false)
    // The native drag is gone: no row can be picked up by the browser itself.
    expect(table.querySelectorAll('[draggable]')).toHaveLength(0)
    // One description for the list's grips, outside the capped scroller's table.
    const instructions = document.getElementById(
      grip('Groceries').getAttribute('aria-describedby') ?? '',
    )
    expect(instructions?.textContent).toBe(
      'Press Space or Enter to pick up. Use the arrow keys to move, Home or End to jump, Space or Enter to drop, Escape to cancel.',
    )
    expect(table.contains(instructions)).toBe(false)
    expect(errors.mock.calls.filter(([first]) => String(first).startsWith('useReorder:'))).toEqual([])
  })

  it('keeps the grips focusable but inert while any request of the panel is in flight', async () => {
    serveCategories()
    // A hide that never settles: the panel stays busy for the rest of the test.
    vi.mocked(updateRewardCategory).mockReturnValueOnce(new Promise<never>(() => {}))
    renderManage()
    await screen.findByText('Categories & weights')
    fireEvent.click(screen.getByRole('button', { name: 'Hide Rent' }))
    const handle = grip('Dining') as HTMLButtonElement
    expect(handle.getAttribute('aria-disabled')).toBe('true')
    expect(handle.disabled).toBe(false)
    handle.focus()
    fireEvent.keyDown(handle, { key: ' ' })
    expect(handle.getAttribute('aria-pressed')).toBeNull()
    expect(reorderRewardCategories).not.toHaveBeenCalled()
  })

  it('flashes the moved row, says "Moved Dining", and the page reloads the list', async () => {
    serveCategories()
    renderManage()
    await screen.findByText('Categories & weights')
    keyboardMove('Dining', 'ArrowUp')
    expect(await screen.findByText('Moved Dining')).toBeTruthy()
    expect(reorderRewardCategories).toHaveBeenCalledWith([11, 10, 12])
    expect(
      document
        .querySelector('.categories-table tr[data-reorder-id="11"]')
        ?.hasAttribute('data-reorder-saved'),
    ).toBe(true)
    // The mount's fetch, then the reload the save asked for.
    expect(fetchRewardCategories).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(grip('Rent').getAttribute('aria-disabled')).toBeNull())
    expect(rowIds('.categories-table')).toEqual(['11', '10', '12'])
    // Focus stays on the moved grip through the save (lane R0 restores it after the drop).
    expect(document.activeElement).toBe(grip('Dining'))
  })
})

describe('Credit cards — the native drag is gone (2026-09-23 drag-to-reorder spec §7 acceptance)', () => {
  const folder = path.resolve(__dirname, '../components/creditcards')

  it('no source under src/components/creditcards sets draggable or handles an HTML5 drag event', () => {
    const offenders = readdirSync(folder)
      .filter((name) => /\.tsx?$/.test(name))
      .filter((name) =>
        /\bdraggable\b|\bonDrag\w*|\bonDrop\b|dataTransfer/.test(
          readFileSync(path.join(folder, name), 'utf8'),
        ),
      )
    expect(offenders).toEqual([])
  })

  it('categories.css keeps no rule of the retired drag', () => {
    const css = readFileSync(path.join(folder, 'categories.css'), 'utf8')
    expect(css).not.toMatch(/\.drag-handle|\.drag-over|\.drag-cell|\.is-dragging/)
  })
})

describe('CreditCardsPage — Categories & weights: Undo, and a save that fails (spec §7, §8.1, §8.3)', () => {
  beforeEach(() => {
    vi.mocked(reorderRewardCategories).mockReset()
  })

  it('Undo re-sends the order that stood before the drop, shows it and says so', async () => {
    serveCategories()
    renderManage()
    await screen.findByText('Categories & weights')
    keyboardMove('Dining', 'ArrowUp')
    await screen.findByText('Moved Dining')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Order restored')).toBeTruthy()
    expect(vi.mocked(reorderRewardCategories).mock.calls).toEqual([[[11, 10, 12]], [[10, 11, 12]]])
    // The server's answer shows at once, and the page reloads behind it.
    expect(rowIds('.categories-table')).toEqual(['10', '11', '12'])
    expect(fetchRewardCategories).toHaveBeenCalledTimes(3)
  })

  // Lane R3's real-browser find, applied here: after a quick Undo the page can hand the panel
  // nothing new. Here the drop's reload never lands and the Undo's returns exactly what the page
  // first loaded, which CreditCardsPage.load skips as already shown. The panel shows the order
  // the Undo restored — the server's own answer — and the next drag saves the order on screen.
  it('drop → Undo → drag again saves the order the user sees, even when the page skips an identical reload', async () => {
    serveCategories()
    renderManage()
    await screen.findByText('Categories & weights')
    const firstLoad = getSnapshot('credit-cards')
    // The drop's reload never lands …
    vi.mocked(fetchRewardCategories).mockReturnValueOnce(new Promise<never>(() => {}))
    keyboardMove('Dining', 'ArrowUp')
    await screen.findByText('Moved Dining')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('Order restored')
    // … and the Undo's lands with the rows of the first load, so the page keeps its props.
    await waitFor(() => expect(getSnapshot('credit-cards')).not.toBe(firstLoad))
    expect(JSON.stringify(getSnapshot('credit-cards'))).toBe(JSON.stringify(firstLoad))
    await waitFor(() => expect(grip('Rent').getAttribute('aria-disabled')).toBeNull())
    expect(rowIds('.categories-table')).toEqual(['10', '11', '12'])
    keyboardMove('Rent', 'ArrowUp')
    expect(reorderRewardCategories).toHaveBeenLastCalledWith([10, 12, 11])
  })

  // …and no saved order outlives a reload that returns rows identical to the first load. In
  // the app every reorder PUT goes through api(), which drops the page's 'credit-cards'
  // snapshot (client.ts MUTATION_FAMILIES), so the next reload always hands the panel fresh
  // rows. Here the PUT does the same, and another tab puts the old order back before this
  // tab's reload reads the list.
  it("retires the saved order on the next reload even when it returns the first load's rows (another tab put them back)", async () => {
    let stored = CATEGORIES
    vi.mocked(fetchRewardCategories).mockImplementation(async () =>
      stored.map((category) => ({ ...category })),
    )
    vi.mocked(reorderRewardCategories).mockImplementation(async (ids) => {
      const byId = new Map(stored.map((category) => [category.id, category]))
      const answer = ids.flatMap((id, index) => {
        const category = byId.get(id)
        return category === undefined ? [] : [{ ...category, sort_order: index }]
      })
      stored = CATEGORIES // the other tab's order, back where it was
      invalidateForMutation('/credit-cards/categories/order')
      return answer
    })
    renderManage()
    await screen.findByText('Categories & weights')
    keyboardMove('Dining', 'ArrowUp')
    await screen.findByText('Moved Dining')
    await waitFor(() => expect(rowIds('.categories-table')).toEqual(['10', '11', '12']))
    await waitFor(() => expect(grip('Rent').getAttribute('aria-disabled')).toBeNull())
    keyboardMove('Rent', 'ArrowUp')
    expect(reorderRewardCategories).toHaveBeenLastCalledWith([10, 12, 11])
  })

  it.each([
    { status: 500, detail: 'Internal Server Error', reason: 'the server had a problem (HTTP 500)' },
    // A server sentence that brings its own stop: ours closes it, once.
    { status: 422, detail: 'ids lists 12 more than once.', reason: 'ids lists 12 more than once' },
  ])('puts the rows back, keeps the grip focused and says why ($status)', async ({ status, detail, reason }) => {
    serveCategories()
    vi.mocked(reorderRewardCategories).mockRejectedValueOnce(new ApiError(detail, status))
    renderManage()
    await screen.findByText('Categories & weights')
    keyboardMove('Rent', 'ArrowUp')
    expect(
      await screen.findByText(
        `Couldn't save the new order — ${reason}. The list is back to how it was.`,
      ),
    ).toBeTruthy()
    expect(rowIds('.categories-table')).toEqual(['10', '11', '12'])
    expect(document.activeElement).toBe(grip('Rent'))
    expect(fetchRewardCategories).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it("shows a stale list's server sentence, puts the rows back and reloads (409)", async () => {
    serveCategories()
    vi.mocked(reorderRewardCategories).mockRejectedValueOnce(new ApiError(STALE_CATEGORIES, 409))
    renderManage()
    await screen.findByText('Categories & weights')
    keyboardMove('Groceries', 'ArrowDown')
    expect(await screen.findByText(STALE_CATEGORIES)).toBeTruthy()
    expect(rowIds('.categories-table')).toEqual(['10', '11', '12'])
    expect(fetchRewardCategories).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/Couldn't save the new order/)).toBeNull()
  })

  it.each([
    {
      status: 500,
      detail: 'Internal Server Error',
      text: "Couldn't undo the move — the server had a problem (HTTP 500).",
      fetches: 2,
    },
    { status: 409, detail: STALE_CATEGORIES, text: STALE_CATEGORIES, fetches: 3 },
    // Any refusal of the server's is its own sentence, verbatim (spec §8.1).
    { status: 422, detail: 'ids lists 11 more than once.', text: 'ids lists 11 more than once.', fetches: 2 },
  ])('says why an Undo was refused ($status), reloading a stale list', async ({ status, detail, text, fetches }) => {
    serveCategories()
    renderManage()
    await screen.findByText('Categories & weights')
    keyboardMove('Groceries', 'ArrowDown')
    await screen.findByText('Moved Groceries')
    vi.mocked(reorderRewardCategories).mockRejectedValueOnce(new ApiError(detail, status))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText(text)).toBeTruthy()
    expect(fetchRewardCategories).toHaveBeenCalledTimes(fetches)
  })
})

// Lane R3's code-quality review, applied to the same save/Undo shape (coordinator, 2026-09-23):
// a late answer reloads through the page as it is now; requests are counted, not flagged; and
// a throw in a success path is never reported as a failed request.
describe('CreditCardsPage — Categories & weights: late answers and overlapping requests (lane R3 review)', () => {
  /** The reward categories in `ids` order, renumbered as lane R1's route answers them. */
  const categoriesIn = (ids: number[]): RewardCategoryOut[] =>
    ids.flatMap((id, index) =>
      CATEGORIES.filter((category) => category.id === id).map((category) => ({
        ...category,
        sort_order: index,
      })),
    )

  beforeEach(() => {
    vi.mocked(reorderRewardCategories).mockReset()
  })

  it("reloads through the latest render's onChanged — a save, its Undo and a delete's Undo that answer late", async () => {
    const onChanged = [vi.fn(), vi.fn(), vi.fn(), vi.fn()]
    let answer: (rows: RewardCategoryOut[]) => void = () => {}
    vi.mocked(reorderRewardCategories)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve
          }),
      )
      .mockImplementationOnce(async (ids) => categoriesIn(ids))
    vi.mocked(deleteRewardCategory).mockResolvedValue({ batchId: 'delete-batch' })
    vi.mocked(createRewardCategory).mockResolvedValue(CATEGORIES[2])
    const rerenderWith = renderCategoriesPanel(onChanged[0])
    keyboardMove('Dining', 'ArrowUp')
    // The page renders again while the PUT is out, handing down a new onChanged.
    rerenderWith(onChanged[1])
    await act(async () => answer(categoriesIn([11, 10, 12])))
    // The toast's Undo is clicked after yet another render.
    rerenderWith(onChanged[2])
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await screen.findByText('Order restored')
    // A delete (reloading through the render it was clicked in), then its Undo after another.
    fireEvent.click(screen.getByRole('button', { name: 'Delete Rent' }))
    const deleted = (await screen.findByText('Deleted Rent and its multipliers')).closest(
      '.toast',
    ) as HTMLElement
    rerenderWith(onChanged[3])
    fireEvent.click(within(deleted).getByRole('button', { name: 'Undo' }))
    await screen.findByText('Restored Rent and its multipliers')
    expect(onChanged.map((callback) => callback.mock.calls.length)).toEqual([0, 1, 2, 1])
  })

  it("keeps the grips parked until every request is back — a drop's Undo clicked while a later drop's save is out", async () => {
    serveCategories()
    renderManage()
    await screen.findByText('Categories & weights')
    keyboardMove('Dining', 'ArrowUp') // drop A, answered at once
    await screen.findByText('Moved Dining')
    await waitFor(() => expect(grip('Rent').getAttribute('aria-disabled')).toBeNull())
    let answerDrop: (rows: RewardCategoryOut[]) => void = () => {}
    let answerUndo: (rows: RewardCategoryOut[]) => void = () => {}
    vi.mocked(reorderRewardCategories)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerDrop = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerUndo = resolve
          }),
      )
    keyboardMove('Rent', 'ArrowUp') // drop B, left out
    fireEvent.click(screen.getByRole('button', { name: 'Undo' })) // A's Undo, left out too
    expect(vi.mocked(reorderRewardCategories).mock.calls.slice(1)).toEqual([
      [[11, 12, 10]],
      [[10, 11, 12]],
    ])
    await act(async () => answerDrop(categoriesIn([11, 12, 10])))
    // B is back and A's Undo is not: the grips stay parked.
    expect(grip('Rent').getAttribute('aria-disabled')).toBe('true')
    await act(async () => answerUndo(categoriesIn([10, 11, 12])))
    await waitFor(() => expect(grip('Rent').getAttribute('aria-disabled')).toBeNull())
    expect(rowIds('.categories-table')).toEqual(['10', '11', '12'])
  })

  it("a throw in the save's success path is a bug on the console, never 'The list is back to how it was.'", async () => {
    const rejections = collectRejections()
    serveCategories()
    renderManage()
    await screen.findByText('Categories & weights')
    // The page's reload throws before it returns a promise: a synchronous throw inside the
    // success handler, with the saved order already on screen.
    vi.mocked(fetchRewardCategories).mockImplementationOnce(() => {
      throw new Error('the reload threw')
    })
    keyboardMove('Dining', 'ArrowUp')
    await waitFor(() => expect(rejections).toHaveLength(1))
    expect(rejections[0]).toEqual(new Error('the reload threw'))
    expect(rowIds('.categories-table')).toEqual(['11', '10', '12'])
    expect(screen.queryByText(/Couldn't save the new order/)).toBeNull()
    // The request is back whatever its success path did: the grips wake.
    await waitFor(() => expect(grip('Rent').getAttribute('aria-disabled')).toBeNull())
  })

  it("a throw in the Undo's success path is a bug on the console, never \"Couldn't undo the move\"", async () => {
    const rejections = collectRejections()
    serveCategories()
    renderManage()
    await screen.findByText('Categories & weights')
    keyboardMove('Dining', 'ArrowUp')
    await screen.findByText('Moved Dining')
    vi.mocked(fetchRewardCategories).mockImplementationOnce(() => {
      throw new Error('the reload threw')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(rejections).toHaveLength(1))
    expect(rowIds('.categories-table')).toEqual(['10', '11', '12'])
    expect(screen.queryByText(/Couldn't undo the move/)).toBeNull()
  })
})

describe('CreditCardsPage — Categories & weights: the rows and the form around a drag', () => {
  beforeEach(() => {
    vi.mocked(reorderRewardCategories).mockReset()
  })

  it("shuts the rows' own buttons while a row is lifted; Escape opens them again and saves nothing", async () => {
    serveCategories()
    renderManage()
    await screen.findByText('Categories & weights')
    const rowButtons = () =>
      CATEGORIES.flatMap(({ name }) =>
        [`Edit ${name}`, `Hide ${name}`, `Delete ${name}`].map(
          (label) => screen.getByRole('button', { name: label }) as HTMLButtonElement,
        ),
      )
    grip('Dining').focus()
    fireEvent.keyDown(grip('Dining'), { key: ' ' })
    expect(rowButtons().every((button) => button.getAttribute('aria-disabled') === 'true')).toBe(true)
    fireEvent.keyDown(grip('Dining'), { key: 'Escape' })
    expect(rowButtons().every((button) => button.getAttribute('aria-disabled') !== 'true')).toBe(true)
    expect(reorderRewardCategories).not.toHaveBeenCalled()
  })

  it('a new category names no position — the server appends it after the last row', async () => {
    serveCategories()
    vi.mocked(createRewardCategory).mockResolvedValue({
      ...CATEGORIES[2],
      id: 13,
      name: 'Gas',
      slug: 'gas',
      sort_order: 3,
    })
    renderManage()
    await screen.findByText('Categories & weights')
    // The add form opens on demand, in its dialog (2026-12-09 dialog surfaces spec §4 #5).
    expect(openDialog('category').hidden).toBe(false)
    expect(dialogOf('New category')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Gas' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }))
    await waitFor(() => expect(createRewardCategory).toHaveBeenCalledTimes(1))
    // Exactly the four columns the form owns — no sort_order (2026-09-23 reorder spec §3.3).
    expect(vi.mocked(createRewardCategory).mock.calls[0][0]).toStrictEqual({
      name: 'Gas',
      annual_spend: null,
      spending_category_id: null,
      pinned_card_id: null,
    })
  })
})

describe('CreditCardsPage — reorder the card roster (2026-09-23 drag-to-reorder spec §7)', () => {
  beforeEach(() => {
    vi.mocked(reorderCreditCards).mockReset()
  })

  it('puts a grip first on every card row — archived ones too — on a reorderable table', async () => {
    // One range, no carried rows: lane R0's development-only contract check stays silent.
    const errors = vi.spyOn(console, 'error')
    onTestFinished(() => errors.mockRestore())
    serveCards([vx({ is_active: false }), SAVOR, RH])
    renderManage()
    await screen.findByText('Card roster')
    const table = document.querySelector('.roster-table') as HTMLTableElement
    expect(table.className).toBe('data-table roster-table reorder-table')
    const head = table.querySelector('thead tr')?.firstElementChild
    expect(head?.className).toBe('reorder-grip-cell')
    expect(head?.getAttribute('aria-hidden')).toBe('true')
    for (const row of table.querySelectorAll('tbody tr')) {
      expect(row.firstElementChild?.className).toBe('reorder-grip-cell')
    }
    expect(
      [...table.querySelectorAll('tbody .reorder-grip')].map((button) =>
        button.getAttribute('aria-label'),
      ),
    ).toEqual(['Reorder Venture X', 'Reorder SavorOne', 'Reorder RH Gold'])
    // An archived card keeps its place and moves like any other (spec §9).
    expect((grip('Venture X') as HTMLButtonElement).disabled).toBe(false)
    // One description for the list's grips, outside the table (lane R0 consumer rule 6).
    const instructions = document.getElementById(
      grip('Venture X').getAttribute('aria-describedby') ?? '',
    )
    expect(instructions?.textContent).toBe(
      'Press Space or Enter to pick up. Use the arrow keys to move, Home or End to jump, Space or Enter to drop, Escape to cancel.',
    )
    expect(table.contains(instructions)).toBe(false)
    expect(errors.mock.calls.filter(([first]) => String(first).startsWith('useReorder:'))).toEqual([])
  })

  it('gives a lone card a disabled grip, and an empty roster no table at all (spec §9)', async () => {
    serveCards([vx()])
    renderManage()
    await screen.findByText('Card roster')
    expect((grip('Venture X') as HTMLButtonElement).disabled).toBe(true)
    cleanup()
    clearSnapshots()
    serveCards([])
    renderManage()
    await screen.findByText(/No cards yet/)
    expect(document.querySelector('.roster-table')).toBeNull()
  })

  it('preserves hidden archived slots when reordering and opens card details from Manage', async () => {
    serveCards([vx(), { ...SAVOR, is_active: false }, RH])
    vi.mocked(reorderCreditCards).mockReturnValue(new Promise<never>(() => {}))
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Hide archived (1)' }))
    expect(screen.queryByRole('button', { name: 'Edit SavorOne' })).toBeNull()
    keyboardMove('Venture X', 'ArrowDown')
    expect(reorderCreditCards).toHaveBeenCalledWith([3, 2, 1])
    fireEvent.click(screen.getByRole('button', { name: 'View Venture X details' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back to Manage' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'View Venture X details' })))
  })

  it('saves one drop as one PUT of every card id, shows it at once, and parks the grips until it answers', async () => {
    // RH Gold is archived: it keeps its place and rides in the PUT (spec §9).
    serveCards([vx(), SAVOR, { ...RH, is_active: false }])
    vi.mocked(reorderCreditCards).mockReturnValue(new Promise<never>(() => {}))
    renderManage()
    await screen.findByText('Card roster')
    keyboardMove('Venture X', 'ArrowDown')
    expect(reorderCreditCards).toHaveBeenCalledTimes(1)
    expect(reorderCreditCards).toHaveBeenCalledWith([2, 1, 3])
    // Optimistic: the dropped order is on screen before the server answers (spec §7).
    expect(rowIds('.roster-table')).toEqual(['2', '1', '3'])
    // Inert until it answers, so a second drop cannot race the first (spec §9) — but still
    // focusable: the keyboard drop left focus on the moved grip.
    expect(grip('RH Gold').getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(grip('Venture X'))
  })

  it('moves an archived card like any other — its own drop is one PUT of every card id (spec §9)', async () => {
    serveCards([vx(), SAVOR, { ...RH, is_active: false }])
    renderManage()
    await screen.findByText('Card roster')
    keyboardMove('RH Gold', 'ArrowUp')
    expect(reorderCreditCards).toHaveBeenCalledWith([1, 3, 2])
    expect(await screen.findByText('Moved RH Gold')).toBeTruthy()
    expect(rowIds('.roster-table')).toEqual(['1', '3', '2'])
    // Still archived where it now stands: a reorder moves the row and nothing else.
    expect(
      document.querySelector('.roster-table tr[data-reorder-id="3"] .badge')?.textContent,
    ).toBe('Archived')
  })

  it('flashes the moved row, says "Moved Venture X", and the page reloads — the matrix follows', async () => {
    serveCards()
    renderManage()
    await screen.findByText('Card roster')
    keyboardMove('Venture X', 'ArrowDown')
    expect(await screen.findByText('Moved Venture X')).toBeTruthy()
    expect(
      document.querySelector('.roster-table tr[data-reorder-id="1"]')?.hasAttribute('data-reorder-saved'),
    ).toBe(true)
    // The mount's fetch, then the reload the save asked for.
    expect(fetchCreditCards).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(grip('RH Gold').getAttribute('aria-disabled')).toBeNull())
    expect(rowIds('.roster-table')).toEqual(['2', '1', '3'])
    // The matrix reads the page's list, so its columns follow the new order by construction.
    fireEvent.click(screen.getByRole('tab', { name: 'Rewards' }))
    expect([...document.querySelectorAll('[id^="card-col-"]')].map((button) => button.id)).toEqual(
      ['card-col-2', 'card-col-1', 'card-col-3'],
    )
  })

  it('keeps the grips focusable but inert while any request of the roster is in flight', async () => {
    serveCards()
    // An archive that never settles: the roster stays busy for the rest of the test.
    vi.mocked(updateCreditCard).mockReturnValueOnce(new Promise<never>(() => {}))
    renderManage()
    await screen.findByText('Card roster')
    fireEvent.click(screen.getByRole('button', { name: 'Archive RH Gold' }))
    const handle = grip('SavorOne') as HTMLButtonElement
    expect(handle.getAttribute('aria-disabled')).toBe('true')
    expect(handle.disabled).toBe(false)
    handle.focus()
    fireEvent.keyDown(handle, { key: ' ' })
    expect(handle.getAttribute('aria-pressed')).toBeNull()
    expect(reorderCreditCards).not.toHaveBeenCalled()
  })

  it('never lets a reload that lands mid-save show the old order over the dropped one', async () => {
    serveCards()
    let answer: (cards: CreditCardOut[]) => void = () => {}
    vi.mocked(reorderCreditCards).mockReturnValueOnce(
      new Promise<CreditCardOut[]>((resolve) => {
        answer = resolve
      }),
    )
    const hidden = { ...CATEGORIES[2], is_active: false }
    vi.mocked(updateRewardCategory).mockResolvedValue(hidden)
    renderManage()
    await screen.findByText('Card roster')
    keyboardMove('Venture X', 'ArrowDown')
    // Another panel's save reloads the page mid-flight: a fresh card list, still in the old
    // order (the server has not moved it yet), beside the change that panel made.
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR, RH])
    vi.mocked(fetchRewardCategories).mockResolvedValue([CATEGORIES[0], CATEGORIES[1], hidden])
    fireEvent.click(screen.getByRole('button', { name: 'Hide Rent' }))
    await screen.findByRole('button', { name: 'Show Rent' })
    // Hide is optimistic now. Wait for the reload this test is about, not its early label.
    await waitFor(() => expect(getSnapshot<{ categories: RewardCategoryOut[] }>('credit-cards')?.categories.find((row) => row.id === 12)?.is_active).toBe(false))
    expect(rowIds('.roster-table')).toEqual(['2', '1', '3'])
    // The PUT answers: the server's order stands until the page's next fetch.
    await act(async () => {
      answer([{ ...SAVOR, sort_order: 0 }, { ...vx(), sort_order: 1 }, { ...RH, sort_order: 2 }])
    })
    expect(rowIds('.roster-table')).toEqual(['2', '1', '3'])
  })
})

describe('CreditCardsPage — the card roster: Undo, and a save that fails (spec §7, §8.1, §8.3)', () => {
  beforeEach(() => {
    vi.mocked(reorderCreditCards).mockReset()
  })

  it('Undo re-sends the order that stood before the drop, shows it and says so', async () => {
    serveCards()
    renderManage()
    await screen.findByText('Card roster')
    keyboardMove('Venture X', 'ArrowDown')
    await screen.findByText('Moved Venture X')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Order restored')).toBeTruthy()
    expect(vi.mocked(reorderCreditCards).mock.calls).toEqual([[[2, 1, 3]], [[1, 2, 3]]])
    // The server's answer shows at once, and the page reloads behind it.
    expect(rowIds('.roster-table')).toEqual(['1', '2', '3'])
    expect(fetchCreditCards).toHaveBeenCalledTimes(3)
  })

  // Lane R3's browser find, as for Categories & weights: the drop's reload never lands and the
  // Undo's returns exactly what the page first loaded, which the page skips as already shown.
  it('drop → Undo → drag again saves the order the user sees, even when the page skips an identical reload', async () => {
    serveCards()
    renderManage()
    await screen.findByText('Card roster')
    const firstLoad = getSnapshot('credit-cards')
    // The drop's reload never lands …
    vi.mocked(fetchCreditCards).mockReturnValueOnce(new Promise<never>(() => {}))
    keyboardMove('Venture X', 'ArrowDown')
    await screen.findByText('Moved Venture X')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('Order restored')
    // … and the Undo's lands with the rows of the first load, so the page keeps its props.
    await waitFor(() => expect(getSnapshot('credit-cards')).not.toBe(firstLoad))
    expect(JSON.stringify(getSnapshot('credit-cards'))).toBe(JSON.stringify(firstLoad))
    await waitFor(() => expect(grip('RH Gold').getAttribute('aria-disabled')).toBeNull())
    expect(rowIds('.roster-table')).toEqual(['1', '2', '3'])
    keyboardMove('RH Gold', 'ArrowUp')
    expect(reorderCreditCards).toHaveBeenLastCalledWith([1, 3, 2])
  })

  // …and no saved order outlives a reload that returns the first load's rows: every reorder
  // PUT drops the page's snapshot (api() → invalidateForMutation), so the reload always hands
  // the roster fresh rows. Here another tab puts the old order back before this tab reloads.
  it("retires the saved order on the next reload even when it returns the first load's rows (another tab put them back)", async () => {
    let stored = [vx(), SAVOR, RH]
    vi.mocked(fetchCreditCards).mockImplementation(async () => stored.map((card) => ({ ...card })))
    vi.mocked(reorderCreditCards).mockImplementation(async (ids) => {
      const byId = new Map(stored.map((card) => [card.id, card]))
      const answer = ids.flatMap((id, index) => {
        const card = byId.get(id)
        return card === undefined ? [] : [{ ...card, sort_order: index }]
      })
      stored = [vx(), SAVOR, RH] // the other tab's order, back where it was
      invalidateForMutation('/credit-cards/order')
      return answer
    })
    renderManage()
    await screen.findByText('Card roster')
    keyboardMove('Venture X', 'ArrowDown')
    await screen.findByText('Moved Venture X')
    await waitFor(() => expect(rowIds('.roster-table')).toEqual(['1', '2', '3']))
    await waitFor(() => expect(grip('RH Gold').getAttribute('aria-disabled')).toBeNull())
    keyboardMove('RH Gold', 'ArrowUp')
    expect(reorderCreditCards).toHaveBeenLastCalledWith([1, 3, 2])
  })

  it.each([
    { status: 500, detail: 'Internal Server Error', reason: 'the server had a problem (HTTP 500)' },
    // A server sentence that brings its own stop: ours closes it, once.
    { status: 422, detail: 'ids lists 3 more than once.', reason: 'ids lists 3 more than once' },
  ])('puts the rows back, keeps the grip focused and says why ($status)', async ({ status, detail, reason }) => {
    serveCards()
    vi.mocked(reorderCreditCards).mockRejectedValueOnce(new ApiError(detail, status))
    renderManage()
    await screen.findByText('Card roster')
    keyboardMove('RH Gold', 'ArrowUp')
    expect(
      await screen.findByText(
        `Couldn't save the new order — ${reason}. The list is back to how it was.`,
      ),
    ).toBeTruthy()
    expect(rowIds('.roster-table')).toEqual(['1', '2', '3'])
    expect(document.activeElement).toBe(grip('RH Gold'))
    expect(fetchCreditCards).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it("shows a stale roster's server sentence, puts the rows back and reloads (409)", async () => {
    serveCards()
    vi.mocked(reorderCreditCards).mockRejectedValueOnce(new ApiError(STALE_CARDS, 409))
    renderManage()
    await screen.findByText('Card roster')
    keyboardMove('Venture X', 'ArrowDown')
    expect(await screen.findByText(STALE_CARDS)).toBeTruthy()
    expect(rowIds('.roster-table')).toEqual(['1', '2', '3'])
    expect(fetchCreditCards).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/Couldn't save the new order/)).toBeNull()
  })

  it.each([
    {
      status: 500,
      detail: 'Internal Server Error',
      text: "Couldn't undo the move — the server had a problem (HTTP 500).",
      fetches: 2,
    },
    { status: 409, detail: STALE_CARDS, text: STALE_CARDS, fetches: 3 },
    // Any refusal of the server's is its own sentence, verbatim (spec §8.1).
    { status: 422, detail: 'ids lists 1 more than once.', text: 'ids lists 1 more than once.', fetches: 2 },
  ])('says why an Undo was refused ($status), reloading a stale roster', async ({ status, detail, text, fetches }) => {
    serveCards()
    renderManage()
    await screen.findByText('Card roster')
    keyboardMove('Venture X', 'ArrowDown')
    await screen.findByText('Moved Venture X')
    vi.mocked(reorderCreditCards).mockRejectedValueOnce(new ApiError(detail, status))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText(text)).toBeTruthy()
    expect(fetchCreditCards).toHaveBeenCalledTimes(fetches)
  })
})

describe('CreditCardsPage — the card roster: the rows and the form around a drag', () => {
  beforeEach(() => {
    vi.mocked(reorderCreditCards).mockReset()
  })

  it("shuts the rows' own buttons while a row is lifted; Escape opens them again and saves nothing", async () => {
    serveCards()
    renderManage()
    await screen.findByText('Card roster')
    const rowButtons = () =>
      ['Venture X', 'SavorOne', 'RH Gold'].flatMap((name) =>
        [`Edit ${name}`, `Archive ${name}`, `Delete ${name}`].map(
          (label) => screen.getByRole('button', { name: label }) as HTMLButtonElement,
        ),
      )
    grip('SavorOne').focus()
    fireEvent.keyDown(grip('SavorOne'), { key: ' ' })
    expect(rowButtons().every((button) => button.getAttribute('aria-disabled') === 'true')).toBe(true)
    fireEvent.keyDown(grip('SavorOne'), { key: 'Escape' })
    expect(rowButtons().every((button) => button.getAttribute('aria-disabled') !== 'true')).toBe(true)
    expect(reorderCreditCards).not.toHaveBeenCalled()
  })

  it("an edit after a reorder sends the card's renumbered sort_order, never the one it loaded with", async () => {
    serveCards()
    vi.mocked(updateCreditCard).mockResolvedValue(vx())
    renderManage()
    await screen.findByText('Card roster')
    // The page's reload never lands: only the PUT's own answer knows the new numbers.
    vi.mocked(fetchCreditCards).mockReturnValue(new Promise<never>(() => {}))
    keyboardMove('Venture X', 'ArrowDown')
    await screen.findByText('Moved Venture X')
    await waitFor(() => expect(grip('RH Gold').getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Edit Venture X' }))
    // An Edit opens the form in its dialog (2026-12-09 dialog surfaces spec §4 #4).
    expect(dialogOf('Edit card')).toBeTruthy()
    expect(rosterForm().hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Card notes'), { target: { value: 'Updated after reorder' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save card' }))
    await waitFor(() => expect(updateCreditCard).toHaveBeenCalledTimes(1))
    // Venture X loaded as 0 and now stands second, renumbered 1 by the server. The full-replace
    // PATCH still names a position (spec §7), and a stale 0 would tie SavorOne's new 0.
    expect(vi.mocked(updateCreditCard).mock.calls[0]).toEqual([
      1,
      expect.objectContaining({ sort_order: 1 }),
    ])
  })
})

// Lane R3's code-quality review, applied to the roster as to Categories & weights above.
describe('CreditCardsPage — the card roster: late answers and overlapping requests (lane R3 review)', () => {
  /** The cards in `ids` order, renumbered as lane R1's route answers them. */
  const cardsIn = (ids: number[]): CreditCardOut[] =>
    ids.flatMap((id, index) =>
      [vx(), SAVOR, RH]
        .filter((card) => card.id === id)
        .map((card) => ({ ...card, sort_order: index })),
    )

  beforeEach(() => {
    vi.mocked(reorderCreditCards).mockReset()
  })

  it("reloads through the latest render's onChanged — a save, its Undo and a delete's Undo that answer late", async () => {
    const onChanged = [vi.fn(), vi.fn(), vi.fn(), vi.fn()]
    let answer: (cards: CreditCardOut[]) => void = () => {}
    vi.mocked(reorderCreditCards)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve
          }),
      )
      .mockImplementationOnce(async (ids) => cardsIn(ids))
    vi.mocked(deleteCreditCard).mockResolvedValue({ batchId: 'delete-batch' })
    vi.mocked(createCreditCard).mockResolvedValue(RH)
    const rerenderWith = renderCardsPanel(onChanged[0])
    keyboardMove('Venture X', 'ArrowDown')
    // The page renders again while the PUT is out, handing down a new onChanged.
    rerenderWith(onChanged[1])
    await act(async () => answer(cardsIn([2, 1, 3])))
    // The toast's Undo is clicked after yet another render.
    rerenderWith(onChanged[2])
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await screen.findByText('Order restored')
    // A delete (reloading through the render it was clicked in), then its Undo after another.
    fireEvent.click(screen.getByRole('button', { name: 'Delete RH Gold' }))
    const deleted = (await screen.findByText('Deleted RH Gold')).closest('.toast') as HTMLElement
    rerenderWith(onChanged[3])
    fireEvent.click(within(deleted).getByRole('button', { name: 'Undo' }))
    await screen.findByText('Restored RH Gold')
    expect(onChanged.map((callback) => callback.mock.calls.length)).toEqual([0, 1, 2, 1])
  })

  it("keeps the grips parked until every request is back — a drop's Undo clicked while a later drop's save is out", async () => {
    serveCards()
    renderManage()
    await screen.findByText('Card roster')
    keyboardMove('Venture X', 'ArrowDown') // drop A, answered at once
    await screen.findByText('Moved Venture X')
    await waitFor(() => expect(grip('RH Gold').getAttribute('aria-disabled')).toBeNull())
    let answerDrop: (cards: CreditCardOut[]) => void = () => {}
    let answerUndo: (cards: CreditCardOut[]) => void = () => {}
    vi.mocked(reorderCreditCards)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerDrop = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerUndo = resolve
          }),
      )
    keyboardMove('RH Gold', 'ArrowUp') // drop B, left out
    fireEvent.click(screen.getByRole('button', { name: 'Undo' })) // A's Undo, left out too
    expect(vi.mocked(reorderCreditCards).mock.calls.slice(1)).toEqual([[[2, 3, 1]], [[1, 2, 3]]])
    await act(async () => answerDrop(cardsIn([2, 3, 1])))
    // B is back and A's Undo is not: the grips stay parked.
    expect(grip('RH Gold').getAttribute('aria-disabled')).toBe('true')
    await act(async () => answerUndo(cardsIn([1, 2, 3])))
    await waitFor(() => expect(grip('RH Gold').getAttribute('aria-disabled')).toBeNull())
    expect(rowIds('.roster-table')).toEqual(['1', '2', '3'])
  })

  it("a throw in the save's success path is a bug on the console, never 'The list is back to how it was.'", async () => {
    const rejections = collectRejections()
    serveCards()
    renderManage()
    await screen.findByText('Card roster')
    // The page's reload throws before it returns a promise: a synchronous throw inside the
    // success handler, with the saved order already on screen.
    vi.mocked(fetchCreditCards).mockImplementationOnce(() => {
      throw new Error('the reload threw')
    })
    keyboardMove('Venture X', 'ArrowDown')
    await waitFor(() => expect(rejections).toHaveLength(1))
    expect(rejections[0]).toEqual(new Error('the reload threw'))
    expect(rowIds('.roster-table')).toEqual(['2', '1', '3'])
    expect(screen.queryByText(/Couldn't save the new order/)).toBeNull()
    // The request is back whatever its success path did: the grips wake.
    await waitFor(() => expect(grip('RH Gold').getAttribute('aria-disabled')).toBeNull())
  })

  it("a throw in the Undo's success path is a bug on the console, never \"Couldn't undo the move\"", async () => {
    const rejections = collectRejections()
    serveCards()
    renderManage()
    await screen.findByText('Card roster')
    keyboardMove('Venture X', 'ArrowDown')
    await screen.findByText('Moved Venture X')
    vi.mocked(fetchCreditCards).mockImplementationOnce(() => {
      throw new Error('the reload threw')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(rejections).toHaveLength(1))
    expect(rowIds('.roster-table')).toEqual(['1', '2', '3'])
    expect(screen.queryByText(/Couldn't undo the move/)).toBeNull()
  })
})

// Found by the lane's Edge check (Task 11, step f): the drop's reload was still out when the
// Undo's reload landed — its /net-worth/accounts answered last — and CreditCardsPage.load let
// that older answer overwrite the newer one. The roster showed the dropped order over a server
// that held the restored one, and the next drag saved it. One load feeds both lists, so the
// roster pins it for Categories & weights too.
describe('CreditCardsPage — an older reload never overwrites a newer one (the lane R5 browser check)', () => {
  beforeEach(() => {
    vi.mocked(reorderCreditCards).mockReset()
  })

  it("drop → Undo while the drop's reload is still out: when it answers last, the restored order stays and the next drag saves it", async () => {
    serveCards()
    renderManage()
    await screen.findByText('Card roster')
    const firstLoad = getSnapshot('credit-cards')
    // The drop's reload reads the list the drop saved, and answers only after the Undo's.
    let answerDropReload: (cards: CreditCardOut[]) => void = () => {}
    vi.mocked(fetchCreditCards).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerDropReload = resolve
        }),
    )
    keyboardMove('Venture X', 'ArrowDown')
    await screen.findByText('Moved Venture X')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('Order restored')
    // The Undo's reload has landed …
    await waitFor(() => expect(getSnapshot('credit-cards')).not.toBe(firstLoad))
    // … and now the drop's answers, with the order the drop saved.
    await act(async () => {
      answerDropReload([
        { ...SAVOR, sort_order: 0 },
        { ...vx(), sort_order: 1 },
        { ...RH, sort_order: 2 },
      ])
    })
    expect(rowIds('.roster-table')).toEqual(['1', '2', '3'])
    await waitFor(() => expect(grip('RH Gold').getAttribute('aria-disabled')).toBeNull())
    keyboardMove('RH Gold', 'ArrowUp')
    expect(reorderCreditCards).toHaveBeenLastCalledWith([1, 3, 2])
  })
})

// Lane R5's review, item 3: a superseded load neither reports its failure nor lifts the page's
// revalidation dim — only the newest load speaks.
describe('CreditCardsPage — loads that overtake each other (lane R5 review)', () => {
  it('an older load that fails after a newer one landed shows no error', async () => {
    setSnapshot('credit-cards', snapshotFixture())
    let failMount: (err: Error) => void = () => {}
    vi.mocked(fetchCreditCards).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          failMount = reject
        }),
    )
    vi.mocked(updateRewardCategory).mockResolvedValue({ ...CATEGORIES[2], is_active: false })
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Categories & weights')
    const seeded = getSnapshot('credit-cards')
    // A panel's save reloads the page while the mount's load is still out, and that newer load
    // lands first …
    fireEvent.click(screen.getByRole('button', { name: 'Hide Rent' }))
    await waitFor(() => expect(getSnapshot('credit-cards')).not.toBe(seeded))
    // … then the mount's load fails.
    await act(async () => failMount(new Error('the old request timed out')))
    expect(screen.queryByText(/Showing earlier data/)).toBeNull()
    expect(screen.queryByText(/the old request timed out/)).toBeNull()
  })

  it('keeps the revalidation dim up until the newest load lands — an older one settling first does not lift it', async () => {
    setSnapshot('credit-cards', snapshotFixture())
    let answerMount: (cards: CreditCardOut[]) => void = () => {}
    let answerNewer: (cards: CreditCardOut[]) => void = () => {}
    vi.mocked(fetchCreditCards)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerMount = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerNewer = resolve
          }),
      )
    vi.mocked(updateRewardCategory).mockResolvedValue({ ...CATEGORIES[2], is_active: false })
    const { container } = renderPage('/credit-cards?section=manage')
    await screen.findByText('Categories & weights')
    // The seeded paint revalidates under the house dim.
    expect(container.querySelector('.loading-dim.is-loading')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Hide Rent' }))
    await waitFor(() => expect(fetchCreditCards).toHaveBeenCalledTimes(2))
    // The mount's load answers after the newer one started: it is superseded, and the dim stays.
    await act(async () => answerMount([vx(), SAVOR, RH]))
    expect(container.querySelector('.loading-dim.is-loading')).not.toBeNull()
    await act(async () => answerNewer([vx(), SAVOR, RH]))
    await waitFor(() => expect(container.querySelector('.loading-dim.is-loading')).toBeNull())
  })
})

describe('Polish L7 — roster feedback', () => {
  it.each([
    ['RH Gold', 'Annual fee', 'Save card', '-1'],
    ['Rent', 'Annual spend override', 'Save category', '-1'],
  ])('focuses the named invalid field in the %s editor', async (name, label, save, invalid) => {
    onTestFinished(installRealisticFocus())
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: `Edit ${name}` }))
    const field = screen.getByLabelText(label)
    // An Edit opens its form in a dialog (2026-12-09 dialog surfaces spec §4 #4–#5).
    expect(field.closest('form')?.hidden).toBe(false)
    expect(field.closest('[role="dialog"]')).not.toBeNull()
    fireEvent.change(field, { target: { value: invalid } })
    const button = screen.getByRole('button', { name: save })
    button.focus()
    fireEvent.click(button)
    expect(document.activeElement).toBe(field)
  })

  it.each([
    ['RH Gold', 'Card name', 'Save card'],
    ['Rent', 'Category name', 'Save category'],
  ])('reveals the %s editor and returns focus on Escape', async (name, label, save) => {
    onTestFinished(installRealisticFocus())
    renderManage()
    const edit = await screen.findByRole('button', { name: `Edit ${name}` })
    fireEvent.click(edit)
    const input = screen.getByLabelText(label)
    // An Edit opens its form in a dialog (2026-12-09 dialog surfaces spec §4 #4–#5).
    expect(input.closest('form')?.hidden).toBe(false)
    expect(input.closest('[role="dialog"]')).not.toBeNull()
    expect(document.activeElement).toBe(input)
    expect(edit.closest('tr')?.getAttribute('aria-current')).toBe('true')
    expect(screen.getByRole('button', { name: save }).getAttribute('aria-disabled')).toBe('true')
    // The provider's Escape is the edit's Cancel: the dialog closes with the edit, and the caret lands
    // on the row's Edit once the page under it is live again.
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(document.activeElement).toBe(edit)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(input.closest('form')?.hidden).toBe(true)
    expect(screen.queryByRole('button', { name: save })).toBeNull()
  })

  it('deletes and restores the original card through its batch, without re-creating anything', async () => {
    vi.mocked(deleteCreditCard).mockResolvedValue({ batchId: 'card-delete' })
    vi.mocked(undoBatch).mockResolvedValue({ batch_id: 'undone', label: 'Restored RH Gold' } as Awaited<ReturnType<typeof undoBatch>>)
    renderManage()
    const button = await screen.findByRole('button', { name: 'Delete RH Gold' })
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR])
    button.focus()
    fireEvent.click(button)
    const undo = await screen.findByRole('button', { name: 'Undo' })
    expect(screen.queryByRole('button', { name: 'Edit RH Gold' })).toBeNull()
    // Delete sits in the row's menu, which a browser cannot focus closed: the caret lands on the
    // neighbour's kebab (2026-12-16 secondary tabs UX spec §3.2) — the last row's neighbour is above it.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for SavorOne' }))
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR, RH])
    fireEvent.click(undo)
    await screen.findByText('Restored RH Gold')
    expect(undoBatch).toHaveBeenCalledWith('card-delete')
    expect(createCreditCard).not.toHaveBeenCalled()
    expect(createCardCredit).not.toHaveBeenCalled()
    const restored = screen.getByRole('button', { name: 'Edit RH Gold' }).closest('tr')
    expect(restored?.hasAttribute('data-flash')).toBe(true)
    // …and an Undo puts it on the restored row's kebab (spec §3.2).
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for RH Gold' }))
  })

  // Quiet rows (2026-12-16 secondary tabs UX spec §3.1, §3.4): the status pill speaks only for the exception.
  it('prints only the Archived pill, and draws the Status column only while a listed card is archived', async () => {
    serveCards()
    renderManage()
    await screen.findByText('Card roster')
    const table = document.querySelector('.roster-table') as HTMLTableElement
    const headers = () => [...table.querySelectorAll('thead th')].map((th) => th.textContent)
    expect(headers()).toEqual(['', 'Card', 'Owner', 'Limit', 'Linked account', 'Auth. users', 'Opened', ''])
    expect(within(table).queryByText('Active')).toBeNull()
    cleanup()
    clearSnapshots()

    serveCards([vx(), { ...SAVOR, is_active: false }, RH])
    renderManage()
    await screen.findByText('Card roster')
    const archived = document.querySelector('.roster-table') as HTMLTableElement
    const archivedHeaders = () => [...archived.querySelectorAll('thead th')].map((th) => th.textContent)
    expect(archivedHeaders()).toEqual(['', 'Card', 'Owner', 'Limit', 'Linked account', 'Auth. users', 'Opened', 'Status', ''])
    const status = (id: number) => archived.querySelector(`tr[data-reorder-id="${id}"]`)?.children[7]?.textContent
    expect(status(2)).toBe('Archived')
    expect(status(1)).toBe('')
    expect(within(archived).queryByText('Active')).toBeNull()
    // Hiding the archived cards leaves every listed card active: the column goes with them.
    fireEvent.click(screen.getByRole('button', { name: 'Hide archived (1)' }))
    expect(archivedHeaders()).toEqual(['', 'Card', 'Owner', 'Limit', 'Linked account', 'Auth. users', 'Opened', ''])
  })

  it('arranges each card as Edit, then Archive / Unarchive and Delete in the row’s menu, Delete last (spec §3.4)', async () => {
    serveCards()
    renderManage()
    await screen.findByText('Card roster')
    const menu = screen.getByRole('group', { name: 'More actions for SavorOne' })
    expect([...menu.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual([
      'Archive SavorOne',
      'Delete SavorOne',
    ])
    const more = screen.getByRole('button', { name: 'More actions for SavorOne' })
    expect(more.getAttribute('popovertarget')).toBe(menu.id)
    expect(screen.getByRole('button', { name: 'Edit SavorOne' }).nextElementSibling).toBe(more)
    expect(document.querySelector('.roster-more, .roster-popover, .roster-actions')).toBeNull()
  })
})

describe('Polish L7 — card details', () => {
  it('keeps credit validation under the credit form and clears it on input', async () => {
    renderPage('/credit-cards?card=venture-x')
    await screen.findByLabelText('Credit label')
    fireEvent.change(screen.getByLabelText('Credit label'), { target: { value: 'New credit' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add credit' }))
    const error = await screen.findByText('Credit label and annual value are required')
    expect(error.closest('.credit-add')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Credit annual value'), { target: { value: '80' } })
    expect(screen.queryByText('Credit label and annual value are required')).toBeNull()
  })

  it.each([
    ['the $300 travel credit credit', 'credit-delete', 'credits'],
    ['the 2023-05-12 limit event', 'limit-delete', 'limit_events'],
  ] as const)('restores %s using the exact deletion batch', async (name, batch, collection) => {
    vi.mocked(deleteCardCredit).mockResolvedValue({ batchId: batch })
    vi.mocked(deleteLimitEvent).mockResolvedValue({ batchId: batch })
    render(<MemoryRouter initialEntries={['/credit-cards?card=venture-x']}><ToastProvider><CreditCardsPage /></ToastProvider></MemoryRouter>)
    const button = await screen.findByRole('button', { name: `Delete ${name}` })
    vi.mocked(fetchCreditCards).mockResolvedValue([vx({ [collection]: [] }), SAVOR, RH])
    button.focus()
    fireEvent.click(button)
    const undo = await screen.findByRole('button', { name: 'Undo' })
    expect(document.activeElement).not.toBe(document.body)
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR, RH])
    fireEvent.click(undo)
    await screen.findByText(`Restored ${name}`)
    expect(undoBatch).toHaveBeenCalledWith(batch)
    expect(createCardCredit).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(document.body)
  })
})

describe('CreditCardsPage — the card roster: the list first, the form in a dialog (2026-12-09 dialog surfaces spec §4 #4, §3.3, §10)', () => {
  withRealisticFocus()

  /** A card the add tests save: the server answers it, and the reload after the save lists it last. */
  const BLUE_CASH: CreditCardOut = { ...SAVOR, id: 4, name: 'Blue Cash', slug: 'blue-cash', sort_order: 3 }

  it('puts the roster first and a "+ New card" slot under it; the form waits closed in the dialog holder', async () => {
    renderManage()
    await screen.findByText('Card roster')
    noDialog()
    const form = rosterForm()
    // Mounted from the start and never in the page (keepMounted): parked in the provider's holder with
    // its own `hidden` kept (review decision C7). The dialog is its frame, so the raised inset's is gone.
    expect(form.hidden).toBe(true)
    expect(parked(form)).toBe(true)
    expect(form.className).toBe('roster-form form-inset')
    const add = slot('+ New card')
    expect([...add.classList]).toEqual(['button', 'form-add'])
    expect(add.parentElement?.hidden).toBe(false)
    expect(add.getAttribute('aria-haspopup')).toBe('dialog')
    // The nudge belongs to the list it counts, so it stays under the table, above the slot.
    expectInDocumentOrder(
      document.querySelector('.roster-table')!,
      screen.getByText(/2 active cards have no opened date/),
      add,
    )
  })

  it('waits for the roster to load: nothing opens while the cards are still on their way', () => {
    vi.mocked(fetchCreditCards).mockReturnValue(new Promise<never>(() => {}))
    renderManage()
    expect(document.querySelector('form.roster-form')).toBeNull()
    expect(screen.queryByRole('button', { name: '+ New card', hidden: true })).toBeNull()
    noDialog()
  })

  it('opens from the slot as the large "New card" dialog, the caret in Card name, the slot staying in place', async () => {
    renderManage()
    await screen.findByText('Card roster')
    const form = openDialog('card')
    const dialog = dialogOf('New card')
    expect(dialog.className).toBe('dialog dialog-l')
    // Add mode names no row: the inset head showed its title alone, so the dialog has no subtitle.
    expect(dialog.querySelector('.dialog-subtitle')).toBeNull()
    expect(form.hidden).toBe(false)
    expect(form.closest('.dialog-body')?.closest('[role="dialog"]')).toBe(dialog)
    expect(document.activeElement).toBe(screen.getByLabelText('Card name'))
    // The slot no longer hides while its form shows: the caret comes back to it on Close (spec §3.3).
    expect(slot('+ New card').parentElement?.hidden).toBe(false)
    // The page under the dialog is inert.
    expect(slot('+ New card').closest('[inert]')).not.toBeNull()
  })

  it('groups the nine fields in the order they are typed: Card & rewards, Holders & account, then the notes across', async () => {
    renderManage()
    await screen.findByText('Card roster')
    const form = openDialog('card')
    const groups = [...form.querySelectorAll(':scope > .form-group')]
    expect(groups.map((group) => group.tagName)).toEqual(['FIELDSET', 'FIELDSET', 'DIV'])
    expect(groups.map((group) => group.querySelector(':scope > legend.form-group-title')?.textContent ?? null)).toEqual([
      'Card & rewards',
      'Holders & account',
      null,
    ])
    const fields = (group: Element) => [...group.querySelectorAll(':scope > .form-fields > label.form-field')].map(labelWords)
    expect(fields(groups[0])).toEqual(['Card name', 'Annual fee', 'Rewards currency', 'Point value (¢)'])
    expect(fields(groups[1])).toEqual(['Owner', 'Authorized users', 'Opened', 'Linked liability account'])
    expect(fields(groups[2])).toEqual(['Card notes'])
    expect(groups[2].querySelector('label')?.className).toBe('form-field form-field-wide')
    // Grouping adds boundaries only: the boxes run in today's order, the name box first.
    expect([...form.querySelectorAll('label')].map(labelWords)).toEqual([
      'Card name', 'Annual fee', 'Rewards currency', 'Point value (¢)',
      'Owner', 'Authorized users', 'Opened', 'Linked liability account', 'Card notes',
    ])
    expect(form.querySelector('input')?.id).toBe('card-name')
  })

  it('keeps the submit, Cancel and the status in the foot — the buttons first — and offers Close only while adding', async () => {
    renderManage()
    await screen.findByText('Card roster')
    const form = openDialog('card')
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    expect(form.lastElementChild).toBe(foot)
    expect(within(foot).getByRole('button', { name: 'Add card' }).getAttribute('type')).toBe('submit')
    const close = within(foot).getByRole('button', { name: 'Close the new card form' })
    // The house button, quiet the BusyButton way while a save runs (the foundation, 63fc02fc).
    expect(close.className).toBe('button busy-button')
    expect(close.getAttribute('type')).toBe('button')
    // The order in every form (spec §1.4): the submit, Cancel (edit mode), Close (add mode), Discard draft
    // while the add holds a draft (2026-12-09 dialog polish spec §5), then the status text — "Unsaved
    // changes", or a failure's sentence in its place.
    expect(footOrder(foot)).toEqual(['Add card', 'Close the new card form'])
    fireEvent.change(screen.getByLabelText('Authorized users'), { target: { value: 'Pat' } })
    expect(footOrder(foot)).toEqual(['Add card', 'Close the new card form', 'Discard draft — new card', 'Unsaved changes'])
    fireEvent.click(within(foot).getByRole('button', { name: 'Add card' }))
    expect(footOrder(foot)).toEqual(['Add card', 'Close the new card form', 'Discard draft — new card', 'Card name is required'])
    // A row's Edit sits under the open add, in the inert page: the add is put away first.
    fireEvent.click(close)
    fireEvent.click(screen.getByRole('button', { name: 'Edit SavorOne' }))
    expect(footOrder(foot)).toEqual(['Save card', 'Cancel the card edit'])
    fireEvent.change(screen.getByLabelText('Card notes'), { target: { value: 'Dining card' } })
    expect(footOrder(foot)).toEqual(['Save card', 'Cancel the card edit', 'Unsaved changes'])
  })

  it('closes on Close with the draft kept, the caret back on the slot that now says so — the same form, parked', async () => {
    renderManage()
    await screen.findByText('Card roster')
    const form = openDialog('card')
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Draft card' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Close the new card form' }))
    noDialog()
    // Never unmounted (keepMounted): the same form waits in the holder with its draft as typed.
    expect(rosterForm()).toBe(form)
    expect(form.hidden).toBe(true)
    expect(parked(form)).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card · draft kept'))
    fireEvent.click(slot('+ New card · draft kept'))
    expect(dialogOf('New card')).toBeTruthy()
    expect((screen.getByLabelText('Card name') as HTMLInputElement).value).toBe('Draft card')
  })

  it.each([
    ['Escape', () => escape()],
    ['the dialog’s ×', () => fireEvent.click(dialogX('New card'))],
  ])('closes on %s while adding, the way Close does', async (_how, press) => {
    renderManage()
    await screen.findByText('Card roster')
    openDialog('card')
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Draft card' } })
    press()
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card · draft kept'))
  })

  // 2026-12-09 dialog polish D33, replacing D6: the dim closes a form as Escape does; an add keeps its draft.
  it('closes on a click outside while adding, the way Close does, the draft kept (D33)', async () => {
    renderManage()
    await screen.findByText('Card roster')
    openDialog('card')
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Draft card' } })
    pressBackdrop()
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card · draft kept'))
    expect((screen.getByLabelText('Card name') as HTMLInputElement).value).toBe('Draft card')
  })

  it('holds Close, × and Escape while the add is out; once it lands the dialog closes and the saved row takes the caret, flashed (D15)', async () => {
    // The POST is held, so the save is still out while Close, × and Escape are tried (spec §3.3).
    let answer: (card: CreditCardOut) => void = () => {}
    vi.mocked(createCreditCard).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    renderManage()
    await screen.findByText('Card roster')
    const form = openDialog('card')
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Blue Cash' } })
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    const close = within(foot).getByRole('button', { name: 'Close the new card form' })
    fireEvent.click(within(foot).getByRole('button', { name: 'Add card' }))
    fireEvent.click(close)
    fireEvent.click(dialogX('New card'))
    escape()
    expect(dialogOf('New card')).toBeTruthy()
    expect(form.hidden).toBe(false)
    expect(close.getAttribute('aria-disabled')).toBe('true')
    expect(dialogX('New card').getAttribute('aria-disabled')).toBe('true')
    // The draft's Discard draft (2026-12-09 dialog polish spec §5) holds too, as Close does.
    expect(footOrder(foot)).toEqual(['Add card', 'Close the new card form', 'Discard draft — new card', 'Saving…'])
    // The save's reload lists the new card. Once the save is done the dialog closes by itself (D15),
    // and the saved row — revealed, flashed, its Edit holding the caret — is the confirmation.
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR, RH, BLUE_CASH])
    await act(async () => answer(BLUE_CASH))
    await waitFor(() => noDialog())
    expect(form.hidden).toBe(true)
    const edit = screen.getByRole('button', { name: 'Edit Blue Cash' })
    await waitFor(() => expect(document.activeElement).toBe(edit))
    expect(edit.closest('tr')?.hasAttribute('data-flash')).toBe(true)
    // The form reset with the save: no draft waits behind the slot.
    expect(slot('+ New card')).toBeTruthy()
  })

  it('keeps a refused add open with the refusal in its foot (D15)', async () => {
    vi.mocked(createCreditCard).mockRejectedValueOnce(new ApiError('Internal Server Error', 500))
    renderManage()
    await screen.findByText('Card roster')
    const form = openDialog('card')
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Blue Cash' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    await waitFor(() =>
      expect(footOrder(foot)).toEqual([
        // The refused draft keeps its Discard draft (2026-12-09 dialog polish spec §5).
        'Add card', 'Close the new card form', 'Discard draft — new card', 'the server had a problem (HTTP 500)',
      ]),
    )
    expect(dialogOf('New card')).toBeTruthy()
    expect(form.hidden).toBe(false)
    expect((screen.getByLabelText('Card name') as HTMLInputElement).value).toBe('Blue Cash')
    // The hold ends with the save: Close puts the add away again, its draft kept.
    fireEvent.click(within(foot).getByRole('button', { name: 'Close the new card form' }))
    noDialog()
    expect(document.activeElement).toBe(slot('+ New card · draft kept'))
  })

  it('lands an add on its saved row even when the save’s frame comes before the dialog has closed', async () => {
    vi.mocked(createCreditCard).mockResolvedValueOnce(BLUE_CASH)
    renderManage()
    await screen.findByText('Card roster')
    openDialog('card')
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Blue Cash' } })
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR, RH, BLUE_CASH])
    // Every frame runs at once, so the save's landing frame (the submit's requestAnimationFrame) runs
    // inside the save, before its status reaches 'saved': the dialog is still up and the page under it
    // inert. The landing waits for the dialog layer to close, then lands (spec §10.1).
    const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) => {
      frame(performance.now())
      return 0
    })
    onTestFinished(() => frames.mockRestore())
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
    await waitFor(() => noDialog())
    const edit = screen.getByRole('button', { name: 'Edit Blue Cash' })
    await waitFor(() => expect(document.activeElement).toBe(edit))
    expect(edit.closest('tr')?.hasAttribute('data-flash')).toBe(true)
  })

  it('holds the edit’s own Cancel, × and Escape while its save is out, and ends the edit once the save lands', async () => {
    // The PUT is held, so the edit's save is still out while Cancel, × and Escape are tried.
    let answer: (card: CreditCardOut) => void = () => {}
    vi.mocked(updateCreditCard).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit SavorOne' }))
    expect(dialogOf('Edit card')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Card notes'), { target: { value: 'Dining card' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save card' }))
    const cancel = screen.getByRole('button', { name: 'Cancel the card edit' })
    fireEvent.click(cancel)
    fireEvent.click(dialogX('Edit card'))
    escape()
    expect(dialogOf('Edit card')).toBeTruthy()
    expect(rosterForm().hidden).toBe(false)
    expect(cancel.getAttribute('aria-disabled')).toBe('true')
    expect(dialogX('Edit card').getAttribute('aria-disabled')).toBe('true')
    // Once the save answers, the edit ends as it always has: the dialog closes with it, and the saved
    // row's Edit takes the caret.
    await act(async () => answer({ ...SAVOR, notes: 'Dining card' }))
    await waitFor(() => noDialog())
    expect(rosterForm().hidden).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit SavorOne' })))
    expect(updateCreditCard).toHaveBeenCalledTimes(1)
  })

  it('keeps a refused edit open with the refusal in its foot, and lets the edit’s own Cancel end it on that row', async () => {
    vi.mocked(updateCreditCard).mockRejectedValueOnce(new ApiError('Internal Server Error', 500))
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit SavorOne' }))
    fireEvent.change(screen.getByLabelText('Card notes'), { target: { value: 'Dining card' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save card' }))
    const form = rosterForm()
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    // The refusal reads as the panel's own sentence, in the alert that takes the status's place.
    await waitFor(() =>
      expect(footOrder(foot)).toEqual(['Save card', 'Cancel the card edit', 'the server had a problem (HTTP 500)']),
    )
    expect(within(foot).getByRole('alert').textContent).toBe('the server had a problem (HTTP 500)')
    expect(dialogOf('Edit card')).toBeTruthy()
    expect(form.hidden).toBe(false)
    // The hold ends with the save: Cancel is a button again, and it ends the edit on the row's Edit.
    const cancel = within(foot).getByRole('button', { name: 'Cancel the card edit' })
    expect(cancel.hasAttribute('aria-disabled')).toBe(false)
    fireEvent.click(cancel)
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit SavorOne' }))
    expect(updateCreditCard).toHaveBeenCalledTimes(1)
  })

  it('lets a refused edit’s Escape end it on that row', async () => {
    vi.mocked(updateCreditCard).mockRejectedValueOnce(new ApiError('Internal Server Error', 500))
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit SavorOne' }))
    fireEvent.change(screen.getByLabelText('Card notes'), { target: { value: 'Dining card' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save card' }))
    await within(rosterForm()).findByRole('alert')
    expect(dialogOf('Edit card')).toBeTruthy()
    // The provider's Escape is bound for its whole life and reads the dialog's live busy flag: once the
    // refusal has landed, one press ends the edit — after Discard, as the typed notes are unsaved
    // (2026-12-09 dialog polish D35).
    fireEvent.keyDown(screen.getByLabelText('Card notes'), { key: 'Escape' })
    expect(screen.getByRole('alertdialog', { name: 'Discard your changes?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await act(async () => {})
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit SavorOne' }))
  })

  it('opens an Edit as the "Edit card" dialog naming the card; its Cancel and its × end the edit on that row', async () => {
    renderManage()
    const edit = await screen.findByRole('button', { name: 'Edit SavorOne' })
    expect(edit.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(edit)
    const dialog = dialogOf('Edit card')
    expect(dialog.className).toBe('dialog dialog-l')
    // The inset head's mode words are the dialog's subtitle now.
    expect(dialog.querySelector('.dialog-subtitle')?.textContent).toBe('SavorOne')
    expect(rosterForm().hidden).toBe(false)
    expect(document.activeElement).toBe(screen.getByLabelText('Card name'))
    expect(within(rosterForm()).queryByRole('button', { name: 'Close the new card form' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the card edit' }))
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(edit)
    expect(slot('+ New card').parentElement?.hidden).toBe(false)
    // The dialog's × is the edit's own Cancel (spec §3.3): the edit ends on the same row.
    fireEvent.click(edit)
    fireEvent.click(dialogX('Edit card'))
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(edit)
  })

  it('covers the rows while it is open: their Edit and Delete sit in the inert page, so no edit starts under an add and no card is deleted mid-edit (spec §10.3)', async () => {
    renderManage()
    await screen.findByText('Card roster')
    const rowButtons = () => ['Edit SavorOne', 'Delete SavorOne'].map((name) => screen.getByRole('button', { name }))
    const form = openDialog('card')
    expect(rowButtons().every((button) => button.closest('[inert]') !== null)).toBe(true)
    fireEvent.click(within(form).getByRole('button', { name: 'Close the new card form' }))
    expect(rowButtons().every((button) => button.closest('[inert]') === null)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Edit SavorOne' }))
    expect(dialogOf('Edit card')).toBeTruthy()
    expect(rowButtons().every((button) => button.closest('[inert]') !== null)).toBe(true)
  })

  it('never leaves the caret on <body> when an edit is saved: the slot holds it until the saved row’s Edit takes it', async () => {
    vi.mocked(updateCreditCard).mockResolvedValueOnce(SAVOR)
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit SavorOne' }))
    expect(dialogOf('Edit card')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Card notes'), { target: { value: 'Groceries and dining' } })
    // The save's reload is held, so the moment between the edit's end and the saved row's focus stays put.
    let land: (cards: CreditCardOut[]) => void = () => {}
    vi.mocked(fetchCreditCards).mockReturnValue(new Promise((resolve) => { land = resolve }))
    const save = screen.getByRole('button', { name: 'Save card' })
    save.focus()
    fireEvent.click(save)
    await waitFor(() => noDialog())
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card'))
    await act(async () => land([vx(), SAVOR, RH]))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit SavorOne' })))
  })

  it('offers the slot under an empty roster’s note — the form waits for it (D10) — and the first card’s save closes the dialog on its row (D15)', async () => {
    serveCards([])
    vi.mocked(createCreditCard).mockResolvedValueOnce(vx())
    renderManage()
    const note = await screen.findByText('No cards yet — add your first card below.')
    // An empty roster no longer opens its form by itself (D10): the slot stands under the note.
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    const add = slot('+ New card')
    expect(add.parentElement?.hidden).toBe(false)
    expectInDocumentOrder(note, add)
    fireEvent.click(add)
    expect(dialogOf('New card')).toBeTruthy()
    // An add can always be put away now — its Close is there even over an empty roster.
    expect(within(rosterForm()).getByRole('button', { name: 'Close the new card form' })).toBeTruthy()
    vi.mocked(fetchCreditCards).mockResolvedValue([vx()])
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Venture X' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
    const edit = await screen.findByRole('button', { name: 'Edit Venture X' })
    await waitFor(() => noDialog())
    await waitFor(() => expect(document.activeElement).toBe(edit))
  })

  it('points a scope that holds no cards at the slot below', async () => {
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR])
    renderPage('/credit-cards?section=manage&owner=2')
    const note = await screen.findByText('No cards for this owner yet — add one below or select All.')
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    expectInDocumentOrder(note, slot('+ New card'))
  })

  it('calls blur on the field holding the caret before an edit’s reset, and the reset still wins (D16)', async () => {
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit SavorOne' }))
    const fee = screen.getByLabelText('Annual fee') as HTMLInputElement
    fee.focus()
    fireEvent.change(fee, { target: { value: '$95' } })
    const blur = vi.spyOn(HTMLElement.prototype, 'blur')
    onTestFinished(() => blur.mockRestore())
    // A click moves no caret in jsdom: Cancel is pressed with the caret still in Annual fee. The reset
    // calls blur on it first (blurActiveInside), so its figure commits into the edit that is ending. The
    // reset's focus then takes the caret to Card name, inside the live dialog — not the inert page — and
    // a jsdom focus move calls no blur(), so the call on Annual fee is the reset's own.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the card edit' }))
    expect(blur.mock.contexts).toContain(fee)
    noDialog()
    // The reset that follows wins: a new card starts from an empty form.
    fireEvent.click(slot('+ New card'))
    expect((screen.getByLabelText('Annual fee') as HTMLInputElement).value).toBe('')
  })
})

describe('CreditCardsPage — the card roster: the caret never lands in the parked form (2026-12-08 manage tabs redesign spec §1.2; 2026-12-09 dialog surfaces spec D10)', () => {
  withRealisticFocus()

  it('hands the caret to the slot when the last card goes: an empty roster waits for + New card (D10)', async () => {
    vi.mocked(deleteCreditCard).mockResolvedValueOnce({ batchId: 'card-delete' })
    serveCards([vx()])
    renderManage()
    const button = await screen.findByRole('button', { name: 'Delete Venture X' })
    vi.mocked(fetchCreditCards).mockResolvedValue([])
    button.focus()
    fireEvent.click(button)
    await screen.findByRole('button', { name: 'Undo' })
    await waitFor(() => expect(document.activeElement).toBe(slot('+ New card')))
    // The empty roster opens nothing by itself.
    noDialog()
    expect(rosterForm().hidden).toBe(true)
  })

  it('hands the caret to the slot when a deleted card leaves no row in scope to take it', async () => {
    vi.mocked(deleteCreditCard).mockResolvedValueOnce({ batchId: 'card-delete' })
    renderManage('/credit-cards?section=manage&owner=2')
    const button = await screen.findByRole('button', { name: 'Delete RH Gold' })
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR])
    button.focus()
    fireEvent.click(button)
    await screen.findByRole('button', { name: 'Undo' })
    // RH Gold's neighbour, SavorOne, is Ed's — outside Sam's scope, so no row of it is there to take
    // the caret. The form is put away: the slot takes it, never a box in the parked form.
    await waitFor(() => expect(document.activeElement).toBe(slot('+ New card')))
    noDialog()
    expect(rosterForm().hidden).toBe(true)
  })

  it('hands the caret to the slot when an edit ends on a row the scope hides under the open dialog', async () => {
    // The scope chips sit under the dialog's scrim, but a Back/Forward step still rewrites the owner while
    // the dialog is open: the roster renders again on Ed's scope with Sam's card in edit.
    const rerenderOn = renderRosterInDialogs()
    fireEvent.click(screen.getByRole('button', { name: 'Edit RH Gold' }))
    expect(dialogOf('Edit card')).toBeTruthy()
    rerenderOn(1)
    expect(screen.queryByRole('button', { name: 'Edit RH Gold' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the card edit' }))
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card'))
  })

  it('hands the caret to the slot when a saved edit moves its card out of the scope', async () => {
    vi.mocked(updateCreditCard).mockResolvedValueOnce({ ...RH, person_id: 1 })
    renderManage('/credit-cards?section=manage&owner=2')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit RH Gold' }))
    expect(dialogOf('Edit card')).toBeTruthy()
    // Sam's card goes to Ed: once it is saved, Sam's scope holds no row for the caret to go back to.
    fireEvent.change(screen.getByLabelText('Owner', { selector: 'select' }), { target: { value: '1' } })
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR, { ...RH, person_id: 1 }])
    fireEvent.click(screen.getByRole('button', { name: 'Save card' }))
    await screen.findByText('No cards for this owner yet — add one below or select All.')
    // The save's own frame (its focusRow, after the reload) has run once a frame asked for now has.
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card'))
  })
})

describe('CreditCardsPage — the header’s "+ Add card" opens the roster’s dialog (2026-12-08 manage tabs redesign spec §1.6; 2026-12-09 dialog surfaces spec §4 #4, §10.3)', () => {
  withRealisticFocus()

  it('switches to Manage, then opens the "New card" dialog with the caret in Card name; Manage’s own depth is restored under it', async () => {
    // A reader deep in Rewards: switching to Manage restores Manage's own depth (LocalSections), the
    // top on a first visit. Each restore records where the caret stood at that moment. The dialog
    // stands over the page, so it waits for the switch and for no scroll (spec §10.3): it is open
    // before the restore runs, and the restore, under its scrim, leaves the caret where it is.
    const depth = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(600)
    const atRestore: (Element | null)[] = []
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {
      atRestore.push(document.activeElement)
    })
    onTestFinished(() => {
      depth.mockRestore()
      scrollTo.mockRestore()
    })
    renderPage()
    await screen.findByRole('heading', { name: /Rewards matrix/ })
    const header = screen.getByRole('button', { name: '+ Add card' })
    expect(header.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(header)
    const name = screen.getByLabelText('Card name')
    await waitFor(() => expect(document.activeElement).toBe(name))
    expect(dialogOf('New card')).toBeTruthy()
    expect(rosterForm().hidden).toBe(false)
    expect(screen.getByTestId('location').textContent).toContain('section=manage')
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' }))
    // The caret was in the name box already when the restore scrolled the page, and it stays there.
    expect(atRestore).toHaveLength(1)
    expect(atRestore[0]).toBe(name)
    expect(document.activeElement).toBe(name)
    expect(dialogOf('New card')).toBeTruthy()
  })

  it('waits for the switch when Manage was visited before and stays mounted: the Manage tab is selected as the caret lands in Card name', async () => {
    renderPage()
    await screen.findByRole('heading', { name: /Rewards matrix/ })
    // A visit to Manage, and back: its panel stays mounted under Rewards, hidden, so the roster's handle
    // is attached before the press — only the wait for the switch keeps the dialog from opening over
    // Rewards.
    fireEvent.click(screen.getByRole('tab', { name: 'Manage' }))
    await screen.findByRole('heading', { name: /Card roster/ })
    fireEvent.click(screen.getByRole('tab', { name: 'Rewards' }))
    expect(screen.queryByRole('heading', { name: /Card roster/ })).toBeNull()
    expect(parked(rosterForm())).toBe(true)
    const manage = screen.getByRole('tab', { name: 'Manage' })
    expect(manage.getAttribute('aria-selected')).toBe('false')
    // What the Manage tab says at each moment the caret arrives in Card name.
    const name = screen.getByLabelText('Card name')
    const selectedAsCaretLands: (string | null)[] = []
    name.addEventListener('focus', () => selectedAsCaretLands.push(manage.getAttribute('aria-selected')))
    fireEvent.click(screen.getByRole('button', { name: '+ Add card' }))
    await waitFor(() => expect(document.activeElement).toBe(name))
    expect(selectedAsCaretLands).toEqual(['true'])
    expect(manage.isConnected).toBe(true)
    expect(dialogOf('New card')).toBeTruthy()
  })

  it('opens the dialog when Manage is already the view, and hands the caret to the "+ New card" slot when it closes (D9)', async () => {
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Card roster')
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    const header = screen.getByRole('button', { name: '+ Add card' })
    header.focus()
    fireEvent.click(header)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Card name')))
    expect(dialogOf('New card')).toBeTruthy()
    expect(rosterForm().hidden).toBe(false)
    // The form lives under the roster, so its slot — not the header — is where the caret comes back.
    escape()
    noDialog()
    expect(document.activeElement).toBe(slot('+ New card'))
  })

  it('opens the dialog from a card detail, dropping ?card=', async () => {
    renderPage('/credit-cards?card=venture-x')
    await screen.findByText('Worth keeping? (est.)')
    // The detail stands in place of the views, so no roster is mounted under it: the press mounts a
    // fresh one, whose handle is attached by the time the page's effect asks it to open.
    expect(document.querySelector('form.roster-form')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '+ Add card' }))
    const name = await screen.findByLabelText('Card name')
    await waitFor(() => expect(document.activeElement).toBe(name))
    expect(dialogOf('New card')).toBeTruthy()
    expect(rosterForm().hidden).toBe(false)
    expect(screen.getByTestId('location').textContent).not.toContain('card=')
  })

  it('spends the press once it has opened the dialog: a later navigation on Manage opens nothing', async () => {
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Card roster')
    fireEvent.click(screen.getByRole('button', { name: '+ Add card' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Card name')))
    fireEvent.click(within(rosterForm()).getByRole('button', { name: 'Close the new card form' }))
    noDialog()
    expect(document.activeElement).toBe(slot('+ New card'))
    // A scope chip is a navigation (it writes ?owner=), so the page's effect runs again on it; the
    // press it answered is spent by then, and nothing reopens the dialog over the reader.
    fireEvent.click(screen.getByRole('button', { name: 'Joint' }))
    expect(screen.getByTestId('location').textContent).toContain('owner=joint')
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    noDialog()
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card'))
  })

  it('sits under the scrim while an edit’s dialog is open, so it never presses into an edit (spec §10.3)', async () => {
    renderPage('/credit-cards?section=manage')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit SavorOne' }))
    expect(dialogOf('Edit card')).toBeTruthy()
    expect(screen.getByRole('button', { name: '+ Add card', hidden: true }).closest('[inert]')).not.toBeNull()
  })

  it('keeps the roster handle’s word: an openAdd during an edit only puts the caret back in the edit’s name box', () => {
    // The header can no longer press during an edit (above); the handle it drives still promises
    // that an edit holds the form as it is (CardsPanelHandle.openAdd).
    const handle = createRef<CardsPanelHandle>()
    render(
      <ToastProvider>
        <DetailPanelProvider>
          <CardsPanel ref={handle} cards={[vx(), SAVOR, RH]} accounts={[]} people={PEOPLE} onChanged={() => {}} />
        </DetailPanelProvider>
      </ToastProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Edit SavorOne' }))
    expect(dialogOf('Edit card')).toBeTruthy()
    const name = screen.getByLabelText('Card name') as HTMLInputElement
    const notes = screen.getByLabelText('Card notes')
    notes.focus()
    expect(document.activeElement).toBe(notes)
    act(() => handle.current!.openAdd())
    expect(document.activeElement).toBe(name)
    // Still the edit, never add mode under it. Ending it closes the dialog: useFormDialog resets its own
    // `opened` when an edit ends (spec §10.1, D15), so the dialog would close here even had an open() run
    // under the edit — openAdd's guard (CardsPanel) is defensive.
    expect(name.value).toBe('SavorOne')
    expect(dialogOf('Edit card')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save card' })).toBeTruthy()
    escape()
    noDialog()
    expect(rosterForm().hidden).toBe(true)
  })
})

describe('CreditCardsPage — Categories & weights: the list first, the form in a dialog (2026-12-09 dialog surfaces spec §4 #5, §3.3, §10)', () => {
  withRealisticFocus()

  /** A category the add tests save: the server answers it, and the reload after the save lists it last. */
  const GAS: RewardCategoryOut = { ...CATEGORIES[2], id: 13, name: 'Gas', slug: 'gas', sort_order: 3 }

  it('puts the categories first and a "+ New category" slot under them; the form waits closed in the dialog holder', async () => {
    renderManage()
    await screen.findByText('Categories & weights')
    noDialog()
    const form = categoriesForm()
    // Mounted from the start and never in the page (keepMounted): parked in the provider's holder with
    // its own `hidden` kept (review decision C7). The dialog is its frame, so the raised inset's is gone.
    expect(form.hidden).toBe(true)
    expect(parked(form)).toBe(true)
    expect(form.className).toBe('categories-form form-inset')
    const add = slot('+ New category')
    expect([...add.classList]).toEqual(['button', 'form-add'])
    expect(add.parentElement?.hidden).toBe(false)
    expect(add.getAttribute('aria-haspopup')).toBe('dialog')
    expectInDocumentOrder(document.querySelector('.categories-scroll')!, add)
  })

  it('opens from the slot as the medium "New category" dialog: one group of the four fields in today’s order, the caret in Category name, the foot in its order', async () => {
    renderManage()
    await screen.findByText('Categories & weights')
    const form = openDialog('category')
    const dialog = dialogOf('New category')
    expect(dialog.className).toBe('dialog dialog-m')
    // Add mode names no row: the inset head showed its title alone, so the dialog has no subtitle.
    expect(dialog.querySelector('.dialog-subtitle')).toBeNull()
    expect(form.hidden).toBe(false)
    expect(form.closest('.dialog-body')?.closest('[role="dialog"]')).toBe(dialog)
    // The slot stays under the list, in the inert page: the caret comes back to it (spec §3.3).
    expect(slot('+ New category').parentElement?.hidden).toBe(false)
    expect(slot('+ New category').closest('[inert]')).not.toBeNull()
    expect(document.activeElement).toBe(screen.getByLabelText('Category name'))
    // One group, so no fieldset and no legend (spec §1.3): the boxes sit straight in the grid, in the
    // order they are typed in, and the dialog's title names them.
    expect(form.querySelector('fieldset, legend, .form-group')).toBeNull()
    expect([...form.querySelectorAll(':scope > .form-fields > label.form-field')].map(labelWords)).toEqual([
      'Category name',
      'Annual spend override',
      'Spending category (for auto weight)',
      'Pin to card',
    ])
    expect(form.querySelector('input')?.id).toBe('reward-category-name')
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    expect(form.lastElementChild).toBe(foot)
    expect(within(foot).getByRole('button', { name: 'Add category' }).getAttribute('type')).toBe('submit')
    const close = within(foot).getByRole('button', { name: 'Close the new category form' })
    // The house button, quiet the BusyButton way while a save runs (the foundation, 63fc02fc).
    expect([close.className, close.textContent]).toEqual(['button busy-button', 'Close'])
    // The order in every form (spec §1.4): the submit, Cancel (edit mode), Close (add mode), Discard draft
    // while the add holds a draft (2026-12-09 dialog polish spec §5), then the status text — "Unsaved
    // changes", or a failure's sentence in its place.
    expect(footOrder(foot)).toEqual(['Add category', 'Close the new category form'])
    fireEvent.change(screen.getByLabelText('Pin to card'), { target: { value: String(SAVOR.id) } })
    expect(footOrder(foot)).toEqual([
      'Add category', 'Close the new category form', 'Discard draft — new category', 'Unsaved changes',
    ])
    fireEvent.click(within(foot).getByRole('button', { name: 'Add category' }))
    expect(footOrder(foot)).toEqual([
      'Add category', 'Close the new category form', 'Discard draft — new category', 'Category name is required',
    ])
    // A row's Edit sits under the open add, in the inert page: the add is put away first.
    fireEvent.click(close)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Dining' }))
    expect(footOrder(foot)).toEqual(['Save category', 'Cancel the category edit'])
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Dining out' } })
    expect(footOrder(foot)).toEqual(['Save category', 'Cancel the category edit', 'Unsaved changes'])
  })

  it('closes on Close with the draft kept, the caret back on the slot that now says so — the same form, parked', async () => {
    renderManage()
    await screen.findByText('Categories & weights')
    const form = openDialog('category')
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Gas' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Close the new category form' }))
    noDialog()
    // Never unmounted (keepMounted): the same form waits in the holder with its draft as typed.
    expect(categoriesForm()).toBe(form)
    expect(form.hidden).toBe(true)
    expect(parked(form)).toBe(true)
    expect(document.activeElement).toBe(slot('+ New category · draft kept'))
    fireEvent.click(slot('+ New category · draft kept'))
    expect(dialogOf('New category')).toBeTruthy()
    expect((screen.getByLabelText('Category name') as HTMLInputElement).value).toBe('Gas')
  })

  it.each([
    ['Escape', () => escape()],
    ['the dialog’s ×', () => fireEvent.click(dialogX('New category'))],
  ])('closes on %s while adding, the way Close does', async (_how, press) => {
    renderManage()
    await screen.findByText('Categories & weights')
    openDialog('category')
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Gas' } })
    press()
    noDialog()
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New category · draft kept'))
  })

  // 2026-12-09 dialog polish D33, replacing D6: the dim closes a form as Escape does; an add keeps its draft.
  it('closes on a click outside while adding, the way Close does, the draft kept (D33)', async () => {
    renderManage()
    await screen.findByText('Categories & weights')
    openDialog('category')
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Gas' } })
    pressBackdrop()
    noDialog()
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New category · draft kept'))
    expect((screen.getByLabelText('Category name') as HTMLInputElement).value).toBe('Gas')
  })

  it('holds Close, × and Escape while the add is out; once it lands the dialog closes and the saved row takes the caret, flashed (D15)', async () => {
    // The POST is held, so the save is still out while Close, × and Escape are tried (spec §3.3).
    let answer: (row: RewardCategoryOut) => void = () => {}
    vi.mocked(createRewardCategory).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    renderManage()
    await screen.findByText('Categories & weights')
    const form = openDialog('category')
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Gas' } })
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    const close = within(foot).getByRole('button', { name: 'Close the new category form' })
    fireEvent.click(within(foot).getByRole('button', { name: 'Add category' }))
    fireEvent.click(close)
    fireEvent.click(dialogX('New category'))
    escape()
    expect(dialogOf('New category')).toBeTruthy()
    expect(form.hidden).toBe(false)
    expect(close.getAttribute('aria-disabled')).toBe('true')
    expect(dialogX('New category').getAttribute('aria-disabled')).toBe('true')
    // The draft's Discard draft (2026-12-09 dialog polish spec §5) holds too, as Close does.
    expect(footOrder(foot)).toEqual(['Add category', 'Close the new category form', 'Discard draft — new category', 'Saving…'])
    // The save's reload lists the new row. Once the save is done the dialog closes by itself (D15),
    // and the saved row — revealed, flashed, its Edit holding the caret — is the confirmation.
    vi.mocked(fetchRewardCategories).mockResolvedValue([...CATEGORIES, GAS])
    await act(async () => answer(GAS))
    await waitFor(() => noDialog())
    expect(form.hidden).toBe(true)
    const edit = screen.getByRole('button', { name: 'Edit Gas' })
    await waitFor(() => expect(document.activeElement).toBe(edit))
    expect(edit.closest('tr')?.hasAttribute('data-flash')).toBe(true)
    // The form reset with the save: no draft waits behind the slot.
    expect(slot('+ New category')).toBeTruthy()
  })

  it('keeps a refused add open with the refusal in its foot (D15)', async () => {
    vi.mocked(createRewardCategory).mockRejectedValueOnce(new ApiError('Internal Server Error', 500))
    renderManage()
    await screen.findByText('Categories & weights')
    const form = openDialog('category')
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Gas' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }))
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    await waitFor(() =>
      expect(footOrder(foot)).toEqual([
        // The refused draft keeps its Discard draft (2026-12-09 dialog polish spec §5).
        'Add category', 'Close the new category form', 'Discard draft — new category', 'the server had a problem (HTTP 500)',
      ]),
    )
    expect(dialogOf('New category')).toBeTruthy()
    expect(form.hidden).toBe(false)
    expect((screen.getByLabelText('Category name') as HTMLInputElement).value).toBe('Gas')
    // The hold ends with the save: Close puts the add away again, its draft kept.
    fireEvent.click(within(foot).getByRole('button', { name: 'Close the new category form' }))
    noDialog()
    expect(document.activeElement).toBe(slot('+ New category · draft kept'))
  })

  it('lands an add on its saved row even when the save’s frame comes before the dialog has closed', async () => {
    vi.mocked(createRewardCategory).mockResolvedValueOnce(GAS)
    renderManage()
    await screen.findByText('Categories & weights')
    openDialog('category')
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Gas' } })
    vi.mocked(fetchRewardCategories).mockResolvedValue([...CATEGORIES, GAS])
    // Every frame runs at once, so the save's landing frame runs inside the save, before its status
    // reaches 'saved': the dialog is still up and the page under it inert. The landing waits for the
    // dialog layer to close, then lands (spec §10.1).
    const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) => {
      frame(performance.now())
      return 0
    })
    onTestFinished(() => frames.mockRestore())
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }))
    await waitFor(() => noDialog())
    const edit = screen.getByRole('button', { name: 'Edit Gas' })
    await waitFor(() => expect(document.activeElement).toBe(edit))
    expect(edit.closest('tr')?.hasAttribute('data-flash')).toBe(true)
  })

  it('holds the edit’s own Cancel, × and Escape while its save is out, and ends the edit once the save lands', async () => {
    // The PUT is held, so the edit's save is still out while Cancel, × and Escape are tried.
    let answer: (row: RewardCategoryOut) => void = () => {}
    vi.mocked(updateRewardCategory).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Dining' }))
    expect(dialogOf('Edit category')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Dining out' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save category' }))
    const cancel = screen.getByRole('button', { name: 'Cancel the category edit' })
    fireEvent.click(cancel)
    fireEvent.click(dialogX('Edit category'))
    escape()
    expect(dialogOf('Edit category')).toBeTruthy()
    expect(categoriesForm().hidden).toBe(false)
    expect(cancel.getAttribute('aria-disabled')).toBe('true')
    expect(dialogX('Edit category').getAttribute('aria-disabled')).toBe('true')
    // Once the save answers, the edit ends as it always has: the dialog closes with it, and the saved
    // row's Edit takes the caret.
    await act(async () => answer({ ...CATEGORIES[1], name: 'Dining out' }))
    await waitFor(() => noDialog())
    expect(categoriesForm().hidden).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Dining' })))
    expect(updateRewardCategory).toHaveBeenCalledTimes(1)
  })

  it('keeps a refused edit open with the refusal in its foot, and lets the edit’s own Cancel end it on that row', async () => {
    vi.mocked(updateRewardCategory).mockRejectedValueOnce(new ApiError('Internal Server Error', 500))
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Dining' }))
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Dining out' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save category' }))
    const form = categoriesForm()
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    // The refusal reads as the panel's own sentence, in the alert that takes the status's place.
    await waitFor(() =>
      expect(footOrder(foot)).toEqual(['Save category', 'Cancel the category edit', 'the server had a problem (HTTP 500)']),
    )
    expect(within(foot).getByRole('alert').textContent).toBe('the server had a problem (HTTP 500)')
    expect(dialogOf('Edit category')).toBeTruthy()
    expect(form.hidden).toBe(false)
    // The hold ends with the save: Cancel is a button again, and it ends the edit on the row's Edit.
    const cancel = within(foot).getByRole('button', { name: 'Cancel the category edit' })
    expect(cancel.hasAttribute('aria-disabled')).toBe(false)
    fireEvent.click(cancel)
    noDialog()
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Dining' }))
    expect(updateRewardCategory).toHaveBeenCalledTimes(1)
  })

  it('lets a refused edit’s Escape end it on that row', async () => {
    vi.mocked(updateRewardCategory).mockRejectedValueOnce(new ApiError('Internal Server Error', 500))
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Dining' }))
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Dining out' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save category' }))
    await within(categoriesForm()).findByRole('alert')
    expect(dialogOf('Edit category')).toBeTruthy()
    // The provider's Escape is bound for its whole life and reads the dialog's live busy flag: once the
    // refusal has landed, one press ends the edit — after Discard, as the typed name is unsaved
    // (2026-12-09 dialog polish D35).
    fireEvent.keyDown(screen.getByLabelText('Category name'), { key: 'Escape' })
    expect(screen.getByRole('alertdialog', { name: 'Discard your changes?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await act(async () => {})
    noDialog()
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Dining' }))
  })

  it('opens an Edit as the "Edit category" dialog naming the row, with no Close; its Cancel and its × end the edit on that row', async () => {
    renderManage()
    const edit = await screen.findByRole('button', { name: 'Edit Dining' })
    expect(edit.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(edit)
    const dialog = dialogOf('Edit category')
    expect(dialog.className).toBe('dialog dialog-m')
    // The inset head's mode words are the dialog's subtitle now.
    expect(dialog.querySelector('.dialog-subtitle')?.textContent).toBe('Dining')
    const form = categoriesForm()
    expect(form.hidden).toBe(false)
    expect(document.activeElement).toBe(screen.getByLabelText('Category name'))
    expect(within(form).queryByRole('button', { name: 'Close the new category form' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the category edit' }))
    noDialog()
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(edit)
    // The dialog's × is the edit's own Cancel (spec §3.3): the edit ends on the same row.
    fireEvent.click(edit)
    fireEvent.click(dialogX('Edit category'))
    noDialog()
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(edit)
  })

  it('covers the rows while it is open: their Edit, Hide and Delete sit in the inert page, so no edit starts under an add and no row is deleted mid-edit (spec §10.3)', async () => {
    renderManage()
    await screen.findByText('Categories & weights')
    const rowButtons = () => ['Edit Dining', 'Hide Dining', 'Delete Dining'].map((name) => screen.getByRole('button', { name }))
    const form = openDialog('category')
    expect(rowButtons().every((button) => button.closest('[inert]') !== null)).toBe(true)
    fireEvent.click(within(form).getByRole('button', { name: 'Close the new category form' }))
    expect(rowButtons().every((button) => button.closest('[inert]') === null)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Dining' }))
    expect(dialogOf('Edit category')).toBeTruthy()
    expect(rowButtons().every((button) => button.closest('[inert]') !== null)).toBe(true)
  })

  it('never leaves the caret on <body> when an edit is saved: the slot holds it until the saved row’s Edit takes it', async () => {
    vi.mocked(updateRewardCategory).mockResolvedValueOnce(CATEGORIES[1])
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Dining' }))
    expect(dialogOf('Edit category')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Dining out' } })
    // The save's reload is held, so the moment between the edit's end and the saved row's focus stays put.
    let land: (rows: RewardCategoryOut[]) => void = () => {}
    vi.mocked(fetchRewardCategories).mockReturnValue(new Promise((resolve) => { land = resolve }))
    const save = screen.getByRole('button', { name: 'Save category' })
    save.focus()
    fireEvent.click(save)
    await waitFor(() => noDialog())
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New category'))
    await act(async () => land(CATEGORIES))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Dining' })))
  })

  it('offers the slot under the seed note — the form waits for it (D10) — and a failed seed says so under the note', async () => {
    serveCategories([])
    vi.mocked(createRewardCategory).mockRejectedValueOnce(new Error('offline'))
    renderManage()
    const seed = await screen.findByRole('button', { name: "Start with the spreadsheet's categories" })
    // An empty list no longer opens its form by itself (D10): the slot stands under the note.
    noDialog()
    expect(categoriesForm().hidden).toBe(true)
    const add = slot('+ New category')
    expect(add.parentElement?.hidden).toBe(false)
    expectInDocumentOrder(seed, add)
    fireEvent.click(seed)
    // The seed's sentence is the form's own error; with the form put away, it stands under the note.
    const panel = seed.closest('section') as HTMLElement
    const failed = await within(panel).findByRole('alert')
    expect(failed.textContent).toBe('Seeding failed')
    expectInDocumentOrder(seed, failed, add)
    // An add can always be put away now — its Close is there even over an empty list — and while
    // the dialog shows the form, the sentence is in its foot, once.
    fireEvent.click(add)
    expect(dialogOf('New category')).toBeTruthy()
    const form = categoriesForm()
    expect(within(form).getByRole('button', { name: 'Close the new category form' })).toBeTruthy()
    expect(within(form).getByRole('alert').textContent).toBe('Seeding failed')
    expect(panel.querySelector('[role="alert"]')).toBeNull()
  })

  it('keeps a refused add’s sentence with its draft when Close puts it away over an empty list: nothing stands under the note (review M1)', async () => {
    serveCategories([])
    renderManage()
    const seed = await screen.findByRole('button', { name: "Start with the spreadsheet's categories" })
    const panel = seed.closest('section') as HTMLElement
    const form = openDialog('category')
    fireEvent.change(within(form).getByLabelText('Annual spend override'), { target: { value: '1200' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Add category' }))
    // The draft has no name: the submit refuses it, in the dialog's foot.
    expect(within(form).getByRole('alert').textContent).toBe('Category name is required')
    fireEvent.click(within(form).getByRole('button', { name: 'Close the new category form' }))
    noDialog()
    // No form is in sight, so no sentence about one stands under the note, to be announced again there.
    expect(panel.querySelector('[role="alert"]')).toBeNull()
    // The draft waits as typed, and its sentence with it: the slot brings both back (the spend box
    // echoes its figure formatted while the caret is elsewhere).
    fireEvent.click(slot('+ New category · draft kept'))
    expect(dialogOf('New category')).toBeTruthy()
    expect((within(categoriesForm()).getByLabelText('Annual spend override') as HTMLInputElement).value).toBe('$1,200.00')
    expect(within(categoriesForm()).getByRole('alert').textContent).toBe('Category name is required')
    expect(createRewardCategory).not.toHaveBeenCalled()
  })

  it('says a failed seed under the note even while an add’s draft waits put away', async () => {
    serveCategories([])
    vi.mocked(createRewardCategory).mockRejectedValueOnce(new Error('offline'))
    renderManage()
    const seed = await screen.findByRole('button', { name: "Start with the spreadsheet's categories" })
    const panel = seed.closest('section') as HTMLElement
    // An add begun and put away: its changed draft waits in the parked form.
    const form = openDialog('category')
    fireEvent.change(within(form).getByLabelText('Category name'), { target: { value: 'Gas' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Close the new category form' }))
    noDialog()
    fireEvent.click(seed)
    // The seed's sentence is about the list, not the draft: it stands under the note — never only in the
    // put-away form, where no one would see it.
    const failed = await within(panel).findByRole('alert')
    expect(failed.textContent).toBe('Seeding failed')
    expectInDocumentOrder(seed, failed, slot('+ New category · draft kept'))
  })

  it('calls blur on the field holding the caret before an edit’s reset, and the reset still wins (D16)', async () => {
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Rent' }))
    const spend = screen.getByLabelText('Annual spend override') as HTMLInputElement
    spend.focus()
    fireEvent.change(spend, { target: { value: '$1,200' } })
    const blur = vi.spyOn(HTMLElement.prototype, 'blur')
    onTestFinished(() => blur.mockRestore())
    // A click moves no caret in jsdom: Cancel is pressed with the caret still in the spend box. The reset
    // calls blur on it first (blurActiveInside), so its figure commits into the edit that is ending. The
    // reset's focus then takes the caret to Category name, inside the live dialog — not the inert page —
    // and a jsdom focus move calls no blur(), so the call on the spend box is the reset's own.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the category edit' }))
    expect(blur.mock.contexts).toContain(spend)
    noDialog()
    // The reset that follows wins: a new category starts from an empty form.
    fireEvent.click(slot('+ New category'))
    expect((screen.getByLabelText('Annual spend override') as HTMLInputElement).value).toBe('')
  })
})

describe('CreditCardsPage — Categories & weights: the caret never lands in the parked form (2026-12-08 manage tabs redesign spec §1.2; 2026-12-09 dialog surfaces spec D10)', () => {
  withRealisticFocus()

  it('hands the caret to the slot when the last category goes: an empty list waits for + New category (D10)', async () => {
    vi.mocked(deleteRewardCategory).mockResolvedValueOnce({ batchId: 'category-delete' })
    serveCategories([CATEGORIES[0]])
    renderManage()
    const button = await screen.findByRole('button', { name: 'Delete Groceries' })
    vi.mocked(fetchRewardCategories).mockResolvedValue([])
    button.focus()
    fireEvent.click(button)
    await screen.findByRole('button', { name: 'Undo' })
    await waitFor(() => expect(document.activeElement).toBe(slot('+ New category')))
    // The empty list opens nothing by itself.
    noDialog()
    expect(categoriesForm().hidden).toBe(true)
  })

  it('hands the caret to the slot when an edit ends on a row that is gone', async () => {
    // Another tab deleted Rent. The rows' own buttons sit under the dialog's scrim, but a reload still
    // lands while it is open — a toast's Undo, standing over the dialog, makes one — and the panel
    // renders again without Rent, its edit still open.
    const rerenderWith = renderCategoriesInDialogs()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Rent' }))
    expect(dialogOf('Edit category')).toBeTruthy()
    rerenderWith([CATEGORIES[0], CATEGORIES[1]])
    expect(screen.queryByRole('button', { name: 'Edit Rent' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the category edit' }))
    noDialog()
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New category'))
  })
})

describe('CreditCardsPage — Categories & weights: the table’s own fixes (2026-12-08 manage tabs redesign spec §3.3)', () => {
  // Rewritten for quiet rows (2026-12-16 secondary tabs UX spec §3.2, §3.4): the one box inside the cell is
  // RowActions' group — Edit, the kebab, and the menu holding Hide / Show and Delete, Delete last.
  it('holds each row’s buttons in one box inside the cell, so the cell stays a table cell — the roster’s layout (56081b94)', async () => {
    renderManage()
    await screen.findByRole('button', { name: 'Edit Dining' })
    const cells = [...document.querySelectorAll('.categories-table td.row-actions')]
    expect(cells.map((cell) => [...cell.children].map((child) => child.className))).toEqual([
      ['row-actions-group'],
      ['row-actions-group'],
      ['row-actions-group'],
    ])
    const [edit, more, menu] = [...cells[1].children[0].children]
    expect(edit.getAttribute('aria-label')).toBe('Edit Dining')
    expect(more.getAttribute('aria-label')).toBe('More actions for Dining')
    expect(menu.getAttribute('aria-label')).toBe('More actions for Dining')
    expect([...menu.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual([
      'Hide Dining',
      'Delete Dining',
    ])
  })

  it('lands a delete chosen from the menu on the neighbour’s kebab, and its Undo on the restored row’s (spec §3.2)', async () => {
    vi.mocked(deleteRewardCategory).mockResolvedValueOnce({ batchId: 'category-delete' })
    vi.mocked(undoBatch).mockResolvedValue({ batch_id: 'undone', label: 'Restored Dining' } as Awaited<ReturnType<typeof undoBatch>>)
    renderManage()
    const button = await screen.findByRole('button', { name: 'Delete Dining' })
    vi.mocked(fetchRewardCategories).mockResolvedValue([CATEGORIES[0], CATEGORIES[2]])
    fireEvent.click(button)
    const undo = await screen.findByRole('button', { name: 'Undo' })
    expect(screen.queryByRole('button', { name: 'Edit Dining' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for Rent' }))
    vi.mocked(fetchRewardCategories).mockResolvedValue(CATEGORIES)
    fireEvent.click(undo)
    await screen.findByText('Restored Dining and its multipliers')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for Dining' }))
  })

  it('prints only the Hidden pill, and draws the Status column only while a listed category is hidden (spec §3.1, §3.4)', async () => {
    renderManage()
    await screen.findByRole('button', { name: 'Edit Dining' })
    const table = document.querySelector('.categories-table') as HTMLTableElement
    const headers = () => [...table.querySelectorAll('thead th')].map((th) => th.textContent)
    expect(headers()).toEqual(['', 'Category', 'Weight ($/yr est.)', 'Mapped spending category', 'Pinned card', ''])
    expect(within(table).queryByText('Active')).toBeNull()
    cleanup()
    clearSnapshots()

    serveCategories([CATEGORIES[0], { ...CATEGORIES[1], is_active: false }, CATEGORIES[2]])
    renderManage()
    await screen.findByRole('button', { name: 'Edit Dining' })
    const hidden = document.querySelector('.categories-table') as HTMLTableElement
    expect([...hidden.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(
      ['', 'Category', 'Weight ($/yr est.)', 'Mapped spending category', 'Pinned card', 'Status', ''],
    )
    const status = (id: number) => hidden.querySelector(`tr[data-reorder-id="${id}"]`)?.children[5]?.textContent
    expect(status(CATEGORIES[1].id)).toBe('Hidden')
    expect(status(CATEGORIES[0].id)).toBe('')
    expect(within(hidden).queryByText('Active')).toBeNull()
  })

  it('names the rows hidden under the cap, so its foot can fade as the table-scroll boxes do', async () => {
    renderManage()
    await screen.findByRole('button', { name: 'Edit Dining' })
    const box = document.querySelector<HTMLElement>('.categories-scroll')!
    // jsdom lays nothing out: the box is faked as own properties, then announced with a scroll
    // (useScrollEdges.test.ts's idiom). A box that fits carries no attribute.
    expect(box.hasAttribute('data-scroll-more')).toBe(false)
    // The hook binds its scroll listener in a passive effect, which can still be pending when the
    // rows first show, so the box is faked and announced again until the listener has heard it
    // (the grants table's check in CompPage.test.tsx, 635a9a1b).
    await waitFor(() => {
      Object.defineProperty(box, 'scrollHeight', { value: 900, configurable: true })
      Object.defineProperty(box, 'clientHeight', { value: 440, configurable: true })
      box.dispatchEvent(new Event('scroll'))
      expect(box.getAttribute('data-scroll-more')).toBe('bottom')
    })
    box.scrollTop = 460
    box.dispatchEvent(new Event('scroll'))
    expect(box.getAttribute('data-scroll-more')).toBe('top')
  })
})

it('separates two changes within a monthly step and preserves the first limit as an opening', async () => {
  const card = vx()
  card.limit_events.push({ id: 26, effective_date: '2026-01-05', limit_amount: '23000.00', note: null })
  vi.mocked(fetchCreditCards).mockResolvedValue([card, SAVOR])
  renderPage('/credit-cards?section=lines')
  const month = await screen.findByRole('combobox', { name: 'Inspect credit limits for month' })
  fireEvent.change(month, { target: { value: '2026-01-01' } })
  expect(screen.getByText('+$7,000.00')).toBeTruthy()
  expect(screen.getByText('+$3,000.00')).toBeTruthy()
  fireEvent.change(month, { target: { value: '2023-05-01' } })
  expect(screen.getByText('Opening limit')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Total' }))
  expect(screen.getByTestId('echart').getAttribute('data-series-names')).toBe('Total line')
})
