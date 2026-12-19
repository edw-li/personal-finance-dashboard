"""The account connections HTTP contract (2026-12-17 account connections spec §10, §14 "API").

The frontend was written against §10 key for key, so the shapes are asserted as exact key sets.
Providers answer through httpx.MockTransport on factory.TRANSPORT_OVERRIDE only; the keys are
obviously fake and every name and figure is invented."""

import asyncio
import hashlib
import json
import logging
from collections.abc import Callable
from datetime import UTC, date, datetime
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.api import connections as connections_api
from app.config import settings
from app.database import Base
from app.models import (
    AccountRule,
    BankTransactionFeed,
    Connection,
    ConnectionAccount,
    ConnectionSplitMember,
    Person,
    PortfolioLink,
    PositionTransaction,
    SyncMonth,
)
from app.services import clock
from app.services.connections import factory, sync
from app.services.connections.crypto import decrypt
from tests.connections_factories import (
    account,
    configure_plaid,
    configure_snaptrade,
    external,
    login,
    plaid_account,
    plaid_answer,
    plaid_error,
    plaid_sync_page,
    reading,
    snapshot,
    snaptrade_account,
    snaptrade_login,
)
from tests.test_position_store import held, read, security

BASE = "/api/v1/connections"
TODAY = date(2027, 1, 14)  # past the 10th: a read here never records a month

ACCESS_TOKEN = "access-production-TOKENTEXT-7f3a91"
PUBLIC_TOKEN = "public-production-PUBTEXT-2c8e44"
LINK_TOKEN = "link-production-LINKTEXT-5d1b07"
ITEM_ID = "item-new-1"
PORTAL = "https://portal.snaptrade.example/connect?session=PORTALTEXT"

OVERVIEW_KEYS = {
    "providers",
    "auto_record",
    "auto_record_spending",
    "connections",
    "coverage",
    "counts",
    "last_run",
    "runs",
    "next_run_at",
    "scheduler_running",
    "attention",
    "employer_ticker",
}
LOGIN_KEYS = {
    "id",
    "provider",
    "environment",
    "institution_name",
    "person_id",
    "status",
    "status_detail",
    "consent_expires_at",
    "last_synced_at",
    "created_at",
    "accounts",
}
ACCOUNT_KEYS = {
    "id",
    "name",
    "official_name",
    "mask",
    "kind",
    "subtype",
    "currency",
    "is_gone",
    "last_balance",
    "last_balance_at",
    "mapping",
    "shares",
    "portfolio_eligible",
    "portfolio_holdings",
    "portfolio",
}
PORTFOLIO_LINK_KEYS = {
    "account",
    "rest_account",
    "award_cost",
    "status",
    "paused_reason",
    "problem",
    "positions",
    "stand_ins",
    "needs_choice",
    "applied_at",
}
PREVIEW_KEYS = {
    "ready",
    "reason",
    "read_on",
    "read_at",
    "institution",
    "account_name",
    "account",
    "rest_account",
    "award_cost",
    "linked",
    "new_accounts",
    "awards",
    "tiles",
    "cost_before",
    "cost_after",
    "value_before",
    "value_after",
    "rows",
    "left_out",
    "dividends_removed",
}
PREVIEW_ROW_KEYS = {
    "key",
    "part",
    "account",
    "symbol",
    "name",
    "ticker",
    "security_id",
    "new_security",
    "public",
    "status",
    "before",
    "after",
    "cost_source",
    "stand_in",
    "carried",
    "kept",
    "realized",
}
RUN_KEYS = {"at", "trigger", "ok", "duration_ms", "connections", "month", "spending", "error"}
RUN_LOGIN_KEYS = {
    "connection_id",
    "provider",
    "institution_name",
    "ok",
    "accounts",
    "error",
    "transactions",
}
ROW_KEYS = {"account_id", "source", "value", "reading_date", "label", "note", "stored"}

Answer = dict | list | httpx.Response | Callable[[httpx.Request], Any]


class Providers:
    """Both providers behind one MockTransport, answering by path. A value is a 200 JSON body,
    a Response sent as is, or a callable (sync or async) given the request."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.answers: dict[str, Answer] = {
            "/link/token/create": {"link_token": LINK_TOKEN, "expiration": "2027-01-14T18:00:00Z"},
            "/item/public_token/exchange": {"access_token": ACCESS_TOKEN, "item_id": ITEM_ID},
            "/accounts/get": plaid_answer(
                ITEM_ID,
                [plaid_account("a-1", 1500.25), plaid_account("c-1", 80.5, kind="credit")],
            ),
            "/item/get": {"item": {}, "status": None},
            # A login read once has its transactions pulled too (spending-from-transactions
            # spec §5.3): caught up, with nothing new.
            "/transactions/sync": plaid_sync_page(next_cursor="cursor-empty"),
            "/item/remove": {"removed": True},
            "/snapTrade/login": {"redirectURI": PORTAL},
            "/authorizations": [],
            "/accounts/all": {"results": []},
        }

    def install(self, monkeypatch) -> None:
        monkeypatch.setattr(factory, "TRANSPORT_OVERRIDE", httpx.MockTransport(self._handle))

    def paths(self) -> list[str]:
        return [request.url.path for request in self.requests]

    def body(self, path: str) -> dict:
        found = [r for r in self.requests if r.url.path == path]
        assert found, f"no request to {path}"
        return json.loads(found[-1].content)

    async def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if path.startswith("/connection/"):
            answer = self.answers.get("/connection/", httpx.Response(204))
        else:
            answer = self.answers.get(path, httpx.Response(404, json={"detail": "not found"}))
        if callable(answer):
            answer = answer(request)
            if asyncio.iscoroutine(answer):
                answer = await answer
        if isinstance(answer, httpx.Response):
            return answer
        return httpx.Response(200, json=answer)


@pytest.fixture
def providers(monkeypatch) -> Providers:
    monkeypatch.setattr(clock, "product_today", lambda: TODAY)
    fake = Providers()
    fake.install(monkeypatch)
    return fake


@pytest.fixture
def plaid(providers, monkeypatch) -> Providers:
    configure_plaid(monkeypatch)
    return providers


@pytest.fixture
def snaptrade(providers, monkeypatch) -> Providers:
    configure_snaptrade(monkeypatch)
    return providers


async def fresh(db, model, key):
    return await db.get(model, key, populate_existing=True)


def coded(resp: httpx.Response, status: int, code: str) -> dict:
    assert resp.status_code == status, resp.text
    detail = resp.json()["detail"]
    assert isinstance(detail, dict) and detail["code"] == code, detail
    assert isinstance(detail["message"], str) and detail["message"]
    return detail


def sentence(resp: httpx.Response, status: int = 422) -> str:
    assert resp.status_code == status, resp.text
    detail = resp.json()["detail"]
    assert isinstance(detail, str), detail
    return detail


def exchange_body(**overrides) -> dict:
    return {
        "public_token": PUBLIC_TOKEN,
        "institution_id": "ins_9",
        "institution_name": "Example Bank",
        "person_id": None,
        "confirm_duplicate": False,
        **overrides,
    }


# --- auth ----------------------------------------------------------------------------------

ROUTES = [
    ("GET", "", None),
    ("GET", "/attention", None),
    ("GET", "/months/2027-01-01", None),
    ("POST", "/plaid/link-token", {"mode": "bank"}),
    ("POST", "/plaid/exchange", {"public_token": "x"}),
    ("POST", "/snaptrade/portal", {"return_url": "http://localhost:5173/settings"}),
    ("POST", "/snaptrade/reconcile", None),
    ("POST", "/1/refresh", None),
    ("PATCH", "/1", {"person_id": None}),
    ("DELETE", "/1", None),
    ("POST", "/sync", None),
    ("PUT", "/settings", {"auto_record": True}),
    ("PUT", "/accounts/1/mapping", {"mode": "ignored"}),
    ("GET", "/accounts/1/holdings", None),
    ("PUT", "/rules/1", {"kind": "carry_forward"}),
    ("DELETE", "/rules/1", None),
    ("POST", "/accounts/1/portfolio/preview", {"account": "Example Taxable"}),
    ("PUT", "/accounts/1/portfolio", {"account": "Example Taxable"}),
    ("DELETE", "/accounts/1/portfolio?rows=keep", None),
]


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
async def test_every_route_needs_a_session(client, method, path, body):
    resp = await client.request(method, BASE + path, json=body)
    assert resp.status_code == 401


# --- GET /connections ----------------------------------------------------------------------


async def test_the_overview_answers_the_contract_keys(auth_client, db, monkeypatch):
    configure_plaid(monkeypatch)  # production: the login below is one this server reads
    checking = await account(db, "Everyday Checking")
    bank = await login(db, "item-1")
    await external(db, bank, "a-1", mode="direct", target=checking)
    await db.commit()
    resp = await auth_client.get(BASE)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == OVERVIEW_KEYS
    assert set(body["providers"]) == {"plaid", "snaptrade"}
    assert set(body["providers"]["plaid"]) == {
        "configured",
        "environment",
        "items_used",
        "items_limit",
        "missing",
    }
    assert set(body["providers"]["snaptrade"]) == {"configured", "missing"}
    assert set(body["connections"][0]) == LOGIN_KEYS
    assert set(body["connections"][0]["accounts"][0]) == ACCOUNT_KEYS
    assert set(body["connections"][0]["accounts"][0]["mapping"]) == {
        "mode",
        "account_id",
        "invert_sign",
        "members",
        "holding_symbol",
        "holding_less_loan",
    }
    assert set(body["coverage"][0]) == {"account_id", "mechanism", "detail", "rule"}
    assert set(body["counts"]) == {"accounts", "synced", "estimated", "rule", "manual"}
    assert body["counts"]["synced"] == 1
    assert body["attention"] == []


# --- GET /connections/attention ------------------------------------------------------------


async def test_attention_counts_what_needs_the_reader(auth_client, db):
    # Nothing linked: nothing to count, and the sidebar draws no mark.
    assert (await auth_client.get(f"{BASE}/attention")).json() == {"count": 0}

    bank = await login(db, "item-1", institution="Example Bank")
    await login(db, "item-2", institution="Sample Bank")
    bank.status = "needs_reconnect"
    await external(
        db,
        await login(db, "item-3", institution="Third Bank"),
        "a-9",
        mode="direct",
        target=await account(db, "Everyday Checking"),
        name="Savings",
        is_gone=True,
    )
    await db.commit()

    resp = await auth_client.get(f"{BASE}/attention")
    assert resp.status_code == 200, resp.text
    # One login to sign in to again and one mapped account that is no longer listed. The count is
    # the length of the list the overview carries, so the page explains every one of them.
    assert resp.json() == {"count": 2}
    overview = (await auth_client.get(BASE)).json()
    assert overview["attention"] == [
        "Example Bank needs you to sign in again",
        "Third Bank no longer lists Savings, which fills a dashboard account",
    ]


async def test_attention_forgets_a_removed_login(auth_client, db):
    bank = await login(db, "item-1")
    bank.status = "error"
    await db.commit()
    assert (await auth_client.get(f"{BASE}/attention")).json() == {"count": 1}
    bank.status = "removed"
    await db.commit()
    assert (await auth_client.get(f"{BASE}/attention")).json() == {"count": 0}


# --- GET /connections/months/{month} -------------------------------------------------------


async def test_the_month_proposal_answers_the_contract(
    auth_client, db, engine, forbid_writes, monkeypatch
):
    configure_plaid(monkeypatch)
    checking = await account(db, "Everyday Checking", sort_order=1)
    savings = await account(db, "Savings", sort_order=2)
    loan = await account(db, "Car Loan", group="liability", sort_order=3)
    empty = await account(db, "New Account", sort_order=4)
    await snapshot(
        db,
        date(2026, 12, 1),
        {checking.id: "1000.00", savings.id: "250.00", loan.id: "-9000.00"},
    )
    await snapshot(db, date(2027, 1, 1), {checking.id: "1400.00", savings.id: "250.00"})
    bank = await login(db, "item-1")
    feed = await external(db, bank, "a-1", mode="direct", target=checking)
    await reading(db, feed, date(2027, 1, 2), "1500.25")
    db.add(AccountRule(account_id=loan.id, kind="monthly_step", amount=200))
    db.add(SyncMonth(month=date(2027, 1, 1), recorded_at=datetime(2027, 1, 2, 14, tzinfo=UTC)))
    await db.commit()

    async def counts() -> dict[str, int]:
        async with async_sessionmaker(engine)() as other:
            return {
                table.name: await other.scalar(select(func.count()).select_from(table))
                for table in Base.metadata.sorted_tables
            }

    before = await counts()
    with forbid_writes():
        resp = await auth_client.get(f"{BASE}/months/2027-01-01")
    assert resp.status_code == 200, resp.text
    assert await counts() == before
    body = resp.json()
    assert set(body) == {
        "month",
        "active",
        "recorded_automatically",
        "window_end",
        "rows",
        "summary",
    }
    assert (body["month"], body["active"], body["recorded_automatically"], body["window_end"]) == (
        "2027-01-01",
        True,
        True,
        "2027-01-10",
    )
    assert all(set(row) == ROW_KEYS for row in body["rows"])
    rows = {row["account_id"]: row for row in body["rows"]}
    assert rows[checking.id] == {
        "account_id": checking.id,
        "source": "synced",
        "value": "1500.25",
        "reading_date": "2027-01-02",
        "label": "Example Bank",
        "note": None,
        "stored": "1400.00",
    }
    assert (rows[savings.id]["source"], rows[savings.id]["value"]) == ("carried", "250.00")
    assert rows[loan.id]["source"] == "rule"
    assert (rows[loan.id]["value"], rows[loan.id]["stored"]) == ("-8800.00", None)
    assert rows[empty.id] == {
        "account_id": empty.id,
        "source": "none",
        "value": None,
        "reading_date": None,
        "label": None,
        "note": None,
        "stored": None,
    }
    assert body["summary"] == {
        "synced": 1,
        "estimated": 0,
        "rule": 1,
        "carried": 1,
        "none": 1,
        "differs": 1,
    }


async def test_a_month_not_recorded_by_the_job_says_so(auth_client, db):
    await account(db, "Everyday Checking")
    await db.commit()
    body = (await auth_client.get(f"{BASE}/months/2027-02-01")).json()
    assert (body["active"], body["recorded_automatically"]) == (False, False)


async def test_a_month_the_reader_took_over_is_no_longer_called_automatic(auth_client, db):
    """`recorded_automatically` is about the figures in front of the reader, not history: after
    an undo there are none, and after their own save (even one that changed nothing) the
    month is theirs."""
    checking = await account(db, "Everyday Checking")
    await snapshot(db, date(2027, 1, 1), {checking.id: "10.00"})
    db.add(SyncMonth(month=date(2027, 1, 1)))
    db.add(SyncMonth(month=date(2027, 2, 1)))  # recorded, then undone: no balances are left
    db.add(AccountRule(account_id=checking.id, kind="carry_forward"))
    await db.commit()

    async def automatic(month: str) -> bool:
        return (await auth_client.get(f"{BASE}/months/{month}")).json()["recorded_automatically"]

    assert await automatic("2027-01-01") is True
    assert await automatic("2027-02-01") is False
    saved = await auth_client.put(
        "/api/v1/net-worth/months/2027-01-01",
        json={"balances": [{"account_id": checking.id, "balance": "10.00"}]},
    )
    assert saved.status_code == 200, saved.text
    assert await automatic("2027-01-01") is False


@pytest.mark.parametrize("month", ["0001-01-01", "1999-12-01", "2200-02-01", "9999-12-01"])
async def test_a_month_outside_the_books_range_is_refused_not_an_error(auth_client, month):
    assert sentence(await auth_client.get(f"{BASE}/months/{month}")) == (
        "That month is outside the dashboard's range."
    )


async def test_an_id_too_large_for_the_database_is_refused_not_an_error(auth_client, plaid):
    huge = 2**31
    for response in (
        await auth_client.post(f"{BASE}/{huge}/refresh"),
        await auth_client.patch(f"{BASE}/{huge}", json={"person_id": None}),
        await auth_client.delete(f"{BASE}/{huge}"),
        await auth_client.put(f"{BASE}/accounts/{huge}/mapping", json={"mode": "ignored"}),
        await auth_client.delete(f"{BASE}/rules/{huge}"),
        await auth_client.post(f"{BASE}/0/refresh"),
    ):
        assert response.status_code == 422, (response.request.url, response.text)


async def test_the_month_must_be_a_first(auth_client):
    resp = await auth_client.get(f"{BASE}/months/2027-01-02")
    assert resp.status_code == 422


# --- POST /plaid/link-token ----------------------------------------------------------------


async def test_a_link_token_needs_plaid_set_up(auth_client, providers):
    coded(
        await auth_client.post(f"{BASE}/plaid/link-token", json={"mode": "bank"}),
        409,
        "plaid_not_configured",
    )
    assert providers.requests == []


@pytest.mark.parametrize("mode", ["bank", "investment"])
async def test_a_link_token_for_a_new_login(auth_client, plaid, mode):
    resp = await auth_client.post(f"{BASE}/plaid/link-token", json={"mode": mode})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"link_token": LINK_TOKEN, "expiration": "2027-01-14T18:00:00Z"}
    sent = plaid.body("/link/token/create")
    assert "access_token" not in sent and sent["products"]


async def test_no_new_production_login_past_the_lifetime_limit(auth_client, db, plaid):
    for index in range(10):
        await login(db, f"item-{index}", status="removed" if index % 2 else "active")
    await db.commit()
    for mode in ("bank", "investment"):
        coded(
            await auth_client.post(f"{BASE}/plaid/link-token", json={"mode": mode}),
            409,
            "plaid_limit_reached",
        )
    assert plaid.requests == []


async def test_the_sandbox_has_no_limit(auth_client, db, providers, monkeypatch):
    configure_plaid(monkeypatch, "sandbox")
    for index in range(10):
        await login(db, f"item-{index}")
    await db.commit()
    resp = await auth_client.post(f"{BASE}/plaid/link-token", json={"mode": "bank"})
    assert resp.status_code == 200, resp.text


async def test_update_mode_passes_the_logins_own_token(auth_client, db, plaid):
    for index in range(10):
        await login(db, f"item-{index}")  # at the limit: a reconnect spends nothing
    bank = await login(db, "item-x", token="access-reconnect-TOKENTEXT")
    await db.commit()
    resp = await auth_client.post(
        f"{BASE}/plaid/link-token", json={"mode": "update", "connection_id": bank.id}
    )
    assert resp.status_code == 200, resp.text
    assert set(resp.json()) == {"link_token", "expiration"}
    sent = plaid.body("/link/token/create")
    assert sent["access_token"] == "access-reconnect-TOKENTEXT"
    assert "products" not in sent


async def test_update_mode_needs_a_plaid_login_that_is_not_removed(auth_client, db, plaid):
    removed = await login(db, "item-1", status="removed")
    brokerage = await login(db, "auth-1", provider="snaptrade")
    await db.commit()
    missing = await auth_client.post(f"{BASE}/plaid/link-token", json={"mode": "update"})
    assert sentence(missing) == "Name the login to reconnect."
    for connection_id in (removed.id, brokerage.id, 9999):
        resp = await auth_client.post(
            f"{BASE}/plaid/link-token", json={"mode": "update", "connection_id": connection_id}
        )
        assert resp.status_code == 404, resp.text
    assert plaid.requests == []


async def test_a_provider_failure_is_coded(auth_client, plaid):
    plaid.answers["/link/token/create"] = httpx.Response(503)
    detail = coded(
        await auth_client.post(f"{BASE}/plaid/link-token", json={"mode": "bank"}),
        502,
        "provider_unavailable",
    )
    assert detail["message"] == "Plaid answered with an error (HTTP 503)."
    plaid.answers["/link/token/create"] = plaid_error("INVALID_FIELD", display="Bad request.")
    detail = coded(
        await auth_client.post(f"{BASE}/plaid/link-token", json={"mode": "bank"}),
        502,
        "provider_error",
    )
    assert detail["message"] == "Bad request."


async def test_an_unexpected_failure_becomes_a_fixed_sentence(auth_client, plaid, caplog):
    def explode(request):
        raise RuntimeError("raw-internal-TEXT")

    plaid.answers["/link/token/create"] = explode
    caplog.set_level(logging.DEBUG)
    detail = coded(
        await auth_client.post(f"{BASE}/plaid/link-token", json={"mode": "bank"}),
        502,
        "provider_error",
    )
    assert "raw-internal-TEXT" not in detail["message"]
    assert "raw-internal-TEXT" not in caplog.text
    assert "RuntimeError" in caplog.text


# --- POST /plaid/exchange ------------------------------------------------------------------


async def test_the_exchange_saves_the_login_and_reads_it(auth_client, db, engine, plaid):
    person = Person(name="Alex")
    db.add(person)
    await db.commit()
    resp = await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body(person_id=person.id))
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert set(body) == LOGIN_KEYS
    assert (body["provider"], body["environment"], body["status"], body["person_id"]) == (
        "plaid",
        "production",
        "active",
        person.id,
    )
    assert body["institution_name"] == "Example Bank"
    assert [a["mapping"]["mode"] for a in body["accounts"]] == ["unmapped", "unmapped"]
    assert body["accounts"][1]["mapping"]["invert_sign"] is True  # the credit account
    assert plaid.paths() == [
        "/item/public_token/exchange",
        "/accounts/get",
        "/item/get",
        "/transactions/sync",
    ]
    async with async_sessionmaker(engine)() as other:
        stored = await other.get(Connection, body["id"])
        assert (stored.external_id, stored.institution_id) == (ITEM_ID, "ins_1")
        assert decrypt(stored.secret) == ACCESS_TOKEN


async def test_the_token_is_committed_before_the_first_read_and_survives_its_failure(
    auth_client, engine, plaid
):
    seen = {}

    async def failing_read(request):
        # Asked of a separate session while Plaid is being read: the row must already be there.
        async with async_sessionmaker(engine)() as other:
            row = (await other.execute(select(Connection))).scalar_one()
            seen["secret"] = row.secret
        return httpx.Response(500)

    plaid.answers["/accounts/get"] = failing_read
    resp = await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body())
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["status"] == "error"
    assert body["status_detail"] == "Plaid answered with an error (HTTP 500)."
    assert seen["secret"] is not None and decrypt(seen["secret"]) == ACCESS_TOKEN
    async with async_sessionmaker(engine)() as other:
        stored = await other.get(Connection, body["id"])
        assert stored.status == "error" and decrypt(stored.secret) == ACCESS_TOKEN


async def test_a_login_that_needs_signing_in_is_saved_as_such(auth_client, plaid):
    answer = plaid_answer(ITEM_ID, [plaid_account("a-1", 10)])
    answer["item"]["error"] = {"error_code": "ITEM_LOGIN_REQUIRED"}
    plaid.answers["/accounts/get"] = answer
    resp = await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body())
    assert resp.status_code == 201, resp.text
    assert resp.json()["status"] == "needs_reconnect"


async def test_a_duplicate_institution_is_asked_about_before_anything_is_exchanged(
    auth_client, db, plaid
):
    existing = await login(db, "item-1")
    existing.institution_id = "ins_9"
    await db.commit()
    detail = coded(
        await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body()),
        409,
        "duplicate_institution",
    )
    assert detail["connection_id"] == existing.id
    assert detail["message"] == "You already have a login at Example Bank."
    assert "/item/public_token/exchange" not in plaid.paths()

    resp = await auth_client.post(
        f"{BASE}/plaid/exchange", json=exchange_body(confirm_duplicate=True)
    )
    assert resp.status_code == 201, resp.text


async def test_a_removed_or_sandbox_login_is_no_duplicate(auth_client, db, plaid):
    removed = await login(db, "item-1", status="removed")
    removed.institution_id = "ins_9"
    sandbox = await login(db, "item-2", environment="sandbox")
    sandbox.institution_id = "ins_9"
    await db.commit()
    resp = await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body())
    assert resp.status_code == 201, resp.text


async def test_the_exchange_rechecks_the_limit(auth_client, db, plaid):
    for index in range(10):
        await login(db, f"item-{index}", status="removed")
    await db.commit()
    coded(
        await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body()),
        409,
        "plaid_limit_reached",
    )
    assert plaid.requests == []


async def test_an_unknown_person_is_refused_before_anything_is_exchanged(auth_client, plaid):
    resp = await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body(person_id=9999))
    assert sentence(resp) == "There is no household member 9999."
    assert plaid.requests == []


async def test_the_exchange_needs_plaid_set_up(auth_client, providers):
    coded(
        await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body()),
        409,
        "plaid_not_configured",
    )


async def test_a_refused_public_token_saves_nothing(auth_client, db, plaid):
    plaid.answers["/item/public_token/exchange"] = plaid_error("INVALID_PUBLIC_TOKEN")
    coded(
        await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body()),
        502,
        "provider_error",
    )
    assert await db.scalar(select(func.count()).select_from(Connection)) == 0


async def test_a_repeated_exchange_answers_the_same_login_and_asks_plaid_nothing(
    auth_client, db, plaid
):
    first = await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body())
    assert first.status_code == 201, first.text
    asked = len(plaid.requests)
    again = await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body())
    assert again.status_code == 201, again.text
    assert again.json()["id"] == first.json()["id"]
    assert len(plaid.requests) == asked
    assert await db.scalar(select(func.count()).select_from(Connection)) == 1
    # Only a hash is remembered, never the token itself.
    remembered = list(connections_api.RECENT_EXCHANGES)
    assert remembered == [hashlib.sha256(PUBLIC_TOKEN.encode()).hexdigest()]


async def test_a_save_that_fails_after_plaid_made_the_token_is_finished_by_the_repeat(
    auth_client, db, plaid, monkeypatch
):
    """Plaid counts the login the moment it makes the access token, and exchanges a public
    token once: a token lost between its answer and the commit would be a login spent for
    nothing. It is held until the save succeeds."""
    real = connections_api._save_login
    attempts = []

    async def failing_once(*args, **kwargs):
        attempts.append(1)
        if len(attempts) == 1:
            raise RuntimeError("the database went away")
        return await real(*args, **kwargs)

    monkeypatch.setattr(connections_api, "_save_login", failing_once)
    with pytest.raises(RuntimeError):
        await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body())
    await db.rollback()
    assert await db.scalar(select(func.count()).select_from(Connection)) == 0
    # Held under the public token's hash, encrypted, and nowhere in the clear.
    ((digest, (held, item_id)),) = connections_api.PENDING_SAVES.items()
    assert digest == hashlib.sha256(PUBLIC_TOKEN.encode()).hexdigest()
    assert held != ACCESS_TOKEN and decrypt(held) == ACCESS_TOKEN and item_id == ITEM_ID

    again = await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body())
    assert again.status_code == 201, again.text
    assert plaid.paths().count("/item/public_token/exchange") == 1  # Plaid is not asked twice
    saved = (await db.execute(select(Connection))).scalar_one()
    assert decrypt(saved.secret) == ACCESS_TOKEN and saved.external_id == ITEM_ID
    assert connections_api.PENDING_SAVES == {}
    assert connections_api.recalled_exchange(PUBLIC_TOKEN) == saved.id


async def test_a_held_token_is_not_kept_once_the_login_is_saved(auth_client, plaid):
    resp = await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body())
    assert resp.status_code == 201, resp.text
    assert connections_api.PENDING_SAVES == {}


async def test_an_exchange_waits_for_one_already_in_flight(auth_client, db, plaid):
    """A repeat sent while the first is still with Plaid must not hand Plaid the same token:
    it waits, and is then answered with the login the first one saved."""
    first = await auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body())
    assert first.status_code == 201, first.text
    asked = len(plaid.requests)
    async with connections_api._EXCHANGE_LOCK:
        waiting = asyncio.create_task(
            auth_client.post(f"{BASE}/plaid/exchange", json=exchange_body())
        )
        await asyncio.sleep(0.2)
        assert not waiting.done()
    again = await waiting
    assert again.status_code == 201 and again.json()["id"] == first.json()["id"]
    assert len(plaid.requests) == asked


def test_the_remembered_exchanges_are_bounded():
    for index in range(connections_api.RECENT_EXCHANGES_KEEP + 5):
        connections_api.remember_exchange(f"public-{index}", index)
    assert len(connections_api.RECENT_EXCHANGES) == connections_api.RECENT_EXCHANGES_KEEP
    assert connections_api.recalled_exchange("public-0") is None
    last = connections_api.RECENT_EXCHANGES_KEEP + 4
    assert connections_api.recalled_exchange(f"public-{last}") == last


# --- POST /snaptrade/portal ----------------------------------------------------------------


async def test_the_portal_needs_snaptrade_set_up(auth_client, providers):
    coded(
        await auth_client.post(
            f"{BASE}/snaptrade/portal", json={"return_url": "http://localhost:5173/settings"}
        ),
        409,
        "snaptrade_not_configured",
    )


async def test_the_portal_answers_its_address_for_a_return_to_this_dashboard(
    auth_client, snaptrade, monkeypatch
):
    monkeypatch.setattr(settings, "cors_origins", "http://localhost:5173")
    monkeypatch.setattr(settings, "public_url", "https://finance.example.com")
    for url in (
        "http://localhost:5173/settings",
        "https://finance.example.com/settings",
        "https://FINANCE.example.com:443/settings?x=1",
    ):
        resp = await auth_client.post(f"{BASE}/snaptrade/portal", json={"return_url": url})
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"redirect_uri": PORTAL}
    sent = snaptrade.body("/snapTrade/login")
    assert sent["customRedirect"] == "https://FINANCE.example.com:443/settings?x=1"
    assert "reconnect" not in sent


@pytest.mark.parametrize(
    "url",
    [
        "https://elsewhere.example.com/settings",
        "http://finance.example.com/settings",  # another scheme is another origin
        "https://finance.example.com:8443/settings",
        "javascript:alert(1)",
        "ftp://finance.example.com/settings",
        "/settings",
        "not a url",
        # Read one way by urlsplit and another by a browser, which takes a backslash for a
        # slash and so goes to the first host.
        "https://elsewhere.example.com\\@finance.example.com/settings",
        "https://finance.example.com\\.elsewhere.example.com/settings",
        "https://reader@finance.example.com/settings",
        "https://reader:secret@finance.example.com/settings",
        "https://finance.example.com:0/settings",
        " https://finance.example.com/settings",
        "https://finance.example.com/settings\n",
        "https://finance.example.com/set tings",
        "https://finance.example.com/settings\x00",
    ],
)
async def test_the_portal_refuses_a_return_elsewhere(auth_client, snaptrade, monkeypatch, url):
    monkeypatch.setattr(settings, "public_url", "https://finance.example.com")
    resp = await auth_client.post(f"{BASE}/snaptrade/portal", json={"return_url": url})
    assert sentence(resp) == "The return address must be on this dashboard's own address."
    assert snaptrade.requests == []


async def test_the_portal_reconnects_a_named_login(auth_client, db, snaptrade):
    brokerage = await login(db, "auth-1", provider="snaptrade")
    removed = await login(db, "auth-2", provider="snaptrade", status="removed")
    bank = await login(db, "item-1")
    await db.commit()
    url = "http://localhost:5173/settings"
    resp = await auth_client.post(
        f"{BASE}/snaptrade/portal", json={"return_url": url, "connection_id": brokerage.id}
    )
    assert resp.status_code == 200, resp.text
    assert snaptrade.body("/snapTrade/login")["reconnect"] == "auth-1"
    for other in (removed.id, bank.id, 9999):
        resp = await auth_client.post(
            f"{BASE}/snaptrade/portal", json={"return_url": url, "connection_id": other}
        )
        assert resp.status_code == 404, resp.text


# --- POST /snaptrade/reconcile -------------------------------------------------------------


async def test_reconcile_adds_the_logins_the_portal_made(auth_client, db, snaptrade):
    known = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    await db.commit()
    snaptrade.answers["/authorizations"] = [
        snaptrade_login("auth-1"),
        snaptrade_login("auth-2", name="Sample Brokerage"),
    ]
    snaptrade.answers["/accounts/all"] = {"results": [snaptrade_account("s-1", "auth-2", 2500.5)]}
    resp = await auth_client.post(f"{BASE}/snaptrade/reconcile")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == {"added", "already_linked", "connections"}
    assert body["already_linked"] is None
    assert body["added"] == 1
    assert [c["institution_name"] for c in body["connections"]] == [
        "Example Brokerage",
        "Sample Brokerage",
    ]
    assert body["connections"][0]["id"] == known.id
    assert all(set(c) == LOGIN_KEYS for c in body["connections"])
    assert body["connections"][1]["accounts"][0]["last_balance"] == "2500.50"

    again = await auth_client.post(f"{BASE}/snaptrade/reconcile")
    assert again.json()["added"] == 0


async def test_reconcile_says_which_login_the_portal_signed_in_to_again(auth_client, db, snaptrade):
    known = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    await login(db, "auth-9", provider="snaptrade", status="removed")
    await db.commit()
    snaptrade.answers["/authorizations"] = [
        snaptrade_login("auth-1"),
        snaptrade_login("auth-2", name="Sample Brokerage"),
    ]
    snaptrade.answers["/accounts/all"] = {"results": []}

    async def named(connection_id: str | None) -> dict:
        resp = await auth_client.post(
            f"{BASE}/snaptrade/reconcile", json={"connection_id": connection_id}
        )
        assert resp.status_code == 200, resp.text
        return resp.json()

    # The portal named a login this read is the first to see: it arrived, it was not held already.
    first = await named("auth-2")
    assert (first["added"], first["already_linked"]) == (1, None)
    # It named one the dashboard had before the read: SnapTrade signed in to that one again.
    again = await named("auth-1")
    assert (again["added"], again["already_linked"]) == (0, known.id)
    # A login removed here, one nobody has, and no name at all are none of the reader's logins.
    for other in ("auth-9", "auth-404", "", None):
        assert (await named(other))["already_linked"] is None
    # A name longer than any id SnapTrade gives is refused before anything is asked.
    asked = len(snaptrade.requests)
    resp = await auth_client.post(f"{BASE}/snaptrade/reconcile", json={"connection_id": "x" * 65})
    assert resp.status_code == 422, resp.text
    assert len(snaptrade.requests) == asked


async def test_reconcile_waits_for_no_one_while_a_read_runs(auth_client, snaptrade):
    async with sync._LOCK:
        coded(await auth_client.post(f"{BASE}/snaptrade/reconcile"), 409, "sync_busy")
    assert snaptrade.requests == []


async def test_reconcile_answers_a_listing_failure(auth_client, snaptrade):
    snaptrade.answers["/authorizations"] = httpx.Response(503)
    coded(await auth_client.post(f"{BASE}/snaptrade/reconcile"), 502, "provider_unavailable")
    snaptrade.answers["/authorizations"] = httpx.Response(401)
    detail = coded(await auth_client.post(f"{BASE}/snaptrade/reconcile"), 502, "provider_error")
    assert detail["message"] == "SnapTrade refused the API key."


async def test_reconcile_needs_snaptrade_set_up(auth_client, providers):
    coded(await auth_client.post(f"{BASE}/snaptrade/reconcile"), 409, "snaptrade_not_configured")


async def test_the_listing_step_is_public_and_holds_the_lock_through_exclusive(db, snaptrade):
    snaptrade.answers["/authorizations"] = [snaptrade_login("auth-1")]
    async with sync.exclusive():
        assert sync._LOCK.locked()
        with pytest.raises(sync.SyncBusy):
            async with sync.exclusive():
                pass
        entries, error = await sync.sync_snaptrade(
            db, factory.snaptrade_client(), today=TODAY, now=datetime.now(UTC)
        )
    assert error is None and [entry["ok"] for entry in entries] == [True]
    assert not sync._LOCK.locked()


# --- POST /{id}/refresh --------------------------------------------------------------------


async def test_refresh_reads_the_login_now(auth_client, db, plaid):
    bank = await login(db, "item-1", token=ACCESS_TOKEN)
    bank_id = bank.id
    await db.commit()
    resp = await auth_client.post(f"{BASE}/{bank_id}/refresh")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == LOGIN_KEYS
    assert body["status"] == "active" and len(body["accounts"]) == 2
    assert body["last_synced_at"] is not None


async def test_a_refresh_waits_for_a_read_already_running(auth_client, db, plaid):
    """Beside the daily read the two would each insert the login's new accounts; refused as
    busy, a reader who has just signed in again would see a failure."""
    bank = await login(db, "item-1", token=ACCESS_TOKEN)
    bank_id = bank.id
    await db.commit()
    async with sync._LOCK:
        waiting = asyncio.create_task(auth_client.post(f"{BASE}/{bank_id}/refresh"))
        await asyncio.sleep(0.2)
        assert not waiting.done() and plaid.requests == []
    resp = await waiting
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "active"


async def test_a_refresh_that_finds_a_sign_in_needed_answers_the_login(auth_client, db, plaid):
    bank = await login(db, "item-1", token=ACCESS_TOKEN)
    bank_id = bank.id
    await db.commit()
    plaid.answers["/accounts/get"] = plaid_error("ITEM_LOGIN_REQUIRED")
    resp = await auth_client.post(f"{BASE}/{bank_id}/refresh")
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "needs_reconnect"


async def test_a_refresh_that_cannot_reach_the_provider_is_coded(auth_client, db, plaid):
    bank = await login(db, "item-1", token=ACCESS_TOKEN)
    bank_id = bank.id
    await db.commit()
    plaid.answers["/accounts/get"] = httpx.Response(503)
    coded(await auth_client.post(f"{BASE}/{bank_id}/refresh"), 502, "provider_unavailable")
    assert (await fresh(db, Connection, bank_id)).status == "active"
    plaid.answers["/accounts/get"] = plaid_error("INVALID_FIELD")
    detail = coded(await auth_client.post(f"{BASE}/{bank_id}/refresh"), 502, "provider_error")
    assert detail["message"] == "Plaid refused the request (INVALID_FIELD)."


async def test_refresh_re_arms_a_feed_that_did_not_share_transactions(auth_client, db, plaid):
    """After a reconnect a login set aside as not sharing transactions is asked again, in the
    same read (spending-from-transactions spec §5.2, §9.7); another login's feed is not."""
    bank = await login(db, "item-1", token=ACCESS_TOKEN)
    other = await login(db, "item-2", institution="Example Credit Union")
    bank_id, other_id = bank.id, other.id
    for connection in (bank, other):
        db.add(
            BankTransactionFeed(
                connection_id=connection.id,
                status="none",
                detail="This login does not share transactions.",
            )
        )
    await db.commit()
    resp = await auth_client.post(f"{BASE}/{bank_id}/refresh")
    assert resp.status_code == 200, resp.text
    assert "/transactions/sync" in plaid.paths()
    refreshed = await fresh(db, BankTransactionFeed, bank_id)
    assert (refreshed.status, refreshed.detail) == ("complete", None)
    untouched = await fresh(db, BankTransactionFeed, other_id)
    assert (untouched.status, untouched.detail) == (
        "none",
        "This login does not share transactions.",
    )


async def test_a_re_armed_feed_stays_armed_when_the_read_finds_a_sign_in_needed(
    auth_client, db, plaid
):
    bank = await login(db, "item-1", token=ACCESS_TOKEN)
    bank_id = bank.id
    db.add(BankTransactionFeed(connection_id=bank_id, status="none", detail="Not shared."))
    await db.commit()
    plaid.answers["/accounts/get"] = plaid_error("ITEM_LOGIN_REQUIRED")
    resp = await auth_client.post(f"{BASE}/{bank_id}/refresh")
    assert resp.json()["status"] == "needs_reconnect"
    assert "/transactions/sync" not in plaid.paths()
    feed = await fresh(db, BankTransactionFeed, bank_id)
    assert (feed.status, feed.detail) == ("waiting", None)


@pytest.mark.parametrize("status", ["waiting", "recent", "complete"])
async def test_refresh_leaves_a_feed_in_any_other_status_to_the_read(
    auth_client, db, plaid, status
):
    bank = await login(db, "item-1", token=ACCESS_TOKEN)
    bank_id = bank.id
    db.add(BankTransactionFeed(connection_id=bank_id, status=status, cursor="cursor-0"))
    await db.commit()
    plaid.answers["/accounts/get"] = plaid_error("ITEM_LOGIN_REQUIRED")
    await auth_client.post(f"{BASE}/{bank_id}/refresh")
    feed = await fresh(db, BankTransactionFeed, bank_id)
    assert (feed.status, feed.cursor) == (status, "cursor-0")


async def test_refresh_needs_a_login_that_is_not_removed(auth_client, db, plaid):
    removed = await login(db, "item-1", status="removed")
    await db.commit()
    for connection_id in (removed.id, 9999):
        assert (await auth_client.post(f"{BASE}/{connection_id}/refresh")).status_code == 404


async def test_refresh_needs_the_provider_set_up(auth_client, db, providers):
    bank = await login(db, "item-1")
    brokerage = await login(db, "auth-1", provider="snaptrade")
    await db.commit()
    coded(await auth_client.post(f"{BASE}/{bank.id}/refresh"), 409, "plaid_not_configured")
    coded(await auth_client.post(f"{BASE}/{brokerage.id}/refresh"), 409, "snaptrade_not_configured")


# --- PATCH /{id} ---------------------------------------------------------------------------


async def test_patch_says_whose_login_it_is(auth_client, db):
    person = Person(name="Alex")
    db.add(person)
    bank = await login(db, "item-1")
    await db.commit()
    resp = await auth_client.patch(f"{BASE}/{bank.id}", json={"person_id": person.id})
    assert resp.status_code == 200, resp.text
    assert set(resp.json()) == LOGIN_KEYS and resp.json()["person_id"] == person.id
    resp = await auth_client.patch(f"{BASE}/{bank.id}", json={"person_id": None})
    assert resp.json()["person_id"] is None
    assert sentence(await auth_client.patch(f"{BASE}/{bank.id}", json={"person_id": 9999})) == (
        "There is no household member 9999."
    )
    assert (await auth_client.patch(f"{BASE}/9999", json={"person_id": None})).status_code == 404


# --- DELETE /{id} --------------------------------------------------------------------------


async def linked_bank(db):
    checking = await account(db, "Everyday Checking")
    pre_tax = await account(db, "Plan Pre-tax", group="retirement")
    roth = await account(db, "Plan Roth", group="retirement")
    bank = await login(db, "item-1", token=ACCESS_TOKEN)
    direct = await external(db, bank, "a-1", mode="direct", target=checking)
    split = await external(
        db,
        bank,
        "p-1",
        kind="investment",
        mode="split",
        members=((pre_tax, "pre_tax"), (roth, "roth")),
    )
    await db.commit()
    return bank.id, direct.id, split.id


async def assert_removed(db, bank_id, direct_id, split_id):
    connection = await fresh(db, Connection, bank_id)
    assert connection.status == "removed"
    assert connection.removed_at is not None and connection.secret is None
    for row_id in (direct_id, split_id):
        row = await fresh(db, ConnectionAccount, row_id)
        assert (row.mapping_mode, row.account_id) == ("unmapped", None)
    members = await db.scalar(select(func.count()).select_from(ConnectionSplitMember))
    assert members == 0


async def test_removing_a_plaid_login_keeps_its_row_and_its_slot(auth_client, db, plaid):
    bank_id, direct_id, split_id = await linked_bank(db)
    resp = await auth_client.delete(f"{BASE}/{bank_id}")
    assert resp.status_code == 204, resp.text
    assert plaid.body("/item/remove")["access_token"] == ACCESS_TOKEN
    await assert_removed(db, bank_id, direct_id, split_id)
    overview = (await auth_client.get(BASE)).json()
    assert overview["connections"] == []
    assert overview["providers"]["plaid"]["items_used"] == 1
    assert (await auth_client.delete(f"{BASE}/{bank_id}")).status_code == 404


async def test_removing_while_plaid_is_unreachable_changes_nothing(auth_client, db, plaid):
    bank_id, direct_id, _ = await linked_bank(db)
    plaid.answers["/item/remove"] = httpx.Response(503)
    coded(await auth_client.delete(f"{BASE}/{bank_id}"), 502, "provider_unavailable")
    connection = await fresh(db, Connection, bank_id)
    assert connection.status == "active" and connection.secret is not None
    assert (await fresh(db, ConnectionAccount, direct_id)).mapping_mode == "direct"


@pytest.mark.parametrize("code", ["ITEM_NOT_FOUND", "INVALID_ACCESS_TOKEN"])
async def test_a_login_plaid_already_dropped_is_still_removed(auth_client, db, plaid, code):
    bank_id, direct_id, split_id = await linked_bank(db)
    plaid.answers["/item/remove"] = plaid_error(code)
    assert (await auth_client.delete(f"{BASE}/{bank_id}")).status_code == 204
    await assert_removed(db, bank_id, direct_id, split_id)


async def test_a_token_that_no_longer_decrypts_is_removed_without_asking_plaid(
    auth_client, db, plaid
):
    bank_id, direct_id, split_id = await linked_bank(db)
    connection = await fresh(db, Connection, bank_id)
    connection.secret = "not-a-fernet-token"
    await db.commit()
    assert (await auth_client.delete(f"{BASE}/{bank_id}")).status_code == 204
    assert plaid.requests == []
    await assert_removed(db, bank_id, direct_id, split_id)


async def test_removing_a_snaptrade_login(auth_client, db, snaptrade):
    brokerage = await login(db, "auth-1", provider="snaptrade")
    gone = await login(db, "auth-2", provider="snaptrade")
    brokerage_id, gone_id = brokerage.id, gone.id
    await db.commit()
    assert (await auth_client.delete(f"{BASE}/{brokerage_id}")).status_code == 204
    assert snaptrade.requests[-1].method == "DELETE"
    assert snaptrade.requests[-1].url.path == "/connection/auth-1"
    assert (await fresh(db, Connection, brokerage_id)).status == "removed"
    snaptrade.answers["/connection/"] = httpx.Response(404, json={"detail": "gone"})
    assert (await auth_client.delete(f"{BASE}/{gone_id}")).status_code == 204
    assert (await fresh(db, Connection, gone_id)).status == "removed"


async def test_a_snaptrade_404_removes_nothing_while_the_login_is_still_listed(
    auth_client, db, snaptrade
):
    """Any wrong path answers 404 too. Taken as "already gone", the login would be hidden here
    for good while it lived on at SnapTrade."""
    brokerage = await login(db, "auth-1", provider="snaptrade")
    brokerage_id = brokerage.id
    await db.commit()
    snaptrade.answers["/connection/"] = httpx.Response(404, json={"detail": "not found"})
    snaptrade.answers["/authorizations"] = [snaptrade_login("auth-1")]
    detail = coded(await auth_client.delete(f"{BASE}/{brokerage_id}"), 502, "provider_error")
    assert detail["message"] == (
        "SnapTrade still lists this connection; it was not removed. Try again."
    )
    assert (await fresh(db, Connection, brokerage_id)).status == "active"
    # No longer listed: the 404 was the truth.
    snaptrade.answers["/authorizations"] = [snaptrade_login("auth-other")]
    assert (await auth_client.delete(f"{BASE}/{brokerage_id}")).status_code == 204
    assert (await fresh(db, Connection, brokerage_id)).status == "removed"


async def test_removing_needs_the_provider_set_up_and_no_read_running(auth_client, db, plaid):
    bank_id, *_ = await linked_bank(db)
    async with sync._LOCK:
        coded(await auth_client.delete(f"{BASE}/{bank_id}"), 409, "sync_busy")
    brokerage = await login(db, "auth-1", provider="snaptrade")
    await db.commit()
    coded(await auth_client.delete(f"{BASE}/{brokerage.id}"), 409, "snaptrade_not_configured")
    assert plaid.requests == []


# --- POST /sync, PUT /settings -------------------------------------------------------------


async def test_sync_answers_the_run_record(auth_client, db, plaid):
    await login(db, "item-1", token=ACCESS_TOKEN)
    await db.commit()
    resp = await auth_client.post(f"{BASE}/sync")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == RUN_KEYS
    assert body["trigger"] == "manual" and body["ok"] is True
    assert set(body["connections"][0]) == RUN_LOGIN_KEYS
    # The login's transactions were read too (spending-from-transactions spec §9.7).
    assert body["connections"][0]["transactions"] == {
        "added": 0,
        "changed": 0,
        "removed": 0,
        "error": None,
    }
    # TODAY is inside the recorder's days (the 5th to the 15th); with no transactions it
    # records nothing and says so.
    assert set(body["spending"]) == {"month", "action", "detail", "batch_id"}
    assert (body["spending"]["month"], body["spending"]["action"]) == ("2026-12-01", "none")
    assert body["spending"]["batch_id"] is None
    overview = (await auth_client.get(BASE)).json()
    assert overview["last_run"] == body and overview["runs"] == [body]


async def test_sync_is_refused_while_a_read_runs(auth_client):
    async with sync._LOCK:
        coded(await auth_client.post(f"{BASE}/sync"), 409, "sync_busy")


async def test_sync_is_limited_to_six_a_minute(auth_client):
    for _ in range(6):
        assert (await auth_client.post(f"{BASE}/sync")).status_code == 200
    assert (await auth_client.post(f"{BASE}/sync")).status_code == 429


async def test_the_auto_record_setting_goes_both_ways(auth_client):
    for value in (False, True):
        resp = await auth_client.put(f"{BASE}/settings", json={"auto_record": value})
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"auto_record": value, "auto_record_spending": True}
        assert (await auth_client.get(BASE)).json()["auto_record"] is value


async def test_the_spending_setting_goes_both_ways_alone(auth_client):
    """The second switch (spending-from-transactions spec §9.2): each key is optional, a
    left-out one is untouched, and the answer carries both."""
    overview = (await auth_client.get(BASE)).json()
    assert (overview["auto_record"], overview["auto_record_spending"]) == (True, True)
    for value in (False, True):
        resp = await auth_client.put(f"{BASE}/settings", json={"auto_record_spending": value})
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"auto_record": True, "auto_record_spending": value}
        overview = (await auth_client.get(BASE)).json()
        assert (overview["auto_record"], overview["auto_record_spending"]) == (True, value)


async def test_both_settings_at_once_and_one_left_alone(auth_client):
    resp = await auth_client.put(
        f"{BASE}/settings", json={"auto_record": False, "auto_record_spending": False}
    )
    assert resp.json() == {"auto_record": False, "auto_record_spending": False}
    resp = await auth_client.put(f"{BASE}/settings", json={"auto_record": True})
    assert resp.json() == {"auto_record": True, "auto_record_spending": False}
    resp = await auth_client.put(f"{BASE}/settings", json={"auto_record_spending": True})
    assert resp.json() == {"auto_record": True, "auto_record_spending": True}


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"auto_record": None},
        {"auto_record_spending": None},
        {"auto_record": True, "auto_record_spending": None},
        {"auto_record": "sometimes"},
    ],
)
async def test_a_settings_body_with_nothing_to_set_is_refused(auth_client, body):
    resp = await auth_client.put(f"{BASE}/settings", json=body)
    assert resp.status_code == 422, resp.text
    overview = (await auth_client.get(BASE)).json()
    assert (overview["auto_record"], overview["auto_record_spending"]) == (True, True)


# --- mapping and rules ---------------------------------------------------------------------


async def test_the_mapping_route_answers_the_external_account(auth_client, db):
    checking = await account(db, "Everyday Checking")
    bank = await login(db, "item-1")
    row = await external(db, bank, "a-1")
    await db.commit()
    resp = await auth_client.put(
        f"{BASE}/accounts/{row.id}/mapping", json={"mode": "direct", "account_id": checking.id}
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == ACCOUNT_KEYS
    assert body["mapping"] == {
        "mode": "direct",
        "account_id": checking.id,
        "invert_sign": False,
        "members": [],
        "holding_symbol": None,
        "holding_less_loan": False,
    }
    assert (
        await auth_client.put(f"{BASE}/accounts/9999/mapping", json={"mode": "ignored"})
    ).status_code == 404
    refused = await auth_client.put(
        f"{BASE}/accounts/{row.id}/mapping", json={"mode": "direct", "account_id": 9999}
    )
    assert sentence(refused) == "There is no dashboard account 9999."
    refused = await auth_client.put(
        f"{BASE}/accounts/{row.id}/mapping",
        json={"mode": "split", "members": [{"account_id": checking.id, "kind": "roth"}]},
    )
    assert sentence(refused) == "A split needs at least two accounts."


async def test_a_split_by_espp_shares_is_saved_and_answered_with_its_arithmetic(auth_client, db):
    from datetime import timedelta
    from decimal import Decimal

    from app.models import AppSetting, EsppLot
    from tests.connections_factories import reading

    espp = await account(db, "Purchase Plan Shares", group="taxable", sort_order=1)
    awards = await account(db, "Award Shares", group="taxable", sort_order=2)
    brokerage = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    row = await external(db, brokerage, "st-1", kind="investment", name="Stock Plan")
    await reading(db, row, date(2027, 1, 2), "6150.00", shares=("ACME", "300", "20.00"))
    bought = date(2026, 2, 27)
    db.add(
        EsppLot(
            purchase_date=bought,
            qualifying_date=bought + timedelta(days=730),
            shares=Decimal("200"),
            subscription_price=Decimal("10"),
            purchase_fmv=Decimal("12"),
            purchase_price=Decimal("8.5"),
        )
    )
    await db.commit()
    body = {
        "mode": "split",
        "members": [
            {"account_id": espp.id, "kind": "espp"},
            {"account_id": awards.id, "kind": "rest"},
        ],
    }

    # Without the ticker there is no stock to count: refused, and nothing stored.
    refused = await auth_client.put(f"{BASE}/accounts/{row.id}/mapping", json=body)
    assert sentence(refused) == (
        "Set the ESPP ticker in Settings first: the split counts that stock's shares."
    )
    db.add(AppSetting(key="espp_ticker", value={"value": "ACME"}))
    await db.commit()

    resp = await auth_client.put(f"{BASE}/accounts/{row.id}/mapping", json=body)
    assert resp.status_code == 200, resp.text
    saved = resp.json()
    assert set(saved) == ACCOUNT_KEYS
    assert saved["mapping"] == {
        "mode": "split",
        "account_id": None,
        "invert_sign": False,
        "members": [
            {"account_id": espp.id, "kind": "espp"},
            {"account_id": awards.id, "kind": "rest"},
        ],
        "holding_symbol": None,
        "holding_less_loan": False,
    }
    assert saved["shares"] == {
        "symbol": "ACME",
        "read_on": "2027-01-02",
        "units": "300",
        "price": "20.00",
        "lot_units": "200",
        "espp_units": "200",
        "espp_value": "4000.00",
        "rest_value": "2150.00",
        "short": False,
    }

    # The page's read says the same, covers both rows as read, and carries the ticker.
    overview = (await auth_client.get(BASE)).json()
    assert set(overview) == OVERVIEW_KEYS
    assert overview["employer_ticker"] == "ACME"
    assert overview["connections"][0]["accounts"][0]["shares"] == saved["shares"]
    assert [(row["mechanism"], row["detail"]) for row in overview["coverage"]] == [
        ("synced", "Example Brokerage, split by ESPP shares"),
        ("synced", "Example Brokerage, split by ESPP shares"),
    ]

    # And the month proposal offers the two figures as read.
    resp = await auth_client.get(f"{BASE}/months/2027-01-01")
    assert resp.status_code == 200, resp.text
    rows = {row["account_id"]: row for row in resp.json()["rows"]}
    assert (rows[espp.id]["source"], rows[espp.id]["value"]) == ("synced", "4000.00")
    assert (rows[awards.id]["source"], rows[awards.id]["value"]) == ("synced", "2150.00")

    # One half alone is refused in the service's own words.
    refused = await auth_client.put(
        f"{BASE}/accounts/{row.id}/mapping",
        json={"mode": "split", "members": [{"account_id": espp.id, "kind": "espp"}]},
    )
    assert sentence(refused) == (
        "A split by ESPP shares takes two accounts: one for the ESPP shares and one for "
        "everything else."
    )


# --- a split by a holding (§8.6) -------------------------------------------------------------

HOLDINGS_KEYS = {"read_on", "loan", "holdings", "unvalued"}
HOLDING_KEYS = {
    "symbol",
    "name",
    "units",
    "price",
    "value",
    "rest",
    "value_less_loan",
    "rest_less_loan",
}


async def brokerage_account(db, *, invert_sign: bool | None = None):
    savings = await account(db, "Treasury Savings", sort_order=1)
    invested = await account(db, "Brokerage Investments", group="taxable", sort_order=2)
    brokerage = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    row = await external(
        db, brokerage, "st-1", kind="investment", name="Individual", invert_sign=invert_sign
    )
    await db.commit()
    return savings, invested, row


async def test_a_split_by_a_holding_is_saved_and_answered_with_its_symbol(auth_client, db):
    savings, invested, row = await brokerage_account(db)
    await reading(
        db,
        row,
        date(2027, 1, 2),
        "50101.82",
        holdings=[("ACMT", "120.5", "100.43")],
        cash="-325.12",
    )
    await db.commit()
    body = {
        "mode": "split",
        "members": [
            {"account_id": savings.id, "kind": "holding"},
            {"account_id": invested.id, "kind": "rest"},
        ],
        "holding_symbol": "acmt",
        "holding_less_loan": True,
    }
    resp = await auth_client.put(f"{BASE}/accounts/{row.id}/mapping", json=body)
    assert resp.status_code == 200, resp.text
    saved = resp.json()
    assert set(saved) == ACCOUNT_KEYS
    assert saved["mapping"] == {
        "mode": "split",
        "account_id": None,
        "invert_sign": False,
        "members": [
            {"account_id": savings.id, "kind": "holding"},
            {"account_id": invested.id, "kind": "rest"},
        ],
        "holding_symbol": "ACMT",
        "holding_less_loan": True,
    }

    overview = (await auth_client.get(BASE)).json()
    assert overview["connections"][0]["accounts"][0]["mapping"] == saved["mapping"]
    assert [(row["mechanism"], row["detail"]) for row in overview["coverage"]] == [
        ("synced", "Example Brokerage, split by ACMT"),
        ("synced", "Example Brokerage, split by ACMT"),
    ]

    resp = await auth_client.get(f"{BASE}/months/2027-01-01")
    assert resp.status_code == 200, resp.text
    rows = {row["account_id"]: row for row in resp.json()["rows"]}
    assert (rows[savings.id]["source"], rows[savings.id]["value"]) == ("synced", "11776.70")
    assert (rows[invested.id]["source"], rows[invested.id]["value"]) == ("synced", "38325.12")

    # Set back to nothing, the symbol and the loan choice go with it.
    resp = await auth_client.put(f"{BASE}/accounts/{row.id}/mapping", json={"mode": "unmapped"})
    assert resp.json()["mapping"]["holding_symbol"] is None
    assert resp.json()["mapping"]["holding_less_loan"] is False


@pytest.mark.parametrize(
    ("body", "said"),
    [
        (
            {"members": [{"kind": "holding"}], "holding_symbol": "ACMT"},
            "A split by a holding takes two accounts: one for the holding and one for "
            "everything else.",
        ),
        (
            {"members": [{"kind": "holding"}, {"kind": "espp"}], "holding_symbol": "ACMT"},
            "A split by a holding takes two accounts: one for the holding and one for "
            "everything else.",
        ),
        ({"members": [{"kind": "holding"}, {"kind": "rest"}]}, "Choose the holding to split by."),
        (
            {"members": [{"kind": "holding"}, {"kind": "rest"}], "holding_symbol": "$$"},
            "Choose the holding to split by.",
        ),
    ],
)
async def test_a_split_by_a_holding_is_refused_in_the_services_own_words(
    auth_client, db, body, said
):
    savings, invested, row = await brokerage_account(db)
    targets = iter([savings.id, invested.id])
    members = [{"account_id": next(targets), **member} for member in body["members"]]
    resp = await auth_client.put(
        f"{BASE}/accounts/{row.id}/mapping", json={"mode": "split", **body, "members": members}
    )
    assert sentence(resp) == said


async def test_a_split_by_a_holding_on_a_bank_login_is_refused(auth_client, db):
    savings = await account(db, "Treasury Savings", sort_order=1)
    invested = await account(db, "Brokerage Investments", group="taxable", sort_order=2)
    row = await external(db, await login(db, "item-1"), "a-1", name="Everyday Checking")
    await db.commit()
    resp = await auth_client.put(
        f"{BASE}/accounts/{row.id}/mapping",
        json={
            "mode": "split",
            "members": [
                {"account_id": savings.id, "kind": "holding"},
                {"account_id": invested.id, "kind": "rest"},
            ],
            "holding_symbol": "ACMT",
        },
    )
    assert sentence(resp) == (
        "Only a brokerage login reports its holdings: Everyday Checking cannot be split by a "
        "holding."
    )


async def test_the_holdings_route_divides_the_newest_reading_for_every_symbol(auth_client, db):
    _, _, row = await brokerage_account(db)
    await reading(db, row, date(2027, 1, 1), "1.00", holdings=[("ACMT", "1", "1.00")], cash="0")
    await reading(
        db,
        row,
        date(2027, 1, 2),
        "50101.82",
        holdings=[
            ("ACMZ", "10", "5.00"),
            ("ACMT", "120.5", "100.43"),
            ("ACMA", "10", "5.00"),
            ("ACMX", None, "5.00"),  # count not read: held, not valued
            ("ACMN", "3", None),  # not priced: held, not valued
            ("ACMG", "0", None),  # none held: in neither list
            ("ACM T", "9", "5.00"),  # a symbol no split could be saved by: not offered
        ],
        cash="-325.12",
    )
    await reading(db, row, date(2027, 1, 3), "50200.00")  # newest, but carries no holdings
    await db.commit()
    resp = await auth_client.get(f"{BASE}/accounts/{row.id}/holdings")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == HOLDINGS_KEYS
    assert all(set(held) == HOLDING_KEYS for held in body["holdings"])
    assert (body["read_on"], body["loan"]) == ("2027-01-02", "325.12")
    assert body["unvalued"] == ["ACMN", "ACMX"]
    # Largest value first, then by symbol.
    assert body["holdings"] == [
        {
            "symbol": "ACMT",
            "name": None,
            "units": "120.5",
            "price": "100.43",
            "value": "12101.82",
            "rest": "38000.00",
            "value_less_loan": "11776.70",
            "rest_less_loan": "38325.12",
        },
        {
            "symbol": "ACMA",
            "name": None,
            "units": "10",
            "price": "5.00",
            "value": "50.00",
            "rest": "50051.82",
            "value_less_loan": "0.00",
            "rest_less_loan": "50101.82",
        },
        {
            "symbol": "ACMZ",
            "name": None,
            "units": "10",
            "price": "5.00",
            "value": "50.00",
            "rest": "50051.82",
            "value_less_loan": "0.00",
            "rest_less_loan": "50101.82",
        },
    ]


async def test_the_holdings_route_without_a_cash_figure_has_no_loan(auth_client, db):
    _, _, row = await brokerage_account(db)
    await reading(db, row, date(2027, 1, 2), "500.00", holdings=[("ACMT", "4", "100.00")])
    await db.commit()
    body = (await auth_client.get(f"{BASE}/accounts/{row.id}/holdings")).json()
    assert body["loan"] is None
    (held,) = body["holdings"]
    assert (held["value"], held["rest"]) == ("400.00", "100.00")
    assert (held["value_less_loan"], held["rest_less_loan"]) == (None, None)


async def test_the_holdings_route_carries_the_accounts_sign(auth_client, db):
    _, _, row = await brokerage_account(db, invert_sign=True)
    await reading(
        db, row, date(2027, 1, 2), "500.00", holdings=[("ACMT", "4", "100.00")], cash="-50"
    )
    await db.commit()
    body = (await auth_client.get(f"{BASE}/accounts/{row.id}/holdings")).json()
    assert body["loan"] == "50.00"
    (held,) = body["holdings"]
    assert (held["value"], held["rest"]) == ("-400.00", "-100.00")
    assert (held["value_less_loan"], held["rest_less_loan"]) == ("-350.00", "-150.00")


async def test_the_holdings_route_with_nothing_read_yet(auth_client, db):
    _, _, row = await brokerage_account(db)
    await reading(db, row, date(2027, 1, 2), "500.00")
    await db.commit()
    body = (await auth_client.get(f"{BASE}/accounts/{row.id}/holdings")).json()
    assert body == {"read_on": None, "loan": None, "holdings": [], "unvalued": []}


async def test_the_holdings_route_passes_over_a_reading_in_another_currency(auth_client, db):
    _, _, row = await brokerage_account(db)
    await reading(db, row, date(2027, 1, 1), "500.00", holdings=[("ACMT", "4", "100.00")])
    await reading(
        db, row, date(2027, 1, 2), "700.00", currency="CAD", holdings=[("ACMT", "6", "100.00")]
    )
    await db.commit()
    body = (await auth_client.get(f"{BASE}/accounts/{row.id}/holdings")).json()
    assert body["read_on"] == "2027-01-01"
    assert body["holdings"][0]["value"] == "400.00"


async def test_the_holdings_route_answers_nothing_for_a_bank_account(auth_client, db):
    row = await external(db, await login(db, "item-1"), "a-1")
    await reading(db, row, date(2027, 1, 2), "500.00", holdings=[("ACMT", "4", "100.00")])
    await db.commit()
    body = (await auth_client.get(f"{BASE}/accounts/{row.id}/holdings")).json()
    assert body == {"read_on": None, "loan": None, "holdings": [], "unvalued": []}


async def test_the_holdings_route_for_an_unknown_account(auth_client):
    assert sentence(await auth_client.get(f"{BASE}/accounts/9999/holdings"), 404) == (
        "There is no such linked account."
    )
    assert (await auth_client.get(f"{BASE}/accounts/0/holdings")).status_code == 422


async def test_the_rule_routes(auth_client, db):
    loan = await account(db, "Car Loan", group="liability")
    await db.commit()
    resp = await auth_client.put(
        f"{BASE}/rules/{loan.id}", json={"kind": "monthly_step", "amount": "-50.00"}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"account_id": loan.id, "kind": "monthly_step", "amount": "-50.00"}
    resp = await auth_client.put(f"{BASE}/rules/{loan.id}", json={"kind": "carry_forward"})
    assert resp.json() == {"account_id": loan.id, "kind": "carry_forward", "amount": None}
    refused = await auth_client.put(
        f"{BASE}/rules/{loan.id}", json={"kind": "monthly_step", "amount": "0"}
    )
    assert sentence(refused) == "A monthly change of zero is no change: use Stays the same."
    assert sentence(
        await auth_client.put(f"{BASE}/rules/9999", json={"kind": "carry_forward"})
    ) == ("There is no dashboard account 9999.")
    for _ in range(2):
        assert (await auth_client.delete(f"{BASE}/rules/{loan.id}")).status_code == 204
    assert await fresh(db, AccountRule, loan.id) is None


# --- secrets -------------------------------------------------------------------------------


async def test_nothing_secret_leaves_in_any_answer_or_log_line(
    auth_client, db, engine, plaid, monkeypatch, caplog
):
    """One login linked with recognisable token text, then every route: no response body and
    no log line carries the access token, the public token, the ciphertext, a provider key or
    client id, or the word `secret`; the link token appears only where it is asked for."""
    configure_snaptrade(monkeypatch)
    caplog.set_level(logging.DEBUG)
    checking = await account(db, "Everyday Checking")
    loan = await account(db, "Car Loan", group="liability")
    await db.commit()
    checking_id, loan_id = checking.id, loan.id
    plaid.answers["/authorizations"] = [snaptrade_login("auth-1")]
    plaid.answers["/accounts/all"] = {"results": [snaptrade_account("s-1", "auth-1", 99.5)]}

    answers: list[tuple[str, httpx.Response]] = []

    async def call(method: str, path: str, body=None) -> httpx.Response:
        resp = await auth_client.request(method, BASE + path, json=body)
        assert resp.status_code < 500, (method, path, resp.text)
        answers.append((f"{method} {path}", resp))
        return resp

    linked = await call("POST", "/plaid/exchange", exchange_body())
    login_id = linked.json()["id"]
    await call("POST", "/plaid/exchange", exchange_body())  # the remembered repeat
    async with async_sessionmaker(engine)() as other:
        ciphertext = (await other.get(Connection, login_id)).secret
    assert ciphertext
    external_id = linked.json()["accounts"][0]["id"]
    await call("POST", "/plaid/link-token", {"mode": "bank"})
    await call("POST", "/plaid/link-token", {"mode": "update", "connection_id": login_id})
    await call("GET", "")
    await call("GET", "/months/2027-01-01")
    await call("POST", "/snaptrade/portal", {"return_url": "http://localhost:5173/settings"})
    await call("POST", "/snaptrade/reconcile")
    await call("POST", f"/{login_id}/refresh")
    await call("PATCH", f"/{login_id}", {"person_id": None})
    await call(
        "PUT", f"/accounts/{external_id}/mapping", {"mode": "direct", "account_id": checking_id}
    )
    await call("PUT", f"/rules/{loan_id}", {"kind": "monthly_step", "amount": "-25.00"})
    await call("DELETE", f"/rules/{loan_id}")
    await call("POST", "/sync")
    await call("PUT", "/settings", {"auto_record": False})
    await call("GET", "")
    await call("DELETE", f"/{login_id}")
    await call("GET", "")

    forbidden = [
        ACCESS_TOKEN,
        PUBLIC_TOKEN,
        ciphertext,
        "test-plaid-secret",
        "test-client-id",
        "test-consumer-key",
        "clientId=",
        "secret",
    ]
    for name, resp in answers:
        for text in forbidden:
            assert text not in resp.text, f"{name} answered {text!r}"
        if "link-token" not in name:
            assert LINK_TOKEN not in resp.text, f"{name} answered the link token"
    for text in [*forbidden, LINK_TOKEN]:
        assert text not in caplog.text, f"the log carries {text!r}"


# --- the Portfolio link (2026-12-18 portfolio positions spec §7) ------------------------------


async def linkable(db, entries=None) -> int:
    """A SnapTrade account read today with costs: one fund and the cash position."""
    brokerage = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    row = await external(db, brokerage, "st-1", kind="investment", name="Individual")
    await db.commit()
    await security(db, "ACMT", price="25.00")
    await read(
        db,
        row,
        entries
        or [
            held("ACMT", "12", "25.00", "20.5", name="Acme Total Market"),
            held("CASHX", "100", "1.00", "1", cash_equivalent=True, name="Core Money Market"),
        ],
        day=TODAY,
    )
    return row.id


LINK_BODY = {
    "account": "Example Taxable",
    "rest_account": None,
    "award_cost": "close",
    "positions": [],
    "keep": None,
}


async def test_the_link_preview_answers_the_contract_keys(auth_client, db, providers):
    row_id = await linkable(db)
    resp = await auth_client.post(f"{BASE}/accounts/{row_id}/portfolio/preview", json=LINK_BODY)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == PREVIEW_KEYS
    assert (body["ready"], body["read_on"], body["new_accounts"]) == (
        True,
        "2027-01-14",
        ["Example Taxable"],
    )
    assert set(body["tiles"]) == {"same", "shares", "cost", "removed", "added"}
    assert body["left_out"] == [{"symbol": "CASHX", "name": "Core Money Market", "value": "100.00"}]
    (row,) = body["rows"]
    assert set(row) == PREVIEW_ROW_KEYS
    assert row["after"] == {"shares": "12", "avg_cost": "20.5000", "cost": "246.00"}
    assert (row["key"], row["status"], row["stand_in"], row["carried"]) == (
        "all:ACMT",
        "added",
        None,
        None,
    )
    assert (body["cost_after"], body["value_after"]) == ("246.00", "300.00")


async def test_the_link_preview_of_an_account_not_ready_says_why(auth_client, db, providers):
    brokerage = await login(db, "auth-1", provider="snaptrade")
    row = await external(db, brokerage, "st-1", kind="investment")
    await db.commit()
    resp = await auth_client.post(f"{BASE}/accounts/{row.id}/portfolio/preview", json=LINK_BODY)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == PREVIEW_KEYS
    assert body["ready"] is False and body["reason"].startswith("Read balances now first")
    assert (body["rows"], body["tiles"], body["account"]) == ([], None, None)
    coded(
        await auth_client.put(f"{BASE}/accounts/{row.id}/portfolio", json=LINK_BODY),
        409,
        "not_ready",
    )


async def test_linking_answers_the_account_and_the_overview_lists_the_link(
    auth_client, db, providers
):
    row_id = await linkable(db)
    resp = await auth_client.put(f"{BASE}/accounts/{row_id}/portfolio", json=LINK_BODY)
    assert resp.status_code == 200, resp.text
    account_body = resp.json()
    assert set(account_body) == ACCOUNT_KEYS
    assert (account_body["portfolio_eligible"], account_body["portfolio_holdings"]) == (True, 1)
    assert set(account_body["portfolio"]) == PORTFOLIO_LINK_KEYS
    assert account_body["portfolio"] | {"applied_at": None} == {
        "account": "Example Taxable",
        "rest_account": None,
        "award_cost": "close",
        "status": "active",
        "paused_reason": None,
        "problem": None,
        "positions": 1,
        "stand_ins": [],
        "needs_choice": 0,
        "applied_at": None,
    }
    assert account_body["portfolio"]["applied_at"] is not None
    overview = (await auth_client.get(BASE)).json()
    assert overview["connections"][0]["accounts"][0]["portfolio"] == account_body["portfolio"]
    rows = (await db.execute(select(PositionTransaction.source))).scalars().all()
    assert rows == ["sync"]


async def test_unlinking_answers_the_account_with_no_link(auth_client, db, providers):
    row_id = await linkable(db)
    await auth_client.put(f"{BASE}/accounts/{row_id}/portfolio", json=LINK_BODY)
    resp = await auth_client.delete(f"{BASE}/accounts/{row_id}/portfolio?rows=keep")
    assert resp.status_code == 200, resp.text
    assert set(resp.json()) == ACCOUNT_KEYS and resp.json()["portfolio"] is None
    assert (await db.execute(select(PositionTransaction.source))).scalars().all() == ["ui"]
    await auth_client.put(f"{BASE}/accounts/{row_id}/portfolio", json=LINK_BODY)
    resp = await auth_client.delete(f"{BASE}/accounts/{row_id}/portfolio?rows=restore")
    assert resp.status_code == 200, resp.text
    # The row kept as typed was what the second link took over; restore puts it back.
    assert (await db.execute(select(PositionTransaction.source))).scalars().all() == ["ui"]
    assert (
        await auth_client.delete(f"{BASE}/accounts/{row_id}/portfolio?rows=other")
    ).status_code == 422


async def test_a_refused_link_is_a_sentence_and_an_unknown_account_404(auth_client, db, providers):
    row_id = await linkable(db)
    too_long = {**LINK_BODY, "account": "x" * 81}
    for method, path in (("POST", "/portfolio/preview"), ("PUT", "/portfolio")):
        assert "1 to 80" in sentence(
            await auth_client.request(method, f"{BASE}/accounts/{row_id}{path}", json=too_long)
        )
        unknown = await auth_client.request(method, f"{BASE}/accounts/999{path}", json=LINK_BODY)
        assert unknown.status_code == 404
    assert (await auth_client.delete(f"{BASE}/accounts/999/portfolio")).status_code == 404
    assert (await db.execute(select(func.count()).select_from(PortfolioLink))).scalar_one() == 0


async def test_a_linked_account_is_not_moved_to_other_portfolio_accounts(
    auth_client, db, providers
):
    row_id = await linkable(db)
    await auth_client.put(f"{BASE}/accounts/{row_id}/portfolio", json=LINK_BODY)
    ledger = select(PositionTransaction.id, PositionTransaction.source, PositionTransaction.shares)
    rows_before = (await db.execute(ledger)).all()
    moved = {**LINK_BODY, "account": "Example Other"}
    for method, path in (("POST", "/portfolio/preview"), ("PUT", "/portfolio")):
        said = sentence(
            await auth_client.request(method, f"{BASE}/accounts/{row_id}{path}", json=moved)
        )
        assert said == (
            "This account already keeps Example Taxable up to date. Choose Not on Portfolio to "
            "stop that first, then link it again."
        )
    assert (await db.execute(ledger)).all() == rows_before
    link = await db.scalar(select(PortfolioLink).execution_options(populate_existing=True))
    assert (link.account, link.rest_account) == ("Example Taxable", None)
    # The same account with another cost for award shares is no move.
    again = await auth_client.put(
        f"{BASE}/accounts/{row_id}/portfolio", json={**LINK_BODY, "award_cost": "none"}
    )
    assert again.status_code == 200, again.text
    assert again.json()["portfolio"]["award_cost"] == "none"


# The last two round to a figure one cent past the column once kept to the cent.
@pytest.mark.parametrize(
    "cost", ["1e30", "5000000000000", "-1e30", "999999999999.995", "-999999999999.995"]
)
async def test_a_carried_cost_past_what_the_column_holds_is_refused(
    auth_client, db, providers, cost
):
    row_id = await linkable(db, [held("PLN1", "10", "30.00", exchange=None, kind="other")])
    body = {**LINK_BODY, "positions": [{"part": "all", "symbol": "PLN1", "cost": cost}]}
    for method, path in (("POST", "/portfolio/preview"), ("PUT", "/portfolio")):
        resp = await auth_client.request(method, f"{BASE}/accounts/{row_id}{path}", json=body)
        assert resp.status_code == 422, resp.text
    assert (await db.execute(select(func.count()).select_from(PortfolioLink))).scalar_one() == 0
    assert (await db.execute(select(PositionTransaction))).first() is None


async def test_a_negative_carried_cost_is_refused_by_the_services_sentence(
    auth_client, db, providers
):
    row_id = await linkable(db, [held("PLN1", "10", "30.00", exchange=None, kind="other")])
    body = {**LINK_BODY, "positions": [{"part": "all", "symbol": "PLN1", "cost": "-1"}]}
    resp = await auth_client.post(f"{BASE}/accounts/{row_id}/portfolio/preview", json=body)
    assert sentence(resp) == "A cost basis cannot be below zero."


async def test_a_holding_whose_symbol_is_too_long_for_a_ticker_can_be_shown_as_one(
    auth_client, db, providers
):
    """A plan fund can come under a name no ticker is as long as. It waits for a choice, and
    the body that makes the choice names it by that symbol."""
    long_symbol = "EXAMPLE TARGET DATE 2055 FUND"
    assert len(long_symbol) > 20
    row_id = await linkable(
        db, [held(long_symbol, "10", "30.00", exchange=None, kind="fund", name="Target 2055")]
    )
    waiting = await auth_client.post(f"{BASE}/accounts/{row_id}/portfolio/preview", json=LINK_BODY)
    assert waiting.status_code == 200, waiting.text
    assert [row["ticker"] for row in waiting.json()["rows"]] == [None]

    body = {
        **LINK_BODY,
        "positions": [{"part": "all", "symbol": long_symbol, "shown_as": "ACMT"}],
    }
    preview = await auth_client.post(f"{BASE}/accounts/{row_id}/portfolio/preview", json=body)
    assert preview.status_code == 200, preview.text
    assert [row["ticker"] for row in preview.json()["rows"]] == ["ACMT"]
    saved = await auth_client.put(f"{BASE}/accounts/{row_id}/portfolio", json=body)
    assert saved.status_code == 200, saved.text
    assert (saved.json()["portfolio"]["stand_ins"], saved.json()["portfolio"]["needs_choice"]) == (
        ["ACMT"],
        0,
    )


async def test_a_link_waits_for_no_read(auth_client, db, providers):
    row_id = await linkable(db)
    async with sync._LOCK:
        coded(
            await auth_client.put(f"{BASE}/accounts/{row_id}/portfolio", json=LINK_BODY),
            409,
            "sync_busy",
        )
        coded(await auth_client.delete(f"{BASE}/accounts/{row_id}/portfolio"), 409, "sync_busy")
        # The preview writes nothing, so it does not wait for the lock.
        resp = await auth_client.post(f"{BASE}/accounts/{row_id}/portfolio/preview", json=LINK_BODY)
        assert resp.status_code == 200
    assert (await db.execute(select(func.count()).select_from(PortfolioLink))).scalar_one() == 0


async def test_removing_a_login_removes_its_links_and_keeps_their_rows(auth_client, db, snaptrade):
    row_id = await linkable(db)
    await auth_client.put(f"{BASE}/accounts/{row_id}/portfolio", json=LINK_BODY)
    row = await fresh(db, ConnectionAccount, row_id)
    assert (await auth_client.delete(f"{BASE}/{row.connection_id}")).status_code == 204
    assert (await db.execute(select(func.count()).select_from(PortfolioLink))).scalar_one() == 0
    assert (await db.execute(select(PositionTransaction.source))).scalars().all() == ["ui"]
