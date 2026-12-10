import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode, createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dialog from './Dialog'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { useInDialog } from '../details/inDialog'
import { ConfirmProvider } from '../feedback/confirm'
import { installRealisticFocus } from '../../testing/realisticFocus'

// Browser focus rules (review decision I7): a parked or detached field cannot take the caret here either.
let restoreFocus: () => void = () => {}
beforeEach(() => { restoreFocus = installRealisticFocus() })
afterEach(() => {
  cleanup()
  restoreFocus()
})

const dialogOf = (name: string) => screen.getByRole('dialog', { name })
const backdrop = () => document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement
const inHolder = (element: Element) => element.closest('.dialog-holder') !== null

/** A page with one form dialog: its open state, its slot, and a page-level context the form reads. */
const PageTone = createContext('none')
function Tone() {
  return <span>tone {useContext(PageTone)}</span>
}
function Where() {
  return <span>{useInDialog() ? 'in a dialog' : 'on the page'}</span>
}

function CardPage({ keepMounted = false, initialFocus, children }: { keepMounted?: boolean; initialFocus?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [saves, setSaves] = useState(0)
  return (
    <PageTone.Provider value="page">
      <button type="button" onClick={() => setOpen(true)}>Add card</button>
      <span>saved {saves}</span>
      <Dialog id="cards:card-form" open={open} title="New card" subtitle="A card of your own" size="l" keepMounted={keepMounted}
        closeOnBackdrop={false} initialFocus={initialFocus} onClose={() => setOpen(false)}>
        <form onSubmit={(event) => { event.preventDefault(); setSaves((count) => count + 1); setOpen(false) }}>
          <label htmlFor="card-name">Name</label>
          <input id="card-name" />
          <label htmlFor="card-limit">Limit</label>
          <input id="card-limit" />
          <Tone />
          <Where />
          {children}
          <button type="submit">Save card</button>
        </form>
      </Dialog>
    </PageTone.Provider>
  )
}

describe('<Dialog> — page-owned content in the dialog layer (spec §3.2)', () => {
  it('opens a provider dialog from its props, with its children in the body — still in the page tree', () => {
    render(<DetailPanelProvider><CardPage /></DetailPanelProvider>)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
    const dialog = dialogOf('New card')
    expect(dialog.classList.contains('dialog-l')).toBe(true)
    expect(dialog.querySelector('.dialog-subtitle')?.textContent).toBe('A card of your own')
    const body = dialog.querySelector('.dialog-body') as HTMLElement
    expect(within(body).getByLabelText('Name')).toBeTruthy()
    // The page's subtree hangs off the host that dialog.css gives the page's line-height back to (D21).
    expect(within(body).getByLabelText('Name').closest('form')?.parentElement?.className).toBe('dialog-host')
    // React context follows the React tree (review decision C6): the page's context reaches the form…
    expect(within(body).getByText('tone page')).toBeTruthy()
    // …and the form knows it sits in a dialog.
    expect(within(body).getByText('in a dialog')).toBeTruthy()
    // The × of a <Dialog> is plain "Close" (M1); its tooltip adds the key that does the same (D41).
    expect(within(dialog).getByRole('button', { name: 'Close' }).getAttribute('title')).toBe('Close · Esc')
  })

  it('names its × from closeLabel', () => {
    render(<DetailPanelProvider><Dialog id="day" open title="August 14" closeLabel="Close the day"><p>Day</p></Dialog></DetailPanelProvider>)
    expect(within(dialogOf('August 14')).getByRole('button', { name: 'Close the day' })).toBeTruthy()
  })

  it('renders nothing while closed without keepMounted, and mounts its children only once their host is in the body (4c)', () => {
    function SelfFocus() {
      const ref = useRef<HTMLInputElement>(null)
      // CompReviewForm's #comp-review-label: focus taken on mount.
      useLayoutEffect(() => ref.current?.focus(), [])
      return <input ref={ref} aria-label="Review label" />
    }
    render(<DetailPanelProvider><CardPage><SelfFocus /></CardPage></DetailPanelProvider>)
    expect(document.getElementById('card-name')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
    // Mounted after the host reached the dialog body, so its own focus() landed (a parked or
    // detached host would have refused it).
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Review label' }))
  })

  // Review M-3: batch 2's forms were in the document from their first render; a keepMounted form's
  // mount-time work (an id lookup, a measure) must find it there too.
  describe('keepMounted: in the document from its first layout effect (M-3)', () => {
    const seen: boolean[] = []
    function Probe() {
      const ref = useRef<HTMLInputElement>(null)
      useLayoutEffect(() => {
        seen.push(ref.current !== null && ref.current.isConnected && document.getElementById('probe') === ref.current)
      }, [])
      return <input id="probe" ref={ref} aria-label="Probe" />
    }
    const form = (open: boolean) => <Dialog id="form" open={open} keepMounted title="New card"><Probe /></Dialog>
    beforeEach(() => { seen.length = 0 })

    it('mounting with the shell, as the first render does — closed or open', () => {
      const view = render(<DetailPanelProvider>{form(false)}</DetailPanelProvider>)
      view.unmount()
      render(<DetailPanelProvider>{form(true)}</DetailPanelProvider>)
      expect(seen).toEqual([true, true])
    })

    it('mounting under a shell already there', () => {
      const view = render(<DetailPanelProvider>{null}</DetailPanelProvider>)
      view.rerender(<DetailPanelProvider>{form(false)}</DetailPanelProvider>)
      expect(seen).toEqual([true])
    })

    it("through StrictMode's rehearsal unmount and remount too", () => {
      render(<StrictMode><DetailPanelProvider>{form(false)}</DetailPanelProvider></StrictMode>)
      expect(seen).toEqual([true, true])
      expect(inHolder(document.getElementById('probe') as HTMLElement)).toBe(true)
    })
  })

  it('keepMounted parks the children in the hidden holder while closed: ids resolve, and the same node comes back', () => {
    render(<DetailPanelProvider><CardPage keepMounted /></DetailPanelProvider>)
    const name = document.getElementById('card-name') as HTMLInputElement
    expect(name).toBeTruthy()
    expect(name.closest('[hidden]')).not.toBeNull()
    expect(inHolder(name)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
    expect(document.getElementById('card-name')).toBe(name)
    expect(name.closest('.dialog-body')).not.toBeNull()
    fireEvent.change(name, { target: { value: 'Travel card' } })
    fireEvent.click(within(dialogOf('New card')).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(inHolder(name)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
    expect(document.getElementById('card-name')).toBe(name)
    expect(name.value).toBe('Travel card')
  })

  it('runs onClose for ×, Escape and the backdrop — and stays open until its page says so (I5)', () => {
    function Declining() {
      const [asked, setAsked] = useState(0)
      return <Dialog id="form" open title="New card" onClose={() => setAsked((count) => count + 1)}><p>asked {asked}</p></Dialog>
    }
    render(<DetailPanelProvider><Declining /></DetailPanelProvider>)
    const dialog = dialogOf('New card')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.pointerDown(backdrop())
    fireEvent.click(backdrop())
    expect(screen.getByText('asked 3')).toBeTruthy()
    // Declined: the very same dialog, never closed and reopened.
    expect(dialogOf('New card')).toBe(dialog)
  })

  // 2026-12-09 dialog polish spec D34–D35: what a close would lose is the page's word, kept current on the
  // entry while open. The reader's closes ask first while it is true; Discard asks the page, as × would.
  it('tells its entry what a close would lose (unsaved): the reader’s closes ask first, and Discard asks the page (D35)', async () => {
    let asked = 0
    function Draft() {
      const [open, setOpen] = useState(true)
      const [name, setName] = useState('')
      return <Dialog id="form" open={open} title="Edit card" unsaved={name !== ''} onClose={() => { asked += 1; setOpen(false) }}>
        <input aria-label="Card name" value={name} onChange={(event) => setName(event.target.value)} />
      </Dialog>
    }
    const question = () => screen.queryByRole('alertdialog', { name: 'Discard your changes?' })
    const view = render(<ConfirmProvider><DetailPanelProvider><Draft /></DetailPanelProvider></ConfirmProvider>)
    const field = screen.getByRole('textbox', { name: 'Card name' })
    fireEvent.change(field, { target: { value: 'Travel card' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(question()).toBeTruthy()
    expect(asked).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await act(async () => {})
    expect(asked).toBe(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    // Typed back to nothing, it loses nothing: Escape closes it at once.
    view.unmount()
    render(<ConfirmProvider><DetailPanelProvider><Draft /></DetailPanelProvider></ConfirmProvider>)
    const again = screen.getByRole('textbox', { name: 'Card name' })
    fireEvent.change(again, { target: { value: 'Travel card' } })
    fireEvent.change(again, { target: { value: '' } })
    fireEvent.keyDown(again, { key: 'Escape' })
    expect(question()).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(asked).toBe(2)
  })

  it('does not run onClose when its page closes it — a save — and the caret goes back to the trigger', () => {
    let asked = 0
    function Saving() {
      const [open, setOpen] = useState(false)
      return <>
        <button type="button" onClick={() => setOpen(true)}>Add card</button>
        <Dialog id="form" open={open} title="New card" onClose={() => { asked += 1 }}>
          <button type="button" onClick={() => setOpen(false)}>Save card</button>
        </Dialog>
      </>
    }
    render(<DetailPanelProvider><Saving /></DetailPanelProvider>)
    const trigger = screen.getByRole('button', { name: 'Add card' })
    trigger.focus()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: 'Save card' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(asked).toBe(0)
    expect(document.activeElement).toBe(trigger)
  })

  it('passes prop changes while open to the header (title, busy)', () => {
    function Busy() {
      const [busy, setBusy] = useState(false)
      return <Dialog id="form" open title={busy ? 'Saving card' : 'New card'} busy={busy}>
        <button type="button" onClick={() => setBusy(true)}>Save card</button>
      </Dialog>
    }
    render(<DetailPanelProvider><Busy /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Save card' }))
    const dialog = dialogOf('Saving card')
    expect(within(dialog).getByRole('button', { name: 'Close' }).getAttribute('aria-disabled')).toBe('true')
    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false)
    expect(dialogOf('Saving card')).toBe(dialog)
  })

  it('returns the caret to returnTo, as a ref or an element, once its page closes it', () => {
    function Landmarks({ asRef }: { asRef: boolean }) {
      const [open, setOpen] = useState(false)
      const slotRef = useRef<HTMLButtonElement>(null)
      const [landmark, setLandmark] = useState<HTMLButtonElement | null>(null)
      return <>
        <button type="button" ref={slotRef}>New card slot</button>
        <button type="button" ref={setLandmark}>Cards heading</button>
        <button type="button" onClick={() => setOpen(true)}>Open</button>
        <Dialog id="form" open={open} title="New card" returnTo={asRef ? slotRef : landmark} onClose={() => setOpen(false)}><p>Body</p></Dialog>
      </>
    }
    const view = render(<DetailPanelProvider><Landmarks asRef /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New card slot' }))
    view.unmount()
    render(<DetailPanelProvider><Landmarks asRef={false} /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cards heading' }))
  })

  it('reads a ref returnTo as it closes: a target rendered after it still counts when it opened at mount (I-2)', () => {
    function Late() {
      const [open, setOpen] = useState(true)
      const slotRef = useRef<HTMLButtonElement>(null)
      // The Dialog first, its slot after it: the slot's ref is still empty when the dialog opens.
      return <>
        <Dialog id="form" open={open} title="New card" returnTo={slotRef} onClose={() => setOpen(false)}><input aria-label="Name" /></Dialog>
        <button type="button" ref={slotRef}>New card slot</button>
      </>
    }
    render(<DetailPanelProvider><Late /></DetailPanelProvider>)
    expect(dialogOf('New card')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New card slot' }))
  })

  describe('initialFocus (C2)', () => {
    it('puts the caret on a selector inside its content once open, after the dialog took it', () => {
      render(<DetailPanelProvider><CardPage keepMounted initialFocus="#card-limit" /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
      expect(document.activeElement).toBe(document.getElementById('card-limit'))
    })

    it('takes a ref, and leaves the dialog itself focused without one', () => {
      function WithRef({ useInitial }: { useInitial: boolean }) {
        const ref = useRef<HTMLInputElement>(null)
        return <Dialog id="form" open title="Rename" initialFocus={useInitial ? ref : undefined}>
          <input aria-label="First" /><input ref={ref} aria-label="Second" />
        </Dialog>
      }
      const view = render(<DetailPanelProvider><WithRef useInitial /></DetailPanelProvider>)
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Second' }))
      view.unmount()
      render(<DetailPanelProvider><WithRef useInitial={false} /></DetailPanelProvider>)
      expect(document.activeElement).toBe(dialogOf('Rename'))
    })

    it('selects the text of the field it lands on, as revealEditor does inline: a ref to a textarea too (round 2, B)', () => {
      function Notes() {
        const ref = useRef<HTMLTextAreaElement>(null)
        return <Dialog id="notes" open title="Notes" initialFocus={ref}>
          <textarea ref={ref} aria-label="Notes" defaultValue="Paid in March" />
        </Dialog>
      }
      render(<DetailPanelProvider><Notes /></DetailPanelProvider>)
      const notes = screen.getByRole('textbox', { name: 'Notes' }) as HTMLTextAreaElement
      expect(document.activeElement).toBe(notes)
      expect([notes.selectionStart, notes.selectionEnd]).toEqual([0, 'Paid in March'.length])
    })

    it('leaves a field a child focused on mount alone', () => {
      function SelfFocus() {
        const ref = useRef<HTMLInputElement>(null)
        useLayoutEffect(() => ref.current?.focus(), [])
        return <input ref={ref} aria-label="Review label" />
      }
      render(<DetailPanelProvider><CardPage initialFocus="#card-name"><SelfFocus /></CardPage></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Review label' }))
    })

    it('applies on each open, never when the dialog comes back from under another', () => {
      render(<DetailPanelProvider><CardPage keepMounted initialFocus="#card-name" /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
      expect(document.activeElement).toBe(document.getElementById('card-name'))
      ;(document.getElementById('card-limit') as HTMLElement).focus()
      fireEvent.click(within(dialogOf('New card')).getByRole('button', { name: 'Close' }))
      fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
      expect(document.activeElement).toBe(document.getElementById('card-name'))
    })
  })

  describe('stacked', () => {
    let openSecond: (open: boolean) => void = () => {}
    function Stacked() {
      const [second, setSecond] = useState(false)
      const [declined, setDeclined] = useState(0)
      // setSecond never changes: one hand-off is enough.
      useLayoutEffect(() => {
        openSecond = setSecond
      }, [])
      return <>
        <Dialog id="first" open title="First" onClose={() => setDeclined((count) => count + 1)}>
          <input aria-label="Draft" />
          <button type="button" onClick={() => setSecond(true)}>Open second</button>
          <span>declined {declined}</span>
        </Dialog>
        <Dialog id="second" open={second} title="Second" onClose={() => setSecond(false)}><p>Second body</p></Dialog>
      </>
    }

    it('parks the covered dialog in the document with its state, and Back asks the top one to go', () => {
      render(<DetailPanelProvider><Stacked /></DetailPanelProvider>)
      const draft = screen.getByRole('textbox', { name: 'Draft' }) as HTMLInputElement
      fireEvent.change(draft, { target: { value: 'Rent' } })
      const opener = screen.getByRole('button', { name: 'Open second' })
      opener.focus()
      fireEvent.click(opener)
      expect(dialogOf('Second')).toBeTruthy()
      // Covered, not gone (I4): the same node, in the document, hidden, typed value kept.
      expect(draft.isConnected).toBe(true)
      expect(draft.closest('[hidden]')).not.toBeNull()
      fireEvent.click(within(dialogOf('Second')).getByRole('button', { name: 'Back to First' }))
      expect(dialogOf('First')).toBeTruthy()
      expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(draft)
      expect(draft.value).toBe('Rent')
      // Back asked the top one only: the first never heard an onClose.
      expect(screen.getByText('declined 0')).toBeTruthy()
      // The caret went back to what opened the second one (I1).
      expect(document.activeElement).toBe(opener)
    })

    it('has the covered content back in the body in the same commit the top one closes in (I4)', () => {
      render(<DetailPanelProvider><Stacked /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Open second' }))
      const draft = document.querySelector('input[aria-label="Draft"]') as HTMLInputElement
      act(() => {
        flushSync(() => openSecond(false))
        expect(draft.closest('.dialog-body')).not.toBeNull()
        draft.focus()
      })
      expect(document.activeElement).toBe(draft)
    })
  })

  it('closes its entry when it unmounts while open, and its content leaves the document', () => {
    function Host() {
      const [shown, setShown] = useState(true)
      return <>
        <button type="button" onClick={() => setShown(false)}>Leave page</button>
        {shown && <Dialog id="form" open keepMounted title="New card"><p id="gone">Body</p></Dialog>}
      </>
    }
    render(<DetailPanelProvider><Host /></DetailPanelProvider>)
    expect(dialogOf('New card')).toBeTruthy()
    // The page is inert under the dialog; the test reaches the button anyway, as a route change would.
    fireEvent.click(screen.getByRole('button', { name: 'Leave page' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.getElementById('gone')).toBeNull()
  })

  it('fades with its content when its page unmounts it while open — copied before its host leaves the document', () => {
    function Host() {
      const [shown, setShown] = useState(true)
      return <>
        <button type="button" onClick={() => setShown(false)}>Leave page</button>
        {shown && <Dialog id="form" open keepMounted title="New card"><p>Card body</p></Dialog>}
      </>
    }
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
    try {
      render(<DetailPanelProvider><Host /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Leave page' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect((document.querySelector('.dialog.is-leaving') as HTMLElement).textContent).toContain('Card body')
    } finally {
      delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    }
  })

  it('fades out with its content still in the copy, though its children unmount once it is gone', () => {
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
    try {
      render(<DetailPanelProvider><CardPage /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Travel card' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save card' }))
      expect(screen.getByText('saved 1')).toBeTruthy()
      expect(screen.queryByRole('dialog')).toBeNull()
      const ghost = document.querySelector('.dialog.is-leaving') as HTMLElement
      expect(ghost.textContent).toContain('Save card')
      expect((ghost.querySelector('input') as HTMLInputElement).value).toBe('Travel card')
      // Mount-on-open: the live form is gone.
      expect(document.getElementById('card-name')).toBeNull()
    } finally {
      delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    }
  })

  it('fades content its page took away in the very commit that closed it — copied before that commit touched the DOM (I-1)', () => {
    function Day() {
      const [open, setOpen] = useState(true)
      // The page gates its own content on `open`: gone in the closing commit's mutation phase, ahead of
      // the entry's close.
      return <Dialog id="day" open={open} title="August 14" onClose={() => setOpen(false)}>
        {open && <p>Rent due</p>}
        <button type="button" onClick={() => setOpen(false)}>Done</button>
      </Dialog>
    }
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
    try {
      render(<DetailPanelProvider><Day /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      const ghost = document.querySelector('.dialog.is-leaving') as HTMLElement
      expect(ghost.textContent).toContain('Rent due')
      expect(ghost.textContent).toContain('Done')
    } finally {
      delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    }
  })

  describe("under StrictMode's double mount (main.tsx renders the app in it)", () => {
    it('keepMounted: one dialog, the same parked node in the body, initialFocus landed, and parked again on close', () => {
      render(<StrictMode><DetailPanelProvider><CardPage keepMounted initialFocus="#card-limit" /></DetailPanelProvider></StrictMode>)
      const name = document.getElementById('card-name') as HTMLInputElement
      expect(inHolder(name)).toBe(true)
      // A browser's click focuses the trigger; jsdom's does not.
      const trigger = screen.getByRole('button', { name: 'Add card' })
      trigger.focus()
      fireEvent.click(trigger)
      expect(screen.getAllByRole('dialog')).toHaveLength(1)
      expect(document.getElementById('card-name')).toBe(name)
      expect(name.closest('.dialog-body')).not.toBeNull()
      expect(document.activeElement).toBe(document.getElementById('card-limit'))
      fireEvent.click(within(dialogOf('New card')).getByRole('button', { name: 'Close' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(inHolder(name)).toBe(true)
      expect(document.activeElement).toBe(trigger)
    })

    it("mount-on-open: one dialog, its children mounted in the body, a child's own focus landed", () => {
      function SelfFocus() {
        const ref = useRef<HTMLInputElement>(null)
        useLayoutEffect(() => ref.current?.focus(), [])
        return <input ref={ref} aria-label="Review label" />
      }
      render(<StrictMode><DetailPanelProvider><CardPage><SelfFocus /></CardPage></DetailPanelProvider></StrictMode>)
      fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
      expect(screen.getAllByRole('dialog')).toHaveLength(1)
      expect(document.querySelectorAll('#card-name')).toHaveLength(1)
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Review label' }))
      fireEvent.click(within(dialogOf('New card')).getByRole('button', { name: 'Close' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.getElementById('card-name')).toBeNull()
    })
  })

  describe('outside a provider (tests, embeds)', () => {
    it('renders its children inline while open, and nothing while closed', () => {
      const view = render(<Dialog id="x" open title="New card"><p>Inline body</p></Dialog>)
      expect(screen.getByText('Inline body')).toBeTruthy()
      expect(screen.queryByRole('dialog')).toBeNull()
      view.rerender(<Dialog id="x" open={false} title="New card"><p>Inline body</p></Dialog>)
      expect(screen.queryByText('Inline body')).toBeNull()
    })

    it('keeps keepMounted children in a hidden wrapper while closed, the same node throughout', () => {
      const view = render(<Dialog id="x" open={false} keepMounted title="New card"><input id="kept" /></Dialog>)
      const kept = document.getElementById('kept') as HTMLElement
      expect(kept.closest('[hidden]')).not.toBeNull()
      view.rerender(<Dialog id="x" open keepMounted title="New card"><input id="kept" /></Dialog>)
      expect(document.getElementById('kept')).toBe(kept)
      expect(kept.closest('[hidden]')).toBeNull()
    })
  })
})
