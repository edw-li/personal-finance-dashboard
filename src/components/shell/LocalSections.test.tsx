import { readFileSync } from 'node:fs'
import path from 'node:path'
import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EASE_OUT, MOTION_MS } from '../../theme/motion'
import { LocalSectionNav, LocalSectionPanel, useLocalSections } from './LocalSections'
import type { LocalBadge } from './LocalSections'
import { framePartProps, framePartSelector } from './pageFrameParts'
// The hold loop is holdPosition's own unit (holdPosition.test.ts); here only WHEN a landing asks.
const release = vi.hoisted(() => vi.fn())
vi.mock('./holdPosition', () => ({ holdPosition: vi.fn(() => release) }))
import { holdPosition } from './holdPosition'

const SECTIONS = [{ id: 'summary', label: 'Summary' }, { id: 'inputs', label: 'Inputs' }] as const
const mounted = vi.fn()
function Editor() { useEffect(() => { mounted() }, []); return <label>Draft amount<input defaultValue="10" /></label> }
function Harness() {
  const state = useLocalSections(SECTIONS, 'summary', { resolveLegacy: ({ searchParams }) => searchParams.has('edit') ? 'inputs' : null })
  const location = useLocation()
  const navigate = useNavigate()
  return <>
    <LocalSectionNav state={state} label="Page views" />
    <LocalSectionPanel state={state} section="summary"><p>Summary content</p></LocalSectionPanel>
    <LocalSectionPanel state={state} section="inputs"><Editor /></LocalSectionPanel>
    <output>{location.search}</output><span data-testid="pathname">{location.pathname}</span><button type="button" onClick={() => navigate(-1)}>Browser back</button>
    <button type="button" onClick={() => { const params = new URLSearchParams(location.search); params.delete('edit'); navigate({ search: params.toString() }, { replace: true }) }}>Consume arrival</button>
    <button type="button" onClick={() => navigate('/taxes')}>Open bare page</button>
  </>
}
function Trailing({ trailing, onChange }: { trailing?: ReactNode; onChange?: (section: 'summary' | 'inputs', options?: { replace?: boolean }) => void }) {
  const state = useLocalSections(SECTIONS, 'summary')
  return <LocalSectionNav state={state} label="Page views" trailing={trailing} onChange={onChange} />
}
afterEach(() => { cleanup(); mounted.mockClear() })
describe('task-oriented local sections', () => {
  it('mounts editors only when visited and preserves drafts and scope between views', () => {
    render(<MemoryRouter initialEntries={['/taxes?owner=2&year=2026&view=list']}><Harness /></MemoryRouter>)
    expect(mounted).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Draft amount' }), { target: { value: '425' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    expect((screen.getByRole('textbox', { name: 'Draft amount' }) as HTMLInputElement).value).toBe('425')
    expect(mounted).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toBe('?owner=2&year=2026&view=list&section=inputs')
  })
  it('opens legacy editor links and allows an explicit section to override carried params', async () => {
    render(<MemoryRouter initialEntries={['/taxes?edit=income&year=2026']}><Harness /></MemoryRouter>)
    expect(screen.getByRole('tab', { name: 'Inputs' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    expect(screen.getByRole('tab', { name: 'Summary' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Inputs' }).getAttribute('aria-selected')).toBe('true'))
  })
  it('supports keyboard tab navigation with the same panels and scope', () => {
    render(<MemoryRouter><Harness /></MemoryRouter>)
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Summary' }), { key: 'End' })
    expect(screen.getByRole('tab', { name: 'Inputs' }).getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Inputs' }))
  })
  it('retains an inferred editor after its arrival parameter is consumed, without making the next bare address sticky', () => {
    render(<MemoryRouter initialEntries={['/taxes?edit=income&year=2026']}><Harness /></MemoryRouter>)
    fireEvent.change(screen.getByRole('textbox', { name: 'Draft amount' }), { target: { value: '720' } })
    fireEvent.click(screen.getByRole('button', { name: 'Consume arrival' }))
    expect(screen.getByRole('tab', { name: 'Inputs' }).getAttribute('aria-selected')).toBe('true')
    expect((screen.getByRole('textbox', { name: 'Draft amount' }) as HTMLInputElement).value).toBe('720')
    expect(screen.getByRole('status').textContent).toBe('?year=2026')
    fireEvent.click(screen.getByRole('button', { name: 'Open bare page' }))
    expect(screen.getByRole('tab', { name: 'Summary' }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('LocalSectionNav indicator, trailing slot and history (2026-09-13 polish §2.4, §3)', () => {
  // jsdom lays nothing out: each tab reports its index × 100 as offsetLeft and 80 as offsetWidth,
  // so the indicator's travel is a number the test can predict.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') !== 'tab') return 0
      return Array.from(this.parentElement?.querySelectorAll('[role="tab"]') ?? []).indexOf(this) * 100
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'tab' ? 80 : 0
    })
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('places the indicator under the selected tab instantly, then transitions later moves', () => {
    render(<MemoryRouter><Harness /></MemoryRouter>)
    const bar = document.querySelector('.local-section-nav [role="tablist"] > .local-section-indicator') as HTMLElement
    expect(bar.getAttribute('aria-hidden')).toBe('true')
    expect(bar.style.width).toBe('80px')
    expect(bar.style.transform).toBe('translate(0px, 0px)')
    // First placement is where the bar LIVES, not a move: no transition attribute yet.
    expect(bar.hasAttribute('data-placed')).toBe(false)
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    expect(bar.style.transform).toBe('translate(100px, 0px)')
    expect(bar.hasAttribute('data-placed')).toBe(true)
  })

  it('renders a trailing control on the strip’s own line, only when one is given', () => {
    const { rerender } = render(<MemoryRouter><Trailing trailing={<button type="button">Quarterly</button>} /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: 'Page views' })
    expect(nav.querySelector(':scope > .local-section-trailing')?.textContent).toBe('Quarterly')
    expect(nav.children[0].getAttribute('role')).toBe('tablist')
    rerender(<MemoryRouter><Trailing /></MemoryRouter>)
    expect(document.querySelector('.local-section-trailing')).toBeNull()
  })

  it('keyboard activation replaces the history entry; a click pushes one', async () => {
    render(<MemoryRouter initialEntries={['/elsewhere', '/taxes']} initialIndex={1}><Harness /></MemoryRouter>)
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Summary' }), { key: 'End' })
    expect(screen.getByRole('tab', { name: 'Inputs' }).getAttribute('aria-selected')).toBe('true')
    // Back leaves /taxes entirely: the arrow sweep left no entry of its own.
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
    await waitFor(() => expect(screen.getByTestId('pathname').textContent).toBe('/elsewhere'))
    cleanup()
    render(<MemoryRouter initialEntries={['/elsewhere', '/taxes']} initialIndex={1}><Harness /></MemoryRouter>)
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
    // Back returns to /taxes on Summary: the click was its own entry.
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Summary' }).getAttribute('aria-selected')).toBe('true'))
    expect(screen.getByTestId('pathname').textContent).toBe('/taxes')
  })

  it('hands onChange the activation options, so a page can add its own params', () => {
    const onChange = vi.fn()
    render(<MemoryRouter><Trailing onChange={onChange} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    expect(onChange).toHaveBeenLastCalledWith('inputs', undefined)
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Summary' }), { key: 'End' })
    expect(onChange).toHaveBeenLastCalledWith('inputs', { replace: true })
  })
})

// 2026-12-16 secondary tabs spec §5: a tab says what is inside, without changing its name.
describe('LocalSectionNav badges (2026-12-16 secondary tabs §5)', () => {
  function Badged({ badges }: { badges?: Partial<Record<'summary' | 'inputs', LocalBadge>> }) {
    const state = useLocalSections(SECTIONS, 'summary')
    return <LocalSectionNav state={state} label="Page views" badges={badges} />
  }
  beforeEach(() => {
    // Each tab is 80px wide plus 60px more when it carries a badge; tabs sit side by side.
    const width = (el: Element) => 80 + (el.querySelector('.local-section-badge') ? 60 : 0)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'tab' ? width(this) : 0
    })
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') !== 'tab') return 0
      const tabs = Array.from(this.parentElement?.querySelectorAll('[role="tab"]') ?? [])
      return tabs.slice(0, tabs.indexOf(this)).reduce((sum, tab) => sum + width(tab), 0)
    })
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('keeps the tab’s accessible name its label and wires the description', () => {
    render(<MemoryRouter><Badged badges={{ inputs: { text: '3 differ', tone: 'warn', description: '3 inputs differ from your records' } }} /></MemoryRouter>)
    const tab = screen.getByRole('tab', { name: 'Inputs' })
    const badge = tab.querySelector('.local-section-badge') as HTMLElement
    expect(badge.textContent).toBe('3 differ')
    expect(badge.getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Inputs', description: '3 inputs differ from your records' })).toBe(tab)
    const description = document.getElementById(tab.getAttribute('aria-describedby') ?? '') as HTMLElement
    // Hidden from browse mode, still the tab's description (above).
    expect(description.hidden).toBe(true)
    // Outside the tab: its text is not part of the name, and the strip's first child stays the tablist.
    expect(tab.contains(description)).toBe(false)
    expect(screen.getByRole('navigation', { name: 'Page views' }).children[0].getAttribute('role')).toBe('tablist')
  })

  it('renders nothing for a tab without an entry', () => {
    render(<MemoryRouter><Badged badges={{ inputs: { text: '2', description: '2 holdings' } }} /></MemoryRouter>)
    const summary = screen.getByRole('tab', { name: 'Summary' })
    expect(summary.querySelector('.local-section-badge')).toBeNull()
    expect(summary.hasAttribute('aria-describedby')).toBe(false)
    cleanup()
    render(<MemoryRouter><Badged /></MemoryRouter>)
    expect(document.querySelector('.local-section-badge')).toBeNull()
    expect(document.querySelector('.local-section-nav [hidden]')).toBeNull()
    expect(screen.getByRole('tab', { name: 'Inputs' }).hasAttribute('aria-describedby')).toBe(false)
  })

  it('draws nothing for a badge with no words', () => {
    render(<MemoryRouter><Badged badges={{ inputs: { text: '', tone: 'warn', description: 'Nothing to say' } }} /></MemoryRouter>)
    const tab = screen.getByRole('tab', { name: 'Inputs' })
    expect(tab.querySelector('.local-section-badge')).toBeNull()
    expect(tab.hasAttribute('aria-describedby')).toBe(false)
  })

  it('marks the tone, info by default', () => {
    render(<MemoryRouter><Badged badges={{ summary: { text: '4', description: '4 holdings' }, inputs: { text: '1 over', tone: 'warn', description: '1 over' } }} /></MemoryRouter>)
    expect(screen.getByRole('tab', { name: 'Summary' }).querySelector('.local-section-badge')?.getAttribute('data-tone')).toBe('info')
    expect(screen.getByRole('tab', { name: 'Inputs' }).querySelector('.local-section-badge')?.getAttribute('data-tone')).toBe('warn')
  })

  it('re-places the indicator when a badge lands, changes or leaves', () => {
    // Inputs selected; a badge on Summary (left of it) moves the selected tab without the
    // tablist's own size changing, so no ResizeObserver would ever say so.
    function Selected({ badges }: { badges?: Partial<Record<'summary' | 'inputs', LocalBadge>> }) {
      const state = useLocalSections(SECTIONS, 'inputs')
      return <LocalSectionNav state={state} label="Page views" badges={badges} />
    }
    const { rerender } = render(<MemoryRouter><Selected /></MemoryRouter>)
    const bar = document.querySelector('.local-section-indicator') as HTMLElement
    expect(bar.style.transform).toBe('translate(80px, 0px)')
    rerender(<MemoryRouter><Selected badges={{ summary: { text: '4', description: '4 holdings' } }} /></MemoryRouter>)
    expect(bar.style.transform).toBe('translate(140px, 0px)')
    expect(bar.style.width).toBe('80px')
    rerender(<MemoryRouter><Selected badges={{ summary: { text: '4', description: '4 holdings' }, inputs: { text: '2 differ', tone: 'warn', description: '2 inputs differ from your records' } }} /></MemoryRouter>)
    expect(bar.style.width).toBe('140px')
    rerender(<MemoryRouter><Selected /></MemoryRouter>)
    expect(bar.style.transform).toBe('translate(80px, 0px)')
    expect(bar.style.width).toBe('80px')
  })

  it('styles the badge from tokens: amber wash for warn, muted ink for info, tabular figures', () => {
    const css = readFileSync(path.join(__dirname, 'localSections.css'), 'utf8')
    expect(css).toContain('.local-section-badge { padding: .05rem .35rem; border-radius: 8px; background: var(--surface-2); font-size: .7rem; font-variant-numeric: tabular-nums; font-weight: 600; line-height: 1.5; }')
    expect(css).toContain('.local-section-badge[data-tone=warn] { color: var(--warn); background: color-mix(in srgb, var(--warn) 15%, transparent); }')
    expect(css).toContain('.local-section-badge[data-tone=info] { color: var(--muted); }')
    expect(css).not.toContain('[role=tab] > span')
  })
})

describe("keeping the reader's place (2026-09-23 spec §C10)", () => {
  // The scope row is sticky precisely so a chip can be changed while reading lower cards; a
  // chip, the month ribbon or a chart drill writes only search params, and used to land the
  // reader at the top (600 → 0 measured on Spending, Net worth and Portfolio).
  function ScrollHarness() {
    const state = useLocalSections(SECTIONS, 'summary')
    const location = useLocation()
    const navigate = useNavigate()
    return <>
      <LocalSectionNav state={state} label="Page views" />
      <span data-testid="key">{location.key}</span>
      <button type="button" onClick={() => { const params = new URLSearchParams(location.search); params.set('range', 'ytd'); navigate({ search: params.toString() }) }}>Pick YTD</button>
      <button type="button" onClick={() => navigate(-1)}>Browser back</button>
      <button type="button" onClick={() => navigate(1)}>Browser forward</button>
    </>
  }
  // The restore runs in a requestAnimationFrame after the commit.
  const frame = () => act(() => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) }))
  const at = (y: number) => Object.defineProperty(window, 'scrollY', { value: y, configurable: true, writable: true })
  let scrollTo: ReturnType<typeof vi.fn>
  beforeEach(() => { scrollTo = vi.fn(); vi.stubGlobal('scrollTo', scrollTo); sessionStorage.clear(); at(0) })
  afterEach(() => { vi.unstubAllGlobals(); at(0); sessionStorage.clear() })

  it('a search-param write on the same section leaves the scroll alone', async () => {
    render(<MemoryRouter initialEntries={['/spending']}><ScrollHarness /></MemoryRouter>)
    at(600)
    fireEvent.click(screen.getByRole('button', { name: 'Pick YTD' }))
    await frame()
    await frame()
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it("a section change restores that section's remembered depth — the top on a first visit", async () => {
    render(<MemoryRouter initialEntries={['/taxes']}><ScrollHarness /></MemoryRouter>)
    at(600)
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    await frame()
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' })
    at(250)
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    await frame()
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 600, behavior: 'instant' })
  })

  it('Back restores the depth recorded for the entry it returns to; with none recorded, the place holds', async () => {
    render(<MemoryRouter initialEntries={['/spending']}><ScrollHarness /></MemoryRouter>)
    // Layout records every entry's depth under scroll:<key> as the reader scrolls.
    sessionStorage.setItem(`scroll:${screen.getByTestId('key').textContent}`, '600')
    at(600)
    fireEvent.click(screen.getByRole('button', { name: 'Pick YTD' }))
    await frame()
    at(900)
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
    await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith({ top: 600, behavior: 'instant' }))
    scrollTo.mockClear()
    // Forward onto the YTD entry, which was never scrolled in: same section, nothing recorded —
    // the reader stays where they are rather than being thrown to the top.
    fireEvent.click(screen.getByRole('button', { name: 'Browser forward' }))
    await frame()
    await frame()
    expect(scrollTo).not.toHaveBeenCalled()
  })
})

// 2026-09-23 spec §C11: a deep link lands while the page is still making its entrance, and
// scrollIntoView measures the target's TRANSFORMED box — so on /guide#routine-monthly the card
// landed 87px down (clear of the top scrim), then rose 22px with the entrance and came to rest
// under the scrim. Held from the landing, it stays where the landing put it.
describe('holding a deep link where it lands (2026-09-23 spec §C11)', () => {
  function TargetHarness() {
    const state = useLocalSections(SECTIONS, 'summary', {
      resolveLegacy: ({ hash }) => (hash === '#deep' ? { section: 'inputs', targetId: 'deep' } : null),
    })
    // PageFrame's shape: the sticky scope row, then the body the target lives in.
    return <div>
      <div {...framePartProps('scope')}><LocalSectionNav state={state} label="Page views" /></div>
      <div {...framePartProps('body')}>
        <LocalSectionPanel state={state} section="summary"><p>Summary content</p></LocalSectionPanel>
        <LocalSectionPanel state={state} section="inputs"><section id="deep">Deep card</section></LocalSectionPanel>
      </div>
    </div>
  }
  let scrollIntoView: ReturnType<typeof vi.fn>
  let scrollTo: ReturnType<typeof vi.fn>
  // Where the landing left things: the row's top (0 = stuck) and the target's top, on screen.
  const landing = ({ scrollY, rowTop, targetTop }: { scrollY: number; rowTop: number; targetTop: number }) => {
    Object.defineProperty(window, 'scrollY', { value: scrollY, configurable: true, writable: true })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = this.matches(framePartSelector('scope')) ? rowTop : this.id === 'deep' ? targetTop : 0
      return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect
    })
  }
  beforeEach(() => {
    vi.mocked(holdPosition).mockClear()
    release.mockClear()
    // jsdom implements no scrollIntoView (SettingsPage.test carries the same note).
    scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true })
    scrollTo = vi.fn()
    vi.stubGlobal('scrollTo', scrollTo)
  })
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true, writable: true })
  })

  it('holds the target from the moment it lands, and lets go when the page goes away', async () => {
    const { unmount } = render(<MemoryRouter initialEntries={['/guide#deep']}><TargetHarness /></MemoryRouter>)
    await waitFor(() => expect(holdPosition).toHaveBeenCalledWith(screen.getByText('Deep card')))
    // Measured AFTER the landing: a hold taken before it would pin the card to its old place.
    expect(scrollIntoView.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(holdPosition).mock.invocationCallOrder[0])
    expect(release).not.toHaveBeenCalled()
    unmount()
    expect(release).toHaveBeenCalledTimes(1)
  })

  // Code review 8: an arrival hook consumes its ?param with a REPLACE right after the landing. That
  // is not a navigation — the reader is still on the deep link — so the hold stays, and the target
  // is not landed a second time. A real navigation (PUSH, POP, another section) lets go.
  it("keeps holding through an arrival hook's REPLACE, and lets go on a real navigation", async () => {
    function ArrivalHarness() {
      const location = useLocation()
      const navigate = useNavigate()
      return <>
        <TargetHarness />
        <button type="button" onClick={() => navigate({ search: '', hash: location.hash }, { replace: true })}>Consume arrival</button>
        <button type="button" onClick={() => navigate('/guide?section=summary')}>Go elsewhere</button>
      </>
    }
    const frame = () => act(() => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) }))
    render(<MemoryRouter initialEntries={['/guide?from=palette#deep']}><ArrivalHarness /></MemoryRouter>)
    await waitFor(() => expect(holdPosition).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Consume arrival' }))
    await frame()
    await frame()
    expect(holdPosition).toHaveBeenCalledTimes(1) // not landed twice
    expect(release).not.toHaveBeenCalled() // still held
    fireEvent.click(screen.getByRole('button', { name: 'Go elsewhere' }))
    await frame()
    expect(release).toHaveBeenCalledTimes(1)
  })

  // Code re-review 1: the Guide's CardSelector picks a card with a REPLACE of its own — the same
  // section, the card's hash — and this landing is what scrolls the card under the sticky block
  // and focuses it. Only a REPLACE that keeps the landed target is the reader still on the link.
  describe("the Guide's card chips: a same-section REPLACE to a card", () => {
    function ChipHarness() {
      const state = useLocalSections(SECTIONS, 'summary', {
        resolveLegacy: ({ hash }) => (hash.length > 1 ? { section: 'inputs', targetId: hash.slice(1) } : null),
      })
      const location = useLocation()
      const navigate = useNavigate()
      // CardSelector's go(), in shape.
      const go = (id: string) =>
        navigate({ pathname: location.pathname, search: location.search, hash: `#${id}` }, { replace: true, preventScrollReset: true })
      return <>
        <LocalSectionPanel state={state} section="summary"><p>Summary content</p></LocalSectionPanel>
        <LocalSectionPanel state={state} section="inputs">
          <section id="card-a">Card A</section>
          <section id="card-b">Card B</section>
          <section id="card-c">Card C</section>
        </LocalSectionPanel>
        <button type="button" onClick={() => go('card-b')}>Chip B</button>
        <button type="button" onClick={() => go('card-c')}>Chip C</button>
      </>
    }
    const frame = () => act(() => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) }))
    const landings = () => ({
      scrolled: scrollIntoView.mock.contexts.map((element) => (element as HTMLElement).id),
      held: vi.mocked(holdPosition).mock.calls.map(([element]) => element?.id),
      focused: document.activeElement?.id,
    })

    it('a chip after a deep link lands the chosen card, and takes over the hold', async () => {
      render(<MemoryRouter initialEntries={['/guide?section=inputs#card-a']}><ChipHarness /></MemoryRouter>)
      await frame()
      expect(landings()).toEqual({ scrolled: ['card-a'], held: ['card-a'], focused: 'card-a' })
      fireEvent.click(screen.getByRole('button', { name: 'Chip B' }))
      await frame()
      expect(landings()).toEqual({ scrolled: ['card-a', 'card-b'], held: ['card-a', 'card-b'], focused: 'card-b' })
      expect(release).toHaveBeenCalledTimes(1) // card A's hold, let go for card B's
    })

    it('a second chip lands its card too', async () => {
      render(<MemoryRouter initialEntries={['/guide?section=inputs']}><ChipHarness /></MemoryRouter>)
      await frame()
      fireEvent.click(screen.getByRole('button', { name: 'Chip B' }))
      await frame()
      fireEvent.click(screen.getByRole('button', { name: 'Chip C' }))
      await frame()
      expect(landings()).toEqual({ scrolled: ['card-b', 'card-c'], held: ['card-b', 'card-c'], focused: 'card-c' })
    })

    // The same address asked for again, as a hash link to the current hash would be: the chosen
    // chip, clicked again, brings its card back (what every landing did before code review 8).
    it('the chip already chosen, clicked again, brings its card back', async () => {
      render(<MemoryRouter initialEntries={['/guide?section=inputs']}><ChipHarness /></MemoryRouter>)
      await frame()
      fireEvent.click(screen.getByRole('button', { name: 'Chip B' }))
      await frame()
      fireEvent.click(screen.getByRole('button', { name: 'Chip B' }))
      await frame()
      expect(landings()).toEqual({ scrolled: ['card-b', 'card-b'], held: ['card-b', 'card-b'], focused: 'card-b' })
    })
  })

  it('a page without a deep link holds nothing', async () => {
    render(<MemoryRouter initialEntries={['/guide']}><TargetHarness /></MemoryRouter>)
    await act(() => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) }))
    expect(holdPosition).not.toHaveBeenCalled()
  })

  // The first card of a page cannot reach the snap line: the landing stops before the scope row
  // sticks (/guide#routine-monthly: 44px down, the row still 28px from the top), and there the
  // arrived scrim lies on the body's first 32px — across the very card the link named.
  it('a target in the opening screen lands at the top of the page, where no scrim has arrived', async () => {
    landing({ scrollY: 44, rowTop: 28, targetTop: 87 })
    render(<MemoryRouter initialEntries={['/guide#deep']}><TargetHarness /></MemoryRouter>)
    await waitFor(() => expect(holdPosition).toHaveBeenCalled())
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' })
    // The hold measures the FINAL landing, so it comes after the move to the top.
    expect(scrollTo.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(holdPosition).mock.invocationCallOrder[0])
  })

  it('a target the landing brought under a stuck row stays where it landed', async () => {
    // Only just deep enough for the row to stick: still in the opening screen's upper half, so
    // the stuck row is the one thing that says the landing reached the snap line.
    landing({ scrollY: 88, rowTop: 0, targetTop: 87 })
    render(<MemoryRouter initialEntries={['/guide#deep']}><TargetHarness /></MemoryRouter>)
    await waitFor(() => expect(holdPosition).toHaveBeenCalled())
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('a target far down a short page stays where it landed — the top would hide it', async () => {
    // Max scroll reached before the row could stick; from the top the card would be off screen.
    landing({ scrollY: 60, rowTop: 12, targetTop: 700 })
    render(<MemoryRouter initialEntries={['/guide#deep']}><TargetHarness /></MemoryRouter>)
    await waitFor(() => expect(holdPosition).toHaveBeenCalled())
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('under reduced motion there are no scrims, so the landing stands', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    landing({ scrollY: 44, rowTop: 28, targetTop: 87 })
    render(<MemoryRouter initialEntries={['/guide#deep']}><TargetHarness /></MemoryRouter>)
    await waitFor(() => expect(holdPosition).toHaveBeenCalled())
    expect(scrollTo).not.toHaveBeenCalled()
  })
})

describe('LocalSectionPanel fade (2026-09-13 polish §2.4; from the chosen tab’s side, 2026-12-09 dialog polish spec §9.2, D47)', () => {
  // jsdom has no Element.animate; the component guards on its presence, so the tests install one.
  const animate = vi.fn()
  beforeEach(() => { Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true, writable: true }) })
  afterEach(() => { Reflect.deleteProperty(HTMLElement.prototype, 'animate'); animate.mockClear(); vi.unstubAllGlobals() })
  /** Where each fade so far started from (its first frame's translate). */
  const sides = () => animate.mock.calls.map(([frames]) => (frames as Keyframe[])[0].translate)

  it('does not animate the section the page arrived on, fades every later activation and revisit', () => {
    render(<MemoryRouter><Harness /></MemoryRouter>)
    expect(animate).not.toHaveBeenCalled() // the page body's own entrance covers arrival
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    expect(animate).toHaveBeenCalledTimes(1)
    const [frames, options] = animate.mock.calls[0] as [Keyframe[], KeyframeAnimationOptions]
    // Inputs stands right of Summary in the tab list: the view comes in from the right, 12px.
    expect(frames).toEqual([{ opacity: 0, translate: '12px 0' }, { opacity: 1, translate: 'none' }])
    expect(options).toEqual({ duration: MOTION_MS.xfade, easing: EASE_OUT, fill: 'backwards' })
    // The panel that animated is the one that just became visible.
    expect((animate.mock.contexts[0] as HTMLElement).id).toBe(screen.getByRole('tabpanel').id)
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' })) // a kept-mounted revisit fades too
    expect(animate).toHaveBeenCalledTimes(2)
    // Back to the tab on the left: from the left.
    expect(sides()).toEqual(['12px 0', '-12px 0'])
  })

  it('takes the side from the tab list for a keyboard sweep and for a Back between sections (POP)', async () => {
    render(<MemoryRouter><Harness /></MemoryRouter>)
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Summary' }), { key: 'ArrowRight' })
    expect(sides()).toEqual(['12px 0'])
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    expect(sides()).toEqual(['12px 0', '-12px 0', '12px 0'])
    // Back steps to Summary, the tab on the left: from the left, as a click on it would.
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Summary' }).getAttribute('aria-selected')).toBe('true'))
    expect(sides()).toEqual(['12px 0', '-12px 0', '12px 0', '-12px 0'])
  })

  it('is skipped under prefers-reduced-motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    render(<MemoryRouter><Harness /></MemoryRouter>)
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    expect(animate).not.toHaveBeenCalled()
  })
})

// 2026-09-23 spec §C11: a local-section deep link lands its target under the sticky row by the
// row's MEASURED height (--sticky-inset, the house rule settings and the guide already use) — a
// hard-coded 7rem left it under the row on a taller strip and under the top scrim on every page.
it('lands a local-section deep link under the sticky row, by its measured height', () => {
  const css = readFileSync(path.join(__dirname, 'localSections.css'), 'utf8')
  expect(css).toContain('.local-section-panel [id] { scroll-margin-top: calc(var(--sticky-inset, 0px) + 0.75rem); }')
  expect(css).not.toContain('scroll-margin-top: 7rem')
})
