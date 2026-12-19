# Portfolio positions from brokerages: lane plans (2026-12-18)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this
> plan lane by lane. Each lane is one implementer in its own worktree; the controller reviews, integrates and
> verifies.

**Goal:** Every holding of a linked brokerage account keeps its share count and cost basis on Portfolio up to
date at each daily read, with per-holding overrides, a one-time preview when an account is linked, and a
Positions tab that shows one line per holding grouped by account.

**Architecture:** The ledger and its fold are kept. A linked holding is one `source = 'sync'` ledger row the
link owns. A pure rules module decides what each row should hold from the stored reading and what the link
remembers; a store module applies it after each read; a link module plans the preview and the save from the
same function. Three connection-side tables hold the links, their positions and what the reads changed.

**Tech stack:** FastAPI, async SQLAlchemy 2, Postgres, Alembic, httpx; React 19, TypeScript, Vite, vitest +
Testing Library.

Spec: `docs/superpowers/specs/2026-12-18-portfolio-positions-design.md`. Read it whole first; § numbers below
are its sections ("connections §N" is `2026-12-17-account-connections-design.md`). Where this plan and the spec
disagree, the spec wins; say so in your report.

Integration branch `feat/portfolio-sync` (worktree `.worktrees/portfolio-sync`). Each lane branches from it.

| Wave | Lane | Branch | Worktree | Test database | Spec |
|---|---|---|---|---|---|
| 1 | rules | `feat/pp-rules` | `.worktrees/pp-rules` | `finance_test_pp1` | §3, §5, §6.1 |
| 1 | foundation | `feat/pp-foundation` | `.worktrees/pp-foundation` | `finance_test_pp2` | §4, §6.5, §6.6, §12 |
| 1 | positions-ui | `feat/pp-positions-ui` | `.worktrees/pp-positions-ui` | — | §8, §10 |
| 1 | connections-ui | `feat/pp-connections-ui` | `.worktrees/pp-connections-ui` | — | §7, §9 |
| 2 | store | `feat/pp-store` | `.worktrees/pp-store` | `finance_test_pp3` | §6.2–§6.4 |
| 3 | api | `feat/pp-api` | `.worktrees/pp-api` | `finance_test_pp4` | §7, §8, §6.6 |
| 4 | guide | `feat/pp-guide` | `.worktrees/pp-guide` | — | §11 |

The controller then runs both full suites, a live check against a seeded scratch database, a fresh-eyes
review, the merge to `main` and the deploy.

## All lanes

- **Your worktree is your world.** Edit and run only inside it (absolute paths under it). Never `cd` into
  another worktree or the main checkout, and never edit a file outside your lane's list without saying so in
  your report. Never open anything under a `scratchpad/` directory, and never read or print a `.env` file.
- **Test first.** For each behaviour: write the failing test, run it and see it fail for the right reason,
  write the code, see it pass, commit.
- **Invented figures and names only** (spec §2.6, connections §3.6). The repository is public. No real
  institution, person, employer, ticker, fund name or figure in code, tests, comments or commits. Use
  "Example Brokerage", `ACME` for the employer's stock, `PLN1`/`PLN2` for plan funds, `ACMT`/`ACMX` for
  public tickers.
- **Nothing held is logged**: no symbol, count, price or cost in a log line or an exception message. A
  failure is logged by its code or class name.
- **No network in tests.** Providers are reached only through an injected `httpx.MockTransport`
  (`tests/connections_factories.py`).
- **Money is `Decimal`**, parsed with `Decimal(str(value))`. Timestamps are aware UTC; the product day comes
  from `app.services.clock`.
- **No dead code, no speculative options.** Build what the spec names.
- **Comments** say why, in the repo's voice (read a neighbouring file first). Sentences, not tags.
- **Git:** small commits on your lane branch, staged by path (never `git add -A`); the subject is a plain
  sentence saying what now exists or holds; no attribution lines. Never `--no-verify`, never `git stash`,
  no pushes, no merges, no rebases.
- **The machine is short on memory.** One heavy command at a time. If a command is killed, wait a minute and
  run it once more.
- **Report** when done: what you built, the commands you ran with their last lines, anything the spec did
  not settle and how you settled it, and anything you saw that is wrong outside your lane.

### Backend lanes

Run from `<worktree>/backend` with the main checkout's interpreter:

```bash
PY=/c/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe
FINANCE_TEST_DB=<your test database> $PY -m pytest tests/<your files> -q -p no:cacheprovider
$PY -m ruff check app tests && $PY -m ruff format --check app tests
```

Serial pytest only (no `-n`). Run your own test files and the existing files that cover what you touched;
the controller runs the whole suite. The test schema is `Base.metadata.create_all`, not Alembic: every
index and constraint a table needs must be in the model as well as the migration. Read two neighbouring
test files before writing yours (`tests/connections_factories.py` holds the shared factories and the fake
provider).

### Frontend lanes

`node_modules` is a junction the controller made with the worktree. Run from the worktree root:

- vitest: `npx vitest run <paths> --minWorkers=1 --maxWorkers=1` on your new and touched test files and the
  directories of the files you edited; not the whole suite.
- tsc: `npx tsc -p tsconfig.app.json --noEmit` then `npx tsc -p tsconfig.node.json --noEmit`. Never `tsc -b`.
- eslint on the files you changed: `npx eslint <files>`. 0 errors; add no warnings.
- Do not start a dev server or a browser.
- The backend routes may not exist yet. Build against the spec's contract exactly; mock the API modules in
  tests as the neighbouring tests do.
- Tokens only for colour and motion; both themes hold; every action is reachable by keyboard; colour never
  carries a meaning alone. Dialogs use `components/dialog/Dialog`, saves use `BusyButton` / `SaveButton`
  (never a native `disabled` on the submitting button, never `window.confirm`). State is adjusted during
  render or in handlers, not set in effect bodies; late async answers are guarded with a sequence ref.
- jsdom has no layout: CSS that cannot be exercised is pinned as text in the directory's `*Css.test.ts`.

## Wave 1

### Lane rules (§3, §5, §6.1)

**Modifies**

- `backend/app/services/connections/providers/base.py`: `Holding` gains `cost: Decimal | None = None`,
  `cash_equivalent: bool = False`, `kind: str | None = None`, `exchange: str | None = None`; new frozen
  dataclass `Deposit(on: date, units: Decimal, award: bool)`; `ProviderAccount` gains
  `deposits: tuple[Deposit, ...] | None = None`.
- `backend/app/services/connections/providers/snaptrade.py`: `_holdings` fills the four fields by §6.1's
  merge rule; new `async def deposits(self, account_id: str, symbol: str) -> tuple[Deposit, ...]`.
- `backend/app/services/connections/holding.py`: `holdings_to_json` / `holdings_from_json` carry the four
  fields; new `costs_read(stored: object) -> bool` (§4.5), `deposits_to_json`, `deposits_from_json`.

**Creates** `backend/app/services/connections/position_rules.py` (pure; §5), with at least:

```python
ALL, ESPP, REST = "all", "espp", "rest"          # parts
MAIN, OTHER = "main", "rest"                      # which Portfolio account of the link
REPORTED, LOTS, CARRIED, NONE = "reported", "lots", "carried", "none"   # cost sources

@dataclass(frozen=True)
class Remembered: ...   # §5.1
@dataclass(frozen=True)
class LotHeld:
    units: Decimal
    price: Decimal
@dataclass(frozen=True)
class Context: ...      # §5.1; quotes: Mapping[str, Decimal]; closes: Mapping[date, Decimal];
                        # manual: Mapping[str, bool] (ticker -> manual-priced, for tickers with a security)
@dataclass(frozen=True)
class Added:            # how a carried cost grew
    on: date | None
    units: Decimal
    of: Decimal | None  # the deposit's own units, when one explains it
    close: Decimal
    cost: Decimal
@dataclass(frozen=True)
class Outcome: ...      # §5.8

def is_whole(holdings: Sequence[Holding] | None, cash: Decimal | None, balance: Decimal | None) -> bool
def work_out(holdings: Sequence[Holding], remembered: Sequence[Remembered], context: Context) -> list[Outcome]
def added_cost(units: Decimal, *, price: Decimal | None, deposits: Sequence[Deposit] | None,
               closes: Mapping[date, Decimal], by_deposits: bool) -> tuple[Decimal, tuple[Added, ...]] | None
def row_figures(shares: Decimal, cost: Decimal) -> tuple[Decimal, Decimal | None]   # §4.6 price, fees
def lapse_day(on: date) -> date     # the 1st of the month after `on`
```

`work_out` also answers an outcome for every remembered position the reading no longer lists (§5.7), and
never invents a ticker: §5.2's "create a security" is the store's job, the rules say `ticker` and whether
the security must be created manual-priced or quote-fed.

**Tests** `tests/test_position_rules.py` (new; §13's first bullet, every case), and additions to
`tests/test_connections_snaptrade.py`, `tests/test_connections_holding.py`,
`tests/test_connections_provider_base.py`.

### Lane foundation (§4, §6.5, §6.6, §12)

**Creates**

- `backend/app/models/positions.py`: `PortfolioLink`, `PortfolioLinkPosition`, `PortfolioLinkChange` (§4.1–
  §4.3) and the vocabularies `LINK_STATUSES`, `AWARD_COSTS`, `POSITION_PARTS`, `COST_SOURCES`, `CHANGE_KINDS`.
  Exported from `app/models/__init__.py`.
- `backend/alembic/versions/20261218_0100_f12026121801_portfolio_links.py` (§12) and
  `tests/test_portfolio_links_migration.py` (the `tests/test_reading_holdings_migration.py` pattern:
  round-trip and drift).
- `backend/app/services/connections/position_guards.py`:

```python
async def linked_labels(db) -> set[str]                       # every label a link names
async def stand_in_pairs(db) -> set[tuple[int, int]]          # (security_id, portfolio_account_id)
async def release_orphans(db) -> int                          # §6.5; rows changed
async def pause_links(db, reason: str) -> int                 # every active link; adds a `paused` line
RESTORED = "The books were restored from a snapshot. Review this link to start it again."
```

  None commits. `stand_in_pairs` joins a position's `shown_as` (when it differs from `symbol`) to the
  security with that ticker and the link's label to its Portfolio account.

**Modifies**

- `backend/app/models/connections.py`: `BalanceReading.deposits` (§4.4).
- `backend/app/models/portfolio.py`: `TRANSACTION_SOURCES`, `ux_position_txn_sync` (§4.6).
- `backend/app/services/snapshot.py` and the two export pins: the three tables excluded.
- `backend/app/api/portfolio.py` (§6.6): the ledger list and the reorder's visible set leave out sync rows
  (the reorder's full ledger keeps them); `PATCH` / `DELETE` on a sync row answer 409.
- `backend/app/importer/apply.py`, `backend/app/services/dividend_ingest.py`,
  `backend/app/lifecycle/restore.py` (§6.6).
- Tests: `tests/test_models_positions.py` (new: vocabularies, excluded-table pin, no foreign key into an
  exported table), `tests/test_position_guards.py` (new), and additions beside the existing tests of each
  file modified (`test_models_portfolio.py`, `test_export_api.py`, the portfolio API tests, the importer's,
  the dividend ingest's, `test_restore.py` / `test_connections_books.py`).

### Lane positions-ui (§8, §10)

**Creates** `src/api/positions.ts` (the §8 types and `fetchPositions(owner)`, `patchPosition(id, body)`,
`deletePosition(id)`), and under `src/components/portfolio/`: `PositionsPanel.tsx`, `EditPositionDialog.tsx`,
`TypedPositionDialog.tsx`, `PositionChanges.tsx`, `positionWords.ts`, `positions.css`, with tests beside them
(`*.test.tsx`, `positionWords.test.ts`, `positionsCss.test.ts`) and fixtures in
`src/testing/positionsFixtures.ts`.

**Modifies** `src/pages/PortfolioPage.tsx` (the tab, its arrival, the load; the Transactions panel keeps its
props), `src/pages/PortfolioPage.test.tsx`, `src/api/client.ts` (`MUTATION_FAMILIES`: a `/portfolio/positions`
write drops what a `/portfolio` write drops, and the connections family), `src/types/api.ts` only if a shared
type must move.

The typed rows' add, edit and delete go through the existing `createTransaction` / `updateTransaction` /
`deleteTransaction` (the delete with its Undo toast, as the Transactions panel does it).

### Lane connections-ui (§7, §9)

**Creates** under `src/components/settings/connections/`: `PortfolioControl.tsx` (the cell),
`PortfolioLinkDialog.tsx`, `UnlinkDialog.tsx`, `portfolioWords.ts`, with tests (`portfolio.test.tsx`,
`portfolioWords.test.ts`).

**Modifies** `src/api/connections.ts` (the §7 types; `previewPortfolioLink(id, body)`,
`putPortfolioLink(id, body)`, `deletePortfolioLink(id, rows)`; the three new fields of
`ConnectionAccountOut`), `LoginsTable.tsx`, `src/pages/ConnectionsPage.tsx` (fetches the Portfolio accounts
and the securities, the `?portfolio=` arrival), `src/pages/ConnectionsPage.css`,
`src/components/settings/settings.css` (what the dialogs need: page CSS does not reach a dialog), their CSS
pin tests, `fixtures.testing.ts`, and `src/api/client.ts` (`MUTATION_FAMILIES`: a write under
`/connections/accounts/` whose path ends in `/portfolio` drops the portfolio family and the connections
family, not everything).

## Wave 2

### Lane store (§6.2–§6.4)

**Creates** `backend/app/services/connections/position_store.py`:

```python
PROBLEM = "The last read could not be applied to Portfolio; the next read will try again."
CHANGE_RETENTION_DAYS = 400
async def apply_link(db, link, *, today: date, now: datetime, lapse: bool) -> int    # change lines written
async def apply_read(db, connection_id: int, *, today: date, now: datetime) -> None  # commits per link
async def record_change(db, link, *, kind, text, detail=None, position_id=None, ticker=None, account=None)
async def drop_old_changes(db, today: date) -> None
```

**Modifies** `backend/app/services/connections/sync.py` (§6.2), `backend/app/services/connections/attention.py`
(§6.6), and their tests (`tests/test_connections_sync.py`, the attention tests), plus
`tests/test_position_store.py` (new; §13's sync bullet and §6.3–§6.4 case by case, incl. a second read that
changes nothing writing nothing).

## Wave 3

### Lane api (§7, §8, §6.6)

**Creates** `backend/app/services/connections/position_link.py` (`plan_link`, `preview`, `save_link`,
`remove_link`; refusals as `mapping.Refused` / `mapping.NotFound`), `backend/app/services/connections/
position_view.py` (`load_positions`, `position_row`), `backend/app/api/positions.py` (mounted beside the
portfolio router), `backend/app/schemas/positions.py`, and tests `tests/test_position_link.py`,
`tests/test_positions_api.py`.

**Modifies** `backend/app/api/connections.py` (the three routes of §7; `DELETE /connections/{id}` removes the
login's links first, rows kept), `backend/app/schemas/connections.py` and
`backend/app/services/connections/overview.py` (§7.5), `backend/app/main.py`, `tests/test_connections_api.py`
(key sets, the 401 list), `tests/test_sandbox_purity.py` (the preview route's body).

## Wave 4

### Lane guide (§11)

`src/guide/content/**` and its tests, `README.md` (the account-connections section and the operator notes
for `f12026121801`), and a pointer from connections §15 to this spec.
