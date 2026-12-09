import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { fetchPortfolioAccounts, patchPortfolioAccount } from '../../api/portfolio'
import PortfolioAccountsCard from './PortfolioAccountsCard'

vi.mock('../../api/portfolio', () => ({ fetchPortfolioAccounts: vi.fn(), patchPortfolioAccount: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('owns an independent portfolio feed and sends an explicit null for joint', async () => {
  vi.mocked(fetchPortfolioAccounts).mockResolvedValue([{ id: 7, label: 'Brokerage', person_id: 1 }])
  vi.mocked(patchPortfolioAccount).mockResolvedValue({ id: 7, label: 'Brokerage', person_id: null })
  render(<PortfolioAccountsCard people={[{ id: 1, name: 'Me', is_primary: true }]} />)
  const owner = await screen.findByLabelText('Owner for Brokerage')
  expect(owner.closest('section')?.classList.contains('span-8')).toBe(true)
  fireEvent.change(owner, { target: { value: '' } })
  await waitFor(() => expect(patchPortfolioAccount).toHaveBeenCalledWith(7, { person_id: null }))
})

it('says where a new label comes from in its rules line, above the table (2026-12-08 manage tabs spec §1.5)', async () => {
  vi.mocked(fetchPortfolioAccounts).mockResolvedValue([{ id: 7, label: 'Brokerage', person_id: 1 }])
  render(<PortfolioAccountsCard people={[{ id: 1, name: 'Me', is_primary: true }]} />)
  const table = await screen.findByRole('table', { name: 'Portfolio accounts' })
  const rules = screen.getByText(
    'A new account label typed on a transaction or dividend is created owned by Me — ' +
      're-tag it here. The labels themselves are fixed: they identify the positions.',
  )
  // The footnote's own words, now the rules line: the grammar's class on the .drill-hint it rides…
  expect(rules.className).toBe('drill-hint form-rules')
  // …said before the rows it governs, no longer under them.
  expect(rules.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})
