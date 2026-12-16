import { readFileSync } from 'node:fs'
import path from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import RollingFigure from './RollingFigure'
import { parseFigure, type Figure } from './figure'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** A figure put back together: what the picture has to add up to. */
function written(f: Figure): string {
  const whole = f.grouped ? f.digits.replace(/\B(?=(\d{3})+$)/g, ',') : f.digits
  return f.lead + f.currency + whole + (f.cents === null ? '' : `.${f.cents}`) + f.tail
}

describe('parseFigure', () => {
  it('reads a dollar amount into its sign, digits and cents', () => {
    expect(parseFigure('-$1,234.50')).toEqual({
      lead: '-', currency: '$', digits: '1234', grouped: true, cents: '50', tail: '',
    })
  })

  it('keeps whatever stands before and after the number', () => {
    expect(parseFigure('≈ $4,200')).toMatchObject({ lead: '≈ ', currency: '$', digits: '4200', cents: null })
    expect(parseFigure('24.7%')).toMatchObject({ lead: '', currency: '', digits: '24', cents: '7', tail: '%' })
    expect(parseFigure('$3,600.00/yr')).toMatchObject({ digits: '3600', cents: '00', tail: '/yr' })
    expect(parseFigure('1,024 sh')).toMatchObject({ digits: '1024', grouped: true, tail: ' sh' })
    expect(parseFigure('$1.25M')).toMatchObject({ digits: '1', grouped: false, cents: '25', tail: 'M' })
    expect(parseFigure('7')).toMatchObject({ digits: '7', grouped: false, cents: null, tail: '' })
  })

  it('loses nothing: every figure it accepts adds back up to the string it was given', () => {
    const figures = [
      '$0.00', '$12.34', '-$1,234,567.89', '−$5.00', '+3.2%', '-0.4%', '≈ $4,200', '$980.4K', '$1.25M',
      '12', '1,024 sh', '3.5x', '($42.00)', '$3,600.00/yr', '007', '5.',
    ]
    for (const text of figures) expect(written(parseFigure(text)!)).toBe(text)
  })

  it('leaves words that hold digits alone', () => {
    // A date, a placeholder, two numbers, a mis-grouped number: none is one figure.
    for (const text of ['—', '', 'Dec 15, 2026', 'No data', '3 of 12', '$1,200 – $3,000', '12/15/2026', '1234,567']) {
      expect(parseFigure(text)).toBeNull()
    }
  })
})

function show(text: string, still = false) {
  return <span className="stat-value-figure"><RollingFigure figure={parseFigure(text)!} text={text} still={still} /></span>
}

const digits = () => [...document.querySelectorAll('.roll-slot:not(.is-off) > .roll-digits')]
  .map((column) => (column as HTMLElement).style.getPropertyValue('--d'))
  .join('')

describe('RollingFigure', () => {
  it('adds no text to the page: the one string is the caller’s, in one node', () => {
    const { container } = render(show('$123,456.78'))
    expect(container.textContent).toBe('$123,456.78')
    // A text query finds it exactly once, and the picture is hidden from assistive tech.
    expect(screen.getAllByText('$123,456.78')).toHaveLength(1)
    const ink = container.querySelector('.figure-ink') as HTMLElement
    expect(ink.getAttribute('aria-hidden')).toBe('true')
    expect(ink.textContent).toBe('')
  })

  it('draws one place per digit, the separators between them, and the sign and cents set back', () => {
    const { container } = render(show('-$1,234.50'))
    expect(digits()).toBe('123450')
    const marks = [...container.querySelectorAll('.figure-mark')] as HTMLElement[]
    expect(marks.map((m) => m.dataset.t)).toEqual(['-', '$', ',', '.'])
    // The minus stays full size: it changes what the number means. The $ and the cents step back.
    expect(marks.map((m) => m.classList.contains('is-quiet'))).toEqual([false, true, false, true])
    expect(marks[1].classList.contains('is-raised')).toBe(true)
    const quietPlaces = [...container.querySelectorAll('.roll-slot.is-quiet > .roll-digits')] as HTMLElement[]
    expect(quietPlaces.map((p) => p.style.getPropertyValue('--d'))).toEqual(['5', '0'])
  })

  it('keeps a percentage’s and a compact amount’s decimals at full size', () => {
    const { container, rerender } = render(show('24.7%'))
    expect(container.querySelector('.is-quiet')).toBeNull()
    rerender(show('$1.25M'))
    // Only the currency sign steps back: ".25" is most of what "$1.25M" says.
    expect([...container.querySelectorAll('.is-quiet')].map((el) => (el as HTMLElement).dataset.t)).toEqual(['$'])
  })

  it('moves each digit to its new value in place, each a tick behind its left neighbour', () => {
    const { container, rerender } = render(show('$120.00'))
    const before = [...container.querySelectorAll('.roll-digits')]
    rerender(show('$345.67'))
    const after = [...container.querySelectorAll('.roll-digits')] as HTMLElement[]
    // The same elements, so the browser has a value to travel from.
    expect(after).toEqual(before)
    expect(digits()).toBe('34567')
    expect(after.map((column) => column.style.getPropertyValue('--i'))).toEqual(['0', '1', '2', '3', '4'])
    expect(container.textContent).toBe('$345.67')
  })

  it('closes the places a shorter figure no longer has, and opens them again', () => {
    const { container, rerender } = render(show('$1,234,567.00'))
    rerender(show('$89.00'))
    expect(digits()).toBe('8900')
    // Nothing left the tree: five places and both separators are closed, not gone.
    expect(container.querySelectorAll('.roll-slot')).toHaveLength(9)
    expect(container.querySelectorAll('.roll-slot.is-off')).toHaveLength(5)
    expect(container.querySelectorAll('.figure-sep.is-off')).toHaveLength(2)
    expect(container.textContent).toBe('$89.00')
    rerender(show('$1,234,567.00'))
    expect(container.querySelector('.is-off')).toBeNull()
    expect(digits()).toBe('123456700')
  })

  it('opens a place the figure has never had, once, and only on a live tile', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const animate = vi.fn(() => ({ cancel: vi.fn() }))
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true })
    try {
      const { rerender } = render(show('$99.00'))
      // First paint: nothing opens, the figure is simply there.
      expect(animate).not.toHaveBeenCalled()
      rerender(show('$100.00'))
      expect(animate).toHaveBeenCalledTimes(1)
      rerender(show('$250.00'))
      expect(animate).toHaveBeenCalledTimes(1)
      // A count-up grows the figure every frame; its new places are set, not opened.
      rerender(show('$1,250.00', true))
      expect(animate).toHaveBeenCalledTimes(1)
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, 'animate', original)
      else delete (HTMLElement.prototype as { animate?: unknown }).animate
    }
  })

  it('marks the picture still while a count-up is writing it', () => {
    const { container, rerender } = render(show('$1.00', true))
    expect(container.querySelector('.figure-ink')?.classList.contains('is-still')).toBe(true)
    rerender(show('$2.00'))
    expect(container.querySelector('.figure-ink')?.classList.contains('is-still')).toBe(false)
  })
})

describe('rolling figure CSS', () => {
  const css = readFileSync(path.join(__dirname, 'rollingFigure.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')

  it('rolls on the roll token, so reduced motion (which zeroes it) swaps the figure at once', () => {
    expect(css).toContain('transition: transform var(--t-roll) var(--ease-out) calc(var(--i) * var(--t-tick));')
    expect(css).toContain('transform: translateY(calc(var(--d) * -1lh));')
  })

  it('draws the picture from generated content and keeps the real string transparent beneath it', () => {
    expect(css).toContain(".roll-digits::before { content: '0\\A 1\\A 2\\A 3\\A 4\\A 5\\A 6\\A 7\\A 8\\A 9';")
    expect(css).toContain('.figure-mark::before { content: attr(data-t);')
    expect(css).toMatch(/\.figure-text \{[^}]*color: transparent;/)
    expect(css).toMatch(/\.figure-ink \{[^}]*pointer-events: none;/)
  })

  it('holds every transition while a count-up writes, and shows the plain string under forced colours', () => {
    expect(css).toContain('.figure-ink.is-still :is(.roll-slot, .roll-digits, .figure-sep) { transition: none; }')
    expect(css).toMatch(/@media \(forced-colors: active\) \{ \.figure-ink \{ display: none; \}/)
  })
})
