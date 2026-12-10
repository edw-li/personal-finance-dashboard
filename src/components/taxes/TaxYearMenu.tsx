import { useLayoutEffect, useRef, useState } from 'react'
import Dialog from '../dialog/Dialog'
import BusyButton from '../feedback/BusyButton'
import { useConfirm } from '../feedback/confirm'
import { useLatest } from '../reorder/useLatest'
import { FeedBanner } from '../shell/Feed'
import './taxes.css'

/**
 * "New tax year…" — the page's primary action, in PageFrame's actions slot (2026-09-13 polish
 * spec §11; audit A3/S1: the create/delete row sat in a <details> above every view's results).
 * It opens a dialog (2026-12-09 dialog surfaces spec §4 #16) that holds the whole year-management
 * row: the year box and Create, and in the dialog's foot the "Delete {year}…" door. Its
 * confirmation is anchored to that door and stands over the dialog, so Cancel and Escape return to
 * the control that asked and an accepted question still names the same year.
 *
 * The PAGE keeps the state and the requests (newYear, createYear, deleteYear); this component
 * owns whether the dialog is open. `onCreate` resolves true when the year now exists — the dialog
 * closes on it and hands focus back to the trigger.
 */
export default function TaxYearMenu({
  newYear,
  onNewYearChange,
  onCreate,
  creating,
  createError,
  disabled = false,
  yearMin,
  yearMax,
  createHint,
  selectedYear,
  onDelete,
  deleteDisabled = false,
}: {
  newYear: string
  onNewYearChange: (value: string) => void
  /** Resolves true when the year was created (the dialog closes), false when it was refused. */
  onCreate: (anchor: HTMLElement) => Promise<boolean>
  creating: boolean
  createError: string | null
  /** The whole menu is shut while the year list is still loading. */
  disabled?: boolean
  yearMin: number
  yearMax: number
  createHint: string
  /** null → the delete door renders shut, as "Delete year…". */
  selectedYear: number | null
  /** Runs AFTER the in-dialog confirm: the page's deleteYear asks nothing further. */
  onDelete: () => void
  deleteDisabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const createRef = useRef<HTMLButtonElement>(null)
  const confirm = useConfirm()
  const latest = useLatest({ selectedYear, deleteDisabled, onDelete })
  // The dialog was open in an earlier commit: the fallback landing below tells a close from a first
  // render.
  const wasOpen = useRef(false)

  const close = () => setOpen(false)

  // Where the caret goes when the dialog closes (Create, a delete, × or Escape). The primary
  // landing is the provider's: the dialog's returnTo, this trigger, takes it back after the commit
  // that removes the entry. This effect is the fallback for a render without the provider (tests,
  // embeds), where the content renders inline and nothing else would land it. Under the provider
  // it focuses the same trigger in the closing commit, once the dialog's cleanup has released the
  // inert page, so the provider finds the caret already there. No handler focuses the trigger
  // itself: they all run while the page is still inert.
  useLayoutEffect(() => {
    if (open) {
      wasOpen.current = true
      return
    }
    if (!wasOpen.current) return
    wasOpen.current = false
    triggerRef.current?.focus()
  }, [open])

  return (
    <div className="tax-year-menu">
      <BusyButton
        ref={triggerRef}
        type="button"
        className="button button-primary"
        aria-haspopup="dialog"
        aria-expanded={open}
        inert={disabled}
        onClick={() => (open ? close() : setOpen(true))}
      >
        New tax year…
      </BusyButton>
      {/* Mount on open; a click outside puts it away as Escape does (2026-12-09 dialog polish D33,
          replacing D6), asking nothing: TaxesPage keeps the year typed. The year box takes the caret
          once the dialog is up. */}
      <Dialog
        id="taxes:new-tax-year"
        open={open}
        title="New tax year"
        size="s"
        busy={creating}
        returnTo={triggerRef}
        initialFocus={inputRef}
        onClose={close}
      >
        <div className="tax-year-dialog">
          <form
            className="new-year-form"
            // The bounds are enforced (and worded) by the page's createYear. Left to the browser,
            // the message is a native bubble that differs per engine and blocks submit before
            // this page ever sees it.
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              if (creating || createRef.current === null) return
              void onCreate(createRef.current).then((created) => {
                if (!created) return
                close()
              })
            }}
          >
            <label htmlFor="new-tax-year">New year</label>
            <input
              ref={inputRef}
              id="new-tax-year"
              className="field-input"
              type="number"
              inputMode="numeric"
              min={yearMin}
              max={yearMax}
              value={newYear}
              onChange={(e) => onNewYearChange(e.target.value)}
            />
            {/* What the dialog's exit copy says when the create closes it (2026-12-09 dialog polish spec §6.1). */}
            <BusyButton ref={createRef} type="submit" className="button button-primary" busy={creating} successLabel="Created">
              Create year
            </BusyButton>
            <span className="drill-hint">{createHint}</span>
          </form>
          <FeedBanner error={createError} />
          {/* The dialog's foot. Create names the year in the box; Delete names the selected year. */}
          <div className="tax-year-delete dialog-foot">
            <BusyButton
              type="button"
              className="button"
              // Its word, should it ever run busy (spec §6.1): today it is never busy, so it never says it.
              successLabel="Deleted"
              inert={selectedYear === null || deleteDisabled}
              onClick={async (event) => {
                const year = selectedYear
                if (year === null || deleteDisabled) return
                const accepted = await confirm({
                  anchor: event.currentTarget,
                  title: `Delete tax year ${year}?`,
                  // The delete cascades to every status' deductions & credits too (2026-12-07
                  // filing-status spec §6.1), so the question names them.
                  body: 'All of its inputs, brackets and deductions & credits will be deleted. This cannot be undone.',
                  confirmLabel: `Delete ${year}`,
                })
                if (!accepted || latest.current.selectedYear !== year || latest.current.deleteDisabled) return
                latest.current.onDelete()
                close()
              }}
            >
              {selectedYear === null ? 'Delete year…' : `Delete ${selectedYear}…`}
            </BusyButton>
          </div>
        </div>
      </Dialog>
    </div>
  )
}
