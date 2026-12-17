import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import RowActions from './RowActions'
import { placeRowMenu } from './rowMenuPlacement'
import BusyButton from './feedback/BusyButton'

// Quiet rows (2026-12-16 secondary tabs UX spec §3.2). jsdom has no Popover API and no layout: what the
// browser draws is pinned in rowActionsCss.test.ts and checked live; this file holds the structure, the
// names, the locked rule, close-on-click, the arrow keys and the fallback placement.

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
              ) : undefined}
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
    const show = vi.fn()
    ;(menu() as HTMLElement & { showPopover: () => void }).showPopover = show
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
    const show = vi.fn()
    ;(menu() as HTMLElement & { showPopover: () => void }).showPopover = show
    kebab().focus()
    fireEvent.keyDown(kebab(), { key: 'ArrowDown' })
    expect(show).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(kebab())
  })
})

describe('placeRowMenu — the fixed-position fallback without anchor positioning (spec §3.2)', () => {
  const viewport = { width: 1000, height: 800 }
  const anchor = { top: 100, bottom: 128, left: 900, right: 928 }

  it('opens under the kebab, its right edge on the kebab’s', () => {
    expect(placeRowMenu(anchor, { width: 150, height: 90 }, viewport)).toEqual({ top: 132, left: 778 })
  })

  it('flips above the kebab when there is no room below and room above', () => {
    const low = { top: 740, bottom: 768, left: 900, right: 928 }
    expect(placeRowMenu(low, { width: 150, height: 90 }, viewport)).toEqual({ top: 646, left: 778 })
  })

  it('stays below when neither side has room, and keeps inside the viewport’s left edge', () => {
    const left = { top: 100, bottom: 128, left: 4, right: 32 }
    expect(placeRowMenu(left, { width: 150, height: 90 }, viewport)).toEqual({ top: 132, left: 8 })
    const tall = placeRowMenu({ top: 300, bottom: 328, left: 900, right: 928 }, { width: 150, height: 600 }, viewport)
    expect(tall.top).toBe(332)
  })

  it('keeps inside the viewport’s right edge', () => {
    const wide = placeRowMenu({ top: 100, bottom: 128, left: 990, right: 1018 }, { width: 150, height: 90 }, viewport)
    expect(wide.left).toBe(1000 - 8 - 150)
  })
})
