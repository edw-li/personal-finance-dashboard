# Tax tables redesign + green recommendation — design (2026-12-08)

**Ask (user, 2026-12-08):** "can we get the recommended option highlighted in green to be more salient? same
with the recommended badge. The layout for the bracket tables page is also pretty busy — can we reorganize the
data on the page to be more visually appealing and friendly to view? somehow better visually separate each of
the bracket types, and it feels like the status toggles and deductions/credits sections are a little hidden.
I'll defer to your recommendations for a redesign to make this UI friendlier. But don't compromise on the
actual data itself."

The user deferred the design to the recommendation below; it is presentation only. No API, engine, payload,
validation or save semantics change, and every number the pages show today stays on screen.

**As built (2026-12-08):** the sections below describe what shipped. Where the build or its reviews changed the
first draft, the text says so.

## 1. Filing status view: the recommended option in green

- **Tile.** The recommended column's tile wears the house green (`--positive`): a green border and a faint green
  wash (`color-mix(in srgb, var(--positive) 7%, var(--surface))`). It sits in a `.stat-tile-slot.filing-recommended`,
  the slot shape the reference tile already uses, so the KPI row's subgrid and the tile fence are unchanged.
  The tile keys on its model's badge (`scenarioTiles`' `badge`), which `isRecommendedColumn` sets — the same test
  that greens the column — so one rule decides both.
- **Badge.** "Recommended" becomes a solid green pill with a check mark (`aria-hidden`), in the tile and in the
  table header: green fill (`--positive`) and `--on-accent` ink. That ink is #0b0e14 in dark and #fff in light:
  7.68:1 and 5.10:1 on the two themes' greens. The text stays "Recommended", so colour is never the only signal.
- **Breakdown table.** The recommended column's cells get a faint green wash (7%), its status heading a 3px green
  bar along its top, and its Total row's figure reads in green (6.2:1 dark, 4.65:1 light on the wash). In
  **Show each return**, the recommended status' return columns get the same wash and green Totals; the returns'
  own header row goes without the bar and the badge, because the status heading above already names them.
- **No change:** the headline sentences, the Change button, unmarried years (no column is recommended there),
  and the reference column's muted figure.

## 2. Tax tables: a friendlier editor, same data

Top to bottom, the card reads:

1. **Title.** "Bracket tables — {year}" with its (i), unchanged.
2. **Status bar.** The tab group stays a pressed-button group named **Tables for status**: same buttons, same
   names, same guards. It becomes the first thing under the title, on a raised band of its own:
   - the label **Tables for status** with its (i) beside it, the two kept together so a narrow page that wraps
     the tabs under them never strands the (i);
   - larger buttons;
   - the pressed tab in the accent with `--on-accent` ink (6.0:1 dark, 5.06:1 light), painted by the button
     itself at the tabs' own weight. *As built:* the group draws no sliding indicator (`animateIndicator={false}`):
     the pressed label's ink would sit on the bare bar, nearly invisible, while an indicator slid under it, and a
     bolder pressed label shifted the tabs after it on every press. Each rule names `.segmented` too, so it
     outranks shell.css's and panels.css's `.segmented button` rules whatever order the sheets load in.
   - The pressed tab's keyboard focus ring is drawn in `--on-accent`, 4px inside its edge: the house's accent
     ring vanishes on the accent fill. Enter on a tab keeps focus there as it becomes pressed, and the
     deductions & credits Undo hands focus to the pressed tab once the card that offered it has gone.
   - The year's own status is marked by a small pill reading "this year’s status". *As built:* ONE visually
     hidden run " (this year’s status)" plus an `aria-hidden` pill, so the button's accessible name is unchanged
     ("Married filing jointly (this year’s status)"). A hidden "(" and ")" around the pill computed
     "( this year’s status )": a visually hidden span is absolutely positioned, hence a block, and the name
     computation pads a block with spaces.
   - A status with no rows at all — no tables (a person's included) and no deductions & credits — shows a muted,
     dashed "not set up" pill the same way. That is read from `statuses_with_rows` for the other tabs (the year's
     list: bracket rows plus figures, and a cleared figure is deleted, so the two rules agree), and from the
     tab's own saved tables, person tables and figures for the tab on screen, so a clone, a save or a figures
     save moves its mark at once. Every figures echo for the year brings the year's list, so an Undo pressed
     after a tab switch marks the tab it emptied again at once. Its name gains " (not set up)".
   - *As built:* the tab on screen stays on the bar whatever the list says (`tabsOf`). Before, on a year not
     married at year-end, a save that emptied a status that was neither single nor the year's own took that
     pressed tab off the bar; now it is marked "not set up" instead.
3. **Banners and notes**, as today: the tab load error, the restored or discarded draft notes.
4. **Clone callout** (an empty married tab only). It moves ABOVE the deductions & credits, because the clone
   fills both. It becomes a callout box (accent rule) with the same sentence and the same **Clone from {year}
   single tables** button.
5. **Deductions & credits.** It becomes a highlighted sub-card on top of the tables:
   - a heading (h3) with its (i), and the status named in a pill beside it, outside the heading;
   - the three figures side by side (label above each box, its "last year's" chip below);
   - Save in its footer.
   - Same form, same checks, same Undo.
6. **The rules line.** "Rates are entered as percents …" moves from above the tabs to just above the tables it
   describes. Its words are unchanged.
7. **Two sections** under h3 titles, each a two-column stack of table cards balanced by the existing
   `balancedSplit` on its own, held per tab exactly as today. *As built:* the held split is one entry per section
   (`split.at`), read off the saved tables when the tab or its emptiness changes; a section the held split has
   no entry for (an extra jurisdiction arriving mid-tab) is one stack until the split is next read. The weights
   (`bracketColumns.ts`) were recalibrated in Edge for the cards: a row 40px, a card's fixed parts 147, the
   per-person strip's divider 28, its gap 10, the helper 48, an offer 30, a person's table 120 plus its rows.
   - **Income tax:** Federal, Capital gains, State. Capital gains is a federal computation, so it sits beside
     Federal in the stack order.
   - **Payroll taxes:** Social Security, Medicare, Disability.
   - Importer-written extra jurisdictions follow in a third section, **Other (imported)**, read-only as today.
8. **Table card**, one per jurisdiction: a bordered, raised card.
   - **Head:** the same text ("Federal brackets", "Social Security brackets — default for everyone") in
     sentence case, its review or verbatim badge beside it. *As built:* an h4 under its section's h3; a person's
     table head is an h5.
   - **A one-line muted description** of what the engine applies the table to, checked against
     `tax_service.py`:
     - Federal: "Applies to ordinary taxable income."
     - State: "Applies to state taxable income; exemption credits come off the tax."
     - Capital gains: "Net capital gains and qualified dividends, stacked on ordinary taxable income."
       (*As built:* the engine's `_cg_amount` nets the long-term and other capital gains with the qualified
       dividends. A first wording that listed all three wrapped to two lines; measured in Edge, every note is
       one line at 1280 and 1440, at both densities.)
     - Medicare: "Applies to all wages on the return, combined."
     - Social Security: "Applies to each earner’s wages; a last 0% row sets the wage base."
     - Disability: "Applies to each earner’s wages."
   - **The rows,** compact:
     - Rate and Threshold boxes as today, the threshold box wide enough for "$10,000,000.00". Today
       "$1,536,426.00" is clipped. *As built:* the threshold box is 9.5rem (132px of text at the comfortable
       density, 119px at compact), the rate box 6rem ("37.005%" fits its 76px).
     - The money echo under a threshold shows only while that box has focus, as a small overlay, so a row is
       one line tall again. The echo stays in the DOM, so its text is unchanged.
     - Each row's Remove becomes an × icon button with the same accessible name ("Remove Federal bracket 3").
       *As built:* the name is its `title` alone, which is also the pointer's tooltip; an `aria-label` beside an
       equal title would hand the title to every row's button a second time, as its description.
   - **Footer:** Add bracket (with a + icon), Save, and the per-person Remove/Discard, as today, and the
     SaveStatus.
   - **Per-person tables** (Social Security, Disability): inside the card under a divider, each person's table
     on an inset panel. **Add a table for {person}** is a dashed "add" button with a + icon. The helper sentence
     still prints once.

Responsive: two columns from 900px of page width (the existing container query), one below it.

## 3. What does not change

- **The data and the code paths.** Every request, payload, validation message, confirm, toast, draft, the
  single-flight lock and the tab guards. The rows, their order, their values and their quantization rules.
  Accessible names, except the new " (not set up)" mark on an empty tab.
- **The guide.** Every bolded label it names still exists on screen: **Tables for status**, **Add bracket**,
  **Save**, **Clone from <year> single tables**, **Add a table for <person>**, **Remove — use the default**,
  **Discard draft**, and the six jurisdiction names. *As built,* `taxes-tables` gains:
  - the steps "Pick the status tab, then a table under **Income tax** or **Payroll taxes**." and "**Income tax**
    holds **Federal**, **Capital gains** and **State**; **Payroll taxes** holds **Social Security**,
    **Medicare** and **Disability**.";
  - the watch line "A tab marked **not set up** has no tables and no deductions & credits yet.";
  - the keywords "income tax" and "payroll taxes".

## 4. Tests

As built:

- **Updated:**
  - the two-column structure tests become per-section: the h3 and h4 outlines, card order, each section split
    on its own, and the split re-read on a tab switch and after a clone;
  - the split held while rows are added AND saved: the save's echo makes State seven rows, which read again would
    move Capital gains beside Federal; held, nothing moves. (The first draft only added rows, which never touch
    the saved tables the split is read from, so it could not fail.)
  - `bracketColumns.test.ts` on the new weights, with the measured cards (723 and 455) and the measured sections'
    splits;
  - the CSS pins in `taxesCss.test.ts`: the per-section columns, the focus-only echo, the box widths, the pressed
    tab's paint and focus ring, no sliding indicator and no unscoped status-tab rule, and the green rules;
  - the tab-name queries accept the " (this year’s status)" and " (not set up)" suffixes; the first-row Remove
    queries keep their accessible names.
- **New:**
  - the recommended tile, both badges and the green column, in the breakdown and in each return
    (FilingStatusPanel);
  - the not-set-up mark: the tab on screen by its own tables, figures and person tables; the others by the
    year's list; cleared by a clone; marked again by an Undo pressed after a tab switch; the tab on screen
    kept on the bar, marked, when a save empties its status;
  - the six descriptions; the order (status bar, clone, figures, rules, sections);
  - the × named by its title alone; the + on the add buttons; the status bar drawing no sliding indicator;
  - an importer's extra jurisdiction in **Other (imported)**, on load and arriving through a save's echo;
  - StatusFiguresCard naming its status beside the heading, outside it.
- **Visual check:** screenshots of a local copy of the real data, dark and light, 1440 and 1024 wide. They cover:
  - MFJ populated, with per-person tables;
  - MFS empty, then cloned with its review badges;
  - Single;
  - an unmarried year;
  - Filing status, with and without a recommendation;
  - the pressed tab's focus ring, and keyboard focus on an unpressed tab.

## 5. Known, not changed

Pre-existing, found while building this; each is outside the presentation this spec changes.

- An importer's extra jurisdiction that first arrives through a save's echo shows no rows until the tab is next
  loaded: a save adopts only the saved table into the editor's rows.
- An Undo pressed after the editor was remounted (a year switch away and back) reaches the new editor only
  through the page's copy of the year's own status — its figures, when that is the tab on screen — and never the
  year's list, so a tab it emptied shows "not set up" only after the next tab load, table save or clone.
- In heading navigation, the entry rules line falls under the **Deductions & credits** heading.
