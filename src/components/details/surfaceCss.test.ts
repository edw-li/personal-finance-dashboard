import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Lane F1's three stylesheets, pinned as TEXT (settingsCss.test.ts's idiom): jsdom applies no
// stylesheet, so `getComputedStyle` on a rendered panel reports the UA defaults and can say nothing
// about a grid track or a transition. These are the rules the 2026-09-13 review round turned on, and
// the ones a future edit would silently undo.

/** Comments first, over the WHOLE file (tokens.test.ts's rule): a `}` parked inside a
 *  multi-line comment would otherwise truncate a block. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Every declaration of `selector`, concatenated — a rule split across two blocks (or
 *  repeated under a media query) still answers as one. */
function declarationsFor(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const blocks = [...stripComments(css).matchAll(new RegExp(`(^|[,{}])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g'))]
  if (blocks.length === 0) throw new Error(`no ${selector} block`)
  return blocks.map((m) => m[2]).join(' ')
}

/** The flattened text between `opener`'s own `{` and the `}` that closes it, every block that opens
 *  so concatenated (dialogCss.test.ts's helper, over a file with several motion gates). */
function inside(css: string, opener: string): string {
  const text = stripComments(css).replace(/\s+/g, ' ')
  const bodies: string[] = []
  for (let start = text.indexOf(opener); start > -1; start = text.indexOf(opener, start + 1)) {
    const open = text.indexOf('{', start)
    let depth = 0
    for (let i = open; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1
      else if (text[i] === '}' && (depth -= 1) === 0) { bodies.push(text.slice(open + 1, i)); break }
    }
  }
  if (bodies.length === 0) throw new Error(`no ${opener} block`)
  return bodies.join(' ')
}

const read = (file: string) => readFileSync(path.resolve(__dirname, file), 'utf8')
const details = read('details.css')
const chartInteractions = read('../chartInteractions.css')
const assistant = read('../assistant/assistant.css')
const panels = read('../panels.css')
const toast = read('../toast.css')
const matrix = read('../creditcards/matrix.css')
const MOTION_GATE = '@media (prefers-reduced-motion: no-preference)'

describe("details.css — the panel header row survives the assistant's controls", () => {
  // The controls track carries the mode Segmented (~87px) + the model select (up to 220px) +
  // New chat (~70px) + Close (28px) + gaps and padding (~32px) ≈ 437px. As a bare `auto` track it
  // refuses to shrink, so at the 400–416px default dock width the title column collapsed to ~0 and
  // "Assistant" ran underneath the controls. A floor on the title track plus a shrinkable controls
  // track hands the overflow to the select's own `flex: 1 1 auto; min-width: 0; text-overflow`.
  it('gives the title track a floor and lets the controls track shrink', () => {
    expect(declarationsFor(details, '.detail-panel'))
      .toContain('grid-template-columns: auto minmax(min(25%, 6rem), 1fr) minmax(0, auto);')
    expect(declarationsFor(details, '.detail-panel-controls')).toContain('min-width: 0;')
  })
})

describe('chartInteractions.css — the Expand dialog closes instantly', () => {
  // Spec §2.3 allows an instant close, and the discrete-transition exit was three bugs in one:
  // ChartSurface moves the chart host back to its placeholder synchronously, so the fade played on
  // an empty box; ::backdrop had no exit and snapped underneath it; and @starting-style ran a
  // --t-fast opacity/transform transition against the --t-page `surface-in` animation on the very
  // same properties, which flickered on every open. Entrances stay; the exit is gone.
  it('keeps the entrances and carries no allow-discrete exit or @starting-style', () => {
    expect(declarationsFor(chartInteractions, '.chart-expanded-dialog[open]'))
      .toContain('animation: surface-in var(--t-page) var(--ease-out) both;')
    expect(declarationsFor(chartInteractions, '.chart-expanded-dialog[open]::backdrop'))
      .toContain('animation: chart-backdrop-in var(--t-fast) ease both;')
    // Comment-stripped: the block's own comment names what was removed and why.
    expect(stripComments(chartInteractions)).not.toContain('allow-discrete')
    expect(stripComments(chartInteractions)).not.toContain('@starting-style')
  })
})

describe('assistant.css — the launcher stops animating while the dock is dragged', () => {
  // `.is-dragging` already kills the panel's and the content's transitions so the width follows the
  // hand; the launcher rides `--dock-width` through the same drag and would otherwise lag --t-page
  // behind it. It is a descendant of `.detail-layout-content`, which carries the class.
  it('drops the launcher transition under .is-dragging', () => {
    expect(declarationsFor(assistant, '.is-dragging .assistant-launcher')).toContain('transition: none;')
  })
})

describe("the icon closes outside a dialog wear the dialog ×'s look (2026-12-09 dialog polish D41, §7.2)", () => {
  // dialogCss.test.ts pins the dialog header's ×. The same three states on each icon-only close the
  // spec's table names: full ink at rest; filled red with a white × on hover and on keyboard focus
  // (the accent ring is their own :focus-visible rule, or the global one, and still draws); a shade
  // darker pressed. None of these four is ever quiet, so none needs the dialog ×'s aria-disabled guard.
  const lit = (declarations: string, border: boolean) => {
    expect(declarations).toContain('color: #fff;')
    expect(declarations).toContain('background: var(--negative);')
    if (border) expect(declarations).toContain('border-color: var(--negative);')
  }

  it("the dock's ×: the look, the fill fading in the motion gate, and a finger's size on a coarse pointer", () => {
    expect(declarationsFor(details, '.detail-panel-icon-button.detail-panel-close')).toContain('color: var(--text);')
    lit(declarationsFor(details, '.detail-panel-icon-button.detail-panel-close:is(:hover, :focus-visible)'), true)
    expect(declarationsFor(details, '.detail-panel-icon-button.detail-panel-close:active')).toContain('filter: brightness(0.9);')
    expect(inside(details, MOTION_GATE)).toContain(
      '.detail-panel-icon-button.detail-panel-close { transition: background-color var(--t-fast) ease, border-color var(--t-fast) ease, color var(--t-fast) ease, filter var(--t-fast) ease; }',
    )
    // §7.2: 40px with an 18px glyph on a coarse pointer — the dock never shows on a phone-width window.
    const coarse = inside(details, '@media (pointer: coarse)')
    expect(coarse).toContain('.detail-panel-icon-button.detail-panel-close { width: 40px; height: 40px; }')
    expect(coarse).toContain('.detail-panel-icon-button.detail-panel-close svg { width: 18px; height: 18px; }')
  })

  it("the standalone assistant's ×: the look, faded by panels.css's house transition", () => {
    expect(declarationsFor(assistant, '.assistant-icon-button.assistant-close')).toContain('color: var(--text);')
    lit(declarationsFor(assistant, '.assistant-icon-button.assistant-close:is(:hover, :focus-visible)'), true)
    expect(declarationsFor(assistant, '.assistant-icon-button.assistant-close:active')).toContain('filter: brightness(0.9);')
    expect(inside(panels, MOTION_GATE)).toMatch(
      /\.assistant-icon-button,[^{]*\{ transition: background-color var\(--t-fast\) ease, border-color var\(--t-fast\) ease, color var\(--t-fast\) ease, filter var\(--t-fast\) ease; \}/,
    )
  })

  it("a toast's ×: the look on a shape of its own (it has no border), the fill fading in the motion gate", () => {
    const rest = declarationsFor(toast, '.toast-close')
    expect(rest).toContain('color: var(--text);')
    expect(rest).toContain('border-radius: 4px;')
    lit(declarationsFor(toast, '.toast-close:is(:hover, :focus-visible)'), false)
    expect(declarationsFor(toast, '.toast-close:active')).toContain('filter: brightness(0.9);')
    expect(declarationsFor(toast, '.toast-close:focus-visible')).toContain('outline: 2px solid var(--accent);')
    expect(inside(toast, MOTION_GATE)).toContain(
      '.toast-action, .toast-close { transition: background-color var(--t-fast) ease, border-color var(--t-fast) ease, color var(--t-fast) ease, filter var(--t-fast) ease; }',
    )
  })

  it("the reward condition's ×: the look, the fill fading in the motion gate", () => {
    expect(declarationsFor(matrix, '.reward-condition-close')).toContain('color: var(--text);')
    lit(declarationsFor(matrix, '.reward-condition-close:is(:hover, :focus-visible)'), false)
    expect(declarationsFor(matrix, '.reward-condition-close:active')).toContain('filter: brightness(0.9);')
    expect(declarationsFor(matrix, '.reward-condition-close:focus-visible')).toContain('outline: 2px solid var(--accent);')
    expect(inside(matrix, MOTION_GATE)).toContain(
      '.reward-condition-close { transition: background-color var(--t-fast) ease, color var(--t-fast) ease, filter var(--t-fast) ease; }',
    )
  })
})
