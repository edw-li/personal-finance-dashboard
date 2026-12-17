import { cleanup, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { SyncRunOut } from '../../../api/connections'
import RecentReads from './RecentReads'

// Recent reads with and without the spending recorder's line (spending-from-transactions spec §10.6).
// Invented institutions and figures only.

function run(overrides: Partial<SyncRunOut> = {}): SyncRunOut {
  return {
    at: '2026-12-05T14:00:00+00:00',
    trigger: 'scheduled',
    ok: true,
    duration_ms: 900,
    connections: [{ connection_id: 1, provider: 'plaid', institution_name: 'Example Bank', ok: true, accounts: 2, error: null, transactions: null }],
    month: { month: '2026-12-01', action: 'none', detail: 'Dec 2026 already has balances', batch_id: null },
    spending: null,
    error: null,
    ...overrides,
  }
}

const item = () => document.querySelector('.connections-run') as HTMLElement

afterEach(cleanup)

describe('RecentReads — the spending line', () => {
  it('says what the recorder did on its own line, under the month’s', () => {
    render(<RecentReads runs={[run({
      spending: {
        month: '2026-11-01',
        action: 'recorded',
        detail: 'Recorded Nov 2026 spending automatically — 11 categories from 143 transactions',
        batch_id: 'batch-1',
      },
    })]} />)
    const lines = [...item().children].map((line) => line.textContent)
    expect(lines.slice(-2)).toEqual([
      'Dec 2026 already has balances',
      'Recorded Nov 2026 spending automatically — 11 categories from 143 transactions',
    ])
    const spending = within(item()).getByText(/Recorded Nov 2026 spending/)
    expect(spending.tagName).toBe('SPAN')
    expect(spending.className).toBe('settings-note')
  })

  it('draws no spending line when the recorder said nothing', () => {
    render(<RecentReads runs={[run()]} />)
    expect([...item().children].map((line) => line.textContent)).toEqual([
      expect.stringContaining('1 of 1 login read'),
      'Dec 2026 already has balances',
    ])
  })

  it('draws the spending line even when the month had nothing to say', () => {
    render(<RecentReads runs={[run({
      month: null,
      spending: { month: '2026-11-01', action: 'none', detail: 'Nov 2026 has spending you typed', batch_id: null },
    })]} />)
    expect(item().lastElementChild?.textContent).toBe('Nov 2026 has spending you typed')
  })

  it('draws no line for a recorder result with an empty sentence', () => {
    render(<RecentReads runs={[run({ month: null, spending: { month: '2026-11-01', action: 'none', detail: '', batch_id: null } })]} />)
    expect(item().children).toHaveLength(1)
  })
})
