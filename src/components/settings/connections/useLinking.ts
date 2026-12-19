import { useState } from 'react'
import { ApiError } from '../../../api/client'
import {
  createPlaidLinkToken,
  exchangePlaidToken,
  reconcileSnaptrade,
  refreshConnection,
  snaptradePortal,
  type ConnectionOut,
  type ConnectionsOverviewOut,
} from '../../../api/connections'
import { useConfirm } from '../../feedback/confirm'
import { useToast } from '../../ToastProvider'
import { PlaidScriptError, openPlaidLink } from './plaidLink'
import {
  clearPendingSignIn,
  getPendingSignIn,
  holdPendingSignIn,
  updatePendingSignIn,
  type PendingSignIn,
} from './pendingSignIn'
import { markReturning, snaptradeReturnUrl, type Returning } from './returning'
import { asSentence, failureWords, portalErrorWords, signedInAgainWords, statusWords } from './words'

/** What the Add a login dialog hands over: which of its three choices, and whose login it is. */
export type LoginChoice = 'bank' | 'investment' | 'snaptrade'

/** Which link is running: a new login, or the reconnect of login `id`. */
export type Linking = 'add' | 'reconcile' | number | null

const INSECURE_PORTAL = 'SnapTrade’s page did not have a secure address, so the dashboard did not go there.'

function isHttps(address: string): boolean {
  try {
    return new URL(address).protocol === 'https:'
  } catch {
    return false
  }
}

const linkedSentence = (institution: string) => `Linked ${institution}. Choose what each account fills.`

/** Whether `logins` (a fresh overview) holds the held sign-in, saved: a Plaid login that was not
 *  there at sign-in, at the same institution. A sign-in Plaid named no institution for takes any new
 *  Plaid login — there is only ever one held. */
function savedAfterAll(held: PendingSignIn, logins: readonly ConnectionOut[]): boolean {
  const name = held.body.institution_name?.trim().toLowerCase() ?? null
  return logins.some(
    (login) =>
      login.provider === 'plaid' &&
      !held.knownIds.includes(login.id) &&
      (name === null || login.institution_name.trim().toLowerCase() === name),
  )
}

/**
 * The Connections page's three ways to a provider (2026-12-17 account connections spec §11.3): Plaid Link in a
 * popup, SnapTrade's portal by a full-page redirect and back, and the reconcile that asks the server
 * what arrived. Plaid lifetime logins are scarce and counted when the server saves one, so nothing is
 * posted unless Link succeeded, and a second login at one institution waits for the reader's word.
 * A sign-in Link reported is held (pendingSignIn.ts) until it is saved or discarded. `reload` re-reads
 * the overview and answers it; `knownLogins` is the overview's logins as the page holds them now.
 */
export function useLinking(
  reload: () => Promise<ConnectionsOverviewOut | null>,
  knownLogins: () => readonly ConnectionOut[],
) {
  const [linking, setLinking] = useState<Linking>(null)
  // A script that would not load says so on the page and offers Retry, which runs the same link again.
  const [scriptFailed, setScriptFailed] = useState<(() => void) | null>(null)
  // What a trip to SnapTrade's portal ended on that the reader has to act on: a sign-in that failed,
  // or one that ended at a login they already have. Said on the page and kept there until it is
  // dismissed or the next link starts — a toast is gone in seconds, and the read that comes before
  // it can take half a minute.
  const [portalNote, setPortalNote] = useState<string | null>(null)
  const ask = useConfirm()
  const toast = useToast()

  const leaveForSnaptrade = async (connectionId?: number) => {
    const body = connectionId === undefined
      ? { return_url: snaptradeReturnUrl() }
      : { return_url: snaptradeReturnUrl(), connection_id: connectionId }
    const { redirect_uri } = await snaptradePortal(body)
    // Only ever to a secure page: anything else is refused before the flag is set or the page leaves.
    if (!isHttps(redirect_uri)) throw new Error(INSECURE_PORTAL)
    markReturning(connectionId)
    window.location.assign(redirect_uri)
  }

  /** A Link that closed on an error says it; a reader closing it says nothing. */
  const sayExit = (error: string | null) => {
    if (error !== null) toast.error(`Plaid closed without linking: ${error}`)
  }

  /** Every link runs through here: one at a time, its failure said once. */
  const run = (which: Linking, work: () => Promise<void>, again: () => void) => {
    if (linking !== null) return
    setLinking(which)
    setScriptFailed(null)
    setPortalNote(null)
    work()
      .catch((err: unknown) => {
        if (err instanceof PlaidScriptError) setScriptFailed(() => again)
        else toast.error(failureWords(err))
      })
      .finally(() => setLinking(null))
  }

  /** Post the held sign-in. Every outcome is kept in the store, never in a question that a stray
   *  Escape could answer: saved clears it, a duplicate waits for the reader, anything else waits with
   *  its reason. After a failure the overview is read again, because the server may have saved it and
   *  only its answer was lost (a timeout, a dropped connection, Plaid refusing a repeated token). */
  const savePending = async (confirmDuplicate?: boolean) => {
    const held = getPendingSignIn()
    if (held === null || held.state === 'saving') return
    const confirm = confirmDuplicate ?? held.confirmDuplicate
    updatePendingSignIn({ state: 'saving', reason: null, confirmDuplicate: confirm })
    try {
      const created = await exchangePlaidToken({ ...held.body, confirm_duplicate: confirm })
      // The page reads the overview again as the held sign-in clears (if it is the page on screen then).
      clearPendingSignIn()
      toast.success(linkedSentence(created.institution_name))
    } catch (err) {
      const fresh = await reload()
      if (fresh !== null && savedAfterAll(held, fresh.connections)) {
        clearPendingSignIn()
        toast.success(linkedSentence(held.institution))
        return
      }
      if (err instanceof ApiError && err.code === 'duplicate_institution' && !confirm) {
        updatePendingSignIn({ state: 'duplicate', reason: null })
      } else {
        updatePendingSignIn({ state: 'failed', reason: failureWords(err) })
      }
    }
  }

  const addPlaid = async (mode: 'bank' | 'investment', personId: number | null) => {
    const { link_token } = await createPlaidLinkToken({ mode })
    const outcome = await openPlaidLink(link_token)
    // Leaving Link saves nothing and uses nothing; an error Plaid ended it with is said.
    if (outcome.kind === 'exit') {
      sayExit(outcome.error)
      return
    }
    // From here the sign-in is held until it is saved or the reader discards it. Plaid counts a
    // login only when the server saves it; starting over would cost the reader another sign-in, and a
    // second login only if the server had saved the first without the browser hearing of it.
    holdPendingSignIn({
      body: {
        public_token: outcome.publicToken,
        institution_id: outcome.institution?.id ?? null,
        institution_name: outcome.institution?.name ?? null,
        person_id: personId,
      },
      institution: outcome.institution?.name ?? 'your bank',
      state: 'failed',
      confirmDuplicate: false,
      reason: null,
      at: Date.now(),
      knownIds: knownLogins().map((login) => login.id),
    })
    await savePending(false)
  }

  /** The reader's explicit Discard, asked first beside the button that asked. A dismissed question
   *  keeps the sign-in. */
  const discardPending = async (anchor: HTMLElement): Promise<boolean> => {
    const discard = await ask({
      anchor,
      title: 'Discard this sign-in?',
      body: 'Plaid counts a login only once it is saved, so discarding uses nothing. To link it later you would sign in again.',
      confirmLabel: 'Discard',
      tone: 'danger',
    })
    if (!discard || getPendingSignIn() === null) return false
    clearPendingSignIn()
    return true
  }

  const addLogin = (choice: LoginChoice, personId: number | null) => {
    // A second sign-in would replace the one held: save or discard that first.
    if (getPendingSignIn() !== null) return
    const start = () => addLogin(choice, personId)
    if (choice === 'snaptrade') run('add', () => leaveForSnaptrade(), start)
    else run('add', () => addPlaid(choice, personId), start)
  }

  const reconnect = (login: ConnectionOut) => {
    const again = () => reconnect(login)
    if (login.provider === 'snaptrade') {
      run(login.id, () => leaveForSnaptrade(login.id), again)
      return
    }
    run(login.id, async () => {
      try {
        // Update mode: the same login signs in again, so no login is used and nothing is exchanged.
        const { link_token } = await createPlaidLinkToken({ mode: 'update', connection_id: login.id })
        const outcome = await openPlaidLink(link_token)
        if (outcome.kind === 'exit') {
          sayExit(outcome.error)
          return
        }
        // Only the read after the sign-in says whether it worked: a login still not active says so,
        // in its own words.
        const read = await refreshConnection(login.id)
        if (read.status === 'active') toast.success(`${read.institution_name} is reading again`)
        else toast.error(`${read.institution_name} still needs attention: ${asSentence(statusWords(read).text)}`)
      } finally {
        // Whatever happened, the page shows the login as the server has it now.
        await reload()
      }
    }, again)
  }

  /** "Check for new logins", and the arrival back from SnapTrade's portal: what arrived, in words. Back
   *  from a reconnect, nothing new is expected: the login that was checked is said as it now stands.
   *  `named` is the connection the portal named in the return address: when nothing arrived because
   *  the sign-in ended at a login the reader already has, that is said, with the way round it. */
  const reconcile = (from: Returning | null = null, named: string | null = null) => {
    run('reconcile', async () => {
      const { added, already_linked: held } = await reconcileSnaptrade(named)
      const fresh = await reload()
      const arrived = `${added} new login${added === 1 ? '' : 's'} arrived from SnapTrade. Choose what each account fills.`
      if (from?.kind === 'reconnect') {
        const checked = fresh?.connections.find((login) => login.id === from.connectionId)
        if (checked === undefined) toast.info('Checked your SnapTrade logins.')
        else {
          const said = `Checked the ${checked.institution_name} login. ${asSentence(statusWords(checked).text)}`
          if (checked.status === 'active') toast.success(said)
          else toast.error(said)
        }
        if (added > 0) toast.success(arrived)
        return
      }
      if (added > 0) {
        toast.success(arrived)
        return
      }
      const again = held == null ? undefined : fresh?.connections.find((login) => login.id === held)
      if (again === undefined) toast.info('No new logins arrived from SnapTrade')
      else setPortalNote(signedInAgainWords(again.institution_name))
    }, () => reconcile(from, named))
  }

  /** The portal sent the reader back saying the sign-in failed: nothing was linked, so nothing is
   *  asked of SnapTrade; why is said on the page. */
  const portalFailed = (code: string | null) => setPortalNote(portalErrorWords(code))

  return {
    linking,
    scriptFailed,
    portalNote,
    dismissPortalNote: () => setPortalNote(null),
    portalFailed,
    addLogin,
    reconnect,
    reconcile,
    retryPending: () => void savePending(),
    saveAnother: () => void savePending(true),
    discardPending,
  }
}
