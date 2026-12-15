import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { flushSync } from 'react-dom'
import { DEFAULT_OVERVIEW_LAYOUT, OVERVIEW_CARDS, OVERVIEW_TILES } from '../../prefs/overviewLayout'
import type { OverviewCard, OverviewLayout, OverviewTile } from '../../prefs/overviewLayout'
import DragHandle from '../reorder/DragHandle'
import { ReorderInstructions, ReorderLiveRegion } from '../reorder/ReorderStatus'
import { useReorder } from '../reorder/useReorder'
import { usePopoverDismiss } from '../usePopoverDismiss'
import type { OverviewChart } from './OverviewFocus'

type View = OverviewTile | OverviewCard

// Labels mirror the tile and card titles exactly (2026-09-13 polish spec §14): the spending
// card is titled "Recent spending", so its checkbox is too.
const LABELS: Record<View, string> = {
  net_worth: 'Net worth',
  portfolio: 'Portfolio',
  living_spending: 'Living spending',
  tax: 'Estimated tax',
  ytd: 'Year to date',
  performance: 'Portfolio performance',
  spending: 'Recent spending',
  money_flow: 'Money flow',
}

const labelOf = (id: View) => LABELS[id]

// One fieldset of the popover (2026-09-23 drag-to-reorder spec §6). The views that show come
// first, in the stored order — each a grip · box · label row the drag moves. Then, only when
// something is hidden, a quiet "Hidden" divider and the rest in default order: box · label, no
// grip. Ticking appends a view to the order; unticking takes it out; a drop is one onChange with
// the new order. The layout is a local preference that applies at once (Reset to defaults is its
// undo), so there is no busy state, no toast and no saved flash — on the other five lists the
// flash means "the server took it", and nothing here waits on a server. Mounted only while the
// popover is open: every opening starts with a fresh drag state, and a popover closed mid-lift
// takes the lift down with it.
function CustomizeGroup<K extends View>({
  legend,
  all,
  visible,
  keepOne,
  onChange,
}: {
  legend: string
  /** Every view of the group, in default order. */
  all: readonly K[]
  /** The views that show, in the stored order. */
  visible: readonly K[]
  /** The summary tiles never go empty: the last one's box is disabled. */
  keepOne: boolean
  onChange: (next: K[]) => void
}) {
  const fieldsetRef = useRef<HTMLFieldSetElement>(null)
  const dividerId = useId()
  const reorder = useReorder<K>({
    items: visible.map((id) => ({ id })),
    labelOf,
    onCommit: (next) => onChange(next),
  })
  const hidden = all.filter((id) => !visible.includes(id))
  // While a row is up its list's boxes are disabled (useReorder's consumer rules): a tick would
  // change the items under the drag, and the hook would drop the lift ('Cancelled — the list
  // changed.').
  const locked = reorder.active
  // A tick moves its row across the divider, and React mounts a new box for it there: commit the
  // change now and hand the caret to the new box, or a keyboard reader lands on <body>. The boxes
  // are never submitted, so they carry their view in data-view — a lookup key, not a form value.
  const toggle = (id: K, show: boolean) => {
    flushSync(() => onChange(show ? [...visible, id] : visible.filter((item) => item !== id)))
    fieldsetRef.current?.querySelector<HTMLInputElement>(`input[data-view="${id}"]`)?.focus()
  }
  return (
    <fieldset ref={fieldsetRef}>
      <legend>{legend}</legend>
      {/* One pair per list (spec §8.2): this list's grips point at these instructions, and the
          list speaks in its own region. */}
      <ReorderInstructions id={reorder.instructionsId} />
      <ReorderLiveRegion text={reorder.announcement} />
      {visible.map((id) => (
        <div key={id} className="overview-customize-row" {...reorder.itemProps(id)}>
          <DragHandle name={LABELS[id]} {...reorder.handleProps(id)} />
          <label>
            <input type="checkbox" data-view={id} checked disabled={locked || (keepOne && visible.length === 1)} onChange={() => toggle(id, false)} />
            {LABELS[id]}
          </label>
        </div>
      ))}
      {hidden.length > 0 && (
        <>
          <div id={dividerId} className="overview-customize-divider">Hidden</div>
          {/* The divider names the hidden rows' group: tabbing into one of them says "Hidden". */}
          <div role="group" aria-labelledby={dividerId}>
            {hidden.map((id) => (
              <div key={id} className="overview-customize-row is-off">
                <label>
                  <input type="checkbox" data-view={id} checked={false} disabled={locked} onChange={() => toggle(id, true)} />
                  {LABELS[id]}
                </label>
              </div>
            ))}
          </div>
        </>
      )}
    </fieldset>
  )
}

// A popover, not a <details> (spec §11): outside pointer and Escape close it, focus returns to
// the button, and it wears the shared .popover-surface (F2's tokens and pop-in motion). An Escape
// pressed while a row is lifted never reaches usePopoverDismiss: useReorder takes it on window in
// the capture phase and cancels only the drag (2026-09-23 drag spec §2.3).
export default function OverviewCustomize({ value, onChange, start, onStart }: {
  value: OverviewLayout
  onChange: (value: OverviewLayout) => void
  start?: OverviewChart
  onStart?: (chart: OverviewChart) => void
}) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  // Stable (useCallback): usePopoverDismiss re-subscribes its document listeners on every new
  // identity, and this component re-renders on every layout edit made inside the popover.
  const close = useCallback(() => setOpen(false), [])
  usePopoverDismiss(open, close, triggerRef, surfaceRef)
  // role="dialog" contract: opening moves focus INTO the surface — onto the first control that can
  // take it (a lone summary tile's grip and box are both disabled); Escape, an outside pointer and
  // Done all hand it back to the trigger.
  useEffect(() => {
    if (!open) return
    surfaceRef.current?.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)')?.focus()
  }, [open])
  const done = () => { setOpen(false); triggerRef.current?.focus() }
  return <div className="overview-customize">
    <button ref={triggerRef} type="button" className="button overview-utility" aria-label="Customize" title="Customize" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((current) => !current)}><SlidersHorizontal size={15} aria-hidden="true" /><span>Customize</span></button>
    {open && <div ref={surfaceRef} className="popover-surface overview-customize-menu" role="dialog" aria-label="Customize overview">
      <CustomizeGroup legend="Summary tiles" all={OVERVIEW_TILES} visible={value.tiles} keepOne onChange={(tiles) => onChange({ ...value, tiles })} />
      <p className="drill-hint">Choose which charts appear as tabs and set the order for Show all. Net worth is always available.</p>
      {onStart && (
        <label className="overview-starting-chart">
          Starting chart on this browser
          <select className="field-input" value={start} onChange={e => onStart(e.target.value as OverviewChart)}>
            <option value="net_worth">Net worth</option>
            {value.cards.filter(id => id !== 'ytd').map(id => <option key={id} value={id}>{LABELS[id]}</option>)}
          </select>
        </label>
      )}
      <CustomizeGroup legend="Deeper views" all={OVERVIEW_CARDS} visible={value.cards} keepOne={false} onChange={(cards) => onChange({ ...value, cards })} />
      <div className="overview-customize-actions">
      <button type="button" className="button" onClick={() => {
        onStart?.('net_worth')
        onChange(DEFAULT_OVERVIEW_LAYOUT)
      }}>Reset to defaults</button>
        <button type="button" className="button button-primary" onClick={done}>Done</button>
      </div>
    </div>}
  </div>
}
