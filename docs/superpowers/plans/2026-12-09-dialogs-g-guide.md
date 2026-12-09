# Dialog surfaces — lane G: the guide's copy (2026-12-09)

**Spec:** `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md` §6 (D14) as amended by §10.3 ("The guide (I14,
D14)"). §10 wins where it differs.

**Goal:** every guide sentence that describes a placement or a behaviour this batch changes says what the app
now does. Where a step names a surface, it names the dialog ("opens in a dialog"). D10 means no form "is
already open". D15 means an add's save closes its dialog, except Vest exceptions and Budgets. The side panel
and the day drawer become dialogs, and the dock is the assistant's alone. Every other sentence stays as it is.

**Scope:** `src/guide/content/*.tsx` and the guide tests that pin these words (`src/guide/guideContent.test.ts`,
`src/guide/cardsGuide.test.ts`, `src/guide/settingsGuide.test.ts`). No app file, and not `GuideCompanion.tsx`
(lane F1 owns it).

**Rules:**
- **The label fence** (guideContent.test.ts:148-185) holds. Every `**Label**` stays a literal in the app source.
  New bold labels: only `**Close**`, the visible text of the form's foot button (FormAddSlot.tsx:57). The ×, Back
  and ‹ › are named in plain words, never bolded.
- **Steps stay at most 160 characters.** Every line below is measured: the longest is 156.
- **TDD:** each pin is updated or added first and run red, then the copy changes and it runs green.

## 1. The sentences that change

Line numbers are the base commit's (4307a530).

| # | File:line · task | Old | New | Why |
|---|---|---|---|---|
| 1 | pages-income:36 · paycheck-profile-carry-forward | Press **+ New profile** — the form opens under the history, pre-filled from the newest profile, with an empty date and no note. | Press **+ New profile** — the form opens in a dialog, pre-filled from the newest profile, with an empty date and no note. | §4 #10: the form is a dialog. Pinned at guideContent.test:298. |
| 2 | pages-income:85 · paycheck-apply-scenario | Press **Save as profile effective <date>…** — Profiles opens its **New profile** form, filled in, with the date focused. | Press **Save as profile effective <date>…** — Profiles opens its **New profile** form in a dialog, filled in, with the date focused. | §4 #10: Apply remounts Profiles with the dialog open (`initiallyOpen`). Pinned at guideContent.test:304. |
| 3 | pages-income:194 · comp-grant-add | Press **+ New grant** under the table — with no grants yet, the form is already open. | Press **+ New grant** under the table — the form opens in a dialog. | D10 (no auto-open) and §4 #1. The slot stays under the table (D9). Pinned at guideContent.test:361. |
| 4 | pages-income:214 · comp-grant-seed | Press it — the grant form opens filled in, linked to the review, and nothing is saved. Check the boxes, then press **Add grant**. | Press it — the grant form opens in a dialog, filled in, linked to the review, and nothing is saved. Check the boxes, then press **Add grant**. | §4 #1: a seed "opens the dialog and saves nothing". Pinned at guideContent.test:362. |
| 5 | pages-income:252 · comp-vest-exception | When your broker shows a real vest date that differs from the dashboard’s, press **+ New exception** — with none recorded yet, the form is already open. | When your broker shows a real vest date that differs from the dashboard’s, press **+ New exception** — the form opens in a dialog. | D10 and §4 #2. Pinned at guideContent.test:363. |
| 6 | pages-income:253+ · comp-vest-exception (a new third step) | — | The dialog stays open, emptied for the next one; **Close** puts it away. | §4 #2 and D15: the one add dialog that stays open after its save. Every other add closes, so a reader would not expect it. |
| 7 | pages-income:671 · taxes-delete-year | Open **New tax year…**, press the delete entry, then confirm inside the popover. | Open **New tax year…**, press the delete entry at the foot of the dialog, then confirm. | §4 #16: the popover becomes a dialog, and **Delete {year}…** stays in its foot with the anchored confirm. |
| 8 | pages-tracking:74 · overview-drill | Click a point on **Net worth trend** — a panel opens with that month’s figure. | Click a point on **Net worth trend** — a dialog opens with that month’s figure. | §3.6: a chart selection opens the explain dialog. Its source link (**Open net worth records**) is unchanged (§3.4, part 8). |
| 9 | pages-tracking:76 · overview-drill | A **Recent spending** bar opens the same panel with **Open spending**. | A **Recent spending** bar opens the same dialog with **Open spending**. | §3.6, as #8. |
| 10 | pages-tracking:331 · portfolio-holding-detail | The panel carries that holding’s price history, transactions and income. | A large dialog opens with that holding’s price history, transactions and income. | §3.6: holding details open as a dialog of size `l`. |
| 11 | pages-tracking:332 · portfolio-holding-detail | Press **Clear selection** to close it. | Press Escape or the dialog’s × to close it. | The page's **Clear selection** sits in the Holdings title row (PortfolioPage:836-840), which is inert under the dialog's scrim (§2.2). Escape and × are the provider's. |
| 12 | pages-tracking:496 · spending-heatmap | Click a cell — the panel that opens carries **Open monthly entries** for that month. | Click a cell — the dialog that opens carries **Open monthly entries** for that month. | §3.6, as #8. |
| 13 | pages-tracking:594 · cards-add | Press **+ Add card** in the title row — Manage opens with the name box focused. Or, on Manage, press **+ New card** under the roster. | Press **+ Add card** in the title row — Manage opens with the card form in a dialog, name box focused. Or, on Manage, press **+ New card** under the roster. | §4 #4: switch to Manage, open the dialog, focus `#card-name`. Pinned at cardsGuide.test:18-20. |
| 14 | pages-tracking:633 · cards-category-add | Press **+ New category** under the list — with none yet, the form is already open — then type the **Category name**. | Press **+ New category** under the list — the form opens in a dialog — then type the **Category name**. | D10 and §4 #5 (§6: the clause becomes "press **+ New category**"). Pinned at cardsGuide.test:34-36. |
| 15 | pages-planning:236 · calendar-open-day | Click the day number, or the more chip when a day is full. | Click the day number, or the more chip when a day is full — the day opens in a dialog. | §8 P5: the day drawer becomes the day dialog. The old step 3 named the drawer, so step 1 now names what opens. |
| 16 | pages-planning:238 · calendar-open-day | **Add event on** that date sits in the drawer. | **Add event on** that date sits in the dialog. | As #15 (P5 keeps **Add event on {date}**). |
| 17 | pages-planning:239 · calendar-open-day | Escape closes the drawer and returns focus to the cell. | Escape closes the dialog and returns focus to the cell. | As #15. Today `closeDrawer` pulls focus back to the active cell (CalendarPage:344-347). The §7 focus invariant keeps it. |
| 18 | reference:104 · keys-escape | Escape closes the palette, a hint bubble, a popover, a day drawer and the assistant. | Escape closes the palette, a hint bubble, a popover, a dialog and the assistant. | The day drawer is gone. Escape closes the top dialog, or goes back one when two are stacked (§2.2). The next step, "It steps out one level at a time.", stays. |
| 19 | reference:105+ · keys-escape (a new third step) | — | A click outside closes a dialog that shows details, but never a form. | D6: the backdrop closes info dialogs and is ignored by forms. |
| 20 | reference:105+ · keys-escape (a new fourth step) | — | Closing a form opened from a + New button keeps what you typed; the button then says draft kept. | §3.3: Close, Escape and × in add mode put the dialog away with the draft kept, and the slot reads "+ New … · draft kept". True of all eight "+ New" slots. |
| 21 | reference:234-235 · ref-sandboxes body ("The doors out") | Paycheck opens its **New profile** form already filled in, and you press its own **Add profile** | Paycheck opens its **New profile** form in a dialog, already filled in, and you press its own **Add profile** | §4 #10, as #2. Pinned at guideContent.test:312. |
| 22 | routines:438 · review-broker-check | If a real date differs from the dashboard’s, add it under **Vest-date exceptions** — press **+ New exception** when its form is closed. | If a real date differs from the dashboard’s, press **+ New exception** under **Vest-date exceptions** — the form opens in a dialog. | D9 and D10: the slot is always visible, and the form never shows inline. Pinned at guideContent.test:364. |
| 23 | start:143 · setup-household | Press **+ New member**, then add each person: type the name and press **Add member**. | For each person, press **+ New member**, type the name and press **Add member**. | D15: **Add member** closes the dialog, so each person starts at the slot again. Pinned at settingsGuide.test:23-25. |

## 2. Lines checked and left as they are

- **pages-income:398** (espp-reset-watch, "the offering form opens filled in"). ESPP offerings are always visible, which
  §4 excludes. **Add reset offering** seeds that form through a keyed remount (EsppPage:1743-1757). Nothing changes.
- **pages-tracking:519, 521, 532** (Budgets). No step names the editor's place. "Press **Save**; the editor stays
  open and lists the dated history it just wrote." is the very behaviour §4 #13 requires the dialog to keep
  (it cites pages-tracking:521). "The editor" is still the right noun.
- **pages-income:502** ("greyed out in the dialog"). Filing status's **Change…** becomes a real dialog (§4 #17), so
  the line reads truer than before. Pinned at filingGuide.test:87.
- **settingsGuide.test:21-44**, apart from setup-household (#23). household-add-member names the box's own label
  (**Add a household member** labels the name input, HouseholdCard:143), not the inset. accounts-add,
  categories-add, accounts-owner and accounts-parent-component name no placement, and each stays true in a dialog.
- **Paycheck, Comp, Cards and Settings steps that start "Press **+ New …**" or "**Edit**" and then name fields**
  (paycheck-profile-add, paycheck-withholding-split, cards-opened-date, cards-owner, accounts-*, categories-add)
  name no placement.
- **Steps with no placement word:** Calendar's **Add event**, **Edit**, **Your figure**; Allocation's **Set
  targets** (no guide line names **Close editor**); **Set price**; **New tax year…** with **Create year**;
  **Change…**; **Rename**; **Record a comp review**. Each still reads true over a dialog.
- **The follow-up chips** (routines:414, "the chips under it") render under the reviews table on the page
  (CompReviewsPanel:545-551), not in the form.
- **portfolio-dimension** ("**Open <TICKER>** … opens that holding under Holdings"). This is still the Holdings
  view, where the holding now opens as a dialog.
- **spending-drill-month.** Closing a chart's dialog keeps its pin, as closing the panel does today
  (ChartCard:190-194, 320-325), so **All months** still releases the month.
- **The assistant** (start:290 "to turn the drawer on", reference:294-295) keeps the dock (D2).
- **The ⓘ / About this number fact** (start:79-85) and health-about-number name no placement.

## 3. Tests

**guideContent.test.ts**
- :298 → `toContain('Press **+ New profile** — the form opens in a dialog')`, plus `not.toContain('under the history')`.
- :304 → `toContain('Profiles opens its **New profile** form in a dialog, filled in, with the date focused')`.
- :312 → `toContain('Paycheck opens its New profile form in a dialog, already filled in, and you press its own Add profile')`.
- :361-364 → the full new clauses for comp-grant-add, comp-grant-seed, comp-vest-exception and review-broker-check.
  No line "is already open" or waits "when its form is closed". The exceptions dialog "stays open" and names
  **Close**.
- A new describe for the dialog surfaces (2026-12-09 spec §6, §10.3), pinning #7-#12 and #15-#20.
- A new fence: no step or watch line names a panel, and only the assistant has a drawer. A retired surface word
  then fails a test instead of stranding a reader.

**cardsGuide.test.ts:** :18-20 and :34-36 take the new strings; the header comment and names cite the 2026-12-09
spec.

**settingsGuide.test.ts:** :23-25 takes the new setup-household string, with the D15 reason in a comment.

## 4. Commits

1. `docs(guide): lane G plan — the guide's lines for the dialog surfaces` (this file).
2. `test(guide)` then `docs(guide)` per area, each pin red before its copy:
   - Paycheck (#1, #2, #21);
   - Comp (#3-#6, #22);
   - Credit cards (#13, #14);
   - Settings (#23);
   - the detail dialogs (#7-#12, #15-#17);
   - Escape and dialogs (#18-#20), with the retired-words fence.

## 5. Verification

- `npx vitest run src/guide --minWorkers=1 --maxWorkers=1`. The baseline at 4307a530 is 13 files and 90 tests, all
  green.
- `npx tsc -p tsconfig.app.json --noEmit`.
- `npx eslint <touched files>`, with no new warnings against main.
