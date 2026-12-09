import { describe, expect, it } from 'vitest'
import { GUIDE } from './content'
import type { GuideCard, GuideTask } from './types'

// The Settings → Household steps after the manage tabs redesign (2026-12-08 spec §5): the forms
// open on demand now, so each add starts at its "+ New …" slot, and an existing row's fields are
// reached through its Edit. guideContent.test.ts already fences every **label** against the UI
// source and caps each step at 160 characters; this pins the words.
const cards: GuideCard[] = GUIDE.flatMap((chapter) => chapter.cards)
const task = (id: string): GuideTask | undefined =>
  cards.flatMap((c) => [...c.tasks, ...(c.more ?? [])]).find((t) => t.id === id)
const steps = (id: string): string[] => {
  const found = task(id)
  expect(found, id).toBeDefined()
  return found?.steps ?? []
}

describe('the Settings → Household steps (2026-12-08 manage tabs spec §5)', () => {
  it('starts each add at its slot', () => {
    expect(steps('household-add-member')[0]).toBe(
      'Press **+ New member**, type the name under **Add a household member** and press **Add member**.',
    )
    // An add's save closes its dialog (2026-12-09 dialog surfaces spec D15), so the setup checklist
    // starts every person at the slot, not only the first.
    expect(steps('setup-household')[0]).toBe(
      'For each person, press **+ New member**, type the name and press **Add member**.',
    )
    expect(steps('accounts-add')[0]).toBe(
      'Press **+ New account**, type the **Account name** and pick the **Group**: Cash, Pre-tax, Post-tax, Taxable, Equity, Other or Liabilities.',
    )
    expect(steps('categories-add')[0]).toBe(
      'Press **+ New category**, type the **Category name** and press **Add category** — it lands at the end of the list; drag its grip to move it.',
    )
  })

  it('reaches an existing account’s Owner through its Edit, a new one’s in Add an account, and a Parent through either', () => {
    // The ownership topic is about an existing account, so it starts at Edit and ends at the edit
    // submit's own label; a new account's Owner is picked in "Add an account", before Add account.
    expect(steps('accounts-owner')[0]).toBe(
      'Press **Edit** on the account, pick a person in **Owner** to make it theirs or **Joint** to leave it shared, and press **Save account**.',
    )
    expect(steps('accounts-add')[1]).toBe(
      'Pick the **Owner** and press **Add account** — it lands at the end of its group; drag its grip to move it.',
    )
    expect(steps('accounts-parent-component')[0]).toBe(
      'On the component — its row’s **Edit**, or **+ New account** — pick the **Parent account** and tick **Component of the parent**.',
    )
  })

  it('sends the portfolio owner to its own card, not "one table down"', () => {
    expect(steps('accounts-owner')[2]).toBe(
      'Portfolio accounts have their own **Owner** column, in the **Portfolio accounts** card.',
    )
  })

  it('says where each kind is defined, now that the list under the table is gone', () => {
    expect(steps('categories-kind')[0]).toBe(
      'Pick **Living**, **Tax** or **Transfer** on the row — hover one for what it means; the card’s ⓘ lists all three.',
    )
  })
})
