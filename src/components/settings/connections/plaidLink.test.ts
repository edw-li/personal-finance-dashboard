import { afterEach, describe, expect, it, vi } from 'vitest'
import { PLAID_SCRIPT_URL, openPlaidLink, resetPlaidLinkForTests, type PlaidGlobal } from './plaidLink'

// Plaid Link (2026-12-17 spec §11.3): the script from Plaid's CDN, injected once and never bundled;
// one handler per open, destroyed afterwards. `window.Plaid` is stubbed: nothing here reaches a network.

interface Handlers {
  onSuccess: (publicToken: string, metadata: { institution: { institution_id: string; name: string } | null }) => void
  onExit: (error: unknown, metadata: unknown) => void
}

function stubPlaid() {
  const opened: Handlers[] = []
  const destroy = vi.fn()
  const create = vi.fn((config: { token: string } & Handlers) => {
    return {
      open: () => opened.push({ onSuccess: config.onSuccess, onExit: config.onExit }),
      exit: vi.fn(),
      destroy,
    }
  })
  return { plaid: { create } as unknown as PlaidGlobal, create, destroy, opened }
}

const scripts = () => document.querySelectorAll(`script[src="${PLAID_SCRIPT_URL}"]`)

afterEach(() => {
  resetPlaidLinkForTests()
  delete (window as { Plaid?: unknown }).Plaid
  document.head.innerHTML = ''
})

describe('openPlaidLink', () => {
  it('injects the CDN script once across two opens and hands the token to Plaid.create', async () => {
    const { plaid, create, opened } = stubPlaid()
    const first = openPlaidLink('link-test-1')
    expect(scripts()).toHaveLength(1)
    // The script defines window.Plaid as it loads.
    ;(window as { Plaid?: unknown }).Plaid = plaid
    scripts()[0].dispatchEvent(new Event('load'))
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    expect(create.mock.calls[0][0].token).toBe('link-test-1')
    opened[0].onExit(null, {})
    expect(await first).toEqual({ kind: 'exit', error: null })

    const second = openPlaidLink('link-test-2')
    await vi.waitFor(() => expect(opened).toHaveLength(2))
    expect(scripts()).toHaveLength(1)
    opened[1].onSuccess('public-test', { institution: { institution_id: 'ins_1', name: 'Example Bank' } })
    expect(await second).toEqual({
      kind: 'success',
      publicToken: 'public-test',
      institution: { id: 'ins_1', name: 'Example Bank' },
    })
  })

  it('adds one tag even when two opens race the first load', async () => {
    const { plaid, opened } = stubPlaid()
    const first = openPlaidLink('link-a')
    const second = openPlaidLink('link-b')
    expect(scripts()).toHaveLength(1)
    ;(window as { Plaid?: unknown }).Plaid = plaid
    scripts()[0].dispatchEvent(new Event('load'))
    await vi.waitFor(() => expect(opened).toHaveLength(2))
    opened[0].onExit(null, {})
    opened[1].onExit(null, {})
    await Promise.all([first, second])
  })

  it.each([
    [{ error_code: 'INVALID_LINK_TOKEN', display_message: 'The sign-in expired. Try again.' }, 'The sign-in expired. Try again.'],
    [{ error_code: 'INSTITUTION_DOWN', display_message: null }, 'INSTITUTION_DOWN'],
    [{ error_code: 'INTERNAL', display_message: '' }, 'INTERNAL'],
    [{}, null],
  ])('carries the error Link exited with out in the outcome: %o', async (error, said) => {
    const { plaid, opened } = stubPlaid()
    ;(window as { Plaid?: unknown }).Plaid = plaid
    const outcome = openPlaidLink('link-test-err')
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onExit(error, {})
    expect(await outcome).toEqual({ kind: 'exit', error: said })
  })

  it('destroys the handler once Link is done, success or exit', async () => {
    const { plaid, destroy, opened } = stubPlaid()
    ;(window as { Plaid?: unknown }).Plaid = plaid
    const success = openPlaidLink('link-a')
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onSuccess('public-test', { institution: null })
    expect(await success).toEqual({ kind: 'success', publicToken: 'public-test', institution: null })
    await vi.waitFor(() => expect(destroy).toHaveBeenCalledTimes(1))

    const exit = openPlaidLink('link-b')
    await vi.waitFor(() => expect(opened).toHaveLength(2))
    opened[1].onExit(null, {})
    await exit
    await vi.waitFor(() => expect(destroy).toHaveBeenCalledTimes(2))
  })

  it('rejects when the script fails to load, and a retry injects it afresh', async () => {
    const failed = openPlaidLink('link-a')
    scripts()[0].dispatchEvent(new Event('error'))
    await expect(failed).rejects.toThrow(/could not be loaded/)
    expect(scripts()).toHaveLength(0)

    const { plaid, opened } = stubPlaid()
    const retry = openPlaidLink('link-b')
    expect(scripts()).toHaveLength(1)
    ;(window as { Plaid?: unknown }).Plaid = plaid
    scripts()[0].dispatchEvent(new Event('load'))
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onExit(null, {})
    expect(await retry).toEqual({ kind: 'exit', error: null })
  })

  it('rejects when the script loads but defines no Plaid', async () => {
    const failed = openPlaidLink('link-a')
    scripts()[0].dispatchEvent(new Event('load'))
    await expect(failed).rejects.toThrow(/could not be loaded/)
  })
})
