import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import ChartZoomHint from './ChartZoomHint'

afterEach(cleanup)

it('states the inside-zoom gesture in the one shared wording', () => {
  render(<ChartZoomHint />)
  const hint = screen.getByText('ctrl+scroll to zoom · drag to pan')
  expect(hint.closest('.chart-zoom-hint')).toBeTruthy()
  expect(screen.getByText('Pinch to zoom')).toBeTruthy()
})

it('marks itself once the chart has been zoomed, so the touch line can go', () => {
  const { rerender } = render(<ChartZoomHint />)
  const hint = document.querySelector('.chart-zoom-hint') as HTMLElement
  expect(hint.hasAttribute('data-zoomed')).toBe(false)
  rerender(<ChartZoomHint zoomed />)
  expect(hint.hasAttribute('data-zoomed')).toBe(true)
})
