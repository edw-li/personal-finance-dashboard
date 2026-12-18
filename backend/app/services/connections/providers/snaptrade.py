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
gives the call no paging parameter, so the list is taken as the whole of the account.
"""

import base64
import hashlib
import hmac
import json
import logging
import time
from collections.abc import Callable, Iterator
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import quote

import httpx

from app.models.connections import INVERTED_KINDS
from app.services.connections.providers.base import (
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
        path = f"/accounts/{quote(account_id, safe='')}/positions/all"
        answer = await self._request("GET", path)
        results = answer.get("results") if isinstance(answer, dict) else None
        if not isinstance(results, list):
            raise _bad_answer()
        return _holding(results, symbol.strip().upper())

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
