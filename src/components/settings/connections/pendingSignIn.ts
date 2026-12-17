import { useSyncExternalStore } from 'react'
import type { PlaidExchangeIn } from '../../../api/connections'

// A Plaid sign-in the server has not saved yet (2026-12-17 account connections spec §11.3). Once Plaid's
// window reports success the browser holds the public token, and it is the only way to save that
// sign-in: losing it means signing in at the bank again. Plaid counts a login when it is saved, so a
// held sign-in uses nothing — but the server may have saved it before its answer was lost, which is why
// every failed attempt is followed by a fresh read of the overview.
//
// Held at module level, so it outlives the Connections page unmounting (another page in the app), and
// the sidebar counts it beside that page meanwhile (shell/navTasks). Never written to localStorage, sessionStorage, the URL or a log (spec §3.5): a page reload
// loses it, so a `beforeunload` guard stands while one is held. At most one at a time.

/** saving: a post is in flight. failed: the last post did not save it. duplicate: the server asked
 *  before saving a second login at an institution that already has one. */
export type PendingSignInState = 'saving' | 'failed' | 'duplicate'

export interface PendingSignIn {
  /** The exchange body, less the duplicate answer (that is `confirmDuplicate`). */
  body: Omit<PlaidExchangeIn, 'confirm_duplicate'>
  /** The institution as the page names it. */
  institution: string
  state: PendingSignInState
  /** Whether the reader has said to save it as another login: every later post repeats that. */
  confirmDuplicate: boolean
  /** The last failure in words, for `failed`. */
  reason: string | null
  /** When the sign-in happened (ms since the epoch). */
  at: number
  /** The logins that existed at that moment: a new one in a later overview is this sign-in, saved. */
  knownIds: readonly number[]
}

let current: PendingSignIn | null = null
const listeners = new Set<() => void>()

function guardUnload(event: BeforeUnloadEvent) {
  event.preventDefault()
  // Older browsers ask only when returnValue is set.
  event.returnValue = ''
}

function publish(next: PendingSignIn | null) {
  const wasHeld = current !== null
  current = next
  if (typeof window !== 'undefined') {
    if (next !== null && !wasHeld) window.addEventListener('beforeunload', guardUnload)
    if (next === null && wasHeld) window.removeEventListener('beforeunload', guardUnload)
  }
  listeners.forEach((listener) => listener())
}

export function getPendingSignIn(): PendingSignIn | null {
  return current
}

/** Hold a new sign-in, replacing nothing: the page never starts a second while one is held. */
export function holdPendingSignIn(signIn: PendingSignIn): void {
  publish(signIn)
}

/** Change the held sign-in's state. Nothing is held: nothing changes. */
export function updatePendingSignIn(patch: Partial<Omit<PendingSignIn, 'body' | 'at' | 'knownIds'>>): void {
  if (current === null) return
  publish({ ...current, ...patch })
}

/** Saved, or discarded by the reader's explicit answer. */
export function clearPendingSignIn(): void {
  if (current !== null) publish(null)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The held sign-in, re-rendering on every change. */
export function usePendingSignIn(): PendingSignIn | null {
  return useSyncExternalStore(subscribe, getPendingSignIn, getPendingSignIn)
}

/** Forget the held sign-in and its guard between tests. */
export function resetPendingSignInForTests(): void {
  clearPendingSignIn()
}
