"""Seeding helpers and fake providers for the account-connection sync, store and recorder tests
(2026-12-17 account connections spec §7-§9, §14).

The fakes answer through httpx.MockTransport only, set on factory.TRANSPORT_OVERRIDE, so no
test can reach a real host. Invented names, ids and figures only; the keys are obviously fake.
"""

import json
from collections.abc import Callable
from datetime import date
from decimal import Decimal
from typing import Any

import httpx

from app.config import settings
from app.models import (
    Account,
    AccountBalance,
    BalanceReading,
    Connection,
    ConnectionAccount,
    ConnectionSplitMember,
    NetWorthSnapshot,
)
from app.services.connections import factory
from app.services.connections.crypto import encrypt


def D(value: str) -> Decimal:
    return Decimal(value)


async def account(
    db,
    name: str,
    *,
    group: str = "cash",
    sort_order: int = 0,
    is_active: bool = True,
    is_component: bool = False,
    parent: Account | None = None,
    person_id: int | None = None,
) -> Account:
    row = Account(
        name=name,
        slug=name.lower().replace(" ", "-"),
        group=group,
        sort_order=sort_order,
        is_active=is_active,
        is_component=is_component,
        parent_account_id=None if parent is None else parent.id,
        person_id=person_id,
    )
    db.add(row)
    await db.flush()
    return row


async def snapshot(
    db, month: date, values: dict[int, str], *, recorded_on: date | None = None
) -> NetWorthSnapshot:
    row = NetWorthSnapshot(month=month, recorded_on=recorded_on or month)
    db.add(row)
    await db.flush()
    for account_id, value in values.items():
        db.add(AccountBalance(snapshot_id=row.id, account_id=account_id, balance=D(value)))
    await db.flush()
    return row


async def login(
    db,
    external_id: str,
    *,
    provider: str = "plaid",
    environment: str = "production",
    institution: str = "Example Bank",
    status: str = "active",
    person_id: int | None = None,
    token: str | None = None,
) -> Connection:
    secret = None
    if provider == "plaid":
        secret = encrypt(token or f"access-{external_id}")
    row = Connection(
        provider=provider,
        environment=environment,
        external_id=external_id,
        institution_name=institution,
        status=status,
        person_id=person_id,
        secret=secret,
    )
    db.add(row)
    await db.flush()
    return row


async def external(
    db,
    connection: Connection,
    external_id: str,
    *,
    kind: str = "depository",
    mode: str = "unmapped",
    target: Account | None = None,
    members: tuple[tuple[Account, str], ...] = (),
    invert_sign: bool | None = None,
    name: str = "Everyday Checking",
    is_gone: bool = False,
) -> ConnectionAccount:
    values: dict[str, Any] = {"is_gone": is_gone}
    if invert_sign is not None:
        values["invert_sign"] = invert_sign
    row = ConnectionAccount(
        connection_id=connection.id,
        external_id=external_id,
        name=name,
        kind=kind,
        mapping_mode=mode,
        account_id=None if target is None else target.id,
        **values,
    )
    db.add(row)
    await db.flush()
    for member, member_kind in members:
        db.add(
            ConnectionSplitMember(
                connection_account_id=row.id, account_id=member.id, kind=member_kind
            )
        )
    await db.flush()
    return row


async def reading(
    db, row: ConnectionAccount, day: date, balance: str, *, currency: str | None = "USD"
) -> BalanceReading:
    item = BalanceReading(
        connection_account_id=row.id, reading_date=day, balance=D(balance), currency=currency
    )
    db.add(item)
    await db.flush()
    return item


def configure_plaid(monkeypatch, environment: str = "production") -> None:
    monkeypatch.setattr(settings, "plaid_client_id", "test-client-id")
    monkeypatch.setattr(settings, "plaid_env", environment)
    if environment == "sandbox":
        monkeypatch.setattr(settings, "plaid_sandbox_secret", "test-sandbox-secret")
    else:
        monkeypatch.setattr(settings, "plaid_secret", "test-plaid-secret")


def configure_snaptrade(monkeypatch) -> None:
    monkeypatch.setattr(settings, "snaptrade_client_id", "test-client")
    monkeypatch.setattr(settings, "snaptrade_consumer_key", "test-consumer-key")


def plaid_account(
    account_id: str,
    current: float | str | None,
    *,
    kind: str = "depository",
    name: str = "Everyday Checking",
    currency: str = "USD",
) -> dict:
    return {
        "account_id": account_id,
        "name": name,
        "mask": "0000",
        "type": kind,
        "subtype": None,
        "balances": {"current": current, "available": None, "iso_currency_code": currency},
    }


def plaid_answer(item_id: str, accounts: list[dict], *, institution: str = "Example Bank") -> dict:
    return {
        "accounts": accounts,
        "item": {"item_id": item_id, "institution_id": "ins_1", "institution_name": institution},
    }


def plaid_error(code: str, *, status: int = 400, display: str | None = None) -> httpx.Response:
    return httpx.Response(
        status,
        json={
            "error_type": "ITEM_ERROR",
            "error_code": code,
            "error_message": "developer detail that must never be shown",
            "display_message": display,
        },
    )


def plaid_transaction(
    transaction_id: str | None,
    account_id: str | None,
    amount: float | str | None,
    *,
    date: str | None = "2026-11-12",
    authorized_date: str | None = None,
    name: str | None = "EXAMPLE MARKET 0042",
    merchant_name: str | None = "Example Market",
    pending: bool = False,
    primary: str | None = "FOOD_AND_DRINK",
    detailed: str | None = "FOOD_AND_DRINK_GROCERIES",
    currency: str | None = "USD",
    **extra,
) -> dict:
    """One entry of /transactions/sync's `added` or `modified`, as Plaid writes it. `extra`
    replaces or adds any field (a null `personal_finance_category`, an unofficial currency)."""
    category = None
    if primary is not None or detailed is not None:
        category = {"primary": primary, "detailed": detailed, "confidence_level": "HIGH"}
    return {
        "transaction_id": transaction_id,
        "account_id": account_id,
        "amount": amount,
        "iso_currency_code": currency,
        "unofficial_currency_code": None,
        "date": date,
        "authorized_date": authorized_date,
        "name": name,
        "merchant_name": merchant_name,
        "pending": pending,
        "pending_transaction_id": None,
        "personal_finance_category": category,
        **extra,
    }


def plaid_sync_page(
    *,
    added: list[dict] | tuple = (),
    modified: list[dict] | tuple = (),
    removed: list[str | dict] | tuple = (),
    next_cursor: str = "cursor-1",
    has_more: bool = False,
    status: str = "HISTORICAL_UPDATE_COMPLETE",
) -> dict:
    """One /transactions/sync answer. A removed entry given as a string is its transaction id."""
    return {
        "added": list(added),
        "modified": list(modified),
        "removed": [
            {"transaction_id": item} if isinstance(item, str) else item for item in removed
        ],
        "next_cursor": next_cursor,
        "has_more": has_more,
        "transactions_update_status": status,
        "accounts": [],
        "request_id": "req-1",
    }


Answer = dict | httpx.Response | Callable[[], Any]


class FakeProviders:
    """One MockTransport for both providers. `plaid[token]` answers /accounts/get for that
    access token (a dict is a 200 body, a Response is sent as is, a callable is called and may
    raise); `plaid_refreshed[token]` is when Plaid says it last refreshed that login (an ISO
    string; absent = Plaid does not say); `authorizations` and `snaptrade_accounts` answer
    SnapTrade's two listing calls.

    /transactions/sync serves `transaction_pages[token]` in order, one answer per request, and
    keeps the cursor each request sent in `sync_cursors[token]` (None when it sent none). With
    nothing queued for a token it answers one empty, complete page: a login whose transactions a
    test does not care about reads as caught up with nothing new. /sandbox/transactions/create
    keeps each call's list in `created_transactions[token]`."""

    def __init__(self) -> None:
        self.plaid: dict[str, Answer] = {}
        self.plaid_refreshed: dict[str, str] = {}
        self.transaction_pages: dict[str, list[Answer]] = {}
        self.sync_cursors: dict[str, list[str | None]] = {}
        self.created_transactions: dict[str, list[list[dict]]] = {}
        self.authorizations: list[dict] | httpx.Response = []
        self.snaptrade_accounts: list[dict] = []
        self.requests: list[httpx.Request] = []

    def install(self, monkeypatch) -> None:
        monkeypatch.setattr(factory, "TRANSPORT_OVERRIDE", httpx.MockTransport(self._handle))

    def paths(self) -> list[str]:
        return [request.url.path for request in self.requests]

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.host.endswith("plaid.com"):
            body = json.loads(request.content)
            token = body.get("access_token")
            if request.url.path == "/item/get":
                refreshed = self.plaid_refreshed.get(token)
                status = (
                    None
                    if refreshed is None
                    else {"transactions": {"last_successful_update": refreshed}}
                )
                return httpx.Response(200, json={"item": {}, "status": status})
            if request.url.path == "/transactions/sync":
                self.sync_cursors.setdefault(token, []).append(body.get("cursor"))
                queue = self.transaction_pages.get(token)
                if not queue:
                    return httpx.Response(200, json=plaid_sync_page(next_cursor="cursor-empty"))
                return _respond(queue.pop(0))
            if request.url.path == "/sandbox/transactions/create":
                self.created_transactions.setdefault(token, []).append(body["transactions"])
                return httpx.Response(200, json={"request_id": "req-1"})
            answer = self.plaid.get(token)
            if answer is None:
                return plaid_error("ITEM_NOT_FOUND")
            return _respond(answer)
        if request.url.path == "/authorizations":
            return _respond(self.authorizations)
        if request.url.path == "/accounts/all":
            return httpx.Response(200, json={"results": self.snaptrade_accounts})
        return httpx.Response(404, json={"detail": "not found"})


def _respond(answer: Any) -> httpx.Response:
    if callable(answer):
        answer = answer()
    if isinstance(answer, httpx.Response):
        return answer
    return httpx.Response(200, json=answer)


def snaptrade_login(login_id: str, *, name: str = "Example Brokerage", disabled: bool = False):
    return {"id": login_id, "brokerage": {"name": name, "slug": "EXAMPLE"}, "disabled": disabled}


def snaptrade_account(account_id: str, login_id: str, amount: float | None, **extra) -> dict:
    return {
        "id": account_id,
        "connection_id": login_id,
        "display_name": "Individual",
        "kind": "investment",
        "raw_type": "Individual",
        "net_value": {"amount": amount, "currency": "USD"},
        **extra,
    }
