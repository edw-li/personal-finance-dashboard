import { useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { EASE_OUT, MOTION_MS } from '../theme/motion'
import type { Figure } from './figure'
import { prefersReducedMotion } from './useReducedMotion'
import './rollingFigure.css'

/** A dollar amount to the cent, alone or as a rate ("/yr"): the sign and the cents step back
 *  so the dollars carry the tile. A compact "$1.25M" keeps its decimals at full size: there
 *  they are most of the number. */
function quietCents({ currency, cents, tail }: Figure): boolean {
  return currency !== '' && cents?.length === 2 && (tail === '' || tail.startsWith('/'))
}

function Slot({ digit, on, order, quiet, late }: {
  digit: number
  on: boolean
  /** Its position among the figure's visible digits: each starts a tick after its left neighbour. */
  order: number
  quiet: boolean
  /** A place the figure has not had before, arriving while the tile is live. */
  late: boolean
}) {
  const slot = useRef<HTMLSpanElement>(null)
  // Captured at mount on purpose: a place opens once, when it first joins the figure. One
  // that closes and comes back never leaves the tree, and CSS carries that (rollingFigure.css).
  const opens = useRef(late)
  useLayoutEffect(() => {
    if (!opens.current || prefersReducedMotion()) return
    const opening = slot.current?.animate?.(
      [{ width: '0', opacity: 0 }, {}],
      { duration: MOTION_MS.roll * 0.55, easing: EASE_OUT },
    )
    return () => opening?.cancel?.()
  }, [])
  const classes = ['roll-slot', on ? '' : 'is-off', quiet ? 'is-quiet' : ''].filter(Boolean).join(' ')
  return (
    <span ref={slot} className={classes}>
      <span className="roll-digits" style={{ '--d': digit, '--i': order } as CSSProperties} />
    </span>
  )
}

/** The picture of a figure, and the figure. The picture (`.figure-ink`) is built from
 *  generated content only, so it adds no text to the page: `textContent`, a text query, a
 *  screen reader and a copy all get the one string in `.figure-text`, exactly as the caller
 *  gave it, laid transparent under the ink. When the string changes, each digit of the
 *  picture travels to its new value; a place the new figure no longer has closes up. */
export default function RollingFigure({ figure, text, still }: {
  figure: Figure
  text: string
  /** Hold the digits to their values without travelling: a count-up is setting them every frame. */
  still: boolean
}) {
  const places = figure.digits.length
  const cents = figure.cents?.length ?? 0
  // What the figure had when the tile mounted; a place past these arrived later.
  const [first] = useState({ places, cents })
  // Places only accumulate. One a shorter figure no longer needs stays in the tree, closed,
  // so it can close and open again with a transition instead of popping.
  const [extent, setExtent] = useState(first)
  if (places > extent.places || cents > extent.cents) {
    setExtent({ places: Math.max(places, extent.places), cents: Math.max(cents, extent.cents) })
  }
  const span = { places: Math.max(places, extent.places), cents: Math.max(cents, extent.cents) }
  const quiet = quietCents(figure)
  let order = 0

  const whole = []
  for (let place = span.places - 1; place >= 0; place--) {
    const on = place < places
    whole.push(
      <Slot
        key={`w${place}`}
        digit={on ? Number(figure.digits[places - 1 - place]) : 0}
        on={on}
        order={on ? order++ : 0}
        quiet={false}
        late={!still && place >= first.places}
      />,
    )
    // The separator to the right of every third place, there while the figure reaches past it.
    if (place > 0 && place % 3 === 0) {
      whole.push(<Mark key={`g${place}`} text="," closes off={!(figure.grouped && on)} />)
    }
  }
  const fraction = []
  for (let place = 0; place < span.cents; place++) {
    const on = place < cents
    fraction.push(
      <Slot
        key={`c${place}`}
        digit={on ? Number(figure.cents![place]) : 0}
        on={on}
        order={on ? order++ : 0}
        quiet={quiet}
        late={!still && place >= first.cents}
      />,
    )
  }

  return (
    <>
      <span className={still ? 'figure-ink is-still' : 'figure-ink'} aria-hidden="true">
        {figure.lead !== '' && <Mark text={figure.lead} />}
        {figure.currency !== '' && <Mark text={figure.currency} quiet raised />}
        {whole}
        {span.cents > 0 && <Mark text="." closes off={cents === 0} quiet={quiet} />}
        {fraction}
        {figure.tail !== '' && <Mark text={figure.tail} quiet={quiet} />}
      </span>
      <span className="figure-text">{text}</span>
    </>
  )
}

/** A part of the figure that is not a rolling digit, drawn from an attribute. */
function Mark({ text, closes = false, off = false, quiet = false, raised = false }: {
  text: string
  /** A separator: it closes to nothing when the figure stops reaching it. */
  closes?: boolean
  off?: boolean
  quiet?: boolean
  raised?: boolean
}) {
  const classes = [
    'figure-mark',
    closes ? 'figure-sep' : '',
    off ? 'is-off' : '',
    quiet ? 'is-quiet' : '',
    raised ? 'is-raised' : '',
  ].filter(Boolean).join(' ')
  return <span className={classes} data-t={text} />
}
