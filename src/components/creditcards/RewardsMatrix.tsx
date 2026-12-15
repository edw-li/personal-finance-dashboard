import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Check } from 'lucide-react'
import BusyButton from '../feedback/BusyButton'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useSaveState } from '../feedback/useSaveState'
import { useConfirm } from '../feedback/confirm'
import { flashElement, revealEditor } from '../feedback/reveal'
import AmountInput from '../AmountInput'
import InfoHint from '../InfoHint'
import RewardCondition from './RewardCondition'
import TableScroll from '../TableScroll'
import type {
  CreditCardOut,
  RewardCategoryOut,
  RewardRateOut,
  RewardRatePut,
} from '../../types/api'
import { formatCurrency, formatCurrencyCompact, formatPct } from '../../utils/format'
import { canonicalAmount, isAmount } from '../../utils/amount'
import { effectiveRate, type OptimizerResult } from './rewardsMath'
import { FeedBanner } from '../shell/Feed'
import Segmented from '../shell/Segmented'
import './matrix.css'

type View = 'multiplier' | 'effective'

interface CellDraft {
  multiplier: string
  note: string
  monthly_cap: string
}

const EMPTY_DRAFT: CellDraft = { multiplier: '', note: '', monthly_cap: '' }

function cellKey(cardId: number, categoryId: number): string {
  return `${cardId}:${categoryId}`
}

/** "2x", "2.5x" — trailing zeros trimmed so the sheet's familiar figures survive. */
function multiplierLabel(multiplier: string): string {
  return `${Number(multiplier)}x`
}

/**
 * The matrix: categories × cards, green = best EFFECTIVE return in both views
 * (spec: toggle changes the number you read, never the winner). Column headers are
 * buttons → drill-in. "Edit multipliers" swaps cells for draft buttons + one inspector
 * form (BracketsEditor's grid-edit spirit without 3 inputs per cell).
 */
export default function RewardsMatrix({
  cards,
  categories,
  rates,
  result,
  weights,
  ownerNames,
  busy,
  onCardClick,
  onSaveRates,
}: {
  cards: CreditCardOut[] // ACTIVE cards, page-sorted
  categories: RewardCategoryOut[] // ACTIVE categories, page-sorted
  rates: RewardRateOut[]
  result: OptimizerResult
  weights: Map<number, number | null>
  /** id -> name for the whole roster. SIZE is the gate: a one-person household has nobody
   *  to tell apart, so no badge is drawn at all. */
  ownerNames: Map<number, string>
  busy: boolean
  onCardClick: (card: CreditCardOut) => void
  onSaveRates: (puts: RewardRatePut[]) => Promise<void>
}) {
  const [view, setView] = useState<View>('multiplier') // spreadsheet parity by default
  const [editing, setEditing] = useState(false)
  const [drafts, setDrafts] = useState<Map<string, CellDraft>>(new Map())
  const [selected, setSelected] = useState<{ cardId: number; categoryId: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Use ids, not positions: switching owners or hiding a card can reorder both axes.
  type Crosshair = { cardId: number; categoryId: number }
  const [hovered, setHovered] = useState<Crosshair | null>(null)
  const [focused, setFocused] = useState<Crosshair | null>(null)
  // A mouse press also focuses the cell. Keep DOM focus for arrow navigation, but
  // never bring that old hover back when the pointer exits another row. Touch
  // inspection and genuine keyboard focus still have a persistent crosshair.
  const pointerFocus = useRef(false)
  const activeCell = hovered ?? focused
  const highlighted = activeCell && cards.some(c => c.id === activeCell.cardId)
    && categories.some(c => c.id === activeCell.categoryId) ? activeCell : null
  function inspectCell(cardId: number, categoryId: number) {
    const cell = { cardId, categoryId }
    return {
      'data-column': highlighted?.cardId === cardId || undefined,
      onPointerEnter: () => setHovered(cell),
      onPointerDown: (e: React.PointerEvent<HTMLTableCellElement>) => {
        pointerFocus.current = e.pointerType !== 'touch'
        if (pointerFocus.current) { setFocused(null); setHovered(cell) }
      },
      onPointerUp: () => { pointerFocus.current = false },
      onPointerCancel: () => { pointerFocus.current = false; setHovered(null) },
      onPointerLeave: () => { pointerFocus.current = false; setHovered(null) },
      onFocus: () => {
        if (pointerFocus.current) return
        setHovered(null)
        setFocused(cell)
      },
      onBlur: () => setFocused(null),
      // Read-only cells share one tab stop. Buttons retain their own navigation.
      tabIndex: editing ? undefined : cardId === cards[0]?.id && categoryId === categories[0]?.id ? 0 : -1,
      onKeyDown: (e: React.KeyboardEvent<HTMLTableCellElement>) => {
        if (e.target !== e.currentTarget || e.altKey || e.metaKey || e.ctrlKey) return
        const x = cards.findIndex(c => c.id === cardId)
        const y = categories.findIndex(c => c.id === categoryId)
        const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')
        const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')
        if (!dx && !dy) return
        e.preventDefault()
        const nextCard = cards[x + dx], nextCategory = categories[y + dy]
        if (nextCard && nextCategory) document.getElementById(`mx-cell-${nextCard.id}-${nextCategory.id}`)?.focus()
      },
    }
  }

  const rateByKey = new Map(rates.map((r) => [cellKey(r.card_id, r.category_id), r]))
  const ask = useConfirm()
  const editorRef = useRef<HTMLFormElement>(null)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const amountKey = (value: string) => {
    const text = value.trim()
    return isAmount(text, { expressions: false }) ? Number(canonicalAmount(text, { expressions: false })) : text
  }
  const changedKeys = [...drafts].flatMap(([key, draft]) => {
    const stored = rateByKey.get(key)
    if (draft.multiplier.trim() === '') return stored ? [key] : []
    return stored && amountKey(draft.multiplier) === amountKey(stored.multiplier)
      && draft.note.trim() === (stored.note ?? '')
      && amountKey(draft.monthly_cap) === amountKey(stored.monthly_cap ?? '') ? [] : [key]
  })
  const saveState = useSaveState({ dirty: editing && changedKeys.length > 0 })
  const selectedCell = () => selected === null ? null
    : document.getElementById(`mx-cell-${selected.cardId}-${selected.categoryId}`)?.querySelector<HTMLButtonElement>('button') ?? null
  const returnToCell = () => selectedCell()?.focus({ preventScroll: true })
  const pickCell = (cardId: number, categoryId: number, field = '#mx-mult') => {
    flushSync(() => setSelected({ cardId, categoryId }))
    revealEditor(editorRef.current, field)
  }

  const startEditing = () => {
    const seeded = new Map<string, CellDraft>()
    for (const rate of rates)
      seeded.set(cellKey(rate.card_id, rate.category_id), {
        multiplier: rate.multiplier,
        note: rate.note ?? '',
        monthly_cap: rate.monthly_cap ?? '',
      })
    setDrafts(seeded)
    setSelected(null)
    setError(null)
    saveState.clearError()
    setEditing(true)
  }

  const stopEditing = () => {
    setEditing(false)
    setDrafts(new Map())
    setSelected(null)
    setError(null)
  }

  const cancel = async (anchor: HTMLButtonElement) => {
    if (changedKeys.length > 0 && !(await ask({
      anchor,
      title: `Discard ${changedKeys.length} changed ${changedKeys.length === 1 ? 'cell' : 'cells'}?`,
      body: 'Your multiplier edits have not been saved.',
      confirmLabel: 'Discard changes',
    }))) return
    stopEditing()
    requestAnimationFrame(() => editButtonRef.current?.focus())
  }

  const draftFor = (cardId: number, categoryId: number): CellDraft =>
    drafts.get(cellKey(cardId, categoryId)) ?? EMPTY_DRAFT

  const setDraft = (cardId: number, categoryId: number, patch: Partial<CellDraft>) => {
    setError(null)
    saveState.clearError()
    setDrafts((current) => {
      const key = cellKey(cardId, categoryId)
      const next = new Map(current)
      // Merge off `current`, not the closed-over `drafts`: two patches batched into one
      // tick would otherwise drop the first.
      next.set(key, { ...(current.get(key) ?? EMPTY_DRAFT), ...patch })
      return next
    })
  }

  const save = () => {
    if (busy || changedKeys.length === 0 || saveState.status === 'saving') return
    const puts: RewardRatePut[] = []
    for (const category of categories)
      for (const card of cards) {
        const key = cellKey(card.id, category.id)
        const draft = drafts.get(key)
        const stored = rateByKey.get(key)
        if (draft === undefined) continue
        const multiplier = draft.multiplier.trim()
        const note = draft.note.trim()
        const cap = draft.monthly_cap.trim()
        if (multiplier === '') {
          if (stored)
            puts.push({
              card_id: card.id,
              category_id: category.id,
              multiplier: null,
              note: null,
              monthly_cap: null,
            })
          continue
        }
        if (
          !isAmount(multiplier, { expressions: false }) ||
          Number(canonicalAmount(multiplier, { expressions: false })) <= 0
        ) {
          setError(`${category.name} × ${card.name}: multiplier must be a positive number`)
          pickCell(card.id, category.id)
          return
        }
        if (
          cap !== '' &&
          (!isAmount(cap, { expressions: false }) ||
            Number(canonicalAmount(cap, { expressions: false })) <= 0)
        ) {
          setError(`${category.name} × ${card.name}: monthly cap must be a positive amount`)
          pickCell(card.id, category.id, '#mx-cap')
          return
        }
        const body: RewardRatePut = {
          card_id: card.id,
          category_id: category.id,
          multiplier: canonicalAmount(multiplier, { expressions: false }),
          note: note || null,
          monthly_cap: cap === '' ? null : canonicalAmount(cap, { expressions: false }),
        }
        const unchanged =
          stored !== undefined &&
          Number(stored.multiplier) === Number(body.multiplier) &&
          (stored.note ?? null) === body.note &&
          (stored.monthly_cap === null ? null : Number(stored.monthly_cap)) ===
            (body.monthly_cap === null ? null : Number(body.monthly_cap))
        if (!unchanged) puts.push(body)
      }
    setError(null)
    void saveState.run(async () => {
      await onSaveRates(puts)
      stopEditing()
      requestAnimationFrame(() => {
        editButtonRef.current?.focus()
        for (const put of puts) flashElement(document.getElementById(`mx-cell-${put.card_id}-${put.category_id}`))
      })
    })
  }

  const conditionText = (rate: RewardRateOut): string | null => {
    const parts: string[] = []
    if (rate.note) parts.push(rate.note)
    if (rate.monthly_cap !== null)
      parts.push(`bonus capped at ${formatCurrency(rate.monthly_cap)}/mo`)
    return parts.length ? parts.join(' · ') : null
  }

  const selectedDraft = selected ? draftFor(selected.cardId, selected.categoryId) : null
  const selectedCard = selected ? cards.find((c) => c.id === selected.cardId) : null
  const selectedCategory = selected ? categories.find((c) => c.id === selected.categoryId) : null

  return (
    <div className="card span-12">
      <div className="matrix-header">
        <h2 className="eyebrow">
          Rewards matrix — best card per category
          <InfoHint text="Green = best effective return (multiplier × point value), whichever view is showing. Dollar figures are estimates from your category spend weights — actual card usage isn't tracked." />
        </h2>
        <Segmented variant="toggle" ariaLabel="Matrix view" value={view} onChange={setView}
          options={[{ value: 'multiplier', label: 'Multiplier' }, { value: 'effective', label: 'Effective %' }]} />
        {!editing && (
          <>
            <BusyButton ref={editButtonRef} type="button" className="button" inert={busy} onClick={startEditing}>
              Edit multipliers
            </BusyButton>
            <SaveStatus state={saveState} />
          </>
        )}
      </div>

      <TableScroll className="matrix-scroll" label="Rewards matrix">
        <table className="data-table rewards-matrix" data-linked-rows="">
          <thead>
            <tr>
              <th className="col-identity">Category · $/yr weight</th>
              {cards.map((card) => (
                <th key={card.id} className="num" data-column={highlighted?.cardId === card.id || undefined}>
                  <button
                    type="button"
                    id={`card-col-${card.id}`}
                    className="matrix-card-btn"
                    aria-label={`Open ${card.name} details`}
                    onClick={() => onCardClick(card)}
                  >
                    {card.name}
                    <span className="sub">
                      {formatCurrency(card.annual_fee)} · {card.rewards_currency}
                      {Number(card.point_value_cents) !== 1 &&
                        ` ${Number(card.point_value_cents)}¢`}
                    </span>
                    {ownerNames.size > 1 && (
                      <span className="sub">
                        {card.person_id === null
                          ? 'Joint'
                          : (ownerNames.get(card.person_id) ?? '—')}
                      </span>
                    )}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {categories.map((category) => {
              const verdict = result.verdicts.get(category.id)
              const weight = weights.get(category.id) ?? null
              return (
                <tr key={category.id} data-row={highlighted?.categoryId === category.id || undefined}>
                  <td className="col-identity">
                    {category.name}
                    <span className="sub">
                      {' '}
                      {weight === null ? '· no weight' : `· ${formatCurrencyCompact(weight)}/yr`}
                    </span>
                  </td>
                  {cards.map((card) => {
                    const rate = rateByKey.get(cellKey(card.id, category.id))
                    if (editing) {
                      const draft = draftFor(card.id, category.id)
                      const isSelected =
                        selected?.cardId === card.id && selected?.categoryId === category.id
                      return (
                        <td key={card.id} {...inspectCell(card.id, category.id)} id={`mx-cell-${card.id}-${category.id}`} className="num">
                          <button
                            type="button"
                            className={`mx-cell-btn${isSelected ? ' is-editing' : ''}`}
                            aria-label={`Edit ${category.name} on ${card.name}`}
                            aria-current={isSelected ? true : undefined}
                            onClick={() => pickCell(card.id, category.id)}
                          >
                            {draft.multiplier.trim() === '' ? '—' : `${draft.multiplier}x`}
                          </button>
                        </td>
                      )
                    }
                    if (!rate)
                      return (
                        <td key={card.id} {...inspectCell(card.id, category.id)} id={`mx-cell-${card.id}-${category.id}`} className="num mx-na">
                          —
                        </td>
                      )
                    const best = verdict?.bestCardIds.includes(card.id) ?? false
                    const tie = best && (verdict?.tie ?? false)
                    const condition = conditionText(rate)
                    const shown =
                      view === 'multiplier'
                        ? multiplierLabel(rate.multiplier)
                        : formatPct(
                            effectiveRate(
                              Number(rate.multiplier),
                              Number(card.point_value_cents),
                            ),
                            { signed: false },
                          )
                    return (
                      <td
                        key={card.id}
                        id={`mx-cell-${card.id}-${category.id}`}
                        className={`num mx-cell${best ? ' is-best' : ''}`}
                        {...inspectCell(card.id, category.id)}
                        data-best={best || undefined}
                        data-tie={tie || undefined}
                      >
                        {best && !tie && <Check className="mx-winner" size={15} role="img" aria-label="Best rate" />}
                        {shown}
                        {condition && (
                          <RewardCondition text={condition} card={card.name} category={category.name} />
                        )}
                        {tie && <span className="mx-tie">tie</span>}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr>
              <td className="col-identity">Est. $/yr won</td>
              {cards.map((card) => {
                const earnings = result.cardEarnings.get(card.id) ?? 0
                return (
                  <td key={card.id} className="num" data-column={highlighted?.cardId === card.id || undefined} data-earnings={card.slug}>
                    {earnings === 0 ? '—' : formatCurrency(earnings)}
                  </td>
                )
              })}
            </tr>
          </tfoot>
        </table>
      </TableScroll>

      {editing && (
        <form className="mx-editor-bar" ref={editorRef} onKeyDownCapture={(event) => {
          // This editor keeps every changed cell. Escape returns to the picked cell before
          // AmountInput's own Escape can replace its draft with the focus-time value.
          if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
          event.preventDefault()
          event.stopPropagation()
          returnToCell()
        }} onSubmit={(event) => {
          event.preventDefault()
          if (!selected || !selectedDraft) return
          const mult = selectedDraft.multiplier.trim()
          const cap = selectedDraft.monthly_cap.trim()
          if (mult !== '' && (!isAmount(mult, { expressions: false }) || Number(canonicalAmount(mult, { expressions: false })) <= 0)) {
            setError('Multiplier must be a positive number')
            revealEditor(editorRef.current, '#mx-mult')
            return
          }
          if (cap !== '' && (!isAmount(cap, { expressions: false }) || Number(canonicalAmount(cap, { expressions: false })) <= 0)) {
            setError('Monthly cap must be a positive amount')
            revealEditor(editorRef.current, '#mx-cap')
            return
          }
          setError(null)
          returnToCell()
        }}>
          {selected && selectedDraft && selectedCard && selectedCategory ? (
            <>
              <span className="mx-editor-label">
                Editing {selectedCategory.name} × {selectedCard.name}
              </span>
              <label>
                Multiplier
                <AmountInput
                  kind="plain"
                  id="mx-mult"
                  value={selectedDraft.multiplier}
                  onValueChange={(v) =>
                    setDraft(selected.cardId, selected.categoryId, { multiplier: v })
                  }
                  placeholder="blank = N/A"
                />
              </label>
              <label>
                Condition note
                <input
                  className="field-input"
                  value={selectedDraft.note}
                  maxLength={120}
                  placeholder="portal, Uber only…"
                  onChange={(e) =>
                    setDraft(selected.cardId, selected.categoryId, { note: e.target.value })
                  }
                />
              </label>
              <label>
                Monthly bonus cap
                <AmountInput
                  kind="money"
                  id="mx-cap"
                  value={selectedDraft.monthly_cap}
                  onValueChange={(v) =>
                    setDraft(selected.cardId, selected.categoryId, { monthly_cap: v })
                  }
                  placeholder="none"
                />
              </label>
              <button type="submit" className="button">Apply cell</button>
              <button
                type="button"
                className="button"
                onClick={() => setDraft(selected.cardId, selected.categoryId, EMPTY_DRAFT)}
              >
                Clear cell
              </button>
            </>
          ) : (
            <span className="mx-editor-label">Click a cell above to edit it.</span>
          )}
          <div className="mx-editor-actions">
            <span>{changedKeys.length} {changedKeys.length === 1 ? 'cell' : 'cells'} changed</span>
            <SaveButton type="button" className="button button-primary" state={saveState} aria-disabled={busy || undefined} onClick={save}>
              Save multipliers
            </SaveButton>
            <BusyButton type="button" className="button" inert={busy || saveState.status === 'saving'} onClick={(event) => void cancel(event.currentTarget)}>
              Cancel
            </BusyButton>
            <FeedBanner error={error} />
            {error === null && <SaveStatus state={saveState} />}
          </div>
        </form>
      )}

      <p className="drill-hint">
        {editing
          ? 'Blank multiplier = N/A (the card is unusable for that category). Save applies every change at once.'
          : 'Use the arrow keys to compare cells. Click a card’s column header for its details. Click ⁺ to read a reward condition; dismiss it with Escape or a click outside. Green follows effective return even in multiplier view, so a green 2x can honestly beat a plain 3x.'}
      </p>
    </div>
  )
}
