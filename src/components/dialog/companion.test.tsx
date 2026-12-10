import { act, cleanup, render, screen } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import DetailPanelProvider, { useDetailPanel } from '../details/DetailPanelProvider'
import { inertOthers, inertPage, keepCaretInDialog, NO_COMPANIONS, useDialogCompanion } from './companion'

// 2026-12-09 dialog polish spec §8.2 (D43, replacing D19): a live companion stays out of the inert page while a
// dialog is open. jsdom keeps the `inert` attribute but gives it no behaviour, so these pin where it is set.

/** The app's nesting in miniature: the page's root, `.layout` and its children, and a sibling of `.layout`. */
function page() {
  document.body.innerHTML = `
    <div class="detail-layout-content">
      <div class="layout">
        <a class="skip-link" href="#main">Skip</a>
        <aside class="sidebar">Nav</aside>
        <main id="main">Spending</main>
        <aside class="guide-companion"><p>Step 2</p></aside>
        <div class="palette-root"></div>
      </div>
      <div class="beside-layout"></div>
    </div>`
  const get = (selector: string) => document.querySelector(selector) as HTMLElement
  return {
    content: get('.detail-layout-content'), layout: get('.layout'), skip: get('.skip-link'), sidebar: get('.sidebar'),
    main: get('main'), companion: get('.guide-companion'), palette: get('.palette-root'), beside: get('.beside-layout'),
  }
}
const inert = (...elements: HTMLElement[]) => elements.map((element) => element.hasAttribute('inert'))

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('inertOthers (D43)', () => {
  it('makes inert everything beside the path from the companion up to the root — never the path itself', () => {
    const { content, layout, skip, sidebar, main, companion, palette, beside } = page()
    const held = inertOthers(content, [companion])
    expect(inert(skip, sidebar, main, palette, beside)).toEqual([true, true, true, true, true])
    expect(inert(content, layout, companion)).toEqual([false, false, false])
    expect(new Set(held)).toEqual(new Set([skip, sidebar, main, palette, beside]))
  })

  it('takes inert back off exactly what it set: the companion gone, or kept elsewhere', () => {
    const { content, layout, skip, sidebar, main, companion, palette, beside } = page()
    let held = inertOthers(content, [companion])
    // Re-registered as <main>: the companion is beside the path now, and <main> on it.
    held = inertOthers(content, [main], held)
    expect(inert(companion, skip, sidebar, palette, beside)).toEqual([true, true, true, true, true])
    expect(inert(main, layout)).toEqual([false, false])
    // No companion at all: everything it held is live again.
    held = inertOthers(content, [], held)
    expect(held).toEqual([])
    expect(inert(skip, sidebar, main, companion, palette, beside)).toEqual([false, false, false, false, false, false])
  })

  it("never claims an element something else made inert — so it never lets it go either", () => {
    const { content, sidebar, main, companion } = page()
    sidebar.setAttribute('inert', '')
    const held = inertOthers(content, [companion])
    expect(held).not.toContain(sidebar)
    inertOthers(content, [], held)
    expect(inert(sidebar, main)).toEqual([true, false])
  })

  it('makes inert again what it holds when something took it off, and keeps holding it', () => {
    const { content, main, companion } = page()
    const held = inertOthers(content, [companion])
    main.removeAttribute('inert')
    const again = inertOthers(content, [companion], held)
    expect(main.hasAttribute('inert')).toBe(true)
    expect(again).toContain(main)
  })

  it('keeps two companions live, and ignores one outside the root or the root itself', () => {
    const { content, sidebar, main, companion } = page()
    const outside = document.body.appendChild(document.createElement('aside'))
    const held = inertOthers(content, [companion, sidebar, outside, content])
    expect(inert(companion, sidebar, outside, content)).toEqual([false, false, false, false])
    expect(main.hasAttribute('inert')).toBe(true)
    expect(held).not.toContain(outside)
  })
})

describe('keepCaretInDialog (D43)', () => {
  it('moves the caret from a going companion to the dialog — and leaves a caret anywhere else where it is', () => {
    const { companion, main } = page()
    const dialog = document.body.appendChild(Object.assign(document.createElement('section'), { tabIndex: -1 }))
    const step = companion.appendChild(document.createElement('button'))
    step.focus()
    keepCaretInDialog(companion, dialog)
    expect(document.activeElement).toBe(dialog)
    const field = main.appendChild(document.createElement('input'))
    field.focus()
    keepCaretInDialog(companion, dialog)
    expect(document.activeElement).toBe(field)
  })

  it('does nothing without a dialog on the page', () => {
    const { companion } = page()
    const step = companion.appendChild(document.createElement('button'))
    step.focus()
    keepCaretInDialog(companion, null)
    keepCaretInDialog(companion, document.createElement('section'))
    expect(document.activeElement).toBe(step)
  })
})

describe('inertPage (D43)', () => {
  it('makes the whole page inert with no companion, as before — and with one outside it', () => {
    const { content, main } = page()
    const outside = document.body.appendChild(document.createElement('aside'))
    expect(inertPage(content, true, NO_COMPANIONS, [])).toEqual([])
    expect(content.hasAttribute('inert')).toBe(true)
    expect(inertPage(content, true, new Set([outside]), [])).toEqual([])
    expect(content.hasAttribute('inert')).toBe(true)
    expect(main.hasAttribute('inert')).toBe(false)
  })

  it('swaps between the two as a companion comes and goes, and holds nothing once the page is live', () => {
    const { content, main, companion } = page()
    let held = inertPage(content, true, NO_COMPANIONS, [])
    held = inertPage(content, true, new Set([companion]), held)
    expect(inert(content, companion, main)).toEqual([false, false, true])
    held = inertPage(content, true, NO_COMPANIONS, held)
    expect(held).toEqual([])
    expect(inert(content, main)).toEqual([true, false])
    held = inertPage(content, true, new Set([companion]), held)
    held = inertPage(content, false, new Set([companion]), held)
    expect(held).toEqual([])
    expect(inert(content, companion, main)).toEqual([false, false, false])
  })

  it('lets go of what it held when the page is gone', () => {
    const { content, main, companion } = page()
    const held = inertPage(content, true, new Set([companion]), [])
    expect(inertPage(null, true, new Set([companion]), held)).toEqual([])
    expect(main.hasAttribute('inert')).toBe(false)
  })
})

// The provider and a companion, as the app nests them: the companion beside <main> in `.layout`.
let api: ReturnType<typeof useDetailPanel> = null
function Capture() {
  const own = useDetailPanel()
  useLayoutEffect(() => {
    api = own
  })
  return null
}
function Companion({ active }: { active: boolean }) {
  const ref = useDialogCompanion(active)
  return <aside ref={ref} aria-label="Follow along">Step 3</aside>
}
function App({ active = true, companion = true }: { active?: boolean; companion?: boolean }) {
  return (
    <DetailPanelProvider>
      <Capture />
      <div className="layout">
        <aside className="sidebar">Nav</aside>
        <main>Spending</main>
        {companion && <Companion active={active} />}
      </div>
    </DetailPanelProvider>
  )
}
const content = () => document.querySelector('.detail-layout-content') as HTMLElement
const main = () => document.querySelector('main') as HTMLElement
const sidebar = () => document.querySelector('.sidebar') as HTMLElement
const companion = () => screen.getByRole('complementary', { name: 'Follow along' })
const openDialog = () => act(() => api?.open({ id: 'receipt', title: 'Net worth', content: <p>Figure</p> }))

describe('the provider keeps a live companion out of the inert page (D43)', () => {
  it('makes the page beside the companion inert under a dialog, and gives all of it back on close', () => {
    render(<App />)
    openDialog()
    expect(screen.getByRole('dialog', { name: 'Net worth' })).toBeTruthy()
    expect(inert(content(), companion())).toEqual([false, false])
    expect(inert(main(), sidebar())).toEqual([true, true])
    act(() => api?.close('receipt'))
    expect(inert(content(), companion(), main(), sidebar())).toEqual([false, false, false, false])
  })

  it('takes the whole page again when the companion folds or goes while the dialog is open, and gives it back as it returns', () => {
    const { rerender } = render(<App />)
    openDialog()
    rerender(<App active={false} />)
    expect(inert(content(), main(), sidebar())).toEqual([true, false, false])
    rerender(<App />)
    expect(inert(content(), companion(), main())).toEqual([false, false, true])
    rerender(<App companion={false} />)
    expect(inert(content(), main(), sidebar())).toEqual([true, false, false])
  })

  it('leaves the page inert as before with no companion, and under a modal dock', () => {
    render(<App companion={false} />)
    openDialog()
    expect(content().hasAttribute('inert')).toBe(true)
    act(() => api?.close('receipt'))
    cleanup()
    render(<App />)
    act(() => {
      api?.setMode('overlay')
      api?.open({ id: 'evidence', surface: 'dock', title: 'Living spending', content: <p>Rows</p> })
    })
    expect(inert(content(), main())).toEqual([true, false])
  })

  it('does nothing outside a provider', () => {
    render(<div className="layout"><main>Spending</main><Companion active /></div>)
    expect(inert(main(), companion())).toEqual([false, false])
  })
})
