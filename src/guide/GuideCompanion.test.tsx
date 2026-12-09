import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchSetupStatus } from '../api/guide'
import DetailPanelProvider, { useDetailPanel } from '../components/details/DetailPanelProvider'
import { resetPrefsStoreForTests } from '../prefs/prefsStore'
import GuideCompanion from './GuideCompanion'
import GuideSessionProvider from './GuideSessionProvider'

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ email: 'guide-test@example.test' }) }))
vi.mock('../api/guide', () => ({ fetchSetupStatus: vi.fn() }))
vi.mock('../api/prefs', () => ({ patchPrefs: vi.fn().mockResolvedValue({ prefs: {} }) }))

type Panel = NonNullable<ReturnType<typeof useDetailPanel>>
let panel: Panel | null = null
const api = () => panel as Panel
function Capture() {
  const own = useDetailPanel()
  useLayoutEffect(() => {
    panel = own
  })
  return null
}

/** The app's nesting (App → DetailPanelProvider → Layout → GuideSessionProvider), at a destination the
 *  guide sent the reader to with a task in hand. */
function mount() {
  return render(
    <MemoryRouter initialEntries={['/settings?section=household&guideTask=setup-accounts#accounts']}>
      <DetailPanelProvider>
        <GuideSessionProvider>
          <Capture />
          <Routes>
            <Route path="*" element={<GuideCompanion />} />
          </Routes>
        </GuideSessionProvider>
      </DetailPanelProvider>
    </MemoryRouter>,
  )
}
const companion = () => document.querySelector('.guide-companion') as HTMLElement
const paused = () => companion().classList.contains('guide-companion-paused')

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); resetPrefsStoreForTests()
  localStorage.setItem('finance_token', 'test-token')
  vi.mocked(fetchSetupStatus).mockResolvedValue({ checked_at: '2026-09-27T09:00:00Z', year: 2026, steps: {} })
})
afterEach(() => {
  cleanup()
  resetPrefsStoreForTests()
  vi.restoreAllMocks()
  panel = null
})

describe('GuideCompanion beside the dialog surfaces (review decision I8)', () => {
  it('keeps its task in view under a dialog — it stands in the page, dimmed with it (D19), never folded', () => {
    mount()
    act(() => api().open({ id: 'metric:net-worth', title: 'Net worth', content: <p>Figure</p> }))
    expect(screen.getByRole('dialog', { name: 'Net worth' })).toBeTruthy()
    expect(paused()).toBe(false)
    expect(within(companion()).getByRole('heading', { name: 'Add the accounts' })).toBeTruthy()
  })

  it('folds while the dock is open, and Return to instructions closes the dock by its id', () => {
    mount()
    act(() => api().open({ id: 'assistant', surface: 'dock', modal: false, title: 'Assistant', content: <p>Chat</p> }))
    expect(paused()).toBe(true)
    fireEvent.click(within(companion()).getByRole('button', { name: 'Return to instructions' }))
    expect(api().dockId).toBeNull()
    expect(paused()).toBe(false)
    expect(within(companion()).getByRole('heading', { name: 'Add the accounts' })).toBeTruthy()
  })
})
