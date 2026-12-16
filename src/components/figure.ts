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
