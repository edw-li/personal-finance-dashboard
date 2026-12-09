import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import InfoHint, { hintLabel } from './InfoHint'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

// The hint is a real disclosure now (2026-09-03 shell spec §13): the visible bubble is a
// rendered element, so what is pinned here is the open/pin/dismiss contract the CSS-only
// `::after` could never express (no Escape, no pinning, no edge flip).
const TEXT = 'Assets minus liabilities from the latest monthly snapshot.'
// The BUTTON is named short; the sentence is the bubble's, and the bubble is what
// `aria-describedby` points at — so a screen reader hears it once, not twice (motion spec §8).
const LABEL = 'About Assets minus liabilities from…'

const hintButton = () => screen.getByRole('button', { name: LABEL })

/** jsdom lays nothing out, so the placement tests below hand the component its geometry:
 *  where the hint sits, and where (if anywhere) the sticky scope row does. */
function lay({ hintTop, row }: { hintTop: number; row?: { top: number; bottom: number } }) {
  document.body.innerHTML =
    row === undefined ? '' : '<div class="page-frame-scope is-stuck"></div>'
  const box = (top: number, bottom: number) => ({
    left: 20, right: 36, top, bottom, width: 16, height: bottom - top, x: 20, y: top,
    toJSON: () => ({}),
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains('page-frame-scope')
      ? box(row?.top ?? 0, row?.bottom ?? 0)
      : box(hintTop, hintTop + 16)
  })
}
const wrap = () => document.querySelector('.info-hint-wrap') as HTMLElement

describe('InfoHint', () => {
  it('names the button with the text and shows no bubble until it is asked for', () => {
    render(<InfoHint text={TEXT} />)
    const button = hintButton()
    expect(button.getAttribute('aria-label')).toBe(LABEL)
    expect(button.className).toContain('info-hint')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('is type="button" so it never submits a form it sits inside', () => {
    // Hints live in headings and tile labels, but ESPP/Update pages put tiles beside forms;
    // the HTML default (type="submit") would turn a hover affordance into a submit.
    render(<InfoHint text={TEXT} />)
    expect(screen.getByRole('button').getAttribute('type')).toBe('button')
  })

  it('hides the icon from assistive tech and adds no text node to its heading', () => {
    render(<InfoHint text={TEXT} />)
    const button = screen.getByRole('button')
    const icon = button.querySelector('svg')
    // The lucide glyph is decoration — the aria-label already says everything.
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
    // …and because the words live in an ATTRIBUTE until the bubble opens, the closed hint
    // contributes no text. This is what lets ~78 hints land in existing headings without
    // breaking a single getByText query.
    expect(button.textContent).toBe('')
    expect(wrap().textContent).toBe('')
  })

  it('click pins the bubble open and describes the button with it', () => {
    render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    const bubble = screen.getByRole('tooltip')
    expect(bubble.textContent).toBe(TEXT)
    expect(hintButton().getAttribute('aria-expanded')).toBe('true')
    expect(hintButton().getAttribute('aria-describedby')).toBe(bubble.id)
    // Pinned means the pointer can leave: this is the whole point of a click affordance
    // on a bubble whose text is often two lines long.
    fireEvent.mouseOut(wrap())
    expect(screen.getByRole('tooltip')).toBeTruthy()
  })

  it('Escape closes a pinned bubble', () => {
    render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(hintButton().getAttribute('aria-expanded')).toBe('false')
  })

  it('a second click unpins, so the pointer leaving closes it again', () => {
    render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    fireEvent.click(hintButton())
    // Still open under the pointer — but no longer pinned, so leaving dismisses it.
    // mouseOut, NOT mouseLeave: React synthesizes onMouseLeave from native mouseout.
    fireEvent.mouseOut(wrap())
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('a mousedown outside dismisses a pinned bubble', () => {
    render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('hover opens it after a beat, and leaving before the beat opens nothing', () => {
    vi.useFakeTimers()
    try {
      render(<InfoHint text={TEXT} />)
      // The 150 ms delay is what keeps a pointer CROSSING a row of tiles from strobing
      // three bubbles on its way past.
      fireEvent.mouseOver(wrap())
      fireEvent.mouseOut(wrap())
      act(() => {
        vi.advanceTimersByTime(300)
      })
      expect(screen.queryByRole('tooltip')).toBeNull()

      fireEvent.mouseOver(wrap())
      act(() => {
        vi.advanceTimersByTime(149)
      })
      expect(screen.queryByRole('tooltip')).toBeNull()
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(screen.getByRole('tooltip').textContent).toBe(TEXT)
    } finally {
      vi.useRealTimers()
    }
  })

  it('flips to the left when the bubble would run off the right edge', () => {
    // The old CSS bubble was pinned to `left` and clipped on every right-hand tile.
    // jsdom lays nothing out, so the rect is the input to this decision, stubbed here.
    const rect = (left: number) =>
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        left,
        right: left + 16,
        top: 0,
        bottom: 16,
        width: 16,
        height: 16,
        x: left,
        y: 0,
        toJSON: () => ({}),
      })

    rect(20)
    const { unmount } = render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    expect(screen.getByRole('tooltip').className).not.toContain('is-flipped')
    unmount()

    // window.innerWidth is jsdom's 1024; a hint 40px from that edge cannot fit a 280px
    // bubble to its right.
    rect(window.innerWidth - 40)
    render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    expect(screen.getByRole('tooltip').className).toContain('is-flipped')
  })

  it('names the button with four words and keeps short hints whole', () => {
    expect(hintLabel(TEXT)).toBe(LABEL)
    expect(hintLabel('What it shows.')).toBe('About What it shows.')
    render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    // Focus opens the bubble, so the full sentence still arrives — once, as the description.
    expect(hintButton().getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id)
    expect(screen.getByRole('tooltip').textContent).toBe(TEXT)
  })

  it('opens BELOW when the sticky scope row would cover the bubble', () => {
    // The row pins at top:0 (shell.css); a hint in the first card opened upward INTO it and
    // was unreadable. jsdom lays nothing out, so the rects ARE the inputs — keyed on the
    // element so the row and the hint can be placed independently. RTL's cleanup only removes
    // the containers it mounted, so the row has to be cleared by hand between cases.
    lay({ hintTop: 400, row: { top: 0, bottom: 16 } })
    const { unmount } = render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    expect(screen.getByRole('tooltip').className).not.toContain('is-below')
    unmount()
    lay({ hintTop: 0, row: { top: 0, bottom: 16 } }) // 0 < 96 (bubble) + 16 (row) + 8 (air)
    render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    expect(screen.getByRole('tooltip').className).toContain('is-below')
  })

  it("measures from the stuck row's BOTTOM, which is the y the bubble has to clear", () => {
    // The scroll-reveal transform makes every card its own stacking context, so a bubble
    // inside one paints with the CARD among the row's siblings — z-index cannot lift it over
    // the pinned row, and opening BELOW is the only fix. Which makes the row's position
    // load-bearing: 110px of headroom clears a 96px bubble on its own, and does NOT clear it
    // above a row whose bottom edge is at 56 (96 + 56 + 8 = 160). A row 16px tall sitting at
    // y=40 would pass a height-based sum (96 + 16 + 8 = 120) with the bubble drawn over it.
    lay({ hintTop: 130 })
    const { unmount } = render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    expect(screen.getByRole('tooltip').className).not.toContain('is-below')
    unmount()

    lay({ hintTop: 130, row: { top: 40, bottom: 56 } })
    render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    expect(screen.getByRole('tooltip').className).toContain('is-below')
  })

  it('opens a long hint BELOW when there is no room above for its own height', () => {
    // Settings has no scope row: a hint 300px down has room above for a short bubble, but a
    // 900-character one (2026-12-08 manage tabs: the spending categories' rules moved into their
    // ⓘ) stands ~20 lines, ~450px, and opened upward off the top of the window, its first
    // sentences unread. The short hint's guess keeps its five-line floor: the stuck-row case
    // above pins it (a lower guess would open that one upward into the row).
    const long = 'Word '.repeat(180).trim()
    const longButton = () => screen.getByRole('button', { name: hintLabel(long) })
    lay({ hintTop: 300 })
    const first = render(<InfoHint text={TEXT} />)
    fireEvent.click(hintButton())
    expect(screen.getByRole('tooltip').className).not.toContain('is-below')
    first.unmount()
    lay({ hintTop: 300 })
    const second = render(<InfoHint text={long} />)
    fireEvent.click(longButton())
    expect(screen.getByRole('tooltip').className).toContain('is-below')
    second.unmount()
    // With room above even for its height, it still opens upward, as every hint does.
    lay({ hintTop: 600 })
    render(<InfoHint text={long} />)
    fireEvent.click(longButton())
    expect(screen.getByRole('tooltip').className).not.toContain('is-below')
  })
})
