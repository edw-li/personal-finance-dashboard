import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { useLayoutEffect } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchSetupStatus } from '../api/guide'
import DetailPanelProvider, { useDetailPanel } from '../components/details/DetailPanelProvider'
import type { DetailPanelRequest } from '../components/details/DetailPanelProvider'
import { ConfirmProvider } from '../components/feedback/confirm'
import { resetPrefsStoreForTests } from '../prefs/prefsStore'
import { installRealisticFocus, pressLikeABrowser } from '../testing/realisticFocus'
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
 *  guide sent the reader to with a task in hand: the companion beside <main> in `.layout`, as Layout puts it. */
function mount() {
  return render(
    <MemoryRouter initialEntries={['/settings?section=household&guideTask=setup-accounts#accounts']}>
      <DetailPanelProvider>
        <GuideSessionProvider>
          <Capture />
          <div className="layout">
            <main id="main"><h1>Settings</h1></main>
            <Routes>
              <Route path="*" element={<GuideCompanion />} />
            </Routes>
          </div>
        </GuideSessionProvider>
      </DetailPanelProvider>
    </MemoryRouter>,
  )
}
const companion = () => document.querySelector('.guide-companion') as HTMLElement
const paused = () => companion().classList.contains('guide-companion-paused')
const main = () => document.querySelector('main') as HTMLElement

// guideCompanion.css as text (dialogCss.test.ts's idiom): jsdom applies no stylesheet. Comments out, whitespace
// flattened, so a pin fails only when a rule changes.
const css = readFileSync(path.join(__dirname, 'guideCompanion.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')
/** The rule that stands the live companion over a dialog's dim (D43). */
const OVER_THE_DIM = 'body:has(> .dialog-layer) .guide-companion:not(.guide-companion-paused)'
/** The text between `opener`'s own `{` and the `}` that closes it. */
function inside(opener: string): string {
  const start = css.indexOf(opener)
  expect(start, opener).toBeGreaterThan(-1)
  const open = css.indexOf('{', start)
  let depth = 0
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}' && (depth -= 1) === 0) return css.slice(open + 1, i)
  }
  throw new Error(`unclosed ${opener}`)
}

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
  // 2026-12-09 dialog polish spec §8.2 (D43) replaces D19's "dimmed with the page": the reader reads step 3 while
  // filling in the dialog step 2 opened.
  it('keeps its task live above a dialog — the page beside it is inert, the companion never is (D43)', () => {
    mount()
    act(() => api().open({ id: 'metric:net-worth', title: 'Net worth', content: <p>Figure</p> }))
    expect(screen.getByRole('dialog', { name: 'Net worth' })).toBeTruthy()
    expect(paused()).toBe(false)
    expect(companion().closest('[inert]')).toBeNull()
    expect(main().hasAttribute('inert')).toBe(true)
    // Over the dim: the rule that stands it at 18 holds while the dialog layer stands in <body>.
    expect(css).toContain(`${OVER_THE_DIM} { z-index: 18; }`)
    expect(companion().matches(OVER_THE_DIM)).toBe(true)
    expect(within(companion()).getByRole('heading', { name: 'Add the accounts' })).toBeTruthy()
    act(() => api().close('metric:net-worth'))
    expect(main().hasAttribute('inert')).toBe(false)
    expect(companion().matches(OVER_THE_DIM)).toBe(false)
  })

  // Review nit (D43): closing the companion — its Close ×, or Escape inside it — while a dialog is open took the caret
  // out of the document with it, to <body> behind the dim. It goes to the dialog, which stays.
  describe('closed with the caret in it while a dialog is open', () => {
    const closeWith = (press: (button: HTMLElement) => void) => {
      const restoreFocus = installRealisticFocus()
      try {
        mount()
        act(() => api().open({ id: 'metric:net-worth', title: 'Net worth', content: <p>Figure</p> }))
        const close = within(companion()).getByRole('button', { name: 'Close guide instructions' })
        close.focus()
        expect(document.activeElement).toBe(close)
        press(close)
        expect(document.querySelector('.guide-companion')).toBeNull()
        const dialog = screen.getByRole('dialog', { name: 'Net worth' })
        expect(document.activeElement).toBe(dialog)
        // The page is the dialog's again, inert as a whole.
        expect(document.querySelector('.detail-layout-content')?.hasAttribute('inert')).toBe(true)
      } finally {
        restoreFocus()
      }
    }

    it('hands the caret to the dialog from its Close ×', () => {
      closeWith((button) => fireEvent.click(button))
    })

    it('hands the caret to the dialog from Escape, and the dialog stays', () => {
      closeWith((button) => fireEvent.keyDown(button, { key: 'Escape' }))
    })
  })

  it('stays under the dim, inert with the page, while it is folded for the dock (D43)', () => {
    mount()
    act(() => api().open({ id: 'assistant', surface: 'dock', modal: false, title: 'Assistant', content: <p>Chat</p> }))
    act(() => api().open({ id: 'metric:net-worth', title: 'Net worth', content: <p>Figure</p> }))
    expect(paused()).toBe(true)
    expect(companion().closest('[inert]')).toBe(document.querySelector('.detail-layout-content'))
    expect(companion().matches(OVER_THE_DIM)).toBe(false)
  })

  it('keeps the dialogs clear of its column, and of its bottom sheet at 1250px and under (D43, spec §1.3)', () => {
    const band = 'body:has(.layout > .guide-companion:not(.guide-companion-paused)) > .dialog-layer'
    expect(css).toContain(`${band} { --dialog-band-right: 370px; }`)
    expect(inside('@media (max-width: 1250px)')).toContain(`${band} { --dialog-band-right: 0px; --dialog-band-bottom: 37dvh; }`)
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

  // 2026-12-09 dialog polish spec §8.2: live above the dim, the companion's links can be followed with a dialog open.
  // Followed at once, they took an edit's typed input away with its page. They close the dialogs first, at the
  // reader's word, as the dialog's × does — asking "Discard your changes?" where typed input would be lost.
  describe('its links, followed over a dialog', () => {
    /** Where the router stands, and the navigation that put it there. */
    let at = { address: '', key: '', type: '' }
    function Where() {
      const location = useLocation()
      const type = useNavigationType()
      useLayoutEffect(() => {
        at = { address: `${location.pathname}${location.search}${location.hash}`, key: location.key, type }
      })
      return null
    }
    /** The app's nesting with its ConfirmProvider (App.tsx), at `entry`, the accounts task in hand. */
    function mountAt(entry: string) {
      return render(
        <MemoryRouter initialEntries={[entry]}>
          <ConfirmProvider>
            <DetailPanelProvider>
              <GuideSessionProvider>
                <Capture />
                <Where />
                <div className="layout">
                  <main id="main"><h1>Page</h1></main>
                  <Routes>
                    <Route path="*" element={<GuideCompanion />} />
                  </Routes>
                </div>
              </GuideSessionProvider>
            </DetailPanelProvider>
          </ConfirmProvider>
        </MemoryRouter>,
      )
    }
    const SPENDING = '/spending?guideTask=setup-accounts'
    const SETTINGS = '/settings?section=household&guideTask=setup-accounts#accounts'
    const link = () => within(companion()).getByRole('link', { name: 'Open Settings →' })
    const question = () => screen.queryByRole('alertdialog', { name: 'Discard your changes?' })
    const editCard = () => screen.queryByRole('dialog', { name: 'Edit card' })
    /** An answer lands through a promise. */
    const answered = () => act(async () => {})
    /** A card's edit form; `unsaved`: closing it now would lose what was typed. */
    const editForm = (rest: Partial<DetailPanelRequest> = {}): DetailPanelRequest =>
      ({ id: 'cards:card-form', title: 'Edit card', content: <input aria-label="Card name" />, ...rest })
    let restoreFocus: () => void = () => {}
    beforeEach(() => {
      restoreFocus = installRealisticFocus()
    })
    afterEach(() => restoreFocus())

    it('follows it as it always has with no dialog open', () => {
      mountAt(SPENDING)
      pressLikeABrowser(link())
      expect(at.address).toBe(SETTINGS)
      expect(at.type).toBe('PUSH')
    })

    it('closes a dialog that would lose nothing, then follows it, asking nothing', () => {
      const closed: string[] = []
      mountAt(SPENDING)
      act(() => api().open(editForm({ unsaved: false, onClose: () => closed.push('edit') })))
      pressLikeABrowser(link())
      expect(question()).toBeNull()
      expect(editCard()).toBeNull()
      expect(closed).toEqual(['edit'])
      expect(at.address).toBe(SETTINGS)
      expect(at.type).toBe('PUSH')
    })

    it('asks before typed input would be lost: Keep editing stays on the page, Discard closes and follows', async () => {
      const closed: string[] = []
      mountAt(SPENDING)
      act(() => api().open(editForm({ unsaved: true, onClose: () => closed.push('edit') })))
      const field = screen.getByRole('textbox', { name: 'Card name' })
      field.focus()
      pressLikeABrowser(link())
      expect(question()).toBeTruthy()
      expect(at.address).toBe(SPENDING)
      fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
      await answered()
      expect(question()).toBeNull()
      expect(editCard()).toBeTruthy()
      expect(closed).toEqual([])
      expect(at.address).toBe(SPENDING)
      // The caret goes back to the field being typed in, as the ×'s Keep editing hands it back.
      expect(document.activeElement).toBe(field)
      pressLikeABrowser(link())
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
      await answered()
      expect(editCard()).toBeNull()
      expect(closed).toEqual(['edit'])
      expect(at.address).toBe(SETTINGS)
    })

    it('does nothing while the dialog is busy, as its × does', () => {
      mountAt(SPENDING)
      act(() => api().open(editForm({ unsaved: true, busy: true })))
      pressLikeABrowser(link())
      expect(question()).toBeNull()
      expect(editCard()).toBeTruthy()
      expect(at.address).toBe(SPENDING)
    })

    it('replaces an address it already shows, as the link itself does', () => {
      mountAt(SETTINGS)
      pressLikeABrowser(link())
      expect(at.address).toBe(SETTINGS)
      expect(at.type).toBe('REPLACE')
      act(() => api().open(editForm({ unsaved: false })))
      const before = at.key
      pressLikeABrowser(link())
      expect(editCard()).toBeNull()
      expect(at.key).not.toBe(before)
      expect(at.address).toBe(SETTINGS)
      expect(at.type).toBe('REPLACE')
    })

    it('closes the dialogs first for its way back to the Guide too, and for Open the Guide', async () => {
      mountAt(SPENDING)
      act(() => api().open(editForm({ unsaved: true })))
      const back = within(companion()).getByRole('link', { name: 'Back to this task in the Guide →' })
      const taskInGuide = back.getAttribute('href')
      pressLikeABrowser(back)
      expect(question()).toBeTruthy()
      expect(at.address).toBe(SPENDING)
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
      await answered()
      expect(editCard()).toBeNull()
      expect(at.address).toBe(taskInGuide)
      // A task the guide no longer has: its one link is Open the Guide.
      cleanup()
      mountAt('/spending?guideTask=retired-task')
      act(() => api().open(editForm({ unsaved: false })))
      pressLikeABrowser(within(companion()).getByRole('link', { name: 'Open the Guide' }))
      expect(editCard()).toBeNull()
      expect(at.address).toBe('/guide')
    })

    it('leaves a click that opens a new tab to the browser: the dialog stays, and so does the page', () => {
      mountAt(SPENDING)
      act(() => api().open(editForm({ unsaved: true })))
      // jsdom does not open tabs: the click's default is cancelled after React has seen it.
      const noTab = (event: Event) => event.preventDefault()
      window.addEventListener('click', noTab)
      try {
        fireEvent.click(link(), { ctrlKey: true, detail: 1 })
      } finally {
        window.removeEventListener('click', noTab)
      }
      expect(question()).toBeNull()
      expect(editCard()).toBeTruthy()
      expect(at.address).toBe(SPENDING)
    })
  })
})
