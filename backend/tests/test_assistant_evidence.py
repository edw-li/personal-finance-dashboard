"""Verifiable calculations survive provider failures and explicit finding retention."""

import asyncio
import json
import time
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.config import settings
from app.lifecycle.restore import SnapshotError, _rewrite_findings, _validate_allocation_metadata
from app.limit_keys import LIMIT_401K_ELECTIVE, LIMIT_ESPP_423
from app.models import (
    Account,
    AccountBalance,
    AllocationTargetSet,
    AppSetting,
    ContributionLimit,
    EsppOffering,
    LatestPrice,
    MonthlySpending,
    NetWorthSnapshot,
    Person,
    Security,
    User,
)
from app.models.assistant_finding import AssistantFinding
from app.schemas.metrics import MetricEvidence
from app.security import create_access_token
from app.services import assistant_chat, assistant_models, clock
from app.services.assistant_evidence import (
    contribution_pace_bundle,
    mint_bundle,
    month_review_bundle,
    narrative_is_supported,
    qualify,
    validate_receipt,
)
from app.services.assistant_tools import execute_tool
from app.services.metrics import load_spending_metrics
from app.services.month_review import adopt_existing_history, load_review_book
from app.services.snapshot import build_snapshot_zip
from tests.test_assistant_chat_api import (
    _all_events,
    _collect,
    _delta,
    _finish,
    _openai_stream,
    _reasoning,
)
from tests.test_month_review_api import PAST, TODAY, seed
from tests.test_projection_api import _seed_profile
from tests.test_restore_api import UPLOAD, upload

CTX = {"route": "/spending", "search": {"month": str(PAST)}, "view": {}}


@pytest.fixture(autouse=True)
def wire(monkeypatch, engine):
    monkeypatch.setattr(clock, "product_today", lambda: TODAY)
    monkeypatch.setattr(
        assistant_chat, "SESSION_FACTORY", async_sessionmaker(engine, expire_on_commit=False)
    )
    monkeypatch.setattr(settings, "nvidia_api_key", "nvapi-test")
    monkeypatch.setattr(assistant_chat, "RETRY_DELAY_SECONDS", 0)
    monkeypatch.setattr(
        assistant_models,
        "_catalog_cache",
        (
            time.time(),
            True,
            frozenset(model.catalog_id for model in assistant_models.REGISTRY),
        ),
    )


async def seed_history(db):
    await seed(db, (date(2026, 7, 1), PAST))
    await adopt_existing_history(db, TODAY)
    await db.commit()


def stream(**kwargs):
    return assistant_chat.stream_chat(
        model_key="kimi-k3",
        messages=[{"role": "user", "content": "Month in review"}],
        context=CTX,
        intent="month_review",
        **kwargs,
    )


async def test_computed_summary_matches_page_metrics_before_missing_provider_key(db, monkeypatch):
    await seed_history(db)
    monkeypatch.setattr(settings, "nvidia_api_key", None)
    events = _all_events(await _collect(stream()))
    kinds = [kind for kind, _ in events]
    assert kinds.index("computed_summary") < kinds.index("error")
    computed = next(payload for kind, payload in events if kind == "computed_summary")
    page = await load_spending_metrics(db, PAST)
    calculated = {row["label"]: row["value"] for row in computed["metrics"]}
    assert calculated[page.comparison.label] == str(page.comparison.value)
    assert calculated["Living spending"] == "100.00"
    assert calculated["Cash saved"] == "900.00"
    assert computed["month"] == str(PAST)


async def test_standard_review_uses_completed_month_while_selection_honors_captured_period(
    db, monkeypatch
):
    await seed(db, (PAST, TODAY.replace(day=1)))
    await adopt_existing_history(db, TODAY)
    await db.commit()
    monkeypatch.setattr(settings, "nvidia_api_key", None)
    context = {"route": "/spending", "search": {"month": "2026-09-01"}, "view": {}}
    for intent, expected in (("month_review", str(PAST)), ("selection", "2026-09-01")):
        events = _all_events(
            await _collect(
                assistant_chat.stream_chat(
                    model_key="kimi-k3",
                    messages=[{"role": "user", "content": "Review this month"}],
                    context=context,
                    intent=intent,
                )
            )
        )
        summary = next(payload for kind, payload in events if kind == "computed_summary")
        assert summary["month"] == expected
        assert events[-1][0] == "error"  # the useful calculation survives the absent key


async def test_spending_changes_preset_computes_adjacent_deltas_without_provider(db, monkeypatch):
    await seed_history(db)
    monkeypatch.setattr(settings, "nvidia_api_key", None)
    events = _all_events(
        await _collect(
            assistant_chat.stream_chat(
                model_key="kimi-k3",
                messages=[{"role": "user", "content": "Spending changes"}],
                context=CTX,
                intent="spending_changes",
            )
        )
    )
    bundle = next(payload for kind, payload in events if kind == "computed_summary")
    assert bundle["title"] == "August 2026 spending changes"
    change = next(
        metric for metric in bundle["metrics"] if metric["id"].startswith("category_change_")
    )
    assert change["value"] == "0.00"
    assert f"[[metric:{change['id']}]]" in bundle["summary_text"]
    assert events[-1][1]["kind"] == "bad_key"


async def test_contribution_pace_preset_matches_paycheck_and_metric_tool_for_selected_person(
    auth_client, db, monkeypatch
):
    primary = Person(name="Primary", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([primary, partner])
    await db.commit()
    await _seed_profile(
        db, primary, effective_date=date(2026, 1, 1), annual_salary=Decimal("90000")
    )
    profile = await _seed_profile(
        db,
        partner,
        effective_date=date(2026, 1, 1),
        annual_salary=Decimal("120000"),
        trad_401k_pct=Decimal("0.10"),
    )
    db.add(ContributionLimit(year=2026, key=LIMIT_401K_ELECTIVE, value=Decimal("25000")))
    await db.commit()
    # A real GET reloads Numeric defaults as Decimals; this shared fixture session still
    # holds the writer's Python integer defaults until refreshed.
    await db.refresh(profile)
    page = (
        await auth_client.get(
            "/api/v1/paycheck/breakdown", params={"person_id": partner.id, "profile_id": profile.id}
        )
    ).json()
    assert page["profile"]["id"] == profile.id
    context = {"route": "/paycheck", "search": {"owner": str(partner.id)}, "view": {}}
    bundle = await contribution_pace_bundle(db, context, None)
    row = next(item for item in page["pace"] if item["key"] == LIMIT_401K_ELECTIVE)
    projected = next(
        metric for metric in bundle.metrics if f"_{row['key']}_projected_" in metric.id
    )
    assert str(projected.value) == row["annualized"]
    assert projected.scope == f"person:{partner.id}"
    assert (
        f"owner={partner.id}" in projected.source_link
        and "section=summary" in projected.source_link
    )
    target = next(metric for metric in bundle.metrics if f"_{row['key']}_to_cap_rate_" in metric.id)
    assert str(target.value) == row["to_cap_rate"]
    assert target.display_precision == 7
    absent_limits = [
        metric for metric in bundle.metrics if "_limit_" in metric.id and metric.value is None
    ]
    assert absent_limits and all(metric.completeness == "unavailable" for metric in absent_limits)
    tool = await execute_tool(
        db, "get_metrics", {"topic": "contribution_pace", "person": partner.id}
    )
    assert tool["metrics"] == [
        metric.model_dump(mode="json", by_alias=True) for metric in bundle.metrics
    ]
    monkeypatch.setattr(settings, "nvidia_api_key", None)
    events = _all_events(
        await _collect(
            assistant_chat.stream_chat(
                model_key="kimi-k3",
                messages=[{"role": "user", "content": "Contribution pace"}],
                context=context,
                intent="contribution_pace",
            )
        )
    )
    assert any(kind == "computed_summary" for kind, _ in events)
    assert events[-1][1]["kind"] == "bad_key"


async def test_the_practical_espp_cap_says_which_price_it_assumed(db):
    """2026-12-06 spec §8: the cap's definition names its assumption, today's price when a
    quote and the covering offering are both on file, else a price that holds above the
    subscription price. Invented: 192,000 at 10 %, a 25,000 cap, the default 15 % discount;
    TODAY (2026-09-12) is in September, so the window is the 2027 purchases."""
    person = Person(name="Primary", is_primary=True)
    db.add(person)
    db.add(ContributionLimit(year=2026, key=LIMIT_ESPP_423, value=Decimal("25000")))
    await db.commit()
    profile = await _seed_profile(
        db,
        person,
        effective_date=date(2020, 1, 1),
        annual_salary=Decimal("192000"),
        espp_pct=Decimal("0.10"),
    )
    # The shared session still holds the writer's Python int defaults until refreshed.
    await db.refresh(profile)
    context = {"route": "/paycheck", "search": {}, "view": {}}

    async def practical_cap():
        bundle = await contribution_pace_bundle(db, context, None)
        # Qualified ids carry a window-and-digest suffix: match the stem, like the test above.
        return next(m for m in bundle.metrics if "_limit_espp_423_soft_limit_" in m.id)

    held = await practical_cap()
    assert held.value == Decimal("21250.00")  # 25,000 x 0.85
    assert "while the price stays above your subscription price" in held.definition

    security = Security(ticker="ACME", name="Acme Corp", holding_type="stock")
    db.add(security)
    await db.flush()
    db.add(AppSetting(key="espp_ticker", value={"value": "ACME"}))
    db.add(
        LatestPrice(
            security_id=security.id,
            price=Decimal("30.0000"),
            quoted_at=datetime(2026, 9, 11, 20, 0, tzinfo=UTC),
            source="yfinance",
        )
    )
    db.add(EsppOffering(offering_start=date(2026, 9, 1), subscription_price=Decimal("40.00000")))
    await db.commit()
    priced = await practical_cap()
    assert priced.value == Decimal("15937.50")  # 625 shares at ceil2(0.85 x 30.00) = 25.50
    assert "at today's price" in priced.definition


async def test_missing_pace_inputs_still_have_a_summary_and_reject_invented_narrative(
    db, monkeypatch
):
    monkeypatch.setattr(
        assistant_models,
        "TRANSPORT_OVERRIDE",
        httpx.MockTransport(
            lambda _: httpx.Response(
                200, text=_openai_stream([_delta("Contribute $2026 each month."), _finish()])
            )
        ),
    )
    events = _all_events(
        await _collect(
            assistant_chat.stream_chat(
                model_key="kimi-k3",
                messages=[{"role": "user", "content": "Contribution pace"}],
                context={"route": "/paycheck", "search": {}, "view": {}},
                intent="contribution_pace",
            )
        )
    )
    computed = next(payload for kind, payload in events if kind == "computed_summary")
    assert computed["metrics"] == [] and "unavailable" in computed["summary_text"]
    assert not any("$2026" in payload["text"] for kind, payload in events if kind == "token")
    assert any(
        kind == "notice" and payload.get("kind") == "evidence_fallback" for kind, payload in events
    )


async def test_invented_average_is_never_forwarded_as_verified_narrative(db, monkeypatch):
    await seed_history(db)

    def responder(_request):
        return httpx.Response(
            200,
            text=_openai_stream(
                [
                    _delta("Your average was $5,576.42 and savings were 72%."),
                    _finish(),
                ]
            ),
        )

    monkeypatch.setattr(assistant_models, "TRANSPORT_OVERRIDE", httpx.MockTransport(responder))
    events = _all_events(await _collect(stream()))
    text = "".join(payload["text"] for kind, payload in events if kind == "token")
    assert "5,576.42" not in text
    assert "72%" not in text
    assert any(
        payload.get("kind") == "evidence_fallback" for kind, payload in events if kind == "notice"
    )
    assert events[-1][0] == "done"


async def test_valid_reference_uses_exact_server_evidence_and_context_is_captured(db, monkeypatch):
    await seed_history(db)
    context = {"route": "/spending", "search": {"month": str(PAST)}, "view": {}}

    def responder(request):
        body = json.loads(request.content)
        prompt = body["messages"][0]["content"]
        computed = json.loads(prompt.split("CONTEXT:\n", 1)[1])["computed_review"]
        metric = next(item for item in computed["metrics"] if item["label"] == "Living spending")
        return httpx.Response(
            200,
            text=_openai_stream(
                [
                    _delta(f"Living spending was [[metric:{metric['id']}]]."),
                    _finish(),
                ]
            ),
        )

    monkeypatch.setattr(assistant_models, "TRANSPORT_OVERRIDE", httpx.MockTransport(responder))
    generator = assistant_chat.stream_chat(
        model_key="kimi-k3",
        messages=[{"role": "user", "content": "Month in review"}],
        context=context,
        intent="month_review",
        user_id=1,
    )
    first = await anext(generator)
    context["search"]["month"] = "2026-01-01"
    events = _all_events([first, *await _collect(generator)])
    evidence = next(payload for kind, payload in events if kind == "computed_summary")
    assert evidence["context"]["search"]["month"] == str(PAST)
    assert not any(
        payload.get("kind") == "evidence_fallback" for kind, payload in events if kind == "notice"
    )
    text = "".join(payload["text"] for kind, payload in events if kind == "token")
    assert "[[metric:living_spending_" in text


def test_reference_validation_rejects_unknown_ids_and_non_receipt_values():
    metric = qualify(
        MetricEvidence(
            id="living",
            label="Living",
            definition="Living spending",
            value=Decimal("100"),
            completeness="complete",
            source_link="/spending?month=2026-08-01",
            source_label="Spending",
            as_of=PAST,
        )
    )
    assert narrative_is_supported(f"Living: [[metric:{metric.id}]].", [metric])
    assert not narrative_is_supported("Living: [[metric:invented]].", [metric])
    assert not narrative_is_supported("Living was 100 dollars.", [metric])
    assert not narrative_is_supported("Living was $99.", [metric])
    assert not narrative_is_supported("[[metric:broken space]]", [metric])


def test_exact_election_precision_survives_evidence_serialization():
    metric = MetricEvidence(
        id="pace_2_elective_to_cap_rate",
        label="Total elective rate to reach the cap",
        definition="Floored payroll election",
        value=Decimal("0.173925246"),
        unit="ratio",
        display_precision=7,
        completeness="mixed",
        source_link="/paycheck?owner=2&section=summary",
        source_label="Paycheck",
    )
    wire = metric.model_dump(mode="json")
    assert wire["display_precision"] == 7
    assert wire["value"] == "0.173925246"
    assert MetricEvidence.model_validate(wire).display_precision == 7
    for invalid in (-1, 10, True, 1.5):
        with pytest.raises(ValidationError):
            MetricEvidence.model_validate({**wire, "display_precision": invalid})


# The model-silence window the timing tests below patch in for the production 25 s. Their old
# 0.03-0.13 s windows were two to eight ticks of a 15.6 ms loop clock (Python 3.12 on Windows
# reads time.monotonic from GetTickCount64), and asyncio runs a timer up to one tick early
# whenever the loop is busy — a streaming conversation always is: a nominal 0.03 s wait_for
# measured 1-12 ms of real time there. The first frame then missed its allowance on a loaded
# box and the rung took the OTHER branch (2026-09-23 test speed-up plan, Task 4). Half a
# second is ~32 ticks and far above the first-output latency measured under load.
SILENCE = 0.5


class QuietStream(httpx.AsyncByteStream):
    def __init__(self, *, text_first=False, reasoning=False):
        self.closed = False
        self.text_first = text_first
        self.reasoning = reasoning

    async def __aiter__(self):
        if self.text_first:
            yield f"data: {json.dumps(_delta('partial'))}\n\n".encode()
        if self.reasoning:
            while True:
                await asyncio.sleep(0.005)
                yield f"data: {json.dumps(_reasoning('thinking'))}\n\n".encode()
        await asyncio.sleep(30)
        yield b"data: [DONE]\n\n"

    async def aclose(self):
        self.closed = True


@pytest.mark.parametrize("reasoning", [False, True])
async def test_silence_bound_covers_headers_and_reasoning_and_skips_same_rung(
    db, monkeypatch, reasoning
):
    attempts = []
    quiet = QuietStream(reasoning=reasoning)

    async def responder(request):
        model = json.loads(request.content)["model"]
        attempts.append(model)
        if model == "moonshotai/kimi-k3":
            if not reasoning:
                await asyncio.sleep(30)  # waiting for response headers is also bounded
            return httpx.Response(200, stream=quiet)
        return httpx.Response(200, text=_openai_stream([_delta("fallback"), _finish()]))

    # The primary never speaks (30 s of silence >> SILENCE); the fallback's first frame must
    # land inside ITS allowance, which a loaded box could not always do within 0.04 s.
    monkeypatch.setattr(assistant_chat, "MODEL_SILENCE_SECONDS", SILENCE)
    monkeypatch.setattr(assistant_models, "TRANSPORT_OVERRIDE", httpx.MockTransport(responder))
    events = _all_events(
        await _collect(
            assistant_chat.stream_chat(
                model_key="kimi-k3",
                messages=[{"role": "user", "content": "hi"}],
                context=CTX,
            )
        )
    )
    assert attempts.count("moonshotai/kimi-k3") == 1
    # ...and not even a retry that never reached the wire: the silent rung's allowance is spent,
    # so a same-rung retry would usually go silent again before sending anything (the count
    # above only sees one that did). A retry always announces itself first.
    assert not any(
        kind == "status" and payload["text"].startswith("Retrying") for kind, payload in events
    )
    assert attempts[-1] == "deepseek-ai/deepseek-v4-pro-0813"
    assert any(kind == "token" and payload["text"] == "fallback" for kind, payload in events)
    if reasoning:
        assert quiet.closed


async def test_silent_gap_after_partial_output_stops_without_concatenated_fallback(monkeypatch):
    quiet = QuietStream(text_first=True)
    attempts = []

    def responder(request):
        attempts.append(json.loads(request.content)["model"])
        return httpx.Response(200, stream=quiet)

    # The window is ALSO the first-output allowance, armed before the request: `partial` must
    # arrive inside it (else the rung reads as silent and fails over — the other branch), and
    # the 30 s gap after it must outlast it. A loaded box missed the 0.03 s allowance.
    monkeypatch.setattr(assistant_chat, "MODEL_SILENCE_SECONDS", SILENCE)
    monkeypatch.setattr(assistant_models, "TRANSPORT_OVERRIDE", httpx.MockTransport(responder))
    events = _all_events(
        await _collect(
            assistant_chat.stream_chat(
                model_key="kimi-k3",
                messages=[{"role": "user", "content": "hi"}],
                context=CTX,
            )
        )
    )
    assert len(attempts) == 1
    assert not any(kind == "notice" for kind, _ in events)
    assert any(kind == "token" and payload["text"] == "partial" for kind, payload in events)
    assert events[-1][0] == "error"
    assert quiet.closed


async def test_transient_retry_keeps_the_same_first_output_allowance(monkeypatch):
    primary_attempts = 0
    # max(first, second) < allowance < first + second. first < allowance: the 503 lands inside
    # the allowance, so the rung retries. first + second > allowance: under the SAME allowance
    # the retry's token is late, so the rung fails over. second < allowance: under a FRESH
    # allowance per attempt (the regression this test exists for) that token would have been
    # in time — without it the test cannot tell the two apart. Every gap is 0.2-0.4 s, 13-25
    # ticks of this box's 15.6 ms loop clock (the old ones were 0.04-0.05 s, under three).
    first, allowance, second = 0.4, 0.8, 0.6
    assert max(first, second) < allowance < first + second

    async def responder(request):
        nonlocal primary_attempts
        if json.loads(request.content)["model"] == "moonshotai/kimi-k3":
            primary_attempts += 1
            if primary_attempts == 1:
                await asyncio.sleep(first)
                return httpx.Response(503, text="temporary failure")
            await asyncio.sleep(second)
            return httpx.Response(200, text=_openai_stream([_delta("too late"), _finish()]))
        return httpx.Response(200, text=_openai_stream([_delta("fallback"), _finish()]))

    monkeypatch.setattr(assistant_chat, "MODEL_SILENCE_SECONDS", allowance)
    monkeypatch.setattr(assistant_models, "TRANSPORT_OVERRIDE", httpx.MockTransport(responder))
    events = _all_events(
        await _collect(
            assistant_chat.stream_chat(
                model_key="kimi-k3",
                messages=[{"role": "user", "content": "hi"}],
                context=CTX,
            )
        )
    )
    assert primary_attempts == 2
    assert [payload["text"] for kind, payload in events if kind == "token"] == ["fallback"]


async def test_total_budget_includes_context_loading(monkeypatch):
    """The request budget covers the context build: a build that outlives it is cancelled and
    the stream ends with the time-budget error.

    What runs BEFORE the build must fit well inside the budget: a session and the app_settings
    read that resolves the key — this file's `wire` fixture's "nvapi-test" (no override row, no
    .env involved; CI has none). On a cold process that read is the run's first ORM query
    (~15-30 ms of mapper configuration and compilation), which alone outlasted the old 0.03 s
    budget: the budget then cancelled the QUERY, the build never began, and `cancelled` stayed
    unset — failing every time the test ran alone. So the read is warmed first, the budget is
    half a second (~32 ticks of this box's 15.6 ms loop clock), and `started` makes a box too
    slow even for that fail as exactly that."""
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def slow_context(*args, **kwargs):
        started.set()
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            cancelled.set()  # cancelled by the budget, not merely finished
            raise

    async with assistant_chat.SESSION_FACTORY() as db:
        assert await assistant_models.resolve_api_key(db) == ("nvapi-test", "env")
    monkeypatch.setattr(assistant_chat, "build_context", slow_context)
    monkeypatch.setattr(assistant_chat, "TOTAL_BUDGET_SECONDS", 0.5)
    events = _all_events(
        await _collect(
            assistant_chat.stream_chat(
                model_key="kimi-k3",
                messages=[{"role": "user", "content": "hi"}],
                context=CTX,
            )
        )
    )
    assert started.is_set(), "the budget ran out before the context build began"
    assert events[-1][0] == "error"
    assert "time budget" in events[-1][1]["message"]
    assert cancelled.is_set()


async def test_stop_cancels_provider_and_closes_stream(monkeypatch):
    """Stop mid-answer (closing the keepalive-wrapped SSE body) closes the provider's stream.

    The 2 s wait is a hang guard for what this test is about: the stream starting and the
    provider's first reasoning frame. Nothing slower may run inside it, and CTX's /spending
    context build did: ~100-250 ms on a quiet box, but 0.7-6 s on this 12-thread box under
    CPU load (16 busy processes; 2026-09-24 integration record), which timed the wait out in
    about 2 runs of 9 — no connection or DNS lookup happened inside the wait. The build is
    stubbed (its own tests cover it), and the app_settings read that resolves the key is
    warmed first: on a cold process it is the run's first ORM query, ~25 ms quiet and ~400 ms
    under that load. What is left took 51-59 ms median and 214 ms worst in one warm process
    under the same load, and 50-268 ms in cold runs under a heavier one — the wait is 2 s."""
    quiet = QuietStream(reasoning=True)

    async def no_context(*args, **kwargs):
        return {}

    async with assistant_chat.SESSION_FACTORY() as db:
        assert await assistant_models.resolve_api_key(db) == ("nvapi-test", "env")
    monkeypatch.setattr(assistant_chat, "build_context", no_context)
    monkeypatch.setattr(
        assistant_models,
        "TRANSPORT_OVERRIDE",
        httpx.MockTransport(lambda _: httpx.Response(200, stream=quiet)),
    )
    source = assistant_chat._with_keepalive(
        assistant_chat.stream_chat(
            model_key="kimi-k3",
            messages=[{"role": "user", "content": "hi"}],
            context=CTX,
        ),
        interval=0.01,
    )

    async def consume():
        async for frame in source:
            if "event: thinking" in frame:
                return

    await asyncio.wait_for(consume(), 2)
    await source.aclose()
    assert quiet.closed


async def _month_story(db, user_id, sep_recorded):
    """August's story on Sep 12 (2026-09-23 spec §T10): its spending sits beside ITS change —
    the Aug 1 balances to the Sep 1 balances — not beside the change INTO August. Jul and Aug
    at $5,000 recorded on their 1sts; Sep 1 at $5,600 recorded on `sep_recorded` (None: no Sep
    1 balances yet)."""
    await seed(db, (date(2026, 7, 1), PAST))
    if sep_recorded is not None:
        account = (await db.execute(select(Account))).scalar_one()
        snapshot = NetWorthSnapshot(month=date(2026, 9, 1), recorded_on=sep_recorded)
        db.add(snapshot)
        await db.flush()
        db.add(
            AccountBalance(snapshot_id=snapshot.id, account_id=account.id, balance=Decimal("5600"))
        )
    await adopt_existing_history(db, TODAY)
    await db.commit()
    bundle = await month_review_bundle(db, CTX, user_id, month=PAST)
    return {
        metric.id.rsplit("_", 3)[0]: metric
        for metric in bundle.metrics
        if metric.id.startswith("net_worth")
    }


async def test_month_story_pairs_the_month_with_its_own_net_worth_change(db, seeded_user):
    metrics = await _month_story(db, seeded_user.id, date(2026, 9, 1))
    balances, change = metrics["net_worth"], metrics["net_worth_change"]
    assert (balances.value, balances.as_of, balances.completeness) == (
        Decimal("5000.00"),
        PAST,
        "complete",
    )
    assert balances.label == "Net worth — Aug 1 balances"
    assert "the Aug 1 balances (recorded Aug 1)" in balances.definition
    assert (change.value, change.completeness, change.as_of) == (
        Decimal("600.00"),
        "complete",
        date(2026, 9, 1),
    )
    assert change.label == "August's net-worth change"
    assert change.definition.startswith("August: balances Aug 1 → Sep 1.")
    assert change.definition_version == "net-worth-v2"
    assert change.window is not None
    assert (change.window.from_month, change.window.to_month, change.window.included) == (
        PAST,
        date(2026, 9, 1),
        [PAST, date(2026, 9, 1)],
    )
    assert change.source_link == "/net-worth?month=2026-09-01"


async def test_month_story_with_next_balances_recorded_early_is_provisional(db, seeded_user):
    change = (await _month_story(db, seeded_user.id, date(2026, 8, 28)))["net_worth_change"]
    assert (change.value, change.completeness, change.as_of) == (
        Decimal("600.00"),
        "provisional",
        date(2026, 8, 28),
    )
    assert change.definition.endswith(
        "The Sep 1 balances were recorded early, on Aug 28, and are provisional."
    )


async def test_month_story_without_next_balances_is_unavailable(db, seeded_user):
    change = (await _month_story(db, seeded_user.id, None))["net_worth_change"]
    assert (change.value, change.completeness, change.as_of) == (None, "unavailable", None)
    assert change.definition == "Sep 1 balances not recorded yet."
    assert change.window is not None and change.window.included == [PAST]
    assert change.source_link == "/net-worth?month=2026-08-01"


async def test_saved_finding_is_owner_scoped_and_immutable(auth_client, db, seeded_user):
    await seed_history(db)
    bundle = await month_review_bundle(db, CTX, seeded_user.id, month=PAST)
    payload = {
        "title": bundle.title,
        "content": bundle.summary_text,
        "model_used": "kimi-k3",
        "context": bundle.context,
        "evidence": [metric.model_dump(mode="json", by_alias=True) for metric in bundle.metrics],
        "evidence_as_of": bundle.as_of.isoformat(),
        "receipt": bundle.receipt,
    }
    created = await auth_client.post("/api/v1/assistant/findings", json=payload)
    assert created.status_code == 201, created.text
    saved = created.json()
    await db.execute(update(MonthlySpending).values(amount=Decimal("999")))
    await db.commit()
    reopened = (await auth_client.get(f"/api/v1/assistant/findings/{saved['id']}")).json()
    assert reopened["evidence"] == saved["evidence"]
    assert reopened["evidence_as_of"] == saved["evidence_as_of"]
    other = User(email="other@example.com", password_hash="unused")
    db.add(other)
    await db.commit()
    auth_client.headers["Authorization"] = f"Bearer {create_access_token(other.id, 0)}"
    assert (await auth_client.get("/api/v1/assistant/findings")).json() == []
    assert (await auth_client.get(f"/api/v1/assistant/findings/{saved['id']}")).status_code == 404
    assert (
        await auth_client.delete(f"/api/v1/assistant/findings/{saved['id']}")
    ).status_code == 404
    assert (await auth_client.post("/api/v1/assistant/findings", json=payload)).status_code == 422


async def test_receipt_rejects_forged_values_links_scope_and_expiry(db, seeded_user):
    await seed_history(db)
    bundle = await month_review_bundle(db, CTX, seeded_user.id, month=PAST)
    validate_receipt(bundle.receipt, bundle.metrics, bundle.context, bundle.as_of, seeded_user.id)
    for updates in ({"value": Decimal("999")}, {"source_link": "https://evil.example"}):
        forged = [bundle.metrics[0].model_copy(update=updates), *bundle.metrics[1:]]
        with pytest.raises(Exception) as error:
            validate_receipt(bundle.receipt, forged, bundle.context, bundle.as_of, seeded_user.id)
        assert error.value.status_code == 422
    with pytest.raises(Exception) as error:
        validate_receipt(
            bundle.receipt, bundle.metrics, {"route": "/taxes"}, bundle.as_of, seeded_user.id
        )
    assert error.value.status_code == 422
    old = mint_bundle(
        title="Old",
        month=PAST,
        summary_text="",
        metrics=bundle.metrics,
        context=CTX,
        user_id=seeded_user.id,
        as_of=datetime.now(UTC) - timedelta(days=8),
    )
    with pytest.raises(Exception) as error:
        validate_receipt(old.receipt, old.metrics, old.context, old.as_of, seeded_user.id)
    assert "expired" in error.value.detail


async def test_restore_remaps_findings_without_recomputing_evidence(db, seeded_user):
    await seed_history(db)
    bundle = await month_review_bundle(db, CTX, seeded_user.id, month=PAST)
    row = {
        "id": 8,
        "user_id": 99,
        "title": bundle.title,
        "content": bundle.summary_text,
        "model_used": None,
        "context": CTX,
        "evidence": [metric.model_dump(mode="json", by_alias=True) for metric in bundle.metrics],
        "evidence_as_of": bundle.as_of,
        "created_at": bundle.as_of,
    }
    rewritten = _rewrite_findings([row], seeded_user.id, [])
    assert rewritten[0]["user_id"] == seeded_user.id
    assert rewritten[0]["evidence"] == row["evidence"]
    assert rewritten[0]["evidence_as_of"] == row["evidence_as_of"]
    assert _rewrite_findings([row], None, []) == []
    assert (await db.execute(select(AssistantFinding))).scalars().all() == []  # validation only


async def test_snapshot_roundtrip_keeps_reviews_targets_and_dated_findings(
    auth_client, db, seeded_user
):
    await seed_history(db)
    bundle = await month_review_bundle(db, CTX, seeded_user.id, month=PAST)
    other = User(email="export-owner@example.com", password_hash="unused")
    db.add(other)
    await db.flush()
    finding = AssistantFinding(
        user_id=other.id,
        title=bundle.title,
        content=bundle.summary_text,
        context=CTX,
        evidence=[metric.model_dump(mode="json", by_alias=True) for metric in bundle.metrics],
        evidence_as_of=bundle.as_of,
    )
    targets = [{"key": "equity", "target_pct": "100", "tolerance_pp": "5"}]
    db.add_all(
        [
            finding,
            AllocationTargetSet(
                scope_key="household",
                dimension="asset_class",
                state="active",
                targets=targets,
                updated_at=bundle.as_of,
            ),
        ]
    )
    await db.commit()
    original_revision = (await load_review_book(db)).months[PAST].input_revision
    snapshot = await build_snapshot_zip(db)
    await db.execute(update(MonthlySpending).values(amount=Decimal("999")))
    await db.commit()
    response = await auth_client.post(f"{UPLOAD}?dry_run=false", files=upload(snapshot.payload))
    assert response.status_code == 200, response.text
    assert response.json()["applied"]
    reviewed = (await load_review_book(db)).months[PAST]
    assert reviewed.input_revision == original_revision
    assert reviewed.state == "unreviewed_history" and reviewed.legacy_eligible
    saved = (await auth_client.get("/api/v1/assistant/findings")).json()
    assert len(saved) == 1
    assert saved[0]["evidence"] == finding.evidence
    assert datetime.fromisoformat(saved[0]["evidence_as_of"]) == bundle.as_of
    assert (await db.execute(select(AllocationTargetSet.targets))).scalar_one() == targets


def test_restore_rejects_invalid_target_totals_owners_and_fund_industries():
    base = {
        "state": "active",
        "dimension": "asset_class",
        "scope_key": "household",
        "targets": [{"key": "equity", "target_pct": "100", "tolerance_pp": "5"}],
    }
    _validate_allocation_metadata({"allocation_target_sets": [base]})
    with pytest.raises(SnapshotError):
        _validate_allocation_metadata(
            {
                "allocation_target_sets": [
                    {**base, "targets": [{"key": "equity", "target_pct": "80"}]}
                ]
            }
        )
    with pytest.raises(SnapshotError):
        _validate_allocation_metadata(
            {"allocation_target_sets": [{**base, "scope_key": "person:9"}], "people": [{"id": 1}]}
        )
    with pytest.raises(SnapshotError):
        _validate_allocation_metadata(
            {"securities": [{"holding_type": "etf", "allocation_industry": "Technology"}]}
        )
