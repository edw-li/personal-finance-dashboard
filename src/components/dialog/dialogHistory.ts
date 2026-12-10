/**
 * Back closes the top dialog (2026-12-09 dialog polish spec §4.3, D36).
 *
 * A plain <BrowserRouter> has no blocker (useBlocker needs a data router), so an open dialog layer owns
 * one history entry of its own, the DIALOG ENTRY: the page's own URL and router state, one `idx` above
 * the page's entry. React Router never hears pushState, and its own push and replace read `idx` from
 * history.state (getUrlBasedHistory), so it numbers on from the dialog entry.
 *
 * - arm(): the layer filled. Push the dialog entry, once per layer: a dialog stacked on another arms
 *   nothing new.
 * - A pop from the dialog entry to the entry just below it is the reader's Back. It is swallowed: the
 *   module's popstate listener hears it before the router's (see below) and ends it with
 *   stopImmediatePropagation, so the router never sees it and the page never re-renders for it. The URL
 *   is carried down, and the top dialog is put away as Escape would (onBack), unless it is busy (§4.4). A
 *   layer still open then takes its entry back: each Back steps one level, and a dialog that declined to
 *   close keeps its entry.
 * - release(): the layer emptied another way (×, Escape, the dim, a save, a page's own close). On the
 *   next task, if it is still empty and the dialog entry is still the current one, step back over it,
 *   and swallow that pop too. If a router push moved on, the entry stays behind it, stale: stepping back
 *   would undo the navigation. A layer that empties and fills again within the task keeps its entry.
 * - A pop that lands on a stale dialog entry while none is armed is swallowed and skipped in the
 *   direction of travel, with the router's location written into it first: should the skip go nowhere
 *   (Forward at the end of history), the address still matches the router. A Forward onto it at the end
 *   of history, as the Navigation API knows, steps back to the page instead: no Back is wasted on it.
 *   The entry a closed layer left right ahead is one, marked or not, while the reader stays right below
 *   it: a replace made in its dialog took its mark.
 * - Carrying the URL down: while a dialog was open the router may have REPLACED the dialog entry (a
 *   month step, an arrival param stripped). A replace keeps `idx` but drops the mark. Before a swallowed
 *   pop leaves the entry, the entry below takes its latest URL and router state, with its own `idx` and
 *   no mark. The address bar then always matches the router's location, and a replace made while a
 *   dialog was open stays a replace: no extra entry.
 *
 * One popstate listener, the module's, added as the module loads (§4.3 step 2). On window, Chromium runs
 * an event's listeners in the order they were added, whatever their capture flag (verified in Edge 158),
 * and React 19 renders the router's popstate transition synchronously, inside the router's own listener.
 * A listener added after the router's (as attach() would add one: the provider mounts behind the
 * sign-in splash, after the router has listened) hears each pop only once the router has rendered it and
 * the `idx` the pop came from is overwritten: too late to swallow it, and misread. The provider's module
 * loads with the app, before any router mounts; attach() and its detach only point that listener at a
 * dialog history, or away. The reader's input is heard there too, for as long: activation is the
 * document's, not a provider's.
 *
 * Two rules for Chromium's history manipulation intervention (§4.3 steps 1 and 3; Chromium's
 * docs/history_manipulation_intervention.md). When a document adds an entry without a user activation,
 * the browser's Back button skips the entry it left, and every same-document entry shares that state;
 * after a back or forward the document's earlier activations no longer count for a new entry, until a
 * new one arrives (crbug 1248529). Script traversals are never affected. So:
 * - Taking the entry back is a TRAVERSAL, never a new push. After a swallowed pop leaves the dialog
 *   entry (the reader's Back, or our own step back), it is right ahead of the reader; while the reader
 *   stays right below it, a layer that is open on the next task (a dialog below, a busy one, one opened
 *   since) steps forward onto it (history.forward()), and writes the router's latest URL and state into
 *   it if they changed. A push there would let the next Back — a stacked dialog's, a busy one's — skip
 *   the whole app.
 * - A push needs the reader's activation since the last pop (an activation-triggering input event: a
 *   key other than Esc, a mouse press, a touch's end; or a click; never a script's) on a document that
 *   has been activated (navigator.userActivation.hasBeenActive). Without one the layer goes without an
 *   entry, as before D36: a dialog that opens on a cold load, or on a page reached by Back. Where the API
 *   is missing (jsdom, an older engine) the push goes ahead.
 *
 * Off unless the app opts in (the provider's `backClosesDialogs` renders the tracker) and the router's
 * location IS the current history entry (the tracker says so, from inside a <Router>): under a
 * MemoryRouter, or with no router, nothing is ever pushed.
 *
 * Not handled (§4.3 step 8): a page reloaded on a dialog entry (its base is another document, so the
 * entry is left alone), and multi-step jumps through the browser's history menu (they go to the router:
 * a page's own dialog closes as its page unmounts, a provider-owned one stays open, without an entry).
 * Nor the races of a few milliseconds: a router push while one of our own traversals is in flight (jsdom
 * cancels our traversal; a browser may still run it, from the new entry); a router replace whose commit
 * comes after our step forward has landed (the dialog entry keeps the URL before it); a Back within the
 * render of a replace made in a dialog (the entry below takes the URL before the replace); and Backs on
 * stacked dialogs closer together than our step forward takes.
 */

/** history.state as React Router writes it (`usr`, `key`, `idx`, and `masked` for a masked location),
 *  plus the dialog entry's mark. */
type EntryState = Record<string, unknown>

/** An entry as the router last left it: what a swallowed pop carries down, or a step forward carries up. */
interface Entry {
  href: string
  state: EntryState | null
}

const MARK = 'dialogEntry'

/** The mark's value: this document's own. A reload leaves the dialog entries of the document before it
 *  behind with another value. Their base belongs to that other document, so stepping over them would
 *  reload the page (§4.3 step 8): only this document's stale entries are ever skipped. */
const DOCUMENT_MARK = `dialog-${Math.random().toString(36).slice(2, 10)}`

/** The reader's input that activates a page (HTML's activation-triggering input events: a key other
 *  than Esc, a mouse press, a touch's end), and a click (an assistive technology's press may come as a
 *  click alone). Heard in the capture phase on window: before any handler of the page opens a dialog. */
const ACTIVATION_EVENTS = ['keydown', 'mousedown', 'touchend', 'click'] as const

/** The attached dialog history's popstate handler: what the module's listener calls. */
let attachedPop: ((event: PopStateEvent) => void) | null = null

/** The reader's activation since the last pop: what a new entry needs (Chromium's intervention). */
let activated = false

/** Tests only (trustInputForTests): a script's events count as the reader's. */
let trustScripts = false

function onActivation(event: Event) {
  // A script's synthetic click or key activates nothing: HTML's user activation counts trusted events only.
  if (!event.isTrusted && !trustScripts) return
  if (event.type !== 'keydown' || (event as KeyboardEvent).key !== 'Escape') activated = true
}

function onPopstate(event: PopStateEvent) {
  // Any back or forward: the activations before it no longer count for a new entry.
  activated = false
  attachedPop?.(event)
}

if (typeof window !== 'undefined') {
  // A capture listener as well, so an engine that runs capture listeners first at the target agrees.
  window.addEventListener('popstate', onPopstate, true)
  for (const type of ACTIVATION_EVENTS) window.addEventListener(type, onActivation, { capture: true, passive: true })
}

// Run again by a hot update, the module would listen after the router: reload the page instead (Vite's
// hot.decline() does nothing).
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload())

/** Tests only: jsdom's every event is a script's (isTrusted false); `true` counts them as the reader's.
 *  Either way the activations heard so far are forgotten, as after a pop. */
export function trustInputForTests(trust: boolean): void {
  trustScripts = trust
  activated = false
}

function readState(): EntryState | null {
  const state: unknown = window.history.state
  return typeof state === 'object' && state !== null ? (state as EntryState) : null
}

function idxOf(state: EntryState | null): number | null {
  const idx = state?.idx
  return typeof idx === 'number' && Number.isFinite(idx) ? idx : null
}

/** The location key React Router reads from an entry (createBrowserLocation): "default" without one. */
function keyOf(state: EntryState | null): string {
  const key = state?.key
  return typeof key === 'string' && key !== '' ? key : 'default'
}

function currentEntry(): Entry {
  return { href: window.location.href, state: readState() }
}

/** The Navigation API's word that no entry lies ahead of the current one. Where the API is missing
 *  (jsdom, an older engine), nothing is known. */
function nothingAhead(): boolean {
  const navigation = (window as Window & { navigation?: { canGoForward?: unknown } }).navigation
  return navigation?.canGoForward === false
}

/** A dialog entry this document pushed: what a stale entry is recognised by. */
export function isDialogEntry(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as EntryState)[MARK] === DOCUMENT_MARK
}

export interface DialogHistoryOptions {
  /** The reader's Back left the dialog entry: put the top dialog away, as Escape would. */
  onBack: () => void
  /** Whether any dialog is open, read from the provider's live stack. */
  hasDialogs: () => boolean
  /** The top dialog's own work is in flight: a Back is swallowed and re-armed, and nothing closes (§4.4). */
  topBusy: () => boolean
}

export interface DialogHistory {
  /** A dialog is up: give the layer its entry. Idempotent. Works before attach(): a <Dialog> open on
   *  mount arms from its own layout effect, before the provider's. */
  arm: () => void
  /** No dialog is up: on the next task, step back over the layer's entry if it is still the current one.
   *  Idempotent. Ignored while detached: an unmount never steps history. */
  release: () => void
  /** The router committed a location (the tracker's layout effect, §4.3 step 7): the current entry's
   *  `idx`, and its URL and state as the router's latest. `routerKey` is the rendered location's key:
   *  equal to the entry's under a BrowserRouter, which turns the feature on. */
  noteLocation: (routerKey: string) => void
  /** Point the module's popstate listener at this history, with the provider's answers, until the
   *  returned function is called. Adds and removes no listener. A layout effect's pair: StrictMode's
   *  rehearsal detaches and attaches again, and the armed entry is kept across it. */
  attach: (options: DialogHistoryOptions) => () => void
}

/** One of our own traversals in flight: the step back over a released dialog entry, or over a stale one
 *  Forward reached at the end of history ('consume'), or the step forward onto the dialog entry right
 *  ahead ('return'). `entry` is the entry it starts from, kept up to date by the router's commits: what
 *  the landing writes over the entry it lands on. */
interface Traversal {
  kind: 'consume' | 'return'
  /** The dialog entry's `idx`. */
  idx: number
  entry: Entry
}

/** Pure, so the provider can make it during render (no listener, no history call until it is used). */
export function createDialogHistory(): DialogHistory {
  // The provider's answers, from attach() on. Only the popstate handler and timers read them, and those
  // run only while attached.
  let hooks: DialogHistoryOptions = { onBack: () => {}, hasDialogs: () => false, topBusy: () => false }
  const hasDialogs = () => hooks.hasDialogs()
  // The router's location is the current history entry's: a BrowserRouter's. Latched by the tracker.
  let routed = false
  let attached = false
  // Attached once, then detached: the provider has unmounted (or StrictMode rehearses). arm() waits for the next
  // attach, which catches up (scheduleRearm), and never pushes an entry nothing would release.
  let detachedAfterAttach = false
  // The `idx` of the entry the reader is on, as last seen: from the tracker after each router commit,
  // from every pop, and from every entry written here. The `idx` before a pop is read from it.
  let currentIdx: number | null = null
  // The entry holding the router's location, as last seen: the one of the router's last commit, or the
  // one a pop swallowed here left the reader on (it took the router's location). What a stale entry is
  // given before it is skipped.
  let routerEntry: Entry | null = null
  // The dialog entry this layer owns, with its latest URL and router state.
  let armed: { idx: number; entry: Entry } | null = null
  // The `idx` of a dialog entry of ours right ahead of the reader: a swallowed pop just left it. Good
  // while the reader stays on the entry right below it.
  let ahead: number | null = null
  // That entry's router key as it was left. A router push since put an entry of its own at that `idx`, with a fresh
  // key: one whose commit is still pending (a route still loading) when the reader presses Back is never taken for
  // ours, though the `idx` tracked before the pop still says the reader is right below it.
  let aheadKey = 'default'
  let traversal: Traversal | null = null
  let releaseTimer: number | null = null
  let rearmTimer: number | null = null

  function mayPush(): boolean {
    const activation = (navigator as Partial<Pick<Navigator, 'userActivation'>>).userActivation
    return activation === undefined || (activation.hasBeenActive && activated)
  }

  function arm() {
    if (!routed || armed !== null || traversal !== null || detachedAfterAttach) return
    const state = readState()
    const base = idxOf(state)
    if (ahead !== null) {
      // Our own entry is right ahead, as the last swallowed pop left it: the next task steps onto it.
      if (base === ahead - 1) {
        scheduleRearm()
        return
      }
      // The router pushed from below it since: that push discarded it.
      ahead = null
    }
    if (base === null || !mayPush()) return
    const idx = base + 1
    try {
      window.history.pushState({ ...state, idx, [MARK]: DOCUMENT_MARK }, '', window.location.href)
    } catch {
      // Throttled, or a state the browser cannot clone: this layer goes without an entry, as before D36.
      return
    }
    armed = { idx, entry: currentEntry() }
    currentIdx = idx
  }

  function release() {
    if (!attached || armed === null || releaseTimer !== null) return
    releaseTimer = window.setTimeout(settleRelease, 0)
  }

  function settleRelease() {
    releaseTimer = null
    // The layer filled again within the task (a quick close and reopen): the entry is kept.
    if (armed === null || hasDialogs()) return
    const leaving = armed
    armed = null
    // A router push moved on from the dialog entry: stepping back would undo it. The entry stays, stale.
    if (idxOf(readState()) !== leaving.idx) return
    // Read now, not at the router's last commit: a replace whose render is still pending is included.
    traversal = { kind: 'consume', idx: leaving.idx, entry: currentEntry() }
    window.history.back()
  }

  /** On the next task, a layer still open arms again. */
  function scheduleRearm() {
    if (rearmTimer === null) rearmTimer = window.setTimeout(settleRearm, 0)
  }

  function settleRearm() {
    rearmTimer = null
    if (!hasDialogs() || armed !== null || traversal !== null) return
    const target = ahead
    ahead = null
    if (target !== null && idxOf(readState()) === target - 1) {
      // Step forward onto our own entry. A task after the pop, not inside it: a replace the router made
      // as the top dialog closed (its onClose runs after the provider's commit) is in the entry read now.
      traversal = { kind: 'return', idx: target, entry: currentEntry() }
      window.history.forward()
      return
    }
    arm()
  }

  /** The entry the reader is on takes `entry`'s URL and router state, keeping its own `idx`; with the
   *  mark (a dialog entry taken back, a stale one skipped) or without it (carried down). An untouched
   *  dialog entry is its base's copy: then there is nothing to write, unless it is the mark that is
   *  missing. */
  function rewriteCurrent(entry: Entry, marked: boolean) {
    const current = readState()
    const idx = idxOf(current)
    if (idx === null) return
    const sameLocation = entry.href === window.location.href && keyOf(entry.state) === keyOf(current)
    if (sameLocation && (!marked || isDialogEntry(current))) return
    const state: EntryState = { ...entry.state, idx }
    if (marked) state[MARK] = DOCUMENT_MARK
    else delete state[MARK]
    try {
      window.history.replaceState(state, '', entry.href)
    } catch {
      // The address keeps the entry's URL; the router's location is unaffected either way.
    }
  }

  function onPop(event: PopStateEvent) {
    if (!routed) return
    const state = readState()
    const idx = idxOf(state)
    const from = currentIdx
    currentIdx = idx
    // A Forward onto the entry a closed layer left right ahead: ours, mark or no mark. A replace made in its dialog
    // (a ‹ › month step) took the mark, and the router would show it as a copy of the page (step 6).
    const ownAhead = ahead !== null && from === ahead - 1 && idx === ahead && keyOf(state) === aheadKey
    // The reader moved: no entry of ours is right ahead, unless this pop leaves one there (below).
    ahead = null

    if (traversal !== null) {
      const step = traversal
      traversal = null
      if (step.kind === 'consume' && from === step.idx && idx === step.idx - 1) {
        event.stopImmediatePropagation()
        rewriteCurrent(step.entry, false)
        routerEntry = currentEntry()
        ahead = step.idx
        aheadKey = keyOf(step.entry.state)
        // A dialog that opened while the step was in flight takes the entry back on the next task.
        scheduleRearm()
        return
      }
      if (step.kind === 'return' && from === step.idx - 1 && idx === step.idx) {
        event.stopImmediatePropagation()
        rewriteCurrent(step.entry, true)
        routerEntry = currentEntry()
        armed = { idx: step.idx, entry: routerEntry }
        // The layer emptied while the step was in flight: the entry is consumed after all.
        if (!hasDialogs()) release()
        return
      }
      // Another traversal landed first: this pop is classified as any other.
    }

    if (armed !== null) {
      if (from === armed.idx && idx === armed.idx - 1) {
        // The reader's Back left the dialog entry (§4.3 step 3).
        const leaving = armed
        armed = null
        event.stopImmediatePropagation()
        rewriteCurrent(leaving.entry, false)
        routerEntry = currentEntry()
        // A layer still open on the next task (a dialog below, a busy one, a question) steps forward onto
        // the entry again: never a new push, which Chromium would not honour after this pop.
        ahead = leaving.idx
        aheadKey = keyOf(leaving.entry.state)
        scheduleRearm()
        if (!hooks.topBusy()) hooks.onBack()
        return
      }
      // The router's pop. One that went below the dialog entry left it ahead of the reader, where the
      // router's next push discards it — and a later entry at its `idx` would pass for it. Let it go.
      if (idx === null || idx < armed.idx) armed = null
      return
    }

    if (isDialogEntry(state) || ownAhead) {
      // A stale dialog entry (§4.3 step 6). It keeps the URL it was left with, while the router may have
      // moved on since (a month step after ×): it takes the router's location first, with the mark.
      event.stopImmediatePropagation()
      if (routerEntry !== null) rewriteCurrent(routerEntry, true)
      const forward = from !== null && idx !== null && idx > from
      if (forward && idx === from + 1 && nothingAhead()) {
        // The reader's Forward, at the end of history: back to the page, as a release steps (swallowed,
        // carried down). Left on it, the reader's next Back would only land on the same page. It stays
        // ahead, ours: a dialog that opens on the page steps forward onto it.
        traversal = { kind: 'consume', idx, entry: currentEntry() }
        window.history.back()
        return
      }
      // Skipped in the direction of travel.
      window.history.go(forward ? 1 : -1)
    }
  }

  function noteLocation(routerKey: string) {
    const state = readState()
    const idx = idxOf(state)
    if (!routed && idx !== null && routerKey === keyOf(state)) routed = true
    currentIdx = idx
    routerEntry = currentEntry()
    if (armed !== null && idx === armed.idx) armed.entry = routerEntry
    if (traversal !== null) {
      // The traversal still starts from here: the entry it lands with is the router's latest.
      const from = traversal.kind === 'consume' ? traversal.idx : traversal.idx - 1
      if (idx === from) traversal.entry = routerEntry
      // The router moved on before it landed (a push in between cancels or outruns it): nothing to do.
      else traversal = null
    }
  }

  function clearTimers() {
    if (releaseTimer !== null) window.clearTimeout(releaseTimer)
    if (rearmTimer !== null) window.clearTimeout(rearmTimer)
    releaseTimer = null
    rearmTimer = null
  }

  function attach(options: DialogHistoryOptions) {
    hooks = options
    attached = true
    detachedAfterAttach = false
    attachedPop = onPop
    // A decision a detach cancelled (StrictMode's rehearsal, an effect run again): take it now.
    if (armed !== null && !hasDialogs()) release()
    else if (armed === null && traversal === null && hasDialogs()) scheduleRearm()
    return () => {
      attached = false
      detachedAfterAttach = true
      if (attachedPop === onPop) attachedPop = null
      clearTimers()
    }
  }

  return { arm, release, noteLocation, attach }
}
