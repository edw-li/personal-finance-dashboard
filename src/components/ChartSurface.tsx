import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import './chartInteractions.css'

/** Move one portal container, not the React tree: expansion keeps the live ECharts
 * instance, its legend/zoom, page controls, table state, and connection group intact. */
export default function ChartSurface({ children, expanded, onClose, title, span }: {
  children: ReactNode
  expanded: boolean
  onClose: () => void
  title: string
  span: 6 | 12
}) {
  const [host] = useState(() => document.createElement('div'))
  const slot = useRef<HTMLDivElement>(null)
  // The host joins the page from the slot's REF, not from the layout effect below. Refs attach in
  // tree order, so the slot's runs before any layout effect of the card inside the portal; the
  // effect below runs after all of them. Attached from the effect, the card was still a detached
  // subtree when the chart inside measured itself at mount (EChart's width report): it read a
  // width of 0, the page fitted its axis labels to nothing, and the real width arrived from the
  // ResizeObserver a few milliseconds into the entrance and cut it short (Portfolio's
  // Performance chart never played its entrance in production). Development hid it: StrictMode
  // runs effects twice, and the second run found the host already attached.
  // Only a host that is nowhere yet: expanded, it lives in the dialog and stays there.
  const attachSlot = useCallback((node: HTMLDivElement | null) => {
    slot.current = node
    if (node !== null && host.parentNode === null) node.appendChild(host)
  }, [host])
  const dialog = useRef<HTMLDialogElement>(null)
  const origin = useRef<{ focus: HTMLElement | null; scroll: number } | null>(null)

  useLayoutEffect(() => {
    const placeholder = slot.current
    const surface = dialog.current
    if (!placeholder || !surface) return
    if (expanded) {
      origin.current = { focus: document.activeElement instanceof HTMLElement ? document.activeElement : null, scroll: window.scrollY }
      placeholder.style.height = `${host.getBoundingClientRect().height}px`
      surface.appendChild(host)
      if (typeof surface.showModal === 'function') surface.showModal()
      else surface.setAttribute('open', '')
      surface.querySelector<HTMLElement>('[data-chart-collapse]')?.focus({ preventScroll: true })
    } else {
      if (typeof surface.close === 'function') surface.close()
      else surface.removeAttribute('open')
      // Already there on mount (attachSlot); this is the way back from the dialog.
      if (host.parentNode !== placeholder) placeholder.appendChild(host)
      placeholder.style.height = ''
      if (origin.current) {
        origin.current.focus?.focus({ preventScroll: true })
        if (window.scrollY !== origin.current.scroll) window.scrollTo({ top: origin.current.scroll, behavior: 'instant' })
        origin.current = null
      }
    }
  }, [expanded, host])

  return <>
    <div ref={attachSlot} className={`chart-card-slot span-${span}`} />
    {createPortal(<dialog ref={dialog} className="chart-expanded-dialog refined-page" aria-label={`${title} expanded chart`} onCancel={(event) => { event.preventDefault(); onClose() }} onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); onClose() }
    }} />, document.body)}
    {createPortal(children, host)}
  </>
}
