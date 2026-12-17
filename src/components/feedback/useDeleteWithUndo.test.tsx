import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import ToastProvider from '../ToastProvider'
import type { ActivityBatch } from '../../types/api'
import { useDeleteWithUndo } from './useDeleteWithUndo'

vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn() }))
import { undoBatch } from '../../api/lifecycle'
// Row motion's own logic is rowMotion.test.ts's; here only when the hook asks for it. Passed through,
// so every other test runs the real module (inert in jsdom: no element.animate).
vi.mock('./rowMotion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./rowMotion')>()
  return { ...actual, collapseOut: vi.fn(actual.collapseOut), armGrowIn: vi.fn(actual.armGrowIn) }
})
import { armGrowIn, collapseOut } from './rowMotion'
import type { RowCollapse } from './rowMotion'

interface Security {
  id: number
  ticker: string
}
const ALL: Security[] = [
  { id: 1, ticker: 'VOO' },
  { id: 2, ticker: 'VTI' },
  { id: 3, ticker: 'BND' },
]
const BATCH: ActivityBatch = {
  type: 'batch',
  batch_id: 'b-1',
  at: '2026-09-25T12:00:00Z',
  source: 'undo',
  actor: null,
  label: 'Undid: Deleted security VOO',
  month: null,
  rows: 3,
  undoable: false,
  undone_by: null,
}

/** What the "server" holds; the list reloads from it. */
let stored: Security[] = []
/** The hook's answers, in pressing order. */
let results: Promise<boolean>[] = []
const request = vi.fn<() => Promise<{ batchId: string | null }>>()
/** Every reload passes through here, so a test can hold one open (onDeleted / onRestored are awaited). */
const reloadGate = vi.fn<() => Promise<void>>()

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

/** The server side of a delete: the row leaves the store and the batch is named. */
const deletes = (id: number, batchId: string | null = 'b-1') => async () => {
  stored = stored.filter((row) => row.id !== id)
  return { batchId }
}

/** A list the way a wave-2 panel is one: rows keyed by id, each with Edit and Delete, reloading from
 *  `stored`. `withFocusAfter: false` leaves the caret's destination to the hook. */
function List({
  keepRows = false,
  withFocusAfter = true,
  consequence,
}: {
  keepRows?: boolean
  withFocusAfter?: boolean
  consequence?: string
}) {
  const [rows, setRows] = useState<Security[]>(stored)
  const remove = useDeleteWithUndo()
  const reload = async () => {
    await reloadGate()
    if (!keepRows) setRows([...stored])
  }
  return (
    <ul>
      {rows.map((row, index) => {
        const next = rows[index + 1] ?? rows[index - 1]
        return (
          <li key={row.id} data-row={row.id}>
            {row.ticker}
            <button type="button">Edit {row.ticker}</button>
            <button
              type="button"
              onClick={(event) => {
                results.push(
                  remove({
                    name: `security ${row.ticker}`,
                    consequence,
                    row: event.currentTarget.closest('li'),
                    request,
                    onDeleted: reload,
                    focusAfter: withFocusAfter
                      ? () => document.querySelector<HTMLElement>(`[data-row="${next?.id}"] button:last-of-type`)
                      : undefined,
                    onRestored: reload,
                    restoredRow: () => document.querySelector<HTMLElement>(`[data-row="${row.id}"]`),
                  }),
                )
              }}
            >
              Delete {row.ticker}
            </button>
          </li>
        )
      })}
    </ul>
  )
}

const renderList = ({
  keepRows = false,
  withFocusAfter = true,
  consequence,
}: { keepRows?: boolean; withFocusAfter?: boolean; consequence?: string } = {}) =>
  render(
    <ToastProvider>
      <List keepRows={keepRows} withFocusAfter={withFocusAfter} consequence={consequence} />
    </ToastProvider>,
  )

/** The pattern the hook's docs warn against — the hook owned by each ROW, so it unmounts with its row
 *  — which must still find the row an Undo brings back. */
function RowOwnedList() {
  const [rows, setRows] = useState<Security[]>(stored)
  const reload = async () => {
    await reloadGate()
    setRows([...stored])
  }
  return (
    <ul>
      {rows.map((row) => (
        <OwnRow key={row.id} row={row} reload={reload} />
      ))}
    </ul>
  )
}

function OwnRow({ row, reload }: { row: Security; reload: () => Promise<void> }) {
  const remove = useDeleteWithUndo()
  return (
    <li data-row={row.id}>
      {row.ticker}
      <button type="button">Edit {row.ticker}</button>
      <button
        type="button"
        onClick={(event) => {
          results.push(
            remove({
              name: `security ${row.ticker}`,
              row: event.currentTarget.closest('li'),
              request,
              onDeleted: reload,
              onRestored: reload,
              restoredRow: () => document.querySelector<HTMLElement>(`[data-row="${row.id}"]`),
            }),
          )
        }}
      >
        Delete {row.ticker}
      </button>
    </li>
  )
}
const polite = () => document.querySelector('.toast-region:not(.toast-region-alert)')?.textContent ?? ''
const alerts = () => document.querySelector('.toast-region-alert')?.textContent ?? ''
const row = (id: number) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)

beforeEach(() => {
  stored = [...ALL]
  results = []
  request.mockReset()
  reloadGate.mockReset()
  reloadGate.mockResolvedValue(undefined)
  vi.mocked(undoBatch).mockReset()
  vi.mocked(collapseOut).mockClear()
  vi.mocked(armGrowIn).mockClear()
  // jsdom has no scrollIntoView; revealRow reaches for it on a row with no scrolling ancestor.
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

describe('useDeleteWithUndo', () => {
  it('fades the row while the delete runs, then reloads, moves the focus on and offers Undo', async () => {
    const answer = deferred<{ batchId: string | null }>()
    request.mockReturnValueOnce(answer.promise)
    renderList()
    const del = screen.getByRole('button', { name: 'Delete VOO' })
    del.focus()
    fireEvent.click(del)
    expect(row(1)?.hasAttribute('data-leaving')).toBe(true)
    expect(polite()).toBe('')
    stored = stored.filter((s) => s.id !== 1)
    answer.resolve({ batchId: 'b-1' })
    await waitFor(() => expect(polite()).toContain('Deleted security VOO'))
    expect(row(1)).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete VTI' }))
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
    await expect(results[0]).resolves.toBe(true)
  })

  it('waits for onDeleted before it moves the focus or says anything', async () => {
    const reload = deferred<void>()
    reloadGate.mockReturnValueOnce(reload.promise)
    request.mockImplementationOnce(deletes(1))
    renderList()
    const del = screen.getByRole('button', { name: 'Delete VOO' })
    del.focus()
    fireEvent.click(del)
    await waitFor(() => expect(reloadGate).toHaveBeenCalledTimes(1))
    expect(polite()).toBe('')
    expect(document.activeElement).toBe(del)
    reload.resolve()
    await waitFor(() => expect(polite()).toContain('Deleted security VOO'))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete VTI' }))
  })

  it('Undo restores the exact batch, reloads, then reveals, flashes and focuses the row it brought back', async () => {
    request.mockImplementationOnce(deletes(1))
    vi.mocked(undoBatch).mockImplementationOnce(async () => {
      stored = [...ALL]
      return BATCH
    })
    renderList()
    const del = screen.getByRole('button', { name: 'Delete VOO' })
    del.focus()
    fireEvent.click(del)
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(polite()).toContain('Restored security VOO'))
    expect(undoBatch).toHaveBeenCalledWith('b-1')
    const back = row(1) as HTMLElement
    expect(back.hasAttribute('data-flash')).toBe(true)
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(back)
    // The same control the delete was pressed on, in the row that came back.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete VOO' }))
  })

  it("puts the row back and says the server's sentence when the delete is refused", async () => {
    request.mockRejectedValueOnce(new ApiError('VOO has 12 transactions — delete them first', 409))
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    await waitFor(() => expect(alerts()).toContain('VOO has 12 transactions — delete them first'))
    expect(row(1)?.hasAttribute('data-leaving')).toBe(false)
    expect(reloadGate).not.toHaveBeenCalled()
    expect(polite()).toBe('')
    await expect(results[0]).resolves.toBe(false)
  })

  it('says the refusal when the Undo is refused, and leaves the row deleted', async () => {
    request.mockImplementationOnce(deletes(1))
    vi.mocked(undoBatch).mockRejectedValueOnce(new ApiError('Later changes touched these rows — undo those first', 409))
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(alerts()).toContain('Later changes touched these rows — undo those first'))
    expect(row(1)).toBeNull()
    expect(reloadGate).toHaveBeenCalledTimes(1) // onDeleted only; onRestored never ran
    expect(polite()).not.toContain('Restored')
  })

  it('says what the delete left standing on the Deleted toast only — the Restored one names the row alone', async () => {
    request.mockImplementationOnce(deletes(1))
    vi.mocked(undoBatch).mockImplementationOnce(async () => {
      stored = [...ALL]
      return BATCH
    })
    renderList({ consequence: 'its lots stay' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    await waitFor(() => expect(polite()).toContain('Deleted security VOO — its lots stay'))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(polite()).toContain('Restored security VOO'))
    expect(polite()).not.toContain('Restored security VOO — its lots stay')
  })

  it('offers no Undo when nothing was recorded', async () => {
    request.mockImplementationOnce(deletes(1, null))
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    await waitFor(() => expect(polite()).toContain('Deleted security VOO'))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('takes a second press on a leaving row as the same delete, not a second one', async () => {
    const answer = deferred<{ batchId: string | null }>()
    request.mockReturnValueOnce(answer.promise)
    renderList()
    const del = screen.getByRole('button', { name: 'Delete VOO' })
    fireEvent.click(del)
    fireEvent.click(del)
    expect(request).toHaveBeenCalledTimes(1)
    await expect(results[1]).resolves.toBe(false)
    stored = stored.filter((s) => s.id !== 1)
    answer.resolve({ batchId: 'b-1' })
    await waitFor(() => expect(polite()).toContain('Deleted security VOO'))
  })

  it('does not leave faded a row the reload kept', async () => {
    request.mockImplementationOnce(async () => ({ batchId: 'b-1' }))
    renderList({ keepRows: true })
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    await waitFor(() => expect(polite()).toContain('Deleted security VOO'))
    expect(row(1)?.hasAttribute('data-leaving')).toBe(false)
  })

  it('still restores, and says so, when the list has gone by the time Undo is pressed', async () => {
    request.mockImplementationOnce(deletes(1))
    vi.mocked(undoBatch).mockResolvedValueOnce(BATCH)
    const view = renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    const undo = await screen.findByRole('button', { name: 'Undo' })
    view.rerender(<ToastProvider>{null}</ToastProvider>)
    fireEvent.click(undo)
    await waitFor(() => expect(polite()).toContain('Restored security VOO'))
    expect(undoBatch).toHaveBeenCalledWith('b-1')
  })
})

describe('row motion (2026-12-09 dialog polish spec §9.1, D46)', () => {
  /** A collapse handle the test can watch; `fadedAtCall` says whether data-leaving was already on. */
  function watchCollapse() {
    const handle = { restore: vi.fn(), done: Promise.resolve('none' as const) } satisfies RowCollapse
    const seen: { row: Element | null; fadedAtCall: boolean | null } = { row: null, fadedAtCall: null }
    vi.mocked(collapseOut).mockImplementationOnce((element) => {
      seen.row = element
      seen.fadedAtCall = element.hasAttribute('data-leaving')
      return handle
    })
    return { handle, seen }
  }

  it('rolls the row up as it stands, before the fade, and lets it go after the reload', async () => {
    const { handle, seen } = watchCollapse()
    const answer = deferred<{ batchId: string | null }>()
    request.mockReturnValueOnce(answer.promise)
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    expect(seen.row).toBe(row(1))
    expect(seen.fadedAtCall).toBe(false)
    expect(row(1)?.hasAttribute('data-leaving')).toBe(true)
    expect(handle.restore).not.toHaveBeenCalled() // held while the request runs
    stored = stored.filter((s) => s.id !== 1)
    answer.resolve({ batchId: 'b-1' })
    await waitFor(() => expect(polite()).toContain('Deleted security VOO'))
    // After the reload: a row it took away has let go already; restore() lets go of what is left.
    expect(handle.restore).toHaveBeenCalledTimes(1)
  })

  it('unrolls a refused delete back, as the fade lifts', async () => {
    const { handle } = watchCollapse()
    request.mockRejectedValueOnce(new ApiError('VOO has 12 transactions — delete them first', 409))
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    await waitFor(() => expect(alerts()).toContain('VOO has 12 transactions'))
    expect(handle.restore).toHaveBeenCalledTimes(1)
    expect(row(1)?.hasAttribute('data-leaving')).toBe(false)
  })

  it('unrolls a row the reload kept', async () => {
    const { handle } = watchCollapse()
    request.mockImplementationOnce(async () => ({ batchId: 'b-1' }))
    renderList({ keepRows: true })
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    await waitFor(() => expect(polite()).toContain('Deleted security VOO'))
    expect(handle.restore).toHaveBeenCalledTimes(1)
    expect(row(1)?.isConnected).toBe(true)
  })

  it("arms the grow for the row an Undo brings back — before its reload, and only the deleted row's kind", async () => {
    request.mockImplementationOnce(deletes(1))
    vi.mocked(undoBatch).mockImplementationOnce(async () => {
      stored = [...ALL]
      return BATCH
    })
    let reloadsWhenArmed = -1
    vi.mocked(armGrowIn).mockImplementationOnce(() => {
      reloadsWhenArmed = reloadGate.mock.calls.length
      return () => {}
    })
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(polite()).toContain('Restored security VOO'))
    expect(armGrowIn).toHaveBeenCalledTimes(1)
    expect(reloadsWhenArmed).toBe(1) // onDeleted's reload only: armed before onRestored's
    const finder = vi.mocked(armGrowIn).mock.calls[0][0] as () => Element | null
    expect(finder()).toBe(row(1))
    // A restoredRow that answers with something else (a caller's fallback for the caret) never grows.
    const back = row(1) as HTMLElement
    const stand = document.createElement('div')
    stand.dataset.row = '1'
    back.replaceWith(stand)
    expect(finder()).toBeNull()
  })

  it('arms no grow when the Undo is refused', async () => {
    request.mockImplementationOnce(deletes(1))
    vi.mocked(undoBatch).mockRejectedValueOnce(new ApiError('Later changes touched these rows — undo those first', 409))
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(alerts()).toContain('Later changes touched these rows'))
    expect(armGrowIn).not.toHaveBeenCalled()
  })
})

describe('a hook owned by the row it deletes (review #4)', () => {
  it('still finds, reveals, flashes and focuses the row an Undo brings back', async () => {
    request.mockImplementationOnce(deletes(1))
    vi.mocked(undoBatch).mockImplementationOnce(async () => {
      stored = [...ALL]
      return BATCH
    })
    render(
      <ToastProvider>
        <RowOwnedList />
      </ToastProvider>,
    )
    const del = screen.getByRole('button', { name: 'Delete VOO' })
    del.focus()
    fireEvent.click(del)
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(polite()).toContain('Restored security VOO'))
    const back = row(1) as HTMLElement
    expect(back.hasAttribute('data-flash')).toBe(true)
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(back)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete VOO' }))
  })
})

describe('the caret never falls to <body> (spec §6.3, review #5)', () => {
  it('holds the Undo control while its request is pending', async () => {
    request.mockImplementationOnce(deletes(1))
    const answer = deferred<ActivityBatch>()
    vi.mocked(undoBatch).mockReturnValueOnce(answer.promise)
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    const undo = await screen.findByRole('button', { name: 'Undo' })
    undo.focus()
    fireEvent.click(undo)
    expect(undo.getAttribute('aria-busy')).toBe('true')
    expect(document.activeElement).toBe(undo)
    stored = [...ALL]
    answer.resolve(BATCH)
    await waitFor(() => expect(polite()).toContain('Restored security VOO'))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit VOO' }))
  })

  it('returns to a surviving control when a restored row is absent from the current list', async () => {
    request.mockImplementationOnce(deletes(1))
    vi.mocked(undoBatch).mockResolvedValueOnce(BATCH)
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Delete VOO' }))
    const undo = await screen.findByRole('button', { name: 'Undo' })
    undo.focus()
    fireEvent.click(undo)
    await waitFor(() => expect(polite()).toContain('Restored security VOO'))
    expect(row(1)).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete VTI' }))
  })

  it('preserves a newer focus choice even when the caller supplies a delete fallback', async () => {
    const answer = deferred<{ batchId: string | null }>()
    request.mockReturnValueOnce(answer.promise)
    renderList()
    const del = screen.getByRole('button', { name: 'Delete VOO' })
    del.focus()
    fireEvent.click(del)
    const elsewhere = screen.getByRole('button', { name: 'Edit BND' })
    elsewhere.focus()
    stored = stored.filter((s) => s.id !== 1)
    answer.resolve({ batchId: 'b-1' })
    await waitFor(() => expect(polite()).toContain('Deleted security VOO'))
    expect(document.activeElement).toBe(elsewhere)
  })

  it('with no focusAfter, goes to the row that stood after the deleted one, where the delete was pressed', async () => {
    request.mockImplementationOnce(deletes(1))
    renderList({ withFocusAfter: false })
    const del = screen.getByRole('button', { name: 'Delete VOO' })
    del.focus()
    fireEvent.click(del)
    await waitFor(() => expect(polite()).toContain('Deleted security VOO'))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete VTI' }))
  })

  it('…to the row before it when the last row goes', async () => {
    request.mockImplementationOnce(deletes(3))
    renderList({ withFocusAfter: false })
    const del = screen.getByRole('button', { name: 'Delete BND' })
    del.focus()
    fireEvent.click(del)
    await waitFor(() => expect(polite()).toContain('Deleted security BND'))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete VTI' }))
  })

  it('leaves the caret where the user put it while the delete ran', async () => {
    const answer = deferred<{ batchId: string | null }>()
    request.mockReturnValueOnce(answer.promise)
    renderList({ withFocusAfter: false })
    const del = screen.getByRole('button', { name: 'Delete VOO' })
    del.focus()
    fireEvent.click(del)
    const elsewhere = screen.getByRole('button', { name: 'Edit BND' })
    elsewhere.focus()
    stored = stored.filter((s) => s.id !== 1)
    answer.resolve({ batchId: 'b-1' })
    await waitFor(() => expect(polite()).toContain('Deleted security VOO'))
    expect(document.activeElement).toBe(elsewhere)
  })

  it('hands the caret back to the list (focusAfter) when the Undo is refused', async () => {
    request.mockImplementationOnce(deletes(1))
    vi.mocked(undoBatch).mockRejectedValueOnce(new ApiError('Later changes touched these rows — undo those first', 409))
    renderList()
    const del = screen.getByRole('button', { name: 'Delete VOO' })
    del.focus()
    fireEvent.click(del)
    const undo = await screen.findByRole('button', { name: 'Undo' })
    undo.focus()
    fireEvent.click(undo)
    await waitFor(() => expect(alerts()).toContain('Later changes touched these rows'))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete VTI' }))
  })

  it('…and to the row beside the deleted one when there is no focusAfter', async () => {
    request.mockImplementationOnce(deletes(1))
    vi.mocked(undoBatch).mockRejectedValueOnce(new ApiError('Later changes touched these rows — undo those first', 409))
    renderList({ withFocusAfter: false })
    const del = screen.getByRole('button', { name: 'Delete VOO' })
    del.focus()
    fireEvent.click(del)
    const undo = await screen.findByRole('button', { name: 'Undo' })
    undo.focus()
    fireEvent.click(undo)
    await waitFor(() => expect(alerts()).toContain('Later changes touched these rows'))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete VTI' }))
  })
})

// A named destination that cannot take the caret (2026-12-16 secondary tabs UX spec §3.2: the row kebab a
// browser without the Popover API hides) falls through to the row beside the deleted one.
function UnfocusableDestinationList() {
  const [rows, setRows] = useState<Security[]>(stored)
  const remove = useDeleteWithUndo()
  return (
    <ul>
      {rows.map((row) => (
        <li key={row.id} data-row={row.id}>
          <button type="button" disabled data-row-more>More {row.ticker}</button>
          <button
            type="button"
            onClick={(event) => {
              results.push(
                remove({
                  name: `security ${row.ticker}`,
                  row: event.currentTarget.closest('li'),
                  request,
                  onDeleted: async () => setRows([...stored]),
                  focusAfter: () => document.querySelector<HTMLElement>('[data-row="2"] [data-row-more]'),
                  restoredRow: () => document.querySelector<HTMLElement>(`[data-row="${row.id}"]`),
                }),
              )
            }}
          >
            Delete {row.ticker}
          </button>
        </li>
      ))}
    </ul>
  )
}

describe('useDeleteWithUndo — a destination that cannot take the caret', () => {
  it('falls through to the row beside the deleted one, where the delete was pressed', async () => {
    request.mockImplementationOnce(deletes(1))
    render(<ToastProvider><UnfocusableDestinationList /></ToastProvider>)
    const del = screen.getByRole('button', { name: 'Delete VOO' })
    del.focus()
    fireEvent.click(del)
    await waitFor(() => expect(polite()).toContain('Deleted security VOO'))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete VTI' }))
  })
})
