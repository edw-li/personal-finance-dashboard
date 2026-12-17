import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useDetailPanel } from '../details/DetailPanelProvider'
import { blurActiveInside, flashElement, refuseField, revealEditor, revealRow } from '../feedback/reveal'
import { armGrowIn } from '../feedback/rowMotion'
import { useSaveState } from '../feedback/useSaveState'
import { useLatest } from '../reorder/useLatest'
import { useAfterDialogShown } from './useAfterDialog'

/** The row a successful save will land on once the list reloads. */
interface Landing {
  id: number
  focus: boolean
  rows: readonly unknown[]
  at: number
  /** The list has reloaded (within 10 s of the save): only a dialog still open holds the landing. */
  reloaded: boolean
}

/** Bring row `id` into view and, for a save, flash it — looked up as it runs, which may be once the dialog layer's
 *  exit copy has gone (`show` below). */
function showRow(attribute: string, id: number, flash: boolean): void {
  const element = document.querySelector<HTMLElement>(`[${attribute}="${id}"]`)
  if (element === null) return
  revealRow(element)
  if (flash) flashElement(element)
}

/** Whether the list as it stood at the save holds row `id`: one it holds was edited, one it does not
 *  was added. */
function holdsId(rows: readonly unknown[], id: number): boolean {
  return rows.some((row) => typeof row === 'object' && row !== null && (row as { id?: unknown }).id === id)
}

/** The saved row's Edit focused when asked, now; the row revealed and flashed by `show`. */
function landOn(attribute: string, saved: Landing, show: (id: number, flash: boolean) => void): void {
  const element = document.querySelector<HTMLElement>(`[${attribute}="${saved.id}"]`)
  if (element === null) return
  if (saved.focus) element.querySelector<HTMLButtonElement>('[data-edit]')?.focus({ preventScroll: true })
  show(saved.id, true)
}

/** Focus row `id`'s Edit — or, with no such row, the form's submit — now; the row revealed by `show`. */
function focusRowIn(attribute: string, form: HTMLFormElement | null, id: number | null, show: (id: number, flash: boolean) => void): void {
  const element = id === null ? null : document.querySelector<HTMLElement>(`[${attribute}="${id}"]`)
  const target = element?.querySelector<HTMLButtonElement>('[data-edit]')
    ?? form?.querySelector<HTMLButtonElement>('[type="submit"]')
  target?.focus({ preventScroll: true })
  if (element !== null && id !== null) show(id, false)
}

/** Feedback shared by the money-entry forms. The list stays its owner's: this only remembers
 *  the form's clean seed and the row a successful save will reveal after the list reloads.
 *
 *  Landings wait for the dialog (2026-12-09 dialog surfaces spec §10.1, review decision 3): while a
 *  dialog is open the page under it is inert, and a reveal there would move the page behind the
 *  scrim. A saved row whose list reloads under a dialog, and a focusRow asked for under one, take the
 *  caret once the dialog layer has closed — in the commit that closes it, so the provider's hand-back to
 *  the dialog's returnTo finds the caret already on the row and leaves it there (I1): one caret move.
 *  What the reader sees land — the row brought into view, its flash — waits on, until the dialog's exit
 *  copy has gone too (2026-12-09 dialog polish spec §2.2): under that copy's fading scrim or its success
 *  beat a flash would play unseen. */
export function useRecordFeedback<T>(form: T, rows: readonly unknown[], attribute: string, cleanSeed: T = form) {
  const formRef = useRef<HTMLFormElement>(null)
  const [baseline, setBaseline] = useState(cleanSeed)
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline)
  const state = useSaveState({ dirty })
  const dialogOpen = useDetailPanel()?.dialogOpen ?? false
  const pending = useRef<Landing | null>(null)
  // A focusRow asked for while a dialog was open (its id, null included).
  const heldRow = useRef<{ id: number | null } | null>(null)
  const current = useLatest({ rows, attribute, dialogOpen })
  const row = (id: number | null) => id === null ? null
    : document.querySelector<HTMLElement>(`[${attribute}="${id}"]`)
  // The row in view and its flash, once nothing of the dialog layer is on screen.
  const afterShown = useAfterDialogShown()
  const show = useCallback(
    (id: number, flash: boolean) => afterShown(() => showRow(current.current.attribute, id, flash)),
    [afterShown, current],
  )

  useEffect(() => {
    const saved = pending.current
    if (saved === null || saved.rows === rows) return
    if (!saved.reloaded) {
      if (performance.now() - saved.at > 10_000) {
        pending.current = null
        return
      }
      saved.reloaded = true
    }
    // Reloaded under a dialog: the layout effect below lands it once the layer closes.
    if (dialogOpen) return
    pending.current = null
    landOn(current.current.attribute, saved, show)
  }, [rows, dialogOpen, current, show])

  // The dialog layer closed: what waited for it takes the caret now, ahead of the provider's own layout effect.
  useLayoutEffect(() => {
    if (dialogOpen) return
    const held = heldRow.current
    heldRow.current = null
    if (held !== null) focusRowIn(current.current.attribute, formRef.current, held.id, show)
    const saved = pending.current
    if (saved === null || !saved.reloaded) return
    pending.current = null
    landOn(current.current.attribute, saved, show)
  }, [dialogOpen, current, show])

  const begin = (next: T) => {
    pending.current = null
    setBaseline(next)
    state.clearError()
  }
  const saved = (next: T, id: number | null, focus: boolean) => {
    setBaseline(next)
    if (id === null) return
    const { rows: known, attribute: name } = current.current
    pending.current = { id, focus, rows: known, at: performance.now(), reloaded: false }
    // An add grows in as the reload renders its row (2026-12-09 dialog polish spec §9.1, D46): held
    // rolled up under a dialog until the layer goes, which is when its landing flashes it.
    if (!holdsId(known, id)) armGrowIn(`[${name}="${id}"]`)
  }
  /** The form comes to the reader, the caret in `selector`'s field: as it opens (reveal), or as a refusal about
   *  that field (refuse, 2026-12-09 dialog polish spec §6.3), which also rings the field once (refuseField). */
  const bring = (selector: string | undefined, refused: boolean) => queueMicrotask(() => {
    const formElement = formRef.current
    if (formElement === null) return
    // A tall profile cannot fit in one viewport. Reveal the first field's label so its
    // caret lands below the sticky scope row, rather than aligning the form's far end.
    const field = formElement.querySelector<HTMLElement>(selector ?? 'input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')
    const target = formElement.getBoundingClientRect().height > window.innerHeight / 2
      ? field?.closest<HTMLElement>('label') ?? formElement : formElement
    if (refused) refuseField(target, selector)
    else revealEditor(target, selector)
  })
  const reveal = (selector?: string) => bring(selector, false)
  const refuse = (selector?: string) => bring(selector, true)
  const focusRow = (id: number | null) => {
    if (current.current.dialogOpen) {
      // The move's blur still happens now — an AmountInput in the form commits into the old form,
      // as the focus used to make it (D16) — and the landing waits for the layer to close.
      blurActiveInside(formRef)
      heldRow.current = { id }
      return
    }
    focusRowIn(attribute, formRef.current, id, show)
  }
  /** The neighbour row's kebab — its Delete sits in the row's menu, which a browser cannot focus while it
   *  is closed (2026-12-16 secondary tabs UX spec §3.2) — or, in a table whose rows keep a lone Delete in
   *  the open, that Delete: the kebab comes first in a row's DOM. Else the form's submit. */
  const focusAfterDelete = (id: number) => {
    const ids = current.current.rows as readonly { id: number }[]
    const index = ids.findIndex((item) => item.id === id)
    const neighbour = ids[index + 1] ?? ids[index - 1]
    return () => (neighbour ? row(neighbour.id)?.querySelector<HTMLButtonElement>('[data-row-more], [data-delete]') : null)
      ?? formRef.current?.querySelector<HTMLButtonElement>('[type="submit"]') ?? null
  }
  return { state, dirty, formRef, row, begin, saved, reveal, refuse, focusRow, focusAfterDelete }
}
