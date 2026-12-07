"""Context assembly (spec §6): compact JSON bundles from the EXISTING route functions,
mirroring exactly what the user's screen shows. Imports api modules from a service —
a deliberate, acyclic reverse edge (api.assistant imports THIS module; the imported api
modules do not import it back).

Every section is fenced: a failing builder degrades to {"error": "section unavailable"}
(GET-never-rejects law) — the assistant then says that section is missing instead of
the endpoint 500ing."""

import json
import logging
import re
from collections.abc import Awaitable, Callable
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Person
from app.services import clock

logger = logging.getLogger(__name__)

CONTEXT_CHAR_CAP = 50_000
# First pass serializes this many trailing months of series data; if the payload still
# busts the cap, one retry at the tight window sets {"truncated": true}.
MONTHS_WINDOW = 24
MONTHS_WINDOW_TIGHT = 12
UP_NEXT_DAYS = 60
# How the model reads the `living` rows the overview and calendar sections carry (2026-09-23
# spec §B2): the pages' own estimate, one row per month, never a figure of the model's own.
LIVING_NOTE = (
    "Estimated day-to-day living spending per month: basis 'budget' = the living budgets in "
    "force; 'average' = the Spending page's previous-12-months living average. A month absent "
    "from the list has no estimate, which is not zero."
)
# How the model reads the projection's path figures (2026-09-24 review minor 9): the payload keeps
# its keys, and "p10" is the optimistic edge of the reach dates but the pessimistic edge of the
# depletion months — so the section says each the page's way.
PATHS_NOTE = (
    "Speak of simulated paths as the page does. fi_month_p10 is the optimistic edge: 1 in 10 "
    "paths reach FI by then; fi_month_p50 is the headline FI date (half of paths); fi_month_p90 "
    "is the late edge (9 in 10 paths by then). money_lasts.lasts_until_p10 is the pessimistic "
    "edge: in 9 of 10 paths the money lasts at least until then. Never say p10, p50 or p90."
)
# The knobs a Projection URL can carry — the page's own vocabulary
# (src/components/projection/projectionScenario.ts KNOBS) and the router's. Seven decode as
# Decimals; `years` and `plan_until` are integers and `vests` a 0/1 flag, each decoded beside
# them (2026-09-23 spec §R10).
PROJECTION_KNOBS = (
    "annual_return",
    "annual_spend",
    "contribution_growth",
    "inflation",
    "monthly_contribution",
    "plan_until",
    "swr",
    "vests",
    "volatility",
    "years",
)
_DECIMAL_KNOBS = frozenset(PROJECTION_KNOBS) - {"plan_until", "vests", "years"}


def jsonable(value: Any) -> Any:
    """Decimal → plain string (the wire's own spelling), dates → ISO, models → dicts."""
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, datetime | date):
        return value.isoformat()
    if isinstance(value, BaseModel):
        return jsonable(value.model_dump())
    if isinstance(value, dict):
        return {str(k): jsonable(v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [jsonable(v) for v in value]
    return value


def _tail(values: list, window: int) -> list:
    return values[-window:] if window > 0 else values


def _decimate(values: list, step: int = 12) -> list:
    """Month-grain → year-grain, ALWAYS keeping the terminal point.

    A bare `values[::step]` lands on the last element only when `len(values) % step == 1`;
    any other horizon length silently drops it, and the final value is the one the model
    is most often asked about ("where do I end up in 30 years?")."""
    if len(values) <= 1:
        return list(values)
    indices = list(range(0, len(values), step))
    if indices[-1] != len(values) - 1:
        indices.append(len(values) - 1)
    return [values[index] for index in indices]


def _view_owner(view: dict) -> str | None:
    raw = view.get("owner")
    return str(raw) if raw not in (None, "", "null") else None


def _selected_id(context: dict, key: str) -> int | None:
    """A selected database ID follows the live page first, then its URL."""
    from app.services.ownership import INT32_MAX

    view = context.get("view") or {}
    # Explicit null means the page has not adopted a URL profile, or selected its default.
    # A stale query parameter must not override that live state during an owner switch.
    raw = view[key] if key in view else (context.get("search") or {}).get(key)
    if not isinstance(raw, (str, int)) or isinstance(raw, bool):
        return None
    value = str(raw)
    if not value.isascii() or not value.isdecimal() or len(value) > 10:
        return None
    selected = int(value)
    return selected if 1 <= selected <= INT32_MAX else None


# The shell writes the viewed month as `month=YYYY-MM` (src/components/shell/useScope.ts):
# short by design, because the URL is a thing people read. `date.fromisoformat` refuses the
# reduced form, so every builder that reads a month reads it through _view_month.
_SHORT_MONTH = re.compile(r"^\d{4}-\d{2}$")


def _view_month(search: dict, view: dict) -> date | None:
    """The month ON SCREEN, or None when there is none to honor.

    `YYYY-MM` is the shell's grammar; a full `YYYY-MM-DD` is the legacy link the shell
    rewrites on arrival, and any day within it names its month. Anything else is None —
    the page's own rule, which every caller here shares: a garbled month falls back to the
    latest rather than answering about a month that does not exist."""
    raw = search.get("month") or view.get("month") or view.get("focusMonth")
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    try:
        if _SHORT_MONTH.match(text):
            return date.fromisoformat(f"{text}-01")
        return date.fromisoformat(text).replace(day=1)
    except ValueError:
        return None


def _view_year(view: dict) -> int | None:
    raw = view.get("year")
    try:
        year = int(raw)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return year if 1900 <= year <= 2100 else None


async def _household(db: AsyncSession, search: dict, view: dict) -> dict:
    from app.api.net_worth import summary as net_worth_summary
    from app.api.portfolio import holdings as portfolio_holdings
    from app.api.spending import matrix as spending_matrix
    from app.api.taxes import get_all_summaries

    people = (await db.execute(select(Person).order_by(Person.id))).scalars().all()
    nw = await net_worth_summary(owner=None, db=db)
    port = await portfolio_holdings(owner=None, db=db)
    spend = await spending_matrix(db=db)
    latest_index = len(spend.months) - 1
    current_year = clock.product_today().year
    tax_summaries = await get_all_summaries(db=db)
    tax = next((y for y in tax_summaries.years if y.year == current_year), None)

    def latest(values: list):
        """The focus month's value, or None on an empty book — one guard, nine fields."""
        return values[latest_index] if latest_index >= 0 else None

    return {
        "today": clock.product_today().isoformat(),
        "people": [{"id": p.id, "name": p.name, "is_primary": p.is_primary} for p in people],
        # The CURRENT snapshot (the summary's default, 2026-09-23 spec §K2) with the day its
        # balances describe, whether they are provisional and what the change compares with —
        # so a change "since Sep 1 · 21 days" is never read as a month's (§T10).
        "net_worth": {
            "month": nw.month,
            "total": nw.net_worth,
            "mom_delta": nw.mom_delta,
            "mom_pct": nw.mom_pct,
            "as_of": nw.as_of,
            "recorded_on": nw.recorded_on,
            "provisional": nw.provisional,
            "previous": nw.previous,
            "days_since_previous": nw.days_since_previous,
        },
        "portfolio": {
            "market_value": port.totals.market_value,
            "day_change_amount": port.totals.day_change_amount,
            "prices_as_of_oldest_quote": port.as_of,
        },
        "spending": {
            "latest_month": latest(spend.months),
            "latest_total": latest(spend.totals),
            # The savings vocabulary the pages use (2026-09-04 honest-numbers spec §2):
            # the assistant must not invent a second definition of "saved".
            "latest_living_spend": latest(spend.living_total),
            "latest_tax_paid": latest(spend.tax_total),
            "latest_transfers": latest(spend.transfer_total),
            "latest_savings_rate": latest(spend.savings_rate),
            "latest_payroll_savings": latest(spend.payroll_savings),
            "latest_total_savings": latest(spend.total_savings),
            "latest_total_savings_rate": latest(spend.total_savings_rate),
        },
        "tax_current_year": None
        if tax is None or tax.totals is None
        else {
            "year": tax.year,
            "filing_status": tax.filing_status,
            "gross_income": tax.totals.gross_income,
            "total_tax": tax.totals.total_tax,
            "effective_rate": tax.totals.effective_rate,
        },
    }


async def _overview(db: AsyncSession, search: dict, view: dict) -> dict:
    # Spec §6 amended (plan fact 9): up-next events + the money-flow summary — attention
    # is client-side math with no backend service, and household covers its freshness feed.
    from app.api.calendar import get_calendar
    from app.api.overview import money_flow

    today = clock.product_today()
    events = await get_calendar(start=today, end=today + timedelta(days=UP_NEXT_DAYS), db=db)
    flow = await money_flow(year=None, db=db)
    return {
        "up_next": [{"date": e.date, "type": e.type, "label": e.label} for e in events.events[:10]],
        # The Up next line's "≈ living costs" clause pro-rates these by day (lane B1 review, M6).
        "living": events.living,
        "living_note": LIVING_NOTE,
        "money_flow": flow,
    }


def _movers(months: list, series: list, categories_by_id: dict, focus_index: int) -> list[dict]:
    """Use the matrix's computed prior-calendar baseline; missing is never zero."""
    from app.services.month_review import month_shift

    previous = month_shift(months[focus_index], -1)
    prior_index = months.index(previous) if previous in months else None
    movers: list[dict] = []
    for s in series:
        value = s.values[focus_index]
        if value is None:
            continue
        prior = s.values[prior_index] if prior_index is not None else None
        average = s.comparison_average[focus_index] if s.comparison_average else None
        movers.append(
            {
                "category": categories_by_id.get(s.category_id, str(s.category_id)),
                "value": value,
                "delta_prior": None if prior is None else value - prior,
                "delta_12mo_avg": None if average is None else value - average,
                "comparison_average": average,
                "comparison_count": s.comparison_count[focus_index] if s.comparison_count else 0,
            }
        )
    movers.sort(key=lambda m: abs(m["delta_prior"] or 0), reverse=True)
    return movers[:8]


def _spending_builder(window: int):
    async def _spending(db: AsyncSession, search: dict, view: dict) -> dict:
        from app.api.spending import matrix as spending_matrix
        from app.api.spending import yearly as spending_yearly

        m = await spending_matrix(db=db)
        y = await spending_yearly(db=db)
        names = {c.id: c.name for c in m.categories}
        month = _view_month(search, view) or m.default_month
        focus_index = m.months.index(month) if month in m.months else len(m.months) - 1
        slice_from = len(m.months) - min(window, len(m.months))
        return {
            "months": _tail(m.months, window),
            "categories": [c.name for c in m.categories],
            "series": [
                {
                    "category": names.get(s.category_id, str(s.category_id)),
                    "values": _tail(s.values, window),
                    "budgets": _tail(s.budgets, window),
                    "comparison_average": _tail(s.comparison_average, window),
                    "comparison_count": _tail(s.comparison_count, window),
                }
                for s in m.series
            ],
            "totals": _tail(m.totals, window),
            "totals_definition": "All category entries including living, tax and transfers",
            "comparison_definition": "Previous 12 calendar months, excluding the focus month; "
            "only eligible completed months and entered category cells participate",
            "default_completed_month": m.default_month,
            "review_state": _tail(m.review_state, window),
            "eligible_spending": _tail(m.eligible_spending, window),
            "eligible_savings": _tail(m.eligible_savings, window),
            "net_pay": _tail(m.net_pay, window),
            "savings_rate": _tail(m.savings_rate, window),
            "living_total": _tail(m.living_total, window),
            "tax_total": _tail(m.tax_total, window),
            "transfer_total": _tail(m.transfer_total, window),
            "cash_savings": _tail(m.cash_savings, window),
            "payroll_savings": _tail(m.payroll_savings, window),
            "total_savings": _tail(m.total_savings, window),
            "total_savings_rate": _tail(m.total_savings_rate, window),
            "focused_month": m.months[focus_index] if m.months else None,
            "movers": _movers(m.months, m.series, names, focus_index) if m.months else [],
            "yearly": y,
            "window_note": f"series show the last {min(window, len(m.months))} months"
            if slice_from > 0
            else None,
        }

    return _spending


def _net_worth_builder(window: int):
    async def _net_worth(db: AsyncSession, search: dict, view: dict) -> dict:
        from app.api.net_worth import summary as net_worth_summary
        from app.api.net_worth import timeseries as net_worth_timeseries

        granularity = view.get("granularity")
        granularity = granularity if granularity in ("monthly", "quarterly") else "monthly"
        owner = _view_owner(view)
        ts = await net_worth_timeseries(granularity=granularity, owner=owner, db=db)
        # The ribbon's month, when this axis actually carries it: net_worth_summary 404s a
        # month with no snapshot, and the quarterly axis drops two months in three. An
        # unmatched month falls back to the latest instead of taking the section down.
        month = _view_month(search, view)
        viewed = month if month in ts.months else None
        nw = await net_worth_summary(owner=owner, month=viewed, granularity=granularity, db=db)
        # With no month viewed the summary answers the CURRENT snapshot (2026-09-23 spec §K2) —
        # the one every page shows — so the section's month and account balances stand on it
        # too; the timeseries' last month can be balances filed two months ahead (§T10).
        index = ts.months.index(nw.month) if nw.month in ts.months else len(ts.months) - 1
        value_by_account = {s.account_id: s.values[index] for s in ts.series} if index >= 0 else {}
        return {
            "owner_scope": owner or "household",
            "granularity": granularity,
            # WHICH month every figure below stands on — the summary, and each account's
            # balance. Without it a month-scoped answer reads as if it were the latest.
            "viewed_month": ts.months[index] if index >= 0 else None,
            "months": _tail(ts.months, window),
            "group_totals": {g: _tail(v, window) for g, v in ts.group_totals.items()},
            "net_worth": _tail(ts.net_worth, window),
            "summary": nw,
            "accounts": [
                {
                    "name": a.name,
                    "group": a.group,
                    "is_component": a.is_component,
                    "latest_balance": value_by_account.get(a.id),
                }
                for a in ts.accounts
            ],
        }

    return _net_worth


async def _portfolio(db: AsyncSession, search: dict, view: dict) -> dict:
    from app.api.portfolio import allocation_view, holdings, list_dividends, realized
    from app.api.prices import compose_refresh_status
    from app.schemas.portfolio import DividendOut

    owner = _view_owner(view)
    h = await holdings(owner=owner, db=db)
    alloc = {
        by: await allocation_view(by=by, owner=owner, db=db)
        for by in ("industry", "type", "account")
    }
    real = await realized(owner=owner, db=db)
    # list_dividends orders pay_date DESC (api/portfolio.py:427), so the RECENT dozen is
    # the HEAD of that list, not its tail.
    dividend_rows = await list_dividends(security_id=None, owner=owner, db=db)
    dividends = [
        {
            **DividendOut.model_validate(row, from_attributes=True).model_dump(),
            "date_kind": "ex_dividend_date" if row.source == "auto" else "payment_date",
            "amount_kind": "estimate" if row.source == "auto" else "recorded",
        }
        for row in dividend_rows[:12]
    ]
    status = await compose_refresh_status(db)
    return {
        "owner_scope": owner or "household",
        "totals": h.totals,
        "as_of": h.as_of,
        "holdings": [
            {
                "ticker": row.ticker,
                "name": row.name,
                "shares": row.shares,
                "price": row.price,
                "market_value": row.market_value,
                "weight_pct": row.weight_pct,
                "unrealized_gl": row.unrealized_gl,
                "unrealized_gl_pct": row.unrealized_gl_pct,
                "yield_pct": row.yield_pct,
                "annual_income": row.annual_income,
                "xirr_pct": row.xirr_pct,
            }
            for row in h.holdings
        ],
        "allocation": alloc,
        "realized": real,
        "recent_dividends": dividends,
        "last_refresh": None
        if status.last is None
        else {
            "at": status.last.at,
            "updated": status.last.updated,
            "failed_count": len(status.last.failed),
        },
        "open_ticker": view.get("ticker"),
    }


# The withholding card's two balances, signed the one way the card reads them (code-quality
# suggestion): the model otherwise meets a bare "-22674.73" and has to guess its direction.
WITHHOLDING_SIGN_LEGEND = (
    "withholding.balance_projected and withholding.reconciliation.balance_if_matched: "
    "positive = owed at filing, negative = refund"
)


async def _taxes(db: AsyncSession, search: dict, view: dict) -> dict:
    from fastapi import HTTPException

    from app.api.taxes import get_brackets, get_inputs, get_summary, read_withholding

    year = _view_year(view) or clock.product_today().year
    try:
        summary = await get_summary(year=year, db=db)
        inputs = await get_inputs(year=year, db=db)
        brackets = await get_brackets(year=year, filing_status=summary.filing_status, db=db)
    except HTTPException as exc:
        # _require_year (api/taxes.py:158) 404s a year with no stored row at all — "that
        # year hasn't been started" is an answer, not a section failure.
        return {"year": year, "error": exc.detail}
    flat_inputs = [
        {
            "key": item.key,
            "label": item.label,
            "person_id": item.person_id,
            "value": item.value,
            "unit": item.unit,
        }
        for section in inputs.sections
        for item in section.items
        if item.value is not None
    ]
    withholding = None
    if year == clock.product_today().year:
        try:
            # The GET's own memoised payload, decoded into a model of this context's own
            # (2026-09-23 spec §W12) — the route itself now returns the cached bytes.
            withholding = await read_withholding(db, year)
        except HTTPException:
            withholding = None  # settled/ineligible year: the endpoint's own 422 refusal
    section = {
        "year": year,
        "summary": summary,
        "inputs": flat_inputs,
        "brackets": brackets,
        "withholding": withholding,
    }
    if withholding is not None:
        section["withholding_sign"] = WITHHOLDING_SIGN_LEGEND
    return section


async def _espp(db: AsyncSession, search: dict, view: dict) -> dict:
    from fastapi import HTTPException

    from app.api.espp import list_lots, modeler

    lots = await list_lots(db=db)
    try:
        model: Any = await modeler(
            subscription_price=None, purchase_fmv=None, carry_forward=None, year=None, db=db
        )
    except HTTPException as exc:
        # "no live price for the espp ticker" (api/espp.py:559) — the page shows the same
        # empty modeler beside a full lots table, so the lots must NOT go down with it.
        model = {"error": exc.detail}
    return {"lots": lots, "modeler": model}


async def _comp(db: AsyncSession, search: dict, view: dict) -> dict:
    from app.api.comp import list_events, vesting_schedule

    events = await list_events(db=db)
    schedule = await vesting_schedule(db=db)
    return {
        "focal_events": events,
        "ticker": schedule.ticker,
        "latest_price": schedule.latest_price,
        "grants": schedule.grants,
        "tiles": schedule.tiles,
        "vest_days": schedule.vest_days[-24:],
        "warnings": schedule.warnings,
        # A review whose linked focal grants hold other than its statement says (spec §4.4).
        "drift_warnings": schedule.drift_warnings,
    }


async def _paycheck(db: AsyncSession, search: dict, view: dict) -> dict:
    from fastapi import HTTPException

    from app.api.paycheck import get_breakdown

    context = {"search": search, "view": view}
    try:
        breakdown = await get_breakdown(
            profile_id=_selected_id(context, "profile"),
            person_id=_selected_id(context, "person") or _selected_id(context, "owner"),
            db=db,
        )
    except HTTPException as exc:
        return {"error": exc.detail}  # "no paycheck profiles" is an answer, not a failure
    return {"breakdown": breakdown}


async def _credit_cards(db: AsyncSession, search: dict, view: dict) -> dict:
    from app.api.credit_cards import _all_rates, list_credit_cards, list_reward_categories
    from app.schemas.credit_cards import RewardCategoryOut, RewardRateOut

    cards = await list_credit_cards(db=db)
    categories = [
        RewardCategoryOut.model_validate(c, from_attributes=True)
        for c in await list_reward_categories(db=db)
    ]
    rates = [RewardRateOut.model_validate(r, from_attributes=True) for r in await _all_rates(db)]
    return {"cards": cards, "reward_categories": categories, "rates": rates}


def _whatif_entries(search: dict, view: dict) -> list[str]:
    """The Projection page's live scenario, in the server's OWN wire grammar
    (services/sandbox_links.py): `<knob>:<value>` and `retire:<person_id>:<YYYY-MM>`.

    The page publishes its canonical entry list through useAssistantView, so `view` is the
    channel that carries all of them. `search` is a fallback and can only ever hold ONE:
    the drawer builds it from URLSearchParams, which collapses repeated params to the last."""
    raw = view.get("whatif")
    if raw is None:
        raw = search.get("whatif")
    if isinstance(raw, str):
        return [raw]
    if isinstance(raw, list):
        return [item for item in raw if isinstance(item, str)]
    return []


def _projection_scenario(entries: list[str]) -> tuple[dict[str, Any], list[str]]:
    """Entries → `projection()` keyword arguments, plus the entries actually honored.

    Every FENCE is the router's (api/projection.py raises 422 for a knob out of bounds,
    exactly as it would for the query param the page sends): decoding here only refuses
    what could never have arrived through a query string in the first place — a key outside
    the vocabulary, a value no parser reads, a retirement that fails the router's own
    RETIRE_PATTERN. Those are dropped rather than raised: a stale link must not blank the
    section. Last mention of a knob wins, like a repeated query param."""
    from app.api.projection import DEFAULT_YEARS, RETIRE_PATTERN, YEARS_MAX, YEARS_MIN

    knobs: dict[str, Any] = {}
    retire: list[str] = []
    honored: dict[str, str] = {}
    for entry in entries:
        key, separator, value = entry.partition(":")
        if separator == "":
            continue
        if key == "retire":
            # `retire:2:2035-06` → the "2:2035-06" the router's own parser takes.
            if RETIRE_PATTERN.match(value):
                retire.append(value)
                honored[entry] = entry
            continue
        if key == "years":
            # YearsQuery's ge/le is FastAPI's, and FastAPI never runs on a direct call — so
            # the horizon is fenced here, against the router's own numbers.
            #
            # isdecimal(), NOT isdigit(): "²" is a digit that int() refuses, and the
            # length fence keeps int() clear of CPython's 4300-digit conversion limit, which
            # refuses too. Everything in this loop must DROP a garbled entry, never raise
            # one — a raised one would blank the whole section.
            if value.isdecimal() and len(value) <= len(str(YEARS_MAX)):
                if YEARS_MIN <= int(value) <= YEARS_MAX:
                    knobs["years"] = int(value)
                    honored[key] = entry
            continue
        if key == "plan_until":
            # A four-digit year (isdecimal() for the reason `years` gives). Its RANGE is the
            # router's to judge — a year before the start or past the 60-year reach is the
            # 422 the page shows too, reported as this section's error.
            if value.isascii() and value.isdecimal() and len(value) == 4:
                knobs["plan_until"] = int(value)
                honored[key] = entry
            continue
        if key == "vests":
            # The page's flag: 0 leaves the scheduled vests out, 1 is the default spelled out.
            if value in ("0", "1"):
                knobs["vests"] = value == "1"
                honored[key] = entry
            continue
        if key not in _DECIMAL_KNOBS:
            continue
        try:
            parsed = Decimal(value)
        except InvalidOperation:
            continue
        # NaN and Infinity parse as Decimals and would reach arithmetic the router only
        # guards for four of the seven knobs.
        if not parsed.is_finite():
            continue
        knobs[key] = parsed
        honored[key] = entry
    # The horizon is the one knob with a default: absent, the section reads the router's own.
    knobs.setdefault("years", DEFAULT_YEARS)
    return {**knobs, "retire": retire or None}, list(honored.values())


async def _projection(db: AsyncSession, search: dict, view: dict) -> dict:
    from fastapi import HTTPException

    from app.api.projection import ProjectionKnobs, run_projection

    scenario, honored = _projection_scenario(_whatif_entries(search, view))
    try:
        # Every knob named explicitly (the direct-call trap, 2026-09-23 spec §R10): the route
        # serves bytes, and `run_projection` validates the SAME cached bytes into this
        # section's own model.
        p = await run_projection(
            db,
            ProjectionKnobs(
                annual_return=scenario.get("annual_return"),
                monthly_contribution=scenario.get("monthly_contribution"),
                annual_spend=scenario.get("annual_spend"),
                swr=scenario.get("swr"),
                years=scenario["years"],
                volatility=scenario.get("volatility"),
                inflation=scenario.get("inflation"),
                contribution_growth=scenario.get("contribution_growth"),
                retire=tuple(scenario["retire"] or ()),
                plan_until=scenario.get("plan_until"),
                vests=scenario.get("vests"),
            ),
        )
    except HTTPException as exc:
        # NO_SNAPSHOTS on a fresh database — or a knob the router refuses, which is the
        # same sentence the PAGE is showing, since it sends these very params.
        return {"error": exc.detail, "scenario_entries": honored}
    payload = p.model_dump()
    # So the model knows a scenario is in play and can name it: without this every figure
    # below reads as the household's derived plan rather than the what-if on screen.
    payload["scenario_entries"] = honored
    payload["paths_note"] = PATHS_NOTE
    # Decimate month-grain series to year-grain: the model reads trends, not 360 points.
    # Every series is sampled at the SAME indices, so index i still names one month across
    # all of them — and the horizon's last month survives (see _decimate).
    for series_key in ("months", "projected", "coast"):
        payload[series_key] = _decimate(payload[series_key])
    if payload.get("bands"):
        payload["bands"] = {k: _decimate(v) for k, v in payload["bands"].items()}
    return payload


async def _calendar(db: AsyncSession, search: dict, view: dict) -> dict:
    from app.api.calendar import get_calendar

    today = clock.product_today()
    events = await get_calendar(start=today, end=today + timedelta(days=UP_NEXT_DAYS), db=db)
    # The strip's Living costs tile reads these (lane B1 review, M6).
    return {"events": events.events, "living": events.living, "living_note": LIVING_NOTE}


async def _update(db: AsyncSession, search: dict, view: dict) -> dict:
    from app.api.net_worth import timeseries as net_worth_timeseries

    ts = await net_worth_timeseries(granularity="monthly", owner=None, db=db)
    return {
        "covered_months": ts.months,
        "note": "unsaved wizard entries are client-side drafts the assistant cannot see",
    }


Builder = Callable[[AsyncSession, dict, dict], Awaitable[dict]]


# route → (section name, builder). Window-parameterized builders are FACTORIES so the
# cap retry can rebuild tighter (see build_context).
def _builders(window: int) -> dict[str, tuple[str, Builder]]:
    return {
        "/": ("overview", _overview),
        "/net-worth": ("net_worth", _net_worth_builder(window)),
        "/portfolio": ("portfolio", _portfolio),
        "/spending": ("spending", _spending_builder(window)),
        "/credit-cards": ("credit_cards", _credit_cards),
        "/paycheck": ("paycheck", _paycheck),
        "/comp": ("comp", _comp),
        "/espp": ("espp", _espp),
        "/taxes": ("taxes", _taxes),
        "/projection": ("projection", _projection),
        "/calendar": ("calendar", _calendar),
        "/update": ("update", _update),
    }


# Module-level default map — tests monkeypatch entries here (error-isolation test).
ROUTE_BUILDERS: dict[str, tuple[str, Builder]] = _builders(MONTHS_WINDOW)


async def _assemble(db: AsyncSession, route: str, search: dict, view: dict, builders: dict) -> dict:
    context: dict[str, Any] = {}
    try:
        context["household"] = jsonable(await _household(db, search, view))
    except Exception:
        logger.exception("assistant household summary failed")
        context["household"] = {"error": "section unavailable"}
    entry = builders.get(route)
    if entry is not None:
        name, builder = entry
        try:
            context[name] = jsonable(await builder(db, search, view))
        except Exception:
            logger.exception("assistant context builder failed: %s", route)
            context[name] = {"error": "section unavailable"}
    return context


async def build_context(db: AsyncSession, *, route: str, search: dict, view: dict) -> dict:
    context = await _assemble(db, route, search, view, ROUTE_BUILDERS)
    if len(json.dumps(context)) > CONTEXT_CHAR_CAP:
        context = await _assemble(db, route, search, view, _builders(MONTHS_WINDOW_TIGHT))
        context["truncated"] = True
    return context


async def preview_sections(db: AsyncSession, *, route: str, search: dict, view: dict) -> list[dict]:
    """The transparency chip's outline: section names + row counts, NO values beyond
    what a count reveals — runs the same builders so it can never drift from chat."""
    context = await build_context(db, route=route, search=search, view=view)

    def _rows(section: Any) -> int:
        if isinstance(section, list):
            return len(section)
        if isinstance(section, dict):
            list_lengths = [len(v) for v in section.values() if isinstance(v, list)]
            return max(list_lengths) if list_lengths else len(section)
        return 1

    return [
        {"name": name, "rows": _rows(section)}
        for name, section in context.items()
        # build_context's cap flag is a bare bool riding in the same dict, not a section:
        # left in, the chip would advertise a "truncated" section with 1 row as if it were
        # data the assistant read. Name AND shape, so a real section could still use it.
        if not (name == "truncated" and not isinstance(section, dict | list))
    ]
