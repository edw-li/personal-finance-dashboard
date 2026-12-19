"""Seeding helpers and fake providers for the account-connection sync, store and recorder tests
(2026-12-17 account connections spec §7-§9, §14).

The fakes answer through httpx.MockTransport only, set on factory.TRANSPORT_OVERRIDE, so no
test can reach a real host. Invented names, ids and figures only; the keys are obviously fake.
"""

import json
from collections.abc import Callable
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

import httpx

from app.config import settings
from app.models import (
    Account,
    AccountBalance,
    AppSetting,
    BalanceReading,
    Connection,
    ConnectionAccount,
    ConnectionSplitMember,
    EsppLot,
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
    holding_symbol: str | None = None,
    holding_less_loan: bool = False,
) -> ConnectionAccount:
    values: dict[str, Any] = {
        "is_gone": is_gone,
        "holding_symbol": holding_symbol,
        "holding_less_loan": holding_less_loan,
    }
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
    db,
    row: ConnectionAccount,
    day: date,
    balance: str,
    *,
    currency: str | None = "USD",
    shares: tuple[str, str, str | None] | None = None,
    holdings: list[tuple[str, str | None, str | None]] | None = None,
    cash: str | None = None,
) -> BalanceReading:
    """`shares` is the reading's share count: (symbol, units, price). `holdings` is what the
    account held, each (symbol, units, price) as the sync stores them; `cash` its cash."""
    counted: dict[str, Any] = {
        "holdings": None
        if holdings is None
        else [
            {"symbol": symbol, "name": None, "units": units, "price": price}
            for symbol, units, price in holdings
        ],
        "cash": None if cash is None else D(cash),
    }
    if shares is not None:
        symbol, units, price = shares
        counted |= {
            "stock_symbol": symbol,
            "stock_units": D(units),
            "stock_price": None if price is None else D(price),
        }
    item = BalanceReading(
        connection_account_id=row.id,
        reading_date=day,
        balance=D(balance),
        currency=currency,
        **counted,
    )
    db.add(item)
    await db.flush()
    return item


async def stock_plan(db, *, ticker: str | None = "ACME", lots=()):
    """A brokerage login whose one stock plan account fills two rows by shares; `lots` are
    (purchase day, shares, sold day or None)."""
    espp = await account(db, "Purchase Plan Shares", group="taxable", sort_order=1)
    awards = await account(db, "Award Shares", group="taxable", sort_order=2)
    brokerage = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    row = await external(
        db,
        brokerage,
        "st-1",
        kind="investment",
        mode="split",
        members=((espp, "espp"), (awards, "rest")),
        name="Stock Plan",
    )
    if ticker is not None:
        db.add(AppSetting(key="espp_ticker", value={"value": ticker}))
    for bought, shares, sold in lots:
        db.add(
            EsppLot(
                purchase_date=bought,
                qualifying_date=bought + timedelta(days=730),
                shares=D(shares),
                subscription_price=D("10"),
                purchase_fmv=D("12"),
                purchase_price=D("8.5"),
                sold_date=sold,
                sold_price=None if sold is None else D("15"),
            )
        )
    await db.commit()
    return espp, awards, row


async def treasury_split(
    db,
    *,
    symbol: str = "ACMT",
    less_loan: bool = False,
    invert_sign: bool | None = None,
    institution: str = "Example Brokerage",
):
    """A brokerage login whose one account fills two rows by one of its holdings: a treasury
    fund kept as savings, and everything else."""
    savings = await account(db, "Treasury Savings", group="cash", sort_order=1)
    invested = await account(db, "Brokerage Investments", group="taxable", sort_order=2)
    brokerage = await login(db, "auth-1", provider="snaptrade", institution=institution)
    row = await external(
        db,
        brokerage,
        "st-1",
        kind="investment",
        mode="split",
        members=((savings, "holding"), (invested, "rest")),
        name="Individual",
        holding_symbol=symbol,
        holding_less_loan=less_loan,
        invert_sign=invert_sign,
    )
    await db.commit()
    return savings, invested, row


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
    SnapTrade's two listing calls, `positions[account id]` answers that account's
    /positions/all (nothing set = an account that holds nothing), `balances[account id]` its
    /balances (nothing set = no balance rows, so no cash figure), and `activities[account id]`
    its /activities (nothing set = no activity at all).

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
        self.positions: dict[str, Answer] = {}
        self.balances: dict[str, Answer] = {}
        self.activities: dict[str, Answer] = {}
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
        parts = request.url.path.split("/")
        if parts[1] == "accounts" and parts[3:] == ["positions", "all"]:
            return _respond(self.positions.get(parts[2], {"results": []}))
        if parts[1] == "accounts" and parts[3:] == ["balances"]:
            return _respond(self.balances.get(parts[2], []))
        if parts[1] == "accounts" and parts[3:] == ["activities"]:
            return _respond(self.activities.get(parts[2], snaptrade_activities()))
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


def snaptrade_positions(*held: tuple[str, str, str | None]) -> dict:
    """One /positions/all answer: each holding is (symbol, units, price), as strings."""
    return {
        "results": [
            {
                "instrument": {"kind": "stock", "symbol": symbol, "raw_symbol": symbol},
                "units": units,
                "price": price,
                "currency": "USD",
            }
            for symbol, units, price in held
        ]
    }


def snaptrade_holding(
    symbol: str | None,
    units: object,
    price: object,
    *,
    kind: str | None = "stock",
    description: str | None = None,
    exchange: str | None = None,
    **extra,
) -> dict:
    """One entry of /positions/all's `results`, with the instrument's description and market.
    `extra` adds fields beside the figures (`cost_basis`, `cash_equivalent`)."""
    instrument: dict[str, Any] = {"symbol": symbol, "raw_symbol": symbol}
    if kind is not None:
        instrument["kind"] = kind
    if description is not None:
        instrument["description"] = description
    if exchange is not None:
        instrument["exchange"] = exchange
    return {
        "instrument": instrument,
        "units": units,
        "price": price,
        "currency": "USD",
        **extra,
    }


def snaptrade_balances(*rows: tuple[str, object]) -> list[dict]:
    """One /balances answer: each row is (currency code, cash)."""
    return [
        {"currency": {"code": code, "name": code}, "cash": cash, "buying_power": cash}
        for code, cash in rows
    ]


def snaptrade_deposit(
    symbol: str,
    units: str,
    trade_date: str,
    *,
    description: str = "RESTRICTED STOCK DEPOSIT",
    kind: str = "DEPOSIT",
) -> dict:
    """One row of /accounts/{id}/activities' `data` (positions spec §3)."""
    return {
        "id": f"activity-{symbol}-{trade_date}",
        "type": kind,
        "description": description,
        "symbol": {"id": "symbol-1", "symbol": symbol, "raw_symbol": symbol},
        "units": units,
        "price": 0,
        "amount": None,
        "trade_date": f"{trade_date}T00:00:00Z",
    }


def snaptrade_activities(*rows: dict) -> dict:
    """One /activities answer: every row in one page, newest first as the service answers."""
    return {"data": list(rows), "pagination": {"offset": 0, "limit": 1000, "total": len(rows)}}
