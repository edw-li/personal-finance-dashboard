"""What every provider client answers with (spec §6.1), whatever service it talks to.

The sync reads only these types, so a provider's own vocabulary stops at its module. Messages on
the errors are written for the reader of the Settings card: they never carry a token, a key, a
request detail or a balance, because the sync stores them as a login's status sentence.
"""

from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

CENTS = Decimal("0.01")
# balance_readings.balance is Numeric(14,2): anything at or past 10^12 cannot be stored, and no
# real account holds it, so such a number is a malformed answer rather than a balance.
MAX_ABS_BALANCE = Decimal("1e12")


@dataclass(frozen=True)
class StockPosition:
    """An account's holding of one stock at the moment it was asked (spec §8.5)."""

    symbol: str
    units: Decimal  # shares held; zero when the account holds none
    price: Decimal | None  # what the provider says one share is worth; None when it says none


@dataclass(frozen=True)
class Holding:
    """One symbol an account holds, as the provider reports it (spec §8.6): several entries of
    one symbol already added together."""

    symbol: str  # upper-cased
    name: str | None  # the instrument's description, when it gives one
    units: Decimal | None  # shares held; None when the provider's count could not be read
    price: Decimal | None  # what the provider says one share is worth; None when it says none
    # The average cost of one share (positions spec §3), not a total; None when the provider
    # reports none, as a workplace plan or an awards account does.
    cost: Decimal | None = None
    # A money-market core position: the account's uninvested cash, never a position.
    cash_equivalent: bool = False
    kind: str | None = None  # the instrument's kind, lower-cased ("stock", "etf", …)
    exchange: str | None = None  # a market code; None for a plan fund, crypto, a private company


@dataclass(frozen=True)
class Deposit:
    """Shares the provider lists as deposited into an account (positions spec §4.4): a vest of
    an award, or a purchase through the stock purchase plan."""

    on: date
    units: Decimal  # always positive
    award: bool  # False when the description names the purchase plan


@dataclass(frozen=True)
class AccountPositions:
    """What one answer about an account's positions says (spec §8.5, §8.6): every symbol it
    holds, and its holding of the one stock asked for. The stock's count is read by its own
    stricter rules (a count that cannot be read is never zero), so it can fail while the
    holdings are read: then `position` is None and `position_error` names why, by its code."""

    holdings: tuple[Holding, ...]
    position: StockPosition | None  # None when no stock was asked for, or its count failed
    position_error: str | None = None


@dataclass(frozen=True)
class ProviderAccount:
    external_id: str
    name: str
    official_name: str | None
    mask: str | None
    kind: str  # lowercased provider type
    subtype: str | None
    currency: str | None
    balance: Decimal | None  # raw; None when the provider reports none
    as_of: datetime | None
    # The account's holding of the employer's stock, when the sync asked for it and was
    # answered (a brokerage account, with the ESPP ticker set); None otherwise.
    position: StockPosition | None = None
    # What the account held and its cash, when the sync asked for them and was answered (a
    # brokerage account); None otherwise. Cash is negative when money is borrowed on margin.
    holdings: tuple[Holding, ...] | None = None
    cash: Decimal | None = None
    # The employer's stock deposited into the account, newest first, when the sync asked (an
    # account holding that stock with no reported cost) and was answered; None otherwise.
    deposits: tuple[Deposit, ...] | None = None


@dataclass(frozen=True)
class ProviderLogin:
    """One login as the provider describes it now."""

    external_id: str
    institution_id: str | None
    institution_name: str
    needs_reconnect: bool
    detail: str | None
    consent_expires_at: datetime | None
    accounts: tuple[ProviderAccount, ...]
    # The provider reports the login in an error state that is not "sign in again" (an
    # institution it no longer supports, say). It has stopped refreshing the login, so what it
    # still answers is from before: listed, not read. `detail` says why.
    broken: bool = False
    # When the provider last refreshed this login from the institution; None when it does not
    # say. An account's own `as_of`, when there is one, is the finer answer.
    refreshed_at: datetime | None = None


@dataclass(frozen=True)
class ProviderTransaction:
    """One bank transaction as the provider reports it (spending-from-transactions spec §5.1)."""

    external_id: str
    account_external_id: str
    posted_on: date
    authorized_on: date | None
    amount: Decimal  # Plaid's sign: positive = money out
    currency: str | None
    description: str
    merchant: str | None
    pending: bool
    pfc_primary: str | None
    pfc_detailed: str | None


@dataclass(frozen=True)
class TransactionsUpdate:
    """Everything one transaction read found since the cursor it was given, every page of it."""

    added: list[ProviderTransaction]
    modified: list[ProviderTransaction]
    removed: list[str]  # external ids
    # The cursor to store. None only when history is not ready on a login never read before:
    # there is nothing to resume from yet, and the next read starts from the beginning again.
    cursor: str | None
    status: str  # "waiting" | "recent" | "complete"
    skipped: int  # entries that could not be parsed


class ProviderError(Exception):
    """A provider refused or failed. `message` is safe to show the reader and to store."""

    def __init__(self, code: str, message: str, *, status: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


class ReconnectRequired(ProviderError):
    """The reader must sign in to the institution again."""


class ProviderUnavailable(ProviderError):
    """Network, timeout, 5xx or rate limit: nothing is wrong with the login; try again later."""


class NoTransactions(ProviderError):
    """The login will never share transactions as it is linked: a fact about it, not a fault."""


def parse_money(value: object) -> Decimal | None:
    """A provider's amount as exact cents, or None when it is not a usable number.

    Floats go through str() so 0.1 + 0.2 arrives as 0.30 rather than its binary expansion. None,
    never zero, for anything else: a zero would be recorded as a real balance of nothing.
    """
    # bool is an int subclass; a True balance is a malformed answer, not one dollar.
    if isinstance(value, bool) or not isinstance(value, int | float | str | Decimal):
        return None
    try:
        amount = Decimal(str(value).strip())
    except InvalidOperation:
        return None
    if not amount.is_finite() or abs(amount) >= MAX_ABS_BALANCE:
        return None
    return amount.quantize(CENTS, rounding=ROUND_HALF_UP)


def optional_str(value: object) -> str | None:
    """A provider's text field, or None when it is missing, blank or not text.

    Integers are kept as text: some providers send ids as numbers. A NUL character is removed:
    Postgres text cannot hold one, and a single row carrying it would fail the whole write.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return str(value)
    if isinstance(value, str):
        cleaned = value.replace("\x00", "").strip()
        return cleaned or None
    return None


def parse_timestamp(value: object) -> datetime | None:
    """An ISO 8601 timestamp as an aware UTC datetime, or None. No zone is taken as UTC."""
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.strip())
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)
