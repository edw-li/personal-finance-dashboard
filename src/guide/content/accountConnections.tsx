import { Link } from 'react-router-dom'
import type { GuideCard } from '../types'

// Reference card: Account connections (2026-12-17 account connections spec §11.7) — what it does, how
// to add a login, what the Monthly update's marks mean and what stays typed. Read off the card itself
// (src/components/settings/ConnectionsCard.tsx and connections/): every **label** is its on-screen text.

const WHERE = 'Settings → Integrations → Account connections'
const TO = '/settings?section=integrations#connections'

export const CONNECTIONS_REFERENCE_CARD: GuideCard = {
  id: 'ref-account-connections',
  title: 'Account connections',
  purpose:
    'Links the dashboard to your banks and brokerages, so the 1st of each month arrives filled in for you to review instead of typed.',
  keywords: ['plaid', 'snaptrade', 'link bank', 'bank sync', 'automatic balances', 'connections', 'linked accounts'],
  tasks: [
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
        'Tick **Stored as negative** for a card or loan the provider reports as a positive amount owed.',
      ],
      to: TO,
      watch: ['Nothing is chosen for you, even when names match: a wrong guess writes money into the wrong row.'],
      keywords: ['map account', 'split 401k', 'match account'],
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
        'Back from SnapTrade the card looks for new logins itself; **Check for new logins** does it by hand.',
      ],
      to: TO,
      watch: ['SnapTrade logins lapse every few weeks; bank consents end about once a year.'],
      keywords: ['sign in again', 'expired login', 'consent'],
    },
    {
      id: 'connections-recording',
      title: 'Let the 1st record itself',
      where: WHERE,
      steps: [
        'Leave **Record each month’s balances on the 1st** on to have the month filled from what was read.',
        'You still review and confirm the month in the Monthly update.',
        'Press **Read balances now** to read every login outside the daily read.',
      ],
      to: TO,
      watch: ['A month you typed in or closed is never changed.'],
      keywords: ['automatic recording', 'auto record', 'read now'],
    },
  ],
  watch: [
    'The dashboard never sees a bank password: you type it into Plaid’s or SnapTrade’s own page.',
    'Each figure on the card is the provider’s, as read; none is worked out in the browser.',
  ],
  body: (
    <>
      <p className="guide-body">
        Once a day the dashboard reads each linked account’s balance. On the 1st it can record the month itself: read
        values where a link exists, an estimate for retirement-plan rows split by source, a rule where you set one, and
        last month’s value for the rest. The Monthly update then opens on those values for you to check and confirm.
      </p>
      <p className="guide-body">
        In the Monthly update, a quiet mark beside an account says where its value came from: read from a linked
        account on a date, estimated from a plan total and your paycheck, or set by a rule. The mark goes as soon as
        you type a different amount, and comes back if you type the same one again.
      </p>
      <p className="guide-body">
        What stays typed: a card no free service can read, an account a provider does not list, and anything you
        ignore. The card’s table lists every account and how it updates — open it from{' '}
        <Link to={TO}>Settings → Integrations → Account connections</Link>.
      </p>
      <p className="guide-body">
        Not set up on this server? Plaid needs PLAID_CLIENT_ID and PLAID_SECRET in the server’s environment, and
        SnapTrade needs SNAPTRADE_CLIENT_ID and SNAPTRADE_CONSUMER_KEY.
      </p>
    </>
  ),
  searchText:
    'Read from a linked account Estimated By rule marks Monthly update stays typed Plaid SnapTrade lifetime logins reconnect',
}
