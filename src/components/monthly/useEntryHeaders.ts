import { useLayoutEffect, useRef } from 'react'

/** Keep dates and one current-section label visible below the page scope, and press the Jump to
 *  button of the person on screen (aria-current="location"). At the page's end that person is the
 *  last one: a short last section never scrolls up to the header. */
export function useEntryHeaders(step: string, rows: unknown, owners: unknown) {
  const tableRef = useRef<HTMLTableElement>(null)
  const contextRef = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const table = tableRef.current
    if (table === null) return
    const entries = [...table.querySelectorAll<HTMLElement>('tr[data-entry-group]')]
    // The Jump to bar's buttons (2026-12-08 input pages redesign spec §3.1): the person whose rows
    // are on screen is pressed — aria-current="location", the form grammar's pressed look — by the
    // same frame that writes the label. DOM only, like the label: nothing re-renders on scroll.
    const jumps = [...table.querySelectorAll<HTMLElement>('button[data-entry-owner]')]
    let frame = 0
    const updateContext = () => {
      const context = contextRef.current
      if (context === null) return
      const boundary = table.tHead?.getBoundingClientRect().bottom ?? 0
      // A short last section can never scroll up to the header, so the page's end belongs to its
      // last person (the usual scroll-spy rule, SettingsRail's too) — or a Jump to the last person
      // leaves the one before it pressed (2026-12-08 redesign review). The label still names that
      // person's first row on screen, not the table's last row, whose group (Liabilities come last)
      // would misname the rows in view; a person is a <tbody>, so with one person this is the
      // first-row rule. The document is this page's scroller — no shell element clips it, and the
      // scrims ride scroll(root block) — so the window's figures say where its end is. Only once it
      // has scrolled at all: a page that never scrolls, and jsdom, keep the first-row rule.
      const root = document.documentElement
      const atEnd = window.scrollY > 0 && window.scrollY + window.innerHeight >= root.scrollHeight - 1
      const visible = (row: HTMLElement) => row.getBoundingClientRect().bottom > boundary
      const last = entries.at(-1)
      const lastSection = last?.closest('tbody')
      const firstVisible =
        (atEnd ? entries.find(row => row.closest('tbody') === lastSection && visible(row)) : entries.find(visible)) ?? last
      const owner = firstVisible?.closest('tbody')?.dataset.entryOwner
      for (const jump of jumps) {
        if (owner !== undefined && jump.dataset.entryOwner === owner) jump.setAttribute('aria-current', 'location')
        else jump.removeAttribute('aria-current')
      }
      // This label is a visual scroll aid; the original owner/group headings remain in the
      // accessible table. Updating the span avoids re-rendering every amount input on scroll.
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
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', measure)
      cancelAnimationFrame(frame)
    }
  }, [step, rows, owners])
  return { tableRef, contextRef }
}
