# Spending from transactions: design (2026-12-17)

Phase 2 of account connections. Phase 1
([`2026-12-17-account-connections-design.md`](2026-12-17-account-connections-design.md), "the phase 1 spec"
below) reads balances and records each month's balances itself. This phase does the same for the Monthly
update's other part: the month's spending by category and its take-home pay, worked out from the transactions
of the accounts already linked.

The owner asked for the same process as phase 1 (design record, lane plan, parallel build, rigorous tests, push,
redeploy) and delegated every design decision, including layout and wording. The standing limits hold: free
services only; whatever cannot be free stays typed.

Sections: §1 outcome and limits, §2 provider, §3 rules, §4 data model, §5 reading transactions, §6 placing a
transaction, §7 the month's spending proposal, §8 automatic recording, §9 HTTP contract, §10 the Connections
page, §11 Monthly update, §12 the Spending page, §13 operations, §14 tests, §15 out of scope.

## 1. Outcome and limits

After this ships, and for the logins that are linked:

- The daily read also pulls each Plaid login's posted transactions and keeps them.
- Every transaction is **placed**: in one of the reader's spending categories, as take-home pay, or as not
  counted (a transfer between the reader's own accounts, a card payment, income that is not pay). The reader's
  own choice wins, then the reader's rules, then a list that turns Plaid's categories into the reader's.
  What none of them can place waits for the reader.
- From the 5th of each month the job records the month that just ended: one amount per category, and take-home
  when every pay deposit has a person. It never marks anything entered, reviewed or closed.
- The Monthly update's Spending step opens on those figures, each with a quiet mark saying how many
  transactions it comes from. One dialog lists the month's transactions; the reader places the few that
  need it, adds what no feed can see, and confirms the month.
- The Connections page says which accounts count as spending and holds the category list and the rules. The
  Spending page gains a Transactions view.

What stays typed, and why:

| What | Why |
|---|---|
| Spending on a card or account that is not linked | Plaid's free plan allows ten logins for good (phase 1 spec §2); a card issued through a phone app cannot be read at all |
| Cash, and money sent person to person | A withdrawal or a payment app transfer says nothing about what it bought |
| A purchase that belongs in two categories | One transaction has one place (§15) |
| Anything older than the history Plaid gives | At most 730 days back from the day the login was linked |
| The judgement itself | The reader confirms the month; the machine never does |

## 2. Provider

Plaid only, through the logins phase 1 already holds. Phase 1 asked for the `transactions` product with
`days_requested: 730` when each bank login was linked (phase 1 spec §6.2) precisely so this phase needs no new
login and spends no slot. SnapTrade is not involved: brokerage activity is not spending.

Used: `POST /transactions/sync` (cursor based; `added`, `modified`, `removed`). Not used: webhooks,
`/transactions/refresh` (a paid add-on), `/transactions/get`, recurring transactions. Plaid refreshes an Item's
transactions one to four times a day on its own; the daily read takes what is there.

Facts the design rests on (Plaid's documentation, read 2026-12-17):

- `amount` is positive when money leaves the account and negative when it comes in, on every account type.
- A pending transaction is replaced by its posted one, usually under a new `transaction_id`; some institutions
  keep the id and send a `modified`.
- `personal_finance_category` carries `primary` and `detailed` codes. Two vocabularies exist (v1, v2); v2 is a
  superset, and a client created after December 3, 2025 receives v2. The request does not name a version, and
  the code accepts both (pay is `INCOME_WAGES` in v1 and `INCOME_SALARY` in v2).
- The first call with no cursor may answer `transactions_update_status: NOT_READY` with nothing in it; later
  `INITIAL_UPDATE_COMPLETE` (about 30 days) and `HISTORICAL_UPDATE_COMPLETE` (everything asked for).
- All pages of one update are fetched before anything is stored; on
  `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION` the loop restarts from the cursor the update began at.

## 3. Rules that hold everywhere

The phase 1 rules (its §3) all stand. Rule 1 there said spending was the reader's; it now reads as below, and
three rules are added.

1. **The machine never certifies.** Automatic writes fill balances (phase 1) and, now, a month's spending
   amounts and take-home. Whether a month's spending counts as *entered*, the review marks and the close stay
   the reader's. A month the job filled reads as partly entered until the reader saves it or confirms it.
2. **Typed figures are never overwritten.** The job writes a month's spending only when the month has no
   spending amount and no take-home at all, and afterwards refreshes only the figures it wrote, only while
   nobody else has touched the month (§8). Everything else is offered in the wizard, never applied.
3. **Closed months are never written**, and no month but the one that just ended is ever written.
4. **No change to existing tables.** All new state is in new tables; the phase 1 tables are not altered.
5. **Nothing leaves the server that did not before.** Transactions are never logged, never sent anywhere but
   the reader's own browser, and are not in the export ZIP.
6. **Real figures, merchants and names never enter the repository** (the repo is public). Tests, fixtures,
   docs and commits use invented ones.
7. **Sandbox data never reaches real books**: only logins of this server's Plaid environment are read
   (phase 1 spec §5.1, §7).
8. **A provider failure is one login's problem**, and a transactions failure is not a balances failure: a
   login whose transactions cannot be read still has its balances read and recorded.
9. **No per-row suggestion chips** (phase 1 spec §3.9). Figures arrive filled, with a quiet mark; there is one
   bulk action.
10. **Money is counted once.** A transfer between the reader's own accounts, a card payment (either side), and
    money coming in that is not pay are not spending. One real account reached through two logins (a joint
    account under both partners' logins, a bank linked again after its login was removed) is counted from one
    of them (§6.1).
11. **Every placement says who made it**: the reader, one of the reader's rules, or the category list (and
    whether that line was suggested or chosen).
12. **Inactive means untouched.** With no linked login that carries transactions, every screen and every save
    behaves exactly as it does today.

## 4. Data model

Six new tables, in `backend/app/models/bank_transactions.py`. They follow the phase 1 tables' posture (phase 1
spec §4, §4.7): none is exported or restored; foreign keys among the connection tables are real; references to
`spending_categories.id` and `people.id` are plain integers checked in code, because a restore truncates and
reloads those tables. Vocabularies are validated in Python, not by CHECK constraints, except the first-of-month
check.

"Transaction" alone already means a portfolio trade in this codebase (`position_transactions`,
`TransactionType`). Everything here is named **bank transaction** in code and "transaction" on screen, where
the Spending and Connections pages make the meaning plain.

### 4.1 `bank_transactions`: one posted transaction

| Column | Type | Meaning |
|---|---|---|
| `id` | int PK | |
| `connection_account_id` | int, FK `connection_accounts.id` ON DELETE CASCADE, null | Null for a transaction the reader added by hand |
| `external_id` | String(120), null | Plaid's `transaction_id`; null for one added by hand |
| `posted_on` | Date | Plaid's `date` |
| `authorized_on` | Date, null | Plaid's `authorized_date` |
| `spent_on` | Date | The day it counts on: `authorized_on` when present, else `posted_on` |
| `amount` | Numeric(12, 2) | Positive = money out (Plaid's sign, kept); a refund or a deposit is negative |
| `currency` | String(8), null | ISO code as reported; null is read as US dollars |
| `description` | String(255) | Plaid's `name`, trimmed; the reader's words for one added by hand |
| `merchant` | String(160), null | Plaid's `merchant_name` |
| `pfc_primary` | String(64), null | |
| `pfc_detailed` | String(96), null | |
| `decision` | String(12), null | The reader's own choice: `category`, `take_home`, `not_counted`; null = none |
| `decision_category_id` | int, null | Soft reference to `spending_categories.id`; set with `category` only |
| `decision_person_id` | int, null | Soft reference to `people.id`; allowed with `take_home` only |
| `decided_at` | DateTime(tz), null | |
| `created_at`, `updated_at` | DateTime(tz) | |

Unique `(connection_account_id, external_id)`. Indexes on `spent_on` and on `(connection_account_id,
spent_on)`. `TARGETS = ("category", "take_home", "not_counted")`.

Pending transactions are not stored: they change and vanish, and the month they belong to is recorded days
after it ends (§8).

### 4.2 `bank_transaction_feeds`: one row per login whose transactions are read

| Column | Type | Meaning |
|---|---|---|
| `connection_id` | int PK, FK `connections.id` ON DELETE CASCADE | |
| `cursor` | Text, null | Plaid's `next_cursor` from the last stored update |
| `status` | String(12) | `waiting` (history not ready), `recent` (about 30 days), `complete`, `none` (this login does not share transactions, and never has) |
| `read_at` | DateTime(tz), null | The last update stored |
| `attempt_at` | DateTime(tz), null | The last try |
| `detail` | Text, null | One sentence when the last try failed; never a secret |

`FEED_STATUSES = ("waiting", "recent", "complete", "none")`.

### 4.3 `spending_feed_accounts`: whether an external account's transactions count

`connection_account_id` (int PK, FK `connection_accounts.id` ON DELETE CASCADE), `counts` (bool). No row means
the default for the account's type (§6.1).

### 4.4 `spending_rules`: the reader's rules

| Column | Type | Meaning |
|---|---|---|
| `id` | int PK | |
| `match` | String(8) | `merchant` (the transaction's merchant, normalised, equals `pattern`) or `text` (its description, normalised, contains `pattern`) |
| `pattern` | String(160) | Normalised (§6.3) |
| `label` | String(160), null | The merchant or description as it was written when the rule was made, for the screen; the pattern stands in when null |
| `target` | String(12) | One of `TARGETS` |
| `category_id` | int, null | Soft reference; set with `category` only |
| `person_id` | int, null | Soft reference; allowed with `take_home` only |
| `created_at` | DateTime(tz) | |

Unique `(match, pattern)`.

### 4.5 `spending_category_map`: Plaid's categories as the reader's

| Column | Type | Meaning |
|---|---|---|
| `pfc` | String(96) PK | A Plaid detailed code |
| `primary` | String(64) | Its primary code, for grouping on screen |
| `target` | String(12), null | One of `TARGETS`; null = ask the reader each time |
| `category_id` | int, null | Soft reference; set with `category` only |
| `chosen_by` | String(10) | `suggested` or `you` |
| `updated_at` | DateTime(tz) | |

A row is created the first time a transaction carries that detailed code, with a suggestion (§6.4). The table
therefore lists only what the reader's own accounts have produced, not Plaid's whole vocabulary.

### 4.6 `spending_sync_months`: months whose spending the job recorded

`month` (Date PK, first of month, CHECK), `recorded_at` (DateTime(tz)), `batch_id` (String(36)),
`refreshed_at` (DateTime(tz), null), `reader_saved_at` (DateTime(tz), null). The phase 1 marker
(`sync_months`) is for balances and is not reused: the two parts of a month are recorded on different days and
touched by the reader separately.

### 4.7 Soft references

`services/connections/books.py` already keeps the phase 1 references honest. It gains the same three
behaviours for categories and for the people named by decisions and rules:

- **Prune** (`prune_dangling`, start of every read): a decision whose category is gone loses the decision
  (`decision`, `decision_category_id`, `decision_person_id`, `decided_at` all null: the rules and the list
  place it again); a decision or rule whose person is gone keeps its target and loses the person; a rule whose
  category is gone is deleted; a category-list row whose category is gone becomes `target` null,
  `chosen_by` `suggested`.
- **Before a restore**: remember the category *names* and people *names* behind every reference.
- **After a restore**: point each reference at the row now carrying that name; what has no namesake is pruned
  as above. The six tables themselves survive a restore, as the phase 1 tables do.

### 4.8 `app_settings` rows

`connections_auto_record_spending` (`{"value": bool}`, default true), beside phase 1's
`connections_auto_record`. The run record (phase 1 spec §7) gains a `spending` key shaped like its `month` key.
Both run rows are already preserved across a restore.

### 4.9 Migration

One additive revision, `f12026121702`, `down_revision = "f12026121701"`: the six tables. The downgrade drops
them. The deployed revision `f12026121701` is not edited (README §4.3). `services/snapshot.py`'s
`EXCLUDED_TABLES` names all six, and the comment above it says why.

## 5. Reading transactions

### 5.1 Plaid client (`services/connections/providers/plaid.py`)

`providers/base.py` gains:

```python
@dataclass(frozen=True)
class ProviderTransaction:
    external_id: str
    account_external_id: str
    posted_on: date
    authorized_on: date | None
    amount: Decimal            # Plaid's sign: positive = money out
    currency: str | None
    description: str
    merchant: str | None
    pending: bool
    pfc_primary: str | None
    pfc_detailed: str | None

@dataclass(frozen=True)
class TransactionsUpdate:
    added: list[ProviderTransaction]
    modified: list[ProviderTransaction]
    removed: list[str]         # external ids
    cursor: str | None         # the cursor to store; None only while a never-read login's history is not ready
    status: str                # "waiting" | "recent" | "complete"
    skipped: int               # entries that could not be parsed
```

`PlaidClient.transactions(access_token: str, cursor: str | None) -> TransactionsUpdate`:

- Posts `/transactions/sync` with `access_token`, `count: 500`, and `cursor` when there is one. No `options`.
- Follows `has_more`, passing each `next_cursor` on, and collects every page **before returning**.
- On `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION` it starts again from the cursor it was given, at most
  three times; a fourth is `ProviderUnavailable("transactions_moving", …)`.
- More than 400 pages in one update is `ProviderError("transactions_too_many", …)`: a guard, not a limit
  anyone should meet.
- An empty `next_cursor` (the `NOT_READY` answer) returns the cursor it was given (possibly none) and status
  `waiting`.
- `transactions_update_status` maps `NOT_READY` → `waiting`, `INITIAL_UPDATE_COMPLETE` → `recent`,
  `HISTORICAL_UPDATE_COMPLETE` → `complete`, anything else → `recent`.
- An entry without a usable id, account id, `date` or `amount` is counted in `skipped` and left out. Amounts
  go through `parse_money`. Text is trimmed and cut to the column's length. `name` is the description;
  when it is empty the merchant name stands in, and when both are empty the description is "Transaction".
- Errors go through the existing `_post` mapping. A new set,
  `NO_FEED_CODES = {"PRODUCTS_NOT_SUPPORTED", "PRODUCT_NOT_ENABLED", "NO_ACCOUNTS",
  "ADDITIONAL_CONSENT_REQUIRED", "INVALID_PRODUCT"}`, is raised as a new `NoTransactions(ProviderError)`: this
  login will never give transactions as it is linked, which is a fact about it, not a fault.

Dev only, for the live checks (§14), guarded by `_require_sandbox`:
`sandbox_create_transactions(access_token, transactions: list[dict]) -> None`
(`/sandbox/transactions/create`, at most ten a call).

### 5.2 The pull (`services/connections/transactions.py`)

`pull_transactions(db, plaid, connection, *, now) -> dict` reads one login's transactions and stores them in a
transaction of its own. It is called from the daily read for each Plaid login of this environment, **after**
that login's balances have been read and committed, and only when the login's status is `active`. It never
raises: its result is `{"connection_id", "ok", "added", "changed", "removed", "error"}` and goes in the run
record.

Storing an update (`apply_update`), in one transaction:

1. The login's external accounts by `external_id`. A transaction for an account the login does not list is
   dropped (counted in the log line, never stored).
2. `added` and `modified`, posted only (`pending` false): insert, or update the provider's fields on the row
   with that `(connection_account_id, external_id)`. **The reader's decision columns are never touched by an
   update.** `spent_on` is recomputed. A `pending` entry is ignored; if a row with its id exists it is left.
3. `removed`: delete the rows with those external ids under this login's accounts.
4. Every detailed code not yet in `spending_category_map` gets its row, with its suggestion (§6.4).
5. The feed row: `cursor`, `status`, `read_at = now`, `attempt_at = now`, `detail = null`.

Failures (the feed row's `attempt_at` is always set, in a transaction of its own after a rollback):

| What happened | Feed | Login |
|---|---|---|
| `NoTransactions`, feed never stored an update (no cursor) | `status = "none"`, `detail` = "This login does not share transactions." | untouched |
| `NoTransactions`, feed stored an update before | status and `read_at` kept, `detail` = "Plaid stopped giving this login's transactions; signing in to the bank again may bring them back." | untouched |
| `ReconnectRequired` | `detail` = the sentence | untouched here (the balances read already said so) |
| `ProviderUnavailable` | `detail` = the sentence | untouched |
| any other `ProviderError`, `SecretUnreadable`, anything else | `detail` = the sentence (the class name only is logged) | untouched |

A feed in status `none` is tried again only when the login is reconnected (`POST /connections/{id}/refresh`
clears the feed's status to `waiting` and its `detail`), so a login that cannot share transactions is not asked
every morning. A login that shared and then stops is asked every morning like any other failure: its
months read as behind (§7.2's "last read" sentence) and attention names it after three days (§9.7), so a lapsed
consent, or a code about this server's Plaid client rather than the login, never stops the recording without a
word.

Nothing is pruned by age: a transaction carries the reader's decision, and a year of them is a few thousand
rows. A removed login keeps its rows (phase 1 keeps the login and its accounts), so months already worked out
stay explainable.

### 5.3 In the daily read (`services/connections/sync.py`)

`_sync_plaid` calls `pull_transactions` for each login it has just read successfully. `_run` then, after
`record_month`, calls `record_spending` (§8) and stores its result under the run record's `spending` key. Both
additions sit inside `_run`'s existing `try`, so a failure in either is the run's `RUN_FAILED`, never an
exception out of the job. `sync_one` (the read after a reconnect) pulls that login's transactions too.

## 6. Placing a transaction

`services/connections/placing.py`: pure (no database, no clock, no HTTP), like phase 1's `proposal.py`.

```python
@dataclass(frozen=True)
class Placement:
    target: str | None          # "category" | "take_home" | "not_counted" | None (needs the reader)
    category_id: int | None
    person_id: int | None
    how: str                    # "you" | "rule" | "list" | "suggested" | "account" | "currency" | "none"
    rule_id: int | None = None
```

`place(txn, *, counts, owner_person_id, rules, category_map, categories, people) -> Placement`, where
`categories` is the set of existing category ids and `people` the set of existing person ids. In order, the
first that applies:

1. **The account does not count** (`counts` false; §6.1) → `not_counted`, how `account`. A transaction added by
   hand has no account and always counts. Such a transaction stays stored but is nobody's to place: the store's
   readers (`placed_month`, `placed_all`) leave it out, so it is in no list, no count and no sum (§7, §9.1,
   §9.4, §9.6) until the reader turns its account's switch on, which brings every stored one back. A
   mortgage's own ledger or a savings account's sweeps would otherwise bury the few transactions that need the
   reader under hundreds that never can.
2. **Not US dollars** (`currency` not null and not `USD`) → `not_counted`, how `currency`. A figure in another
   currency cannot be added to dollar totals; the reader adds the dollar amount by hand.
3. **The reader's decision**, when its category (if any) still exists → how `you`.
4. **A rule** (§6.3) → how `rule`, with `rule_id`.
5. **The category list**: the row for `pfc_detailed` with a target whose category (if any) still exists → how
   `list` when `chosen_by` is `you`, `suggested` otherwise.
6. Otherwise → target null, how `none`.

For `take_home` the person is the decision's or the rule's when given, else `owner_person_id` (the login's
"Whose login", phase 1 spec §11.2), else null. A person who no longer exists is null.

### 6.1 Which accounts count

`default_counts(kind, subtype) -> bool`: true for `credit` accounts and for `depository` accounts whose subtype
is `checking`, `cash management`, `prepaid` or `paypal`; false for everything else (savings, money market, CD,
investment, loan). A savings account's traffic is almost all transfers, and its interest is not spending. The
reader's row in `spending_feed_accounts` overrides the default either way. An external account marked
`is_gone` keeps counting for the transactions it already has.

**One real account under two logins.** Each login stores its own copy of an account's transactions, so the
same purchase can be stored twice: a joint account that appears under both partners' logins, or a bank that
is linked again after its login was removed (the removed login's stored rows keep counting, §5.2, and the new
login pulls the same history). Two external accounts are *the same account* when they sit under different
Plaid logins of this environment and share the institution id, the type (kind and subtype, whatever their
case) and the last digits (`mask`); an account with no mask, or under a login with no institution id, is
never matched, and two accounts under one login are two accounts whatever they share. Of the accounts that
are the same, one comes first: a live login's before a removed login's, then the login linked first. The
others *stand behind* it (`feed_accounts.standing_behind`):

- by default an account standing behind does not count (`counting_by_account`), so the purchase is summed
  once, the proposal, the list, the card and the recorder all reading the same answer;
- it still counts for the days before any account ahead of it has a stored transaction
  (`feed_accounts.fills_before`, carried in the placing context as `fills`): there it is the only record, so a
  removed login keeps explaining the months before the new login's history begins, and nothing is lost by
  linking again. While no account ahead has stored anything, all of its transactions count;
- the reader's word wins: switched on, it counts in full (two accounts that only look alike); switched off,
  not at all. If an account ahead of it was switched off by the reader, it does not fill either: a real
  account the reader does not want counted is not counted through another login.

What this cannot see is an account whose two views carry different last digits (an authorised user's card
has its own number). There the reader turns one of them off on the Connections page; the README says so.

### 6.2 Totals

For a set of placed transactions:

- A category's amount is the sum of `amount` over the transactions placed in it. A refund is negative and
  lowers it; a category may come out negative, which the books already allow.
- Take-home is the sum of `-amount` over the transactions placed as `take_home`: a deposit is negative in
  Plaid's sign, so pay comes out positive, and a reversed deposit lowers it. Per person where the placement
  has one; the rest is "no person yet".

### 6.3 Rules

`normalise(text) -> str`: Unicode NFKC, casefold, every run of characters that are not letters or digits
becomes one space, trimmed. `rule_pattern(description) -> str`: `normalise`, then words that contain a digit
are dropped (store numbers, dates and reference numbers vary from one transaction to the next).

A `merchant` rule applies when `normalise(merchant) == pattern`. A `text` rule applies when `pattern` is
contained in `normalise(description)` on word boundaries. Merchant rules are tried first; among text rules the
longest pattern wins, then the lowest id. A rule whose category no longer exists does not apply.

### 6.4 Suggestions (`services/connections/suggest.py`, pure)

`suggest(pfc_primary, pfc_detailed, categories) -> (target | None, category_id | None)`, where `categories` is
the reader's active categories in order (`id`, `name`). Table driven:

- **Never spending** → `not_counted`: every `TRANSFER_IN_*`; `TRANSFER_OUT_ACCOUNT_TRANSFER`,
  `TRANSFER_OUT_SAVINGS`, `TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS`, `TRANSFER_OUT_CRYPTO`;
  `LOAN_PAYMENTS_CREDIT_CARD_PAYMENT`; every `LOAN_DISBURSEMENTS_*`; every `INCOME_*` except pay.
- **Pay** → `take_home`: `INCOME_SALARY`, `INCOME_WAGES`.
- **Left for the reader** → null: `TRANSFER_OUT_WITHDRAWAL`, `TRANSFER_OUT_TRANSFER_OUT_FROM_APPS`,
  `TRANSFER_OUT_WIRE`, `TRANSFER_OUT_OTHER_TRANSFER_OUT`, everything under `OTHER`, and any code the table does
  not know whose primary it does not know either.
- **Everything else** → the first of the reader's categories whose normalised name contains one of the code's
  keywords, trying the keywords in order; null when none does. A keyword of four letters or more matches a
  word or a word's beginning ("grocer" finds "Groceries"); one of three letters or fewer must be the whole
  word or its plain plural ("pet" finds "Pets" and never "Petrol"; "tax" finds "Taxes" and never "Taxi").
  Keywords are held per detailed code where one needs its own, else per primary. The table (primary unless a
  detailed code is named):

| Plaid | Keywords, in order |
|---|---|
| `FOOD_AND_DRINK` | food, dining, restaurant, grocer, eat |
| `FOOD_AND_DRINK_GROCERIES` | grocer, food, dining |
| `TRANSPORTATION` | auto, transport, car, gas, transit, commut |
| `TRAVEL` | travel, vacation, trip |
| `RENT_AND_UTILITIES` | utilit, bill, housing, home |
| `RENT_AND_UTILITIES_RENT` | rent, housing, home |
| `ENTERTAINMENT` | entertain, fun, leisure, recreation |
| `GENERAL_MERCHANDISE` | shopping, merchandise, general, misc |
| `GENERAL_MERCHANDISE_PET_SUPPLIES` | pet, shopping |
| `HOME_IMPROVEMENT` | home, housing, house, shopping |
| `MEDICAL` | health, medical, doctor |
| `MEDICAL_VETERINARY_SERVICES` | pet, vet, health |
| `PERSONAL_CARE` | personal, care, health |
| `PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS` | fitness, gym, health, personal |
| `GENERAL_SERVICES` | service, business, bill, misc |
| `GENERAL_SERVICES_EDUCATION` | education, school, tuition, kid |
| `GENERAL_SERVICES_CHILDCARE` | kid, child, family |
| `GENERAL_SERVICES_INSURANCE` | insurance, bill, financial |
| `GENERAL_SERVICES_AUTOMOTIVE` | auto, car, transport |
| `GOVERNMENT_AND_NON_PROFIT` | government, fee, tax, bill |
| `GOVERNMENT_AND_NON_PROFIT_DONATIONS` | donation, gift, charit, giving |
| `GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT` | tax |
| `BANK_FEES` | fee, charge, bank, financial |
| `LOAN_PAYMENTS_MORTGAGE_PAYMENT` | mortgage, housing, home |
| `LOAN_PAYMENTS_CAR_PAYMENT` | auto, car, loan, transport |
| `LOAN_PAYMENTS_STUDENT_LOAN_PAYMENT` | student, education, loan |
| `LOAN_PAYMENTS` (the rest) | loan, debt |

A suggestion is a starting point the reader sees and can change (§10.3); it is never applied to a transaction
the reader or a rule has placed. A suggestion is computed once, when the row is created. Renaming a category
later does not move it.

## 7. The month's spending proposal

`services/connections/spending_proposal.py` (pure) and `services/connections/spending_store.py` (loads the
facts and calls it).

For month M the proposal takes every stored transaction with `spent_on` in M, places each (§6), and answers:

```python
@dataclass(frozen=True)
class CategoryLine:
    category_id: int
    value: Decimal          # §6.2
    count: int

@dataclass(frozen=True)
class TakeHome:
    value: Decimal                       # every take-home placement
    by_person: dict[int, Decimal]        # those with a person
    unassigned_value: Decimal
    unassigned_count: int
    count: int

@dataclass(frozen=True)
class SpendingProposal:
    month: date
    active: bool            # §7.1
    ready_on: date          # the 5th of the month after M
    lines: list[CategoryLine]            # categories with at least one transaction, in category order
    take_home: TakeHome
    unplaced_count: int
    unplaced_value: Decimal              # sum of amount over transactions that need the reader
    not_counted: int                     # placed not counted: a rule, the list, the reader, or not dollars
    transactions: int                    # the month's transactions on accounts that count, and those by hand
    accounts: int                        # distinct counting accounts with a transaction in M
    waiting: list[str]                   # §7.2: why the month is not yet whole, one sentence each
```

`load_spending_proposal(db, month)` wraps it with what is stored: each category's stored amount, the stored
take-home (total and per person), and the marker row if any, and derives

- `recorded_automatically`: a marker exists and the month is still the job's own, by the one test the recorder
  refreshes on (`services/connections/spending_ownership.py`, §8): the month still has spending rows,
  `reader_saved_at` is null, its review row (if any) is not closed and has none of `spending_reviewed`,
  `take_home_reviewed`, `zero_spending_confirmed`, and nobody but the job has written to it since the record
  batch (an import or a restore included). A review row holding only `balances_reviewed` (the balances are
  confirmed early in the month, before its spending exists) does not count;
- `differs`: the number of proposal lines whose value is not the stored amount (no stored row reads as 0.00),
  plus stored non-zero amounts of categories that have no line any more **only while
  `recorded_automatically`** (a typed or taken-over month's other categories are the reader's business).

### 7.1 Active

The proposal is active when at least one login of this environment that is not removed has a feed row whose
status is `recent` or `complete` and at least one counting account. Inactive, it carries no lines and every
screen behaves as today (§3.12).

### 7.2 Waiting

Sentences for the reader when they apply to month M. A login is named only while it can still change M:
once its feed has been read on or after M's `ready_on` (the 5th of the month after), M's transactions are all
in. "Read day" is the product day of the feed's `read_at`.

- "{Institution}'s transactions are still arriving." for a login with no feed row yet, a feed in `waiting`,
  or one in `recent` when M begins more than 30 days before the read day.
- "{Institution} needs you to sign in again." for a login in `needs_reconnect` that was never read or whose
  read day is before `ready_on`.
- "{Institution}'s transactions were last read {N} days ago." (never read: "have not been read since it was
  linked.") for a feed whose read day is before `ready_on` when the product day has reached `ready_on`, or,
  before then, when the read is more than three days old (`FEED_STALE_DAYS = 3`). So from the 5th on, a
  counting login that has not been read since the 5th is always named, even one that only fell behind that
  morning, and the job does not record a short month (§8); before the 5th a normal day's gap stays quiet.
- "{Month} has not ended." while the product day is still inside M (or before it).
- "Purchases from the last days of {Month} may still be posting." from the 1st through the 4th of the month
  after M.

Only logins that are not removed and have at least one counting account are named, each by the first of the
three login sentences that applies to it. The list reads: still arriving, last read, sign in again, then the
month's own two. A login whose feed is `none` is never
named: it has nothing to wait for, and the Connections card says so (§10.2).

## 8. Automatic recording

`services/connections/spending_recorder.py`, `record_spending(db, *, today, actor) -> dict | None`, called at
the end of each read when `connections_auto_record_spending` is true. T is the month before the product day's
month. `SETTLE_DAY = 5`, `RECORD_UNTIL_DAY = 15` (the day before spending is overdue, `month_status`). The
result is `{"month", "action": "recorded" | "refreshed" | "none", "detail", "batch_id"}`, or None when the
recorder is off or has nothing to say.

**Record** when all hold, checked under `lock_review_inputs`:

- the product day is the 5th through the 15th;
- T has no `monthly_spending` row and no `monthly_cashflow` row;
- no marker for T; T has no review row with `closed_at`;
- the proposal is active and has at least one line whose value is not zero;
- `waiting` is empty: a month is not recorded while a login that counts is behind, because the figures would
  be short without saying so. Past the 15th nothing is recorded; the wizard still fills its boxes (§11.1).

Then, through `month_writes.write_spending` and a `ChangeBatch(source="scheduler")` with `batch.month = T`:

- every line whose value is not zero is written (a zero is "not entered" in these books and is left out);
- take-home is written only when the proposal has at least one take-home transaction and its value is not
  negative. A household of two or more people gets it per person (`net_pay_by_person`), and only when no pay
  deposit is without a person, no person's figure is negative, and every household member (every `people`
  row) either has a figure in the proposal or is present with exactly 0.00 in the most recent earlier month
  with a per-person breakdown (the latest `monthly_cashflow` row before T with a non-empty
  `net_pay_by_person`): the reader's own last word was that this person had no pay, and the job writes 0.00
  for them. So the breakdown names every member, as a typed save does (the wizard reads one that leaves
  someone out as unfinished), and the total is unchanged by the zeros. Anyone else missing (a positive
  figure in that earlier month, absent from it, or no earlier per-person month at all) withholds take-home:
  that person is most likely paid into an account the feed cannot see. A person in the earlier breakdown who
  no longer exists is ignored. Withheld, the lines are still written and take-home is left to the reader,
  whom the wizard still offers the visible figure. A household of one or none gets the household figure
  (`net_pay`);
- the batch label reads `Recorded Nov 2026 spending automatically — 11 categories from 143 transactions, 4
  left to place` (the last clause only when there are some);
- the marker row is written in the same transaction.

**Refresh** when a marker for T exists, T is still the job's own, and the proposal now differs from what is
stored. "Still the job's own" is one test (`spending_ownership.taken_over`), read by the recorder here and by
the store's `recorded_automatically` (§7), so the screen and the job never disagree. It fails, with its own
sentence in the run record, the first of these that applies: T has no spending rows any more (deleted or
undone); T's review row is closed or carries a spending mark (`spending_reviewed`, `take_home_reviewed`,
`zero_spending_confirmed`; a row with only `balances_reviewed` does not count); `reader_saved_at` is set;
someone but the job has written to T since (a `change_log` row for T after the marker's batch from a source
other than `scheduler`, or an import or restore summary row after it; a batch whose rows cannot be found
counts as written). Then the stored figures are brought in line: changed lines updated, new ones inserted, a
category the job wrote that has no transactions any more set to 0.00; take-home only if the job wrote it and
the rule above still allows it (otherwise it stands as it is). A refresh that would leave no non-zero category
is not made. Labelled `Updated Nov 2026 spending from your transactions — 3
categories changed`. `refreshed_at` is set. Refreshing has no last day: an unconfirmed month keeps following
its transactions until the reader takes it over.

**Never**: for any month but T; when T has spending or take-home the job did not write; when the marker exists
but the rows are gone (deleted or undone); when T is closed; when recording is off. An `HTTPException` from
the write (a refusal) is reported as `none` with its sentence and never raised.

`month_writes.write_spending` sets the marker's `reader_saved_at` on any spending save of T whose batch source
is not `scheduler`, changed figures or not (`books.note_reader_spending_save`, beside phase 1's
`note_reader_save`). The wizard's "Confirm … is complete" sets `spending_reviewed` on the review row, which
stops refreshing by the rule above. The typed `PUT` and `DELETE /spending/months/{month}` take
`lock_review_inputs` first, as the month-review save does, so neither can interleave with a recording or a
refresh.

What the existing month status makes of it, unchanged: a `scheduler` write is not a reader's save, so the month
reads as **partly entered** (`month_status`), Overview keeps its "Finish {Month} spending" line, and the wizard
shows its Confirm button. That is the intended state: filled, not vouched for.

An automatic recording can be undone from Activity (`scheduler` is already undoable); the undo is not a
`scheduler` write, so the job leaves the month alone afterwards.

## 9. HTTP contract

All under `/api/v1/connections`, authenticated like the rest, in two new router modules mounted on that
prefix: `backend/app/api/spending_feed.py` (§9.1–§9.3, §9.6; schemas `backend/app/schemas/spending_feed.py`)
and `backend/app/api/bank_transactions.py` (§9.4, §9.5; schemas `backend/app/schemas/bank_transactions.py`).
Money is a two-decimal string. None of these routes writes a dashboard table, so, like the phase 1 connections
routes, they are not change-logged; the recorder's writes are.

A refusal is `{"detail": {"code", "message"}}` with the phase 1 helper.

### 9.1 `GET /connections/spending`

The Connections page's Spending card in one read.

```json
{
  "active": true,
  "accounts": [
    {"connection_account_id": 7, "connection_id": 2, "institution_name": "Example Bank",
     "name": "Everyday Checking", "mask": "1234", "kind": "depository", "subtype": "checking",
     "counts": true, "by_default": true, "default_counts": true, "same_as": null, "transactions": 412,
     "oldest_on": "2025-01-03", "newest_on": "2026-12-16"}
  ],
  "feeds": [
    {"connection_id": 2, "institution_name": "Example Bank", "status": "complete",
     "read_at": "2026-12-17T14:00:00+00:00", "detail": null}
  ],
  "category_map": [
    {"pfc": "FOOD_AND_DRINK_GROCERIES", "primary": "FOOD_AND_DRINK", "primary_label": "Food and drink",
     "label": "Food and drink · Groceries", "target": "category", "category_id": 4,
     "chosen_by": "suggested", "transactions": 96}
  ],
  "rules": [
    {"id": 3, "match": "merchant", "pattern": "example market", "label": "Example Market",
     "target": "category", "category_id": 4, "person_id": null, "transactions": 31}
  ],
  "counts": {"transactions": 2140, "unplaced": 12, "unplaced_months": ["2026-11-01", "2026-10-01"]}
}
```

- `active` is §7.1's.
- `accounts`: every external account of every Plaid login of this environment that is not removed, in the
  logins' order. `by_default` is true when no row overrides the type's default. `default_counts` is what
  `counts` is with no word from the reader: the type's default, and false for an account that stands behind
  another. `same_as` is the `connection_account_id` of the account this one stands behind (§6.1), null for an
  account that is nobody's double; such an account has `counts` false by default and keeps its switch.
- `label` is the code in words: the primary, then the detailed code without the primary's prefix, underscores
  as spaces, sentence case ("Rent and utilities · Gas and electricity"); `primary_label` is the first half.
  The list is ordered by primary, then by detailed code.
- A rule's `label` is the stored one, or its pattern when none was stored.
- `transactions` on a rule is how many stored transactions it currently places. On a list row it is how many
  carry its code and are the list's to answer for: those it places, and, for a row set to ask each time, those
  it leaves waiting for the reader (so the row says how many it holds up). One the reader or a rule placed is
  not the list's.
- `counts.transactions` and `counts.unplaced` are over the stored transactions of accounts that count and
  those added by hand (§6 step 1); `unplaced_months` names the months that hold the unplaced ones, newest
  first, at most 24. An account's own `transactions`, `oldest_on` and `newest_on` are of everything stored
  under it, counting or not: that is how the reader sees what turning its switch on would bring in.

### 9.2 Settings

`PUT /connections/settings` (phase 1) accepts `auto_record_spending` beside `auto_record`, each optional, and
answers both. `PUT /connections/spending/accounts/{connection_account_id}` body `{"counts": true | false |
null}` (null = back to the type's default) answers the account as in §9.1. 404 for an account that is not a
Plaid account of a live login.

### 9.3 The category list and the rules

- `PUT /connections/spending/category-map/{pfc}` body `{"target": "category" | "take_home" | "not_counted" |
  null, "category_id": int | null}` sets the row and `chosen_by: "you"`; answers the row. 404 for a code with
  no row; 422 `category_required` / `category_unknown` / `category_not_allowed` (a category id with another
  target).
- `POST /connections/spending/rules` body `{"match", "pattern", "label", "target", "category_id",
  "person_id"}` (`label` optional) creates a rule, or replaces the one with the same `(match, pattern)` and
  answers it as in §9.1; the pattern is normalised on the way in and
  must be at least three characters after that (422 `pattern_too_short`). 422 `person_unknown`,
  `person_not_allowed` (a person with a target other than `take_home`).
- `DELETE /connections/spending/rules/{id}` → 204.

### 9.4 Transactions

`GET /connections/transactions?month=YYYY-MM-01&state=all|unplaced|not_counted|counted&category_id=&take_home=true&connection_account_id=&q=&limit=200&offset=0`

`month` must be a 1st (422 otherwise). Left out, it is the newest month that has a transaction, or the product
day's month when there is none; the answer names it. `q` matches the description or the merchant,
case-insensitively. `category_id` filters on the *placed* category and `take_home=true` on take-home
placements. Newest first, then by id. `limit` is 1 to 500.

```json
{
  "month": "2026-11-01",
  "first_month": "2025-01-01",
  "last_month": "2026-12-01",
  "total": 143,
  "counts": {"all": 143, "unplaced": 4, "not_counted": 21, "counted": 118},
  "items": [
    {"id": 9001, "source": "feed", "spent_on": "2026-11-28", "posted_on": "2026-11-29",
     "description": "EXAMPLE MARKET 0042", "merchant": "Example Market", "amount": "54.10",
     "currency": null,
     "account": {"connection_account_id": 7, "institution_name": "Example Bank",
                 "name": "Everyday Checking", "mask": "1234"},
     "plaid_category": "Food and drink · Groceries",
     "placement": {"target": "category", "category_id": 4, "person_id": null, "how": "suggested",
                   "rule_id": null, "rule_label": null},
     "decided": false,
     "rule_offer": {"match": "merchant", "pattern": "example market", "label": "Example Market"}}
  ]
}
```

`counts` ignores every filter but the month (they are the tabs' numbers); `total` is the filtered count.
`first_month` and `last_month` bound the months that have any transaction (both null when none is stored).
A transaction on an account that does not count is not listed and is in none of these numbers (§6 step 1);
`not_counted` is those the reader, a rule or the list placed as not counted, and those not in US dollars.
`plaid_category` is null for one added by hand. `placement.rule_label` is the placing rule's label (or its
pattern when it has none), null unless a rule placed the transaction.
`rule_offer` is the rule the reader could make from this transaction: by merchant when it has one, else by
`rule_pattern(description)` when that is at least three characters, else null. `source` is `feed` or `hand`;
`account` is null for `hand`.

`PATCH /connections/transactions/{id}` body
`{"target": "category" | "take_home" | "not_counted" | null, "category_id", "person_id", "remember": bool}`:
sets the reader's decision (null target clears it). With `remember` true and a non-null target it also
creates or replaces the rule in `rule_offer` (its `label` stored with it) with the same target. Answers
`{"transaction": {…as above}, "also_placed": n}`, where `also_placed` is how many *other* stored transactions
that rule now places. 422 with the §9.3 codes; 422 `nothing_to_remember` when `remember` is true and the
transaction offers no rule; 409 `not_placeable` for a transaction whose account does not count or that is not
in US dollars (step 1 or 2 of §6 decides it, and no decision could change that); 404.

`POST /connections/transactions` body `{"spent_on", "description", "amount", "target", "category_id",
"person_id"}` adds one by hand: `source` `hand`, the decision set, `posted_on = spent_on`. `amount` is positive
for money spent; it may be negative (a refund in cash); not zero (422 `amount_zero`). `description` 1 to 255
characters after trimming. `target` is required and not null. 201 with the transaction.

`PUT /connections/transactions/{id}` (same body) edits one added by hand; `DELETE /connections/transactions/{id}`
removes it → 204. Both are 409 `not_yours` for a transaction that came from a feed: those are the bank's
record and are only ever placed.

### 9.5 `GET /connections/months/{month}/spending`

```json
{
  "month": "2026-11-01",
  "active": true,
  "recorded_automatically": true,
  "recorded_on": "2026-12-05",
  "ready_on": "2026-12-05",
  "lines": [{"category_id": 4, "value": "612.40", "count": 31, "stored": "612.40"}],
  "take_home": {"value": "8400.00", "count": 4,
                "by_person": [{"person_id": 1, "value": "5200.00"}, {"person_id": 2, "value": "3200.00"}],
                "unassigned_value": "0.00", "unassigned_count": 0,
                "stored": "8400.00", "stored_by_person": [{"person_id": 1, "value": "5200.00"}]},
  "summary": {"transactions": 143, "accounts": 6, "unplaced": 4, "unplaced_value": "210.55",
              "not_counted": 21, "differs": 0},
  "waiting": []
}
```

`recorded_on` is the product day of the marker's `recorded_at`, null without one. `stored` is null where the
month has no row for that category; `take_home.stored` is null with no cashflow row. 422 for a day that is not
a 1st. Read-only.

### 9.6 `GET /connections/spending/compare?months=6`

For the calibration table (§10.5): the last `months` (1 to 24) ended months that have stored spending, newest
first.

```json
{
  "months": [
    {"month": "2026-11-01", "covered_from": "2025-01-03", "transactions": 143, "unplaced": 4,
     "entered_total": "5120.00", "feed_total": "4875.40",
     "rows": [{"category_id": 4, "entered": "640.00", "feed": "612.40"}]}
  ]
}
```

`rows` holds every category with an entered amount or a feed amount that month; a missing side is null.
`covered_from` is the earliest `spent_on` among counting accounts, null when there is none; a month that
begins before it is still listed, because the gap is the point. Read-only.

### 9.7 What else changes

- `GET /connections` (phase 1): `auto_record_spending` beside `auto_record`; each run in `runs` and
  `last_run` carries `spending` (the recorder's result or null) and, per login entry, `transactions`
  (`{"added", "changed", "removed", "error"}` or null).
- `attention` (phase 1 spec §11.1, §13.1) gains, for each live Plaid login with a counting account whose feed
  has a `detail` and was not read for three days: "{Institution}'s transactions were last read {N} days ago"
  (or "have not been read since it was linked").
- `POST /connections/{id}/refresh` also re-arms that login's feed (§5.2).

### 9.8 The browser's snapshot cache

Any write to a path the client does not know wipes every page's cached paint (`src/api/client.ts`,
`MUTATION_FAMILIES`), and every other `/connections` write still does. Placing a transaction changes no stored
dashboard figure, and the reader may place twenty in a row, so two prefixes are listed there:
`/connections/transactions` and `/connections/spending` drop the `spending` family only. Nothing else is
cached that a placement, a rule, the category list or the account switch can move: the proposal and the
transactions list are read fresh each time and never cached.

## 10. The Connections page

A fourth card, **Spending** (`#spending`), between "How each account updates" and "Recording". It is drawn only
when a provider is set up. Parts under `src/components/settings/connections/spending/`; client
`src/api/spendingFeed.ts`. The card reads `GET /connections/spending` itself when the page loads and after any
of its own writes, and again when the page's own overview is re-read.

### 10.1 Head

One sentence: "Transactions from 6 accounts count as spending; 2,140 read so far, back to Jan 3, 2025." With
nothing counting: "No linked account counts as spending yet." Accounts under a login whose feed is `none` give
no transactions and are left out of the count; when every account switched on is under such a login: "No
account that counts as spending is under a login that shares its transactions." With transactions to place: a second sentence,
"12 transactions need a category." and a link **Place them →** to the Spending page's Transactions view on
the newest month that holds one, filtered to those (`?section=transactions&month=…&state=unplaced`).

### 10.2 Which accounts count

A table, one row per external account (§9.1 `accounts`): the login and account ("Example Bank · Everyday
Checking ··1234"), its type, a checkbox **Counts as spending** (saved on change; one save in flight at a time,
the latest winning, as the Fills control does), and what has been read ("412 since Jan 3, 2025", "None yet",
"History still arriving", "This login does not share transactions"). A feed's failure sentence is shown under
its accounts. An account that stands behind the same account of another login (§6.1) says so under its name,
quietly: "Also linked through another login and counted there. This one is used only for the days before
that login's history starts."; once the reader has turned it on, "Also linked through another login and
counted from both. Turn one off if they are the same account."; and for one the reader's own word holds off
(set through the API; the checkbox cannot produce it), "Also linked through another login and counted there
only. Switched off here, it fills no earlier days."

The checkbox sends `counts: null` whenever the reader's choice equals the account's `default_counts`, and the
boolean otherwise. Ticking and unticking therefore puts an account back ON its default rather than leaving
an explicit word behind, which matters for an account standing behind another: on its default it still
fills the days before the other login's history starts (§6.1), and an explicit off would lose that.

### 10.3 How Plaid's categories become yours

A disclosure, closed by default, titled with the count ("How Plaid's categories become yours · 38"). One row
per list entry, grouped under the primary in words: the detailed label, how many transactions carry it, and a
select: the reader's active categories in order, then **Take-home pay**, **Not counted**, **Ask me each
time**. A row still as suggested says "Suggested" beside the select; it goes once the reader chooses another
value. Keeping a suggestion leaves the tag (a select reports no change when the value it already shows is
picked again), which costs nothing: a suggested row and a chosen row place a transaction the same way. Saved
on change.

### 10.4 Your rules

A disclosure, closed by default ("Your rules · 9"): each rule in words ("Example Market → Groceries",
"Description contains "city water" → Bills", "Example Corp Payroll → Take-home pay, Alex"), how many
transactions it places, and **Remove** in the row's kebab (confirmed inline, as Remove is elsewhere). Rules
are made where a transaction is placed (§11.4), not here.

### 10.5 How it compares with what you entered

A disclosure, closed by default, read on first opening (`GET /connections/spending/compare`). One column per
month for the last six ended months that have entered spending; one row per category; each cell "entered /
from transactions", the difference coloured only as text weight (never colour alone) when it is more than a
dollar. A foot row has the totals. Above it: "Transactions cover these accounts from Jan 3, 2025. A month you
entered by hand includes cards and cash the feed cannot see." This is how the reader judges the list before
trusting a filled month, and it writes nothing.

### 10.6 Recording

The Recording card gains a second switch under the first: **Record each month's spending on the 5th**
(the overview's `auto_record_spending`, saved through `PUT /connections/settings`; its saved answer wins over
an overview read that started before it, as the first switch's does), with: "On the 5th the dashboard fills in last month's spending and take-home from
your transactions. You still confirm the month. It never changes a month you have typed in or closed." Recent
reads shows the recorder's `spending.detail` on its own line under the month's.

## 11. Monthly update

Client `src/api/spendingProposal.ts` (`GET /connections/months/{month}/spending`). The wizard reads it after
its own load, beside the phase 1 proposal. A failed or inactive proposal changes nothing (§3.12).

### 11.1 Which figures the step shows

- **The month has no stored spending and no take-home.** The category boxes start on the proposal's lines
  (each line's value; categories without a line stay 0.00 and blank as today), and take-home starts on the
  proposal's (per person when every pay deposit has one, or the household figure when the household has fewer
  than two people; otherwise the boxes stay empty). These are the step's *starting values*, as in phase 1
  (§12.1 there): an untouched prefill files no draft. A restored draft still wins over the seed.
- **The job recorded the month and nobody has saved it since** (`recorded_automatically`). The stored figures
  are the starting values, and the boxes show the proposal's: each line's value, 0.00 for a category that has
  a stored amount and no line any more, and take-home by the rule above (the stored take-home where the
  proposal cannot fill it). A household member no pay deposit names keeps their stored figure: the job
  writes 0.00 for someone without pay (§8), and the transactions know nothing of them. If a transaction was
  placed since the job wrote, the step is therefore already changed and its Save is on; if not, nothing
  differs and the Confirm button stands.
- **Any other month** (the reader's own figures). The boxes show what is stored, as today. Nothing is filled.

The Spending step's primary button stays quiet today unless something changed. It is also on, now, when the
month has no stored spending and the proposal filled at least one box (the phase 1 Balances rule,
`monthExisted === false`). The button never waits for the proposal: a household with nothing linked asks
for one on every visit too, and a figure typed (or a draft restored) before the answer must save at once.
A save made before the answer lands writes what the reader typed; the late answer is dropped and the
proposal is asked for again after the save, and again after a save that fails. The boxes are seeded when
the first answer lands unless the reader has typed.

After every spending save, and after the transactions dialog closes having changed anything, the wizard reads
the proposal again (a month the job refreshed meanwhile answers the next save with the usual revision
refusal and its Reload). Every answer is laid over what the server stores, never over an earlier seed: a
take-home the transactions no longer support goes back to blank rather than staying as a figure nobody
entered. A box the reader has not touched since the last seed follows the new proposal; a box the reader
typed in keeps the reader's figure.

### 11.2 Marks

Beside the category name, while the box equals the proposal line's value: a quiet button reading "31
transactions" (one: "1 transaction"), accessible name "November Groceries: 31 transactions, show them". It
opens the dialog (§11.4) on that category. Typing a different amount removes it; typing the same amount back
restores it. Under the take-home boxes, while they equal the proposal's: "From 4 pay deposits", the same kind
of button (accessible name "From 4 pay deposits: November take-home, show them"), opening the dialog on
take-home. For a person no deposit names, a blank box and 0 both count as equal. These are marks that open a
list, not suggestions: there is still no per-row "apply" (§3.9).

The table gets the class `entry-spending`; the marks reuse the `entry-source` look under it.

### 11.3 The lines above the table

Shown only where they describe the boxes (the first two cases of §11.1):

- "From 143 transactions on 6 accounts." and the button **Review transactions**.
- When some need the reader, a second line in the attention tone: "4 transactions still need a category."
  The button then opens the dialog on them.
- When pay deposits have no person and the household has two or more people: "2 pay deposits have no person
  yet." The take-home boxes stay as they were until each has one.
- When a line is for a category the step does not show: "2 transactions are in a category that is no longer
  active."
- Each `waiting` sentence, once, as a quiet note (two logins at one bank give the same sentence).
- When the job recorded the month: "Recorded automatically on Dec 5 from your transactions. Add anything they
  miss and save, or confirm it's complete." This replaces the "saved during {Month}" banner, which would be
  untrue of it. The date is the job's own (`recorded_on`); without one the note has no date. A save by hand
  or a Confirm drops the note at once.

**Review transactions** opens the dialog on the first of these that applies: what still needs a category,
take-home (pay deposits without a person), the one retired category, the whole month.

For a month with the reader's own figures, not closed, one row: "3 categories differ from your transactions."
when `summary.differs` is above zero, with **Use the transactions**; "4 transactions still need a category."
in the attention tone when some do, whether or not anything differs; and **Review transactions** beside
them. With neither sentence the row is not shown. **Use the transactions** fills the category boxes that
still hold their stored figure (a draft, exactly as if typed) and saves nothing; a box the reader has typed
in this visit is left as typed, and with nothing left to fill the button is not offered. A closed month
offers nothing.

### 11.4 The transactions dialog (`src/components/banktransactions/`)

`TransactionsDialog` (size `l`), titled "November transactions", holding `TransactionsTable`, the one list
both this dialog and the Spending page use:

- A segmented filter: **All 143**, **To place 4**, **Counted 118**, **Not counted 21**; a search box; when
  opened from a category's mark, a removable filter naming it.
- Columns: Date (`spent_on`), Description (the merchant when there is one, else the description; under it,
  quietly, the account and Plaid's category), Where it goes, Amount (money spent positive; money in shown
  with a leading "+" and the word "in" for screen readers).
- **Where it goes** is a select, saved on change: the reader's active categories in order; **Take-home pay**
  (one entry per person, "Take-home pay · Alex", when the household has two or more); **Not counted**; and,
  only when the reader has decided this one, **Back to automatic**. Under the select, quietly, how it was
  placed: "You chose this", "Your rule for Example Market", "Plaid calls it Groceries", "Plaid calls it
  Groceries (suggested match)", "Its account is not counted", "Not in US dollars", or, in the attention tone,
  "Needs a category". A transaction not in dollars has no select. (One from an account that does not count is
  not listed at all, §9.4; the words "Its account is not counted" remain for an answer that names one.)
- After the reader places a transaction that offers a rule, a line appears under that row until the dialog
  closes or the row is changed again: "Always put Example Market in Groceries?" and **Always**. Pressing it
  saves the rule and says how many others moved ("Moved 6 other Example Market transactions.").
- **Add a transaction** opens a small form dialog: date (within the month), description, amount, where it
  goes. The line under the amount says how it is read and follows the choice of where: "Money spent is
  positive; a refund is negative.", and for take-home "Pay received is positive; pay taken back is
  negative." (the form sends pay received as money in, the negative amount §6.2 sums; editing shows it the
  same way round). A transaction added by hand shows "Added by hand" where the account would be and has
  **Edit** and **Remove** in its kebab, both in the menu: the actions column is pinned, and a button beside
  the kebab would cover the amounts on a phone. Remove asks beside the kebab and gives the caret back to it.
- The table sits in a capped scroll box (`TableScroll`); 200 rows a page with **Show more**.
- A write that answers after the reader changed the filter, the search or the month re-reads the list now
  shown and carries nothing of the earlier one into it. When the first read of a new month fails, the
  earlier month's rows are cleared, not left to act on.
- The list is given every category, retired ones included, so a transaction in one reads by its name; only
  the active ones are offered.

Closing the dialog returns focus to what opened it; if the re-read that follows takes that control away (a
mark whose box no longer equals its line), the caret goes to the category's box, or to the first take-home
box. The dialog holds no unsaved state (every change saves as it is made), so it never asks "Discard your
changes?"; while a placement, a rule or a removal is on the wire it cannot be closed, so its opener always
learns of the write.

### 11.5 What does not change

The save and its revision check, drafts, the Confirm button, the zero-confirmation box, paste, the Typical and
Budget columns, and every existing sentence except the one banner named in §11.3.

Review and the close change in one respect. Figures seeded from the transactions on a month with nothing
stored, which nobody has typed over or saved, are not entered: Review does not count them as present, the
spending and take-home confirmations cannot be ticked over them, and the close is held with "{Month}'s
spending is filled in from your transactions but not saved yet — save it on the Spending step." (after
any balances reason, which is said first). A Review save never writes spending, as before; only the
Spending step's Save does.

## 12. The Spending page

A fifth view, **Transactions** (`?section=transactions`), after History: a month stepper (the newest month
with transactions by default; `?month=YYYY-MM-01`), `TransactionsTable` with the same filters (`?state=`,
`?category=`), and **Add a transaction**. The stepper stops at the first and last months that have a
transaction. When no transaction is stored at all, the view says: "No linked account shares its transactions yet." with a link to
Connections. The view writes only placements; the month's amounts are still entered and saved in the Monthly
update, and a line under the table says so with a link ("Open November's monthly update →").

## 13. Operations

### 13.1 Data health and attention

No new check: the `connections` check (phase 1 spec §13.1) carries the new sentences (§9.7), so Data health,
the Connections notice and the sidebar's count stay one list.

### 13.2 Deploy

Back up first (`~/deploy-connections.sh pre`), then `up`, then `verify f12026121702`. The migration creates
six empty tables; nothing is read from Plaid until the next daily read, and nothing is recorded before the 5th
of a month. Rollback follows phase 1's recipe: old code cannot boot on a revision it does not know, so step
the revision back first (`alembic downgrade f12026121701` with the new image when the tables are empty or
their contents are expendable; `alembic stamp f12026121701` to keep them), then check out the previous commit
and rebuild. The first read after deploy pulls up to 730 days of history per login and may take a few
minutes; the request timeout per page is the Plaid client's own.

### 13.3 README and guide

README "Account connections" gains a "Spending from transactions" part: what is read, what counts, what stays
typed, the 5th, the two switches. The guide: `page-connections` gains a task for the Spending card; the
Monthly update routine's spending task (`update-spending`) describes the marks, **Review transactions** and
**Use the transactions**; `page-spending` lists the Transactions view (its `views` must name five) with one
task in `more`. Every bold label is on-screen text, as the guide's fences require.

## 14. Tests

Backend (pytest, the real test database, Plaid through `httpx.MockTransport`):

- Plaid client: one page; several pages collected before returning; the restart on mutation (from the first
  cursor, then giving up); the page guard; `NOT_READY` keeping the old cursor; each status; an entry missing
  its id, date, account or amount skipped and counted; pending passed through with its flag; float cents;
  long text cut; empty name falling back; each `NO_FEED_CODES` code; reconnect, unavailable and other errors;
  the secret never in a URL; the sandbox helper refused outside sandbox.
- pull: first update inserts; a second with the same ids updates and **keeps the reader's decision**; pending
  ignored; pending then posted under a new id; posted then modified; removed deletes; a transaction for an
  unlisted account dropped; `spent_on` from the authorised date, falling back, recomputed on change; a new
  detailed code gets its list row once; the feed row after success and after each failure; `none` not retried
  until refreshed; a login that failed its balances read not pulled; a sandbox login on production settings
  not pulled; a failure never raising and never touching the login's status; nothing about a transaction in
  any log line.
- placing: each of the six steps and their order; a decision whose category is gone falling through; rule
  precedence (merchant over text, longest text, lowest id); word-boundary matching; `normalise` and
  `rule_pattern` on punctuation, case, digits and accents; take-home's person from the decision, the rule,
  the login, none; a person who is gone.
- suggest: each family (never spending, pay in both vocabularies, left for the reader, keywords); keyword
  order; a detailed code's own keywords before its primary's; an unknown detailed code under a known primary;
  an unknown primary; no category matching; only active categories.
- proposal: sums with refunds; a negative category; take-home signs, per person and unassigned; unplaced
  count and value; not-counted; the month's first and last day and the days either side; a transaction whose
  authorised day is in one month and posted day in the next; inactive with no feed, with only `waiting`
  feeds, with no counting account; every `waiting` sentence, their order, one per login, and a `none` feed
  never named; hand-added transactions counted when the proposal is active and ignored when it is not.
- recorder: records on the 5th and not on the 4th; on the 15th and not on the 16th; only for the month just
  ended; not with any spending row, not with take-home only, not when closed, not when off, not with a
  waiting sentence, not with nothing but zeros; zero lines left out; take-home written per person, as a
  household figure, withheld when a deposit has no person, withheld when negative; the label; the marker in
  the same transaction; refresh after a placement changes a line, adds one, empties one; no refresh after a
  reader's save (changed or not), a confirm, a close, an undo, a delete, an import; the month reading as
  partly entered afterwards; undo restoring the empty month and the job then leaving it alone; a refusal
  reported and not raised.
- books: prune for each of the four reference kinds; restore keeping the six tables and re-pointing by name;
  export listing none of them.
- API: auth on every route; each refusal code; the list's filters, counts, order and paging; a decision set,
  changed, cleared; `remember` creating and replacing a rule and counting the others; hand-added create,
  edit, delete, and the 409 for a feed row; the account switch and its default; the category list; rules;
  the proposal's stored figures and flags; compare; settings; the overview's run fields; attention; nothing
  secret in any response.
- migration: upgrade, downgrade, upgrade again; the six tables; the export fence.

Frontend (vitest, Testing Library): the clients' requests; the Spending card in each state (inactive, nothing
counting, history arriving, a login without transactions, a failed feed), the account switch (one save in
flight, the latest winning, a refusal), the list's select and its "Suggested" tag, rules and their removal,
the compare table, the second recording switch; the wizard's three cases of §11.1, the button's rule, marks
coming and going with typing, the lines above the table, **Use the transactions**, the recorded banner
replacing the partial one, re-reading after the dialog, typed boxes keeping their figures, and a failed or
inactive proposal leaving the wizard exactly as it is; the dialog and the table (filters, search, placing,
back to automatic, the rule offer and its count, hand-added add, edit and remove, paging, focus returning);
the Spending page's view, its month stepper and its empty state; CSS pins for the new classes; the guide's
fences. Invented figures and names only.

Live checks, by hand and never in the suite, Plaid sandbox only: link the sandbox bank with the
`user_transactions_dynamic` user, read, see transactions stored and placed; create transactions with the
sandbox helper for a refund, a card payment, a pay deposit and an unknown merchant, read again, and follow
them through the dialog, a rule, the proposal, the recorder (with the product day set to the 5th) and the
wizard; reset the login and see the feed's sentence.

## 15. Out of scope

Splitting one transaction across categories. Reading a statement file (CSV, OFX) for a card that cannot be
linked. Pending transactions. Webhooks and on-demand refresh. Recurring-charge detection and subscriptions.
Budgets alerts from transactions. Per-person spending. Currency conversion. Editing a feed transaction's
amount or date. Pruning old transactions. Exporting transactions, decisions, rules or the category list (a
move to another server starts the links again, as phase 1 already does).
