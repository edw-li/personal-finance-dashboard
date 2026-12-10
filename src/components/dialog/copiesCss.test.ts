import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// The copies and their feedback (2026-12-09 dialog polish spec §3.2, §6.1–§6.3), pinned as TEXT: jsdom applies no
// stylesheet. Comments out and whitespace flattened, so a pin fails only when a declaration changes. Every motion
// lives in a `prefers-reduced-motion: no-preference` block and reads a token (motion.test.ts pins the literals).
const flat = (file: string) => readFileSync(path.join(__dirname, file), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

const GATE = '@media (prefers-reduced-motion: no-preference)'

/** The file split in two: the text of every no-preference block, and everything else. */
function split(css: string): { gated: string; ungated: string } {
  let gated = ''
  let ungated = ''
  let rest = css
  for (let start = rest.indexOf(GATE); start !== -1; start = rest.indexOf(GATE)) {
    const open = rest.indexOf('{', start)
    let depth = 0
    let end = -1
    for (let i = open; i < rest.length && end === -1; i += 1) {
      if (rest[i] === '{') depth += 1
      else if (rest[i] === '}' && (depth -= 1) === 0) end = i
    }
    if (end === -1) throw new Error('unclosed gate')
    ungated += ` ${rest.slice(0, start)} `
    gated += ` ${rest.slice(open + 1, end)} `
    rest = rest.slice(end + 1)
  }
  // The pieces meet at their edges: one space between them, as everywhere else.
  const tidy = (text: string) => text.replace(/\s+/g, ' ')
  return { gated: tidy(gated), ungated: tidy(ungated + rest) }
}

/** The declarations of the first rule in `css` whose selector list is exactly `selector`. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|[{};]) ?${escaped} \\{([^}]*)\\}`).exec(css)
  if (match === null) throw new Error(`no ${selector} rule`)
  return match[1].trim()
}

/** A @keyframes block's body, frames and all. */
function keyframes(css: string, name: string): string {
  const start = css.indexOf(`@keyframes ${name} {`)
  if (start === -1) throw new Error(`no @keyframes ${name}`)
  const open = css.indexOf('{', start)
  let depth = 0
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}' && (depth -= 1) === 0) return css.slice(open + 1, i).trim()
  }
  throw new Error(`unclosed @keyframes ${name}`)
}

const dialog = split(flat('dialog.css'))
const feedback = split(flat('../feedback/feedback.css'))

describe('dialog.css — the success beat (spec §6.1)', () => {
  it("lets the held copy's layer take a press, the scrim included", () => {
    expect(rule(dialog.ungated, '.dialog-layer.is-beating, .dialog-layer.is-beating .dialog-backdrop')).toBe('pointer-events: auto;')
  })

  it('holds the copy and its scrim still: no exit and no second entrance while the beat lasts', () => {
    expect(rule(dialog.gated, '.dialog.is-beat')).toBe('animation: none;')
    expect(rule(dialog.gated, '.dialog-layer.is-beating:not(.is-leaving) .dialog-backdrop')).toBe('animation: none;')
  })
})

describe('dialog.css — stacked dialogs slide sideways (spec §3.2)', () => {
  it('lays the copy absolutely in the measured box, filling it, and lets no press reach it', () => {
    expect(rule(dialog.ungated, '.dialog-stack-copy')).toBe('position: absolute; margin: 0; opacity: 0;')
    expect(rule(dialog.ungated, '.dialog-stack-copy, .dialog-stack-copy *')).toBe('pointer-events: none;')
    expect(rule(dialog.ungated, '.dialog-stack-copy > .dialog')).toBe('width: 100%; height: 100%; max-height: none; margin: 0;')
  })

  it('slides the copy out over --t-glide, holding its last frame; the copy itself runs no entrance', () => {
    expect(rule(dialog.gated, '.dialog-stack-copy > .dialog')).toBe('animation: none;')
    expect(rule(dialog.gated, ".dialog-stack-copy[data-leave='push']")).toBe('animation: dialog-push-out var(--t-glide) var(--ease-out) both;')
    expect(rule(dialog.gated, ".dialog-stack-copy[data-leave='pop']")).toBe('animation: dialog-pop-out var(--t-glide) var(--ease-out) both;')
  })

  it('brings the new top in from the other side over --t-glide, with no fill: no transform outlives it (§0)', () => {
    expect(rule(dialog.gated, ".dialog[data-enter='push']")).toBe('animation: dialog-push-in var(--t-glide) var(--ease-out);')
    expect(rule(dialog.gated, ".dialog[data-enter='pop']")).toBe('animation: dialog-pop-in var(--t-glide) var(--ease-out);')
  })

  it('moves 16px: a push leaves to the left and enters from the right, a pop is the mirror', () => {
    expect(keyframes(dialog.gated, 'dialog-push-out')).toBe('from { opacity: 1; transform: none; } to { opacity: 0; transform: translateX(-16px); }')
    expect(keyframes(dialog.gated, 'dialog-push-in')).toBe('from { opacity: 0; transform: translateX(16px); }')
    expect(keyframes(dialog.gated, 'dialog-pop-out')).toBe('from { opacity: 1; transform: none; } to { opacity: 0; transform: translateX(16px); }')
    expect(keyframes(dialog.gated, 'dialog-pop-in')).toBe('from { opacity: 0; transform: translateX(-16px); }')
  })
})

describe('feedback.css — a Save that saved (spec §6.1, §6.2)', () => {
  it('fills with --positive, its ink --on-accent (white on the light theme, the dark ink the dark green needs)', () => {
    const look = rule(feedback.ungated, '.busy-button.is-success[aria-disabled], .busy-button.is-success[aria-disabled]:hover')
    expect(look).toContain('background: var(--positive);')
    expect(look).toContain('border-color: var(--positive);')
    expect(look).toContain('color: var(--on-accent);')
    // Quiet, but never dimmed: the success look stands over the quiet button's.
    expect(look).toContain('opacity: 1;')
  })

  it('draws the check by its dash: at rest it is whole, so under reduced motion it simply shows', () => {
    const check = rule(feedback.ungated, '.busy-check')
    expect(check).toContain('stroke-dasharray: 1;')
    expect(check).toContain('stroke-dashoffset: 0;')
    expect(rule(feedback.gated, '.busy-check')).toBe('animation: busy-check-draw var(--t-glide) var(--ease-out);')
    expect(keyframes(feedback.gated, 'busy-check-draw')).toBe('from { stroke-dashoffset: 1; }')
    expect(rule(feedback.gated, '.busy-mark > .busy-spinner')).toBe('animation: busy-spinner-out var(--t-fast) var(--ease-out);')
  })
})

describe('feedback.css — a refusal (spec §6.3)', () => {
  it("slides a live dialog's refusal in once as it mounts, over --t-fast, rising 4px — never in a copy", () => {
    const selector = ".dialog-layer:not(.is-leaving, .is-beating) > .dialog .dialog-body :is(.error-banner, .save-status-error, [role='alert'])"
    expect(rule(feedback.gated, selector)).toBe('animation: refusal-in var(--t-fast) var(--ease-out);')
    expect(keyframes(feedback.gated, 'refusal-in')).toBe('from { opacity: 0; translate: 0 4px; }')
  })

  it('rings the refused field once in --negative over --t-flash, the token its timer reads', () => {
    expect(rule(feedback.gated, '[data-refused]')).toBe('animation: field-refused var(--t-flash) var(--ease-out);')
    const ring = keyframes(feedback.gated, 'field-refused')
    expect(ring).toContain('from { box-shadow: 0 0 0 0 var(--negative); }')
    expect(ring).toContain('box-shadow: 0 0 0 3px var(--negative);')
    expect(ring).toContain('to { box-shadow: 0 0 0 0 var(--negative); }')
  })

  it('moves nothing under reduced motion: no entrance and no ring outside the no-preference block', () => {
    for (const name of ['data-refused', 'field-refused', 'refusal-in', 'busy-check-draw', 'busy-spinner-out']) {
      expect(feedback.ungated, name).not.toContain(name)
    }
    for (const name of ['dialog-push-', 'dialog-pop-', 'data-enter']) {
      expect(dialog.ungated, name).not.toContain(name)
    }
  })
})
