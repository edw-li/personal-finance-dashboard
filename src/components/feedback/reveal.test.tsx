import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MOTION_MS } from '../../theme/motion'
import { blurActiveInside, flashElement, refuseField, revealEditor, revealRow, useEscapeCancel } from './reveal'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

function rect(top: number, height: number): DOMRect {
  return { top, height, bottom: top + height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) } as DOMRect
}

/** jsdom lays nothing out: a box's scroll geometry is written on it by hand (reorderDom.test.ts's setBox). */
function setBox(element: HTMLElement, box: { scrollHeight?: number; clientHeight?: number; scrollTop?: number }) {
  for (const [key, value] of Object.entries(box)) {
    Object.defineProperty(element, key, { value, writable: true, configurable: true })
  }
}

function Editor({ margin }: { margin?: string }) {
  return (
    <form data-testid="form" style={margin === undefined ? undefined : { scrollMarginTop: margin }}>
      <input type="hidden" name="id" defaultValue="7" />
      <input aria-label="Name" defaultValue="Housing" />
      <select aria-label="Kind" defaultValue="living">
        <option value="living">living</option>
      </select>
    </form>
  )
}

describe('revealEditor', () => {
  it('focuses a native date field before requesting its scroll, so focus cannot cancel the reveal', () => {
    render(<form data-testid="date-form"><input type="date" aria-label="Effective date" defaultValue="2026-09-25" /></form>)
    const form = screen.getByTestId('date-form')
    const date = screen.getByLabelText('Effective date') as HTMLInputElement
    const focus = vi.spyOn(date, 'focus')
    const select = vi.spyOn(date, 'select')
    const scroll = vi.fn()
    form.scrollIntoView = scroll
    revealEditor(form)
    expect(document.activeElement).toBe(date)
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(focus.mock.invocationCallOrder[0]).toBeLessThan(scroll.mock.invocationCallOrder[0])
    expect(select.mock.invocationCallOrder[0]).toBeLessThan(scroll.mock.invocationCallOrder[0])
  })

  it('focuses and selects the first field, then scrolls its form smoothly to the nearest edge', () => {
    render(<Editor />)
    const form = screen.getByTestId('form')
    const scroll = vi.fn()
    form.scrollIntoView = scroll
    const name = screen.getByLabelText('Name') as HTMLInputElement
    const focus = vi.spyOn(name, 'focus')
    const select = vi.spyOn(name, 'select')
    revealEditor(form)
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
    // The hidden id input is skipped, and the caret lands without a second scroll.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(select).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(name)
  })

  it('scrolls at once under reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    render(<Editor />)
    const form = screen.getByTestId('form')
    const scroll = vi.fn()
    form.scrollIntoView = scroll
    revealEditor(form)
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'instant' })
  })

  it('focuses the named field instead; a select takes the focus with nothing to select', () => {
    render(<Editor />)
    const form = screen.getByTestId('form')
    form.scrollIntoView = vi.fn()
    revealEditor(form, 'select')
    expect(document.activeElement).toBe(screen.getByLabelText('Kind'))
  })

  it('lends a margin-less form the sticky-row band for the one scroll, then hands it back', () => {
    render(<Editor />)
    const form = screen.getByTestId('form')
    let during = ''
    form.scrollIntoView = vi.fn(() => {
      during = form.style.scrollMarginTop
    })
    revealEditor(form)
    expect(during).toBe('calc(var(--sticky-inset, 0px) + 0.75rem)')
    expect(form.style.scrollMarginTop).toBe('')
  })

  it("keeps a form's own scroll margin", () => {
    render(<Editor margin="40px" />)
    const form = screen.getByTestId('form')
    let during = ''
    form.scrollIntoView = vi.fn(() => {
      during = form.style.scrollMarginTop
    })
    revealEditor(form)
    expect(during).toBe('40px')
  })

  it('asks nothing of a missing form, or of one with no field', () => {
    expect(() => revealEditor(null)).not.toThrow()
    render(<div data-testid="empty" />)
    const empty = screen.getByTestId('empty')
    empty.scrollIntoView = vi.fn()
    expect(() => revealEditor(empty)).not.toThrow()
  })
})

/** A form in a dialog body (dialog.css: the body scrolls, its foot sticks to the bottom). The body
 *  shows client y 100–400 and holds 300px; the sticky foot covers its last 48px. */
function DialogForm() {
  return (
    <div className="dialog-body" data-testid="body">
      <form data-testid="form">
        <label data-testid="name-label">
          Name <input name="name" defaultValue="Travel card" />
        </label>
        <label data-testid="limit-label">
          Limit <input name="limit" defaultValue="5000" />
        </label>
        <div className="form-inset-foot" data-testid="foot">
          <button type="submit">Save card</button>
        </div>
      </form>
    </div>
  )
}

function layDialogOut(scrollTop: number) {
  const body = screen.getByTestId('body')
  setBox(body, { clientHeight: 300, scrollTop })
  body.getBoundingClientRect = () => rect(100, 300)
  screen.getByTestId('foot').getBoundingClientRect = () => rect(352, 48)
  // Every scrollIntoView in reach is watched: a dialog's reveal must never ask the page to move.
  const scroll = vi.fn()
  for (const element of [body, ...body.querySelectorAll<HTMLElement>('*')]) element.scrollIntoView = scroll
  return { body, scroll }
}

describe('revealEditor inside a dialog (spec §3.3)', () => {
  it('focuses and selects the field, then scrolls only the dialog body to show it clear of the sticky foot', () => {
    render(<DialogForm />)
    const { body, scroll } = layDialogOut(0)
    screen.getByTestId('limit-label').getBoundingClientRect = () => rect(420, 40)
    const limit = document.querySelector<HTMLInputElement>('input[name="limit"]')!
    const select = vi.spyOn(limit, 'select')
    revealEditor(screen.getByTestId('form'), 'input[name="limit"]')
    expect(document.activeElement).toBe(limit)
    expect(select).toHaveBeenCalledTimes(1)
    // The band ends 12px above the foot (400 − 48 − 12 = 340): the label's bottom, 460, rises 120px.
    expect(body.scrollTop).toBe(120)
    expect(scroll).not.toHaveBeenCalled()
  })

  it('scrolls the body back up to a field above its view, 12px clear of the top', () => {
    render(<DialogForm />)
    const { body, scroll } = layDialogOut(200)
    screen.getByTestId('name-label').getBoundingClientRect = () => rect(60, 40)
    revealEditor(screen.getByTestId('form'))
    expect(document.activeElement).toBe(document.querySelector('input[name="name"]'))
    // 112 − 60 = 52px up.
    expect(body.scrollTop).toBe(148)
    expect(scroll).not.toHaveBeenCalled()
  })

  it('leaves the body where it is when the field already shows, and lends the form no scroll margin', () => {
    render(<DialogForm />)
    const { body } = layDialogOut(40)
    screen.getByTestId('name-label').getBoundingClientRect = () => rect(150, 40)
    const form = screen.getByTestId('form')
    revealEditor(form)
    expect(body.scrollTop).toBe(40)
    expect(form.style.scrollMarginTop).toBe('')
  })
})

describe('blurActiveInside (D16)', () => {
  function Fields({ onBlur }: { onBlur: () => void }) {
    return (
      <>
        <form data-testid="form">
          <input aria-label="Amount" onBlur={onBlur} />
        </form>
        <button type="button">Elsewhere</button>
      </>
    )
  }

  it('blurs the field holding the caret inside the root, and its blur handler runs at once', () => {
    const onBlur = vi.fn()
    render(<Fields onBlur={onBlur} />)
    const amount = screen.getByLabelText('Amount')
    amount.focus()
    blurActiveInside(screen.getByTestId('form'))
    expect(onBlur).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(document.body)
  })

  it('takes a ref, and leaves a caret outside the root — or a missing root — alone', () => {
    const onBlur = vi.fn()
    render(<Fields onBlur={onBlur} />)
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
    elsewhere.focus()
    blurActiveInside({ current: screen.getByTestId('form') })
    blurActiveInside({ current: null })
    expect(document.activeElement).toBe(elsewhere)
    screen.getByLabelText('Amount').focus()
    blurActiveInside({ current: screen.getByTestId('form') })
    expect(onBlur).toHaveBeenCalledTimes(1)
  })
})

describe('revealRow', () => {
  it('scrolls a row with no scrolling ancestor to the nearest edge of the page', () => {
    document.body.innerHTML = '<ul><li id="row">x</li></ul>'
    const row = document.getElementById('row') as HTMLElement
    row.scrollIntoView = vi.fn()
    revealRow(row)
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('scrolls a capped TableScroll box — never the page — to show the row under its pinned header', () => {
    document.body.innerHTML =
      '<div id="box" class="table-scroll" style="overflow-y: auto"><table><thead><tr><th>Name</th></tr></thead>' +
      '<tbody><tr id="row"><td>x</td></tr></tbody></table></div>'
    const box = document.getElementById('box') as HTMLElement
    const row = document.getElementById('row') as HTMLElement
    box.style.setProperty('--table-head-h', '30px')
    setBox(box, { scrollHeight: 1000, clientHeight: 300, scrollTop: 0 })
    box.getBoundingClientRect = () => rect(100, 300)
    row.getBoundingClientRect = () => rect(450, 30) // 80px past the box's foot at 400
    row.scrollIntoView = vi.fn()
    revealRow(row)
    expect(box.scrollTop).toBe(80)
    expect(row.scrollIntoView).not.toHaveBeenCalled()
  })

  it('scrolls an older cap (.settings-scroll) just clear of its edge', () => {
    document.body.innerHTML =
      '<div id="box" class="settings-scroll" style="overflow-y: auto"><table><tbody><tr id="row"><td>x</td></tr></tbody></table></div>'
    const box = document.getElementById('box') as HTMLElement
    const row = document.getElementById('row') as HTMLElement
    setBox(box, { scrollHeight: 900, clientHeight: 400, scrollTop: 0 })
    box.getBoundingClientRect = () => rect(100, 400)
    row.getBoundingClientRect = () => rect(560, 30) // list y 460..490, past 400 − the 4px margin
    revealRow(row)
    expect(box.scrollTop).toBe(94)
  })

  it('leaves alone a row that has left the tree, and a missing one', () => {
    const row = document.createElement('li')
    row.scrollIntoView = vi.fn()
    revealRow(row)
    revealRow(null)
    expect(row.scrollIntoView).not.toHaveBeenCalled()
  })
})

describe('flashElement', () => {
  it('marks the element for MOTION_MS.flash — the wash and its timer read one token', () => {
    vi.useFakeTimers()
    const el = document.createElement('tr')
    flashElement(el)
    expect(el.hasAttribute('data-flash')).toBe(true)
    vi.advanceTimersByTime(MOTION_MS.flash - 1)
    expect(el.hasAttribute('data-flash')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(el.hasAttribute('data-flash')).toBe(false)
  })

  it('restarts on a second flash rather than ending with the first', () => {
    vi.useFakeTimers()
    const el = document.createElement('li')
    flashElement(el)
    vi.advanceTimersByTime(MOTION_MS.flash - 100)
    flashElement(el)
    vi.advanceTimersByTime(100)
    expect(el.hasAttribute('data-flash')).toBe(true) // the first timer no longer ends it
    vi.advanceTimersByTime(MOTION_MS.flash - 100)
    expect(el.hasAttribute('data-flash')).toBe(false)
  })

  it('ignores a missing element', () => {
    expect(() => flashElement(null)).not.toThrow()
  })
})

describe('refuseField (2026-12-09 dialog polish spec §6.3)', () => {
  function Refused() {
    return (
      <form data-testid="form">
        <input type="hidden" name="id" defaultValue="7" />
        <label>Name <input name="name" defaultValue="Housing" /></label>
        <label>Limit <input name="limit" defaultValue="-40" /></label>
      </form>
    )
  }
  const field = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!

  it('does what revealEditor does — the caret in the field at fault, its text selected — and rings that field once', () => {
    vi.useFakeTimers()
    render(<Refused />)
    const select = vi.spyOn(field('limit'), 'select')
    refuseField(screen.getByTestId('form'), 'input[name="limit"]')
    expect(document.activeElement).toBe(field('limit'))
    expect(select).toHaveBeenCalledTimes(1)
    // The ring and its timer read one token, as the flash's do; nothing else is marked.
    expect(field('limit').hasAttribute('data-refused')).toBe(true)
    expect(document.querySelectorAll('[data-refused]')).toHaveLength(1)
    vi.advanceTimersByTime(MOTION_MS.flash - 1)
    expect(field('limit').hasAttribute('data-refused')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(field('limit').hasAttribute('data-refused')).toBe(false)
  })

  it('rings the first field when it names none, as revealEditor focuses it — never a hidden input', () => {
    render(<Refused />)
    refuseField(screen.getByTestId('form'))
    expect(document.activeElement).toBe(field('name'))
    expect(field('name').hasAttribute('data-refused')).toBe(true)
    expect(field('id').hasAttribute('data-refused')).toBe(false)
  })

  it('restarts on a second refusal of the same field, and keeps clear of the flash timer', () => {
    vi.useFakeTimers()
    render(<Refused />)
    const form = screen.getByTestId('form')
    refuseField(form, 'input[name="limit"]')
    vi.advanceTimersByTime(MOTION_MS.flash - 100)
    refuseField(form, 'input[name="limit"]')
    // A flash of the same element ends on its own timer, never the ring's.
    flashElement(field('limit'))
    vi.advanceTimersByTime(100)
    expect(field('limit').hasAttribute('data-refused')).toBe(true)
    vi.advanceTimersByTime(MOTION_MS.flash - 100)
    expect(field('limit').hasAttribute('data-refused')).toBe(false)
  })

  it('marks nothing without a form or a field to refuse', () => {
    render(<Refused />)
    expect(() => refuseField(null, 'input')).not.toThrow()
    refuseField(screen.getByTestId('form'), 'input[name="missing"]')
    expect(document.querySelector('[data-refused]')).toBeNull()
  })
})

describe('useEscapeCancel', () => {
  function Form({ onCancel, enabled }: { onCancel: () => void; enabled?: boolean }) {
    const ref = useRef<HTMLFormElement>(null)
    useEscapeCancel(ref, onCancel, enabled)
    return (
      <>
        <form ref={ref}>
          <input aria-label="Amount" />
        </form>
        <input aria-label="Elsewhere" />
      </>
    )
  }

  it('cancels on an Escape inside the form, and claims the key', () => {
    const onCancel = vi.fn()
    render(<Form onCancel={onCancel} />)
    // fireEvent answers false when a listener called preventDefault — what the detail panel's own
    // Escape handler yields to.
    expect(fireEvent.keyDown(screen.getByLabelText('Amount'), { key: 'Escape' })).toBe(false)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('leaves an Escape outside the form alone, and every other key', () => {
    const onCancel = vi.fn()
    render(<Form onCancel={onCancel} />)
    fireEvent.keyDown(screen.getByLabelText('Elsewhere'), { key: 'Escape' })
    fireEvent.keyDown(screen.getByLabelText('Amount'), { key: 'Enter' })
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('yields to an inner popover that already claimed the Escape', () => {
    const onCancel = vi.fn()
    render(<Form onCancel={onCancel} />)
    // usePopoverDismiss's capture-phase listener, as a popover open inside the form registers it.
    document.addEventListener('keydown', (event) => event.preventDefault(), { capture: true, once: true })
    fireEvent.keyDown(screen.getByLabelText('Amount'), { key: 'Escape' })
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('stays quiet while disabled, and while an IME composes', () => {
    const onCancel = vi.fn()
    const { rerender } = render(<Form onCancel={onCancel} enabled={false} />)
    fireEvent.keyDown(screen.getByLabelText('Amount'), { key: 'Escape' })
    rerender(<Form onCancel={onCancel} />)
    fireEvent.keyDown(screen.getByLabelText('Amount'), { key: 'Escape', isComposing: true })
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('calls the latest onCancel, not the one it first saw', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(<Form onCancel={first} />)
    rerender(<Form onCancel={second} />)
    fireEvent.keyDown(screen.getByLabelText('Amount'), { key: 'Escape' })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })
})
