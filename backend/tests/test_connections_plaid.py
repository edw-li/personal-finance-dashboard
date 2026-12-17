"""The Plaid client (spec §6.2) against httpx.MockTransport: no request leaves the machine."""

import json
import logging
from datetime import UTC, datetime
from decimal import Decimal

import httpx
import pytest

from app.services.connections.providers.base import (
    ProviderError,
    ProviderUnavailable,
    ReconnectRequired,
)
from app.services.connections.providers.plaid import PlaidClient

CLIENT_ID = "test-client-id"
SECRET = "test-plaid-secret"
ACCESS_TOKEN = "access-sandbox-test-token"


class Recorder:
    """A transport that answers each path with a canned response and keeps every request."""

    def __init__(self, answers: dict[str, httpx.Response] | None = None) -> None:
        self.answers = answers or {}
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if path == "/item/get" and path not in self.answers:
            # Every fetch asks when the Item was last refreshed; Plaid not saying is the default.
            return ok({"item": {"item_id": "item-1"}, "status": None, "request_id": "req-1"})
        return self.answers[path]

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self)

    def body(self, index: int = -1) -> dict:
        return json.loads(self.requests[index].content)


def client(recorder: Recorder, environment: str = "production") -> PlaidClient:
    return PlaidClient(CLIENT_ID, SECRET, environment, transport=recorder.transport)


def ok(payload: dict) -> httpx.Response:
    return httpx.Response(200, json=payload)


def plaid_error(code: str, *, status: int = 400, display: str | None = None) -> httpx.Response:
    return httpx.Response(
        status,
        json={
            "error_type": "ITEM_ERROR",
            "error_code": code,
            "error_message": f"internal detail quoting {ACCESS_TOKEN}",
            "display_message": display,
            "request_id": "req-1",
        },
    )


def account(**overrides) -> dict:
    base = {
        "account_id": "acc-1",
        "balances": {
            "available": 90.0,
            "current": 100.0,
            "limit": None,
            "iso_currency_code": "USD",
            "unofficial_currency_code": None,
        },
        "mask": "0000",
        "name": "Example Checking",
        "official_name": "Example Bank Everyday Checking",
        "type": "depository",
        "subtype": "checking",
    }
    base.update(overrides)
    return base


def accounts_answer(accounts: list[dict], **item_overrides) -> httpx.Response:
    item = {
        "item_id": "item-1",
        "institution_id": "ins_1",
        "institution_name": "Example Bank",
        "error": None,
        "consent_expiration_time": None,
    }
    item.update(item_overrides)
    return ok({"accounts": accounts, "item": item, "request_id": "req-1"})


# --- requests -------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("environment", "host"),
    [("production", "production.plaid.com"), ("sandbox", "sandbox.plaid.com")],
)
async def test_every_call_is_a_json_post_with_the_keys_in_the_body_never_the_url(environment, host):
    recorder = Recorder(
        {
            "/link/token/create": ok({"link_token": "link-1", "expiration": None}),
            "/item/public_token/exchange": ok({"access_token": ACCESS_TOKEN, "item_id": "item-1"}),
            "/accounts/get": accounts_answer([account()]),
            "/item/remove": ok({"request_id": "req-1"}),
        }
    )
    plaid = client(recorder, environment)
    await plaid.create_link_token("bank")
    await plaid.exchange("public-test-token")
    await plaid.fetch(ACCESS_TOKEN)
    await plaid.remove(ACCESS_TOKEN)

    assert [r.url.path for r in recorder.requests] == [
        "/link/token/create",
        "/item/public_token/exchange",
        "/accounts/get",
        "/item/get",
        "/item/remove",
    ]
    for index, request in enumerate(recorder.requests):
        assert request.method == "POST"
        assert request.url.scheme == "https"
        assert request.url.host == host
        assert request.url.query == b""
        assert request.headers["content-type"] == "application/json"
        body = recorder.body(index)
        assert body["client_id"] == CLIENT_ID
        assert body["secret"] == SECRET
        assert SECRET not in str(request.url) and CLIENT_ID not in str(request.url)
        assert SECRET not in "".join(f"{k}{v}" for k, v in request.headers.items())


async def test_an_unknown_environment_is_refused():
    with pytest.raises(ValueError):
        PlaidClient(CLIENT_ID, SECRET, "development")


LINK_COMMON = {
    "client_id": CLIENT_ID,
    "secret": SECRET,
    "client_name": "Finance Dashboard",
    "language": "en",
    "country_codes": ["US"],
    "user": {"client_user_id": "household"},
}


async def test_the_bank_link_token_asks_for_transactions_and_two_years():
    recorder = Recorder(
        {"/link/token/create": ok({"link_token": "link-1", "expiration": "2026-12-17T14:30:00Z"})}
    )
    token, expiration = await client(recorder).create_link_token("bank")
    assert token == "link-1"
    assert expiration == datetime(2026, 12, 17, 14, 30, tzinfo=UTC)
    assert recorder.body() == {
        **LINK_COMMON,
        "products": ["transactions"],
        "optional_products": ["investments", "liabilities"],
        "transactions": {"days_requested": 730},
    }


async def test_the_investment_link_token_leads_with_investments():
    recorder = Recorder({"/link/token/create": ok({"link_token": "link-2", "expiration": None})})
    token, expiration = await client(recorder).create_link_token("investment")
    assert (token, expiration) == ("link-2", None)
    assert recorder.body() == {
        **LINK_COMMON,
        "products": ["investments"],
        "optional_products": ["transactions", "liabilities"],
        "transactions": {"days_requested": 730},
    }


async def test_the_update_link_token_carries_the_access_token_and_no_products():
    recorder = Recorder(
        {
            "/link/token/create": ok(
                {"link_token": "link-3", "expiration": "2026-12-17T14:30:00.123456Z"}
            )
        }
    )
    token, expiration = await client(recorder).create_link_token(
        "update", access_token=ACCESS_TOKEN
    )
    assert token == "link-3"
    assert expiration == datetime(2026, 12, 17, 14, 30, 0, 123456, tzinfo=UTC)
    assert recorder.body() == {**LINK_COMMON, "access_token": ACCESS_TOKEN}


async def test_update_mode_needs_an_access_token_and_the_others_refuse_one():
    plaid = client(Recorder())
    with pytest.raises(ValueError):
        await plaid.create_link_token("update")
    with pytest.raises(ValueError):
        await plaid.create_link_token("bank", access_token=ACCESS_TOKEN)


async def test_exchange_returns_the_access_token_and_item_id():
    recorder = Recorder(
        {"/item/public_token/exchange": ok({"access_token": ACCESS_TOKEN, "item_id": "item-9"})}
    )
    assert await client(recorder).exchange("public-test-token") == (ACCESS_TOKEN, "item-9")
    assert recorder.body()["public_token"] == "public-test-token"


async def test_remove_sends_the_access_token():
    recorder = Recorder({"/item/remove": ok({"request_id": "req-1"})})
    assert await client(recorder).remove(ACCESS_TOKEN) is None
    assert recorder.body()["access_token"] == ACCESS_TOKEN


async def test_the_sandbox_calls_work_in_the_sandbox():
    recorder = Recorder(
        {
            "/sandbox/public_token/create": ok({"public_token": "public-sandbox-1"}),
            "/sandbox/item/reset_login": ok({"reset_login": True}),
        }
    )
    plaid = client(recorder, "sandbox")
    assert await plaid.sandbox_public_token("ins_109508", ["transactions"]) == "public-sandbox-1"
    assert recorder.body(0) == {
        "client_id": CLIENT_ID,
        "secret": SECRET,
        "institution_id": "ins_109508",
        "initial_products": ["transactions"],
    }
    assert await plaid.sandbox_reset_login(ACCESS_TOKEN) is None
    assert recorder.body(1) == {
        "client_id": CLIENT_ID,
        "secret": SECRET,
        "access_token": ACCESS_TOKEN,
    }


async def test_the_sandbox_calls_are_refused_in_production_without_a_request():
    recorder = Recorder()
    plaid = client(recorder, "production")
    with pytest.raises(ProviderError):
        await plaid.sandbox_public_token("ins_109508", ["transactions"])
    with pytest.raises(ProviderError):
        await plaid.sandbox_reset_login(ACCESS_TOKEN)
    assert recorder.requests == []


# --- fetch mapping --------------------------------------------------------------------------------


async def test_fetch_maps_the_login_and_its_accounts():
    recorder = Recorder(
        {
            "/accounts/get": accounts_answer(
                [account()],
                consent_expiration_time="2027-06-01T00:00:00Z",
            )
        }
    )
    login = await client(recorder).fetch(ACCESS_TOKEN)
    assert recorder.body()["access_token"] == ACCESS_TOKEN
    assert login.external_id == "item-1"
    assert login.institution_id == "ins_1"
    assert login.institution_name == "Example Bank"
    assert login.needs_reconnect is False
    assert login.detail is None
    assert login.consent_expires_at == datetime(2027, 6, 1, tzinfo=UTC)
    (only,) = login.accounts
    assert only.external_id == "acc-1"
    assert only.name == "Example Checking"
    assert only.official_name == "Example Bank Everyday Checking"
    assert only.mask == "0000"
    assert only.kind == "depository"
    assert only.subtype == "checking"
    assert only.currency == "USD"
    assert only.balance == Decimal("100.00")
    assert only.as_of is None


async def test_fetch_falls_back_from_current_to_available_to_none():
    """Only a deposit account's `available` can stand in for a missing `current`: a card's is
    its unused credit and a brokerage account's its withdrawable cash, and either recorded as
    the balance would be a wrong figure marked as read."""
    only_available = {"current": None, "available": 7400.0}
    recorder = Recorder(
        {
            "/accounts/get": accounts_answer(
                [
                    account(account_id="a", balances={"current": None, "available": 55.5}),
                    account(account_id="b", balances={"current": None, "available": None}),
                    account(account_id="c", balances={}),
                    account(account_id="d", balances=None),
                    account(account_id="e", balances={"current": 0, "available": 70}),
                    account(account_id="card", type="credit", balances=only_available),
                    account(account_id="loan", type="loan", balances=only_available),
                    account(account_id="brokerage", type="investment", balances=only_available),
                    account(account_id="untyped", type=None, balances=only_available),
                ]
            )
        }
    )
    balances = {
        a.external_id: a.balance for a in (await client(recorder).fetch(ACCESS_TOKEN)).accounts
    }
    # A current of zero is a real zero, not a missing value.
    assert balances == {
        "a": Decimal("55.50"),
        "b": None,
        "c": None,
        "d": None,
        "e": Decimal("0.00"),
        "card": None,
        "loan": None,
        "brokerage": None,
        "untyped": None,
    }


async def test_fetch_gives_exact_cents_and_none_for_a_non_finite_number():
    # NaN is not standard JSON, but Python's encoder writes it and its decoder reads it back: a
    # malformed answer of that kind must still land as None.
    payload = {
        "accounts": [
            account(account_id="a", balances={"current": 0.1 + 0.2}),
            account(account_id="b", balances={"current": float("nan")}),
            account(account_id="c", balances={"current": float("inf"), "available": 3}),
        ],
        "item": {"item_id": "item-1", "institution_name": "Example Bank"},
    }
    recorder = Recorder(
        {"/accounts/get": httpx.Response(200, content=json.dumps(payload).encode())}
    )
    balances = {
        a.external_id: a.balance for a in (await client(recorder).fetch(ACCESS_TOKEN)).accounts
    }
    assert balances == {"a": Decimal("0.30"), "b": None, "c": None}


async def test_fetch_lowercases_the_kind_and_reads_an_unofficial_currency():
    recorder = Recorder(
        {
            "/accounts/get": accounts_answer(
                [
                    account(
                        account_id="a",
                        type="Credit",
                        subtype="credit card",
                        balances={
                            "current": 412.07,
                            "iso_currency_code": None,
                            "unofficial_currency_code": "BTC",
                        },
                    ),
                    account(
                        account_id="b",
                        type="investment",
                        balances={"current": 10, "iso_currency_code": "CAD"},
                    ),
                    account(account_id="c", type=None, balances={"current": 1}),
                ]
            )
        }
    )
    accounts = {a.external_id: a for a in (await client(recorder).fetch(ACCESS_TOKEN)).accounts}
    assert accounts["a"].kind == "credit"
    assert accounts["a"].currency == "BTC"
    # Plaid reports what is owed as a positive amount; the sign flip is the mapping's job.
    assert accounts["a"].balance == Decimal("412.07")
    assert accounts["b"].currency == "CAD"
    assert accounts["c"].kind == "other"


async def test_fetch_reads_the_balance_timestamp_when_plaid_gives_one():
    recorder = Recorder(
        {
            "/accounts/get": accounts_answer(
                [account(balances={"current": 5, "last_updated_datetime": "2026-12-16T09:15:00Z"})]
            )
        }
    )
    (only,) = (await client(recorder).fetch(ACCESS_TOKEN)).accounts
    assert only.as_of == datetime(2026, 12, 16, 9, 15, tzinfo=UTC)


async def test_fetch_skips_an_account_without_an_id_and_names_a_nameless_one():
    recorder = Recorder(
        {
            "/accounts/get": accounts_answer(
                [
                    account(account_id=None),
                    {"balances": {"current": 1}},
                    account(account_id="named-by-official", name=None),
                    account(account_id="nameless", name=None, official_name=None, mask=None),
                ]
            )
        }
    )
    accounts = {a.external_id: a for a in (await client(recorder).fetch(ACCESS_TOKEN)).accounts}
    assert set(accounts) == {"named-by-official", "nameless"}
    assert accounts["named-by-official"].name == "Example Bank Everyday Checking"
    assert accounts["nameless"].name == "Account"
    assert accounts["nameless"].mask is None


async def test_an_item_error_of_login_required_in_a_200_answer_marks_reconnect():
    recorder = Recorder(
        {
            "/accounts/get": accounts_answer(
                [account()],
                error={
                    "error_type": "ITEM_ERROR",
                    "error_code": "ITEM_LOGIN_REQUIRED",
                    "error_message": "detail for developers",
                    "display_message": None,
                },
            )
        }
    )
    login = await client(recorder).fetch(ACCESS_TOKEN)
    assert login.needs_reconnect is True
    assert login.detail
    assert "developers" not in login.detail
    assert len(login.accounts) == 1


@pytest.mark.parametrize("code", ["INSTITUTION_NO_LONGER_SUPPORTED", "ITEM_LOCKED", "NO_ACCOUNTS"])
async def test_any_other_item_error_in_a_200_answer_marks_the_login_broken(code):
    """Plaid still answers 200 with the balances it held before the Item went wrong."""
    recorder = Recorder(
        {
            "/accounts/get": accounts_answer(
                [account()],
                error={
                    "error_type": "ITEM_ERROR",
                    "error_code": code,
                    "error_message": "detail for developers",
                    "display_message": None,
                },
            )
        }
    )
    login = await client(recorder).fetch(ACCESS_TOKEN)
    assert (login.broken, login.needs_reconnect) == (True, False)
    assert login.detail and "developers" not in login.detail
    assert len(login.accounts) == 1
    # A login that will not be read is not asked how fresh it is.
    assert [r.url.path for r in recorder.requests] == ["/accounts/get"]


@pytest.mark.parametrize("code", ["PENDING_EXPIRATION", "PENDING_DISCONNECT"])
async def test_a_warning_about_a_login_that_still_refreshes_is_not_broken(code):
    recorder = Recorder(
        {
            "/accounts/get": accounts_answer(
                [account()], error={"error_code": code, "display_message": None}
            )
        }
    )
    login = await client(recorder).fetch(ACCESS_TOKEN)
    assert (login.broken, login.needs_reconnect) == (False, False)
    assert [r.url.path for r in recorder.requests] == ["/accounts/get", "/item/get"]


async def test_a_login_needing_a_sign_in_is_not_asked_how_fresh_it_is():
    recorder = Recorder(
        {
            "/accounts/get": accounts_answer(
                [account()], error={"error_code": "ITEM_LOGIN_REQUIRED", "display_message": None}
            )
        }
    )
    login = await client(recorder).fetch(ACCESS_TOKEN)
    assert (login.needs_reconnect, login.broken, login.refreshed_at) == (True, False, None)
    assert [r.url.path for r in recorder.requests] == ["/accounts/get"]


def item_status(**products) -> httpx.Response:
    return ok({"item": {"item_id": "item-1"}, "status": products, "request_id": "req-1"})


async def test_fetch_reports_plaids_latest_successful_refresh():
    recorder = Recorder(
        {
            "/accounts/get": accounts_answer([account()]),
            "/item/get": item_status(
                transactions={
                    "last_successful_update": "2026-12-14T08:00:00Z",
                    "last_failed_update": "2026-12-16T08:00:00Z",
                },
                investments={"last_successful_update": "2026-12-15T21:30:00Z"},
                last_webhook={"sent_at": "2026-12-17T00:00:00Z", "code_sent": "DEFAULT_UPDATE"},
            ),
        }
    )
    login = await client(recorder).fetch(ACCESS_TOKEN)
    # The later of the two products' successes; a failed update and a webhook are not refreshes.
    assert login.refreshed_at == datetime(2026, 12, 15, 21, 30, tzinfo=UTC)
    assert recorder.body()["access_token"] == ACCESS_TOKEN
    assert login.broken is False


@pytest.mark.parametrize(
    "answer",
    [
        {"item": {}, "status": None},
        {"item": {}},
        {"item": {}, "status": {"transactions": None, "investments": {}}},
        {"item": {}, "status": {"transactions": {"last_successful_update": None}}},
        {"item": {}, "status": {"transactions": {"last_successful_update": "not a time"}}},
        {"item": {}, "status": "ok"},
    ],
)
async def test_a_refresh_plaid_does_not_report_is_unknown_not_an_error(answer):
    recorder = Recorder({"/accounts/get": accounts_answer([account()]), "/item/get": ok(answer)})
    login = await client(recorder).fetch(ACCESS_TOKEN)
    assert login.refreshed_at is None
    assert len(login.accounts) == 1


async def test_a_refresh_question_plaid_cannot_answer_fails_the_read():
    """Without the answer the balances cannot be told from stale ones: nothing is read today."""
    recorder = Recorder(
        {"/accounts/get": accounts_answer([account()]), "/item/get": httpx.Response(503)}
    )
    with pytest.raises(ProviderUnavailable):
        await client(recorder).fetch(ACCESS_TOKEN)


async def test_an_item_with_no_institution_name_still_has_a_name():
    recorder = Recorder(
        {"/accounts/get": accounts_answer([], institution_name=None, institution_id=None)}
    )
    login = await client(recorder).fetch(ACCESS_TOKEN)
    assert login.institution_name
    assert login.institution_id is None
    assert login.accounts == ()


@pytest.mark.parametrize(
    "payload",
    [
        [],
        {"accounts": "many"},
        {"accounts": [], "item": None},
        {"accounts": [], "item": {"institution_name": "Example Bank"}},
    ],
)
async def test_an_unexpected_accounts_answer_is_a_provider_error(payload):
    recorder = Recorder({"/accounts/get": ok(payload)})
    with pytest.raises(ProviderError) as caught:
        await client(recorder).fetch(ACCESS_TOKEN)
    assert type(caught.value) is ProviderError


async def test_a_200_that_is_not_json_is_a_provider_error():
    recorder = Recorder(
        {"/item/public_token/exchange": httpx.Response(200, text="<html>proxy</html>")}
    )
    with pytest.raises(ProviderError):
        await client(recorder).exchange("public-test-token")


async def test_an_exchange_answer_without_a_token_is_a_provider_error():
    recorder = Recorder({"/item/public_token/exchange": ok({"item_id": "item-1"})})
    with pytest.raises(ProviderError):
        await client(recorder).exchange("public-test-token")


# --- errors ---------------------------------------------------------------------------------------

RECONNECT_CODES = [
    "ITEM_LOGIN_REQUIRED",
    "PENDING_EXPIRATION",
    "PENDING_DISCONNECT",
    "INVALID_ACCESS_TOKEN",
    "ITEM_NOT_FOUND",
    "ACCESS_NOT_GRANTED",
    "USER_PERMISSION_REVOKED",
]
UNAVAILABLE_CODES = [
    "INSTITUTION_DOWN",
    "INSTITUTION_NOT_RESPONDING",
    "RATE_LIMIT_EXCEEDED",
    "INTERNAL_SERVER_ERROR",
]


@pytest.mark.parametrize("code", RECONNECT_CODES)
async def test_codes_that_need_the_reader_are_reconnect_required(code):
    recorder = Recorder({"/accounts/get": plaid_error(code)})
    with pytest.raises(ReconnectRequired) as caught:
        await client(recorder).fetch(ACCESS_TOKEN)
    assert caught.value.code == code
    assert caught.value.status == 400


@pytest.mark.parametrize("code", UNAVAILABLE_CODES)
async def test_codes_that_pass_on_their_own_are_unavailable(code):
    recorder = Recorder({"/accounts/get": plaid_error(code)})
    with pytest.raises(ProviderUnavailable) as caught:
        await client(recorder).fetch(ACCESS_TOKEN)
    assert caught.value.code == code


@pytest.mark.parametrize("status", [429, 500, 502, 503])
async def test_a_rate_limit_or_server_error_status_is_unavailable_whatever_the_body(status):
    recorder = Recorder({"/accounts/get": httpx.Response(status, text="upstream trouble")})
    with pytest.raises(ProviderUnavailable) as caught:
        await client(recorder).fetch(ACCESS_TOKEN)
    assert caught.value.status == status


async def test_any_other_code_is_a_plain_provider_error():
    recorder = Recorder({"/link/token/create": plaid_error("INVALID_FIELD")})
    with pytest.raises(ProviderError) as caught:
        await client(recorder).create_link_token("bank")
    assert type(caught.value) is ProviderError
    assert caught.value.code == "INVALID_FIELD"


async def test_a_4xx_without_a_plaid_body_is_a_plain_provider_error():
    recorder = Recorder({"/link/token/create": httpx.Response(404, text="not here")})
    with pytest.raises(ProviderError) as caught:
        await client(recorder).create_link_token("bank")
    assert type(caught.value) is ProviderError
    assert caught.value.status == 404


async def test_the_message_is_plaids_display_message_when_there_is_one():
    recorder = Recorder(
        {
            "/accounts/get": plaid_error(
                "ITEM_LOGIN_REQUIRED", display="Your password changed at Example Bank."
            )
        }
    )
    with pytest.raises(ReconnectRequired) as caught:
        await client(recorder).fetch(ACCESS_TOKEN)
    assert caught.value.message == "Your password changed at Example Bank."


@pytest.mark.parametrize("code", [*RECONNECT_CODES, *UNAVAILABLE_CODES, "INVALID_FIELD"])
async def test_without_a_display_message_the_message_is_a_sentence_never_error_message(code):
    recorder = Recorder({"/accounts/get": plaid_error(code)})
    with pytest.raises(ProviderError) as caught:
        await client(recorder).fetch(ACCESS_TOKEN)
    message = caught.value.message
    assert message.endswith(".")
    assert "internal detail" not in message
    assert ACCESS_TOKEN not in message and SECRET not in message
    assert ACCESS_TOKEN not in str(caught.value) and SECRET not in str(caught.value)


@pytest.mark.parametrize(
    "failure",
    [
        httpx.ConnectError("refused"),
        httpx.ReadTimeout("slow"),
        httpx.ConnectTimeout("slow"),
        httpx.RemoteProtocolError("cut"),
    ],
)
async def test_network_failures_and_timeouts_are_unavailable(failure):
    def handler(request: httpx.Request) -> httpx.Response:
        failure.request = request
        raise failure

    plaid = PlaidClient(CLIENT_ID, SECRET, "production", transport=httpx.MockTransport(handler))
    with pytest.raises(ProviderUnavailable) as caught:
        await plaid.fetch(ACCESS_TOKEN)
    assert ACCESS_TOKEN not in str(caught.value)
    # The httpx exception may quote the URL; it is not chained into what the sync stores or logs.
    assert caught.value.__cause__ is None
    assert caught.value.__suppress_context__ is True


async def test_nothing_secret_is_logged(caplog):
    caplog.set_level(logging.DEBUG)
    recorder = Recorder(
        {
            "/accounts/get": accounts_answer([account()]),
            "/item/remove": plaid_error("ITEM_LOGIN_REQUIRED"),
        }
    )
    plaid = client(recorder)
    await plaid.fetch(ACCESS_TOKEN)
    with pytest.raises(ReconnectRequired):
        await plaid.remove(ACCESS_TOKEN)
    logged = caplog.text
    for secret in (SECRET, ACCESS_TOKEN, "100.0", "Example Checking", "internal detail"):
        assert secret not in logged
