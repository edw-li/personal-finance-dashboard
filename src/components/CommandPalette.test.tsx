import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api/prices', () => ({ refreshPrices: vi.fn() }))
// The four entity lists the palette loads on its first open — no shell test may reach fetch.
vi.mock('../api/portfolio', () => ({ fetchSecurities: vi.fn() }))
vi.mock('../api/netWorth', () => ({ fetchAccounts: vi.fn() }))
vi.mock('../api/spending', () => ({ fetchCategories: vi.fn() }))
vi.mock('../api/creditCards', () => ({ fetchCreditCards: vi.fn() }))
// The guide's how-tos arrive through a DYNAMIC import on the first open (2026-09-14 guide spec
// §6 review round), so the real content module never loads here. One fixture task is enough to
// prove the wiring; its words answer no other query in this file.
vi.mock('../guide/palette', () => ({
  guideEntries: () => [
    {
      id: 'guide:example-add',
      label: 'Add an example',
      sub: 'Guide · Example',
      keywords: ['how to', 'guide'],
      to: '/guide?section=pages#example-add',
    },
  ],
}))

import { fetchCreditCards } from '../api/creditCards'
import { fetchAccounts } from '../api/netWorth'
import { fetchSecurities } from '../api/portfolio'
import { refreshPrices } from '../api/prices'
import { fetchCategories } from '../api/spending'
import type { SecurityOut } from '../types/api'
import CommandPalette from './CommandPalette'
import DetailPanelProvider, { useDetailPanel } from './details/DetailPanelProvider'
import { requestPaletteOpen } from './paletteBus'
import ToastProvider from './ToastProvider'

function LocationProbe() {
  const { pathname, search, hash } = useLocation()
  return (
    <>
      <div data-testid="pathname">{pathname}</div>
      <div data-testid="search">{search}</div>
      <div data-testid="hash">{hash}</div>
    </>
  )
}

// ToastProvider, as in App.tsx: the finished actions report through toasts, and useToast()
// silently no-ops without a provider — a test rendered bare would prove nothing.
function renderPalette() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <ToastProvider>
        <CommandPalette />
        <LocationProbe />
        <button>outside button</button>
      </ToastProvider>
    </MemoryRouter>,
  )
}

const openPalette = () => fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
const combo = () => screen.getByRole('combobox')
const type = (value: string) => fireEvent.change(combo(), { target: { value } })
const group = (title: string) => screen.getByRole('group', { name: title })
/** aria-selected down the rendered list — the highlight's position, in display order. */
const selection = () =>
  screen.getAllByRole('option').map((el) => el.getAttribute('aria-selected'))

const NVDA: SecurityOut = {
  id: 1,
  ticker: 'NVDA',
  name: 'NVIDIA',
  industry: 'Semiconductors',
  holding_type: 'stock',
  is_manual_priced: false,
  is_active: true,
  annual_dividend: null,
  ex_div_date: null,
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  vi.mocked(refreshPrices).mockResolvedValue({
    updated: [],
    failed: {},
    skipped_manual: [],
    duration_ms: 0,
    dividends_ingested: 0,
  })
  vi.mocked(fetchSecurities).mockResolvedValue([])
  vi.mocked(fetchAccounts).mockResolvedValue([])
  vi.mocked(fetchCategories).mockResolvedValue([])
  vi.mocked(fetchCreditCards).mockResolvedValue([])
})

afterEach(async () => {
  // Let the entity fetches settle before unmount, so their setState lands inside act().
  await act(async () => {})
  cleanup()
})

describe('CommandPalette', () => {
  it('Ctrl+K opens focused (preventDefault-ing the browser), Escape closes and restores focus', () => {
    renderPalette()
    expect(document.querySelector('.palette-overlay')).toBeNull()
    const outside = screen.getByRole('button', { name: 'outside button' })
    outside.focus()
    // fireEvent returns false when preventDefault ran — the browser's own ^K stays out.
    expect(fireEvent.keyDown(window, { key: 'k', ctrlKey: true })).toBe(false)
    expect(document.activeElement).toBe(combo())
    fireEvent.keyDown(combo(), { key: 'Escape' })
    expect(document.querySelector('.palette-overlay')).toBeNull()
    expect(document.activeElement).toBe(outside)
  })

  it('leaves Ctrl+Shift+K and Ctrl+Alt+K (AltGr) to the browser and the layout', () => {
    renderPalette()
    // fireEvent returns true when nothing called preventDefault — the key rides on.
    expect(fireEvent.keyDown(window, { key: 'k', ctrlKey: true, shiftKey: true })).toBe(true)
    expect(document.querySelector('.palette-overlay')).toBeNull()
    expect(fireEvent.keyDown(window, { key: 'k', ctrlKey: true, altKey: true })).toBe(true)
    expect(document.querySelector('.palette-overlay')).toBeNull()
  })

  it('keeps focus on the input when its own chrome is pressed', () => {
    renderPalette()
    openPalette()
    const palette = document.querySelector('.palette') as HTMLElement
    // preventDefault-ed, so the press never blurs the input: Escape keeps closing and Tab
    // cannot walk out into the page behind the overlay.
    expect(fireEvent.mouseDown(palette)).toBe(false)
    expect(document.activeElement).toBe(combo())
    fireEvent.keyDown(combo(), { key: 'Escape' })
    expect(document.querySelector('.palette-overlay')).toBeNull()
  })

  it('Cmd+K toggles: a second press closes', () => {
    renderPalette()
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(document.querySelector('.palette-overlay')).not.toBeNull()
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(document.querySelector('.palette-overlay')).toBeNull()
  })

  it('wears the combobox pattern: expanded, controls the listbox, tracks the active option', () => {
    renderPalette()
    openPalette()
    expect(combo().getAttribute('aria-expanded')).toBe('true')
    expect(combo().getAttribute('aria-controls')).toBe('palette-listbox')
    const first = screen.getAllByRole('option')[0]
    expect(first.getAttribute('aria-selected')).toBe('true')
    expect(combo().getAttribute('aria-activedescendant')).toBe(first.id)
  })

  it('filters by subsequence and Enter navigates', () => {
    renderPalette()
    openPalette()
    type('spen')
    expect(screen.getAllByRole('option')[0].textContent).toContain('Spending')
    fireEvent.keyDown(combo(), { key: 'Enter' })
    expect(screen.getByTestId('pathname').textContent).toBe('/spending')
    expect(document.querySelector('.palette-overlay')).toBeNull()
  })

  it('arrows move the selection and wrap', () => {
    renderPalette()
    openPalette()
    fireEvent.keyDown(combo(), { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(combo(), { key: 'ArrowUp' })
    fireEvent.keyDown(combo(), { key: 'ArrowUp' })
    const options = screen.getAllByRole('option')
    expect(options[options.length - 1].getAttribute('aria-selected')).toBe('true')
  })

  it('arrows walk the displayed list from the best match; a new query drops the override', () => {
    renderPalette()
    openPalette()
    // "pay" hits three rows: the Add dividend action (alias "payment") heads the display in
    // house order, then Pages — Paycheck (a label hit, the top score) before Calendar
    // ("payday"). So the highlight starts on row two, not row one.
    type('pay')
    expect(selection()).toEqual(['false', 'true', 'false'])
    // Down walks the VISIBLE order from the highlight: the next row down, not the top of
    // the list — the arrows follow the map the reader is looking at.
    fireEvent.keyDown(combo(), { key: 'ArrowDown' })
    expect(selection()).toEqual(['false', 'false', 'true'])
    // A new query clears the arrow override: "spen"'s best match IS its first row, and a
    // surviving index-2 override would have clamped onto the second one instead.
    type('spen')
    expect(selection()).toEqual(['true', 'false'])
    fireEvent.keyDown(combo(), { key: 'ArrowDown' })
    expect(selection()).toEqual(['false', 'true'])
    // Escape closes, and the next open starts clean on the first row of the empty list.
    fireEvent.keyDown(combo(), { key: 'Escape' })
    openPalette()
    expect(selection()[0]).toBe('true')
  })

  it('traps Tab on the input — the palette is a one-stop focus zone', () => {
    renderPalette()
    openPalette()
    expect(fireEvent.keyDown(combo(), { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(combo())
  })

  it('"Refresh prices" launches the POST, toasts both ends of the run, and lands on /portfolio', async () => {
    vi.mocked(refreshPrices).mockResolvedValue({
      updated: ['NVDA'],
      failed: { ZI: 'delisted' },
      skipped_manual: [],
      duration_ms: 1200,
      dividends_ingested: 0,
    })
    renderPalette()
    openPalette()
    type('refresh')
    fireEvent.keyDown(combo(), { key: 'Enter' })
    expect(refreshPrices).toHaveBeenCalledTimes(1)
    // The action no longer ends in silence: lift-off is announced immediately…
    expect(screen.getByText('Refreshing prices…')).toBeTruthy()
    expect(screen.getByTestId('pathname').textContent).toBe('/portfolio')
    // …and the run's own outcome lands whenever the POST finishes.
    expect(await screen.findByText('Prices refreshed — 1 updated, 1 failed')).toBeTruthy()
  })

  it('"Add dividend" lands on the dividends tab via the arrival-only ?tab= link', () => {
    renderPalette()
    openPalette()
    type('add div')
    fireEvent.keyDown(combo(), { key: 'Enter' })
    expect(screen.getByTestId('pathname').textContent).toBe('/portfolio')
    expect(screen.getByTestId('search').textContent).toBe('?tab=dividends')
  })

  it('"Add custom event" asks the calendar to open its add form', () => {
    renderPalette()
    openPalette()
    type('add custom')
    fireEvent.keyDown(combo(), { key: 'Enter' })
    expect(screen.getByTestId('pathname').textContent).toBe('/calendar')
    expect(screen.getByTestId('search').textContent).toBe('?add=1')
  })

  // The palette is the keyboard route into the assistant: it must not reach into the
  // drawer directly (Layout owns the mount), only ask through the open-event bus.
  it('runs the Ask assistant action through the open-event bus', () => {
    const spy = vi.fn()
    window.addEventListener('assistant:open', spy)
    renderPalette()
    openPalette()
    type('ask assist')
    expect(screen.getAllByRole('option')[0].textContent).toContain('Ask assistant')
    fireEvent.keyDown(combo(), { key: 'Enter' })
    expect(spy).toHaveBeenCalledTimes(1)
    // execute()'s contract: the overlay is gone before the drawer takes focus.
    expect(document.querySelector('.palette-overlay')).toBeNull()
    window.removeEventListener('assistant:open', spy)
  })

  it('reaches Comp through the "rsu" alias and Settings sections through anchors', () => {
    renderPalette()
    openPalette()
    type('rsu')
    // Kind headers come in the house order (spec §9). The monthly update's entry used to answer
    // "rsu" faintly through the letters of "Enter Sep 2026 update" and head the display as an
    // Action; "Monthly update — what's due" (2026-09-23 spec §M7) has no r-s-u in it, so only
    // Pages answers now.
    expect(
      Array.from(document.querySelectorAll('.palette-group-title')).map((el) => el.textContent),
    ).toEqual(['Pages'])
    expect(within(group('Pages')).getAllByRole('option')[0].textContent).toContain('Comp')
    // Enter does the thing that was TYPED: "rsu" is Comp's own alias and the best-scoring hit.
    fireEvent.keyDown(combo(), { key: 'Enter' })
    expect(screen.getByTestId('pathname').textContent).toBe('/comp')
    openPalette()
    type('password')
    fireEvent.keyDown(combo(), { key: 'Enter' })
    expect(screen.getByTestId('pathname').textContent).toBe('/settings')
    expect(screen.getByTestId('hash').textContent).toBe('#password')
  })

  it('lists holdings once they load and Enter opens the drill deep link', async () => {
    vi.mocked(fetchSecurities).mockResolvedValue([NVDA])
    renderPalette()
    openPalette()
    // The group's own landmark, not its title text: the option's kind badge says
    // 'Holdings' too, and findByText would find both.
    await screen.findByRole('group', { name: 'Holdings' })
    type('nvda')
    // Settings sorts above Holdings in the display, and the Assistant card answers this
    // query too (its "nvidia" alias) — but the ticker is the exact-label hit, so Enter
    // takes the holding rather than whatever the grouping happened to put on row one.
    fireEvent.keyDown(combo(), { key: 'Enter' })
    expect(screen.getByTestId('pathname').textContent).toBe('/portfolio')
    expect(screen.getByTestId('search').textContent).toBe('?ticker=NVDA')
  })

  it('loads the guide how-tos on the first open and files them last, under Guide', async () => {
    renderPalette()
    openPalette()
    // Not present at the first paint — the import resolves a tick later, like the entity lists.
    expect(screen.queryByRole('group', { name: 'Guide' })).toBeNull()
    await screen.findByRole('group', { name: 'Guide' })
    type('add an example')
    const hit = within(screen.getByRole('group', { name: 'Guide' })).getAllByRole('option')[0]
    expect(hit.textContent).toContain('Add an example')
    expect(hit.textContent).toContain('Guide · Example')
    fireEvent.keyDown(combo(), { key: 'Enter' })
    expect(screen.getByTestId('pathname').textContent).toBe('/guide')
    expect(screen.getByTestId('search').textContent).toBe('?section=pages')
    expect(screen.getByTestId('hash').textContent).toBe('#example-add')
  })

  it('opens from the sidebar bus', () => {
    renderPalette()
    act(() => requestPaletteOpen())
    expect(screen.getByRole('combobox')).toBeTruthy()
  })

  it('waits out a dialog: Ctrl+K stays claimed but opens nothing, the bus is ignored, and both work once it closes', () => {
    // Layer 20 over a modal dialog would fight its Tab loop and its Escape (2026-12-09 dialog surfaces spec §2.2).
    function DialogOpener() {
      const panel = useDetailPanel()
      return <button onClick={() => panel?.open({ id: 'metric:net-worth', title: 'Net worth', content: <p>Figure</p> })}>Open a dialog</button>
    }
    render(
      <MemoryRouter initialEntries={['/']}>
        <ToastProvider>
          <DetailPanelProvider>
            <CommandPalette />
            <DialogOpener />
          </DetailPanelProvider>
        </ToastProvider>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open a dialog' }))
    expect(screen.getByRole('dialog', { name: 'Net worth' })).toBeTruthy()
    expect(fireEvent.keyDown(window, { key: 'k', ctrlKey: true })).toBe(false)
    expect(screen.queryByRole('combobox')).toBeNull()
    act(() => requestPaletteOpen())
    expect(screen.queryByRole('combobox')).toBeNull()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Net worth' })).toBeNull()
    act(() => requestPaletteOpen())
    expect(screen.getByRole('combobox')).toBeTruthy()
  })

  // Only a live dialog holds the palette (2026-12-09 dialog polish spec §6.1, review C): it reads `dialogOpen`, not
  // `dialogShown`, so a closed dialog's exit copy still fading over the page holds nothing up. jsdom has no
  // Element.animate, and without it the dialog layer keeps no copy: stubbed here.
  it('opens over a closed dialog’s fading exit copy — by Ctrl+K and by the bus', () => {
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
    try {
      function DialogOpener() {
        const panel = useDetailPanel()
        return <button onClick={() => panel?.open({ id: 'metric:net-worth', title: 'Net worth', content: <p>Figure</p> })}>Open a dialog</button>
      }
      render(
        <MemoryRouter initialEntries={['/']}>
          <ToastProvider>
            <DetailPanelProvider>
              <CommandPalette />
              <DialogOpener />
            </DetailPanelProvider>
          </ToastProvider>
        </MemoryRouter>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Open a dialog' }))
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: 'Net worth' })).toBeNull()
      const copy = () => document.querySelector('.dialog-layer.is-leaving > .dialog')
      expect(copy()).not.toBeNull()
      expect(fireEvent.keyDown(window, { key: 'k', ctrlKey: true })).toBe(false)
      expect(screen.getByRole('combobox')).toBeTruthy()
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
      expect(screen.queryByRole('combobox')).toBeNull()
      expect(copy()).not.toBeNull()
      act(() => requestPaletteOpen())
      expect(screen.getByRole('combobox')).toBeTruthy()
    } finally {
      delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    }
  })

  it('floats recently-used entries to the top of their group, via localStorage', () => {
    renderPalette()
    openPalette()
    type('calen')
    // "Add custom event" (alias: calendar) is an Action, so it heads the display — but the
    // page is the stronger match, so Enter lands on /calendar and not on its ?add=1 form.
    fireEvent.keyDown(combo(), { key: 'Enter' })
    expect(screen.getByTestId('pathname').textContent).toBe('/calendar')
    expect(screen.getByTestId('search').textContent).toBe('')
    expect(JSON.parse(localStorage.getItem('commandPalette.recent') ?? '[]')).toEqual([
      'nav:/calendar',
    ])
    openPalette()
    // Empty query: recents float to the front of the full list, and the grouping then cuts
    // each kind to six — so Calendar heads Pages instead of Overview.
    expect(within(group('Pages')).getAllByRole('option')[0].textContent).toContain('Calendar')
    // The highlight follows the RANKING, not the display: recents lead the ranking, so
    // Enter on an untouched palette repeats the last thing — it does not run row zero of
    // whichever group happens to be printed first (Actions).
    fireEvent.keyDown(combo(), { key: 'Enter' })
    expect(screen.getByTestId('pathname').textContent).toBe('/calendar')
    // Row zero of Actions is "Refresh prices", which would both fire a live POST and
    // redirect to /portfolio — the loudest possible wrong answer to a bare Enter.
    expect(refreshPrices).not.toHaveBeenCalled()
  })
})
