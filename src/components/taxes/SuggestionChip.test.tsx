import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SuggestionChip from './SuggestionChip'

afterEach(() => {
  cleanup()
})

describe('SuggestionChip', () => {
  it('says where the figure comes from, and fills the box only when Apply is pressed', () => {
    const onApply = vi.fn()
    render(
      <SuggestionChip word="last year's" figure="$14,600.00" label="Standard deduction" onApply={onApply} />,
    )
    // The words and the figure read as one line, and the figure survives a narrow track.
    expect(screen.getByText("last year's $14,600.00").getAttribute('title')).toBe('$14,600.00')
    const apply = screen.getByRole('button', { name: 'Apply suggestion for Standard deduction' })
    // A plain button, never a submit: the form's own Save is the only write.
    expect(apply.getAttribute('type')).toBe('button')
    expect(apply.textContent).toBe('Apply')
    expect(apply.getAttribute('title')).toBe('Apply $14,600.00')
    expect(onApply).not.toHaveBeenCalled()
    fireEvent.click(apply)
    expect(onApply).toHaveBeenCalledTimes(1)
  })
})
