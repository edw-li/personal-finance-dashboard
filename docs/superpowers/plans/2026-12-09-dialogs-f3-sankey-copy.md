# Sankey copy: every node and link says what it is (lane F3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (or subagent-driven-development) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each of the three sankey builders tags every node with `kind` + `description` (+ optional `notes`) and every link with `description`, written once next to the code that computes the node. Lane F2's explain dialog copies them into `selection.explain`. The one tooltip that already explains nodes (Overview's Money flow) reads the same fields, so its output stays byte-identical. Spec: `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md` §5.1, §3.5 (last bullet), §3.4 and §7 (data and cosmetic rules), §8 Phase 1 F3, decision D13.

**Architecture:**
- `src/charts/sankey.ts` (the vocabulary every builder emits): `SankeyNode` gains optional `kind`, `description` and `notes`; `SankeyLink` gains optional `description`. A new `describeLinks(nodes, links)` writes every link's sentence once for all three builders: "Part of {source} that goes to {target}." and then the target's own description.
- Each builder sets the node fields where it builds the node: the paycheck's `FLOW_NODES` rows, the money flow's `SOURCES` table, `salaryNodes`, the middle column, the estimate/refunds/drawdown/terminal pushes and `fanSlices`, and the spending builder's node pushes. Each builder then calls `describeLinks` once, after its last link, and hands the described links to the series and to the tooltip factory.
- Money flow's tooltip keeps its four special cases, with the same conditions and figure expressions. Only the words move: they are read off the node (`notes` for Taxes and the estimate, `description` for the terminal and Refunds & credits) and escaped. The sentences have no HTML-special characters, so escaping changes no byte.
- ECharts ignores unknown datum keys. Names, values, depths, colours, order, the series marks and the tooltip output are unchanged, so the chart renders pixel-identically.

**Tech stack:** TypeScript (strict), Vitest 3 on jsdom, ECharts 6 option objects (no rendering in these tests).

---

## 0. Ground rules

- **Where:** worktree `.worktrees/dialogs-f3`, branch `feat/dialogs-f3`, from `feat/dialogs` at 3a18542e (the contract commit: `SelectionExplain` in `src/types/metrics.ts`).
- **Cosmetic only (spec §7):** no backend files, no requests, no change to any figure, name, colour, depth or order. The new fields are additions.
- **Do not edit:**
  - `src/charts/selection.ts`, `src/components/ChartCard.tsx` and `src/components/details/**` (lane F2);
  - `DetailPanelProvider`, `src/components/dialog/**` and `src/components/feedback/**` (lane F1);
  - page files (`PaycheckPage`, `SpendingPage`, `MoneyFlowCard`): no builder signature changes, so none are touched.
- **Commands** (Git Bash, from the worktree):
  - tests: `npx vitest run <files> --minWorkers=1 --maxWorkers=1`, and ONE full `npx vitest run --maxWorkers=2` at the end. Never two vitest processes at once. No dev servers.
  - types: `npx tsc -p tsconfig.app.json --noEmit` and `npx tsc -p tsconfig.node.json --noEmit` (never `tsc -b`).
  - lint: `npx eslint <touched files>`. The baseline on these files is 0 errors and 0 warnings, and it stays that way.
- **Fixtures:** invented figures and names only (the test files' own: Rent, Food, Me, Sam, round amounts). No production figures are copied into new tests.
- **Commits:** small and conventional (`test(sankey-copy): …`, `feat(sankey-copy): …`), with explanatory bodies, each ending `Co-Authored-By: Claude <noreply@anthropic.com>`. Never `--no-verify`, never bare `git stash`.

## 1. The field contract (lane F2's adapter reads exactly these)

- **Node datum:** `SankeyNode<K>` = `{ name, value, depth?, itemStyle, kind?: K, description?: string, notes?: readonly string[], share?: SankeyShare }`, with `SankeyShare = NonNullable<SelectionExplain['share']>` (the dialog's own type, not a copy). `share` was added by the spec review (C5); §2.4 says which whole each chart's shares are of.
  - Each builder emits `DescribedSankeyNode<K>` (kind and description required) over its own exported union: `PaycheckLine`, `SpendingSankeyKind`, `MoneyFlowKind`. A misspelt kind does not compile (code review D).
  - `notes` is read-only (code review E): the adapter copies the lines (`[...node.notes]`) into `SelectionExplain.notes`, which is a mutable `string[]`.
- **Link datum:** `{ source, target, value, description?: string }`.
- **Text rules:**
  - Descriptions and notes are **plain text**. The dialog renders them as React text; a tooltip escapes them.
  - A description has no figure (D13). Digits appear only inside names: the node's own name, the names a link joins, and the form names 401(k), W-2 and 1099.
  - Notes may carry figures, and when they do they are the chart's own: Money flow's per-jurisdiction tax lines, and the estimate's month counts.
- **Kinds** are stable snake_case identifiers. Where one exists, a kind is the payload field the node draws (`trad_401k`, `take_home_pending`, …). A user category is `category`, and the fold's remainder is `other_spend`. On /spending the remainder is the slice its producer marks `remainder: true` (`buildMonthSlices`, the year window), never the name and colour (code review C).
- **Links:** `Part of {source} that goes to {target}.`, then a space and the target's description (spec §5.1: links take their target's description).

## 2. The node kinds and their words

Each row names the code the sentence describes. The sentences reuse existing text verbatim where it exists: Money flow's tooltip (`moneyFlowOptions.ts` 416-446), the chart hints and footers (`PaycheckPage.tsx` 221, 111-113 and 277-282; `SpendingPage.tsx` 733; `MoneyFlowCard.tsx` 66), the Taxes → Inputs card note (`inputGroups.ts` 73) and the glossary's "Cash saved" (`reference.tsx` 362-365).

### 2.1 Paycheck — "Where each check goes" (`paycheckSankeyOptions.ts`)

The figures are the server's `paycheck_calc.breakdown()` lines, display-rounded. Every row also gets **"entered on Paycheck → Profiles"** when it is an input.

| kind | node | description (grounding) |
|---|---|---|
| `gross` | Gross | The check itself before anything comes out: the profile's annual salary divided by its pay periods per year, both entered on Paycheck → Profiles. (`gross = annual_salary / periods`; footer "Gray is the check itself") |
| `trad_401k` | Traditional 401(k) | Pre-tax retirement savings: the profile's Traditional 401(k) % of gross, entered on Paycheck → Profiles. It comes out before withholding, so it lowers taxable pay. (`trad_401k = trad_401k_pct * gross`; `taxable = gross - (trad + dental + hsa)`) |
| `dental_vision` | Dental & vision | The profile's dental & vision deduction per check, entered on Paycheck → Profiles. It comes out before withholding, so it lowers taxable pay. (`dental_vision = dental_vision_per_check`) |
| `hsa` | HSA | The profile's HSA contribution per check, entered on Paycheck → Profiles. It comes out before withholding, so it lowers taxable pay. (`hsa = hsa_per_check`) |
| `taxable` | Taxable | Gross less the pre-tax deductions — Traditional 401(k), dental & vision and HSA. Withholding is figured on it, and the rest is post-tax pay. (`withholding = withholding_pct * taxable`; `post_tax = taxable - withholding`) |
| `withholding` | Withholding | Tax withheld from the check: the profile's Withholding % of taxable pay, entered on Paycheck → Profiles. |
| `post_tax` | Post-tax | Taxable pay less withholding. The post-tax contributions — Roth 401(k), after-tax 401(k) and ESPP — come out of it, and the rest is net pay. (`net_pay = post_tax - (roth + after_tax + espp)`) |
| `roth_401k` | Roth 401(k) | Roth retirement savings: the profile's Roth 401(k) % of gross, entered on Paycheck → Profiles. It comes out of post-tax pay. ("measured against GROSS", out of post-tax) |
| `after_tax_401k` | After-tax 401(k) | After-tax retirement savings: the profile's After-tax 401(k) % of gross, entered on Paycheck → Profiles. It comes out of post-tax pay. |
| `espp` | ESPP | Savings toward ESPP share purchases: the profile's ESPP % of gross, entered on Paycheck → Profiles. It comes out of post-tax pay. |
| `net_pay` | Net pay | What lands in the account from one check — the breakdown's authoritative last line. It is post-tax pay less the post-tax contributions. (StatTile hint, `PaycheckPage.tsx` 221) |

**Notes:** Gross, Taxable and Post-tax each carry the page's own rounding sentence, because the flows out of them are display-rounded lines that can sum a cent off. The sentence is verbatim from `PaycheckPage.tsx` 111-113: "Each line is rounded for display out of a full-precision chain, so they can disagree with the net by a cent — the net is the authoritative figure."

### 2.2 Overview — "Money flow — {year}" (`moneyFlowOptions.ts`)

Income and taxes are the server's tax-engine figures; the right-hand side covers the matched months (`money_flow.py`).

| kind | node | description (grounding) |
|---|---|---|
| `salary_and_bonus` | Salary & bonus | The year's salary and bonuses, from its tax inputs on Taxes → Inputs. (`SALARY_KEYS`) |
| `salary_person` | Salary — {name} | {name}'s salary and bonuses for the year, from their tax inputs on Taxes → Inputs. (`_salary_by_person`: the same keys per person) |
| `rsu_vests` | RSU vests | The year's RSU income — the Stock/RSUs Sold line of its W-2 income, entered on Taxes → Inputs. (`RSU_KEY = w2_stock_rsus_sold`, shown "Stock/RSUs Sold" in the Other W2 Income card) |
| `espp` | ESPP | The year's ESPP income — the ESPP Sale Component line of its W-2 income, entered on Taxes → Inputs. Capital gains on ESPP shares are not in it; they count in Other income. (`ESPP_KEY = w2_espp_sale_component`; Taxes → Inputs also shows STCG and LTCG lines named "ESPP Sale Component", so the W-2 one is named as such) |
| `investment_income` | Investment income | The year's dividends, interest and capital gains, from its tax inputs on Taxes → Inputs. Capital gains on ESPP shares are not in it; they count in Other income. (`INVESTMENT_KEYS`; the engine's gross adds the two ESPP gain components, `tax_service.py` 854-865) |
| `other_income` | Other income | What is left of gross income once salary and bonus, RSU vests, ESPP and investment income are taken out — such as other 1099 income, the employer's HSA contribution and capital gains on ESPP shares. (`other_income = gross_income - named`, the balancing node; its docstring: other_income_1099, employer HSA, w2_other) |
| `gross_income` | Gross income | The year's gross income — the full figure from its tax inputs (Taxes → Inputs) through the tax engine. The income sources add up to it. (hint 66) |
| `taxes` | Taxes | The year's total tax, every jurisdiction together — the full figure from its tax inputs (Taxes → Inputs) through the tax engine. **Notes:** the tooltip's per-jurisdiction lines ("Federal $…", engine order, NIIT only when present), which the tooltip reads back. |
| `pre_tax_savings` | Pre-tax savings | Pre-tax payroll contributions for the whole year — Traditional 401(k) and HSA, the employer's HSA share included — entered on Taxes → Inputs. (`PRETAX_KEYS`; `inputGroups.ts` 73) |
| `retained_equity` | Retained equity & other | The residual: what is left of gross income after taxes, pre-tax savings and take-home, entered or estimated — ≈ vest shares kept + ESPP contributions + timing between W-2 income and cash. (`retained_equity = gross - taxes - pre_tax - take_home_cash - take_home_pending`; hint 66) |
| `take_home_cash` | Take-home cash | The take-home entered for the year's months on Monthly update → Spending — actual received pay. (`net_pay_sum`; dataSources "Take-home is actual received pay") |
| `take_home_pending` | Est. take-home, {months} | Take-home for the year's months without it entered: an estimate, drawn dashed because it was computed rather than entered. Entering their take-home on Monthly update → Spending replaces it. **Note:** the tooltip's sentence, verbatim with its figures and reasons ("Estimated: the average take-home of the 8 entered months × 4. Sep is still in progress; … Entering them replaces the estimate."), which the tooltip reads back. |
| `refunds` | Refunds & credits | Categories whose refunds outweighed their spending over these months — money that came back, so it helps fund the rest. (the tooltip's sentence, verbatim; the tooltip reads it back) |
| `drawdown` | Drawdown | Covers the overspend: what the months with both take-home and spending entered spent beyond their take-home and refunds. Each category draws on it in proportion to its size. (`saved = take_home_matched + refunds - total_spend`; `fanCents`) |
| `category` | {category} | What went to {category} over the months with both take-home and spending entered, as entered on Monthly update → Spending. (`matched_window` totals: living and tax kinds) |
| `other_spend` | Other | Every living or tax category without a node of its own, added together over the months with both take-home and spending entered. (`fanSlices`' Other bucket) |
| `saved` | Saved | Cash saved over the months with both take-home and spending entered — take-home minus living spend and tax paid — so Saved matches the Year-to-date card's cash saved. (`saved = window.cash_savings`; hint 66; glossary) |
| `take_home_unmatched` | Take-home, spending not entered ({months}) | Take-home entered for months with no spending entered — it joins the spending fan once their spending is entered. (the tooltip's sentence, verbatim; the tooltip reads it back) |

A category is described by its own name, even when it draws under a ' (spending)' suffix.

### 2.3 Spending — "Where {period} went" (`spendingSankeyOptions.ts`)

A month and a year compute Saved and Drawdown differently (the builder's own doc comment), so they say different things. "Year" is `period.window !== undefined`.

| kind | node | month | year |
|---|---|---|---|
| `net_pay` | Net pay | The take-home entered for the month on Monthly update → Spending, fanned out across the month's categories. | The take-home entered on Monthly update → Spending for the months with both take-home and spending entered, fanned out across their categories. |
| `refunds` | Refunds & credits | (never drawn) | Money flow's sentence: Categories whose refunds outweighed their spending over these months — money that came back, so it helps fund the rest. |
| `drawdown` | Drawdown | Covers the overspend: what went to the month's categories beyond its net pay. Each category draws on it in proportion to its size. | Covers the overspend: what the months with both take-home and spending entered spent beyond their take-home and refunds. Each category draws on it in proportion to its size. |
| `category` | {category} | What went to {category} in the month, as entered on Monthly update → Spending. | What went to {category} over the months with both take-home and spending entered, as entered on Monthly update → Spending. |
| `other_spend` | Other | Every category the stacked chart folds into Other, added together for the month. | Every living or tax category the stacked chart folds into Other, added together over the months with both take-home and spending entered. |
| `saved` | Saved | What is left of the month's net pay after every category drawn here. **Note:** Transfers count as spending here, and a category whose refunds outweighed its spending is left out, so this can differ from the month's cash saved. | Cash saved over the months with both take-home and spending entered — take-home minus living spend and tax paid — so Saved matches the Overview's cash saved. |

The month's Saved note is grounded in `buildMonthSlices`, which keeps every kind and drops non-positive cells, and in `saved = netPay - spent`. The year's Saved is `window.saved`, the server's cash saved (hint 733: "its Saved matches the Overview's cash saved: transfers stay out").

**The Other bucket** is told apart from a real category named "Other" by its colour: the period builders give the bucket `ENTITY.other`, a colour no fold entry wears. `MonthSlice` is left unchanged, so the drill-in pie is not touched.

### 2.4 Shares (spec review C5)

`share = { value, of }`: the node's figure over a whole the same chart draws, in the same time window, worked in whole cents by `shareOf` (none for an empty whole or a part outside it). `of` names the whole as drawn: one node's name, or several joined by `wholeName` (' + ', in drawn order). The dialog prints it as given.

| chart | nodes | whole (`of`) | none |
|---|---|---|---|
| Paycheck | every line but Gross | Gross (`'Gross'`) | Gross |
| Spending | every node but a lone source | the sum of the sources as drawn — Net pay, and Refunds & credits and Drawdown when drawn (`'Net pay + Refunds & credits'`) | a lone source (it is the whole) |
| Money flow, the year | the income column; Taxes, Pre-tax savings, Retained equity & other, Take-home cash | Gross income (`'Gross income'`) | Gross income; the estimate |
| Money flow, the matched months | the categories, Other, Saved; Refunds & credits, Drawdown | the sum of the links into the fan, named by the nodes they come from (`'Take-home cash + Refunds & credits + Drawdown'`). When Take-home cash also feeds the terminal, only its matched months fund the fan, and that part is named by those months, parenthesised like the terminal's own name: `'Take-home cash (Jan–May, Jul–Aug)'` | the pay-without-spending terminal |

Partitions the tests hold to one (±0.001): the paycheck's split of Gross and its end lines; spending's sources, and the nodes they fund; money flow's income column, its middle with the estimate's part, and its fan.

## 3. Tasks

- [ ] **Task 1: this plan.** Commit `docs(sankey-copy): the lane plan — …`.
- [ ] **Task 2: pin today's output before any change** (`test(sankey-copy): …`).
  - `src/testing/sankeyCopy.ts`: `withoutCopy` / `geometry`, so a reader sees a series without the copy fields, and `figuresIn`.
  - The three builder test files read through `geometry`. On today's code that is a no-op, so every existing `toEqual` pin keeps passing, and after the change the same pins prove deep-equality once the copy is stripped.
  - Full-drawing pins: every node's name, value, depth and itemStyle, and every link, on one fixture per builder (and per mode). Colours are written with the registry constants, never hexes.
  - Money flow's tooltip text for every node it explains, as literal strings captured from today's code:
    - Taxes, with NIIT and without it;
    - the estimate: with reasons, with no clock, before tracking (digits in the reason), the legacy count-named node, and the singular "1 entered month";
    - the terminal and Refunds & credits;
    - a plain node and an edge, as controls.
  - Run them; all pass on today's code.
- [ ] **Task 3: the vocabulary** (`feat(sankey-copy): …`).
  - Failing tests in `sankey.test.ts` for `linkDescription` / `describeLinks`: the template, the target's description appended, a target without one, and links that come back as new objects with every other field kept.
  - Then add the optional fields to `SankeyNode` and `SankeyLink`, and add the two helpers.
- [ ] **Task 4: paycheck copy.**
  - Failing tests: every node of the full fixture and the Roth fixture has `kind` (= its payload key) and a non-empty `description`; the exact sentence per kind; the rounding note on the three stages only; every link's sentence; no figure; only the copy keys are added; the tooltip output is unchanged.
  - Then the `FLOW_NODES` rows gain `description` (and `notes`), the node map copies them, and `describeLinks` runs.
- [ ] **Task 5: spending copy.**
  - Failing tests: month (surplus, deficit, zero net pay), year (window with refunds, deficit year), and the collision fixture; month and year words per kind; the bucket against a real "Other"; the original category name in the sentence; and the truth of the month note (a transfer counts and a net refund is left out, against the same matrix's cash saved).
  - Then the builder.
- [ ] **Task 6: money flow copy, and the tooltip reads it.**
  - Failing tests: every branch fixture has kind and description on every node and link; the exact words per kind; the Taxes notes equal the jurisdiction lines; the estimate's note; the original category name; and the tooltip strings read the node fields (Task 2's pins stay green).
  - Then the builder: `SOURCES` / `salaryNodes` / the middle column / the pushes / `fanSlices` gain the fields, the tooltip's words come from the node, and `describeLinks` runs.
- [ ] **Task 6b: shares (spec review C5).** `share?: { value, of }` on `SankeyNode`, with `shareOf` and `wholeName` in `sankey.ts` (failing tests first). Then each builder sets it from its drawn figures per §2.4, one commit per builder, tests holding every share to 0..1, its partitions to one, and its `of` to drawn names.
- [ ] **Task 7: verification.**
  - The four builder test files, plus the conformance and selection tests, per file.
  - One full `npx vitest run --maxWorkers=2`.
  - `tsc -p tsconfig.app.json --noEmit` and `tsc -p tsconfig.node.json --noEmit`.
  - eslint on the touched files.

## 4. Files

- `src/charts/sankey.ts`, `src/charts/sankey.test.ts`
- `src/components/paycheck/paycheckSankeyOptions.ts` (+ `.test.ts`)
- `src/components/spending/spendingSankeyOptions.ts` (+ `.test.ts`)
- `src/components/overview/moneyFlowOptions.ts` (+ `.test.ts`)
- `src/testing/sankeyCopy.ts` (new, test-only helpers)

## 5. Notes for lane F2 and the reviewers

- Every node of the three charts carries `kind` and `description`, and every link carries `description`. Notes appear on: paycheck Gross, Taxable and Post-tax; Money flow's Taxes and estimate; Spending's month Saved.
- `share` is set where §2.4 says, and nowhere else: a node without one has no honest whole in its chart (a whole itself, an estimate, the terminal). Copy it verbatim; never work one out.
- A node's `notes` are plain strings, and two of them carry figures: the jurisdiction lines and the estimate's counts. They are the same strings the tooltip prints, so no dialog figure can differ from the tooltip (§3.4).
- The Money flow tooltip still prints `Refunds & credits` unescaped, as today. Escaping it would change bytes, and the rule here is byte-identity.
- The tooltip's Taxes case now reads the drawn node's notes. A Taxes node that is not drawn (a total under half a cent) prints no jurisdiction lines; ECharts never shows a tooltip for an undrawn node.
