# Spending from transactions: lane plans (2026-12-17)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this
> plan lane by lane. Each lane is one implementer in its own worktree; the controller reviews, integrates and
> verifies.

**Goal:** A month's spending and take-home are worked out from the transactions of the logins already linked:
the daily read keeps each Plaid login's posted transactions, every one is placed in a category, as take-home or
as not counted, the job records the month on the 5th, and the Monthly update opens on those figures with one
dialog to place what is left.

**Architecture:** One integration branch, `feat/spending-feed`, carrying the spec, this plan and a skeleton (the
three browser clients, the recorder's stand-in, the snapshot-cache mapping). Eleven lanes in three waves, each
in its own worktree and branch, integrated by cherry-pick. Wave 1 has no lane depending on another: three
backend lanes with disjoint files and two frontend lanes written against the spec's HTTP contract. Waves 2 and
3 branch from the integration branch after the wave before is in.

**Tech stack:** FastAPI, async SQLAlchemy 2, Postgres, Alembic, APScheduler, httpx; React 19, TypeScript, Vite,
vitest + Testing Library. Nothing new is installed.

Spec: `docs/superpowers/specs/2026-12-17-spending-from-transactions-design.md`. Read it whole first; § numbers
below are its sections. "Phase 1 spec" is `docs/superpowers/specs/2026-12-17-account-connections-design.md`:
read the sections your lane touches. Where this plan and the spec disagree, the spec wins; say so in your
report.

| Wave | Lane | Branch | Worktree | Test database | Spec |
|---|---|---|---|---|---|
| 1 | foundation | `feat/sf-foundation` | `.worktrees/sf-foundation` | `finance_test_sf1` | §4, §6.1, §8 (the reader's mark) |
| 1 | plaid-feed | `feat/sf-plaid` | `.worktrees/sf-plaid` | `finance_test_sf2` | §2, §5.1 |
| 1 | placing | `feat/sf-placing` | `.worktrees/sf-placing` | `finance_test_sf3` | §6, §7 |
| 1 | connections-ui | `feat/sf-connections-ui` | `.worktrees/sf-connections-ui` | — | §9.1–§9.3, §9.6, §9.7, §10 |
| 1 | transactions-ui | `feat/sf-transactions-ui` | `.worktrees/sf-transactions-ui` | — | §9.4, §11.4, §12 |
| 2 | pull | `feat/sf-pull` | `.worktrees/sf-pull` | `finance_test_sf4` | §5.2, §5.3, §9.7 (attention) |
| 2 | recorder | `feat/sf-recorder` | `.worktrees/sf-recorder` | `finance_test_sf5` | §7, §8 |
| 2 | wizard-ui | `feat/sf-wizard-ui` | `.worktrees/sf-wizard-ui` | — | §9.5, §11 |
| 3 | api-feed | `feat/sf-api-feed` | `.worktrees/sf-api-feed` | `finance_test_sf6` | §9.1–§9.3, §9.6, §9.7 |
| 3 | api-transactions | `feat/sf-api-transactions` | `.worktrees/sf-api-transactions` | `finance_test_sf7` | §9.4, §9.5 |
| 3 | guide | `feat/sf-guide` | `.worktrees/sf-guide` | — | §13.3 |

The controller then runs both full suites, the live checks (§14), a fresh-eyes review, the merge to `main`, and
the deploy (§13.2).

## All lanes

- **Your worktree is your world.** Edit and run only inside your worktree (absolute paths under it). Never
  `cd` into another worktree or the main checkout, and never edit a file outside your lane's list without
  saying so in your report.
- **Test first.** For each behaviour: write the failing test, run it and see it fail for the right reason,
  write the code, see it pass, commit. A test written after the code that never failed proves nothing.
- **Typical and edge cases.** Spec §14 lists what each part must prove; treat your part of that list as the
  floor, not the ceiling. Boundaries (the first and last day of a month, zero, a negative, an empty list, one
  item, a missing optional field, a thing that no longer exists) each get a test.
- **Invented figures and names only** (spec §3.6; the repository is public). No real institution, merchant,
  category name from a real household, balance, account number or person in code, tests, comments or commits.
  Use "Example Bank", "Example Market", "Example Corp Payroll", "Groceries", "Dining", "Alex", "Sam".
- **Secrets and privacy** (spec §3.5). No key, token or ciphertext, and nothing about a transaction (its
  description, merchant, amount), in a log line or an exception message. Tests use obviously fake keys. Never
  read or print `backend/.env`.
- **No network in tests.** Plaid is reached only through an injected `httpx.MockTransport`
  (`tests/connections_factories.py`, `FakeProviders`). A test that could reach a real host is a defect.
- **Money is `Decimal`**, parsed with `Decimal(str(value))`, never float arithmetic. Timestamps are
  timezone-aware UTC; the product day comes from `app.services.clock`.
- **"Transaction" alone means a portfolio trade here.** In code say *bank transaction* (`BankTransaction`,
  `bankTransactions.ts`); on screen say "transaction".
- **No change to an existing table, and no edit to the deployed migration `f12026121701`** (spec §3.4, §4.9).
- **No dead code, no speculative options.** Build what the spec names.
- **Comments** say why, in the repo's voice (read a neighbouring file first). Sentences, not tags.
- **Git:** small, meaningful commits on your lane branch; the subject is a plain sentence saying what now
  exists or holds. Never `--no-verify`, never `git stash`, no pushes, no merges, no rebases.
- **The machine is short on memory.** Run one heavy command at a time. If a command is killed, wait a minute
  and run it once more.
- **Report** when done: what you built, the commands you ran with their last lines, anything the spec did not
  settle and how you settled it, and anything you saw that is wrong outside your lane.

### Backend lanes

Run from `<worktree>/backend` with the main checkout's interpreter (worktrees have no venv of their own):

```bash
PY=/c/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe
FINANCE_TEST_DB=<your test database> $PY -m pytest tests/<your files> -q -p no:cacheprovider
$PY -m ruff check app tests && $PY -m ruff format --check app tests
```

- Each lane has its own test database (the table above), so lanes can test at the same time. Serial pytest
  only (no `-n`). Run your own test files and the existing files that cover what you touched; the controller
  runs the whole suite.
- The test schema is `Base.metadata.create_all`, not Alembic: anything a table needs must be in the model.
- `tests/conftest.py`'s `db`, `client` and `auth_client` fixtures are the house pattern, and
  `tests/connections_factories.py` holds the phase 1 helpers (`login`, `external`, `account`,
  `configure_plaid`, `FakeProviders`). Read two neighbouring `test_connections_*.py` files before writing
  yours.
- The phase 1 package is `backend/app/services/connections/`. Its `proposal.py` (pure), `store.py` (loads and
  calls the pure part), `recorder.py` (the job's write) and `books.py` (soft references) are the patterns this
  phase repeats; read the one your lane mirrors.

### Frontend lanes

The worktree needs `node_modules` as a junction to the main checkout's, made from PowerShell (never Git Bash
`ln -s`). The controller creates it with the worktree; never delete it.

Run from the worktree root:

- vitest: `npx vitest run <paths> --minWorkers=1 --maxWorkers=1`. Your new and touched test files and the
  directories of the files you edited. Not the whole suite; the controller runs it.
- tsc: `npx tsc -p tsconfig.app.json --noEmit` then `npx tsc -p tsconfig.node.json --noEmit`. Never `tsc -b`.
- eslint on the files you changed: `npx eslint <files>`. 0 errors; add no warnings.
- Do not start a dev server or a browser.
- The backend routes do not exist yet. The browser clients are already written
  (`src/api/spendingFeed.ts`, `src/api/bankTransactions.ts`, `src/api/spendingProposal.ts`): build against
  them and spec §9 exactly; mock the client module in component tests and stub `fetch` in client tests, as
  `src/api/connections.test.ts` and `src/pages/ConnectionsPage.test.tsx` do. If a client is wrong against
  the spec, fix the client and say so in your report.
- Use the shared parts, never a new one of the same kind: `Dialog` and `useFormDialog`, `useConfirm`,
  `RowActions` (the kebab), `TableScroll`, `Segmented`, `Disclosure`, `InfoHint`, `BusyButton`, `AmountInput`,
  `useToast`, `FeedBanner`, `PageFrame`, `LocalSections`. A category picker is an inline
  `<select className="field-input">`, as elsewhere.
- Tokens only for colour and motion; both themes and both densities hold; every action is reachable by
  keyboard; colour never carries a meaning alone; nothing overflows sideways at 390 px. Read
  `docs/superpowers/specs/2026-12-08-input-pages-redesign-design.md` §3 (the form grammar) before touching a
  form.
- jsdom has no layout: CSS that cannot be exercised is pinned as text in the directory's `*Css.test.ts`, as
  its neighbours are.
- Money on screen goes through the house formatters (`src/utils/format.ts` and its neighbours); dates through
  the house date helpers. Read how `CoverageTable.tsx` and `words.ts` say dates and counts.
- The guide (`src/guide/**`) belongs to the guide lane, with one exception named under transactions-ui.

## Wave 1

### Lane foundation (§4, §6.1, §8's reader mark)

**Creates**

- `backend/app/models/bank_transactions.py`: the six models of §4.1–§4.6, named `BankTransaction`
  (`bank_transactions`), `BankTransactionFeed` (`bank_transaction_feeds`), `SpendingFeedAccount`
  (`spending_feed_accounts`), `SpendingRule` (`spending_rules`), `SpendingCategoryMap`
  (`spending_category_map`), `SpendingSyncMonth` (`spending_sync_months`), and the vocabularies
  `TARGETS = ("category", "take_home", "not_counted")`, `FEED_STATUSES = ("waiting", "recent", "complete",
  "none")`, `RULE_MATCHES = ("merchant", "text")`, `CHOSEN_BY = ("suggested", "you")`. Column names are the
  spec's exactly (`SpendingRule.label` included). Soft references are plain `int` columns with a comment
  saying why there is no foreign key; real foreign keys cascade as the spec says. Follow
  `backend/app/models/connections.py` for style, defaults and the first-of-month CHECK.
- `backend/alembic/versions/20261217_0200_f12026121702_spending_from_transactions.py`:
  `revision = "f12026121702"`, `down_revision = "f12026121701"`; the six tables, their indexes and unique
  constraints; the downgrade drops them in reverse order.
- `backend/app/services/connections/feed_accounts.py` (§6.1):
  - `COUNTING_SUBTYPES = frozenset({"checking", "cash management", "prepaid", "paypal"})`;
  - `def default_counts(kind: str | None, subtype: str | None) -> bool` (pure; case-insensitive; `credit`
    always, `depository` only with a counting subtype, everything else and `None` false);
  - `async def counting_by_account(db) -> dict[int, bool]`: for **every** `connection_accounts` row (gone
    ones and removed logins included: their stored transactions still need an answer), the reader's
    override when a `spending_feed_accounts` row exists, else the default for its type;
  - `async def set_counts(db, connection_account_id: int, counts: bool | None) -> None`: upsert, or delete
    the row for `None`. Does not commit.
- `backend/tests/spending_feed_factories.py`: the helpers later lanes build on. Reuse an existing helper
  where one exists rather than writing a second (search `tests/` for how categories and people are made).
  - `async def category(db, name, *, kind="living", active=True) -> SpendingCategory` (appended in order);
  - `async def person(db, name) -> Person`;
  - `async def feed(db, connection, *, status="complete", read_at=None, cursor="cursor-1", detail=None)`;
  - `async def bank_txn(db, account_row=None, *, spent_on, amount, external_id=None,
    description="EXAMPLE MARKET 0042", merchant="Example Market", pfc_primary="FOOD_AND_DRINK",
    pfc_detailed="FOOD_AND_DRINK_GROCERIES", posted_on=None, authorized_on=None, currency=None,
    decision=None, decision_category_id=None, decision_person_id=None) -> BankTransaction`
    (`account_row=None` is one added by hand; `external_id` defaults to a fresh invented id for a feed row;
    `posted_on` defaults to `spent_on`; `amount` accepts a string);
  - `async def rule(db, *, match, pattern, target, category_id=None, person_id=None, label=None)`;
  - `async def map_row(db, pfc, *, target, category_id=None, chosen_by="suggested", primary=None)`
    (`primary` defaults to the part of `pfc` it can be read from);
  - `async def counts(db, account_row, value: bool)`.
- Tests: `tests/test_models_bank_transactions.py`, `tests/test_spending_feed_accounts.py`,
  `tests/test_spending_feed_books.py`, `tests/test_spending_feed_migration.py` (the
  `tests/test_connections_migration.py` pattern: upgrade, downgrade, upgrade again, the six tables).

**Modifies**

- `backend/app/models/__init__.py`: export the models and vocabularies.
- `backend/app/services/snapshot.py`: the six table names join `EXCLUDED_TABLES`; extend the comment above it
  (transactions and what the reader decided about them stay on this server, as the logins do).
  `tests/test_export_api.py::test_export_list_pins_every_metadata_table` must pass.
- `backend/app/services/connections/keys.py`: `AUTO_RECORD_SPENDING_KEY = "connections_auto_record_spending"`.
  Wherever `AUTO_RECORD_KEY` is named in the app (grep for it), give the new key the same treatment.
- `backend/app/services/connections/runs.py`: `read_auto_record_spending(db) -> bool` (on unless set off) and
  `write_auto_record_spending(db, value: bool) -> None`, beside the phase 1 pair.
- `backend/app/services/connections/books.py` (§4.7):
  - `prune_dangling` also prunes the four reference kinds: a decision whose category is gone loses the whole
    decision; a decision whose person is gone keeps its target and loses the person; a rule whose category is
    gone is deleted and one whose person is gone loses the person; a category-list row whose category is gone
    becomes `target` null, `category_id` null, `chosen_by` `suggested`. It still returns the rows changed.
  - `async def spending_reference_names(db) -> SpendingNames` (a small frozen dataclass holding
    `categories: dict[int, str]` and `people: dict[int, str]`: the names behind every id the six tables
    reference) and `async def relink_spending_after_restore(db, before: SpendingNames) -> None` (each
    reference moves to the row now carrying that name; what has no namesake is pruned as above). Neither
    commits. Mirror `mapped_account_names` / `relink_after_restore` and the people pair beside them.
  - `async def note_reader_spending_save(db, month: date) -> None`: one UPDATE setting
    `spending_sync_months.reader_saved_at` where it is null, as `note_reader_save` does for balances.
  - Update the module docstring.
- `backend/app/lifecycle/restore.py`: call `spending_reference_names` beside `mapped_account_names` (before
  the truncate) and `relink_spending_after_restore` beside `relink_after_restore` (after the inserts and
  sequence resets), inside the same transaction.
- `backend/app/services/month_writes.py`, `write_spending`: on success, when `batch.source != JOB_SOURCE`,
  `await note_reader_spending_save(db, month)`, whether or not a figure changed (the phase 1 block in
  `write_balances` is the pattern, with its comment).

**Tests must prove**

- Models: each table's columns, nullability, defaults, the unique constraints (a duplicate
  `(connection_account_id, external_id)` refused; two hand-added rows with both null allowed; a duplicate
  `(match, pattern)` refused), the cascades (deleting a `connection_accounts` row deletes its transactions and
  its counts row; deleting a `connections` row deletes its feed row), the month CHECK.
- `default_counts` for every kind and subtype the spec names, mixed case, `None`; `counting_by_account` with
  no row, an override each way, a gone account; `set_counts` each way and back to the default.
- Books: each prune kind, alone and together, and that a healthy row is left alone; restore re-pointing a
  category and a person that came back under new ids, pruning one with no namesake, keeping the six tables'
  rows (run the real restore path the phase 1 books test uses); `note_reader_spending_save` marking once and
  only an unmarked row; `write_spending` marking on a reader's save that changes nothing and not on a
  `scheduler` batch.
- The export lists none of the six tables; the migration round trip.

Existing files to run as well: `tests/test_connections_books.py`, `tests/test_export_api.py`,
`tests/test_connections_runs.py`, the spending-write tests (grep `write_spending` under `tests/`), and the
restore tests (grep `apply_restore`).

### Lane plaid-feed (§2, §5.1)

**Modifies**

- `backend/app/services/connections/providers/base.py`: the `ProviderTransaction` and `TransactionsUpdate`
  dataclasses exactly as §5.1 writes them, and `class NoTransactions(ProviderError)`.
- `backend/app/services/connections/providers/plaid.py`:
  - `NO_FEED_CODES`, `SYNC_PAGE = 500`, `SYNC_MAX_PAGES = 400`, `SYNC_RESTARTS = 3`;
  - `async def transactions(self, access_token: str, cursor: str | None) -> TransactionsUpdate` with every
    behaviour of §5.1 (all pages before returning; the restart from the cursor it was given; the page guard;
    the empty `next_cursor`; the status mapping; skipped entries counted; text trimmed and cut to the column
    lengths of §4.1: description 255, merchant 160, pfc primary 64, pfc detailed 96, currency 8; the
    description's fallbacks). `amount` goes through `parse_money`; a date that does not parse makes the
    entry skipped. `currency` is `iso_currency_code`, else `unofficial_currency_code`, else None.
    `removed` entries are `{"transaction_id": …}` objects: collect the ids.
  - `async def sandbox_create_transactions(self, access_token: str, transactions: list[dict]) -> None`,
    behind `_require_sandbox`, refusing more than ten in one call with a `ValueError`.
  - Errors go through the existing `_post` mapping; a `NO_FEED_CODES` code becomes `NoTransactions` with
    the sentence "This login does not share transactions." Read how `_post` builds `ProviderError`,
    `ReconnectRequired` and `ProviderUnavailable` and keep its rule that no secret reaches a message or URL.
- `backend/tests/connections_factories.py`:
  - `def plaid_transaction(transaction_id, account_id, amount, *, date="2026-11-12", authorized_date=None,
    name="EXAMPLE MARKET 0042", merchant_name="Example Market", pending=False,
    primary="FOOD_AND_DRINK", detailed="FOOD_AND_DRINK_GROCERIES", currency="USD", **extra) -> dict`;
  - `def plaid_sync_page(*, added=(), modified=(), removed=(), next_cursor="cursor-1", has_more=False,
    status="HISTORICAL_UPDATE_COMPLETE") -> dict`;
  - `FakeProviders` answers `/transactions/sync`: it holds, per access token, a queue of answers (a page
    dict or an `httpx.Response` for an error) served in order, records each request's cursor so a test can
    assert what was sent, and, **when nothing is queued for a token, answers one empty complete page**
    (`added` `[]`, `next_cursor` `"cursor-empty"`, `has_more` false, `HISTORICAL_UPDATE_COMPLETE`). That
    default matters: once the pull lane wires transactions into the daily read, every existing phase 1 sync
    test reaches this path and must keep passing untouched. It also answers `/sandbox/transactions/create`.
- Tests: `backend/tests/test_connections_plaid_transactions.py`.

**Tests must prove** the Plaid-client list of §14 line by line, plus: `count` is 500 and no `options` is sent;
the cursor is omitted on the first call and sent afterwards; a mutation error on page three restarts from the
cursor the call was given, not from page two's; three restarts then `ProviderUnavailable` with code
`transactions_moving`; page 401 raises `transactions_too_many`; an unknown status reads as `recent`;
`removed` ids collected across pages; both the v1 and v2 pay codes pass through untouched; an amount given as
a float with a long tail comes out as two-decimal cents; a `null` `personal_finance_category`; an
`authorized_date` of `null`; the access token appears in the JSON body only.

Existing files to run as well: `tests/test_connections_plaid.py`, `tests/test_connections_provider_base.py`,
`tests/test_connections_sync.py`.

### Lane placing (§6, §7)

Pure modules: no database, no clock, no HTTP, no import from `app.models`. `proposal.py` in the same package is
the pattern.

**Creates**

- `backend/app/services/connections/placing.py`:

  ```python
  @dataclass(frozen=True)
  class Txn:
      id: int
      connection_account_id: int | None   # None = added by hand
      spent_on: date
      amount: Decimal                     # positive = money out
      currency: str | None
      description: str
      merchant: str | None
      pfc_primary: str | None
      pfc_detailed: str | None
      decision: str | None
      decision_category_id: int | None
      decision_person_id: int | None

  @dataclass(frozen=True)
  class Rule:
      id: int
      match: str                          # "merchant" | "text"
      pattern: str                        # normalised
      target: str
      category_id: int | None
      person_id: int | None

  @dataclass(frozen=True)
  class MapRow:
      target: str | None
      category_id: int | None
      chosen_by: str                      # "suggested" | "you"

  @dataclass(frozen=True)
  class Placement: ...                    # spec §6, exactly

  def normalise(text: str | None) -> str
  def rule_pattern(description: str | None) -> str
  def matching_rule(txn: Txn, rules: Sequence[Rule], categories: Set[int]) -> Rule | None
  def place(txn: Txn, *, counts: bool, owner_person_id: int | None, rules: Sequence[Rule],
            category_map: Mapping[str, MapRow], categories: Set[int], people: Set[int]) -> Placement
  def placeable(txn: Txn, *, counts: bool) -> bool    # false when step 1 or 2 of §6 decides it
  def rule_offer(txn: Txn) -> tuple[str, str, str] | None   # (match, pattern, label), spec §9.4
  MIN_PATTERN = 3
  ```

  `categories` passed to `place` is the set of category ids that exist (active or not: a decision for an
  inactive category still stands). `rule_offer`: by merchant when `normalise(merchant)` is at least
  `MIN_PATTERN` characters (label = the merchant as written), else by `rule_pattern(description)` when that is
  at least `MIN_PATTERN` characters (label = the description as written), else None.
- `backend/app/services/connections/suggest.py` (§6.4): `suggest(pfc_primary, pfc_detailed, categories) ->
  tuple[str | None, int | None]` with `categories` a sequence of `(id, name)` for the reader's **active**
  categories in order, and `category_words(pfc_primary, pfc_detailed) -> tuple[str, str]` answering
  (`primary_label`, `label`) as §9.1 words them ("Food and drink", "Food and drink · Groceries"; a detailed
  code that does not start with its primary keeps its whole self in words; a missing primary is "Other").
  The keyword table is data at the top of the module, in the spec's order.
- `backend/app/services/connections/spending_proposal.py` (§7):

  ```python
  SETTLE_DAY = 5
  FEED_STALE_DAYS = 3
  RECENT_REACH_DAYS = 30

  @dataclass(frozen=True)
  class FeedFact:
      connection_id: int
      institution_name: str
      login_status: str                   # connections.status
      feed_status: str | None             # None = no feed row yet
      read_at: datetime | None
      counting_accounts: int

  # CategoryLine, TakeHome, SpendingProposal: spec §7, exactly

  def is_active(feeds: Sequence[FeedFact]) -> bool                       # §7.1
  def waiting_sentences(month: date, *, today: date, now: datetime,
                        feeds: Sequence[FeedFact]) -> list[str]          # §7.2
  def build_proposal(month: date, *, today: date, now: datetime,
                     placed: Sequence[tuple[Txn, Placement]],
                     category_order: Sequence[int],
                     feeds: Sequence[FeedFact]) -> SpendingProposal
  ```

  `placed` is every stored transaction with `spent_on` in the month, hand-added ones included, each with its
  placement. `category_order` is every category id in the reader's order; a line for an id not in it goes
  last. `accounts` counts distinct `connection_account_id`s among transactions whose placement is not `how ==
  "account"` and that have an account. Inactive, the proposal is empty whatever `placed` holds (§3.12).
  Month words follow the house form ("November", "Nov 2026": see how `recorder.py` and `proposal.py` say a
  month and use the same helpers).
- Tests: `tests/test_spending_placing.py`, `tests/test_spending_suggest.py`,
  `tests/test_spending_proposal.py`.

**Tests must prove** the placing, suggest and proposal lists of §14 line by line, plus: `normalise` on `None`,
on only punctuation, on accented letters and on full-width digits; `rule_pattern` leaving nothing when every
word has a digit; a text rule not matching inside a longer word ("art" does not match "party"); a merchant
rule that needs the whole merchant; a rule for `take_home` with no person falling back to the login's owner;
a decision of `category` whose id is gone falling through to a rule; a `not_counted` decision standing even
with no categories at all; `placeable` for each of the two early steps; `rule_offer` for a merchant, a
description, a too-short pattern, an all-digits description; `suggest` never offering an inactive category
(the caller passes active ones only: prove that a name absent from the input is never returned) and matching
"groceries" by its beginning but not "ungrocery"; a keyword that is a whole word of a two-word name;
`category_words` for a normal code, an unknown code, a missing detailed code; a category coming out negative;
a month's last-day transaction counted and the next month's first-day one not; each `waiting` sentence alone,
all together in the spec's order, one sentence per login, a login with no counting account never named, a
`none` feed never named, a `recent` feed and a month 29, 30 and 31 days before its read; the settle window on
the 1st, the 4th and the 5th.

### Lane connections-ui (§9.1–§9.3, §9.6, §9.7, §10)

**Creates**, under `src/components/settings/connections/spending/`:

- `SpendingCard.tsx`: the card (`<section className="card span-12" id="spending">`, eyebrow "Spending"). It
  reads `fetchSpendingFeed()` on mount, after each of its own writes, and whenever its `refreshKey` prop
  changes (the page bumps it when its overview is re-read). It loads the reader's categories and people
  through the existing clients (see how `MonthlyUpdatePage.tsx` and `ConnectionsPage.tsx` get them) or takes
  them as props from the page when the page already has them. A failed read shows the house error sentence
  with a retry, and never takes the rest of the page down.
- `CountsTable.tsx` (§10.2), `CategoryMapList.tsx` (§10.3), `RulesList.tsx` (§10.4), `CompareTable.tsx`
  (§10.5), `spendingWords.ts` (every sentence of §10.1–§10.5 as a function, so tests pin the words), and
  `spendingFixtures.testing.ts` (invented data for the tests).
- `src/api/spendingFeed.test.ts`: each client function's URL, method and body, as
  `src/api/connections.test.ts` does it.
- Tests beside each part, and `spendingCss.test.ts` if you add CSS that jsdom cannot exercise.

**Modifies**

- `src/api/connections.ts`: `ConnectionsOverviewOut.auto_record_spending: boolean`; each run
  (`SyncRunOut`) gains `spending: {month: string; action: 'recorded' | 'refreshed' | 'none'; detail: string;
  batch_id: string | null} | null` (shaped as the run's `month` key is; reuse its type if it fits) and each
  run's login entry gains `transactions: {added: number; changed: number; removed: number; error: string |
  null} | null`; `putConnectionSettings(body: {auto_record?: boolean; auto_record_spending?: boolean}):
  Promise<{auto_record: boolean; auto_record_spending: boolean}>`. Update `src/api/connections.test.ts` and
  the mocks that return the old shape.
- `src/pages/ConnectionsPage.tsx`: the Spending card between the coverage card and Recording, drawn only when
  a provider is set up; the second switch (§10.6) under the first in the Recording card, with the same
  "saved answer wins over an overview read that started before it" rule the first switch has (read how
  `auto_record` is kept there and do the same for `auto_record_spending`, without duplicating the machinery
  if one helper can serve both).
- `src/components/settings/connections/RecordingSwitch.tsx`: serve both switches (a prop for which setting,
  its label and its sentence) rather than a copy.
- `src/components/settings/connections/RecentReads.tsx`: the recorder's `spending.detail` on its own line
  under the month's, when there is one.
- `src/components/settings/connections/fixtures.testing.ts`, `src/pages/ConnectionsPage.test.tsx`,
  `src/pages/ConnectionsPage.css` or `src/components/settings/settings.css` as needed, and the page's
  skeleton metrics if the page's shape while loading changes.

**Behaviour to get right**

- §10.1's sentences, with the counts in the house number format and the date in the house form. The
  **Place them →** link goes to `/spending?section=transactions&month=<newest unplaced month>&state=unplaced`.
- The **Counts as spending** checkbox saves on change through `putSpendingAccount`; one save in flight at a
  time with the latest choice winning (`FillsControl.tsx` is the pattern); a refusal puts the box back and
  says why in the house error sentence. The "what has been read" cell uses the account's own numbers and its
  login's feed: `none` → "This login does not share transactions"; `waiting` → "History still arriving"; no
  transactions → "None yet"; otherwise "412 since Jan 3, 2025". A feed's `detail` is shown once under that
  login's rows.
- The category list: grouped by `primary_label`; the select holds the reader's **active** categories in
  order, then **Take-home pay**, **Not counted**, **Ask me each time**; a row whose category is no longer
  active still shows it as its current value; "Suggested" shows while `chosen_by` is `suggested`; saving
  sends `putCategoryMap` and replaces the row with the answer.
- Rules: in words, with category and person names resolved from the lists the card holds (an id that no
  longer resolves reads "a removed category" / no person); **Remove** in the row's kebab with the house
  inline confirm; after removal the card is re-read.
- Compare: read on first opening only; the sentence above it; one column per month, a row per category that
  appears in any month, each cell "entered / from transactions" with an em dash for a missing side, a
  difference of more than a dollar marked by weight and by words for a screen reader; the totals row.
- Inactive (`active` false with no accounts at all): the card says what it would do and that it starts
  once a bank or card login is linked; no tables.

**Tests must prove** the Spending-card and recording-switch lists of §14, plus: the card re-reads on
`refreshKey`; a failed card read leaves the logins, coverage and recording cards working; the checkbox's
accessible name names the account; the disclosure titles carry their counts; the page with no provider set up
shows no Spending card; `RecentReads` with and without a spending line; nothing overflows the card at narrow
width (pin the CSS that guarantees it).

### Lane transactions-ui (§9.4, §11.4, §12)

**Creates**, under `src/components/banktransactions/`:

- `TransactionsTable.tsx`: the one list. Props:

  ```ts
  interface TransactionsTableProps {
    month: string                          // a first of month, 'YYYY-MM-01'
    categories: SpendingCategoryOut[]      // every category; active ones are offered (use the house type)
    people: PersonOut[]
    state: TransactionState
    onState: (state: TransactionState) => void
    categoryId: number | null              // the removable category filter
    onCategoryId: (id: number | null) => void
    takeHome: boolean                      // the removable take-home filter
    onTakeHome: (on: boolean) => void
    onChanged?: () => void                 // after every successful write
    onLoaded?: (page: BankTransactionsPage) => void   // so a parent can learn first_month/last_month
  }
  ```

  It owns its reads (`fetchBankTransactions`, 200 a page, **Show more** appending the next page), its search
  box (debounced; the request carries `q`), its writes and its row-level messages. Each successful write
  re-reads the first pages so counts and placements are the server's.
- `TransactionsDialog.tsx`: `Dialog` size `l`, title "{Month} transactions" ("November transactions"),
  holding the table with its own filter state seeded from `initial`. Props: `open`, `month`, `categories`,
  `people`, `initial?: {state?: TransactionState; categoryId?: number; takeHome?: boolean}`,
  `onClose: (changed: boolean) => void`, and the `Dialog`'s `returnTo` so focus goes back to what opened it.
  It has no unsaved state and never asks to discard.
- `HandTransactionDialog.tsx`: the small form (date within the month, description, amount, where it goes)
  for **Add a transaction** and **Edit**, in the form grammar, through `useFormDialog`.
- `placementWords.ts`: every sentence of §11.4 as functions (how it was placed, the rule offer, "Moved 6
  other Example Market transactions.", the amount's words for money in), `whereOptions(categories, people)`
  building the select's entries, and the encoding of a select value to and from `{target, category_id,
  person_id}`.
- `transactions.css`, `fixtures.testing.ts`, tests beside each part, `transactionsCss.test.ts`.
- `src/api/bankTransactions.test.ts`: each client function's URL (every query parameter, and that defaults
  are left out), method and body.

**Modifies**

- `src/pages/SpendingPage.tsx`: the fifth view, **Transactions** (`?section=transactions`), after History
  (§12): the month stepper (bounded by `first_month` and `last_month`; `?month=`), the table with `?state=`
  and `?category=` kept in the URL, **Add a transaction**, the line under the table linking to that month's
  Monthly update (see how other pages link to a month of the wizard), and the empty state with its link to
  `/connections`. With no `?month=` the view asks the server for the newest month (the client's `month`
  left out) and takes the month from the answer.
- `src/pages/SpendingPage.test.tsx`, `src/pages/SpendingPage.css` if needed.
- `src/guide/content/pages-tracking.tsx`: **only** `page-spending`'s `views`, which the guide's fence
  requires to match the page's views exactly: add `'Transactions'`. The guide lane writes the task.

**Behaviour to get right**

- The segmented filter shows the server's `counts` ("All 143", "To place 4", "Counted 118", "Not counted
  21"); `state` maps To place → `unplaced`.
- **Where it goes** saves on change through `placeBankTransaction` with `remember: false`; one save per row
  in flight; a refusal puts the select back and says why under the row. **Back to automatic** (shown only
  when `decided`) sends `target: null`. A row that is not placeable (`placement.how` is `account` or
  `currency`) has words and no select. A take-home entry per person appears only when the household has two
  or more people; with fewer, one **Take-home pay** entry with no person.
- After a successful placement of a row that has a `rule_offer` and a non-null target, the offer line shows
  under that row until the dialog closes or the row changes again: "Always put Example Market in
  Groceries?" (for take-home: "Always count Example Corp Payroll as take-home pay for Alex?"; for not
  counted: "Never count Example Market?") and **Always**, which sends the same placement with `remember:
  true` and then says how many others moved (none: "Saved the rule.").
- Amount column: money out plain, money in with a leading "+" and "in" for screen readers; the house money
  format; tabular figures.
- Hand-added rows say "Added by hand" where the account would be and have **Edit** and **Remove** in the
  kebab (`RowActions`, with the house confirm for Remove); feed rows have no kebab.
- The table sits in `TableScroll`; at narrow width the description column wraps and nothing overflows.
- Loading, empty ("No transactions in November." / for a filter: "Nothing here.") and failed states use the
  house parts.

**Tests must prove** the dialog-and-table and Spending-page lists of §14, plus: the search is debounced and
resets paging; **Show more** appends and hides when everything is shown; a write while more pages are shown
keeps the reader's place; a placement that fails restores the previous value; the offer line for each of the
three targets and its disappearance; the select's value for an inactive category currently placed; opening
the dialog with `initial.categoryId` shows the removable filter and removing it clears the request's
`category_id`; `onClose(true)` only when something was written; the stepper disabled at each bound and
absent when no transaction is stored; the URL round trip for `month`, `state` and `category`; the page's
other four views untouched (run the whole `SpendingPage.test.tsx`).

Run as well: `npx vitest run src/guide --minWorkers=1 --maxWorkers=1` (the fences).

## Wave 2

Branch from `feat/spending-feed` after wave 1 is integrated. Read what wave 1 built before writing: the names
below are what wave 1 was told to build, and the code is the truth.

### Lane pull (§5.2, §5.3, §9.7's attention)

**Creates**

- `backend/app/services/connections/transactions.py`:
  - `async def pull_transactions(db, plaid: PlaidClient, connection: Connection, *, now: datetime) -> dict`
    answering `{"connection_id", "ok", "added", "changed", "removed", "error"}`; never raises; its own
    transaction (it commits what it stores and rolls back what failed, then writes the feed row's
    `attempt_at` and `detail` in a transaction of its own);
  - `async def apply_update(db, connection: Connection, update: TransactionsUpdate, *, now) -> tuple[int,
    int, int]` (added, changed, removed) doing steps 1 to 5 of §5.2; new category-list rows get their
    suggestion from `suggest.suggest` over the reader's active categories in order;
  - `async def rearm_feed(db, connection_id: int) -> None`: a `none` feed goes back to `waiting` with no
    `detail` (the api-feed lane calls it from the refresh route). Does not commit.
  - The access token is decrypted the way the balances read does it (`sync.py`'s reader and
    `crypto.decrypt`); `SecretUnreadable` is one of the failures in §5.2's table.
- Tests: `backend/tests/test_connections_transactions_pull.py`.

**Modifies**

- `backend/app/services/connections/sync.py`:
  - `_sync_plaid`: after a login's balances read succeeded and was committed, and only when the login's
    status is `active`, call `pull_transactions` and put its result (without `connection_id` and `ok`) under
    the login's run entry as `transactions`; other entries carry `transactions: None`. A login of the other
    Plaid environment is never pulled (it is already skipped for balances: keep one rule).
  - `sync_one`: the same pull after a successful read of a Plaid login.
  - `_run`: after `record_month`, `spending = await record_spending(db, today=today, actor=actor)` inside the
    existing `try`; `_record` gains the `spending` key beside `month`. Import `record_spending` from
    `spending_recorder` (today the skeleton's stand-in that answers None; the recorder lane fills it in).
  - A pull's failure never changes the run's `ok`, the login's status or its balances entry (§3.8).
- `backend/app/services/connections/attention.py` (§9.7): for each live Plaid login of this environment with
  at least one counting account (`feed_accounts.counting_by_account`) whose feed row has a `detail` and whose
  `read_at` is older than three days or null: "{Institution}'s transactions were last read {N} days ago", or
  "{Institution}'s transactions have not been read since it was linked" when never read. A `none` feed says
  nothing. Keep the list's existing order and add these after the login sentences.
- `backend/tests/test_connections_sync.py` and the attention tests (find them with a grep for
  `attention_sentences`): extend.

**Tests must prove** the pull list of §14 line by line, plus: the result's counts; `changed` counting only rows
whose provider fields differ; an update that is all pending storing nothing but still moving the cursor; a
`modified` for a row never stored is inserted; `removed` for an id never stored is harmless; `removed` only
within this login's accounts (another login's row with the same external id survives); two logins pulled in
one run, one failing, the other stored; a failure after some rows were added leaves none of them (rolled
back) and the old cursor; the feed row created on first pull; `waiting` keeping a null cursor; the
category-list row's suggestion using only active categories, and an existing row never being overwritten
(even one the reader set to "ask me"); `rearm_feed` on a `none` feed, on another status (unchanged), with no
feed row (harmless); a run whose pull failed still `ok` when balances were; the run record carrying
`spending` and each entry `transactions`; `record_spending` raising making the run `RUN_FAILED` without
escaping; every existing phase 1 sync test still green with no edit to its expectations other than the new
keys; each new attention sentence, its three-day edge, its absence for a login with no counting account, for
a `none` feed, for a feed with no `detail`; nothing about a transaction in `caplog` after a pull that stored
rows and one that failed.

Existing files to run as well: every `tests/test_connections_*.py` and the health-check tests that read
attention (grep `check_connections`).

### Lane recorder (§7's store, §8)

**Creates**

- `backend/app/services/connections/spending_store.py`: everything that reads the database for placing.

  ```python
  @dataclass(frozen=True)
  class PlacingContext:
      rules: tuple[Rule, ...]
      category_map: Mapping[str, MapRow]
      categories: frozenset[int]              # every category id that exists
      category_order: tuple[int, ...]         # all categories, in the reader's order
      people: frozenset[int]
      counts: Mapping[int, bool]              # connection_account_id -> counts
      owners: Mapping[int, int | None]        # connection_account_id -> the login's person

  async def load_context(db) -> PlacingContext
  def as_txn(row: BankTransaction) -> Txn
  def place_row(ctx: PlacingContext, row: BankTransaction) -> Placement
  async def placed_month(db, ctx, month: date) -> list[tuple[BankTransaction, Placement]]
  async def placed_all(db, ctx) -> list[tuple[BankTransaction, Placement]]
  async def feed_facts(db) -> list[FeedFact]      # live Plaid logins of this environment, in login order

  @dataclass(frozen=True)
  class StoredSpending:                       # what the month's books hold
      amounts: Mapping[int, Decimal]          # category_id -> stored amount
      take_home: Decimal | None               # None with no cashflow row
      take_home_by_person: Mapping[int, Decimal]

  @dataclass(frozen=True)
  class MonthSpending:
      proposal: SpendingProposal
      stored: StoredSpending
      recorded_automatically: bool
      recorded_on: date | None                # the product day of the marker's recorded_at
      differs: int

  async def load_spending_proposal(db, month: date, *, today: date | None = None,
                                   now: datetime | None = None) -> MonthSpending
  ```

  A hand-added transaction (no account) always counts and has no owner. "This environment" and "live" mean
  what phase 1's `store.py` and `overview.py` mean by them (`_login_is_read`): use that rule, do not write a
  second one. `differs` is §7's. The product day of a timestamp follows `clock`'s rule for a product day.
- `backend/app/services/connections/spending_recorder.py`: replace the stand-in with §8 entire. Constants
  `SETTLE_DAY` (from `spending_proposal`) and `RECORD_UNTIL_DAY = 15`. Mirror `recorder.py`: the lock
  (`lock_review_inputs`), the `ChangeBatch(source=JOB_SOURCE)` with `batch.month`, the result shape
  (`_result`), the "written since" test (its `_written_since` is the pattern for "nobody but the job has
  written to T's spending since"; write the spending one beside it or generalise it without changing phase
  1's behaviour), and how a refusal is reported.
- Tests: `backend/tests/test_spending_store.py`, `backend/tests/test_spending_recorder.py`.

**Behaviour to get right**

- The write goes through `month_writes.write_spending` (read it first: it never deletes an absent category,
  skips a $0 insert unless `confirm_zero`, refuses an all-zero month, and writes take-home through the same
  body). Record: non-zero lines only. Refresh: changed lines updated, new ones inserted, a category the job
  wrote that has no transactions any more set to `0.00` (find how a stored amount is set to zero through that
  function, and what it needs to allow it).
- Take-home (§8): written only when there is at least one take-home transaction and the total is not
  negative; per person only when the household has two or more people **and** no pay deposit is without a
  person, and then every person's figure; the household figure when the household has fewer than two people;
  otherwise not written at all. On refresh, take-home is touched only if the job wrote it.
- The labels, exactly: `Recorded Nov 2026 spending automatically — 11 categories from 143 transactions, 4 left
  to place` (singular forms where the count is one; the last clause only when some are left) and `Updated Nov
  2026 spending from your transactions — 3 categories changed`.
- The marker row is written in the write's own transaction; `refreshed_at` on a refresh.
- `record_spending` returns None when `read_auto_record_spending` is false, and when there is nothing to say
  (outside the window with no marker, inactive, and so on, as phase 1's recorder decides between `None` and
  an action of `none` with a sentence: follow its rule and say in your report where each case lands).
- An `HTTPException` from the write is an action of `none` carrying its sentence; anything else propagates
  to `_run`'s handler.

**Tests must prove** the recorder list of §14 line by line and the store's part of the proposal list, plus:
the store placing a hand-added transaction, one on an account that does not count, one on a removed login's
account, one whose login is in the other Plaid environment (stored rows are still placed; the login is not
among `feed_facts`); `load_context` after a category and a person were deleted (pruned references do not
crash it); `differs` for a typed month (extra typed categories not counted) and for a job-written month
(a category with no line any more counted); `recorded_automatically` false after a reader's save, after a
confirm (a review row), and when the rows are gone; `recorded_on` on the product day; the recorder on the
5th at the job's hour and with `PRODUCT_TODAY` semantics (use the clock's own test seam); January recording
December of the year before; a month with only refunds (a negative line recorded, the all-zero guard not
tripping); a proposal whose every line is zero not recorded; a month whose only content is take-home not
recorded (no non-zero line); the batch being undoable and labelled; the change log's source being
`scheduler`; a second run the same day doing nothing; a refresh that changes nothing writing nothing and not
setting `refreshed_at`; no refresh once a review row exists; the month reading as partly entered through
`month_status` after a recording.

Existing files to run as well: `tests/test_connections_recorder.py`, `tests/test_connections_store.py`, the
month-status tests and the spending-write tests.

### Lane wizard-ui (§9.5, §11)

**Creates**

- `src/components/monthly/spendingSources.ts` (+ test): the pure helpers, as `sources.ts` holds phase 1's:
  which of §11.1's three cases a month is in; the boxes' seed for a case; whether a box still equals its
  line (`sameCents`); the mark's words and accessible name; each line of §11.3 as a function.
- `src/pages/MonthlyUpdateSpendingFeed.test.tsx`: the wizard with the proposal mocked
  (`MonthlyUpdateSources.test.tsx` is the pattern for mounting the wizard with a proposal).
- `src/api/spendingProposal.test.ts`.

**Modifies**

- `src/pages/MonthlyUpdatePage.tsx`: read `getSpendingProposal(month)` after the page's own load, beside the
  phase 1 proposal (same failure rule: any failure or `active: false` changes nothing); the three cases of
  §11.1; the primary button's extra rule (the phase 1 Balances rule with `monthExisted === false` is the
  pattern, including the bounded wait while the first proposal is on its way); the marks (§11.2) as quiet
  buttons that open `TransactionsDialog` on the category or on take-home; the lines above the table (§11.3)
  with **Review transactions** and **Use the transactions**; the recorded banner replacing the partial one;
  the re-read after each spending save and after the dialog closes with `changed` true, with untouched
  boxes following the new proposal and typed boxes keeping the reader's figure. The table gets the class
  `entry-spending`.
- `src/pages/MonthlyUpdatePage.css` and `src/pages/monthlyUpdateCss.test.ts`: `.entry-spending
  .entry-source` reusing the phase 1 mark's look; pin it.
- `src/pages/MonthlyUpdatePage.test.tsx` only where an existing expectation is legitimately changed by the
  spec (the one banner): every other existing test must pass unedited, because an inactive or failed
  proposal leaves the wizard exactly as it is (§3.12, §11.5). Mock `../api/spendingProposal` in the existing
  test files to answer inactive if they would otherwise reach `fetch`.

**Behaviour to get right**

- A seed is the step's *starting value*: an untouched seed files no draft and is not "dirty" for the leave
  guard, but the primary button is on when the month has no stored spending and the seed filled at least
  one box (so one press saves it). A restored draft wins over the seed. The reader typing before the
  proposal lands wins over the seed for that box.
- Job-recorded months (`recorded_automatically`): the stored figures are the base and the boxes show the
  proposal's, so a placement made since the job wrote shows as a change with Save on; with no difference
  the Confirm button stands as today.
- Take-home seeds per person only when every pay deposit has one (`unassigned_count === 0`) and the
  household has two or more people; the household box when it has fewer than two; otherwise the boxes are
  left as they were and the "pay deposits have no person yet" line shows.
- **Use the transactions** fills only the boxes that differ, as a draft, and saves nothing. A closed month
  shows neither that line nor the button.
- The dialog opens with `initial` set from what was pressed (a category's mark → that category; the
  take-home mark → take-home; "need a category" → To place) and returns focus to it.

**Tests must prove** the wizard list of §14 line by line, plus: no request for the proposal's month is made
twice on mount; a proposal that arrives after the reader typed in one box seeds the others only; a proposal
for a month the reader has left (stepping months quickly) is dropped; a draft restored from session storage
beats the seed and still shows marks only where equal; the Save's body holds exactly the seeded non-zero
boxes; after a save the marks stand and the button goes quiet; the zero-confirmation box and paste still
work on a seeded step; the recorded banner's date in the house form; a household of one seeding the
household take-home; both themes' class names untouched.

Run as well: the whole of `src/pages/MonthlyUpdatePage.test.tsx`, `src/pages/MonthlyUpdateSources.test.tsx`
and `src/components/monthly`.

## Wave 3

Branch from `feat/spending-feed` after wave 2 is integrated.

### Lane api-feed (§9.1–§9.3, §9.6, §9.7)

**Creates**

- `backend/app/schemas/spending_feed.py` and `backend/app/api/spending_feed.py`: `router =
  APIRouter(prefix="/connections", …)` with the same dependencies and tags the phase 1 router has;
  `GET /spending`, `PUT /spending/accounts/{connection_account_id}`, `PUT /spending/category-map/{pfc}`,
  `POST /spending/rules`, `DELETE /spending/rules/{rule_id}`, `GET /spending/compare`.
- `backend/app/services/connections/spending_card.py`: the reads behind them (`load_card(db)`,
  `load_compare(db, months)`), built on `spending_store`'s context and `placed_all`.
- Tests: `backend/tests/test_spending_feed_api.py`.

**Modifies**

- `backend/app/main.py`: include the router beside the phase 1 one (one import, one line).
- `backend/app/api/connections.py`: `PUT /settings` accepts `auto_record` and `auto_record_spending`, each
  optional (a body with neither is 422), writes what was given and answers both; `POST
  /{connection_id}/refresh` calls `transactions.rearm_feed` for a Plaid login before the read.
- `backend/app/schemas/connections.py` and `backend/app/services/connections/overview.py`:
  `auto_record_spending` on the overview; each run's `spending` and each login entry's `transactions`
  (both optional, so run records written before this phase still parse).
- `backend/tests/test_connections_api.py`, `tests/test_connections_overview.py`: extend.

**Behaviour to get right**

- Refusals use the phase 1 shape (`{"detail": {"code", "message"}}`) and the codes of §9.2–§9.3. The
  validation of a `(target, category_id, person_id)` triple is shared with the api-transactions lane and is
  already on the integration branch, written by the controller before this wave:
  `backend/app/services/connections/spending_validate.py` (`coded`, `check_target`, `save_rule`). Use it; do
  not edit it without saying so (the other lane is using it at the same time). A category must exist; it
  need not be active.
- `accounts`: every external account of every live Plaid login of this environment, in the logins' order
  then the accounts' own; `transactions`, `oldest_on` and `newest_on` from the stored rows.
- `category_map` ordered by primary then detailed code, with `category_words`; `transactions` on a list row
  or a rule counts the stored transactions whose placement names it (`how` `list` or `suggested` with that
  code; `how` `rule` with that `rule_id`).
- A rule's pattern is normalised on the way in (`placing.normalise`; a `text` rule keeps its digits: only
  the offer drops them); fewer than `MIN_PATTERN` characters is `pattern_too_short`; an existing
  `(match, pattern)` is replaced in place (its id kept).
- Compare (§9.6): only ended months that have stored spending; `feed` sums use the month's placements as
  they stand now; `rows` are every category with either side.
- None of these routes writes a change-log row; `PUT /settings` keeps whatever phase 1 does there.

**Tests must prove** the API list of §14 for these routes line by line, plus: 401 without a token on every
route; the account switch for an account of a removed login (404), of a SnapTrade login (404), of the other
Plaid environment (404); `null` returning to the default and `by_default` saying so; a category-list PUT for
an inactive category accepted, for a deleted one refused, `chosen_by` becoming `you` even with the same
value; a rule replaced keeping its id; `DELETE` of an absent rule (204 or 404: match what phase 1's rule
delete does and say which); compare with no stored months, with a month before `covered_from`, with a
category on one side only, with `months` of 0 and 25 refused; `PUT /settings` with each key alone, both, and
neither; a pre-phase run record (no `spending`, no `transactions`) still served; the refresh route re-arming
a `none` feed and leaving others; no response carrying a token, a cursor or ciphertext.

### Lane api-transactions (§9.4, §9.5)

**Creates**

- `backend/app/schemas/bank_transactions.py` and `backend/app/api/bank_transactions.py`: `router =
  APIRouter(prefix="/connections", …)` as phase 1's; `GET /transactions`, `PATCH /transactions/{id}`,
  `POST /transactions`, `PUT /transactions/{id}`, `DELETE /transactions/{id}`, `GET
  /months/{month}/spending`.
- `backend/app/services/connections/transaction_list.py`: the list's read (the month's placed rows, the
  filters, the counts, paging, `first_month`/`last_month`, each row's `account`, `plaid_category` and
  `rule_offer`) and the writes' helpers.
- Tests: `backend/tests/test_bank_transactions_api.py`, `backend/tests/test_spending_month_api.py`.

**Modifies**

- `backend/app/main.py`: include the router (one import, one line; the api-feed lane adds its own beside it,
  and the controller settles the two lines).

**Behaviour to get right**

- Validation of `(target, category_id, person_id)` and the one way a rule is saved come from
  `backend/app/services/connections/spending_validate.py` (`coded`, `check_target`, `save_rule`), already on
  the integration branch, written by the controller before this wave. Use it; do not edit it without saying
  so (the api-feed lane is using it at the same time).
- The list: filters are applied to *placements* (computed in Python over the month's rows: a month is a few
  hundred rows), so `state`, `category_id` and `take_home` filter after placing; `q` matches description or
  merchant case-insensitively; order `spent_on` descending then `id` descending; `limit` 1 to 500 (default
  200), `offset` ≥ 0; `month` must be a 1st.
- `PATCH`: 404 for an unknown id; 409 `not_placeable` when `placing.placeable` is false; a null target
  clears all four decision columns; a non-null target sets them and `decided_at`; `remember` with a null
  target or with no `rule_offer` is 422 `nothing_to_remember`; with `remember` the rule is created or
  replaced (same `(match, pattern)`), its `label` stored, and `also_placed` counts the *other* stored
  transactions whose placement is now that rule.
- Hand-added: `posted_on = spent_on`, no account, no external id, the decision set from the body;
  `amount` not zero (`amount_zero`), quantised to cents and within `Numeric(12, 2)`; `description` trimmed,
  1 to 255; `PUT` and `DELETE` are 409 `not_yours` for a feed row.
- `GET /months/{month}/spending` serialises `spending_store.load_spending_proposal` as §9.5 shows; an
  inactive proposal answers `active: false` with empty lines and zeros, never an error.
- No route here writes a dashboard table or a change-log row.

**Tests must prove** the API list of §14 for these routes line by line, plus: 401 on every route; the list
with no stored transaction (the product day's month, nulls, zeros); `month` left out picking the newest
month; a month with none between two that have some; each `state`; `category_id` on a placement made by a
rule, by the list, by the reader; `take_home=true`; `q` on a merchant, on a description, with a `%` or `_`
in it treated as text; paging across a tie on `spent_on`; `counts` unchanged by filters; a hand-added row
in the list with `source` `hand`, `account` null, `plaid_category` null; `rule_offer` for each shape; a
decision surviving a later pull of the same transaction (use the pull lane's `apply_update`); PATCH on a
row whose account does not count and on a non-dollar row (409); a decision for a category that is then
deleted reading as undecided after the prune; `remember` replacing a rule and `also_placed` excluding the
row itself and rows the reader decided; hand-added create with a negative amount, a zero, a too-long
description, a date; edit and delete of a hand-added row; the month proposal for an inactive server, a
typed month, a job-recorded month, a month with unassigned pay; a day that is not a 1st refused.

### Lane guide (§13.3)

**Modifies**

- `src/guide/content/accountConnections.tsx` (`CONNECTIONS_PAGE_CARD`): a task for the Spending card (which
  accounts count, the category list, rules, the second recording switch), within the card's limit of eight
  tasks.
- `src/guide/content/pages-tracking.tsx`: `page-spending` gains one task under `more` for the Transactions
  view (its `views` already names five).
- The Monthly update routine's spending task (`update-spending`; find it under `src/guide/content/`): the
  marks, **Review transactions**, **Use the transactions**, placing what is left, confirming.
- `src/guide/content/dataSources.tsx` if it says what is typed and what is read: bring it in line.
- `README.md`, "Account connections": a "Spending from transactions" part saying what is read, which accounts
  count, what stays typed and why, the 5th, the two switches, and that transactions are not in the export.
- The guide's own tests where they pin counts or ids (`src/guide/guideContent.test.ts`,
  `src/guide/connectionsGuide.test.ts`).

**Rules**: every bold label is literal on-screen text from the integrated branch (open the component and copy
it); links are nav routes; page cards hold three to eight visible tasks; the guide's voice is the reader's
("you"), short, no feature names the screen does not show. Run `npx vitest run src/guide --minWorkers=1
--maxWorkers=1`.

## Controller: after the lanes

1. **Integrate** each wave by cherry-pick onto `feat/spending-feed` in the table's order and re-run the
   touched files after each wave. Before wave 3, write
   `backend/app/services/connections/spending_validate.py` on the integration branch (`coded`, the coded
   refusal; `check_target`, the triple's validation with the codes of §9.3; `save_rule`, create or replace
   by `(match, pattern)` keeping the id) with its tests, so the two API lanes share one; afterwards settle
   `main.py`'s two router lines.
2. **Whole suites**, one at a time: backend `FINANCE_TEST_DB=finance_test_ctl … -m pytest -q -n 4 -p
   no:cacheprovider`, `ruff check`, `ruff format --check`; frontend `npx tsc -b`, the two vitest shards,
   `npm run lint`, `npm run build`.
3. **Migration on a scratch database**: upgrade from `f12026121701` with phase 1 rows present, downgrade,
   upgrade again.
4. **Live check, Plaid sandbox only** (§14): a scratch database, the sandbox bank with the
   `user_transactions_dynamic` user, a read, transactions stored and placed; `sandbox_create_transactions`
   for a refund, a card payment, a pay deposit and an unknown merchant; the dialog, a rule, the proposal,
   the recorder with the product day on the 5th, the wizard, the Connections card, the Spending view; in a
   headless browser at desktop and 390 px, both themes. Never a production login.
5. **Fresh-eyes review** of the whole diff against the spec; fix what it finds; re-run what the fixes touch.
6. **Spec in step** with what was built; README and guide checked against the screens.
7. **Merge** to `main` (fast-forward), push, **deploy** (`~/deploy-connections.sh pre`, `up` detached,
   `verify f12026121702`), then read-only checks: commit, health, head, the six tables present and empty,
   counts and checksum of the existing books unchanged, routes answering 401 without a login, logs clean.
8. Worktrees, lane branches and scratch databases removed; memory updated.
