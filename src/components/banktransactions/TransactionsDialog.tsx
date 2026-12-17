import { useEffect, useRef, useState, type RefObject } from 'react'
import type { TransactionState } from '../../api/bankTransactions'
import type { CategoryOut, PersonOut } from '../../types/api'
import Dialog from '../dialog/Dialog'
import { dialogTitle } from './placementWords'
import TransactionsTable from './TransactionsTable'

export interface TransactionsDialogInitial {
  state?: TransactionState
  categoryId?: number
  takeHome?: boolean
}

export interface TransactionsDialogProps {
  open: boolean
  /** A first of month, 'YYYY-MM-01'. */
  month: string
  categories: CategoryOut[]
  people: PersonOut[]
  /** Where the list opens: a category's mark opens on that category, the take-home mark on take-home,
   *  "need a category" on To place. Each opening starts from it again. */
  initial?: TransactionsDialogInitial
  /** `changed`: at least one write landed while it was open, so the opener reads its figures again. */
  onClose: (changed: boolean) => void
  /** Where the caret goes when it closes; default what was focused when it opened. */
  returnTo?: HTMLElement | null | RefObject<HTMLElement | null>
}

/**
 * "November transactions" (2026-12-17 spending from transactions spec §11.4): the one list in a large
 * dialog, for the Monthly update. Every change saves as it is made, so it holds nothing unsaved and
 * never asks to discard; it only says, as it closes, whether anything was written.
 */
export default function TransactionsDialog({ open, month, categories, people, initial, onClose, returnTo }: TransactionsDialogProps) {
  const [state, setState] = useState<TransactionState>(initial?.state ?? 'all')
  const [categoryId, setCategoryId] = useState<number | null>(initial?.categoryId ?? null)
  const [takeHome, setTakeHome] = useState(initial?.takeHome ?? false)
  // Whether a write landed during this opening; read as it closes.
  const changed = useRef(false)

  // Each opening starts from what opened it, seen in the render that opens it.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setState(initial?.state ?? 'all')
      setCategoryId(initial?.categoryId ?? null)
      setTakeHome(initial?.takeHome ?? false)
    }
  }
  // An opening the page itself closed (no onClose) must not hand its writes to the next one.
  useEffect(() => {
    if (open) changed.current = false
  }, [open])

  return (
    <Dialog
      id="spending:transactions"
      open={open}
      title={dialogTitle(month)}
      size="l"
      returnTo={returnTo}
      onClose={() => {
        const wrote = changed.current
        changed.current = false
        onClose(wrote)
      }}
    >
      <TransactionsTable
        month={month}
        categories={categories}
        people={people}
        state={state}
        onState={setState}
        categoryId={categoryId}
        onCategoryId={setCategoryId}
        takeHome={takeHome}
        onTakeHome={setTakeHome}
        onChanged={() => {
          changed.current = true
        }}
      />
    </Dialog>
  )
}
