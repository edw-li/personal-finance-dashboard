import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ThemeProvider from '../shell/ThemeProvider'
import AppearanceCard from './AppearanceCard'

// The store PATCHes every change and GETs once per session; no test here wants a network.
vi.mock('../../api/prefs', () => ({ fetchPrefs: vi.fn(), patchPrefs: vi.fn(), deletePref: vi.fn() }))

beforeEach(() => localStorage.clear())
afterEach(cleanup)

describe('AppearanceCard', () => {
  it('previews all three settings locally, then applies them together', () => {
    render(<ThemeProvider><AppearanceCard /></ThemeProvider>)
    const example = screen.getByLabelText('Appearance preview')
    const apply = screen.getByRole('button', { name: 'Apply appearance' }) as HTMLButtonElement
    expect(screen.getByRole('region', { name: 'Appearance' })).toBeTruthy()
    expect(example.textContent).toContain('Sample preview')
    expect(example.querySelectorAll('.sample-bar i')).toHaveLength(6)
    expect(apply.disabled).toBe(true)
    for (const name of ['Light', 'Compact', 'On']) fireEvent.click(screen.getByRole('button', { name }))
    expect(example.dataset.previewTheme).toBe('light')
    expect(example.dataset.patterns).toBe('true')
    expect(example.dataset.density).toBe('compact')
    expect(example.textContent).toContain('Light · compact · patterns on')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.density).toBe('comfortable')
    for (const key of ['theme', 'density', 'chartDecals']) expect(localStorage.getItem('finance.' + key)).toBeNull()
    expect(apply.disabled).toBe(false)
    fireEvent.click(apply)
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.density).toBe('compact')
    expect(localStorage.getItem('finance.theme')).toBe('light')
    expect(localStorage.getItem('finance.density')).toBe('compact')
    expect(localStorage.getItem('finance.chartDecals')).toBe('on')
    expect(apply.disabled).toBe(true)
  })

  it('resets the preview to the current choices without saving a draft', () => {
    render(<ThemeProvider><AppearanceCard /></ThemeProvider>)
    for (const name of ['Light', 'Compact', 'On', 'Reset']) fireEvent.click(screen.getByRole('button', { name }))
    expect(screen.getByLabelText('Appearance preview').textContent).toContain('Dark · comfortable · patterns off')
    expect(screen.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed')).toBe('true')
    expect(localStorage.getItem('finance.theme')).toBeNull()
  })

  it('carries the anchor id the palette jumps to', () => {
    render(
      <ThemeProvider>
        <AppearanceCard />
      </ThemeProvider>,
    )
    expect(document.getElementById('appearance')).toBeTruthy()
  })
  it('offers the landing page over the nav and remembers it through the store', () => {
    render(
      <ThemeProvider>
        <AppearanceCard />
      </ThemeProvider>,
    )
    const select = screen.getByLabelText('Landing page') as HTMLSelectElement
    expect(select.value).toBe('/')
    expect([...select.options].map((o) => o.textContent)).toContain('Net worth')
    fireEvent.change(select, { target: { value: '/net-worth' } })
    expect(localStorage.getItem('finance.landingPage')).toBe('/net-worth')
    expect(
      screen.getByText('Remembered in this browser and synced to your account once signed in.'),
    ).toBeTruthy()
  })

  it('says so once the server has answered', async () => {
    const { fetchPrefs } = await import('../../api/prefs')
    const { resetPrefsStoreForTests, syncFromServer } = await import('../../prefs/prefsStore')
    resetPrefsStoreForTests()
    vi.mocked(fetchPrefs).mockResolvedValue({ prefs: {} })
    render(
      <ThemeProvider>
        <AppearanceCard />
      </ThemeProvider>,
    )
    await syncFromServer()
    await waitFor(() => expect(screen.getByText('Synced to your account.')).toBeTruthy())
  })
})
