"""Plaid over plain httpx (spec §6.2): link tokens, the exchange, the balance read and removal.

Every call is a JSON POST with the client id and secret in the body, so no key ever sits in a URL
(and so in an access log or httpx's request line). The client reads no global settings:
services/connections/factory.py builds it from them, and tests hand it an httpx.MockTransport.

Plaid's `error_message` is written for developers and can quote request details, so it never
reaches a message, a log line or the reader; only `display_message` (written by Plaid for end
users) or a sentence of ours built from the code does.
"""

from datetime import datetime
from typing import Any, Literal

import httpx

from app.services.connections.providers.base import (
    ProviderAccount,
    ProviderError,
    ProviderLogin,
    ProviderUnavailable,
    ReconnectRequired,
    optional_str,
    parse_money,
    parse_timestamp,
)

BASE_URLS = {
    "production": "https://production.plaid.com",
    "sandbox": "https://sandbox.plaid.com",
}

# What the dashboard tells Plaid about itself (spec §5.3): no name, email or address of anyone.
CLIENT_NAME = "Finance Dashboard"
CLIENT_USER_ID = "household"
# Transaction history can be asked for only when an Item is created; asking for the most now keeps
# the later spending phase from needing a new login, which would spend one of the Trial's ten
# lifetime slots.
DAYS_REQUESTED = 730

LINK_PRODUCTS: dict[str, tuple[list[str], list[str]]] = {
    "bank": (["transactions"], ["investments", "liabilities"]),
    "investment": (["investments"], ["transactions", "liabilities"]),
}

RECONNECT_CODES = frozenset(
    {
        "ITEM_LOGIN_REQUIRED",
        "PENDING_EXPIRATION",
        "PENDING_DISCONNECT",
        "INVALID_ACCESS_TOKEN",
        "ITEM_NOT_FOUND",
        "ACCESS_NOT_GRANTED",
        "USER_PERMISSION_REVOKED",
    }
)
# Item states Plaid warns about while it is still refreshing the login: read on.
STILL_READING_CODES = frozenset({"PENDING_EXPIRATION", "PENDING_DISCONNECT"})
# The products whose last successful update says how old the cached balances are.
REFRESHED_PRODUCTS = ("transactions", "investments")
UNAVAILABLE_CODES = frozenset(
    {
        "INSTITUTION_DOWN",
        "INSTITUTION_NOT_RESPONDING",
        "RATE_LIMIT_EXCEEDED",
        "INTERNAL_SERVER_ERROR",
    }
)

# Sentences for the reader when Plaid sends no display_message; codes not listed get a generic one.
CODE_SENTENCES = {
    "ITEM_LOGIN_REQUIRED": "The institution needs you to sign in again.",
    "PENDING_EXPIRATION": "Access to this login is about to expire; sign in again to keep it.",
    "PENDING_DISCONNECT": (
        "The institution is about to disconnect this login; sign in again to keep it."
    ),
    "INVALID_ACCESS_TOKEN": "Plaid no longer accepts this login; sign in again.",
    "ITEM_NOT_FOUND": "Plaid no longer knows this login; sign in again.",
    "ACCESS_NOT_GRANTED": (
        "The institution did not grant access to the accounts; sign in again and allow it."
    ),
    "USER_PERMISSION_REVOKED": (
        "Access was revoked at the institution; sign in again to restore it."
    ),
    "INSTITUTION_DOWN": "The institution is down at the moment; the next read will try again.",
    "INSTITUTION_NOT_RESPONDING": (
        "The institution is not responding; the next read will try again."
    ),
    "RATE_LIMIT_EXCEEDED": "Plaid asked us to slow down; the next read will try again.",
    "INTERNAL_SERVER_ERROR": "Plaid had an internal error; the next read will try again.",
}
UNREACHABLE = "Plaid could not be reached; the next read will try again."


class PlaidClient:
    def __init__(
        self,
        client_id: str,
        secret: str,
        environment: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        verify: str | bool = True,
        timeout: float = 30.0,
    ) -> None:
        if environment not in BASE_URLS:
            raise ValueError("The Plaid environment must be production or sandbox.")
        self._client_id = client_id
        self._secret = secret
        self.environment = environment
        self._transport = transport
        self._verify = verify
        self._timeout = timeout

    async def create_link_token(
        self,
        mode: Literal["bank", "investment", "update"],
        *,
        access_token: str | None = None,
    ) -> tuple[str, datetime | None]:
        """A Link token for a new login (`bank`, `investment`) or for signing in again (`update`).

        Update mode names the Item by its access token and asks for no products; after Link
        succeeds there is nothing to exchange, because the access token does not change.
        """
        body: dict[str, Any] = {
            "client_name": CLIENT_NAME,
            "language": "en",
            "country_codes": ["US"],
            "user": {"client_user_id": CLIENT_USER_ID},
        }
        if mode == "update":
            if not access_token:
                raise ValueError("Update mode needs the login's access token.")
            body["access_token"] = access_token
        else:
            if access_token is not None:
                raise ValueError("Only update mode takes an access token.")
            products, optional_products = LINK_PRODUCTS[mode]
            body["products"] = products
            body["optional_products"] = optional_products
            body["transactions"] = {"days_requested": DAYS_REQUESTED}
        answer = await self._post("/link/token/create", body)
        return _required_str(answer, "link_token"), parse_timestamp(answer.get("expiration"))

    async def exchange(self, public_token: str) -> tuple[str, str]:
        """Swap Link's one-time public token for the Item's (access_token, item_id)."""
        answer = await self._post("/item/public_token/exchange", {"public_token": public_token})
        return _required_str(answer, "access_token"), _required_str(answer, "item_id")

    async def fetch(self, access_token: str) -> ProviderLogin:
        """The login and its accounts with their cached balances (`/accounts/get`, free), and
        when Plaid last refreshed them (`/item/get`, free).

        The balances are whatever Plaid held at its last refresh of the Item. An Item in an
        error state is not being refreshed, and one whose refreshes have quietly stopped still
        answers 200 with the old figures, so the login says both: the sync reads neither.
        """
        answer = await self._post("/accounts/get", {"access_token": access_token})
        accounts = answer.get("accounts")
        item = answer.get("item")
        if not isinstance(accounts, list) or not isinstance(item, dict):
            raise _bad_answer()
        item_id = optional_str(item.get("item_id"))
        if item_id is None:
            raise _bad_answer()

        needs_reconnect = False
        broken = False
        detail = None
        item_error = item.get("error")
        if isinstance(item_error, dict) and item_error.get("error_code"):
            code = str(item_error["error_code"])
            detail = _reader_message(code, item_error.get("display_message"))
            needs_reconnect = code == "ITEM_LOGIN_REQUIRED"
            broken = not needs_reconnect and code not in STILL_READING_CODES
        # Not asked for a login that will not be read anyway.
        refreshed_at = None if needs_reconnect or broken else await self._refreshed_at(access_token)

        return ProviderLogin(
            external_id=item_id,
            institution_id=optional_str(item.get("institution_id")),
            institution_name=optional_str(item.get("institution_name")) or "Unknown institution",
            needs_reconnect=needs_reconnect,
            detail=detail,
            consent_expires_at=parse_timestamp(item.get("consent_expiration_time")),
            accounts=tuple(
                parsed for raw in accounts if (parsed := _parse_account(raw)) is not None
            ),
            broken=broken,
            refreshed_at=refreshed_at,
        )

    async def _refreshed_at(self, access_token: str) -> datetime | None:
        """The latest successful product update Plaid reports for the Item, or None when it
        reports none (a login made a moment ago has not finished its first)."""
        answer = await self._post("/item/get", {"access_token": access_token})
        status = answer.get("status")
        if not isinstance(status, dict):
            return None
        updates = []
        for product in REFRESHED_PRODUCTS:
            state = status.get(product)
            if isinstance(state, dict):
                updated = parse_timestamp(state.get("last_successful_update"))
                if updated is not None:
                    updates.append(updated)
        return max(updates, default=None)

    async def remove(self, access_token: str) -> None:
        await self._post("/item/remove", {"access_token": access_token})

    async def sandbox_public_token(self, institution_id: str, products: list[str]) -> str:
        """A public token for a test institution without Link (sandbox; the live check uses it)."""
        self._require_sandbox()
        answer = await self._post(
            "/sandbox/public_token/create",
            {"institution_id": institution_id, "initial_products": products},
        )
        return _required_str(answer, "public_token")

    async def sandbox_reset_login(self, access_token: str) -> None:
        """Put a sandbox Item into ITEM_LOGIN_REQUIRED, to see the reconnect path end to end."""
        self._require_sandbox()
        await self._post("/sandbox/item/reset_login", {"access_token": access_token})

    def _require_sandbox(self) -> None:
        if self.environment != "sandbox":
            raise ProviderError("sandbox_only", "That call exists only in the Plaid sandbox.")

    async def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        payload = {"client_id": self._client_id, "secret": self._secret, **body}
        try:
            async with httpx.AsyncClient(
                base_url=BASE_URLS[self.environment],
                transport=self._transport,
                verify=self._verify,
                timeout=self._timeout,
            ) as client:
                response = await client.post(path, json=payload)
        except httpx.TransportError:
            # `from None`: the httpx exception names the request, and nothing about it belongs in
            # what the sync stores or logs. Timeouts are TransportErrors too.
            raise ProviderUnavailable("unreachable", UNREACHABLE) from None

        if response.is_success:
            try:
                answer = response.json()
            except ValueError:
                raise _bad_answer() from None
            if not isinstance(answer, dict):
                raise _bad_answer()
            return answer
        raise _error_from(response)


def _parse_account(raw: object) -> ProviderAccount | None:
    if not isinstance(raw, dict):
        return None
    external_id = optional_str(raw.get("account_id"))
    if external_id is None:
        return None
    balances = raw.get("balances")
    if not isinstance(balances, dict):
        balances = {}
    kind = (optional_str(raw.get("type")) or "other").lower()
    # `current` is the ledger balance (owed, for credit and loans). A current of zero is a real
    # zero and wins. `available` stands in for a missing current on a deposit account only:
    # on a card it is the unused credit and on a brokerage account the cash that can be
    # withdrawn, neither of them the balance.
    balance = parse_money(balances.get("current"))
    if balance is None and balances.get("current") is None and kind == "depository":
        balance = parse_money(balances.get("available"))
    return ProviderAccount(
        external_id=external_id,
        name=optional_str(raw.get("name")) or optional_str(raw.get("official_name")) or "Account",
        official_name=optional_str(raw.get("official_name")),
        mask=optional_str(raw.get("mask")),
        kind=kind,
        subtype=optional_str(raw.get("subtype")),
        currency=optional_str(balances.get("iso_currency_code"))
        or optional_str(balances.get("unofficial_currency_code")),
        balance=balance,
        as_of=parse_timestamp(balances.get("last_updated_datetime")),
    )


def _error_from(response: httpx.Response) -> ProviderError:
    status = response.status_code
    try:
        body = response.json()
    except ValueError:
        body = None
    code = None
    display = None
    if isinstance(body, dict):
        code = optional_str(body.get("error_code"))
        display = body.get("display_message")

    if code in RECONNECT_CODES:
        return ReconnectRequired(code, _reader_message(code, display), status=status)
    if code in UNAVAILABLE_CODES or status == 429 or status >= 500:
        code = code or f"http_{status}"
        return ProviderUnavailable(code, _reader_message(code, display), status=status)
    code = code or f"http_{status}"
    return ProviderError(code, _reader_message(code, display), status=status)


def _reader_message(code: str, display_message: object) -> str:
    shown = optional_str(display_message)
    if shown:
        return shown
    if code in CODE_SENTENCES:
        return CODE_SENTENCES[code]
    if code.startswith("http_"):
        return f"Plaid answered with an error (HTTP {code[5:]})."
    return f"Plaid refused the request ({code})."


def _required_str(answer: dict[str, Any], key: str) -> str:
    value = optional_str(answer.get(key))
    if value is None:
        raise _bad_answer()
    return value


def _bad_answer() -> ProviderError:
    return ProviderError("bad_response", "Plaid sent an answer the dashboard could not read.")
