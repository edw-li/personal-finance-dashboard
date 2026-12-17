import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import RowActions from './RowActions'
import BusyButton from './feedback/BusyButton'

// Quiet rows (2026-12-16 secondary tabs UX spec §3.2). jsdom has no Popover API and no layout: what the
// browser draws is pinned in rowActionsCss.test.ts and checked live; this file holds the structure, the
// names, the locked rule, close-on-click, the arrow keys and the fallback placement's wiring (its maths is
// rowMenuPlacement.test.ts's).

afterEach(cleanup)

function Row({
  locked = false,
  busy = false,
  onRetire = () => {},
  onDelete = () => {},
  withItem = true,
  withDanger = true,
}: {
  locked?: boolean
  busy?: boolean
  onRetire?: () => void
  onDelete?: () => void
  withItem?: boolean
  withDanger?: boolean
}) {
  return (
    <table>
      <tbody>
        <tr data-testid="row">
          <td className="row-actions">
            <RowActions
              name="Groceries"
              locked={locked}
              busy={busy}
              primary={
                <BusyButton type="button" className="button" data-edit aria-label="Edit Groceries" aria-haspopup="dialog">
                  Edit
                </BusyButton>
              }
              danger={withDanger ? (
                <BusyButton type="button" className="button" data-delete aria-label="Delete Groceries" onClick={onDelete}>
                  Delete
                </BusyButton>
              ) : null}
            >
              {withItem && (
                <BusyButton type="button" className="button" aria-label="Retire Groceries" onClick={onRetire}>
                  Retire
                </BusyButton>
              )}
            </RowActions>
          </td>
        </tr>
      </tbody>
    </table>
  )
}

const classesOf = (el: Element | null | undefined) => [...(el?.classList ?? [])]
const kebab = () => screen.getByRole('button', { name: 'More actions for Groceries' })
const menu = () => screen.getByRole('group', { name: 'More actions for Groceries' })
type Popover = HTMLElement & { showPopover?: () => void; hidePopover?: () => void }
/** jsdom has no Popover API: give the menu one, as a browser would. `show` dispatches the synchronous
 *  beforetoggle before it "shows", as the real one does. */
function withPopover() {
  const element = menu() as Popover
  const show = vi.fn(() => {
    element.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState: 'open' }))
  })
  const hide = vi.fn()
  element.showPopover = show
  element.hidePopover = hide
  return { show, hide }
}
// By class, not role: a menu hidden while it waits for its place (beforetoggle) is out of the role tree.
const toggle = (newState: 'open' | 'closed') =>
  document.querySelector('.row-action-menu')!.dispatchEvent(Object.assign(new Event('toggle'), { newState }))

describe('RowActions — structure (spec §3.2)', () => {
  it('arranges the primary, the kebab and a named popover group holding the other actions, danger last', () => {
    render(<Row />)
    const group = document.querySelector('.row-actions-group')!
    expect(group).not.toBeNull()
    const [primary, more, popover] = [...group.children] as HTMLElement[]
    expect(primary).toBe(screen.getByRole('button', { name: 'Edit Groceries' }))
    expect(classesOf(primary)).toEqual(expect.arrayContaining(['button', 'row-action-primary']))
    expect(primary.hasAttribute('data-edit')).toBe(true)
    expect(primary.getAttribute('aria-haspopup')).toBe('dialog')
    expect(more).toBe(kebab())
    expect(classesOf(more)).toEqual(expect.arrayContaining(['button', 'row-action-more']))
    expect(more.hasAttribute('data-row-more')).toBe(true)
    expect(popover).toBe(menu())
    expect(classesOf(popover)).toEqual(expect.arrayContaining(['row-action-menu']))
    expect(popover.getAttribute('popover')).toBe('auto')
    expect(more.getAttribute('popovertarget')).toBe(popover.id)
    expect(popover.id).not.toBe('')
    const items = [...popover.children] as HTMLElement[]
    expect(items.map((item) => item.getAttribute('aria-label') ?? item.getAttribute('role'))).toEqual([
      'Retire Groceries',
      'separator',
      'Delete Groceries',
    ])
    expect(classesOf(items[0])).toEqual(expect.arrayContaining(['button', 'row-action-item']))
    expect(classesOf(items[0])).not.toContain('row-action-danger')
    expect(classesOf(items[2])).toEqual(expect.arrayContaining(['button', 'row-action-item', 'row-action-danger']))
    expect(items[2].hasAttribute('data-delete')).toBe(true)
  })

  it('draws the kebab as an icon only: its name is the label, the glyph is hidden', () => {
    render(<Row />)
    const svg = kebab().querySelector('svg')
    expect(svg).not.toBeNull()
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
    expect(kebab().textContent).toBe('')
  })

  it('draws no separator when the menu holds the danger alone, or no danger', () => {
    const { unmount } = render(<Row withItem={false} />)
    expect(within(menu()).queryByRole('separator')).toBeNull()
    expect(classesOf(within(menu()).getByRole('button', { name: 'Delete Groceries' }))).toEqual(expect.arrayContaining(['row-action-danger']))
    unmount()
    render(<Row withDanger={false} />)
    expect(within(menu()).queryByRole('separator')).toBeNull()
    expect(within(menu()).getAllByRole('button')).toHaveLength(1)
  })

  // A row whose every action is in its menu (2026-12-17 account connections spec §11.2, §11.4: a login
  // that reads fine, a coverage row): the group is the kebab alone.
  it('draws the kebab alone when there is no primary', () => {
    render(
      <RowActions name="Groceries">
        <BusyButton type="button" className="button" aria-label="Retire Groceries">Retire</BusyButton>
      </RowActions>,
    )
    const group = document.querySelector('.row-actions-group')!
    expect([...group.children].map((child) => classesOf(child)[1] ?? classesOf(child)[0])).toEqual([
      'row-action-more',
      'row-action-menu',
    ])
    expect(document.querySelector('.row-action-primary')).toBeNull()
  })

  it('draws no kebab and no menu when the row has nothing but its primary', () => {
    render(<Row withItem={false} withDanger={false} />)
    expect(screen.queryByRole('button', { name: 'More actions for Groceries' })).toBeNull()
    expect(screen.queryByRole('group')).toBeNull()
    expect(classesOf(screen.getByRole('button', { name: 'Edit Groceries' }))).toEqual(expect.arrayContaining(['row-action-primary']))
  })
})

describe('RowActions — locked and busy (spec §3.2)', () => {
  it('a locked row’s kebab is quiet and cannot open its menu: the press is swallowed', () => {
    render(<Row locked />)
    expect(kebab().getAttribute('aria-disabled')).toBe('true')
    // Quiet, never natively disabled: the caret a delete hands to a kebab must be able to land on it.
    expect((kebab() as HTMLButtonElement).disabled).toBe(false)
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    kebab().dispatchEvent(click)
    // The cancelled click is what stops the native popovertarget from toggling the menu.
    expect(click.defaultPrevented).toBe(true)
  })

  it('hides an open menu when its row locks', () => {
    const hide = vi.fn()
    const { rerender } = render(<Row />)
    ;(menu() as HTMLElement & { hidePopover: () => void }).hidePopover = hide
    rerender(<Row locked />)
    expect(hide).toHaveBeenCalled()
  })

  it('hides an open menu when its row goes busy, even unlocked', () => {
    const hide = vi.fn()
    const { rerender } = render(<Row />)
    ;(menu() as HTMLElement & { hidePopover: () => void }).hidePopover = hide
    rerender(<Row busy />)
    expect(hide).toHaveBeenCalled()
  })

  it('shows the busy state on the kebab while a menu action is in flight', () => {
    render(<Row busy />)
    expect(kebab().getAttribute('aria-busy')).toBe('true')
    expect(kebab().getAttribute('aria-disabled')).toBe('true')
    expect(kebab().querySelector('.busy-spinner')).not.toBeNull()
  })

  it('an unlocked, idle kebab is a plain button', () => {
    render(<Row />)
    expect(kebab().hasAttribute('aria-disabled')).toBe(false)
    expect(kebab().hasAttribute('aria-busy')).toBe(false)
  })
})

describe('RowActions — the menu (spec §3.2)', () => {
  it('a click on an item runs its action, closes the menu and leaves the caret on the kebab first', () => {
    const hide = vi.fn()
    let focusedDuringAction: Element | null = null
    render(<Row onRetire={() => { focusedDuringAction = document.activeElement }} />)
    ;(menu() as HTMLElement & { hidePopover: () => void }).hidePopover = hide
    fireEvent.click(screen.getByRole('button', { name: 'Retire Groceries' }))
    // The action sees the caret on the kebab already: a delete's hand-back reads it (useDeleteWithUndo).
    expect(focusedDuringAction).toBe(kebab())
    expect(hide).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(kebab())
  })

  it('a click anywhere in the menu closes it', () => {
    const hide = vi.fn()
    render(<Row />)
    ;(menu() as HTMLElement & { hidePopover: () => void }).hidePopover = hide
    fireEvent.click(within(menu()).getByRole('separator'))
    expect(hide).toHaveBeenCalledTimes(1)
  })

  it('runs without the Popover API: no hidePopover is no error', () => {
    const onDelete = vi.fn()
    render(<Row onDelete={onDelete} />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Groceries' }))
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  it('moves between items with ArrowDown, ArrowUp, Home and End, wrapping at the ends', () => {
    render(<Row />)
    withPopover()
    const retire = screen.getByRole('button', { name: 'Retire Groceries' })
    const remove = screen.getByRole('button', { name: 'Delete Groceries' })
    retire.focus()
    fireEvent.keyDown(retire, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(remove)
    fireEvent.keyDown(remove, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(retire)
    fireEvent.keyDown(retire, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(remove)
    fireEvent.keyDown(remove, { key: 'Home' })
    expect(document.activeElement).toBe(retire)
    fireEvent.keyDown(retire, { key: 'End' })
    expect(document.activeElement).toBe(remove)
  })

  it('ArrowDown on the kebab opens the menu and puts the caret on its first item; ArrowUp on its last', () => {
    render(<Row />)
    const { show } = withPopover()
    kebab().focus()
    fireEvent.keyDown(kebab(), { key: 'ArrowDown' })
    expect(show).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retire Groceries' }))
    kebab().focus()
    fireEvent.keyDown(kebab(), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete Groceries' }))
  })

  it('a locked kebab opens nothing from the keyboard either', () => {
    render(<Row locked />)
    const { show } = withPopover()
    kebab().focus()
    fireEvent.keyDown(kebab(), { key: 'ArrowDown' })
    expect(show).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(kebab())
  })

  it('without the Popover API the arrow keys and Home / End are the page’s: inline items behave as rows did', () => {
    render(<Row />)
    const retire = screen.getByRole('button', { name: 'Retire Groceries' })
    retire.focus()
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) {
      const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      retire.dispatchEvent(press)
      expect(press.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(retire)
    }
    kebab().focus()
    const press = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    kebab().dispatchEvent(press)
    expect(press.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(kebab())
  })
})

describe('RowActions — the danger slot and fragments (spec §3.2)', () => {
  it('danger={null} draws no separator and no danger item', () => {
    render(<Row withDanger={false} />)
    expect(within(menu()).queryByRole('separator')).toBeNull()
    expect(menu().querySelector('.row-action-danger')).toBeNull()
    expect(within(menu()).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Retire Groceries'])
  })

  it('unwraps a Fragment of items instead of putting a className on it, and says so in development', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      render(
        <RowActions name="Groceries" primary={<button type="button" className="button">Edit</button>}>
          <>
            <button type="button" className="button">Retire</button>
            <button type="button" className="button">Archive</button>
          </>
        </RowActions>,
      )
      const items = [...menu().querySelectorAll('button')]
      expect(items.map((item) => item.className)).toEqual(['button row-action-item', 'button row-action-item'])
      expect(error.mock.calls.some(([message]) => String(message).includes('not inside a Fragment'))).toBe(true)
    } finally {
      error.mockRestore()
    }
  })
})

describe('RowActions — the fixed-position fallback without anchor positioning (spec §3.2)', () => {
  // jsdom has no `CSS` global, so this is the path where anchor positioning is missing.
  it('hides the menu at beforetoggle, places it and shows it at toggle, then follows scroll and resize until it closes', () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    try {
      render(<Row />)
      const element = menu()
      element.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState: 'open' }))
      // Not painted until it stands under the kebab: toggle is a queued task.
      expect(element.style.visibility).toBe('hidden')
      expect(element.style.top).toBe('')
      toggle('open')
      expect(element.style.visibility).toBe('')
      expect(element.style.top).not.toBe('')
      expect(element.style.left).not.toBe('')
      expect(element.style.inset).toBe('auto')
      expect(add.mock.calls.some(([type, , capture]) => type === 'scroll' && capture === true)).toBe(true)
      expect(add.mock.calls.some(([type]) => type === 'resize')).toBe(true)
      const place = add.mock.calls.find(([type]) => type === 'resize')?.[1]

      remove.mockClear()
      toggle('closed')
      expect(remove.mock.calls).toEqual(expect.arrayContaining([['scroll', place, true], ['resize', place]]))

      // A close that never painted (beforetoggle with no toggle open after it) leaves nothing hidden.
      element.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState: 'open' }))
      toggle('closed')
      expect(element.style.visibility).toBe('')

      add.mockClear()
      toggle('open')
      const again = add.mock.calls.find(([type]) => type === 'resize')?.[1]
      expect(again).toBeDefined()
      remove.mockClear()
      cleanup()
      expect(remove.mock.calls).toEqual(expect.arrayContaining([['scroll', again, true], ['resize', again]]))
    } finally {
      add.mockRestore()
      remove.mockRestore()
    }
  })

  it('a keyboard open places the menu at once, so the caret can land in it before toggle fires', () => {
    render(<Row />)
    withPopover()
    kebab().focus()
    fireEvent.keyDown(kebab(), { key: 'ArrowDown' })
    expect(menu().style.visibility).toBe('')
    expect(menu().style.top).not.toBe('')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retire Groceries' }))
  })
})
