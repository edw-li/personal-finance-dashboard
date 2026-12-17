import { useState } from 'react'
import { ApiError } from '../../../api/client'
import {
  createPlaidLinkToken,
  exchangePlaidToken,
  reconcileSnaptrade,
  refreshConnection,
  snaptradePortal,
  type ConnectionOut,
} from '../../../api/connections'
import { useConfirm } from '../../feedback/confirm'
import { useToast } from '../../ToastProvider'
import { PlaidScriptError, openPlaidLink } from './plaidLink'
import { markReturning, snaptradeReturnUrl } from './returning'
import { failureWords } from './words'

/** What the Add a login dialog hands over: which of its three choices, and whose login it is. */
export type LoginChoice = 'bank' | 'investment' | 'snaptrade'

/** Which link is running: a new login, or the reconnect of login `id`. */
export type Linking = 'add' | 'reconcile' | number | null

/**
 * The card's three ways to a provider (2026-12-17 account connections spec §11.3): Plaid Link in a
 * popup, SnapTrade's portal by a full-page redirect and back, and the reconcile that asks the server
 * what arrived. Plaid lifetime logins are scarce, so nothing is posted unless Link succeeded, and a
 * second login at one institution is asked about before it is spent. `reload` re-reads the overview.
 */
export function useLinking(reload: () => Promise<void>) {
  const [linking, setLinking] = useState<Linking>(null)
  // A script that would not load says so in the card and offers Retry, which runs the same link again.
  const [scriptFailed, setScriptFailed] = useState<(() => void) | null>(null)
  const ask = useConfirm()
  const toast = useToast()

  const leaveForSnaptrade = async (connectionId?: number) => {
    const body = connectionId === undefined
      ? { return_url: snaptradeReturnUrl() }
      : { return_url: snaptradeReturnUrl(), connection_id: connectionId }
    const { redirect_uri } = await snaptradePortal(body)
    markReturning()
    window.location.assign(redirect_uri)
  }

  /** Every link runs through here: one at a time, its failure said once. */
  const run = (which: Linking, work: () => Promise<void>, again: () => void) => {
    if (linking !== null) return
    setLinking(which)
    setScriptFailed(null)
    work()
      .catch((err: unknown) => {
        if (err instanceof PlaidScriptError) setScriptFailed(() => again)
        else toast.error(failureWords(err))
      })
      .finally(() => setLinking(null))
  }

  const addPlaid = async (mode: 'bank' | 'investment', personId: number | null, anchor: HTMLElement) => {
    const { link_token } = await createPlaidLinkToken({ mode })
    const outcome = await openPlaidLink(link_token)
    // Leaving Link saves nothing and spends nothing.
    if (outcome.kind === 'exit') return
    const body = {
      public_token: outcome.publicToken,
      institution_id: outcome.institution?.id ?? null,
      institution_name: outcome.institution?.name ?? null,
      person_id: personId,
      confirm_duplicate: false,
    }
    // The sign-in is done and cannot be undone, so the save is the part that may be repeated: a
    // second question for a second login at one institution, and the same post again when the server
    // or the network failed. Starting over would mean signing in again, perhaps on another of the ten.
    let confirmDuplicate = false
    let created: ConnectionOut | null = null
    while (created === null) {
      try {
        created = await exchangePlaidToken({ ...body, confirm_duplicate: confirmDuplicate })
      } catch (err) {
        if (err instanceof ApiError && err.code === 'duplicate_institution' && !confirmDuplicate) {
          const institution = outcome.institution?.name ?? 'this institution'
          const another = await ask({
            anchor,
            title: `You already have a login at ${institution}. Link another one?`,
            body: 'It uses another Plaid login.',
            confirmLabel: 'Link another login',
            tone: 'default',
          })
          if (!another) return
          confirmDuplicate = true
          continue
        }
        // A refusal says the same thing however often it is asked; only a failure is worth repeating.
        // `provider_error` is Plaid's own refusal (a public token it does not accept), 502 or not.
        const failed =
          !(err instanceof ApiError) ||
          err.status === 0 ||
          err.status === 429 ||
          (err.status >= 500 && err.code !== 'provider_error')
        if (!failed) throw err
        const retry = await ask({
          anchor,
          title: 'You signed in, but the login was not saved',
          body: `Reason: ${failureWords(err)}. Starting over may use another Plaid login, so try saving again first.`,
          confirmLabel: 'Try saving again',
          cancelLabel: 'Stop',
          tone: 'default',
        })
        if (!retry) {
          // The server may have saved it before the answer was lost: show what it has.
          await reload()
          throw err
        }
      }
    }
    toast.success(`Linked ${created.institution_name}. Choose what each account fills.`)
    await reload()
  }

  const addLogin = (choice: LoginChoice, personId: number | null, anchor: HTMLElement) => {
    const start = () => addLogin(choice, personId, anchor)
    if (choice === 'snaptrade') run('add', () => leaveForSnaptrade(), start)
    else run('add', () => addPlaid(choice, personId, anchor), start)
  }

  const reconnect = (login: ConnectionOut) => {
    const again = () => reconnect(login)
    if (login.provider === 'snaptrade') {
      run(login.id, () => leaveForSnaptrade(login.id), again)
      return
    }
    run(login.id, async () => {
      // Update mode: the same login signs in again, so no slot is spent and nothing is exchanged.
      const { link_token } = await createPlaidLinkToken({ mode: 'update', connection_id: login.id })
      const outcome = await openPlaidLink(link_token)
      if (outcome.kind === 'exit') return
      const read = await refreshConnection(login.id)
      toast.success(
        read.status === 'active' ? `${read.institution_name} is reading again` : `Reconnected ${read.institution_name}`,
      )
      await reload()
    }, again)
  }

  /** "Check for new logins", and the arrival back from SnapTrade's portal: what arrived, in words. */
  const reconcile = () => {
    run('reconcile', async () => {
      const { added } = await reconcileSnaptrade()
      if (added === 0) toast.info('No new logins arrived from SnapTrade')
      else toast.success(`${added} new login${added === 1 ? '' : 's'} arrived from SnapTrade. Choose what each account fills.`)
      await reload()
    }, () => reconcile())
  }

  return { linking, scriptFailed, addLogin, reconnect, reconcile }
}
