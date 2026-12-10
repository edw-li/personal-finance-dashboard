import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MOTION_MS } from '../../theme/motion'
import BusyButton from './BusyButton'
import { SaveButton } from './SaveButton'
import { SUCCESS_LABEL, successMarkElement } from './successMark'
import type { SaveState, SaveStatusKind } from './useSaveState'

// The success beat on a live button (2026-12-09 dialog polish spec §6.1, §6.2): BusyButton's `success` look,
// and SaveButton's `beat` for the forms that stay open after a save.

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const state = (status: SaveStatusKind): SaveState => ({ status, error: null, run: async () => undefined, clearError: () => {} })

describe('BusyButton — success', () => {
  it('says "Saved" with a check where the spinner was, quiet, its accessible name unchanged', () => {
    render(<BusyButton className="button button-primary" success>Add exception</BusyButton>)
    const button = screen.getByRole('button', { name: 'Add exception' })
    expect(button.className).toBe('button button-primary busy-button is-success')
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.hasAttribute('aria-busy')).toBe(false)
    // The word is for the eye; the name stays the button's own (SaveStatus announces the save).
    const word = button.querySelector('.busy-button-label > [aria-hidden="true"]') as HTMLElement
    expect(word.textContent).toBe(SUCCESS_LABEL)
    expect(button.querySelector('.busy-button-label > .visually-hidden')?.textContent).toBe('Add exception')
    const mark = button.firstElementChild as HTMLElement
    expect(mark.className).toBe('busy-mark')
    expect(mark.getAttribute('aria-hidden')).toBe('true')
    expect(mark.querySelector('svg.busy-check path')?.getAttribute('pathLength')).toBe('1')
  })

  it("draws the very mark a dialog's exit copy draws (successMark.ts), attribute for attribute", () => {
    render(<BusyButton success>Save</BusyButton>)
    const mark = screen.getByRole('button', { name: 'Save' }).querySelector('.busy-mark') as HTMLElement
    expect(mark.outerHTML).toBe(successMarkElement(document).outerHTML)
  })

  it('says its own success word, and carries it for the exit copy as data-success-label', () => {
    const { rerender } = render(<BusyButton successLabel="Created">Create year</BusyButton>)
    const button = screen.getByRole('button', { name: 'Create year' })
    // Always there, so a copy taken mid-save can say it (dialog/successBeat.ts).
    expect(button.getAttribute('data-success-label')).toBe('Created')
    rerender(<BusyButton successLabel="Created" success>Create year</BusyButton>)
    expect(button.querySelector('.busy-button-label > [aria-hidden="true"]')?.textContent).toBe('Created')
    rerender(<BusyButton>Create year</BusyButton>)
    expect(button.getAttribute('data-success-label')).toBe(SUCCESS_LABEL)
  })

  it('swallows a press while saved, as it does while busy', () => {
    const onClick = vi.fn()
    render(<BusyButton success onClick={onClick}>Save</BusyButton>)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onClick).not.toHaveBeenCalled()
  })

  it('holds the idle width from busy through saved, and lets go after', () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      // jsdom lays nothing out: the idle button is 90px; busy and saved it would be other widths.
      const held = this.getAttribute('aria-busy') === 'true' || this.classList.contains('is-success')
      const width = held ? 70 : 90
      return { width, height: 32, top: 0, bottom: 32, left: 0, right: width, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    })
    const { rerender } = render(<BusyButton>Add exception</BusyButton>)
    const button = screen.getByRole('button', { name: 'Add exception' })
    rerender(<BusyButton busy>Add exception</BusyButton>)
    expect(button.style.minWidth).toBe('90px')
    rerender(<BusyButton success>Add exception</BusyButton>)
    expect(button.style.minWidth).toBe('90px')
    rerender(<BusyButton>Add exception</BusyButton>)
    expect(button.style.minWidth).toBe('')
  })
})

describe('SaveButton — beat (forms that stay open, spec §6.2)', () => {
  it('shows the success look for the beat once its state goes saving → saved, then rests', () => {
    vi.useFakeTimers()
    const { rerender } = render(<SaveButton beat state={state('dirty')}>Add exception</SaveButton>)
    const button = screen.getByRole('button', { name: 'Add exception' })
    rerender(<SaveButton beat state={state('saving')}>Add exception</SaveButton>)
    expect(button.getAttribute('aria-busy')).toBe('true')
    rerender(<SaveButton beat state={state('saved')}>Add exception</SaveButton>)
    expect(button.classList.contains('is-success')).toBe(true)
    expect(button.hasAttribute('aria-busy')).toBe(false)
    // The spinner left with the busy face; the one in the mark is the check's outgoing half.
    expect(Array.from(button.children).map((child) => child.className)).toEqual(['busy-mark', 'busy-button-label'])
    act(() => { vi.advanceTimersByTime(MOTION_MS.beat - 1) })
    expect(button.classList.contains('is-success')).toBe(true)
    act(() => { vi.advanceTimersByTime(1) })
    expect(button.classList.contains('is-success')).toBe(false)
    // Back at rest: a saved Save is quiet with nothing to save, and says so.
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.getAttribute('title')).toBe('No changes to save')
    expect(button.textContent).toBe('Add exception')
  })

  it('ends the beat the moment the form has something to save again', () => {
    vi.useFakeTimers()
    const onClick = vi.fn()
    const { rerender } = render(<SaveButton beat state={state('saving')} onClick={onClick}>Save</SaveButton>)
    rerender(<SaveButton beat state={state('saved')} onClick={onClick}>Save</SaveButton>)
    const button = screen.getByRole('button', { name: 'Save' })
    expect(button.classList.contains('is-success')).toBe(true)
    rerender(<SaveButton beat state={state('dirty')} onClick={onClick}>Save</SaveButton>)
    expect(button.classList.contains('is-success')).toBe(false)
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('never beats without the opt-in, nor for a save that failed', () => {
    const { rerender } = render(<SaveButton state={state('saving')}>Save</SaveButton>)
    rerender(<SaveButton state={state('saved')}>Save</SaveButton>)
    const button = screen.getByRole('button', { name: 'Save' })
    expect(button.classList.contains('is-success')).toBe(false)
    rerender(<SaveButton beat state={state('saving')}>Save</SaveButton>)
    rerender(<SaveButton beat state={state('error')}>Save</SaveButton>)
    expect(button.classList.contains('is-success')).toBe(false)
  })

  it('says its own success word', () => {
    const { rerender } = render(<SaveButton beat successLabel="Added" state={state('saving')}>Add exception</SaveButton>)
    rerender(<SaveButton beat successLabel="Added" state={state('saved')}>Add exception</SaveButton>)
    const button = screen.getByRole('button', { name: 'Add exception' })
    expect(button.querySelector('.busy-button-label > [aria-hidden="true"]')?.textContent).toBe('Added')
  })
})
