import { useLayoutEffect, useRef, useState } from 'react'
import { Undo2 } from 'lucide-react'
import { MOTION_MS } from '../../theme/motion'

export interface Completion {
  origin: DOMRect
  batchId: string | null
  changed: boolean
}

/** The server has confirmed the close. The form stays in the same grid cell to
 * hold its height, including when a fourth confirmation was required. */
export default function ReviewFinish({ completion, monthName, undo, dismiss }: {
  completion: Completion
  monthName: string
  undo: (id: string) => Promise<void>
  dismiss: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const mark = useRef<HTMLDivElement>(null)
  const [undoing, setUndoing] = useState(false)
  useLayoutEffect(() => {
    const badge = mark.current
    const form = badge?.closest('.review-final')?.querySelector<HTMLElement>('.review-form')
    if (!badge || !form) return
    heading.current?.focus({ preventScroll: true })
    if (!badge.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return

    const from = completion.origin
    const to = badge.getBoundingClientRect()
    const dx = from.left + from.width / 2 - to.left - to.width / 2
    const dy = from.top + from.height / 2 - to.top - to.height / 2
    const animateFromButton = from.width && from.bottom > 0 && from.top < window.innerHeight && Math.abs(dx) < form.clientWidth
    const animations = [
      form.animate([{ opacity: 1, visibility: 'visible' }, { opacity: 0, visibility: 'visible' }], { duration: MOTION_MS.xfade, easing: 'ease-in' }),
      badge.animate([
        { transform: animateFromButton ? `translate(${dx}px,${dy}px)` : 'scale(.8)', opacity: animateFromButton ? 1 : 0,
          width: animateFromButton ? `${from.width}px` : '52px', height: animateFromButton ? `${from.height}px` : '52px',
          borderRadius: '8px', backgroundColor: 'var(--accent)', borderColor: 'var(--accent)' },
        { transform: 'translate(0,0) scale(1.06)', offset: .8, width: '52px', height: '52px', borderRadius: '50%' },
        { transform: 'none', width: '52px', height: '52px', borderRadius: '50%' },
      ], { duration: MOTION_MS.beat, easing: 'cubic-bezier(.22,.75,.25,1)' }),
    ]
    return () => animations.forEach(a => a.cancel())
  }, [completion])

  const batch = completion.batchId
  return <div className="finish-card">
    <div className="finish-target" aria-hidden="true">
      <div className="finish-mark" ref={mark}>
        <svg width="32" height="32" viewBox="0 0 32 32" fill="none">
          <path d="m6 16 7 7 13-14" stroke="currentColor" pathLength="1" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    </div>
    <h3 ref={heading} tabIndex={-1}>{monthName} closed</h3>
    <p>{completion.changed ? 'Your changes and confirmations are saved.' : 'All checks saved. No amounts changed.'}</p>
    <div className="finish-actions">
      {batch && <button className="button" disabled={undoing} onClick={async () => {
        setUndoing(true)
        try { await undo(batch) } finally { setUndoing(false) }
      }}><Undo2 size={15} />{undoing ? 'Undoing…' : completion.changed ? 'Undo save and close' : 'Undo close'}</button>}
      <button className="text-button" disabled={undoing} onClick={dismiss}>Back to review</button>
    </div>
  </div>
}
