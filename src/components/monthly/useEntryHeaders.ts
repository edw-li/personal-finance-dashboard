import { useLayoutEffect, useRef, useState } from 'react'

/** Keep dates and one current-section label visible below the page scope, and press the Jump to
 *  button of the person on screen (aria-current="location"). At the page's end that person is the
 *  last one: a short last section never scrolls up to the header. The label always names the first
 *  row on screen — the rows right under it. */
export function useEntryHeaders(step: string, rows: unknown, owners: unknown) {
  const [activeOwner, setActiveOwner] = useState<string>()
  const tableRef = useRef<HTMLTableElement>(null)
  const contextRef = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const table = tableRef.current
    if (table === null) return
    const entries = [...table.querySelectorAll<HTMLElement>('tr[data-entry-group]')]
    // Only crossing an owner boundary moves the shared segmented indicator.
    let frame = 0
    const updateContext = () => {
      const context = contextRef.current
      if (context === null) return
      const boundary = table.tHead?.getBoundingClientRect().bottom ?? 0
      // The label names the rows right under the header: the first row on screen, else the last.
      const firstVisible = entries.find(row => row.getBoundingClientRect().bottom > boundary) ?? entries.at(-1)
      const owner = firstVisible?.closest('tbody')?.dataset.entryOwner
      // The bar presses that row's person — but a short last section can never scroll up to the
      // header, so the bar gives the page's end to its last person (the usual scroll-spy rule,
      // SettingsRail's too), or a Jump to the last person would leave the one before it pressed
      // (2026-12-08 redesign review). The label keeps its rule even then (2026-12-08 final review):
      // the bar says where a Jump landed, the label what sits under the header. The document is this
      // page's scroller — no shell element clips it, and the scrims ride scroll(root block) — so the
      // window's figures say where its end is. Only once it has scrolled at all: a page that never
      // scrolls, and jsdom, keep the first-row rule.
      const root = document.documentElement
      const atEnd = window.scrollY > 0 && window.scrollY + window.innerHeight >= root.scrollHeight - 1
      const pressed = atEnd ? entries.at(-1)?.closest('tbody')?.dataset.entryOwner : owner
      setActiveOwner(pressed)
      context.textContent = [owner, firstVisible?.dataset.entryGroup].filter(Boolean).join(' / ') || 'Account balances'
    }
    const measure = () => {
      table.style.setProperty('--entry-header-height', `${table.tHead?.offsetHeight ?? 0}px`)
      updateContext()
    }
    const onScroll = () => {
      if (frame) return
      frame = requestAnimationFrame(() => { frame = 0; updateContext() })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    if (table.tHead) observer?.observe(table.tHead)
    observer?.observe(table)
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', measure)
      cancelAnimationFrame(frame)
    }
  }, [step, rows, owners])
  return { tableRef, contextRef, activeOwner }
}
