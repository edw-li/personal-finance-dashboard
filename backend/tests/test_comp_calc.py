"""A comp review's computed columns and its checks against its statement (2026-12-06 spec §4).

Pure module — no DB, no HTTP, no clock — so the reviews and grants below are SimpleNamespace
stand-ins carrying exactly the columns `comp_calc` reads. Every figure is invented and every
expected value is hand-derived in its comment.

The statement semantics the metrics encode: a statement's "total unvested" ALREADY includes the
review's new grants, so `tc_after` is base + the stated value (no grant added on top), and the
equity on the table BEFORE the review is the stated value less this review's new equity.
"""

from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from app.services.comp_calc import metrics, rsu_checks, unvested_check

D = Decimal


def review(**over):
    base = dict(
        id=1,
        label="FY31 Focal",
        current_base=D("100000"),
        new_base=D("110000"),
        unvested_rsus=D("130"),
        unvested_value=D("40000"),
        unvested_as_of=date(2030, 3, 27),
        refresh_rsus=D("80"),
        grant_price=D("250"),
        split_factor=1,
        stated_annual_pay=D("130000"),
        grant_date=date(2030, 3, 11),
    )
    base.update(over)
    return SimpleNamespace(**base)


def grant(**over):
    base = dict(
        id=10,
        label="FY31 grant",
        kind="refresh",
        shares=80,
        grant_price=D("250"),
        grant_value=D("20000"),
        grant_date=date(2030, 3, 11),
        first_vest_date=date(2030, 6, 19),  # Jun 1 2030 is a Saturday: the 3rd Wednesday
        cliff_pct=D("0.0625"),
        step_pct=D("0.0625"),
        vest_quantum=1,
    )
    base.update(over)
    return SimpleNamespace(**base)


# --- metrics


def test_statement_metrics_take_unvested_as_stated_and_exclude_specials_from_annual_pay():
    special = grant(id=11, label="Special", kind="special", shares=12, grant_value=D("3000"))
    out = metrics(review(), [grant(), special])
    assert out["equity_delta"] == D("23000.00")  # focal 20000 + special 3000
    assert out["annual_pay"] == D("130000.00")  # 110000 + focal only
    assert out["annual_pay_status"] == "match"
    assert out["unvested_equity"] == D("40000.00")  # as stated, already including the grants
    assert out["unvested_before"] == D("17000.00")  # 40000 - 23000
    assert out["tc_before"] == D("117000.00")  # 100000 + 17000
    assert out["tc_after"] == D("150000.00")  # 110000 + 40000 — no double count
    assert out["equity_delta_pct"] == D("1.352941")  # 23000 / 17000


def test_legacy_review_without_linked_grants_falls_back_to_its_own_pair():
    out = metrics(review(stated_annual_pay=None), [])
    assert out["equity_delta"] == D("20000.00")  # refresh_rsus x grant_price
    assert out["annual_pay_status"] is None


def test_metrics_keys_are_the_computed_fields_of_the_wire_shape():
    """The router splats `metrics` into CompEventOut and ReviewMetricsOut: the keys ARE the
    computed fields, so a renamed key would 500 there rather than here."""
    assert set(metrics(review(), [grant()])) == {
        "base_delta",
        "base_delta_pct",
        "unvested_equity",
        "unvested_before",
        "equity_delta",
        "equity_delta_pct",
        "annual_pay",
        "annual_pay_status",
        "tc_before",
        "tc_after",
    }


def test_a_grant_without_a_stated_value_is_worth_shares_times_price():
    # 80 x 260.5 = 20840 stands in for the missing target value.
    out = metrics(review(), [grant(grant_value=None, grant_price=D("260.5"))])
    assert out["equity_delta"] == D("20840.00")
    assert out["annual_pay"] == D("130840.00")  # 110000 + 20840
    assert out["annual_pay_status"] == "differs"  # 840 off the stated 130000


def test_annual_pay_matches_within_a_dollar_of_the_statement():
    # 130000.99 is 0.99 away from the computed 130000: the statement's own rounding.
    assert metrics(review(stated_annual_pay=D("130000.99")), [grant()])["annual_pay_status"] == (
        "match"
    )
    assert metrics(review(stated_annual_pay=D("130001.00")), [grant()])["annual_pay_status"] == (
        "differs"
    )


def test_a_review_with_only_specials_adds_nothing_to_annual_pay():
    special = grant(kind="special", grant_value=D("3000"))
    out = metrics(review(stated_annual_pay=None), [special])
    assert out["equity_delta"] == D("3000.00")
    assert out["annual_pay"] == D("110000.00")  # the new base alone: specials are excluded


def test_the_open_year_with_only_a_current_base():
    # Base only: every delta is null and both TC lines collapse to the base.
    out = metrics(
        review(
            new_base=None,
            unvested_rsus=None,
            unvested_value=None,
            refresh_rsus=None,
            grant_price=None,
            stated_annual_pay=None,
        ),
        [],
    )
    assert out == {
        "base_delta": None,
        "base_delta_pct": None,
        "unvested_equity": None,
        "unvested_before": None,
        "equity_delta": None,
        "equity_delta_pct": None,
        "annual_pay": D("100000.00"),
        "annual_pay_status": None,
        "tc_before": D("100000.00"),
        "tc_after": D("100000.00"),
    }


def test_metrics_null_cascade_on_a_half_filled_legacy_pair():
    # The legacy product needs BOTH operands: a refresh count without a price is null, not 0.
    out = metrics(review(grant_price=None, stated_annual_pay=None), [])
    assert out["equity_delta"] is None
    assert out["equity_delta_pct"] is None
    assert out["unvested_before"] == D("40000.00")  # nothing of this review's to take off
    assert out["annual_pay"] == D("110000.00")
    # No stated unvested value: nothing before or after, and the TC lines read it as 0.
    bare = metrics(review(unvested_value=None), [grant()])
    assert (bare["unvested_equity"], bare["unvested_before"], bare["equity_delta_pct"]) == (
        None,
        None,
        None,
    )
    assert (bare["tc_before"], bare["tc_after"]) == (D("100000.00"), D("110000.00"))


def test_unvested_before_never_goes_negative():
    # A statement whose stated unvested is BELOW this review's new equity (a hand-typed value):
    # the equity before the review floors at 0, and the ratio over it is null, not a division.
    out = metrics(review(unvested_value=D("15000")), [grant()])
    assert out["unvested_before"] == D("0.00")
    assert out["equity_delta_pct"] is None
    assert out["tc_before"] == D("100000.00")


def test_metrics_never_divide_by_a_stored_zero():
    # A GET must not 500 on stored data the writer would reject today.
    out = metrics(review(current_base=D("0.00")), [grant()])
    assert out["base_delta"] == D("110000.00")
    assert out["base_delta_pct"] is None


def test_metrics_pin_both_sides_of_the_ratio_fence():
    # A linked grant with no stated value is shares x a 4dp price, so the equity before the
    # review can be a full-precision 0.0001 while the ratio's numerator is ~1e8: the zero guard
    # never fires and PCT_MAX_ABS is the only thing between the quantize and a ratio too large
    # to print. 100000000.9999 / 0.0001 = 1000000009999, over the fence (>= 1e12): null.
    over = metrics(
        review(unvested_value=D("100000001.00")),
        [grant(shares=1, grant_value=None, grant_price=D("100000000.9999"))],
    )
    assert over["unvested_before"] == D("0.00")  # 0.0001 renders as 0.00 ...
    assert over["equity_delta_pct"] is None  # ... and yet it is not a zero denominator
    # One price-step under: 99999999.9999 / 0.0001 = 999999999999, the largest ratio beneath.
    under = metrics(
        review(unvested_value=D("100000000.00")),
        [grant(shares=1, grant_value=None, grant_price=D("99999999.9999"))],
    )
    assert str(under["equity_delta_pct"]) == "999999999999.000000"


def test_metrics_collapse_a_negative_zero():
    # A hand-written -0.0001 x 0.0001 legacy pair is -1E-8, which quantizes to Decimal("-0.00")
    # without the `+ ZERO` collapse — only is_signed() can see it (-0.00 == 0.00 is True). With
    # no base to swamp it, annual pay carries the same product.
    out = metrics(
        review(
            current_base=D("0.00"),
            new_base=None,
            unvested_value=None,
            refresh_rsus=D("-0.0001"),
            grant_price=D("0.0001"),
            stated_annual_pay=None,
        ),
        [],
    )
    assert str(out["equity_delta"]) == "0.00" and not out["equity_delta"].is_signed()
    assert str(out["annual_pay"]) == "0.00" and not out["annual_pay"].is_signed()


def test_metrics_land_on_the_wire_scales():
    # Decimal equality ignores scale (23000.00 == 23000), so only string pins catch an
    # unquantized output.
    out = metrics(review(), [grant(), grant(id=11, kind="special", grant_value=D("3000"))])
    assert str(out["equity_delta"]) == "23000.00"
    assert str(out["unvested_before"]) == "17000.00"
    assert str(out["annual_pay"]) == "130000.00"
    assert str(out["equity_delta_pct"]) == "1.352941"
    # A one-cent pay CUT: -0.01 / 100000 = -1e-7, i.e. Decimal("-0.000000") without the collapse.
    shrunk = metrics(review(new_base=D("99999.99")), [])
    assert str(shrunk["base_delta"]) == "-0.01"
    assert str(shrunk["base_delta_pct"]) == "0.000000"


# --- the RSU-count check


def test_rsu_checks_ceil_in_statement_units_then_scale_by_the_split():
    # A pre-split statement: 4 statement shares at a 1000 conversion price for 3500 of value,
    # stored as 40 shares today (split 10).
    r = review(grant_price=D("1000"), split_factor=10)
    g = grant(shares=40, grant_value=D("3500"))
    assert rsu_checks(r, [g]) == [
        {
            "grant_id": 10,
            "label": "FY31 grant",
            "expected_shares": 40,
            "shares": 40,
            "status": "match",
        }
    ]
    assert rsu_checks(r, [grant(shares=30, grant_value=D("3500"))])[0]["status"] == "differs"


def test_rsu_checks_round_up_and_skip_what_they_cannot_check():
    # ceil(20000 / 247.5) = ceil(80.808...) = 81: a fraction of a share still rounds UP.
    assert rsu_checks(review(grant_price=D("247.5")), [grant()])[0]["expected_shares"] == 81
    # No stated value on the grant, or no usable conversion price on the review: nothing to check.
    assert rsu_checks(review(), [grant(grant_value=None)]) == []
    assert rsu_checks(review(grant_price=None), [grant()]) == []
    assert rsu_checks(review(grant_price=D("0")), [grant()]) == []


# --- the total-unvested check


def test_unvested_check_counts_grants_made_by_the_as_of_date_and_vests_after_it():
    older = grant(
        id=9,
        label="Older",
        shares=160,
        grant_value=None,
        grant_date=date(2028, 3, 8),
        first_vest_date=date(2028, 6, 21),  # Jun 1 2028 is a Thursday: the 3rd Wednesday
    )
    newer = grant()
    later = grant(
        id=12, label="Later", grant_date=date(2030, 12, 11), first_vest_date=date(2031, 3, 19)
    )
    out = unvested_check(review(unvested_rsus=D("130")), [older, newer, later], {})
    # Older: 160 over 16 quarters from Jun 2028 = 10/quarter; vests on or before Mar 27 2030 are
    # Jun 2028, Sep 2028, Dec 2028 (2nd Wed), Mar 2029, Jun 2029, Sep 2029, Dec 2029 and Mar 2030
    # (Mar 1 2030 is a Friday: the 3rd Wednesday is the 20th) = 8 vests -> 80 vested, 80
    # unvested. Newer: 80, nothing vested yet. Later: granted after the as-of date — not on that
    # statement.
    assert out["dashboard_shares"] == 160
    assert out["stated_shares"] == 130
    assert (out["difference"], out["status"]) == (30, "differs")
    assert out["by_grant"] == [
        {"grant_id": 9, "label": "Older", "unvested_shares": 80},
        {"grant_id": 10, "label": "FY31 grant", "unvested_shares": 80},
    ]
    assert out["undated_grants"] == []
    assert out["as_of"] == date(2030, 3, 27)


def test_unvested_check_states_shares_in_todays_units_and_matches():
    # A pre-split statement listing 16 unvested at split 10 is 160 shares today; the 80-share
    # grant above plus another 80 make exactly that.
    other = grant(id=11, label="Other", grant_value=None)
    out = unvested_check(review(unvested_rsus=D("16"), split_factor=10), [grant(), other], {})
    assert (out["stated_shares"], out["dashboard_shares"], out["difference"]) == (160, 160, 0)
    assert out["status"] == "match"


def test_unvested_check_applies_the_company_exceptions():
    # 160 shares from Jun 19 2030: 10 vest then and 10 on Sep 18 2030 (Sep 1 2030 is a Sunday:
    # the 3rd Wednesday is the 18th). As of Sep 19 that is 20 vested, 140 unvested — unless the
    # company moved Sep 18's vest past the as-of day, which leaves those 10 unvested too.
    held = grant(shares=160)
    as_of = review(unvested_as_of=date(2030, 9, 19), unvested_rsus=D("150"))
    assert unvested_check(as_of, [held], {})["dashboard_shares"] == 140
    moved = {date(2030, 9, 18): date(2030, 9, 20)}
    assert unvested_check(as_of, [held], moved)["dashboard_shares"] == 150
    assert unvested_check(as_of, [held], moved)["status"] == "match"


def test_unvested_check_is_incomplete_while_a_grant_has_no_date():
    # Its first vest (Jun 19 2030) comes after the as-of day (Mar 27): granted either side of it.
    out = unvested_check(review(), [grant(grant_date=None)], {})
    assert out["status"] == "incomplete"
    assert out["undated_grants"] == ["FY31 grant"]


def test_unvested_check_places_an_undated_grant_by_its_first_vest():
    # No grant vests before it is made (the writer holds first_vest_date >= grant_date), so an
    # undated grant first vesting on or before the as-of day was on that statement. As of Mar 20
    # 2030 (Mar 1 is a Friday: the 3rd Wednesday): 160 shares from Dec 12 2029 (the 2nd
    # Wednesday) have vested 10 then and 10 on Mar 20 -> 140 left; 80 shares first vesting ON the
    # day have vested 5 -> 75 left; the dated grant's 80 start in June. 140 + 75 + 80 = 295.
    vesting = grant(
        id=11,
        label="Undated, vesting",
        shares=160,
        grant_value=None,
        grant_date=None,
        first_vest_date=date(2029, 12, 12),
    )
    on_the_day = grant(
        id=12,
        label="Undated, on the day",
        grant_value=None,
        grant_date=None,
        first_vest_date=date(2030, 3, 20),
    )
    statement = review(unvested_as_of=date(2030, 3, 20), unvested_rsus=D("295"))
    out = unvested_check(statement, [vesting, on_the_day, grant()], {})
    assert (out["dashboard_shares"], out["status"], out["undated_grants"]) == (295, "match", [])
    assert out["by_grant"] == [
        {"grant_id": 11, "label": "Undated, vesting", "unvested_shares": 140},
        {"grant_id": 12, "label": "Undated, on the day", "unvested_shares": 75},
        {"grant_id": 10, "label": "FY31 grant", "unvested_shares": 80},
    ]
    # Only an undated grant first vesting AFTER the as-of day (Jun 19) keeps the check open.
    later = grant(id=13, label="Undated, later", grant_value=None, grant_date=None)
    out = unvested_check(statement, [vesting, on_the_day, grant(), later], {})
    assert (out["dashboard_shares"], out["status"], out["undated_grants"]) == (
        295,
        "incomplete",
        ["Undated, later"],
    )


def test_unvested_check_names_a_grant_it_cannot_schedule_instead_of_failing():
    # A hand-edited 30% cliff leaves 11.2 quarterly steps: no honest count, so the grant is named
    # (and left out of the sum) exactly like an undated one — a read must never raise.
    bad = grant(id=11, label="Hand-edited", cliff_pct=D("0.3"))
    out = unvested_check(review(), [grant(), bad], {})
    assert out["status"] == "incomplete"
    assert out["undated_grants"] == ["Hand-edited (cannot be scheduled)"]
    assert out["dashboard_shares"] == 80


def test_unvested_check_needs_a_count_and_a_date():
    assert unvested_check(review(unvested_as_of=None), [grant()], {}) is None
    assert unvested_check(review(unvested_rsus=None), [grant()], {}) is None
