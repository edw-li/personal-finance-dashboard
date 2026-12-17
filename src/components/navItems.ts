import {
  Banknote,
  BookOpen,
  Briefcase,
  CalendarCheck,
  CalendarDays,
  CreditCard,
  LayoutDashboard,
  LineChart,
  PiggyBank,
  Plug,
  Receipt,
  Settings,
  Telescope,
  TrendingUp,
  Wallet,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

export interface NavItem {
  to: string
  label: string
  icon: LucideIcon
  /** Palette aliases: what people type when they mean this page (2026-09-03 shell spec §9). */
  keywords: string[]
}

export interface NavSection {
  /** null = ungrouped (the top pair, and the utility tail at the bottom: Guide, Connections, Settings). */
  heading: string | null
  items: NavItem[]
}

// The sidebar's shape AND the app's route registry: the title hook and the command
// palette both walk NAV_ITEMS, so a destination added here gets its document title and
// its palette entry for free (2026-08-25 polish §2/§7/§9). Labels are sentence case
// ("Net worth", not "Net Worth"); ESPP is an initialism, not a casing exception.
// `keywords` are the palette's aliases — the words a reader types when the label is not
// what comes to mind ("rsu" for Comp, "401k" for Net worth).
export const NAV_SECTIONS: NavSection[] = [
  {
    heading: null,
    items: [
      { to: '/', label: 'Overview', icon: LayoutDashboard, keywords: ['home', 'dashboard', 'summary'] },
      {
        to: '/update',
        label: 'Monthly update',
        icon: CalendarCheck,
        keywords: ['wizard', 'enter', 'balances', 'month'],
      },
    ],
  },
  {
    heading: 'Tracking',
    // Stocks then flows, matching Overview's tile/chart order (2026-08-31 audit): the
    // wealth pair (Net worth, Portfolio) reads before the flow pair (Spending, Credit cards).
    items: [
      {
        to: '/net-worth',
        label: 'Net worth',
        icon: TrendingUp,
        keywords: ['401k', 'accounts', 'balance', 'liabilities', 'assets'],
      },
      {
        to: '/portfolio',
        label: 'Portfolio',
        icon: LineChart,
        keywords: ['stocks', 'holdings', 'dividends', 'prices', 'refresh', 'shares'],
      },
      {
        to: '/spending',
        label: 'Spending',
        icon: Wallet,
        keywords: ['budget', 'categories', 'savings', 'expenses'],
      },
      {
        to: '/credit-cards',
        label: 'Credit cards',
        icon: CreditCard,
        keywords: ['rewards', 'cards', 'points', 'miles', 'fees'],
      },
    ],
  },
  {
    heading: 'Income',
    items: [
      {
        to: '/paycheck',
        label: 'Paycheck',
        icon: Banknote,
        keywords: ['salary', 'net pay', 'withholding', 'contributions', 'hsa'],
      },
      {
        to: '/comp',
        label: 'Comp',
        icon: Briefcase,
        // No 'statement': as an alias it would tie "state" with Taxes' 'state tax' (14 each, the
        // most any alias hit of five letters scores), and a tie goes to sidebar order — Comp.
        // "statement" still finds the guide's comp-review how-tos ("Copy the statement in").
        keywords: ['rsu', 'vest', 'vesting', 'grant', 'equity', 'tc', 'focal', 'review', 'raise', 'promotion', 'special'],
      },
      {
        to: '/espp',
        label: 'ESPP',
        icon: PiggyBank,
        keywords: ['lots', 'purchase', 'offering', 'discount'],
      },
    ],
  },
  {
    heading: 'Planning',
    items: [
      {
        to: '/taxes',
        label: 'Taxes',
        icon: Receipt,
        keywords: ['what-if', 'brackets', 'withholding', 'refund', 'irs', 'filing', 'state tax'],
      },
      {
        to: '/projection',
        label: 'Projection',
        icon: Telescope,
        keywords: ['fire', 'retire', 'forecast', 'monte carlo', 'fi'],
      },
      {
        to: '/calendar',
        label: 'Calendar',
        icon: CalendarDays,
        keywords: ['payday', 'deadline', 'events', 'ics', 'schedule'],
      },
    ],
  },
  {
    heading: null,
    items: [
      // The guide sits with Settings in the utility tail (2026-09-14 guide spec §2.1): help
      // beside preferences is where readers look for it, and the top pair stays the two
      // destinations every visit starts from. BookOpen, not Info (already two meanings) and
      // not CircleHelp (reserved for the metric-inspector trigger).
      {
        to: '/guide',
        label: 'Guide',
        icon: BookOpen,
        keywords: ['help', 'how to', 'how do i', 'tutorial', 'manual', 'onboarding', 'docs', 'getting started', 'shortcuts', 'keyboard'],
      },
      // Connections sits beside Settings, not inside it (2026-12-17, user request): linked logins
      // need the reader back every few weeks, where everything on Settings is set once, and the
      // sidebar's mark says so from every page (shell/navTasks). Settings stays last.
      {
        to: '/connections',
        label: 'Connections',
        icon: Plug,
        keywords: ['account connections', 'plaid', 'snaptrade', 'link bank', 'bank login', 'sync balances', 'reconnect'],
      },
      { to: '/settings', label: 'Settings', icon: Settings, keywords: ['preferences', 'options'] },
    ],
  },
]

export const NAV_ITEMS: NavItem[] = NAV_SECTIONS.flatMap((section) => section.items)
