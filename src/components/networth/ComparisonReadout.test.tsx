import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOTION_MS } from '../../theme/motion'
import { collapseOut, growIn } from '../feedback/rowMotion'
import ComparisonReadout, { type ReadoutRow } from './ComparisonReadout'

// The app's row motion, watched: the read-out must use it rather than a motion of its own.
vi.mock('../feedback/rowMotion', async (importOriginal) => {
  const real = await importOriginal<typeof import('../feedback/rowMotion')>()
  return { ...real, growIn: vi.fn(real.growIn), collapseOut: vi.fn(real.collapseOut) }
})

// Invented accounts and figures only.
const ALPHA: ReadoutRow = { id: 1, name: 'Alpha Checking', color: 'var(--chart-1)', balance: '$1,200.00', change: '+$200.00', pct: <span className="delta-positive">+20.0%</span> }
const BETA: ReadoutRow = { id: 2, name: 'Beta Savings', color: 'var(--chart-3)', balance: '$900.00', change: '−$100.00', pct: '—' }

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.useRealTimers()
})

function renderReadout(rows: ReadoutRow[], over: Partial<Parameters<typeof ComparisonReadout>[0]> = {}) {
  const props = { rows, limit: 8, changeHeader: 'Change since Jul 1', onRemove: vi.fn(), onClear: vi.fn(), ...over }
  return { ...render(<ComparisonReadout {...props} />), props }
}

describe('ComparisonReadout (2026-12-16 secondary tabs spec §2)', () => {
  it('heads the selection with its count and reads out one row per account, in selection order', () => {
    renderReadout([ALPHA, BETA])
    const group = screen.getByRole('group', { name: 'Accounts to compare' })
    expect(within(group).getByRole('status').textContent).toBe('2 of 8 selected')
    const headers = within(group).getAllByRole('columnheader').map((th) => th.textContent)
    expect(headers).toEqual(['Account', 'Balance', 'Change ($)', 'Change since Jul 1', 'Remove'])
    const rows = within(group).getAllByRole('row').slice(1)
    expect(rows.map((row) => [...row.querySelectorAll('td')].slice(0, 4).map((td) => td.textContent))).toEqual([
      ['Alpha Checking', '$1,200.00', '+$200.00', '+20.0%'],
      ['Beta Savings', '$900.00', '−$100.00', '—'],
    ])
    // The swatch is the chart line's own slot colour.
    expect(rows[1].querySelector<HTMLElement>('.networth-drill-swatch')?.style.background).toBe('var(--chart-3)')
  })

  it('removes one account, and clears them all', () => {
    const { props } = renderReadout([ALPHA, BETA])
    fireEvent.click(screen.getByRole('button', { name: 'Remove Alpha Checking' }))
    expect(props.onRemove).toHaveBeenCalledWith(1)
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(props.onClear).toHaveBeenCalledTimes(1)
  })

  it('follows the selection: a removed account leaves, an added one arrives', () => {
    const { rerender, props } = renderReadout([ALPHA, BETA])
    rerender(<ComparisonReadout {...props} rows={[BETA]} />)
    expect(screen.queryByRole('button', { name: 'Remove Alpha Checking' })).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('1 of 8 selected')
    rerender(<ComparisonReadout {...props} rows={[BETA, ALPHA]} />)
    const names = screen.getAllByRole('button', { name: /^Remove / }).map((button) => button.getAttribute('aria-label'))
    expect(names).toEqual(['Remove Beta Savings', 'Remove Alpha Checking'])
  })

  it('says how to start when nothing is selected, with no table and no Clear', () => {
    renderReadout([])
    expect(screen.getByText('No accounts selected. Select a row or search to compare.')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('0 of 8 selected')
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Clear selection' })).toBeNull()
  })

  it('hands each row the hover link its table row uses, by account', () => {
    const rowLink = vi.fn((id: number) => ({ title: `Line ${id}` }))
    renderReadout([ALPHA, BETA], { rowLink })
    expect(rowLink.mock.calls.map(([id]) => id)).toEqual([1, 2])
    const rows = screen.getAllByRole('row').slice(1)
    expect(rows.map((row) => row.getAttribute('title'))).toEqual(['Line 1', 'Line 2'])
  })

  it('keeps the caret in the read-out: on the next Remove, else on the heading', () => {
    const { rerender, props } = renderReadout([ALPHA, BETA])
    const first = screen.getByRole('button', { name: 'Remove Alpha Checking' })
    first.focus()
    fireEvent.click(first)
    rerender(<ComparisonReadout {...props} rows={[BETA]} />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove Beta Savings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    rerender(<ComparisonReadout {...props} rows={[]} />)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Accounts to compare' }))
  })

  it('names its table by its heading', () => {
    renderReadout([ALPHA])
    expect(screen.getByRole('table', { name: 'Accounts to compare' })).toBeTruthy()
  })

  describe('with row motion (a browser that animates)', () => {
    const animate = vi.fn()
    beforeEach(() => {
      Element.prototype.animate = animate as unknown as Element['animate']
    })
    afterEach(() => {
      delete (Element.prototype as Partial<Element>).animate
    })

    it('grows an arriving row in, and holds a leaving one, faded and shut, until its glide is over', () => {
      vi.useFakeTimers()
      const { rerender, props } = renderReadout([ALPHA])
      expect(growIn).not.toHaveBeenCalled()
      rerender(<ComparisonReadout {...props} rows={[ALPHA, BETA]} />)
      expect(growIn).toHaveBeenCalledTimes(1)
      expect(vi.mocked(growIn).mock.calls[0][0].getAttribute('data-account')).toBe('2')

      rerender(<ComparisonReadout {...props} rows={[BETA]} />)
      // Counted out at once; still drawn where it stood while it rolls up.
      expect(screen.getByRole('status').textContent).toBe('1 of 8 selected')
      const leaving = document.querySelector('tr[data-account="1"]')
      expect(leaving?.hasAttribute('data-leaving')).toBe(true)
      expect(collapseOut).toHaveBeenCalledWith(leaving)
      // Inert while it leaves: its Remove cannot be reached or pressed twice.
      expect(leaving?.hasAttribute('inert')).toBe(true)
      act(() => vi.advanceTimersByTime(MOTION_MS.glide))
      expect(document.querySelector('tr[data-account="1"]')).toBeNull()
    })

    // Proves only that a data change DURING the exit leaves the leaving row alone and never prints
    // "undefined". A change just BEFORE the removal is not picked up (the snapshot refreshes on a
    // selection change only, by design): accepted for the length of the exit.
    it('leaves a leaving row undisturbed by a data change during its exit', () => {
      const { rerender, props } = renderReadout([ALPHA, BETA])
      rerender(<ComparisonReadout {...props} rows={[BETA]} />)
      // A new month lands while Alpha rolls up: Beta's figures change, Alpha is in no row any more.
      rerender(<ComparisonReadout {...props} rows={[{ ...BETA, balance: '$950.00' }]} />)
      const leaving = document.querySelector('tr[data-account="1"]') as HTMLElement
      expect([...leaving.querySelectorAll('td')].slice(0, 3).map((td) => td.textContent))
        .toEqual(['Alpha Checking', '$1,200.00', '+$200.00'])
      expect(leaving.textContent).not.toContain('undefined')
      expect(document.querySelector('tr[data-account="2"] td:nth-child(2)')?.textContent).toBe('$950.00')
    })

    it('brings a leaving row straight back when it is picked again', () => {
      const { rerender, props } = renderReadout([ALPHA, BETA])
      rerender(<ComparisonReadout {...props} rows={[BETA]} />)
      rerender(<ComparisonReadout {...props} rows={[BETA, ALPHA]} />)
      // It unrolls back from its own collapse, not a second arrival on top of it.
      expect(growIn).not.toHaveBeenCalled()
      const back = document.querySelector('tr[data-account="1"]')
      expect(back?.hasAttribute('data-leaving')).toBe(false)
      expect(back?.hasAttribute('inert')).toBe(false)
    })
  })
})
