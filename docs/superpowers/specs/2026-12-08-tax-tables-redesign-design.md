# Tax tables redesign + green recommendation — design (2026-12-08)

**Ask (user, 2026-12-08):** "can we get the recommended option highlighted in green to be more salient? same
with the recommended badge. The layout for the bracket tables page is also pretty busy — can we reorganize the
data on the page to be more visually appealing and friendly to view? somehow better visually separate each of
the bracket types, and it feels like the status toggles and deductions/credits sections are a little hidden.
I'll defer to your recommendations for a redesign to make this UI friendlier. But don't compromise on the
actual data itself."

The user deferred the design to the recommendation below; it is presentation only. No API, engine, payload,
validation or save semantics change, and every number the pages show today stays on screen.

## 1. Filing status view: the recommended option in green

- **Tile.** The recommended column's tile wears the house green (`--positive`): a green border and a faint green
  wash (`color-mix(in srgb, var(--positive) 7%, var(--surface))`). It sits in a `.stat-tile-slot.filing-recommended`,
  the slot shape the reference tile already uses, so the KPI row's subgrid and the tile fence are unchanged.
- **Badge.** "Recommended" becomes a solid green pill with a check mark, in the tile and in the table header:
  green fill (`--positive`) and `--on-accent` ink. That ink is #0b0e14 in dark and #fff in light, which gives
  ≥5:1 on either theme's green. The text stays "Recommended", so colour is never the only signal.
- **Breakdown table.** The recommended column's header and cells get a faint green wash, and its Total reads in
  green. In **Show each return**, the recommended status' return columns get the same wash; they have no badge,
  because the header above already names the status.
- **No change:** the headline sentences, the Change button, unmarried years (no column is recommended there),
  and the reference column's muted figure.

## 2. Tax tables: a friendlier editor, same data

Top to bottom, the card reads:

1. **Title.** "Bracket tables — {year}" with its (i), unchanged.
2. **Status bar.** The tab group stays a pressed-button group named **Tables for status**: same buttons, same
   names, same guards. It becomes the first thing under the title, on a raised band of its own:
   - larger buttons;
   - the pressed tab in accent;
   - the year's own status marked by a small pill reading "this year’s status". Its parentheses are kept for
     assistive tech (visually hidden), so the button's name and text are unchanged.
   - A status with no rows at all — no tables and no deductions & credits — shows a muted "not set up" pill.
     That is read from `statuses_with_rows` for the other tabs, and from the tab's own saved tables and figures
     for the tab on screen. Its name gains " (not set up)".
3. **Banners and notes**, as today: the tab load error, the restored or discarded draft notes.
4. **Clone callout** (an empty married tab only). It moves ABOVE the deductions & credits, because the clone
   fills both. It becomes a callout box (accent rule) with the same sentence and the same **Clone from {year}
   single tables** button.
5. **Deductions & credits.** It becomes a highlighted sub-card on top of the tables:
   - a heading, with the status named beside it;
   - the three figures side by side (label above each box, its "last year's" chip below);
   - Save in its footer.
   - Same form, same checks, same Undo.
6. **The rules line.** "Rates are entered as percents …" moves from above the tabs to just above the tables it
   describes. Its words are unchanged.
7. **Two sections**, each a two-column stack of table cards balanced by the existing `balancedSplit`, held per
   tab exactly as today:
   - **Income tax:** Federal, Capital gains, State. Capital gains is a federal computation, so it sits beside
     Federal in the stack order.
   - **Payroll taxes:** Social Security, Medicare, Disability.
   - Importer-written extra jurisdictions follow in a third section, **Other (imported)**, read-only as today.
8. **Table card**, one per jurisdiction: a bordered, raised card.
   - **Head:** the same h3 text ("Federal brackets", "Social Security brackets — default for everyone") in
     sentence case, its review or verbatim badge beside it.
   - **A one-line muted description** of what the engine applies the table to, checked against
     `tax_service.py`:
     - Federal: "Applies to ordinary taxable income."
     - State: "Applies to state taxable income; exemption credits come off the tax."
     - Capital gains: "Long-term gains and qualified dividends, stacked on ordinary taxable income."
     - Medicare: "Applies to all wages on the return, combined."
     - Social Security: "Applies to each earner’s wages; a last 0% row sets the wage base."
     - Disability: "Applies to each earner’s wages."
   - **The rows,** compact:
     - Rate and Threshold boxes as today, the threshold box wide enough for "$10,000,000.00". Today
       "$1,536,426.00" is clipped.
     - The money echo under a threshold shows only while that box has focus, as a small overlay, so a row is
       one line tall again. The echo stays in the DOM, so its text is unchanged.
     - Each row's Remove becomes an × icon button with the same accessible name ("Remove Federal bracket 3").
   - **Footer:** Add bracket (with a + icon), Save, and the per-person Remove/Discard, as today, and the
     SaveStatus.
   - **Per-person tables** (Social Security, Disability): inside the card under a divider, each person's table
     on an inset panel. **Add a table for {person}** is a dashed "add" button. The helper sentence still
     prints once.

Responsive: two columns from 900px of page width (the existing container query), one below it.

## 3. What does not change

- **The data and the code paths.** Every request, payload, validation message, confirm, toast, draft, the
  single-flight lock and the tab guards. The rows, their order, their values and their quantization rules.
  Accessible names, except the new " (not set up)" mark on an empty tab.
- **The guide.** Every bolded label it names still exists on screen: **Tables for status**, **Add bracket**,
  **Save**, **Clone from <year> single tables**, **Add a table for <person>**, **Remove — use the default**,
  **Discard draft**, and the six jurisdiction names. A sentence is added to `taxes-tables` naming the two
  sections.

## 4. Tests

- **Updated:**
  - the two-column structure tests become per-section: section order, card order, balanced and held per tab;
  - the CSS pins in `taxesCss.test.ts`;
  - the first-row Remove queries keep their accessible names.
- **New:**
  - the recommended tile and column classes, and the badge (FilingStatusPanel);
  - the not-set-up mark for active and inactive tabs;
  - the descriptions;
  - the clone callout placed before the figures;
  - the echo still rendered.
- **Visual check:** screenshots of a local copy of the real data, dark and light, 1440 and 1024 wide. They cover:
  - MFJ populated, with per-person tables;
  - MFS empty, then cloned with its review badges;
  - Single;
  - an unmarried year;
  - Filing status, with and without a recommendation.
