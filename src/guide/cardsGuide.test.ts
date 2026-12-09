import { describe, expect, it } from 'vitest'
import { GUIDE } from './content'
import type { GuideCard, GuideTask } from './types'

// Credit cards → Manage in the guide's words (2026-12-08 manage tabs redesign spec §5): the roster's
// form and the categories' form open on demand now, from "+ New card" and "+ New category" under
// their lists, so a step that types into either opens it first; the header's "+ Add card" still
// lands in the name box (§1.6). Since the dialog surfaces (2026-12-09 spec §4 #4–#5, §6) both forms
// open in a dialog, and an empty list no longer opens its form by itself (D10).
// guideContent.test.ts already fences every label against the UI; this pins the words.
const cards: GuideCard[] = GUIDE.flatMap((chapter) => chapter.cards)
const task = (id: string): GuideTask | undefined =>
  cards.flatMap((card) => [...card.tasks, ...(card.more ?? [])]).find((t) => t.id === id)
/** A task's steps, in order. */
const steps = (id: string): string[] => task(id)?.steps ?? []

describe('the Credit cards guide card — the Manage forms open on demand, in dialogs (2026-12-08 spec §5; 2026-12-09 spec §6)', () => {
  it('keeps the header’s + Add card landing in the name box, now in the dialog, and names the slot under the roster', () => {
    expect(steps('cards-add')[0]).toBe(
      'Press **+ Add card** in the title row — Manage opens with the card form in a dialog, name box focused. Or, on Manage, press **+ New card** under the roster.',
    )
  })

  it('opens the card’s form before a step types or picks in it', () => {
    expect(steps('cards-opened-date')[0]).toBe(
      'Press **Edit** on the card — or **+ New card** for a new one — then type the day it was opened in **Opened**.',
    )
    expect(steps('cards-owner').slice(0, 2)).toEqual([
      'Press **Edit** on the card — or **+ New card** for a new one — then pick a person in **Owner**, or **Joint** for a shared card.',
      'A new card follows the selected owner; on All it starts on the primary person.',
    ])
  })

  it('opens the category form from its slot, in a dialog — even while the list is empty (D10)', () => {
    expect(steps('cards-category-add')[0]).toBe(
      'Press **+ New category** under the list — the form opens in a dialog — then type the **Category name**.',
    )
  })
})
