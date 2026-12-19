import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/** Comments first, over the WHOLE file (tokens.test.ts's rule): a `}` parked inside a
 *  multi-line comment would otherwise truncate a block. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Every declaration of `selector`, concatenated — a rule split across two blocks (or
 *  repeated under a media query) still answers as one. The `}`, `{` or `,` before a selector is
 *  looked behind at, not consumed: consumed, the `}` closing one block could not also open the
 *  next, so a block straight after another of the same selector went unread (found 2026-12-08,
 *  when the shared card form's label rule stood as two adjacent blocks). */
function declarationsFor(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const blocks = [...stripComments(css).matchAll(new RegExp(`(?<=^|[,{}])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g'))]
  if (blocks.length === 0) throw new Error(`no ${selector} block`)
  return blocks.map((m) => m[1]).join(' ')
}

const settings = readFileSync(path.resolve(__dirname, 'settings.css'), 'utf8')
// The page's own sheet, read only to keep the rename box's alignment in step with the page rule it
// mirrors (2026-12-09 dialog surfaces spec #9).
const settingsPage = readFileSync(path.resolve(__dirname, '../../pages/SettingsPage.css'), 'utf8')
// Lane R0's stylesheet owns the reorderable tables' border model and the sticky Actions cell's
// row states; the two Settings tables lean on both, so they are pinned here as a dependency guard.
const reorderCss = readFileSync(path.resolve(__dirname, '../reorder/reorder.css'), 'utf8')
// The dialog frame (dialog.css) and the form grammar (panels.css) are other lanes' sheets, read only to
// pin the figures the rename box's width cap is worked out from (2026-12-09 dialog surfaces spec #9).
const dialogCss = readFileSync(path.resolve(__dirname, '../dialog/dialog.css'), 'utf8')
const panelsCss = readFileSync(path.resolve(__dirname, '../panels.css'), 'utf8')

describe('settings.css', () => {
  it('shares one fact-label column and gives portfolio owners content width', () => {
    expect(declarationsFor(settings, '.system-facts')).toContain('grid-template-columns: 9rem 1fr;')
    const owner = declarationsFor(settings, '.portfolio-accounts-table select.field-input')
    expect(owner).toContain('width: auto;')
    expect(owner).toContain('max-width: 14rem;')
    expect(declarationsFor(settings, '.settings-field > .segmented')).toContain('align-self: flex-start;')
  })
  // The rail rides PageFrame's sticky scope row, which paints over the top of the scrollport.
  // The bands carry scroll-margin-top so a chip lands its section below the row — and every
  // anchored CARD needs the same, or /settings#backups, #restore (the ?restore= hand-off) and
  // #limits all land UNDER the rail instead of below it. jsdom computes no layout, so this is
  // the only place the rule can be pinned.
  it('insets every anchored settings card by the sticky row, exactly like the bands', () => {
    const inset = 'scroll-margin-top: calc(var(--sticky-inset, 0px) + 0.75rem);'
    expect(declarationsFor(settings, '.settings-page .card')).toContain(inset)
    expect(declarationsFor(settings, '.card-grid > .settings-section')).toContain(inset)
  })

  // The once-shown feed URL is a credential the reader has to get out of the page in one
  // piece; the form sheet's 320px field cap would clip it to a third of its length.
  it('exempts the once-shown feed URL from the field cap', () => {
    expect(declarationsFor(settings, '.feed-fresh label')).toContain('max-width: none;')
  })

  // Drag to reorder (2026-09-23 reorder spec §4). jsdom computes no cascade, so the rules that
  // must OUTRANK panels.css are pinned here, selector and all.
  it('the reorderable tables get the separate border model from reorder.css — `table.` outranks .data-table', () => {
    expectBorderModel(reorderCss)
  })

  // Quiet rows (2026-12-16 secondary tabs UX spec §3.1): a flex td stepped the hairlines of its row. The
  // actions cell is a real table cell; RowActions' own sheet lays its buttons out.
  it('leaves the Accounts’ and the Spending categories’ actions cells table cells', () => {
    expect(() => declarationsFor(settings, '.accounts-table .row-actions')).toThrow()
    expect(() => declarationsFor(settings, '.category-table .row-actions')).toThrow()
    expect(declarationsFor(settings, '.category-table .row-actions .button')).toContain('padding: 0.3rem 0.6rem;')
  })

  it('draws an Accounts group heading as a heading, not as a sticky row-actions cell', () => {
    // Keyed on the row's class; `tbody >` lifts it to (0,3,3), past panels.css's sticky
    // `th:last-child` (0,3,2) whichever sheet loads last.
    const heading = declarationsFor(
      settings,
      '.data-table.accounts-table tbody > tr.accounts-group-row > th',
    )
    expect(heading).toContain('position: static;')
    expect(heading).toContain('box-shadow: none;')
    expect(heading).toContain('padding-top: 0.9rem;')
  })

  it('moves the component indent off the grip cell and onto the Account cell', () => {
    // The grip cell gets the plain cell padding back, with reorder.css's narrow right edge kept.
    const grip = declarationsFor(
      settings,
      '.data-table.accounts-table tr.component-row > td.reorder-grip-cell',
    )
    expect(grip).toContain('padding: var(--density-cell-pad);')
    expect(grip).toContain('padding-right: 0;')
    const name = declarationsFor(
      settings,
      '.data-table.accounts-table tr.component-row > td.accounts-name-cell',
    )
    expect(name).toContain('padding-left: 1.6rem;')
    expect(name).toContain('color: var(--muted);')
  })

  it("reorder.css lifts the sticky Actions cell with its row, keeping the cell's own hairline — and draws the drop line over it, never inside it", () => {
    expectActionsCell(reorderCss)
  })

  it('the reorder.css pins survive a reformat of that sheet — another lane owns it', () => {
    // Other quotes, one-line multi-value box-shadows, tight combinators, no space after colons:
    // the same rules, so the same pins must hold.
    const reformatted = reorderCss
      .replace(/'/g, '"')
      .replace(/,\s*\n\s*/g, ', ')
      .replace(/\s*>\s*/g, '>')
      .replace(/:\s+/g, ':')
    expectBorderModel(reformatted)
    expectActionsCell(reformatted)
  })

  // The manage cards' rules lines (2026-12-08 manage tabs spec §1.5) ride .drill-hint, whose margin
  // the grammar's .form-rules zeroes; on this page each stands 0.6rem off the list it governs.
  it('spaces a rules line off the list under it', () => {
    expect(declarationsFor(settings, '.settings-page .form-rules')).toContain('margin-bottom: 0.6rem;')
  })

  // Household (2026-12-08 manage tabs spec §3.4): the marriage date is a compact row under the
  // members — its box, Save beside it, its two help lines under the row — and no longer grows to fill
  // the card's foot. Flex order draws Save beside the box; the DOM keeps the box, the lines, then Save.
  it('draws the marriage date as a compact row, never stretched to the card’s foot', () => {
    const row = declarationsFor(settings, '.household-date')
    expect(row).toContain('display: flex;')
    expect(row).toContain('flex-wrap: wrap;')
    expect(row).toContain('align-items: flex-end;')
    expect(row).not.toContain('flex: 1;')
    expect(row).not.toContain('flex-direction: column;')
    expect(declarationsFor(settings, '.household-date > .form-field')).toContain('flex: 0 1 10rem;')
    expect(declarationsFor(settings, '.household-date > .settings-card-actions')).toContain('display: contents;')
    expect(declarationsFor(settings, '.household-date > .settings-card-actions > .button')).toContain('order: 1;')
    const status = declarationsFor(settings, '.household-date > .settings-card-actions > .save-status')
    expect(status).toContain('order: 2;')
    expect(status).toContain('flex-basis: 100%;')
    const lines = declarationsFor(settings, '.household-date > .settings-note')
    expect(lines).toContain('order: 3;')
    expect(lines).toContain('flex-basis: 100%;')
    expect(declarationsFor(settings, '.household-date .field-input')).toContain('font-family: inherit;')
  })

  // The member field takes the grammar's 11rem tracks in its small dialog (2026-12-09 dialog surfaces
  // spec #8) — two across it, the box the first — and never a track wider than the form itself.
  it('lets the slot row bring its own space under the members, no page rule on the inset, the member field the grammar’s column, never wider than its form', () => {
    expect(declarationsFor(settings, '.household-people')).toContain('margin: 0;')
    // No page rule spaces or frames the inset: it lives in the dialog layer, out of the page's reach.
    expect(() => declarationsFor(settings, '.settings-page .form-inset')).toThrow()
    expect(declarationsFor(settings, '.household-add .form-fields')).toContain(
      'grid-template-columns: repeat(auto-fill, minmax(min(11rem, 100%), 1fr));',
    )
  })

  // Rename opens in a dialog (2026-12-09 dialog surfaces spec #9): its form is portaled out of the
  // page, beyond the reach of SettingsPage.css's `.settings-page .field-input`, which drew the name
  // from the left. A rule keyed on the form itself keeps it there (it outranks the shared class's
  // `text-align: right`), and the page rule stays as it was for every box still in the page.
  it('keeps the rename box’s name left-aligned in its dialog through a rule of its own, the page rule unchanged', () => {
    expect(declarationsFor(settings, '.household-rename .field-input')).toContain('text-align: left;')
    expect(declarationsFor(settingsPage, '.settings-page .field-input')).toContain('text-align: left;')
  })

  // The two small Household dialogs read alike: the rename box is capped at the member box's width,
  // the first of the grammar's two tracks across the 30rem dialog. The cap is worked out from the
  // figures pinned here, so a change to any of them fails this test rather than the eye.
  it('caps the rename box at the member box’s track: (30rem - 2px of border - 2 × 1.25rem - 0.9rem) / 2', () => {
    // The small dialog's width (border-box: index.css), its 1px frame and its body's side padding…
    expect(declarationsFor(dialogCss, '.dialog-s')).toContain('--dialog-w: 30rem;')
    const frame = declarationsFor(dialogCss, '.dialog')
    expect(frame).toContain('--dialog-pad-x: 1.25rem;')
    expect(frame).toContain('border: 1px solid var(--border);')
    expect(declarationsFor(dialogCss, '.dialog-body')).toContain('padding: 1rem var(--dialog-pad-x) 1.1rem;')
    // …an inset that drops its own frame there, and the grammar's tracks and their 0.9rem gap.
    const inset = declarationsFor(dialogCss, '.dialog-body .form-inset')
    expect(inset).toContain('padding: 0;')
    expect(inset).toContain('border: 0;')
    expect(declarationsFor(panelsCss, '.form-fields')).toContain('gap: 0.6rem 0.9rem;')
    expect(declarationsFor(settings, '.household-add .form-fields')).toContain(
      'grid-template-columns: repeat(auto-fill, minmax(min(11rem, 100%), 1fr));',
    )
    // (30 - 2 × 1.25 - 0.9) / 2 = 13.3rem, less half the 2px of border.
    expect(declarationsFor(settings, '.household-rename .field-input')).toContain('max-width: calc(13.3rem - 1px);')
  })

  // Spending categories (2026-12-08 manage tabs spec §3.4): the form is a grammar inset now, so the
  // page's two-column form grid is gone, and its selector with it from the upper-case label stack.
  it('drops the Spending categories form grid — the inset wears the grammar', () => {
    expect(() => declarationsFor(settings, '.category-form')).toThrow()
    expect(stripComments(settings)).not.toMatch(/\.category-form\b/)
  })

  // Accounts (2026-12-08 manage tabs spec §3.4): the roster's form is a grammar inset too — its
  // three-column grid, its 900px two-column step and its selector in the upper-case label stack go;
  // the checkbox keeps reading left to right; the shared management form (Assistant, Calendar feed,
  // Limits, Plan assumptions, Price refresh) keeps its label stack.
  it('drops the Accounts form grid and its narrow step, keeps the checkbox a row, and leaves the shared card form alone', () => {
    expect(() => declarationsFor(settings, '.accounts-form')).toThrow()
    expect(stripComments(settings)).not.toMatch(/\.accounts-form\b/)
    const check = declarationsFor(settings, '.form-field.accounts-check')
    expect(check).toContain('flex-direction: row;')
    expect(check).toContain('align-items: center;')
    expect(check).toContain('gap: 0.4rem;')
    const shared = declarationsFor(settings, '.settings-card-form label')
    expect(shared).toContain('max-width: 320px;')
    expect(shared).toContain('text-transform: uppercase;')
  })
})

// Account connections (2026-12-17 spec §11). jsdom draws nothing, so the rules the card leans on are
// pinned here: statuses in words AND the stale amber, failures in the negative ink, the switch read
// left to right, a shut choice still legible, and the two tables' heading rows back in the flow.
describe('settings.css — Account connections', () => {
  it('wears tokens for every status: amber for what needs the reader, negative for what failed', () => {
    expect(declarationsFor(settings, '.connections-status.needs-attention')).toContain('color: var(--warn);')
    expect(declarationsFor(settings, '.connections-consent')).toContain('color: var(--warn);')
    expect(declarationsFor(settings, '.connections-run-failure')).toContain('color: var(--negative);')
  })

  it('gives its two tables most of the window, not the roster’s ten-row box, and still scrolls them', () => {
    for (const selector of ['.settings-scroll.connections-logins', '.connections-coverage > .settings-scroll']) {
      expect(declarationsFor(settings, selector)).toContain('max-height: min(78vh, 52rem);')
    }
    // The shared box keeps the scroll and its own cap for every other card.
    const shared = declarationsFor(settings, '.settings-scroll')
    expect(shared).toContain('max-height: 420px;')
    expect(shared).toContain('overflow-y: auto;')
  })

  it('puts the login and group heading rows back in the flow', () => {
    for (const selector of [
      '.connections-table .connections-login-row > th',
      '.data-table.connections-coverage-table tbody > tr.accounts-group-row > th',
    ]) {
      const rule = declarationsFor(settings, selector)
      expect(rule).toContain('position: static;')
      expect(rule).toContain('box-shadow: none;')
    }
  })

  it('reads the switch left to right and keeps a shut choice legible and focusable in sight', () => {
    const toggle = declarationsFor(settings, '.connections-switch')
    expect(toggle).toContain('flex-direction: row;')
    expect(toggle).toContain('align-items: center;')
    expect(declarationsFor(settings, ".connections-choice[aria-disabled='true']")).toContain('opacity: 0.7;')
    expect(declarationsFor(settings, '.connections-choice:has(input:focus-visible)')).toContain('outline: 2px solid var(--accent);')
    expect(declarationsFor(settings, '.connections-runs > summary:focus-visible')).toContain('outline: 2px solid var(--accent);')
  })

  it('gives the recording schedules equal space with a gap in either layout', () => {
    const schedules = declarationsFor(settings, '.connections-schedules')
    expect(schedules).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    expect(schedules).toContain('gap: 14px;')
  })

  it('leaves the account cell a table cell, stacking its lines in an inner element', () => {
    // A flex td steps its row's hairlines (the house rule): the column is the inner element's.
    expect(() => declarationsFor(settings, '.connections-account')).toThrow()
    const stack = declarationsFor(settings, '.connections-account-stack')
    expect(stack).toContain('display: flex;')
    expect(stack).toContain('flex-direction: column;')
  })

  it('wraps Fills onto lines rather than overflowing the row', () => {
    expect(declarationsFor(settings, '.connections-fills')).toContain('flex-wrap: wrap;')
    expect(declarationsFor(settings, '.connections-table select.field-input')).toContain('max-width: 16rem;')
  })

  it('stacks the split rows on a narrow sheet', () => {
    expect(declarationsFor(settings, '.connections-split-row')).toContain(
      'grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) auto;',
    )
    expect(stripComments(settings)).toMatch(
      /@container \(width < 520px\) \{\s*\.connections-split-row \{ grid-template-columns: minmax\(0, 1fr\); \}/,
    )
  })

  // Portfolio positions spec §9: the link dialog is portaled out of the page, so its rules are here.
  it('gives the link dialog’s changes and funds a capped scroll box of their own', () => {
    for (const selector of ['.settings-scroll.connections-link-changes', '.settings-scroll.connections-link-funds']) {
      expect(declarationsFor(settings, selector)).toContain('max-height: min(40vh, 22rem);')
    }
    expect(declarationsFor(settings, '.connections-link .field-input')).toContain('text-align: left;')
  })

  it('lays the link dialog’s five tiles in a row, two to a row on a narrow sheet', () => {
    // The dialog is portaled out of the page, so the form is the container the narrow rule is asked of.
    expect(declarationsFor(settings, '.connections-link')).toContain('container-type: inline-size;')
    expect(declarationsFor(settings, '.connections-link-tiles')).toContain('grid-template-columns: repeat(5, minmax(0, 1fr));')
    expect(stripComments(settings)).toMatch(
      /@container \(width < 560px\) \{\s*\.connections-link-tiles \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/,
    )
  })

  it('keeps a figure on one line and lets a narrow sheet scroll the tables sideways', () => {
    expect(declarationsFor(settings, '.connections-link-table .num')).toContain('white-space: nowrap;')
    expect(declarationsFor(settings, '.connections-link-changes .connections-link-table')).toContain('min-width: 36rem;')
    expect(declarationsFor(settings, '.connections-link-funds .connections-link-table')).toContain('min-width: 40rem;')
  })

  it('marks a link not ready in the stale amber and dims a preview on its way', () => {
    expect(declarationsFor(settings, '.connections-link-unready')).toContain('border: 1px solid var(--warn);')
    expect(declarationsFor(settings, ".connections-link-preview[aria-busy='true']")).toContain('opacity: 0.6;')
  })

  it('draws the section with colour tokens only', () => {
    const start = settings.indexOf('/* --- Account connections')
    expect(start).toBeGreaterThan(0)
    const section = stripComments(settings.slice(start))
    expect(section).toContain('.connections-sentence')
    expect(section).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i)
  })
})

// The Connections page's own sheet (pages/ConnectionsPage.css): its logins table took a fifth column,
// Portfolio (portfolio positions spec §9.1). jsdom lays nothing out, so the widths and the small-screen
// grid the cell joins are pinned as text.
const connectionsPage = readFileSync(path.resolve(__dirname, '../../pages/ConnectionsPage.css'), 'utf8')

describe('ConnectionsPage.css — the Portfolio column', () => {
  it('shares the old Fills width between Fills and Portfolio', () => {
    expect(declarationsFor(connectionsPage, '.connections-table thead th:first-child')).toContain('width: 21%;')
    expect(declarationsFor(connectionsPage, '.connections-table thead th:nth-child(2)')).toContain('width: 30%;')
    expect(declarationsFor(connectionsPage, '.connections-table thead th:nth-child(3)')).toContain('width: 22%;')
    expect(declarationsFor(connectionsPage, '.connections-table thead th:nth-child(4)')).toContain('width: 12%;')
  })

  it('puts the cell under Fills in the account’s small-screen grid, with its own label column', () => {
    const cell = declarationsFor(connectionsPage, '.connections-page .connections-account-row td.connections-portfolio')
    expect(cell).toContain('grid-area: 4 / 1 / 5 / -1;')
    expect(cell).toContain('grid-template-columns: 36px minmax(0, 1fr);')
    expect(declarationsFor(connectionsPage, '.connections-page .connections-table tbody > tr.connections-account-row')).toContain(
      'grid-template-rows: auto 1fr auto auto;',
    )
  })

  it('says a paused link in the stale amber, and a dash for an account that cannot keep Portfolio quietly', () => {
    expect(declarationsFor(connectionsPage, '.connections-page .connections-account-row .settings-note.is-paused')).toContain(
      'color: var(--warn);',
    )
    expect(declarationsFor(connectionsPage, '.connections-portfolio-none')).toContain('color: var(--muted);')
  })
})

/** CSS in a formatting-proof form: comments gone, one quote style, whitespace collapsed, and no
 *  space around the punctuation a reformat moves — `,` `>` `{` `}` `;`, and after a `:`. A selector
 *  and a declaration go through the same function, so they compare like for like. */
function normalize(css: string): string {
  return stripComments(css)
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/\s*([,>{};])\s*/g, '$1')
    .replace(/:\s+/g, ':')
    .trim()
}

/** `declarationsFor` over normalized CSS: for pins on a sheet another lane owns and may reformat. */
function pinned(css: string, selector: string): string {
  return declarationsFor(normalize(css), normalize(selector))
}

// The two dependency pins on reorder.css (lane R0's sheet): the separate border model, and the
// lifted state of the sticky Actions cell keeping the cell's own -1px hairline. The reduced-motion
// drop line is one fixed overlay over every cell since lane R7, so no row state restyles the cell
// for it — and none may, or the cell would lose its hairline under the line.
function expectBorderModel(css: string) {
  const table = pinned(css, 'table.reorder-table')
  expect(table).toContain(normalize('border-collapse: separate;'))
  expect(table).toContain(normalize('border-spacing: 0;'))
}

function expectActionsCell(css: string) {
  const lifted = pinned(css, ".reorder-table tr[data-reorder='lifted'] > td.row-actions")
  expect(lifted).toContain(normalize('background: var(--surface-2);'))
  expect(lifted).toContain(normalize('-1px 0 0 var(--border),'))
  expect(pinned(css, '.reorder-drop-line')).toContain(normalize('position: fixed;'))
  expect(normalize(css)).not.toContain('data-reorder-drop')
}
