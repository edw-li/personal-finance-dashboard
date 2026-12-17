import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (tableScrollCss.test.ts's idiom): a pin survives a re-indent and a
// comment moving, and fails only when a declaration actually changes. jsdom lays nothing out, so the
// rules are what can be held to the spec here (2026-09-25 polish spec §2); the fit itself — no
// scrollbar of its own, theme and Log out in view at 1280×800 … 1536×864 — is measured in Edge.
const flat = (file: string) =>
  readFileSync(path.join(__dirname, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')

const LAYOUT = flat('Layout.css')

/** The text between `opener`'s own `{` and the `}` that closes it — containment, not adjacency. */
function inside(css: string, opener: string): string {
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

describe('the sidebar on a short screen (Layout.css)', () => {
  // The nav + footer needed 886px: at 1280×800, 1366×768 and 1536×864 the sidebar grew its own
  // scrollbar and hid the theme and log-out buttons (SGS-06, MOTION-21).
  it('tightens the nav rhythm under 900px of height', () => {
    const short = inside(LAYOUT, '@media (max-height: 900px) {')
    expect(short).toContain('.nav-link { padding-top: 0.32rem; padding-bottom: 0.32rem; }')
    expect(short).toContain('.nav-heading { margin-top: 0.2rem; }')
    expect(short).toContain('.sidebar nav { gap: 0.3rem; }')
    expect(short).toContain('.sidebar-title { padding-bottom: 0.6rem; }')
    expect(short).toContain('.sidebar-search { margin-bottom: 0.4rem; }')
  })

  // "Nothing in the nav moves at ≥ 901 px of height": the tall rhythm stays the base rule.
  it('keeps the tall rhythm and the scrolling fallback outside that query', () => {
    expect(LAYOUT).toMatch(/\.nav-link \{[^}]*padding: 0\.5rem 0\.75rem;/)
    expect(LAYOUT).toMatch(/\.nav-heading \{[^}]*margin: 0\.35rem 0 0\.1rem;/)
    expect(LAYOUT).toMatch(/\.sidebar nav \{[^}]*gap: 0\.45rem;/)
    expect(LAYOUT).toMatch(/\.sidebar-title \{[^}]*padding: 0\.25rem 0\.25rem 1rem;/)
    expect(LAYOUT).toMatch(/\.sidebar-search \{[^}]*margin: 0 0\.25rem 0\.6rem;/)
    expect(LAYOUT).toMatch(/\.sidebar \{[^}]*overflow-y: auto;/)
  })
})

const SHELL = flat('shell/shell.css')

describe('the compact account footer (shell.css)', () => {
  it('keeps the trigger on one line and lets the full address wrap in the menu', () => {
    const email = inside(SHELL, '.sidebar-footer-email {')
    expect(email).toContain('min-width: 0;')
    expect(email).toContain('white-space: nowrap;')
    expect(email).toContain('overflow: hidden;')
    expect(email).toContain('text-overflow: ellipsis;')
    expect(inside(LAYOUT, '.account-identity {')).toContain('overflow-wrap: anywhere;')
  })

  it('keeps the assistant above the footer and reserves space for the account chevron', () => {
    expect(inside(LAYOUT, '.sidebar-assistant {')).toContain('margin: auto .25rem 0;')
    expect(LAYOUT).toContain('.account-trigger svg { flex: none; }')
    expect(LAYOUT).not.toContain('.density-switch')
  })

  it('tints the address in the warn colour off production', () => {
    expect(SHELL).toContain('.sidebar-footer-email.is-nonprod { color: var(--warn); }')
  })

  it('keeps the house hover and focus ring, with a persistent danger tint for Log out', () => {
    expect(LAYOUT).toContain('.account-options :is(button, a):hover { background: var(--fill); }')
    expect(LAYOUT).toContain('.account-options .account-signout { color: var(--negative); }')
    expect(SHELL).toContain('.sidebar-footer :is(button, a):focus-visible,')
    expect(SHELL).toContain('.sidebar-search:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }')
  })

  it('retires the stacked rows, the environment pill and the hash', () => {
    for (const gone of ['.sidebar-footer-row', '.sidebar-footer-pill', '.sidebar-footer-hash']) {
      expect(SHELL).not.toContain(gone)
    }
  })
})

describe('the task marks (Layout.css, 2026-12-15 design idea 7)', () => {
  it('paints the active marker above positioned links without blocking clicks', () => {
    const indicator = inside(LAYOUT, '.nav-indicator {')
    expect(indicator).toContain('z-index: 1;')
    expect(indicator).toContain('pointer-events: none;')
  })

  // Out of the flow, inside the link's own right padding: a mark arriving after first paint must
  // never make its row taller, move its label, or shift the rows the nav indicator measured.
  it('pins the count out of the flow, so the row and its label never move', () => {
    expect(inside(LAYOUT, '.nav-link:has(.nav-task) {')).toContain('position: relative;')
    const mark = inside(LAYOUT, '.nav-task {')
    expect(mark).toContain('position: absolute;')
    expect(mark).toContain('top: 50%;')
    expect(mark).toContain('right: 0.4rem;')
    expect(mark).toContain('transform: translateY(-50%);')
    expect(mark).toContain('pointer-events: none;')
    const phone = inside(LAYOUT, '@media (max-width: 760px) {')
    expect(phone).toContain('.layout:has(.refined-page) .sidebar .nav-task { top: 0.25rem; right: 0.25rem; transform: none; }')
  })

  it('paints things to do in the accent and things that differ in the warn colour, from tokens', () => {
    expect(inside(LAYOUT, '.nav-task-todo {')).toContain('color: var(--accent); background: color-mix(in srgb, var(--accent) 18%, transparent);')
    expect(inside(LAYOUT, '.nav-task-differs {')).toContain('color: var(--warn); background: color-mix(in srgb, var(--warn) 18%, transparent);')
  })

  it('fades in on tokens, and only for a reader who has not asked for less motion', () => {
    const motion = inside(LAYOUT, '@media (prefers-reduced-motion: no-preference) {')
    expect(motion).toContain('.nav-task { animation: nav-task-in var(--t-page) var(--ease-out); }')
    expect(inside(LAYOUT, '.nav-task {')).not.toContain('animation')
  })
})
