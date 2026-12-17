import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveClassification } from '../../api/allocation'
import type { SecurityClassification } from '../../api/allocation'
import { formatDate } from '../../utils/format'
import ToastProvider from '../ToastProvider'
import ClassificationEditor from './ClassificationEditor'
import type { ClassificationEditorHandle } from './ClassificationEditor'

vi.mock('../../api/allocation', async (original) => ({
  ...await original<typeof import('../../api/allocation')>(),
  saveClassification: vi.fn(),
}))

const fund: SecurityClassification = { security_id: 2, ticker: 'FUND', name: 'A fund', holding_type: 'etf',
  asset_class: null, industry: null, geography: null, source: 'Existing security records', note: null,
  reviewed_at: null, industry_available: false }
const stock: SecurityClassification = { security_id: 3, ticker: 'NVDA', name: 'NVIDIA', holding_type: 'stock',
  asset_class: 'equity', industry: 'Semis', geography: 'us', source: 'Reviewed by you', note: null,
  reviewed_at: '2026-09-01T00:00:00Z', industry_available: true }

// Block bodies: vitest treats a function RETURNED from a hook as that hook's teardown, and the
// mock helpers return the mock itself — which would then be called after every test.
beforeEach(() => { vi.clearAllMocks() })
afterEach(cleanup)

/** The card rests as one row (2026-12-16 secondary tabs spec §4): its editor is behind "Review
 *  classifications", so a test that works the editor opens it first, as a reader would. */
const openCard = () => fireEvent.click(screen.getByRole('button', { name: 'Review classifications' }))
const toggleOf = () => screen.getByRole('button', { name: /^(Review|Hide) classifications$/ })

describe('Security classifications card', () => {
  it('opens on the unclassified rows, states coverage, and saves an inline pick with Undo', async () => {
    vi.mocked(saveClassification).mockResolvedValue({ data: fund, headers: new Headers({ 'X-Change-Batch': 'batch-9' }) })
    const onChanged = vi.fn()
    render(<ToastProvider><ClassificationEditor classifications={[fund, stock]} onChanged={onChanged} /></ToastProvider>)
    openCard()
    expect(screen.getByRole('region', { name: 'Security classifications' })).toBeTruthy()
    // Its figures are bold now (2026-12-16 secondary tabs spec §4), so the sentence is read whole.
    expect(document.querySelector('.allocation-coverage-sentence')?.textContent).toBe('1 of 2 securities has no asset class · 1 not yet reviewed')
    // Chips carry their counts; Unclassified is the default while there is work.
    expect(screen.getByRole('button', { name: /^Unclassified/ }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByLabelText('FUND asset class')).toBeTruthy()
    expect(screen.queryByLabelText('NVDA asset class')).toBeNull()
    // A fund's industry is a sentence, not a box; its source is the import, not yet reviewed.
    expect(screen.queryByLabelText('FUND industry')).toBeNull()
    expect(screen.getByText('Fund holdings not loaded')).toBeTruthy()
    expect(screen.getByText('Import · not reviewed')).toBeTruthy()
    // The old per-row Review form is gone: the one "Review"/"Hide" button is the card's own toggle (spec §4).
    expect(screen.queryAllByRole('button', { name: /Review/ })).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Hide classifications' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('FUND asset class'), { target: { value: 'bonds' } })
    // Optimistic: the pick shows at once…
    expect((screen.getByLabelText('FUND asset class') as HTMLSelectElement).value).toBe('bonds')
    // …and the PATCH carries the whole row with the change applied.
    await waitFor(() => expect(saveClassification).toHaveBeenCalledWith(2, { asset_class: 'bonds', industry: null, geography: null, note: null }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce())
    expect(screen.getByText('FUND classification saved')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })

  it('reveals the whole list behind All and names a reviewed source by its date', () => {
    render(<ClassificationEditor classifications={[fund, stock]} onChanged={vi.fn()} />)
    openCard()
    fireEvent.click(screen.getByRole('button', { name: /^All/ }))
    expect((screen.getByLabelText('NVDA asset class') as HTMLSelectElement).value).toBe('equity')
    expect((screen.getByLabelText('NVDA geography') as HTMLSelectElement).value).toBe('us')
    expect(screen.getByText(`Reviewed ${formatDate(stock.reviewed_at)}`)).toBeTruthy()
    // A stock's industry is editable in place.
    expect((screen.getByLabelText('NVDA industry') as HTMLInputElement).value).toBe('Semis')
    // The search box shares the chips' row and narrows the list.
    fireEvent.change(screen.getByLabelText('Find a security'), { target: { value: 'fund' } })
    expect(screen.queryByLabelText('NVDA asset class')).toBeNull()
    expect(screen.getByLabelText('FUND asset class')).toBeTruthy()
  })

  it('says the work is done when nothing is unclassified, and opens on All', () => {
    render(<ClassificationEditor classifications={[stock]} onChanged={vi.fn()} />)
    openCard()
    expect(screen.getByRole('button', { name: /^All/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /^Unclassified/ }))
    expect(screen.getByText('All securities have an asset class.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show all securities' }))
    expect(screen.getByLabelText('NVDA asset class')).toBeTruthy()
  })

  it('keeps a failed pick inline on its row and reverts the select', async () => {
    vi.mocked(saveClassification).mockRejectedValue(new Error('Connection interrupted'))
    render(<ClassificationEditor classifications={[fund]} onChanged={vi.fn()} />)
    openCard()
    fireEvent.change(screen.getByLabelText('FUND asset class'), { target: { value: 'bonds' } })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Connection interrupted')
    expect(alert.closest('tr')).toBe(screen.getByLabelText('FUND asset class').closest('tr'))
    expect((screen.getByLabelText('FUND asset class') as HTMLSelectElement).value).toBe('')
  })

  it('saves a note on blur and an industry on Enter, each carrying the row as typed', async () => {
    vi.mocked(saveClassification).mockResolvedValue({ data: stock, headers: new Headers() })
    render(<ClassificationEditor classifications={[stock]} onChanged={vi.fn()} />)
    const note = screen.getByLabelText('NVDA note')
    fireEvent.change(note, { target: { value: 'fact sheet' } })
    fireEvent.blur(note)
    await waitFor(() => expect(saveClassification).toHaveBeenCalledWith(3, { asset_class: 'equity', industry: 'Semis', geography: 'us', note: 'fact sheet' }))
    const industry = screen.getByLabelText('NVDA industry')
    fireEvent.change(industry, { target: { value: 'Semiconductors' } })
    fireEvent.keyDown(industry, { key: 'Enter' })
    await waitFor(() => expect(saveClassification).toHaveBeenLastCalledWith(3, { asset_class: 'equity', industry: 'Semiconductors', geography: 'us', note: 'fact sheet' }))
    // An unchanged blur is not a request.
    fireEvent.blur(industry)
    expect(saveClassification).toHaveBeenCalledTimes(2)
  })

  // A round-trip is not a lock (P2 review round 2). Dropping the second edit was invisible: the
  // controlled select snapped back to the draft and the landing save re-based over it.
  it('serializes two picks made inside one round-trip instead of dropping the second', async () => {
    const resolvers: ((value: { data: SecurityClassification; headers: Headers }) => void)[] = []
    vi.mocked(saveClassification).mockImplementation(() => new Promise((resolve) => { resolvers.push(resolve) }))
    render(<ClassificationEditor classifications={[fund]} onChanged={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('FUND asset class'), { target: { value: 'bonds' } })
    await waitFor(() => expect(saveClassification).toHaveBeenCalledTimes(1))
    // A second pick while the first PATCH is still in flight: it shows at once …
    fireEvent.change(screen.getByLabelText('FUND geography'), { target: { value: 'us' } })
    expect((screen.getByLabelText('FUND geography') as HTMLSelectElement).value).toBe('us')
    // … and waits its turn rather than racing the first.
    expect(saveClassification).toHaveBeenCalledTimes(1)
    await act(async () => { resolvers[0]({ data: fund, headers: new Headers() }) })
    await waitFor(() => expect(saveClassification).toHaveBeenCalledTimes(2))
    expect(vi.mocked(saveClassification).mock.calls[0][1]).toEqual({ asset_class: 'bonds', geography: null, industry: null, note: null })
    expect(vi.mocked(saveClassification).mock.calls[1][1]).toEqual({ asset_class: 'bonds', geography: 'us', industry: null, note: null })
    expect((screen.getByLabelText('FUND asset class') as HTMLSelectElement).value).toBe('bonds')
    expect((screen.getByLabelText('FUND geography') as HTMLSelectElement).value).toBe('us')
  })

  it('keeps half-typed text when a refetch of the same row lands under it', () => {
    const { rerender } = render(<ClassificationEditor classifications={[stock]} onChanged={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('NVDA note'), { target: { value: 'half typed' } })
    // The parent refetched (another row saved) and this security came back with a new industry.
    rerender(<ClassificationEditor classifications={[{ ...stock, industry: 'Semiconductors' }]} onChanged={vi.fn()} />)
    // The field nobody was editing takes the server's word; the unsent local edit survives.
    expect((screen.getByLabelText('NVDA industry') as HTMLInputElement).value).toBe('Semiconductors')
    expect((screen.getByLabelText('NVDA note') as HTMLInputElement).value).toBe('half typed')
  })

  it('focusUnclassified() pins the Unclassified chip, scrolls the card in and focuses the first select', () => {
    // jsdom implements no scrollIntoView (PortfolioPage.test.tsx's idiom).
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true })
    try {
      const handle = createRef<ClassificationEditorHandle>()
      render(<ClassificationEditor ref={handle} classifications={[fund, stock]} onChanged={vi.fn()} />)
      openCard()
      fireEvent.click(screen.getByRole('button', { name: /^All/ }))
      fireEvent.change(screen.getByLabelText('Find a security'), { target: { value: 'nvda' } })
      act(() => handle.current?.focusUnclassified())
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
      expect(screen.getByRole('button', { name: /^Unclassified/ }).getAttribute('aria-pressed')).toBe('true')
      expect((screen.getByLabelText('Find a security') as HTMLInputElement).value).toBe('')
      expect(document.activeElement).toBe(screen.getByLabelText('FUND asset class'))
      expect(document.getElementById('security-classifications')).toBe(screen.getByRole('region', { name: 'Security classifications' }))
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it('focusUnclassified() brings the capped box back to its first row (2026-09-24 table-scroll spec §3.5)', () => {
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true })
    try {
      const handle = createRef<ClassificationEditorHandle>()
      render(<ClassificationEditor ref={handle} classifications={[fund, stock]} onChanged={vi.fn()} />)
      openCard()
      fireEvent.click(screen.getByRole('button', { name: /^All/ }))
      const box = screen.getByRole('region', { name: 'Security classifications table' })
      box.scrollTop = 240 // the reader had scrolled the box down the All list…
      box.scrollLeft = 200 // …and across to the notes
      act(() => handle.current?.focusUnclassified())
      // Same node after: the filter change re-renders the rows inside the box rather than remounting
      // it, which is why its scroll survives to be reset (a fresh box would open at its top anyway).
      expect(screen.getByRole('region', { name: 'Security classifications table' })).toBe(box)
      // preventScroll keeps the page still, so the box has to bring the first row back itself.
      expect(box.scrollTop).toBe(0)
      expect(box.scrollLeft).toBe(0)
      expect(document.activeElement).toBe(screen.getByLabelText('FUND asset class'))
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  // A new chip or search is a new list, read from its first row (Task 5 review); the chip already
  // on changes no rows, so it keeps the reader's place.
  it('a chip or a search starts the capped box from its first row', () => {
    render(<ClassificationEditor classifications={[fund, stock]} onChanged={vi.fn()} />)
    openCard()
    const box = screen.getByRole('region', { name: 'Security classifications table' })
    box.scrollTop = 300
    fireEvent.click(screen.getByRole('button', { name: /^All/ }))
    expect(box.scrollTop).toBe(0)
    box.scrollTop = 300
    fireEvent.click(screen.getByRole('button', { name: /^All/ }))
    expect(box.scrollTop).toBe(300)
    fireEvent.change(screen.getByLabelText('Find a security'), { target: { value: 'nv' } })
    expect(box.scrollTop).toBe(0)
  })
})

// 2026-12-16 secondary tabs spec §4: reading first, upkeep on demand. At rest the card is one row — its
// title, the coverage sentence with its numbers in bold, and a toggle — and the editor behind it stays
// mounted, so drafts, pending saves and the box's scroll survive a close.
describe('Security classifications card at rest (secondary tabs spec §4)', () => {
  it('rests as one row: title, coverage sentence with bold numbers, and a closed toggle; no editor controls shown', () => {
    render(<ClassificationEditor classifications={[fund, stock]} onChanged={vi.fn()} />)
    const card = screen.getByRole('region', { name: 'Security classifications' })
    expect(within(card).getByRole('heading', { name: 'Security classifications' })).toBeTruthy()
    const sentence = card.querySelector('.allocation-coverage-sentence') as HTMLElement
    expect(sentence.textContent).toBe('1 of 2 securities has no asset class · 1 not yet reviewed')
    expect(Array.from(sentence.querySelectorAll('b'), (b) => b.textContent)).toEqual(['1', '2', '1'])
    const toggle = toggleOf()
    expect(toggle.textContent).toBe('Review classifications')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const body = document.getElementById(toggle.getAttribute('aria-controls') ?? '') as HTMLElement
    expect(body).not.toBeNull()
    expect(card.contains(body)).toBe(true)
    expect(body.hidden).toBe(true)
    // Nothing of the editor reaches a reader: no chips, no search, no selects, no table.
    expect(screen.queryByRole('group', { name: 'Classification filter' })).toBeNull()
    expect(screen.queryByRole('searchbox', { name: 'Find a security' })).toBeNull()
    expect(screen.queryAllByRole('combobox')).toHaveLength(0)
    expect(screen.queryByRole('table')).toBeNull()
    // …but it is all mounted, waiting behind the toggle.
    expect(body.querySelector('select[data-field="asset_class"]')).not.toBeNull()
  })

  it('opens and closes from its toggle, the label and aria-expanded following', () => {
    render(<ClassificationEditor classifications={[fund, stock]} onChanged={vi.fn()} />)
    fireEvent.click(toggleOf())
    expect(toggleOf().textContent).toBe('Hide classifications')
    expect(toggleOf().getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('combobox', { name: 'FUND asset class' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Classification filter' })).toBeTruthy()
    fireEvent.click(toggleOf())
    expect(toggleOf().textContent).toBe('Review classifications')
    expect(toggleOf().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('combobox', { name: 'FUND asset class' })).toBeNull()
  })

  it('keeps a half-typed note, the chosen chip and the very same controls through a close and an open', () => {
    render(<ClassificationEditor classifications={[fund, stock]} onChanged={vi.fn()} />)
    openCard()
    fireEvent.click(screen.getByRole('button', { name: /^All/ }))
    const note = screen.getByRole('textbox', { name: 'NVDA note' }) as HTMLInputElement
    fireEvent.change(note, { target: { value: 'half typed' } })
    const box = screen.getByRole('region', { name: 'Security classifications table' })
    fireEvent.click(toggleOf())
    fireEvent.click(toggleOf())
    // The same element, not a fresh one: nothing unmounted on the close.
    expect(screen.getByRole('textbox', { name: 'NVDA note' })).toBe(note)
    expect(note.value).toBe('half typed')
    expect(screen.getByRole('button', { name: /^All/ }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('region', { name: 'Security classifications table' })).toBe(box)
    expect(saveClassification).not.toHaveBeenCalled()
  })

  // A hidden body has no box, and a browser may drop a scroll container's offset meanwhile: the card takes
  // the place down as it closes and puts it back as it opens.
  it('puts the box back where the reader left it when the card opens again', () => {
    render(<ClassificationEditor classifications={[fund, stock]} onChanged={vi.fn()} />)
    openCard()
    fireEvent.click(screen.getByRole('button', { name: /^All/ }))
    const box = screen.getByRole('region', { name: 'Security classifications table' })
    box.scrollTop = 120
    box.scrollLeft = 40
    fireEvent.click(toggleOf())
    // What a browser may do to a display:none scroll container.
    box.scrollTop = 0
    box.scrollLeft = 0
    fireEvent.click(toggleOf())
    expect(box.scrollTop).toBe(120)
    expect(box.scrollLeft).toBe(40)
  })

  it('does not restore the old place when Classify opens the card: that path starts the box at its top', () => {
    const handle = createRef<ClassificationEditorHandle>()
    render(<ClassificationEditor ref={handle} classifications={[fund, stock]} onChanged={vi.fn()} />)
    openCard()
    fireEvent.click(screen.getByRole('button', { name: /^All/ }))
    const box = screen.getByRole('region', { name: 'Security classifications table' })
    box.scrollTop = 120
    fireEvent.click(toggleOf())
    act(() => handle.current?.focusUnclassified())
    expect(box.scrollTop).toBe(0)
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'FUND asset class' }))
  })

  it('opens itself when a save fails while it is closed, so the reverted row and its alert are on screen', async () => {
    let fail: (error: Error) => void = () => {}
    vi.mocked(saveClassification).mockImplementation(() => new Promise((_, reject) => { fail = reject }))
    render(<ClassificationEditor classifications={[fund]} onChanged={vi.fn()} />)
    openCard()
    fireEvent.change(screen.getByRole('combobox', { name: 'FUND asset class' }), { target: { value: 'bonds' } })
    await waitFor(() => expect(saveClassification).toHaveBeenCalledTimes(1))
    fireEvent.click(toggleOf())
    expect(toggleOf().getAttribute('aria-expanded')).toBe('false')
    await act(async () => { fail(new Error('Connection interrupted')) })
    expect(toggleOf().getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('alert').textContent).toBe('Connection interrupted')
    expect((screen.getByRole('combobox', { name: 'FUND asset class' }) as HTMLSelectElement).value).toBe('')
  })

  it('focusUnclassified() opens the closed card before it puts the caret on the first select', () => {
    const handle = createRef<ClassificationEditorHandle>()
    render(<ClassificationEditor ref={handle} classifications={[fund, stock]} onChanged={vi.fn()} />)
    act(() => handle.current?.focusUnclassified())
    expect(toggleOf().getAttribute('aria-expanded')).toBe('true')
    expect(toggleOf().textContent).toBe('Hide classifications')
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'FUND asset class' }))
  })

  it('open() opens it and leaves the reader’s chip and search alone', () => {
    const handle = createRef<ClassificationEditorHandle>()
    render(<ClassificationEditor ref={handle} classifications={[fund, stock]} onChanged={vi.fn()} />)
    act(() => handle.current?.open())
    expect(toggleOf().getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: /^Unclassified/ }).getAttribute('aria-pressed')).toBe('true')
  })
})
