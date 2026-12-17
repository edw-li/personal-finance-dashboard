import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useCrossFade } from './useCrossFade'

// 2026-12-16 secondary tabs §6.2: the inspector's title and notes cross-fade through a restarted CSS
// animation. jsdom runs no animation; what it can see is the class going on, and coming off.
function Line({ text }: { text: string }) {
  const ref = useCrossFade<HTMLParagraphElement>(text)
  return <p ref={ref}>{text}</p>
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('stays still on first paint and fades in each new content', () => {
  const { rerender, container } = render(<Line text="Groceries" />)
  const line = container.querySelector('p') as HTMLElement
  expect(line.classList.contains('is-crossfading')).toBe(false)
  rerender(<Line text="Travel" />)
  expect(line.classList.contains('is-crossfading')).toBe(true)
  // A re-render with the same content does not start it over.
  const remove = vi.spyOn(line.classList, 'remove')
  rerender(<Line text="Travel" />)
  expect(remove).not.toHaveBeenCalled()
})

it('restarts the fade for a change that lands mid-fade: the latest wins, nothing queues', () => {
  const { rerender, container } = render(<Line text="Groceries" />)
  const line = container.querySelector('p') as HTMLElement
  rerender(<Line text="Travel" />)
  const remove = vi.spyOn(line.classList, 'remove')
  rerender(<Line text="Dining" />)
  // Taken off and put back in the same frame, with a reflow between: the browser starts it over.
  expect(remove).toHaveBeenCalledWith('is-crossfading')
  expect(line.classList.contains('is-crossfading')).toBe(true)
  expect(line.textContent).toBe('Dining')
})

it('changes at once under reduced motion', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
  const { rerender, container } = render(<Line text="Groceries" />)
  rerender(<Line text="Travel" />)
  expect((container.querySelector('p') as HTMLElement).classList.contains('is-crossfading')).toBe(false)
})
