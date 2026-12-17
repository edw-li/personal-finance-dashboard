import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import { compReview, rsuGrant } from '../../testing/compFixtures'
import type { CompEventOut, ReviewPreviewOut, RsuGrantOut } from '../../types/api'
import ToastProvider from '../ToastProvider'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { ConfirmProvider } from '../feedback/confirm'
import { hintLabel } from '../InfoHint'
import { installRealisticFocus } from '../../testing/realisticFocus'
import CompReviewsPanel from './CompReviewsPanel'

vi.mock('../../api/comp', () => ({
  deleteEvent: vi.fn(),
  updateEvent: vi.fn(),
  previewReview: vi.fn(),
  createReview: vi.fn(),
  fetchFollowUps: vi.fn(),
}))
vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn() }))
import { createReview, deleteEvent, fetchFollowUps, previewReview, updateEvent } from '../../api/comp'
import { undoBatch } from '../../api/lifecycle'

// --- fixtures (every figure invented — the repository is public) ----------------------
// Two reviews in ONE focal year, the case the old one-row-per-year table refused: March's
// standard focal and December's accelerated one.

// FY31: 100,000 → 110,000, one focal grant of $20,000 at a $100 conversion price
// (ceil(20000 / 100) = 200 RSUs). Annual pay 110,000 + 20,000 = 130,000; total comp after
// = 110,000 + the stated 40,000 unvested.
const MARCH = compReview({
  id: 1,
  label: 'FY31 Focal',
  focal_year: 2030,
  base_effective_date: '2030-03-01',
  grant_date: '2030-03-12',
  current_base: '100000.00',
  new_base: '110000.00',
  base_delta: '10000.00',
  base_delta_pct: '0.100000',
  unvested_rsus: '900.0000',
  unvested_value: '40000.00',
  unvested_as_of: '2030-03-20',
  refresh_rsus: '200.0000',
  grant_price: '100.0000',
  stated_annual_pay: '130000.00',
  annual_pay: '130000.00',
  annual_pay_status: 'match',
  unvested_equity: '40000.00',
  unvested_before: '20000.00',
  equity_delta: '20000.00',
  equity_delta_pct: '1.000000',
  tc_before: '120000.00',
  tc_after: '150000.00',
  notes: 'raise letter',
  grant_ids: [21],
  rsu_checks: [{ grant_id: 21, label: 'FY31 Focal Grant', expected_shares: 200, shares: 200, status: 'match' }],
  unvested_check: {
    as_of: '2030-03-20',
    stated_shares: 900,
    dashboard_shares: 900,
    difference: 0,
    status: 'match',
    by_grant: [
      { grant_id: 20, label: 'FY30 Focal Grant', unvested_shares: 700 },
      { grant_id: 21, label: 'FY31 Focal Grant', unvested_shares: 200 },
    ],
    undated_grants: [],
  },
})

// FY32: an accelerated focal at a $125 price — a $20,000 focal grant (160 RSUs) and a $6,000
// special whose statement math says ceil(6000 / 125) = 48 RSUs while the grant holds 50.
// Annual pay 125,000 + the focal 20,000 = 145,000 (the special is excluded); new equity counts
// both: 26,000.
const DECEMBER = compReview({
  id: 2,
  label: 'FY32 Accelerated Focal',
  cycle: 'accelerated',
  level: 'Level 6',
  focal_year: 2030,
  base_effective_date: '2030-12-01',
  grant_date: '2030-12-10',
  current_base: '110000.00',
  new_base: '125000.00',
  base_delta: '15000.00',
  base_delta_pct: '0.136364',
  unvested_rsus: '1000.0000',
  unvested_value: '125000.00',
  unvested_as_of: '2030-12-20',
  refresh_rsus: '160.0000',
  grant_price: '125.0000',
  stated_annual_pay: '145000.00',
  annual_pay: '145000.00',
  annual_pay_status: 'match',
  unvested_equity: '125000.00',
  unvested_before: '99000.00',
  equity_delta: '26000.00',
  equity_delta_pct: '0.262626',
  tc_before: '209000.00',
  tc_after: '250000.00',
  grant_ids: [22, 23],
  rsu_checks: [
    { grant_id: 22, label: 'FY32 Focal Grant', expected_shares: 160, shares: 160, status: 'match' },
    { grant_id: 23, label: 'FY32 Special Grant', expected_shares: 48, shares: 50, status: 'differs' },
  ],
  unvested_check: {
    as_of: '2030-12-20',
    stated_shares: 1000,
    dashboard_shares: 1005,
    difference: 5,
    status: 'differs',
    by_grant: [
      { grant_id: 21, label: 'FY31 Focal Grant', unvested_shares: 795 },
      { grant_id: 22, label: 'FY32 Focal Grant', unvested_shares: 160 },
      { grant_id: 23, label: 'FY32 Special Grant', unvested_shares: 50 },
    ],
    undated_grants: [],
  },
})

const GRANTS: RsuGrantOut[] = [
  rsuGrant({ id: 21, label: 'FY31 Focal Grant', shares: 200, value_at_grant: '20000.00', award_id: 'A-1001', comp_event_id: 1 }),
  rsuGrant({ id: 22, label: 'FY32 Focal Grant', shares: 160, value_at_grant: '20000.00', comp_event_id: 2 }),
  rsuGrant({ id: 23, kind: 'special', label: 'FY32 Special Grant', shares: 50, value_at_grant: '6000.00', comp_event_id: 2 }),
]

// What the live checks answer while the panel's own tests type into the statement form: no
// grant, nothing stated — the checks are the form's tests' business, not these.
const QUIET_PREVIEW: ReviewPreviewOut = {
  review: {
    base_delta: null,
    base_delta_pct: null,
    unvested_equity: null,
    unvested_before: null,
    equity_delta: null,
    equity_delta_pct: null,
    annual_pay: '125000.00',
    annual_pay_status: null,
    tc_before: '125000.00',
    tc_after: '125000.00',
  },
  grants: [],
  unvested_check: null,
  problems: [],
}

// FY33: a standard focal recorded from its statement — 125,000 and one focal grant of $20,000
// at a $125 conversion price (160 RSUs).
const NEW_REVIEW = compReview({
  id: 5,
  label: 'FY33 Focal',
  focal_year: 2031,
  base_effective_date: '2031-03-01',
  grant_date: '2031-03-10',
  current_base: '125000.00',
  grant_price: '125.0000',
  refresh_rsus: '160.0000',
  annual_pay: '145000.00',
  grant_ids: [24],
})
const NEW_GRANT = rsuGrant({ id: 24, label: 'FY33 Focal Grant', shares: 160, comp_event_id: 5 })

// --- harness --------------------------------------------------------------------------
// The page's shape: the panel gets a replaced feed after every write, read from `stored`.

let stored: CompEventOut[] = []
const reloads = vi.fn()
// A test that reads the moment between a save and its reload holds the reload here.
let reloadHeld: Promise<void> | null = null

function Harness({ grants }: { grants: RsuGrantOut[] | null }) {
  const [events, setEvents] = useState<CompEventOut[]>(stored)
  return (
    <CompReviewsPanel
      events={events}
      grants={grants}
      onChanged={async () => {
        reloads()
        if (reloadHeld !== null) await reloadHeld
        setEvents([...stored])
      }}
    />
  )
}

function renderPanel({ events = [DECEMBER, MARCH], grants = GRANTS }: { events?: CompEventOut[]; grants?: RsuGrantOut[] | null } = {}) {
  stored = events
  // The app's order (App.tsx): the toasts outside the dialog layer's provider, the page inside it, and
  // the confirm provider between them — it asks before a changed edit is put away (2026-12-09 polish D35).
  return render(
    <MemoryRouter>
      <ToastProvider>
        <ConfirmProvider>
          <DetailPanelProvider>
            <Harness grants={grants} />
          </DetailPanelProvider>
        </ConfirmProvider>
      </ToastProvider>
    </MemoryRouter>,
  )
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } })
const row = (id: number) => document.querySelector<HTMLElement>(`[data-comp-review-id="${id}"]`) as HTMLElement
const headers = () => [...document.querySelectorAll('.comp-scroll thead th')].map((th) => th.textContent)
const cell = (id: number, header: string) => {
  const index = headers().indexOf(header)
  return row(id).children[index] as HTMLElement
}
const polite = () => document.querySelector('.toast-region:not(.toast-region-alert)')?.textContent ?? ''
/** The page under the dialogs: inert while one is open (2026-12-09 dialog surfaces spec §2.2). */
const page = () => (document.querySelector('section.comp-reviews') as HTMLElement).closest('.detail-layout-content') as HTMLElement
const backdrop = () => document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement
/** A dialog's own × ("Close"), never a form's Close or Cancel. */
const closeX = (name: string) => within(screen.getByRole('dialog', { name })).getByRole('button', { name: 'Close' })

// Browser focus rules (2026-12-09 dialog surfaces, review decision I7): a form parked out of the page,
// or the page under an open dialog, refuses the caret here as it does in a browser.
let restoreFocus: () => void

beforeEach(() => {
  restoreFocus = installRealisticFocus()
  reloadHeld = null
  reloads.mockReset()
  vi.mocked(updateEvent).mockReset()
  vi.mocked(deleteEvent).mockReset()
  vi.mocked(undoBatch).mockReset()
  vi.mocked(createReview).mockReset()
  vi.mocked(previewReview).mockReset()
  vi.mocked(updateEvent).mockResolvedValue(MARCH)
  vi.mocked(previewReview).mockResolvedValue(QUIET_PREVIEW)
  // Nothing left to do unless a test says otherwise: the strip renders nothing at all.
  vi.mocked(fetchFollowUps).mockReset()
  vi.mocked(fetchFollowUps).mockResolvedValue({ paycheck: null, espp_periods: [], tax_year: null })
  // jsdom has no scrollIntoView; the reveal helpers reach for it.
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  restoreFocus()
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

describe('CompReviewsPanel — the table', () => {
  it('lists two reviews of one focal year in date order, the accelerated one badged', () => {
    renderPanel()
    const rows = [...document.querySelectorAll<HTMLElement>('tr[data-comp-review-id]')]
    // The feed arrived December first; the table orders by effective date itself.
    expect(rows.map((r) => r.dataset.compReviewId)).toEqual(['1', '2'])
    expect(within(row(2)).getByText('Accelerated')).toBeTruthy()
    expect(within(row(2)).getByText('Level 6')).toBeTruthy()
    // A standard focal is the common case and wears no badge.
    expect(row(1).querySelector('.badge')).toBeNull()
  })

  it('shows the statement’s columns by default and the server’s checks on demand', () => {
    renderPanel()
    expect(headers()).toEqual(['Review', 'Effective', 'Base', 'Unvested (stated)', 'Notes', ''])
    expect(cell(1, 'Effective').textContent).toBe('Mar 1, 2030')
    expect(cell(1, 'Base').textContent).toBe('$100,000 → $110,000 +10.0%')
    // Statement units times the split factor (1 here), the value, and the statement's date.
    expect(cell(1, 'Unvested (stated)').textContent).toBe('900 sh · $40,000 · as of Mar 20, 2030')
    expect(cell(1, 'Notes').textContent).toBe('raise letter')

    fireEvent.click(screen.getByRole('button', { name: 'Computed' }))
    expect(headers()).toEqual(['Review', 'New equity', 'Annual pay', 'Check', ''])
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(headers()).toHaveLength(9)
    // The review and the action cell frame the scroller whichever set is showing (spec §7).
    expect(document.querySelector('.comp-scroll thead th.col-identity')?.textContent).toBe('Review')
    expect(row(1).querySelector('td.col-identity')?.textContent).toBe('FY31 Focal')
    expect(row(1).querySelector('td.row-actions')).toBeTruthy()
  })

  // Quiet rows (2026-12-16 secondary tabs UX spec §3.1, §3.4): the cell stays a plain table cell, its one
  // child RowActions' group — Edit as the primary, the kebab, and Delete alone in the row's menu, last.
  it('holds each review’s actions in the shared row group inside a plain cell: Edit, then Delete in the menu', () => {
    renderPanel()
    for (const [id, label] of [[1, 'FY31 Focal'], [2, 'FY32 Accelerated Focal']] as const) {
      const cell = row(id).querySelector(':scope > td.row-actions') as HTMLElement
      expect([...cell.children].map((child) => child.className)).toEqual(['row-actions-group'])
      const edit = within(cell).getByRole('button', { name: `Edit the ${label} review` })
      const more = within(cell).getByRole('button', { name: `More actions for ${label}` })
      expect(edit.classList.contains('row-action-primary')).toBe(true)
      expect(edit.nextElementSibling).toBe(more)
      const menu = within(cell).getByRole('group', { name: `More actions for ${label}` })
      expect(more.getAttribute('popovertarget')).toBe(menu.id)
      const items = [...menu.querySelectorAll('button')]
      expect(items.map((item) => item.getAttribute('aria-label'))).toEqual([`Delete the ${label} review`])
      expect(items[0]?.classList.contains('row-action-danger')).toBe(true)
    }
  })

  it('keeps a long note in its own cell, the whole of it in the hover title', () => {
    // The cell ellipsises a long note on its one line (CompPage.css): the title is where it reads in full.
    const note = 'Promotion letter; the recruiter corrected the base in a second letter a week later.'
    renderPanel({ events: [DECEMBER, { ...MARCH, notes: note }] })
    expect(cell(1, 'Notes').className).toBe('comp-notes-cell')
    expect(cell(1, 'Notes').textContent).toBe(note)
    expect(cell(1, 'Notes').getAttribute('title')).toBe(note)
    // An unnoted review carries no title at all, never a literal "null".
    expect(cell(2, 'Notes').textContent).toBe('—')
    expect(cell(2, 'Notes').hasAttribute('title')).toBe(false)
  })

  it('reads every check in words — ✓ Matches, or the first difference — never in colour alone', () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Computed' }))
    expect(cell(1, 'Check').textContent).toBe('✓ Matches')
    // The special grant's RSUs disagree with its statement math: grants come first in the
    // statement's order, so that is the difference named, ahead of the unvested one.
    expect(cell(2, 'Check').textContent).toBe('△ RSU count differs by 2 — see grants')
    expect(cell(1, 'Annual pay').textContent).toBe('✓$130,000 — matches the statement')
    // New equity counts the special too, and says so.
    expect(cell(2, 'New equity').textContent).toBe('$26,000 incl. special')
    expect(cell(1, 'New equity').textContent).toBe('$20,000')
  })

  it('prints dashes for a review that states nothing, never invented figures', () => {
    const bare = compReview({ id: 9, label: 'FY29 Focal', focal_year: 2028, current_base: '95000.00', annual_pay: '95000.00' })
    renderPanel({ events: [bare] })
    expect(cell(9, 'Effective').textContent).toBe('—')
    expect(cell(9, 'Base').textContent).toBe('$95,000')
    expect(cell(9, 'Unvested (stated)').textContent).toBe('—')
    expect(cell(9, 'Notes').textContent).toBe('—')
    fireEvent.click(screen.getByRole('button', { name: 'Computed' }))
    expect(cell(9, 'New equity').textContent).toBe('—')
    // Nothing stated to compare: the figure alone, with no verdict either way.
    expect(cell(9, 'Annual pay').textContent).toBe('$95,000')
    expect(cell(9, 'Check').textContent).toBe('—')
  })

  it('offers the empty state and no column toggle when there is no review', () => {
    renderPanel({ events: [] })
    expect(screen.getByText('No comp reviews yet — record one from its statement.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Computed' })).toBeNull()
  })
})

describe('CompReviewsPanel — a row’s grants and checks', () => {
  it('opens one row at a time onto its grants, their RSU checks and the unvested breakdown', () => {
    renderPanel()
    const toggle = screen.getByRole('button', { name: 'Toggle the FY32 Accelerated Focal grants and checks' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')

    const detail = document.querySelector('.comp-review-detail') as HTMLElement
    const items = within(detail).getAllByRole('listitem').map((li) => li.textContent)
    expect(items.slice(0, 2)).toEqual([
      'FY32 Focal Grant · Focal · 160 sh · $20,000 · Award ID missing✓160 RSUs — matches',
      'FY32 Special Grant · Special · 50 sh · $6,000 · Award ID missing△Statement math says 48 RSUs; this grant holds 50 — differs by 2',
    ])
    expect(within(detail).getByText('Dashboard 1,005 sh vs statement 1,000 sh on Dec 20, 2030 — differs by 5')).toBeTruthy()
    expect(items.slice(2)).toEqual([
      'FY31 Focal Grant: 795 sh unvested',
      'FY32 Focal Grant: 160 sh unvested',
      'FY32 Special Grant: 50 sh unvested',
    ])

    // Opening another folds the first.
    fireEvent.click(screen.getByRole('button', { name: 'Toggle the FY31 Focal grants and checks' }))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelectorAll('.comp-review-detail')).toHaveLength(1)
    expect(within(document.querySelector('.comp-review-detail') as HTMLElement).getByText(/Award A-1001/)).toBeTruthy()
  })

  it('quotes a pre-split statement’s counts as printed, under a note — the grants stay in today’s units', () => {
    // FY25 (invented): a split of 10 since. The statement's $40,600 at a $100 conversion price is
    // 406 RSUs — 4,060 today — while the grant holds 4,000 today; it said 121 unvested, and the
    // dashboard counts 1,220 today's shares on that day.
    const preSplit = compReview({
      id: 7,
      label: 'FY25 Focal',
      base_effective_date: '2024-03-01',
      current_base: '90000.00',
      split_factor: 10,
      grant_price: '100.0000',
      unvested_rsus: '121.0000',
      unvested_as_of: '2024-03-20',
      grant_ids: [31],
      rsu_checks: [{ grant_id: 31, label: 'FY25 Focal Grant', expected_shares: 4060, shares: 4000, status: 'differs' }],
      unvested_check: {
        as_of: '2024-03-20',
        stated_shares: 1210,
        dashboard_shares: 1220,
        difference: 10,
        status: 'differs',
        by_grant: [
          { grant_id: 30, label: 'FY24 Focal Grant', unvested_shares: 900 },
          { grant_id: 31, label: 'FY25 Focal Grant', unvested_shares: 320 },
        ],
        undated_grants: [],
      },
    })
    const grant = rsuGrant({ id: 31, label: 'FY25 Focal Grant', shares: 4000, value_at_grant: '40600.00', award_id: 'A-7', comp_event_id: 7 })
    renderPanel({ events: [preSplit], grants: [grant] })
    // The row's Check cell sizes the gap as the detail it points to does — 6, not today's 60 —
    // and says so, beside a stated column that counts today's shares.
    fireEvent.click(screen.getByRole('button', { name: 'Computed' }))
    expect(cell(7, 'Check').textContent).toBe('△ Pre-split RSU count differs by 6 — see grants')
    fireEvent.click(screen.getByRole('button', { name: 'Toggle the FY25 Focal grants and checks' }))

    const detail = document.querySelector('.comp-review-detail') as HTMLElement
    expect(
      within(detail).getByText('Pre-split statement — its counts are quoted as printed: 1 statement share = 10 shares today.'),
    ).toBeTruthy()
    const items = within(detail).getAllByRole('listitem').map((li) => li.textContent)
    expect(items).toEqual([
      'FY25 Focal Grant · Focal · 4,000 sh · $40,600 · Award A-7△Statement math says 406 RSUs; this grant holds 400 (4,000 today) — differs by 6',
      'FY24 Focal Grant: 90 sh unvested',
      'FY25 Focal Grant: 32 sh unvested',
    ])
    expect(within(detail).getByText('Dashboard 122 sh vs statement 121 sh on Mar 20, 2024 — differs by 1')).toBeTruthy()
  })

  it('says so when the grants have not loaded, or when nothing is linked or stated', () => {
    const unlinked = compReview({ id: 9, label: 'FY29 Focal', current_base: '95000.00' })
    renderPanel({ events: [MARCH, unlinked], grants: null })
    fireEvent.click(screen.getByRole('button', { name: 'Toggle the FY31 Focal grants and checks' }))
    expect(screen.getByText('The grants are still loading.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Toggle the FY29 Focal grants and checks' }))
    expect(screen.getByText('The grants are still loading.')).toBeTruthy()
    cleanup()

    renderPanel({ events: [unlinked] })
    fireEvent.click(screen.getByRole('button', { name: 'Toggle the FY29 Focal grants and checks' }))
    expect(screen.getByText('No grant is linked to this review.')).toBeTruthy()
    expect(
      screen.getByText('State the total unvested RSUs and their as-of date to check them against your grants.'),
    ).toBeTruthy()
  })
})

describe('CompReviewsPanel — editing a review', () => {
  it('opens the editor in its own dialog, marks its row, and returns Escape, × and Cancel to the row’s Edit', async () => {
    renderPanel()
    const edit = screen.getByRole('button', { name: 'Edit the FY31 Focal review' })
    // It opens a dialog (2026-12-09 dialog surfaces spec §4 #3), and says so.
    expect(edit.getAttribute('aria-haspopup')).toBe('dialog')
    const endings = [
      // The provider's Escape is the form's Escape now: it runs the edit's own Cancel.
      () => fireEvent.keyDown(field('Review name'), { key: 'Escape' }),
      () => fireEvent.click(closeX('Edit FY31 Focal')),
      () => fireEvent.click(screen.getByRole('button', { name: 'Cancel the comp review edit' })),
    ]
    for (const end of endings) {
      fireEvent.click(edit)
      // Titled with the form's own heading words, large; the caret in the review's name.
      const dialog = screen.getByRole('dialog', { name: 'Edit FY31 Focal' })
      expect(dialog.classList.contains('dialog-l')).toBe(true)
      expect(dialog.querySelector('.dialog-subtitle')).toBeNull()
      await waitFor(() => expect(document.activeElement).toBe(field('Review name')))
      expect(dialog.contains(field('Review name'))).toBe(true)
      // The form's actions are its last child: in the dialog, its sticky foot.
      expect(dialog.querySelector('form')!.lastElementChild!.className).toBe('comp-form-actions dialog-foot')
      expect(row(1).getAttribute('aria-current')).toBe('true')
      expect(page().hasAttribute('inert')).toBe(true)
      end()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(edit)
      expect(screen.queryByLabelText('Review name')).toBeNull()
      expect(row(1).hasAttribute('aria-current')).toBe(false)
    }
  })

  it('pre-fills from the row and PATCHes the FULL row, a cleared box as an explicit null', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    // The server's own strings, verbatim, behind each box's echo: the money boxes show the
    // blurred money echo, the 4dp price shows every digit, the share count its plain number.
    expect(field('Review name').value).toBe('FY31 Focal')
    expect((screen.getByLabelText('Type') as HTMLSelectElement).value).toBe('standard')
    expect(field('Current base').value).toBe('$100,000.00')
    expect(field('Conversion price').value).toBe('100.0000')
    expect(field('Total unvested RSUs').value).toBe('900')
    expect(field('Review notes').value).toBe('raise letter')
    expect((screen.getByLabelText("Today's shares") as HTMLInputElement).checked).toBe(true)

    // The raise that never happened: clearing new_base has to CLEAR the column, which on this
    // router is what an explicit null does — an omitted key would leave the raise standing.
    type('New base', '')
    type('Review notes', '')
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'off_cycle' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))

    await waitFor(() => expect(updateEvent).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateEvent).mock.calls[0][0]).toBe(1)
    const body = vi.mocked(updateEvent).mock.calls[0][1]
    expect(Object.keys(body)).toContain('new_base')
    // No focal_year: the effective date did not move, and the stored year is not re-derived.
    expect(body).toEqual({
      label: 'FY31 Focal',
      cycle: 'off_cycle',
      level: null,
      base_effective_date: '2030-03-01',
      grant_date: '2030-03-12',
      current_base: '100000.00',
      new_base: null,
      unvested_rsus: '900.0000',
      unvested_value: '40000.00',
      unvested_as_of: '2030-03-20',
      refresh_rsus: '200.0000',
      grant_price: '100.0000',
      split_factor: 1,
      stated_annual_pay: '130000.00',
      notes: null,
    })
  })

  it('puts the caret back on the row’s Edit once the saved list has arrived, and flashes the row', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    type('Review notes', 'promotion letter')
    stored = [DECEMBER, { ...MARCH, notes: 'promotion letter' }]
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))

    await waitFor(() => expect(reloads).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(cell(1, 'Notes').textContent).toBe('promotion letter'))
    // The save ended the edit, and its dialog with it.
    expect(screen.queryByRole('dialog')).toBeNull()
    const edit = screen.getByRole('button', { name: 'Edit the FY31 Focal review' })
    await waitFor(() => expect(document.activeElement).toBe(edit))
    expect(row(1).hasAttribute('data-flash')).toBe(true)
    expect(screen.queryByLabelText('Review name')).toBeNull()
  })

  it('never strands the caret when the edited review goes away under its dialog: the trigger takes it', async () => {
    // Another tab deleted the review under the open edit, and the page's next feed lands while the
    // dialog is up: the panel is handed the other tab's events, without it. The dialog closes with
    // its review, and the caret goes to the button that records a review, never to <body>: the row's
    // own Edit has gone with it. Rendered straight, not through the harness, so a rerender can hand
    // the panel that feed.
    const panel = (events: CompEventOut[]) => (
      <MemoryRouter>
        <ToastProvider>
          <DetailPanelProvider>
            <CompReviewsPanel events={events} grants={GRANTS} onChanged={reloads} />
          </DetailPanelProvider>
        </ToastProvider>
      </MemoryRouter>
    )
    const view = render(panel([DECEMBER, MARCH]))
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    await waitFor(() => expect(document.activeElement).toBe(field('Review name')))

    view.rerender(panel([DECEMBER]))

    expect(row(1)).toBeNull()
    expect(row(2)).not.toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Record a comp review/ }))
    // Nothing on this page asked for that feed.
    expect(reloads).not.toHaveBeenCalled()
  })

  it('holds Escape, × and Cancel while the edit saves, so its status is never put away unseen', async () => {
    let land!: (saved: CompEventOut) => void
    vi.mocked(updateEvent).mockReturnValueOnce(new Promise((resolve) => { land = resolve }))
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    type('Review notes', 'promotion letter')
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))
    expect(updateEvent).toHaveBeenCalledTimes(1)

    // Held the house way: quiet, never natively disabled, and a press is swallowed.
    const x = closeX('Edit FY31 Focal') as HTMLButtonElement
    expect(x.getAttribute('aria-disabled')).toBe('true')
    expect(x.disabled).toBe(false)
    fireEvent.click(x)
    fireEvent.keyDown(field('Review notes'), { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the comp review edit' }))
    expect(screen.getByRole('dialog', { name: 'Edit FY31 Focal' })).toBeTruthy()
    expect(field('Review notes').value).toBe('promotion letter')

    stored = [DECEMBER, { ...MARCH, notes: 'promotion letter' }]
    await act(async () => land({ ...MARCH, notes: 'promotion letter' }))
    // The landed save ends the edit, and its dialog closes itself.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
  })

  it('canonicalizes a grouped base and evaluates an = in a money box, but ships a count’s = verbatim', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    // Typed and clicked, never blurred: the belt in the body builder, not AmountInput's blur
    // commit, strips the grouping a Decimal column would reject.
    type('Current base', '$100,500')
    // Numeric(12,2): the 2dp evaluator is exactly right, and a raise typed as a sum is why
    // it exists.
    type('New base', '=100000+12000')
    // A 4dp count must never meet the 2dp evaluator ("=1/8" would store 0.13): the text
    // travels verbatim for the server's 422 to answer.
    type('Total unvested RSUs', '=2*450')
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))

    await waitFor(() => expect(updateEvent).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateEvent).mock.calls[0][1]).toMatchObject({
      current_base: '100500',
      new_base: '112000.00',
      unvested_rsus: '=2*450',
    })
  })

  it('requires the review name and the current base before spending a request, caret on the box', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    type('Review name', '  ')
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))
    expect(await screen.findByText('Review name and current base are required')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(field('Review name')))

    type('Review name', 'FY31 Focal')
    type('Current base', '')
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))
    await waitFor(() => expect(document.activeElement).toBe(field('Current base')))
    expect(updateEvent).not.toHaveBeenCalled()
  })

  it('asks a pre-split statement for a whole split factor, and sends it', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    fireEvent.click(screen.getByLabelText('Pre-split'))
    expect(screen.getByText('1 statement share = N shares today')).toBeTruthy()
    type('Split factor', '2.5')
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))
    expect(await screen.findByText('Split factor must be a whole number from 1 to 1000')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(field('Split factor')))
    expect(updateEvent).not.toHaveBeenCalled()

    type('Split factor', '10')
    expect(screen.getByText('1 statement share = 10 shares today')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))
    await waitFor(() => expect(updateEvent).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateEvent).mock.calls[0][1].split_factor).toBe(10)
  })

  it('says a refusal in the server’s own sentence and keeps the typed edit', async () => {
    vi.mocked(updateEvent).mockRejectedValueOnce(
      new ApiError("A comp review named 'FY32 Accelerated Focal' already exists", 409),
    )
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    type('Review name', 'FY32 Accelerated Focal')
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))

    // Said where the user acted — the form's own status line, an alert — not in a toast.
    const refusal = await screen.findByText("A comp review named 'FY32 Accelerated Focal' already exists")
    expect(refusal.getAttribute('role')).toBe('alert')
    expect(refusal.closest('form')).toBeTruthy()
    expect(field('Review name').value).toBe('FY32 Accelerated Focal')
    expect(reloads).not.toHaveBeenCalled()
  })
})

/** jsdom has no Web Animations, and without them the provider keeps no exit copy: stubbing `animate` opts in. */
function withAnimations(run: () => Promise<void>): Promise<void> {
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
  return run().finally(() => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
  })
}

describe('CompReviewsPanel — what the edit dialog says as it goes (2026-12-09 dialog polish spec §6.1)', () => {
  const panel = (events: CompEventOut[]) => (
    <MemoryRouter>
      <ToastProvider>
        <DetailPanelProvider>
          <CompReviewsPanel events={events} grants={GRANTS} onChanged={reloads} />
        </DetailPanelProvider>
      </ToastProvider>
    </MemoryRouter>
  )

  it('an edit its save ends says it saved on the way out', () => withAnimations(async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    type('Review notes', 'promotion letter')
    stored = [DECEMBER, { ...MARCH, notes: 'promotion letter' }]
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const copy = document.querySelector('.dialog-layer.is-beating') as HTMLElement
    expect(copy).not.toBeNull()
    expect(copy.querySelector('.busy-button.is-success .busy-button-label')?.textContent).toBe('Saved')
  }))

  it('a review gone from the feed mid-save closes its dialog with the plain fade: no "Saved" the server never sent', () => withAnimations(async () => {
    vi.mocked(updateEvent).mockReturnValueOnce(new Promise(() => {}))
    const view = render(panel([DECEMBER, MARCH]))
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    type('Review notes', 'promotion letter')
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))
    await waitFor(() => expect(closeX('Edit FY31 Focal').getAttribute('aria-disabled')).toBe('true'))
    // Another tab's Undo took the review away, and the page's next feed lands while the save is out.
    view.rerender(panel([DECEMBER]))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelector('.dialog-layer.is-leaving')).not.toBeNull()
    expect(document.querySelector('.is-beating, .is-beat, .is-success')).toBeNull()
  }))
})

describe('CompReviewsPanel — deleting a review', () => {
  it('deletes at once — no confirm — and its toast says the grants stay', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm')
    vi.mocked(deleteEvent).mockImplementationOnce(async () => {
      stored = [MARCH]
      return { batchId: 'review-batch' }
    })
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY32 Accelerated Focal review' }))
    await waitFor(() => expect(polite()).toContain('Deleted the comp review "FY32 Accelerated Focal" — its grants stay'))
    expect(deleteEvent).toHaveBeenCalledWith(2)
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(row(2)).toBeNull()
    confirmSpy.mockRestore()
  })

  it('Undo brings the same row back, revealed and focused', async () => {
    vi.mocked(deleteEvent).mockImplementationOnce(async () => {
      stored = [MARCH]
      return { batchId: 'review-batch' }
    })
    vi.mocked(undoBatch).mockImplementationOnce(async () => {
      stored = [DECEMBER, MARCH]
      return {} as never
    })
    renderPanel()
    const remove = screen.getByRole('button', { name: 'Delete the FY32 Accelerated Focal review' })
    remove.focus()
    fireEvent.click(remove)
    const undo = await screen.findByRole('button', { name: 'Undo' })
    // Delete sits in the row's menu, which a browser cannot focus while it is closed: the caret lands on
    // the neighbour's kebab — the last row's neighbour is above it (2026-12-16 secondary tabs UX spec §3.2).
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for FY31 Focal' }))
    fireEvent.click(undo)
    await waitFor(() => expect(polite()).toContain('Restored the comp review "FY32 Accelerated Focal"'))
    expect(undoBatch).toHaveBeenCalledWith('review-batch')
    const back = row(2)
    expect(back.hasAttribute('data-flash')).toBe(true)
    // …and an Undo puts it on the restored row's kebab (spec §3.2).
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for FY32 Accelerated Focal' }))
  })

  it('keeps the row actions quiet while a delete is in flight, the kebabs shut (spec §3.2)', async () => {
    let finish!: (value: { batchId: string | null }) => void
    vi.mocked(deleteEvent).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY32 Accelerated Focal review' }))
    const other = screen.getByRole('button', { name: 'Delete the FY31 Focal review' })
    expect(other.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(other)
    expect(deleteEvent).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }).getAttribute('aria-disabled')).toBe('true')
    // A locked row's kebab is quiet and its press is swallowed: the menu cannot open.
    const more = screen.getByRole('button', { name: 'More actions for FY31 Focal' })
    expect(more.getAttribute('aria-disabled')).toBe('true')
    const press = new MouseEvent('click', { bubbles: true, cancelable: true })
    more.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    stored = [MARCH]
    await act(async () => finish({ batchId: null }))
    await waitFor(() => expect(other.getAttribute('aria-disabled')).not.toBe('true'))
    expect(more.getAttribute('aria-disabled')).toBeNull()
  })
})

describe('CompReviewsPanel — recording a review from its statement', () => {
  const add = () => screen.getByRole('button', { name: /^Record a comp review/ })

  /** The statement's required boxes and one focal grant, as a user copies them. */
  function fillNewReview() {
    type('Review name', 'FY33 Focal')
    type('Current base', '125000')
    type('Effective', '2031-03-01')
    type('Grant date', '2031-03-10')
    type('Conversion price', '125')
    type('Grant name', 'FY33 Focal Grant')
    type('RSUs', '160')
    type('Target value', '20000')
  }

  it('opens the form in its own dialog; closing keeps what was typed, and Discard draft lets it go', async () => {
    renderPanel()
    // It opens a dialog (2026-12-09 dialog surfaces spec §4 #3), and says whether that dialog is up.
    expect(add().getAttribute('aria-haspopup')).toBe('dialog')
    expect(add().getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(add())
    expect(add().getAttribute('aria-expanded')).toBe('true')
    const dialog = screen.getByRole('dialog', { name: 'Record a comp review' })
    expect(dialog.classList.contains('dialog-l')).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(field('Review name')))
    expect(dialog.contains(field('Review name'))).toBe(true)
    type('Review name', 'FY33 Focal')

    // Escape closes it and hands the caret back to the button that opened it.
    fireEvent.keyDown(field('Review name'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByLabelText('Review name')).toBeNull()
    expect(add().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(add())
    expect(add().textContent).toBe('Record a comp review · draft kept')

    // The dialog's × and the form's Cancel do the same, the draft kept through each.
    const endings = [
      () => fireEvent.click(closeX('Record a comp review')),
      () => fireEvent.click(screen.getByRole('button', { name: 'Cancel the new comp review' })),
    ]
    for (const end of endings) {
      fireEvent.click(add())
      await waitFor(() => expect(document.activeElement).toBe(field('Review name')))
      expect(field('Review name').value).toBe('FY33 Focal')
      end()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(add())
      expect(add().textContent).toBe('Record a comp review · draft kept')
    }

    // One form at a time: batch 2 let a row's Edit take the card's one form slot over the open
    // statement form. Under a dialog the page is inert (spec §2.2), so the rows wait until it closes;
    // the edit is a dialog of its own, and the statement's draft waits through it.
    fireEvent.click(add())
    expect(page().hasAttribute('inert')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the new comp review' }))
    expect(page().hasAttribute('inert')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    expect(screen.getByRole('dialog', { name: 'Edit FY31 Focal' })).toBeTruthy()
    // The form keeps its own heading (the dialog's CSS hides it under the header's same words).
    expect(document.getElementById('comp-review-form-title')?.textContent).toBe('Edit FY31 Focal')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the comp review edit' }))
    fireEvent.click(add())
    expect(field('Review name').value).toBe('FY33 Focal')

    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
    expect(field('Review name').value).toBe('')
    expect(screen.queryByRole('button', { name: 'Discard draft' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the new comp review' }))
    expect(add().textContent).toBe('Record a comp review')
  })

  // 2026-12-09 dialog polish D33–D35, replacing D6: a click outside puts either form away as Escape does.
  // The statement's draft is kept, so it asks nothing; an edit's changed fields would be lost, so it asks.
  it('puts either dialog away on a click outside: the statement keeps its draft, a changed edit asks first (D33, D35)', async () => {
    const question = () => screen.queryByRole('alertdialog', { name: 'Discard your changes?' })
    const clickOutside = () => {
      fireEvent.pointerDown(backdrop())
      fireEvent.click(backdrop())
    }
    renderPanel()
    fireEvent.click(add())
    type('Review name', 'FY33 Focal')
    clickOutside()
    expect(question()).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(add().textContent).toBe('Record a comp review · draft kept')
    fireEvent.click(add())
    expect(field('Review name').value).toBe('FY33 Focal')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the new comp review' }))

    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    type('Review notes', 'promotion letter')
    clickOutside()
    expect(question()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    await act(async () => {})
    expect(screen.getByRole('dialog', { name: 'Edit FY31 Focal' })).toBeTruthy()
    expect(field('Review notes').value).toBe('promotion letter')
    clickOutside()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(updateEvent).not.toHaveBeenCalled()
    // The next edit starts from the stored review, and closes with nothing to ask.
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    expect(field('Review notes').value).not.toBe('promotion letter')
    clickOutside()
    expect(question()).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('adds and removes a grant row inside the dialog, the caret following', async () => {
    renderPanel()
    fireEvent.click(add())
    const dialog = screen.getByRole('dialog', { name: 'Record a comp review' })
    await waitFor(() => expect(document.activeElement).toBe(field('Review name')))
    // A new row's first box takes the caret; its Remove hands it to Add grant — in the dialog.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add grant to this review' }))
    expect(document.activeElement).toBe(document.getElementById('comp-review-grant-label-1'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove grant 2' }))
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Add grant to this review' }))
  })

  it('saves the review with its grants, says so with an Undo, and puts the caret on the new row', async () => {
    vi.mocked(createReview).mockImplementationOnce(async () => {
      stored = [DECEMBER, MARCH, NEW_REVIEW]
      return { data: { event: NEW_REVIEW, grants: [NEW_GRANT] }, batchId: 'review-batch-5' }
    })
    // The reload is held, so the moment between the save and its list can be read.
    let release!: () => void
    reloadHeld = new Promise<void>((resolve) => { release = resolve })
    renderPanel()
    fireEvent.click(add())
    fillNewReview()
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))

    await waitFor(() => expect(polite()).toContain('Saved FY33 Focal — 1 grant'))
    expect(vi.mocked(createReview).mock.calls[0][0]).toMatchObject({
      label: 'FY33 Focal',
      refresh_rsus: '160',
      grants: [{ label: 'FY33 Focal Grant', shares: 160, grant_value: '20000' }],
    })
    // The save closes the dialog and the caret goes to the button that opened it — handed there once
    // the dialog has closed, the page under it inert until then (2026-12-09 dialog surfaces §10.1) ...
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(add())
    // ... until the reloaded list has the row: its Edit takes the caret.
    await act(async () => release())
    const edit = await screen.findByRole('button', { name: 'Edit the FY33 Focal review' })
    await waitFor(() => expect(document.activeElement).toBe(edit))
    expect(row(5).hasAttribute('data-flash')).toBe(true)
    expect(screen.queryByLabelText('Review name')).toBeNull()
    // The draft was spent on the save: nothing is kept for next time.
    expect(add().textContent).toBe('Record a comp review')
  })

  it('Undo takes the review and its grants back out in one step', async () => {
    vi.mocked(createReview).mockImplementationOnce(async () => {
      stored = [DECEMBER, MARCH, NEW_REVIEW]
      return { data: { event: NEW_REVIEW, grants: [NEW_GRANT] }, batchId: 'review-batch-5' }
    })
    vi.mocked(undoBatch).mockImplementationOnce(async () => {
      stored = [DECEMBER, MARCH]
      return {} as never
    })
    renderPanel()
    fireEvent.click(add())
    fillNewReview()
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))
    await screen.findByRole('button', { name: 'Edit the FY33 Focal review' })

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(polite()).toContain('Undone — the comp review "FY33 Focal" and its grant are gone'))
    expect(undoBatch).toHaveBeenCalledWith('review-batch-5')
    expect(row(5)).toBeNull()
    expect(document.activeElement).toBe(add())
  })

  it('lets a money box’s blur land in the draft it belongs to, never in the next one', async () => {
    vi.mocked(createReview).mockImplementationOnce(async () => {
      stored = [DECEMBER, MARCH, NEW_REVIEW]
      return { data: { event: NEW_REVIEW, grants: [] }, batchId: 'review-batch-5' }
    })
    renderPanel()
    fireEvent.click(add())
    type('Review name', 'FY33 Focal')
    type('Current base', '125000')
    type('Effective', '2031-03-01')
    // The caret stays in a money box whose blur will rewrite it ("$145,000" → "145000"), and
    // Enter submits from there: the save must move the caret out BEFORE it clears the draft.
    field('Annual pay').focus()
    type('Annual pay', '$145,000')
    fireEvent.submit(field('Annual pay').closest('form') as HTMLFormElement)

    await waitFor(() => expect(polite()).toContain('Saved FY33 Focal — 0 grants'))
    fireEvent.click(add())
    expect(field('Annual pay').value).toBe('')
    expect(field('Review name').value).toBe('')
  })

  it('commits a money box’s figure into the kept draft when the dialog closes from it (D16)', async () => {
    renderPanel()
    fireEvent.click(add())
    await waitFor(() => expect(document.activeElement).toBe(field('Review name')))
    // The caret stays in a money box whose blur rewrites it ("$145,000" → "145000") while the dialog's
    // × is pressed — a press that leaves the caret where it was, as Safari's does. The close must blur
    // the box, so its figure lands in the draft the panel keeps, before the form goes (2026-12-09
    // dialog surfaces spec D16): under the dialog the page is inert, and the caret's move to the
    // trigger no longer blurs it by itself.
    act(() => field('Annual pay').focus())
    type('Annual pay', '$145,000')
    fireEvent.click(closeX('Record a comp review'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(add())

    fireEvent.click(add())
    act(() => field('Annual pay').focus())
    // Focused, the box shows the draft's own text: the canonical figure its blur committed.
    expect(field('Annual pay').value).toBe('145000')
  })

  it('holds Escape, × and Cancel while the statement saves, the trigger quiet too', async () => {
    let land!: (created: Awaited<ReturnType<typeof createReview>>) => void
    vi.mocked(createReview).mockReturnValueOnce(new Promise((resolve) => { land = resolve }))
    renderPanel()
    fireEvent.click(add())
    fillNewReview()
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))
    expect(createReview).toHaveBeenCalledTimes(1)

    // Held the house way: quiet, never natively disabled, and a press is swallowed.
    const x = closeX('Record a comp review') as HTMLButtonElement
    expect(x.getAttribute('aria-disabled')).toBe('true')
    expect(x.disabled).toBe(false)
    fireEvent.click(x)
    fireEvent.keyDown(field('Review name'), { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the new comp review' }))
    expect(screen.getByRole('dialog', { name: 'Record a comp review' })).toBeTruthy()
    expect(add().getAttribute('aria-disabled')).toBe('true')
    expect(field('Review name').value).toBe('FY33 Focal')

    stored = [DECEMBER, MARCH, NEW_REVIEW]
    await act(async () => land({ data: { event: NEW_REVIEW, grants: [NEW_GRANT] }, batchId: 'review-batch-5' }))
    // The landed save closes its dialog itself.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(add().getAttribute('aria-disabled')).toBeNull())
  })
})

describe('CompReviewsPanel — next steps after a review', () => {
  const nextSteps = () => screen.findByRole('heading', { name: /^Next steps for / })

  it('offers the next steps for the newest review', async () => {
    vi.mocked(fetchFollowUps).mockResolvedValue({ paycheck: null, espp_periods: [], tax_year: 2030 })
    renderPanel()
    expect((await nextSteps()).textContent).toBe('Next steps for FY32 Accelerated Focal')
    expect(fetchFollowUps).toHaveBeenCalledWith(2)
    // Under the table, not between the header and the rows.
    const table = document.querySelector('.comp-scroll') as HTMLElement
    expect(table.compareDocumentPosition(document.querySelector('.comp-followups') as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('follows the review just edited, and refreshes when its salary facts move', async () => {
    vi.mocked(fetchFollowUps).mockResolvedValue({ paycheck: null, espp_periods: [], tax_year: 2030 })
    renderPanel()
    await nextSteps()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    type('New base', '112000')
    stored = [DECEMBER, { ...MARCH, new_base: '112000.00' }]
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))
    await waitFor(() => expect(fetchFollowUps).toHaveBeenLastCalledWith(1))
    expect((await nextSteps()).textContent).toBe('Next steps for FY31 Focal')
  })

  it('follows a review just recorded', async () => {
    vi.mocked(fetchFollowUps).mockResolvedValue({ paycheck: null, espp_periods: [], tax_year: 2031 })
    vi.mocked(createReview).mockImplementationOnce(async () => {
      stored = [DECEMBER, MARCH, NEW_REVIEW]
      return { data: { event: NEW_REVIEW, grants: [] }, batchId: 'review-batch-5' }
    })
    renderPanel({ events: [MARCH, DECEMBER] })
    fireEvent.click(screen.getByRole('button', { name: /^Record a comp review/ }))
    type('Review name', 'FY33 Focal')
    type('Current base', '125000')
    type('Effective', '2031-03-01')
    fireEvent.click(screen.getByRole('button', { name: 'Save review' }))
    await waitFor(() => expect(fetchFollowUps).toHaveBeenLastCalledWith(5))
    expect((await screen.findByRole('heading', { name: 'Next steps for FY33 Focal' })).textContent).toBe('Next steps for FY33 Focal')
  })
})

// The reviews card's rules line (2026-12-08 manage tabs redesign spec §1.5): what a row is, in one
// line. The paragraph's other sentences moved, verbatim, to the END of the title's hint — after its
// own, so the hint's button keeps its four-word name.
const REVIEWS_HINT =
  "One row per review statement: the base move, the new equity, the statement's annual pay and unvested total, and whether each agrees with your grants. Entered shows the statement's figures, Computed the server's checks and deltas, All both. The checks compare the statement's own arithmetic with your grants: RSUs from each grant's value and the conversion price, annual pay from the new base and the focal grant, and the unvested total from the schedule on the statement's date. Open a row for its grants."

describe('CompReviewsPanel — the rules line (2026-12-08 manage tabs redesign spec §1.5)', () => {
  it('says what a row is in one line, and keeps every other sentence in the title’s hint', () => {
    renderPanel()
    const card = document.querySelector('section.comp-reviews') as HTMLElement
    const rules = card.querySelector('p.drill-hint') as HTMLElement
    expect(rules.className).toBe('drill-hint form-rules')
    expect(rules.textContent).toBe("One row per comp review — the employer's Total Pay statement for it.")
    fireEvent.click(within(card).getByRole('button', { name: hintLabel(REVIEWS_HINT) }))
    expect(screen.getByRole('tooltip').textContent).toBe(REVIEWS_HINT)
  })
})
