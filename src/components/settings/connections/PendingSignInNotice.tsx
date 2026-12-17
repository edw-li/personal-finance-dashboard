import { useRef } from 'react'
import BusyButton from '../../feedback/BusyButton'
import type { PendingSignIn } from './pendingSignIn'
import { asSentence } from './words'

/**
 * A Plaid sign-in the server has not saved yet (pendingSignIn.ts), above the logins: a standing region,
 * not a popover or a toast, so nothing but the reader's explicit Discard lets it go. Its words are a live
 * region, so a change of state is announced.
 */
export default function PendingSignInNotice({
  pending,
  limit,
  onRetry,
  onSaveAnother,
  onDiscard,
}: {
  pending: PendingSignIn
  /** How many Plaid logins the plan allows for its life, as the server says it. */
  limit: number
  onRetry: () => void
  onSaveAnother: () => void
  onDiscard: (anchor: HTMLElement) => void
}) {
  const { institution, state } = pending
  const ownRef = useRef<HTMLElement>(null)
  // The buttons go while a save runs: the caret waits on the region rather than fall to <body>.
  const holdingFocus = (then: () => void) => () => {
    ownRef.current?.focus()
    then()
  }
  const discard = (
    <BusyButton type="button" className="button" onClick={(event) => onDiscard(event.currentTarget)}>
      Discard this sign-in
    </BusyButton>
  )
  return (
    <section ref={ownRef} className="connections-pending" aria-label="Sign-in not saved yet" tabIndex={-1}>
      <div role="status" className="connections-pending-words">
        {state === 'saving' && <p>{`Saving your ${institution} login…`}</p>}
        {state === 'failed' && (
          <p>
            {`You signed in at ${institution}, but the login is not saved yet.${
              pending.reason === null ? '' : ` ${asSentence(pending.reason)}`
            }`}
          </p>
        )}
        {state === 'duplicate' && (
          <>
            <p>{`You signed in at ${institution}, where you already have a login.`}</p>
            <p className="settings-note">{`Saving it uses another of your ${limit} Plaid logins. Discarding it uses nothing.`}</p>
          </>
        )}
      </div>
      {state !== 'saving' && (
        <div className="settings-card-actions">
          {state === 'failed' ? (
            <BusyButton type="button" className="button button-primary" onClick={holdingFocus(onRetry)}>
              Try saving again
            </BusyButton>
          ) : (
            <BusyButton type="button" className="button button-primary" onClick={holdingFocus(onSaveAnother)}>
              Save it as another login
            </BusyButton>
          )}
          {discard}
        </div>
      )}
    </section>
  )
}
