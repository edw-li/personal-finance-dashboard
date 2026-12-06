/** A check's verdict glyph, set before its sentence: ✓ for a match, △ for a difference. Hidden
 *  from assistive tech — the sentence beside it already says "matches" or "differs by", and a
 *  screen reader reading "check mark" first adds nothing. The tone only repeats the words. */
export default function Verdict({ ok }: { ok: boolean }) {
  return (
    <span className={ok ? 'comp-glyph comp-glyph-ok' : 'comp-glyph comp-glyph-warn'} aria-hidden="true">
      {ok ? '✓' : '△'}
    </span>
  )
}
