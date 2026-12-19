"""SnapTrade over plain httpx (spec §6.3): the connection portal, the listing and removal.

A personal key pair has one implicit user, so there is no user id or user secret: every request is
signed with the consumer key alone. The signing below was verified against the live service on
2026-12-17; the tests pin it with fixed vectors.

The documentation of /accounts/all leaves some shapes open (whether `currency` is a code or an
object, what `sync_status.balances` holds), so parsing takes every field as optional, and the
first live account's key names are logged once so a field named differently can be found.

An account's positions (GET /accounts/{id}/positions/all) were read from the live service on
2026-12-17: `results` is a list of {instrument: {kind, symbol, raw_symbol, …}, units, price,
currency}, the figures as strings. The older /positions and /holdings answer 410. The reference
gives the call no paging parameter, so the list is taken as the whole of the account. The
one answer gives both the employer stock's count (spec §8.5) and every symbol held (§8.6).

An account's cash comes from GET /accounts/{id}/balances: a list of {currency: {code}, cash,
buying_power}, one row per currency.

What else a position carries was read live on 2026-12-18 (positions spec §3): `cost_basis`, the
average cost of ONE share as a string (null where the brokerage reports none), `cash_equivalent`
on a money-market core position, and the instrument's `kind` and `exchange` (null for a plan
fund, crypto or a private company). GET /accounts/{id}/activities, asked with no parameter, is
{data, pagination}, newest first: an awards account lists each vest or purchase as a DEPOSIT row.

Nothing held (a symbol, a count, a price, a cost, the cash, an activity) is ever logged.
"""

import base64
import hashlib
import hmac
import json
import logging
import time
from collections.abc import Callable, Iterator
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any
from urllib.parse import quote

import httpx

from app.models.connections import INVERTED_KINDS
from app.services.connections.providers.base import (
    MAX_ABS_BALANCE,
    AccountPositions,
    Deposit,
    Holding,
    ProviderAccount,
    ProviderError,
    ProviderLogin,
    ProviderUnavailable,
    StockPosition,
    optional_str,
    parse_money,
    parse_timestamp,
)

logger = logging.getLogger(__name__)

BASE_URL = "https://api.snaptrade.com"
HOST = "api.snaptrade.com"

REFUSED_KEY = "SnapTrade refused the API key."
UNREACHABLE = "SnapTrade could not be reached; the next read will try again."
DISABLED = "SnapTrade disabled this connection; reconnect it to keep it updating."

# Instrument kinds that are a contract on a stock, or not a security at all, never shares of
# it: an option on the employer's stock must not be counted as the stock.
NOT_SHARES = frozenset(
    {"option", "future", "future_option", "cfd", "cash", "index", "tokenized_asset"}
)
# balance_readings.stock_units is Numeric(18,6) and stock_price Numeric(14,4): a figure at or
# past these cannot be stored, and none is a real holding or a real price.
UNITS_PLACES, MAX_UNITS = Decimal("0.000001"), Decimal("1e12")
PRICE_PLACES, MAX_PRICE = Decimal("0.0001"), Decimal("1e10")
# portfolio_link_positions.reported_cost is Numeric(20,8): a cost per share kept to eight places,
# so a fraction of a cent per share is not lost across thousands of shares.
COST_PLACES, MAX_COST = Decimal("0.00000001"), Decimal("1e12")
# A deposit whose description names the purchase plan is a purchase, not an award's vest.
PURCHASE_PLAN = ("PURCHASE PLAN", "ESPP")
# A holding's name is shown beside its symbol in a select: a description longer than this is
# cut there.
NAME_LENGTH = 60
# The currency an account's cash is read in when the account states none.
USD = "USD"

# The key names of the first account object, logged once per process (names, never values).
_account_keys_logged = False


class _HideSnapTradeQuery(logging.Filter):
    """httpx logs each request's full URL at INFO, and main.py sends INFO to the log. A SnapTrade
    URL carries the client id and the signed timestamp in its query, which spec §5.3 keeps out of
    the log, so the line keeps its method, path and status and loses the query."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple) and any(
            isinstance(arg, httpx.URL) and arg.host == HOST for arg in record.args
        ):
            record.args = tuple(
                arg.copy_with(query=None)
                if isinstance(arg, httpx.URL) and arg.host == HOST
                else arg
                for arg in record.args
            )
        return True


logging.getLogger("httpx").addFilter(_HideSnapTradeQuery())


def signature(consumer_key: str, path: str, query: str, body: dict | None) -> str:
    """HMAC-SHA256 over the compact, key-sorted JSON of {content, path, query}, base64-encoded."""
    payload = {"content": body, "path": path, "query": query}
    message = json.dumps(payload, separators=(",", ":"), sort_keys=True)
    digest = hmac.new(consumer_key.encode(), message.encode(), hashlib.sha256).digest()
    return base64.b64encode(digest).decode()


class SnapTradeClient:
    def __init__(
        self,
        client_id: str,
        consumer_key: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        verify: str | bool = True,
        timeout: float = 30.0,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._client_id = client_id
        self._consumer_key = consumer_key
        self._transport = transport
        self._verify = verify
        self._timeout = timeout
        self._clock = clock

    async def portal_url(self, custom_redirect: str, *, reconnect: str | None = None) -> str:
        """The connection portal's address (valid five minutes); the reader comes back to
        `custom_redirect`. `reconnect` names a connection to sign in to again."""
        body: dict[str, Any] = {
            "connectionType": "read",
            "immediateRedirect": True,
            "customRedirect": custom_redirect,
            "connectionPortalVersion": "v4",
        }
        if reconnect is not None:
            body["reconnect"] = reconnect
        answer = await self._request("POST", "/snapTrade/login", body)
        url = optional_str(answer.get("redirectURI")) if isinstance(answer, dict) else None
        if url is None:
            raise _bad_answer()
        return url

    async def logins(self) -> list[ProviderLogin]:
        """Every connection with its accounts and their values."""
        authorizations = await self._request("GET", "/authorizations")
        if not isinstance(authorizations, list):
            raise _bad_answer()
        listing = await self._request("GET", "/accounts/all")
        results = listing.get("results") if isinstance(listing, dict) else None
        if not isinstance(results, list):
            raise _bad_answer()
        _log_account_keys(results)

        accounts_by_login: dict[str, list[ProviderAccount]] = {}
        for raw in results:
            if not isinstance(raw, dict):
                continue
            # `brokerage_authorization` is the same id under the name SnapTrade's older account
            # shape gives it.
            login_id = optional_str(raw.get("connection_id")) or optional_str(
                raw.get("brokerage_authorization")
            )
            account = _parse_account(raw)
            if login_id is not None and account is not None:
                accounts_by_login.setdefault(login_id, []).append(account)

        logins = []
        for raw in authorizations:
            if not isinstance(raw, dict):
                continue
            login_id = optional_str(raw.get("id"))
            if login_id is None:
                continue
            brokerage = raw.get("brokerage")
            if not isinstance(brokerage, dict):
                brokerage = {}
            # `disabled` is how SnapTrade says the reader must sign in again; it is not an error.
            disabled = raw.get("disabled") is True
            logins.append(
                ProviderLogin(
                    external_id=login_id,
                    institution_id=optional_str(brokerage.get("slug")),
                    institution_name=optional_str(brokerage.get("name")) or "Unknown brokerage",
                    needs_reconnect=disabled,
                    detail=DISABLED if disabled else None,
                    consent_expires_at=None,
                    # An account whose login is not listed is dropped with it: it cannot be
                    # attached to anything the reader can see or reconnect.
                    accounts=tuple(accounts_by_login.get(login_id, ())),
                )
            )
        return logins

    async def position(self, account_id: str, symbol: str) -> StockPosition:
        """How many shares of `symbol` the account holds now, and what SnapTrade says one is
        worth. An account that does not hold it holds zero, at no price. A holding whose count
        cannot be read is an error, never zero: zero would be recorded as "holds none"."""
        return _holding(await self._positions(account_id), symbol.strip().upper())

    async def positions(
        self, account_id: str, symbol: str | None, currency: str | None = None
    ) -> AccountPositions:
        """Everything the account holds now, by symbol (spec §8.6), and its holding of `symbol`
        by position()'s rules when one is asked for, from ONE request. A count of `symbol` that
        cannot be read fails only that count (`position_error`); an entry that cannot be told
        apart from any other fails both, as it fails position(). `currency` is the account's
        own (US dollars when it states none): a holding quoted in another is given no price,
        since nothing here converts one currency to another."""
        results = await self._positions(account_id)
        holdings = _holdings(results, currency)
        if symbol is None:
            return AccountPositions(holdings=holdings, position=None)
        try:
            position = _holding(results, symbol.strip().upper())
        except ProviderError as exc:
            return AccountPositions(holdings=holdings, position=None, position_error=exc.code)
        return AccountPositions(holdings=holdings, position=position)

    async def cash(self, account_id: str, currency: str | None) -> Decimal | None:
        """The account's cash in its own currency (US dollars when it states none): the sum of
        `cash` over the balance rows in that currency, negative when money is borrowed on
        margin. None when no row is in that currency. A row in it whose cash cannot be read is
        a bad answer, not a smaller sum: the loan taken from it would be understated."""
        path = f"/accounts/{quote(account_id, safe='')}/balances"
        answer = await self._request("GET", path)
        if not isinstance(answer, list):
            raise _bad_answer()
        wanted = (currency or "").strip().upper() or USD
        total: Decimal | None = None
        for row in answer:
            if not isinstance(row, dict):
                raise _bad_answer()
            if _currency_code(row.get("currency")) != wanted:
                continue
            amount = parse_money(row.get("cash"))
            if amount is None:
                raise _bad_answer()
            total = amount if total is None else total + amount
        if total is not None and abs(total) >= MAX_ABS_BALANCE:
            raise _bad_answer()  # several rows can add up past what the column holds
        return total

    async def deposits(self, account_id: str, symbol: str) -> tuple[Deposit, ...]:
        """The deposits of `symbol` the account lists (positions spec §6.1), newest first as the
        service answers: the rows of type DEPOSIT naming the symbol with a positive count. ONE
        request with no parameter: the service then answers up to 1000 rows, about two years,
        which covers every vest a carried cost needs. A row that cannot be read is passed over,
        not a failure: a deposit missed is costed at the day's price instead."""
        path = f"/accounts/{quote(account_id, safe='')}/activities"
        answer = await self._request("GET", path)
        rows = answer.get("data") if isinstance(answer, dict) else None
        if not isinstance(rows, list):
            raise _bad_answer()
        wanted = symbol.strip().upper()
        found = []
        for raw in rows:
            deposit = _deposit(raw, wanted)
            if deposit is not None:
                found.append(deposit)
        return tuple(found)

    async def _positions(self, account_id: str) -> list:
        path = f"/accounts/{quote(account_id, safe='')}/positions/all"
        answer = await self._request("GET", path)
        results = answer.get("results") if isinstance(answer, dict) else None
        if not isinstance(results, list):
            raise _bad_answer()
        return results

    async def remove(self, connection_id: str) -> None:
        await self._request("DELETE", f"/connection/{quote(connection_id, safe='')}")

    async def _request(self, method: str, path: str, body: dict | None = None) -> Any:
        # Signed and sent from the same string: the server checks the query it receives.
        query = f"clientId={self._client_id}&timestamp={int(self._clock())}"
        headers = {"Signature": signature(self._consumer_key, path, query, body)}
        content = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            content = json.dumps(body, separators=(",", ":"), sort_keys=True).encode()
        try:
            async with httpx.AsyncClient(
                transport=self._transport, verify=self._verify, timeout=self._timeout
            ) as client:
                response = await client.request(
                    method, f"{BASE_URL}{path}?{query}", headers=headers, content=content
                )
        except httpx.TransportError:
            # `from None`: the httpx exception names the request URL, query included.
            raise ProviderUnavailable("unreachable", UNREACHABLE) from None

        status = response.status_code
        if response.is_success:
            if not response.content:
                return None
            try:
                return response.json()
            except ValueError:
                raise _bad_answer() from None
        # The body's `detail` is not shown: nothing says it is written for the reader.
        if status in (401, 403):
            raise ProviderError("unauthorized", REFUSED_KEY, status=status)
        code = _error_code(response) or f"http_{status}"
        if status == 429 or status >= 500:
            raise ProviderUnavailable(code, UNREACHABLE, status=status)
        raise ProviderError(code, f"SnapTrade refused the request ({code}).", status=status)


def _parse_account(raw: dict[str, Any]) -> ProviderAccount | None:
    external_id = optional_str(raw.get("id"))
    if external_id is None:
        return None
    # The account's total is `net_value`; SnapTrade's older shape carries the same figure as
    # `balance.total`, read only when `net_value` is absent.
    net_value = raw.get("net_value")
    if not isinstance(net_value, dict):
        balance = raw.get("balance")
        total = balance.get("total") if isinstance(balance, dict) else None
        net_value = total if isinstance(total, dict) else {}
    currency = net_value.get("currency")
    if isinstance(currency, dict):
        currency = currency.get("code")
    # When SnapTrade last refreshed the account: the balance sync where it reports one, the
    # holdings sync otherwise (the total is the holdings' value).
    sync_status = raw.get("sync_status")
    if not isinstance(sync_status, dict):
        sync_status = {}
    balances_sync = sync_status.get("balances") or sync_status.get("holdings")
    raw_type = optional_str(raw.get("raw_type"))
    kind = (optional_str(raw.get("kind")) or "other").lower()
    # SnapTrade's figure is the account's net value, so what is owed on a card or a loan
    # arrives negative. The kinds stored with their sign flipped (INVERTED_KINDS) are read
    # as the amount owed, the way Plaid reports them, so the flip stores the debt negative
    # instead of turning it into an asset. Zero stays zero: a negated zero is "-0.00".
    balance = parse_money(net_value.get("amount"))
    if balance is not None and kind in INVERTED_KINDS:
        balance = abs(balance) if balance == 0 else -balance
    return ProviderAccount(
        external_id=external_id,
        name=optional_str(raw.get("display_name"))
        or optional_str(raw.get("name"))
        or raw_type
        or "Account",
        official_name=None,
        mask=optional_str(raw.get("masked_account_number")),
        kind=kind,
        subtype=raw_type,
        currency=optional_str(currency) if isinstance(currency, str) else None,
        balance=balance,
        as_of=max(_timestamps(balances_sync), default=None),
    )


def _figure(value: object, places: Decimal, ceiling: Decimal) -> Decimal | None:
    """A share count or a price as an exact decimal at its stored precision, or None when it is
    not a usable number. Not parse_money: that rounds to cents, and shares come in fractions."""
    if isinstance(value, bool) or not isinstance(value, int | float | str | Decimal):
        return None
    try:
        figure = Decimal(str(value).strip())
    except InvalidOperation:
        return None
    if not figure.is_finite() or abs(figure) >= ceiling:
        return None
    rounded = figure.quantize(places)
    if abs(rounded) >= ceiling:  # rounding can carry a figure just under the ceiling onto it
        return None
    # Kept as written where it already fits ("300" stays 300, not 300.000000).
    return figure if rounded == figure else rounded


def _holding(results: list, symbol: str) -> StockPosition:
    """The account's shares of `symbol` among its positions. An entry that cannot be told apart
    from the stock (no instrument, or one with no name that is not a contract or cash) makes
    the whole count unreadable: passed over, it would be recorded as "holds none"."""
    units = Decimal("0")
    price: Decimal | None = None
    for raw in results:
        instrument = raw.get("instrument") if isinstance(raw, dict) else None
        if not isinstance(instrument, dict):
            raise _bad_answer()
        kind = optional_str(instrument.get("kind"))
        if kind is not None and kind.lower() in NOT_SHARES:
            continue
        names = (optional_str(instrument.get("symbol")), optional_str(instrument.get("raw_symbol")))
        known = {name.upper() for name in names if name is not None}
        if not known:
            raise _bad_answer()
        if symbol not in known:
            continue
        held = _figure(raw.get("units"), UNITS_PLACES, MAX_UNITS)
        if held is None or held < 0:
            raise _bad_answer()
        units += held
        if price is None:
            quoted = _figure(raw.get("price"), PRICE_PLACES, MAX_PRICE)
            price = quoted if quoted is not None and quoted > 0 else None
    if units >= MAX_UNITS:  # several entries can add up past what the column holds
        raise _bad_answer()
    return StockPosition(symbol=symbol, units=units, price=price)


def _currency_code(value: object) -> str | None:
    """A currency as its upper-cased code, from a code or an object carrying one; None when
    there is none to read."""
    if isinstance(value, dict):
        value = value.get("code")
    code = optional_str(value) if isinstance(value, str) else None
    return None if code is None else code.upper()


def _holdings(results: list, currency: str | None = None) -> tuple[Holding, ...]:
    """Every symbol among the account's positions (spec §8.6), in the order first seen: their
    entries added together, the first usable price, the instrument's description as its name.
    Contracts and cash-like kinds are left out, as position() leaves them out. A count that
    cannot be read makes that symbol's count unknown (None) and leaves the others alone; an
    entry that cannot be told apart from any other (no instrument, or one with no name that
    is not a contract or cash) makes the whole answer unreadable, as it does for position().

    `currency` is the account's own (US dollars when it states none). A symbol with an entry
    quoted in another currency is given no price: its shares times that price is not an
    amount of the account's total, and nothing here converts one currency to another. An
    entry that states no currency is taken to be in the account's.

    Its cost is the mean cost per share over its entries, weighted by their counts, when every
    entry has a count and a cost that is not negative; else None. It is a cash position when any
    entry says so; its kind and exchange are its first entry's (positions spec §6.1)."""
    wanted = (currency or USD).strip().upper()
    units: dict[str, Decimal | None] = {}
    prices: dict[str, Decimal | None] = {}
    names: dict[str, str | None] = {}
    foreign: set[str] = set()
    # Per symbol, each entry's (count, cost per share); None once one entry has no usable pair.
    costs: dict[str, list[tuple[Decimal, Decimal]] | None] = {}
    cash_like: set[str] = set()
    kinds: dict[str, str | None] = {}
    exchanges: dict[str, str | None] = {}
    for raw in results:
        instrument = raw.get("instrument") if isinstance(raw, dict) else None
        if not isinstance(instrument, dict):
            raise _bad_answer()
        kind = optional_str(instrument.get("kind"))
        if kind is not None and kind.lower() in NOT_SHARES:
            continue
        named = optional_str(instrument.get("symbol")) or optional_str(instrument.get("raw_symbol"))
        if named is None:
            raise _bad_answer()
        symbol = named.upper()
        if symbol not in units:
            units[symbol] = Decimal("0")
            names[symbol] = _name(instrument)
            prices[symbol] = None
            costs[symbol] = []
            kinds[symbol] = None if kind is None else kind.lower()
            exchanges[symbol] = optional_str(instrument.get("exchange"))
        before = units[symbol]
        held = _figure(raw.get("units"), UNITS_PLACES, MAX_UNITS)
        if raw.get("cash_equivalent") is True:
            cash_like.add(symbol)
        cost = _figure(raw.get("cost_basis"), COST_PLACES, MAX_COST)
        entries = costs[symbol]
        if entries is not None:
            if held is not None and held >= 0 and cost is not None and cost >= 0:
                entries.append((held, cost))
            else:
                costs[symbol] = None
        if held is None or held < 0 or before is None:
            units[symbol] = None
        else:
            total = before + held
            # Several entries can add up past what a count can be: that symbol is unknown.
            units[symbol] = total if total < MAX_UNITS else None
        quoted_in = _currency_code(raw.get("currency"))
        if quoted_in is not None and quoted_in != wanted:
            foreign.add(symbol)
        if prices[symbol] is None:
            quoted = _figure(raw.get("price"), PRICE_PLACES, MAX_PRICE)
            prices[symbol] = quoted if quoted is not None and quoted > 0 else None
    return tuple(
        Holding(
            symbol=symbol,
            name=names[symbol],
            units=count,
            price=None if symbol in foreign else prices[symbol],
            cost=_mean_cost(costs[symbol]),
            cash_equivalent=symbol in cash_like,
            kind=kinds[symbol],
            exchange=exchanges[symbol],
        )
        for symbol, count in units.items()
    )


def _mean_cost(entries: list[tuple[Decimal, Decimal]] | None) -> Decimal | None:
    """The cost of one share over a symbol's entries, weighted by their counts, at the stored
    eight places; None when an entry had no usable count or cost (a mean over the others would
    misstate the whole), or when the entries hold nothing to weigh."""
    if not entries:
        return None
    held = sum((count for count, _ in entries), Decimal("0"))
    if held == 0:
        return None
    paid = sum((count * cost for count, cost in entries), Decimal("0"))
    return (paid / held).quantize(COST_PLACES, rounding=ROUND_HALF_UP)


def _deposit(raw: object, symbol: str) -> Deposit | None:
    """One activity row as a deposit of `symbol`, or None when it is not one or cannot be read."""
    if not isinstance(raw, dict):
        return None
    kind = optional_str(raw.get("type"))
    if kind is None or kind.upper() != "DEPOSIT":
        return None
    named = raw.get("symbol")
    if not isinstance(named, dict):
        return None
    names = (optional_str(named.get("symbol")), optional_str(named.get("raw_symbol")))
    if symbol not in {name.upper() for name in names if name is not None}:
        return None
    units = _figure(raw.get("units"), UNITS_PLACES, MAX_UNITS)
    if units is None or units <= 0:
        return None
    written = raw.get("trade_date")
    try:
        # The day as written: the trade day is what the close is looked up by, and converting
        # the timestamp to another zone could move it to the day before.
        on = date.fromisoformat(written[:10]) if isinstance(written, str) else None
    except ValueError:
        on = None
    if on is None:
        return None
    described = (optional_str(raw.get("description")) or "").upper()
    award = not any(words in described for words in PURCHASE_PLAN)
    return Deposit(on=on, units=units, award=award)


def _name(instrument: dict[str, Any]) -> str | None:
    """The instrument's description (or its name), trimmed to what the dialog shows."""
    named = optional_str(instrument.get("description")) or optional_str(instrument.get("name"))
    return None if named is None else named[:NAME_LENGTH].strip() or None


def _timestamps(value: object) -> Iterator[datetime]:
    """Every timestamp anywhere under `value`: the inner shape of the balance sync is not known."""
    if isinstance(value, dict):
        for inner in value.values():
            yield from _timestamps(inner)
    elif isinstance(value, list):
        for inner in value:
            yield from _timestamps(inner)
    elif (parsed := parse_timestamp(value)) is not None:
        yield parsed


def _log_account_keys(results: list) -> None:
    global _account_keys_logged
    if _account_keys_logged:
        return
    first = next((raw for raw in results if isinstance(raw, dict)), None)
    if first is None:
        return
    _account_keys_logged = True

    # Field NAMES only, one level down where the parser looks: enough to see at once whether a
    # real answer has the shape the parser expects, and nothing of anyone's account.
    def names(value: object) -> object:
        return sorted(map(str, value)) if isinstance(value, dict) else type(value).__name__

    sync_status = first.get("sync_status")
    logger.info(
        "SnapTrade account fields: %s; net_value fields: %s; balance fields: %s; "
        "sync_status fields: %s",
        names(first),
        names(first.get("net_value")),
        names(first.get("balance")),
        {str(key): names(inner) for key, inner in sync_status.items()}
        if isinstance(sync_status, dict)
        else type(sync_status).__name__,
    )


def _error_code(response: httpx.Response) -> str | None:
    try:
        body = response.json()
    except ValueError:
        return None
    return optional_str(body.get("code")) if isinstance(body, dict) else None


def _bad_answer() -> ProviderError:
    return ProviderError("bad_response", "SnapTrade sent an answer the dashboard could not read.")
