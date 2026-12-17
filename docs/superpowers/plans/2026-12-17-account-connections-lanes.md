# Account connections: lane plans (2026-12-17)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this
> plan lane by lane. Each lane is one implementer in its own worktree; the controller reviews, integrates and
> verifies.

**Goal:** The first of each month is recorded from the real accounts without typing: daily balance reads
through Plaid and SnapTrade, an automatic month record, source marks in the Monthly update, and a Settings card
that links logins and shows how every account updates.

**Architecture:** One integration branch, `feat/account-connections`, carrying the spec, this plan and a package
skeleton. Seven lanes in three waves, each in its own worktree and branch, integrated by cherry-pick. Wave 1 has
no lane depending on another: three backend lanes with disjoint files and two frontend lanes written against
the spec's HTTP contract. Waves 2 and 3 branch from the integration branch after the wave before is in.

**Tech stack:** FastAPI, async SQLAlchemy 2, Postgres, Alembic, APScheduler, httpx, `cryptography` (new);
React 19, TypeScript, Vite, vitest + Testing Library.

Spec: `docs/superpowers/specs/2026-12-17-account-connections-design.md`. Read it whole first; § numbers below
are its sections. Where this plan and the spec disagree, the spec wins; say so in your report.

| Wave | Lane | Branch | Worktree | Test database | Spec |
|---|---|---|---|---|---|
| 1 | foundation | `feat/ac-foundation` | `.worktrees/ac-foundation` | `finance_test_ac1` | §4, §5 |
| 1 | providers | `feat/ac-providers` | `.worktrees/ac-providers` | `finance_test_ac2` | §6 |
| 1 | engine | `feat/ac-engine` | `.worktrees/ac-engine` | `finance_test_ac3` | §8 |
| 1 | settings-ui | `feat/ac-settings-ui` | `.worktrees/ac-settings-ui` | — | §10, §11 |
| 1 | wizard-ui | `feat/ac-wizard-ui` | `.worktrees/ac-wizard-ui` | — | §10.4, §12 |
| 2 | sync | `feat/ac-sync` | `.worktrees/ac-sync` | `finance_test_ac4` | §7, §9 |
| 3 | api | `feat/ac-api` | `.worktrees/ac-api` | `finance_test_ac5` | §10, §13 |

The controller then runs both full suites, the live checks (§14), a fresh-eyes review, the merge to `main`, and
the deploy (§13.2).

## All lanes

- **Your worktree is your world.** Edit and run only inside your worktree (absolute paths under it). Never
  `cd` into another worktree or the main checkout, and never edit a file outside your lane's list without
  saying so in your report.
- **Test first.** For each behaviour: write the failing test, run it and see it fail for the right reason,
  write the code, see it pass, commit. A test written after the code that never failed proves nothing.
- **Invented figures and names only** (spec §3.6). No real institution login, balance, account number or person
  in code, tests, comments or commits. Institution names in tests are invented ("Example Bank").
- **Secrets** (spec §3.5, §5.3). No key, token or ciphertext in a log line, an exception message, a response
  body or a test snapshot. Tests use obviously fake keys (`"test-client-id"`). Never read or print
  `backend/.env`.
- **No network in tests.** Providers are reached only through an injected `httpx.MockTransport`. A test that
  could reach a real host is a defect.
- **Money is `Decimal`**, parsed with `Decimal(str(value))`, never float arithmetic. Timestamps are
  timezone-aware UTC; the product day comes from `app.services.clock`.
- **No dead code, no speculative options.** Build what the spec names.
- **Comments** say why, in the repo's voice (read a neighbouring file first). Sentences, not tags.
- **Git:** small, meaningful commits on your lane branch; the subject is a sentence saying what now exists or
  holds. Never `--no-verify`, never `git stash`, no pushes, no merges, no rebases.
- **The machine is short on memory.** Run one heavy command at a time. If a command is killed, wait a minute
  and run it once more.
- **Report** when done: what you built, the commands you ran with their last lines, anything the spec did not
  settle and how you settled it, and anything you saw that is wrong outside your lane.

### Backend lanes

Run from `<worktree>/backend` with the main checkout's interpreter (worktrees have no venv of their own):

```bash
PY=/c/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe
FINANCE_TEST_DB=<your test database> $PY -m pytest tests/<your files> -q
$PY -m ruff check app tests && $PY -m ruff format --check app tests
```

- Each lane has its own test database (the table above), so lanes can test at the same time. Serial pytest
  only (no `-n`). Run your own test files and the existing files that cover what you touched; the controller
  runs the whole suite.
- The test schema is `Base.metadata.create_all`, not Alembic: anything a table needs must be in the model.
- `tests/conftest.py`'s `db`, `client` and `auth_client` fixtures are the house pattern; read two neighbouring
  test files before writing yours.
- `cryptography==46.0.3` is already installed in that interpreter and listed in `requirements.txt`.

### Frontend lanes

The worktree needs `node_modules` as a junction to the main checkout's, made from PowerShell (never Git Bash
`ln -s`): `New-Item -ItemType Junction -Path <worktree>\node_modules -Target
C:\Users\edyli\personal-finance-dashboard\node_modules`. The controller creates it with the worktree.

Run from the worktree root:

- vitest: `npx vitest run <paths> --minWorkers=1 --maxWorkers=1`. Your new and touched test files and the
  directories of the files you edited. Not the whole suite; the controller runs it.
- tsc: `npx tsc -p tsconfig.app.json --noEmit` then `npx tsc -p tsconfig.node.json --noEmit`. Never `tsc -b`.
- eslint on the files you changed: `npx eslint <files>`. 0 errors; add no warnings.
- Do not start a dev server or a browser.
- The backend routes do not exist yet. Build against spec §10 exactly; stub `fetch` in tests as
  `src/api/client.test.ts` and its neighbours do.
- Tokens only for colour and motion; both themes and both densities hold; every action is reachable by
  keyboard; colour never carries a meaning alone. Read `docs/superpowers/specs/2026-12-08-input-pages-redesign-design.md`
  §3 (the form grammar) before touching a form.
- jsdom has no layout: CSS that cannot be exercised is pinned as text in the directory's `*Css.test.ts`, as
  its neighbours are.
- Skeleton metrics (`src/components/skeletonMetrics.ts`) and the guide (`src/guide/**`) are updated in the lane
  that changes what they describe.

## Wave 1

### Lane foundation (§4, §5)

**Creates**

- `backend/app/models/connections.py`: the six models of §4.1–§4.6 and the vocabularies
  `CONNECTION_PROVIDERS`, `CONNECTION_STATUSES`, `MAPPING_MODES`, `SPLIT_KINDS`, `RULE_KINDS`, and
  `INVERTED_KINDS = frozenset({"credit", "loan", "line_of_credit", "mortgage"})`. Soft references are plain
  `int` columns with a comment saying why there is no foreign key (§4).
- `backend/alembic/versions/20261217_0100_f12026121701_account_connections.py` (§4.9).
- `backend/app/services/connections/keys.py`: `AUTO_RECORD_KEY = "connections_auto_record"`,
  `LAST_SYNC_KEY = "connections_last_sync"`, `SYNC_RUNS_KEY = "connections_sync_runs"`, `SYNC_RUNS_KEEP = 10`,
  `READING_RETENTION_DAYS = 730`, `PLAID_ITEM_LIMIT = 10`.
- `backend/app/services/connections/crypto.py` (§5.2): `encrypt(text: str) -> str`,
  `decrypt(token: str) -> str`, `class SecretUnreadable(Exception)`.
- `backend/app/services/connections/books.py` (§4.7): `async def prune_dangling(db) -> int` (rows changed),
  `async def mapped_account_names(db) -> dict[int, str]`,
  `async def relink_after_restore(db, before: dict[int, str]) -> None`. None of the three commits.
- Tests: `tests/test_models_connections.py`, `tests/test_connections_crypto.py`,
  `tests/test_connections_books.py`, `tests/test_connections_migration.py` (the
  `test_tax_status_figures_migration.py` pattern, if that file runs a real Alembic upgrade; otherwise say in
  your report how you proved the migration).

**Modifies**

- `backend/app/models/__init__.py`: export the models and vocabularies.
- `backend/app/config.py` (§5.1): the eight fields; a blank string is `None`; the validator's two refusals;
  and these read-only properties, used by every later lane:
  `resolved_plaid_env -> str`, `plaid_active_secret -> str | None`, `plaid_configured -> bool`,
  `plaid_missing -> list[str]` (the env names still needed for the resolved environment),
  `snaptrade_configured -> bool`, `snaptrade_missing -> list[str]`.
- `backend/app/services/snapshot.py`: the six table names join `EXCLUDED_TABLES`, with the comment saying why
  (§4).
- `backend/app/lifecycle/restore.py`: `LAST_SYNC_KEY` and `SYNC_RUNS_KEY` join `RESTORE_PRESERVED_SETTINGS`;
  `apply_restore` calls `mapped_account_names` before its truncate and `relink_after_restore` after its inserts
  and sequence resets, inside the same transaction. Update the module docstring's count of preserved rows.
- `backend/tests/conftest.py`: an autouse fixture that sets every provider setting of §5.1 to `None` for the
  test (monkeypatch on the `settings` singleton), so a developer's `.env` never configures a provider in a
  test.
- `docker-compose.prod.yml` (§5.1) and both `.env.example` files (names with a one-line comment each, no
  values).
- Existing tests that pin what you changed (`tests/test_export_api.py`'s pin passes unchanged if the names are
  right; `tests/test_restore*.py`; `tests/test_config.py`; `tests/calendar/test_compose.py` if it pins the
  compose file's environment block).

**Must hold**

- `Base.metadata` has no foreign key from any of the six tables into a table in `EXPORTED_TABLES` (write this
  as a test: it is the property that keeps a restore from emptying them).
- A restore leaves all six tables' rows in place; a mapping whose account kept its id and name survives; one
  whose account's name moved to another id is re-pointed; one whose name is gone or ambiguous is unmapped; a
  split left under two members is unmapped; the two run rows are preserved and `connections_auto_record` is
  restored from the snapshot.
- `alembic upgrade head` on an empty database then `alembic check` reports no drift between the models and the
  migrations; `alembic downgrade -1` drops the six tables. Use a scratch database
  (`finance_ac_migration_test`), never the dev or a lane's test database.
- Encryption: the round trip; a token made under another key raises `SecretUnreadable`; garbage raises
  `SecretUnreadable`; `connections_key` wins over `secret_key`; two encryptions of one text differ.
- Config: `PLAID_ENV=sandbox` with `ENVIRONMENT=prod` refuses to start; an unknown `PLAID_ENV` refuses; blank
  values are unset; `plaid_configured` follows the secret of the resolved environment.

### Lane providers (§6)

**Creates**

- `backend/app/services/connections/providers/base.py` (§6.1), exactly those names, plus
  `def parse_money(value: object) -> Decimal | None`.
- `backend/app/services/connections/providers/plaid.py` (§6.2):

  ```python
  class PlaidClient:
      def __init__(self, client_id: str, secret: str, environment: str, *,
                   transport: httpx.AsyncBaseTransport | None = None,
                   verify: str | bool = True, timeout: float = 30.0) -> None: ...
      async def create_link_token(self, mode: Literal["bank", "investment", "update"], *,
                                  access_token: str | None = None) -> tuple[str, datetime | None]: ...
      async def exchange(self, public_token: str) -> tuple[str, str]: ...   # (access_token, item_id)
      async def fetch(self, access_token: str) -> ProviderLogin: ...
      async def remove(self, access_token: str) -> None: ...
      async def sandbox_public_token(self, institution_id: str, products: list[str]) -> str: ...
      async def sandbox_reset_login(self, access_token: str) -> None: ...
  ```

  The two sandbox methods raise `ProviderError` when the client's environment is not `sandbox`.
- `backend/app/services/connections/providers/snaptrade.py` (§6.3):

  ```python
  def signature(consumer_key: str, path: str, query: str, body: dict | None) -> str: ...

  class SnapTradeClient:
      def __init__(self, client_id: str, consumer_key: str, *,
                   transport: httpx.AsyncBaseTransport | None = None,
                   verify: str | bool = True, timeout: float = 30.0,
                   clock: Callable[[], float] = time.time) -> None: ...
      async def portal_url(self, custom_redirect: str, *, reconnect: str | None = None) -> str: ...
      async def logins(self) -> list[ProviderLogin]: ...
      async def remove(self, connection_id: str) -> None: ...
  ```

- `backend/scripts/connections_live_check.py`: the hand-run live checks of §14. `--plaid-sandbox` runs
  create sandbox token → exchange → fetch → reset login → fetch (expects `ReconnectRequired`) → remove;
  `--snaptrade` lists logins and accounts. Reads keys from `app.config.settings`, prints counts, kinds and
  statuses only (no balance, no token, no account name), exits non-zero on a failed step. Not imported by the
  app and not run by the suite.
- Tests: `tests/test_connections_plaid.py`, `tests/test_connections_snaptrade.py`,
  `tests/test_connections_provider_base.py`.

**Modifies** nothing outside those files.

**Must hold**

- Every Plaid request is a POST with a JSON body carrying `client_id` and `secret`; neither appears in a URL.
  The three link-token bodies match §6.2 field for field.
- `fetch`: `current`, then `available`, then `None`; `0.1 + 0.2`-style floats arrive as exact cents; a
  non-finite number is `None`; the account kind is lowercased; `item.error` of `ITEM_LOGIN_REQUIRED` in a 200
  answer sets `needs_reconnect`; consent expiry parses.
- Every error code of §6.2 maps to its class; a timeout and a connection error are `ProviderUnavailable`; the
  message shown is `display_message` or a sentence built from the code, never `error_message`.
- The SnapTrade signature matches this vector (compute it once with the formula in §6.3 and pin the literal):
  consumer key `"test-consumer-key"`, path `"/accounts/all"`, query `"clientId=test-client&timestamp=1700000000"`,
  body `None`. A second vector with a body pins the key order (`content`, `path`, `query`, sorted) and the
  compact separators.
- The query string sent is exactly `clientId=…&timestamp=…` in that order; the signed query is the sent query.
- `logins()` joins accounts to logins by `connection_id`; an account whose login is not in `/authorizations`
  is dropped; currency as `"USD"` and as `{"code": "USD"}` both parse; an account without an id is skipped; a
  body that is not the expected shape raises `ProviderError`; `disabled: true` sets `needs_reconnect`.
- No client method logs a body, a header or a URL query.

### Lane engine (§8)

Pure modules: no database, no HTTP, no clock, no settings.

**Creates**

- `backend/app/services/connections/split.py` (§8.3):

  ```python
  @dataclass(frozen=True)
  class SplitInput:
      account_id: int
      prior: Decimal | None      # last month's value; None = no value
      contribution: Decimal      # this period's new money, >= 0

  def estimate_split(total: Decimal, members: Sequence[SplitInput]) -> dict[int, Decimal] | None: ...
  ```

- `backend/app/services/connections/contributions.py` (§8.4):

  ```python
  CONTRIBUTION_KINDS = ("pre_tax", "roth", "after_tax", "employer_match")

  def contributions_between(profiles: Sequence[object], start: date, end: date, *,
                            elective_limit: Callable[[int], Decimal | None]) -> dict[str, Decimal]: ...
  ```

  `profiles` is one person's `PaycheckProfile` rows (duck-typed, like `pace_walk`); paydays are those after
  `start` and on or before `end`; `elective_limit(year)` is that year's 402(g) cap or `None`. Every kind is
  present in the answer, cents half-up. `end <= start` or no profiles → all zeros.
- `backend/app/services/connections/proposal.py` (§8.1, §8.2):

  ```python
  READING_WINDOW_DAYS = 10
  SOURCES = ("synced", "estimated", "rule", "carried", "none")

  @dataclass(frozen=True)
  class Reading:
      reading_date: date
      balance: Decimal            # raw provider value
      currency: str | None

  @dataclass(frozen=True)
  class AccountFact:
      id: int
      name: str
      is_active: bool
      is_component: bool
      parent_account_id: int | None
      person_id: int | None

  @dataclass(frozen=True)
  class Feed:                     # one external account on a login that is not removed
      connection_account_id: int
      institution_name: str
      person_id: int | None       # the login's person
      mode: str                   # "direct" | "split"
      account_id: int | None      # direct target
      invert_sign: bool
      reading: Reading | None     # already selected for the month (select_reading)
      members: tuple[tuple[int, str], ...] = ()   # (account_id, kind) for a split

  @dataclass(frozen=True)
  class RuleFact:
      account_id: int
      kind: str
      amount: Decimal | None

  @dataclass(frozen=True)
  class ProposalRow:
      account_id: int
      source: str                 # one of SOURCES
      value: Decimal | None
      reading_date: date | None
      label: str | None
      note: str | None

  def window_end(month: date) -> date: ...                       # the 10th
  def select_reading(readings: Iterable[Reading], month: date) -> Reading | None: ...
  def derived_parent_ids(accounts: Sequence[AccountFact]) -> set[int]: ...
  def rule_label(rule: RuleFact) -> str: ...                      # "Stays the same" | "Changes by -50.00 each month"
  def build_proposal(*, month: date, accounts: Sequence[AccountFact],
                     prior: Mapping[int, Decimal] | None, prior_as_of: date | None,
                     feeds: Sequence[Feed], rules: Sequence[RuleFact],
                     contributions: Callable[[int | None, date, date], Mapping[str, Decimal]],
                     ) -> list[ProposalRow]: ...
  def summarize(rows: Sequence[ProposalRow], stored: Mapping[int, Decimal] | None) -> dict[str, int]: ...
  ```

  `derived_parent_ids` uses the rule `services/derived_accounts.py` uses (a parent with at least one flagged,
  linked component): read that module and call it rather than restating it if its function fits.
  `build_proposal` returns one row per active account that is not a derived parent, in `accounts` order.
  `prior` is last month's balances, `None` when last month has no snapshot; `prior_as_of` is that snapshot's
  `recorded_on` (its month's 1st when null) and is the contributions' `start`. `contributions(person_id, start,
  end)` answers the four kinds for that person; the member's person is its account's `person_id`, else the
  feed's. Members of one split that share a person and a kind share that kind's contribution equally (cents
  remainder to the lowest account id). `summarize` answers `synced`, `estimated`, `rule`, `carried`, `none`,
  `differs` (§10.4).
- Tests: `tests/test_connections_split.py`, `tests/test_connections_contributions.py`,
  `tests/test_connections_proposal.py`.

**Modifies** nothing outside those files.

**Must hold**

- Split: every case of §8.3 and §14, and for a generated spread of inputs (a seeded loop is enough) the
  estimates sum to the total exactly and none is negative when the total and priors are not.
- Contributions: every case of §14; the match across the first band's edge; elective deferrals stopping at the
  cap partway through a check.
- Proposal: the precedence of §8.2 in every pairing; the window's edges; several feeds into one account, one
  of them without a reading; the sign flip; a non-USD reading; `note` texts as §8.2 gives them; an account
  that is both a split member and has a rule (estimated wins; rule when the split has no reading); no prior
  month.

### Lane settings-ui (§10, §11)

**Creates**

- `src/api/connections.ts`: the types of §10 and one function per route, in the house client's style
  (`src/api/prices.ts`, `src/api/calendarFeed.ts`); `src/api/connections.test.ts`.
- `src/components/settings/ConnectionsCard.tsx` and its parts under `src/components/settings/connections/`
  (logins list, account mapping control, split dialog, add-login dialog, coverage table, rule dialog, recent
  reads), `plaidLink.ts` (§11.3), their tests, and CSS in the settings stylesheet with pins in
  `settingsCss.test.ts`.

**Modifies**

- `src/pages/SettingsPage.tsx`: the fourth Integrations item, first in the list (§11), and the SnapTrade
  return (§11.3).
- Wherever the three Integrations items are enumerated (§11.7): find them with a search for `price-refresh`
  and `calendar` across `src/`.
- `src/guide/**`: the "Account connections" entry (§11.7), with the guide's own tests.

**Must hold**

- Each state of §11.1–§11.6 renders from a stubbed `GET /connections`: not configured (names the missing
  variables), configured and empty, logins in each status, consent ending soon, an account no longer listed,
  the Plaid limit reached.
- Linking: with `window.Plaid` stubbed, success posts the public token and institution; `duplicate_institution`
  asks and posts again with `confirm_duplicate`; exit posts nothing; a script load failure offers Retry; the
  script tag is added once across two opens. The slot sentence shows the count before the reader commits.
- SnapTrade: the portal call sends `${origin}/settings`, sets the session flag and navigates; on return the
  flag is cleared, the section is shown and reconcile is called once.
- Mapping: the select lists only legal targets; a 422's sentence is shown beside the control and the control
  returns to the stored value; the split dialog refuses fewer than two rows and a repeated account before
  sending.
- Rules: each of the three kebab items sends the right request; the coverage count in the head follows.
- Nothing in the card computes money: every figure shown is one the server sent.
- No access to the network, to `localStorage` tokens, or to anything not in §10's responses.

### Lane wizard-ui (§10.4, §12)

**Creates**

- `src/api/monthProposal.ts` (`getMonthProposal(month)` and its types) with its test.
- A small module under `src/components/monthly/` for the pure parts (which rows are marked, the summary
  sentence, the rows **Use the readings** fills), with tests. The page stays the place state lives.

**Modifies**

- `src/pages/MonthlyUpdatePage.tsx` and its stylesheet: §12.1–§12.3, and their tests.
- `src/guide/**` only where it describes the balances step.

**Must hold**

- §12.4: with the proposal inactive, failed or still loading, the page's DOM, requests and behaviour are what
  they are today (pin this with a test that stubs a failing proposal).
- Prefill applies only to a month with no snapshot, only to synced, estimated and rule rows, and a restored
  draft wins over it. The dirty state, the save body, derived parents and the Δ column behave as if the
  reader had typed those values… except that an untouched prefilled month is not "dirty" in a way that
  blocks leaving the page: follow how today's prior-month seed is treated.
- A mark shows only while the box's amount equals the proposal's value (compare as cents, not as strings);
  typing over removes it; typing back restores it; a `note` shows when there is no mark.
- The summary sentence, the automatic-record sentence and **Use the readings** appear exactly when §12.3
  says. **Use the readings** fills only the differing rows, saves nothing, and is reachable by keyboard.
- The proposal request is made once per month load, after the month's own load, and a slow or failed one
  never delays or breaks the first paint.
- No existing accessible name, sentence or control changes.

## Wave 2

### Lane sync (§7, §9)

Branches from the integration branch after wave 1's three backend lanes are in. Read their code first: the
names below are theirs.

**Creates**

- `backend/app/services/connections/factory.py` (§6): `TRANSPORT_OVERRIDE`, `plaid_client() -> PlaidClient |
  None`, `snaptrade_client() -> SnapTradeClient | None` (None when not configured), honouring
  `connections_ca_bundle`.
- `backend/app/services/connections/store.py`: the database side of the proposal.
  `async def load_month_proposal(db, month) -> MonthProposal` (a frozen dataclass: `month`, `rows`, `stored`,
  `prior`, `active`, `recorded: SyncMonth | None`, `summary`), which reads accounts, the two snapshots, feeds
  with their selected readings, rules, paycheck profiles and limits, and calls `build_proposal`.
- `backend/app/services/connections/runs.py`: `async def record_run(db, run: dict) -> None` (last + newest
  ten), `async def read_last_run(db) -> dict | None`, `async def read_runs(db) -> list[dict]`,
  `async def read_auto_record(db) -> bool` (default true), `async def write_auto_record(db, value) -> None`.
- `backend/app/services/connections/sync.py` (§7): `class SyncBusy(Exception)`,
  `async def run_sync(db, *, trigger: str, actor: str | None = None) -> dict`,
  `async def apply_login(db, connection, login: ProviderLogin, *, today, now) -> int` (accounts with a
  reading; also used by the API after an exchange or a refresh),
  `async def sync_one(db, connection, *, today, now) -> dict` (one login through its provider; the API's
  refresh).
- `backend/app/services/connections/recorder.py` (§9):
  `async def record_month(db, *, today: date, actor: str | None) -> dict | None` (the run record's `month`
  part: `{month, action: "recorded" | "filled" | "none", detail, batch_id}`).
- Tests: `tests/test_connections_sync.py`, `tests/test_connections_recorder.py`,
  `tests/test_connections_store.py`, `tests/test_connections_runs.py`.

**Modifies**

- `backend/app/services/changelog.py`: `scheduler` joins `UNDOABLE_SOURCES` (§9), with its comment and the
  tests that pinned the refusal.
- `backend/tests/conftest.py`: reset `factory.TRANSPORT_OVERRIDE` beside the assistant's.
- Wherever Activity names a batch's source for the reader, if `scheduler` has no wording yet (search
  `src/` and `backend/app/api/activity.py` for the source names); report it rather than fix it if it is in
  the frontend.

**Must hold**: every sync and recorder case of §14, and:

- The recorder writes only through `write_balances`, under `lock_review_inputs`, in one transaction with its
  `sync_months` row; a failure rolls back both.
- "Nobody but the job has written since" is read from `change_log` as §9 says, including the import and
  restore summary rows.
- After an undo of the automatic record, the next sync records nothing for that month.
- A closed month, a typed month and a provisional month are byte-for-byte unchanged by a sync (compare the
  rows and the review digest before and after).
- A sync with no provider configured and no logins writes nothing at all.

## Wave 3

### Lane api (§10, §13)

Branches from the integration branch after wave 2 is in.

**Creates**

- `backend/app/schemas/connections.py` and `backend/app/api/connections.py`: §10, every route, shape and
  refusal.
- `backend/app/services/connections/mapping.py`: the validation of §10.3 and the writes for mappings and
  rules.
- `backend/app/services/connections/overview.py`: §10.1's answer, including `coverage` and `counts`.
- Tests: `tests/test_connections_api.py`, `tests/test_connections_mapping.py`,
  `tests/test_connections_overview.py`.

**Modifies**

- `backend/app/main.py`: the router.
- `backend/app/services/scheduler.py` (§7): the job, its catch-up, `get_connections_next_run_time()`; and
  `tests/test_scheduler.py`.
- `backend/app/services/health_checks.py` and its schema/tests (§13.1); the Data-health card's frontend only
  if a new check needs a line there (search for how an existing check id reaches the card).
- `README.md` (§13.3).

**Must hold**: every API, scheduler and health case of §14, and:

- The exchange commits the login and its encrypted token before the first read, and answers 201 with status
  `error` when that read fails (prove it with a transport that fails `/accounts/get`).
- The duplicate check answers before `/item/public_token/exchange` is called (the transport records no such
  request).
- No response body contains `secret`, an access token, a link token other than the one route that returns it,
  or a ciphertext: assert it over every route's answer in one test.
- `DELETE` with the provider unreachable answers 502 and changes nothing; with the provider saying the login
  is already gone, the row is still marked removed.
- The JSON of each route matches §10 key for key (the frontend lanes were built against it).

## Controller: after the lanes

1. Integrate each lane by cherry-pick onto `feat/account-connections`; resolve, re-run the lane's tests.
2. Backend whole suite: `pytest -q -n 4` from `backend/`. Frontend whole suite in the foreground, two shards:
   `npx vitest run --minWorkers=1 --maxWorkers=2 --shard=1/2`, then `2/2`. `npx tsc -b`, `npm run lint`,
   `npm run build`.
3. Live checks (§14) from the dev box: Plaid sandbox end to end and the SnapTrade listing, through
   `backend/scripts/connections_live_check.py`.
4. A run of the real app against the dev database with the Plaid sandbox: link a sandbox institution through
   the card, map its accounts, read, and open the Monthly update.
5. A fresh-eyes review of the whole diff (correctness, the rules of §3, the secrets of §5.3), fixes, re-test.
6. Merge to `main`, push, deploy as §13.2, verify, and write the handover: what is automatic, what is manual,
   and what the reader does next.
