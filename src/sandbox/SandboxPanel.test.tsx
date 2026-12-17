import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SandboxPanel, { KeepScenario, PinRow } from './SandboxPanel'
import type { Sandbox } from './useSandbox'

const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() }
vi.mock('../components/ToastProvider', () => ({ useToast: () => toast }))

type S = { a?: string }
type R = { v: string }

function sandbox(over: Partial<Sandbox<S, R>> = {}): Sandbox<S, R> {
  return {
    scenario: { a: '1' },
    entries: ['a:1'],
    empty: false,
    set: vi.fn(),
    reset: vi.fn(),
    baseline: { v: '0' },
    result: { v: '1' },
    busy: false,
    error: null,
    errorStatus: null,
    stale: false,
    pins: [],
    pin: vi.fn(),
    unpin: vi.fn(),
    pinResults: {},
    link: '/taxes?year=2026&whatif=a%3A1',
    ...over,
  }
}

function mount(sb: Sandbox<S, R>, over: Partial<Parameters<typeof SandboxPanel<S, R>>[0]> = {}) {
  const onToggle = vi.fn()
  render(
    <SandboxPanel<S, R>
      eyebrow="What if — 2026"
      hint="Model a scenario — nothing is saved"
      open
      onToggle={onToggle}
      sandbox={sb}
      presets={<div data-testid="presets" />}
      compare={<div data-testid="compare" />}
      apply={<button type="button">Apply 1 override</button>}
      staleNoun="this scenario"
      {...over}
    >
      <div data-testid="controls" />
    </SandboxPanel>,
  )
  return onToggle
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('SandboxPanel', () => {
  it('keeps the typed name at capacity and refuses button and Enter submissions', () => {
    const sb = sandbox({ pins: [1, 2, 3].map((n) => ({ id: `p${n}`, label: `Pin ${n}`, createdAt: 't', entries: ['a:1'] })) })
    mount(sb)
    const input = screen.getByLabelText('Pin label')
    fireEvent.change(input, { target: { value: 'My next scenario' } })
    const pin = screen.getByRole('button', { name: 'Pin this scenario' })
    expect(pin.getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByText('Unpin one to pin another')).toBeTruthy()
    fireEvent.click(pin)
    fireEvent.submit(input.closest('form')!)
    expect(sb.pin).not.toHaveBeenCalled()
    expect((input as HTMLInputElement).value).toBe('My next scenario')
  })

  it('pins through Enter and focuses the neighbour after Unpin', async () => {
    const sb = sandbox({ pins: [1, 2].map((n) => ({ id: `p${n}`, label: `Pin ${n}`, createdAt: 't', entries: ['a:1'] })) })
    const view = render(<PinRow sandbox={sb} />)
    const input = screen.getByLabelText('Pin label')
    fireEvent.change(input, { target: { value: 'Next' } })
    fireEvent.submit(input.closest('form')!)
    expect(sb.pin).toHaveBeenCalledWith('Next')
    fireEvent.click(screen.getByRole('button', { name: 'Unpin Pin 1' }))
    view.rerender(<PinRow sandbox={{ ...sb, pins: sb.pins.slice(1) }} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Unpin Pin 2' })))
  })

  it('focuses the neighbour when the comparison table unpins, and the label after the last pin', async () => {
    const sb = sandbox({ pins: [1, 2].map((n) => ({ id: `p${n}`, label: `Pin ${n}`, createdAt: 't', entries: ['a:1'] })) })
    const view = render(<PinRow sandbox={sb} />)
    view.rerender(<PinRow sandbox={{ ...sb, pins: sb.pins.slice(1) }} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Unpin Pin 2' })))
    view.rerender(<PinRow sandbox={{ ...sb, pins: [] }} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Pin label')))
  })
  it('closed: eyebrow, toggle with aria-expanded=false, the closed hint, nothing else', () => {
    const onToggle = mount(sandbox(), { open: false, closedHint: <p>Try a scenario.</p> })
    expect(screen.getByRole('heading', { name: /What if — 2026/ })).toBeTruthy()
    const toggle = screen.getByRole('button', { name: 'Try it' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText('Try a scenario.')).toBeTruthy()
    expect(screen.queryByTestId('controls')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reset to actual' })).toBeNull()
    fireEvent.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  // 2026-12-16 secondary tabs spec §7: the pin row now sits inside the "Keep this scenario" footer.
  it('open: presets · controls · compare · Keep this scenario · Apply, in that order; Reset resets', () => {
    const sb = sandbox()
    mount(sb)
    const ids = [...document.querySelectorAll('[data-testid], .sandbox-keep, .sandbox-apply')].map(
      (el) => el.getAttribute('data-testid') ?? el.className,
    )
    expect(ids).toEqual(['presets', 'controls', 'compare', 'sandbox-keep', 'sandbox-apply'])
    expect(screen.getByRole('group', { name: 'Keep this scenario' }).querySelector('.sandbox-pins')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close' }).getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Reset to actual' }))
    expect(sb.reset).toHaveBeenCalledTimes(1)
  })

  it('can hold the initial body behind one loading view while preserving its header', () => {
    mount(sandbox(), { initialLoading: 'Loading scenario controls…' })
    expect(screen.getByRole('heading', { name: /What if — 2026/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reset to actual' })).toBeTruthy()
    expect(screen.getByText('Loading scenario controls…')).toBeTruthy()
    expect(screen.queryByTestId('presets')).toBeNull()
    expect(screen.queryByTestId('controls')).toBeNull()
    expect(screen.queryByTestId('compare')).toBeNull()
    expect(screen.queryByLabelText('Pin label')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Apply 1 override' })).toBeNull()
  })

  it('empty scenario: Reset disabled, Pin and Copy link disabled, no Apply slot', () => {
    mount(sandbox({ empty: true, entries: [], scenario: {} }))
    expect((screen.getByRole('button', { name: 'Reset to actual' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Pin this scenario' }).getAttribute('aria-disabled')).toBe('true')
    expect((screen.getByRole('button', { name: 'Copy link' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Apply 1 override' })).toBeNull()
  })

  // 2026-09-23 spec §B7 review: the taxes what-if holds unfinished override rows OUTSIDE the
  // scenario, so an empty scenario can still have something for Reset to clear.
  it('a page can keep Reset live over an empty scenario, and nothing else wakes with it', () => {
    const sb = sandbox({ empty: true, entries: [], scenario: {} })
    mount(sb, { canReset: true })
    const reset = screen.getByRole('button', { name: 'Reset to actual' }) as HTMLButtonElement
    expect(reset.disabled).toBe(false)
    fireEvent.click(reset)
    expect(sb.reset).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Pin this scenario' }).getAttribute('aria-disabled')).toBe('true')
    expect((screen.getByRole('button', { name: 'Copy link' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Apply 1 override' })).toBeNull()
  })

  it('pins: label box feeds pin(), chips unpin, Copy link writes the origin + link and toasts', async () => {
    const sb = sandbox({ pins: [{ id: 'p1', label: 'Sell 40 VTI', createdAt: 't', entries: ['a:1'] }] })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    mount(sb)
    fireEvent.change(screen.getByLabelText('Pin label'), { target: { value: 'My pin' } })
    fireEvent.click(screen.getByRole('button', { name: 'Pin this scenario' }))
    expect(sb.pin).toHaveBeenCalledWith('My pin')
    expect((screen.getByLabelText('Pin label') as HTMLInputElement).value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Unpin Sell 40 VTI' }))
    expect(sb.unpin).toHaveBeenCalledWith('p1')
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/taxes?year=2026&whatif=a%3A1`)
    await Promise.resolve()
    expect(toast.success).toHaveBeenCalledWith('Link copied')
  })

  it('a failed run keeps the compare on screen under the stale line; no result shows the error alone', () => {
    mount(sandbox({ error: 'lot 4 already sold', stale: true }))
    expect(screen.getByRole('alert').textContent).toBe('lot 4 already sold — this scenario may be showing earlier data.')
    expect(screen.getByTestId('compare')).toBeTruthy()
    cleanup()
    mount(sandbox({ result: null, error: 'no paycheck profiles' }))
    expect(screen.getByRole('alert').textContent).toBe('no paycheck profiles')
    expect(screen.queryByTestId('compare')).toBeNull()
  })

  it('renders no pin row when asked (hidePins) and a custom reset label', () => {
    mount(sandbox(), { hidePins: true, resetLabel: 'Reset to derived' })
    expect(document.querySelector('.sandbox-pins')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Keep this scenario' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Reset to derived' })).toBeTruthy()
  })

  it('defaultOpen: open from the first paint, no open/close toggle, Reset still there', () => {
    const sb = sandbox()
    // The page hands `open: false` (its own state) — defaultOpen wins, and the closed hint is
    // never drawn: the tab click WAS the ask (2026-09-13 polish spec §8).
    const onToggle = mount(sb, { open: false, defaultOpen: true, closedHint: <p>Try a scenario.</p> })
    expect(screen.queryByRole('button', { name: /^(Try it|Close)$/ })).toBeNull()
    expect(screen.queryByText('Try a scenario.')).toBeNull()
    expect(screen.getByTestId('controls')).toBeTruthy()
    expect(screen.getByTestId('compare')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reset to actual' }))
    expect(sb.reset).toHaveBeenCalledTimes(1)
    expect(onToggle).not.toHaveBeenCalled()
  })

  // 2026-12-16 secondary tabs spec §7: beside the editor, the scenario bar is the RESULT card's
  // footer — after the comparison, outside the sticky summary — and Apply stays under the cards.
  describe('Keep this scenario, alongside the editor', () => {
    const alongside = {
      compareAlongside: true,
      defaultOpen: true,
      summary: <div data-testid="summary" />,
      detail: <div data-testid="detail" />,
    }

    it('closes the result card: a labelled group holding the same controls, in the same order', () => {
      mount(sandbox(), alongside)
      const keep = screen.getByRole('group', { name: 'Keep this scenario' })
      expect(keep.closest('.card.sandbox-preview .sandbox-details')).toBeTruthy()
      expect(keep.closest('.sandbox-summary')).toBeNull()
      expect(keep.previousElementSibling?.contains(screen.getByTestId('compare'))).toBe(true)
      expect(keep.nextElementSibling).toBeNull()
      const controls = [...keep.querySelectorAll('input, button')].map(
        (el) => el.getAttribute('aria-label') ?? el.textContent,
      )
      expect(controls).toEqual(['Pin label', 'Pin this scenario', 'Copy link'])
      expect(keep.textContent).toContain('0/3 pinned')
      const apply = screen.getByRole('button', { name: 'Apply 1 override' })
      expect(apply.closest('.sandbox-preview')).toBeNull()
      expect(apply.closest('.sandbox-actions')).toBeTruthy()
      // The full-width detail still follows both columns, and Apply follows it.
      const order = [...document.querySelectorAll('.sandbox-workspace, [data-testid="detail"], .sandbox-actions')]
      expect(order.map((el) => el.className || el.getAttribute('data-testid'))).toEqual(['sandbox-workspace', 'detail', 'sandbox-actions'])
    })

    it('keeps pins, the pin limit and the unpin chips in the footer', () => {
      const sb = sandbox({ pins: [1, 2, 3].map((n) => ({ id: `p${n}`, label: `Pin ${n}`, createdAt: 't', entries: ['a:1'] })) })
      mount(sb, alongside)
      const keep = screen.getByRole('group', { name: 'Keep this scenario' })
      expect(keep.textContent).toContain('Unpin one to pin another')
      expect(keep.textContent).toContain('3/3 pinned')
      fireEvent.click(screen.getByRole('button', { name: 'Unpin Pin 2' }))
      expect(sb.unpin).toHaveBeenCalledWith('p2')
    })

    it('leaves no empty actions strip under the cards when there is nothing to apply', () => {
      mount(sandbox({ empty: true, entries: [], scenario: {} }), alongside)
      expect(screen.getByRole('group', { name: 'Keep this scenario' })).toBeTruthy()
      expect(document.querySelector('.sandbox-actions')).toBeNull()
    })

    it('shows the footer while the run fails or loads, as the row did', () => {
      mount(sandbox({ result: null, error: 'no paycheck profiles' }), alongside)
      expect(screen.getByRole('alert').textContent).toBe('no paycheck profiles')
      expect(screen.getByRole('group', { name: 'Keep this scenario' })).toBeTruthy()
    })

    it('has no footer while the first body is held back, or when the page hides pins', () => {
      mount(sandbox(), { ...alongside, initialLoading: 'Loading scenario controls…' })
      expect(screen.queryByRole('group', { name: 'Keep this scenario' })).toBeNull()
      cleanup()
      mount(sandbox(), { ...alongside, hidePins: true })
      expect(screen.queryByRole('group', { name: 'Keep this scenario' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Apply 1 override' })).toBeTruthy()
    })
  })
})

describe('KeepScenario', () => {
  it('names its group with the visible label and keeps the pin row inside it', () => {
    render(<KeepScenario sandbox={sandbox()} />)
    const keep = screen.getByRole('group', { name: 'Keep this scenario' })
    expect(keep.querySelector('.sandbox-keep-label')?.textContent).toBe('Keep this scenario')
    expect(keep.querySelector('.sandbox-pins')).toBeTruthy()
  })
})
