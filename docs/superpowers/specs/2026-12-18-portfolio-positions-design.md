# Portfolio positions kept up to date from linked brokerage accounts (2026-12-18)

Builds on the 2026-12-17 account connections design (`2026-12-17-account-connections-design.md`, "the
connections spec" below). Section numbers there are written "connections §N"; plain "§N" is this document.

All names and figures here are invented: "Example Brokerage", the employer ticker `ACME`, plan fund codes
`PLN1`/`PLN2`, public tickers `ACMT`/`ACMX`. The rule of connections §3.6 holds for everything built from this
document: no real institution, person, ticker, fund or figure in code, tests, comments, docs or commits.

## 1. Outcome and limits

The daily read of a brokerage account already asks what the account holds. Today only the account's total
reaches the books (the Monthly update). After this change the same read also keeps **Portfolio** up to date:
for every holding of a linked brokerage account, the share count and the cost basis on Portfolio follow the
brokerage, with no typing.

- The ledger (`position_transactions`) and its fold stay as they are. A linked holding is **one ledger row
  owned by the link** (`source = 'sync'`, an undated buy), rewritten whenever a read changes it. Holdings,
  allocation, the weekly value snapshot, dividends, employer exposure and the tax what-if all read the fold,
  so they follow without change.
- Which brokerage account keeps which Portfolio account is chosen once, on the Connections page, in a new
  **Portfolio** column. The first time, a preview shows exactly what will change. After that every read is
  applied on its own; nothing is confirmed again.
- Every figure can be overridden per holding (shares, cost), a holding can be left off the page, and a
  holding with no public quote can be shown as a public ticker (a stand-in).
- Portfolio › Manage gains a **Positions** tab (the default): one line per holding, grouped by account, with
  each account's heading frozen while its holdings scroll. The existing ledger stays beside it as
  **Transactions**, unchanged, for dated buys, sells and splits typed by hand.

Limits, on purpose:

- Only SnapTrade accounts report holdings (connections §6.3). Plaid logins are bank and card logins here.
- Dividends actually paid and realized gains are **not** read from the brokerage's activity list. A linked
  position has no dates, so XIRR and Realized stay as empty for it as they are today.
- One brokerage account keeps one Portfolio account (an awards account keeps two, §5.4). A Portfolio account
  is kept by at most one brokerage account.
- An unlinked Portfolio account stays typed exactly as today.

## 2. Rules that hold everywhere

1. **Typed rows are never changed by a read.** A read writes only `source = 'sync'` rows, and only in the
   Portfolio accounts of an active link. The one time typed rows are removed is when the reader confirms a
   link's preview (§7), and what was removed is kept so it can be put back (§7.4).
2. **A figure the reader set is never overwritten while it stands.** It lapses on its own at the first
   successful read on or after the 1st of the next month, unless the reader ticked "keep" (§5.6).
3. **A holding is never removed on a doubtful answer** (§5.7).
4. **Nothing here needs the provider at request time.** The preview, the link and every edit work from the
   newest stored reading. Only the sync talks to SnapTrade.
5. **No confirmation after the first.** There is no queue of proposed changes; the record of what each read
   changed (§4.3) is for reading, not for approving.
6. Connections §3 holds unchanged: secrets (§3.5, §5.3), invented names and figures (§3.6), a provider failure
   is one login's problem (§3.8). Nothing held (a symbol, a count, a price, a cost) is ever logged.
7. Money is `Decimal`. Shares are quantized to 6 places, money to cents, per-share prices to 4 places, all
   half-up unless a rule below says otherwise.

## 3. What the provider reports (verified live, read-only, 2026-12-18)

`GET /accounts/{id}/positions/all` — each entry of `results` carries, beside `units`, `price`, `currency`
and `instrument{kind, symbol, raw_symbol, description, exchange}`:

- `cost_basis`: a string, the **average cost per share** (not a total). Retail brokerage accounts and a
  health savings account report it for every position. A workplace retirement plan and an equity awards
  account report `null`.
- `cash_equivalent`: `true` on a money-market core position (uninvested cash), absent or `null` otherwise.
- `instrument.kind`: `stock`, `etf`, `adr`, `mutualfund`, `crypto`, `other`, … `instrument.exchange`: a
  market code string (`XNAS`, `ARCX`, …) or `null`. A retirement plan's funds are `kind: other` with no
  exchange and a plan-internal code as the symbol; crypto has no exchange.

Positions plus cash do **not** add up to the account's reported value to the cent: across accounts the
difference ran from 0% to 5% of the value on one day (the total and the position prices are refreshed at
different moments). §5.7 is written around that.

`GET /accounts/{id}/activities` (no query parameters) — `{data: [...], pagination: {offset, limit, total}}`,
newest first, up to 1000 rows in one answer (about two years for the accounts seen). Rows carry `id`, `type`,
`description`, `symbol{symbol, raw_symbol, …}`, `units`, `price`, `amount`, `trade_date` (ISO timestamp). An
equity awards account lists each vest as `type: DEPOSIT` with `units` and `price: 0`; its description names
either the award ("RESTRICTED STOCK DEPOSIT") or the purchase plan ("EMPLOYEE STOCK PURCHASE PLAN …").

## 4. Data model

Three new tables on the connection side, one new column, one new index, one new vocabulary value. Migration
`f12026121801`, chained on `f12026121705` (§12).

The three tables are **not exported** (added to `EXCLUDED_TABLES` and its pin). They hold **no foreign key
into an exported table** (connections §4.7): a Portfolio account is named by its **label**
(`portfolio_accounts.label` is unique and immutable) and a security by its **ticker**, both resolved when
used. Foreign keys among the connection-side tables are real.

### 4.1 `portfolio_links` — one brokerage account that keeps Portfolio accounts up to date

| Column | Type | Notes |
|---|---|---|
| `id` | serial PK | |
| `connection_account_id` | int, FK → `connection_accounts.id` ON DELETE CASCADE, **unique** | |
| `account` | varchar(120), not null | Portfolio account label |
| `rest_account` | varchar(120), null | awards link only (§5.4): the label for shares that are not ESPP |
| `award_cost` | varchar(8), not null, default `'close'` | `close` or `none` (§5.5); meaningful only with `rest_account` |
| `status` | varchar(12), not null, default `'active'` | `active` or `paused` |
| `paused_reason` | text, null | a sentence for the reader |
| `problem` | text, null | set when the last application failed, cleared when one succeeds |
| `before` | JSONB, null | the typed rows removed when the link was confirmed (§7.4) |
| `linked_at` | timestamptz, not null | |
| `applied_at` | timestamptz, null | when a reading was last applied |
| `applied_reading` | date, null | that reading's `reading_date` |

`account` and `rest_account` together are unique across all links, checked in Python (`LINK_STATUSES`,
`AWARD_COSTS` vocabularies are Python tuples, as every connection vocabulary is).

### 4.2 `portfolio_link_positions` — what a link remembers about one holding

| Column | Type | Notes |
|---|---|---|
| `id` | serial PK | |
| `link_id` | int, FK → `portfolio_links.id` ON DELETE CASCADE | |
| `part` | varchar(8), not null | `all`, or `espp` / `rest` for the employer's stock in an awards link |
| `symbol` | varchar(64), not null | the brokerage's symbol, upper-cased (a plan fund's code can be longer than a ticker; a symbol longer than this is not a position) |
| `name` | varchar(120), null | |
| `kind`, `exchange` | varchar(24) / varchar(16), null | as reported |
| `shown_as` | varchar(20), null | ticker it is shown as; null = its own symbol |
| `left_off` | bool, not null, default false | |
| `units` | numeric(18,6), null | last read |
| `price` | numeric(14,4), null | last read |
| `reported_cost` | numeric(20,8), null | per share, last read; null when the brokerage reports none |
| `carried_cost` | numeric(14,2), null | dollars (§5.5) |
| `carried_units` | numeric(18,6), null | the brokerage units `carried_cost` covers |
| `own_shares` | numeric(16,6), null | the reader's figure |
| `own_shares_on` | date, null | product day it was set |
| `own_shares_keep` | bool, not null, default false | |
| `own_cost` | numeric(20,10), null | per share |
| `own_cost_on` | date, null | |
| `own_cost_keep` | bool, not null, default false | |
| `shares` | numeric(16,6), null | what the Portfolio row holds now (null = no row) |
| `cost` | numeric(14,2), null | its cost basis |
| `follow_shares` | numeric(16,6), null | what it would hold with no figure of the reader's |
| `follow_cost` | numeric(14,2), null | |
| `quote` | numeric(14,4), null | the stand-in price used, when shown as another ticker |
| `cost_source` | varchar(12), not null | `reported`, `lots`, `carried` or `none` |
| `needs_choice` | bool, not null, default false | no usable ticker (§5.2) |
| `missing_since` | date, null | the day of the first whole reading that no longer listed it |
| `updated_at` | timestamptz, not null | |

Unique `(link_id, part, symbol)` (`uq_portfolio_link_positions_link_id`).

### 4.3 `portfolio_link_changes` — what the reads changed

| Column | Type | Notes |
|---|---|---|
| `id` | serial PK | |
| `link_id` | int, FK → `portfolio_links.id` ON DELETE CASCADE | |
| `position_id` | int, null, FK → `portfolio_link_positions.id` ON DELETE SET NULL | |
| `at` | timestamptz, not null | |
| `account` | varchar(120), not null | Portfolio account label at the time |
| `ticker` | varchar(20), null | null for a line about the link itself |
| `kind` | varchar(12), not null | `linked`, `unlinked`, `paused`, `added`, `removed`, `shares`, `cost`, `lapsed`, `set` |
| `text` | varchar(200), not null | what changed |
| `detail` | varchar(200), null | how |

Index on `(link_id, at)`. Lines older than 400 days are deleted at the end of each sync run
(`CHANGE_RETENTION_DAYS`).

### 4.4 `balance_readings.deposits`

JSONB, null. Stored only for an account that holds the employer's stock with no reported cost (§6.2): the
employer-stock deposits the brokerage lists, newest first, `[{"on": "2026-12-09", "units": "42", "award":
true}]`. `award` is false when the description names a purchase plan.

### 4.5 `balance_readings.holdings` entries

Each stored entry gains `"cost"` (decimal string or null), `"cash_equivalent"` (bool), `"kind"`, `"exchange"`.
No schema change (JSONB). An entry stored before this change has no `"cost"` key; a list with entries of
which none has that key was read before this change and cannot seed a link (§7.1 `ready`). An empty list
can: an account that holds nothing has nothing to cost.

### 4.6 `position_transactions`

- `TRANSACTION_SOURCES` gains `'sync'`.
- New partial unique index `ux_position_txn_sync` on `(portfolio_account_id, security_id)` where
  `source = 'sync'`, declared in the model and the migration: one link row per security per account.

A sync row is `type = 'buy'`, `txn_date = NULL`, `notes = NULL`, `import_key = NULL`, appended at
`next_sort_index()` under `order_lock(PositionTransaction)`. Its figures come from the position's shares `S`
and cost `C`: `price = floor(C / S)` to 4 places and `fees = C − S × price` in cents rounded half DOWN (null
when zero, never negative). The fold's cost basis for the row is then within half a cent of `C`, and exactly
half a cent only below it, so to the cent half up — as Holdings and the link's preview round a fold — it is
`C`, whatever `S` is (half up on the fees would fold a remainder of exactly half a cent a cent high).

Figures no row can hold (a count of 10¹⁰ or more, a cost basis of 10¹² or more, a cost per share of 10¹⁰
or more) give the position no cost at that read: its row stays as the last read left it, and when that
cannot be written either it has no row. A carried cost keeps to the same bound where it is worked out
(§5.5): one that would grow to 10¹² or more does not grow that read, and an average of the reader's that
comes to as much is not what is carried on. Nothing typed can overflow a column into an error.

## 5. The rules for one holding (`services/connections/position_rules.py`, pure)

No DB, no HTTP, no clock. Given what the brokerage reported, what the link remembers and a small context, it
answers what each Portfolio row should hold. Everything else (§6–§8) calls it.

### 5.1 Inputs

- `Holding` (`providers/base.py`), extended: `symbol, name, units, price, cost, cash_equivalent, kind, exchange`.
- `Remembered`: the stored columns of §4.2 that are settings or state (`part, symbol, shown_as, left_off,
  carried_cost, carried_units, own_shares, own_shares_on, own_shares_keep, own_cost, own_cost_on,
  own_cost_keep, missing_since`).
- `Context`: `today`; `lapse` (true only when applying a successful read); `awards` (the link names a
  `rest_account`), `employer` (the ESPP ticker or None), `award_cost`; `lots` (unsold ESPP lots as of
  `today`: units and purchase price each); `deposits` (§4.4, or None when not read); `quotes` (latest price
  by ticker); `closes` (the employer's daily closes by date); `known` (for each ticker that has a security:
  whether it is manual-priced); `whole` (§5.7); `read_on`, the day of the reading being worked out (§5.7;
  `today` when not given). `today` is the day the rules run: what lots are held and when a figure of the
  reader's lapses (§5.6) go by it; whether a holding no longer listed goes by `read_on`.

### 5.2 Which holdings become positions, and under which ticker

1. A holding with `cash_equivalent` is never a position. It is listed as left out ("the account's cash
   position is left off until it is invested").
2. A holding whose `units` could not be read changes nothing this read: its row and state stay as they were.
3. In an awards link, the holding whose symbol is the employer ticker becomes two parts (§5.4). Every other
   holding is part `all`; in an awards link it goes to `rest_account`.
4. **Public** = the holding reports an exchange. A public holding is shown as its own symbol unless
   `shown_as` says otherwise; a security is created for it when none has that ticker (§6.4).
5. A holding that is **not public** (a plan fund, crypto, a private company):
   - with `shown_as` set: shown as that ticker (a stand-in, §5.3);
   - else, when no security has its symbol and the symbol is a valid ticker: shown as itself, as a
     manual-priced security priced from each read (§6.4);
   - else, when the security with its symbol is manual-priced: shown as itself;
   - else (a quote-fed security happens to have that symbol): `needs_choice` — no row until the reader
     chooses what to show it as.
6. `shown_as` must name an existing security, and no two positions of one Portfolio account may be shown as
   the same ticker; both are refused when saved (§7.2, §8.2).

### 5.3 Shares

- Shown as its own symbol: `follow_shares = units`.
- Shown as another ticker (a stand-in): `follow_shares = units × price ÷ quote`, where `quote` is the
  stand-in's latest price. So the page's value equals the brokerage's value at every read. With no price or
  no quote it cannot be worked out: the row and state stay as they were (`unvalued`).
- `shares = own_shares` while the reader's figure stands, else `follow_shares`.

### 5.4 The employer's stock in an awards account

An awards link divides the one count the brokerage reports for the employer ticker by the ESPP lots, as
connections §8.5 divides its value:

- `lot_units` = the units of the lots held on `today` (`shares.unsold_units`).
- part `espp` → `account`: `units = min(held, lot_units)`.
- part `rest` → `rest_account`: `units = held − espp units`.
- A part with zero units is not held: its row is removed at once (the count says zero; this is not §5.7).

### 5.5 Cost

`follow_cost` is a dollar total:

| Case | `cost_source` | `follow_cost` |
|---|---|---|
| part `espp` | `lots` | Σ lot units × purchase price over the unsold lots, scaled by `espp units ÷ lot_units` when the account holds fewer |
| the brokerage reports a cost | `reported` | `units × cost` |
| part `rest`, `award_cost = 'none'` | `none` | `0` |
| otherwise | `carried` | `carried_cost` after the carry rule below |

**The carry rule.** `carried_cost` covers `carried_units` brokerage units (plan units for a stand-in, never
stand-in shares). At a read with `units` now:

- `units = carried_units`: unchanged.
- `units < carried_units`: `carried_cost × units ÷ carried_units` — shares that leave take their average cost.
- `units > carried_units`: `carried_cost + added(units − carried_units)`.
- No carried cost yet (a holding that appeared after the link): `added(units)`.
- With no usable price where one is needed, nothing is carried this read; the next read tries again. The
  same when the grown figure would be 10¹² or more (§4.6).
- **A cost the brokerage stops reporting.** When the last read found a reported cost (its `reported_cost`,
  `follow_cost` and `units` all known) and this one reports none, the carry starts from `carried_cost =
  follow_cost` covering `carried_units = units` of the last read — never from a carried figure older than
  that — and the rules above then apply this read's units to it. A carried cost the reader types in a
  re-review of that same reading stands instead (§7.1; the save clears the remembered `reported_cost`).
  Where the reader's cost per share stood at the last read (`own_cost`, not lapsing at this one), theirs was
  the row's cost, so theirs is what is carried on: `carried_cost = own_cost × follow_shares` of the last
  read (the brokerage's `follow_cost` when theirs comes to 10¹² or more, which no row holds). For an
  unchanged count the row's cost does not move at the switch. `own_cost` stays stored and stands aside while
  the cost is carried (a carried cost has no figure per share, §5.6): it lapses as any figure does, a
  carried cost the reader then sets drops it (§7.1, §8.2), and when the brokerage reports a cost again it is
  the cost again (`S × own_cost`), so one read without a reported cost never costs the reader a figure they
  kept.
- **A holding held over.** A position this read leaves as it was (a stand-in that cannot be valued, a count
  not read, a holding not listed) keeps its row, but for what the reader has decided since, which does not
  wait for the read that can next count or value the holding. A carried cost the reader set with no
  `carried_units` beside it ("as of now": §7.1, §8.2) is the cost of its row at once, and that read carries
  it on unchanged; under a share count of the reader's the row holds `own_shares × carried_cost ÷
  follow_shares` of the last read, as a read would make it (the figure itself when the holding was never
  counted). Award shares the reader set to cost nothing (`award_cost = 'none'`) cost nothing at once, unless
  a cost per share of theirs stands. A position with no row gets a cost from neither.

`added(n)`, the cost of `n` new units:

- part `rest` with `award_cost = 'close'`: the `n` units are matched to the award deposits (`award: true`),
  **newest first**, each deposit giving at most its own units; each matched share costs the employer's close
  on the deposit's day (the nearest earlier close within 7 days when that day has none; the read's price
  when there is none at all). Units no deposit explains cost the read's price.
- every other carried holding: `n × price` (a contribution buys units at about the day's price, and the read
  is daily).

**Effective cost.** With `S` the effective shares (§5.3):

- the reader's cost per share stands (`own_cost`): `cost = S × own_cost`;
- else the reader's share count stands: `cost = S × follow_cost ÷ follow_shares` (the average is the
  brokerage's);
- else `cost = follow_cost`.

### 5.6 A figure of the reader's

- `own_shares` and `own_cost` each stand on their own, each with the product day it was set and a `keep` tick.
- **Lapse.** When a successful read is applied on product day `today`, a figure without `keep` that was set
  in an earlier month than `today`'s lapses: it is cleared, the row follows again, and a `lapsed` line is
  recorded. The "until" date shown to the reader is the 1st of the month after it was set. A login that
  cannot be read lapses nothing: the figure stays until a read works.
- **A carried cost has nothing to follow.** For a `carried` holding the reader does not set `own_cost`; they
  set the carried cost itself (a dollar total, as of now). An `own_cost` set while the brokerage reported a
  cost stands aside once it stops (§5.5), and is not shown as a figure of the reader's while it does (§8.1).
  The carried cost becomes the figure of record, never lapses,
  and later contributions or vests add to it by the carry rule.
- `left_off` and `shown_as` are settings, not figures: they do not lapse.

### 5.7 Removing a holding the brokerage no longer lists

A listed holding with zero units is removed at once. A holding that is simply **not listed** is removed only
when both hold:

- the answer is **whole**: every listed holding has a count and a price, and
  `|Σ units × price + cash − balance| ≤ max($5, 10% of |balance|)` (cash taken as zero when it was not read);
- it was already missing from a **reading of an earlier day** (`missing_since < read_on`). The first whole
  reading that misses it only sets `missing_since` to that reading's day. Two separate readings of two days
  are needed: the same reading applied again on a later day (a setting changed, a link saved or re-reviewed
  before that day's read) is still one reading and removes nothing.

Until then the row stays as it was and the page says since when it is missing; the reader can remove it at
once (§8.3). A holding that is listed again clears `missing_since`.

### 5.8 Output

Per position an `Outcome`: the settings and state to store (§4.2), `ticker` (or none for `needs_choice`),
which Portfolio account (`main` / `rest`), `shares` and `cost` (none = leave the row as it is), what lapsed,
how a carried cost grew (for the change line), `present`, and whether the row is to be removed.

## 6. Reading and applying

### 6.1 Provider (`providers/snaptrade.py`, `providers/base.py`)

- `Holding` gains `cost: Decimal | None`, `cash_equivalent: bool`, `kind: str | None`, `exchange: str | None`.
  When several entries share a symbol: `cost` is the units-weighted mean of their per-share costs when every
  entry has a count and a non-negative cost, else None; `cash_equivalent` is true when any says so; `kind`
  and `exchange` are the first entry's. Cost is read at 8 places (`_figure`), never through `parse_money`.
- New `Deposit(on: date, units: Decimal, award: bool)` and `SnapTradeClient.deposits(account_id, symbol)`:
  one `GET /accounts/{id}/activities`, the rows of `type` `DEPOSIT` whose symbol is `symbol` and whose units
  are positive, newest first. `award` is false when the description contains "PURCHASE PLAN" or "ESPP"
  (case-insensitive). A row that cannot be read is skipped; an answer that is not the documented shape is a
  bad answer.
- `ProviderAccount` gains `deposits: tuple[Deposit, ...] | None = None`.
- `holding.holdings_to_json` / `holdings_from_json` carry the four new fields (absent keys read as None /
  false). The split by a holding (connections §8.6) reads the same list and is unchanged.

### 6.2 Sync (`sync.py`)

- `_held` asks `deposits` once per account, after the positions, only when the account holds the employer
  ticker with no reported cost. A failure is logged by its code and leaves `deposits` None; the reading is
  still stored. `apply_login` stores `deposits` on the day's reading, by the same "with the balance it was
  read beside, or not at all" rule as the holdings.
- After a SnapTrade login is read and committed and left `active`, its links are applied
  (`position_store.apply_read`), each link in a transaction of its own. A failure there changes nothing
  about the login, its reading or the run's `ok`: the link's `problem` is set to a fixed sentence, the
  exception is logged by class name, and the next read tries again. The run record's shape does not change.
- At the start of a run, after `prune_dangling`: `position_store.release_orphans` (§6.5). At the end:
  old change lines are deleted (§4.3).

### 6.3 Applying a reading to a link (`position_store.py`)

`apply_link(db, link, *, today, now, lapse)` — never commits; the caller owns the transaction:

1. A paused link is not applied. The newest reading of the link's account is loaded; with no holdings
   stored, nothing is applied.
2. Context: ESPP lots, employer ticker, the stand-ins' latest prices, the employer's closes, the securities
   by ticker, `whole`.
3. `position_rules` gives the outcomes. Securities are created where §5.2 says so.
4. Under `order_lock(PositionTransaction)`: each outcome with a ticker, positive shares and a cost, not left
   off, is written to its sync row (insert or update); a position left off, removed, or needing a choice has
   no row; a sync row in the link's Portfolio accounts that no position accounts for is deleted.
5. The position rows of §4.2 are upserted, removed positions deleted.
6. Change lines (§4.3) are written for: a row added or removed; a brokerage count that changed (for a
   stand-in, only when the plan's units changed — the daily re-derivation of stand-in shares is not news);
   the count of a typed position taken over as it stands (§7.1), at the first read that can count or value
   it and gives it another ("Shares {typed} → {now}", for a stand-in "as {ticker}, first valued at this
   read"); a
   reported cost per share that moved by a cent or more; a cost the brokerage stopped reporting (one line,
   "Cost basis now carried in dollars", "{institution} no longer reports an average cost", in place of the
   carried cost's own line that read; where the reader's own average is what is carried on, §5.5, the
   detail is "from your average cost: {institution} no longer reports one"); a cost it reports again after
   one carried or none, when the row's cost basis moves by a cent or more (one line, "Average cost {was} →
   {now}" by the row's averages, "{institution} now reports it", or "at your average cost, now that
   {institution} reports one" where an average of the reader's is the cost again, §5.5); a carried cost that
   grew or shrank, with how; a figure that lapsed (an average cost that lapses while the cost is carried
   says "the cost basis is carried in dollars", having nothing to follow again).
   Neither switch is said on a first read, for a position held over, or (the cost no longer reported) for
   one with no row, and the ESPP part's cost is always its lots'. **No row's cost basis moves without a
   line**: when none of the above says it and the row's cost moved by a cent or more, at the first read
   that counts a typed position taken over as it stands, because the cost now comes from somewhere else
   (award shares the brokerage no longer reports a cost for, counted at none), or because a cost is first
   carried at this read (award shares set to cost their close while their count could not be read), one
   line says "Cost basis {was} → {now}" with where it comes from ("at your average cost" where one stands;
   how a carried cost grew, else "carried in dollars"; "from your ESPP lots"; "award shares at no cost";
   "{institution} reported"). What the reader changes themselves is recorded where they made the change
   (§7.2, §8.2), also when it moves the row of a holding held over (§5.5) or brings a row back (a position
   put back on the page, a ticker chosen: not `added`). A share count or an average cost they set, or a
   share count they dropped, while the holding could not be counted reaches its row at the read that next
   counts it, and that read says so: "Shares {was} → {now}" ("at your share count", or where the count
   comes from once dropped) or "Cost basis {was} → {now}" ("at your average cost"). A stand-in says so
   only for a share count of the reader's: without one its shares move with its quote, which is not news.
   The reads that still move a cost with no line are the edges listed in §14.
7. Prices (§6.4). `applied_at` is set to when the reading was fetched (not to when this ran, so a link
   saved or a setting changed days after a read does not make that read look current), `applied_reading`
   set, `problem` cleared.

`apply_read(db, connection_id, *, today, now)` applies every active link of that login's accounts that got
a reading today, with `lapse=True`, committing per link.

### 6.4 Securities and prices

- A public holding with no security: one is created (`ticker`, the holding's name or the ticker,
  `holding_type` from `kind`: `etf` → `etf`, `mutualfund` → `mutual_fund`, else `stock`; quote-fed). It shows
  as unclassified until the reader classifies it on Securities.
- A holding shown as itself with no public quote: created manual-priced (`holding_type = 'private'`).
- After applying, for each position shown as its own symbol with a price: when its security is manual-priced,
  or has no latest price, or its latest price has source `manual`, the read's price is written as the manual
  price of the reading's day (`price_service.set_manual_price`, `as_of = reading_date`: an older reading
  applied again does not date its price today, and never moves the latest quote backwards). A quote the
  feed has written (`yfinance`) is never
  touched, and once the feed has one the read stops writing.
- Securities and prices written here are not change-logged, like the rest of what a read writes.

### 6.5 Rows no link accounts for

`release_orphans(db)`: every `source = 'sync'` row whose Portfolio account is named by no link becomes
`source = 'ui'` (a typed row). This is what keeps a removed link, a removed login or a restore from leaving
rows nobody can edit. A link is never moved to other Portfolio accounts in place (§7.3), so a save never
leaves rows behind under labels its link stopped naming.

### 6.6 Guards elsewhere

- **Ledger API** (`api/portfolio.py`): `GET /portfolio/transactions` and the reorder's visible set leave out
  sync rows (the ledger is what was typed; linked holdings live on Positions). The reorder still renumbers
  the whole ledger, sync rows keeping their slots as hidden rows do; a sync row it renumbers is not
  change-logged, like every other write to it, so an Undo of the reorder puts back only the typed rows'
  numbers and never writes over what the link has written since (no unique index holds `sort_index`: a
  number that comes back beside a sync row's can only tie, and a tie replays by id). `PATCH` and `DELETE
  /portfolio/transactions/{id}` on a sync row answer 409: "This row is kept up to date from a linked
  account; change it on Positions."
- **Importer** (`importer/apply.py`): sheet rows whose account label is named by a link are skipped with one
  warning per label, and `source = 'import'` rows in such an account are neither matched nor deleted. A
  link's save leaves none there to begin with: every row of its accounts that is not its own and that it
  does not delete (a kept position, a position sold out that the plan never touches) becomes
  `source = 'ui'` with `import_key = NULL` (§7.2 step 2), so no sheet row that later lands on its old key
  collides with it (`ux_position_txn_import_key`).
- **Dividend ingest** (`dividend_ingest.py`): a position that is a stand-in (its row's security is not the
  brokerage's symbol) gets no automatic dividend rows: the fund it stands in for pays none into the plan.
- **Restore** (`lifecycle/restore.py`): after the inserts, every link is paused ("The books were restored
  from a snapshot. Review this link to start it again.") and `release_orphans` runs. A paused link writes
  nothing until its preview is confirmed again. Each link then forgets the rows of its `before` that the
  restored ledger holds again (`position_guards.forget_rows_from_before`), row by row. A row the ledger
  holds again as a typed row, figure for figure (account, ticker, type, date, shares, price, fees, split
  factor; each typed row standing for one row of `before`), leaves `before`: a re-review would take the
  ledger's row over and keep it twice, and an unlink with restore would put it back twice. In a ledger older
  than the link (no `source = 'sync'` row in the link's accounts) so does a row whose holding (a ticker in a
  Portfolio account) the ledger has any typed row for: the holding is back as it was typed then, whatever
  was edited between that ledger and the link. Every other row stays, since nothing else has it: a holding
  the ledger has no typed row for (typed rows that went as no longer held, or that the link's own row
  replaced), and in a ledger the link wrote, a holding typed again since at other figures.
- **Removing a login** (`DELETE /connections/{id}`): its links are removed first, rows kept as typed rows.
- **Attention** (`attention.py`): one sentence per paused link, per link with a `problem`, and per link with
  holdings that need a choice.

## 7. Linking (`position_link.py`; routes in `api/connections.py`)

### 7.1 `POST /connections/accounts/{id}/portfolio/preview`

Writes nothing. Body `PortfolioLinkIn`:

```json
{ "account": "Example Taxable",
  "rest_account": null,
  "award_cost": "close",
  "positions": [ { "part": "all", "symbol": "PLN1", "shown_as": "ACMX", "left_off": false, "cost": "1500.00" } ],
  "keep": [ { "account": "Example Taxable", "security_id": 12 } ] }
```

- `account` (required) and `rest_account`: Portfolio account labels, existing or new (trimmed, 1–80
  characters). `rest_account` makes it an awards link; a new one is refused unless the ESPP ticker is set
  and the account's newest reading holds that ticker. A link that already keeps two accounts is reviewed
  without either (the stock sold, the ticker cleared): it cannot be made a link of one account in place
  (§7.3), its reads go on, and so must its review, with nothing left to divide.
- `positions`: only the holdings the reader chose something for; each field is optional. `shown_as: ""`
  means "itself". `cost` is a carried cost in dollars and is refused for a holding whose cost is not carried;
  its size is at most 999,999,999,999.99 (`CARRIED_LIMIT`, the largest `carried_cost` holds, as Positions'
  carried cost is; not the next power of ten, which a figure just under it would round up to), a figure
  past it a 422 from the schema, and a negative one within it refused by the plan's own sentence. It covers
  the units of the reading; for a holding that reading cannot count or value it is stored with no
  `carried_units` ("as of" the read that next counts it, never the older count remembered) and is its
  row's cost at once (§5.5).
- `keep`: the typed positions no longer held that stay as typed rows. Omitted (null) means the default: none
  on a first link, all of them when the account is already linked.

Refusals are 422 with a sentence: a label kept by another brokerage account; the same label twice; an
unknown `shown_as`; two holdings shown as one ticker; an account that is not a SnapTrade account; a linked
account named to other Portfolio accounts than its link keeps (§7.3).

Defaults the plan fills in (the same function plans the preview and the save, so a body that was previewed
saves exactly what was shown):

- A position's stored settings, when the account is already linked.
- **Suggested stand-ins**, first link only: each holding that is not public and has no choice is paired with
  a typed position of `account` whose ticker no holding has, by the smallest relative difference in market
  value, when that difference is at most 25%. Each typed position is suggested once.
- **Carried cost seed**: with `before` the folded typed position under the same ticker in the same account
  (shares `Sb`, cost `Cb`) and `F` the shares the row will hold: `F > Sb` → `Cb + added(F − Sb)`; `F < Sb` →
  `Cb × F ÷ Sb`; no `before` → `added(F)`. For a stand-in, `added(n)` is `n ×` the stand-in's quote; for the
  rest of an awards account it is §5.5's deposits rule; otherwise `n × price`. An estimate is marked as one.
- **A typed position taken over as it stands**: a holding no row can be worked out for at this reading (a
  stand-in with no price or no quote, a count not read, a carried cost that cannot be seeded), which the
  link remembers no figures for, and whose ticker has a typed position in its account: the link's row holds
  that position's folded shares and cost basis (stored as the position's `shares` and `cost`), so the typed
  rows it replaces (§7.2 step 2) are never taken away with nothing in their place. Its status is `same`;
  later reads keep the row as it is until one can value the holding. Where its cost is carried in dollars,
  the typed cost basis is the carried cost from here on (a cost the reader types for it in the review
  instead, which is then the row's cost at once, as one typed in a later review or on Positions is, §5.5):
  it covers the typed shares, or for a stand-in has no count beside it ("as of" the first read that values
  it, §5.5), so that read grows or shrinks it by the carry rule and never replaces it with what the units
  are worth that day. A holding whose count was read but whose added units have no price to be costed at
  follows the count at once and keeps the typed cost until a read prices them (status `shares`). A holding
  left off gives its typed rows up as any other; one with no typed position has no row (`unvalued`).

Answer `PortfolioLinkPreviewOut`:

```json
{ "ready": true, "reason": null, "read_on": "2026-12-18", "read_at": "2026-12-18T14:00:00Z",
  "institution": "Example Brokerage", "account_name": "Individual",
  "account": "Example Taxable", "rest_account": null, "award_cost": "close", "linked": false,
  "new_accounts": [],
  "awards": null,
  "tiles": { "same": 5, "shares": 2, "cost": 1, "removed": 1, "added": 1 },
  "cost_before": "1000.00", "cost_after": "1200.00", "value_before": "1500.00", "value_after": "1700.00",
  "rows": [ { "key": "all:ACMT", "part": "all", "account": "Example Taxable", "symbol": "ACMT",
              "name": "Acme Total Market", "ticker": "ACMT", "security_id": 7, "new_security": false,
              "public": true, "status": "shares",
              "before": { "shares": "10", "avg_cost": "20.0000", "cost": "200.00" },
              "after":  { "shares": "12", "avg_cost": "20.5000", "cost": "246.00" },
              "cost_source": "reported", "stand_in": null, "carried": null, "kept": false, "realized": null } ],
  "left_out": [ { "symbol": "CASHX", "name": "Core Money Market", "value": "250.00" } ],
  "dividends_removed": 0 }
```

- `ready: false` with a `reason` sentence when the account has no reading with holdings and costs yet ("Read
  balances now first: this account's holdings have not been read since the update."); every other field is
  then empty or null.
- `awards` (when the account holds the employer ticker and the ESPP ticker is set): `{ "ticker", "held",
  "lot_units", "lots": [{ "purchase_date", "units", "price", "cost" }], "deposits_read": bool }`.
- `status`: `same` (shares within 0.000001 and cost within a cent), `shares`, `cost`, `added`, `removed`,
  `left_off`, `needs_choice`, `unvalued`. A row whose shares and cost both change counts as `shares`.
  `unvalued` is a stand-in with no price to value it by: with no row, or (in a review of a link that
  already has it) with its row left as it is; a cost typed for it in that review moves its row's cost and
  reads `cost`.
- `before`: the fold of every row (typed and sync) under that ticker in that account; null when none.
- `stand_in`: `{ "units", "price", "value", "quote", "suggested" }` for a holding shown as another ticker.
- `carried`: `{ "before", "added", "estimate", "parts": [{ "on", "units", "of", "close", "cost" }] }` for a
  carried cost; `parts` lists the deposits used (`on` null for units no deposit explains).
- `removed` rows carry `security_id` and `kept`; `realized` is the realized gain the removed rows carry in
  the fold, when it is not zero (it stops showing once they are removed).
- `dividends_removed`: the automatic dividend rows recorded on positions that become stand-ins.
- The costs and values are totals over the link's Portfolio accounts; a value is null when a price is missing.

### 7.2 `PUT /connections/accounts/{id}/portfolio`

Same body. Refused with 409 `sync_busy` while a read is running (`sync.exclusive()`), 409 when not `ready`.
In one transaction:

1. The plan of §7.1. Portfolio accounts are resolved or created (`resolve_portfolio_account`).
2. In the link's accounts, the typed rows of every ticker the link will write, and of every position no
   longer held that is not kept, are deleted. Each is first appended to `portfolio_links.before` as
   `{ticker, account, type, txn_date, shares, price, fees, split_factor, notes, source}`. Every other row
   of the link's accounts that is not its own (a kept position, one sold out that the plan never touches)
   becomes `source = 'ui'` with no `import_key` (§6.6).
3. The link is stored (`status = 'active'`, no reason), the chosen settings and carried costs stored on its
   positions (and the shares and cost of a typed position taken over as it stands, §7.1), and
   `apply_link(lapse=False)` writes the rows. Every ticker the link writes whose typed rows step 2 deleted
   then has the link's row in their place, except a holding left off.
4. The automatic dividend rows of the stand-in positions are deleted.
5. One `linked` change line with the tile counts that are not zero, each in its own words and singular
   for one ("Linked: 36 stay as they are, 1 share count changes, 2 added"); the application of step 3
   records no line of its own. A re-review that changes nothing records nothing.

Answers the account as `ConnectionAccountOut` (§7.5). Not change-logged: the way back is §7.4.

### 7.3 Re-reviewing

The **Review** button opens the same dialog on a linked account: the preview shows what would change now
(usually nothing), and saving it applies changed settings, changes `award_cost`, or restarts a paused link.

A re-review keeps the link's Portfolio accounts: a body naming other labels than the stored `account` and
`rest_account` (another account, a second account added, the second taken away, or the two swapped) is
refused, preview and save alike, paused link or not, with 422 "This account already keeps {old} up to
date. Choose Not on Portfolio to stop that first, then link it again." (`{old}` the stored account, or
both joined with " and "). Moved in place, the rows the link wrote under the old labels would stay as
typed rows beside the new ones and every holding would be counted twice; unlinking first (§7.4) says what
happens to them.

### 7.4 `DELETE /connections/accounts/{id}/portfolio?rows=keep|restore`

- `keep` (default): the link's sync rows become typed rows (`source = 'ui'`).
- `restore`: the link's sync rows are deleted and the rows in `before` are put back as typed rows (appended
  in their old order; a row whose security no longer exists is skipped and counted).

The link, its positions and its change lines are deleted. Answers `ConnectionAccountOut`.

### 7.5 `GET /connections`

`ConnectionAccountOut` gains:

- `portfolio_eligible: bool` — a SnapTrade account that is not a card or loan kind;
- `portfolio_holdings: int | null` — holdings in its newest reading, cash positions left out;
- `portfolio: null | { "account", "rest_account", "award_cost", "status", "paused_reason", "problem",
  "positions": int, "stand_ins": [tickers], "needs_choice": int, "applied_at" }`.

## 8. The Positions API (`api/positions.py`, prefix `/portfolio/positions`)

Not change-logged (the module says so, as `api/connections.py` does): these are a link's settings.

### 8.1 `GET /portfolio/positions?owner=`

```json
{ "groups": [ {
    "account": "Example Taxable", "portfolio_account_id": 3,
    "link": { "connection_account_id": 9, "institution": "Example Brokerage", "account_name": "Individual",
              "role": "account", "status": "current", "read_at": "2026-12-18T14:00:00Z", "detail": null },
    "holdings": 2, "left_off": 0, "cost_basis": "446.00",
    "left_out": [ { "symbol": "CASHX", "name": "Core Money Market", "value": "250.00" } ],
    "rows": [ { "key": "p12", "kind": "linked", "position_id": 12, "security_id": 7, "ticker": "ACMT",
                "name": "Acme Total Market", "shares": "12.000000", "avg_cost": "20.5000",
                "cost_basis": "246.00", "source": "reported", "cost_source": "reported",
                "left_off": false, "needs_choice": false, "missing_since": null, "priced_by_read": false,
                "follows": { "shares": "12.000000", "avg_cost": "20.5000", "cost": "246.00" },
                "own_shares": null, "own_cost": null, "stands_for": null, "held": null, "lot_units": null,
                "last_change": { "at": "2026-12-17T14:00:00Z", "text": "Shares 10 → 12",
                                 "detail": "Example Brokerage reported" },
                "transactions": [] } ] } ],
  "changes": [ { "id": 40, "at": "2026-12-17T14:00:00Z", "account": "Example Taxable", "ticker": "ACMT",
                 "kind": "shares", "text": "Shares 10 → 12", "detail": "Example Brokerage reported" } ] }
```

- One group per Portfolio account in the owner scope that has a row or a link, in label order.
- `link.role`: `account`, or `espp` / `rest` for the two accounts of an awards link. `link.status`:
  `paused`; else `current` when a reading was applied within 72 hours and there is no `problem`; else
  `stale`. `detail` is the paused reason or the problem.
- Linked rows come from §4.2 (one per position, including those left off or needing a choice), typed rows
  from the fold of the account's typed rows (one per security with shares; `key` `t{account id}-{security
  id}`, `transactions` the ledger rows behind it as `TransactionOut`). Rows are in ticker order, linked and
  typed together.
- `source`: `reported`, `stand_in`, `espp`, `rest` or `typed`. `cost_source` as §5.5, or `typed`.
- `own_shares` / `own_cost`: `{ "value", "on", "keep", "until" }` (`until` null when kept). `own_cost` is
  null while the cost is carried: an average stored from before the brokerage stopped reporting one stands
  aside (§5.5) and is no figure the row holds.
- `stands_for`: `{ "symbol", "name", "units", "price", "quote" }` for a stand-in.
- `held`, `lot_units`: for the parts of an awards link.
- `priced_by_read`: the security's latest price was written by a read (§6.4).
- `holdings` counts rows on the page, `left_off` those left off; `cost_basis` sums the rows on the page.
- `changes`: the newest 50 lines over the groups shown.

### 8.2 `PATCH /portfolio/positions/{position_id}`

```json
{ "shares": { "mode": "own", "value": "15", "keep": false },
  "cost": { "mode": "follow" },
  "shown_as": "ACMX",
  "left_off": false }
```

Every field optional. `shares.mode`: `follow` or `own` (`value ≥ 0.000001`, one unit of the six places a
count is kept to: less would be stored as no shares). `cost.mode`: `follow`; `own` (`value`
per share, `≥ 0`; refused for a carried cost); `carried` (`value` a dollar total `≥ 0`; refused unless the
cost is carried; stored with no `carried_units`, so it covers the units of the reading applied next — the
newest one, applied right away unless the link is paused — not the count of the last read applied; for a
holding that reading cannot count or value it is the row's cost at once, §5.5; an average of the reader's
standing aside is dropped by it, and by `follow`). Each figure is bounded by
the largest its column holds (a count 9,999,999,999.999999, a cost per share 9,999,999,999.9999999999, a
carried cost 999,999,999,999.99): a figure past it is a 422, never one that rounds up past the column.
`shown_as: ""` means itself. Sets the figure with today's product day, records a `set`
line, and applies the link again from its newest reading (`lapse=False`). 409 `sync_busy` while a read
runs; 404 for an unknown position; 422 with a sentence otherwise. Answers the position as §8.1's row.

### 8.3 `DELETE /portfolio/positions/{position_id}`

Removes a position the brokerage no longer lists (`missing_since` set) at once: its row, its state, a
`removed` line. 422 for a position that is still listed. 204.

## 9. Connections page

### 9.1 The Portfolio column

The logins table gains a fifth column, **Portfolio**, between **Fills** and **Balance read**. It is
independent of Fills.

- An account that is not `portfolio_eligible` shows "—".
- Otherwise a select, named "Which Portfolio account {account} keeps up to date": **Not on Portfolio**; the
  current choice of an awards link ("{account} + {rest_account}"); the Portfolio accounts (one kept by
  another brokerage account is disabled and says "kept by {that account}"); **New Portfolio account…**.
  Choosing an account or "New…" opens the link dialog (§9.2) with it; on a linked account the dialog opens
  on the link it has, whatever was chosen, and says how to keep another account instead (§9.2). Choosing
  **Not on Portfolio** on a linked account opens the unlink dialog (§9.3).
- A linked account also shows a **Review** button, and under the select one note: "{n} funds shown as
  {tickers}" (stand-ins), "divided by your ESPP lots" (awards), or the paused reason. An unlinked eligible
  account with holdings shows "{n} holdings, not on the page".
- Below 680px the cell joins the account's grid under Fills with its own phone label, "Portfolio".
- `/connections?portfolio={connection account id}` opens that account's link dialog on arrival.

### 9.2 The link dialog — "Keep {account} up to date"

One dialog (`size="l"`), subtitle "From {institution} · {account name} · read {when}". It previews with the
current choices whenever one changes, and saves with **Keep {account} up to date** ("Keep both up to date"
for an awards link). Sections, each shown only when it has something to say:

- **Lead**: "From now on every read sets each holding in {account} to the shares and average cost
  {institution} reports. This is what changes today; after this it happens on its own, and a figure you set
  yourself is left alone until the 1st of the next month."
- **Accounts**: the Portfolio account (and, when `awards` is possible, a choice between "One account" and
  "ESPP shares and award shares in two accounts" with the second account). A new label is typed here.
  A linked account's accounts are fixed (§7.3), so in place of those controls it has one note: "To keep a
  different Portfolio account up to date, choose Not on Portfolio first, then link it again." ("different
  Portfolio accounts" for an awards link), or, when another account was chosen in the cell, "{brokerage
  account} already keeps {its accounts} up to date. To keep {the one chosen} up to date instead, choose Not
  on Portfolio first, then link it again." The dialog never asks the server for a move.
- **Tiles**: stay as they are · share counts change · average costs change · no longer held · added. Then
  "Cost basis {before} → {after}" and "Value at today's prices {before} → {after}".
- **Changes table**: Holding | Shares now | {institution} | Avg cost now | {institution} | What happens.
  Rows that change, then removed rows each with a "keep as a typed row" tick; "{n} holdings already agree
  and stay as they are. Show them".
- **Stand-ins** (any holding that is not public): Fund | Units (at price) | Shown as (a select of the
  securities, "Itself, priced from each read") | Shares, now → after | Cost basis (an input, with "{typed}
  typed + {added} since" under it). Notes: "Cost is kept in dollars … The amount added since your last
  update is an estimate … Correct it here once and it is carried from there." and, when
  `dividends_removed > 0`, "Dividends are not recorded on a stand-in; the {n} already recorded are removed."
- **ESPP shares** (awards): "On the page now … After …", the lots still held, "The average cost is what the
  ESPP page shows as average paid."
- **Award shares** (awards): "{held} held − {lot units} ESPP", then **Cost of award shares**: "The close on
  the day each vests" (default) or "No cost"; with the close, the deposits used and a cost input; with no
  cost, the note that a what-if sale on Taxes averages cost across accounts.
- **Left out**: "{ticker}, the account's cash position ({value}), is left off the page."
- Not `ready`: the reason and a **Read balances now** button (the existing `POST /connections/sync`), then
  the preview again.

### 9.3 The unlink dialog

"Stop keeping {account} up to date?" with two choices: "Keep the rows as typed rows" (default) and "Put back
the rows from before the link".

## 10. Portfolio › Manage › Positions

Manage's tabs become **Positions** (default) · **Transactions** · **Securities** · **Realized**. `?tab=positions`
arrives on it; `?tab=transactions` still arrives on the ledger. The Transactions panel is unchanged (it no
longer receives sync rows, §6.6).

### 10.1 The table

A card "Positions" with: a search box ("Find a ticker or name"), "Filter by account", "Filter by source"
(All positions · Up to date from a brokerage · Typed by you · With a figure of yours), the count, and the
line "One line per holding in each account. A linked account follows its brokerage at every read; a figure
you set yourself lasts until the 1st of next month, unless you keep it."

Columns: Ticker | Name | Shares | Avg cost | Cost basis | Last change | Actions. One `<tbody>` per account:

- **Heading row**, frozen under the column header while the account's rows scroll (the idiom of
  `.dividend-month-row`: sticky at `top: var(--table-head-h)`, an opaque `--surface-2` band; see how
  `DividendsPanel` uncovers a row a passed heading would hide). It holds the account's name; its status; the
  count "{n} holdings ({m} left off) · cost {total}"; and one action.
  - linked and current: "✓ Up to date · {institution}" and when it was read. For an awards link: "Up to date ·
    ESPP lots" and "Up to date · {institution} less ESPP".
  - linked and stale: "Last read {day} · {institution}" in the warning tone, no tick.
  - paused: "Paused · {reason}" in the warning tone.
  - action when linked: **Review link** (to `/connections?portfolio={id}`).
  - not linked: "Typed by you", and **Link an account** (to `/connections`).
- A **note row** (not frozen) under the heading when there is something to say: cash left out; "The plan's
  funds have no public quote, so each is shown as the public fund it tracks." when it has stand-ins; holdings
  that need a choice.
- **Linked rows.** Under the name: "stands in for {fund}"; "priced from {institution} until the price feed
  has it"; "left off the page"; "not listed by {institution} since {day}". Under Shares: for a stand-in
  "{units} plan units × {price}" and "÷ {quote} a share"; for award shares "{held} at {institution}" and "−
  {lot units} ESPP"; with a figure of the reader's, a tag "yours until {day}" or "yours, kept", what it
  would follow, and **follow again**. Under Avg cost the same for a cost of the reader's, or the source:
  "average paid, from your lots", "close on each vest day", "no cost: counted as income", "cost carried in
  dollars". Actions: **Edit** (§10.2); menu: Leave it off the page / Put it back on the page; **Remove**
  when it is missing.
- **Typed rows.** One line per security with shares. Backed by one undated buy: **Edit** opens the typed
  dialog (Shares, Average cost per share), menu: Duplicate as new, Delete (with Undo). Backed by anything
  else: the action is **Transactions**, which opens that tab.
- **+ Add position**: Security, Account, Shares, Average cost per share → one undated buy.

### 10.2 Edit position (linked)

Title "Edit position", subtitle "{ticker} · {account}". A summary line with the cost basis, then:

- **Shares**: "Follow {source}" with its figure, or "Use my own figure" with an input, the line "Lasts until
  {1st of next month}: the first read on or after the 1st goes back to following {source}.", and the tick
  "Keep it after {that day}".
- **Average cost per share** (reported, or from lots): the same pair.
- **Cost basis** (carried): "Carry my cost forward" with the carried total and how it grows, or "Set the cost
  as of today" with an input and "Becomes the figure of record and does not lapse: there is nothing else to
  follow."
- **Cost basis** (award shares with no cost): "No cost", or "Use my own figure" (per share) with the lapse
  line.
- **Shown as** (a holding that is not public): the securities, "Itself, priced from each read".
- Foot: Save changes · Cancel · on the left, "Leave this holding off the page" / "Put it back on the page".

### 10.3 What the last reads changed

A card under the table: Date | Account | Ticker | Change | How, newest first, from `changes`, with the line
"Each read is applied on its own. This is the record of what it changed, including a figure of yours lapsing
on the 1st; nothing here needs confirming."

## 11. Guide and README

- Guide: the Portfolio task "Record a buy, sell or split" stays, pointing at Transactions; a new task "Keep
  a brokerage account's holdings up to date" (Connections › Portfolio column, then Portfolio › Manage ›
  Positions) and one for "Set a figure of your own". The Connections card names the Portfolio column.
- README: the account-connections section gains what the Portfolio column does, the operator notes for
  revision `f12026121801` and how to roll it back (§12).

## 12. Migration and rollback

`20261218_0100_f12026121801_portfolio_links.py`, `down_revision = "f12026121705"`:

- creates `portfolio_links`, `portfolio_link_positions`, `portfolio_link_changes`;
- adds `balance_readings.deposits`;
- creates `ux_position_txn_sync`.

Additive: no existing row is rewritten. The downgrade first turns every `source = 'sync'` row into
`'ui'` (so the rows stay, as typed rows), then drops the index, the column and the three tables. Code from
before this revision must not run on a database at it (it would treat sync rows as ledger rows it may edit),
so a rollback is: stop, downgrade, start the old code.

## 13. Tests

Backend, beside each module's own tests:

- `position_rules`: every row of §5.5's table; the carry rule up, down and unchanged; deposits newest first,
  partly used, none, no close on the day; own figures standing, lapsing on the 1st, kept, and not lapsing
  without `lapse`; a carried cost set by the reader; the two awards parts incl. fewer shares than lots and no
  lots; stand-in shares and the value they preserve; unvalued; needs a choice; cash left out; the removal
  rule (zero units, missing once, missing twice, not whole, listed again); the row's price and fees giving
  the cost back to the cent; the reader's average cost carried on when the brokerage stops reporting,
  standing aside, lapsing, and the cost again when it reports again; a carried cost set as of now for a
  holding held over, also under a share count of the reader's; award shares set to no cost while unread; a
  carried cost and an average that would pass what a cost basis holds.
- `position_store`: the rows, the remembered state and each line of §6.3, among them a figure set or
  dropped while the count was unread saying so at the read that next counts it, and never twice when set on
  Positions.
- provider: cost, cash equivalent, kind, exchange parsed and merged; deposits parsed, classified, bad shapes.
- sync: a reading stores the new fields and deposits; a link is applied after a read; a failing application
  leaves the read ok and sets `problem`; a paused link is not applied; lapse happens only on a read.
- link: preview writes nothing and equals what the save does; refusals; suggested stand-ins; carried seed;
  kept rows; `before` and restore; unlink both ways; re-review; awards.
- guards: ledger list and reorder without sync rows; PATCH/DELETE refused; importer skips; dividend ingest
  skips stand-ins; restore pauses and releases; orphans released; a removed login; the rows from before a
  restored ledger holds again (the same row, a ledger older than the link, a holding typed again since, one
  typed row for one row from before).
- API contracts with exact key sets, and the 401 list.
- migration round-trip and drift.

Frontend: the Positions panel (groups, frozen heading class, statuses, row variants, filters, both edit
dialogs, follow again, leave off, remove, add, typed fallback to Transactions); the feed; the Portfolio
column (eligibility, taken accounts, notes, small-screen label); the link dialog in its three shapes, not
ready, save, unlink; the guide's fences.

## 14. Out of scope, and edges accepted

Out of scope: dividends and realized gains from the activity list; a dated ledger rebuilt from activity;
holdings from Plaid; more than one brokerage account behind one Portfolio account; currency conversion (a
holding quoted in another currency has no price, connections §6.3, and is left as `unvalued`).

Edges accepted as they are:

- **A cent across two accounts.** Each link row folds to its cost basis to the cent (§4.6). Holdings adds a
  security's cost basis across accounts before rounding it, so a security kept in two linked accounts (the
  employer's stock of an awards link) can show a total one cent off the sum of its two rows.
- **Left off, then put back, before it can be valued.** A typed position taken over as it stands (§7.1)
  that is left off the page loses its row. Put back while the holding still cannot be counted or valued, it
  has no row until a read can: the figures it was typed at are in `before`, and come back with an unlink
  that restores.
- **A typed row beside the link's.** A typed row added later under a ticker the link keeps (by hand, or by
  the Undo of a ledger change from before the link) shows beside the link's row, and both count, until one
  is removed.
- **A cost no row can hold.** A carried cost typed so large that the row's cost per share would not fit
  (§4.6) is stored and never written: the row stays as the last read left it, and the preview says so.
- **A cost that moves with no line.** Three reads move a row's cost basis and say nothing (§6.3): a
  stand-in under a share count of the reader's, whose cost is that count at the average of the shares the
  plan's units come to, moves a little whenever the stand-in's quote does; a reported cost per share that
  drifts by less than a cent says nothing however many shares it is multiplied by; and an average cost the
  reader dropped while the holding could not be counted, or a share count dropped for a stand-in that could
  not be valued, goes from its row at the read that next counts or values it.
- **Two lines for one change.** A figure set on Positions for a typed position taken over as it stands,
  where applying it is also the first time the holding is counted, records its own line and the line for
  the cost that moved.
- **Rows from before, after a restore.** What a link forgets (§6.6) is decided by what the restored ledger
  holds, not by when the snapshot was taken. A link that had written no row of its own looks older than any
  ledger, so a holding typed again since at other figures is forgotten there; and a row the reader typed
  again exactly as the one the link took over stands for it, so an unlink with restore puts back one, not
  two.
