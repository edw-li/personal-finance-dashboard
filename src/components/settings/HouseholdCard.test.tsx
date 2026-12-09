import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { HouseholdOut, PersonOut } from '../../types/api'
import { expectInDocumentOrder } from '../../testing/domOrder'
import { installRealisticFocus } from '../../testing/realisticFocus'
import DetailPanelProvider from '../details/DetailPanelProvider'
import HouseholdCardOnPage from './HouseholdCard'

/** The card as the app renders it: inside the detail panel provider (App.tsx), whose dialog layer
 *  holds its forms (2026-12-09 dialog surfaces spec #8, #9). */
function HouseholdCard({ onPeopleChange }: { onPeopleChange: (people: PersonOut[]) => void }) {
  return <DetailPanelProvider><HouseholdCardOnPage onPeopleChange={onPeopleChange} /></DetailPanelProvider>
}

vi.mock('../../api/household', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/household')>()),
  fetchHousehold: vi.fn(),
  createPerson: vi.fn(),
  updatePerson: vi.fn(),
  putMarriageDate: vi.fn(),
}))
import { createPerson, fetchHousehold, putMarriageDate, updatePerson } from '../../api/household'

const ME: PersonOut = { id: 1, name: 'Me', is_primary: true }
const PARTNER: PersonOut = { id: 2, name: 'Partner', is_primary: false }

function household(over: Partial<HouseholdOut> = {}): HouseholdOut {
  return { people: [ME], marriage_date: null, ...over }
}

// Browser focus rules (dialog surfaces spec §10.1, I7): the page under a dialog and a parked form refuse
// the caret, so every focus assertion below is one a browser would make too.
let restoreFocus: () => void = () => {}

beforeEach(() => {
  restoreFocus = installRealisticFocus()
  vi.mocked(fetchHousehold).mockResolvedValue(household())
  vi.mocked(createPerson).mockResolvedValue(PARTNER)
  vi.mocked(updatePerson).mockResolvedValue({ ...ME, name: 'Jordan' })
  vi.mocked(putMarriageDate).mockResolvedValue({ marriage_date: '2026-09-19' })
})

afterEach(() => {
  cleanup()
  restoreFocus()
  vi.clearAllMocks()
})

/** The add form, found through its one box: a label query reaches a parked form too. */
const memberBox = () => screen.getByLabelText('Add a household member') as HTMLInputElement
const memberForm = () => memberBox().closest('form') as HTMLFormElement
/** The "+ New member" slot. "· draft kept" may trail its name; it never hides (dialog surfaces spec §3.3). */
const memberSlot = () => screen.getByRole('button', { name: /^\+ New member/ })
const dialogOf = (name: string) => screen.getByRole('dialog', { name })
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull()
/** Closed, a form waits in the dialog layer's hidden holder — in the document, never unmounted. */
const parked = (element: Element) => element.closest('.dialog-holder') !== null
/** Opens the member dialog the way a reader does, and proves it opened: a label query would find the
 *  box in a parked form too. */
function openMemberForm() {
  fireEvent.click(memberSlot())
  expect(dialogOf('New member').contains(memberForm())).toBe(true)
  expect(memberForm().hidden).toBe(false)
}

it('lists the household, marks the primary member and seeds the date box', async () => {
  vi.mocked(fetchHousehold).mockResolvedValue(
    household({ people: [ME, PARTNER], marriage_date: '2026-09-19' }),
  )
  const onPeopleChange = vi.fn()
  render(<HouseholdCard onPeopleChange={onPeopleChange} />)

  expect(await screen.findByText('Me')).toBeTruthy()
  expect(screen.getByText('Partner')).toBeTruthy()
  // Primary is a badge, not a control: the flag never moves for the life of the database.
  expect(screen.getByText('Primary')).toBeTruthy()
  expect((screen.getByLabelText('Marriage date') as HTMLInputElement).value).toBe('2026-09-19')
  // Lifted to the page so the Accounts card's owner select is never a render behind this
  // one: a partner added here must be selectable there without a reload.
  await waitFor(() => expect(onPeopleChange).toHaveBeenCalledWith([ME, PARTNER]))
})

it('adds a member on the trimmed name and refetches', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')
  openMemberForm()

  fireEvent.change(screen.getByLabelText('Add a household member'), {
    target: { value: '  Partner  ' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Add member' }))

  await waitFor(() => expect(vi.mocked(createPerson)).toHaveBeenCalledWith('Partner'))
  // The list is re-read rather than patched locally: the server owns the ordering
  // (primary first, then by id).
  await waitFor(() => expect(vi.mocked(fetchHousehold)).toHaveBeenCalledTimes(2))
})

it('renames a member through the inline editor', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')

  fireEvent.click(screen.getByRole('button', { name: 'Rename Me' }))
  fireEvent.change(screen.getByLabelText('New name for Me'), { target: { value: 'Jordan' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save name' }))

  await waitFor(() => expect(vi.mocked(updatePerson)).toHaveBeenCalledWith(1, 'Jordan'))
  await waitFor(() => expect(vi.mocked(fetchHousehold)).toHaveBeenCalledTimes(2))
})

it('saves the marriage date and sends an explicit null when cleared', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByLabelText('Marriage date')

  fireEvent.change(screen.getByLabelText('Marriage date'), { target: { value: '2026-09-19' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save marriage date' }))
  await waitFor(() => expect(vi.mocked(putMarriageDate)).toHaveBeenCalledWith('2026-09-19'))
  expect(await screen.findByText(/^Saved/)).toBeTruthy()

  vi.mocked(putMarriageDate).mockResolvedValue({ marriage_date: null })
  fireEvent.change(screen.getByLabelText('Marriage date'), { target: { value: '' } })
  // The sentence describes the date that WAS saved — the next keystroke moves on.
  expect(screen.queryByText(/^Saved/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Save marriage date' }))
  await waitFor(() => expect(vi.mocked(putMarriageDate)).toHaveBeenLastCalledWith(null))
})

it('renders a rejected add verbatim and keeps the typed name', async () => {
  vi.mocked(createPerson).mockRejectedValue(new ApiError("person 'Partner' already exists", 409))
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')
  openMemberForm()

  const box = screen.getByLabelText('Add a household member') as HTMLInputElement
  fireEvent.change(box, { target: { value: 'Partner' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add member' }))

  // The server's own sentence: it names the row that collided, which no client-side
  // paraphrase does — read in the dialog it answers, which a refusal keeps open (spec §3.3).
  expect(await within(dialogOf('New member')).findByText("person 'Partner' already exists")).toBeTruthy()
  expect(box.value).toBe('Partner')
})

it('banners a failed load and refetches on Retry', async () => {
  vi.mocked(fetchHousehold)
    .mockRejectedValueOnce(new ApiError('household unavailable', 503))
    .mockResolvedValue(household())
  render(<HouseholdCard onPeopleChange={vi.fn()} />)

  expect(
    await screen.findByText("Couldn't load the household — the server had a problem (HTTP 503)"),
  ).toBeTruthy()
  // A first load that failed knows nothing about the household — no forms are offered.
  expect(screen.queryByLabelText('Marriage date')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Retry loading the household' }))
  expect(await screen.findByLabelText('Marriage date')).toBeTruthy()
  expect(vi.mocked(fetchHousehold)).toHaveBeenCalledTimes(2)
})

it('renders a validation error inline with no Retry beside it (motion spec §9)', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')
  openMemberForm()
  fireEvent.submit(screen.getByRole('button', { name: 'Add member' }).closest('form')!)

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe('Enter a name for the new household member.')
  // In the dialog it answers, which stays open.
  expect(dialogOf('New member').contains(alert)).toBe(true)
  // Retry re-runs the FETCH: here it would invite a re-send of a form the client refused.
  expect(within(alert).queryByRole('button')).toBeNull()
})

it('is a span-4 card beside the wide Portfolio accounts table (2026-09-13 spec §7)', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByRole('button', { name: '+ New member' })
  expect((document.getElementById('household') as HTMLElement).classList.contains('span-4')).toBe(true)
})


it('keeps the saved form quiet without removing its Save control from the tab order', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  const save = await screen.findByRole('button', { name: 'Save marriage date' })
  expect(save.getAttribute('aria-disabled')).toBe('true')
  expect(save.hasAttribute('disabled')).toBe(false)
})

it('selects an inline rename and Escape restores its Rename button without leaking its error', async () => {
  vi.mocked(updatePerson).mockRejectedValueOnce(new ApiError('Name is taken', 409))
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Rename Me' }))
  const box = screen.getByLabelText('New name for Me') as HTMLInputElement
  expect(document.activeElement).toBe(box)
  expect(box.selectionStart).toBe(0)
  expect(box.selectionEnd).toBe(2)
  fireEvent.change(box, { target: { value: 'Partner' } })
  fireEvent.submit(box.closest('form')!)
  expect(await screen.findByText('Name is taken')).toBeTruthy()
  fireEvent.keyDown(box, { key: 'Escape' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Rename Me' }))
  expect(screen.queryByText('Name is taken')).toBeNull()
})

it('adding a member leaves a separately edited marriage date intact', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  const date = await screen.findByLabelText('Marriage date') as HTMLInputElement
  fireEvent.change(date, { target: { value: '2027-01-01' } })
  openMemberForm()
  fireEvent.change(screen.getByLabelText('Add a household member'), { target: { value: 'Partner' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add member' }))
  await waitFor(() => expect(fetchHousehold).toHaveBeenCalledTimes(2))
  expect(date.value).toBe('2027-01-01')
  expect(screen.getByRole('button', { name: 'Save marriage date' }).getAttribute('aria-disabled')).toBeNull()
})

it('says the marriage date also decides each tax year’s filing statuses (2026-12-07 filing-status spec §13)', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  const date = await screen.findByLabelText('Marriage date')
  const hint = screen.getByText('Also decides which filing statuses each tax year can use.')
  expect(hint.closest('form')).toBe(date.closest('form'))
  expect(hint.closest('form')?.className).toContain('household-date')
  // Directly under the date box, above the form's "Blank = not set" note.
  expectInDocumentOrder(date, hint, screen.getByText(/^Blank = not set\./))
})

// --- the list first, the form on demand in a dialog (2026-12-08 manage tabs spec §1.2, §3.4; 2026-12-09
// dialog surfaces spec #8, §3.3) ---

it('offers "+ New member" under the list; it opens a small dialog that Close, × and Escape put away, the draft kept (dialog surfaces spec #8)', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')
  const form = memberForm()
  // Never unmounted: closed, the form waits in the dialog layer's hidden holder, its own `hidden` kept.
  expect(form.hidden).toBe(true)
  expect(parked(form)).toBe(true)
  expect(form.className).toBe('form-inset form-inset-raised household-add')
  noDialog()
  // The list first, then the slot: a dialog trigger.
  expectInDocumentOrder(screen.getByText('Me'), memberSlot())
  expect(memberSlot().getAttribute('aria-haspopup')).toBe('dialog')

  fireEvent.click(memberSlot())
  const dialog = dialogOf('New member')
  expect(dialog.classList.contains('dialog-s')).toBe(true)
  expect(dialog.contains(form)).toBe(true)
  expect(form.hidden).toBe(false)
  // The slot stays where it stood (spec §3.3, "The slot").
  expect((memberSlot().parentElement as HTMLElement).hidden).toBe(false)
  // The box takes the caret: the dialog's first field.
  expect(document.activeElement).toBe(memberBox())
  expect(memberBox().closest('label')?.className).toBe('form-field')
  expect(
    form.querySelector('.form-inset-foot')?.contains(within(dialog).getByRole('button', { name: 'Add member' })),
  ).toBe(true)

  fireEvent.change(memberBox(), { target: { value: 'Partner' } })
  // Close says "Close" and is named for the form it shuts (FormInsetClose).
  const close = within(dialog).getByRole('button', { name: 'Close the new member form' })
  expect(close.textContent).toBe('Close')
  fireEvent.click(close)
  noDialog()
  expect(parked(form)).toBe(true)
  expect(document.activeElement).toBe(memberSlot())
  expect(memberSlot().textContent).toBe('+ New member · draft kept')

  fireEvent.click(memberSlot())
  expect(memberBox().value).toBe('Partner')
  fireEvent.keyDown(memberBox(), { key: 'Escape' })
  noDialog()
  expect(document.activeElement).toBe(memberSlot())

  // The dialog's own × does the same.
  fireEvent.click(memberSlot())
  fireEvent.click(within(dialogOf('New member')).getByRole('button', { name: 'Close' }))
  noDialog()
  expect(document.activeElement).toBe(memberSlot())
  expect(memberBox().value).toBe('Partner')
})

it('shows an empty household the slot under the list, never the form by itself (dialog surfaces spec D10)', async () => {
  vi.mocked(fetchHousehold).mockResolvedValue(household({ people: [] }))
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByLabelText('Marriage date')
  noDialog()
  expect(memberForm().hidden).toBe(true)
  expect((memberSlot().parentElement as HTMLElement).hidden).toBe(false)
  // The reader presses it.
  fireEvent.click(memberSlot())
  expect(dialogOf('New member').contains(memberForm())).toBe(true)
  expect(document.activeElement).toBe(memberBox())
})

it('keeps the marriage date a visible row of its own under the member slot; the member form lives in the dialog layer, not the card (manage tabs spec §3.4)', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  const date = (await screen.findByLabelText('Marriage date')) as HTMLInputElement
  const dateForm = date.closest('form') as HTMLFormElement
  // Never folded away, and no longer the shared card form that stretched it to the card's foot.
  expect(dateForm.hidden).toBe(false)
  expect(dateForm.className).toBe('household-date')
  expect(date.closest('label')?.className).toBe('form-field')
  // Under the add slot; the member form is no longer in the card at all.
  expect(memberForm().contains(date)).toBe(false)
  expect(memberForm().closest('#household')).toBeNull()
  expectInDocumentOrder(memberSlot(), dateForm)
  // Its own order is today's: the box, the two help lines, then Save (settings.css draws Save beside
  // the box without moving it in the DOM).
  expectInDocumentOrder(
    date,
    screen.getByText('Also decides which filing statuses each tax year can use.'),
    screen.getByText(/^Blank = not set\./),
    screen.getByRole('button', { name: 'Save marriage date' }),
  )
})

it('closes after an add — one add per press — the box cleared and the caret back on the slot (dialog surfaces spec D15)', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')
  openMemberForm()
  vi.mocked(fetchHousehold).mockResolvedValue(household({ people: [ME, PARTNER] }))
  fireEvent.change(memberBox(), { target: { value: 'Partner' } })
  fireEvent.click(within(dialogOf('New member')).getByRole('button', { name: 'Add member' }))

  expect(await screen.findByText('Partner')).toBeTruthy()
  // Not stayOpenAfterAdd: the save closes the dialog, and the next person is the slot's next press.
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(parked(memberForm())).toBe(true)
  expect(memberBox().value).toBe('')
  expect(document.activeElement).toBe(memberSlot())
  expect(memberSlot().textContent).toBe('+ New member')
})

it('holds Close, × and Escape while an add is on the wire, so its status is never put away unseen; once saved the dialog has closed (manage tabs spec §1.2; dialog surfaces spec D15)', async () => {
  let finishAdd!: (person: PersonOut) => void
  vi.mocked(createPerson).mockReturnValue(new Promise<PersonOut>((resolve) => { finishAdd = resolve }))
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')
  openMemberForm()
  const dialog = dialogOf('New member')
  const close = () => within(dialog).getByRole('button', { name: 'Close the new member form' }) as HTMLButtonElement
  fireEvent.change(memberBox(), { target: { value: 'Partner' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add member' }))

  // The add is on the wire (the submit ran, not swallowed): Close and the dialog's × show but go quiet
  // the house way — BusyButton's aria-disabled, never natively disabled — so a press is swallowed; and
  // Escape in the box does nothing — the caret stays where it was, in a box that takes no keystroke.
  expect(vi.mocked(createPerson)).toHaveBeenCalledWith('Partner')
  expect(close().getAttribute('aria-disabled')).toBe('true')
  expect(close().disabled).toBe(false)
  fireEvent.click(close())
  const x = within(dialog).getByRole('button', { name: 'Close' })
  expect(x.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(x)
  fireEvent.keyDown(memberBox(), { key: 'Escape' })
  expect(dialogOf('New member')).toBe(dialog)
  expect(memberForm().hidden).toBe(false)
  expect(memberBox().readOnly).toBe(true)
  expect(document.activeElement).toBe(memberBox())

  vi.mocked(fetchHousehold).mockResolvedValue(household({ people: [ME, PARTNER] }))
  await act(async () => {
    finishAdd(PARTNER)
  })
  // Saved: the dialog let go (D15), and the caret is back on the slot for the next person.
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByText('Partner')).toBeTruthy()
  expect(document.activeElement).toBe(memberSlot())
})
