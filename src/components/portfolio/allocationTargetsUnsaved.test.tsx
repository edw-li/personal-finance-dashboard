import type { ReactElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveAllocationTargets } from '../../api/allocation'
import type { AllocationData } from '../../api/allocation'
import AllocationTargetEditor from './AllocationTargetEditor'
import DetailPanelProvider, { useDetailPanel } from '../details/DetailPanelProvider'
import ToastProvider from '../ToastProvider'
import { installRealisticFocus } from '../../testing/realisticFocus'

// The allocation targets editor's "Unsaved changes" (2026-12-09 dialog polish spec §5): the SaveStatus dirty
// line, beside Save, shown while closing the editor would lose typed targets (§4.2: "the rows differ from the
// saved targets"). Invented book: a saved 65/35 equity–bond split over a book that also holds cash.

vi.mock('../../api/allocation', async (original) => ({
  ...await original<typeof import('../../api/allocation')>(),
  saveAllocationTargets: vi.fn(), saveClassification: vi.fn(),
}))
vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn() }))

const savedSet = (updatedAt: string, equity: string, bonds: string): AllocationData['target_set'] => ({
  id: 41, scope_key: 'person:4', dimension: 'asset_class', state: 'active', updated_at: updatedAt,
  targets: [{ key: 'equity', target_pct: equity, tolerance_pp: '5' }, { key: 'bonds', target_pct: bonds, tolerance_pp: '5' }],
})

const book: AllocationData = {
  by: 'asset_class', scope_key: 'person:4', total_market_value: '1250.00', as_of: '2031-05-02T00:00:00Z',
  latest_quote_at: '2031-05-03T00:00:00Z', source_href: '/portfolio?section=holdings&owner=4',
  slices: [
    { key: 'equity', label: 'Equity', market_value: '875.00', weight_pct: '0.700000', holdings: 2, is_unknown: false, members: [] },
    { key: 'bonds', label: 'Bonds', market_value: '250.00', weight_pct: '0.200000', holdings: 1, is_unknown: false, members: [] },
    { key: 'cash', label: 'Cash', market_value: '125.00', weight_pct: '0.100000', holdings: 1, is_unknown: false, members: [] },
  ],
  coverage: { holding_count: 4, priced_count: 4, unpriced_count: 0, classified_count: 4,
    classified_market_value: '1250.00', unknown_market_value: '0.00', classified_weight_pct: '1', warnings: [],
    unpriced_holdings: [] },
  target_set: savedSet('2031-04-20T00:00:00Z', '65', '35'), draft_target_set: null, drift: [],
}

/** The same book with one holding not yet classified: the form offers Classify. */
const withGap: AllocationData = {
  ...book, total_market_value: '1400.00',
  slices: [...book.slices,
    { key: '__unknown__', label: 'Unknown', market_value: '150.00', weight_pct: '0.107143', holdings: 1, is_unknown: true, members: [] }],
  coverage: { ...book.coverage, holding_count: 5, priced_count: 5, unknown_market_value: '150.00' },
}

let restoreFocus: () => void = () => {}
beforeEach(() => {
  vi.clearAllMocks()
  restoreFocus = installRealisticFocus()
})
afterEach(() => {
  cleanup()
  restoreFocus()
})

const inTheApp = (ui: ReactElement) => <ToastProvider><DetailPanelProvider>{ui}</DetailPanelProvider></ToastProvider>
const targetsDialog = () => screen.getByRole('dialog', { name: 'Allocation targets — Asset class' })
const box = (label: string) => within(targetsDialog()).getByLabelText(label) as HTMLInputElement
const cue = () => within(targetsDialog()).queryByText('Unsaved changes')
const type = (label: string, value: string) => fireEvent.change(box(label), { target: { value } })
const press = (name: string) => fireEvent.click(within(targetsDialog()).getByRole('button', { name }))
const openEditor = () => fireEvent.click(screen.getByRole('button', { name: /^(Edit|Set) targets$/ }))

/** What AllocationPanel's classify does first: put the dialog layer away (AllocationPanel:85-89). */
function ClassifyFromTheForm() {
  const panel = useDetailPanel()
  return <AllocationTargetEditor data={withGap} owner={4} onChanged={vi.fn()} unclassifiedCount={1}
    onClassify={() => panel?.close()} />
}

describe('the allocation targets editor says "Unsaved changes" (dialog polish spec §5)', () => {
  it('says nothing on open: neither the saved targets nor the zero rows seeded beside them are a change', () => {
    render(inTheApp(<AllocationTargetEditor data={book} owner={4} onChanged={vi.fn()} />))
    openEditor()
    expect(box('Equity target percent').value).toBe('65')
    // Cash has no saved target: the form seeds it a zero row, which the reader did not type.
    expect(box('Cash / cash equivalents target percent').value).toBe('0')
    expect(cue()).toBeNull()
    cleanup()
    // A book with no saved targets at all opens on zero rows alone, and says nothing either.
    render(inTheApp(<AllocationTargetEditor data={{ ...book, target_set: null }} owner={4} onChanged={vi.fn()} />))
    openEditor()
    expect(box('Equity target percent').value).toBe('0')
    expect(cue()).toBeNull()
  })

  it('says it beside Save, after Close editor, once a target is typed, and not once it is typed back', () => {
    render(inTheApp(<AllocationTargetEditor data={book} owner={4} onChanged={vi.fn()} />))
    openEditor()
    type('Equity target percent', '72')
    const said = cue() as HTMLElement
    expect(said.className).toBe('save-status save-status-dirty')
    const foot = said.parentElement as HTMLElement
    expect(foot.className).toBe('form-actions dialog-foot')
    expect([...foot.children].map((child) => child.textContent)).toEqual(['Save draft', 'Activate targets', 'Close editor', 'Unsaved changes'])
    type('Equity target percent', '65')
    expect(cue()).toBeNull()
    // A tolerance is typed input too.
    type('Bonds tolerance percentage points', '3')
    expect(cue()).not.toBeNull()
    type('Bonds tolerance percentage points', '5')
    expect(cue()).toBeNull()
  })

  it('counts a removed target and an added category as changes', () => {
    render(inTheApp(<AllocationTargetEditor data={book} owner={4} onChanged={vi.fn()} />))
    openEditor()
    press('Remove Bonds target')
    expect(cue()).not.toBeNull()
    press('Close editor')
    // Close editor ends the edit: the next press opens a fresh form from the saved targets, with nothing to say.
    openEditor()
    expect(box('Bonds target percent').value).toBe('35')
    expect(cue()).toBeNull()
    fireEvent.change(within(targetsDialog()).getByRole('combobox'), { target: { value: 'real_assets' } })
    expect(cue()).toBeNull()
    press('Add')
    expect(box('Real assets target percent').value).toBe('0')
    expect(cue()).not.toBeNull()
  })

  it('is quiet while a save is on the wire, and says it again when the save fails, the typing kept', async () => {
    let fail!: (reason: Error) => void
    vi.mocked(saveAllocationTargets).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    render(inTheApp(<AllocationTargetEditor data={book} owner={4} onChanged={vi.fn()} />))
    openEditor()
    type('Equity target percent', '60')
    type('Bonds target percent', '40')
    expect(cue()).not.toBeNull()
    press('Save draft')
    expect(within(targetsDialog()).getByRole('button', { name: 'Save draft' }).getAttribute('aria-busy')).toBe('true')
    expect(cue()).toBeNull()
    await act(async () => { fail(new Error('The line went quiet')) })
    expect(within(targetsDialog()).getByText('The line went quiet')).toBeTruthy()
    expect(box('Equity target percent').value).toBe('60')
    expect(cue()).not.toBeNull()
  })

  it('leaves nothing said behind a save: the dialog it closes holds the rows it saved', async () => {
    vi.mocked(saveAllocationTargets).mockResolvedValue({ data: {} as never, headers: new Headers() })
    const onChanged = vi.fn()
    render(inTheApp(<AllocationTargetEditor data={book} owner={4} onChanged={onChanged} />))
    openEditor()
    type('Equity target percent', '60')
    type('Bonds target percent', '40')
    press('Activate targets')
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce())
    expect(screen.queryByRole('dialog')).toBeNull()
    // The closed editor waits in the dialog layer's holder (keepMounted), its form still showing the saved rows.
    const form = document.querySelector('.allocation-target-form') as HTMLElement
    expect(form.closest('.dialog-holder')).not.toBeNull()
    expect((form.querySelector('input[aria-label="Equity target percent"]') as HTMLInputElement).value).toBe('60')
    expect(document.querySelector('.save-status-dirty')).toBeNull()
  })

  it('goes with the form when a newer saved set starts it over', () => {
    const editor = (data: AllocationData) => inTheApp(<AllocationTargetEditor data={data} owner={4} onChanged={vi.fn()} />)
    const { rerender } = render(editor(book))
    openEditor()
    type('Equity target percent', '72')
    expect(cue()).not.toBeNull()
    rerender(editor({ ...book, target_set: savedSet('2031-04-27T00:00:00Z', '55', '45') }))
    expect(box('Equity target percent').value).toBe('55')
    expect(cue()).toBeNull()
  })

  it('still says it for the targets Classify keeps, when the editor opens again', () => {
    render(inTheApp(<ClassifyFromTheForm />))
    openEditor()
    type('Equity target percent', '72')
    expect(cue()).not.toBeNull()
    press('Classify these 1 holding')
    expect(screen.queryByRole('dialog')).toBeNull()
    openEditor()
    expect(box('Equity target percent').value).toBe('72')
    expect(cue()).not.toBeNull()
  })
})
