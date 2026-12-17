import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
import { NAV_ITEMS } from '../components/navItems'
import { SETTINGS_SECTIONS } from '../components/paletteRegistry'
import { allIds, chapterOf } from './anchors'
import { GUIDE } from './content'
import type { GuideCard, GuideTask } from './types'

// The guide rots the moment a route, view, anchor or button label changes and nobody edits
// src/guide/content. These fences make that a failing test instead of a stranded reader
// (2026-09-14 guide spec §8). They read page sources as text — the paletteRegistry.test.ts
// technique — because view ids and card anchors are literals, not exports.

const SRC = path.resolve(__dirname, '..')
const ROUTES = new Set(NAV_ITEMS.map((item) => item.to))
const NAV_LABELS = new Set(NAV_ITEMS.map((item) => item.label))
const QUERY_ALLOW = new Set(['section', 'month', 'owner', 'range', 'step', 'view', 'add', 'date', 'tab', 'ticker', 'drill', 'trend', 'card', 'year', 'comp', 'lot', 'grant', 'profile', 'whatif'])

/** route → page component file, read off routeChunks.ts so the two cannot drift. */
function pageFiles(): Map<string, string> {
  const text = readFileSync(path.join(SRC, 'components/routeChunks.ts'), 'utf8')
  const map = new Map<string, string>()
  for (const match of text.matchAll(/'([^']+)': \(\) => import\('\.\.\/pages\/(\w+)'\)/g)) {
    map.set(match[1], path.join(SRC, 'pages', `${match[2]}.tsx`))
  }
  return map
}
const PAGE_FILES = pageFiles()

/** A page's tab strip as { id, label }[]: the constant its useLocalSections() call names
 *  (PAGE_SECTIONS on eight pages, SECTIONS on Spending and Projection), read as a literal in
 *  either quoting style. [] when the page has no strip (Overview, Monthly update, Calendar). */
function pageSections(route: string): { id: string; label: string }[] {
  const file = PAGE_FILES.get(route)
  if (!file || !existsSync(file)) return []
  const text = readFileSync(file, 'utf8')
  const name = text.match(/useLocalSections(?:<[^>]+>)?\(\s*([A-Za-z_]+)\s*,/)?.[1]
  if (!name) return []
  const literal = text.match(new RegExp(`const ${name}(?::[^=]+)? = (\\[[\\s\\S]*?\\]) as const`))?.[1]
  if (!literal) return []
  return Array.from(literal.matchAll(/["']?id["']?:\s*["']([a-z-]+)["'],\s*["']?label["']?:\s*["']([^"']+)["']/g)).map((m) => ({ id: m[1], label: m[2] }))
}

const AREA_DIRS: Record<string, string> = {
  '/': 'overview', '/update': 'monthly', '/net-worth': 'networth', '/portfolio': 'portfolio', '/spending': 'spending',
  '/credit-cards': 'creditcards', '/paycheck': 'paycheck', '/comp': 'comp', '/espp': 'espp', '/taxes': 'taxes',
  '/projection': 'projection', '/calendar': 'calendar', '/settings': 'settings',
}

/** Non-test .tsx AND .ts sources: preset chip labels (taxScenario.ts, paycheckScenario.ts),
 *  assistant starters (samples.ts) and palette labels (paletteRegistry.ts) are UI text too. */
function tsxUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...tsxUnder(full))
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

/** Sources that may carry `id="<anchor>"` for a page: the page file plus its component area. */
function anchorSources(route: string): string {
  const files = [PAGE_FILES.get(route), ...tsxUnder(path.join(SRC, 'components', AREA_DIRS[route] ?? '__none__'))].filter((f): f is string => !!f && existsSync(f))
  return files.map((f) => readFileSync(f, 'utf8')).join('\n')
}

/** Every non-test .tsx under src/ except the guide itself — the label fence's haystack. */
const UI_TEXT = tsxUnder(SRC)
  .filter((f) => !f.includes(`${path.sep}guide${path.sep}`))
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n')
const VIEW_LABELS = new Set(Array.from(PAGE_FILES.keys()).flatMap((route) => pageSections(route).map((s) => s.label)))

const allCards: { card: GuideCard; chapter: string }[] = GUIDE.flatMap((chapter) => chapter.cards.map((card) => ({ card, chapter: chapter.id })))
const allTasks: { task: GuideTask; card: GuideCard }[] = allCards.flatMap(({ card }) => [...card.tasks, ...(card.more ?? [])].map((task) => ({ task, card })))
/** A task's steps and watch lines as one string, for the copy pins; an unknown id fails the asking test, not a silent empty pass. */
const taskText = (id: string) => {
  const task = allTasks.find(({ task }) => task.id === id)?.task
  expect(task, id).toBeDefined()
  return [...(task?.steps ?? []), ...(task?.watch ?? [])].join(' ')
}
const allLinks: { to: string; owner: string }[] = [
  ...allCards.filter(({ card }) => card.to).map(({ card }) => ({ to: card.to!, owner: card.id })),
  ...allTasks.filter(({ task }) => task.to).map(({ task }) => ({ to: task.to!, owner: task.id })),
  ...allCards.flatMap(({ card }) => {
    const view = render(createElement(MemoryRouter, null, card.body))
    const links = Array.from(view.container.querySelectorAll('a[href]')).map((link) => ({ to: link.getAttribute('href')!, owner: card.id }))
    view.unmount()
    return links
  }),
]
const guideIds = new Set(allIds())

function parse(to: string): { pathname: string; params: URLSearchParams; hash: string } {
  const url = new URL(to, 'http://x')
  return { pathname: url.pathname, params: url.searchParams, hash: url.hash.slice(1) }
}

describe('guide content — link fence (spec §8.1)', () => {
  it('every link is a sidebar route or the guide itself', () => {
    const bad = allLinks.filter(({ to }) => !ROUTES.has(parse(to).pathname))
    expect(bad).toEqual([])
  })

  it('every ?section= names a view the target page really has', () => {
    const bad = allLinks.filter(({ to }) => {
      const { pathname, params } = parse(to)
      const section = params.get('section')
      if (!section) return false
      const ids = pathname === '/guide' ? GUIDE.map((c) => c.id) : pageSections(pathname).map((s) => s.id)
      return !ids.includes(section)
    })
    expect(bad).toEqual([])
  })

  it('every #hash exists: a guide id, a Settings card id, or an id="…" in the target page or its components', () => {
    const settingsIds = new Set([...SETTINGS_SECTIONS.map((s) => s.id), 'sec-household', 'sec-planning', 'sec-account', 'sec-integrations', 'sec-data'])
    const bad = allLinks.filter(({ to }) => {
      const { pathname, hash } = parse(to)
      if (!hash) return false
      if (pathname === '/guide') return !guideIds.has(hash)
      if (pathname === '/settings') return !settingsIds.has(hash)
      return !anchorSources(pathname).includes(`id="${hash}"`)
    })
    expect(bad).toEqual([])
  })

  it('uses only the arrival parameters the app consumes', () => {
    const bad = allLinks.filter(({ to }) => Array.from(parse(to).params.keys()).some((key) => !QUERY_ALLOW.has(key)))
    expect(bad).toEqual([])
  })

  it('a pointer task has exactly one step and a real destination outside the guide', () => {
    // Content lanes run in parallel and merge one at a time, so a pointer that named another
    // chapter's anchor would fail this fence on whichever lane merged first (spec §5.1).
    const pointers = allTasks.filter(({ task }) => task.id.endsWith('-pointer'))
    const bad = pointers.filter(({ task }) => task.steps.length !== 1 || !task.to || task.to.startsWith('/guide'))
    expect(bad.map(({ task }) => task.id)).toEqual([])
  })
})

describe('guide content — label fence (spec §8.2)', () => {
  // Placeholders (<Month>, <person>) and figures ($X, 15 %) are prose in either position.
  const placeholder = (text: string) => /[<>]/.test(text) || /^[\d$]/.test(text)
  // Generic locations ("Any chart", "Every headline tile") only ever describe WHERE a reader
  // is; a **Label** in a step names a control, and a control has a literal in the source.
  const exemptSegment = (text: string) => placeholder(text) || /^(Any|Every|The) /.test(text)

  // Steps AND watch lines, card-level and task-level: GuideCard and TaskDetail render all
  // three through renderSteps, so **Label** is a claim about the UI wherever it appears.
  const boldText: { owner: string; text: string }[] = [
    ...allTasks.flatMap(({ task }) => [...task.steps, ...(task.watch ?? [])].map((text) => ({ owner: task.id, text }))),
    ...allCards.flatMap(({ card }) => (card.watch ?? []).map((text) => ({ owner: card.id, text }))),
  ]

  it('every **Label** in a step or a watch line is text that exists somewhere in the UI', () => {
    const missing: string[] = []
    for (const { owner, text } of boldText) {
      for (const match of text.matchAll(/\*\*(.+?)\*\*/g)) {
        const label = match[1]
        if (!placeholder(label) && !UI_TEXT.includes(label)) missing.push(`${owner}: ${label}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('every segment of a Where path is a page, a view, or text that exists in the UI', () => {
    const missing: string[] = []
    for (const { task } of allTasks) {
      // ' → ' walks into a place; ' · ' lists alternatives ('Overview · Spending · Net worth').
      for (const segment of task.where.split(/ → | · /).map((s) => s.trim())) {
        if (!segment || exemptSegment(segment)) continue
        if (NAV_LABELS.has(segment) || VIEW_LABELS.has(segment) || UI_TEXT.includes(segment)) continue
        missing.push(`${task.id}: ${segment}`)
      }
    }
    expect(missing).toEqual([])
  })
})

describe('guide content — completeness, shape and uniqueness (spec §8.3)', () => {
  it('every sidebar page has a card somewhere in the guide', () => {
    const covered = new Set(allCards.map(({ card }) => card.to).filter(Boolean))
    const missing = NAV_ITEMS.map((item) => item.to).filter((route) => route !== '/guide' && !covered.has(route))
    expect(missing).toEqual([])
  })

  it('card and task ids are unique, kebab-case, and every id resolves to its chapter', () => {
    const ids = [...allCards.map(({ card }) => card.id), ...allTasks.map(({ task }) => task.id), ...allCards.flatMap(({ card }) => (card.definitions ?? []).map((definition) => definition.id))]
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i)
    expect(dupes).toEqual([])
    expect(ids.filter((id) => !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id))).toEqual([])
    expect(ids.filter((id) => chapterOf(id) === undefined)).toEqual([])
  })

  it('every task has a title, a where and at least one step of at most 160 characters', () => {
    const bad = allTasks.filter(({ task }) => !task.title || !task.where || task.steps.length === 0 || task.steps.some((s) => s.length > 160))
    expect(bad.map(({ task }) => task.id)).toEqual([])
  })

  it('page cards show 3–8 tasks, carry at most 5 card-level traps, and name the page’s views exactly', () => {
    const bad: string[] = []
    for (const { card } of allCards) {
      if (!card.to || card.to.startsWith('/guide') || !ROUTES.has(card.to)) continue
      if (card.tasks.length < 3 || card.tasks.length > 8) bad.push(`${card.id}: ${card.tasks.length} visible tasks`)
      if ((card.watch?.length ?? 0) > 5) bad.push(`${card.id}: ${card.watch!.length} watch lines`)
      const expected = pageSections(card.to).map((s) => s.label)
      if (expected.length > 0 && JSON.stringify(card.views ?? []) !== JSON.stringify(expected)) bad.push(`${card.id}: views ${JSON.stringify(card.views)} ≠ ${JSON.stringify(expected)}`)
      if (expected.length === 0 && card.views) bad.push(`${card.id}: views given for a page without a tab strip`)
    }
    expect(bad).toEqual([])
  })

  it('the Pages chapter is in sidebar order', () => {
    const pages = GUIDE.find((c) => c.id === 'pages')!.cards.map((card) => card.to).filter((to): to is string => !!to)
    const order = NAV_ITEMS.map((item) => item.to)
    const sorted = [...pages].sort((a, b) => order.indexOf(a) - order.indexOf(b))
    expect(pages).toEqual(sorted)
  })
})

// The time model in the reader's words (2026-09-23 spec §T11): the glossary names the balance
// date and the words the pages now use, and the monthly rhythm is the two-part update.
describe('guide content — the time model (2026-09-23 spec §T11)', () => {
  afterEach(cleanup)
  const bodyText = (id: string): string => {
    const card = allCards.find(({ card }) => card.id === id)?.card
    expect(card, id).toBeDefined()
    return (render(createElement(MemoryRouter, null, card?.body)).container.textContent ?? '') + (card?.definitions ?? []).map((definition) => `${definition.title} ${definition.text}`).join(' ')
  }

  it('the glossary defines the balance date, provisional balances, a month’s story, due and overdue, and partly entered spending', () => {
    const glossary = bodyText('ref-glossary')
    for (const [term, definition] of [
      ['Balances as of', 'The day your balances describe — the 1st of the month.'],
      ['Provisional balances', 'Recorded before their date; final once saved again on or after it.'],
      ['A month’s story', 'Its spending and take-home, and the net-worth change from its 1st to the next 1st.'],
      ['Due · overdue', 'balances are due on the 1st and overdue from the 7th'],
      ['Partly entered spending', 'it counts once you save the month again after it ends or confirm it is complete'],
    ]) {
      expect(glossary, term).toContain(term)
      expect(glossary, term).toContain(definition)
    }
    expect(glossary).toContain('overdue from the 16th of the next month')
  })

  it('the monthly rhythm is balances on the 1st and last month’s spending once it has posted', () => {
    expect(bodyText('start-next')).toContain('balances on the 1st; last month’s spending once it has posted')
  })
})

// After lanes R and W landed: the setup steps name the new Plan until (year) field and the filing
// status's own door, W8's **Change…** — not a "Filing status" control that no longer exists.
describe('guide content — the setup steps follow the merged pages', () => {
  const stepsOf = (id: string) => allTasks.find(({ task }) => task.id === id)?.task.steps.join(' ') ?? ''

  it('names Plan until (year) among the plan assumptions', () => {
    expect(stepsOf('setup-limits')).toContain('withdrawal rate, Plan until (year), ESPP ticker and discount')
  })

  it('says Up next keeps one monthly-update row (lane T code review, decision (b))', () => {
    expect(stepsOf('overview-up-next')).toContain('at most one payday and one monthly update')
  })

  it('sets a new year’s filing status with Change…', () => {
    expect(stepsOf('setup-taxes')).toContain('set its filing status with **Change…**')
    expect(stepsOf('setup-taxes')).not.toContain('**Filing status**')
  })
})

describe('guide content — the Projection card claims no direction it cannot know', () => {
  it('names both ways the model’s omissions move the money-lasts share (2026-09-24 review minor 3)', () => {
    const card = allCards.find(({ card }) => card.id === 'page-projection')?.card
    const line = card?.watch?.find((text) => text.includes('Social Security'))
    expect(line).toContain('flatters')
    expect(line).toContain('understates')
    expect(line).not.toMatch(/leans hopeful/)
  })
})

// Paycheck → Profiles lists the history first and opens its form from "+ New profile" (2026-12-08
// manage tabs redesign spec §3.1, §5): the steps that typed straight into an always-open form start
// at the slot now, and Apply opens the New profile form filled in. Since the dialog surfaces
// (2026-12-09 spec §4 #10, §6) that form opens in a dialog — from the slot and from Apply alike —
// so no step may still place it under the history.
describe('guide content — Paycheck → Profiles opens its form from + New profile, in a dialog (2026-12-08 spec §3.1; 2026-12-09 spec §6)', () => {
  afterEach(cleanup)

  it('the add, carry-forward and split steps start at the slot', () => {
    expect(taskText('paycheck-profile-add')).toContain('Press **+ New profile**, then fill **Effective date**')
    // The two policies are groups in the form, not things to open.
    expect(taskText('paycheck-profile-add')).toContain('Fill **Employer 401(k) match** and **Employer HSA contribution**')
    expect(taskText('paycheck-profile-add')).not.toContain('Open **Employer 401(k) match**')
    expect(taskText('paycheck-profile-carry-forward')).toContain('Press **+ New profile** — the form opens in a dialog, pre-filled from the newest profile')
    expect(taskText('paycheck-profile-carry-forward')).not.toContain('under the history')
    expect(taskText('paycheck-profile-carry-forward')).not.toContain('The form opens pre-filled')
    expect(taskText('paycheck-withholding-split')).toContain('Press **+ New profile** (or a row’s **Edit**), open the disclosure')
  })

  it('Apply opens the New profile form in a dialog, filled in, with the date focused', () => {
    expect(taskText('paycheck-apply-scenario')).toContain('Profiles opens its **New profile** form in a dialog, filled in, with the date focused')
    expect(taskText('paycheck-apply-scenario')).not.toContain('with the form filled and focused')
  })

  it('the sandboxes card says which form Apply opens, and where', () => {
    const card = allCards.find(({ card }) => card.id === 'ref-sandboxes')?.card
    expect(card).toBeDefined()
    const text = render(createElement(MemoryRouter, null, card?.body)).container.textContent ?? ''
    expect(text).toContain('Paycheck opens its New profile form in a dialog, already filled in, and you press its own Add profile')
  })
})

// After a comp review (2026-12-06 comp review spec §9): the routine that copies a statement in and
// works what it sets off, the review words in the glossary, and no line left describing the old
// one-row-per-year focal history or a grant kind that sets the cliff.
describe('guide content — after a comp review (2026-12-06 spec §9)', () => {
  const card = (id: string) => allCards.find(({ card }) => card.id === id)?.card

  it('the routine copies the statement, reads its checks, works the follow-ups and checks the broker', () => {
    expect(chapterOf('routine-comp-review')).toBe('routines')
    const steps = (card('routine-comp-review')?.tasks ?? []).flatMap((task) => task.steps).join(' ')
    for (const label of [
      '**Record a comp review**', '**Checks**', '**Split factor**', '**Save review**', '**Add paycheck profile**',
      '**Update ESPP eligible pay**', '**Award ID**', '**Vest-date exceptions**',
    ]) {
      expect(steps, label).toContain(label)
    }
    expect(steps).toContain('tax inputs stay manual')
  })

  it('the glossary defines the review words, and a focal year is no longer a key', () => {
    const terms = new Map((card('ref-glossary')?.definitions ?? []).map((term) => [term.title, term.text]))
    for (const term of ['Comp review', 'Conversion price', 'Pre-split shares', 'Vest-date exception', 'Vest value (FMV)']) {
      expect(terms.has(term), term).toBe(true)
    }
    expect(terms.get('Focal year')).toContain('reviews may share one')
    expect(terms.get('Vest value (FMV)')).toContain('prior trading day')
  })

  it('the Comp card names the new grid and the exceptions card, and nothing keys reviews by year', () => {
    const comp = card('page-comp')!
    const text = [...comp.tasks, ...(comp.more ?? [])].map((task) => taskText(task.id)).join(' ') + (comp.watch ?? []).join(' ')
    expect(text).not.toContain('One row per focal year')
    expect(text).not.toMatch(/kind (sets|carries) the cliff/i)
    expect(taskText('comp-grant-add')).toContain('**Vesting**')
    expect(taskText('comp-vesting-read')).toContain('the 3rd Wednesday of March, June and September, and the 2nd Wednesday of December')
    expect(taskText('comp-vest-exception')).toContain('the 3rd Wednesday of March, June or September, or the 2nd Wednesday of December')
    expect(taskText('comp-vesting-read')).toContain('prior trading day')
    expect(taskText('comp-vest-exception')).toContain('**Add exception**')
  })
})

// Comp → Manage, the list first (2026-12-08 manage tabs redesign spec §3.2, §5): the grant and
// exception forms open from their "+ New …" slots under their lists, and a seed chip opens the grant
// form itself — no step may still send the reader to a form that is always open. Since the dialog
// surfaces (2026-12-09 spec §4 #1–#2, §6) each form opens in a dialog, the slot is always there
// (D9), an empty list no longer opens its form by itself (D10), and of the two only the exceptions
// dialog stays open after its save, for the next entry (D15).
describe('guide content — Comp → Manage, the list first, its forms in dialogs (2026-12-08 spec §3.2; 2026-12-09 spec §6)', () => {
  it('opens the grant and exception forms from their slots, in a dialog', () => {
    expect(taskText('comp-grant-add')).toContain('Press **+ New grant** — the form opens in a dialog.')
    expect(taskText('comp-grant-seed')).toContain('the grant form opens in a dialog, filled in, linked to the review, and nothing is saved')
    expect(taskText('comp-vest-exception')).toContain('press **+ New exception** — the form opens in a dialog.')
    expect(taskText('review-broker-check')).toContain('press **+ New exception** under **Vest-date exceptions** — the form opens in a dialog.')
  })

  it('no step has an empty list open its form, or waits for a form to close (D9, D10)', () => {
    for (const id of ['comp-grant-add', 'comp-vest-exception', 'review-broker-check']) {
      expect(taskText(id), id).not.toContain('already open')
      expect(taskText(id), id).not.toContain('when its form is closed')
    }
  })

  it('says the exceptions dialog stays open for the next entry, and how it is put away (D15)', () => {
    expect(taskText('comp-vest-exception')).toContain('The dialog stays open, emptied for the next one; **Close** puts it away.')
  })
})

// The dialog surfaces (2026-12-09 spec §3.6, §4 #16, §8 P5): what opened in the side panel — a chart
// element, a holding — or in the day drawer opens as a centered dialog, and New tax year… opens a
// dialog that keeps Delete in its foot. Each line names the dialog. A holding's dialog closes
// with Escape or its ×: the page's Clear selection sits under the dialog's scrim while it is open.
describe('guide content — the details open in dialogs (2026-12-09 spec §3.6, §6, §10.3)', () => {
  it('a chart point, a bar and a heatmap cell open a dialog that carries the source link', () => {
    expect(taskText('overview-drill')).toContain('Click a point on **Net worth trend** — a dialog opens with that month’s figure.')
    expect(taskText('overview-drill')).toContain('A **Recent spending** bar opens the same dialog with **Open spending**.')
    expect(taskText('spending-heatmap')).toContain('Click a cell — the dialog that opens carries **Open monthly entries** for that month.')
  })

  it('a holding opens a large dialog, closed with Escape or its ×', () => {
    expect(taskText('portfolio-holding-detail')).toContain('A large dialog opens with that holding’s price history, transactions and income.')
    expect(taskText('portfolio-holding-detail')).toContain('Press Escape or the dialog’s × to close it.')
    expect(taskText('portfolio-holding-detail')).not.toContain('**Clear selection**')
    // The heading's ticker and Clear selection show only while the dialog is up, under its scrim.
    expect(taskText('portfolio-holding-detail')).not.toContain('the heading keeps the section name')
  })

  it('a calendar day opens in a dialog that Escape closes', () => {
    expect(taskText('calendar-open-day')).toContain('Click the day number, or the more chip when a day is full — the day opens in a dialog.')
    expect(taskText('calendar-open-day')).toContain('**Add event on** that date sits in the dialog.')
    expect(taskText('calendar-open-day')).toContain('Escape closes the dialog and returns focus to the cell.')
  })

  it('a tax year is deleted from the foot of the New tax year… dialog', () => {
    expect(taskText('taxes-delete-year')).toContain('Open **New tax year…**, press the delete entry at the foot of the dialog, then confirm.')
    expect(taskText('taxes-delete-year')).not.toContain('popover')
  })
})

// Backing out of a dialog (2026-12-09 spec §2.2, §3.3, D2; the dialog polish spec §10, D33, D35, D36).
// Escape closes the top dialog (the day drawer it used to close is one now), and goes back one when two
// are stacked. A click outside closes any dialog, a form too (D33, replacing D6); a form with changes
// asks first (D35). The browser's Back closes the top dialog and stays on the page (D36). Closing a form
// opened from a "+ New …" slot keeps what was typed, the slot then reads "· draft kept", and the form's
// Discard draft throws it away. The surfaces this batch retired may not come back in any line: the side
// panel is gone, and the dock holds the assistant alone, the one drawer left.
describe('guide content — backing out of a dialog (2026-12-09 spec §2.2, §3.3)', () => {
  it('Escape closes a dialog, one level at a time', () => {
    expect(taskText('keys-escape')).toContain('Escape closes the palette, a hint bubble, a popover, a dialog and the assistant.')
    expect(taskText('keys-escape')).toContain('It steps out one level at a time.')
  })

  it('a click outside closes a form too, asking first when it was changed; Back closes the top dialog (D33, D35, D36)', () => {
    expect(taskText('keys-escape')).toContain('A click outside closes a dialog too. A form you changed asks before it throws your changes away.')
    expect(taskText('keys-escape')).toContain('Back closes the dialog on top and stays on the page.')
    // The old fence, retired with D6: a form now closes from outside.
    expect(taskText('keys-escape')).not.toContain('never a form')
  })

  it('closing a + New form keeps its draft, and Discard draft throws it away (§3.3; polish §10)', () => {
    expect(taskText('keys-escape')).toContain('Closing a form opened from a + New button keeps what you typed; the button then says draft kept.')
    expect(taskText('keys-escape')).toContain('Discard draft, in the form, throws a kept draft away.')
  })

  it('no line names a side panel, or a drawer other than the assistant’s (D2)', () => {
    const lines = [
      ...allTasks.flatMap(({ task }) => [...task.steps, ...(task.watch ?? [])].map((text) => ({ owner: task.id, text }))),
      ...allCards.flatMap(({ card }) => [card.purpose, ...(card.watch ?? [])].map((text) => ({ owner: card.id, text }))),
    ]
    expect(lines.filter(({ text }) => /\bpanels?\b/i.test(text))).toEqual([])
    // Only the assistant's own tasks may call it a drawer (setup-assistant: "to turn the drawer on");
    // a line that merely mentions the assistant beside a drawer — Escape's list — does not count.
    const assistantTask = /^(setup-)?assistant(-|$)/
    expect(lines.filter(({ owner, text }) => /\bdrawers?\b/i.test(text) && !assistantTask.test(owner))).toEqual([])
  })
})

// The input pages redesign (2026-12-08 spec §5): Taxes → Inputs is drawn as cards with the totals at
// the bottom and no "derived" badge; the Balances step has a Jump to bar; the Spending step a Budget
// column. No line may still describe a badge or a budget "underneath".
describe('guide content — the input pages redesign (2026-12-08 spec §5)', () => {
  it('Taxes → Inputs names its cards, and no line badges a derived row', () => {
    expect(taskText('taxes-inputs')).toContain('groups its lines into cards')
    expect(taskText('taxes-derived-rows')).toContain('its formula sits under its name')
    expect(taskText('season-inputs')).toContain('grouped into cards')
    for (const id of ['taxes-inputs', 'taxes-derived-rows', 'season-inputs']) {
      expect(taskText(id), id).not.toContain('badge')
    }
  })

  // The cards show short labels, without the "W2: " prefix: a line quoting the long one names a label nobody sees.
  it('the vest line no longer quotes the long "W2: " label', () => {
    expect(taskText('taxes-apply-vest')).not.toContain('W2: Stock/RSUs Sold')
  })

  it('the monthly update names the Jump to bar and the Budget column', () => {
    expect(taskText('update-balances')).toContain('**Jump to**')
    expect(taskText('update-balances')).not.toContain('badge')
    expect(taskText('update-spending')).toContain('**Budget** column')
    expect(taskText('update-spending')).not.toContain('underneath')
  })

  // 2026-12-16 secondary tabs spec §4: the Security classifications card rests as one row; its table opens
  // behind Review classifications, or from any Classify these N holdings button.
  it('the classify task opens the resting classifications card first', () => {
    expect(taskText('portfolio-classify')).toContain('press **Review classifications** to open its table')
    expect(taskText('portfolio-classify')).toContain('“Classify these N holdings” button on the view opens it too')
  })
})

// Spending from transactions (2026-12-17 spec §11, §12, §13.3): the Spending step's marks, Review
// transactions and Use the transactions; the Spending page's Transactions view as one task in `more`;
// and no line that has the dashboard confirm a month for you.
describe('guide content — spending from transactions (2026-12-17 spec §13.3)', () => {
  it('the Spending step names the marks, Review transactions and Use the transactions', () => {
    expect(taskText('update-spending')).toContain('**Review transactions**')
    expect(taskText('update-spending')).toContain('**Use the transactions**')
    expect(taskText('update-spending')).toContain('“31 transactions”')
    expect(taskText('update-spending')).toContain('It is still yours to save or confirm.')
  })

  it('the Spending page lists the Transactions view, with its task under More', () => {
    const card = allCards.find(({ card }) => card.id === 'page-spending')?.card
    expect(card?.views).toContain('Transactions')
    expect(card?.more?.some((task) => task.id === 'spending-transactions')).toBe(true)
    expect(card?.tasks.some((task) => task.id === 'spending-transactions')).toBe(false)
    expect(taskText('spending-transactions')).toContain('**Where it goes**')
    expect(taskText('spending-transactions')).toContain('**Always**')
    expect(taskText('spending-transactions')).toContain('**Add a transaction**')
  })

  it('no line has the dashboard confirm or close a month by itself', () => {
    const ids = ['update-spending', 'update-confirm-spending', 'spending-transactions', 'connections-spending', 'connections-recording']
    for (const id of ids) {
      expect(taskText(id), id).not.toMatch(/(dashboard|job) (confirms|closes|reviews)/)
    }
  })
})

// The user's coverage list (spec §5.4). Live since lane V retired the pending list: every
// content lane has landed, so a missing id is a hole in the guide, not a lane still working.
describe('guide content — required coverage (spec §5.4)', () => {
  const REQUIRED = [
    'accounts-add', 'accounts-owner', 'cards-owner', 'paycheck-person', 'update-balances', 'update-spending', 'update-close',
    'portfolio-transaction', 'portfolio-security', 'portfolio-classify', 'cards-add', 'cards-multipliers', 'cards-credit-add',
    'paycheck-profile-add', 'paycheck-try-it', 'comp-grant-add', 'comp-review-add', 'espp-offering-add', 'espp-lot-add',
    'espp-lot-sold', 'taxes-year-create', 'taxes-tables', 'taxes-inputs', 'taxes-will-i-owe', 'taxes-whatif-sale',
    'projection-assumptions', 'projection-retire-month', 'calendar-add-event', 'calendar-subscribe', 'assistant-ask', 'assistant-key',
  ]
  it('every task the owner asked for exists', () => {
    expect(REQUIRED.filter((id) => !guideIds.has(id))).toEqual([])
  })
})
