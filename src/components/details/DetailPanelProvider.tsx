import { createContext, useCallback, useContext, useEffect, useId, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, Layers, Maximize2, Minimize2, PanelRight, X } from 'lucide-react'
import { MOTION_MS } from '../../theme/motion'
import { prefersReducedMotion } from '../useReducedMotion'
import { popoverOpen } from '../usePopoverDismiss'
import { holdPosition } from '../shell/holdPosition'
import Segmented from '../shell/Segmented'
import type { SegmentedOption } from '../shell/Segmented'
import BusyButton from '../feedback/BusyButton'
import { tabbablesIn } from '../feedback/focusable'
import { useConfirm, useConfirmAsking } from '../feedback/confirm'
import { DialogCompanionContext, inertPage, keepCaretInDialog, NO_COMPANIONS } from '../dialog/companion'
import type { RegisterDialogCompanion } from '../dialog/companion'
import { DialogExitContext, DialogHolderContext } from '../dialog/dialogHolder'
import { caretToKeep, closeAtReadersWord, noteBodyCaret } from '../dialog/discard'
import type { BodyCaret } from '../dialog/discard'
import { createDialogHistory } from '../dialog/dialogHistory'
import DialogHistoryTracker from '../dialog/DialogHistoryTracker'
import PageChangeWatch from '../dialog/PageChangeWatch'
import { lockDocumentScroll } from '../dialog/scrollLock'
import { snapshotDialog } from '../dialog/snapshot'
import type { DialogSnapshot } from '../dialog/snapshot'
import { attachDialogGeometry } from '../dialog/geometry'
import { bringIntoView } from '../dialog/intoView'
import { wheelThrough } from '../dialog/wheelThrough'
import type { DialogExitOptions } from '../dialog/dialogHolder'
import { placeLike, showGhostPhase, stageSuccess } from '../dialog/successBeat'
import type { GhostPhase } from '../dialog/successBeat'
import { asStackCopy, placeOf } from '../dialog/stackCopy'
import type { StackMove, StackPlace } from '../dialog/stackCopy'
import { InDialogContext } from './inDialog'
import './details.css'
import '../dialog/dialog.css'

export type DetailPanelMode = 'dock' | 'overlay' | 'expanded'
export interface DetailPanelRequest {
  id: string
  title: string
  subtitle?: string
  content: ReactNode
  actions?: ReactNode
  contextKey?: string
  /** Where the caret goes when the entry leaves; default the element focused when it opened. A getter
   *  is asked as the entry leaves (review I-2): a <Dialog> open on mount may name a slot whose ref is
   *  still empty when it opens — the slot renders after it. A getter's null falls back to the default. */
  returnTo?: HTMLElement | null | (() => HTMLElement | null)
  onClose?: () => void
  /** Default true. `false` (the assistant — 2026-09-13 spec §4): in overlay or reading mode the
   *  page stays live — no backdrop, no aria-modal, no inert, no Tab trap. Escape still closes it. */
  modal?: boolean
  /** Held where it is on screen while the dock opens or lets go and the page reflows around it
   *  — the chart a drill came from (2026-09-23 spec §C10). A getter is asked at that moment, so
   *  the requester can decline then (ChartCard: never on arrival, never off screen — review
   *  round 1); null holds nothing. A dialog never narrows the page, so it never holds. */
  anchor?: HTMLElement | null | (() => HTMLElement | null)
  /** 2026-12-09 dialog surfaces spec §3.1: 'dialog' (the default) renders centered and modal;
   *  'dock' is the assistant's surface alone. */
  surface?: 'dialog' | 'dock'
  /** A dialog's width (spec §2.1): s 30rem, m 42rem (the default), l 60rem. */
  size?: 's' | 'm' | 'l'
  /** Default true: a press and its release on the dim close the dialog one level, forms included
   *  (2026-12-09 dialog polish spec D33, replacing D6). False keeps a dialog that must never close this
   *  way; none does. */
  closeOnBackdrop?: boolean
  /** The entry's own work is in flight: Escape, × and the backdrop hold (spec §2.2). */
  busy?: boolean
  /** What a close would lose (2026-12-09 dialog polish spec D34): closing now would throw away input the
   *  reader typed, which the dialog does not keep. The page's word, never inferred from DOM events; it
   *  agrees with the foot's "Unsaved changes" and with "draft kept". The reader's closes — ×, Escape, the
   *  dim, Back — ask "Discard your changes?" first (D35). */
  unsaved?: boolean
  /** Page-owned (a <Dialog>; review decision I5): ×, Escape, the backdrop, Back and a dock opening only
   *  ASK — onClose runs and the entry stays until its page sets open false, which closes it by id
   *  without an onClose. A cancel the page declines therefore stays open, without a flicker. */
  controlled?: boolean
  /** The dialog's × name and tooltip. Default "Close details", the name the panel's Close has always
   *  had (review decision M1); <Dialog> passes "Close". */
  closeLabel?: string
  /** 2026-12-09 dialog polish spec §8.1: a plain CSS colour — the one the chart drew the element in —
   *  shown as a dot before the title. Presentation only: never computed with. */
  accent?: string
}

/** Holds the request's anchor if it names one NOW — measured before the commit that moves it. */
function holdAnchor(anchor: DetailPanelRequest['anchor']) {
  const element = typeof anchor === 'function' ? anchor() : anchor
  if (element) holdPosition(element)
}

type ReturnTarget = DetailPanelRequest['returnTo']

/** A returnTo as it stands NOW: a getter is asked (review I-2). */
function resolveReturn(target: ReturnTarget): HTMLElement | null {
  return (typeof target === 'function' ? target() : target) ?? null
}

/** `target`, or `fallback` where it names nothing — a getter's answer included, asked as late as it is. */
function orElse(target: ReturnTarget, fallback: ReturnTarget): ReturnTarget {
  if (target === undefined || target === null) return fallback
  if (typeof target !== 'function') return target
  return () => target() ?? resolveReturn(fallback)
}

interface DetailPanelApi {
  /** The top dialog entry while one is open, else the dock's entry (spec §3.1). */
  activeId: string | null
  /** A dialog is open: the page and the dock are inert under it. What moves the caret waits for this — a held
   *  landing focuses in the commit that closes the dialog layer, ahead of the caret's return (I1). */
  dialogOpen: boolean
  /** A dialog is open, or its exit copy is still on screen — fading, or holding its success beat (2026-12-09
   *  dialog polish spec §2.2, §6.1). Only for what the reader should SEE land: a held row's reveal and its flash
   *  wait for this, so they play once the dialog has gone, never under its scrim or its beat. Never the caret. */
  dialogShown: boolean
  /** The dock's entry — the assistant — whether or not a dialog stands over it. */
  dockId: string | null
  mode: DetailPanelMode
  open: (request: DetailPanelRequest) => void
  update: (id: string, request: Partial<Omit<DetailPanelRequest, 'id'>>) => void
  /** An id closes that entry. No id closes the dialog layer, top first; never the dock (I3). */
  close: (id?: string) => void
  /** One level back: among the dialogs while any is open, else in the dock. */
  back: () => void
  /** The reader's close of the whole dialog layer from outside it — a link in the guide's companion, live above the
   *  dim (2026-12-09 dialog polish spec §8.2) — made exactly as the dialog's × makes it: "Discard your changes?" first
   *  when a dialog would lose typed input (D35). `then` runs once the close is made: the provider's entries have
   *  gone and a page's have been asked to go, in the same batch. Keep editing closes nothing and never runs it. A
   *  busy top dialog holds it, as it holds its × (§4.4). With no dialog open, `then` runs at once. */
  closeDialogsForReader: (then: () => void) => void
  setMode: (mode: DetailPanelMode) => void
}

const DetailPanelContext = createContext<DetailPanelApi | null>(null)

/** Null outside the shell: reusable charts still offer an inline inspector in tests/embeds. */
export function useDetailPanel(): DetailPanelApi | null {
  return useContext(DetailPanelContext)
}

const MIN_WIDTH = 360
const MAX_WIDTH = 720
// The shell sidebar is 210px. Keep at least 720px for its main content beside a dock.
const MIN_READING_SPACE = 930
export function panelGeometry(viewport: number, preferredWidth: number, desiredMode: DetailPanelMode) {
  const available = viewport - MIN_READING_SPACE
  const canDock = available >= MIN_WIDTH
  const mode: DetailPanelMode = desiredMode === 'dock' && !canDock ? 'overlay' : desiredMode
  const maxWidth = Math.min(MAX_WIDTH, mode === 'dock' ? available : Math.max(MIN_WIDTH, viewport - 48))
  return { mode, canDock, maxWidth, width: Math.max(MIN_WIDTH, Math.min(preferredWidth, maxWidth)) }
}

/** clamp(400px, 26vw, 560px) as a number (2026-09-13 spec §4): the dock's width is a margin the
 *  layout reserves, so it has to be arithmetic, not a CSS length. Used only while nothing is
 *  stored — a dragged width wins. */
export function defaultPanelWidth(viewport: number): number {
  return Math.round(Math.min(560, Math.max(400, viewport * 0.26)))
}

/** Browser preferences, not financial data — localStorage, never the server prefs (spec §4). */
export const MODE_STORAGE_KEY = 'finance.detailPanel.mode'
export const WIDTH_STORAGE_KEY = 'finance.detailPanel.width'
const MODES: readonly DetailPanelMode[] = ['dock', 'overlay', 'expanded']

function readStoredMode(): DetailPanelMode | null {
  try {
    const stored = localStorage.getItem(MODE_STORAGE_KEY)
    return MODES.includes(stored as DetailPanelMode) ? (stored as DetailPanelMode) : null
  } catch {
    return null
  }
}

/** Clamped by panelGeometry on every render (spec §16): a stored width wider than today's maxWidth is fine. */
function readStoredWidth(): number | null {
  try {
    const stored = Number(localStorage.getItem(WIDTH_STORAGE_KEY))
    return Number.isFinite(stored) && stored > 0 ? stored : null
  } catch {
    return null
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Private mode or quota: the preference simply does not persist.
  }
}

const focusableSelector = 'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]'

// Mode tooltips (spec §14): what the panel DOES, not what the layout is called.
const MODE_TITLES: Record<DetailPanelMode, string> = { dock: 'Beside the page', overlay: 'Over the page', expanded: 'Reading mode' }
const EXIT_READING_TITLE = 'Exit reading mode'
const DOCK_DISABLED_TITLE = 'Widen the window to keep at least 720 pixels of page content beside details.'
const CLOSE_LABEL = 'Close details'

/** An icon-only option whose accessible name is visually-hidden text: Segmented options carry a
 *  `title` but no per-option aria-label, and Segmented.tsx is not this lane's file to change. */
function iconOption(value: DetailPanelMode, name: string, icon: ReactNode, extra: Partial<SegmentedOption<DetailPanelMode>> = {}): SegmentedOption<DetailPanelMode> {
  return { value, title: name, ...extra, label: <>{icon}<span className="visually-hidden">{name}</span></> }
}

// One stack, two layers (2026-12-09 dialog surfaces spec §3.1). The dock only opens with no dialog
// above it to keep (provider-owned dialogs go; page-owned ones stay over it), and a dialog only ever
// opens on top, so the stack always reads [dock entries…, dialogs…].
const isDock = (entry: DetailPanelRequest) => entry.surface === 'dock'
const isDialog = (entry: DetailPanelRequest) => entry.surface !== 'dock'

function sameDialogs(a: DetailPanelRequest[], b: DetailPanelRequest[]): boolean {
  const left = a.filter(isDialog)
  const right = b.filter(isDialog)
  return left.length === right.length && left.every((entry, index) => entry.id === right[index].id)
}

function focusedElement(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null
}

/** Connected, and in no inert or hidden subtree: a browser would let it take the caret. */
function canTakeCaret(element: HTMLElement): boolean {
  return element.isConnected && element.closest('[inert], [hidden]') === null
}

/** The caret is nowhere a reader can use: on <body>, gone with its element, or in a hidden or inert
 *  subtree (a parked form, the page under a dialog). */
function caretAdrift(): boolean {
  const active = document.activeElement
  return active === null || active === document.body || !active.isConnected || active.closest('[hidden], [inert]') !== null
}

/** The caret already rests somewhere live OUTSIDE the dialog layer — the page moved it on, in an
 *  onClose, to a saved row's Edit: a leaving dialog leaves it there (review decision I1). */
function caretSettledOutside(): boolean {
  return !caretAdrift() && document.activeElement?.closest('.dialog-layer') === null
}

/** Where the caret goes once the commit that dropped a top dialog has painted (I1): the leaving
 *  entries' returnTo, lowest first — the element that opened them — else the dialog now on top. Asked
 *  only then, a getter included (I-2). `stack` is that commit's stack: an intent waits for its own commit. */
interface DialogFocus {
  to: ReturnTarget[]
  stack: DetailPanelRequest[]
}

/** The dialog's Tab loop (spec §2.2) over the stops Tab really makes (tabbablesIn, M8). A caret held
 *  by a LIVE surface outside — a confirm question asked from the dialog, an Undo toast — is left
 *  alone: those stand over the dialog on purpose (layers 25 and 30). A caret left in the inert page or
 *  dock, or on <body>, is pulled back in. */
function trapDialogTab(event: KeyboardEvent, dialog: HTMLElement) {
  const active = document.activeElement
  const inside = active !== null && dialog.contains(active)
  if (!inside && !caretAdrift()) return
  const nodes = tabbablesIn(dialog)
  const first = nodes[0]
  const last = nodes.at(-1)
  if (first === undefined || last === undefined) {
    event.preventDefault()
    dialog.focus()
  } else if (!inside) {
    event.preventDefault()
    ;(event.shiftKey ? last : first).focus()
  } else if (event.shiftKey && (active === first || active === dialog)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
}

/** The modal dock overlay's Tab loop — exactly as it was before dialogs existed. */
function trapPanelTab(event: KeyboardEvent, panel: HTMLElement | null) {
  const nodes = Array.from(panel?.querySelectorAll<HTMLElement>(focusableSelector) ?? [])
    .filter((el) => !el.closest('[hidden]'))
  const first = nodes[0]
  const last = nodes.at(-1)
  if (!first || !last) {
    event.preventDefault()
    panel?.focus()
  } else if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (document.activeElement === last || !panel?.contains(document.activeElement))) {
    event.preventDefault()
    first.focus()
  }
}

/** An exit copy armed for the commit about to change the dialog layer (armExitCopy): the still copy, where the
 *  dialog stood (a pop lays it there, §3.2), and whether its page's close was a save resolving (2026-12-09 dialog
 *  polish spec §6.1) — with, for that beat, the dialog as the save began (`submitted`, review B). */
interface ArmedCopy extends DialogSnapshot {
  place: StackPlace
  beat: boolean
  submitted: DialogSnapshot | null
}

/** A stacked dialog's outgoing copy (spec §3.2), laid where it stood while it slides away. */
interface StackCopy extends DialogSnapshot {
  place: StackPlace
  leave: StackMove
}

/** The dialog layer's exit copy on screen. `phase`: held still for the success beat, then the fade every exit has.
 *  `held`: a copy that played the beat, whose layer takes a press for as long as it stands — the press skips the
 *  beat, and never reaches the page under it. */
interface DialogGhost extends DialogSnapshot {
  phase: GhostPhase
  held: boolean
}

/** The beat ended early — a press, Escape, a navigation (spec §6.1) — or on time: the fade starts now, or, under
 *  reduced motion, where nothing fades, the copy goes. A ghost already fading is left as it is. */
function endBeat(ghost: DialogGhost | null): DialogGhost | null {
  if (ghost === null || ghost.phase !== 'beat') return ghost
  return prefersReducedMotion() ? null : { ...ghost, phase: 'fade' }
}

/** `backClosesDialogs`: the browser's Back closes the top dialog (2026-12-09 dialog polish spec §4.3,
 *  D36). The app's provider, inside its BrowserRouter, opts in; one a test renders under a MemoryRouter,
 *  or with no router, leaves history alone. */
export default function DetailPanelProvider({ children, backClosesDialogs = false }: { children: ReactNode; backClosesDialogs?: boolean }) {
  const [stack, setStack] = useState<DetailPanelRequest[]>([])
  // The LIVE stack: every mutation writes it at once, before React renders (review decision 2).
  const stackRef = useRef<DetailPanelRequest[]>([])
  const [desiredMode, setDesiredMode] = useState<DetailPanelMode>(() => readStoredMode() ?? 'dock')
  // null = nothing stored and nothing dragged yet: the width follows the viewport.
  const [preferredWidth, setPreferredWidth] = useState<number | null>(readStoredWidth)
  const [viewport, setViewport] = useState(() => typeof window === 'undefined' ? 1600 : window.innerWidth)
  const [dragging, setDragging] = useState(false)
  // The dock's exit ghost (spec §2.2): the last dock request stays painted, inert, for one --t-fast
  // beat after the dock empties. Null in engines without Web Animations (jsdom), where the unmount is at once.
  const [leaving, setLeaving] = useState<{ request: DetailPanelRequest; mode: DetailPanelMode } | null>(null)
  // The dialog layer's exit copy: a still snapshot of the dialog that closed (dialog/snapshot.ts), holding its
  // success beat first when its page's save closed it (dialog/successBeat.ts).
  const [dialogGhost, setDialogGhost] = useState<DialogGhost | null>(null)
  // Stacked dialogs slide sideways (dialog/stackCopy.ts): the outgoing top's copy, and the dialog that came on
  // top by that push or pop, whose section enters from the other side for as long as it stays on top.
  const [stackCopy, setStackCopy] = useState<StackCopy | null>(null)
  const [entered, setEntered] = useState<{ id: string; move: StackMove } | null>(null)
  // Where a closed keepMounted <Dialog> parks its content (dialog/dialogHolder.ts): one hidden div
  // under <body>, attached for the provider's lifetime.
  const [holder] = useState(() => {
    const element = document.createElement('div')
    element.className = 'dialog-holder'
    element.hidden = true
    return element
  })
  const modeRef = useRef<DetailPanelMode>('dock')
  const panelRef = useRef<HTMLElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  // The top dialog's body, and the one wrapper inside it that dialog/geometry.ts measures.
  const dialogBodyRef = useRef<HTMLDivElement>(null)
  const dialogContentRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const dockLayerRef = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<Exclude<ReturnTarget, undefined>>(null)
  const dialogFocus = useRef<DialogFocus | null>(null)
  // The dialog last on top: a dialog that newly reaches the top takes the caret once.
  const shownDialog = useRef<string | null>(null)
  // A copy of the dialog on screen, taken when the reader put the whole layer away but a page has
  // the last word on part of it (armExitCopy).
  const exitCopy = useRef<ArmedCopy | null>(null)
  // The ghost is holding its success beat: Escape ends it (the keydown listener reads this).
  const beating = useRef(false)
  // The press began on the backdrop (M13): only a press that begins AND ends there closes.
  const backdropPress = useRef(false)
  // The press under way began while a question was open — ours, or any bubble over the dialog — or a popover
  // (usePopoverDismiss): it is that question's answer, or that popover's close, and its click is no press on the
  // header's ‹ or × either.
  const pressAnswered = useRef(false)
  // Of those, the press that answered a question: the answer puts the caret somewhere (confirm's return to its
  // anchor, Keep editing's to the field), and the press must not move it again. A popover's close moves no caret.
  const pressAnsweredQuestion = useRef(false)
  // "Discard your changes?" is open (2026-12-09 dialog polish spec D35, dialog/discard.ts): a close asked
  // now does nothing more, and a press that begins now answers the question — it is no press on the dim.
  const questionOpen = useRef(false)
  // The dialog's ×: the question stands beside it.
  const closeRef = useRef<HTMLButtonElement>(null)
  // Where the caret last stood in the top dialog's body: Keep editing hands it back there (D35), though
  // a press on the × or the ‹ has moved it onto that button by then.
  const bodyCaret = useRef<BodyCaret | null>(null)
  const confirm = useConfirm()
  // Any question open over the dialog — ours, or one its content asked (a delete's, a year's discard).
  const confirmAsking = useConfirmAsking()
  const releaseScroll = useRef<(() => void) | null>(null)
  const dragRef = useRef<{ x: number; width: number } | null>(null)
  const readingOrigin = useRef<DetailPanelMode>('dock')
  const titleId = useId()
  const dialogTitleId = useId()
  const dialogSubtitleId = useId()
  const docks = stack.filter(isDock)
  const dialogs = stack.filter(isDialog)
  // The dock shows its top-most entry; the dialog layer shows ITS top-most entry (spec §3.1).
  const active = docks.at(-1)
  const previous = docks.at(-2)
  const dialog = dialogs.at(-1)
  const dialogBelow = dialogs.at(-2)
  const { width, maxWidth, canDock } = panelGeometry(viewport, preferredWidth ?? defaultPanelWidth(viewport), desiredMode)
  // The same fallback panelGeometry applies, spelled out on primitives: the API's memo reads it, and the
  // compiler cannot see that a field of panelGeometry's object never changes after this line.
  const mode: DetailPanelMode = desiredMode === 'dock' && !canDock ? 'overlay' : desiredMode
  // The live companions beside a dialog (D43, dialog/companion.ts), and what applyLayers holds inert around them.
  const companions = useRef(new Set<HTMLElement>())
  const heldInert = useRef<HTMLElement[]>([])

  // Back closes the top dialog (2026-12-09 dialog polish spec §4.3, D36): the open layer owns one history
  // entry. Made in the first render, because a <Dialog> open on mount arms it from its own layout effect,
  // before any effect of the provider runs; it hears pops from the attach effect below stepDialogBack,
  // and is on only with backClosesDialogs, whose tracker (rendered below) tells it the router's location.
  const [dialogHistory] = useState(createDialogHistory)

  /** Under a dialog the page and the dock are inert and the document does not scroll (spec §2.2,
   *  D7) by the keyboard or touch: that lock stays, and only a wheel over the dim scrolls the page, by script
   *  (2026-12-09 dialog polish D31, dialog/wheelThrough.ts). Under a modal dock overlay the page is inert.
   *  Imperative, never a React prop (plan decision 4, review decision 2): a close lets go of all of it in the
   *  same call that empties the layer — before React re-renders, before any onClose runs — so a page that
   *  moves the caret in its onClose lands it. Every re-assertion reads the live stack. */
  const applyLayers = useCallback((next: DetailPanelRequest[]) => {
    const dialogUp = next.some(isDialog)
    const dockTop = next.filter(isDock).at(-1)
    const dockModal = dockTop !== undefined && modeRef.current !== 'dock' && dockTop.modal !== false
    // D43: under a dialog, a live companion stays live — everything beside it is inert instead (dialog/companion.ts).
    heldInert.current = inertPage(contentRef.current, dialogUp || dockModal, dialogUp ? companions.current : NO_COMPANIONS, heldInert.current)
    dockLayerRef.current?.toggleAttribute('inert', dialogUp)
    if (dialogUp && releaseScroll.current === null) releaseScroll.current = lockDocumentScroll()
    if (!dialogUp && releaseScroll.current !== null) {
      releaseScroll.current()
      releaseScroll.current = null
    }

    // The layer's history entry (§4.3): armed when it fills, stepped back over once it has emptied.
    if (dialogUp) dialogHistory.arm()
    else dialogHistory.release()
  }, [dialogHistory])
  // A companion registers as it mounts live and unregisters as it goes or folds; either re-applies the layers.
  const registerCompanion = useCallback<RegisterDialogCompanion>((element) => {
    companions.current.add(element)
    applyLayers(stackRef.current)
    return () => {
      companions.current.delete(element)
      // The caret in it goes to the top dialog, never to <body> behind the dim (D43, dialog/companion.ts).
      if (stackRef.current.some(isDialog)) keepCaretInDialog(element, dialogRef.current)
      applyLayers(stackRef.current)
    }
  }, [applyLayers])

  const commit = useCallback((next: DetailPanelRequest[]) => {
    // A caret intent waits for ITS commit. A later change that leaves the dialogs as they were (an
    // update, a busy flag) carries it along; one that changes them (a dialog opening) overrules it.
    const pending = dialogFocus.current
    if (pending !== null && pending.stack !== next) {
      dialogFocus.current = sameDialogs(pending.stack, next) ? { ...pending, stack: next } : null
    }
    stackRef.current = next
    setStack(next)
    // A surface that comes back during its layer's exit beat replaces the ghost; it never stacks under one.
    if (next.some(isDock)) setLeaving(null)
    if (next.some(isDialog)) setDialogGhost(null)
    applyLayers(next)
  }, [applyLayers])

  /** Arm the dock's exit ghost for `last`. Gated on Web Animations because that is what separates a CSS
   *  animation engine from jsdom: without it the ghost would never hear animationend and would sit
   *  for the whole fallback timer in every unit test. Gated on reduce too: the motion block is
   *  no-preference only, so there would be no detail-panel-out to play and an opaque, inert ghost
   *  would just cover the reflowed page until the fallback timer fired. Reads the mode through a ref
   *  so `close` keeps its identity — MetricInfoButton closes its receipt on unmount through `close`,
   *  and a new identity per mode change would close panels by accident. */
  const beginExit = useCallback((last: DetailPanelRequest) => {
    if (typeof panelRef.current?.animate !== 'function' || prefersReducedMotion()) return
    setLeaving({ request: last, mode: modeRef.current })
  }, [])

  /** The reader put the whole dialog layer away, but a page-owned entry in it leaves only when its page
   *  answers (I5): copy the dialog on screen NOW, before the provider-owned entries go and uncover
   *  another one, so the exit fades what the reader closed. Good for the page's immediate answer
   *  only: a page that declines, or answers later, gets a copy of what is on screen then. A <Dialog>
   *  its page closes asks for one too (DialogExitContext), before that commit changes the DOM (I-1) —
   *  saying whether its save just resolved (`beat`, 2026-12-09 dialog polish spec §6.1), and handing over the
   *  copy it took as that save began (`submitted`, review B): the beat's stage, set where the dialog stands now.
   *  Under reduced motion nothing fades, so only a beat's copy is kept: it is shown still for the beat. */
  const armExitCopy = useCallback((options?: DialogExitOptions) => {
    const element = dialogRef.current
    const beat = options?.beat === true
    if (element === null || typeof element.animate !== 'function' || (prefersReducedMotion() && !beat)) return
    const submitted = beat ? options?.submitted ?? null : null
    if (submitted !== null) placeLike(submitted.node, element)
    // Measured now too: by the time the entry closes, its page's content may already be gone from it.
    const copy: ArmedCopy = { ...snapshotDialog(element), place: placeOf(element), beat, submitted }
    exitCopy.current = copy
    window.setTimeout(() => {
      if (exitCopy.current === copy) exitCopy.current = null
    }, 0)
  }, [])

  /** The dialog layer empties: fade its copy (dialog/snapshot.ts), taken NOW — before the commit that
   *  removes the dialog — under the dock ghost's gates. Back never empties it: the dialog below takes
   *  the closing one's place. A copy armed by a save that closed its dialog holds its success beat first
   *  (dialog/successBeat.ts), on the form as the reader submitted it when its <Dialog> copied one as the save
   *  began, else on the closing copy — unless it has no busy Save to say it, when the closing copy simply
   *  fades, or under reduced motion is not shown at all. */
  const beginDialogExit = useCallback(() => {
    const armed = exitCopy.current
    exitCopy.current = null
    if (armed !== null) {
      const submitted = armed.beat && armed.submitted !== null && stageSuccess(armed.submitted.node) !== null ? armed.submitted : null
      const held = submitted !== null || (armed.beat && stageSuccess(armed.node) !== null)
      if (!held && prefersReducedMotion()) return
      const stage = submitted ?? armed
      setDialogGhost({ key: stage.key, node: stage.node, restoreScroll: stage.restoreScroll, phase: held ? 'beat' : 'fade', held })
      return
    }
    const element = dialogRef.current
    if (element === null || typeof element.animate !== 'function' || prefersReducedMotion()) return
    setDialogGhost({ ...snapshotDialog(element), phase: 'fade', held: false })
  }, [])

  /** The top changes and dialogs remain (2026-12-09 dialog polish spec §3.2): the outgoing dialog's copy slides
   *  out one way — left for a push, right for a pop — as `entering` comes in from the other. Copied NOW, before
   *  the commit that changes the top; a pop its page made brings the copy its <Dialog> armed before that commit
   *  touched the DOM (I-1), left armed — the same commit may yet empty the layer, and the exit fades it then. A
   *  slide never plays a beat: a save that closes onto the dialog below slides back (§6.1). Under reduced motion,
   *  or without Web Animations, the swap is instant, as it was. */
  const beginStackSlide = useCallback((move: StackMove, entering: string) => {
    const element = dialogRef.current
    if (element === null || typeof element.animate !== 'function' || prefersReducedMotion()) return
    const copy = (move === 'pop' ? exitCopy.current : null) ?? { ...snapshotDialog(element), place: placeOf(element) }
    setStackCopy({ key: copy.key, node: copy.node, restoreScroll: copy.restoreScroll, place: copy.place, leave: move })
    setEntered({ id: entering, move })
  }, [])

  /** Commit `next`, with everything the entries it drops set off — the dialog layer's caret return (I1)
   *  and exit copy or stacked slide, the dock's ghost, focus return and hold — but no onClose: callers decide
   *  whose runs. */
  const settle = useCallback((next: DetailPanelRequest[]) => {
    const current = stackRef.current
    const staying = new Set(next.map((entry) => entry.id))
    const dialogsBefore = current.filter(isDialog)
    const top = dialogsBefore.at(-1)
    if (top !== undefined && !staying.has(top.id)) {
      const to = dialogsBefore.filter((entry) => !staying.has(entry.id)).map((entry) => entry.returnTo)
      dialogFocus.current = { to, stack: next }
      const below = next.filter(isDialog).at(-1)
      if (below !== undefined) beginStackSlide('pop', below.id)
      else {
        beginDialogExit()
        // The layer empties: a slide still under way goes with it.
        setStackCopy(null)
        setEntered(null)
      }
    }
    const docksBefore = current.filter(isDock)
    if (docksBefore.length > 0 && !next.some(isDock)) {
      returnFocus.current = docksBefore[0].returnTo ?? null
      beginExit(docksBefore[docksBefore.length - 1])
      // The dock lets go and the page widens back: hold the anchor through that reflow too.
      if (modeRef.current === 'dock') holdAnchor(docksBefore.find((entry) => entry.anchor)?.anchor)
    }
    commit(next)
  }, [beginDialogExit, beginExit, beginStackSlide, commit])

  /** Put these dialog entries away at the reader's word — ×, Escape, the backdrop, Back — or for
   *  close() with no id (I3, I5). A provider-owned entry leaves now; a page-owned one (`controlled`) is
   *  only asked: its onClose runs and it leaves when its page sets open false. Each onClose runs, top
   *  first, after the commit — so the page is live again when they do. */
  const dismissDialogs = useCallback((asked: DetailPanelRequest[]) => {
    if (asked.length === 0) return
    const current = stackRef.current
    if (asked.length === current.filter(isDialog).length && asked.some((entry) => entry.controlled === true)) armExitCopy()
    const leaving = new Set(asked.filter((entry) => entry.controlled !== true))
    if (leaving.size > 0) settle(current.filter((entry) => !leaving.has(entry)))
    for (const entry of [...asked].reverse()) entry.onClose?.()
  }, [armExitCopy, settle])

  const open = useCallback((request: DetailPanelRequest) => {
    let current = stackRef.current
    const focused = focusedElement()
    // An id that changes layers starts over in its new one.
    const moved = current.find((entry) => entry.id === request.id && isDock(entry) !== isDock(request))
    if (moved !== undefined) current = current.filter((entry) => entry !== moved)
    if (isDock(request)) {
      const dialogsNow = current.filter(isDialog)
      const dockEntries = current.filter(isDock)
      const index = dockEntries.findIndex((entry) => entry.id === request.id)
      let docksNext: DetailPanelRequest[]
      let discarded: DetailPanelRequest[] = []
      if (index !== -1) {
        // Reopening an existing surface updates it and returns to it, never duplicates it.
        discarded = dockEntries.slice(index + 1)
        docksNext = [...dockEntries.slice(0, index), { ...dockEntries[index], ...request, returnTo: dockEntries[index].returnTo }]
      } else {
        // A dock opening on an empty dock layer narrows the page under the reader: hold the element
        // the request names (the drilled chart) where it is, measured before this commit moves it.
        if (dockEntries.length === 0 && modeRef.current === 'dock') holdAnchor(request.anchor)
        // A caret inside a dialog leaves with it: the dock hands back to where the dialogs began.
        const fallback = dialogsNow.length > 0 ? dialogsNow[0].returnTo ?? null : focused
        docksNext = [...dockEntries, { ...request, returnTo: orElse(request.returnTo, fallback) }]
      }
      // Opening the dock puts every dialog away first (spec §3.1): "Explain selection" is pressed
      // inside a dialog, and the assistant opens beside the page. It is the reader's word, as × is:
      // a page-owned dialog is asked, and stays over the dock until its page lets it go (I5).
      const kept = dialogsNow.filter((entry) => entry.controlled === true)
      if (kept.length > 0) armExitCopy()
      settle([...docksNext, ...kept])
      for (const entry of [...discarded, ...dialogsNow].reverse()) entry.onClose?.()
      return
    }
    const existing = current.findIndex((entry) => entry.id === request.id)
    if (existing !== -1) {
      // Reopening an existing dialog updates it and returns to it, never duplicates it. Every entry
      // above it is put away, each one's onClose running, top first (I3): a provider-owned one leaves
      // now; a page-owned one is only asked (I5, review M-4) and stays over it until its page lets it
      // go — as it stays over a dock that opens.
      const entry = current[existing]
      const above = current.slice(existing + 1)
      const kept = above.filter((item) => item.controlled === true)
      const next = [...current.slice(0, existing), { ...entry, ...request, returnTo: entry.returnTo }, ...kept]
      if (kept.length === above.length) commit(next)
      else settle(next)
      for (const closed of [...above].reverse()) closed.onClose?.()
      return
    }
    // A dialog over another: the one it covers slides out as it comes in (spec §3.2).
    if (current.some(isDialog)) beginStackSlide('push', request.id)
    commit([...current, { ...request, returnTo: orElse(request.returnTo, focused) }])
  }, [armExitCopy, beginStackSlide, commit, settle])

  const update = useCallback((id: string, request: Partial<Omit<DetailPanelRequest, 'id'>>) => {
    const current = stackRef.current
    const index = current.findIndex((entry) => entry.id === id)
    if (index === -1) return
    const next = [...current]
    next[index] = { ...next[index], ...request }
    commit(next)
  }, [commit])

  /** "Close details" in the dock, and Escape there: the whole dock, as before dialogs existed. */
  const closeDock = useCallback(() => {
    const current = stackRef.current
    const closing = current.filter(isDock)
    if (closing.length === 0) return
    settle(current.filter(isDialog))
    closing.forEach((entry) => entry.onClose?.())
  }, [settle])

  const close = useCallback((id?: string) => {
    const current = stackRef.current
    if (id === undefined) {
      // No id: the dialog layer only, top first; the dock stays (I3). A source link in an evidence
      // dialog over the assistant puts the dialog away and keeps the conversation.
      dismissDialogs(current.filter(isDialog))
      return
    }
    const entry = current.find((item) => item.id === id)
    if (entry === undefined) return
    settle(current.filter((item) => item !== entry))
    // A page-owned entry closed by its own page: onClose is for the provider's closes (spec §3.2).
    if (entry.controlled !== true) entry.onClose?.()
  }, [dismissDialogs, settle])

  const back = useCallback(() => {
    const current = stackRef.current
    const dialogsNow = current.filter(isDialog)
    if (dialogsNow.length > 0) {
      if (dialogsNow.length > 1) dismissDialogs([dialogsNow[dialogsNow.length - 1]])
      return
    }
    const docksNow = current.filter(isDock)
    if (docksNow.length < 2) return
    const last = docksNow[docksNow.length - 1]
    settle(current.filter((entry) => entry !== last))
    last.onClose?.()
  }, [dismissDialogs, settle])

  /** Escape and the backdrop (spec §2.2): back one dialog if two are stacked, otherwise close the top one.
   *  Asks nothing: the reader's word reaches it through readerStepBack. */
  const stepDialogBack = useCallback(() => {
    const dialogsNow = stackRef.current.filter(isDialog)
    if (dialogsNow.length > 1) back()
    else dismissDialogs(dialogsNow)
  }, [back, dismissDialogs])

  /** The reader's closes (2026-12-09 dialog polish spec §4.2, D35): each asks "Discard your changes?"
   *  first when what it would put away is unsaved (dialog/discard.ts). close(), back() and stepDialogBack()
   *  stay as they are for programmatic callers, which never ask. The × puts the whole layer away, and
   *  asks once if any dialog in it is unsaved. */
  const readerClose = useCallback(() => {
    const dialogsNow = stackRef.current.filter(isDialog)
    closeAtReadersWord(questionOpen, confirm, closeRef.current ?? dialogRef.current, dialogsNow, () => close(), caretToKeep(bodyCaret.current, dialogsNow.at(-1)?.id))
  }, [confirm, close])
  /** Escape, the dim, the header's Back and the browser's Back (§4.3): one level, as stepDialogBack does —
   *  asking first when the top dialog is unsaved. */
  const readerStepBack = useCallback(() => {
    const dialogsNow = stackRef.current.filter(isDialog)
    closeAtReadersWord(questionOpen, confirm, closeRef.current ?? dialogRef.current, dialogsNow.slice(-1), stepDialogBack, caretToKeep(bodyCaret.current, dialogsNow.at(-1)?.id))
  }, [confirm, stepDialogBack])
  // A browser Back off the dialog entry is the reader's word, as Escape is (§4.3 step 3): one level back, asking
  // "Discard your changes?" first when the top dialog is unsaved (D35). The layer stays open while it asks, so the
  // swallowed pop's entry is taken back; Discard closes it and the entry is released. While any question is open —
  // ours, or one the dialog's content asked ("Delete 2025…") — a Back closes nothing: the question is answered in its
  // bubble. A busy top dialog only swallows it (§4.4). A layout effect, so StrictMode's rehearsal detaches and
  // attaches again.
  useLayoutEffect(() => dialogHistory.attach({
    onBack: () => {
      if (!confirmAsking()) readerStepBack()
    },
    hasDialogs: () => stackRef.current.some(isDialog),
    topBusy: () => stackRef.current.filter(isDialog).at(-1)?.busy === true,
  }), [dialogHistory, confirmAsking, readerStepBack])

  const closeFromBackdrop = () => {
    const pressed = backdropPress.current
    backdropPress.current = false
    const top = stackRef.current.filter(isDialog).at(-1)
    // Only a press that began on the backdrop counts (M13): a drag out of a field that ends on the scrim
    // is no close, nor is a press that answered a question — ours (D35) or any other bubble over the
    // dialog, as a press outside it answers it. Forms close from it too (D33,
    // replacing D6), asking first when they would lose what was typed; a dialog that must never close
    // this way may still say so (closeOnBackdrop false), and none does.
    if (!pressed || top === undefined || top.busy === true || top.closeOnBackdrop === false) return
    readerStepBack()
  }

  /** A click on the header's ‹ or × that ends a press begun while a question was open: that press was
   *  the question's answer and nothing more — the ‹ answered "Discard your changes?" on its pointerdown and
   *  asked it again on its click, a flicker. A keyboard's click (detail 0) is always the reader's word. */
  const pressWasAnswer = (event: ReactMouseEvent<HTMLButtonElement>) => event.detail > 0 && pressAnswered.current
  /** A press that answered a question moves no caret either: its mousedown would take it off Keep editing (the
   *  × is the question's anchor, so a press on it leaves the question open) or off the field Keep editing handed
   *  it back to (the ‹). A press that only closed a popover keeps the browser's default: the popover moves no
   *  caret as it closes, and the caret would fall to <body>, out of the dialog. */
  const keepCaretOnAnswer = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (pressAnsweredQuestion.current) event.preventDefault()
  }

  /** The ×'s close (readerClose), asked from outside the layer — a link in the guide's companion (§8.2) — and then
   *  what it was asked for. */
  const closeDialogsForReader = useCallback((then: () => void) => {
    const dialogsNow = stackRef.current.filter(isDialog)
    if (dialogsNow.length === 0) {
      then()
      return
    }
    // The × is quiet while the top dialog's work is in flight (§4.4): so is this.
    if (dialogsNow.at(-1)?.busy === true) return
    closeAtReadersWord(questionOpen, confirm, closeRef.current ?? dialogRef.current, dialogsNow, () => {
      close()
      then()
    }, caretToKeep(bodyCaret.current, dialogsNow.at(-1)?.id))
  }, [confirm, close])

  /** Persisted on change, not on mount: a reader who never touched the control keeps following the
   *  default (and the viewport-derived width) on every visit. */
  const setMode = useCallback((next: DetailPanelMode) => {
    setDesiredMode(next)
    writeStored(MODE_STORAGE_KEY, next)
  }, [])

  const resizeTo = (next: number) => {
    const clamped = Math.max(MIN_WIDTH, Math.min(maxWidth, next))
    setPreferredWidth(clamped)
    writeStored(WIDTH_STORAGE_KEY, String(Math.round(clamped)))
  }

  const chooseMode = (next: DetailPanelMode) => {
    if (next !== 'expanded') {
      setMode(next)
      return
    }
    // The reading-mode option is a toggle: pressed again, it returns to the mode it came from.
    if (mode === 'expanded') {
      setMode(readingOrigin.current)
      return
    }
    readingOrigin.current = desiredMode
    setMode('expanded')
  }

  useEffect(() => {
    const measure = () => setViewport(window.innerWidth)
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  // An insertion effect (review M-3): the holder is under <body> before any layout effect of the tree it
  // wraps runs, so a keepMounted <Dialog>'s content is in the document from its first layout effect, on
  // the app's first render too; and StrictMode's rehearsal never takes it out.
  useInsertionEffect(() => {
    document.body.appendChild(holder)
    return () => holder.remove()
  }, [holder])

  // After every commit: the layers' modality from the LIVE stack, then the dialog layer's caret.
  useLayoutEffect(() => {
    // The mode the panel is in, for the callbacks above (beginExit, holdAnchor, applyLayers).
    modeRef.current = mode
    applyLayers(stackRef.current)
    // Any page answer to the onClose calls has had its commit (its <Dialog>'s effect runs before this one).
    exitCopy.current = null
    const intent = dialogFocus.current
    if (intent !== null && intent.stack !== stack) return
    dialogFocus.current = null
    const top = stack.filter(isDialog).at(-1)
    const element = dialogRef.current
    const fresh = top !== undefined && top.id !== shownDialog.current
    shownDialog.current = top?.id ?? null
    if (intent !== null) {
      // A top dialog left (I1): the caret goes back where it began — unless it already rests somewhere
      // live outside the dialog layer (a page that moved it on in its onClose keeps it).
      if (caretSettledOutside()) return
      const target = intent.to.map(resolveReturn).find((candidate) => candidate !== null && canTakeCaret(candidate))
      if (target) {
        target.focus({ preventScroll: true })
        // The page may have scrolled under the dialog, or a save reflowed it: the caret's place is
        // brought into view, by the least distance (2026-12-09 dialog polish D32).
        bringIntoView(target)
      } else if (top !== undefined && element !== null) element.focus({ preventScroll: true })
      return
    }
    // A dialog newly on top focuses itself (tabIndex -1) — unless its content already took the caret
    // on mount (spec §2.2 "Opening focus"; review decision 4a).
    if (fresh && element !== null && !element.contains(document.activeElement)) element.focus({ preventScroll: true })
  })

  // The frame (2026-12-09 dialog polish §1): the dialog on top is placed, glides and shows its scroll
  // shadows by script (dialog/geometry.ts) — attached afresh each time a different dialog reaches the top,
  // before the first paint. The section is keyed by entry, so one that returns to the top is new again.
  const topDialogId = dialog?.id
  useLayoutEffect(() => {
    const section = dialogRef.current
    const content = dialogContentRef.current
    const body = dialogBodyRef.current
    const layer = section?.closest<HTMLElement>('.dialog-layer') ?? null
    if (topDialogId === undefined || section === null || content === null || body === null || layer === null) return
    return attachDialogGeometry({ section, content, body, layer })
  }, [topDialogId])

  // Unmounted with a dialog open: the document scrolls again.
  useEffect(() => () => applyLayers([]), [applyLayers])

  const dockId = active?.id ?? null
  useLayoutEffect(() => {
    // The dock hands the caret back unconditionally, as it always has — once the commit that removes
    // it has released the inert page (restoring focus in close() itself would fail in a real browser).
    if (dockId !== null || returnFocus.current === null) return
    const target = resolveReturn(returnFocus.current)
    returnFocus.current = null
    if (target !== null && target.isConnected && !stackRef.current.some(isDialog)) target.focus({ preventScroll: true })
  }, [dockId])

  // Modal = the page is taken hostage: backdrop, aria-modal, inert, Tab trap. Never in dock mode,
  // and never for a request that asked not to be (the assistant).
  const modal = active !== undefined && mode !== 'dock' && active.modal !== false

  useEffect(() => {
    // Never under a dialog: the dock is inert there, and the caret belongs to the dialog.
    if (dockId === null || stackRef.current.some(isDialog)) return
    panelRef.current?.focus({ preventScroll: true })
  }, [dockId, modal])

  // One listener for the provider's lifetime, reading the live stack.
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      // A control inside already handled it — a native select, a confirm question (spec §2.2) — or the
      // key belongs to an IME that is composing: its Escape closes the candidate list (review I-4).
      if (event.defaultPrevented || event.isComposing) return
      const current = stackRef.current
      const dialogsNow = current.filter(isDialog)
      if (dialogsNow.length > 0) {
        if (event.key === 'Escape') {
          // The key is the dialog's even while its work holds it: claimed, and nothing closes. Otherwise
          // the reader's word, through the question when the top dialog is unsaved (D35).
          event.preventDefault()
          if (dialogsNow[dialogsNow.length - 1].busy !== true) readerStepBack()
        } else if (event.key === 'Tab' && dialogRef.current !== null) {
          trapDialogTab(event, dialogRef.current)
        }
        return
      }
      // A closed dialog's success beat still on screen (2026-12-09 dialog polish spec §6.1): Escape ends it, and
      // is claimed — it does not also close the dock.
      if (event.key === 'Escape' && beating.current) {
        event.preventDefault()
        setDialogGhost(endBeat)
        return
      }
      const dockTop = current.at(-1)
      if (dockTop === undefined) return
      if (event.key === 'Escape') {
        event.preventDefault()
        // One level at a time (design §5.1): evidence opened from a conversation returns to it.
        if (current.length > 1) back()
        else closeDock()
        return
      }
      if (event.key === 'Tab' && modeRef.current !== 'dock' && dockTop.modal !== false) trapPanelTab(event, panelRef.current)
    }
    document.addEventListener('keydown', keyboard)
    return () => document.removeEventListener('keydown', keyboard)
  }, [back, closeDock, readerStepBack])

  // Where the caret comes to rest in the top dialog's body, for Keep editing (D35). Native, on the
  // document: a page's dialog content is portaled in, so React's focus events bubble to the page, never
  // through this provider.
  useEffect(() => {
    const noteCaret = (event: FocusEvent) => {
      const top = stackRef.current.filter(isDialog).at(-1)
      if (top !== undefined) noteBodyCaret(bodyCaret, event.target, top.id)
    }
    document.addEventListener('focusin', noteCaret, true)
    return () => document.removeEventListener('focusin', noteCaret, true)
  }, [])

  // The assistant launcher sits BESIDE a dock, not under it (spec §2.2): assistant.css reads this.
  useEffect(() => {
    document.documentElement.style.setProperty('--dock-width', dockId !== null && mode === 'dock' ? `${Math.round(width)}px` : '0px')
  }, [dockId, mode, width])
  useEffect(() => () => { document.documentElement.style.removeProperty('--dock-width') }, [])

  // `reduce` zeroes --t-fast, and a 0ms animation may never report animationend: the timers are the
  // guarantee that no reader is ever stranded behind a ghost (spec §16).
  useEffect(() => {
    if (leaving === null) return
    const timer = window.setTimeout(() => setLeaving(null), MOTION_MS.fast + 50)
    return () => window.clearTimeout(timer)
  }, [leaving])
  // A ghost's success beat holds for MOTION_MS.beat, then fades like any exit (or, under reduced motion, goes):
  // beat + fast + 50 in all, and a skip starts the fade's own timer at once.
  useEffect(() => {
    if (dialogGhost === null) return
    const timer = dialogGhost.phase === 'beat'
      ? window.setTimeout(() => setDialogGhost(endBeat), MOTION_MS.beat)
      : window.setTimeout(() => setDialogGhost(null), MOTION_MS.fast + 50)
    return () => window.clearTimeout(timer)
  }, [dialogGhost])
  // A stacked slide's copy goes on its animationend, or on this timer (the ghost's rule, spec §3.2).
  useEffect(() => {
    if (stackCopy === null) return
    const timer = window.setTimeout(() => setStackCopy(null), MOTION_MS.glide + 50)
    return () => window.clearTimeout(timer)
  }, [stackCopy])

  // The beat, as the keydown listener reads it; and a navigation (Back, Forward) ends it. Bubble phase on purpose:
  // the dialog history's own pops (spec §4.3) are swallowed in the capture phase and never reach it.
  const holdingBeat = dialogGhost?.phase === 'beat'
  useLayoutEffect(() => {
    beating.current = holdingBeat
  }, [holdingBeat])
  useEffect(() => {
    if (!holdingBeat) return
    const end = () => setDialogGhost(endBeat)
    window.addEventListener('popstate', end)
    return () => window.removeEventListener('popstate', end)
  }, [holdingBeat])
  // So does a push or a replace to another page (§6.1, D38), which fires no popstate: a companion link, the palette,
  // a page link reached by Tab. The router commits a location in a transition, after the close that armed the beat:
  // a save that navigated away (none does) would see its beat cut short as the new page commits.
  const endBeatOnPageChange = useCallback(() => {
    if (beating.current) setDialogGhost(endBeat)
  }, [])

  const activeId = dialog?.id ?? dockId
  const dialogOpen = dialog !== undefined
  const dialogShown = dialogOpen || dialogGhost !== null
  // Memoized (plan decision 9): <Dialog> calls `update` from an effect on its prop changes, and a
  // fresh object per provider render would re-render every consumer each time.
  const api = useMemo<DetailPanelApi>(
    () => ({ activeId, dialogOpen, dialogShown, dockId, mode, open, update, close, back, closeDialogsForReader, setMode }),
    [activeId, dialogOpen, dialogShown, dockId, mode, open, update, close, back, closeDialogsForReader, setMode],
  )
  const modeOptions: SegmentedOption<DetailPanelMode>[] = [
    iconOption('dock', MODE_TITLES.dock, <PanelRight size={14} aria-hidden="true" />, { disabled: !canDock, title: canDock ? MODE_TITLES.dock : DOCK_DISABLED_TITLE }),
    iconOption('overlay', MODE_TITLES.overlay, <Layers size={14} aria-hidden="true" />),
    mode === 'expanded'
      ? iconOption('expanded', EXIT_READING_TITLE, <Minimize2 size={14} aria-hidden="true" />)
      : iconOption('expanded', MODE_TITLES.expanded, <Maximize2 size={14} aria-hidden="true" />),
  ]
  const draggingClass = dragging ? ' is-dragging' : ''
  const dialogBusy = dialog?.busy === true
  const closeLabel = dialog?.closeLabel ?? CLOSE_LABEL

  return (
    <DetailPanelContext.Provider value={api}>
      <DialogHolderContext.Provider value={holder}><DialogExitContext.Provider value={armExitCopy}>
        {backClosesDialogs && <DialogHistoryTracker onLocation={dialogHistory.noteLocation} />}
        <PageChangeWatch onPageChange={endBeatOnPageChange} />
        <div ref={contentRef} className={`detail-layout-content${draggingClass}`} style={{ marginInlineEnd: active && mode === 'dock' ? width : 0 }}>
          <DialogCompanionContext.Provider value={registerCompanion}>{children}</DialogCompanionContext.Provider>
        </div>
        {active && createPortal(
          <div ref={dockLayerRef} className={`detail-panel-layer detail-panel-layer-${mode}${draggingClass}`}>
            {modal && <div className="detail-panel-backdrop" aria-hidden="true" onClick={closeDock} />}
            <aside
              ref={panelRef}
              className={`detail-panel detail-panel-${mode}`}
              style={{ '--dp-dock-w': `${width}px` } as CSSProperties}
              role="dialog"
              aria-modal={modal || undefined}
              aria-labelledby={titleId}
              tabIndex={-1}
            >
              <header className="detail-panel-header">
                <div className="detail-panel-heading">
                  <h2 id={titleId}>{active.title}</h2>
                  {active.subtitle && <p title={active.subtitle}>{active.subtitle}</p>}
                </div>
              </header>
              <div className="detail-panel-body">{active.content}</div>
              {/* DOM-after the body, CSS-placed in the header row (spec §4): Tab from the panel lands
                  on the content first; Back, the layout control, the request's actions, Close and the
                  resizer come after it. */}
              {previous !== undefined && (
                <div className="detail-panel-back">
                  <button type="button" className="detail-panel-icon-button" aria-label={`Back to ${previous.title}`} title={`Back to ${previous.title}`} onClick={back}>
                    <ChevronLeft size={14} aria-hidden="true" />
                  </button>
                </div>
              )}
              <div className="detail-panel-controls">
                <Segmented variant="toggle" size="sm" ariaLabel="Detail panel layout" value={mode} onChange={chooseMode} options={modeOptions} />
                {active.actions}
                {/* An icon-only close (2026-12-09 dialog polish D41): red on hover and focus; its tooltip names
                    Escape only while Escape does the same. With a level stacked, Escape steps back one. */}
                <button type="button" className="detail-panel-icon-button detail-panel-close" aria-label={CLOSE_LABEL} title={previous === undefined ? `${CLOSE_LABEL} · Esc` : CLOSE_LABEL} aria-keyshortcuts={previous === undefined ? 'Escape' : undefined} onClick={closeDock}>
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
              {mode !== 'expanded' && (
                <div
                  className="detail-panel-resizer"
                  role="separator"
                  aria-label="Resize detail panel"
                  aria-orientation="vertical"
                  aria-valuemin={MIN_WIDTH}
                  aria-valuemax={Math.round(maxWidth)}
                  aria-valuenow={Math.round(width)}
                  tabIndex={0}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return
                    dragRef.current = { x: event.clientX, width }
                    setDragging(true)
                    event.currentTarget.setPointerCapture?.(event.pointerId)
                    event.preventDefault()
                  }}
                  onPointerMove={(event) => {
                    if (!dragRef.current) return
                    resizeTo(dragRef.current.width + dragRef.current.x - event.clientX)
                  }}
                  onPointerUp={(event) => {
                    dragRef.current = null
                    setDragging(false)
                    event.currentTarget.releasePointerCapture?.(event.pointerId)
                  }}
                  onPointerCancel={() => { dragRef.current = null; setDragging(false) }}
                  onKeyDown={(event) => {
                    const next = event.key === 'ArrowLeft' ? width + 20 : event.key === 'ArrowRight' ? width - 20 : event.key === 'Home' ? MIN_WIDTH : event.key === 'End' ? maxWidth : null
                    if (next === null) return
                    event.preventDefault()
                    resizeTo(next)
                  }}
                />
              )}
            </aside>
          </div>, document.body,
        )}
        {active === undefined && leaving !== null && createPortal(
          <div className={`detail-panel-layer detail-panel-layer-${leaving.mode}`} aria-hidden="true">
            <aside
              className={`detail-panel detail-panel-${leaving.mode} is-leaving`}
              style={{ '--dp-dock-w': `${width}px` } as CSSProperties}
              inert
              onAnimationEnd={(event) => { if (event.target === event.currentTarget) setLeaving(null) }}
            >
              <header className="detail-panel-header">
                <div className="detail-panel-heading">
                  <h2>{leaving.request.title}</h2>
                  {leaving.request.subtitle && <p>{leaving.request.subtitle}</p>}
                </div>
              </header>
              <div className="detail-panel-body">{leaving.request.content}</div>
            </aside>
          </div>, document.body,
        )}
        {/* The dialog layer (spec §2.1): over the page and the dock (layer 17), under the palette,
            confirm questions and toasts. Only the top dialog renders; keyed by entry, so the one below
            comes back as itself — with its own entrance — when Back returns to it. */}
        {dialog !== undefined && createPortal(
          <div
            className="dialog-layer"
            onPointerDown={(event) => {
              // While a question is open — "Discard your changes?", or any bubble the dialog's content asked
              // ("Delete 2025…", a year's own discard) — the press answers it, and is never a press on the dim
              // nor on the header's ‹ or × (pressWasAnswer). So with a popover open (a reward condition): the press
              // closes it, as Escape does, and nothing more. Its own listener, on the document, runs after this one.
              const asked = questionOpen.current || confirmAsking()
              const answering = asked || popoverOpen()
              pressAnswered.current = answering
              pressAnsweredQuestion.current = asked
              backdropPress.current = (event.target as Element).classList.contains('dialog-backdrop') && !answering
            }}
            onClick={() => {
              backdropPress.current = false
              pressAnswered.current = false
              pressAnsweredQuestion.current = false
            }}
          >
            {/* A press on the scrim never moves the caret (round 3): a browser's mousedown on what cannot take
                it puts it on <body> — out of the field that Keep editing hands back to (D35), and out of
                the dialog layer, so the next Escape reached whatever lies under the dialog too. Only the
                mousedown: cancelling the pointerdown would suppress that very mousedown, the one event every
                browser lets cancel the focus change. The click still comes (M13) and closes where it may. */}
            {/* A wheel over the dim scrolls the page, by script, under the kept lock (2026-12-09 dialog polish D31). */}
            <div className="dialog-backdrop" aria-hidden="true" onMouseDown={(event) => event.preventDefault()} onClick={closeFromBackdrop} onWheel={wheelThrough} />
            {/* Stacked dialogs slide sideways (2026-12-09 dialog polish spec §3.2): the outgoing top's still copy,
                laid exactly where it stood, leaves to one side as the new top comes in from the other. Before the
                section, so the section paints over it; inert, aria-hidden, and it takes no press (dialog.css). */}
            {stackCopy !== null && (
              <div
                key={stackCopy.key}
                className="dialog-stack-copy"
                data-leave={stackCopy.leave}
                style={{ top: stackCopy.place.top, left: stackCopy.place.left, width: stackCopy.place.width, height: stackCopy.place.height }}
                aria-hidden="true"
                inert
                ref={(wrapper) => {
                  if (wrapper === null || stackCopy.node.parentNode === wrapper) return
                  asStackCopy(stackCopy.node)
                  wrapper.appendChild(stackCopy.node)
                  stackCopy.restoreScroll()
                }}
                onAnimationEnd={(event) => { if (event.target === event.currentTarget) setStackCopy(null) }}
              />
            )}
            {/* The subtitle describes the dialog (round 3): a screen reader reads it on open — the calendar
                day's "{n} events", a form's mode words. */}
            <section
              key={dialog.id}
              ref={dialogRef}
              className={`dialog dialog-${dialog.size ?? 'm'}`}
              role="dialog"
              aria-modal="true"
              aria-labelledby={dialogTitleId}
              aria-describedby={dialog.subtitle ? dialogSubtitleId : undefined}
              tabIndex={-1}
              data-enter={entered !== null && entered.id === dialog.id ? entered.move : undefined}
            >
              <header className="dialog-header">
                {dialogBelow !== undefined && (
                  <BusyButton type="button" className="dialog-icon-button" aria-label={`Back to ${dialogBelow.title}`} title={`Back to ${dialogBelow.title}`} inert={dialogBusy}
                    onMouseDown={keepCaretOnAnswer} onClick={(event) => { if (!pressWasAnswer(event)) readerStepBack() }}>
                    <ChevronLeft size={14} aria-hidden="true" />
                  </BusyButton>
                )}
                <div className="dialog-heading">
                  {/* The colour dot (2026-12-09 dialog polish D42): the colour the chart drew the element in. It
                      is decoration — aria-hidden, and empty — so the dialog's name is the title alone. */}
                  <h2 id={dialogTitleId} className="dialog-title">
                    {dialog.accent ? <span className="dialog-title-dot" aria-hidden="true" style={{ '--dot': dialog.accent } as CSSProperties} /> : null}
                    {dialog.title}
                  </h2>
                  {dialog.subtitle && <p id={dialogSubtitleId} className="dialog-subtitle">{dialog.subtitle}</p>}
                </div>
                {dialog.actions && <div className="dialog-actions">{dialog.actions}</div>}
                {/* Quiet while the entry's work is in flight, the house way (BusyButton): aria-disabled
                    and the press swallowed, never natively disabled — the caret it holds stays put. Its
                    tooltip names Escape (2026-12-09 dialog polish spec §7.2) only where Escape does what it
                    does: with a dialog below, Escape steps back to that one (§4.3) and the × still puts the
                    whole layer away. "Discard your changes?" stands beside it (D35). */}
                <BusyButton
                  ref={closeRef}
                  type="button"
                  className="dialog-icon-button dialog-close"
                  aria-label={closeLabel}
                  title={dialogBelow === undefined ? `${closeLabel} · Esc` : closeLabel}
                  aria-keyshortcuts={dialogBelow === undefined ? 'Escape' : undefined}
                  inert={dialogBusy}
                  onMouseDown={keepCaretOnAnswer}
                  onClick={(event) => { if (!pressWasAnswer(event)) readerClose() }}
                >
                  <X size={14} aria-hidden="true" />
                </BusyButton>
              </header>
              {/* The body scrolls; its one wrapper is what the frame measures (2026-12-09 dialog polish D30). */}
              <div ref={dialogBodyRef} className="dialog-body">
                <div ref={dialogContentRef} className="dialog-content">
                  <InDialogContext.Provider value={true}>{dialog.content}</InDialogContext.Provider>
                </div>
              </div>
            </section>
          </div>, document.body,
        )}
        {/* The exit copy. One that holds a success beat (2026-12-09 dialog polish spec §6.1) is no inert layer: it
            takes a press — which skips the beat and never reaches the page — and never the caret, which the
            provider has already returned (its mousedown is cancelled; the copy itself is inert). */}
        {dialog === undefined && dialogGhost !== null && createPortal(
          <div
            key={dialogGhost.key}
            className={`dialog-layer${dialogGhost.phase === 'fade' ? ' is-leaving' : ''}${dialogGhost.held ? ' is-beating' : ''}`}
            aria-hidden="true"
            inert={!dialogGhost.held}
            ref={(layer) => {
              if (layer === null) return
              showGhostPhase(dialogGhost.node, dialogGhost.phase)
              if (dialogGhost.node.parentNode === layer) return
              layer.appendChild(dialogGhost.node)
              dialogGhost.restoreScroll()
            }}
            onPointerDown={dialogGhost.phase === 'beat' ? () => setDialogGhost(endBeat) : undefined}
            onMouseDown={(event) => event.preventDefault()}
            onAnimationEnd={(event) => { if (event.target === dialogGhost.node) setDialogGhost(null) }}
          >
            <div className="dialog-backdrop" />
          </div>, document.body,
        )}
      </DialogExitContext.Provider></DialogHolderContext.Provider>
    </DetailPanelContext.Provider>
  )
}
