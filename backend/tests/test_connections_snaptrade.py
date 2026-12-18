"""The SnapTrade client (spec §6.3) against httpx.MockTransport: no request leaves the machine."""

import json
import logging
from datetime import UTC, datetime
from decimal import Decimal

import httpx
import pytest

from app.services.connections.providers import snaptrade
from app.services.connections.providers.base import (
    ProviderError,
    ProviderUnavailable,
    StockPosition,
)
from app.services.connections.providers.snaptrade import SnapTradeClient, signature

CLIENT_ID = "test-client"
CONSUMER_KEY = "test-consumer-key"
NOW = 1700000000
QUERY = f"clientId={CLIENT_ID}&timestamp={NOW}"


@pytest.fixture(autouse=True)
def _fresh_key_log(monkeypatch):
    # The key-name log line is once per process; each test starts as a new process would.
    monkeypatch.setattr(snaptrade, "_account_keys_logged", False)


class Recorder:
    def __init__(self, answers: dict[tuple[str, str], httpx.Response] | None = None) -> None:
        self.answers = answers or {}
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.answers[(request.method, request.url.path)]

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self)


def client(recorder: Recorder) -> SnapTradeClient:
    return SnapTradeClient(
        CLIENT_ID, CONSUMER_KEY, transport=recorder.transport, clock=lambda: NOW + 0.75
    )


def authorization(**overrides) -> dict:
    base = {
        "id": "auth-1",
        "brokerage": {"name": "Example Brokerage", "slug": "EXAMPLE", "id": "b-1"},
        "type": "read",
        "disabled": False,
        "disabled_date": None,
        "name": "Connection 1",
    }
    base.update(overrides)
    return base


def snap_account(**overrides) -> dict:
    base = {
        "kind": "investment",
        "id": "acct-1",
        "connection_id": "auth-1",
        "status": "open",
        "display_name": "Example Individual",
        "masked_account_number": "****1234",
        "institution_account_id": "inst-1",
        "raw_type": "Individual",
        "net_value": {"amount": 1234.56, "currency": "USD"},
        "sync_status": {
            "balances": {
                "initial_sync_completed": True,
                "last_successful_sync": "2026-12-16T21:05:00Z",
            },
            "transactions": {"last_successful_sync": "2026-12-17T03:00:00Z"},
        },
    }
    base.update(overrides)
    return base


def listing(authorizations: list, accounts: list | dict) -> Recorder:
    results = accounts if isinstance(accounts, dict) else {"results": accounts}
    return Recorder(
        {
            ("GET", "/authorizations"): httpx.Response(200, json=authorizations),
            ("GET", "/accounts/all"): httpx.Response(200, json=results),
        }
    )


# --- signing --------------------------------------------------------------------------------------


def test_the_signature_matches_the_pinned_vector_without_a_body():
    assert (
        signature(CONSUMER_KEY, "/accounts/all", "clientId=test-client&timestamp=1700000000", None)
        == "sn2cR1t1s06xIvyWoolGoyUzgXo+wSm8/0aTAF58YOE="
    )


def test_the_signature_matches_the_pinned_vector_with_a_body():
    # The body's keys arrive unsorted; the signed message sorts every level and uses compact
    # separators, so this literal changes if either rule does.
    body = {
        "immediateRedirect": True,
        "connectionType": "read",
        "customRedirect": "https://finance.example.test/settings?x=1",
        "connectionPortalVersion": "v4",
    }
    assert (
        signature(
            CONSUMER_KEY, "/snapTrade/login", "clientId=test-client&timestamp=1700000000", body
        )
        == "zfxjShrGAY+UZriB0ePfoJ+dDlEBYfxT+vTCcgBmAfc="
    )


async def test_requests_carry_the_query_in_order_and_a_signature_of_exactly_what_was_sent():
    recorder = listing([], [])
    await client(recorder).logins()
    assert [r.url.path for r in recorder.requests] == ["/authorizations", "/accounts/all"]
    for request in recorder.requests:
        assert request.method == "GET"
        assert request.url.scheme == "https"
        assert request.url.host == "api.snaptrade.com"
        # The clock's fraction is dropped, as int(time.time()) does.
        assert request.url.query == QUERY.encode()
        assert request.headers["Signature"] == signature(
            CONSUMER_KEY, request.url.path, request.url.query.decode(), None
        )
        assert request.content == b""
        assert CONSUMER_KEY not in str(request.url)
        assert CONSUMER_KEY not in "".join(f"{k}{v}" for k, v in request.headers.items())


async def test_the_portal_call_signs_its_body_and_returns_the_redirect():
    recorder = Recorder(
        {
            ("POST", "/snapTrade/login"): httpx.Response(
                200,
                json={"redirectURI": "https://app.snaptrade.example/portal?t=1", "sessionId": "s"},
            )
        }
    )
    url = await client(recorder).portal_url("https://finance.example.test/settings/connections")
    assert url == "https://app.snaptrade.example/portal?t=1"
    (request,) = recorder.requests
    assert request.url.query == QUERY.encode()
    assert request.headers["content-type"] == "application/json"
    body = json.loads(request.content)
    assert body == {
        "connectionType": "read",
        "immediateRedirect": True,
        "customRedirect": "https://finance.example.test/settings/connections",
        "connectionPortalVersion": "v4",
    }
    assert request.headers["Signature"] == signature(CONSUMER_KEY, "/snapTrade/login", QUERY, body)


async def test_the_portal_call_names_the_connection_to_reconnect():
    recorder = Recorder(
        {
            ("POST", "/snapTrade/login"): httpx.Response(
                200, json={"redirectURI": "https://x.test/p"}
            )
        }
    )
    await client(recorder).portal_url("https://finance.example.test/back", reconnect="auth-7")
    body = json.loads(recorder.requests[0].content)
    assert body["reconnect"] == "auth-7"
    assert recorder.requests[0].headers["Signature"] == signature(
        CONSUMER_KEY, "/snapTrade/login", QUERY, body
    )


async def test_a_portal_answer_without_a_redirect_is_a_provider_error():
    recorder = Recorder(
        {("POST", "/snapTrade/login"): httpx.Response(200, json={"sessionId": "s"})}
    )
    with pytest.raises(ProviderError):
        await client(recorder).portal_url("https://finance.example.test/back")


async def test_remove_deletes_the_connection_by_its_signed_path():
    recorder = Recorder({("DELETE", "/connection/auth-1"): httpx.Response(204)})
    assert await client(recorder).remove("auth-1") is None
    (request,) = recorder.requests
    assert request.headers["Signature"] == signature(
        CONSUMER_KEY, "/connection/auth-1", QUERY, None
    )


async def test_remove_escapes_an_id_that_could_change_the_path():
    # url.path is the decoded path; raw_path is what went on the wire.
    recorder = Recorder({("DELETE", "/connection/a/b"): httpx.Response(204)})
    await client(recorder).remove("a/b")
    (request,) = recorder.requests
    assert request.url.raw_path == b"/connection/a%2Fb?" + QUERY.encode()
    assert request.headers["Signature"] == signature(CONSUMER_KEY, "/connection/a%2Fb", QUERY, None)


# --- logins ---------------------------------------------------------------------------------------


async def test_logins_maps_an_authorization_and_its_account():
    recorder = listing([authorization()], [snap_account()])
    (login,) = await client(recorder).logins()
    assert login.external_id == "auth-1"
    assert login.institution_id == "EXAMPLE"
    assert login.institution_name == "Example Brokerage"
    assert login.needs_reconnect is False
    assert login.detail is None
    assert login.consent_expires_at is None
    (only,) = login.accounts
    assert only.external_id == "acct-1"
    assert only.name == "Example Individual"
    assert only.official_name is None
    assert only.mask == "****1234"
    assert only.kind == "investment"
    assert only.subtype == "Individual"
    assert only.currency == "USD"
    assert only.balance == Decimal("1234.56")
    assert only.as_of == datetime(2026, 12, 16, 21, 5, tzinfo=UTC)


async def test_an_account_in_the_older_shape_is_read_too():
    """The same facts under SnapTrade's older names: the login id as `brokerage_authorization`,
    the total as `balance.total`, the refresh under `sync_status.holdings`. The account number
    that shape carries in full is never read."""
    older = {
        "id": "acct-2",
        "brokerage_authorization": "auth-1",
        "name": "Example Rollover",
        "number": "000111222333",
        "raw_type": "IRA",
        "balance": {"total": {"amount": 880.5, "currency": "USD"}},
        "sync_status": {
            "transactions": {"last_successful_sync": "2026-12-01T00:00:00Z"},
            "holdings": {
                "initial_sync_completed": True,
                "last_successful_sync": "2026-12-16T03:10:00Z",
            },
        },
    }
    (login,) = await client(listing([authorization()], [older])).logins()
    (only,) = login.accounts
    assert (only.external_id, only.name, only.subtype) == ("acct-2", "Example Rollover", "IRA")
    assert (only.balance, only.currency) == (Decimal("880.50"), "USD")
    assert only.as_of == datetime(2026, 12, 16, 3, 10, tzinfo=UTC)
    assert only.mask is None
    assert "000111222333" not in repr(only)


async def test_the_newer_fields_win_where_an_account_has_both():
    both = snap_account(
        brokerage_authorization="auth-9",
        name="Older Name",
        balance={"total": {"amount": 1.0, "currency": "CAD"}},
    )
    (login,) = await client(listing([authorization()], [both])).logins()
    (only,) = login.accounts
    assert (only.name, only.balance, only.currency) == (
        "Example Individual",
        Decimal("1234.56"),
        "USD",
    )


async def test_accounts_join_their_login_and_an_orphan_is_dropped():
    recorder = listing(
        [authorization(id="auth-1"), authorization(id="auth-2", brokerage={"name": "Other"})],
        [
            snap_account(id="a", connection_id="auth-2"),
            snap_account(id="b", connection_id="auth-1"),
            snap_account(id="c", connection_id="auth-2"),
            snap_account(id="orphan", connection_id="auth-9"),
            snap_account(id="no-login", connection_id=None),
        ],
    )
    logins = {login.external_id: login for login in await client(recorder).logins()}
    assert [a.external_id for a in logins["auth-1"].accounts] == ["b"]
    assert [a.external_id for a in logins["auth-2"].accounts] == ["a", "c"]
    assert logins["auth-2"].institution_id is None
    assert logins["auth-2"].institution_name == "Other"


async def test_a_login_with_no_accounts_is_still_listed():
    (login,) = await client(listing([authorization()], [])).logins()
    assert login.accounts == ()


@pytest.mark.parametrize(
    ("currency", "expected"),
    [
        ("USD", "USD"),
        ({"code": "USD", "id": "c-1", "name": "US Dollar"}, "USD"),
        ({"code": "CAD"}, "CAD"),
        ({"name": "no code"}, None),
        (None, None),
        (7, None),
    ],
)
async def test_currency_parses_as_a_string_or_an_object_with_a_code(currency, expected):
    recorder = listing(
        [authorization()], [snap_account(net_value={"amount": 1, "currency": currency})]
    )
    (login,) = await client(recorder).logins()
    assert login.accounts[0].currency == expected


@pytest.mark.parametrize("kind", ["line_of_credit", "mortgage", "loan", "credit", "LINE_OF_CREDIT"])
async def test_a_card_or_loan_is_read_as_the_amount_owed(kind):
    # SnapTrade's figure is a net value: what is owed arrives negative. Read as the amount owed
    # (what Plaid reports), so the sign flip these kinds get stores the debt negative.
    recorder = listing(
        [authorization()],
        [
            snap_account(
                kind=kind, raw_type="CREDITCARD", net_value={"amount": -482.17, "currency": "USD"}
            )
        ],
    )
    (login,) = await client(recorder).logins()
    (only,) = login.accounts
    assert only.kind == kind.lower()
    assert only.balance == Decimal("482.17")


async def test_a_card_in_credit_is_owed_a_negative_amount():
    recorder = listing(
        [authorization()],
        [snap_account(kind="line_of_credit", net_value={"amount": 25.5, "currency": "USD"})],
    )
    (login,) = await client(recorder).logins()
    assert login.accounts[0].balance == Decimal("-25.50")


@pytest.mark.parametrize("amount", [0, 0.0, "0.00", "-0.00"])
async def test_a_card_that_owes_nothing_reads_as_a_plain_zero(amount):
    recorder = listing(
        [authorization()],
        [snap_account(kind="line_of_credit", net_value={"amount": amount, "currency": "USD"})],
    )
    (login,) = await client(recorder).logins()
    balance = login.accounts[0].balance
    assert balance == 0 and not balance.is_signed()  # never "-0.00"


async def test_a_card_with_no_figure_has_no_balance():
    recorder = listing(
        [authorization()], [snap_account(kind="line_of_credit", net_value={"currency": "USD"})]
    )
    (login,) = await client(recorder).logins()
    assert login.accounts[0].balance is None


@pytest.mark.parametrize("kind", ["investment", "deposit", "annuity", "stock_plan", "other"])
async def test_any_other_kind_keeps_its_net_value_negative_or_not(kind):
    # A brokerage account that owes more on margin than it holds is worth less than nothing.
    recorder = listing(
        [authorization()],
        [snap_account(kind=kind, net_value={"amount": -15.25, "currency": "USD"})],
    )
    (login,) = await client(recorder).logins()
    assert login.accounts[0].balance == Decimal("-15.25")


async def test_every_account_field_is_optional_but_the_id():
    recorder = listing(
        [authorization()],
        [
            {"id": "bare", "connection_id": "auth-1"},
            {"connection_id": "auth-1", "display_name": "No id"},
            {"id": "", "connection_id": "auth-1"},
            "not an object",
            snap_account(id="typed", display_name=None, raw_type="Roth IRA", kind="Investment"),
            snap_account(id="weird", net_value="lots", sync_status="fine"),
            snap_account(id="nan", net_value={"amount": "NaN"}),
            snap_account(id="str", net_value={"amount": "10.005"}),
        ],
    )
    (login,) = await client(recorder).logins()
    accounts = {a.external_id: a for a in login.accounts}
    assert list(accounts) == ["bare", "typed", "weird", "nan", "str"]
    bare = accounts["bare"]
    assert (
        bare.name,
        bare.mask,
        bare.kind,
        bare.subtype,
        bare.currency,
        bare.balance,
        bare.as_of,
    ) == (
        "Account",
        None,
        "other",
        None,
        None,
        None,
        None,
    )
    assert accounts["typed"].name == "Roth IRA"
    assert accounts["typed"].kind == "investment"
    assert accounts["weird"].balance is None and accounts["weird"].as_of is None
    assert accounts["nan"].balance is None
    assert accounts["str"].balance == Decimal("10.01")


async def test_as_of_is_the_newest_timestamp_anywhere_under_the_balance_sync():
    recorder = listing(
        [authorization()],
        [
            snap_account(
                id="nested",
                sync_status={
                    "balances": {
                        "first_sync": "2026-01-01T00:00:00Z",
                        "latest": {"at": "2026-12-16T22:00:00+00:00"},
                        "history": ["2026-12-15T10:00:00Z", "not a time"],
                        "flag": True,
                    },
                    "transactions": {"last_successful_sync": "2026-12-17T23:59:00Z"},
                },
            ),
            snap_account(id="none", sync_status={"balances": {"initial_sync_completed": False}}),
            snap_account(id="missing", sync_status={}),
        ],
    )
    (login,) = await client(recorder).logins()
    as_of = {a.external_id: a.as_of for a in login.accounts}
    assert as_of == {
        "nested": datetime(2026, 12, 16, 22, tzinfo=UTC),
        "none": None,
        "missing": None,
    }


async def test_a_disabled_authorization_needs_reconnect():
    recorder = listing(
        [authorization(disabled=True, disabled_date="2026-12-01T00:00:00Z")], [snap_account()]
    )
    (login,) = await client(recorder).logins()
    assert login.needs_reconnect is True
    assert login.detail and login.detail.endswith(".")
    assert len(login.accounts) == 1


async def test_an_authorization_without_an_id_or_brokerage_is_handled():
    recorder = listing(
        [authorization(id=None), "junk", authorization(id="auth-3", brokerage=None)],
        [snap_account(connection_id="auth-3")],
    )
    (login,) = await client(recorder).logins()
    assert login.external_id == "auth-3"
    assert login.institution_id is None
    assert login.institution_name == "Unknown brokerage"
    assert len(login.accounts) == 1


@pytest.mark.parametrize(
    ("authorizations", "accounts"),
    [
        ({"results": []}, {"results": []}),
        ([], []),
        ([], {"results": "many"}),
        ([], {"items": []}),
    ],
)
async def test_a_body_of_the_wrong_shape_is_a_provider_error(authorizations, accounts):
    recorder = Recorder(
        {
            ("GET", "/authorizations"): httpx.Response(200, json=authorizations),
            ("GET", "/accounts/all"): httpx.Response(200, json=accounts),
        }
    )
    with pytest.raises(ProviderError) as caught:
        await client(recorder).logins()
    assert type(caught.value) is ProviderError


async def test_a_200_that_is_not_json_is_a_provider_error():
    recorder = Recorder(
        {("GET", "/authorizations"): httpx.Response(200, text="<html>proxy</html>")}
    )
    with pytest.raises(ProviderError):
        await client(recorder).logins()


# --- errors ---------------------------------------------------------------------------------------


def snap_error(status: int) -> httpx.Response:
    return httpx.Response(
        status,
        json={"detail": f"detail quoting {CONSUMER_KEY}", "status_code": status, "code": "1076"},
    )


@pytest.mark.parametrize("status", [401, 403])
async def test_a_refused_key_is_a_provider_error_that_says_so(status):
    recorder = Recorder({("GET", "/authorizations"): snap_error(status)})
    with pytest.raises(ProviderError) as caught:
        await client(recorder).logins()
    assert type(caught.value) is ProviderError
    assert caught.value.message == "SnapTrade refused the API key."
    assert caught.value.status == status


@pytest.mark.parametrize("status", [429, 500, 503])
async def test_a_rate_limit_or_server_error_is_unavailable(status):
    recorder = Recorder({("POST", "/snapTrade/login"): snap_error(status)})
    with pytest.raises(ProviderUnavailable) as caught:
        await client(recorder).portal_url("https://finance.example.test/back")
    assert caught.value.status == status


async def test_any_other_refusal_is_a_provider_error_with_the_code():
    recorder = Recorder({("DELETE", "/connection/auth-1"): snap_error(404)})
    with pytest.raises(ProviderError) as caught:
        await client(recorder).remove("auth-1")
    assert type(caught.value) is ProviderError
    assert caught.value.code == "1076"
    assert caught.value.status == 404


@pytest.mark.parametrize("status", [400, 401, 404, 429, 500])
async def test_no_error_message_repeats_the_providers_detail(status):
    recorder = Recorder({("GET", "/authorizations"): snap_error(status)})
    with pytest.raises(ProviderError) as caught:
        await client(recorder).logins()
    assert CONSUMER_KEY not in str(caught.value)
    assert "detail quoting" not in caught.value.message
    assert caught.value.message.endswith(".")


@pytest.mark.parametrize(
    "failure",
    [httpx.ConnectError("refused"), httpx.ReadTimeout("slow"), httpx.WriteTimeout("slow")],
)
async def test_network_failures_and_timeouts_are_unavailable(failure):
    def handler(request: httpx.Request) -> httpx.Response:
        failure.request = request
        raise failure

    snap = SnapTradeClient(CLIENT_ID, CONSUMER_KEY, transport=httpx.MockTransport(handler))
    with pytest.raises(ProviderUnavailable) as caught:
        await snap.logins()
    assert caught.value.__cause__ is None
    assert caught.value.__suppress_context__ is True


# --- logging --------------------------------------------------------------------------------------


async def test_the_first_accounts_key_names_are_logged_once_and_never_a_value(caplog):
    caplog.set_level(logging.DEBUG)
    recorder = listing([authorization()], [snap_account(), snap_account(id="acct-2")])
    snap = client(recorder)
    await snap.logins()
    await snap.logins()
    key_lines = [r.getMessage() for r in caplog.records if r.name == snaptrade.__name__]
    assert len(key_lines) == 1
    line = key_lines[0]
    for name in ("connection_id", "display_name", "net_value", "sync_status", "raw_type"):
        assert name in line
    # The nested balance-sync names are the ones in doubt, so they are logged too.
    assert "last_successful_sync" in line
    for value in ("Example Individual", "1234.56", "****1234", "acct-1", "auth-1", "2026-12-16"):
        assert value not in line


async def test_no_log_line_carries_a_query_a_signature_a_key_or_a_value(caplog):
    caplog.set_level(logging.DEBUG)
    recorder = listing([authorization()], [snap_account()])
    recorder.answers[("DELETE", "/connection/auth-1")] = snap_error(500)
    snap = client(recorder)
    await snap.logins()
    with pytest.raises(ProviderUnavailable):
        await snap.remove("auth-1")
    logged = caplog.text
    signed = signature(CONSUMER_KEY, "/accounts/all", QUERY, None)
    for secret in (CONSUMER_KEY, f"clientId={CLIENT_ID}", f"timestamp={NOW}", signed, "1234.56"):
        assert secret not in logged
    for secret in ("Example Individual", "****1234", "detail quoting"):
        assert secret not in logged


# --- an account's holding of one stock (spec §8.5) ------------------------------------------------

POSITIONS = "/accounts/acct-1/positions/all"


def held(symbol: str = "ACME", units: object = "300", price: object = "20.00", **instrument):
    """One entry of /positions/all's `results`, in the shape the live service answered with on
    2026-12-17: the figures arrive as strings."""
    return {
        "instrument": {
            "kind": "stock",
            "id": "instrument-1",
            "symbol": symbol,
            "raw_symbol": symbol,
            "description": "Acme Corp",
            "currency": "USD",
            "exchange": "XNYS",
            "figi_instrument": None,
            **instrument,
        },
        "units": units,
        "price": price,
        "currency": "USD",
    }


def positions(results: object) -> Recorder:
    body = results if isinstance(results, dict) else {"results": results}
    return Recorder({("GET", POSITIONS): httpx.Response(200, json=body)})


async def test_the_holding_is_asked_of_the_accounts_positions_signed_like_every_request():
    recorder = positions({"results": [held()], "data_freshness": {"as_of": "2026-12-17T03:00Z"}})
    assert await client(recorder).position("acct-1", "ACME") == StockPosition(
        symbol="ACME", units=Decimal("300"), price=Decimal("20.00")
    )
    (request,) = recorder.requests
    assert (request.method, request.url.path) == ("GET", POSITIONS)
    assert request.url.query == QUERY.encode()
    assert request.headers["Signature"] == signature(CONSUMER_KEY, POSITIONS, QUERY, None)


async def test_the_account_id_is_quoted_into_the_path():
    path = "/accounts/a%2Fb%3Fc/positions/all"
    recorder = Recorder()

    def answer(request: httpx.Request) -> httpx.Response:
        recorder.requests.append(request)
        return httpx.Response(200, json={"results": []})

    snap = SnapTradeClient(
        CLIENT_ID, CONSUMER_KEY, transport=httpx.MockTransport(answer), clock=lambda: NOW
    )
    await snap.position("a/b?c", "ACME")
    (request,) = recorder.requests
    assert request.url.raw_path.split(b"?")[0] == path.encode()
    assert request.headers["Signature"] == signature(CONSUMER_KEY, path, QUERY, None)


@pytest.mark.parametrize(
    ("units", "price", "expected"),
    [
        ("300", "20.00", (Decimal("300"), Decimal("20.00"))),
        (300, 20.5, (Decimal("300"), Decimal("20.5"))),  # numbers, should it send those
        ("12.345678", "61.2345", (Decimal("12.345678"), Decimal("61.2345"))),
        ("12.3456789", "61.23456", (Decimal("12.345679"), Decimal("61.2346"))),  # stored places
        (" 300 ", "20", (Decimal("300"), Decimal("20"))),
    ],
)
async def test_the_figures_parse_as_strings_or_numbers(units, price, expected):
    position = await client(positions([held(units=units, price=price)])).position("acct-1", "ACME")
    assert (position.units, position.price) == expected


@pytest.mark.parametrize("asked", ["ACME", "acme", " Acme "])
async def test_the_symbol_is_matched_whatever_its_case(asked):
    position = await client(positions([held(symbol="ACME")])).position("acct-1", asked)
    assert position == StockPosition("ACME", Decimal("300"), Decimal("20.00"))


async def test_the_raw_symbol_counts_when_the_symbol_differs():
    entry = held(symbol="ACME.X", raw_symbol="ACME")
    position = await client(positions([entry])).position("acct-1", "ACME")
    assert position.units == Decimal("300")


async def test_an_account_that_does_not_hold_the_stock_holds_zero_of_it():
    others = [held(symbol="OTHER", units="5", price="1.00")]
    assert await client(positions(others)).position("acct-1", "ACME") == StockPosition(
        "ACME", Decimal("0"), None
    )
    assert await client(positions([])).position("acct-1", "ACME") == StockPosition(
        "ACME", Decimal("0"), None
    )


async def test_several_entries_of_the_stock_are_added_together():
    entries = [held(units="100", price="20.00"), held(units="50.5", price="20.00")]
    position = await client(positions(entries)).position("acct-1", "ACME")
    assert position == StockPosition("ACME", Decimal("150.5"), Decimal("20.00"))


@pytest.mark.parametrize("kind", ["option", "future", "future_option", "cfd", "cash", "index"])
async def test_a_contract_on_the_stock_is_not_shares_of_it(kind):
    entries = [held(units="100"), held(units="7", kind=kind)]
    position = await client(positions(entries)).position("acct-1", "ACME")
    assert position.units == Decimal("100")


async def test_an_entry_without_a_kind_counts_as_shares():
    entry = held()
    del entry["instrument"]["kind"]
    position = await client(positions([entry])).position("acct-1", "ACME")
    assert position.units == Decimal("300")


@pytest.mark.parametrize("price", [None, "", "abc", "0", "-1", "NaN", True, "1e12"])
async def test_shares_without_a_usable_price_keep_their_count_and_have_no_price(price):
    position = await client(positions([held(price=price)])).position("acct-1", "ACME")
    assert position == StockPosition("ACME", Decimal("300"), None)


async def test_the_price_is_the_first_usable_one():
    entries = [held(units="1", price=None), held(units="2", price="20.00")]
    position = await client(positions(entries)).position("acct-1", "ACME")
    assert position == StockPosition("ACME", Decimal("3"), Decimal("20.00"))


@pytest.mark.parametrize("units", [None, "", "abc", "-5", "NaN", "Infinity", True, "1e13"])
async def test_a_holding_whose_count_cannot_be_read_is_a_provider_error(units):
    # Never zero: a count that cannot be read is not "holds none".
    with pytest.raises(ProviderError) as caught:
        await client(positions([held(units=units)])).position("acct-1", "ACME")
    assert caught.value.code == "bad_response"


@pytest.mark.parametrize("body", [[], {"results": None}, {"results": {}}, {"positions": []}, "x"])
async def test_a_positions_answer_of_the_wrong_shape_is_a_provider_error(body):
    recorder = Recorder({("GET", POSITIONS): httpx.Response(200, json=body)})
    with pytest.raises(ProviderError) as caught:
        await client(recorder).position("acct-1", "ACME")
    assert caught.value.code == "bad_response"


@pytest.mark.parametrize(
    "entry",
    [
        "x",
        None,
        {"instrument": "ACME", "units": "9"},
        {"units": "9"},
        {"instrument": {"kind": "stock"}, "units": "9"},
        {"instrument": {"symbol": None, "raw_symbol": ""}, "units": "9"},
    ],
)
async def test_an_entry_that_cannot_be_told_from_the_stock_makes_the_count_unreadable(entry):
    # Passed over, it would be recorded as "holds none" of whatever it is: never zero.
    for entries in ([entry], [held(), entry]):
        with pytest.raises(ProviderError) as caught:
            await client(positions(entries)).position("acct-1", "ACME")
        assert caught.value.code == "bad_response"


async def test_cash_and_contracts_need_no_name_to_be_passed_over():
    entries = [
        {"instrument": {"kind": "cash"}, "units": "582.08"},
        {"instrument": {"kind": "OPTION", "symbol": None}, "units": "2"},
        held(),
    ]
    position = await client(positions(entries)).position("acct-1", "ACME")
    assert position.units == Decimal("300")


@pytest.mark.parametrize(
    "entries",
    [
        [held(units="999999999999.9999999")],  # rounds up onto the ceiling
        [held(units="600000000000"), held(units="600000000000")],  # adds up past it
    ],
)
async def test_a_count_the_column_cannot_hold_is_unreadable_not_stored(entries):
    with pytest.raises(ProviderError) as caught:
        await client(positions(entries)).position("acct-1", "ACME")
    assert caught.value.code == "bad_response"


async def test_a_price_the_column_cannot_hold_is_no_price():
    position = await client(positions([held(price="9999999999.99999")])).position("acct-1", "ACME")
    assert (position.units, position.price) == (Decimal("300"), None)


async def test_a_refused_or_unavailable_positions_call_raises_like_any_other():
    gone = Recorder({("GET", POSITIONS): snap_error(410)})
    with pytest.raises(ProviderError) as caught:
        await client(gone).position("acct-1", "ACME")
    assert not isinstance(caught.value, ProviderUnavailable)
    busy = Recorder({("GET", POSITIONS): snap_error(429)})
    with pytest.raises(ProviderUnavailable):
        await client(busy).position("acct-1", "ACME")


async def test_the_positions_call_logs_no_holding(caplog):
    caplog.set_level(logging.DEBUG)
    await client(positions([held(units="317", price="20.19")])).position("acct-1", "ACME")
    for value in ("317", "20.19", CONSUMER_KEY, f"clientId={CLIENT_ID}"):
        assert value not in caplog.text
