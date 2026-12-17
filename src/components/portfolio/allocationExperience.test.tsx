import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { allocationLabel, displayLabel, saveAllocationTargets } from '../../api/allocation'
import type { AllocationData } from '../../api/allocation'
import AllocationTargetEditor from './AllocationTargetEditor'
import DetailPanelProvider, { useDetailPanel } from '../details/DetailPanelProvider'
import ToastProvider from '../ToastProvider'
import { ConfirmProvider } from '../feedback/confirm'
import { installRealisticFocus } from '../../testing/realisticFocus'
import { undoBatch } from '../../api/lifecycle'
import { exposureCsv, exposureOption } from './allocationChartOptions'

vi.mock('../../api/allocation', async (original) => ({
  ...await original<typeof import('../../api/allocation')>(),
  saveAllocationTargets: vi.fn(), saveClassification: vi.fn(),
}))
vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn() }))

const data: AllocationData = {
  by: 'asset_class', scope_key: 'person:7', total_market_value: '500.00', as_of: '2026-09-10T00:00:00Z',
  latest_quote_at: '2026-09-11T00:00:00Z', source_href: '/portfolio?section=holdings&owner=7',
  slices: [
    { key: 'equity', label: 'Equity', market_value: '200.00', weight_pct: '0.400000', holdings: 1, is_unknown: false, members: [] },
    { key: '__unknown__', label: 'Unknown', market_value: '300.00', weight_pct: '0.600000', holdings: 1, is_unknown: true, members: [] },
  ], coverage: { holding_count: 3, priced_count: 2, unpriced_count: 1, classified_count: 1,
    classified_market_value: '200.00', unknown_market_value: '300.00', classified_weight_pct: '0.4', warnings: [],
    unpriced_holdings: [{ security_id: 3, ticker: 'GAP', name: 'Missing quote', account: null, shares: '10',
      market_value: null, quoted_at: null, classification_source: 'Existing records', classification_reviewed_at: null }],
  }, target_set: null, draft_target_set: null, drift: [],
}

// Browser focus rules (dialog surfaces spec §10.1, I7): the page under a dialog is inert and refuses the
// caret, so every focus assertion below is one a browser would make too.
let restoreFocus: () => void = () => {}
beforeEach(() => {
  vi.clearAllMocks()
  restoreFocus = installRealisticFocus()
})
afterEach(() => {
  cleanup()
  restoreFocus()
})

/** The editor as the app renders it: under the toast and detail panel providers, whose dialog layer holds
 *  the targets form (2026-12-09 dialog surfaces spec #14), and the confirm provider between them, which
 *  asks before typed targets are put away (2026-12-09 dialog polish D35). */
const inTheApp = (ui: ReactElement) =>
  <ToastProvider><ConfirmProvider><DetailPanelProvider>{ui}</DetailPanelProvider></ConfirmProvider></ToastProvider>
const question = () => screen.queryByRole('alertdialog', { name: 'Discard your changes?' })
/** The question's answer lands through a promise. */
const answer = async (name: 'Discard' | 'Keep editing') => {
  fireEvent.click(screen.getByRole('button', { name }))
  await act(async () => {})
}
const targetsDialog = () => screen.getByRole('dialog', { name: 'Allocation targets — Asset class' })
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull()
const box = (label: string) => within(targetsDialog()).getByLabelText(label) as HTMLInputElement

describe('allocation targets', () => {
  it('focuses the first editable target and returns Escape to the trigger', async () => {
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={vi.fn()} />))
    const trigger = screen.getByRole('button', { name: 'Set targets' })
    fireEvent.click(trigger)
    const target = box('Equity target percent')
    await waitFor(() => expect(document.activeElement).toBe(target))
    fireEvent.keyDown(target, { key: 'Escape' })
    // Closed, the editor waits in the dialog layer's hidden holder (keepMounted) rather than unmounting.
    noDialog()
    expect(target.closest('.dialog-holder')).not.toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('focuses the targets trigger when logged Undo fails after the editor closes', async () => {
    vi.mocked(saveAllocationTargets).mockResolvedValue({ data: {} as never, headers: new Headers({ 'X-Change-Batch': 'target-batch' }) })
    vi.mocked(undoBatch).mockRejectedValueOnce(new Error('A later change prevents this Undo'))
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={vi.fn()} />))
    const trigger = screen.getByRole('button', { name: 'Set targets' })
    fireEvent.click(trigger)
    fireEvent.change(box('Equity target percent'), { target: { value: '100' } })
    fireEvent.click(within(targetsDialog()).getByRole('button', { name: 'Save draft' }))
    const undo = await screen.findByRole('button', { name: 'Undo' })
    noDialog()
    undo.focus()
    fireEvent.click(undo)
    await screen.findByText('A later change prevents this Undo')
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    expect(undoBatch).toHaveBeenCalledWith('target-batch')
  })

  it('shows progress only on the allocation action that was pressed', () => {
    vi.mocked(saveAllocationTargets).mockReturnValueOnce(new Promise(() => {}))
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={vi.fn()} />))
    fireEvent.click(screen.getByRole('button', { name: 'Set targets' }))
    fireEvent.change(box('Equity target percent'), { target: { value: '100' } })
    fireEvent.click(within(targetsDialog()).getByRole('button', { name: 'Save draft' }))
    expect(within(targetsDialog()).getByRole('button', { name: 'Save draft' }).getAttribute('aria-busy')).toBe('true')
    const activate = within(targetsDialog()).getByRole('button', { name: 'Activate targets' })
    expect(activate.getAttribute('aria-busy')).toBeNull()
    expect(activate.getAttribute('aria-disabled')).toBe('true')
  })
  it('seeds only classified categories, offers no Unclassified target, and points at the classify path', async () => {
    vi.mocked(saveAllocationTargets).mockResolvedValue({ data: {} as never, headers: new Headers() })
    const onChanged = vi.fn()
    const onClassify = vi.fn()
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={onChanged} onClassify={onClassify} unclassifiedCount={1} />))
    fireEvent.click(screen.getByRole('button', { name: 'Set targets' }))
    const dialog = targetsDialog()
    // No __unknown__ row (spec §13): a gap to close, not a category to hold a weight.
    expect(within(dialog).queryByLabelText('Unknown target percent')).toBeNull()
    expect(within(dialog).queryByLabelText('Unclassified target percent')).toBeNull()
    const add = within(dialog).getByRole('combobox') as HTMLSelectElement
    expect([...add.options].map((option) => option.textContent)).toEqual([
      'Choose a category', 'Bonds', 'Cash / cash equivalents', 'Real assets', 'Mixed', 'Other',
    ])
    // 300 of the 500 priced book has no classification — the form says so and hands over the verb.
    expect(within(dialog).getByText(/Unclassified holdings are 60\.0% of the priced book — classify them first\./)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Classify these 1 holding' }))
    expect(onClassify).toHaveBeenCalledOnce()
    // Activation still needs exactly 100% — and stays available, drift stays honest.
    fireEvent.change(box('Equity target percent'), { target: { value: '60' } })
    expect(within(dialog).getByRole('button', { name: 'Activate targets' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce())
    expect(saveAllocationTargets).toHaveBeenCalledWith('asset_class', 7, 'draft', [
      { key: 'equity', target_pct: '60', tolerance_pp: '0' },
    ])
  })

  it('keeps input after a failed activation and sends percentage-point tolerance explicitly', async () => {
    vi.mocked(saveAllocationTargets).mockRejectedValue(new Error('Connection interrupted'))
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={vi.fn()} />))
    fireEvent.click(screen.getByRole('button', { name: 'Set targets' }))
    fireEvent.change(box('Equity target percent'), { target: { value: '100' } })
    fireEvent.change(box('Equity tolerance percentage points'), { target: { value: '5' } })
    fireEvent.click(within(targetsDialog()).getByRole('button', { name: 'Activate targets' }))
    await screen.findByText('Connection interrupted')
    // The refusal is said inside the still-open dialog, the typing kept.
    expect(within(targetsDialog()).getByText('Connection interrupted')).toBeTruthy()
    expect(box('Equity target percent').value).toBe('100')
    expect(saveAllocationTargets).toHaveBeenCalledWith('asset_class', 7, 'active', [
      { key: 'equity', target_pct: '100', tolerance_pp: '5' },
    ])
    // Without the callback the hint still states the share; only the action is absent.
    expect(screen.getByText(/Unclassified holdings are 60\.0%/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Classify these/ })).toBeNull()
  })

  it('labels a saved Unclassified drift row by the page word, not the wire word', () => {
    const drifted: AllocationData = { ...data, target_set: { id: 1, scope_key: 'person:7', dimension: 'asset_class', state: 'active', updated_at: '2026-09-01T00:00:00Z',
      targets: [{ key: 'equity', target_pct: '40', tolerance_pp: '5' }, { key: '__unknown__', target_pct: '60', tolerance_pp: '5' }] },
      drift: [
        { key: 'equity', label: 'Equity', market_value: '200.00', weight_pct: '0.4', target_pct: '40', tolerance_pp: '5', drift_pp: '0.00', drift_amount: '0.00', outside_tolerance: false, has_unpriced: false },
        { key: '__unknown__', label: 'Unknown', market_value: '300.00', weight_pct: '0.6', target_pct: '60', tolerance_pp: '5', drift_pp: '0.00', drift_amount: '0.00', outside_tolerance: false, has_unpriced: false },
      ] }
    render(<AllocationTargetEditor data={drifted} owner={7} onChanged={vi.fn()} />)
    expect(screen.getByRole('rowheader', { name: 'Unclassified' })).toBeTruthy()
    expect(screen.queryByRole('rowheader', { name: 'Unknown' })).toBeNull()
  })
})

// --- The targets editor in its dialog (2026-12-09 dialog surfaces spec #14) --------------------------------

/** What AllocationPanel's classify does (AllocationPanel:82-89): close the dialog layer first, then send the
 *  caret to the Security classifications card in the effect of the commit that renders its list. */
function ClassifyLikeThePanel() {
  const panel = useDetailPanel()
  const [tick, setTick] = useState(0)
  const select = useRef<HTMLSelectElement>(null)
  useEffect(() => {
    if (tick > 0) select.current?.focus()
  }, [tick])
  return <>
    <AllocationTargetEditor data={data} owner={7} onChanged={vi.fn()} unclassifiedCount={1}
      onClassify={() => { panel?.close(); setTick((value) => value + 1) }} />
    <select ref={select} aria-label="GAP asset class"><option>Unclassified</option></select>
  </>
}

const withDraft = (updatedAt: string, targetPct: string): AllocationData => ({
  ...data,
  draft_target_set: { id: 2, scope_key: 'person:7', dimension: 'asset_class', state: 'draft', updated_at: updatedAt,
    targets: [{ key: 'equity', target_pct: targetPct, tolerance_pp: '5' }] },
})

describe('the targets editor in its dialog (dialog surfaces spec #14)', () => {
  it('opens as a dialog named for its dimension; the trigger keeps its label (D18)', () => {
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={vi.fn()} />))
    const trigger = screen.getByRole('button', { name: 'Set targets' })
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    noDialog()
    fireEvent.click(trigger)
    const dialog = targetsDialog()
    expect(dialog.classList.contains('dialog-m')).toBe(true)
    // The trigger never turns into "Close editor": that name is the dialog's foot button now.
    expect(trigger.textContent).toBe('Set targets')
    const close = within(dialog).getByRole('button', { name: 'Close editor' })
    const foot = close.parentElement as HTMLElement
    expect(foot.className).toBe('form-actions dialog-foot')
    expect([...foot.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Save draft', 'Activate targets', 'Close editor'])
    // On open the first target cell takes the caret (AllocationTargetEditor:65-68 on main).
    expect(document.activeElement).toBe(box('Equity target percent'))
  })

  // × and Escape are the reader's closes: the typing is unsaved, so they ask first, and Discard closes
  // (2026-12-09 dialog polish D35). Close editor is the form's own, explicit button: it never asks.
  it('closes from Close editor, × and Escape, back on the trigger, the typing gone as main’s unmount took it', async () => {
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={vi.fn()} />))
    const trigger = screen.getByRole('button', { name: 'Set targets' })
    const ways: Array<[string, () => Promise<void>]> = [
      ['Close editor', async () => {
        fireEvent.click(within(targetsDialog()).getByRole('button', { name: 'Close editor' }))
        expect(question()).toBeNull()
      }],
      ['×', async () => {
        fireEvent.click(within(targetsDialog()).getByRole('button', { name: 'Close' }))
        expect(question()).toBeTruthy()
        await answer('Discard')
      }],
      ['Escape', async () => {
        fireEvent.keyDown(box('Equity target percent'), { key: 'Escape' })
        expect(question()).toBeTruthy()
        await answer('Discard')
      }],
    ]
    for (const [way, close] of ways) {
      fireEvent.click(trigger)
      expect(box('Equity target percent').value, way).toBe('0')
      fireEvent.change(box('Equity target percent'), { target: { value: '55' } })
      await close()
      noDialog()
      expect(document.activeElement, way).toBe(trigger)
    }
    fireEvent.click(trigger)
    expect(box('Equity target percent').value).toBe('0')
  })

  // 2026-12-09 dialog polish D33, replacing D6: a click on the backdrop closes it as Escape does — at once
  // when the rows are as seeded, after the question when typed targets would be lost (D34, D35).
  it('closes on a click on the backdrop, asking first only when typed targets would be lost (D33, D35)', async () => {
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={vi.fn()} />))
    const trigger = screen.getByRole('button', { name: 'Set targets' })
    const clickOutside = () => {
      const backdrop = document.querySelector('.dialog-backdrop') as HTMLElement
      fireEvent.pointerDown(backdrop)
      fireEvent.click(backdrop)
    }
    fireEvent.click(trigger)
    clickOutside()
    expect(question()).toBeNull()
    noDialog()
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    fireEvent.change(box('Equity target percent'), { target: { value: '55' } })
    const caret = document.activeElement
    clickOutside()
    expect(question()).toBeTruthy()
    await answer('Keep editing')
    expect(question()).toBeNull()
    expect(box('Equity target percent').value).toBe('55')
    expect(document.activeElement).toBe(caret)
    // Typed back to the seeded rows: nothing would be lost, nothing asks.
    fireEvent.change(box('Equity target percent'), { target: { value: '0' } })
    clickOutside()
    expect(question()).toBeNull()
    noDialog()
  })

  it('keeps the typed targets when Classify puts the dialog away, the caret where Classify sends it (I10)', () => {
    render(inTheApp(<ClassifyLikeThePanel />))
    const trigger = screen.getByRole('button', { name: 'Set targets' })
    fireEvent.click(trigger)
    fireEvent.change(box('Equity target percent'), { target: { value: '55' } })
    fireEvent.click(within(targetsDialog()).getByRole('button', { name: 'Classify these 1 holding' }))
    noDialog()
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'GAP asset class' }))
    fireEvent.click(trigger)
    expect(box('Equity target percent').value).toBe('55')
    expect(document.activeElement).toBe(box('Equity target percent'))
  })

  it('closes after a save, the caret on the trigger, the Undo offered, the next press a fresh form', async () => {
    vi.mocked(saveAllocationTargets).mockResolvedValue({ data: {} as never, headers: new Headers({ 'X-Change-Batch': 'target-batch' }) })
    const onChanged = vi.fn()
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={onChanged} />))
    const trigger = screen.getByRole('button', { name: 'Set targets' })
    fireEvent.click(trigger)
    fireEvent.change(box('Equity target percent'), { target: { value: '100' } })
    fireEvent.click(within(targetsDialog()).getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce())
    noDialog()
    expect(document.activeElement).toBe(trigger)
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeTruthy()
    fireEvent.click(trigger)
    expect(box('Equity target percent').value).toBe('0')
  })

  it('starts the form over when the saved set changes under it (keyed by dimension, scope and updated_at)', () => {
    const editor = (draft: AllocationData) => inTheApp(<AllocationTargetEditor data={draft} owner={7} onChanged={vi.fn()} />)
    const { rerender } = render(editor(withDraft('2026-09-01T00:00:00Z', '40')))
    fireEvent.click(screen.getByRole('button', { name: 'Edit targets' }))
    expect(box('Equity target percent').value).toBe('40')
    fireEvent.change(box('Equity target percent'), { target: { value: '55' } })
    // A reload that changed nothing keeps the typing…
    rerender(editor(withDraft('2026-09-01T00:00:00Z', '40')))
    expect(box('Equity target percent').value).toBe('55')
    // …a set saved since starts the form over from it, its first cell revealed as every mount did inline.
    rerender(editor(withDraft('2026-09-02T00:00:00Z', '45')))
    expect(box('Equity target percent').value).toBe('45')
    expect(document.activeElement).toBe(box('Equity target percent'))
  })

  it('holds ×, Escape and Close editor while a save is on the wire', async () => {
    let finish!: () => void
    vi.mocked(saveAllocationTargets).mockReturnValueOnce(new Promise((resolve) => {
      finish = () => resolve({ data: {} as never, headers: new Headers() })
    }))
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={vi.fn()} />))
    fireEvent.click(screen.getByRole('button', { name: 'Set targets' }))
    const dialog = targetsDialog()
    fireEvent.change(box('Equity target percent'), { target: { value: '100' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save draft' }))
    const x = within(dialog).getByRole('button', { name: 'Close' })
    const close = within(dialog).getByRole('button', { name: 'Close editor' })
    await waitFor(() => expect(x.getAttribute('aria-disabled')).toBe('true'))
    expect(close.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(x)
    fireEvent.click(close)
    fireEvent.keyDown(box('Equity target percent'), { key: 'Escape' })
    expect(targetsDialog()).toBe(dialog)
    await act(async () => {
      finish()
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

/** jsdom has no Web Animations, and without them the provider keeps no exit copy: stubbing `animate` opts in. */
function withAnimations(run: () => Promise<void>): Promise<void> {
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
  return run().finally(() => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
  })
}

describe('what the targets dialog says as it goes (2026-12-09 dialog polish spec §6.1)', () => {
  it('an activation that closes it says "Activated" on the way out', () => withAnimations(async () => {
    vi.mocked(saveAllocationTargets).mockResolvedValue({ data: {} as never, headers: new Headers() })
    const onChanged = vi.fn()
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={onChanged} />))
    fireEvent.click(screen.getByRole('button', { name: 'Set targets' }))
    fireEvent.change(box('Equity target percent'), { target: { value: '100' } })
    fireEvent.click(within(targetsDialog()).getByRole('button', { name: 'Activate targets' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce())
    noDialog()
    const copy = document.querySelector('.dialog-layer.is-beating') as HTMLElement
    expect(copy.querySelector('.busy-button.is-success .busy-button-label')?.textContent).toBe('Activated')
  }))

  it('Classify while a save is on the wire puts it away with the plain fade: nothing says the save is done', () => withAnimations(async () => {
    vi.mocked(saveAllocationTargets).mockReturnValueOnce(new Promise(() => {}))
    render(inTheApp(<ClassifyLikeThePanel />))
    fireEvent.click(screen.getByRole('button', { name: 'Set targets' }))
    fireEvent.change(box('Equity target percent'), { target: { value: '40' } })
    fireEvent.click(within(targetsDialog()).getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(within(targetsDialog()).getByRole('button', { name: 'Close' }).getAttribute('aria-disabled')).toBe('true'))
    fireEvent.click(within(targetsDialog()).getByRole('button', { name: 'Classify these 1 holding' }))
    noDialog()
    expect(document.querySelector('.dialog-layer.is-leaving')).not.toBeNull()
    expect(document.querySelector('.is-beating, .is-beat, .is-success')).toBeNull()
  }))
})

it('spells the catch-all slice Unclassified in the donut and the export, and keeps missing prices blank', () => {
  const option = exposureOption(data) as unknown as { series: { data: { name: string; allocationKey: string; value: number }[] }[] }
  expect(option.series[0].data.map((row) => row.allocationKey)).toEqual(['equity', '__unknown__'])
  // The wire says "Unknown"; the page says what it means (2026-09-13 polish §13).
  expect(option.series[0].data.map((row) => row.name)).toEqual(['Equity', 'Unclassified'])
  expect(option.series[0].data.reduce((sum, row) => sum + row.value, 0)).toBe(500)
  const csv = exposureCsv(data)
  expect(csv.rows[1].slice(0, 4)).toEqual(['Unclassified', '300.00', '60.0000', 'Unclassified'])
  expect(csv.rows[2].slice(0, 4)).toEqual(['Unpriced: GAP', '', '', 'Value unavailable'])
  expect(csv.rows[1]).toContain('person:7')
  expect(allocationLabel('__unknown__', 'asset_class')).toBe('Unclassified')
  expect(displayLabel('__unknown__', 'Unknown', 'asset_class')).toBe('Unclassified')
  expect(displayLabel('equity', 'Equity', 'asset_class')).toBe('Equity')
})

// "Unclassified" is a claim about the ASSET CLASS gap the classifications card closes. On every
// other dimension the catch-all is the server's own word for a missing fact, and renaming it
// would promise a fix this page does not offer (P2 review round 1).
it('leaves the catch-all in the wire’s words on every dimension but asset class', () => {
  expect(displayLabel('__unknown__', 'Unknown industry', 'industry')).toBe('Unknown industry')
  expect(displayLabel('__unknown__', 'Unknown', 'account')).toBe('Unknown')
  expect(allocationLabel('__unknown__', 'industry')).toBe('Unknown')
  expect(allocationLabel('__unknown__', 'geography')).toBe('Unknown')
  const byIndustry: AllocationData = { ...data, by: 'industry',
    slices: [{ ...data.slices[0], key: 'semis', label: 'Semiconductors' },
      { ...data.slices[1], label: 'Unknown industry' }] }
  const option = exposureOption(byIndustry) as unknown as { series: { data: { name: string }[] }[] }
  expect(option.series[0].data.map((row) => row.name)).toEqual(['Semiconductors', 'Unknown industry'])
  expect(exposureCsv(byIndustry).rows[1].slice(0, 4)).toEqual(['Unknown industry', '300.00', '60.0000', 'Unknown'])
})

// 2026-12-16 secondary tabs spec §4: with no targets set the card is one row — its title, the empty-state
// sentence and its action — and the drift explanation rides an info hint on the title. With targets set it
// is as it was.
describe('the targets card with no targets set (secondary tabs spec §4)', () => {
  const EXPLAINER = /^Targets are your planning choices\. Drift uses \$500\.00 in priced holdings · quotes from .+\. Positive drift means above target\.$/

  it('rests as one row: title with an info hint, the empty sentence and Set targets', () => {
    render(inTheApp(<AllocationTargetEditor data={data} owner={7} onChanged={vi.fn()} />))
    const card = screen.getByRole('region', { name: 'Allocation targets' })
    const row = card.querySelector(':scope > .card-title-row') as HTMLElement
    const title = within(row).getByRole('heading', { name: /^Your allocation targets/ })
    const hint = within(title).getByRole('button', { name: /^About Targets are your planning/ })
    expect(within(row).getByText('No active targets for this dimension and owner. Set your own weights when you are ready.')).toBeTruthy()
    expect(within(row).getByRole('button', { name: 'Set targets' })).toBeTruthy()
    // The explanation is not printed under the row any more…
    expect(card.querySelector(':scope > p.hint')?.textContent ?? '').not.toMatch(/planning choices/)
    expect(screen.queryByText(EXPLAINER)).toBeNull()
    // …it is the info hint's bubble, word for word.
    fireEvent.click(hint)
    expect(screen.getByRole('tooltip').textContent).toMatch(EXPLAINER)
  })

  it('keeps the missing-quotes note and the draft note under the row, where a reader still sees them', () => {
    render(inTheApp(<AllocationTargetEditor data={withDraft('2026-09-01T00:00:00Z', '40')} owner={7} onChanged={vi.fn()} />))
    const card = screen.getByRole('region', { name: 'Allocation targets' })
    expect(within(card).getByText('An unfinished draft is saved. Current drift still uses your active targets.')).toBeTruthy()
    expect(within(card).getByText(/Missing quotes are excluded from the priced book/)).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Edit targets' })).toBeTruthy()
  })

  it('with targets set, prints the explanation and the drift table as before, and no info hint', () => {
    const active: AllocationData = { ...data, target_set: { id: 1, scope_key: 'person:7', dimension: 'asset_class', state: 'active', updated_at: '2026-09-01T00:00:00Z',
      targets: [{ key: 'equity', target_pct: '100', tolerance_pp: '5' }] },
    drift: [{ key: 'equity', label: 'Equity', market_value: '200.00', weight_pct: '0.4', target_pct: '100', tolerance_pp: '5', drift_pp: '-60.00', drift_amount: '-300.00', outside_tolerance: true, has_unpriced: false }] }
    render(inTheApp(<AllocationTargetEditor data={active} owner={7} onChanged={vi.fn()} />))
    const card = screen.getByRole('region', { name: 'Allocation targets' })
    expect(within(card).getByText(EXPLAINER)).toBeTruthy()
    expect(within(card).queryByRole('button', { name: /^About / })).toBeNull()
    expect(within(card).getByRole('heading', { name: 'Your allocation targets' })).toBeTruthy()
    expect(within(card).getByRole('table')).toBeTruthy()
  })
})
