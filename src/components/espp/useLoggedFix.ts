import { useRef, useState } from 'react'
import { errorDetail } from '../../api/client'
import type { Logged } from '../../api/client'
import { undoBatch } from '../../api/lifecycle'
import { useToast } from '../ToastProvider'

export interface LoggedFix {
  /** Which chip is working: the key the busy state is drawn on. */
  key: string
  /** The logged write; its batch id is what the toast's Undo reverts. */
  request: () => Promise<Logged<unknown>>
  /** The owning panel's reload, awaited before each toast so the row on screen matches its words. */
  reload: () => Promise<unknown>
  done: string
  undone: string
}

/**
 * One-click fixes for the server's checks (2026-12-06 ESPP policy spec §2–§4, §7).
 * - Every fix is a LOGGED write, so its toast carries an Undo for exactly that batch: the house Undo
 *   grammar (EsppPage's resetRow), in one place for the lot, offering and rate chips.
 * - Single-flight: while one fix runs, a second click is ignored, and `pending` names the chip that
 *   is working so the others can quiet themselves.
 */
export function useLoggedFix(): { pending: string | null; run: (fix: LoggedFix) => void } {
  const toast = useToast()
  const [pending, setPending] = useState<string | null>(null)
  const inFlight = useRef(false)
  const run = (fix: LoggedFix) => {
    if (inFlight.current) return
    inFlight.current = true
    setPending(fix.key)
    void fix
      .request()
      .then(async ({ batchId }) => {
        await fix.reload()
        toast.success(
          fix.done,
          batchId === null
            ? undefined
            : {
                action: {
                  label: 'Undo',
                  onAction: () => {
                    void undoBatch(batchId)
                      .then(async () => {
                        await fix.reload()
                        toast.success(fix.undone)
                      })
                      .catch((err: unknown) => toast.error(errorDetail(err)))
                  },
                },
              },
        )
      })
      .catch((err: unknown) => toast.error(errorDetail(err)))
      .finally(() => {
        inFlight.current = false
        setPending(null)
      })
  }
  return { pending, run }
}
