import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FormAddSlot } from './FormAddSlot'
import { revealEditor, useEscapeCancel } from './reveal'
import { useFormInset } from './useFormInset'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** A manage card in miniature: a list, its "+ New card" slot, and the add/edit form drawn as an inset.
 *  `rows` null is the list still loading. Edit opens the row the way the pages do — the editing flag
 *  committed in a flushSync, then revealEditor — and the edit's own Escape cancels it. */
function Card({ rows, initiallyOpen, onOpen }: { rows: string[] | null; initiallyOpen?: boolean; onOpen?: () => void }) {
  const formRef = useRef<HTMLFormElement>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const inset = useFormInset({ formRef, editing: editing !== null, empty: rows !== null && rows.length === 0, initiallyOpen })
  useEscapeCancel(formRef, () => setEditing(null), editing !== null)
  return (
    <>
      <ul>
        {(rows ?? []).map((row) => (
          <li key={row}>
            {row}
            <button
              type="button"
              onClick={() => {
                flushSync(() => setEditing(row))
                revealEditor(formRef.current)
              }}
            >
              Edit {row}
            </button>
          </li>
        ))}
      </ul>
      <FormAddSlot inset={inset} thing="card" draftKept={draft !== '' && editing === null} onOpen={onOpen} />
      <form ref={formRef} aria-label="Card form" className="form-inset" hidden={!inset.shown}>
        <input aria-label="Card name" value={draft} onChange={(event) => setDraft(event.target.value)} />
        {editing !== null && (
          <button type="button" onClick={() => setEditing(null)}>
            Cancel
          </button>
        )}
        {inset.closable && (
          <button type="button" onClick={inset.close}>
            Close
          </button>
        )}
      </form>
    </>
  )
}

// The suite runs without jest-dom: visibility is the `hidden` property the inset and the slot's row
// carry, and focus is document.activeElement.
const form = () => document.querySelector<HTMLFormElement>('form[aria-label="Card form"]')!
const slot = (name: string | RegExp = '+ New card') => screen.getByRole('button', { name, hidden: true })
const slotRow = () => slot(/^\+ New card/).parentElement!
const nameBox = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Card name' })

describe('useFormInset and FormAddSlot', () => {
  it('starts closed over a list with rows: the form hidden, the slot offered', () => {
    render(<Card rows={['Visa', 'Amex']} />)
    expect(form().hidden).toBe(true)
    expect(slotRow().hidden).toBe(false)
    expect([...slot().classList]).toEqual(['button', 'form-add'])
    expect(slot().getAttribute('type')).toBe('button')
    expect(slotRow().className).toBe('form-add-row')
  })

  it('stays closed while the list loads, and opens on an empty list without a Close', () => {
    const { rerender } = render(<Card rows={null} />)
    expect(form().hidden).toBe(true)
    rerender(<Card rows={[]} />)
    expect(form().hidden).toBe(false)
    expect(slotRow().hidden).toBe(true)
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  })

  it('keeps the inset open after the first row lands in an empty list', () => {
    const { rerender } = render(<Card rows={null} />)
    rerender(<Card rows={[]} />)
    rerender(<Card rows={['Visa']} />)
    expect(form().hidden).toBe(false)
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  })

  it('mounts open when asked', () => {
    render(<Card rows={['Visa']} initiallyOpen />)
    expect(form().hidden).toBe(false)
    expect(slotRow().hidden).toBe(true)
  })

  it('opens from the slot, committed before the page’s reveal runs', () => {
    const seen: boolean[] = []
    render(<Card rows={['Visa']} onOpen={() => seen.push(form().hidden)} />)
    fireEvent.click(slot())
    expect(seen).toEqual([false])
    expect(form().hidden).toBe(false)
    expect(slotRow().hidden).toBe(true)
  })

  it('reveals the form’s first field when the page brings no reveal of its own', () => {
    render(<Card rows={['Visa']} />)
    fireEvent.click(slot())
    expect(document.activeElement).toBe(nameBox())
  })

  it('closes on Close, keeping the draft, with focus back on the slot that now says so', () => {
    render(<Card rows={['Visa']} />)
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Discover' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(form().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card · draft kept'))
    fireEvent.click(slot('+ New card · draft kept'))
    expect(nameBox().value).toBe('Discover')
  })

  it('closes on Escape in add mode, the way Close does', () => {
    render(<Card rows={['Visa']} />)
    fireEvent.click(slot())
    fireEvent.keyDown(nameBox(), { key: 'Escape' })
    expect(form().hidden).toBe(true)
    expect(document.activeElement).toBe(slot())
  })

  it('leaves an Escape an inner box already claimed', () => {
    render(<Card rows={['Visa']} />)
    fireEvent.click(slot())
    const name = nameBox()
    name.addEventListener('keydown', (event) => event.preventDefault())
    fireEvent.keyDown(name, { key: 'Escape' })
    expect(form().hidden).toBe(false)
  })

  it('shows the form for an Edit, and closes it again when the edit ends if it was closed before', () => {
    render(<Card rows={['Visa', 'Amex']} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Amex' }))
    expect(form().hidden).toBe(false)
    expect(document.activeElement).toBe(nameBox())
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(form().hidden).toBe(true)
    expect(slotRow().hidden).toBe(false)
  })

  it('stays open in add mode when an edit ends that began with the form open for adding', () => {
    render(<Card rows={['Visa', 'Amex']} />)
    fireEvent.click(slot())
    fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
    fireEvent.keyDown(nameBox(), { key: 'Escape' })
    expect(form().hidden).toBe(false)
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  })
})
