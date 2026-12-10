import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { describeError } from '../../api/client'
import { createPerson, fetchHousehold, putMarriageDate, updatePerson } from '../../api/household'
import type { PersonOut } from '../../types/api'
import InfoHint from '../InfoHint'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useSaveState } from '../feedback/useSaveState'
import { revealEditor } from '../feedback/reveal'
import BusyButton from '../feedback/BusyButton'
import { FormAddSlot, FormInsetClose, FormInsetDiscard } from '../feedback/FormAddSlot'
import { useFormDialog } from '../feedback/useFormDialog'
import Dialog from '../dialog/Dialog'
import { FeedBanner } from '../shell/Feed'
import SettingsGhost from './SettingsGhost'
import { WARM, warmSource } from './settingsPrefetch'
import '../panels.css'
import './settings.css'

export default function HouseholdCard({ onPeopleChange }: { onPeopleChange: (people: PersonOut[]) => void }) {
  const [people, setPeople] = useState<PersonOut[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const [dateBox, setDateBox] = useState('')
  const [savedDate, setSavedDate] = useState('')
  const seqRef = useRef(0)
  const memberFormRef = useRef<HTMLFormElement>(null)
  const focusPerson = useRef<number | null>(null)
  // The Rename button pressed: its dialog hands the caret back there (a click need not focus it — Safari's
  // does not).
  const renameFrom = useRef<HTMLButtonElement | null>(null)
  // The member under rename: the dialog's title and its box's name.
  const renaming = editingId === null ? undefined : people.find((person) => person.id === editingId)
  const addState = useSaveState({ dirty: newName.trim() !== '' })
  const dateState = useSaveState({ dirty: dateBox !== savedDate })
  const renameDirty = editName.trim() !== (renaming?.name ?? '')
  const renameState = useSaveState({ dirty: renameDirty })
  const renameBusy = renameState.status === 'saving'
  // The add form opens on demand, in a dialog, from its "+ New member" slot under the list (2026-12-08
  // manage tabs spec §3.4; 2026-12-09 dialog surfaces spec #8). Add-only — a rename has a dialog of its
  // own — so nothing edits in it. An empty household shows the slot like any other (D10): the reader
  // presses it. While an add is on the wire its Close, × and Escape hold (busy: this form's own save
  // flag, the hook's default), so the add's status line — or its refusal — is never put away unread.
  // A save closes it (D15), one add per press: the caret goes back to the slot for the next person.
  const memberDialog = useFormDialog({
    id: 'settings:member-form',
    formRef: memberFormRef,
    editing: false,
    status: addState.status,
    title: 'New member',
    size: 's',
  })
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown: memberShown, dialogProps: memberDialogProps } = memberDialog

  // A roster refresh must not replace a marriage date the other form is still editing.
  const load = (initial = false, seedDate = true) => {
    const seq = ++seqRef.current
    return warmSource(initial)(WARM.household, fetchHousehold)
      .then((household) => {
        if (seq !== seqRef.current) return
        setPeople(household.people)
        onPeopleChange(household.people)
        if (seedDate) {
          setDateBox(household.marriage_date ?? '')
          setSavedDate(household.marriage_date ?? '')
        }
        setLoadError(null)
        setLoaded(true)
      })
      .catch((err: unknown) => {
        if (seq === seqRef.current) setLoadError(describeError(err, 'the household'))
      })
  }
  useEffect(() => {
    load(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // The rename box takes the caret, the stored name selected, as its form mounts — in the dialog's body,
  // which a dialog that mounts on open fills only once it is up (dialog surfaces spec #9, §3.2). It stays
  // a useCallback: React calls a ref callback again whenever its identity changes, and this build has no
  // React Compiler to keep an inline one stable — every keystroke's render would select the name again.
  const revealRename = useCallback((form: HTMLFormElement | null) => {
    if (form !== null) revealEditor(form, 'input')
  }, [])
  // A rename that ends — saved, or put away with Cancel, Escape or the dialog's × — hands the caret back
  // to that member's Rename, in the commit that closes its dialog: never from the handlers, which run
  // while the page is still inert under it. The dialog's own hand-back (returnTo) goes to the same
  // button, so the caret lands there whichever of the two gets it.
  useLayoutEffect(() => {
    if (editingId === null && focusPerson.current !== null) {
      document.querySelector<HTMLButtonElement>(`#household [data-person="${focusPerson.current}"] button`)?.focus()
      focusPerson.current = null
    }
  }, [editingId, people])
  const cancelRename = () => {
    focusPerson.current = editingId
    setEditingId(null)
    setEditName('')
    renameState.clearError()
  }

  const addPerson = () => void addState.run(async () => {
    const name = newName.trim()
    if (!name) throw new Error('Enter a name for the new household member.')
    await createPerson(name)
    setNewName('')
    await load(false, false)
  })
  const saveRename = () => void renameState.run(async () => {
    if (editingId === null) return
    const name = editName.trim()
    if (!name) throw new Error('Enter a name.')
    await updatePerson(editingId, name)
    await load(false, false)
    focusPerson.current = editingId
    setEditingId(null)
    setEditName('')
  })
  const saveDate = () => void dateState.run(async () => {
    const saved = await putMarriageDate(dateBox.trim() === '' ? null : dateBox)
    setDateBox(saved.marriage_date ?? '')
    setSavedDate(saved.marriage_date ?? '')
  })

  return (
    <section className="card span-4" id="household">
      <h2 className="eyebrow">Household<InfoHint text="Who this dashboard tracks. Accounts point at these people; an account with no owner is joint. The primary member can be renamed but never changed or removed." /></h2>
      <FeedBanner error={loadError} retry={() => load()} retryLabel="Retry loading the household" />
      {/* The loaded card at 1440 in Edge on production data (2026-12-09): 338.5 tall, beside a
          taller Portfolio accounts. A ghosted card stands 3.2 over its constant (its chrome is
          71.2, not SettingsGhost's 68), so this is 335. */}
      {!loaded && loadError === null && <SettingsGhost height={335} />}
      {loaded && <>
        <ul className="household-people">
          {people.map((person) => <li key={person.id} className="household-person" data-person={person.id}>
            <div className="household-person">
              <span className="household-name">{person.name}</span>
              {person.is_primary && <span className="badge">Primary</span>}
              <button type="button" className="button" aria-label={`Rename ${person.name}`} aria-haspopup="dialog" onClick={(event) => { renameFrom.current = event.currentTarget; setEditingId(person.id); setEditName(person.name); renameState.clearError() }}>Rename</button>
            </div>
          </li>)}
        </ul>
        {/* Rename opens a small dialog (2026-12-09 dialog surfaces spec #9), mounted on open; the member's
            row stays in the list under it. Cancel, Escape, the × and a click on the scrim (D33, replacing
            D6) put the rename away (cancelRename) — they hold while it is on the wire, and a changed name
            is asked about first (D35), its typing being all a close would lose. */}
        <Dialog
          id="settings:rename-member"
          open={renaming !== undefined}
          title={`Rename ${renaming?.name ?? ''}`}
          size="s"
          unsaved={renameDirty}
          busy={renameBusy}
          returnTo={renameFrom}
          onClose={cancelRename}
        >
          <form ref={revealRename} className="household-rename" onSubmit={(event) => { event.preventDefault(); saveRename() }}>
            <input className="field-input" aria-label={`New name for ${renaming?.name ?? ''}`} value={editName} readOnly={renameBusy} onChange={(event) => { setEditName(event.target.value); renameState.clearError() }} />
            <div className="settings-card-actions">
              <SaveButton type="submit" className="button button-primary" state={renameState}>Save name</SaveButton>
              <BusyButton type="button" className="button" inert={renameBusy} onClick={cancelRename}>Cancel</BusyButton>
            </div>
            <SaveStatus state={renameState} />
          </form>
        </Dialog>
        <FormAddSlot inset={memberDialog} label="+ New member" draftKept={newName.trim() !== ''} />
        <Dialog {...memberDialogProps}>
          <form ref={memberFormRef} className="form-inset household-add" hidden={!memberShown} onSubmit={(event) => { event.preventDefault(); addPerson() }}>
            <div className="form-fields">
              <label className="form-field">Add a household member<input className="field-input" value={newName} readOnly={addState.status === 'saving'} onChange={(event) => { setNewName(event.target.value); addState.clearError() }} /></label>
            </div>
            <div className="form-inset-foot">
              <SaveButton type="submit" className="button" state={addState}>Add member</SaveButton>
              <FormInsetClose inset={memberDialog} what="new member" />
              {/* Discard draft (2026-12-09 dialog polish spec §5): for the draft the slot calls kept. The
                  add's own empty box, its refusal cleared. */}
              <FormInsetDiscard
                inset={memberDialog}
                draft={newName.trim() !== ''}
                what="new member"
                onDiscard={() => {
                  setNewName('')
                  addState.clearError()
                }}
              />
              <SaveStatus state={addState} />
            </div>
          </form>
        </Dialog>
        {/* The marriage date stays a visible setting, a compact row under the members: its label over
            the box, Save beside it, its two help lines under the row (spec §3.4). settings.css draws
            the row; the DOM keeps the box, the lines, then Save. */}
        <form className="household-date" onSubmit={(event) => { event.preventDefault(); saveDate() }}>
          <label className="form-field">Marriage date<input className="field-input" type="date" value={dateBox} readOnly={dateState.status === 'saving'} onChange={(event) => { setDateBox(event.target.value); dateState.clearError() }} /></label>
          {/* Since 2026-12-07 (filing-status spec §13) the date also decides each tax year's
              statuses: with a date, married on its Dec 31 → the married statuses, after it →
              Single; blank → all three (spec §5). */}
          <p className="settings-note">Also decides which filing statuses each tax year can use.</p>
          <p className="settings-note">Blank = not set. Nothing is backfilled — partner accounts and balances start when you enter them.</p>
          <div className="settings-card-actions">
            <SaveButton type="submit" className="button button-primary" state={dateState}>Save marriage date</SaveButton>
            <SaveStatus state={dateState} />
          </div>
        </form>
      </>}
    </section>
  )
}
