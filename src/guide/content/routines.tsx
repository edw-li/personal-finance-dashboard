import { Link } from 'react-router-dom'
import type { GuideCard } from '../types'

// Chapter: Routines (2026-09-14 guide spec §5.1) — routine-monthly (to: '/update', so this
// card is the wizard's home for the completeness fence), routine-tax-season, routine-comp-review
// (2026-12-06 comp review spec §9), routine-health.
export const ROUTINE_CARDS: GuideCard[] = [
  {
    id: 'routine-monthly',
    title: 'The monthly update',
    purpose:
      'Two parts on their own schedule — the 1st’s balances, and the ended month’s spending and take-home once it has posted — then an explicit close for that month.',
    to: '/update',
    keywords: ['monthly update', 'wizard', 'enter balances', 'month end', 'ritual', 'what is due', 'provisional'],
    // The two-part routine (2026-09-23 spec §M7): balances on the 1st, the month just ended once it
    // has posted, each saved on its own.
    body: (
      <p className="guide-body">
        Two parts on their own schedule. On the 1st, record that day’s balances. Once the month just ended has
        posted — usually a few days later — enter its spending and take-home, then review and close it. Saving
        one part never touches the other; balances recorded early stay provisional until you save them again on
        or after their date. The reminder day on{' '}
        <Link to="/settings?section=integrations#calendar">Settings → Integrations → Calendar feed</Link> puts a
        Monthly update event on any calendar subscribed to the feed.
      </p>
    ),
    tasks: [
      {
        id: 'update-whats-due',
        title: 'Open what is due',
        where: 'Monthly update',
        steps: [
          'Open **Monthly update** — it lands on the first part that is due, balances first.',
          'The strip at the top names every due part; press one to open it.',
        ],
        to: '/update',
        watch: [
          'A part turns amber once overdue — by default, balances from the 7th and the ended month’s spending and take-home from the 16th; both move with the reminder day.',
          'With nothing due, the strip says when the next balances fall due.',
        ],
        keywords: ['what is due', 'due', 'overdue', 'reminder'],
      },
      {
        id: 'update-balances',
        title: 'Record the 1st’s balances',
        where: 'Monthly update → Balances',
        steps: [
          'Check each balance on the 1st against its source and **Δ since <Date>**. Select an amount to correct just that month, then choose **Apply to draft**.',
          'Enter card and loan balances as negative numbers — a positive one offers **Flip sign**.',
          'Edit the indented components to update their parent total.',
          'For several corrections, choose **Edit all**. You can paste a spreadsheet column into the first cell you want filled.',
          'Use **Add a note** or the **Notes** field for context.',
          'Press **Save <Date> balances** to record changes. If the amounts are already saved, continue to spending.',
        ],
        to: '/update?step=balances',
        watch: [
          'The step shows the recording date for automatic balances. Check carried amounts against your statements.',
          'Balances saved before their date stay provisional; from their date on, **Confirm <Date> balances** makes them final.',
          'Saving balances never touches the month’s spending or take-home.',
          'Linked accounts arrive filled from their readings, marked **Read <Date>**, **Estimated** or **By rule** beside the name; the mark goes while the box holds another amount.',
          'On balances already recorded, **Use the readings** fills the accounts with a newer reading — it saves nothing by itself.',
          'With two or more people, **Jump to** in the table’s sticky bar moves to a person or **Joint** and marks whose balances are on screen.',
        ],
        keywords: ['balances', 'account balance', 'net worth entry', 'liability', 'confirm balances', 'provisional'],
      },
      {
        id: 'update-spending',
        title: 'Enter last month’s spending and take-home',
        where: 'Monthly update → Spending',
        steps: [
          'Once the month has ended and its charges have posted, open its **Spending** step.',
          'With linked accounts, check the amounts and their sources. Choose a count such as “31 transactions” to see the purchases.',
          'Press **Review transactions** to see the month’s list, place what still needs a category, and **Add a transaction** for cash or an unlinked card.',
          'Check each person’s deposits. Select the pay amount to override it for this month. **Household take-home** adds the amounts automatically.',
          'Select an amount to correct a category total and choose **Apply to draft**. Use **Edit all** to work across categories.',
          'Press **Save <Month> spending** — or, for a month that really spent nothing, tick **Confirm remaining categories as $0** first.',
        ],
        to: '/update?step=spending',
        watch: [
          'The line above the table says how many transactions on how many accounts the figures come from, and how many still need a category.',
          'A correction to the total leaves the transactions intact. You can still open their count to review them.',
          'On a month filled from transactions, placing one moves the boxes you have not typed in; a box you typed in keeps your figure.',
          'With two or more people, take-home fills only once every pay deposit has a person.',
          'On a month you typed yourself, “3 categories differ from your transactions.” offers **Use the transactions**: it fills the boxes you have not typed in and saves nothing.',
          'A month recorded on the 5th says “Recorded automatically on Dec 5 from your transactions.” It is still yours to save or confirm.',
          'Once you start a breakdown, enter an amount for everyone, including 0 for no take-home. Leave everyone blank if take-home is not recorded.',
          'Older months keep their saved household total until you replace it with individual amounts; no historical breakdown is guessed.',
          'A category left at its 0.00 seed is skipped, not recorded as a zero.',
          'Saving spending never creates or changes the month’s balances.',
          'A charge that posts later is a plain edit — change the figure and save again.',
          'A budgeted category shows its budget in the **Budget** column, red with ▲ when over — advisory, never a block.',
        ],
        keywords: ['spending', 'take-home', 'net pay', 'categories', 'zero month', 'late charge', 'transactions', 'review transactions', 'use the transactions', 'recorded automatically'],
      },
      {
        id: 'update-confirm-spending',
        title: 'Confirm last month’s spending is complete',
        where: 'Monthly update → Spending',
        steps: [
          'Spending saved while its month was running stays partly entered once the month ends.',
          'Add anything that has posted since and save — or, if nothing has, press **Confirm <Month> spending is complete**.',
        ],
        to: '/update?step=spending',
        watch: [
          'Until then the month stays out of budget suggestions, and its charts draw it as partly entered.',
          'A take-home saved on its own never completes the month’s spending.',
          'A month the dashboard recorded from your transactions is partly entered too; only you confirm it.',
        ],
        keywords: ['partial month', 'confirm spending', 'rent', 'spending complete'],
      },
      {
        id: 'update-close',
        title: 'Review and close the month',
        where: 'Monthly update → Review',
        steps: [
          'Review the month’s spending and take-home. Compare balances from the first of the month to the first of the next.',
          'Check the boxes for balances, spending and household take-home. The progress bar shows how many you’ve checked.',
          'For the current month, check the fourth box once the figures are final.',
          'Press **Save and close <Month>** — or **Save progress**, which writes only the parts you changed.',
          'Change a figure afterwards and its tick clears — the month reads **Changed since review**.',
        ],
        to: '/update?step=review',
        watch: [
          'Close stays off until the month has balances, spending and a take-home — and while its balances are provisional.',
          'The receipt counts rows added, changed and unchanged per part, and the categories left blank.',
          'After a close, Undo reverses the entire save, including any edits made with it. You can also use Activity.',
        ],
        keywords: ['close month', 'complete month', 'confirmations', 'needs review', 'save progress', 'receipt', 'undo save'],
      },
      {
        id: 'update-early-balances',
        title: 'Record next month’s balances early',
        where: 'Monthly update',
        steps: [
          'Optional: press **Record <Date> balances early** beside the months.',
          'Save them as usual — they stay provisional until you save them again on or after their date.',
        ],
        to: '/update',
        watch: ['Only next month opens early; its spending waits until the month begins.'],
        keywords: ['early balances', 'provisional', 'next month'],
      },
      {
        id: 'update-after',
        title: 'After the update',
        where: 'Overview · Spending · Net worth',
        steps: [
          'Open **Overview** and clear the **Needs attention** list — each line links to its fix.',
          'On **Spending**, the **What changed** card names the categories behind the month.',
          'On **Net worth**, **What moved** does the same for accounts and groups.',
        ],
        to: '/',
        keywords: ['after update', 'check', 'what changed'],
      },
    ],
    more: [
      {
        id: 'update-pick-month',
        title: 'Pick the month',
        where: 'Monthly update',
        steps: ['Click a month chip in the scope row, or a part in the strip at the top.'],
        to: '/update',
        watch: [
          'A chip’s left half is the month’s balances and its right half its spending — hollow until entered.',
          'The step you were on survives a month switch.',
          'Only next month opens ahead of time, and only for its balances.',
        ],
        keywords: ['which month', 'ribbon', 'month chip'],
      },
      {
        id: 'update-historical-close',
        title: 'Close several past months at once',
        where: 'Monthly update → Review → Review historical months',
        steps: [
          'Press **Load history**.',
          'Tick the months to close, or **Select all eligible** for one year.',
          'Tick the confirmation under the list.',
          'Press **Close selected months**.',
        ],
        to: '/update?step=review',
        watch: ['A month missing a feed cannot be ticked — its row names the feed it lacks.'],
        keywords: ['batch close', 'history', 'unreviewed'],
      },
      {
        id: 'update-delete-part',
        title: 'Delete a month’s balances or its spending',
        where: 'Monthly update → Balances · Spending',
        steps: [
          'Open the ⋯ menu beside the step’s heading — **Actions for <Date> balances** or **Actions for <Month> spending & take-home**.',
          'Type the month as YYYY-MM, then press **Delete <Date> balances** or **Delete <Month> spending & take-home**.',
          'Undo from the toast, or later from **Activity**.',
        ],
        to: '/update?step=balances',
        watch: [
          'Each delete removes one part — the month’s other part stays.',
          'The menu is offered only on a part that was saved.',
        ],
        keywords: ['delete month', 'remove month', 'delete balances', 'delete spending'],
      },
      {
        id: 'update-clear-take-home',
        title: 'Clear a saved take-home',
        where: 'Monthly update → Spending',
        steps: [
          'Select the pay amount or **Edit all**. Clear each person’s pay. For an older total with no breakdown, use **Clear saved take-home**.',
          'Press **Save <Month> spending** — the month’s cashflow row is deleted and the receipt says take-home was cleared.',
        ],
        to: '/update?step=spending',
        keywords: ['remove take-home', 'clear net pay'],
      },
      {
        id: 'update-paste',
        title: 'Paste from a spreadsheet',
        where: 'Monthly update → Balances · Spending',
        steps: [
          'If the amounts are in review mode, choose **Edit all**. Copy one column of numbers, click the first cell to fill, then paste.',
          'Or copy two columns — name, then value — and paste anywhere.',
        ],
        to: '/update',
        watch: [
          'A one-column paste fills downward in table order from the cell you clicked.',
          'A two-column paste matches rows by name; an unmatched name is listed, never guessed.',
          'An empty pasted cell skips its target instead of blanking it, and the status line counts what landed.',
        ],
        keywords: ['paste', 'spreadsheet', 'clipboard'],
      },
      {
        id: 'update-phantom',
        title: 'Repair a month saved with no spending',
        where: 'Monthly update → Spending',
        steps: [
          'Enter the month’s real spending, then save.',
          'Or press **Delete the empty month** to drop the zero rows.',
        ],
        to: '/update?step=spending',
        watch: [
          'A month whose spending is all zeros with no take-home opens with a repair banner.',
          'Deleting keeps the month’s balances — only the zero spending rows go.',
        ],
        keywords: ['phantom month', 'zero month', 'repair'],
      },
      {
        id: 'update-drafts',
        title: 'Recover unsaved entries',
        where: 'Monthly update',
        steps: [
          'Reopen the month — a banner names the part it restored: its balances, or its spending & take-home.',
          'Keep going and save it, or press **Discard restored balances** or **Discard restored spending**.',
        ],
        to: '/update',
        watch: [
          'Each part keeps its own draft — discarding one leaves the other.',
          'Typing is kept in this browser tab, not on the server.',
          'Discarding returns that part’s boxes to the figures the server holds.',
        ],
        keywords: ['draft', 'unsaved', 'restore entries'],
      },
      {
        id: 'update-conflict',
        title: 'Resolve a save conflict',
        where: 'Monthly update',
        steps: [
          'Press **Reload latest and compare draft** in the banner.',
          'Check your draft against the fresh figures, then save again.',
        ],
        to: '/update',
        watch: ['A save is refused when the month changed on the server while you typed.'],
        keywords: ['conflict', 'save refused', 'stale month'],
      },
    ],
    watch: [
      'Saving progress and closing are different — only a closed month counts toward averages, comparisons and the month other pages open on.',
      'Balances arrive pre-filled from the 1st before, or from a linked account’s reading; spending arrives as 0.00 seeds, and an untouched seed is never written.',
      'A month that really spent nothing needs **Confirm remaining categories as $0** — and that tick is forgotten when you switch months.',
      'Liabilities are entered as negative numbers — a positive card balance inflates net worth.',
      'Unsaved entries live in this browser tab only — another tab, or another browser, sees only what was saved.',
    ],
  },
  {
    id: 'routine-tax-season',
    title: 'Tax season, once a year',
    purpose:
      'Once a year, when the IRS and the Franchise Tax Board publish the figures: a new tax year, its tables, this year’s contribution limits.',
    keywords: ['tax season', 'new year', 'brackets', 'yearly'],
    // The yearly sequence is a numbered rail, not prose (2026-09-15 polish spec §5.2): the
    // eight steps of the ordered list, one task each, read in order — Single's tables before the
    // married clone that copies them, the primary's per-worker tables included (a Single return
    // covers the primary alone, so its tab offers no one else); a spouse's own table goes on the
    // joint tab after its clone, since one saved before it blocks the clone. The filing-status
    // comparison comes after the tables and inputs it prices.
    numbered: true,
    tasks: [
      {
        id: 'season-new-year',
        title: 'Create the year',
        where: 'Taxes → New tax year…',
        steps: [
          '**New tax year…** → type the year → **Create year**.',
          'The Single tables and their deductions & credits arrive as copies of the newest year you have, so every figure still needs this year’s published number.',
        ],
        to: '/taxes',
        watch: ['A year you create starts as Married filing jointly when the marriage date says you were married on its Dec 31, otherwise Single.'],
      },
      {
        id: 'season-tables',
        title: 'Enter the tables',
        where: 'Taxes → Tax tables',
        steps: [
          'Enter or refresh Federal, State, Medicare, Social Security, Disability and Capital gains on the Single tab — a married year’s clone copies it.',
          'Rates go in as percents, thresholds ascend from 0, and no table takes more than twelve rows.',
          'Each status tab opens with its deductions & credits — an empty box offers last year’s figure for the same status.',
        ],
        to: '/taxes?section=tables',
      },
      {
        id: 'season-per-person',
        title: 'Add a per-worker table',
        where: 'Taxes → Tax tables',
        steps: ['An earner on a different plan: on the Single tab, **Add a table for <person>** under Social Security or Disability — a married year’s clone copies it.'],
        to: '/taxes?section=tables',
      },
      {
        id: 'season-clone',
        title: 'Clone for a married year',
        where: 'Taxes → Tax tables',
        // One married tab at a time: opening another tab clears the clone's review badges. Payroll
        // tables are read from the year's own status, so a spouse's goes on the joint tab — after
        // its clone, which a table saved there first would block.
        steps: [
          'A married year: on the empty Married filing jointly tab, press **Clone from <year> single tables**, then edit the tables it badges “review thresholds”.',
          'Social Security and Disability come across verbatim — they are per worker, not per filing status.',
          'Deductions & credits come across too, into a tab that has none: joint figures are normally twice Single’s, and separate ones equal Single’s.',
          'A spouse on a different plan: **Add a table for <person>** on the Married filing jointly tab after its clone — saved before it, a table blocks the clone.',
          'Then clone and review the empty Married filing separately tab the same way — the badges go when another tab opens, so finish each tab before the next.',
          'Separate returns differ from Single in three thresholds: federal 37%, capital gains 20%, Medicare 0.9% (its 2.35% row).',
          'Set each to the published separate figure, about half the joint one.',
        ],
        to: '/taxes?section=tables',
      },
      {
        id: 'season-inputs',
        title: 'Enter the inputs',
        where: 'Taxes → Inputs',
        steps: [
          'The year’s line items, grouped into cards. A line with no box computes itself; a card’s total sits at the bottom.',
          'An **Apply** chip fills a box with its suggestion — a formula’s, or the paycheck profile’s.',
          'Finish with **Save inputs**.',
        ],
        to: '/taxes?section=inputs',
      },
      {
        id: 'season-status',
        title: 'Compare filing statuses, then set the year’s status',
        where: 'Taxes → Filing status',
        steps: [
          'Open **Filing status**: with the tables and inputs in, it prices the year under each status it can use.',
          'Press **Change <year> to <status>** if it recommends another — or **Change…** in the scope row picks another status, confirmed with **Change to <status>**.',
        ],
        to: '/taxes?section=filing',
      },
      {
        id: 'season-limits',
        title: 'Enter this year’s limits',
        where: 'Settings → Planning → Contribution limits',
        steps: ['Pick the year, enter the published caps or press **Clone from <year>**, then **Save limits**.'],
        to: '/settings?section=planning#limits',
        watch: ['The Paycheck pace meters and the sandbox presets need these limits.'],
      },
      {
        id: 'season-owe',
        title: 'Watch Will I owe? through the year',
        where: 'Taxes → Summary → Will I owe?',
        steps: [
          'Open **Will I owe?** through the year.',
          'Its **Apply** chip writes this year’s vest income into the W-2 inputs.',
          '**To close the gap** gives the figure to add on **W-4 line 4c** or **DE 4**.',
        ],
        to: '/taxes?section=summary',
      },
    ],
    watch: [
      'The tab inside Tax tables only says which tables you are editing — the year still computes under the status the scope row names.',
      'With no tables for the year’s filing status every figure reads “—”, never 0, and the card offers **Open Tax tables**.',
      'Married filing separately carries a standing caveat — California is community property, and this calculator does not split community income.',
    ],
  },
  {
    id: 'routine-comp-review',
    title: 'After a comp review',
    purpose:
      'When a review statement arrives: copy it in, read its checks, then the work it sets off — paycheck, ESPP, tax inputs and, once the grants reach your broker, their award IDs and vest dates.',
    keywords: ['comp review', 'raise', 'promotion', 'focal', 'statement', 'total pay', 'special grant', 'new grant'],
    // A numbered rail like tax season's, in the order the work comes (2026-12-06 comp review spec
    // §9): the statement first, the broker last — its grants can take weeks to appear there.
    numbered: true,
    tasks: [
      {
        id: 'review-copy-statement',
        title: 'Copy the statement in',
        where: 'Comp → Manage → Comp reviews',
        steps: [
          'Open Comp → **Manage** and press **Record a comp review**.',
          'Copy the statement top to bottom: **Review name**, **Type**, the base salary, then **Grant date** and **Conversion price**.',
          'Each grant’s **RSUs**, **Target value** and **Vesting**, then the **Statement totals**.',
        ],
        to: '/comp?section=manage',
        watch: ['A statement from before a stock split counts pre-split shares — pick **Pre-split** and give the **Split factor**.'],
      },
      {
        id: 'review-read-checks',
        title: 'Read the checks',
        where: 'Comp → Manage → Comp reviews',
        steps: [
          'Read **Checks** — each line says in words whether the statement and your grants agree.',
          'A difference usually means a missing pre-split **Split factor**, a wrong **Vesting** choice or a grant without a **Grant date**.',
        ],
        to: '/comp?section=manage',
      },
      {
        id: 'review-follow-ups',
        title: 'Save it, then the follow-ups',
        where: 'Comp → Manage → Comp reviews',
        steps: [
          'Press **Save review** — the review and its grants are one save, and the toast’s **Undo** takes them all back.',
          'Then the chips under it: **Add paycheck profile** and **Update ESPP eligible pay**.',
        ],
        to: '/comp?section=manage',
        watch: [
          'The chips appear only where there is work — a paycheck chip needs a new base, an ESPP chip an offering window still open.',
          'A profile already dated the raise day is not added twice: its chip reads **Update paycheck profile** and moves only the salary.',
        ],
      },
      {
        id: 'review-tax-inputs',
        title: 'Update that year’s tax inputs',
        where: 'Taxes → Inputs',
        steps: [
          'Open Taxes → Inputs for the year the raise lands in — **Review <year> tax inputs** under the chips goes there.',
          'Update the salary, the pay periods left and the checkpoint — tax inputs stay manual.',
        ],
        to: '/taxes?section=inputs',
      },
      {
        id: 'review-broker-check',
        title: 'Check the grants at your broker',
        where: 'Comp → Manage → RSU grants',
        steps: [
          'When the grants appear at your broker, press **Edit** on each, add its **Award ID** and compare the vest dates.',
          'If a real date differs from the dashboard’s, press **+ New exception** under **Vest-date exceptions** — the form opens in a dialog.',
        ],
        to: '/comp?section=manage',
        watch: ['Broker dates more than about two years out are placeholders — often the 15th, sometimes a Saturday. They are not real dates.'],
      },
    ],
  },
  {
    id: 'routine-health',
    title: 'Keeping it healthy',
    purpose:
      'A short loop for the weeks between updates: work the lists to empty, keep prices fresh, keep a restore point.',
    keywords: ['health', 'maintenance', 'attention', 'backup'],
    tasks: [
      {
        id: 'health-attention',
        title: 'Work the Needs attention list',
        where: 'Overview → Needs attention',
        steps: [
          'Click a line to land where it is fixed.',
          'Work the list until it reads **No outstanding data checks**.',
        ],
        to: '/',
        watch: [
          'Every line is a condition the data proves — an overdue month, a stale quote, a failed ticker, a stale backup, a missing tax year.',
          'The card never goes away; with nothing outstanding it says so instead.',
        ],
        keywords: ['overdue', 'stale', 'attention'],
      },
      {
        id: 'health-about-number',
        title: 'Check a number that looks wrong',
        where: 'Any headline tile → About this number',
        steps: [
          'Press the receipt icon on the tile to open **About this number**.',
          'Read the definition, the scope, the period, and the months counted or excluded.',
          'Press **Explain this number** to hand that receipt to the assistant.',
        ],
        keywords: ['receipt', 'definition', 'wrong number', 'inspect'],
      },
    ],
    body: (
      <p className="guide-body">
        Also: <Link to="/settings?section=data#health">Data health</Link> lists the server’s failing checks —
        zero-filled months, gaps in the spending history, stale quotes, a backup that is old or unverified —
        each with its fix beside it. On <Link to="/portfolio">Portfolio</Link>, a red chip under the refresh
        line offers <b className="guide-label">Deactivate</b> for a ticker that keeps failing, and{' '}
        <b className="guide-label">Refresh prices</b> re-runs the lookup. Take your own restore point with{' '}
        <b className="guide-label">Snapshot now</b> on{' '}
        <Link to="/settings?section=data#backups">Backups &amp; snapshots</Link> before an import or a large
        edit. <Link to="/settings?section=data#activity">Activity</Link> is the undo of last resort: press a
        row’s Undo once to arm it, once more to run it.
      </p>
    ),
  },
]
