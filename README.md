# Personal Finance Dashboard

A self-hosted, single-user personal finance dashboard — React 19 + TypeScript (Vite), FastAPI
(Python 3.12), PostgreSQL 16, and Nginx, deployed with Docker Compose.
Design details live in [`docs/superpowers/specs/2026-08-12-finance-dashboard-design.md`](docs/superpowers/specs/2026-08-12-finance-dashboard-design.md).

```
Browser ── HTTPS ──[optional: Cloudflare proxy, Part 6]── Nginx container (SPA static + /api proxy, 80/443)
                                                              │
                                                              ▼
                                                      FastAPI container (uvicorn :8000, internal only)
                                                              │ asyncpg (Docker bridge → host)
                                                              ▼
                                                  PostgreSQL 16 on the instance host
                                                              │ nightly cron: pg_dump
                                                              ▼
                                                  OCI Object Storage bucket (backups)
```

This README is the full deployment runbook: OCI Always Free instance bring-up → server
setup → deploy → verify → backups → updates → production data, verification & cutover
(**Part 7**) → troubleshooting. The default setup is accessed directly at the instance's
public IP over HTTPS with a self-signed certificate — no domain needed. Putting a real
domain in front later is **Part 6**, and switching takes minutes (the configs are shared
between both modes).

> **Why not plain HTTP?** Without TLS, your login password and all financial data cross
> the internet in cleartext on every visit. The self-signed cert costs one extra command
> and a one-time browser warning, and everything is encrypted.

## Shell primitives (frontend)

Every page renders through one set of shell primitives in `src/components/shell/`, so the same
grammar answers the same questions everywhere. Design record:
[`docs/superpowers/specs/2026-09-03-shell-grammar-design.md`](docs/superpowers/specs/2026-09-03-shell-grammar-design.md).

- **`PageFrame`** — the title row, the page's actions, an optional subheader, a sticky scope row, and
  the five states a page can be in: loading (ghost skeleton), error with nothing on screen (alert +
  Retry), ready, ready-while-revalidating (dimmed), and ready-behind-a-failure (one "Showing earlier
  data" line). Pages keep their own state and hand the frame a `resource` summary.
- **`ScopeBar` + `useScope`** — scope lives in the URL: `owner=all|<person id>|joint`,
  `range=all|1y|ytd`, `month=YYYY-MM`. A page declares which controls it wants and the bar renders
  only those. Owner and range are remembered across pages in `localStorage` under `finance.scope`;
  month never is, because it means something different on each page that has one.
- **`MonthRibbon`** — twelve month chips with year dividers, a ring on the current month, and two
  halves showing what each month actually holds — its 1st balances on the left (hatched while
  provisional), its spending and take-home on the right (hatched while the month runs, while its
  spending is partly entered or while one of the two is missing) — with a dot on a month whose
  spending is due (amber once overdue), all fed by `GET /coverage`. It ends at the current
  snapshot's month, so early next-month balances are a chip; a view page names its default month
  ("Back to latest balances" on Net worth, "Back to last complete month" on Spending), and **Edit**
  opens the month on screen at the page's step.
- **`Segmented`** — the one "pick one of N" control, in four variants (toggle, tabs, steps, chips)
  with the ARIA each implies.
- **`Feed` / `FeedBanner`** — the same three states one card at a time, for pages that load several
  independent payloads; `FeedBanner` alone is the plain alert for an action that failed.
- **`ThemeProvider`** — Dark (the default), Light or System, plus Comfortable/Compact density, stored
  as `finance.theme` and `finance.density` and stamped on `<html>` before first paint (no dark flash).
  Both palettes live in `src/theme/tokens.ts`, where a test holds every tone to its WCAG contrast
  floor on both backgrounds; charts follow through versioned ECharts themes and an option recolor.
- **Command palette** (Ctrl/Cmd+K, with a sidebar row above the nav) — a registry of pages, Settings
  sections (`/settings#<id>`), actions, and entities loaded on first open (tickers, accounts,
  spending categories, cards).
- **Session** — the bearer token renews itself through `POST /auth/renew` inside its last six hours; a
  password change bumps `users.token_version` and signs every other device out; a 401 remembers the
  page and returns to it after sign-in.
- **`ShellErrorBoundary`** — catches a throw anywhere in the shell, tells a post-deploy chunk failure
  (see 4.4) apart from a real error, and offers Reload plus Copy details (message, stack, route, build
  hash, last `/system/status`).

## Calendar

**/calendar** is the forward engine: every dated thing the household cares about, with the money on
it. Design record:
[`docs/superpowers/specs/2026-09-03-calendar-design.md`](docs/superpowers/specs/2026-09-03-calendar-design.md).

- **Computed on read, never stored.** `GET /calendar?start&end` composes vests, paydays, ESPP dates,
  ex-dividends, tax deadlines, card fee / credit-reset / anniversary events, the monthly-update
  reminder and your own custom events from the same services the owning pages use — so a figure here
  is never a second, staler copy of one on **/comp**, **/paycheck** or **/taxes**. Each event carries
  `amount`, `direction`, `basis` (confirmed / scheduled / estimated) and `items[]`, and the answer
  ends with a `sources[]` health list saying what each generator could and could not see (six cards
  without an `opened_on` produce no card events, and the footer says so).
- **Folded, not repeated.** Four grants vesting on one date are one chip with the total; paydays fold
  across people. Three chips cap a day, the rest become **+N more** opening a day drawer; the grid is
  an ARIA grid with a roving tabindex, and the visible month is `?month=YYYY-MM` (`?view=list`,
  `?add=1&date=` complete the URL grammar). A four-tile cash-flow strip and per-week gutters sum the
  visible month in integer cents.
- **Your edits ride on top.** `PUT /calendar/overrides/{key}` stores only what you typed — done,
  hidden, a note, your own figure — keyed by the event's stable `source:entity_ref:date`. An override
  whose source disappears is silently unmatched, never an error.
- **One ICS builder, two doors.** `GET /calendar/export.ics?start&end` is the "Add to calendar (.ics)"
  download (bearer, 400-day fence); `GET /calendar/feed.ics?token=` is the subscription feed for a
  phone or desktop calendar app — same renderer, stable UIDs, `VALARM` on deadlines, `ETag`/304 on
  re-polls. Set `PUBLIC_URL` so the links inside each event point back at your deploy. Tokens are
  minted, listed and revoked in Settings → **Calendar feed**, which also owns the monthly-update
  reminder day; see **Calendar feed tokens** under Security notes for the credential's posture.
- **Overview "Up next"** ranks the same events — deadlines due within 14 days first, at most one
  payday, five rows — and adds one line for what the next 45 days move in and out.

## Account connections

The Monthly update's balances can be read from the real accounts instead of typed: a daily job reads
every linked login's balances, and on the 1st it records the month itself, marking each figure with
where it came from. You still review and confirm the month; the job never certifies, never closes,
and never changes a month you typed in or closed. Design record:
[`docs/superpowers/specs/2026-12-17-account-connections-design.md`](docs/superpowers/specs/2026-12-17-account-connections-design.md).
Everything is on the **Connections** page, between Guide and Settings in the sidebar; a count beside
it says how many things there need you (a login to sign in to again, one that could not be read).

**Two free services, each with its limit:**

- **Plaid (Trial plan)** — banks and credit cards, and an investment account SnapTrade lacks. **10
  Production logins for the life of the Plaid account; removing a login never gives its slot back.**
  The page counts the slots used here (removed logins included) and says so before each new Plaid
  login; at ten, Plaid linking is switched off. Reconnecting a login never spends a slot.
- **SnapTrade (Personal plan)** — brokerages and retirement plans, so they do not spend Plaid slots.
  Free and read-only. Its connections lapse every few weeks; the page then shows **Needs you to sign in
  again** and **Reconnect** takes you back through SnapTrade's portal.

**Environment variables** (`.env`, passed through `docker-compose.prod.yml`; a blank value is unset,
and a provider without its values is simply absent — the page names what is missing):

| Variable | Meaning |
|---|---|
| `PLAID_CLIENT_ID`, `PLAID_SECRET` | Plaid's client id and **production** secret |
| `PLAID_SANDBOX_SECRET` | Dev only: the sandbox secret (dev reads the sandbox unless `PLAID_ENV` says otherwise) |
| `PLAID_ENV` | `production` or `sandbox`; unset means sandbox in dev and production elsewhere. Sandbox outside dev refuses to boot, so test data never reaches real books |
| `SNAPTRADE_CLIENT_ID`, `SNAPTRADE_CONSUMER_KEY` | The personal SnapTrade key pair |
| `CONNECTIONS_KEY` | Optional key material for encrypting the stored Plaid access tokens; defaults to `SECRET_KEY` (see the warning below) |
| `CONNECTIONS_CA_BUNDLE` | Dev only: a PEM bundle when a TLS-intercepting proxy sits in front of the providers |
| `PUBLIC_URL` | Also where SnapTrade's portal may send you back to, beside `CORS_ORIGINS` |

**Linking.** **Add a login** asks what kind of login it is and whose. Plaid opens its own window (the
bank's sign-in happens there; the dashboard never sees the password); SnapTrade's portal is a
full-page visit that returns to the Connections page, which then asks SnapTrade what arrived (**Check
for new logins** in the title row's menu does the same by hand). Link from a **desktop browser**: Plaid's sign-in
runs in a popup, and phone browsers are not supported in this version. A new login's accounts start
on **Nothing yet**; choose what each one fills (one dashboard account, a split of a 401(k) total
across its source accounts, a split of a stock plan account by ESPP shares, or ignore it). A
brokerage account can also keep Portfolio's holdings up to date, in its own **Portfolio** column; see
Portfolio from brokerage accounts below.

**A stock plan account kept in two rows.** A brokerage lists a stock plan as one account, while the
books may keep it in two: the shares bought through the ESPP, and everything else (vested award
shares and cash). On a brokerage login's account, **Split by ESPP shares…** fills both from the one
total: the ESPP row is your unsold ESPP lots' shares at the share price the brokerage reports, and
the other row is the rest of the total, so the two always add up to what was read. It is a reading,
not an estimate, and it is exactly as right as the lots on the ESPP page are current: the brokerage
reports one share count, not which shares are which. Mark a lot sold when you sell it; if the lots
say more shares than the account holds, the page, Data health and the Monthly update's row say so.
One account can be split this way (the lots are one list). It needs the **ESPP
ticker** set in Settings (the stock whose shares are counted), and the count is read with the daily
balances, so a newly linked account shows its arithmetic after the next read (**Read balances now**
does it at once).

**One holding in a row of its own.** A brokerage account can hold a position the books keep
separately, such as a treasury fund used as savings beside other investments. On a brokerage login's
account, **Split by a holding…** gives one row that holding's value (its shares at the price the
brokerage reports) and another row the rest of the account, so the two always add up to what was
read. Tick **Take what is borrowed on margin out of this holding's value** to have the account's
margin loan come out of that row instead of the other. It is a reading, not an estimate, and any
number of accounts can be split this way. The holdings and the cash are read with the daily
balances and kept with each reading (never exported), so the dialog lists what the account held when
it was last read; a purchase or sale shows from the next read.

**Reconnecting.** Consent lapses at some banks about yearly, SnapTrade connections every few weeks.
The login shows **Needs you to sign in again** (Data health says so too); **Reconnect** signs the same
login in again — no new Plaid slot — and reads it straight after.

> **Do not change `SECRET_KEY` without setting `CONNECTIONS_KEY` first.** The Plaid access tokens are
> encrypted with a key derived from `CONNECTIONS_KEY`, or from `SECRET_KEY` when that is unset. Rotate
> `SECRET_KEY` without first setting `CONNECTIONS_KEY` to the **old** `SECRET_KEY` and every stored
> token becomes unreadable: each login then reads "The stored credential cannot be read", and the
> only way back is linking it again, which spends a lifetime Plaid slot per login. A login whose
> token no longer decrypts can still be removed, but only here: Plaid is never asked, because nothing
> can be asked with a token that cannot be read.

**For the operator.** The split by ESPP shares adds one migration, `f12026121703`: three nullable
columns on `balance_readings` (the share count read beside a balance), chained on `f12026121702`.
To roll back, set any account split by ESPP shares back to **Nothing yet** (older code would treat
it as a 401(k)-style estimate), run `alembic downgrade f12026121702` with the new image (it drops
the three columns and touches no login, reading or Plaid slot), then check out the previous commit
and rebuild: old code cannot boot on a revision it does not know.

A card or loan read through a brokerage login is stored as the amount owed, like a bank's, and its
**Stored as negative** box is ticked by default. Migration `f12026121704` (data only, chained on
`f12026121703`) brings accounts linked before it into line: it negates their stored readings and
ticks the box. To roll it back, run `alembic downgrade f12026121703` with the new image before
checking out the previous commit, then clear the box on such an account: the older code reads the
provider's negative figure and would otherwise store the debt as an asset.

The split by a holding adds migration `f12026121705` (chained on `f12026121704`): `holdings` and
`cash` on `balance_readings`, `holding_symbol` and `holding_less_loan` on `connection_accounts`. To
roll back, set any account split by a holding back to **Nothing yet**, run `alembic downgrade
f12026121704` with the new image (it drops the four columns and touches no login, reading or Plaid
slot), then check out the previous commit and rebuild.

**What stays manual.** An account no provider returns stays typed each month, or follows a rule
(**Keep it the same each month**, **Change it by an amount each month**): a card Plaid can read only
from a phone app, and anything a linked login does not list. 401(k) balances by contribution
source are never reported by any aggregator: they are **estimated** from the plan total and the
paycheck, and marked as estimates. The page's **How each account updates** table lists every active
account with its mechanism, so "is everything covered" has one answer. Spending can be filled from
transactions too; see below.

**Never sent anywhere:** the provider keys and the access tokens stay on the server (tokens encrypted
in the database, never in a response, a log line or the export ZIP); Plaid is told only the app's name
and a fixed user id, no name, email or address.

### Spending from transactions

The Monthly update's other part, the month's spending by category and its take-home pay, can be worked
out from the transactions of the bank and card logins already linked. As with balances, the machine
fills and you confirm: it never marks a month's spending entered or reviewed, and never closes a month.
Design record:
[`docs/superpowers/specs/2026-12-17-spending-from-transactions-design.md`](docs/superpowers/specs/2026-12-17-spending-from-transactions-design.md).

**What is read.** The posted transactions of every linked Plaid bank and card login, once a day with the
daily balance read (Plaid's own `/transactions/sync`; no new login and no new Plaid slot, since each bank
login asked for transactions when it was linked). Pending transactions are skipped until they post. The
first read after a login is linked brings up to two years of history, and may take a few minutes.
Nothing is ever sent to the bank: the dashboard only reads. SnapTrade logins are not involved: brokerage
activity is not spending.

**Which accounts count.** By default, cards, and checking, cash management, prepaid and PayPal depository
accounts; not savings, money market, CDs, investments or loans (their traffic is almost all transfers).
The **Counts as spending** box on the Connections page's **Spending** card changes it either way, one
account at a time. A transaction on an account that does not count is stored, but neither listed nor
counted anywhere until that account's box is ticked, which brings every stored one back.

**How a transaction is placed.** Each one goes to one of your spending categories, to take-home pay, or
to not counted. The first of these that applies decides:

1. its account does not count: not counted;
2. it is not in US dollars: not counted (add the dollar amount by hand);
3. your own choice for that transaction (**Where it goes** in the transactions list);
4. one of your rules (made with **Always** after you place a transaction, listed under **Your rules**);
5. the category list, **How Plaid's categories become yours**, which turns each of Plaid's categories
   into one of yours, take-home pay, not counted, or "ask me each time". Its lines start as suggested
   matches (marked **Suggested**) until you choose;
6. otherwise it waits for you, and the card and the Monthly update say how many need a category.

**Money is counted once.** Transfers between your own accounts, card payments (either side) and money
coming in that is not pay are not spending; the category list starts them as not counted (a cash
withdrawal, a wire or a payment-app transfer waits for you instead, since it may be spending). One real
account reached through two logins (a joint account under both partners' logins, or a bank linked again
after its login was removed) is counted from one of them; the other fills only the days before the first
one's stored transactions begin, so linking again loses nothing. The page notes such an account under its
name. The one case the dashboard cannot see is an authorised user's card with its own card number: its
two views do not look like the same account, so turn one of the two off.

**The 5th.** From the 5th through the 15th of each month, the daily read records last month's spending
itself when all of these hold: nothing is entered for that month yet (no spending and no take-home),
every login that counts is caught up (read since the 5th, its history reaching the month), and there is
something to record. It writes one amount per category, and take-home by the rule below, as one change
labelled in Activity (and undoable there), and keeps the month in step with its transactions as they
arrive or are placed, until you save it, confirm it or close it, or anything else writes to it (an edit,
an import, a restore, an undo). It never touches a month you typed in or closed, never marks anything
reviewed, and never records any month but the last one. The month reads as **partly entered** until you
save it again or confirm it is complete: the Monthly update's Spending step opens on the figures, each
with a quiet mark ("31 transactions") that opens the transactions behind it, and **Review transactions**
opens the list, on whatever still needs a category first. On a month you typed yourself, **Use the
transactions** offers the figures that differ, as edits you can still change, and saves nothing; a figure
you have typed in on that visit is left as you typed it. Figures filled in from transactions count for
nothing until the Spending step is saved: until then the Review step does not treat the month's spending
as entered and will not close the month.

**Take-home.** Pay deposits (Plaid's salary and wages categories, or whatever you place as take-home)
give take-home. In a household of one, the job records the household figure. In a household of two or
more, it records each person's figure only when every pay deposit has a person and every member either
has pay in the month or was at 0 in your last month entered person by person (so one earner's pay is not
recorded as the household's while the other's lands in an account the dashboard cannot see). Otherwise
take-home is left for you; the Monthly update still offers the figure it can see (per person once every
pay deposit has one; it says how many have no person yet).

**Two switches.** The Connections page's **Recording** card has **Record each month's balances on the
1st** and **Record each month's spending on the 5th**. Both are on by default, and each can be turned off
or on without the other. With spending recording off, the Monthly update still fills its boxes from the
transactions when you open it; nothing is written until you save.

**What stays typed, and why.**

- Anything at a bank or card that is not linked. Plaid's free Trial plan allows ten Production logins for
  the lifetime of the Plaid account, and removing one does not give it back, so not every card earns one.
- Cash, and money sent person to person: a withdrawal or an app transfer says nothing about what it bought.
- Anything Plaid does not report, including history older than it gives (up to two years before the
  login was linked).

**Add a transaction**, in the transactions list (the Spending page's **Transactions** view, or the
Monthly update's transactions dialog), covers those; or type the month's figure as before. Money spent
is typed as a positive amount and a refund as a negative one; pay added this way is typed as the amount
received.

**Privacy and storage.** Transactions live in the dashboard's own database (six new tables). They are
left out of the export files and snapshots, as the connection tables are; their descriptions are never
written to the logs; and the Plaid access tokens stay encrypted on the server and never reach the
browser. Only your own browser is ever sent a transaction.

**For the operator.** Nothing new to configure: the same Plaid keys. The migration adds six tables
(`bank_transactions`, `bank_transaction_feeds`, `spending_feed_accounts`, `spending_rules`,
`spending_category_map`, `spending_sync_months`) at revision `f12026121702`; it changes no existing table.
To roll back, step the revision back first with the new image (`alembic downgrade f12026121701`, which
drops the six tables and everything in them; `alembic stamp f12026121701` keeps them instead), then check
out the previous commit and rebuild: old code cannot boot on a revision it does not know.

### Portfolio from brokerage accounts

The same daily read of a brokerage login already asks what each account holds. A linked brokerage
account can also keep **Portfolio** up to date: every holding's share count and cost basis follow the
brokerage, with no typing. Design record:
[`docs/superpowers/specs/2026-12-18-portfolio-positions-design.md`](docs/superpowers/specs/2026-12-18-portfolio-positions-design.md).

**The Portfolio column.** On the Connections page each brokerage account has a **Portfolio** column,
beside what it fills and independent of it: **Not on Portfolio**, or the Portfolio account it keeps (a
Portfolio account is kept by one brokerage account at most), or **New Portfolio account…**. Choosing
one opens a preview of exactly what changes today: share counts and average costs that move, holdings
no longer held (each can be kept as a typed row), holdings added, the cost basis and value before and
after. Saving it is the only confirmation; from then on each read is applied on its own, and Portfolio ›
Manage › **Positions** keeps a record of what each read changed, for reading, not approving. **Review**
reopens the preview; a linked account keeps its Portfolio accounts (to move it to others, choose **Not
on Portfolio** first, then link it again). Only SnapTrade accounts report holdings; Plaid logins are not
involved.

**What a read writes.** Each linked holding is one row in the Portfolio ledger that the link owns (an
undated buy), rewritten when a read changes it; holdings, allocation, the weekly value, dividends and the
tax what-if read it like any other row, and the Transactions tab does not list it. Its cost:

- the brokerage's **average cost per share**, where it reports one (retail brokerage and HSA accounts);
- otherwise a **cost carried in dollars** (a workplace plan reports none): it starts from what was typed
  for that ticker, and each later contribution adds its units at the day's price, so it is an estimate the
  reader can correct once in the preview or on Positions;
- for an equity awards account, which can keep two Portfolio accounts: the **ESPP shares** are counted
  from the unsold ESPP lots and cost what the lots paid; the **award shares** (the rest) cost the close on
  the day each vests, read from the account's deposits, or no cost at all, as chosen.

A cost the brokerage stops reporting for a holding is carried on in dollars from the row's last cost
(the reader's own average, where one stood: it stays stored, and is the cost again when the brokerage
reports one again). A read that moves a row's cost basis records a line saying from what, to what, and
why; the few that do not are listed with the accepted edges of the design record (§14).

A fund with no public quote (a plan fund) is shown as a public ticker it tracks, a stand-in, with as many
shares as keep the brokerage's value; the account's cash position is left off. A holding the brokerage
stops listing is removed only once a whole reading of a later day still leaves it out (the same reading
applied again, after a setting changes, does not count twice; the reader can remove it at once).

**What it never touches.** A read changes only the rows its link owns, in the accounts it keeps. Typed
rows are changed once, when the preview is confirmed: the typed rows of the tickers the link will write,
in that account, are replaced, and kept so they can be put back. A figure the reader sets on Positions
(shares, cost) stands until the first read on or after the 1st of the next month unless it is kept; a
holding can be left off the page. Closed months are not involved: this is Portfolio, not the Monthly
update. An unlinked Portfolio account stays typed exactly as before.

**Stopping.** **Not on Portfolio** on a linked account asks what stays: **Keep the rows as typed rows**
(the default), or **Put back the rows from before the link** (the rows it replaced, as they were typed;
what the reads wrote goes). Removing the login keeps the rows as typed rows.

**Privacy and storage.** The three new tables (`portfolio_links`, `portfolio_link_positions`,
`portfolio_link_changes`) are connection-side: like the other connection tables they are left out of the
export files and snapshots, and nothing held (a symbol, a count, a price, a cost) is written to the logs.
The ledger rows a link writes are ordinary Portfolio rows and travel with the ledger. After a restore from a
snapshot every link is **paused** until its preview is reviewed and saved again, and rows no link names
become typed rows.

**For the operator.** Nothing new to configure: the same SnapTrade keys. Migration `f12026121801`
(chained on `f12026121705`) is additive: it creates the three tables, adds `balance_readings.deposits`,
and creates the partial unique index `ux_position_txn_sync` (one link row per security per Portfolio
account); no existing row is rewritten. A newly linked account needs one read after the deploy before
its preview is ready (**Read balances now** does it at once). Code from before this revision must not
run on a database at it: it would treat the links' rows as ledger rows it may edit. So a rollback is:
stop the backend (`docker compose -f docker-compose.prod.yml stop backend`), step the revision back with
the new image (`docker compose -f docker-compose.prod.yml run --rm --no-deps backend alembic downgrade
f12026121705`, which first turns every row a link wrote into a typed row, so the holdings stay, then
drops the index, the column and the three tables, and with them the links, the figures set on
Positions and the typed rows a link set aside to put back), then
check out the previous commit and rebuild.

## Time model

Every figure is dated by what it describes, not by when it was typed. Design record:
[`docs/superpowers/specs/2026-09-23-correctness-time-tax-projection-design.md`](docs/superpowers/specs/2026-09-23-correctness-time-tax-projection-design.md)
(§0.4, §K, §T).

- **One today.** The server's product day (the `X-Product-Today` header on every response) answers
  "has the 1st arrived, has the month ended" for every page; `PRODUCT_TODAY=YYYY-MM-DD` pins it in
  development only, and the scheduler never starts under it.
- **Balances are dated.** A net-worth snapshot is the balances on its month's 1st — "as of Oct 1".
  Balances typed before their date are **provisional** ("as of Sep 22 · provisional") until saved
  again on or after it. The *current* snapshot is the latest one at most a month ahead, so balances
  filed further out never become the headline (Settings → Data health names them).
- **A month's story** is its spending and take-home, and the net-worth change from its 1st to the
  next 1st — "September: Sep 1 → Oct 1".
- **The monthly update has two parts.** A month's balances are due on its 1st (overdue from the
  7th); the ended month's spending and take-home are due once it ends (overdue from the 16th of the
  next month); the overdue days move with the reminder day. Each month's reminder lists what is
  pending for it — the parts the month status lists, never a month before the month review was
  adopted (Up next shows the newest one) — and Needs attention, Data status and Data health flag
  only what is due.
- **Partly entered spending.** Spending saved while its month was still running stays *partial*
  until the month is saved again after it ends or confirmed complete; such a month stays out of
  budget suggestions and is drawn as partial on Spending and the Overview.

What moved by design on the 2026-09-23 data: year to date starts from the Jan 1 balances
(+$366,338.18 → +$327,976.91); Projection starts from the same current snapshot as the Overview
($734,884.53 → $839,559.73 investable; the FI ratio up accordingly); the monthly reminder fires
again; every month's review state is unchanged.

---

## Part 0 — Before you start (on your local machine)

You need:

- An **OCI account** with Always Free resources available (see capacity check below).
- **GitHub access** to this private repo.
- An **SSH keypair** (`ssh-keygen -t ed25519` in PowerShell if you don't have one;
  the public key is `~/.ssh/id_ed25519.pub`).
- No domain required — that's optional Part 6.

Then prepare:

1. **Push `main` to GitHub.** The server deploys whatever is on GitHub, so the deploy
   files (`nginx.conf`, `docker-compose.prod.yml`, `.env.example`,
   `backend/scripts/backup_db.sh`, this README) must be pushed first.
2. **Create a server-only GitHub token**: GitHub → Settings → Developer settings →
   Personal access tokens → **Fine-grained tokens** → Generate new token. Scope it to
   **only this repository** with **Contents: Read-only**, set an expiry, and save it —
   it is used once in Part 3 to clone. Never reuse a broad-scope token on the server.

## Part 1 — Provision the OCI instance

### 1.1 Check remaining Always Free capacity

Always Free Ampere A1 is capped at **4 OCPUs / 24 GB RAM total across the tenancy**, and
block storage at **200 GB total** — shared with any instance you already run.

- OCI Console → ☰ menu → **Compute → Instances**: note the shape of each existing instance
  (e.g. `VM.Standard.A1.Flex (2 OCPU, 12 GB)`). Remaining A1 budget = 4 − used OCPUs,
  24 − used GB.
- ☰ → **Storage → Block Storage → Boot Volumes**: sum the sizes. The new instance adds
  ~47 GB (the minimum); the total must stay ≤ 200 GB.

This app is light — **1–2 OCPUs and 6–12 GB** is generous. If the full 4/24 is already in
use, resize the existing instance down first (Instance → More actions → Edit → shape).

### 1.2 Create the instance

☰ → **Compute → Instances** → **Create instance** (section names shift slightly between
console versions, but every field below is in the wizard):

| Field | Value |
|---|---|
| Name | `finance-dashboard` |
| Compartment | root (or wherever your other instance lives) |
| Placement | any availability domain (Always Free A1 exists only in your **home region**) |
| Image | **Canonical Ubuntu 24.04** (Change image → Ubuntu) |
| Shape | Change shape → **Ampere** → `VM.Standard.A1.Flex` → set OCPUs/RAM per your budget (e.g. 2 OCPU / 12 GB) |
| Networking | reuse the existing VCN + public subnet if you have one (its security list likely already opens 80/443), or let the wizard create a new VCN |
| Public IP | **Assign a public IPv4 address** ✓ |
| SSH keys | paste your `~/.ssh/id_ed25519.pub` |
| Boot volume | default (~47 GB) |

Click **Create**. When it reaches *Running*, copy the **Public IP address** from the
instance details page — it's how you'll reach the dashboard, so keep it handy.

> **"Out of capacity" error**: Ampere A1 free capacity fluctuates. Retry with fewer
> OCPUs, a different availability domain, or just try again later (early mornings work
> best). Don't fall back to the AMD `VM.Standard.E2.1.Micro` — 1 GB RAM is too small to
> build the images.

> **IP stability**: the default ephemeral public IP survives reboots and is only lost if
> the instance is terminated. If you ever recreate the instance, either update the IP
> everywhere it appears (`CORS_ORIGINS`, the cert SAN in 2.5, your bookmarks) or assign a
> **Reserved Public IP** (Networking → Reserved IPs) so it never changes.

### 1.3 Open ports 80/443

☰ → **Networking → Virtual cloud networks** → your VCN → **Subnets** → your subnet →
its **Security List** → **Add Ingress Rules**:

| Source CIDR | Protocol | Destination port |
|---|---|---|
| `0.0.0.0/0` | TCP | `80` |
| `0.0.0.0/0` | TCP | `443` |

Port 22 is already open by default. (Optional hardening: edit the 22 rule's source to
your home IP — and since only you use the dashboard, you can scope 80/443 the same way.)
If you reused the other instance's subnet, these rules may already exist.

## Part 2 — Server setup

SSH in: `ssh ubuntu@<public-ip>`

### 2.1 Base packages

```bash
sudo apt-get update && sudo apt-get upgrade -y
```

### 2.2 Docker

```bash
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

# Run Docker without sudo
sudo usermod -aG docker $USER
newgrp docker
```

### 2.3 PostgreSQL 16 (on the host)

```bash
sudo apt-get install -y postgresql postgresql-contrib
```

Create the user and database (pick a strong password — you'll put the same value in
`.env` as `POSTGRES_PASSWORD`; generate one with `openssl rand -base64 24`):

```bash
sudo -u postgres psql <<SQL
CREATE USER finance WITH PASSWORD '<your-db-password>';
CREATE DATABASE finance OWNER finance;
SQL
```

Containers reach the host through the Docker bridge, so Postgres must listen on the
bridge gateway and allow container subnets.

Edit `/etc/postgresql/16/main/postgresql.conf`:

```
listen_addresses = 'localhost,172.17.0.1'
```

Edit `/etc/postgresql/16/main/pg_hba.conf` — add before any restrictive rules
(`172.16.0.0/12` covers every Docker bridge subnet):

```
# Docker bridge networks
host    finance    finance    172.16.0.0/12    scram-sha-256
```

Restart:

```bash
sudo systemctl restart postgresql
```

### 2.4 Firewall: lock down port 5432

The OCI security list already blocks 5432 from the internet; this is defense-in-depth on
the host. OCI Ubuntu images ship an iptables INPUT chain that ends in a catch-all REJECT,
so the rules must be **inserted at the top** (`-I`), not appended:

```bash
sudo iptables -I INPUT 1 -p tcp --dport 5432 -s 127.0.0.1 -j ACCEPT
sudo iptables -I INPUT 2 -p tcp --dport 5432 -s 172.16.0.0/12 -j ACCEPT
sudo iptables -I INPUT 3 -p tcp --dport 5432 -j DROP

# Persist across reboots (answer Yes to saving current rules)
sudo apt-get install -y iptables-persistent
sudo netfilter-persistent save
```

(Ports 80/443 need no iptables changes: Docker publishes them through the FORWARD chain,
which it manages itself.)

### 2.5 TLS certificate (self-signed)

Nginx serves HTTPS from `/etc/ssl/finance/`. For IP-only access, generate a self-signed
certificate with the instance's public IP in the SAN (10-year validity):

```bash
sudo mkdir -p /etc/ssl/finance
sudo openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
  -keyout /etc/ssl/finance/key.pem \
  -out /etc/ssl/finance/cert.pem \
  -subj "/CN=finance-dashboard" \
  -addext "subjectAltName=IP:<public-ip>"
sudo chmod 644 /etc/ssl/finance/cert.pem
sudo chmod 600 /etc/ssl/finance/key.pem
```

Browsers will show a warning the first time because no public authority vouches for the
cert — the connection is still fully encrypted. Accept it once per browser, or silence it
permanently by importing `cert.pem` into your OS trust store (see 3.4).

If you later put a domain in front, the same two file paths just get different contents —
see Part 6.

## Part 3 — Deploy

### 3.1 Clone

Use the fine-grained read-only token from Part 0:

```bash
git clone https://<github-username>:<server-token>@github.com/edw-li/personal-finance-dashboard.git ~/personal-finance-dashboard
cd ~/personal-finance-dashboard
```

### 3.2 Configure `.env`

```bash
cp .env.example .env
nano .env
chmod 600 .env
```

Fill in every value:

| Variable | Value |
|---|---|
| `POSTGRES_USER` / `POSTGRES_DB` | `finance` / `finance` (as created in 2.3) |
| `POSTGRES_PASSWORD` | the password from 2.3 |
| `ENVIRONMENT` | `prod` |
| `SECRET_KEY` | `openssl rand -hex 32` (prod refuses to boot with < 32 bytes) |
| `CORS_ORIGINS` | exactly `https://<public-ip>` — the origin you access the app at (comma-separated if you ever add a domain; `*` is rejected) |
| `ADMIN_EMAIL` | your login email — **keep this stable**: the seed renames the admin account to match it on every boot, so changing it later changes your login |
| `ADMIN_PASSWORD` | your login password, 8–72 bytes (bcrypt limit) |
| `OCI_*` | backup settings — fill in during Part 5 (values may be blank until then; they're only read by the backup script) |
| `NVIDIA_API_KEY` | optional — powers the ✦ assistant (build.nvidia.com); blank disables it; a key saved in Settings overrides it |
| `PUBLIC_URL` | optional — `https://<public-ip>` (no trailing slash). The base the calendar's ICS events link back to; blank leaves a bare path, which a phone's calendar app cannot open |

### 3.3 Build and start

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

The frontend image has no git and no `.git` directory (`.dockerignore` excludes it), so the
build hash in the sidebar footer reads `dev` unless you hand it the commit — worth doing, so
a bug report names the build it came from:

```bash
BUILD_HASH=$(git rev-parse --short HEAD) docker compose -f docker-compose.prod.yml up -d --build
```

First build takes a few minutes (the images build natively on aarch64 — CI only builds
amd64, so this build is the real gate). Compose waits for the backend healthcheck —
which requires migrations and the admin seed to have succeeded — before starting nginx.

The frontend stage runs `vite build` only, under an explicit 1 GB Node heap (`NODE_OPTIONS` in
the Dockerfile); it does not type-check. `tsc -b` over `src/` (tests included) needs more heap
than V8 grants itself on a small VM — about a quarter of physical RAM, so roughly 480 MB on a
2 GB instance — and the 2026-09-04 deploy died there after nine minutes of GC thrash
(`exit code: 134`). Type-checking is the pre-deploy gate instead: run `npm run build` (tsc, then
vite) on the dev box before pushing what the host will pull. If a build still aborts with
"JavaScript heap out of memory", the instance has less than about 1.5 GB free — check
`free -m` and raise the shape rather than the heap flag.
If it fails, nothing is silently broken: the command errors and
`docker compose -f docker-compose.prod.yml logs backend` shows why.

### 3.4 Verify

```bash
# Both services up, backend "(healthy)"
docker compose -f docker-compose.prod.yml ps

# Migrations applied, admin seeded, "Application startup complete"
docker compose -f docker-compose.prod.yml logs backend

# API through nginx over TLS (-k: self-signed cert isn't in curl's trust store)
curl -sk https://localhost/api/v1/health     # → {"status":"ok"}

# HTTP redirects to HTTPS
curl -sI http://localhost/ | head -1         # → HTTP/1.1 301 Moved Permanently
```

Then from your own machine: open **`https://<public-ip>`**. Expect the browser's
self-signed-certificate warning → *Advanced* → *Proceed* (a one-time acknowledgment per
browser). Log in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`.

To remove the warning for good (optional): copy the cert down —
`scp ubuntu@<public-ip>:/etc/ssl/finance/cert.pem .` — and import it into your OS trust
store (Windows: double-click → Install Certificate → Local Machine → *Trusted Root
Certification Authorities*).

## Part 4 — Updating the app

### 4.1 The update flow

```bash
cd ~/personal-finance-dashboard
git pull
docker compose -f docker-compose.prod.yml up -d --build
```

Only changed layers rebuild. Migrations run automatically on backend start, and the
healthcheck gates nginx, so a bad migration fails the deploy loudly. Nginx re-resolves
the backend container's IP within ~10 s of a backend-only redeploy (the `resolver` +
variable `proxy_pass` in `nginx.conf`) — if API calls ever 502 after a redeploy anyway,
`docker compose -f docker-compose.prod.yml restart frontend` clears it.

Compression (gzip, with the static assets precompressed at image build) and HTTP/2 live in the frontend image (`nginx.conf`, `Dockerfile`), so they arrive with the next frontend rebuild — the `--build` above — and need nothing on the box.

### 4.2 Scheduler & settings

All three settings in **/settings** take effect without a restart. `price_refresh_cron`
is **hot-applied**: saving a new value stores it and reschedules the live scheduler job in
the same request (`backend/app/api/app_settings.py`); boot re-reads the stored value
anyway, so a later restart loses nothing. The other two, `swr_pct` and `espp_ticker`, are
read per request and take effect on the next page load.

### 4.3 Migration history: never re-chain a deployed revision

A deployed database records where it is by **revision id** — one row in `alembic_version`.
Reordering the chain after the fact (inserting a new parent beneath a revision that has
already run, renumbering, "tidying" the sequence) leaves prod's recorded id pointing into a
history that no longer exists: the revisions in between are silently skipped, and the first
query touching a column they were supposed to add 500s. The same trap spans a merge — if two
branches claim the same revision id, deploying one before merging the other strands the
other's migrations.

**New migrations chain onto the current head; a revision that has shipped is immutable.**

If it happens anyway, `alembic stamp <revision>` forces `alembic_version` back to the truth —
recovery of last resort. Stamping *asserts* a schema state rather than producing one, so
verify the real schema by hand on both sides of it; restoring a backup (5.5) is often safer.

### 4.4 After a deploy: stale tabs and the shell-cache check

Frontend assets are content-hashed, so a deploy changes the filenames of every asset it rebuilt. A tab left open
across a deploy still holds the old shell, and the first time it needs a route chunk it has
not already loaded, that request 404s — the app catches it and renders **"This page failed to load.
Reloading usually fixes it."** with a **Reload** button. That is designed behavior, not an outage; reloading clears
it.

Reload only helps if the browser re-fetches `index.html` rather than replaying a cached copy,
which is what the `location = /index.html` block in `nginx.conf` guarantees. Verify it on the
server after a deploy that changed the frontend:

```bash
curl -skI https://localhost/net-worth | grep -i cache-control   # → Cache-Control: no-cache
```

The header has to survive the SPA fallback: `/net-worth` is not a file, so `try_files` issues
an internal redirect to `/index.html`, and `no-cache` lands only because that redirect
re-enters the exact-match block. If this ever returns nothing or a caching value, Reload will
keep re-serving the stale shell and the tab stays broken — fix nginx before deploying again.

## Part 5 — Nightly backups to OCI Object Storage

### 5.1 Create the bucket

☰ → **Storage → Buckets** → **Create Bucket** → name `finance-db-backups`, keep defaults
(private visibility). On the bucket details page, note the **Namespace** value.

### 5.2 Create S3-compatible credentials

Console top-right profile icon → **My profile** → under Resources: **Customer secret
keys** → **Generate secret key**. Copy the **Access Key** and the **Secret Key** (shown
only once).

### 5.3 Configure and test

On the server, fill the `OCI_*` block in `.env`: the two keys, `OCI_BUCKET_NAME`,
`OCI_NAMESPACE` (from 5.1), and `OCI_REGION` — the region identifier **the bucket was
created in** (the console's region picker at the top showed it in 5.1, e.g.
`us-sanjose-1`). The endpoint is regional and the request signature embeds this value,
so it must match the bucket's region exactly.

Optionally add `BACKUP_PASSPHRASE` to the same `.env` to encrypt every dump before upload
(`gpg --symmetric --cipher-algo AES256`; objects land as `.sql.gz.gpg`). Generate one with
`openssl rand -base64 32` and keep a copy somewhere **off this server** — without the
passphrase an encrypted backup is unrecoverable. The encrypted path needs `gnupg` on the
server (`sudo apt-get install -y gnupg` — Ubuntu 24.04 ships it, but verify with
`gpg --version`). Leaving it unset keeps plaintext dumps and prints a one-line warning per
run. The encrypted path is exercised here, on the server, the first time you run the
script after setting it — the dev box has no OCI credentials, so this check happens at
deploy time by design.

Keep `.env` at mode 600 (`chmod 600 .env`) — it holds every secret on the box, the
passphrase included. The script hands the passphrase to gpg on a file descriptor, never on
the command line, so it never shows in `ps` while a backup runs, and Settings › Data ›
System warns whenever the latest backup was uploaded unencrypted.

```bash
sudo apt-get install -y python3-boto3
chmod +x backend/scripts/backup_db.sh
./backend/scripts/backup_db.sh
```

Expected output ends with `Backup complete.`; the object
`backups/finance_<date>.sql.gz` (`.sql.gz.gpg` when `BACKUP_PASSPHRASE` is set) appears
in the bucket. The script keeps 30 days of backups — each run deletes both flavors of the
dump from 30 days prior — and records the run for the Settings System card (the
`Last backup` marker plus a last-10 trail).

**Verify phase (2026-09-03).** After the upload the script restores the dump it just wrote into
a scratch database (`finance_verify_<pid>`), compares three row counts
(`net_worth_snapshots`, `monthly_spending`, `position_transactions`) with the live database's
at dump time, and drops the scratch. The marker gains `size_bytes`, `encrypted`,
`retention_days` and `verified` (+ `verified_at`/`row_counts`, or `verify_error`), and the
System card reads "· encrypted · verified" — "Last backup" now means "the dump restores",
not "the upload returned". The role needs to create databases, once:

```bash
sudo -u postgres psql -c "ALTER ROLE finance CREATEDB;"
```

Without it every run records `verified: false` with `createdb failed …` and the Data health
card says so; the upload itself is unaffected. A verify failure never fails the run
(retention still sweeps, exit 0). Counts that cannot be read — an unreachable database, a
renamed table — record `verified: false` with the reason instead of comparing two unknowns
and calling them equal.

### 5.4 Schedule

```bash
crontab -e
```

```
0 3 * * * /home/ubuntu/personal-finance-dashboard/backend/scripts/backup_db.sh >> /home/ubuntu/finance-backup.log 2>&1
```

### 5.5 Restore drills (do them once now, and after any schema change you care about)

Two restore paths exist and both should be proven, not assumed.

**The app's own snapshot (nightly ZIP, `/settings` → Backups & snapshots).** The drill creates a
scratch database, runs the real migrations on it, restores a snapshot ZIP through the app's
own restore, verifies every table against the ZIP, and drops the scratch:

```bash
# On the box, inside the backend image (it has the app and its driver; host Postgres via host-gateway):
docker compose -f docker-compose.prod.yml run --rm \
  -v /path/to/finance-export-YYYYMMDD-HHMMSS.zip:/tmp/snap.zip:ro \
  backend bash scripts/restore_drill.sh /tmp/snap.zip
# On a dev box, from the repo root (Postgres on 5433):
DB_PORT=5433 PYTHON=backend/.venv/Scripts/python.exe bash backend/scripts/restore_drill.sh path/to/finance-export-….zip
```

The container recipe passes no database settings on purpose: the service's own `DATABASE_URL`
already carries host, port, user and password, and the drill reads them from it. (It has to —
compose passes no `POSTGRES_USER`/`POSTGRES_PASSWORD` to the backend and `backend/.dockerignore`
keeps `.env` out of the image, so anything else falls back to the `finance:finance` default and
cannot connect.) Outside the container `DB_HOST`/`DB_PORT`/`POSTGRES_*` from the project-root
`.env` still win, and a relative `PYTHON` like the one above is fine — the drill makes it
absolute before it changes directory.

Expected at revision `f12026091203`: `PASS: 41 tables identical` and `[drill] PASS`, exit 0. The drill drops its scratch
database and its temporary data directory on the way out, whichever way it exits. The nightly files
live on the `finance-data` volume (`docker volume inspect personal-finance-dashboard_finance-data`
for the host path); the same ZIP restores from the UI — Restore card → Dry run → type the date →
Restore — with a pre-restore point written first. Those restore points (one saved before every
restore and every import; the newest three kept) are listed in Settings › Data under Backups &
snapshots and in the Restore card's picker, downloadable and restorable the same way, and the
success toast's **Roll back…** pre-selects the one just saved (it only selects: the dry run and
the typed date still stand between you and the write). Restoring even the oldest of the three
works, and a failed attempt keeps it: the file being restored is protected from rotation until
the apply commits, so a retry finds it where it was.

**The nightly dump (disaster recovery — schema-agnostic, survives any app state).**

```bash
# Download a backup: bucket → object → Download (or scp it to the server)
# Plaintext backups:
gunzip finance_<date>.sql.gz
# Encrypted backups (.sql.gz.gpg) — gpg prompts for BACKUP_PASSPHRASE, or pipe straight
# into the restore: gpg --decrypt finance_<date>.sql.gz.gpg | gunzip | psql ...
gpg --decrypt finance_<date>.sql.gz.gpg | gunzip > finance_<date>.sql

# Restore into a scratch database and spot-check
sudo -u postgres createdb -O finance finance_restore
psql -h localhost -U finance -d finance_restore -f finance_<date>.sql
psql -h localhost -U finance -d finance_restore -c "SELECT count(*) FROM users;"

# Real disaster recovery: swap the restored DB in
docker compose -f docker-compose.prod.yml stop backend
sudo -u postgres psql -c "ALTER DATABASE finance RENAME TO finance_broken;"
sudo -u postgres psql -c "ALTER DATABASE finance_restore RENAME TO finance;"
docker compose -f docker-compose.prod.yml start backend

# Clean up the scratch DB if it was only a drill
sudo -u postgres dropdb finance_restore
```

## Part 6 — Optional: put a domain in front (Cloudflare)

Worth doing if you get tired of typing an IP, want a browser-trusted padlock, or want
Cloudflare's proxy shielding the origin. Prerequisite: a domain whose DNS is managed by
Cloudflare. On [dash.cloudflare.com](https://dash.cloudflare.com), select the zone:

1. **DNS record**: DNS → Records → Add record → Type `A`, Name `finance` (→
   `finance.your-domain.com`), IPv4 address = the instance's public IP,
   **Proxy status: Proxied** (orange cloud).
2. **Origin certificate** (replaces the self-signed pair; Cloudflare-signed, valid up to
   15 years, trusted *through* the Cloudflare proxy): SSL/TLS → **Origin Server** →
   Create Certificate → keep the default hostnames → Create. On the server, paste the
   **Origin Certificate** over `/etc/ssl/finance/cert.pem` and the **Private Key** over
   `/etc/ssl/finance/key.pem` (the key is shown only once; keep the same file
   permissions), then reload nginx:
   ```bash
   docker compose -f docker-compose.prod.yml restart frontend
   ```
3. **TLS mode**: SSL/TLS → Overview → **Full (strict)**. (Zone-wide setting — fine if
   your other proxied hosts also have origin certs.)
4. **Backend origin check**: in `.env`, set
   `CORS_ORIGINS=https://finance.your-domain.com` (comma-add the old
   `https://<public-ip>` origin if you want both to keep working), then
   `docker compose -f docker-compose.prod.yml up -d` to recreate the backend.
5. Optional: enable **HSTS** (SSL/TLS → Edge Certificates) — careful: it applies
   zone-wide to every proxied site on the domain.

Direct `https://<public-ip>` visits will show cert warnings after this (the origin cert
only names the domain) — expected; use the domain.

## Part 7 — Production data: import, verification & cutover

Parts 0–6 get an **empty** app running. This part fills it from the spreadsheet, checks the
numbers against their source, and hands over from the sheet to the app.

### 7.1 When you need this

- **Fresh production database** — disaster recovery, or re-provisioning onto a new instance:
  run 7.2 → 7.5 in order.
- **A deliberate re-import**, because the sheet changed underneath the app: 7.2, then
  re-check 7.5.
- **The database that is live today** (imported 2026-08-13, Plans 1–5 deployed) needs none of
  that. Routine deploys are **7.6**; retiring the sheet is **7.7**.

### 7.2 Import the workbook

Two paths, one importer — the app calls the same code the CLI does.

**From the app**: **/settings** → *Import workbook* → choose `<path-to-workbook>.xlsx` →
**Dry run** (parses the file and shows the diff it *would* apply; writes nothing) → review it
→ **Apply import**. Apply is armed only by a clean dry run of the *current* selection: picking
a file again, or an apply that fails, clears the report and disarms it. The upload must be
≤ 15 MB (the app's cap; nginx's is 20 MB).

**From the box**, with the workbook copied onto the server:

```bash
docker compose -f docker-compose.prod.yml exec backend python -m app.importer /path/on/box.xlsx --dry-run
docker compose -f docker-compose.prod.yml exec backend python -m app.importer /path/on/box.xlsx
```

The CLI's default is **inverted** from the upload's: the CLI **applies** unless you pass
`--dry-run`, while the app dry-runs unless you confirm. Exit codes — `0` clean (a clean
`--dry-run` included), `2` the file is missing or is not a readable `.xlsx`, `1` anything else.
Non-zero always means nothing was written; read the output.

> **ORDER LAW: import first, then edit in the UI.** Re-importing taxes is *sheet-wins* inside
> the years the sheet covers — any UI edit to a sheet-covered year is clobbered by the next
> Apply. (The import card repeats this warning before Apply.) Import once, then let the app be
> the system of record. Comp reviews and paycheck profiles are already the app's: a re-import
> only creates a review for a focal year the app lacks, and a first profile for a primary
> person with none — it never overwrites either, and names where the sheet differs.

### 7.3 Verify the five component accounts (fresh database)

Five 401(k) source buckets roll up into two parent accounts (the Fidelity Traditional and
Roth 401(k)s) and carry `is_component` so that net worth counts each parent instead of both. The importer **seeds those five flags at account
creation** (`backend/app/importer/apply.py`, shipped 2026-08-15 and pinned by a test), so a
fresh import lands correctly flagged and this step is a **check, not a repair** — the two
migrations that backfill the flag (`f1b36c0cf33c`, then `c8a1f4d27b53`'s guarded re-run) both
no-op here, because migrations run at container boot, before the accounts they would flip
exist. Check it:

```bash
sudo -u postgres psql -d finance -tAc "SELECT slug FROM accounts WHERE is_component ORDER BY sort_order"
```

That must list exactly those five slugs and nothing else. If it doesn't, repair and re-check —
the flags are **yours after creation** (re-imports never touch them), so a wrong answer means
either a database imported by a pre-2026-08-15 importer or a flag edited by hand since. A
MISSING flag is repaired by the belt-and-braces, idempotent UPDATE below; an EXTRA flagged
slug goes the other way — `PATCH /net-worth/accounts/{id}` with `{"is_component": false}`
(the UPDATE can only add flags):

```bash
sudo -u postgres psql -d finance -c "UPDATE accounts SET is_component = TRUE WHERE slug IN ('employer-match-401-k','reverse-rollover-401-k','traditional-401-k','roth-basic-401-k','after-tax-401-k')"
```

(Adjust the `psql` invocation to however this host runs Postgres.)

> **Expected divergence**: with the five flagged, the dashboard's net worth equals the
> sheet's **minus the After-Tax 401(k) bucket** — deliberate. The sheet double-counts that
> one, confirmed at all 37 historical snapshots. If you ever prefer the sheet's number
> reproduced exactly, one `PATCH /net-worth/accounts/{id}` with `{"is_component": false}` on
> `after-tax-401-k` does it.

### 7.4 First price refresh + ZI hygiene

Trigger it from **/portfolio** → **Refresh prices**, or `POST /api/v1/prices/refresh`. Expect
roughly **36 tickers updated**. One failure is expected and permanent: **ZI** (ZoomInfo,
delisted) returns *"no data returned"* on every run until it is deactivated — set `is_active`
false in the securities panel and the refresh stops trying.

Until that first refresh lands, annual income, yield and yield-on-cost render the stale
GOOGLEFINANCE values carried in from the sheet. Expected, not a bug — they correct themselves
on the first successful refresh.

### 7.5 Verify before trusting

| Check | Where | Expected |
|---|---|---|
| Net worth identity | /net-worth totals vs the sheet's NET WORTH row | equal with the five component flags set (7.3), less the After-Tax component by design |
| Taxes | /taxes, year by year | 2024 matches the sheet **to the cent except the state chain and the CG/NIIT split** (both deliberate, below); 2023 / 2025 / 2026 differ by the known sheet drifts (below), plus the CA divergence and the NIIT line where the year carries gains/investment income |
| Holdings | cost basis, per row | within ~$0.10 of the sheet (6dp shares × 4dp prices folding) |
| Scheduler | /settings → price refresh cron | day **names** (`10 13 * * mon-fri`), never numbers |

**The five documented tax divergences** — the four sheet drifts, plus one deliberate model
fix. D1 −31.20; D2 +405.50 and +117.85; D3 +4,918.92/93 at cents — each a place the
sheet's own columns disagree with one another; the app is the self-consistent model. The
fifth is different in kind — **CA capital-gains taxation (2026-08-25)**: California taxes
capital gains and all dividends as ordinary income, and the sheet's state chain never
added them in ANY year, so here the app is right and the sheet was wrong. For a year
carrying LTCG / qualified dividends / other CG the app's state tax is **≥ the sheet's**:
+12.00 for 2023 and +16.66 for 2024 at the stored inputs; 2025's state figures now MATCH
the sheet, because D2's CG-in-AGI drift had pushed the gains into its state chain by
accident (its +117.85 state half now reads sheet-vs-its-own-formula, not sheet-vs-app);
2026 carries no gains and is unchanged. **Do not "fix" any of these** — a reconciliation
that makes them vanish has introduced a bug, not removed one.

**Three more deliberate divergences (2026-08-31, tax-engine completeness):**

- **NIIT as an explicit line.** The sheet folded the 3.8% surcharge into its CG bracket
  rates (18.8/23.8) and never tested the income side; the app stores base CG rates —
  migration `f7d3b2a91c40` rewrote the exact folded pair, the importer translates it on
  every re-import, and a warning flags any leftover — and computes
  NIIT = 3.8% × min(net investment income, MAGI − threshold) as its own line.
  One nuance inside NII: the per-component clamps mean a short-term loss never offsets
  a long-term gain inside NII (the statute nets them first) — deliberate and
  formula-faithful, covered by the same do-not-fix rule. At the
  stored inputs: 2024 +75.59 NIIT / −6.81 CG (net **+68.79** total tax vs the sheet,
  total 72,824.61); 2025 +418.88 / −48.15 (net **+370.73**, total 90,421.49); 2023 sits
  under the threshold and 2026 has no investment income — both unchanged.
- **Capital-loss deduction reaches AGI.** The sheet modelled `capital_loss_deductions`
  (r27) and read it in no output formula; the app subtracts it in federal AGI, the state
  chain and MAGI (CA conforms to the $3k rule). Stored years all carry 0, so no
  historical total moved — future loss years will differ from the sheet by design.
- **SALT phase-down on true MAGI.** The >500k phase-down of the raised cap now tests
  AGI + netted capital gains, so a CG-heavy year's itemized *suggestion* can shrink
  toward the $10k floor where the old code (plain AGI) would not.

**Do not "fix" any of these** — the same rule as the five above.

**Four more deliberate changes (2026-09-23, "Will I owe?"):**

- **ESPP §423 qualifying cap.** A qualifying disposition's ordinary income is capped at the
  plan discount on the *offering-date* value — shares × subscription price × discount — as
  IRC §423(c) reads. The old formula took the stored subscription price for the
  already-discounted price and divided it back up by (1 − discount), but the app stores the
  undiscounted offering-date price there — so the cap falls to 85 % of the old figure (at a
  15 % discount); ordinary income moves only where the cap binds.
- **ESPP ordinary income is not a payroll wage.** It stays W-2 income for federal and state
  income tax but leaves the Medicare, Social Security and SDI bases (IRC §3121(a)(22)); the
  What-if's "real ESPP ordinary income is FICA-exempt" disclaimer went with the bug it
  apologised for.
- **Gross income counts ESPP gains.** `gross_income` — and so take-home and the effective
  rate — includes the ESPP short- and long-term gain components. No stored year carries an
  ESPP component on the 2026-09-23 data, so none of these three moved a stored figure.
- **Nothing is paid before a person's first paycheck profile.** A grid check dated on or
  before the earliest profile's effective date counts as $0 and is not counted, and the
  Paycheck pace strip and the calendar's paydays follow the same rule. Grace's projected
  withholding goes $5,850.00 → $1,950.00 (8 checks from Sep 16) and her Paycheck pace figures
  shrink the same way; a household whose first profile starts on or before Jan 1 is
  byte-identical. The calendar's Jan 15 and Apr 15 amounts for LAST year follow the rule too: a
  first profile dated after last year's checks withholds nothing for that year, so its
  shortfall or balance is the whole bill (on the 2026-09-23 data no one is affected — Edward's
  first profile is Jan 1, 2026, and Grace's 2026 is already her 8 checks).

**Do not "fix" these either.** The "Will I owe?" card's *Your inputs vs your records* strip
flags a typed input that differs from Paycheck, RSU grants or ESPP lots by more than $250 of
tax; it never writes one — the tax inputs stay typed by hand.

**On the cron**: a legacy numeric day-of-week (`10 13 * * 1-5`) is misread by the scheduler
(APScheduler counts `0` as Monday, so the whole range slips a day) *and* makes the settings
form's first Save fail with a 422 until it is rewritten with names. A shipped repair
migration fixes the one mis-seed we know of automatically; this check catches any other
numeric variant.

### 7.6 Routine deploy

Plans 5 and 6 add **zero migrations** — the Alembic head stays `e5b93d0a416f` — so this
deploy is order-safe (4.3 does not apply) and needs none of 7.2–7.5:

```bash
cd ~/personal-finance-dashboard
git pull && docker compose -f docker-compose.prod.yml up -d --build
```

Then verify: `curl -sk https://localhost/api/v1/health` → `{"status":"ok"}`, log in, and
spot-check **/** (Overview), **/taxes** and **/settings**.

> **Addendum (2026-08-17)**: the *zero migrations* line above held through Plan 6 only.
> The portfolio-performance-chart merge adds **one additive migration** —
> `portfolio_value_history`, chained onto that head (4.3 respected) — so the head becomes
> `705ec03f614f`. It runs at backend boot like every other, so the command above is still
> the whole deploy, and it is order-safe both directions: old code never touches the table,
> and the downgrade just drops it. The spot-checks shift too — **/** (Overview) now
> carries the portfolio performance chart where the allocation-by-type donut did (the
> donut stays on **/portfolio**), and both it and **/portfolio**'s new Performance panel
> read *"No performance history yet"* until the next import (7.2) seeds the table:
> expected on a first deploy, not a regression.

> **Addendum (2026-08-20)**: rich dividend tracking adds one more additive migration —
> `b3d47a1c9e62`, chained on `705ec03f614f` and applied at boot like every other — and the
> first refresh after it backfills roughly a year of `source='auto'` dividend rows by
> itself, so **/portfolio** → **Dividends** fills in without any extra step.

> **Addendum (2026-08-21)**: the RSU vesting + withholding build adds one more additive
> migration — `983a8ec3f1cd` (`rsu_grants`), chained on `b3d47a1c9e62` and applied at boot
> like every other. The table is **dashboard-only**: workbook imports never read or write
> it (pinned by test), so re-imports are unaffected; the downgrade is a bare `drop_table`
> with no foreign keys in or out and no old-code references, order-safe both directions.
> The spot-checks grow again — **/comp** carries the RSU grants card and the computed
> vesting schedule below the trajectory (both empty until grants are entered, and a review
> with refresh RSUs and a conversion price but no linked grant offers a seed chip that fills
> the form in one click), and
> **/taxes** carries the *"Will I owe?"* withholding tracker on the **current** calendar
> year alone: absent on a settled year by design, not a regression. The `espp_ticker`
> setting doubles as the employer/RSU ticker — without it the schedule renders unpriced
> and says so.

> **Addendum (2026-08-28)**: historical ex-dividend markers add one more additive
> migration — `e4a7c92b6d18` (`security_dividend_events` + a `securities` marker column),
> chained on `d3b8e05fa726` and applied at boot like every other. The 08-20 "backfills
> roughly a year" note above stays the LEDGER's whole story; this table is display-only
> annotation data (ex-dates + per-share, never dollar amounts) that the first refresh
> after deploy deep-fetches once per security so the **/portfolio** performance chart's
> pre-window era shows its ex-dividend markers. A blocked provider marks nothing and
> retries on every refresh until it answers; zero-payer tickers are marked done and never
> refetched. Workbook imports never touch the table (pinned by test).

> **Addendum (2026-08-31)**: the tier-1 tax-completeness batch adds one **guarded data
> migration** — `f7d3b2a91c40`, chained on `e4a7c92b6d18` — rewriting exact folded
> capital-gains rates (`0.1880 → 0.1500`, `0.2380 → 0.2000`, all years and statuses) now
> that NIIT is computed as its own line. It runs at boot like every other; the downgrade
> restores the folded pair under the same exact-match guard (documented asymmetry: a
> genuinely-base-rate year re-folds on downgrade, which the old engine's advisory then
> names). After deploy, /taxes totals for investment-income years shift by the NIIT
> entries in §7.5 — expected, not a regression.

> **Addendum (2026-09-01)**: the AI assistant adds **zero migrations** — its two settings
> ride the existing `app_settings` table — so this deploy is order-safe and the command
> above is the whole deploy. New optional env: `NVIDIA_API_KEY` (Part 3.2). Spot-checks
> gain one: open the ✦ drawer and ask a question; with no key configured it shows the
> setup note instead. The export snapshot now redacts the key row (`manifest.json` lists
> the redaction), and SSE streaming rides `X-Accel-Buffering: no` + keepalive pings, so
> `nginx.conf` is untouched.

> **Addendum (2026-09-04, data lifecycle)**: one additive migration — `c3a7e19d5b42`
> (`change_log`, `lifecycle_runs`, `user_preferences`), chained on `b8e4d17c2a90` and applied
> at boot like every other; the downgrade drops the three tables and nothing else references
> them. The deploy needs two one-time steps beyond `up -d --build`: the compose file now
> mounts the `finance-data` volume at `/data` (`DATA_DIR=/data`) for the nightly snapshots
> and restore points — created automatically on the first `up`; and the role grant
> `ALTER ROLE finance CREATEDB;` (5.3) so the backup script's verify phase can run. Until
> the grant lands, the System card says "not verified — createdb failed" and Data health
> warns; the dumps themselves are unaffected. The first stored snapshot appears at 23:30 PT
> (a boot after that hour catches up within seconds); `/settings` gains four cards —
> Backups & snapshots, Restore, Activity, Data health — and every month save and delete
> now carries an Undo.

> **Addendum (2026-12-17, account connections)**: one additive migration — `f12026121701`
> (six tables: `connections`, `connection_accounts`, `connection_split_members`,
> `balance_readings`, `account_rules`, `sync_months`), chained on `f12026120701` and applied at
> boot like every other. Old code never reads the new tables, but it cannot boot on a database
> stamped with this revision (see Rollback below); the downgrade drops the six tables, and with
> them the links and their spent Plaid slots. None of the six is exported or restored. Back up first, since the tables hold Plaid tokens that cost a
> slot to re-issue: `pg_dump -Fc -h localhost -U finance finance >
> ~/backups/pre-connections-$(date +%Y%m%d-%H%M).dump`. Add the provider keys to `.env` (Account
> connections above) before the `up -d --build`; without them the app boots exactly as before and
> the Connections page says what is missing. Verify after the health check:
> `docker compose -f docker-compose.prod.yml exec backend alembic current` names `f12026121701`; the six tables exist (`\dt` in psql); the backend log has
> `account read scheduled: '0 6 * * *' (America/Los_Angeles)`; the Connections page shows both
> providers as set up; Data health lists a `connections` check; the
> existing pages open as before. The daily read runs at 06:00 PT; a restart that spans it catches
> up a few seconds after boot. Rollback: step the revision back first, because boot runs
> `alembic upgrade head` and the old code stops on a revision it does not know. With **no login
> linked**: `docker compose -f docker-compose.prod.yml run --rm --no-deps backend alembic downgrade f12026120701`
> with the new image still built (it drops the six tables), then `git checkout 9b380012` and
> rebuild. With **logins linked**, the downgrade would delete them and their Plaid slots; use
> `… backend alembic stamp f12026120701` instead, which moves only the marker and keeps the tables
> (the old code never reads them). To come forward again after a stamp, build the new image and run
> `… backend alembic stamp f12026121701` **before** starting it, or boot's `upgrade head` would try
> to create tables that already exist.

That restart re-reads `price_refresh_cron` (4.2). If it happens to span **13:10 PT**, the
day's scheduled price refresh is skipped — the **Refresh prices** button recovers it. Run the
4.4 cache-control check once after the first deploy carrying the split route chunks.

### 7.7 Parallel-run & retiring the sheet

Run both systems for **at least one full monthly cycle** before trusting the app alone: do
the monthly update (balances on the 1st, the ended month's spending once it has posted) in the
**/update** wizard *and* in the sheet, then compare the net-worth
summary, spending totals, holdings market value, and — if a tax year changed — the /taxes
summary. Judge every difference against 7.5: the After-Tax offset and the five documented tax
divergences are expected, anything else is not. One clean cycle and the sheet stops being updated — keep it
as a frozen archive, which the importer remains able to re-consume if 7.2 is ever needed
again.

Before calling it done, close out the security items:

- **Revoke the deploy token.** The 3.1 clone embeds the read-only PAT in the remote URL.
  Revoke it on GitHub and re-point the remote at the plain URL (the next `git pull` will ask
  for credentials — issue a fresh short-lived token then):
  ```bash
  git remote set-url origin https://github.com/edw-li/personal-finance-dashboard.git
  ```
- **Optionally rotate the prod secrets** in `.env` — `SECRET_KEY`, `POSTGRES_PASSWORD`, the
  `OCI_*` pair. Rotating `SECRET_KEY` invalidates existing logins; expected.
- **Confirm the backups are real**: the nightly cron ran within the last 24 h
  (`tail /home/ubuntu/finance-backup.log`, and the object is in the bucket), and do one
  restore drill end to end (5.5). Cutting over onto an unverified backup is the one failure
  this runbook cannot undo.

## Sandboxes (planning what-ifs)

Three pages carry a sandbox — Paycheck's **Try it**, Taxes' **What if**, Projection's **Scenario**.
A sandbox's live scenario lives in the page URL as a repeated `whatif=` query parameter, one entry
per knob or leg in the server's own wire vocabulary: `whatif=trad_401k_pct:0.15`,
`whatif=sale:7:40:62.50:S` (security 7, 40 shares, $62.50, short-term), `whatif=espp:3`,
`whatif=qualified_dividends:null`, `whatif=annual_return:0.06`, `whatif=retire:2:2035-06`,
`whatif=plan_until:2075`, `whatif=vests:0`. The
URL is the state: copy it and the recipient sees the same scenario; a drag is written
replace-style, so the back button leaves the page rather than replaying slider positions.
Unknown entries are dropped on arrival and the URL rewritten without them; the older
`?whatif=TICKER` and `?whatif-lot=` links still work and are normalized into the new form. On
Taxes the page's own `?year=` rides alongside (it is the scenario's scope, and the assistant's
links carry it); the composition card's separate drill is `?comp=`.

**Nothing in a sandbox writes to the database.** Previews go to pure endpoints —
`POST /paycheck/preview`, `POST /taxes/what-if`, `GET /projection` — through the read-only client
path, so they never invalidate the page cache; a test (`backend/tests/test_sandbox_purity.py`)
walks every such route under a flush guard and asserts every table's row count is unchanged, and a
frontend conformance test asserts no sandbox module imports the mutating client. The only writes
are the explicit **Apply** actions, which reuse the page's existing forms and endpoints after a
confirmation: Paycheck pre-fills the profile form (you click its own Add profile), Taxes writes
input overrides through the inputs editor's PUT, Projection has no Apply. Up to three scenarios
per page can be pinned in the browser (`localStorage`, knobs only — pins re-run against live data
on every visit and are never part of a link).

**Projection — moved by design (2026-09-23 correctness batch; do not "fix" these).** The starting
balance is the current snapshot's — the one the Overview shows, so next month's balances recorded
early count, named on the tile "as of Sep 22 · provisional". Scheduled RSU vests are included by
default — each vest after the starting balance's date, at today's employer quote less the calendar's
≈ 32.23 % sell-to-cover, stopping at the primary's retirement (`vests:0` leaves them out) — so the
FI date moves earlier. A link or pin saved before this that raised `monthly_contribution` to stand
in for vests now counts them twice: lower it, or add `vests:0`. A retirement month now splits the
plan into phases: while one of you works, that person's payroll saving and employer match continue
and their pay is assumed to cover spending (a note says when it does not); from the last retirement
on, the projection withdraws your annual spend each year in today's dollars (taxes on withdrawals
and Social Security are not modelled). The old "the balance simply stops moving" behaviour is gone,
and a balance that has been at or above $0 never goes below it in any phase — a negative typed
contribution bottoms out at $0 and counts as running out — while a negative starting balance is
debt, paid down as before, and money going out while it is still below $0 counts as running out too.
The headline FI date is the simulation's median reach, with the months 1 in 10 and 9 in 10 paths get
there; "Money lasts" is the share of the same 500 paths that last through a plan-until year (a knob,
or a lasting default under Settings › Plan assumptions; a later year lengthens the horizon, adding
months to every simulated path without re-dealing it). The Historical trend is a curve fitted to
recorded net worth, not a forecast. `GET /projection` answers from a result cache — the serialized
response per data fingerprint (the sixteen tables it reads, narrowed to the settings and the
employer quote it uses), product day and knobs — and runs its Monte Carlo in a worker thread, one at
a time.

## Development — running the tests

**Backend** — from `backend/`, with the dev Postgres from `backend/docker-compose.yml` running
(127.0.0.1:5433). The test database is created on first use and its schema rebuilt once per run.

- `pytest -q` — the whole suite, serially: ~2,330 tests in about 2½ minutes on the dev box
  (137-144 s, 2026-09-23). This is the default, and what CI runs.
- `pytest -q -n 4` — the same suite on four pytest-xdist workers: about 1 minute (58-60 s). `-n`
  comes from pytest-xdist, so install `requirements-dev.txt` first
  (`pip install -r requirements-dev.txt`). For a lone full run; when other suites already share
  the box, stay serial.
- `FINANCE_TEST_DB=<name>_test_<suffix> pytest …` — one database per concurrent runner (a worktree
  lane, a second terminal): two runs on one database wipe each other's rows and can hang. Under
  `-n`, worker N uses `<FINANCE_TEST_DB>_gw<N>` (`finance_test_gw0` … `_gw3`), created on first use
  and reused by later runs — drop those with the base database when a lane is done.

**Frontend** — from the repo root: `npm test` (vitest, ~3,900 tests, about 2½ minutes).

## Troubleshooting

**Local development on Windows: every wizard load or month switch takes ~2 s** — the local
`backend/.env` `DATABASE_URL` points at `localhost`, and on the Windows Proactor loop
`asyncio.open_connection('localhost', …)` tries `::1` first while PostgreSQL listens on
`127.0.0.1` only: every overflow pool connection past `pool_size=5` pays ~2,035 ms before
falling back (measured 2026-09-13; nine parallel wizard feeds open several). Set the host to
`127.0.0.1` in the local `DATABASE_URL` (`postgresql+asyncpg://…@127.0.0.1:5433/…`) and restart
uvicorn; the wizard's first content then lands under a second. Production uses
`host.docker.internal` on Linux, where a refused `::1` returns instantly.

**Backend unhealthy / compose up fails** — `docker compose -f docker-compose.prod.yml
logs backend`. Alembic or seed errors print there; the healthcheck exists precisely so
these fail the deploy instead of 502ing.

**`no pg_hba.conf entry for host "172.x.y.z"`** — the container's subnet isn't covered.
The `172.16.0.0/12` line in 2.3 covers all Docker bridges; check it was added and
`sudo systemctl restart postgresql`.

**Backend can't reach Postgres at all** — confirm the bridge gateway:
`docker network inspect personal-finance-dashboard_default | grep Gateway`, then check
`listen_addresses` includes `172.17.0.1` (that's what `host.docker.internal` maps to)
and restart Postgres.

**Postgres fails to start after a reboot** — rare race: Postgres binds `172.17.0.1`
before Docker creates the bridge. `sudo systemctl restart postgresql` fixes it; if it
recurs, set `listen_addresses = '*'` (safe here: pg_hba + the iptables DROP still deny
outside access).

**Site unreachable at `https://<public-ip>`** — security list missing 80/443 (1.3),
containers down (`docker compose ps`), or the frontend container crash-looping on an
nginx config/cert-path error (`docker compose logs frontend`).

**Browser cert warning** — expected in IP mode (self-signed; see 3.4 to silence). In
domain mode via the domain it is *not* expected — re-check Part 6 step 2.

**Login fails with a CORS error in the browser console** — `CORS_ORIGINS` must exactly
match the origin in the address bar (scheme included, no trailing slash). Edit `.env`,
then `docker compose -f docker-compose.prod.yml up -d` to recreate the backend.

**(Domain mode) Cloudflare 521/522** — Cloudflare can't reach the origin: security list,
containers down, or DNS record pointing at the wrong IP.

**(Domain mode) Cloudflare 526** — TLS mode is Full (strict) but the origin cert wasn't
installed correctly (Part 6 step 2).

**`start.sh: not found` or exec format errors in the backend container** — CRLF line
endings sneaked into a checkout. Verify on the server: `od -c backend/start.sh | head -2`
must show `\n`, never `\r \n`. (`.gitattributes` prevents this; a Linux clone is safe.)

**Ports 80/443 time out but the security list is right** — Docker's iptables chains were
clobbered (e.g. by restoring saved rules after Docker started): `sudo systemctl restart
docker`.

**Backup fails: `SignatureDoesNotMatch ... The secret key required to complete
authentication could not be found. The region must be specified if this is not the home
region for the tenancy.`** — the request's signature named the wrong region. The script
passes `OCI_REGION` as boto3's `region_name` precisely for this; if it still occurs:
(1) `OCI_REGION` doesn't match the region the *bucket* lives in — check the console's
region picker while viewing the bucket; (2) the customer secret key was generated
seconds ago — IAM replication to non-home regions can lag a few minutes; (3) the
access/secret pair is mismatched — regenerate under My profile → Customer secret keys
and re-copy both values.

## Security notes

- The repo is private; the server's GitHub token is fine-grained, read-only, expiring.
- `.env` holds every secret — `chmod 600`, never committed (`.gitignore` +
  `.dockerignore` both exclude it, so it can't leak into the git history *or* image
  build context).
- Postgres: bound to localhost + Docker bridge, scram auth, iptables DROP on 5432, OCI
  security list closed. Only 22/80/443 are reachable from outside.
- All traffic is TLS-encrypted. The self-signed cert doesn't prove the server's identity
  to a first-time browser (trust-on-first-use) — import it into your trust store, or use
  domain mode (Part 6), to close that gap.
- The whole app sits behind JWT auth. The public surface is `/login`, `/api/v1/health`
  and `/api/v1/calendar/feed.ics` — the last one carries its own credential in the
  query string (see **Calendar feed tokens** below).
- Backups live in a private bucket under scoped S3 credentials, optionally encrypted
  before upload with `gpg --symmetric` — set `BACKUP_PASSPHRASE` in `.env` (see 5.3);
  plaintext dumps print a warning per run.

### Calendar feed tokens

Settings → **Calendar feed** mints subscription links of the form
`https://<host>/api/v1/calendar/feed.ics?token=<43-char token>`. The token IS the
credential: anyone holding the URL can read every calendar event and its amounts, with no
login. Only its sha256 is stored, and the plaintext is shown once at creation — the server
cannot show it again.

**Keep tokens out of logs.** A credential in a query string is one careless log line from
being permanent, so the deploy is set up to never write one:

- `backend/start.sh` runs uvicorn with `--no-access-log`. nginx fronts every request, so
  nothing is lost; error logs and tracebacks are untouched.
- `nginx.conf` defines a `no_query` log format that logs `$uri` — the path with **no**
  query string. `$request`, `$request_uri` and `$args` would each leak the token, so do not
  "tidy" the format back to the stock `combined`.

One gap remains by design: nginx's **error** log prints the full request line, so a 502 or
an upstream timeout on a feed poll writes that token into `error.log`. Treat any error log
you copy off the server, paste into an issue, or ship to a log service as containing live
credentials.

**Rotating a token** — there is no edit, only replace:

1. Settings → Calendar feed → **New feed link**, copy the URL it shows once.
2. Re-subscribe the calendar app to the new URL (Google: Other calendars → From URL;
   Apple: File → New Calendar Subscription), then delete the old subscription.
3. Settings → Calendar feed → **Revoke** on the old link. Revoking is immediate and
   permanent: the next poll on that URL gets a 404 and the calendar stops updating.

Revoke on any suspicion — a leaked link, a lost phone, a shared screenshot. The `Last used`
column shows when each link last fetched (bumped at most hourly), which is how you tell a
link nothing is using from one that is.
