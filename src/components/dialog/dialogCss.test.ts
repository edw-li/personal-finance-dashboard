import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// The dialog frame (2026-12-09 dialog surfaces spec §2), pinned as TEXT (surfaceCss.test.ts's idiom):
// jsdom applies no stylesheet, so a rendered dialog's computed style says nothing about its width, its
// sticky foot or its motion. Comments out and whitespace flattened, so a pin fails only when a
// declaration changes — never for a re-indent or a moved comment.
const css = readFileSync(path.join(__dirname, 'dialog.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|[{};]) ?${escaped} \\{([^}]*)\\}`).exec(css)
  if (match === null) throw new Error(`no ${selector} rule`)
  return match[1]
}

/** The text between `opener`'s own `{` and the `}` that closes it (motionCss.test.ts's helper). */
function inside(opener: string): string {
  const start = css.indexOf(opener)
  expect(start, opener).toBeGreaterThan(-1)
  const open = css.indexOf('{', start)
  let depth = 0
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}' && (depth -= 1) === 0) return css.slice(open + 1, i)
  }
  throw new Error(`unclosed ${opener}`)
}

describe('dialog.css — the layer and the frame (spec §2.1)', () => {
  it('stands the layer over the dock (16) and under the reward popover, palette, confirms and toasts', () => {
    const layer = rule('.dialog-layer')
    expect(layer).toContain('position: fixed;')
    expect(layer).toContain('inset: 0;')
    expect(layer).toContain('z-index: 17;')
    // The house scrim: --scrim is defined in both themes (index.css); the fallback is only a guard.
    expect(rule('.dialog-backdrop')).toContain('background: var(--scrim, #0007);')
  })

  it('draws one surface: a hairline edge, a 12px radius, shadow ink from --shadow', () => {
    const frame = rule('.dialog')
    expect(frame).toContain('background: var(--surface);')
    expect(frame).toContain('border: 1px solid var(--border);')
    expect(frame).toContain('border-radius: 12px;')
    expect(frame).toMatch(/box-shadow: [^;]*rgb\(var\(--shadow\)\);/)
    // Painted over the backdrop, which is positioned too.
    expect(frame).toContain('position: relative;')
  })

  it('is centered across and anchored near the top, so a growing dialog grows downward (D3)', () => {
    const frame = rule('.dialog')
    expect(frame).toContain('width: min(var(--dialog-w), calc(100vw - 2rem));')
    expect(frame).toContain('margin: max(1rem, 6vh) auto 0;')
    expect(frame).toContain('max-height: calc(100dvh - 2 * max(1rem, 6vh));')
    expect(frame).toContain('display: flex;')
    expect(frame).toContain('flex-direction: column;')
  })

  it('offers three widths: s 30rem, m 42rem (the default), l 60rem (D4)', () => {
    expect(rule('.dialog')).toContain('--dialog-w: 42rem;')
    expect(rule('.dialog-s')).toContain('--dialog-w: 30rem;')
    expect(rule('.dialog-m')).toContain('--dialog-w: 42rem;')
    expect(rule('.dialog-l')).toContain('--dialog-w: 60rem;')
  })

  it('keeps the header and lets only the body scroll', () => {
    expect(rule('.dialog-header')).toContain('flex: none;')
    const body = rule('.dialog-body')
    expect(body).toContain('overflow: auto;')
    expect(body).toContain('overscroll-behavior: contain;')
    expect(body).toContain('min-height: 0;')
  })

  it('titles in the card-title type; the subtitle in secondary ink, never truncated', () => {
    const title = rule('.dialog-title')
    expect(title).toContain('font-size: 0.92rem;')
    expect(title).toContain('font-weight: 600;')
    expect(title).toContain('line-height: 1.4;')
    const subtitle = rule('.dialog-subtitle')
    expect(subtitle).toContain('color: var(--muted);')
    expect(subtitle).not.toContain('ellipsis')
    expect(subtitle).not.toContain('nowrap')
  })
})

describe('dialog.css — a form inside the frame (spec §2.1)', () => {
  it('pins the foot to the bottom of the body on the surface, under a hairline', () => {
    const foot = rule('.dialog-body :is(.form-inset-foot, .dialog-foot)')
    expect(foot).toContain('position: sticky;')
    expect(foot).toContain('bottom: 0;')
    expect(foot).toContain('background: var(--surface);')
    expect(foot).toContain('border-top: 1px solid var(--border);')
  })

  // Round 3 (the Comp review): Tab's own scrolling left a field at the bottom of a long form under the
  // pinned foot — the comp review, grant, paycheck profile and card forms. revealEditor clears the foot by
  // its own arithmetic; the browser needs it in CSS.
  it('keeps what the browser scrolls into view clear of the pinned foot: a scroll margin of its height, never a scroll padding', () => {
    // The foot's real height, one measure: its hairline, its padding twice, and one row of .button (36px).
    const frame = rule('.dialog')
    expect(frame).toContain('--dialog-foot-pad-y: 0.75rem;')
    expect(frame).toContain('--dialog-foot-h: calc(1px + 2 * var(--dialog-foot-pad-y) + 2.25rem);')
    // The foot's own padding reads the same measure, so the band cannot drift from the foot it clears.
    expect(rule('.dialog-body :is(.form-inset-foot, .dialog-foot)')).toContain('padding: var(--dialog-foot-pad-y) var(--dialog-pad-x);')
    // Everything under the foot keeps clear of it, 4px to spare for a focus ring; the foot's own controls do not.
    expect(rule(':where(.dialog-body:has(.form-inset-foot, .dialog-foot)) *')).toContain('scroll-margin-bottom: calc(var(--dialog-foot-h) + 4px);')
    expect(rule('.dialog-body :is(.form-inset-foot, .dialog-foot), .dialog-body :is(.form-inset-foot, .dialog-foot) *'))
      .toContain('scroll-margin-bottom: 0;')
    // Never a scroll padding on the body (tableScroll.css's lesson): it would count the foot's own buttons,
    // pinned in that very band, as out of view, and focusing one would scroll the form.
    expect(css).not.toContain('scroll-padding')
  })

  it('takes the inset frame off a form: the dialog is the frame', () => {
    const inset = rule('.dialog-body .form-inset')
    expect(inset).toContain('padding: 0;')
    expect(inset).toContain('border: 0;')
    expect(inset).toContain('background: none;')
    expect(inset).toContain('border-radius: 0;')
    expect(inset).toContain('box-shadow: none;')
  })

  it("gives what a <Dialog> renders the page's line-height back, so a form reads as it did inline (D21)", () => {
    // The body's 1.5 is for the provider's own content (explain, the inspector). A <Dialog>'s host sets the
    // page's `normal` on its subtree, inherited — so a lane's own rule on anything inside still wins.
    expect(rule('.dialog-body')).toContain('line-height: 1.5;')
    expect(rule('.dialog-host')).toContain('line-height: normal;')
  })

  it('hides the inset head inside a dialog: the dialog header carries the title and mode words (M9)', () => {
    // The page JSX stays exactly as main renders it; only the frame decides the head is redundant.
    expect(rule('.dialog-body .form-inset-head')).toContain('display: none;')
  })
})

describe('dialog.css — narrow windows (D5)', () => {
  it('becomes a full-window sheet at 640px and under', () => {
    const narrow = inside('@media (max-width: 640px)')
    expect(narrow).toContain('.dialog {')
    expect(narrow).toContain('inset: 0;')
    expect(narrow).toContain('margin: 0;')
    expect(narrow).toContain('border-radius: 0;')
    expect(narrow).toContain('max-height: none;')
  })
})

describe('dialog.css — motion (spec §2.1)', () => {
  const motion = () => inside('@media (prefers-reduced-motion: no-preference)')

  it('animates only for a reader who asked for no less motion', () => {
    // Outside the gate there is no animation at all.
    const ungated = css.replace(`@media (prefers-reduced-motion: no-preference) {${motion()}}`, '')
    expect(ungated).not.toMatch(/animation\s*:/)
    expect(motion()).toContain('@keyframes dialog-in { from { opacity: 0; transform: translateY(8px); } }')
    expect(motion()).toContain('@keyframes dialog-out { to { opacity: 0; transform: translateY(8px); } }')
  })

  it('leaves no lasting transform after the entrance: no fill mode on it', () => {
    // A transformed ancestor would be the containing block of the fixed-position bubbles inside.
    expect(motion()).toContain('.dialog { animation: dialog-in var(--t-fast) var(--ease-out); }')
    expect(motion()).toContain('.dialog-backdrop { animation: dialog-backdrop-in var(--t-fast) ease; }')
  })

  it('mirrors the entrance on the way out, on the exit ghost', () => {
    expect(motion()).toContain('.dialog.is-leaving { animation: dialog-out var(--t-fast) var(--ease-out) both; }')
    expect(motion()).toContain('.dialog-layer.is-leaving .dialog-backdrop { animation: dialog-backdrop-out var(--t-fast) ease both; }')
    // Nothing in a ghost takes a pointer.
    expect(rule('.dialog-layer.is-leaving, .dialog-layer.is-leaving *')).toContain('pointer-events: none;')
  })
})
