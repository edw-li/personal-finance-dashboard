import { Link } from 'react-router-dom'
import type { GuideCard } from '../types'

// Page card: Connections (2026-12-17 account connections spec §11.7) — what it does, how to add a
// login, what the Monthly update's marks mean and what stays typed; since spending from
// transactions (2026-12-17 spec §13.3), the Spending card and the second recording switch; since portfolio
// positions (2026-12-18 spec §11), the Portfolio column, whose task lives on the Portfolio card. Read off the page itself
// (src/pages/ConnectionsPage.tsx and components/settings/connections/): every **label** is its
// on-screen text. It sits in the Pages chapter between Calendar and Settings, the sidebar's order.

const WHERE = 'Connections'
const TO = '/connections'

export const CONNECTIONS_PAGE_CARD: GuideCard = {
  id: 'page-connections',
  title: 'Connections',
  purpose:
    'Links the dashboard to your banks and brokerages, so each month’s balances and spending arrive filled in for you to review instead of typed, and Portfolio’s holdings stay up to date.',
  to: TO,
  keywords: ['plaid', 'snaptrade', 'link bank', 'bank sync', 'automatic balances', 'account connections', 'linked accounts', 'portfolio holdings'],
  tasks: [
    {
      id: 'connections-attention',
      title: 'See what needs you',
      where: WHERE,
      steps: [
        'A count beside **Connections** in the sidebar says how many things need you on this page.',
        'The summary links to account coverage, spending and the recording dates. Transactions waiting for a category have their own count.',
        '**Needs attention** lists issues below the summary, including failed reads and expiring consents.',
        'If a login needs a new sign-in, follow the link in the notice to its row. The sidebar count clears when the list is empty.',
      ],
      to: TO,
      keywords: ['needs attention', 'sidebar count', 'stale login'],
    },
    {
      id: 'connections-add-login',
      title: 'Add a login',
      where: WHERE,
      steps: [
        'Press **Add a login** and pick a bank or card, an investment account SnapTrade lacks, or a brokerage or plan.',
        'Read the line under each choice first: a Plaid login is one of ten for good, and SnapTrade uses none.',
        'Pick **Whose login** and press **Continue**, then sign in on the provider’s own window or page.',
        'A second login at the same bank asks before it goes ahead, because it uses another Plaid login.',
      ],
      to: TO,
      watch: [
        'Use a desktop browser: linking from a phone browser is not supported.',
        'Removing a Plaid login never gives its slot back.',
      ],
      keywords: ['link a bank', 'connect account', 'plaid login'],
    },
    {
      id: 'connections-fills',
      title: 'Choose what each account fills',
      where: WHERE,
      steps: [
        'Under each login, pick the dashboard account each of its accounts fills. New ones start on **Nothing yet**.',
        'Pick **Ignore this account** for one you do not track.',
        'For a plan total held by source, pick **Split across accounts…** and name each account and what goes in.',
        'For one brokerage stock-plan account that fills two rows, pick **Split by ESPP shares…** and name the ESPP account and the other one.',
        'For a brokerage account with one holding kept in its own row, pick **Split by a holding…**, choose the holding and name both accounts.',
        'Tick **Stored as negative** for a card or loan the provider reports as a positive amount owed.',
      ],
      to: TO,
      watch: [
        'Nothing is chosen for you, even when names match: a wrong guess writes money into the wrong row.',
        'A split by ESPP shares needs the ESPP ticker set in Settings and your ESPP lots kept current: mark a lot sold when you sell it.',
      ],
      keywords: ['map account', 'split 401k', 'match account', 'split by espp shares', 'stock plan account', 'split by a holding', 'treasury fund', 'margin'],
    },
    {
      id: 'connections-rules',
      title: 'Set how an unlinked account updates',
      where: `${WHERE} → How each account updates`,
      steps: [
        'Open the menu on a typed account’s row.',
        '**Keep it the same each month** carries last month’s value forward.',
        '**Change it by an amount each month…** adds a signed amount: a minus for one that goes down.',
        '**Type it each month** puts it back in your hands.',
      ],
      to: TO,
      keywords: ['carry forward', 'monthly step', 'rule'],
    },
    {
      id: 'connections-reconnect',
      title: 'Reconnect a login',
      where: WHERE,
      steps: [
        'A login that needs you to sign in again says so and shows **Reconnect** on its row.',
        'Reconnecting never spends a Plaid login.',
        'Back from SnapTrade the page looks for new logins itself; **Check for new logins**, in the title row’s menu, does it by hand.',
      ],
      to: TO,
      watch: ['SnapTrade logins lapse every few weeks; bank consents end about once a year.'],
      keywords: ['sign in again', 'expired login', 'consent'],
    },
    {
      id: 'connections-spending',
      title: 'Choose what counts as spending',
      where: `${WHERE} → Spending`,
      steps: [
        'Tick **Counts as spending** where purchases are spending. Cards, checking, cash management, prepaid and PayPal accounts start ticked.',
        'Open **How Plaid’s categories become yours** and send each of Plaid’s categories to one of yours, **Take-home pay**, **Not counted** or **Ask me each time**.',
        '**Suggested** marks a line the dashboard matched for you; it goes once you choose, even the same category.',
        '**Your rules** lists the rules you made with **Always** and how many each places; **Remove** one from its row’s menu.',
        'Open **How it compares with what you entered** for up to six months. Your entry sits above the transaction amount. Gaps over $1 appear below.',
        'The summary and the Spending card both show how many transactions need a category. **Place them →** opens the newest month with transactions waiting for you.',
      ],
      to: TO,
      watch: [
        'An account that does not count keeps its transactions, but they are neither listed nor counted until you tick it.',
        'An account also linked through another login is counted once, from that one; the note under it says so.',
        'An authorised user’s card has its own number, so it is never matched to the main card: untick one of the two.',
        'Transfers between your accounts, card payments and money in that is not pay are not spending.',
      ],
      keywords: ['transactions', 'spending categories', 'category list', 'rules', 'counts as spending', 'compare'],
    },
    {
      id: 'connections-recording',
      title: 'Let the 1st and the 5th record themselves',
      where: `${WHERE} → Recording`,
      steps: [
        'Turn on **Record each month’s balances** to fill the month on the 1st from the latest readings.',
        'Turn on **Record each month’s spending** to fill last month’s spending and take-home from your transactions on the 5th.',
        'Each switch works alone; you still review and confirm the month in the Monthly update.',
        'Press **Read balances now** to read every login outside the daily read.',
      ],
      to: TO,
      watch: [
        'A month you typed in or closed is never changed.',
        'Spending is recorded for last month only, from the 5th through the 15th, once every login is caught up.',
        'A recorded month reads as partly entered until you save it or confirm it is complete.',
      ],
      keywords: ['automatic recording', 'auto record', 'read now', 'record spending'],
    },
  ],
  watch: [
    'The dashboard never sees a bank password: you type it into Plaid’s or SnapTrade’s own page.',
    'Each balance on the page is the provider’s, as read; none is worked out in the browser.',
    'The **Portfolio** column, beside what each account fills, is separate: it keeps a Portfolio account’s holdings up to date.',
  ],
  body: (
    <>
      <p className="guide-body">
        Once a day the dashboard reads each linked account’s balance. On the 1st it can record the month itself: read
        values where a link exists, an estimate for retirement-plan rows split by source, a rule where you set one, and
        last month’s value for the rest. The Monthly update then opens on those values for you to check and confirm.
      </p>
      <p className="guide-body">
        A stock-plan account at a brokerage can hold two things the dashboard keeps in two rows: shares bought
        through the ESPP, and everything else. Split by ESPP shares fills both from its one total. The ESPP row gets
        your unsold ESPP lots’ shares at the share price the brokerage reports; the other row gets the rest, cash
        included, so the two add up to the total. It is a reading, not an estimate. It needs the ESPP ticker set in
        Settings and your lots kept current, and the share count is read with the daily balances.
      </p>
      <p className="guide-body">
        A brokerage account can also hold one position you keep in a row of its own, such as a treasury fund you
        use as savings. Split by a holding fills that row with the holding’s value at the price the brokerage
        reports, and another row with the rest of the account, so the two add up to the total. Tick the box to take
        what is borrowed on margin out of the holding’s row. Pick it from what the account fills on its login’s
        row; the holdings are read with the daily balances.
      </p>
      <p className="guide-body">
        The Portfolio column is separate from what an account fills. In it a brokerage account keeps a
        Portfolio account’s holdings up to date: after a preview you confirm once, every daily read sets each
        holding’s shares and the average cost the brokerage reports. See{' '}
        <Link to="/guide?section=pages#portfolio-keep-up-to-date">keeping a brokerage account’s holdings up to
        date</Link> on the Portfolio card.
      </p>
      <p className="guide-body">
        In the Monthly update, a quiet mark beside an account says where its value came from: read from a linked
        account on a date, estimated from a plan total and your paycheck, or set by a rule. The mark goes as soon as
        you type a different amount, and comes back if you type the same one again.
      </p>
      <p className="guide-body">
        The daily read also takes the posted transactions of each linked bank and card login and puts each one in
        your categories: your own choice first, then your rules, then the list that turns Plaid’s categories into
        yours. What none of them can place waits for you. On the 5th the dashboard can fill in last month’s spending
        and take-home from them; you still confirm the month.
      </p>
      <p className="guide-body">
        What stays typed: a card no free service can read, an account a provider does not list, cash, and anything
        you ignore. The page’s second card lists every account and how it updates — open{' '}
        <Link to={TO}>Connections</Link>, between Guide and Settings in the sidebar.
      </p>
      <p className="guide-body">
        Not set up on this server? Plaid needs PLAID_CLIENT_ID and PLAID_SECRET in the server’s environment, and
        SnapTrade needs SNAPTRADE_CLIENT_ID and SNAPTRADE_CONSUMER_KEY.
      </p>
    </>
  ),
  searchText:
    'Read from a linked account Estimated By rule marks Monthly update stays typed Plaid SnapTrade lifetime logins reconnect needs attention transactions spending categories rules take-home the 5th Portfolio column holdings positions',
}
