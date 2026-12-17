// Plaid Link (2026-12-17 account connections spec §11.3). Plaid serves Link only from its CDN and
// asks that it never be bundled, so the script is injected by one tag, once per page however many
// times Link opens. Each open makes one handler and destroys it when Link is done: a handler left
// behind keeps Plaid's iframe in the document. The link token passes straight through to Plaid and is
// never kept: it is single use, and nothing secret may be stored in the browser (spec §3.5).

export const PLAID_SCRIPT_URL = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js'

interface PlaidSuccessMetadata {
  institution?: { institution_id?: string | null; name?: string | null } | null
}

interface PlaidHandler {
  open: () => void
  exit: (options?: { force?: boolean }) => void
  destroy: () => void
}

export interface PlaidGlobal {
  create: (config: {
    token: string
    onSuccess: (publicToken: string, metadata: PlaidSuccessMetadata) => void
    onExit: (error: unknown, metadata: unknown) => void
  }) => PlaidHandler
}

/** What Link ended with. An exit saves nothing and uses nothing; `error` is Plaid's own words for why
 *  it ended (its display message, else its error code), null when the reader simply closed it. */
export type PlaidLinkOutcome =
  | { kind: 'success'; publicToken: string; institution: { id: string | null; name: string | null } | null }
  | { kind: 'exit'; error: string | null }

/** The words of the error Link's onExit was handed, if it was handed one. */
function exitWords(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null
  const { display_message: message, error_code: code } = error as { display_message?: unknown; error_code?: unknown }
  if (typeof message === 'string' && message.trim() !== '') return message.trim()
  if (typeof code === 'string' && code.trim() !== '') return code.trim()
  return null
}

export const PLAID_SCRIPT_FAILED = "Plaid's sign-in window could not be loaded. Check the connection and try again."

/** The script did not arrive (blocked, offline, or it defined no Plaid): the card offers Retry. */
export class PlaidScriptError extends Error {
  constructor() {
    super(PLAID_SCRIPT_FAILED)
    this.name = 'PlaidScriptError'
  }
}

function plaidGlobal(): PlaidGlobal | undefined {
  return (window as { Plaid?: PlaidGlobal }).Plaid
}

let loading: Promise<PlaidGlobal> | null = null

function loadScript(): Promise<PlaidGlobal> {
  const ready = plaidGlobal()
  if (ready !== undefined) return Promise.resolve(ready)
  if (loading !== null) return loading
  loading = new Promise<PlaidGlobal>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = PLAID_SCRIPT_URL
    script.async = true
    // A failed load forgets itself and takes its tag away, so Retry injects a fresh one.
    const fail = () => {
      script.remove()
      loading = null
      reject(new PlaidScriptError())
    }
    script.addEventListener('load', () => {
      const plaid = plaidGlobal()
      if (plaid === undefined) fail()
      else resolve(plaid)
    })
    script.addEventListener('error', fail)
    document.head.appendChild(script)
  })
  return loading
}

/** Opens Link with `token` and settles when the reader is done with it. Rejects only when the script
 *  could not be loaded. */
export async function openPlaidLink(token: string): Promise<PlaidLinkOutcome> {
  const plaid = await loadScript()
  const held: { handler: PlaidHandler | null } = { handler: null }
  try {
    return await new Promise<PlaidLinkOutcome>((resolve) => {
      const handler = plaid.create({
        token,
        onSuccess: (publicToken, metadata) => {
          const institution = metadata.institution
          resolve({
            kind: 'success',
            publicToken,
            institution:
              institution === null || institution === undefined
                ? null
                : { id: institution.institution_id ?? null, name: institution.name ?? null },
          })
        },
        onExit: (error) => resolve({ kind: 'exit', error: exitWords(error) }),
      })
      held.handler = handler
      handler.open()
    })
  } finally {
    // After the callback has returned, never inside it: Plaid is still running its own code then.
    const done = held.handler
    if (done !== null) setTimeout(() => done.destroy(), 0)
  }
}

/** Forget the loaded script between tests. */
export function resetPlaidLinkForTests(): void {
  loading = null
}
