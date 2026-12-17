import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { ActivityBatch, ActivityPage, ActivityRun } from '../../types/api'
import ToastProvider from '../ToastProvider'
import ActivityCard from './ActivityCard'

vi.mock('../../api/lifecycle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/lifecycle')>()),
  fetchActivity: vi.fn(),
  fetchActivityRun: vi.fn(),
  undoBatch: vi.fn(),
}))
import { fetchActivity, fetchActivityRun, undoBatch } from '../../api/lifecycle'

const SAVE: ActivityBatch = {
  type: 'batch', batch_id: 'b-1', at: '2026-09-04T09:00:00+00:00', source: 'ui', actor: 'me@example.com',
  label: 'Saved Sep 2026 balances — 19 updated', month: '2026-09-01', rows: 19, undoable: true, undone_by: null,
}
const RESTORE_RUN: ActivityRun = {
  type: 'run', run_id: 7, at: '2026-09-03T23:30:00+00:00', kind: 'restore', ok: true, dry_run: false,
  filename: 'finance-export-20260902-233000.zip', size_bytes: 2_097_152, has_report: true,
}
const IMPORT_RUN: ActivityRun = { ...RESTORE_RUN, run_id: 8, kind: 'import_xlsx', filename: 'finances.xlsx', at: '2026-09-02T09:00:00+00:00' }
const SUMMARY: ActivityBatch = {
  ...SAVE, batch_id: 'b-0', source: 'restore', label: 'Restored snapshot from Sep 2, 2026', rows: 0, undoable: false, at: '2026-09-01T09:00:00+00:00',
}

function page(entries: ActivityPage['entries'], next_before: string | null = null): ActivityPage {
  return { entries, next_before }
}

function mount() {
  return render(
    <ToastProvider>
      <ActivityCard />
    </ToastProvider>,
  )
}

beforeEach(() => {
  vi.mocked(fetchActivity).mockResolvedValue(page([SAVE, RESTORE_RUN, IMPORT_RUN, SUMMARY]))
  vi.mocked(undoBatch).mockResolvedValue({ ...SAVE, batch_id: 'u-1', source: 'undo', label: 'Undid: Saved Sep 2026 balances — 19 updated' })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ActivityCard', () => {
  it('keeps focus in Activity when Undo of a later page reloads only the first page', async () => {
    vi.mocked(fetchActivity)
      .mockResolvedValueOnce(page([SUMMARY], 'older'))
      .mockResolvedValueOnce(page([SAVE]))
      .mockResolvedValueOnce(page([SUMMARY], 'older'))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    const button = await screen.findByRole('button', { name: 'Undo' })
    button.focus()
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('button', { name: 'Undo?' }))
    await waitFor(() => expect(screen.queryByText(SAVE.label)).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Activity' }))
  })

  it('focuses the original activity row after Undo removes its action', async () => {
    vi.mocked(fetchActivity)
      .mockResolvedValueOnce(page([SAVE]))
      .mockResolvedValueOnce(page([{ ...SAVE, undoable: false, undone_by: 'u-1' }]))
    mount()
    const button = await screen.findByRole('button', { name: 'Undo' })
    button.focus()
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('button', { name: 'Undo?' }))
    await screen.findByText('undone')
    expect(document.activeElement).toBe(screen.getByText(SAVE.label).closest('li'))
  })

  it('says “automatic” for what the daily job recorded, and offers its Undo like a typed save', async () => {
    vi.mocked(fetchActivity).mockResolvedValue(page([{
      ...SAVE, batch_id: 'b-9', source: 'scheduler', actor: null,
      label: 'Recorded Jan 2027 balances automatically — 3 synced, 1 carried',
    }]))
    mount()
    const row = (await screen.findAllByRole('listitem'))[0]
    const pill = row.querySelector('.activity-source')
    expect(pill?.textContent).toBe('automatic')
    expect(pill?.classList.contains('activity-source-scheduler')).toBe(true)
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })

  it('lists batches and runs with source pills, and offers Undo only where undoable', async () => {
    mount()
    expect(await screen.findByRole('region', { name: 'Activity' })).toBeTruthy()
    expect(document.getElementById('activity')).toBeTruthy()
    // The rows themselves: the region stands from the first paint, around a ghost.
    const rows = await screen.findAllByRole('listitem')
    expect(rows).toHaveLength(4)
    expect(rows[0].textContent).toContain('Saved Sep 2026 balances — 19 updated')
    expect(rows[0].querySelector('.activity-source')?.textContent).toBe('ui')
    expect(rows[1].textContent).toContain('Restore · finance-export-20260902-233000.zip')
    expect(rows[3].querySelector('.activity-source')?.textContent).toBe('restore')
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'View report' })).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('caps the feed with a scroll region that carries Load more inside it', async () => {
    // The cursor is set HERE rather than in the file's beforeEach: the suite's first test
    // pins that Load more is absent without one, and a page-wide default would break it.
    // The page lands a beat after the card's first paint, as over the network — later than the
    // tick a findBy* drains after it resolves, which is how the race showed under suite load.
    vi.mocked(fetchActivity).mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(
            () => resolve(page([SAVE, RESTORE_RUN, IMPORT_RUN, SUMMARY], '2026-09-01T00:00:00+00:00')),
            25,
          )
        }),
    )
    mount()
    // The list itself, not the region: the region and its scroll box stand around a ghost from
    // the card's first paint, before the page has landed.
    await screen.findByRole('list')
    const scroll = document.querySelector('.settings-scroll')
    // The container first: `null?.querySelector()` is undefined, which a bare not.toBeNull()
    // would happily accept from a card that grew no scroll region at all.
    expect(scroll).not.toBeNull()
    expect(scroll?.querySelector('.activity-list')).not.toBeNull()
    // Inside, not under: a Load more that sits below a 420px scroll box is a button the reader
    // has to leave the list to reach. By name — the rows' own Undo and View report buttons are
    // inside the box too.
    expect(within(scroll as HTMLElement).getByRole('button', { name: 'Load more' })).toBeTruthy()
  })

  it('Undo arms on the first click and fires on the second, then toasts and refetches', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(undoBatch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Undo?' }))
    await waitFor(() => expect(undoBatch).toHaveBeenCalledWith('b-1'))
    expect(await screen.findByText('Undone — Saved Sep 2026 balances — 19 updated')).toBeTruthy()
    await waitFor(() => expect(fetchActivity).toHaveBeenCalledTimes(2))
  })

  it('shows a refusal verbatim in the banner', async () => {
    vi.mocked(undoBatch).mockRejectedValue(new ApiError('Later changes touched these rows — undo those first', 409))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Undo?' }))
    // By TEXT, then by role: ToastProvider keeps an always-mounted assertive region, so
    // findByRole('alert') would resolve on that empty region before the banner arrives.
    const banner = (await screen.findByText('Later changes touched these rows — undo those first'))
      .closest('[role="alert"]')
    expect(banner).not.toBeNull()
  })

  it('View report renders a restore report and an import report through their views', async () => {
    vi.mocked(fetchActivityRun).mockImplementation(async (runId: number) =>
      runId === 7
        ? {
            run: RESTORE_RUN,
            report: {
              dry_run: false, applied: true, exported_at: '2026-09-02T23:30:00+00:00',
              schema: { snapshot_head: 'c3a7e19d5b42', server_head: 'c3a7e19d5b42', compatible: true },
              tables: { accounts: { current: 25, incoming: 25, identical: true } },
              preserved_settings: [], warnings: [], errors: [], restore_point: 'pre-restore-x.zip', batch_id: 'b-0', run_id: 7,
            },
          }
        : {
            run: IMPORT_RUN,
            report: { dry_run: false, applied: true, sheets: { spending: { entities: { transaction: { creates: 2, updates: 0, skips: 0, deletes: 0 } }, warnings: [], errors: [], samples: [], samples_truncated: 0 } } },
          },
    )
    mount()
    const [restoreView, importView] = await screen.findAllByRole('button', { name: 'View report' })
    fireEvent.click(restoreView)
    expect(await screen.findByText('Restored.')).toBeTruthy()
    expect(restoreView.getAttribute('aria-expanded')).toBe('true')
    expect(restoreView.closest('li')?.contains(screen.getByText('Restored.'))).toBe(true)
    expect(screen.getByText('1 table unchanged')).toBeTruthy()
    fireEvent.click(importView)
    expect(await screen.findByText('Applied.')).toBeTruthy()
    expect(screen.getByText('transaction')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hide report' }))
    expect(screen.queryByText('Applied.')).toBeNull()
  })

  it('Load more appends the next page using the cursor', async () => {
    vi.mocked(fetchActivity)
      .mockResolvedValueOnce(page([SAVE, RESTORE_RUN], '2026-09-03T23:30:00+00:00'))
      .mockResolvedValueOnce(page([IMPORT_RUN, SUMMARY]))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(4))
    expect(vi.mocked(fetchActivity).mock.calls[1][0]).toBe('2026-09-03T23:30:00+00:00')
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })
})
