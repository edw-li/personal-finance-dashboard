import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import { compReview, rsuGrant } from '../../testing/compFixtures'
import type { ReviewCreatedOut, ReviewIn, ReviewPreviewOut } from '../../types/api'
import CompReviewForm from './CompReviewForm'
import { EMPTY_CREATE } from './reviewDraft'
import type { CreateDraft } from './reviewDraft'

vi.mock('../../api/comp', () => ({
  previewReview: vi.fn(),
  createReview: vi.fn(),
  updateEvent: vi.fn(),
}))
import { createReview, previewReview } from '../../api/comp'

// --- fixtures (every figure invented — the repository is public) ----------------------
// An accelerated focal at a $123.45 conversion price: a $50,000 focal grant, ceil(50000 /
// 123.45) = ceil(405.02) = 406 RSUs, and a $6,000 special on the 2-year preset, ceil(48.6) = 49.
// Annual pay 220,000 + the focal 50,000 = 270,000. The statement's 600 unvested = 145 already
// held + 406 + 49.

const BODY: ReviewIn = {
  label: 'FY31 Accelerated Focal',
  cycle: 'accelerated',
  level: 'Level 5',
  base_effective_date: '2030-12-01',
  grant_date: '2030-12-11',
  current_base: '200000',
  new_base: '220000',
  unvested_rsus: '600',
  unvested_value: '74070',
  unvested_as_of: '2030-12-20',
  grant_price: '123.45',
  split_factor: 1,
  stated_annual_pay: '270000',
  notes: null,
  refresh_rsus: '406',
  grants: [
    { label: 'FY31 Focal Grant', kind: 'refresh', shares: 406, grant_value: '50000', first_vest_date: null, cliff_pct: '0.0625', step_pct: '0.0625', award_id: null },
    { label: 'FY31 Special Grant', kind: 'special', shares: 49, grant_value: '6000', first_vest_date: null, cliff_pct: '0.125', step_pct: '0.125', award_id: 'A-2001' },
  ],
}

const grantPreview = (over: Partial<ReviewPreviewOut['grants'][number]>): ReviewPreviewOut['grants'][number] => ({
  label: 'FY31 Focal Grant',
  kind: 'refresh',
  shares: 406,
  grant_price: '123.4500',
  vest_quantum: 1,
  // Dec 11 + one quarter = Mar 11 → the 3rd Wednesday of March 2031.
  first_vest_date: '2031-03-19',
  suggested_first_vest_date: '2031-03-19',
  expected_shares: 406,
  shares_status: 'match',
  vest_count: 16,
  vests: [],
  ...over,
})

const PREVIEW: ReviewPreviewOut = {
  review: {
    base_delta: '20000.00',
    base_delta_pct: '0.100000',
    unvested_equity: '74070.00',
    unvested_before: '18070.00',
    equity_delta: '56000.00',
    equity_delta_pct: '3.099059',
    annual_pay: '270000.00',
    annual_pay_status: 'match',
    tc_before: '218070.00',
    tc_after: '294070.00',
  },
  grants: [
    grantPreview({}),
    grantPreview({ label: 'FY31 Special Grant', kind: 'special', shares: 49, expected_shares: 49, vest_count: 8 }),
  ],
  unvested_check: {
    as_of: '2030-12-20',
    stated_shares: 600,
    dashboard_shares: 600,
    difference: 0,
    status: 'match',
    by_grant: [
      { grant_id: 5, label: 'FY30 Focal Grant', unvested_shares: 145 },
      { grant_id: -1, label: 'FY31 Focal Grant', unvested_shares: 406 },
      { grant_id: -2, label: 'FY31 Special Grant', unvested_shares: 49 },
    ],
    undated_grants: [],
  },
  problems: [],
}

// --- harness --------------------------------------------------------------------------
// The panel's shape: it owns the draft (kept while the form is closed) and hands it down.

const onCreated = vi.fn()
const onCancel = vi.fn()

function Harness({ initial }: { initial: CreateDraft }) {
  const [draft, setDraft] = useState(initial)
  return <CompReviewForm mode="create" draft={draft} onDraftChange={setDraft} onCreated={onCreated} onCancel={onCancel} />
}

const renderForm = (initial: CreateDraft = EMPTY_CREATE) => render(<Harness initial={initial} />)

const box = (id: string) => document.getElementById(id) as HTMLInputElement
const type = (id: string, value: string) => fireEvent.change(box(id), { target: { value } })
const checks = () => document.getElementById('comp-review-checks') as HTMLElement
const save = () => screen.getByRole('button', { name: 'Save review' })
const sentBodies = () => vi.mocked(previewReview).mock.calls.map(([body]) => body)

/** vi.useFakeTimers freezes waitFor and findBy (they poll on the faked clock), so a test moves
 *  the clock by hand and then drains the microtasks the mocked requests resolve on. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
  })
}
async function pause(ms = 400) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
  await settle()
}

/** The statement, top to bottom, as a user copies it. */
function fillStatement() {
  type('comp-review-label', 'FY31 Accelerated Focal')
  fireEvent.change(box('comp-review-cycle'), { target: { value: 'accelerated' } })
  type('comp-review-level', 'Level 5')
  type('comp-review-current-base', '200000')
  type('comp-review-new-base', '220000')
  type('comp-review-effective', '2030-12-01')
  type('comp-review-grant-date', '2030-12-11')
  type('comp-review-price', '123.45')
  type('comp-review-grant-label-0', 'FY31 Focal Grant')
  type('comp-review-grant-rsus-0', '406')
  type('comp-review-grant-value-0', '50000')
  fireEvent.click(screen.getByRole('button', { name: 'Add grant to this review' }))
  type('comp-review-grant-label-1', 'FY31 Special Grant')
  fireEvent.change(box('comp-review-grant-kind-1'), { target: { value: 'special' } })
  type('comp-review-grant-rsus-1', '49')
  type('comp-review-grant-value-1', '6000')
  fireEvent.change(box('comp-review-grant-vesting-1'), { target: { value: 'quarterly_2y' } })
  type('comp-review-grant-award-1', 'A-2001')
  type('comp-review-annual-pay', '270000')
  type('comp-review-unvested-rsus', '600')
  type('comp-review-unvested-value', '74070')
  type('comp-review-as-of', '2030-12-20')
}

beforeEach(() => {
  vi.useFakeTimers()
  onCreated.mockReset()
  onCancel.mockReset()
  vi.mocked(previewReview).mockReset()
  vi.mocked(createReview).mockReset()
  vi.mocked(previewReview).mockResolvedValue(PREVIEW)
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

describe('CompReviewForm (create) — the statement’s reading order', () => {
  it('opens on the review name and lays the boxes out as the statement reads', () => {
    renderForm()
    expect(document.activeElement).toBe(box('comp-review-label'))
    const legends = [...document.querySelectorAll('form > fieldset > legend')].map((l) => l.textContent)
    expect(legends).toEqual(['Statement', 'Base salary', 'Equity', 'Grants', 'Statement totals'])
    expect(screen.getByRole('heading', { name: 'Record a comp review' })).toBeTruthy()
    expect(box('comp-review-label').placeholder).toBe('e.g. FY30 Focal')
    expect(screen.getByText('The equity effective date')).toBeTruthy()
  })

  it('starts with one focal grant on the 4-year quarterly shape; a special keeps its shape and asks for a check', () => {
    renderForm()
    expect(box('comp-review-grant-kind-0').value).toBe('refresh')
    expect(box('comp-review-grant-vesting-0').value).toBe('quarterly_4y')
    // The one row a review starts with cannot be removed; every added one can.
    expect(screen.queryByRole('button', { name: /^Remove grant/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Add grant to this review' }))
    const second = screen.getByRole('group', { name: 'Grant 2' })
    fireEvent.change(box('comp-review-grant-kind-1'), { target: { value: 'special' } })
    expect(box('comp-review-grant-vesting-1').value).toBe('quarterly_4y')
    expect(within(second).getByText("Check the statement's vesting line")).toBeTruthy()

    // Custom opens the two percent boxes, seeded from the shape it leaves.
    fireEvent.change(box('comp-review-grant-vesting-1'), { target: { value: 'custom' } })
    expect(box('comp-review-grant-cliff-1').value).toBe('6.25%')
    expect(box('comp-review-grant-step-1').value).toBe('6.25%')

    fireEvent.click(within(second).getByRole('button', { name: 'Remove grant 2' }))
    expect(screen.queryByRole('group', { name: 'Grant 2' })).toBeNull()
  })

  it('stops offering rows at the router’s ten, and hands the caret to Add grant when one goes', () => {
    renderForm()
    const addGrant = () => screen.queryByRole('button', { name: 'Add grant to this review' })
    for (let i = 1; i < 10; i += 1) fireEvent.click(addGrant() as HTMLElement)
    // Each new row takes the caret in its first box.
    expect(document.activeElement).toBe(box('comp-review-grant-label-9'))
    expect(addGrant()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove grant 10' }))
    expect(document.activeElement).toBe(addGrant())
  })
})

describe('CompReviewForm (create) — live checks', () => {
  it('says what the checks wait for, and spends no request until they can run', async () => {
    renderForm()
    expect(screen.getByText('Checks start when the review name, current base and effective date are filled.')).toBeTruthy()
    type('comp-review-label', 'FY31 Accelerated Focal')
    type('comp-review-current-base', '200000')
    type('comp-review-effective', '2030-12-01')
    type('comp-review-grant-label-0', 'FY31 Focal Grant')
    type('comp-review-grant-rsus-0', '406')
    expect(screen.getByText('Checks start when the grant date and conversion price are filled.')).toBeTruthy()
    await pause(1000)
    expect(previewReview).not.toHaveBeenCalled()
  })

  it('sends ONE preview 400 ms after the typing stops — statement units, the preset’s cliff and step, no first vest', async () => {
    renderForm()
    fillStatement()
    await pause(399)
    expect(previewReview).not.toHaveBeenCalled()
    await pause(1)
    expect(previewReview).toHaveBeenCalledTimes(1)
    expect(sentBodies()[0]).toEqual(BODY)
    expect(vi.mocked(previewReview).mock.calls[0][1]).toBeInstanceOf(AbortSignal)
  })

  it('prefills the suggested first vest, marked as such, and sends the user’s own date once edited', async () => {
    renderForm()
    fillStatement()
    await pause()
    const first = screen.getByRole('group', { name: 'Grant 1' })
    expect(box('comp-review-grant-first-vest-0').value).toBe('2031-03-19')
    expect(within(first).getByText('(suggested)')).toBeTruthy()

    type('comp-review-grant-first-vest-0', '2031-06-18')
    expect(within(first).queryByText('(suggested)')).toBeNull()
    await pause()
    expect(sentBodies()).toHaveLength(2)
    expect(sentBodies()[1].grants.map((g) => g.first_vest_date)).toEqual(['2031-06-18', null])
  })

  it('reads every check in words — matches, or differs by how much', async () => {
    vi.mocked(previewReview).mockResolvedValue({
      ...PREVIEW,
      grants: [
        PREVIEW.grants[0],
        // The statement's own math says 48 where the row holds 49.
        { ...PREVIEW.grants[1], expected_shares: 48, shares_status: 'differs' },
      ],
      unvested_check: { ...PREVIEW.unvested_check!, dashboard_shares: 605, difference: 5, status: 'differs' },
    })
    renderForm()
    fillStatement()
    await pause()
    const region = checks()
    expect(region.getAttribute('aria-live')).toBe('polite')
    const text = region.textContent ?? ''
    expect(text).toContain('FY31 Focal Grant: 406 RSUs — matches')
    expect(text).toContain('First vest Mar 19, 2031 · 16 vests')
    expect(text).toContain('FY31 Special Grant: Statement math says 48 RSUs; this grant holds 49 — differs by 1')
    expect(text).toContain('Annual pay: $270,000 — matches the statement')
    expect(text).toContain('Dashboard 605 sh vs statement 600 sh on Dec 20, 2030 — differs by 5')
    const breakdown = within(region).getByText('By grant').closest('details') as HTMLElement
    expect(within(breakdown).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'FY30 Focal Grant: 145 sh unvested',
      'FY31 Focal Grant: 406 sh unvested',
      'FY31 Special Grant: 49 sh unvested',
    ])
  })

  it('keeps "Checking…" out of the announced region while a check is on its way', async () => {
    renderForm()
    fillStatement()
    const checking = screen.getByText('Checking…')
    expect(checks().contains(checking)).toBe(false)
    await pause()
    expect(screen.queryByText('Checking…')).toBeNull()
  })

  it('dims the last answer and marks it busy while the changed text is being checked', async () => {
    renderForm()
    fillStatement()
    await pause()
    expect(checks().getAttribute('aria-busy')).toBeNull()
    expect(checks().classList.contains('is-loading')).toBe(false)

    type('comp-review-notes', 'raise letter filed')
    // Still on screen — but an answer about text already changed, so it reads as the last one.
    expect(checks().textContent).toContain('FY31 Focal Grant: 406 RSUs — matches')
    expect(checks().getAttribute('aria-busy')).toBe('true')
    expect(checks().classList.contains('is-loading')).toBe(true)

    await pause()
    expect(checks().getAttribute('aria-busy')).toBeNull()
    expect(checks().classList.contains('is-loading')).toBe(false)
  })

  it('answers a press on a blocked Save: the banner says why and the caret moves to the checks', async () => {
    vi.mocked(previewReview).mockResolvedValue({
      ...PREVIEW,
      problems: ["A comp review named 'FY31 Accelerated Focal' already exists"],
    })
    renderForm()
    fillStatement()
    await pause()
    save().focus()
    fireEvent.click(save())
    expect(createReview).not.toHaveBeenCalled()
    const banner = document.querySelector('.comp-form-actions [role="alert"]') as HTMLElement
    expect(banner.textContent).toBe('Fix what the checks list first')
    // The Checks box takes the caret — a screen reader reads the problem from there.
    expect(document.activeElement).toBe(checks())
    expect(checks().getAttribute('tabindex')).toBe('-1')

    // Typing clears the banner, as any change does.
    type('comp-review-label', 'FY31 Accelerated Focal (Dec)')
    expect(document.querySelector('.comp-form-actions [role="alert"]')).toBeNull()

    // A submit that never went through the button is answered the same way.
    await pause()
    fireEvent.submit(box('comp-review-label').closest('form') as HTMLFormElement)
    expect(createReview).not.toHaveBeenCalled()
    expect((document.querySelector('.comp-form-actions [role="alert"]') as HTMLElement).textContent).toBe(
      'Fix what the checks list first',
    )
  })

  it('lists what would block the save and keeps Save quiet until it is gone', async () => {
    vi.mocked(previewReview).mockResolvedValueOnce({
      ...PREVIEW,
      problems: ["A comp review named 'FY31 Accelerated Focal' already exists"],
    })
    renderForm()
    fillStatement()
    await pause()
    expect(within(checks()).getByText("A comp review named 'FY31 Accelerated Focal' already exists")).toBeTruthy()
    expect(save().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(save())
    expect(createReview).not.toHaveBeenCalled()

    type('comp-review-label', 'FY31 Accelerated Focal (Dec)')
    await pause()
    expect(within(checks()).queryByText(/already exists/)).toBeNull()
    expect(save().getAttribute('aria-disabled')).toBeNull()
  })

  it('shows a refused preview’s own sentence as a blocking problem; a lost connection only says so', async () => {
    vi.mocked(previewReview).mockRejectedValueOnce(new ApiError('First vest must be on or after the grant date', 422))
    renderForm()
    fillStatement()
    await pause()
    expect(within(checks()).getByText('First vest must be on or after the grant date')).toBeTruthy()
    expect(save().getAttribute('aria-disabled')).toBe('true')

    vi.mocked(previewReview).mockRejectedValueOnce(new ApiError('Network error — is the server reachable?', 0))
    type('comp-review-notes', 'second try')
    await pause()
    expect(screen.getByText("Couldn't check — you're offline or the server is unreachable")).toBeTruthy()
    // The checks are advice: an unreachable preview never stands between the user and Save.
    expect(save().getAttribute('aria-disabled')).toBeNull()
  })

  it('lets the last request win — an older answer that lands late is dropped', async () => {
    let answerFirst!: (value: ReviewPreviewOut) => void
    vi.mocked(previewReview).mockReturnValueOnce(new Promise((resolve) => { answerFirst = resolve }))
    vi.mocked(previewReview).mockResolvedValueOnce({ ...PREVIEW, problems: ['the newer answer'] })
    renderForm()
    fillStatement()
    await pause()
    type('comp-review-label', 'FY31 Accelerated Focal II')
    await pause()
    expect(within(checks()).getByText('the newer answer')).toBeTruthy()

    answerFirst({ ...PREVIEW, problems: ['the stale answer'] })
    await settle()
    expect(within(checks()).queryByText('the stale answer')).toBeNull()
    expect(within(checks()).getByText('the newer answer')).toBeTruthy()
    // Superseded the moment the second keystroke landed.
    expect((vi.mocked(previewReview).mock.calls[0][1] as AbortSignal).aborted).toBe(true)
  })

  it('sends a pre-split statement as typed and reads its checks back in statement units', async () => {
    vi.mocked(previewReview).mockResolvedValue({
      ...PREVIEW,
      // The server answers in today's units: 4 statement shares are 40, vesting in tens — and the
      // statement's 121 unvested is 1,210 against the dashboard's 1,220.
      grants: [grantPreview({ label: 'FY26 Grant', shares: 40, grant_price: '90.0000', vest_quantum: 10, expected_shares: 40 })],
      unvested_check: {
        as_of: '2024-04-15',
        stated_shares: 1210,
        dashboard_shares: 1220,
        difference: 10,
        status: 'differs',
        by_grant: [
          { grant_id: 3, label: 'FY25 Grant', unvested_shares: 1180 },
          { grant_id: -1, label: 'FY26 Grant', unvested_shares: 40 },
        ],
        undated_grants: [],
      },
    })
    renderForm()
    type('comp-review-label', 'FY26 Focal')
    type('comp-review-current-base', '150000')
    type('comp-review-effective', '2024-04-01')
    type('comp-review-grant-date', '2024-04-10')
    type('comp-review-price', '900')
    fireEvent.click(screen.getByLabelText('Pre-split'))
    type('comp-review-split', '10')
    expect(screen.getByText('1 statement share = 10 shares today')).toBeTruthy()
    type('comp-review-grant-label-0', 'FY26 Grant')
    type('comp-review-grant-rsus-0', '4')
    type('comp-review-grant-value-0', '3500')
    type('comp-review-unvested-rsus', '121')
    type('comp-review-as-of', '2024-04-15')
    await pause()
    expect(sentBodies().at(-1)).toMatchObject({ split_factor: 10, grant_price: '900', refresh_rsus: '4', unvested_rsus: '121' })
    expect(sentBodies().at(-1)?.grants[0].shares).toBe(4)
    // One unit throughout the box — the statement's: the grant line, the unvested line and its
    // breakdown all answer in the counts just typed, never 1,220 beside a typed 121.
    const text = checks().textContent ?? ''
    expect(text).toContain('FY26 Grant: 4 RSUs — matches')
    expect(text).toContain('Dashboard 122 sh vs statement 121 sh on Apr 15, 2024 — differs by 1')
    expect(text).toContain('FY25 Grant: 118 sh unvested')
    expect(text).toContain('FY26 Grant: 4 sh unvested')
    expect(text).not.toMatch(/1,2[12]0/)
  })
})

describe('CompReviewForm (create) — saving', () => {
  const CREATED: ReviewCreatedOut = {
    event: compReview({ id: 31, label: 'FY31 Accelerated Focal', grant_ids: [61, 62] }),
    grants: [rsuGrant({ id: 61, label: 'FY31 Focal Grant' }), rsuGrant({ id: 62, kind: 'special', label: 'FY31 Special Grant' })],
  }

  it('posts the body the checks were run on and hands the new review back with its batch', async () => {
    vi.mocked(createReview).mockResolvedValue({ data: CREATED, batchId: 'batch-31' })
    renderForm()
    fillStatement()
    await pause()
    fireEvent.click(save())
    await settle()
    expect(createReview).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createReview).mock.calls[0][0]).toEqual(BODY)
    expect(onCreated).toHaveBeenCalledWith(CREATED, 'batch-31')
  })

  it('says a refusal in the server’s own sentence, inside the form, and keeps every box', async () => {
    vi.mocked(createReview).mockRejectedValue(new ApiError("A grant named 'FY31 Focal Grant' already exists", 409))
    renderForm()
    fillStatement()
    fireEvent.click(save())
    await settle()
    const refusal = screen.getByText("A grant named 'FY31 Focal Grant' already exists", { selector: '[role="alert"]' })
    expect(refusal.closest('form')).toBeTruthy()
    expect(box('comp-review-grant-label-0').value).toBe('FY31 Focal Grant')
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('refuses a half-typed grant by its number before spending a request, caret on the box', async () => {
    renderForm()
    fillStatement()
    type('comp-review-grant-label-1', '')
    fireEvent.click(save())
    await settle()
    expect(screen.getByText('Grant 2 needs a name')).toBeTruthy()
    expect(document.activeElement).toBe(box('comp-review-grant-label-1'))
    expect(createReview).not.toHaveBeenCalled()
  })

  it('requires the effective date a new review takes its year from', async () => {
    renderForm()
    fillStatement()
    type('comp-review-effective', '')
    fireEvent.click(save())
    await settle()
    expect(screen.getByText('Review name, current base and effective date are required')).toBeTruthy()
    expect(document.activeElement).toBe(box('comp-review-effective'))
  })

  it('leaves Escape to the dialog around it, its own Cancel still the way out', () => {
    // The form opens in a dialog (2026-12-09 dialog surfaces spec §4 #3), whose Escape is the
    // provider's only one: it reaches this same Cancel through the panel (CompReviewsPanel's tests).
    renderForm()
    fireEvent.keyDown(box('comp-review-label'), { key: 'Escape' })
    expect(onCancel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the new comp review' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('hands its form to a ref the panel passes, and ends in the actions a dialog pins as its foot', () => {
    // The panel blurs the box inside the form before it moves the caret out (spec D16): the form is
    // the panel's to reach. The actions are the form's last child, the dialog's sticky foot.
    const formRef = createRef<HTMLFormElement>()
    render(
      <CompReviewForm mode="create" formRef={formRef} draft={EMPTY_CREATE} onDraftChange={() => {}} onCreated={onCreated} onCancel={onCancel} />,
    )
    expect(formRef.current).toBe(box('comp-review-label').closest('form'))
    expect(formRef.current?.lastElementChild?.className).toBe('comp-form-actions dialog-foot')
  })
})
