// The monthly step a rule carries (2026-12-17 account connections spec §10.3, §11.4).

/** A signed amount as the reader may type it — "-50", "+75.5", "$1,200.00" — in the plain form the
 *  server parses, or a refusal. Only read, never worked out: the server stores what was typed. */
export function readStep(typed: string): { amount: string } | { refusal: string } {
  const plain = typed.replace(/[\s$,]/g, '').replace(/^\+/, '').replace(/^−/, '-')
  if (!/^-?\d+(\.\d{1,2})?$/.test(plain)) return { refusal: 'Type an amount such as -50.00 or 25.' }
  if (/^-?0+(\.0+)?$/.test(plain)) return { refusal: 'Use an amount other than zero.' }
  return { amount: plain }
}
