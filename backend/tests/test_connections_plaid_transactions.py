"""The Plaid client's transaction read (2026-12-17 spending-from-transactions spec §2, §5.1, §14).

Plaid answers through FakeProviders on factory.TRANSPORT_OVERRIDE, so no request leaves the
machine. Invented names, ids and figures only; the keys are obviously fake."""

import json
import logging
from dataclasses import fields
from datetime import date
from decimal import Decimal

import httpx
import pytest

from app.services.connections import factory
from app.services.connections.providers.base import (
    NoTransactions,
    ProviderError,
    ProviderTransaction,
    ProviderUnavailable,
    ReconnectRequired,
    TransactionsUpdate,
)
from app.services.connections.providers.plaid import (
    NO_FEED_CODES,
    SYNC_MAX_PAGES,
    SYNC_PAGE,
    SYNC_RESTARTS,
    PlaidClient,
)
from tests.connections_factories import (
    FakeProviders,
    configure_plaid,
    plaid_error,
    plaid_sync_page,
    plaid_transaction,
)

TOKEN = "access-test-token"
SECRET = "test-plaid-secret"
MUTATION = "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION"


@pytest.fixture
def fake(monkeypatch) -> FakeProviders:
    providers = FakeProviders()
    providers.install(monkeypatch)
    return providers


@pytest.fixture
def plaid(fake, monkeypatch) -> PlaidClient:
    configure_plaid(monkeypatch, "production")
    client = factory.plaid_client()
    assert client is not None
    return client


def sync_bodies(fake: FakeProviders) -> list[dict]:
    return [
        json.loads(request.content)
        for request in fake.requests
        if request.url.path == "/transactions/sync"
    ]


def queue(fake: FakeProviders, *answers) -> None:
    fake.transaction_pages[TOKEN] = list(answers)


def txn(transaction_id: str = "t-1", account_id: str = "acc-1", amount=12.5, **kwargs) -> dict:
    return plaid_transaction(transaction_id, account_id, amount, **kwargs)


# --- the shapes -----------------------------------------------------------------------------------


def test_the_shared_types_carry_the_fields_the_spec_names():
    assert [f.name for f in fields(ProviderTransaction)] == [
        "external_id",
        "account_external_id",
        "posted_on",
        "authorized_on",
        "amount",
        "currency",
        "description",
        "merchant",
        "pending",
        "pfc_primary",
        "pfc_detailed",
    ]
    assert [f.name for f in fields(TransactionsUpdate)] == [
        "added",
        "modified",
        "removed",
        "cursor",
        "status",
        "skipped",
    ]
    assert issubclass(NoTransactions, ProviderError)
    assert not issubclass(NoTransactions, ReconnectRequired | ProviderUnavailable)


def test_the_limits_are_the_specs():
    assert (SYNC_PAGE, SYNC_MAX_PAGES, SYNC_RESTARTS) == (500, 400, 3)
    assert NO_FEED_CODES == {
        "PRODUCTS_NOT_SUPPORTED",
        "PRODUCT_NOT_ENABLED",
        "NO_ACCOUNTS",
        "ADDITIONAL_CONSENT_REQUIRED",
        "INVALID_PRODUCT",
    }


# --- the request ----------------------------------------------------------------------------------


async def test_one_page_is_read_and_mapped(fake, plaid):
    queue(
        fake,
        plaid_sync_page(
            added=[txn("t-1", "acc-1", 54.1, authorized_date="2026-11-11")],
            next_cursor="cursor-after",
        ),
    )
    update = await plaid.transactions(TOKEN, None)
    assert update == TransactionsUpdate(
        added=[
            ProviderTransaction(
                external_id="t-1",
                account_external_id="acc-1",
                posted_on=date(2026, 11, 12),
                authorized_on=date(2026, 11, 11),
                amount=Decimal("54.10"),
                currency="USD",
                description="EXAMPLE MARKET 0042",
                merchant="Example Market",
                pending=False,
                pfc_primary="FOOD_AND_DRINK",
                pfc_detailed="FOOD_AND_DRINK_GROCERIES",
            )
        ],
        modified=[],
        removed=[],
        cursor="cursor-after",
        status="complete",
        skipped=0,
    )


async def test_the_request_asks_for_500_with_no_options_and_no_cursor_the_first_time(fake, plaid):
    await plaid.transactions(TOKEN, None)
    (body,) = sync_bodies(fake)
    assert body == {
        "client_id": "test-client-id",
        "secret": SECRET,
        "access_token": TOKEN,
        "count": 500,
    }
    assert fake.sync_cursors[TOKEN] == [None]


async def test_a_stored_cursor_is_sent(fake, plaid):
    await plaid.transactions(TOKEN, "cursor-stored")
    (body,) = sync_bodies(fake)
    assert body["cursor"] == "cursor-stored"
    assert body["count"] == 500 and "options" not in body


async def test_the_access_token_and_keys_travel_in_the_json_body_only(fake, plaid):
    queue(fake, plaid_sync_page(has_more=True, next_cursor="c-2"), plaid_sync_page())
    await plaid.transactions(TOKEN, "cursor-stored")
    syncs = [r for r in fake.requests if r.url.path == "/transactions/sync"]
    assert len(syncs) == 2
    for request in syncs:
        assert request.method == "POST"
        assert request.url.host == "production.plaid.com"
        assert request.url.query == b""
        assert request.headers["content-type"] == "application/json"
        for secret in (TOKEN, SECRET):
            assert secret not in str(request.url)
            assert secret not in "".join(f"{k}{v}" for k, v in request.headers.items())
        assert json.loads(request.content)["access_token"] == TOKEN


# --- pages ----------------------------------------------------------------------------------------


async def test_every_page_is_collected_before_returning(fake, plaid):
    queue(
        fake,
        plaid_sync_page(added=[txn("t-1")], removed=["gone-1"], has_more=True, next_cursor="c-2"),
        plaid_sync_page(
            added=[txn("t-2")], modified=[txn("t-0")], has_more=True, next_cursor="c-3"
        ),
        plaid_sync_page(added=[txn("t-3")], removed=["gone-2"], next_cursor="c-4"),
    )
    update = await plaid.transactions(TOKEN, "c-1")
    assert [t.external_id for t in update.added] == ["t-1", "t-2", "t-3"]
    assert [t.external_id for t in update.modified] == ["t-0"]
    assert update.removed == ["gone-1", "gone-2"]
    assert update.cursor == "c-4"
    # Each page's next_cursor is passed on.
    assert fake.sync_cursors[TOKEN] == ["c-1", "c-2", "c-3"]


async def test_the_status_is_the_last_pages(fake, plaid):
    queue(
        fake,
        plaid_sync_page(has_more=True, next_cursor="c-2", status="INITIAL_UPDATE_COMPLETE"),
        plaid_sync_page(next_cursor="c-3", status="HISTORICAL_UPDATE_COMPLETE"),
    )
    assert (await plaid.transactions(TOKEN, None)).status == "complete"


async def test_a_mutation_restarts_from_the_cursor_the_call_was_given(fake, plaid):
    queue(
        fake,
        plaid_sync_page(added=[txn("t-1")], has_more=True, next_cursor="c-2"),
        plaid_sync_page(added=[txn("t-2")], has_more=True, next_cursor="c-3"),
        plaid_error(MUTATION),
        plaid_sync_page(added=[txn("t-1b")], has_more=True, next_cursor="c-2b"),
        plaid_sync_page(added=[txn("t-2b")], next_cursor="c-3b"),
    )
    update = await plaid.transactions(TOKEN, "c-1")
    # Not from page two's cursor, and nothing of the abandoned pass is kept.
    assert fake.sync_cursors[TOKEN] == ["c-1", "c-2", "c-3", "c-1", "c-2b"]
    assert [t.external_id for t in update.added] == ["t-1b", "t-2b"]
    assert update.cursor == "c-3b"


async def test_a_mutation_on_the_first_read_restarts_with_no_cursor(fake, plaid):
    queue(
        fake,
        plaid_sync_page(has_more=True, next_cursor="c-2"),
        plaid_error(MUTATION),
        plaid_sync_page(added=[txn()], next_cursor="c-9"),
    )
    update = await plaid.transactions(TOKEN, None)
    assert fake.sync_cursors[TOKEN] == [None, "c-2", None]
    assert len(update.added) == 1


async def test_three_restarts_are_allowed(fake, plaid):
    queue(fake, *[plaid_error(MUTATION)] * 3, plaid_sync_page(next_cursor="c-9"))
    assert (await plaid.transactions(TOKEN, "c-1")).cursor == "c-9"
    assert fake.sync_cursors[TOKEN] == ["c-1"] * 4


async def test_a_fourth_mutation_gives_up_as_unavailable(fake, plaid):
    queue(fake, *[plaid_error(MUTATION)] * 4, plaid_sync_page(next_cursor="never-read"))
    with pytest.raises(ProviderUnavailable) as caught:
        await plaid.transactions(TOKEN, "c-1")
    assert caught.value.code == "transactions_moving"
    assert caught.value.message.endswith(".")
    assert fake.sync_cursors[TOKEN] == ["c-1"] * 4


def more_pages(count: int, *, last_has_more: bool) -> list[dict]:
    pages = [plaid_sync_page(has_more=True, next_cursor=f"c-{n}") for n in range(count - 1)]
    pages.append(plaid_sync_page(has_more=last_has_more, next_cursor=f"c-{count - 1}"))
    return pages


async def test_four_hundred_pages_are_read(fake, plaid):
    queue(fake, *more_pages(400, last_has_more=False))
    update = await plaid.transactions(TOKEN, None)
    assert update.cursor == "c-399"
    assert len(fake.sync_cursors[TOKEN]) == 400


async def test_a_four_hundred_and_first_page_is_refused(fake, plaid):
    queue(fake, *more_pages(400, last_has_more=True), plaid_sync_page(next_cursor="c-400"))
    with pytest.raises(ProviderError) as caught:
        await plaid.transactions(TOKEN, None)
    assert type(caught.value) is ProviderError
    assert caught.value.code == "transactions_too_many"
    assert caught.value.message.endswith(".")
    # Page 401 is never asked for.
    assert len(fake.sync_cursors[TOKEN]) == 400


# --- status ---------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("plaid_status", "expected"),
    [
        ("NOT_READY", "waiting"),
        ("INITIAL_UPDATE_COMPLETE", "recent"),
        ("HISTORICAL_UPDATE_COMPLETE", "complete"),
        ("TRANSACTIONS_UPDATE_STATUS_UNKNOWN", "recent"),
        ("SOMETHING_NEW", "recent"),
        (None, "recent"),
    ],
)
async def test_each_update_status_maps(fake, plaid, plaid_status, expected):
    queue(fake, plaid_sync_page(next_cursor="c-2", status=plaid_status))
    update = await plaid.transactions(TOKEN, "c-1")
    assert (update.status, update.cursor) == (expected, "c-2")


@pytest.mark.parametrize("given", [None, "cursor-stored"])
async def test_not_ready_with_an_empty_cursor_keeps_the_cursor_it_was_given(fake, plaid, given):
    queue(fake, plaid_sync_page(next_cursor="", status="NOT_READY"))
    update = await plaid.transactions(TOKEN, given)
    assert update == TransactionsUpdate(
        added=[], modified=[], removed=[], cursor=given, status="waiting", skipped=0
    )


async def test_an_empty_cursor_whatever_the_status_reads_as_waiting(fake, plaid):
    queue(fake, plaid_sync_page(next_cursor="", status="HISTORICAL_UPDATE_COMPLETE"))
    update = await plaid.transactions(TOKEN, "c-1")
    assert (update.status, update.cursor) == ("waiting", "c-1")


async def test_an_empty_cursor_that_says_more_is_not_followed(fake, plaid):
    """Following it would start the history over from nothing."""
    queue(fake, plaid_sync_page(next_cursor="", has_more=True, status="NOT_READY"))
    update = await plaid.transactions(TOKEN, "c-1")
    assert (update.status, update.cursor) == ("waiting", "c-1")
    assert fake.sync_cursors[TOKEN] == ["c-1"]


# --- entries --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "broken",
    [
        txn(transaction_id=None),
        txn(transaction_id=""),
        txn(transaction_id="   "),
        txn(account_id=None),
        txn(amount=None),
        txn(amount="twelve"),
        txn(amount=True),
        txn(amount=1e10),
        txn(date=None),
        txn(date="not a date"),
        txn(date="2026-02-30"),
        txn(date=20261112),
        "not an entry",
        None,
    ],
)
async def test_an_entry_without_a_usable_id_account_date_or_amount_is_skipped_and_counted(
    fake, plaid, broken
):
    queue(
        fake,
        plaid_sync_page(added=[txn("t-1"), broken], modified=[broken, txn("t-2")]),
    )
    update = await plaid.transactions(TOKEN, None)
    assert [t.external_id for t in update.added] == ["t-1"]
    assert [t.external_id for t in update.modified] == ["t-2"]
    assert update.skipped == 2


async def test_skipped_entries_are_counted_across_pages(fake, plaid):
    queue(
        fake,
        plaid_sync_page(added=[txn(amount=None)], has_more=True, next_cursor="c-2"),
        plaid_sync_page(added=[txn(date=None)], removed=[{"account_id": "acc-1"}]),
    )
    assert (await plaid.transactions(TOKEN, None)).skipped == 3


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (0.1 + 0.2, Decimal("0.30")),
        (12.345000000001, Decimal("12.35")),
        (-1234.5, Decimal("-1234.50")),
        ("7.1", Decimal("7.10")),
        (0, Decimal("0.00")),
        (9999999999.99, Decimal("9999999999.99")),
        # bank_transactions.amount is Numeric(12, 2): the largest it holds is kept, and 10^10
        # (skipped, above) is not.
        (-9999999999.99, Decimal("-9999999999.99")),
    ],
)
async def test_amounts_arrive_as_exact_cents_with_plaids_sign(fake, plaid, raw, expected):
    payload = plaid_sync_page(added=[txn(amount=raw)])
    queue(fake, httpx.Response(200, content=json.dumps(payload).encode()))
    (only,) = (await plaid.transactions(TOKEN, None)).added
    assert only.amount == expected
    assert only.amount.as_tuple().exponent == -2


async def test_a_pending_entry_is_passed_through_with_its_flag(fake, plaid):
    queue(fake, plaid_sync_page(added=[txn("p-1", pending=True), txn("t-1")]))
    added = (await plaid.transactions(TOKEN, None)).added
    assert [(t.external_id, t.pending) for t in added] == [("p-1", True), ("t-1", False)]


@pytest.mark.parametrize("raw", [None, "yes", 1])
async def test_pending_is_true_only_when_plaid_says_true(fake, plaid, raw):
    queue(fake, plaid_sync_page(added=[txn(pending=raw)]))
    (only,) = (await plaid.transactions(TOKEN, None)).added
    assert only.pending is False


async def test_a_null_authorized_date_and_an_unreadable_one_are_none(fake, plaid):
    queue(
        fake,
        plaid_sync_page(
            added=[txn("t-1", authorized_date=None), txn("t-2", authorized_date="soon")]
        ),
    )
    added = (await plaid.transactions(TOKEN, None)).added
    assert [t.authorized_on for t in added] == [None, None]
    assert [t.posted_on for t in added] == [date(2026, 11, 12)] * 2


async def test_a_null_personal_finance_category(fake, plaid):
    queue(
        fake,
        plaid_sync_page(
            added=[
                txn("t-1", personal_finance_category=None),
                txn("t-2", personal_finance_category="FOOD"),
                txn("t-3", personal_finance_category={"primary": "", "detailed": None}),
            ]
        ),
    )
    added = (await plaid.transactions(TOKEN, None)).added
    assert [(t.pfc_primary, t.pfc_detailed) for t in added] == [(None, None)] * 3


@pytest.mark.parametrize(
    ("primary", "detailed"),
    [("INCOME", "INCOME_WAGES"), ("INCOME", "INCOME_SALARY")],
)
async def test_both_vocabularies_pay_codes_pass_through_untouched(fake, plaid, primary, detailed):
    queue(fake, plaid_sync_page(added=[txn(amount=-2500, primary=primary, detailed=detailed)]))
    (only,) = (await plaid.transactions(TOKEN, None)).added
    assert (only.pfc_primary, only.pfc_detailed) == (primary, detailed)
    assert only.amount == Decimal("-2500.00")


async def test_the_currency_is_the_iso_code_else_the_unofficial_one_else_none(fake, plaid):
    queue(
        fake,
        plaid_sync_page(
            added=[
                txn("t-1", currency="CAD"),
                txn("t-2", currency=None, unofficial_currency_code="XYZ"),
                txn("t-3", currency=None),
                txn("t-4", currency="  ", unofficial_currency_code=""),
            ]
        ),
    )
    added = (await plaid.transactions(TOKEN, None)).added
    assert [t.currency for t in added] == ["CAD", "XYZ", None, None]


async def test_text_is_trimmed_and_cut_to_the_columns(fake, plaid):
    queue(
        fake,
        plaid_sync_page(
            added=[
                txn(
                    "  t-1  ",
                    " acc-1 ",
                    name="  " + "N" * 300 + "  ",
                    merchant_name=" " + "M" * 200,
                    primary="P" * 80,
                    detailed="D" * 120,
                    currency="LONGCURRENCY",
                )
            ]
        ),
    )
    (only,) = (await plaid.transactions(TOKEN, None)).added
    assert only.external_id == "t-1" and only.account_external_id == "acc-1"
    assert only.description == "N" * 255
    assert only.merchant == "M" * 160
    assert only.pfc_primary == "P" * 64
    assert only.pfc_detailed == "D" * 96
    assert only.currency == "LONGCURR"


async def test_a_cut_never_leaves_a_trailing_space(fake, plaid):
    queue(fake, plaid_sync_page(added=[txn(name="A" * 254 + " BCD")]))
    (only,) = (await plaid.transactions(TOKEN, None)).added
    assert only.description == "A" * 254


@pytest.mark.parametrize(
    ("name", "merchant", "description", "kept_merchant"),
    [
        ("EXAMPLE CORP PAYROLL", None, "EXAMPLE CORP PAYROLL", None),
        ("", "Example Market", "Example Market", "Example Market"),
        ("   ", "Example Market", "Example Market", "Example Market"),
        (None, "Example Market", "Example Market", "Example Market"),
        (None, None, "Transaction", None),
        ("", "  ", "Transaction", None),
    ],
)
async def test_an_empty_name_falls_back_to_the_merchant_then_to_transaction(
    fake, plaid, name, merchant, description, kept_merchant
):
    queue(fake, plaid_sync_page(added=[txn(name=name, merchant_name=merchant)]))
    (only,) = (await plaid.transactions(TOKEN, None)).added
    assert (only.description, only.merchant) == (description, kept_merchant)


async def test_removed_ids_are_collected_and_unusable_ones_skipped(fake, plaid):
    queue(
        fake,
        plaid_sync_page(
            removed=["r-1", {"transaction_id": " r-2 ", "account_id": "acc-1"}],
            has_more=True,
            next_cursor="c-2",
        ),
        plaid_sync_page(removed=[{"transaction_id": None}, "r-3"]),
    )
    update = await plaid.transactions(TOKEN, None)
    assert update.removed == ["r-1", "r-2", "r-3"]
    assert update.skipped == 1


@pytest.mark.parametrize(
    "payload",
    [
        [],
        {"added": "many", "next_cursor": "c-2", "has_more": False},
        {"added": [], "modified": {}, "next_cursor": "c-2", "has_more": False},
        {"added": [], "removed": "r-1", "next_cursor": "c-2", "has_more": False},
    ],
)
async def test_an_answer_of_the_wrong_shape_is_a_provider_error(fake, plaid, payload):
    queue(fake, httpx.Response(200, json=payload))
    with pytest.raises(ProviderError) as caught:
        await plaid.transactions(TOKEN, None)
    assert type(caught.value) is ProviderError
    assert caught.value.code == "bad_response"


async def test_missing_lists_read_as_empty(fake, plaid):
    queue(
        fake,
        httpx.Response(
            200,
            json={
                "next_cursor": "c-2",
                "has_more": False,
                "transactions_update_status": "INITIAL_UPDATE_COMPLETE",
            },
        ),
    )
    update = await plaid.transactions(TOKEN, None)
    assert update == TransactionsUpdate(
        added=[], modified=[], removed=[], cursor="c-2", status="recent", skipped=0
    )


# --- errors ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("code", sorted(NO_FEED_CODES))
async def test_a_login_that_cannot_share_transactions_is_no_transactions(fake, plaid, code):
    queue(fake, plaid_error(code, display="Something Plaid wrote."))
    with pytest.raises(NoTransactions) as caught:
        await plaid.transactions(TOKEN, None)
    assert caught.value.code == code
    assert caught.value.status == 400
    assert caught.value.message == "This login does not share transactions."
    assert caught.value.__cause__ is None and caught.value.__suppress_context__ is True


async def test_no_transactions_on_a_later_page_is_still_no_transactions(fake, plaid):
    queue(fake, plaid_sync_page(has_more=True, next_cursor="c-2"), plaid_error("NO_ACCOUNTS"))
    with pytest.raises(NoTransactions):
        await plaid.transactions(TOKEN, None)


@pytest.mark.parametrize("code", ["ITEM_LOGIN_REQUIRED", "INVALID_ACCESS_TOKEN", "ITEM_NOT_FOUND"])
async def test_a_login_needing_a_sign_in_is_reconnect_required(fake, plaid, code):
    queue(fake, plaid_error(code))
    with pytest.raises(ReconnectRequired) as caught:
        await plaid.transactions(TOKEN, None)
    assert caught.value.code == code


@pytest.mark.parametrize(
    "answer",
    [
        plaid_error("INSTITUTION_DOWN"),
        plaid_error("RATE_LIMIT_EXCEEDED", status=429),
        httpx.Response(503, text="upstream trouble"),
    ],
)
async def test_a_passing_failure_is_unavailable(fake, plaid, answer):
    queue(fake, answer)
    with pytest.raises(ProviderUnavailable):
        await plaid.transactions(TOKEN, None)


async def test_the_network_failing_is_unavailable(fake, plaid):
    def refuse():
        raise httpx.ConnectError("refused")

    queue(fake, refuse)
    with pytest.raises(ProviderUnavailable) as caught:
        await plaid.transactions(TOKEN, None)
    assert caught.value.code == "unreachable"


async def test_any_other_error_is_a_plain_provider_error(fake, plaid):
    queue(fake, plaid_error("INVALID_FIELD"))
    with pytest.raises(ProviderError) as caught:
        await plaid.transactions(TOKEN, None)
    assert type(caught.value) is ProviderError
    assert caught.value.code == "INVALID_FIELD"


async def test_no_message_carries_a_secret_or_plaids_developer_text(fake, plaid):
    for code in (*sorted(NO_FEED_CODES), "ITEM_LOGIN_REQUIRED", "INVALID_FIELD"):
        queue(fake, plaid_error(code))
        with pytest.raises(ProviderError) as caught:
            await plaid.transactions(TOKEN, None)
        for secret in (TOKEN, SECRET, "developer detail"):
            assert secret not in caught.value.message and secret not in str(caught.value)


async def test_nothing_about_a_transaction_or_a_secret_is_logged(fake, plaid, caplog):
    caplog.set_level(logging.DEBUG)
    queue(
        fake,
        plaid_sync_page(added=[txn(amount=54.17)], has_more=True, next_cursor="c-2"),
        plaid_error(MUTATION),
        plaid_sync_page(added=[txn(amount=54.17), txn(amount=None)]),
    )
    await plaid.transactions(TOKEN, None)
    for secret in (TOKEN, SECRET, "54.17", "EXAMPLE MARKET", "Example Market", "developer"):
        assert secret not in caplog.text


# --- the fake's default ---------------------------------------------------------------------------


async def test_with_nothing_queued_the_fake_answers_one_empty_complete_page(fake, plaid):
    update = await plaid.transactions("access-never-queued", "c-1")
    assert update == TransactionsUpdate(
        added=[], modified=[], removed=[], cursor="cursor-empty", status="complete", skipped=0
    )
    assert fake.sync_cursors["access-never-queued"] == ["c-1"]


async def test_the_fake_falls_back_to_the_default_once_its_queue_is_spent(fake, plaid):
    queue(fake, plaid_sync_page(added=[txn()], next_cursor="c-2"))
    first = await plaid.transactions(TOKEN, None)
    second = await plaid.transactions(TOKEN, first.cursor)
    assert (len(first.added), first.cursor) == (1, "c-2")
    assert (second.added, second.cursor) == ([], "cursor-empty")
    assert fake.sync_cursors[TOKEN] == [None, "c-2"]


# --- the sandbox helper ---------------------------------------------------------------------------

SANDBOX_TXN = {
    "date_transacted": "2026-11-10",
    "date_posted": "2026-11-11",
    "amount": 54.1,
    "description": "EXAMPLE MARKET 0042",
    "iso_currency_code": "USD",
}


async def test_the_sandbox_helper_creates_transactions_in_the_sandbox(fake, monkeypatch):
    configure_plaid(monkeypatch, "sandbox")
    sandbox = factory.plaid_client()
    assert sandbox is not None and sandbox.environment == "sandbox"
    ten = [{**SANDBOX_TXN, "description": f"EXAMPLE ITEM {n}"} for n in range(10)]
    assert await sandbox.sandbox_create_transactions(TOKEN, ten) is None
    (request,) = fake.requests
    assert request.url.host == "sandbox.plaid.com"
    assert request.url.path == "/sandbox/transactions/create"
    assert json.loads(request.content) == {
        "client_id": "test-client-id",
        "secret": "test-sandbox-secret",
        "access_token": TOKEN,
        "transactions": ten,
    }
    assert fake.created_transactions[TOKEN] == [ten]


async def test_the_sandbox_helper_refuses_more_than_ten_without_a_request(fake, monkeypatch):
    configure_plaid(monkeypatch, "sandbox")
    sandbox = factory.plaid_client()
    with pytest.raises(ValueError):
        await sandbox.sandbox_create_transactions(TOKEN, [SANDBOX_TXN] * 11)
    assert fake.requests == []


async def test_the_sandbox_helper_is_refused_outside_the_sandbox(fake, plaid):
    with pytest.raises(ProviderError) as caught:
        await plaid.sandbox_create_transactions(TOKEN, [SANDBOX_TXN])
    assert caught.value.code == "sandbox_only"
    assert fake.requests == []


# --- entries that could not be stored ------------------------------------------------------


async def test_a_nul_in_any_text_is_removed(fake, plaid):
    queue(
        fake,
        plaid_sync_page(
            added=[
                txn(
                    "t-\x001",
                    name="EXAMPLE\x00 MARKET",
                    merchant_name="Example\x00 Market",
                    detailed="FOOD_AND_DRINK_\x00GROCERIES",
                )
            ]
        ),
    )
    (only,) = (await plaid.transactions(TOKEN, None)).added
    assert (only.external_id, only.description, only.merchant, only.pfc_detailed) == (
        "t-1",
        "EXAMPLE MARKET",
        "Example Market",
        "FOOD_AND_DRINK_GROCERIES",
    )


async def test_an_id_that_is_only_nul_or_longer_than_its_column_is_skipped(fake, plaid):
    """bank_transactions.external_id is String(120): a longer id could never be stored, and one
    such entry would fail the whole update every day."""
    queue(
        fake,
        plaid_sync_page(
            added=[txn("t-1"), txn("x" * 121), txn("\x00\x00"), txn("y" * 120)],
        ),
    )
    update = await plaid.transactions(TOKEN, None)
    assert [t.external_id for t in update.added] == ["t-1", "y" * 120]
    assert update.skipped == 2
