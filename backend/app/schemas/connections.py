"""Account connections wire shapes (2026-12-17 account connections spec §10), key for key with
src/api/connections.ts and src/api/monthProposal.ts: the frontend was written against the
same contract.

Money is a decimal string with two places (Money below), dates ISO, timestamps ISO with an
offset. Nothing here carries a secret: no access token, ciphertext, provider key or client id
has a field to land in, and the one link token leaves through LinkTokenOut alone (§5.3).
"""

from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, Field, PlainSerializer, model_validator

CENT = Decimal("0.01")

# Two places always: a Numeric(14,2) column already reads that way, but a value computed in
# Python (a sum, a negation of zero) may not, and the browser compares the strings.
Money = Annotated[
    Decimal,
    PlainSerializer(
        lambda value: str(value.quantize(CENT, rounding=ROUND_HALF_UP) + 0),
        return_type=str,
        when_used="json",
    ),
]


# ── The overview (§10.1) ──────────────────────────────────────────────────────────────────


class PlaidProviderOut(BaseModel):
    configured: bool
    environment: Literal["production", "sandbox"]
    # Plaid logins of the production environment ever created here, removed ones included:
    # the Trial plan never gives a slot back.
    items_used: int
    items_limit: int
    missing: list[str]


class SnaptradeProviderOut(BaseModel):
    configured: bool
    missing: list[str]


class ProvidersOut(BaseModel):
    plaid: PlaidProviderOut
    snaptrade: SnaptradeProviderOut


class SplitMemberOut(BaseModel):
    account_id: int
    kind: str


class SharesPreviewOut(BaseModel):
    """What a split by ESPP shares makes of an account as it was last read (spec §8.5): every
    figure the dialog shows, so the page works none out. The share counts are plain decimal
    strings ("300", "12.5")."""

    symbol: str  # the employer's ticker the count is of
    read_on: date
    units: str  # shares of it the account held
    price: str | None  # per share; None when it held none
    lot_units: str  # the reader's unsold ESPP lot shares as of `read_on`
    espp_units: str  # the shares counted as ESPP: the smaller of the two
    espp_value: Money  # what the ESPP account would be given, sign applied
    rest_value: Money  # what the other account would be given, sign applied
    short: bool  # the lots say more shares than the account holds


class AccountMappingOut(BaseModel):
    mode: str
    account_id: int | None
    invert_sign: bool
    members: list[SplitMemberOut]
    # The symbol a split by a holding is by, and whether what is borrowed on margin comes out
    # of that holding's row (spec §8.6); null and false on every other mapping.
    holding_symbol: str | None = None
    holding_less_loan: bool = False


class ConnectionAccountOut(BaseModel):
    id: int
    name: str
    official_name: str | None
    mask: str | None
    kind: str
    subtype: str | None
    currency: str | None
    is_gone: bool
    last_balance: Money | None  # the raw provider value, before any sign flip
    last_balance_at: datetime | None
    mapping: AccountMappingOut
    # Null unless this is a brokerage account whose newest reading counted the employer's
    # stock: present whether or not the account is split yet, so the dialog can show the
    # arithmetic before anything is saved.
    shares: SharesPreviewOut | None = None


class ConnectionOut(BaseModel):
    id: int
    provider: str
    environment: str
    institution_name: str
    person_id: int | None
    status: str
    status_detail: str | None
    consent_expires_at: datetime | None
    last_synced_at: datetime | None
    created_at: datetime
    accounts: list[ConnectionAccountOut]


class RuleOut(BaseModel):
    kind: str
    amount: Money | None


class CoverageRowOut(BaseModel):
    account_id: int
    mechanism: Literal["synced", "estimated", "rule", "manual", "derived"]
    detail: str | None
    rule: RuleOut | None


class CoverageCountsOut(BaseModel):
    accounts: int  # active accounts, derived parents left out
    synced: int
    estimated: int
    rule: int
    manual: int


class SyncRunTransactionsOut(BaseModel):
    """What a login's transactions read did (2026-12-17 spending from transactions spec
    §9.7)."""

    added: int
    changed: int
    removed: int
    error: str | None


class SyncRunConnectionOut(BaseModel):
    connection_id: int
    provider: str
    institution_name: str
    ok: bool
    accounts: int
    error: str | None
    # Null for a login whose transactions are not read (SnapTrade, a login whose balances
    # read failed) and in every record written before transactions were read: optional, so
    # those records still parse.
    transactions: SyncRunTransactionsOut | None = None


class SyncRunMonthOut(BaseModel):
    month: date
    action: str
    detail: str | None
    batch_id: str | None


class SyncRunSpendingOut(BaseModel):
    """The spending recorder's result, shaped as the run's `month` is (2026-12-17 spending
    from transactions spec §8)."""

    month: date
    action: Literal["recorded", "refreshed", "none"]
    detail: str
    batch_id: str | None


class SyncRunOut(BaseModel):
    """One run of the daily read (§7 step 9)."""

    at: datetime
    trigger: str
    ok: bool
    duration_ms: int
    connections: list[SyncRunConnectionOut]
    month: SyncRunMonthOut | None
    # Null when the recorder is off or had nothing to say, and in every record written before
    # it existed: optional, so those records still parse.
    spending: SyncRunSpendingOut | None = None
    error: str | None


class ConnectionsOverviewOut(BaseModel):
    providers: ProvidersOut
    auto_record: bool
    auto_record_spending: bool  # the job records last month's spending on the 5th
    connections: list[ConnectionOut]
    coverage: list[CoverageRowOut]
    counts: CoverageCountsOut
    last_run: SyncRunOut | None
    runs: list[SyncRunOut]
    next_run_at: datetime | None
    scheduler_running: bool
    # What needs the reader, one sentence each (attention.py): the page's notice.
    attention: list[str]
    # The employer's ticker (the ESPP ticker in Settings), or null when it is not set: a split
    # by ESPP shares counts that stock's shares and cannot be made without it.
    employer_ticker: str | None = None


class ConnectionsAttentionOut(BaseModel):
    """How many things on the Connections page need the reader: the sidebar's count."""

    count: int


# ── Linking and logins (§10.2) ────────────────────────────────────────────────────────────


class LinkTokenIn(BaseModel):
    mode: Literal["bank", "investment", "update"]
    connection_id: int | None = None


class LinkTokenOut(BaseModel):
    link_token: str
    expiration: datetime | None


class PlaidExchangeIn(BaseModel):
    public_token: str = Field(min_length=1)
    institution_id: str | None = None
    institution_name: str | None = None
    person_id: int | None = None
    confirm_duplicate: bool = False


class SnaptradePortalIn(BaseModel):
    return_url: str
    connection_id: int | None = None


class SnaptradePortalOut(BaseModel):
    redirect_uri: str


class ReconcileOut(BaseModel):
    added: int  # logins the dashboard had not seen before
    connections: list[ConnectionOut]


class ConnectionPatchIn(BaseModel):
    person_id: int | None  # required, null = joint or not said


class ConnectionSettingsIn(BaseModel):
    """Either switch, or both; one left out is untouched. A body that sets neither, or names
    one without a value, is refused rather than read as "change nothing"."""

    auto_record: bool | None = None
    auto_record_spending: bool | None = None

    @model_validator(mode="after")
    def _sets_something(self) -> "ConnectionSettingsIn":
        if not self.model_fields_set:
            raise ValueError("Name a setting to change.")
        for name in self.model_fields_set:
            if getattr(self, name) is None:
                raise ValueError(f"{name} must be true or false.")
        return self


class ConnectionSettingsOut(BaseModel):
    auto_record: bool
    auto_record_spending: bool


# ── Mapping and rules (§10.3) ─────────────────────────────────────────────────────────────


class SplitMemberIn(BaseModel):
    account_id: int
    kind: str  # a contribution kind or a share kind: checked by the service, for its sentence


class AccountMappingIn(BaseModel):
    mode: str  # checked by the service, for the same reason
    account_id: int | None = None
    invert_sign: bool | None = None  # omitted keeps the stored flag
    members: list[SplitMemberIn] | None = None
    # For a split by a holding only (members `holding` and `rest`): the symbol, checked by the
    # service for its sentence, and whether the loan comes out of the holding's row (omitted =
    # false). Ignored on every other mapping, which stores neither.
    holding_symbol: str | None = None
    holding_less_loan: bool | None = None


class HoldingOut(BaseModel):
    """One symbol the account held at its newest reading with holdings, and what a split by it
    would make of the account (spec §8.6), sign applied. The count is a plain decimal string
    ("120.5"), the price to at least two places."""

    symbol: str
    name: str | None
    units: str
    price: str
    value: Money  # what the holding's account would be given
    rest: Money  # what the other account would be given
    # The same with what is borrowed on margin taken out of the holding's value; null when
    # the reading has no cash figure.
    value_less_loan: Money | None
    rest_less_loan: Money | None


class HoldingsOut(BaseModel):
    """What the split-by-a-holding dialog needs (GET /connections/accounts/{id}/holdings)."""

    read_on: date | None  # null when no reading carries holdings yet
    loan: Money | None  # what is borrowed on margin; null when the reading has no cash figure
    holdings: list[HoldingOut]  # largest value first, then by symbol
    # Symbols the reading holds that could not be divided (no count, or no usable price).
    unvalued: list[str] = []


class AccountRuleIn(BaseModel):
    kind: str
    amount: Decimal | None = None


class AccountRuleOut(BaseModel):
    account_id: int
    kind: str
    amount: Money | None


# ── The month proposal (§10.4) ────────────────────────────────────────────────────────────


class ProposalRowOut(BaseModel):
    account_id: int
    source: Literal["synced", "estimated", "rule", "carried", "none"]
    value: Money | None
    reading_date: date | None
    label: str | None
    note: str | None
    stored: Money | None


class ProposalSummaryOut(BaseModel):
    synced: int
    estimated: int
    rule: int
    carried: int
    none: int
    differs: int


class MonthProposalOut(BaseModel):
    month: date
    active: bool
    recorded_automatically: bool
    window_end: date
    rows: list[ProposalRowOut]
    summary: ProposalSummaryOut
