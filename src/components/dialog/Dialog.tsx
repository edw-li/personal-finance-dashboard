import { Component, useCallback, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useDetailPanel } from '../details/DetailPanelProvider'
import { InDialogContext } from '../details/inDialog'
import { focusEditorField } from '../feedback/focusable'
import { useLatest } from '../reorder/useLatest'
import { useDialogExit, useDialogHolder } from './dialogHolder'

export interface DialogProps {
  /** The provider entry's id. */
  id: string
  open: boolean
  title: string
  subtitle?: string
  /** s 30rem, m 42rem (the default), l 60rem (spec §2.1). */
  size?: 's' | 'm' | 'l'
  /** The children stay rendered while closed, parked in the provider's hidden holder: a form never
   *  unmounts, its ids resolve, and its draft survives (the batch-2 contract). */
  keepMounted?: boolean
  /** The dialog's own work is in flight: ×, Escape and the backdrop hold. */
  busy?: boolean
  /** Default true: a press on the dim closes it, forms included (2026-12-09 dialog polish spec D33,
   *  replacing D6). False is for a dialog that must never close this way; none passes it. */
  closeOnBackdrop?: boolean
  /** Closing now would throw away input the reader typed, which this dialog does not keep (2026-12-09
   *  dialog polish spec D34): the reader's closes — ×, Escape, the dim, Back — ask "Discard your
   *  changes?" first (D35). The page's word: it agrees with the foot's "Unsaved changes". Default false,
   *  as for a dialog that keeps its draft. */
  unsaved?: boolean
  /** Where the caret goes when the dialog closes; default the element focused when it opened. Read as
   *  it closes (review I-2), so a ref to a slot rendered after the dialog counts even when it opened on
   *  mount, before that ref was set. */
  returnTo?: HTMLElement | null | RefObject<HTMLElement | null>
  /** The PROVIDER asked to close it — ×, Escape, the backdrop, Back, a dock opening (review decision
   *  I5). The dialog stays until the page sets `open` false; a page that declines keeps it open.
   *  Never called when the page closes it itself. */
  onClose?: () => void
  /** Extra header controls, before ×. */
  actions?: ReactNode
  /** The caret's place once the dialog is open: a selector inside the content, or a ref (review
   *  decision C2). A text field's text is selected, as revealEditor does inline (round 2, B). Skipped
   *  when a child already focused a field of its own on mount; without it the dialog itself holds the
   *  caret. */
  initialFocus?: string | RefObject<HTMLElement | null>
  /** The ×'s name and tooltip; default "Close" (review decision M1). */
  closeLabel?: string
  /** Default true (2026-12-09 dialog polish spec §6.1): a page that closes this dialog in the commit right after
   *  one where it was busy has had its save resolve, and the exit copy's Save says so before it fades. False
   *  where such a close can be no success — a close while the save is still in flight, or after it failed. */
  beat?: boolean
  children?: ReactNode
}

function resolve(target: HTMLElement | null | RefObject<HTMLElement | null> | undefined): HTMLElement | null | undefined {
  if (target === undefined || target === null) return target
  return target instanceof HTMLElement ? target : target.current
}

interface ExitCopyProps {
  open: boolean
  busy: boolean
  beat: boolean
  onClosing: (beat: boolean) => void
}

/** Review I-1: a page that closes its own dialog hides, unmounts or resets the content in that same
 *  commit — the form's `hidden={!shown}` (C7), a `{open && …}`, the draft a save's success or a Cancel
 *  clears (round 2, A) — and React applies those changes before the entry's close runs (the mutation
 *  phase goes children first), so a copy taken there was a header over an empty body, or an emptied
 *  form. getSnapshotBeforeUpdate is the one hook that runs before ANY of a commit's DOM changes: the
 *  dialog is still as the reader saw it, typed values and all. Renders nothing.
 *
 *  The success beat's cue (2026-12-09 dialog polish spec §6.1): a close in the commit right after one where
 *  the dialog was busy is the page letting it go as its save resolved — the reader's closes are all held
 *  while busy. A close in any later commit, and an unmount, are no beat. */
class ExitCopy extends Component<ExitCopyProps> {
  getSnapshotBeforeUpdate(previous: Readonly<ExitCopyProps>): null {
    if (previous.open && !this.props.open) this.props.onClosing(previous.busy && this.props.beat)
    return null
  }

  // React pairs getSnapshotBeforeUpdate with componentDidUpdate; there is nothing to do after.
  componentDidUpdate(): void {}

  render(): null {
    return null
  }
}

/**
 * Page-owned content in the dialog layer (2026-12-09 dialog surfaces spec §3.2) — the Calendar's
 * portal idiom as one component. The page renders its own content, which stays in the page's React
 * tree with its state, refs and context; its DOM shows in the dialog body.
 *
 * The children are portaled into a stable host <div>. While the dialog is on top, the provider entry's
 * content mounts that host in `.dialog-body`. While it is covered by another dialog, or closed with
 * `keepMounted`, the host waits in the provider's hidden holder — in the document, never detached.
 * Without `keepMounted`, the children mount only once the host is in the body (so a child's own focus
 * on mount lands) and unmount once the entry is gone (after the exit copy has been taken).
 *
 * The entry is `controlled`: the provider never removes it at the reader's word, it asks through
 * `onClose`; it leaves when `open` turns false. Outside a provider (tests, embeds) the children render
 * inline while open.
 */
export default function Dialog({
  id, open, title, subtitle, size, keepMounted = false, busy = false, closeOnBackdrop, returnTo, onClose, actions,
  initialFocus, closeLabel = 'Close', unsaved = false, beat = true, children,
}: DialogProps) {
  const panel = useDetailPanel()
  const openPanel = panel?.open
  const updatePanel = panel?.update
  const closePanel = panel?.close
  const holder = useDialogHolder()
  const armExit = useDialogExit()
  const [host] = useState(() => {
    const element = document.createElement('div')
    element.className = 'dialog-host'
    return element
  })
  // The host sits in a live dialog body: this entry is the dialog on top.
  const [live, setLive] = useState(false)
  // Without keepMounted: the children are mounted — from the host's first arrival in the body after
  // `open` turned true, until the entry is gone (covered still counts as open).
  const [session, setSession] = useState(false)
  if (open && live && !session) setSession(true)
  if (!open && !live && session) setSession(false)
  const openNow = useLatest(open)
  const keepNow = useLatest(keepMounted)
  const props = useLatest({ title, subtitle, size, busy, closeOnBackdrop, unsaved, actions, closeLabel, onClose, returnTo })
  // The Dialog is mounted: a host leaving the body parks in the holder rather than dropping out.
  const alive = useRef(false)
  // initialFocus waits for the open it belongs to.
  const pendingFocus = useRef(false)

  /** The entry's content: a mount the provider renders in `.dialog-body`. Its ref callback is stable,
   *  so a provider re-render never moves the host — moving it would blur a focused field. */
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (node === null) return
    node.appendChild(host)
    setLive(true)
    return () => {
      setLive(false)
      // Covered by another dialog, or closed with keepMounted: wait in the holder, in the document.
      if (alive.current && holder !== null && (openNow.current || keepNow.current)) holder.appendChild(host)
      else host.remove()
    }
  }, [host, holder, openNow, keepNow])
  const content = useMemo(() => <div className="dialog-mount" ref={mount} />, [mount])

  // The page is closing it (I-1): copy the dialog for its exit while it still shows what the reader saw.
  // Only the dialog on screen — a covered one closing leaves the view as it is. `beat`: its save resolved
  // (ExitCopy); an unmount passes none.
  const copyForExit = useCallback((beat = false) => {
    if (host.closest('.dialog-body') !== null) armExit?.({ beat })
  }, [host, armExit])

  // open → an entry; closed or unmounted → the entry goes (provider.close by id runs no onClose).
  useLayoutEffect(() => {
    if (!open || openPanel === undefined || closePanel === undefined) return
    pendingFocus.current = true
    const current = props.current
    openPanel({
      id,
      title: current.title,
      subtitle: current.subtitle,
      size: current.size,
      busy: current.busy,
      closeOnBackdrop: current.closeOnBackdrop,
      unsaved: current.unsaved,
      actions: current.actions,
      closeLabel: current.closeLabel,
      returnTo: () => resolve(props.current.returnTo) ?? null,
      content,
      controlled: true,
      onClose: () => props.current.onClose?.(),
    })
    return () => closePanel(id)
  }, [open, id, content, openPanel, closePanel, props])

  // Prop changes while open reach the header.
  useLayoutEffect(() => {
    if (!open || updatePanel === undefined) return
    updatePanel(id, { title, subtitle, size, busy, closeOnBackdrop, unsaved, actions, closeLabel })
  }, [open, id, updatePanel, title, subtitle, size, busy, closeOnBackdrop, unsaved, actions, closeLabel])

  // keepMounted: closed, the host waits in the holder from the start (ids resolve, `closest('[hidden]')`).
  // Insertion effects keep the host's place in the document (review M-3): they run in the commit's
  // mutation phase, before every layout effect, so a child's first layout effect already finds its node
  // in the document, as batch 2's inline forms did; and StrictMode never replays them, so its rehearsal
  // unmount leaves the host where it is.
  useInsertionEffect(() => {
    if (keepMounted && holder !== null && host.parentElement === null) holder.appendChild(host)
  }, [keepMounted, holder, host])

  // Unmounted: the host leaves the document. This cleanup runs on the real unmount only, and before the
  // entry's own (layout) cleanup closes it — so copy the dialog for its exit first, while the content
  // still shows; the entry's close then fades that copy.
  const copyOnUnmount = useLatest(copyForExit)
  useInsertionEffect(() => () => {
    copyOnUnmount.current()
    host.remove()
  }, [host, copyOnUnmount])

  // The Dialog is mounted: the mount's cleanup parks a host leaving the body rather than dropping it.
  useLayoutEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // initialFocus, once per open: when the host is in the body and the children are rendered — after
  // the provider focused the dialog itself, and after any child's own focus on mount, which wins.
  useLayoutEffect(() => {
    if (!live || (!keepMounted && !session) || !pendingFocus.current) return
    pendingFocus.current = false
    const body = host.closest('.dialog-body')
    const active = document.activeElement
    if (body !== null && active !== null && body.contains(active)) return
    const target = typeof initialFocus === 'string' ? host.querySelector<HTMLElement>(initialFocus) : initialFocus?.current ?? null
    // As revealEditor gives an inline form the caret: a text field's text selected (round 2, B).
    if (target !== null) focusEditorField(target)
  }, [live, session, keepMounted, initialFocus, host])

  if (panel === null) {
    if (keepMounted) return <div className="dialog-inline" hidden={!open}>{children}</div>
    return open ? <>{children}</> : null
  }
  return (
    <>
      <ExitCopy open={open} busy={busy} beat={beat} onClosing={copyForExit} />
      {/* React context follows the React tree (review decision C6): the page's context reaches the
          children, and so must the dialog's own. */}
      {(keepMounted || session) && createPortal(<InDialogContext.Provider value={true}>{children}</InDialogContext.Provider>, host)}
    </>
  )
}
