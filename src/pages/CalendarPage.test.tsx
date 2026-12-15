import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import { clearSnapshots, setSnapshot } from '../api/snapshotCache'
import ToastProvider from '../components/ToastProvider'
import { calendarEvent } from '../testing/calendarFixtures'
import { installRealisticFocus } from '../testing/realisticFocus'
import type { CalendarEvent, CalendarResponse } from '../types/api'
import { formatDate } from '../utils/format'
import { addDays, addMonths, currentMonthIso, todayIso } from '../utils/months'
import { shiftMonth } from '../components/calendar/CalendarGrid'
import CalendarPage from './CalendarPage'

vi.mock('../api/calendar', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/calendar')>()),
  fetchCalendar: vi.fn(),
  createCustomEvent: vi.fn(),
  updateCustomEvent: vi.fn(),
  deleteCustomEvent: vi.fn(),
  putCalendarOverride: vi.fn(),
  putCalendarOverrideLogged: vi.fn(),
}))
vi.mock('../api/lifecycle', () => ({ undoBatch: vi.fn() }))
vi.mock('../api/calendarFeed', () => ({ downloadCalendarIcs: vi.fn() }))
vi.mock('../api/household', () => ({ fetchHousehold: vi.fn() }))

type PanelApi = {
  activeId: string | null
  dialogOpen: boolean
  dialogShown: boolean
  dockId: string | null
  mode: 'dock' | 'overlay' | 'expanded'
  open: ReturnType<typeof vi.fn>
  update: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
  back: ReturnType<typeof vi.fn>
  setMode: ReturnType<typeof vi.fn>
}
const panelMock = vi.hoisted(() => ({ api: undefined as PanelApi | null | undefined }))
vi.mock('../components/details/DetailPanelProvider', async (importOriginal) => {
  const original = await importOriginal<typeof import('../components/details/DetailPanelProvider')>()
  return {
    ...original,
    useDetailPanel: () => (panelMock.api === undefined ? original.useDetailPanel() : panelMock.api),
  }
})
import DetailPanelProvider from '../components/details/DetailPanelProvider'
import { ConfirmProvider } from '../components/feedback/confirm'
import {
  createCustomEvent,
  deleteCustomEvent,
  fetchCalendar,
  putCalendarOverride,
  putCalendarOverrideLogged,
  updateCustomEvent,
} from '../api/calendar'
import { fetchHousehold } from '../api/household'
import { undoBatch } from '../api/lifecycle'
import { downloadCalendarIcs } from '../api/calendarFeed'

// Wall-clock-proof fixtures: the page boots on the current month, so every date derives
// from the run's real month.
const MONTH = currentMonthIso()
const PREV = addMonths(MONTH, -1)
const NEXT = addMonths(MONTH, 1)
const DAY_15 = `${MONTH.slice(0, 8)}15`
const DAY_16 = `${MONTH.slice(0, 8)}16`
const Q3_KEY = `tax:2026-q3:${DAY_15}`

function fixtureEvents(): CalendarEvent[] {
  return [
    calendarEvent({ date: DAY_16, type: 'rsu_vest', label: 'RSU vest — 4 grants', short_label: 'RSU vest · 4 grants', amount: '41200.00', direction: 'in', basis: 'estimated', items: [{ label: '2025 offer', amount: '41200.00', person_id: null, detail: '50 sh' }] }),
    calendarEvent({ date: DAY_15, type: 'payday', label: 'Payday', short_label: 'Payday', amount: '6812.44', direction: 'in' }),
    calendarEvent({ date: DAY_15, type: 'tax_deadline', label: 'Tax deadline — Q3 estimated payment', short_label: 'Q3 est. tax', entity_ref: '2026-q3', amount: '2400.00', direction: 'out', basis: 'estimated' }),
    calendarEvent({ date: DAY_15, type: 'ex_dividend', label: 'Ex-dividend — NVDA', short_label: 'Ex-div NVDA' }),
    calendarEvent({ date: DAY_15, type: 'custom', label: 'Car insurance', short_label: 'Car insurance', detail: 'policy 8841', id: 41 }),
  ]
}

const SOURCES: CalendarResponse['sources'] = [
  { source: 'rsu', status: 'ok', note: 'valued at the NVDA quote' },
  { source: 'payroll', status: 'ok', note: null },
]

function payload(events = fixtureEvents()): CalendarResponse {
  return { events, sources: SOURCES, quote_as_of: null }
}

function windowFor(monthIso: string): [string, string] {
  return [addMonths(monthIso, -1), addDays(addMonths(monthIso, 2), -1)]
}

function Url() {
  const location = useLocation()
  return <span data-testid="url">{location.pathname + location.search}</span>
}

function renderPage(events: CalendarEvent[] = fixtureEvents(), entry = '/calendar') {
  vi.mocked(fetchCalendar).mockResolvedValue(payload(events))
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <CalendarPage />
                <Url />
              </>
            }
          />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  )
}

/** A way off the page that stays outside the dialog layer's inert page: a route change. */
function Leave() {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate('/elsewhere')}>
      Leave
    </button>
  )
}

/** The page as the shell hosts it (App.tsx): the dialog layer's provider stands around the routes, so a
 *  route change unmounts the page and leaves the provider; the confirm provider stands above it, asking
 *  before a changed form is put away (2026-12-09 dialog polish D35). Pair it with installRealisticFocus():
 *  under a dialog the page is inert, and a caret sent there must go nowhere, as in a browser. */
function renderInShell(events: CalendarEvent[] = fixtureEvents(), entry = '/calendar') {
  vi.mocked(fetchCalendar).mockResolvedValue(payload(events))
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider>
        <ConfirmProvider>
          <DetailPanelProvider>
            <Routes>
              <Route path="/elsewhere" element={<p>Elsewhere</p>} />
              <Route path="*" element={<CalendarPage />} />
            </Routes>
          </DetailPanelProvider>
        </ConfirmProvider>
        <Url />
        <Leave />
      </ToastProvider>
    </MemoryRouter>,
  )
}

const url = () => screen.getByTestId('url').textContent
const monthBox = () => screen.getByLabelText('Jump to month') as HTMLInputElement
/** The month on screen, read from the scope row's month box — the duplicate h2 beside it is gone
 *  (2026-09-13 spec §12, audit C-5). */
const shownMonth = (iso: string) => waitFor(() => expect(monthBox().value).toBe(iso.slice(0, 7)))
const cell = (day: string) =>
  document.querySelector(`[role="gridcell"][data-day="${day}"]`) as HTMLElement
/** The grid's ONE roving tab stop, as a day string — there must be exactly one, or the
 *  grid is unreachable by keyboard. */
const cursor = () => {
  const stops = Array.from(document.querySelectorAll('[role="gridcell"][data-day]')).filter(
    (c) => c.getAttribute('tabindex') === '0',
  )
  expect(stops).toHaveLength(1)
  return stops[0].getAttribute('data-day') as string
}
const chipIn = (day: string, prefix: string) =>
  Array.from(cell(day).querySelectorAll('button.cal-chip')).find((c) =>
    c.textContent?.startsWith(prefix),
  ) as HTMLElement
const v2Body = { amount: null, direction: 'neutral', recurrence: 'none', until: null }

/** jsdom has no Element.animate, and without it the dialog layer keeps no exit copy: stubbed for the tests about
 *  what that copy says (2026-12-09 dialog polish spec §6.1), then taken away again. */
async function withAnimate(run: () => Promise<void>): Promise<void> {
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
  try {
    await run()
  } finally {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
  }
}
/** The exit copy holding its success beat, and the word its Save says there. */
const beating = () => document.querySelector('.dialog-layer.is-beating')
const successWord = () => document.querySelector('.dialog-layer .busy-button.is-success .busy-button-label')?.textContent ?? null

beforeEach(() => {
  vi.clearAllMocks()
  clearSnapshots()
  vi.mocked(putCalendarOverrideLogged).mockImplementation(async (key, body) => ({ data: await putCalendarOverride(key, body), batchId: 'override-batch' }))
  vi.mocked(undoBatch).mockResolvedValue({ batch_id: 'undone', label: 'Restored event' } as Awaited<ReturnType<typeof undoBatch>>)
  vi.mocked(fetchHousehold).mockResolvedValue({
    people: [
      { id: 1, name: 'Ed', is_primary: true },
      { id: 2, name: 'Sam', is_primary: false },
    ],
    marriage_date: null,
  })
  vi.mocked(putCalendarOverride).mockResolvedValue({
    key: Q3_KEY,
    done: true,
    hidden: false,
    note: null,
    amount: null,
  })
})
afterEach(() => {
  cleanup()
  panelMock.api = undefined
})

describe('CalendarPage — month, views, grid', () => {
  it('fetches the month ± one and renders the ARIA grid with priced, capped chips', async () => {
    renderPage()
    await screen.findByRole('grid')
    expect(fetchCalendar).toHaveBeenCalledWith(...windowFor(MONTH))
    const vest = chipIn(DAY_16, 'RSU vest')
    expect(vest.querySelector('.cal-chip-short')?.textContent).toBe('RSU')
    expect(screen.getByRole('list', { name: 'Event sources' }).textContent).toContain('RSU vests')
    expect(vest.querySelector('.cal-chip-label')?.textContent).toBe('RSU vest · 4 grants')
    expect(vest.querySelector('.cal-chip-amount')?.textContent).toBe('~+$41.2k')
    expect(cell(DAY_15).querySelectorAll('button.cal-chip')).toHaveLength(2)
    expect(cell(DAY_15).querySelector('button.cal-more')?.textContent).toBe('+2 more')
    expect(screen.queryByText(/confirmed announcements only/)).toBeNull() // the caveat prose is gone
    expect(screen.getByRole('list', { name: 'Sources' }).textContent).toContain(
      'RSU vests — valued at the NVDA quote',
    )
  })

  it('?month=YYYY-MM drives the fetch; ‹ › and Today write the URL', async () => {
    renderPage(fixtureEvents(), `/calendar?month=${PREV.slice(0, 7)}`)
    await screen.findByRole('grid')
    expect(fetchCalendar).toHaveBeenCalledWith(...windowFor(PREV))
    expect(monthBox().value).toBe(PREV.slice(0, 7))
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }))
    expect(url()).toBe('/calendar') // the current month is never written
    await waitFor(() => expect(vi.mocked(fetchCalendar).mock.calls.at(-1)).toEqual(windowFor(MONTH)))
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
    expect(url()).toBe(`/calendar?month=${PREV.slice(0, 7)}`)
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(url()).toBe('/calendar')
  })

  it('mouse month navigation carries the keyboard cursor (2026-09-09 audit item 13)', async () => {
    // Only the active day's cell is in the tab order. ‹ › / Today / Jump changed the month
    // and left `activeDay` behind, so every month reached with the mouse had no tab stop at
    // all — Tab fell straight past the grid.
    renderPage()
    await screen.findByRole('grid')
    const today = todayIso()
    expect(cursor()).toBe(today)
    // ‹ › keep the day-of-month, clamped — the move PageUp/PageDown already make.
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }))
    expect(cursor()).toBe(shiftMonth(today, 1))
    expect(cursor().slice(0, 7)).toBe(NEXT.slice(0, 7))
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
    expect(cursor()).toBe(shiftMonth(shiftMonth(today, 1), -1))
    // A jump lands on the first of the month it names; Today lands on today.
    fireEvent.change(screen.getByLabelText('Jump to month'), { target: { value: '2027-03' } })
    expect(cursor()).toBe('2027-03-01')
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(cursor()).toBe(today)
  })

  it('the cursor follows a month changed from OUTSIDE the controls (item 13 follow-up)', async () => {
    // Back/Forward, a pasted ?month= link and the palette write the scope without going
    // through ‹ › / Today / Jump, so nothing there could move `activeDay` — and a cursor
    // left in a month that is no longer shown is a grid with no tab stop at all.
    const Jump = () => {
      const navigate = useNavigate()
      return (
        <>
          <button type="button" onClick={() => navigate('/calendar?month=2027-03')}>
            router jump
          </button>
          <button type="button" onClick={() => navigate(-1)}>
            router back
          </button>
        </>
      )
    }
    vi.mocked(fetchCalendar).mockResolvedValue(payload())
    render(
      <MemoryRouter initialEntries={['/calendar']}>
        <ToastProvider>
          <Routes>
            <Route
              path="*"
              element={
                <>
                  <CalendarPage />
                  <Jump />
                </>
              }
            />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    )
    await screen.findByRole('grid')
    expect(cursor()).toBe(todayIso())
    fireEvent.click(screen.getByRole('button', { name: 'router jump' }))
    await shownMonth('2027-03-01')
    // Today is not in March 2027, so the cursor is that month's first day.
    expect(cursor()).toBe('2027-03-01')
    // ...and Back is a month change too: today is in it, so the cursor is today.
    fireEvent.click(screen.getByRole('button', { name: 'router back' }))
    await shownMonth(MONTH)
    expect(cursor()).toBe(todayIso())
  })

  it('accepts a legacy YYYY-MM-DD month link and the month input jumps', async () => {
    renderPage(fixtureEvents(), `/calendar?month=${PREV}`)
    await screen.findByRole('grid')
    await waitFor(() => expect(url()).toBe(`/calendar?month=${PREV.slice(0, 7)}`))
    fireEvent.change(screen.getByLabelText('Jump to month'), { target: { value: '2027-03' } })
    expect(url()).toBe('/calendar?month=2027-03')
    await waitFor(() =>
      expect(vi.mocked(fetchCalendar).mock.calls.at(-1)).toEqual(windowFor('2027-03-01')),
    )
  })

  it('opens a phone on List and preserves an explicit Grid selection', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    try {
      renderPage(fixtureEvents(), '/calendar')
      await screen.findByText('Payday')
      expect(screen.queryByRole('grid')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Grid' }))
      expect(url()).toBe('/calendar?view=grid')
      await screen.findByRole('grid')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('?view=list renders the accessible list with amounts instead of the grid', async () => {
    renderPage(fixtureEvents(), '/calendar?view=list')
    await screen.findByText('Payday')
    expect(screen.queryByRole('grid')).toBeNull()
    const list = document.querySelector('.cal-list') as HTMLElement
    expect(list.textContent).toContain('+$6.8k')
    // A fold's parts carry FORMATTED money, not the wire's raw decimal string
    // (2026-09-09 audit item 53).
    expect(list.textContent).toContain('2025 offer $41,200.00')
    expect(list.textContent).not.toContain('$41200.00')
    fireEvent.click(screen.getByRole('button', { name: 'Grid' }))
    expect(url()).toBe('/calendar')
    await screen.findByRole('grid')
  })

  // A reminder's parts carry no money (2026-09-23 spec §T6; spec review M4): its row is its label
  // — which already names both parts — never "Oct 1 balances —, September spending & take-home —".
  it('?view=list lists a reminder by its label, with no dashes for money it never had', async () => {
    const reminder = calendarEvent({
      date: DAY_15,
      type: 'update_due',
      label: 'Monthly update — Oct 1 balances · September spending & take-home',
      short_label: 'Monthly update',
      items: [
        { label: 'Oct 1 balances', amount: null, person_id: null, detail: 'not recorded yet' },
        { label: 'September spending & take-home', amount: null, person_id: null, detail: 'not entered' },
      ],
    })
    renderPage([reminder, ...fixtureEvents()], '/calendar?view=list')
    const row = await screen.findByRole('button', { name: /^Monthly update — Oct 1 balances/ })
    expect(row.textContent).toBe('Monthly update — Oct 1 balances · September spending & take-home')
    // A fold with money still lists its parts with their figures.
    expect((document.querySelector('.cal-list') as HTMLElement).textContent).toContain('2025 offer $41,200.00')
  })

  it('the strip totals the visible month', async () => {
    renderPage()
    await screen.findByRole('grid')
    expect(screen.getByRole('group', { name: 'Scheduled in' }).textContent).toContain('$6,812.44')
    expect(screen.getByRole('group', { name: 'Scheduled out' }).textContent).toContain('~$2,400.00')
    expect(screen.getByRole('group', { name: 'Vesting' }).textContent).toContain('~$41,200.00')
  })

  it('exports the fetched window through the server renderer', async () => {
    vi.mocked(downloadCalendarIcs).mockResolvedValue(undefined)
    renderPage()
    await screen.findByRole('grid')
    fireEvent.click(screen.getByRole('button', { name: 'Add to calendar (.ics)' }))
    // The window, not the events on screen: the server re-composes it so the file carries
    // overrides and folded items the page never held.
    expect(downloadCalendarIcs).toHaveBeenCalledWith(...windowFor(MONTH))
  })

  it('reports a failed export in a toast', async () => {
    vi.mocked(downloadCalendarIcs).mockRejectedValue(new ApiError('export blew up', 500))
    renderPage()
    await screen.findByRole('grid')
    fireEvent.click(screen.getByRole('button', { name: 'Add to calendar (.ics)' }))
    // A toast, not the frame's error line: the month on screen loaded fine.
    expect(await screen.findByText('export blew up')).toBeTruthy()
  })

  it('shows the frame error with Retry on a failed first load', async () => {
    vi.mocked(fetchCalendar).mockRejectedValueOnce(new ApiError('calendar down', 500))
    vi.mocked(fetchCalendar).mockResolvedValueOnce(payload())
    render(
      <MemoryRouter>
        <ToastProvider>
          <CalendarPage />
        </ToastProvider>
      </MemoryRouter>,
    )
    // .error-banner, not role="alert": the toast region carries that role too, always.
    expect(
      (await screen.findByText(/Couldn't load the calendar/)).closest('.error-banner'),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByRole('grid')
  })
})

// The "+N more" / day-number drawer is the day dialog (2026-12-09 dialog surfaces §8 P5). It replaced
// '"+N more" and the day number open the drawer; Escape returns focus to the cell', which found the
// drawer by its old name ("{date} — {n} events") outside any provider: the dialog's name is the date,
// its count the subtitle, and only the shell's provider makes it a dialog. '"Add event on {day}" leaves
// the drawer for the FORM, not back onto the grid' is here too, as the C8 replace (spec §10.3).
describe('CalendarPage — the day dialog (2026-12-09 dialog surfaces §8 P5)', () => {
  let restoreFocus: () => void = () => {}
  beforeEach(() => { restoreFocus = installRealisticFocus() })
  afterEach(() => restoreFocus())

  const backdropClick = () => {
    const backdrop = document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement
    fireEvent.pointerDown(backdrop)
    fireEvent.click(backdrop)
  }

  it('"+N more" and the day number open it; Escape and a click outside close it, the caret back on the day', async () => {
    renderInShell()
    await screen.findByRole('grid')
    const more = cell(DAY_15).querySelector('button.cal-more') as HTMLElement
    expect(more.getAttribute('aria-haspopup')).toBe('dialog')
    more.focus()
    fireEvent.click(more)
    const dialog = await screen.findByRole('dialog', { name: formatDate(DAY_15) })
    expect(dialog.classList.contains('dialog-m')).toBe(true)
    expect(dialog.querySelector('.dialog-subtitle')?.textContent).toBe('4 events')
    expect(dialog.textContent).toContain('Ex-dividend — NVDA')
    expect(document.activeElement).toBe(dialog)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // The cell, not "+N more" (the element the dialog opened from): the page's landing once it is live.
    expect(document.activeElement).toBe(cell(DAY_15))

    const number = screen.getByRole('button', { name: `Open ${formatDate(DAY_16)}` })
    expect(number.getAttribute('aria-haspopup')).toBe('dialog')
    number.focus()
    fireEvent.click(number)
    const next = await screen.findByRole('dialog', { name: formatDate(DAY_16) })
    expect(next.querySelector('.dialog-subtitle')?.textContent).toBe('1 event')
    // A dialog of details: a click outside puts it away too.
    backdropClick()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(cell(DAY_16))
  })

  it('Enter or Space on the focused day opens it; "Close the day" puts it away', async () => {
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(cell(DAY_16))
    cell(DAY_16).focus()
    fireEvent.keyDown(cell(DAY_16), { key: 'Enter' })
    expect(await screen.findByRole('dialog', { name: formatDate(DAY_16) })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close the day' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(cell(DAY_16))
    fireEvent.keyDown(cell(DAY_16), { key: ' ' })
    expect(await screen.findByRole('dialog', { name: formatDate(DAY_16) })).toBeTruthy()
  })

  // C8: the form never stacks on the day. Its Escape would otherwise hand the caret back to the day.
  it('"Add event on {date}" REPLACES it with the form: one dialog, no way back, the caret in the date box', async () => {
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(cell(DAY_15).querySelector('button.cal-more') as HTMLElement)
    const day = await screen.findByRole('dialog', { name: formatDate(DAY_15) })
    fireEvent.click(within(day).getByRole('button', { name: `Add event on ${formatDate(DAY_15)}` }))
    const form = await screen.findByRole('dialog', { name: `Add event on ${formatDate(DAY_15)}` })
    expect(screen.getAllByRole('dialog')).toEqual([form])
    expect(within(form).queryByRole('button', { name: /^Back to/ })).toBeNull()
    const date = within(form).getByLabelText('Date') as HTMLInputElement
    expect(date.value).toBe(DAY_15)
    expect(document.activeElement).toBe(date)
  })

  // The day left as the form replaced it, so the form's Cancel has no day to hand the caret back to: it
  // lands on the header's Add event, the landmark that outlives every opener (review P2-M7).
  it('Cancel after "Add event on {date}" lands on the header\'s Add event, the day not reopened', async () => {
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(cell(DAY_15).querySelector('button.cal-more') as HTMLElement)
    const day = await screen.findByRole('dialog', { name: formatDate(DAY_15) })
    fireEvent.click(within(day).getByRole('button', { name: `Add event on ${formatDate(DAY_15)}` }))
    const form = await screen.findByRole('dialog', { name: `Add event on ${formatDate(DAY_15)}` })
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add event' })))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(createCustomEvent).not.toHaveBeenCalled()
  })

  it("an event's Edit replaces it the same way, and the form's Cancel lands on the event's chip", async () => {
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(cell(DAY_15).querySelector('button.cal-more') as HTMLElement)
    const day = await screen.findByRole('dialog', { name: formatDate(DAY_15) })
    fireEvent.click(within(day).getByRole('button', { name: /^Car insurance/ }))
    fireEvent.click(within(day).getByRole('button', { name: 'Edit' }))
    const form = await screen.findByRole('dialog', { name: 'Edit event' })
    expect(screen.getAllByRole('dialog')).toEqual([form])
    expect(within(form).queryByRole('button', { name: /^Back to/ })).toBeNull()
    expect(document.activeElement).toBe(within(form).getByLabelText('Title'))
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(chipIn(DAY_15, 'Car insurance')))
  })

  // Hide takes the row (and the button pressed) away; the page's own landing, the cell, is inert under
  // the dialog. The caret stays with the day.
  it('Hide inside it keeps the caret in the dialog as the row leaves', async () => {
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(cell(DAY_15).querySelector('button.cal-more') as HTMLElement)
    const day = await screen.findByRole('dialog', { name: formatDate(DAY_15) })
    fireEvent.click(within(day).getByRole('button', { name: /^Payday/ }))
    const hide = within(day).getByRole('button', { name: 'Hide' })
    hide.focus()
    fireEvent.click(hide)
    expect(within(day).queryByRole('button', { name: /^Payday/ })).toBeNull()
    expect(day.querySelector('.dialog-subtitle')?.textContent).toBe('3 events')
    expect(document.activeElement).toBe(day)
    await screen.findByText('Hid Payday')
    expect(document.activeElement).toBe(day)
  })

  // The event has two elements while the day is open: its chip in the grid, first in the document but
  // inert under the scrim, and its row in the dialog. The row the reader pressed Delete in is the one
  // that fades (review P1-M3).
  it("a Delete inside it fades the dialog's row, not the chip under the scrim", async () => {
    let answer: (value: { batchId: string | null }) => void = () => {}
    vi.mocked(deleteCustomEvent).mockReturnValue(new Promise((resolve) => { answer = resolve }))
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(cell(DAY_15).querySelector('button.cal-more') as HTMLElement)
    const day = await screen.findByRole('dialog', { name: formatDate(DAY_15) })
    const row = within(day).getByRole('button', { name: /^Car insurance/ })
    fireEvent.click(row)
    fireEvent.click(within(day).getByRole('button', { name: 'Delete' }))
    expect(deleteCustomEvent).toHaveBeenCalledWith(41)
    const chip = chipIn(DAY_15, 'Car insurance')
    expect(chip.dataset.eventKey).toBe(row.dataset.eventKey)
    expect(row.hasAttribute('data-leaving')).toBe(true)
    expect(chip.hasAttribute('data-leaving')).toBe(false)
    vi.mocked(fetchCalendar).mockResolvedValue(payload(fixtureEvents().filter((event) => event.id !== 41)))
    await act(async () => answer({ batchId: 'event-delete' }))
    await screen.findByRole('button', { name: 'Undo' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  // Every opener of the day — the day number, "+N more", Enter on the cell — hands the caret back to the
  // cell. A Delete inside it closes it with no landing of the page's own (the caret is not lost once the
  // dialog has put it back), so the dialog's returnTo is the landing (review P1-M1).
  it('a Delete inside a day opened by mouse leaves the caret on the cell, not on the opener', async () => {
    vi.mocked(deleteCustomEvent).mockResolvedValue({ batchId: 'event-delete' })
    renderInShell()
    await screen.findByRole('grid')
    const number = screen.getByRole('button', { name: `Open ${formatDate(DAY_15)}` })
    number.focus()
    fireEvent.click(number)
    const day = await screen.findByRole('dialog', { name: formatDate(DAY_15) })
    fireEvent.click(within(day).getByRole('button', { name: /^Car insurance/ }))
    vi.mocked(fetchCalendar).mockResolvedValue(payload(fixtureEvents().filter((event) => event.id !== 41)))
    const remove = within(day).getByRole('button', { name: 'Delete' })
    remove.focus()
    fireEvent.click(remove)
    await screen.findByRole('button', { name: 'Undo' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(cell(DAY_15))
  })
})

// Your figure on the page (2026-12-09 dialog surfaces §4 #12, §10.3 C9 and D17): over the chip popover,
// which stays mounted under it, and stacked over the day dialog.
describe('CalendarPage — Your figure over the popover and over the day', () => {
  let restoreFocus: () => void = () => {}
  beforeEach(() => { restoreFocus = installRealisticFocus() })
  afterEach(() => restoreFocus())

  const Q3_LABEL = 'Tax deadline — Q3 estimated payment'
  const popover = () => document.querySelector('.cal-popover') as HTMLElement | null
  /** The Q3 chip's popover, then Your figure in it. */
  const openFromPopover = async () => {
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(chipIn(DAY_15, 'Q3 est. tax'))
    const trigger = within(screen.getByRole('dialog', { name: Q3_LABEL })).getByRole('button', { name: 'Your figure' })
    trigger.focus()
    fireEvent.click(trigger)
    return screen.findByRole('dialog', { name: `Your figure — ${Q3_LABEL}` })
  }

  it('opens over the popover, which stays; a press inside is no press outside it; Escape closes the dialog only', async () => {
    const figure = await openFromPopover()
    const amount = within(figure).getByLabelText('Amount you paid')
    expect(document.activeElement).toBe(amount)
    expect(popover()).not.toBeNull()
    fireEvent.mouseDown(within(figure).getByLabelText('Note'))
    expect(popover()).not.toBeNull()
    expect(chipIn(DAY_15, 'Q3 est. tax').getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(amount, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: `Your figure — ${Q3_LABEL}` })).toBeNull())
    expect(popover()).not.toBeNull()
    // Close focuses the trigger, in the popover.
    expect(document.activeElement).toBe(within(popover() as HTMLElement).getByRole('button', { name: 'Your figure' }))
    // The popover's own Escape still closes it.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    expect(popover()).toBeNull()
    expect(document.activeElement).toBe(chipIn(DAY_15, 'Q3 est. tax'))
  })

  // A browser runs React's microtask between two document listeners: the provider's Escape has closed
  // the dialog and its DOM is gone before the popover's listener hears the key — the key's target is
  // detached by then. flushSync, from a listener between the two, stands in for that checkpoint.
  it("ignores the dialog's Escape even once the dialog has left the document", async () => {
    let figureWasConnected: boolean | null = null
    let amount: HTMLElement | null = null
    const checkpoint = () => {
      flushSync(() => {})
      figureWasConnected = amount?.isConnected ?? null
    }
    renderInShell()
    await screen.findByRole('grid')
    // After the provider's listener (mounted with the shell), before the popover's (added as it opens).
    document.addEventListener('keydown', checkpoint)
    try {
      fireEvent.click(chipIn(DAY_15, 'Q3 est. tax'))
      fireEvent.click(within(screen.getByRole('dialog', { name: Q3_LABEL })).getByRole('button', { name: 'Your figure' }))
      const figure = await screen.findByRole('dialog', { name: `Your figure — ${Q3_LABEL}` })
      amount = within(figure).getByLabelText('Amount you paid')
      fireEvent.keyDown(amount, { key: 'Escape' })
      expect(figureWasConnected).toBe(false)
      expect(popover()).not.toBeNull()
    } finally {
      document.removeEventListener('keydown', checkpoint)
    }
  })

  it('Save figure sends the full override body and closes on success, the caret on Your figure in the open popover', async () => {
    const figure = await openFromPopover()
    fireEvent.change(within(figure).getByLabelText('Amount you paid'), { target: { value: '2350' } })
    fireEvent.click(within(figure).getByRole('button', { name: 'Save figure' }))
    expect(putCalendarOverride).toHaveBeenCalledWith(Q3_KEY, { done: false, hidden: false, note: null, amount: '2350' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: `Your figure — ${Q3_LABEL}` })).toBeNull())
    expect(popover()).not.toBeNull()
    await waitFor(() =>
      expect(document.activeElement).toBe(within(popover() as HTMLElement).getByRole('button', { name: 'Your figure' })),
    )
  })

  // Its Cancel stays live while an override is on the wire, and a close made then is no save: only the save's own
  // close — which finds the override settled — says "Saved" (2026-12-09 dialog polish spec §6.1, review A2).
  it('a Cancel pressed while the figure is on the wire plays no "Saved"; the save that closes it does', async () => {
    await withAnimate(async () => {
      let finish: (value: Awaited<ReturnType<typeof putCalendarOverride>>) => void = () => {}
      vi.mocked(putCalendarOverride).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
      const figure = await openFromPopover()
      fireEvent.change(within(figure).getByLabelText('Amount you paid'), { target: { value: '2350' } })
      const save = within(figure).getByRole('button', { name: 'Save figure' })
      fireEvent.click(save)
      await waitFor(() => expect(save.getAttribute('aria-busy')).toBe('true'))
      fireEvent.click(within(figure).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: `Your figure — ${Q3_LABEL}` })).toBeNull())
      expect(beating()).toBeNull()
      expect(successWord()).toBeNull()
      await act(async () => finish({ key: Q3_KEY, done: false, hidden: false, note: null, amount: '2350' }))
      expect(successWord()).toBeNull()

      const trigger = () => within(popover() as HTMLElement).getByRole('button', { name: 'Your figure' })
      await waitFor(() => expect(trigger().getAttribute('aria-disabled')).toBeNull())
      fireEvent.click(trigger())
      const again = await screen.findByRole('dialog', { name: `Your figure — ${Q3_LABEL}` })
      fireEvent.change(within(again).getByLabelText('Amount you paid'), { target: { value: '2410' } })
      fireEvent.click(within(again).getByRole('button', { name: 'Save figure' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: `Your figure — ${Q3_LABEL}` })).toBeNull())
      expect(beating()).not.toBeNull()
      expect(successWord()).toBe('Saved')
    })
  })

  // An Escape during the beat is the beat's (2026-12-09 dialog polish spec §6.1): the provider claims it and the fade
  // begins. The popover under the copy, whose listener hears the key after the provider's, stays open (review nit 2).
  it('an Escape that skips the "Saved" beat leaves the popover open; the next Escape closes it', async () => {
    await withAnimate(async () => {
      const figure = await openFromPopover()
      fireEvent.change(within(figure).getByLabelText('Amount you paid'), { target: { value: '2350' } })
      fireEvent.click(within(figure).getByRole('button', { name: 'Save figure' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: `Your figure — ${Q3_LABEL}` })).toBeNull())
      expect(beating()).not.toBeNull()
      const trigger = within(popover() as HTMLElement).getByRole('button', { name: 'Your figure' })
      await waitFor(() => expect(document.activeElement).toBe(trigger))
      const fading = () => document.querySelector('.dialog-layer.is-leaving')
      expect(fading()).toBeNull()
      fireEvent.keyDown(trigger, { key: 'Escape' })
      expect(fading()).not.toBeNull()
      expect(popover()).not.toBeNull()
      expect(document.activeElement).toBe(trigger)
      // The beat is over: Escape is the popover's again.
      fireEvent.keyDown(trigger, { key: 'Escape' })
      expect(popover()).toBeNull()
      expect(document.activeElement).toBe(chipIn(DAY_15, 'Q3 est. tax'))
    })
  })

  // The dialog's content is portaled, but React events follow the React tree — and the popover's dialog
  // sits inside the grid there. A key typed in it is the dialog's: it edits the box, and never moves the
  // grid's day or month under the scrim (PageDown would have closed the popover, and the dialog with it).
  it("keeps the keys typed in it: the grid's day and month stay put, the dialog open", async () => {
    const figure = await openFromPopover()
    const before = cursor()
    const amount = within(figure).getByLabelText('Amount you paid')
    for (const key of ['ArrowLeft', 'ArrowDown', 'Home', 'End', 'PageDown', 'PageUp']) {
      expect(fireEvent.keyDown(amount, { key })).toBe(true)
    }
    expect(cursor()).toBe(before)
    expect(url()).toBe('/calendar')
    expect(screen.getByRole('dialog', { name: `Your figure — ${Q3_LABEL}` })).toBe(figure)
    expect(document.activeElement).toBe(amount)
  })

  it('stacks over the day dialog: Back to the day, by Escape or by Back, lands on its Your figure', async () => {
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(cell(DAY_15).querySelector('button.cal-more') as HTMLElement)
    const day = await screen.findByRole('dialog', { name: formatDate(DAY_15) })
    fireEvent.click(within(day).getByRole('button', { name: /^Payday/ }))
    fireEvent.click(within(day).getByRole('button', { name: 'Your figure' }))
    const figure = await screen.findByRole('dialog', { name: 'Your figure — Payday' })
    expect(within(figure).getByRole('button', { name: `Back to ${formatDate(DAY_15)}` })).toBeTruthy()
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    const again = await screen.findByRole('dialog', { name: formatDate(DAY_15) })
    await waitFor(() => expect(document.activeElement).toBe(within(again).getByRole('button', { name: 'Your figure' })))

    fireEvent.click(within(again).getByRole('button', { name: 'Your figure' }))
    const second = await screen.findByRole('dialog', { name: 'Your figure — Payday' })
    fireEvent.click(within(second).getByRole('button', { name: `Back to ${formatDate(DAY_15)}` }))
    const third = await screen.findByRole('dialog', { name: formatDate(DAY_15) })
    await waitFor(() => expect(document.activeElement).toBe(within(third).getByRole('button', { name: 'Your figure' })))
  })

  // × is the whole dialog layer's, not the top dialog's (the foundation's I3): over the day it closes Your
  // figure and the day together, nothing saved, and the caret goes back to the day's cell. Pinned as it
  // stands (review P2-M7).
  it("× on it over the day closes both dialogs, the caret back on the day's cell", async () => {
    renderInShell()
    await screen.findByRole('grid')
    const more = cell(DAY_15).querySelector('button.cal-more') as HTMLElement
    more.focus()
    fireEvent.click(more)
    const day = await screen.findByRole('dialog', { name: formatDate(DAY_15) })
    fireEvent.click(within(day).getByRole('button', { name: /^Payday/ }))
    fireEvent.click(within(day).getByRole('button', { name: 'Your figure' }))
    const figure = await screen.findByRole('dialog', { name: 'Your figure — Payday' })
    fireEvent.click(within(figure).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toEqual([]))
    expect(putCalendarOverride).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(cell(DAY_15)))
  })

  // The list's rows open the same details. From a list row Your figure is a dialog of its own — a stack
  // of one, no Back — and its close lands on Your figure in the row (review P2-M7).
  it('opens from a list row on its own, no Back; Escape lands on Your figure in the row', async () => {
    renderInShell(fixtureEvents(), '/calendar?view=list')
    fireEvent.click(await screen.findByRole('button', { name: /^Payday/ }))
    const expansion = document.querySelector('.cal-list-expansion') as HTMLElement
    const trigger = within(expansion).getByRole('button', { name: 'Your figure' })
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    trigger.focus()
    fireEvent.click(trigger)
    const figure = await screen.findByRole('dialog', { name: 'Your figure — Payday' })
    expect(screen.getAllByRole('dialog')).toEqual([figure])
    expect(within(figure).queryByRole('button', { name: /^Back to/ })).toBeNull()
    const amount = within(figure).getByLabelText('Amount you paid')
    expect(document.activeElement).toBe(amount)
    fireEvent.keyDown(amount, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(trigger)
    expect(trigger.closest('.cal-list-expansion')).not.toBeNull()
  })
})

describe('CalendarPage — form, arrivals, land-on-save', () => {
  it('?add=1&date= opens the form prefilled and is consumed with a replace', async () => {
    renderPage(fixtureEvents(), `/calendar?add=1&date=${DAY_16}`)
    expect(await screen.findByRole('heading', { name: 'Add event' })).toBeTruthy()
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe(DAY_16)
    await waitFor(() => expect(url()).toBe('/calendar'))
  })

  it('Add event defaults to the active day and posts every v2 field', async () => {
    vi.mocked(createCustomEvent).mockResolvedValue({ id: 99, date: MONTH, label: 'Rent', detail: null, person_id: null, amount: '2400', direction: 'out', recurrence: 'monthly', until: addMonths(MONTH, 3) })
    renderPage()
    await screen.findByRole('grid')
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe(todayIso())
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: ' Rent ' } })
    fireEvent.change(screen.getByLabelText('Amount (optional)'), { target: { value: '2400' } })
    fireEvent.change(screen.getByLabelText('Direction'), { target: { value: 'out' } })
    fireEvent.change(screen.getByLabelText('Repeats'), { target: { value: 'monthly' } })
    fireEvent.change(screen.getByLabelText('Until (optional)'), {
      target: { value: addMonths(MONTH, 3) },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save event' }))
    expect(createCustomEvent).toHaveBeenCalledWith({
      date: todayIso(),
      label: 'Rent',
      detail: null,
      person_id: null,
      amount: '2400',
      direction: 'out',
      recurrence: 'monthly',
      until: addMonths(MONTH, 3),
    })
    await waitFor(() => expect(vi.mocked(fetchCalendar)).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'Save event' })).toBeNull()
  })

  it('saving into another month lands the grid there', async () => {
    const day = `${NEXT.slice(0, 8)}10`
    vi.mocked(createCustomEvent).mockResolvedValue({ id: 99, date: day, label: 'Trip', detail: null, person_id: null, amount: null, direction: 'neutral', recurrence: 'none', until: null })
    renderPage()
    await screen.findByRole('grid')
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: day } })
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Trip' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save event' }))
    await waitFor(() => expect(url()).toBe(`/calendar?month=${NEXT.slice(0, 7)}`))
    await waitFor(() => expect(vi.mocked(fetchCalendar).mock.calls.at(-1)).toEqual(windowFor(NEXT)))
    expect(cell(day).getAttribute('tabindex')).toBe('0')
  })

  it('Edit prefills from the popover and PATCHes the whole row', async () => {
    vi.mocked(updateCustomEvent).mockResolvedValue({ id: 41, date: DAY_15, label: 'Renewal', detail: 'policy 8841', person_id: null, ...v2Body } as never)
    renderPage()
    await screen.findByRole('grid')
    fireEvent.click(chipIn(DAY_15, 'Car insurance'))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Car insurance')
    expect((screen.getByLabelText('Repeats') as HTMLSelectElement).value).toBe('none')
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Renewal' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(updateCustomEvent).toHaveBeenCalledWith(41, {
      date: DAY_15,
      label: 'Renewal',
      detail: 'policy 8841',
      person_id: null,
      ...v2Body,
    })
  })

  // Plan A review finding: the edit form used to hard-code amount/direction/recurrence/until
  // to their empty values, so a label tweak on a priced recurring row wiped its money AND
  // its series on the full-replace PATCH. The four fields round-trip through form state.
  it('a label tweak on a priced recurring row keeps its money and its series', async () => {
    const seriesStart = `${PREV.slice(0, 8)}01`
    vi.mocked(updateCustomEvent).mockResolvedValue({ id: 42, date: seriesStart, label: 'Rent (raised)', detail: null, person_id: null, amount: '2400.00', direction: 'out', recurrence: 'monthly', until: null })
    renderPage([
      calendarEvent({ date: DAY_16, type: 'custom', label: 'Rent', short_label: 'Rent', id: 42, amount: '2400.00', direction: 'out', basis: 'confirmed', recurrence: 'monthly', until: null, series_start: seriesStart }),
    ])
    await screen.findByRole('grid')
    fireEvent.click(chipIn(DAY_16, 'Rent'))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    // A series edits from its START, not from the occurrence that was clicked.
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe(seriesStart)
    expect((screen.getByLabelText('Amount (optional)') as HTMLInputElement).value).toBe('$2,400.00')
    expect((screen.getByLabelText('Direction') as HTMLSelectElement).value).toBe('out')
    expect((screen.getByLabelText('Repeats') as HTMLSelectElement).value).toBe('monthly')
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Rent (raised)' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(updateCustomEvent).toHaveBeenCalledWith(42, {
      date: seriesStart,
      label: 'Rent (raised)',
      detail: null,
      person_id: null,
      amount: '2400.00',
      direction: 'out',
      recurrence: 'monthly',
      until: null,
    })
  })

  it('STRIPS a stamped person suffix before editing', async () => {
    renderPage([
      calendarEvent({ date: DAY_15, type: 'custom', label: 'Dentist — Sam', short_label: 'Dentist — Sam', id: 41, person_id: 2 }),
    ])
    await screen.findByRole('grid')
    fireEvent.click(chipIn(DAY_15, 'Dentist'))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Dentist')
    expect((screen.getByLabelText('Person') as HTMLSelectElement).value).toBe('2')
  })

  it('Delete offers exact batch Undo and confirms the restoration', async () => {
    vi.mocked(deleteCustomEvent).mockResolvedValue({ batchId: 'event-delete' })
    vi.mocked(createCustomEvent).mockResolvedValue({ id: 77, date: DAY_15, label: 'Car insurance', detail: 'policy 8841', person_id: null, ...v2Body } as never)
    renderPage()
    await screen.findByRole('grid')
    fireEvent.click(chipIn(DAY_15, 'Car insurance'))
    vi.mocked(fetchCalendar).mockResolvedValue(payload(fixtureEvents().filter((event) => event.id !== 41)))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(deleteCustomEvent).toHaveBeenCalledWith(41)
    const undo = await screen.findByRole('button', { name: 'Undo' })
    vi.mocked(fetchCalendar).mockResolvedValue(payload())
    fireEvent.click(undo)
    await screen.findByText('Restored Car insurance')
    expect(undoBatch).toHaveBeenCalledWith('event-delete')
    expect(createCustomEvent).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(chipIn(DAY_15, 'Car insurance')))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  // The delete path reports the same way an override does (v1's deliberate choice, kept):
  // a DELETE that failed did not make the month on screen untrue, so the frame's stale line
  // would be blaming the calendar for someone else's failure.
  it('a failed delete toasts and leaves the frame alone', async () => {
    renderPage()
    await screen.findByRole('grid')
    vi.mocked(deleteCustomEvent).mockRejectedValueOnce(new ApiError('delete refused', 409))
    fireEvent.click(chipIn(DAY_15, 'Car insurance'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect((await screen.findByText('delete refused')).closest('.toast-error')).toBeTruthy()
    expect(document.querySelector('.page-frame-stale')).toBeNull()
  })

  // Plan A review finding: Undo re-POSTed the CLICKED occurrence's date, which re-anchored a
  // deleted series mid-series (a weekly row deleted from its third occurrence came back
  // starting there). The series' own start is what a restore has to send.
  it('Undo restores a series from its start, not from the clicked occurrence', async () => {
    const seriesStart = `${PREV.slice(0, 8)}05`
    vi.mocked(deleteCustomEvent).mockResolvedValue({ batchId: 'event-delete' })
    vi.mocked(createCustomEvent).mockResolvedValue({ id: 78, date: seriesStart, label: 'Piano lesson', detail: null, person_id: null, amount: '60.00', direction: 'out', recurrence: 'weekly', until: null })
    renderPage([
      calendarEvent({ date: DAY_16, type: 'custom', label: 'Piano lesson', short_label: 'Piano lesson', id: 43, amount: '60.00', direction: 'out', basis: 'confirmed', recurrence: 'weekly', until: null, series_start: seriesStart }),
    ])
    await screen.findByRole('grid')
    fireEvent.click(chipIn(DAY_16, 'Piano lesson'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await screen.findByText('Restored Piano lesson')
    expect(undoBatch).toHaveBeenCalledWith('event-delete')
    expect(createCustomEvent).not.toHaveBeenCalled()
  })
})

describe('CalendarPage — overrides', () => {
  it('Mark done PUTs the full override body and refetches', async () => {
    renderPage()
    await screen.findByRole('grid')
    fireEvent.click(chipIn(DAY_15, 'Q3 est. tax'))
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
    expect(putCalendarOverride).toHaveBeenCalledWith(Q3_KEY, {
      done: true,
      hidden: false,
      note: null,
      amount: null,
    })
    await waitFor(() => expect(vi.mocked(fetchCalendar)).toHaveBeenCalledTimes(2))
  })

  it('Hide toasts with an Undo that unhides', async () => {
    renderPage()
    await screen.findByRole('grid')
    fireEvent.click(chipIn(DAY_15, 'Q3 est. tax'))
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }))
    expect(putCalendarOverride).toHaveBeenCalledWith(Q3_KEY, {
      done: false,
      hidden: true,
      note: null,
      amount: null,
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await screen.findByText('Restored Tax deadline — Q3 estimated payment')
    expect(undoBatch).toHaveBeenCalledWith('override-batch')
    expect(putCalendarOverride).toHaveBeenCalledTimes(1)
  })

  // A write that failed is not the month's data going stale: the frame's line would blame
  // the calendar for a PUT (house rule — actions report through toasts).
  it('a failed override toasts and leaves the frame alone', async () => {
    renderPage()
    await screen.findByRole('grid')
    vi.mocked(putCalendarOverride).mockRejectedValueOnce(new ApiError('override refused', 409))
    fireEvent.click(chipIn(DAY_15, 'Q3 est. tax'))
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
    expect((await screen.findByText('override refused')).closest('.toast-error')).toBeTruthy()
    expect(document.querySelector('.page-frame-stale')).toBeNull()
  })

  it('a hidden event is off the grid but Unhide-able from the list', async () => {
    renderPage([{ ...fixtureEvents()[2], hidden: true }, fixtureEvents()[1]], '/calendar?view=list')
    await screen.findByText('Payday')
    const hiddenRow = screen.getByRole('button', { name: /Tax deadline — Q3/ })
    expect(hiddenRow.classList.contains('is-hidden')).toBe(true)
    fireEvent.click(hiddenRow)
    expect(screen.getByRole('button', { name: 'Unhide' })).toBeTruthy()
  })
})

describe('CalendarPage — snapshot cache', () => {
  it('paints a seeded month instantly and pages to a seen month before its fetch resolves', async () => {
    setSnapshot(`calendar:${MONTH}`, payload())
    setSnapshot(
      `calendar:${NEXT}`,
      payload([
        calendarEvent({ date: `${NEXT.slice(0, 8)}09`, type: 'custom', label: 'Next-month seed', short_label: 'Next-month seed', id: 77 }),
      ]),
    )
    vi.mocked(fetchCalendar).mockReturnValue(new Promise(() => {}))
    render(
      <MemoryRouter>
        <ToastProvider>
          <CalendarPage />
        </ToastProvider>
      </MemoryRouter>,
    )
    // The top-priority chip of the crowded day — Payday sits behind its "+2 more".
    expect(chipIn(DAY_15, 'Car insurance')).toBeTruthy()
    expect(fetchCalendar).toHaveBeenCalledWith(...windowFor(MONTH))
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }))
    await shownMonth(NEXT)
    expect(chipIn(`${NEXT.slice(0, 8)}09`, 'Next-month seed')).toBeTruthy()
    await waitFor(() => expect(fetchCalendar).toHaveBeenCalledTimes(2))
  })
})

// The event form's surface (2026-12-09 dialog surfaces §4 #11): a centered dialog, calendar-add, size m, a
// form dialog (×, Escape and a click outside are Cancel, asking first when the form was changed — 2026-12-09
// dialog polish D33, D35), mounted on open. It replaced the shell's
// detail panel (2026-09-13 spec §12): the panel-mock test now pins the dialog's request, and the two
// real-provider tests ('hosts the form in a real provider…', 'saves from the panel…') run in the shell with
// browser focus rules — the caret is in the date box at once, no frame later.
describe('CalendarPage — the event form in a dialog (2026-12-09 dialog surfaces §4 #11)', () => {
  let restoreFocus: () => void = () => {}
  beforeEach(() => { restoreFocus = installRealisticFocus() })
  afterEach(() => restoreFocus())

  const backdropClick = () => {
    const backdrop = document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement
    fireEvent.pointerDown(backdrop)
    fireEvent.click(backdrop)
  }
  const saved = (date: string, id = 99) => ({ id, date, label: 'Trip', detail: null, person_id: null, amount: null, direction: 'neutral', recurrence: 'none', until: null }) as Awaited<ReturnType<typeof createCustomEvent>>

  it('asks the dialog layer for the form — calendar-add, m, a form dialog — and mounts no inline card', async () => {
    const open = vi.fn()
    const close = vi.fn()
    panelMock.api = { activeId: null, dialogOpen: false, dialogShown: false, dockId: null, mode: 'dock', open, update: vi.fn(), close, back: vi.fn(), setMode: vi.fn() }
    const { unmount } = renderPage(fixtureEvents(), `/calendar?add=1&date=${DAY_16}`)
    await screen.findByRole('grid')
    await waitFor(() => expect(open).toHaveBeenCalled())
    expect(open.mock.calls.at(-1)?.[0]).toMatchObject({
      id: 'calendar-add',
      title: `Add event on ${formatDate(DAY_16)}`,
      size: 'm',
      busy: false,
      // Seeded, untouched: nothing a close would lose (2026-12-09 dialog polish D34).
      unsaved: false,
    })
    // A click outside closes it as Escape does (D33, replacing D6): the form no longer opts out.
    expect(open.mock.calls.at(-1)?.[0].closeOnBackdrop).toBeUndefined()
    // No card above the grid: the grid stays where it was (audit C-4 measured +206px).
    expect(document.querySelector('.card .cal-form')).toBeNull()
    expect((screen.getByRole('grid').closest('.card') as HTMLElement).previousElementSibling).toBeNull()
    await waitFor(() => expect(url()).toBe('/calendar'))
    // Leaving the page takes the dialog with it.
    unmount()
    expect(close).toHaveBeenCalledWith('calendar-add')
  })

  it('Add event opens it with the caret in the date box; the header status stands aside; × lands on Add event', async () => {
    renderInShell()
    await screen.findByRole('grid')
    const add = screen.getByRole('button', { name: 'Add event' })
    expect(add.getAttribute('aria-haspopup')).toBe('dialog')
    add.focus()
    fireEvent.click(add)
    const dialog = await screen.findByRole('dialog', { name: 'Add event' })
    expect(dialog.classList.contains('dialog-m')).toBe(true)
    // Exactly one form, and it is the dialog's.
    expect(document.querySelectorAll('.cal-form')).toHaveLength(1)
    expect(dialog.contains(document.querySelector('.cal-form'))).toBe(true)
    const date = within(dialog).getByLabelText('Date') as HTMLInputElement
    expect(date.value).toBe(todayIso())
    expect(document.activeElement).toBe(date)
    // Its verbs are the dialog's sticky foot.
    expect(within(dialog).getByRole('button', { name: 'Save event' }).closest('.dialog-foot')).not.toBeNull()
    // The form says it is dirty beside its Save; the header's status stays away while the form is open.
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Dentist' } })
    expect(within(dialog).getByText('Unsaved changes')).toBeTruthy()
    expect(document.querySelector('.page-frame-actions .save-status')).toBeNull()
    // A click outside closes it as Escape does (2026-12-09 dialog polish D33, replacing D6) — after the
    // question, as the form is seeded afresh on every open and the typed title would be lost (D35).
    const question = () => screen.queryByRole('alertdialog', { name: 'Discard your changes?' })
    backdropClick()
    expect(question()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(question()).toBeNull())
    expect(screen.getByRole('dialog', { name: 'Add event' })).toBe(dialog)
    expect((within(dialog).getByLabelText('Title') as HTMLInputElement).value).toBe('Dentist')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(question()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(add))
    expect(createCustomEvent).not.toHaveBeenCalled()
  })

  it('hosts the form in a real provider: prefilled, focused, Cancel closes it', async () => {
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add event' })
    const date = within(dialog).getByLabelText('Date') as HTMLInputElement
    expect(date.value).toBe(todayIso())
    expect(document.activeElement).toBe(date)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add event' })))
  })

  it('Edit from the chip popover opens "Edit event" with the caret in the title; Escape returns to the chip', async () => {
    renderInShell()
    await screen.findByRole('grid')
    const chip = chipIn(DAY_15, 'Car insurance')
    chip.focus()
    fireEvent.click(chip)
    const popover = screen.getByRole('dialog', { name: 'Car insurance' })
    const edit = within(popover).getByRole('button', { name: 'Edit' })
    expect(edit.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(edit)
    const dialog = await screen.findByRole('dialog', { name: 'Edit event' })
    // The popover went with the press: one dialog on screen.
    expect(screen.queryByRole('dialog', { name: 'Car insurance' })).toBeNull()
    const title = within(dialog).getByLabelText('Title') as HTMLInputElement
    expect(title.value).toBe('Car insurance')
    expect(document.activeElement).toBe(title)
    expect(within(dialog).getByRole('button', { name: 'Save changes' }).getAttribute('aria-disabled')).toBe('true')
    // Cancel returns to whatever opened it — here the chip, once the page is live again.
    fireEvent.keyDown(title, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(chipIn(DAY_15, 'Car insurance')))
    expect(updateCustomEvent).not.toHaveBeenCalled()
  })

  it('a save closes it and lands on the saved day, in another month too (?month= written)', async () => {
    const day = `${NEXT.slice(0, 8)}12`
    vi.mocked(createCustomEvent).mockResolvedValue(saved(day))
    renderInShell()
    await screen.findByRole('grid')
    // The refetch answers over the network, after the router's transition has shown the new month (the
    // landing awaits that refetch, then lands on the month's cell) — not inside the save's microtasks.
    const answers: Array<() => void> = []
    vi.mocked(fetchCalendar).mockImplementation(() => new Promise((resolve) => { answers.push(() => resolve(payload())) }))
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add event' })
    fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: day } })
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Trip' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save event' }))
    await waitFor(() => expect(createCustomEvent).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await shownMonth(NEXT)
    expect(url()).toBe(`/calendar?month=${NEXT.slice(0, 7)}`)
    await act(async () => answers.splice(0).forEach((answer) => answer()))
    await waitFor(() => expect(document.activeElement).toBe(cell(day)))
  })

  it('saves from the dialog the day opened and closes it, landing on the saved day', async () => {
    vi.mocked(createCustomEvent).mockResolvedValue(saved(DAY_16))
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(screen.getByRole('button', { name: `Open ${formatDate(DAY_16)}` }))
    fireEvent.click(await screen.findByRole('button', { name: `Add event on ${formatDate(DAY_16)}` }))
    const dialog = await screen.findByRole('dialog', { name: `Add event on ${formatDate(DAY_16)}` })
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Trip' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save event' }))
    await waitFor(() => expect(createCustomEvent).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(cell(DAY_16).getAttribute('tabindex')).toBe('0')
    await waitFor(() => expect(document.activeElement).toBe(cell(DAY_16)))
  })

  it('a save from the list lands on the saved row', async () => {
    vi.mocked(createCustomEvent).mockResolvedValue(saved(DAY_16))
    renderInShell(fixtureEvents(), '/calendar?view=list')
    await screen.findByRole('button', { name: /^Payday/ })
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add event' })
    fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: DAY_16 } })
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Trip' } })
    vi.mocked(fetchCalendar).mockResolvedValue(payload([...fixtureEvents(), calendarEvent({ date: DAY_16, id: 99, type: 'custom', label: 'Trip', short_label: 'Trip' })]))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save event' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.customEventId).toBe('99'))
  })

  it('a bad amount or an Until before the date keeps it open, the caret on the box at fault', async () => {
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add event' })
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Rent' } })
    const amount = within(dialog).getByLabelText('Amount (optional)') as HTMLInputElement
    fireEvent.change(amount, { target: { value: '12 dollars' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save event' }))
    expect(within(dialog).getByText('Amount must be a plain number.')).toBeTruthy()
    expect(document.activeElement).toBe(amount)
    fireEvent.change(amount, { target: { value: '' } })
    fireEvent.change(within(dialog).getByLabelText('Repeats'), { target: { value: 'monthly' } })
    const until = within(dialog).getByLabelText('Until (optional)') as HTMLInputElement
    fireEvent.change(until, { target: { value: addDays(todayIso(), -1) } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save event' }))
    expect(within(dialog).getByText('Until must be on or after the date.')).toBeTruthy()
    expect(document.activeElement).toBe(until)
    expect(screen.getByRole('dialog', { name: 'Add event' })).toBe(dialog)
    expect(createCustomEvent).not.toHaveBeenCalled()
  })

  it('?add=1&date= in another month opens "Add event on {date}" there, the URL left with only ?month=', async () => {
    const day = `${NEXT.slice(0, 8)}09`
    renderInShell(fixtureEvents(), `/calendar?add=1&date=${day}`)
    const dialog = await screen.findByRole('dialog', { name: `Add event on ${formatDate(day)}` })
    const date = within(dialog).getByLabelText('Date') as HTMLInputElement
    expect(date.value).toBe(day)
    expect(document.activeElement).toBe(date)
    await waitFor(() => expect(url()).toBe(`/calendar?month=${NEXT.slice(0, 7)}`))
    await shownMonth(NEXT)
  })

  it('saving holds it — × quiet, Escape claimed — until the request answers', async () => {
    let answer: (value: Awaited<ReturnType<typeof createCustomEvent>>) => void = () => {}
    vi.mocked(createCustomEvent).mockReturnValue(new Promise((resolve) => { answer = resolve }))
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add event' })
    const title = within(dialog).getByLabelText('Title')
    fireEvent.change(title, { target: { value: 'Trip' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save event' }))
    const close = within(dialog).getByRole('button', { name: 'Close' })
    await waitFor(() => expect(close.getAttribute('aria-disabled')).toBe('true'))
    fireEvent.keyDown(title, { key: 'Escape' })
    fireEvent.click(close)
    expect(screen.getByRole('dialog', { name: 'Add event' })).toBe(dialog)
    expect(createCustomEvent).toHaveBeenCalledTimes(1)
    await act(async () => answer(saved(todayIso())))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  // Its Cancel is a plain button, live while the save is on the wire, and a close made then commits while the
  // dialog is still busy — as the save's own close does. Only the save's says "Saved" (2026-12-09 dialog polish
  // spec §6.1, review A1).
  it('a Cancel pressed while the save is on the wire plays no "Saved"; the save that closes it does', async () => {
    await withAnimate(async () => {
      let answer: (value: Awaited<ReturnType<typeof createCustomEvent>>) => void = () => {}
      vi.mocked(createCustomEvent).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
      renderInShell()
      await screen.findByRole('grid')
      fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
      const first = await screen.findByRole('dialog', { name: 'Add event' })
      fireEvent.change(within(first).getByLabelText('Title'), { target: { value: 'Trip' } })
      fireEvent.click(within(first).getByRole('button', { name: 'Save event' }))
      await waitFor(() => expect(within(first).getByRole('button', { name: 'Close' }).getAttribute('aria-disabled')).toBe('true'))
      fireEvent.click(within(first).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      // The plain fade of what closed.
      expect(document.querySelector('.dialog-layer.is-leaving')).not.toBeNull()
      expect(beating()).toBeNull()
      expect(successWord()).toBeNull()
      // The request answering later says nothing either: the form it would close is already gone.
      await act(async () => answer(saved(todayIso())))
      expect(successWord()).toBeNull()

      vi.mocked(createCustomEvent).mockResolvedValueOnce(saved(todayIso(), 100))
      fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
      const second = await screen.findByRole('dialog', { name: 'Add event' })
      fireEvent.change(within(second).getByLabelText('Title'), { target: { value: 'Dentist' } })
      fireEvent.click(within(second).getByRole('button', { name: 'Save event' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(beating()).not.toBeNull()
      expect(successWord()).toBe('Saved')
    })
  })

  // "Add event" stays live while a save is on the wire. A save whose form was cancelled, landing after another form
  // opened, closes that other one as it always has — but never says "Saved" over a form it did not save (D37).
  it('a save that lands after its form was cancelled and another opened closes that one without "Saved"', async () => {
    await withAnimate(async () => {
      let answer: (value: Awaited<ReturnType<typeof createCustomEvent>>) => void = () => {}
      vi.mocked(createCustomEvent).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
      renderInShell()
      await screen.findByRole('grid')
      fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
      const first = await screen.findByRole('dialog', { name: 'Add event' })
      fireEvent.change(within(first).getByLabelText('Title'), { target: { value: 'Trip' } })
      fireEvent.click(within(first).getByRole('button', { name: 'Save event' }))
      await waitFor(() => expect(within(first).getByRole('button', { name: 'Close' }).getAttribute('aria-disabled')).toBe('true'))
      fireEvent.click(within(first).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
      await screen.findByRole('dialog', { name: 'Add event' })
      await act(async () => answer(saved(todayIso())))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(beating()).toBeNull()
      expect(successWord()).toBeNull()
    })
  })

  it('leaving the page takes the dialog and its form with it', async () => {
    renderInShell()
    await screen.findByRole('grid')
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
    await screen.findByRole('dialog', { name: 'Add event' })
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }))
    expect(await screen.findByText('Elsewhere')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelector('.cal-form')).toBeNull()
  })

  // The dialog fades out from a copy of the form as it closed (its content is never gated on `open`): an
  // edit leaves with its own verb, not the add form's — the form's mode outlives the form (review P2-M4).
  // jsdom has no Element.animate, and without it there is no copy: the foundation's own test stubs it.
  it("an edit's dialog fades out with its own words: Save changes, not Save event", async () => {
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
    try {
      renderInShell()
      await screen.findByRole('grid')
      fireEvent.click(chipIn(DAY_15, 'Car insurance'))
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Car insurance' })).getByRole('button', { name: 'Edit' }))
      const form = await screen.findByRole('dialog', { name: 'Edit event' })
      fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      const copy = document.querySelector('.dialog.is-leaving') as HTMLElement
      expect(copy.textContent).toContain('Save changes')
      expect(copy.textContent).not.toContain('Save event')
    } finally {
      delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    }
  })

  it('falls back to the inline card when the shell provides no panel', async () => {
    renderPage()
    await screen.findByRole('grid')
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
    expect(screen.getByRole('heading', { name: 'Add event' })).toBeTruthy()
    expect(document.querySelector('.card .cal-form')).not.toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Polish L7 calendar feedback', () => {
  it('defaults Add to the active day and submits with Enter through a real form', async () => {
    const saved = { id: 99, date: DAY_16, label: 'New event', detail: null, person_id: null, ...v2Body }
    vi.mocked(createCustomEvent).mockResolvedValue(saved as Awaited<ReturnType<typeof createCustomEvent>>)
    renderPage()
    await screen.findByRole('grid')
    fireEvent.click(cell(DAY_16))
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }))
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe(DAY_16)
    const title = screen.getByLabelText('Title')
    fireEvent.change(title, { target: { value: 'New event' } })
    vi.mocked(fetchCalendar).mockResolvedValue(payload([...fixtureEvents(), calendarEvent({ date: DAY_16, id: 99, type: 'custom', label: 'New event', short_label: 'New event' })]))
    fireEvent.submit(title.closest('form')!)
    await waitFor(() => expect(document.activeElement).toBe(cell(DAY_16)))
    await waitFor(() => expect(chipIn(DAY_16, 'New event')?.hasAttribute('data-flash')).toBe(true))
  })

  it('Edit focuses the title and a clean form has no save to make', async () => {
    renderPage()
    await screen.findByRole('grid')
    fireEvent.click(chipIn(DAY_15, 'Car insurance'))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Title')))
    expect(screen.getByRole('button', { name: 'Save changes' }).getAttribute('aria-disabled')).toBe('true')
  })
})
