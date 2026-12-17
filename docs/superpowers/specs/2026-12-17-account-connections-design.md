# Account connections: design (2026-12-17)

The Monthly update's balances step is typed by hand today: 41 accounts, once a month. This design links the
dashboard to the real accounts so the first of each month is recorded without anyone typing, and the reader's
job becomes reviewing it.

The user set the frame on 2026-12-17: every account in the dashboard should have an update mechanism; use only
free services; whatever cannot be free stays a manual entry; all design decisions are delegated. Spending
(transactions, categories) is a later phase and is out of scope here.

Sections: §1 outcome and limits, §2 providers, §3 rules that hold everywhere, §4 data model, §5 configuration
and secrets, §6 provider clients, §7 sync, §8 the month proposal, §9 automatic recording, §10 HTTP contract,
§11 the Connections page, §12 Monthly update, §13 operations, §14 tests, §15 out of scope.

## 1. Outcome and limits

After this ships and the logins are linked:

- A daily job reads every linked account's balance and keeps one reading per account per day.
- On the 1st, the job records the month's balances itself: synced values where a link exists, an estimate for
  401(k) source rows, a rule for accounts that follow one, last month's value for the rest.
- The Monthly update opens on those values with a mark on each row saying where it came from. The reader
  reviews, corrects what is wrong, and confirms. Nothing is reviewed or closed by the machine.
- The Connections page (in the sidebar, between Guide and Settings) is where logins are linked, external
  accounts are pointed at dashboard accounts, and every dashboard account's mechanism is listed.

What stays manual, and why:

| Account | Why |
|---|---|
| A card issued through a phone app | Plaid reads it only through an iOS app (FinanceKit); no free web route exists |
| Anything a provider does not return (possibly some 401(k) plans, a real-estate fund, an HSA custodian, a card issued through a phone app) | Known only once the login is linked; the row then stays typed, or follows a rule |
| 401(k) balances by contribution source | No aggregator reports them; they are estimated from the plan total (§8.3) and marked as estimates |

Limits that shape the design:

- **Plaid Trial: 10 Production logins for the life of the account.** Removing one does not give the slot back
  (Plaid docs: "Removing Items created on a Trial plan will not allow you to create more Items"). Banks and
  cards go through Plaid; brokerages go through SnapTrade so they do not spend slots. The dashboard counts the
  slots it has used and says so before each new Plaid login.
- **SnapTrade Personal: 20 connections, read-only, connections lapse after a few weeks** and need a reconnect.
- **Consent lapses** (about yearly at several large banks and brokerages). A lapsed login is
  shown as "Needs reconnect"; reconnecting never spends a Plaid slot.

## 2. Providers

| | Plaid (Trial) | SnapTrade (Personal) |
|---|---|---|
| Used for | Banks, credit cards; an investment account SnapTrade lacks | Brokerages, retirement plans |
| Cost | Free, 10 logins lifetime | Free, 20 connections |
| Transport | REST over httpx, no SDK | REST over httpx, HMAC-signed, no SDK |
| Link UI | Plaid Link (script from `cdn.plaid.com`), desktop popup OAuth | SnapTrade connection portal, full-page redirect and back |
| Balance read | `POST /accounts/get` (free, cached, refreshed about daily) | `GET /accounts/all` (`net_value`) |
| Credential stored | The Item's access token, encrypted | None (the personal API key is the whole credential) |

Rejected: SimpleFIN Bridge ($15 a year, so not free), Teller (its API host did not answer from two networks),
direct bank APIs (none for retail customers), screen scraping (against every bank's terms, and fragile).

Verified against the live services on 2026-12-17 from the production host: the Plaid production key pair
authenticates and issues link tokens for `transactions`, `investments` and `liabilities`; the SnapTrade key pair
authenticates with the signing in §6.2 and lists zero connections.

## 3. Rules that hold everywhere

1. **The machine never certifies.** Automatic writes create or fill balances only. Review marks, the close, and
   spending are the reader's. (Phase 2 lets the job fill a month's spending amounts too, still without
   certifying anything: [`2026-12-17-spending-from-transactions-design.md`](2026-12-17-spending-from-transactions-design.md) §3.)
2. **Typed figures are never overwritten.** The job writes a month only when that month has no balances at
   all, and fills late readings only into rows it wrote itself and nobody has touched since (§9). Everything
   else is offered in the wizard, never applied.
3. **Closed months are never written.** (Follows from 2; stated because the review digest would flip a closed
   month to "needs review".)
4. **No change to existing tables.** All state is in new tables. `accounts` is a review-digest input and stays
   untouched.
5. **Secrets stay on the server.** Provider keys come from the environment. Access tokens are encrypted in the
   database. Neither is ever sent to the browser, written to a log, or included in the export ZIP.
6. **Real money figures never enter the repository.** Tests, fixtures, docs and commit messages use invented
   figures and names (the repo's standing rule).
7. **Sandbox data never reaches real books.** Outside dev, the Plaid environment is production and nothing else
   (§5.1).
8. **A provider failure is one login's problem.** One login failing never stops the others, the job, or the
   app's boot.
9. **No per-row suggestion chips.** The 2026-08-23 "suggested $X · Apply" chips were removed as not useful.
   Values arrive already filled, with a quiet source mark; the one bulk action is in §12.3.

## 4. Data model

Six new tables, all listed in `services/snapshot.EXCLUDED_TABLES` (not exported, not restored): they describe
this server's links, like `change_log` and `lifecycle_runs`.

**No foreign keys into exported tables.** A restore runs `TRUNCATE … CASCADE` over every exported table, which
would empty any table holding a foreign key into `accounts` or `people`, and with it the Plaid tokens that
cannot be re-issued without spending a slot. References to `accounts.id` and `people.id` are therefore plain
integers, checked in code (§4.7). Foreign keys among the new tables are real.

Model file: `backend/app/models/connections.py`. Vocabulary tuples live beside the models and are validated in
Python (the `rsu_grants.kind` posture), not by CHECK constraints.

### 4.1 `connections` — one login at one institution

| Column | Type | Notes |
|---|---|---|
| `id` | int PK | |
| `provider` | String(16) | `plaid` \| `snaptrade` |
| `environment` | String(12) | `production` \| `sandbox` (SnapTrade is always `production`) |
| `external_id` | String(120) | Plaid `item_id`; SnapTrade authorization id |
| `institution_id` | String(80), null | Plaid `institution_id`; SnapTrade brokerage slug |
| `institution_name` | String(120) | |
| `person_id` | int, null | Whose login. Soft reference to `people.id`; null = joint or not said |
| `status` | String(16) | `active` \| `needs_reconnect` \| `error` \| `removed` |
| `status_detail` | Text, null | One sentence for the reader; never a secret |
| `secret` | Text, null | Fernet token of the Plaid access token; null for SnapTrade and once removed |
| `consent_expires_at` | timestamptz, null | Plaid `consent_expiration_time` |
| `last_synced_at` | timestamptz, null | Last successful read |
| `last_attempt_at` | timestamptz, null | |
| `created_at` | timestamptz | default now |
| `removed_at` | timestamptz, null | |

Unique `(provider, environment, external_id)`. A removed login keeps its row (status `removed`, `secret`
null): the row is the record that a Plaid slot was spent.

### 4.2 `connection_accounts` — one account the provider lists under a login

| Column | Type | Notes |
|---|---|---|
| `id` | int PK | |
| `connection_id` | FK `connections.id` ON DELETE CASCADE | |
| `external_id` | String(120) | Plaid `account_id`; SnapTrade account id |
| `name` | String(160) | |
| `official_name` | String(200), null | |
| `mask` | String(16), null | last digits |
| `kind` | String(24) | provider's type, lowercased: Plaid `depository`/`credit`/`loan`/`investment`/`other`; SnapTrade `investment`/`deposit`/`line_of_credit`/`annuity`/`mortgage`/`stock_plan` |
| `subtype` | String(40), null | |
| `currency` | String(8), null | ISO code as reported |
| `mapping_mode` | String(10) | `unmapped` \| `direct` \| `split` \| `ignored`; default `unmapped` |
| `account_id` | int, null | Soft reference to `accounts.id`; set only in `direct` mode |
| `invert_sign` | bool | Default true for `credit`, `loan`, `line_of_credit`, `mortgage`; else false |
| `is_gone` | bool | The provider stopped listing it; default false |
| `last_balance` | Numeric(14,2), null | Raw provider value, before any sign flip |
| `last_balance_at` | timestamptz, null | |

Unique `(connection_id, external_id)`.

Several external accounts may point at one dashboard account (`direct`); their readings are summed.

### 4.3 `connection_split_members` — the dashboard accounts one plan total is split across

`id`, `connection_account_id` (FK, CASCADE), `account_id` (int, soft), `kind` String(16):
`pre_tax` \| `roth` \| `after_tax` \| `employer_match` \| `none` (no new money, such as a rollover bucket).
Unique `(connection_account_id, account_id)`.

### 4.4 `balance_readings` — one value per external account per product day

`id`, `connection_account_id` (FK, CASCADE), `reading_date` Date (the product day of the fetch),
`balance` Numeric(14,2) (raw), `currency` String(8) null, `fetched_at` timestamptz,
`provider_as_of` timestamptz null. Unique `(connection_account_id, reading_date)`. A later fetch on the same
day replaces the day's row. Rows older than 730 days are deleted by the daily job.

### 4.5 `account_rules` — accounts that follow a rule instead of a feed

`account_id` int PK (soft reference, not autoincrement), `kind` String(16): `carry_forward` \| `monthly_step`,
`amount` Numeric(14,2) null (the signed monthly change for `monthly_step`), `updated_at` timestamptz.

### 4.6 `sync_months` — months the job recorded

`month` Date PK (first of month), `recorded_at` timestamptz, `batch_id` UUID null (the change-log batch),
`filled_at` timestamptz null (last late fill), `reader_saved_at` timestamptz null (the first balances save of
the month that was not the job's own, §9). The row is what stops the job from recreating a month the reader
deleted or undid.

### 4.7 Soft references

`services/connections/books.py` owns them:

- `prune_dangling(db)`: a `direct` mapping whose account is gone becomes `unmapped`; a split member whose
  account is gone is deleted, and a split left with fewer than two members becomes `unmapped`; a rule whose
  account is gone is deleted. Called at the start of every sync and before the overview is read.
- `mapped_account_names(db)` and `relink_after_restore(db, before)`: `apply_restore` reads the names of the
  mapped accounts before its truncate and, after its inserts, keeps each mapping whose id still names an
  account of the same name, re-points it when exactly one restored account has that name, and unmaps it
  otherwise. Same transaction as the restore. A mapping can therefore never land on a different account after
  a restore from another server's snapshot.
- A login's `person_id` is kept the same way (`login_person_names` / `relink_people_after_restore`, and
  `prune_dangling` clears one whose person is gone): the person prices a split's contributions (§8.4), so a
  login must never come out of a restore belonging to whoever now holds its old id. Cleared, the login is
  nobody's until the reader says whose it is.
- Every reader treats a reference to a missing account or person as absent.

### 4.8 `app_settings` rows

| Key | Value | Export | Restore |
|---|---|---|---|
| `connections_auto_record` | `{"value": true}` | exported | restored (a preference) |
| `connections_last_sync` | last run record | exported | preserved (this server's) |
| `connections_sync_runs` | newest 10 run records | exported | preserved (this server's) |

The two run keys join `RESTORE_PRESERVED_SETTINGS`. Run records hold institution names and counts, no balances.

### 4.9 Migration

`backend/alembic/versions/20261217_0100_f12026121701_account_connections.py`, revision `f12026121701`, chained
on `f12026120701`. Creates the six tables; touches nothing else. Downgrade drops them and says in its docstring
that the links and their Plaid slots are lost.

## 5. Configuration and secrets

### 5.1 Settings (`backend/app/config.py`)

| Field | Env | Meaning |
|---|---|---|
| `plaid_client_id` | `PLAID_CLIENT_ID` | |
| `plaid_secret` | `PLAID_SECRET` | Production secret |
| `plaid_sandbox_secret` | `PLAID_SANDBOX_SECRET` | Dev only |
| `plaid_env` | `PLAID_ENV` | `production` \| `sandbox`. Unset: `sandbox` in dev, `production` elsewhere |
| `snaptrade_client_id` | `SNAPTRADE_CLIENT_ID` | |
| `snaptrade_consumer_key` | `SNAPTRADE_CONSUMER_KEY` | |
| `connections_ca_bundle` | `CONNECTIONS_CA_BUNDLE` | Dev only: PEM bundle behind a TLS-intercepting proxy |
| `connections_key` | `CONNECTIONS_KEY` | Optional key material for token encryption; default `SECRET_KEY` |

A blank value is unset (compose passes `${NAME:-}`). The validator refuses to start outside dev with
`PLAID_ENV=sandbox`, and refuses any other value than the two.

`docker-compose.prod.yml` passes `PLAID_CLIENT_ID`, `PLAID_SECRET`, `SNAPTRADE_CLIENT_ID`,
`SNAPTRADE_CONSUMER_KEY`, `CONNECTIONS_KEY` and `PUBLIC_URL`, each `${NAME:-}`: the app boots without them.

Plaid is *configured* when the client id and the secret for the resolved environment are set; SnapTrade when
both of its values are. An unconfigured provider is simply absent: no job work, no errors, and the page says
which variables to add.

### 5.2 Token encryption (`services/connections/crypto.py`)

`cryptography` (new dependency). The Fernet key is HKDF-SHA256 over `connections_key or secret_key`, salt
`b"finance-dashboard"`, info `b"connections-v1"`, 32 bytes, urlsafe-base64. `encrypt(text) -> str`,
`decrypt(token) -> str`; a token that does not decrypt raises `SecretUnreadable`, which the sync reports as
that login's error ("The stored credential cannot be read: the server's key changed") and never as a crash.

README warning (§13.3): changing `SECRET_KEY` without first setting `CONNECTIONS_KEY` to the old value makes
every Plaid token unreadable, and re-linking spends lifetime slots.

### 5.3 What leaves the server

- To Plaid: client id, secret, access tokens, `client_name` `"Finance Dashboard"`, `client_user_id`
  `"household"`. No name, email or address is sent by the dashboard. The reader types bank credentials into
  Plaid's own window; the dashboard never sees them.
- To SnapTrade: client id, signed requests. Brokerage credentials go into SnapTrade's portal.
- To the browser: link tokens (short-lived, single use), the portal URL, institution and account names, masks,
  balances, statuses. Never an access token, a provider secret, or a ciphertext.
- Logs: provider error codes and messages only. Never a request body, header, token or balance.

## 6. Provider clients

Package `backend/app/services/connections/providers/`. Clients take their keys and an optional
`httpx.AsyncBaseTransport` in the constructor (tests pass `httpx.MockTransport`); they read no global settings.
`services/connections/factory.py` builds them from `settings` and honours a module-level `TRANSPORT_OVERRIDE`
(the assistant's pattern). Timeout 30 s; `verify` is the CA bundle path when set.

### 6.1 Shared types (`providers/base.py`)

```python
@dataclass(frozen=True)
class ProviderAccount:
    external_id: str
    name: str
    official_name: str | None
    mask: str | None
    kind: str                 # lowercased provider type
    subtype: str | None
    currency: str | None
    balance: Decimal | None   # raw; None when the provider reports none
    as_of: datetime | None

@dataclass(frozen=True)
class ProviderLogin:          # one login as the provider describes it now
    external_id: str
    institution_id: str | None
    institution_name: str
    needs_reconnect: bool
    detail: str | None
    consent_expires_at: datetime | None
    accounts: tuple[ProviderAccount, ...]
    broken: bool = False                 # an error state signing in again does not mend: listed, not read
    refreshed_at: datetime | None = None  # when the provider last refreshed the login; None = not said

class ProviderError(Exception):        # .code, .message (reader-safe), .status
class ReconnectRequired(ProviderError)  # the reader must sign in again
class ProviderUnavailable(ProviderError)  # network, timeout, 5xx, rate limit: try again later
```

Money parses through `Decimal(str(value))`, quantized to cents half-up; a non-finite or unparseable number is
`None`, never zero.

### 6.2 Plaid (`providers/plaid.py`)

Base URL `https://production.plaid.com` or `https://sandbox.plaid.com`. Every call is a JSON POST carrying
`client_id` and `secret` in the body. Errors arrive as HTTP 400-class bodies
`{error_type, error_code, error_message, display_message, request_id}`.

| Method | Call | Notes |
|---|---|---|
| `create_link_token(mode, access_token=None)` | `/link/token/create` | See below. Returns `(link_token, expiration)` |
| `exchange(public_token)` | `/item/public_token/exchange` | Returns `(access_token, item_id)` |
| `fetch(access_token)` | `/accounts/get` | Returns `ProviderLogin` |
| `remove(access_token)` | `/item/remove` | |
| `sandbox_public_token(institution_id, products)` | `/sandbox/public_token/create` | Sandbox only |
| `sandbox_reset_login(access_token)` | `/sandbox/item/reset_login` | Sandbox only |

Link token bodies (all with `client_name: "Finance Dashboard"`, `language: "en"`, `country_codes: ["US"]`,
`user: {client_user_id: "household"}`):

- `bank`: `products: ["transactions"]`, `optional_products: ["investments", "liabilities"]`,
  `transactions: {days_requested: 730}`. Transactions keeps the cached balance refreshing daily, and 730 days
  can only be asked for when the Item is created: asking now keeps the later spending phase from needing a new
  login, which would cost a slot.
- `investment`: `products: ["investments"]`, `optional_products: ["transactions", "liabilities"]`,
  `transactions: {days_requested: 730}`.
- `update`: `access_token` set, no `products`. After Link succeeds in update mode there is nothing to exchange;
  the access token is unchanged.

No `redirect_uri` and no `webhook`: desktop web runs OAuth in a popup (Plaid docs: "OAuth flows will function
properly on web even if you don't set up a redirect URI"), and the daily read stands in for webhooks. Linking
from a phone browser is not supported in this version; the page says to use a desktop browser.

`fetch` mapping: `balance` is `balances.current`; when that is null a *depository* account falls back to
`balances.available`, and every other kind has no balance (a card's `available` is its unused credit and a
brokerage account's its withdrawable cash, not the balance); `currency` is `iso_currency_code` or
`unofficial_currency_code`; `kind` is `type`; `consent_expires_at` and the institution come from the
response's `item`. `item.error` with code `ITEM_LOGIN_REQUIRED` marks `needs_reconnect`; any other code marks
the login `broken`, except `PENDING_EXPIRATION` and `PENDING_DISCONNECT`, which warn about a login Plaid is
still refreshing. For a login that is neither, `fetch` also asks `/item/get` (free) and reports
`refreshed_at`: the later `last_successful_update` of `status.transactions` and `status.investments`, or
`None` when Plaid reports neither. `/accounts/get` answers 200 with the balances of Plaid's last refresh
however old they are, so this is the only way to tell a reading from a leftover.

Error mapping: `ITEM_LOGIN_REQUIRED`, `PENDING_EXPIRATION`, `PENDING_DISCONNECT`, `INVALID_ACCESS_TOKEN`,
`ITEM_NOT_FOUND`, `ACCESS_NOT_GRANTED`, `USER_PERMISSION_REVOKED` → `ReconnectRequired`. HTTP 5xx, 429,
timeouts, connection errors, `INSTITUTION_DOWN`, `INSTITUTION_NOT_RESPONDING`, `RATE_LIMIT_EXCEEDED`,
`INTERNAL_SERVER_ERROR` → `ProviderUnavailable`. Anything else → `ProviderError`. The reader-safe message is
Plaid's `display_message` when present, else a sentence built from the code; `error_message` is not shown (it
can quote request details).

Plaid reports credit and loan balances as positive amounts owed; the dashboard stores liabilities negative,
which is what `invert_sign` (§4.2) is for.

### 6.3 SnapTrade (`providers/snaptrade.py`)

Base URL `https://api.snaptrade.com`, root paths (the `/api/v1` prefix is legacy). Personal keys have one
implicit user: no `registerUser`, no `userId`, no `userSecret`.

Signing, verified live on 2026-12-17:

```python
query = f"clientId={client_id}&timestamp={int(time.time())}"       # this order, exactly as sent
payload = {"content": body_or_None, "path": path, "query": query}
message = json.dumps(payload, separators=(",", ":"), sort_keys=True)
signature = base64.b64encode(hmac.new(consumer_key.encode(), message.encode(), hashlib.sha256).digest()).decode()
# request: f"{BASE}{path}?{query}", header "Signature": signature, JSON body when there is one
```

| Method | Call | Notes |
|---|---|---|
| `portal_url(custom_redirect, reconnect=None)` | `POST /snapTrade/login` body `{connectionType: "read", immediateRedirect: true, customRedirect, connectionPortalVersion: "v4", reconnect?}` | Returns `redirectURI` (valid 5 minutes) |
| `logins()` | `GET /authorizations` then `GET /accounts/all` | Returns `list[ProviderLogin]` |
| `remove(connection_id)` | `DELETE /connection/{id}` | |

`logins` mapping: an authorization gives `external_id` (`id`), institution (`brokerage.name`, `brokerage.slug`),
`needs_reconnect` (`disabled`). `GET /accounts/all` answers `{"results": [...]}`; each result joins its login by
`connection_id` and gives `external_id` (`id`), `name` (`display_name`, else `raw_type`, else "Account"),
`mask` (`masked_account_number`), `kind`, `subtype` (`raw_type`), `balance` (`net_value.amount`), `currency`
(`net_value.currency`, a string or an object with `code`), `as_of` (the newest timestamp found under
`sync_status.balances`, else under `sync_status.holdings`, else `None`). Where an account lacks the newer
field, the older shape's name for the same fact is read instead: `brokerage_authorization` for the login id,
`name` for the name, `balance.total` for the total. The older shape's full account `number` is never read.
The old `GET /accounts` is retired and is not used.

Parsing is defensive: every field is optional, an account without an id is skipped, and an unexpected shape is
a `ProviderError` for that login, not a crash. The first live account object's *key names* (never values) are
logged at INFO once per process, so a field that turns out to be named differently can be found from the log.

Errors: body `{detail, status_code, code}`. 401/403 → `ProviderError` ("SnapTrade refused the API key"); 429,
5xx, timeouts → `ProviderUnavailable`. A login needing the reader is signalled by `disabled`, not an error.

## 7. Sync

`services/connections/sync.py`: `run_sync(db, *, trigger, actor=None, wait=False) -> dict` (the run record).

1. One at a time: a module-level `asyncio.Lock`; a second caller gets `SyncBusy` (HTTP 409). The app runs one
   process, which is also what the in-process scheduler assumes. The scheduled job passes `wait=True` and
   takes its turn instead: refused, it would not run again until tomorrow, and on the 1st the month's record
   with it. Every other read of a login (the first read after an exchange, `refresh`, the reconcile) holds
   the same lock, waiting for it, so two reads never apply one login at once.
2. `prune_dangling(db)`.
3. **Plaid**, when configured: for each login of the resolved environment whose status is not `removed`:
   decrypt, `fetch`, apply. `ReconnectRequired` → `needs_reconnect` with the provider's sentence;
   `ProviderUnavailable` → the status is left as it was and the run records the miss; any other error →
   `error` with a sentence. A login of the other environment (a sandbox login on a production server) is
   skipped and reported.
4. **SnapTrade**, when configured: one `logins()` call. A login the dashboard has not seen is created
   (`person_id` null). A known login is applied. A known, un-removed login the provider no longer lists becomes
   `needs_reconnect` ("SnapTrade no longer lists this connection"). A login listed twice in one answer is
   applied once.
5. *Apply* a `ProviderLogin`: update institution, consent expiry, status (`active`, or `needs_reconnect` when
   the provider says so), `last_synced_at`; upsert each account (a new one arrives `unmapped`, with its default
   `invert_sign`); mark accounts the provider no longer lists `is_gone` and clear the mark when they return;
   write today's reading for every account with a balance; refresh `last_balance`. A login the provider says
   needs signing in again is listed but not read: its accounts are upserted, but no reading is written and
   `last_synced_at` does not move, because the balances a provider still answers for it are from before it
   lost access. Its line in the run record is not ok and carries the sentence. The same holds for a login the
   provider reports `broken` (status `error`). A balance the provider last refreshed more than 3 days ago (the
   account's `as_of`, else the login's `refreshed_at`; unknown counts as fresh) is not written either: dated
   today it would be recorded on the 1st as read that day. A login that lists accounts but yields no reading
   at all (every balance missing or stale) becomes `error` with a sentence saying which, and is not ok in
   the run record; one with no accounts at all stays `active`.
6. Each login commits on its own, so one failure loses nothing already read.
7. Delete readings older than 730 days.
8. Automatic recording (§9), when enabled.
9. Store the run record (§4.8): `{at, trigger, ok, duration_ms, connections: [{connection_id, provider,
   institution_name, ok, accounts, error}], month: {month, action, detail, batch_id} | null, error}`. `ok` is
   true when every attempted login read. A run with no provider configured and no logins stores nothing.

The product day (`clock.product_today()`) dates every reading.

Scheduler (`services/scheduler.py`): job `connections_sync`, cron `0 6 * * *` in the product zone (before the
market opens, so brokerage values are the prior close), `coalesce`, `max_instances=1`, `misfire_grace_time`
3600, and the same boot catch-up as the price refresh, keyed on `connections_last_sync.at`. The job is always
added when the scheduler runs; with nothing configured it does nothing.

## 8. The month proposal

`services/connections/proposal.py` (pure) answers: for month M, what would each account's balance be, and
where from? Both the recorder and the wizard read it.

### 8.1 Which reading counts for a month

The earliest reading dated within M's first ten days (`READING_WINDOW_DAYS = 10`: the 1st through the 10th).
A month whose window holds no reading for an account has no synced value for it. Ten days matches how the
books have been kept (recent snapshots were recorded between the 2nd and the 10th).

### 8.2 One row per active account that is not a derived parent

In order, first match wins:

1. **synced**: at least one external account points at it (`direct`, on a login that is not removed). The
   value is the sum of their readings for M, each negated when `invert_sign` is set. If any of them has no
   reading in the window, or reports a currency other than USD, the row is not synced and carries a note
   ("No reading yet from {institution}", "{institution} reports {currency}, not US dollars"). The
   missing-reading note is said only while a reading may still arrive, from the 1st to the 10th of M: on a
   month already past, a month to come, or any month from before the account was linked, the row falls
   through without it. A split's missing reading follows the same rule.
2. **estimated**: it is a member of a split whose external account has a reading for M (§8.3).
3. **rule**: it has a rule and last month has a value for it. `carry_forward` → last month's value;
   `monthly_step` → last month's value plus `amount`.
4. **carried**: last month has a value for it → that value.
5. **none**: no value. The row is left out of an automatic write and stays empty in the wizard.

A split member whose split has a usable reading and still no estimate (§8.3: nothing to grow from, or
figures no split can honour) carries "The {institution} total could not be split across its accounts this
month" on whatever source it falls to, whatever the day.

"Last month" is the snapshot for M−1 exactly, as in the wizard. Derived parents are never proposed: the server
derives them from their components on every write. A derived parent is an account with at least one **active**
component (flagged and linked). The proposal carries no row for an inactive account, so a parent whose
components are all retired derives from nothing in a write built from it; the wizard gives such a parent a box
of its own, and here it is proposed, mapped (§10.3) and listed (§10.1) like any other account.

Each row: `account_id`, `source`, `value`, `reading_date`, `label` (institution names, or the rule in words),
`note`.

### 8.3 Estimating a split (`services/connections/split.py`, pure)

A 401(k) plan arrives as one total T; the dashboard keeps it by source. For members i with last month's value
`prev_i` and this period's contribution `c_i` (§8.4), with P = Σprev and C = Σc:

- P > 0 and T ≥ C: `g = (T − C) / P`, `est_i = prev_i × g + c_i`. Old money grows at the plan's rate; new
  money lands in its own source.
- otherwise, P + C > 0: `est_i = T × (prev_i + c_i) / (P + C)`.
- otherwise, or when T or any `prev_i` is negative, or last month has no snapshot: no estimate; the members
  fall through to rule, carried or none.

Each `est_i` is rounded to cents half-up and the rounding remainder goes to the largest member (lowest account
id on a tie), so the members always sum to T exactly.

### 8.4 Contributions (`services/connections/contributions.py`, pure)

For one person, between two days (after `start`, through `end`): `start` is last month's snapshot's
`recorded_on` (its month's 1st when null), `end` is the reading's date.

- Paydays: `business_days.semi_monthly_paydays` when the profile in force pays 24 times a year; any other
  cadence is prorated by days (`annual × days / 365`).
- A payday is priced by the profile in force on it; a payday on or before the person's earliest profile credits
  nothing (the pace walk's rule).
- `pre_tax` = traditional %, `roth` = Roth %, `after_tax` = after-tax %, each of the check's gross.
- Elective deferrals (traditional + Roth) stop at the year's 402(g) limit when one is on file
  (`contribution_limits`), split between the two in proportion to their rates.
- `employer_match` = `limit_check.employer_match` on year-to-date elective deferrals at `end`, minus the same
  at `start`; a window that crosses New Year adds the two years' parts.
- The person is the member account's `person_id`, else the login's. No person or no profile → zero
  contributions, which reduces §8.3 to pure proportional growth.

These are stated estimates, like every paycheck-derived figure in the app.

## 9. Automatic recording

`services/connections/recorder.py`, run at the end of each sync when `connections_auto_record` is true (the
default). M is the product day's month. Nothing here runs after the 10th of M.

**Record** when all hold: M has no balances snapshot; `sync_months` has no row for M; the proposal has at least
one synced or estimated row. Then, under `lock_review_inputs`, through `month_writes.write_balances` and a
`ChangeBatch(source="scheduler")`:

- every proposal row with a value is written;
- `recorded_on` is the latest reading date used;
- the batch label reads `Recorded Jan 2027 balances automatically — 29 synced, 7 estimated, 2 by rule, 3
  carried`;
- a `sync_months` row is written in the same transaction.

**Fill late readings** when all hold: `sync_months` has a row for M; M still has its snapshot; nobody but the
job has written to M since (no `change_log` row for M after `recorded_at` from a source other than
`scheduler`, and no import or restore summary row after it). Then each account whose stored value still equals
last month's value (or that has no stored value) and whose proposal is now synced or estimated with a different
value is written, labelled `Filled 3 late balances for Jan 2027 from linked accounts`, and `filled_at` is set.

**Never**: when a snapshot exists that the job did not write; when the month's marker exists but the snapshot is
gone (deleted or undone); for any month but the current one; for a future month. The month's review row is
read as well as the change log: a closed month is never recorded, and a month with any review row is never
filled. Nor does it rest on the log for a save that changes nothing, which logs nothing:
`month_writes.write_balances` sets the marker's `reader_saved_at` on the first balances save of M whose batch
source is not `scheduler`, changed figures or not, and a month that carries it is never filled.

`scheduler` joins `changelog.UNDOABLE_SOURCES`, so an automatic recording can be undone from Activity like a
typed save. The undo is a non-scheduler write to M, so the job leaves the month alone afterwards.

Early balances are untouched: a month the reader recorded before its 1st already has a snapshot, so the job
writes nothing and the wizard's existing "Confirm" path stands, with §12.3's offer beside it.

## 10. HTTP contract

Router `backend/app/api/connections.py`, prefix `/api/v1/connections`, every route behind `get_current_user`.
Money is a decimal string, dates ISO, timestamps ISO with offset. Errors are `{"detail": "<sentence>"}` unless
a code is named, in which case `{"detail": {"code": "...", "message": "..."}}`.

### 10.1 `GET /connections`

```json
{
  "providers": {
    "plaid": {"configured": true, "environment": "production", "items_used": 3, "items_limit": 10,
              "missing": []},
    "snaptrade": {"configured": false, "missing": ["SNAPTRADE_CLIENT_ID", "SNAPTRADE_CONSUMER_KEY"]}
  },
  "auto_record": true,
  "connections": [
    {"id": 1, "provider": "plaid", "environment": "production", "institution_name": "Example Bank",
     "person_id": 1, "status": "active", "status_detail": null, "consent_expires_at": null,
     "last_synced_at": "2027-01-01T14:00:03+00:00", "created_at": "2026-12-18T02:11:00+00:00",
     "accounts": [
       {"id": 7, "name": "Everyday Checking", "official_name": null, "mask": "1234", "kind": "depository",
        "subtype": "checking", "currency": "USD", "is_gone": false, "last_balance": "1500.25",
        "last_balance_at": "2027-01-01T14:00:03+00:00",
        "mapping": {"mode": "direct", "account_id": 12, "invert_sign": false, "members": []}}
     ]}
  ],
  "coverage": [
    {"account_id": 12, "mechanism": "synced", "detail": "Example Bank", "rule": null},
    {"account_id": 31, "mechanism": "derived", "detail": "Sum of its components", "rule": null},
    {"account_id": 40, "mechanism": "rule", "detail": "Changes by -50.00 each month",
     "rule": {"kind": "monthly_step", "amount": "-50.00"}}
  ],
  "counts": {"accounts": 38, "synced": 27, "estimated": 7, "rule": 2, "manual": 2},
  "last_run": null,
  "runs": [],
  "next_run_at": "2027-01-02T14:00:00+00:00",
  "scheduler_running": true,
  "attention": ["Example Bank needs you to sign in again"]
}
```

- `items_used` counts Plaid logins of environment `production` ever created here, removed ones included.
  `items_limit` is 10.
- `connections` omits removed logins. `coverage` lists every active account in the accounts' own order;
  `mechanism` is `synced` \| `estimated` \| `rule` \| `manual` \| `derived`. `counts.accounts` leaves derived
  parents out.
- `last_run` and `runs` are §7's run records, newest first.
- `attention` is what needs the reader, one sentence each (§13.1's list, built by
  `services/connections/attention.py`); empty when nothing does.

`GET /connections/attention` answers `{"count": n}`, the length of that list, for the sidebar's mark (§11.7):
one small read on every page instead of the whole overview.

### 10.2 Linking and logins

| Route | Body | Answer |
|---|---|---|
| `POST /connections/plaid/link-token` | `{"mode": "bank" \| "investment" \| "update", "connection_id": int?}` | `{"link_token", "expiration"}`. 409 `plaid_not_configured`; 409 `plaid_limit_reached` for a new login at the limit; `update` needs a `connection_id` (422 without one) that names a Plaid login (404 otherwise) |
| `POST /connections/plaid/exchange` | `{"public_token", "institution_id": str?, "institution_name": str?, "person_id": int?, "confirm_duplicate": false}` | 201, the login as in §10.1. 409 `duplicate_institution` (with `connection_id`) when a login at that institution exists and `confirm_duplicate` is false |
| `POST /connections/snaptrade/portal` | `{"return_url", "connection_id": int?}` | `{"redirect_uri"}`. 409 `snaptrade_not_configured`; 422 when `return_url` is not an http(s) URL on one of the server's own origins (`CORS_ORIGINS`, `PUBLIC_URL`) |
| `POST /connections/snaptrade/reconcile` | none | `{"added": 1, "connections": [...]}`: reads SnapTrade's logins now and applies them |
| `POST /connections/{id}/refresh` | none | The login, re-read now. Used after a reconnect |
| `PATCH /connections/{id}` | `{"person_id": int \| null}` | The login. 422 for an unknown person |
| `DELETE /connections/{id}` | none | 204. Tells the provider to drop the login, then keeps the row as `removed` with its mappings cleared. If the provider cannot be reached the login is kept and the answer is 502. A SnapTrade 404 is believed only after its listing is read again: still listed, the login is kept and the answer is 502 `provider_error` |
| `POST /connections/sync` | none | The run record. 409 `sync_busy`. Limited to 6 a minute |
| `PUT /connections/settings` | `{"auto_record": bool}` | `{"auto_record": bool}` |

**The exchange saves the token first.** Once Plaid has answered the exchange, the login row and its encrypted
token are committed before anything else is asked of Plaid. The first read follows; if it fails the login is
still saved, with status `error`, and the answer is still 201. A token that exists only in memory is a slot
lost.

The duplicate check runs before the exchange, so declining it creates no access token. Plaid counts a login
against the Trial limit when its access token is created, that is at the exchange, not when its own window
reports success: a sign-in that is never exchanged spends nothing.

**The exchange can be repeated.** The browser offers to save again when the save fails after a successful
sign-in (a second sign-in could spend a second login). The server remembers, in memory only, a SHA-256 of the
last few public tokens it exchanged and the login each produced: a repeat with the same public token answers
201 with that login and asks nothing of Plaid. The public token itself is never kept.

**One exchange at a time, and a token Plaid has issued is never dropped.** The whole route, from the repeat
check to the saved row, runs under one lock, so two requests carrying one public token cannot both reach
Plaid. Between Plaid's answer and the commit the access token is held, encrypted and in memory only, under
the same SHA-256: if the save fails there (the database is briefly away), the repeat finishes the save with
the held token instead of asking Plaid to exchange a public token it has already spent. The held token is
dropped once the row is committed. A restart in that window still loses it; nothing short of writing the
token down first could close that, and the row is the first thing written.

**Ids and months are bounded.** A path id outside 1…2^31−1 and a month outside 2000…2200 answer 422, never a
database error.

**The return address is one of the server's own.** `return_url` is refused (422) unless, parsed, it is an
http(s) URL whose origin is exactly one of the server's own origins; a backslash, whitespace or a control
character anywhere, userinfo (`@`) in the host part, and port 0 are refused before any comparison.

**A provider's failure is coded.** Every route that reaches a provider answers its failure as
`{"detail": {"code", "message"}}` with a sentence written for the reader, and the browser shows that sentence:

- 502 `provider_unavailable`: the provider could not be reached, timed out or is rate limiting. Nothing changed.
- 502 `provider_error`: the provider answered with a refusal (for example a public token it does not accept).
- A login that needs signing in again is not a failure of `refresh`: the login is answered with status
  `needs_reconnect`.

Run triggers (§7) are `scheduled` (the daily job), `catch_up` (the boot catch-up) and `manual` (**Read
balances now**).

### 10.3 Mapping and rules

`PUT /connections/accounts/{id}/mapping`

```json
{"mode": "direct", "account_id": 12, "invert_sign": false}
{"mode": "split", "invert_sign": false, "members": [{"account_id": 33, "kind": "pre_tax"},
                                                     {"account_id": 34, "kind": "employer_match"}]}
{"mode": "ignored"}
{"mode": "unmapped"}
```

Answers the external account as in §10.1. 422, each with its own sentence, when: the account is unknown; the
target is a derived parent ("… is the sum of its components: link the components instead"); `direct` targets a
split member, or a split member is already a direct target or a member of another split; a split has fewer
than two members or names one twice; a kind is unknown. Changing mode clears what the old mode held.
`invert_sign` omitted keeps the stored flag.

`PUT /connections/rules/{account_id}` body `{"kind": "carry_forward"}` or
`{"kind": "monthly_step", "amount": "-50.00"}` → `{"account_id", "kind", "amount"}`. 422 for an unknown account,
a derived parent, a step of zero or without an amount, or an amount on `carry_forward`.
`DELETE /connections/rules/{account_id}` → 204 (also when no rule exists).

### 10.4 `GET /connections/months/{month}`

```json
{
  "month": "2027-01-01",
  "active": true,
  "recorded_automatically": true,
  "window_end": "2027-01-10",
  "rows": [
    {"account_id": 12, "source": "synced", "value": "1500.25", "reading_date": "2027-01-01",
     "label": "Example Bank", "note": null, "stored": "1500.25"},
    {"account_id": 33, "source": "estimated", "value": "81234.10", "reading_date": "2027-01-01",
     "label": "Example Plan", "note": null, "stored": "81234.10"},
    {"account_id": 40, "source": "rule", "value": "17950.00", "reading_date": null,
     "label": "Changes by -50.00 each month", "note": null, "stored": null},
    {"account_id": 21, "source": "carried", "value": "0.00", "reading_date": null, "label": null,
     "note": "No reading yet from Example Brokerage", "stored": "0.00"}
  ],
  "summary": {"synced": 29, "estimated": 7, "rule": 2, "carried": 3, "none": 0, "differs": 0}
}
```

- `active` is false when nothing is linked and no rule exists; the wizard then shows nothing new.
- `stored` is the month's stored balance for the account, null when none.
- `summary.differs` counts rows whose source is synced, estimated or rule, that have a stored value, and whose
  stored value is not `value`.
- 422 for a day that is not a 1st. Read-only.

## 11. The Connections page

A page of its own, **Connections** (`/connections`), in the sidebar between Guide and Settings. Component
`src/pages/ConnectionsPage.tsx` with its parts under `src/components/settings/connections/`; client
`src/api/connections.ts`. It stands in the shared page frame: a title row that holds the page's actions, one
sentence under it, then three cards in a column — **Logins**, **How each account updates**, **Recording** —
with dialogs from the shared dialog primitives and row actions in the row kebab.

> It first shipped as a card under Settings › Integrations and moved here the same day: a thing looked at
> every month, and the place a login that needs a new sign-in is fixed, was two levels down among
> set-and-forget settings. The old addresses (`/settings#connections`,
> `/settings?section=integrations#connections`) redirect to the page.

### 11.1 Title row

The title row holds **Read balances now** (`POST /connections/sync`; busy state; the result as a toast: "Read 9
logins" or "Read 8 of 9 logins: Example Bank needs you to sign in again"), **Add a login**, and a kebab with
**Check for new logins** when SnapTrade is set up. Under it, one sentence: "36 of 38 accounts update on their
own. Last read today at 6:00 AM; next read tomorrow at 6:00 AM." (the count is synced + estimated + rule, of
`counts.accounts`). With nothing configured there are no actions, and a card says "Not set up on this server"
with the variable names from `providers.*.missing` and a link to the guide.

When `attention` is not empty, a **Needs attention** notice comes first on the page and lists each sentence.
It is the same list Data health reads (§13.1) and the sidebar counts (§11.7), so the three never disagree.

### 11.2 Logins

A list, one row per login: institution; a provider tag ("Plaid" / "SnapTrade"); whose login (a select of the
household's people plus "Joint"; saved on change); status ("Reading daily", "Needs you to sign in again",
"Could not be read" with the sentence, and "Consent ends {date}" when it ends within 30 days); "Last read
{time}". Actions: **Reconnect** (only when it needs it, and always in the kebab), **Remove** in the kebab with
a confirmation that says, for Plaid, "Removing does not give the login back: Plaid counts it for good."

Under each login, its accounts: name and mask, type, the last value read and when, and one control,
**Fills**:

- a select: "Nothing yet", "Ignore this account", each dashboard account that may be a target (grouped as the
  accounts roster groups them, derived parents left out), and "Split across accounts…";
- a "Stored as negative" checkbox, shown for a linked account, preset from §4.2;
- "Split across accounts…" opens a dialog: rows of dashboard account + what goes in ("Traditional
  contributions", "Roth contributions", "After-tax contributions", "Employer match", "No new money"), at
  least two rows, with one sentence saying the split is an estimate from the plan total and the paycheck.

A newly linked login opens with its accounts on "Nothing yet" and a line: "Choose what each account fills."
Where an external account's name and mask match a dashboard account's name closely, nothing is preselected:
the reader chooses. (A wrong guess here writes money into the wrong row.)

An account the provider stopped listing shows "No longer listed" and keeps its control.

### 11.3 Add a login

**Add a login** opens a dialog with three choices and whose login it is:

- "A bank or credit card" (Plaid): "Uses 1 of your 10 lifetime Plaid logins. 7 left."
- "An investment account that SnapTrade lacks" (Plaid): the same sentence.
- "A brokerage or retirement plan" (SnapTrade): "Does not use a Plaid login. Reconnects every few weeks."

A provider that is not configured is shown disabled with why. At the Plaid limit the two Plaid choices are
disabled with "All 10 lifetime Plaid logins are used." While a Plaid choice is picked the dialog names the
institutions that already have a Plaid login and points to Reconnect, so a lapsed login is not linked a second
time by mistake.

Plaid flow (`src/components/settings/connections/plaidLink.ts`): ask for a link token; load
`https://cdn.plaid.com/link/v2/stable/link-initialize.js` once (never bundled); `Plaid.create({token,
onSuccess, onExit})`, `open()`; on success the sign-in is **held** and posted (below); on exit without success
nothing is saved and nothing is used, and an error Plaid ended the window with is said ("Plaid closed without
linking: …"; a plain close is silent). The handler is destroyed afterwards. A script that fails to load says
so and offers Retry.

**A held sign-in** (`pendingSignIn.ts`, `PendingSignInNotice.tsx`). From Link's success until the server has
saved it, the public token is the only way to save that sign-in, so it is kept in a module-level store (it
outlives the page being left and another being opened; never in storage, the URL or a log; a
`beforeunload` guard stands while it is held) and shown in a standing region above the logins, "Sign-in not
saved yet". Nothing but the reader's explicit **Discard this sign-in** (confirmed: "Plaid counts a login only
once it is saved, so discarding uses nothing. To link it later you would sign in again.") lets it go: not
Escape, an outside press or a toast timing out. Its states:

- saving: "Saving your {institution} login…";
- failed (anything but a duplicate): the reason, **Try saving again** (the same body; the server's repeat rule
  in §10.2 makes it safe) and Discard;
- duplicate (`409 duplicate_institution`): "You signed in at {institution}, where you already have a login.
  Saving it uses another of your 10 Plaid logins. Discarding it uses nothing.", **Save it as another login**
  (posts again with `confirm_duplicate`) and Discard.

After every failed post the overview is read again: a new Plaid login at that institution that was not there at
sign-in is this sign-in, saved after all (the answer was lost, not the save), and the region clears. **Add a
login** is quiet while a sign-in is held. The calls that wait on a provider (exchange, reconcile, refresh,
remove, read now) are given 120 s, not the client's 15 s, and nginx waits 130 s on the API; a read or a remove
that fails or times out re-reads the page, since the server may have finished the work.

SnapTrade flow: ask for the portal URL with `return_url` `${window.location.origin}/connections`; the address
that comes back must be `https:` or the page does not go there; set `sessionStorage["connections:returning"]`
to `{kind: "add" | "reconnect", connection_id?, at}` (a word, a login's id and a time; no token, no address);
`window.location.assign(redirect_uri)`. Back on the Connections page, the page takes the flag as it mounts (one
older than 30 minutes, or in a shape it does not know, is cleared and ignored), calls
`POST /connections/snaptrade/reconcile` and says what arrived; back from a reconnect it says how that login
now stands. **Check for new logins** in the title row's kebab does the same by hand, for a portal closed
without returning.

Reconnect: Plaid → a link token in `update` mode, Link, then `POST /connections/{id}/refresh`; SnapTrade → the
portal with `connection_id`, then reconcile. "{name} is reading again" is said only when the read after the
sign-in comes back `active`; otherwise what still needs attention is said, and the page is re-read on every
path.

The page reads the overview, the roster and the household afresh on every visit, so an account or a person
added in Settings (or an import, or a restore) is a target or an owner the next time it opens.

### 11.4 How each account updates

A table of every active dashboard account (`coverage`), in the roster's order and grouping: the account, and
its mechanism in words: "Example Bank" (synced), "Estimated from Example Plan" (estimated), "Stays the same"
or "Changes by −$50.00 each month" (rule), "Sum of its components" (derived), "Typed each month" (manual).
A manual or rule row has a kebab: "Keep it the same each month", "Change it by an amount each month…" (a small
dialog with a signed amount), "Type it each month" (deletes the rule). This table is the answer to "is
everything covered": its head repeats the count.

### 11.5 Recording

A switch: "Record each month's balances on the 1st" (`auto_record`), with the sentence: "The dashboard fills
in what it read and carries the rest forward. You still review and confirm the month. It never changes a month
you have typed in or closed."

### 11.6 Recent reads

A disclosure listing `runs`: when, what started it, how many logins read, what failed and why, and what it did
to the month.

### 11.7 Elsewhere in the app

- **The sidebar.** Connections is a nav item (and so a command palette entry and a route the preferences
  accept). It carries the sidebar's existing count mark, in the tone Taxes uses for "differs": the number of
  `attention` sentences, plus one for a Plaid sign-in this tab holds unsaved (§11.3). The shell reads
  `GET /connections/attention` after first paint and again after any write to a login; the page writes the
  count from every overview it reads, so the mark and the notice are one answer. Zero draws nothing.
- **Settings.** Integrations is back to its three items. The page's old addresses redirect (§11).
- **The guide.** The Pages chapter has a **Connections** card between Calendar and Settings: what needs you,
  how to add a login, what each account fills, rules, reconnecting, recording, what the marks mean and what
  stays manual.

## 12. Monthly update

Client `src/api/monthProposal.ts`. The wizard reads `GET /connections/months/{month}` after its own load. A
failed or inactive proposal changes nothing: the wizard behaves exactly as today.

### 12.1 Prefill

A month with no balances snapshot is seeded, row by row, from the proposal's value where the source is synced,
estimated or rule, and from last month's value otherwise (today's behaviour). A restored draft still wins over
the seed: its boxes are not set, but the seed beneath it is the proposal's, so discarding the draft lands on the
readings. A month that has a snapshot is seeded from its stored values, as today. On a month with no snapshot the
Balances step's Save stays quiet while the first proposal is on its way and comes back the moment it settles,
answered or failed (the request's own timeout bounds the wait). After every balances save the wizard reads the
proposal again, so the marks and Use the readings compare against what is now stored.

### 12.2 Source marks

A quiet mark beside the account name, shown only while the row's amount equals the proposal's value:

| Source | Mark | Accessible text |
|---|---|---|
| synced | "Read Jan 1" | "Read from Example Bank on Jan 1" |
| estimated | "Estimated" | "Estimated from the Example Plan total read Jan 1" |
| rule | "By rule" | the rule in words |

Typing a different amount removes the mark at once; typing the same amount back restores it. A row with a
`note` and no mark shows the note in the same place ("No reading yet from Example Brokerage"), so a carried
row that was expected to be read is visible. Colour never carries the meaning alone; the mark is text.

### 12.3 Summary and the one bulk action

Above the table, one line when the proposal is active: "29 read from your accounts, 7 estimated, 2 by rule, 3
carried from Dec 1." It is shown only where it describes the figures: on a month with no snapshot yet (its boxes
were seeded from the proposal) or on one the job recorded (`recorded_automatically`), never over a month whose
stored figures the reader typed. When the month has a snapshot and `summary.differs` is above zero: "5 accounts have a
newer reading than what is entered." and **Use the readings**. It fills those rows' boxes (a draft, exactly as
if typed: dirty state, derived parents, Δ column and the save all behave as for typing) and saves nothing by
itself. Only synced and estimated rows are offered: a rule seeds a month that has no figure yet and never
argues with a stored one. A closed month offers nothing, because its figures were confirmed.

When the job recorded the month (`recorded_automatically`) and the month is not closed, the step says so
once: "Recorded automatically on Jan 1. It counts as reviewed only once you choose Save and close January on the
Review step." (It names the Review step's close, the action that marks the month reviewed, so it stays true after
the reader edits a figure.)

### 12.4 What does not change

The save, the revision check, drafts, early balances, the close, the Δ column, paste, and every existing
sentence. The marks and the line are additions; no existing control moves.

## 13. Operations

### 13.1 Data health

A new check `connections` in `services/health_checks.py`: ok with no logins; warn when a login needs a
reconnect or could not be read, when consent ends within 14 days, or when the newest successful read of any
login is older than 72 hours. Two more that no login's own state shows: an external account that fills a
dashboard account (`direct` or `split`) and that its working login has stopped listing ("{institution} no
longer lists {account}, which fills a dashboard account"), and a newest run record that carries an `error`
("The last read did not finish"). Its fix links to the Connections page. The sentences are built in one
place, `services/connections/attention.py`, which the overview's `attention` and `GET /connections/attention`
also read.

### 13.2 Deploy

One additive migration (§4.9): the old code never reads the new tables. The deploy backs
up the database first (`pg_dump` to `~/backups/pre-connections-*.dump`), pulls, rebuilds, waits for the health
check, and verifies: the alembic head, the six tables, `GET /connections` answering both providers as
configured, the scheduler listing the new job, and the existing pages. Rollback steps the revision back first
(run with the new image), then `git checkout 9b380012` and a rebuild: boot runs `alembic upgrade head`, and
the old code stops on a database stamped with a revision it does not know (checked 2026-12-17 against a
scratch database). With no login linked that step is `alembic downgrade f12026120701`, which drops the six
tables. With logins linked it is `alembic stamp f12026120701`, which moves only the marker and keeps the
tables (the old code never reads them), so no login and no Plaid slot is lost; coming forward again then
needs `alembic stamp f12026121701` with the new image **before** the new code boots, or its `upgrade head`
would try to create tables that exist.

### 13.3 README

A section "Account connections": what it is, the two free services and their limits, the environment
variables, linking, reconnecting, the `SECRET_KEY` warning (§5.2), what stays manual, and a deploy addendum in
§7.6's style.

## 14. Tests

Backend (pytest, the real test database, providers through `httpx.MockTransport`; conftest clears every
provider setting so a developer's `.env` can never reach a provider from a test):

- crypto: round trip, wrong key, garbage, key from `connections_key` over `secret_key`.
- Plaid client: each call's request body (secret never in a URL), the three link modes, account mapping (null
  balances, `available` fallback, non-USD, float cents such as 0.1 + 0.2), every error class, timeouts.
- SnapTrade client: the signature against a fixed vector, query order, each call, defensive parsing (missing
  fields, currency as string and as object, an account with no id), errors.
- split: both formulas, the remainder rule, sums to T, zero prior, T below contributions, negatives, one
  member with everything, no prior month.
- contributions: semi-monthly paydays in a window, a raise mid-window, the 402(g) cap mid-window, match bands,
  a window across New Year, no profile, another cadence.
- proposal: precedence, several externals summed, one of them missing, sign flip, non-USD, removed login,
  gone account, the window's edges (the 1st, the 10th, the 11th, the last day of the month before), rule
  without a prior value, inactive and derived accounts left out.
- sync: all good; one login failing while others succeed; reconnect required; unavailable leaves status alone;
  token unreadable; account added, gone, returned; same-day re-run replaces the reading; busy; a sandbox
  login on production settings; SnapTrade login appearing and disappearing; old readings pruned; run record
  stored and capped at ten.
- recorder: records once; not when a snapshot exists (typed, provisional, imported); not after the 10th; not
  for another month; not when disabled; not without a synced value; not again after the month is deleted or
  undone; late fill only into carried rows; no late fill after any user write, review or close; derived
  parents derived; `recorded_on`; the labels; the change log's source; undo restores the empty month.
- API: auth on every route; each validation sentence; duplicate institution with and without confirmation; the
  limit; exchange saves the token before the first read and survives that read failing; remove keeps the row
  and the count; remove with the provider down; return URL validation; nothing secret in any response.
- books: prune; restore keeps the six tables, re-points or unmaps mappings, preserves the two run rows;
  export lists none of the tables.
- config: blank is unset; sandbox refused outside dev; an unknown `PLAID_ENV` refused.
- scheduler: the job, its trigger, the catch-up.
- health: each severity.

Live checks, by hand and never in the suite: Plaid sandbox from the dev box end to end (create a sandbox public
token, exchange, read, reset the login, read again and see `ReconnectRequired`); SnapTrade read-only listing.

Frontend (vitest, Testing Library): the client's requests; the page in each state (not configured, empty, each
status, the limit); linking with a stubbed `window.Plaid` (success, duplicate, exit, script failure); the
SnapTrade return; mapping, split and rule dialogs with their refusals; the wizard's prefill, marks coming and
going with typing, the summary line, **Use the readings**, and that a failed proposal leaves the wizard as it
is. Invented figures and names only.

## 15. Out of scope

Spending and transactions (phase 2, now its own record:
[`2026-12-17-spending-from-transactions-design.md`](2026-12-17-spending-from-transactions-design.md)). Entering provider keys in Settings. Plaid webhooks and real-time balance
refresh. Linking from a phone browser. Holdings and positions. Cards readable only from a phone app. A Content-Security-Policy for nginx
(none exists today; adding one unattended risks blocking the app, so it is left as a follow-up to do with the
Plaid script's origin allowed).
