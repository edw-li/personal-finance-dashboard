/** A figure a tile can roll: one number, with whatever stands before and after it.
 *  "-$1,234.50/yr" is lead "-", currency "$", digits "1234" (grouped), cents "50", tail "/yr". */
export interface Figure {
  /** What precedes the number apart from its currency sign: a minus, "≈ ", an opening bracket. */
  lead: string
  currency: string
  /** The whole part's digits, without their separators. */
  digits: string
  grouped: boolean
  /** The digits after the point, or null when the figure has none. */
  cents: string | null
  tail: string
}

// One number only. Letters ahead of it ("Dec 15, 2026") or a second number after it
// ("3 of 12") mean the string is words that happen to hold digits, and it is left as text.
const SHAPE = /^([^\d\p{L}]*)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(\D*)$/u

export function parseFigure(text: string): Figure | null {
  const match = SHAPE.exec(text)
  if (match === null) return null
  const [, before, whole, cents, tail] = match
  const currency = before.endsWith('$') ? '$' : ''
  return {
    lead: before.slice(0, before.length - currency.length),
    currency,
    digits: whole.replaceAll(',', ''),
    grouped: whole.includes(','),
    cents: cents ?? null,
    tail,
  }
}

/** A dollar amount to the cent, alone or as a rate ("/yr"): the sign and the cents step back
 *  so the dollars carry the tile. A compact "$1.25M" keeps its decimals at full size: there
 *  they are most of the number. */
export function quietCents({ currency, cents, tail }: Figure): boolean {
  return currency !== '' && cents?.length === 2 && (tail === '' || tail.startsWith('/'))
}

/** The size the sign and the cents step back to (rollingFigure.css `.is-quiet`), and the room
 *  the raised currency sign keeps to its right (`.is-raised`, 0.06em: a tenth of a monospace
 *  digit). Both are pinned against the stylesheet. */
export const QUIET_SCALE = 0.62
const RAISED_ROOM_CH = 0.1

/** How wide a tile draws `text`, in digits of its own face: every place of a monospace figure
 *  is one `ch`, and a quiet one is QUIET_SCALE of that. A string that is not a figure is set as
 *  plain text, one `ch` a character. The tile's trend keeps clear of this width (TileTrend). */
export function figureWidthCh(text: string): number {
  const figure = parseFigure(text)
  if (figure === null) return text.length
  const quiet = quietCents(figure) ? QUIET_SCALE : 1
  const separators = figure.grouped ? Math.floor((figure.digits.length - 1) / 3) : 0
  return (
    figure.lead.length +
    (figure.currency === '' ? 0 : QUIET_SCALE + RAISED_ROOM_CH) +
    figure.digits.length +
    separators +
    (figure.cents === null ? 0 : (1 + figure.cents.length) * quiet) +
    figure.tail.length * quiet
  )
}
