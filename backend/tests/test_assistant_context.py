"""Context assembly (spec §6): shape, view-param faithfulness, error isolation,
truncation, preview outlines. Seeds the minimum rows each builder needs."""

import json
from datetime import date
from decimal import Decimal

from app.models import (
    Account,
    AccountBalance,
    CategoryBudget,
    CompEvent,
    MonthlyCashflow,
    MonthlySpending,
    NetWorthSnapshot,
    PaycheckProfile,
    Person,
    RsuGrant,
    SpendingCategory,
)
from app.services import clock
from app.services.assistant_context import (
    CONTEXT_CHAR_CAP,
    MONTHS_WINDOW_TIGHT,
    PROJECTION_KNOBS,
    _decimate,
    _projection_scenario,
    _selected_id,
    build_context,
    jsonable,
    preview_sections,
)


def test_jsonable_covers_the_wire_types():
    assert jsonable(Decimal("12.50")) == "12.50"
    assert jsonable(date(2026, 9, 1)) == "2026-09-01"
    assert jsonable({"a": [Decimal("1"), None]}) == {"a": ["1", None]}


def test_captured_paycheck_ids_obey_the_same_positive_integer_bounds_as_the_page():
    for invalid in (0, -1, True, 1.5, "garbled", "\u00b2", "9" * 5000, 2**31):
        assert _selected_id({"view": {"profile": invalid}}, "profile") is None
    assert _selected_id({"search": {"profile": "23"}}, "profile") == 23
    assert _selected_id({"view": {"profile": 7}, "search": {"profile": "23"}}, "profile") == 7
    assert _selected_id({"view": {"profile": None}, "search": {"profile": "23"}}, "profile") is None


async def test_paycheck_context_matches_the_selected_historical_profile_and_owner(db):
    from app.api.paycheck import get_breakdown

    primary = Person(name="Primary", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([primary, partner])
    await db.flush()
    primary_profile = PaycheckProfile(
        person_id=primary.id, effective_date=date(2025, 1, 1), annual_salary=Decimal("120000")
    )
    historical = PaycheckProfile(
        person_id=partner.id, effective_date=date(2024, 1, 1), annual_salary=Decimal("72000")
    )
    current = PaycheckProfile(
        person_id=partner.id, effective_date=date(2025, 1, 1), annual_salary=Decimal("96000")
    )
    db.add_all([primary_profile, historical, current])
    await db.commit()
    for profile in (primary_profile, historical, current):
        await db.refresh(profile)  # Numeric defaults must match a fresh API session's Decimals.
    expected = jsonable(await get_breakdown(profile_id=historical.id, person_id=partner.id, db=db))
    selected = await build_context(
        db,
        route="/paycheck",
        search={"profile": str(primary_profile.id), "owner": str(primary.id)},
        view={"profile": historical.id, "owner": partner.id},
    )
    assert selected["paycheck"]["breakdown"] == expected
    linked = await build_context(
        db,
        route="/paycheck",
        search={"profile": str(historical.id), "owner": str(partner.id)},
        view={},
    )
    assert linked["paycheck"]["breakdown"] == expected
    for owner_view in ({"owner": partner.id}, {"person": partner.id}):
        fallback = await build_context(db, route="/paycheck", search={}, view=owner_view)
        assert fallback["paycheck"]["breakdown"]["profile"]["id"] == current.id
    pending = await build_context(
        db,
        route="/paycheck",
        search={"profile": str(historical.id)},
        view={"owner": partner.id, "profile": None},
    )
    assert pending["paycheck"]["breakdown"]["profile"]["id"] == current.id


async def _seed_two_spending_months(db):
    cat = SpendingCategory(name="Housing", slug="housing", sort_order=1)
    db.add(cat)
    await db.flush()
    for month, amount in ((date(2026, 7, 1), "2000.00"), (date(2026, 8, 1), "2100.00")):
        db.add(MonthlySpending(month=month, category_id=cat.id, amount=Decimal(amount)))
        db.add(MonthlyCashflow(month=month, net_pay=Decimal("7000.00")))
    await db.commit()
    return cat


async def test_household_summary_is_always_present_even_on_an_empty_db(db):
    context = await build_context(db, route="/nonexistent", search={}, view={})
    assert "household" in context
    assert context["household"]["net_worth"]["month"] is None


async def test_spending_builder_carries_months_categories_and_movers(db):
    await _seed_two_spending_months(db)
    context = await build_context(db, route="/spending", search={}, view={})
    section = context["spending"]
    assert section["months"][-1] == "2026-08-01"
    assert section["categories"] == ["Housing"]
    movers = section["movers"]
    assert movers[0]["category"] == "Housing"
    assert movers[0]["value"] == "2100.00"
    assert movers[0]["delta_prior"] == "100.00"


async def test_spending_focused_month_follows_the_search_param(db):
    await _seed_two_spending_months(db)
    context = await build_context(db, route="/spending", search={"month": "2026-07-01"}, view={})
    assert context["spending"]["movers"][0]["value"] == "2000.00"


async def test_spending_focused_month_accepts_the_shells_short_month_grammar(db):
    """`useScope` writes `month=YYYY-MM` into the URL (src/components/shell/useScope.ts);
    date.fromisoformat refuses the reduced form, so the builder used to fall through to the
    latest month and answer about August while the reader was looking at March."""
    cat = await _seed_two_spending_months(db)
    db.add(MonthlySpending(month=date(2026, 3, 1), category_id=cat.id, amount=Decimal("1500.00")))
    db.add(MonthlyCashflow(month=date(2026, 3, 1), net_pay=Decimal("7000.00")))
    await db.commit()
    context = await build_context(db, route="/spending", search={"month": "2026-03"}, view={})
    assert context["spending"]["focused_month"] == "2026-03-01"
    assert context["spending"]["movers"][0]["value"] == "1500.00"


async def test_a_garbled_month_still_falls_back_to_the_latest(db):
    await _seed_two_spending_months(db)
    context = await build_context(db, route="/spending", search={"month": "last-tuesday"}, view={})
    assert context["spending"]["focused_month"] == "2026-08-01"


async def _seed_two_snapshots(db):
    account = Account(name="Checking", slug="checking", group="cash", sort_order=1)
    db.add(account)
    await db.flush()
    for month, balance in ((date(2026, 3, 1), "10.00"), (date(2026, 8, 1), "90.00")):
        snap = NetWorthSnapshot(month=month)
        db.add(snap)
        await db.flush()
        db.add(AccountBalance(snapshot_id=snap.id, account_id=account.id, balance=Decimal(balance)))
    await db.commit()
    return account


async def test_net_worth_builder_follows_the_viewed_month(db):
    """The ribbon's month is the whole point of the section: the summary, the per-account
    values and the echoed `viewed_month` all stand on the month the reader clicked."""
    await _seed_two_snapshots(db)
    context = await build_context(db, route="/net-worth", search={"month": "2026-03"}, view={})
    section = context["net_worth"]
    assert section["viewed_month"] == "2026-03-01"
    assert section["summary"]["month"] == "2026-03-01"
    assert section["accounts"][0]["latest_balance"] == "10.00"


async def test_net_worth_builder_falls_back_to_the_latest_month(db):
    """A month with no snapshot would 404 inside net_worth_summary and take the whole
    section down; the spending builder's rule — fall back to the latest — holds here too."""
    await _seed_two_snapshots(db)
    context = await build_context(db, route="/net-worth", search={"month": "2026-05"}, view={})
    section = context["net_worth"]
    assert section["viewed_month"] == "2026-08-01"
    assert section["summary"]["month"] == "2026-08-01"
    assert section["accounts"][0]["latest_balance"] == "90.00"


async def test_net_worth_builder_honors_the_view_owner_and_granularity(db):
    account = Account(name="Checking", slug="checking", group="cash", sort_order=1)
    db.add(account)
    await db.flush()
    snap = NetWorthSnapshot(month=date(2026, 8, 1))
    db.add(snap)
    await db.flush()
    db.add(AccountBalance(snapshot_id=snap.id, account_id=account.id, balance=Decimal("10.00")))
    await db.commit()
    context = await build_context(
        db, route="/net-worth", search={}, view={"granularity": "monthly", "owner": None}
    )
    section = context["net_worth"]
    assert section["months"] == ["2026-08-01"]
    assert section["accounts"][0]["name"] == "Checking"


async def test_the_net_worth_section_carries_the_summary_date_fields(db, monkeypatch):
    """K2 (2026-09-23 spec): the section hands the assistant the summary as it is, so the new
    as-of / provisional / previous fields reach it without a line of context code."""
    monkeypatch.setattr(clock, "product_today", lambda: date(2026, 9, 23))
    account = Account(name="Checking", slug="checking", group="cash", sort_order=1)
    db.add(account)
    await db.flush()
    for month, recorded_on in (
        (date(2026, 9, 1), date(2026, 9, 1)),
        (date(2026, 10, 1), date(2026, 9, 22)),
    ):
        snap = NetWorthSnapshot(month=month, recorded_on=recorded_on)
        db.add(snap)
        await db.flush()
        db.add(AccountBalance(snapshot_id=snap.id, account_id=account.id, balance=Decimal("10.00")))
    await db.commit()
    context = await build_context(db, route="/net-worth", search={}, view={})
    summary = context["net_worth"]["summary"]
    assert (summary["month"], summary["as_of"], summary["provisional"]) == (
        "2026-10-01",
        "2026-09-22",
        True,
    )
    assert (summary["previous"]["month"], summary["days_since_previous"]) == ("2026-09-01", 21)


async def _seed_the_copys_shape(db, *, far: date | None = None):
    """Sep 1 recorded on its 1st, Oct 1 recorded early on Sep 22 (the real-data copy), and
    optionally balances filed further ahead — which are never the current snapshot (K2)."""
    account = Account(name="Checking", slug="checking", group="cash", sort_order=1)
    db.add(account)
    await db.flush()
    rows = [
        (date(2026, 9, 1), date(2026, 9, 1), "10.00"),
        (date(2026, 10, 1), date(2026, 9, 22), "20.00"),
    ]
    if far is not None:
        rows.append((far, None, "99.00"))
    for month, recorded_on, balance in rows:
        snap = NetWorthSnapshot(month=month, recorded_on=recorded_on)
        db.add(snap)
        await db.flush()
        db.add(AccountBalance(snapshot_id=snap.id, account_id=account.id, balance=Decimal(balance)))
    await db.commit()


async def test_the_household_section_carries_the_as_of_fields(db, monkeypatch):
    """T10 (2026-09-23 spec): the household section builds its own dict, so the summary's
    as-of, provisional flag and comparison ride in it too — a change "since Sep 1 · 21 days"
    must never read as a month's."""
    monkeypatch.setattr(clock, "product_today", lambda: date(2026, 9, 23))
    await _seed_the_copys_shape(db)
    household = (await build_context(db, route="/", search={}, view={}))["household"]
    net_worth = household["net_worth"]
    assert (net_worth["month"], net_worth["as_of"], net_worth["provisional"]) == (
        "2026-10-01",
        "2026-09-22",
        True,
    )
    # The summary's fields as they are (spec review M3): the day the balances were typed too.
    assert net_worth["recorded_on"] == "2026-09-22"
    assert (net_worth["total"], net_worth["mom_delta"]) == ("20.00", "10.00")
    assert net_worth["previous"] == {
        "month": "2026-09-01",
        "as_of": "2026-09-01",
        "recorded_on": "2026-09-01",
        "provisional": False,
    }
    assert net_worth["days_since_previous"] == 21


async def test_the_net_worth_section_stands_on_the_current_snapshot(db, monkeypatch):
    """Controller note on T10: balances filed two months ahead are never the current snapshot
    (K2), so the section's viewed month, its account balances and its summary all stand on
    Oct 1 — the section used to fall back to the timeseries' LAST month, Dec here."""
    monkeypatch.setattr(clock, "product_today", lambda: date(2026, 9, 23))
    await _seed_the_copys_shape(db, far=date(2026, 12, 1))
    section = (await build_context(db, route="/net-worth", search={}, view={}))["net_worth"]
    assert section["viewed_month"] == "2026-10-01"
    assert section["summary"]["month"] == "2026-10-01"
    assert section["accounts"][0]["latest_balance"] == "20.00"
    # …and the household summary agrees.
    household = (await build_context(db, route="/", search={}, view={}))["household"]
    assert household["net_worth"]["month"] == "2026-10-01"


async def test_a_failing_section_degrades_without_taking_the_context_down(db, monkeypatch):
    import app.services.assistant_context as ctx

    async def boom(db, search, view):
        raise RuntimeError("builder exploded")

    monkeypatch.setitem(ctx.ROUTE_BUILDERS, "/spending", ("spending", boom))
    context = await build_context(db, route="/spending", search={}, view={})
    assert context["spending"] == {"error": "section unavailable"}
    assert "household" in context  # the rest of the payload survives


async def test_context_stays_under_the_char_cap_with_a_truncation_marker(db):
    # 60 months of 30 categories still fits the window slicing; assert the CONTRACT
    # instead: the serialized payload respects the cap for the seeded case.
    await _seed_two_spending_months(db)
    context = await build_context(db, route="/spending", search={}, view={})
    assert len(json.dumps(context)) < CONTEXT_CHAR_CAP
    assert "truncated" not in context  # a small payload never claims it was cut


async def test_a_payload_over_the_cap_rebuilds_at_the_tight_window(db):
    """The two-pass retry: pass one at MONTHS_WINDOW busts the cap, so the whole context
    is rebuilt from _builders(MONTHS_WINDOW_TIGHT) and flagged. Movers are computed over
    the FULL series before slicing, so they must survive the tighter rebuild."""
    cats = [SpendingCategory(name=f"C{i}", slug=f"c{i}", sort_order=i) for i in range(140)]
    db.add_all(cats)
    await db.flush()
    for i in range(60):
        month = date(2021 + i // 12, i % 12 + 1, 1)
        db.add(MonthlyCashflow(month=month, net_pay=Decimal("7000.00")))
        db.add_all(
            MonthlySpending(month=month, category_id=c.id, amount=Decimal("1234.56")) for c in cats
        )
    await db.commit()

    context = await build_context(db, route="/spending", search={}, view={})
    assert context["truncated"] is True
    assert len(context["spending"]["months"]) == MONTHS_WINDOW_TIGHT
    assert context["spending"]["movers"][0]["value"] == "1234.56"

    # ...and that flag is NOT a section: the transparency chip would otherwise list
    # {"name": "truncated", "rows": 1} beside the real ones, reading as data the assistant
    # supposedly consulted. Asserted here because this is the only case that sets it.
    names = [s["name"] for s in await preview_sections(db, route="/spending", search={}, view={})]
    assert "truncated" not in names
    assert names == ["household", "spending"]


def test_decimate_always_keeps_the_terminal_point():
    """Plain `series[::12]` only lands on the tail when len % 12 == 1 — a horizon whose
    length is anything else would lose its FINAL value, which is the whole answer to
    "where do I end up?"."""
    assert _decimate(list(range(25))) == [0, 12, 24]  # already ends on the tail
    assert _decimate(list(range(24))) == [0, 12, 23]  # 23 would have been dropped
    assert _decimate([7]) == [7]
    assert _decimate([]) == []


async def test_projection_section_decimates_to_year_grain_keeping_the_last_month(db):
    """The /projection builder's series stay index-aligned after decimation, and the
    30-year horizon's last month survives it."""
    account = Account(name="Brokerage", slug="brokerage", group="taxable", sort_order=1)
    db.add(account)
    await db.flush()
    snap = NetWorthSnapshot(month=clock.product_today().replace(day=1))
    db.add(snap)
    await db.flush()
    db.add(AccountBalance(snapshot_id=snap.id, account_id=account.id, balance=Decimal("100000.00")))
    await db.commit()

    section = (await build_context(db, route="/projection", search={}, view={}))["projection"]
    start = date.fromisoformat(section["start_month"])
    assert section["months"][-1] == date(start.year + 30, start.month, 1).isoformat()
    lengths = {len(section[key]) for key in ("months", "projected", "coast")}
    lengths |= {len(band) for band in (section["bands"] or {}).values()}
    assert lengths == {31}  # t0 plus one point per projected year


async def _seed_investable_base(db):
    account = Account(name="Brokerage", slug="brokerage", group="taxable", sort_order=1)
    db.add(account)
    await db.flush()
    snap = NetWorthSnapshot(month=clock.product_today().replace(day=1))
    db.add(snap)
    await db.flush()
    db.add(AccountBalance(snapshot_id=snap.id, account_id=account.id, balance=Decimal("100000.00")))
    await db.commit()


def test_a_retirement_entry_decodes_to_the_routers_own_parameter():
    """`retire:<id>:<YYYY-MM>` in the URL is `retire=<id>:<YYYY-MM>` on the wire: the prefix
    names the entry, the rest is the string _resolve_retirements parses. Dropping the wrong
    half would silently retire nobody."""
    scenario, honored = _projection_scenario(["retire:2:2035-06"])
    assert scenario["retire"] == ["2:2035-06"]
    assert honored == ["retire:2:2035-06"]


def test_a_years_entry_no_int_would_accept_is_dropped_not_raised():
    """isdigit() admits characters int() refuses; a garbled entry must never become an
    exception, which the section's fence would report as "section unavailable"."""
    scenario, honored = _projection_scenario(["years:²", "years:" + "9" * 5000])
    assert honored == []
    assert scenario["years"] == 30  # api/projection.DEFAULT_YEARS


async def test_projection_section_runs_the_scenario_the_page_is_showing(db):
    """The Projection page's knobs live in the URL as repeated `whatif=` entries and reach
    the drawer through useAssistantView. Without them the assistant explained the DERIVED
    run while the reader was looking at a 20% one."""
    await _seed_investable_base(db)
    section = (
        await build_context(
            db,
            route="/projection",
            search={},
            view={"whatif": ["annual_return:0.2", "years:10"]},
        )
    )["projection"]
    assert section["annual_return"] == "0.200000"
    assert section["years"] == 10
    assert section["scenario_entries"] == ["annual_return:0.2", "years:10"]


async def test_projection_section_drops_entries_the_grammar_does_not_name(db):
    """Unknown keys, unparseable values and a malformed retirement are dropped rather than
    422ing the section; `scenario_entries` echoes only what actually ran."""
    await _seed_investable_base(db)
    section = (
        await build_context(
            db,
            route="/projection",
            search={},
            view={
                "whatif": [
                    "nonsense:1",
                    "annual_return:banana",
                    "volatility:NaN",
                    "retire:soon",
                    "years:900",
                    "inflation:0.01",
                ]
            },
        )
    )["projection"]
    assert section["scenario_entries"] == ["inflation:0.01"]
    assert section["inflation"] == "0.010000"
    assert section["years"] == 30  # the builder's own horizon, not the 900 that was dropped


async def test_projection_section_reads_a_single_whatif_off_the_url(db):
    """URLSearchParams collapses repeats, so the drawer's `search` bag can only ever carry
    the LAST `whatif=`; a bare string is decoded like a one-entry list."""
    await _seed_investable_base(db)
    section = (
        await build_context(
            db, route="/projection", search={"whatif": "annual_return:0.2"}, view={}
        )
    )["projection"]
    assert section["annual_return"] == "0.200000"
    assert section["scenario_entries"] == ["annual_return:0.2"]


async def test_projection_section_with_no_scenario_still_runs_the_derived_projection(db):
    await _seed_investable_base(db)
    section = (await build_context(db, route="/projection", search={}, view={}))["projection"]
    assert section["scenario_entries"] == []
    assert section["years"] == 30


async def test_preview_summarizes_sections_with_row_counts(db):
    await _seed_two_spending_months(db)
    sections = await preview_sections(db, route="/spending", search={}, view={})
    names = [s["name"] for s in sections]
    assert names[0] == "household"
    spending = next(s for s in sections if s["name"] == "spending")
    assert spending["rows"] >= 1


async def test_spending_context_carries_both_savings_definitions(db):
    await _seed_two_spending_months(db)
    section = (await build_context(db, route="/spending", search={}, view={}))["spending"]
    assert section["living_total"] == ["2000.00", "2100.00"]
    assert section["tax_total"] == ["0.00", "0.00"]
    assert section["transfer_total"] == ["0.00", "0.00"]
    assert section["cash_savings"] == ["5000.00", "4900.00"]
    assert section["payroll_savings"] == ["0.00", "0.00"]  # no paycheck profile on file
    assert section["total_savings"] == ["5000.00", "4900.00"]
    assert section["savings_rate"] == ["0.714286", "0.700000"]
    assert section["total_savings_rate"] == ["0.714286", "0.700000"]
    # The yearly rollup rides along with its new fields, so the model can quote a year.
    assert section["yearly"]["years"][0]["months_matched"] == 2


async def test_overview_and_calendar_carry_the_living_estimates_their_pages_show(db, monkeypatch):
    """Up next's "≈ living costs" and the Calendar strip's Living costs tile both price
    day-to-day spending (2026-09-23 spec §B2); the builders fetched the calendar payload and
    dropped that half (lane B1 review, M6). One small row per month the window touches."""
    monkeypatch.setattr(clock, "product_today", lambda: date(2026, 9, 23))
    rent = SpendingCategory(name="Rent", slug="rent", sort_order=1)
    db.add(rent)
    await db.flush()
    september = date(2026, 9, 1)
    db.add(CategoryBudget(category_id=rent.id, effective_month=september, amount=Decimal("2650")))
    await db.commit()
    expected = [
        {"month": month, "amount": "2650.00", "basis": "budget", "months_in_average": None}
        for month in ("2026-09-01", "2026-10-01", "2026-11-01")
    ]
    overview = (await build_context(db, route="/", search={}, view={}))["overview"]
    calendar = (await build_context(db, route="/calendar", search={}, view={}))["calendar"]
    for section in (overview, calendar):
        assert section["living"] == expected
        assert "absent" in section["living_note"] and len(section["living_note"]) < 300
    # Nothing else moved: the events are still the calendar's own.
    assert "events" in calendar and "up_next" in overview


async def test_household_context_carries_the_latest_savings_figures(db):
    await _seed_two_spending_months(db)
    spending = (await build_context(db, route="/nonexistent", search={}, view={}))["household"][
        "spending"
    ]
    assert spending["latest_month"] == "2026-08-01"
    assert spending["latest_total"] == "2100.00"
    assert spending["latest_living_spend"] == "2100.00"
    assert spending["latest_tax_paid"] == "0.00"
    assert spending["latest_transfers"] == "0.00"
    assert spending["latest_savings_rate"] == "0.700000"
    assert spending["latest_payroll_savings"] == "0.00"
    assert spending["latest_total_savings"] == "4900.00"
    assert spending["latest_total_savings_rate"] == "0.700000"


def test_plan_until_and_vests_decode_to_the_routers_own_parameters():
    """2026-09-23 spec §R10: the page's two new knobs reach the direct call explicitly — a
    four-digit year and a 0/1 flag — and anything else in their place is dropped, never
    raised (the router's own 422s answer an out-of-range year)."""
    scenario, honored = _projection_scenario(
        ["plan_until:2075", "vests:0", "plan_until:20x5", "vests:yes", "plan_until:²⁰⁷⁵"]
    )
    assert scenario["plan_until"] == 2075 and scenario["vests"] is False
    assert honored == ["plan_until:2075", "vests:0"]
    assert _projection_scenario(["vests:1"])[0]["vests"] is True
    assert "plan_until" not in _projection_scenario(["plan_until:207"])[0]
    assert set(PROJECTION_KNOBS) >= {"plan_until", "vests", "years"}


async def test_projection_section_carries_money_lasts_phases_vests_and_the_base(db):
    await _seed_investable_base(db)
    section = (
        await build_context(
            db, route="/projection", search={}, view={"whatif": ["plan_until:2070", "vests:0"]}
        )
    )["projection"]
    assert section["scenario_entries"] == ["plan_until:2070", "vests:0"]
    assert section["plan_until"] == 2070 and section["plan_until_source"] == "knob"
    assert section["money_lasts"]["reason"] == (
        "Set retirement months to see whether the money lasts."
    )
    assert section["phases"][0]["kind"] == "working"
    assert section["drawdown"] is None and section["vests"] is None  # no grants seeded
    assert section["base_as_of"] == section["base_month"]
    assert section["base_provisional"] is False


async def test_the_projection_section_says_which_p10_is_which(db):
    # 2026-09-24 review minor 9: the payload keeps its keys, and "p10" is the OPTIMISTIC edge of
    # the reach dates but the PESSIMISTIC edge of the depletion months — so the section says how
    # the page speaks of each, and the model answers in "1 in 10 / 9 in 10".
    await _seed_investable_base(db)
    note = (await build_context(db, route="/projection", search={}, view={}))["projection"][
        "paths_note"
    ]
    assert "fi_month_p10" in note and "optimistic" in note and "1 in 10 paths reach FI" in note
    assert "lasts_until_p10" in note and "pessimistic" in note and "in 9 of 10 paths" in note
    assert "Never say p10, p50 or p90" in note and len(note) < 500


async def test_a_refused_plan_until_is_the_sections_error_not_a_crash(db):
    await _seed_investable_base(db)
    section = (
        await build_context(
            db, route="/projection", search={}, view={"whatif": ["plan_until:2000"]}
        )
    )["projection"]
    assert section["error"].startswith("plan_until must be")
    assert section["scenario_entries"] == ["plan_until:2000"]


async def test_the_comp_section_carries_the_review_drift_warnings(db):
    """The assistant reads the Comp card set the page reads (2026-12-06 comp spec §4.4): a
    review whose linked focal grants hold other than the statement's count rides along as a
    drift warning, beside the schedule's own warnings. Invented figures."""
    review = CompEvent(
        label="FY31 Focal",
        focal_year=2030,
        current_base=Decimal("150000.00"),
        refresh_rsus=Decimal("72.0000"),
        grant_price=Decimal("100.0000"),
    )
    db.add(review)
    await db.flush()
    db.add(
        RsuGrant(
            kind="refresh",
            label="FY31 Focal Grant",
            focal_year=2030,
            shares=70,
            grant_price=Decimal("100.0000"),
            first_vest_date=date(2031, 3, 19),
            cliff_pct=Decimal("0.0625"),
            comp_event_id=review.id,
        )
    )
    await db.commit()
    comp = (await build_context(db, route="/comp", search={}, view={}))["comp"]
    assert comp["drift_warnings"] == [
        "FY31 Focal: its focal grants hold 70 shares; the statement lists 72"
    ]
