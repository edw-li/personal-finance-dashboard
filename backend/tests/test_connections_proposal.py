"""The month proposal: which reading counts and where each balance comes from (2026-12-17
account connections spec §8.1, §8.2).

Pure module, so no database: the caller's facts are plain dataclasses. Every institution,
account and figure is invented.
"""

from datetime import date
from decimal import Decimal
from functools import partial

import pytest

from app.services.connections.proposal import (
    READING_WINDOW_DAYS,
    SOURCES,
    AccountFact,
    Feed,
    ProposalRow,
    Reading,
    RuleFact,
    build_proposal,
    derived_parent_ids,
    holding_divides,
    rule_label,
    select_reading,
    summarize,
    window_end,
)
from app.services.connections.providers.base import Holding

D = Decimal
JAN = date(2027, 1, 1)
DEC = date(2026, 12, 1)


def acct(account_id, *, active=True, component=False, parent=None, person=None):
    return AccountFact(
        id=account_id,
        name=f"Account {account_id}",
        is_active=active,
        is_component=component,
        parent_account_id=parent,
        person_id=person,
    )


def reading(day, balance, currency="USD"):
    return Reading(reading_date=day, balance=D(balance), currency=currency)


def direct(cid, account_id, read, *, institution="Example Bank", invert=False):
    return Feed(
        connection_account_id=cid,
        institution_name=institution,
        person_id=None,
        mode="direct",
        account_id=account_id,
        invert_sign=invert,
        reading=read,
    )


def split(cid, members, read, *, institution="Example Plan", person=None, invert=False):
    return Feed(
        connection_account_id=cid,
        institution_name=institution,
        person_id=person,
        mode="split",
        account_id=None,
        invert_sign=invert,
        reading=read,
        members=tuple(members),
    )


def nothing(_person, _start, _end):
    return dict.fromkeys(("pre_tax", "roth", "after_tax", "employer_match"), D("0"))


def propose(
    accounts,
    *,
    prior=None,
    prior_as_of=DEC,
    feeds=(),
    rules=(),
    contributions=nothing,
    awaiting=True,
):
    return build_proposal(
        month=JAN,
        accounts=accounts,
        prior=prior,
        prior_as_of=prior_as_of,
        feeds=feeds,
        rules=rules,
        contributions=contributions,
        awaiting=awaiting,
    )


def by_id(rows):
    return {row.account_id: row for row in rows}


# -- The reading window (§8.1) -------------------------------------------------------------


def test_the_window_is_the_first_ten_days():
    assert READING_WINDOW_DAYS == 10
    assert window_end(JAN) == date(2027, 1, 10)
    assert window_end(date(2027, 2, 1)) == date(2027, 2, 10)


def test_the_sources_in_precedence_order():
    assert SOURCES == ("synced", "estimated", "rule", "carried", "none")


@pytest.mark.parametrize(
    ("day", "counts"),
    [
        (date(2026, 12, 31), False),  # the last day of the month before
        (date(2027, 1, 1), True),  # the 1st
        (date(2027, 1, 10), True),  # the 10th
        (date(2027, 1, 11), False),  # the 11th
    ],
)
def test_the_windows_edges(day, counts):
    picked = select_reading([reading(day, "1.00")], JAN)
    assert (picked is not None) is counts


def test_the_earliest_reading_in_the_window_counts():
    readings = [
        reading(date(2027, 1, 7), "7.00"),
        reading(date(2027, 1, 11), "11.00"),
        reading(date(2027, 1, 2), "2.00"),
        reading(date(2026, 12, 31), "31.00"),
        reading(date(2027, 1, 5), "5.00"),
    ]
    assert select_reading(readings, JAN) == reading(date(2027, 1, 2), "2.00")


def test_no_reading_in_the_window_is_none():
    assert select_reading([], JAN) is None


# -- Derived parents --------------------------------------------------------------------------


def test_a_derived_parent_has_a_flagged_linked_component():
    accounts = [
        acct(10),
        acct(11, component=True, parent=10),
        acct(20),
        acct(21, component=False, parent=20),  # linked but unflagged: counts on its own
        acct(30, component=True, parent=99),  # a parent nobody can name
        acct(40),
        acct(41, active=False, component=True, parent=40),  # every component retired
        acct(50),
        acct(51, component=True, parent=50),
        acct(52, active=False, component=True, parent=50),  # one retired beside a live one
    ]
    assert derived_parent_ids(accounts) == {10, 50}


def test_a_parent_whose_components_are_all_retired_is_proposed_like_any_account():
    # The Monthly update gives such a parent a box of its own: nothing live sums into it.
    accounts = [
        acct(40),
        acct(41, active=False, component=True, parent=40),
        acct(42, active=False, component=True, parent=40),
    ]
    rows = propose(accounts, prior={40: D("1200.00"), 41: D("700.00"), 42: D("500.00")})
    assert rows == [ProposalRow(40, "carried", D("1200.00"), None, None, None)]

    read = propose(
        accounts,
        prior={40: D("1200.00")},
        feeds=[direct(100, 40, reading(date(2027, 1, 2), "1250.00"))],
    )
    assert [(row.account_id, row.source, row.value) for row in read] == [
        (40, "synced", D("1250.00"))
    ]


# -- Rule wording -----------------------------------------------------------------------------


def test_rule_labels():
    assert rule_label(RuleFact(1, "carry_forward", None)) == "Stays the same"
    assert rule_label(RuleFact(1, "monthly_step", D("-50.00"))) == "Changes by -50.00 each month"
    assert rule_label(RuleFact(1, "monthly_step", D("25"))) == "Changes by +25.00 each month"
    assert (
        rule_label(RuleFact(1, "monthly_step", D("-1250.5"))) == "Changes by -1,250.50 each month"
    )


# -- Rows: one per active, non-derived account, in order (§8.2) -------------------------------


def test_one_row_per_active_account_that_is_not_a_derived_parent_in_the_given_order():
    accounts = [
        acct(5),
        acct(3, active=False),
        acct(10),
        acct(11, component=True, parent=10),
        acct(1),
    ]
    rows = propose(accounts, prior={5: D("1.00"), 3: D("2.00"), 10: D("3.00"), 11: D("3.00")})
    assert [row.account_id for row in rows] == [5, 11, 1]


def test_a_synced_row_is_the_reading():
    rows = propose(
        [acct(1)],
        prior={1: D("900.00")},
        feeds=[direct(100, 1, reading(date(2027, 1, 2), "1500.25"))],
    )
    assert rows == [
        ProposalRow(
            account_id=1,
            source="synced",
            value=D("1500.25"),
            reading_date=date(2027, 1, 2),
            label="Example Bank",
            note=None,
        )
    ]


def test_several_feeds_into_one_account_are_summed():
    rows = propose(
        [acct(1)],
        feeds=[
            direct(100, 1, reading(date(2027, 1, 2), "100.00")),
            direct(101, 1, reading(date(2027, 1, 4), "250.50"), institution="Sample Credit Union"),
            direct(102, 1, reading(date(2027, 1, 3), "0.25")),
        ],
    )
    row = rows[0]
    assert row.source == "synced"
    assert row.value == D("350.75")
    # The latest reading used: the date the row is "as of".
    assert row.reading_date == date(2027, 1, 4)
    assert row.label == "Example Bank, Sample Credit Union"
    assert row.note is None


def test_the_sign_flips_for_a_liability():
    rows = propose(
        [acct(1)],
        feeds=[direct(100, 1, reading(date(2027, 1, 1), "1234.56"), invert=True)],
    )
    assert rows[0].value == D("-1234.56")


def test_a_reading_with_no_currency_counts_as_us_dollars():
    rows = propose([acct(1)], feeds=[direct(100, 1, reading(date(2027, 1, 1), "5.00", None))])
    assert rows[0].source == "synced"


def test_one_feed_without_a_reading_keeps_the_row_from_syncing():
    rows = propose(
        [acct(1)],
        prior={1: D("800.00")},
        feeds=[
            direct(100, 1, reading(date(2027, 1, 2), "100.00")),
            direct(101, 1, None, institution="Sample Credit Union"),
        ],
    )
    row = rows[0]
    assert row.source == "carried"
    assert row.value == D("800.00")
    assert row.reading_date is None
    assert row.label is None
    assert row.note == "No reading yet from Sample Credit Union"


def test_a_feed_in_another_currency_keeps_the_row_from_syncing():
    rows = propose(
        [acct(1)],
        prior={1: D("800.00")},
        feeds=[direct(100, 1, reading(date(2027, 1, 2), "100.00", "CAD"))],
    )
    assert rows[0].source == "carried"
    assert rows[0].note == "Example Bank reports CAD, not US dollars"


def test_every_problem_is_named_once():
    rows = propose(
        [acct(1)],
        feeds=[
            direct(100, 1, None),
            direct(101, 1, None),
            direct(102, 1, reading(date(2027, 1, 2), "1.00", "EUR"), institution="Sample Bank"),
        ],
    )
    assert rows[0].source == "none"
    assert rows[0].value is None
    assert (
        rows[0].note == "No reading yet from Example Bank; Sample Bank reports EUR, not US dollars"
    )


def test_a_gone_account_or_a_login_needing_a_reconnect_simply_has_no_reading():
    # The caller hands over feeds on logins that are not removed; one the provider stopped
    # listing reads nothing new, so the window finds nothing and the row says so.
    rows = propose([acct(1)], prior={1: D("10.00")}, feeds=[direct(100, 1, None)])
    assert (rows[0].source, rows[0].value, rows[0].note) == (
        "carried",
        D("10.00"),
        "No reading yet from Example Bank",
    )


def test_a_missing_reading_is_said_only_while_one_may_still_arrive():
    # Once the month's window has shut (or before it opens) "no reading yet" is not true and
    # would sit on every month from before the account was linked. The row still falls
    # through; a problem with a reading that did arrive is still said.
    feeds = [
        direct(100, 1, None),
        direct(101, 1, reading(date(2027, 1, 2), "1.00", "EUR"), institution="Sample Bank"),
        direct(102, 2, None),
    ]
    rows = by_id(
        propose(
            [acct(1), acct(2)],
            prior={1: D("10.00"), 2: D("20.00")},
            feeds=feeds,
            awaiting=False,
        )
    )
    assert (rows[1].source, rows[1].value) == ("carried", D("10.00"))
    assert rows[1].note == "Sample Bank reports EUR, not US dollars"
    assert (rows[2].source, rows[2].value, rows[2].note) == ("carried", D("20.00"), None)


def test_a_split_without_its_reading_says_nothing_once_the_window_has_shut():
    feed = split(200, [(1, "pre_tax"), (2, "employer_match")], None, institution="Example Plan")
    prior = {1: D("100.00"), 2: D("50.00")}
    shut = by_id(propose([acct(1), acct(2)], prior=prior, feeds=[feed], awaiting=False))
    assert [(shut[i].source, shut[i].note) for i in (1, 2)] == [("carried", None)] * 2
    still_open = by_id(propose([acct(1), acct(2)], prior=prior, feeds=[feed]))
    assert still_open[1].note == "No reading yet from Example Plan"


def test_a_rule_steps_last_months_value():
    rows = propose(
        [acct(1), acct(2)],
        prior={1: D("18000.00"), 2: D("700.00")},
        rules=[RuleFact(1, "monthly_step", D("-50.00")), RuleFact(2, "carry_forward", None)],
    )
    assert rows == [
        ProposalRow(1, "rule", D("17950.00"), None, "Changes by -50.00 each month", None),
        ProposalRow(2, "rule", D("700.00"), None, "Stays the same", None),
    ]


def test_a_rule_without_a_prior_value_has_nothing_to_step_from():
    rows = propose(
        [acct(1), acct(2)],
        prior={2: D("5.00")},
        rules=[RuleFact(1, "monthly_step", D("-50.00"))],
    )
    assert (rows[0].source, rows[0].value) == ("none", None)
    assert (rows[1].source, rows[1].value) == ("carried", D("5.00"))


def test_carried_and_none():
    rows = propose([acct(1), acct(2)], prior={1: D("0.00")})
    assert (rows[0].source, rows[0].value, rows[0].label, rows[0].note) == (
        "carried",
        D("0.00"),
        None,
        None,
    )
    assert (rows[1].source, rows[1].value) == ("none", None)


def test_no_prior_month_leaves_only_synced_rows():
    rows = propose(
        [acct(1), acct(2), acct(3), acct(4)],
        prior=None,
        prior_as_of=None,
        feeds=[
            direct(100, 1, reading(date(2027, 1, 1), "1.00")),
            split(200, [(2, "pre_tax"), (3, "roth")], reading(date(2027, 1, 1), "10.00")),
        ],
        rules=[RuleFact(4, "carry_forward", None)],
    )
    assert [(row.source, row.value) for row in rows] == [
        ("synced", D("1.00")),
        ("none", None),
        ("none", None),
        ("none", None),
    ]


# -- Precedence in every pairing --------------------------------------------------------------


def precedence_case(*, synced, estimated, rule, carried):
    """Account 1 with whichever of the four sources are offered (each but the last needs a
    prior value, so `carried` decides whether last month has one for it)."""
    prior = {1: D("100.00"), 2: D("300.00")} if carried else {2: D("300.00")}
    feeds = []
    if synced:
        feeds.append(direct(100, 1, reading(date(2027, 1, 2), "111.00")))
    if estimated:
        feeds.append(split(200, [(1, "pre_tax"), (2, "none")], reading(date(2027, 1, 3), "440.00")))
    rules = [RuleFact(1, "monthly_step", D("5.00"))] if rule else []
    return by_id(propose([acct(1), acct(2)], prior=prior, feeds=feeds, rules=rules))[1]


@pytest.mark.parametrize(
    ("offered", "source", "value"),
    [
        ({"synced", "estimated", "rule", "carried"}, "synced", "111.00"),
        ({"synced", "estimated"}, "synced", "111.00"),
        ({"synced", "rule", "carried"}, "synced", "111.00"),
        ({"synced", "carried"}, "synced", "111.00"),
        ({"synced"}, "synced", "111.00"),
        ({"estimated", "rule", "carried"}, "estimated", "110.00"),
        ({"estimated", "carried"}, "estimated", "110.00"),
        ({"rule", "carried"}, "rule", "105.00"),
        ({"carried"}, "carried", "100.00"),
        (set(), "none", None),
    ],
)
def test_precedence(offered, source, value):
    row = precedence_case(
        synced="synced" in offered,
        estimated="estimated" in offered,
        rule="rule" in offered,
        carried="carried" in offered,
    )
    assert row.source == source
    assert row.value == (None if value is None else D(value))


def test_a_rule_without_a_prior_value_cannot_beat_none():
    row = precedence_case(synced=False, estimated=False, rule=True, carried=False)
    assert (row.source, row.value) == ("none", None)


def test_a_failed_sync_falls_through_to_each_lower_source_with_its_note():
    def case(**offered):
        prior = {1: D("100.00"), 2: D("300.00")} if offered.get("carried") else {2: D("300.00")}
        feeds = [direct(100, 1, None)]
        if offered.get("estimated"):
            feeds.append(
                split(200, [(1, "pre_tax"), (2, "none")], reading(date(2027, 1, 3), "440.00"))
            )
        rules = [RuleFact(1, "monthly_step", D("5.00"))] if offered.get("rule") else []
        return by_id(propose([acct(1), acct(2)], prior=prior, feeds=feeds, rules=rules))[1]

    note = "No reading yet from Example Bank"
    for offered, source in [
        ({"estimated": True, "carried": True}, "estimated"),
        ({"rule": True, "carried": True}, "rule"),
        ({"carried": True}, "carried"),
        ({}, "none"),
    ]:
        row = case(**offered)
        assert (row.source, row.note) == (source, note)


def test_a_split_member_with_a_rule_is_estimated_while_the_split_has_a_reading():
    accounts = [acct(1), acct(2)]
    prior = {1: D("100.00"), 2: D("300.00")}
    rules = [RuleFact(1, "monthly_step", D("5.00"))]
    members = [(1, "pre_tax"), (2, "none")]
    read = propose(
        accounts,
        prior=prior,
        feeds=[split(200, members, reading(date(2027, 1, 3), "440.00"))],
        rules=rules,
    )
    assert by_id(read)[1].source == "estimated"
    unread = propose(accounts, prior=prior, feeds=[split(200, members, None)], rules=rules)
    assert (by_id(unread)[1].source, by_id(unread)[1].value) == ("rule", D("105.00"))
    assert by_id(unread)[1].note == "No reading yet from Example Plan"


# -- Estimated rows (§8.3, §8.4) --------------------------------------------------------------


def test_an_estimated_split_grows_old_money_and_places_new_money():
    calls = []

    def contributions(person, start, end):
        calls.append((person, start, end))
        return {
            "pre_tax": D("100.00"),
            "roth": D("40.00"),
            "after_tax": D("0"),
            "employer_match": D("0"),
        }

    accounts = [acct(31, person=7), acct(32), acct(33)]
    rows = propose(
        accounts,
        prior={31: D("1000.00"), 32: D("3000.00"), 33: D("0.00")},
        prior_as_of=date(2026, 12, 3),
        feeds=[
            split(
                200,
                [(31, "pre_tax"), (32, "none"), (33, "roth")],
                reading(date(2027, 1, 4), "4540.00"),
                person=7,
            )
        ],
        contributions=contributions,
    )
    # T = 4,540, C = 140, P = 4,000: g = 1.1. Each row names the split it is one part of.
    day, plan = date(2027, 1, 4), "Example Plan"
    assert rows == [
        ProposalRow(31, "estimated", D("1200.00"), day, plan, None, group=200),
        ProposalRow(32, "estimated", D("3300.00"), day, plan, None, group=200),
        ProposalRow(33, "estimated", D("40.00"), day, plan, None, group=200),
    ]
    # From last month's snapshot through the reading, once per person.
    assert calls == [(7, date(2026, 12, 3), date(2027, 1, 4))]


def test_the_members_person_wins_over_the_logins():
    def contributions(person, _start, _end):
        amount = {1: D("100.00"), 2: D("60.00")}[person]
        return {"pre_tax": amount, "roth": D("0"), "after_tax": D("0"), "employer_match": D("0")}

    rows = propose(
        [acct(51, person=1), acct(52)],
        prior={51: D("1000.00"), 52: D("1000.00")},
        feeds=[
            split(
                200,
                [(51, "pre_tax"), (52, "pre_tax")],
                reading(date(2027, 1, 2), "2360.00"),
                person=2,
            )
        ],
        contributions=contributions,
    )
    # C = 160, g = 2,200 / 2,000 = 1.1: 1,100 + 100 and 1,100 + 60.
    assert [row.value for row in rows] == [D("1200.00"), D("1160.00")]


def test_members_sharing_a_person_and_a_kind_share_its_contribution_equally():
    def contributions(_person, _start, _end):
        return {
            "pre_tax": D("100.01"),
            "roth": D("0"),
            "after_tax": D("0"),
            "employer_match": D("0"),
        }

    rows = propose(
        [acct(43), acct(42), acct(41)],
        prior={41: D("1000.00"), 42: D("1000.00"), 43: D("2000.00")},
        feeds=[
            split(
                200,
                [(43, "employer_match"), (42, "pre_tax"), (41, "pre_tax")],
                reading(date(2027, 1, 2), "4500.01"),
                person=3,
            )
        ],
        contributions=contributions,
    )
    # 100.01 shared: 50.01 to id 41 (the lowest), 50.00 to 42. g = 4,400 / 4,000 = 1.1.
    assert {row.account_id: row.value for row in rows} == {
        41: D("1150.01"),
        42: D("1150.00"),
        43: D("2200.00"),
    }


def test_no_person_means_pure_proportional_growth():
    def contributions(_person, _start, _end):
        raise AssertionError("nobody to price")

    rows = propose(
        [acct(1), acct(2)],
        prior={1: D("1000.00"), 2: D("3000.00")},
        feeds=[split(200, [(1, "pre_tax"), (2, "roth")], reading(date(2027, 1, 2), "4400.00"))],
        contributions=contributions,
    )
    assert [row.value for row in rows] == [D("1100.00"), D("3300.00")]


def test_a_split_member_left_out_of_the_rows_still_holds_its_share():
    # An inactive member keeps the money it held, so it still takes its share of the total.
    rows = propose(
        [acct(1), acct(2, active=False)],
        prior={1: D("1000.00"), 2: D("1000.00")},
        feeds=[split(200, [(1, "pre_tax"), (2, "roth")], reading(date(2027, 1, 2), "2200.00"))],
    )
    assert [(row.account_id, row.value) for row in rows] == [(1, D("1100.00"))]


def test_an_impossible_split_falls_through():
    rows = propose(
        [acct(1), acct(2)],
        prior={1: D("-5.00"), 2: D("100.00")},
        feeds=[split(200, [(1, "pre_tax"), (2, "roth")], reading(date(2027, 1, 2), "200.00"))],
    )
    said = "The Example Plan total could not be split across its accounts this month"
    assert [(row.source, row.value, row.note) for row in rows] == [
        ("carried", D("-5.00"), said),
        ("carried", D("100.00"), said),
    ]


def test_a_split_with_nothing_to_grow_from_says_so_whatever_the_day():
    # Last month has no snapshot: the reading is there, yet no member can be estimated.
    rows = propose(
        [acct(1), acct(2)],
        prior=None,
        feeds=[split(200, [(1, "pre_tax"), (2, "roth")], reading(date(2027, 1, 2), "200.00"))],
        awaiting=False,
    )
    said = "The Example Plan total could not be split across its accounts this month"
    assert [(row.source, row.value, row.note) for row in rows] == [
        ("none", None, said),
        ("none", None, said),
    ]


def test_a_split_reading_in_another_currency_makes_no_estimate():
    rows = propose(
        [acct(1), acct(2)],
        prior={1: D("1.00"), 2: D("1.00")},
        feeds=[split(200, [(1, "pre_tax"), (2, "roth")], reading(date(2027, 1, 2), "2.00", "GBP"))],
    )
    assert [(row.source, row.note) for row in rows] == [
        ("carried", "Example Plan reports GBP, not US dollars"),
        ("carried", "Example Plan reports GBP, not US dollars"),
    ]


def test_a_missing_snapshot_date_starts_the_contributions_on_last_months_first():
    calls = []

    def contributions(person, start, end):
        calls.append((person, start, end))
        return nothing(person, start, end)

    propose(
        [acct(1), acct(2)],
        prior={1: D("1.00"), 2: D("1.00")},
        prior_as_of=None,
        feeds=[
            split(200, [(1, "pre_tax"), (2, "roth")], reading(date(2027, 1, 5), "2.00"), person=4)
        ],
        contributions=contributions,
    )
    assert calls == [(4, DEC, date(2027, 1, 5))]


# -- Summary (§10.4) --------------------------------------------------------------------------


def test_summarize_counts_sources_and_the_rows_whose_stored_value_differs():
    rows = [
        ProposalRow(1, "synced", D("10.00"), JAN, "Example Bank", None),
        ProposalRow(2, "synced", D("20.00"), JAN, "Example Bank", None),
        ProposalRow(3, "estimated", D("30.00"), JAN, "Example Plan", None),
        ProposalRow(4, "rule", D("40.00"), None, "Stays the same", None),
        ProposalRow(5, "carried", D("50.00"), None, None, None),
        ProposalRow(6, "none", None, None, None, None),
        ProposalRow(7, "synced", D("70.00"), JAN, "Example Bank", None),
    ]
    stored = {
        1: D("10.00"),  # same
        2: D("21.00"),  # differs
        3: D("30.5"),  # differs
        4: D("40"),  # same value, other scale
        5: D("55.00"),  # carried rows never count
        6: D("60.00"),
        # 7 has no stored value: nothing to differ from
    }
    assert summarize(rows, stored) == {
        "synced": 3,
        "estimated": 1,
        "rule": 1,
        "carried": 1,
        "none": 1,
        "differs": 2,
    }
    assert summarize(rows, None)["differs"] == 0


# -- A split by ESPP shares (§8.5) ---------------------------------------------------------


def counted(day, balance, units, price, currency="USD"):
    return Reading(
        reading_date=day,
        balance=D(balance),
        currency=currency,
        stock_units=None if units is None else D(units),
        stock_price=None if price is None else D(price),
    )


def by_shares(cid, espp, rest, read, *, lots="0", institution="Example Brokerage", invert=False):
    return Feed(
        connection_account_id=cid,
        institution_name=institution,
        person_id=None,
        mode="split",
        account_id=None,
        invert_sign=invert,
        reading=read,
        members=((espp, "espp"), (rest, "rest")),
        lot_units=None if lots is None else D(lots),
    )


def test_a_split_by_shares_reads_both_rows_from_one_reading():
    # 300 shares at 20.00 and 150.00 in cash; 200 of the shares are unsold lots.
    read = counted(date(2027, 1, 2), "6150.00", "300", "20.00")
    rows = by_id(propose([acct(1), acct(2)], feeds=[by_shares(9, 1, 2, read, lots="200")]))
    # Both rows name the split they are the two parts of.
    day, broker = date(2027, 1, 2), "Example Brokerage"
    assert rows[1] == ProposalRow(1, "synced", D("4000.00"), day, broker, None, group=9)
    assert rows[2] == ProposalRow(2, "synced", D("2150.00"), day, broker, None, group=9)


def test_a_split_by_shares_needs_nothing_from_last_month():
    # The 401(k) split grows last month's figures; this one follows from the reading alone.
    read = counted(JAN, "6150.00", "300", "20.00")
    rows = by_id(
        propose([acct(1), acct(2)], prior=None, feeds=[by_shares(9, 1, 2, read, lots="200")])
    )
    assert (rows[1].source, rows[1].value) == ("synced", D("4000.00"))
    assert (rows[2].source, rows[2].value) == ("synced", D("2150.00"))


def test_a_split_by_shares_beats_a_rule_and_last_months_value():
    read = counted(JAN, "6150.00", "300", "20.00")
    rows = by_id(
        propose(
            [acct(1), acct(2)],
            prior={1: D("1.00"), 2: D("2.00")},
            feeds=[by_shares(9, 1, 2, read, lots="200")],
            rules=[RuleFact(1, "carry_forward", None)],
        )
    )
    assert [rows[1].source, rows[2].source] == ["synced", "synced"]


def test_a_split_by_shares_flips_both_signs_when_stored_as_negative():
    read = counted(JAN, "6150.00", "300", "20.00")
    rows = by_id(
        propose([acct(1), acct(2)], feeds=[by_shares(9, 1, 2, read, lots="200", invert=True)])
    )
    assert (rows[1].value, rows[2].value) == (D("-4000.00"), D("-2150.00"))


def test_lots_the_account_cannot_cover_are_said_on_both_rows():
    read = counted(JAN, "6150.00", "300", "20.00")
    rows = by_id(propose([acct(1), acct(2)], feeds=[by_shares(9, 1, 2, read, lots="500")]))
    said = (
        "Example Brokerage holds fewer shares than your unsold ESPP lots; check the lots on "
        "the ESPP page and mark any you sold"
    )
    assert (rows[1].source, rows[1].value, rows[1].note) == ("synced", D("6000.00"), said)
    assert (rows[2].source, rows[2].value, rows[2].note) == ("synced", D("150.00"), said)


def test_lots_that_were_not_gathered_are_not_no_lots():
    # Dividing by nothing would put every share in the other row: no figure instead.
    read = counted(JAN, "6150.00", "300", "20.00")
    rows = by_id(propose([acct(1), acct(2)], feeds=[by_shares(9, 1, 2, read, lots=None)]))
    said = "The Example Brokerage total could not be split across its accounts this month"
    assert [(row.source, row.value, row.note) for row in rows.values()] == [
        ("none", None, said),
        ("none", None, said),
    ]


def test_a_reader_with_no_unsold_lots_has_everything_in_the_rest():
    read = counted(JAN, "6150.00", "300", "20.00")
    rows = by_id(propose([acct(1), acct(2)], feeds=[by_shares(9, 1, 2, read, lots="0")]))
    assert (rows[1].value, rows[2].value) == (D("0.00"), D("6150.00"))


def test_a_reading_without_a_share_count_cannot_be_split_and_says_so_whatever_the_day():
    read = reading(JAN, "6150.00")
    rows = by_id(
        propose(
            [acct(1), acct(2), acct(3)],
            prior={1: D("10.00"), 2: D("20.00")},
            feeds=[by_shares(9, 1, 2, read, lots="200"), by_shares(8, 3, 4, read, lots="200")],
            rules=[RuleFact(2, "monthly_step", D("5.00"))],
            awaiting=False,
        )
    )
    said = "The Example Brokerage total could not be split across its accounts this month"
    assert rows[1] == ProposalRow(1, "carried", D("10.00"), None, None, said)
    assert rows[2] == ProposalRow(2, "rule", D("25.00"), None, "Changes by +5.00 each month", said)
    assert rows[3] == ProposalRow(3, "none", None, None, None, said)


def test_shares_with_no_price_cannot_be_split():
    read = counted(JAN, "6150.00", "300", None)
    rows = by_id(propose([acct(1), acct(2)], feeds=[by_shares(9, 1, 2, read, lots="200")]))
    assert [rows[1].source, rows[2].source] == ["none", "none"]
    assert rows[1].note == rows[2].note
    assert rows[1].note is not None and "could not be split" in rows[1].note


def test_a_split_by_shares_in_another_currency_is_not_split():
    read = counted(JAN, "6150.00", "300", "20.00", currency="CAD")
    rows = by_id(propose([acct(1), acct(2)], feeds=[by_shares(9, 1, 2, read, lots="200")]))
    assert [rows[1].source, rows[2].source] == ["none", "none"]
    assert rows[1].note == "Example Brokerage reports CAD, not US dollars"


def test_a_split_by_shares_without_a_reading_says_so_only_while_one_may_arrive():
    feeds = [by_shares(9, 1, 2, None, lots="200")]
    waiting = by_id(propose([acct(1), acct(2)], feeds=feeds, awaiting=True))
    assert waiting[1].note == waiting[2].note == "No reading yet from Example Brokerage"
    shut = by_id(propose([acct(1), acct(2)], feeds=feeds, awaiting=False))
    assert shut[1].note is None and shut[2].note is None


def test_a_member_left_out_of_the_rows_still_holds_its_half():
    read = counted(JAN, "6150.00", "300", "20.00")
    rows = propose([acct(1), acct(2, active=False)], feeds=[by_shares(9, 1, 2, read, lots="200")])
    assert [(row.account_id, row.value) for row in rows] == [(1, D("4000.00"))]


def test_the_reading_for_a_split_by_shares_is_the_earliest_that_counted_the_shares():
    plain = reading(date(2027, 1, 1), "6000.00")
    first = counted(date(2027, 1, 3), "6150.00", "300", "20.00")
    later = counted(date(2027, 1, 4), "6200.00", "300", "20.10")
    assert select_reading([later, plain, first], JAN) == plain
    assert select_reading([later, plain, first], JAN, counted=True) == first
    # None of them counted the shares: the earliest reading, so the row can say why.
    assert select_reading([plain], JAN, counted=True) == plain
    assert select_reading([], JAN, counted=True) is None
    # Outside the window a count does not help.
    late = counted(date(2027, 1, 11), "6150.00", "300", "20.00")
    assert select_reading([late], JAN, counted=True) is None


def test_a_count_that_came_without_a_price_does_not_hold_the_month_to_its_day():
    unpriced = counted(date(2027, 1, 1), "6100.00", "300", None)
    priced = counted(date(2027, 1, 2), "6150.00", "300", "20.00")
    assert select_reading([unpriced, priced], JAN, counted=True) == priced
    # Alone, the unpriced day is still the month's reading, and says it cannot be split.
    assert select_reading([unpriced], JAN, counted=True) == unpriced
    # An account that holds none of the stock needs no price: its count is whole.
    none_held = counted(date(2027, 1, 1), "6100.00", "0", None)
    assert select_reading([none_held, priced], JAN, counted=True) == none_held
    rows = by_id(
        propose(
            [acct(1), acct(2)],
            feeds=[
                by_shares(
                    9, 1, 2, select_reading([unpriced, priced], JAN, counted=True), lots="200"
                )
            ],
        )
    )
    assert (rows[1].value, rows[2].value) == (D("4000.00"), D("2150.00"))


def test_rows_read_by_shares_count_as_synced_in_the_summary():
    read = counted(JAN, "6150.00", "300", "20.00")
    rows = propose([acct(1), acct(2)], feeds=[by_shares(9, 1, 2, read, lots="200")])
    assert summarize(rows, {1: D("1.00"), 2: D("2150.00")}) == {
        "synced": 2,
        "estimated": 0,
        "rule": 0,
        "carried": 0,
        "none": 0,
        "differs": 1,
    }


def test_half_a_split_by_shares_gives_no_figure_and_never_an_estimate():
    # One member's account was deleted: what is left names a share kind and is not a split.
    read = counted(JAN, "6150.00", "300", "20.00")
    half = Feed(
        connection_account_id=9,
        institution_name="Example Brokerage",
        person_id=None,
        mode="split",
        account_id=None,
        invert_sign=False,
        reading=read,
        members=((2, "rest"),),
        lot_units=D("200"),
    )
    rows = by_id(propose([acct(2)], prior={2: D("20.00")}, feeds=[half]))
    assert rows[2] == ProposalRow(
        2,
        "carried",
        D("20.00"),
        None,
        None,
        "The Example Brokerage total could not be split across its accounts this month",
    )


# -- A split by a holding (§8.6) -----------------------------------------------------------

UNSPLIT = "The Example Brokerage total could not be split across its accounts this month"
TREASURY = (
    Holding("ACMT", "Acme Treasury Fund", D("120.5"), D("100.43")),
    Holding("ACME", None, D("300"), D("20.00")),
)


def held_reading(day, balance, holdings=TREASURY, cash=None, currency="USD"):
    return Reading(
        reading_date=day,
        balance=D(balance),
        currency=currency,
        holdings=holdings,
        cash=None if cash is None else D(cash),
    )


def by_holding(
    cid,
    holding,
    rest,
    read,
    *,
    symbol="ACMT",
    less_loan=False,
    institution="Example Brokerage",
    invert=False,
    members=None,
):
    return Feed(
        connection_account_id=cid,
        institution_name=institution,
        person_id=None,
        mode="split",
        account_id=None,
        invert_sign=invert,
        reading=read,
        members=members if members is not None else ((holding, "holding"), (rest, "rest")),
        holding_symbol=symbol,
        holding_less_loan=less_loan,
    )


def test_a_split_by_a_holding_reads_both_rows_from_one_reading():
    # 120.5 shares at 100.43 = 12101.82 of an account worth 50101.82.
    read = held_reading(date(2027, 1, 2), "50101.82")
    rows = by_id(propose([acct(1), acct(2)], feeds=[by_holding(9, 1, 2, read)]))
    day, broker = date(2027, 1, 2), "Example Brokerage"
    assert rows[1] == ProposalRow(1, "synced", D("12101.82"), day, broker, None, group=9)
    assert rows[2] == ProposalRow(2, "synced", D("38000.00"), day, broker, None, group=9)


def test_a_split_by_a_holding_needs_nothing_from_last_month_and_beats_a_rule():
    read = held_reading(JAN, "50101.82")
    rows = by_id(
        propose(
            [acct(1), acct(2)],
            prior={1: D("1.00"), 2: D("2.00")},
            feeds=[by_holding(9, 1, 2, read)],
            rules=[RuleFact(1, "carry_forward", None)],
        )
    )
    assert [(rows[1].source, rows[1].value), (rows[2].source, rows[2].value)] == [
        ("synced", D("12101.82")),
        ("synced", D("38000.00")),
    ]
    assert by_id(propose([acct(1), acct(2)], prior=None, feeds=[by_holding(9, 1, 2, read)]))[
        1
    ].value == D("12101.82")


def test_the_loan_comes_out_of_the_holdings_row_when_the_split_says_so():
    read = held_reading(JAN, "50101.82", cash="-325.12")
    taken = by_id(propose([acct(1), acct(2)], feeds=[by_holding(9, 1, 2, read, less_loan=True)]))
    assert (taken[1].value, taken[2].value) == (D("11776.70"), D("38325.12"))
    kept = by_id(propose([acct(1), acct(2)], feeds=[by_holding(9, 1, 2, read)]))
    assert (kept[1].value, kept[2].value) == (D("12101.82"), D("38000.00"))


def test_the_loan_wanted_and_no_cash_read_gives_no_figure():
    read = held_reading(JAN, "50101.82", cash=None)
    rows = by_id(
        propose(
            [acct(1), acct(2)],
            prior={1: D("10.00")},
            feeds=[by_holding(9, 1, 2, read, less_loan=True)],
            awaiting=False,
        )
    )
    assert rows[1] == ProposalRow(1, "carried", D("10.00"), None, None, UNSPLIT)
    assert rows[2] == ProposalRow(2, "none", None, None, None, UNSPLIT)


def test_a_split_by_a_holding_flips_both_signs_after_the_division():
    read = held_reading(JAN, "50101.82", cash="-325.12")
    rows = by_id(
        propose([acct(1), acct(2)], feeds=[by_holding(9, 1, 2, read, less_loan=True, invert=True)])
    )
    assert (rows[1].value, rows[2].value) == (D("-11776.70"), D("-38325.12"))


def test_holdings_that_hold_none_of_the_symbol_say_so_on_the_holdings_row_only():
    read = held_reading(JAN, "50101.82")
    rows = by_id(propose([acct(1), acct(2)], feeds=[by_holding(9, 1, 2, read, symbol="ZZZZ")]))
    assert rows[1] == ProposalRow(
        1, "synced", D("0.00"), JAN, "Example Brokerage", "Example Brokerage holds no ZZZZ", 9
    )
    assert rows[2] == ProposalRow(2, "synced", D("50101.82"), JAN, "Example Brokerage", None, 9)


def test_holdings_that_hold_none_and_cannot_be_divided_say_both():
    read = held_reading(JAN, "50101.82", cash=None)
    rows = by_id(
        propose(
            [acct(1), acct(2)],
            feeds=[by_holding(9, 1, 2, read, symbol="ZZZZ", less_loan=True)],
        )
    )
    assert rows[1].note == f"{UNSPLIT}; Example Brokerage holds no ZZZZ"
    assert rows[2].note == UNSPLIT


def test_holdings_that_were_not_read_cannot_be_split_and_say_so_whatever_the_day():
    read = reading(JAN, "50101.82")  # no holdings: not asked, or not answered
    rows = by_id(
        propose(
            [acct(1), acct(2)],
            prior={1: D("10.00"), 2: D("20.00")},
            feeds=[by_holding(9, 1, 2, read)],
            rules=[RuleFact(2, "monthly_step", D("5.00"))],
            awaiting=False,
        )
    )
    assert rows[1] == ProposalRow(1, "carried", D("10.00"), None, None, UNSPLIT)
    assert rows[2] == ProposalRow(
        2, "rule", D("25.00"), None, "Changes by +5.00 each month", UNSPLIT
    )


def test_a_holding_whose_count_was_not_read_or_priced_cannot_be_split():
    for held in (Holding("ACMT", None, None, D("100.00")), Holding("ACMT", None, D("5"), None)):
        read = held_reading(JAN, "50101.82", holdings=(held,))
        rows = by_id(propose([acct(1), acct(2)], feeds=[by_holding(9, 1, 2, read)]))
        assert [(row.source, row.note) for row in rows.values()] == [
            ("none", UNSPLIT),
            ("none", UNSPLIT),
        ]


def test_a_split_by_a_holding_in_another_currency_is_not_split():
    read = held_reading(JAN, "50101.82", currency="CAD")
    rows = by_id(propose([acct(1), acct(2)], feeds=[by_holding(9, 1, 2, read)]))
    assert [rows[1].source, rows[2].source] == ["none", "none"]
    assert rows[1].note == rows[2].note == "Example Brokerage reports CAD, not US dollars"


def test_a_split_by_a_holding_without_a_reading_says_so_only_while_one_may_arrive():
    feeds = [by_holding(9, 1, 2, None)]
    waiting = by_id(propose([acct(1), acct(2)], feeds=feeds, awaiting=True))
    assert waiting[1].note == waiting[2].note == "No reading yet from Example Brokerage"
    shut = by_id(propose([acct(1), acct(2)], feeds=feeds, awaiting=False))
    assert shut[1].note is None and shut[2].note is None


@pytest.mark.parametrize("left", [((2, "rest"),), ((1, "holding"),)])
def test_half_a_split_by_a_holding_gives_no_figure_and_never_an_estimate(left):
    # One member's account was deleted: what is left is no split, whichever half it is.
    read = held_reading(JAN, "50101.82")
    feed = by_holding(9, 1, 2, read, members=left)
    (account_id, _), *_ = left
    rows = by_id(propose([acct(account_id)], prior={account_id: D("20.00")}, feeds=[feed]))
    assert rows[account_id] == ProposalRow(account_id, "carried", D("20.00"), None, None, UNSPLIT)


def test_a_split_by_a_holding_with_another_kind_is_never_estimated():
    # A mix is refused when saved; should one be stored, it divides nothing and guesses nothing.
    read = held_reading(JAN, "50101.82")
    feed = by_holding(9, 1, 2, read, members=((1, "holding"), (2, "pre_tax")))
    rows = by_id(propose([acct(1), acct(2)], prior={1: D("1.00"), 2: D("2.00")}, feeds=[feed]))
    assert [(row.source, row.note) for row in rows.values()] == [
        ("carried", UNSPLIT),
        ("carried", UNSPLIT),
    ]


def test_the_three_splits_side_by_side_each_keep_their_own_arithmetic():
    shares = counted(JAN, "6150.00", "300", "20.00")
    held = held_reading(JAN, "50101.82")
    rows = by_id(
        propose(
            [acct(1), acct(2), acct(3), acct(4), acct(5), acct(6)],
            prior={5: D("600.00"), 6: D("400.00")},
            feeds=[
                by_shares(7, 1, 2, shares, lots="200"),
                by_holding(8, 3, 4, held),
                split(9, [(5, "pre_tax"), (6, "roth")], reading(JAN, "1100.00")),
            ],
        )
    )
    assert [(rows[i].source, rows[i].value, rows[i].group) for i in range(1, 7)] == [
        ("synced", D("4000.00"), 7),
        ("synced", D("2150.00"), 7),
        ("synced", D("12101.82"), 8),
        ("synced", D("38000.00"), 8),
        ("estimated", D("660.00"), 9),
        ("estimated", D("440.00"), 9),
    ]


def test_the_reading_for_a_split_by_a_holding_is_the_earliest_it_can_divide():
    divides = partial(holding_divides, symbol="ACMT", less_loan=True)
    unread = reading(date(2027, 1, 1), "50000.00")
    no_cash = held_reading(date(2027, 1, 2), "50050.00", cash=None)
    whole = held_reading(date(2027, 1, 3), "50101.82", cash="-325.12")
    later = held_reading(date(2027, 1, 4), "50200.00", cash="0")
    found = [later, whole, no_cash, unread]
    assert select_reading(found, JAN, counted=True, divides=divides) == whole
    # Without the loan the day without cash divides, and it is earlier.
    plainly = partial(holding_divides, symbol="ACMT", less_loan=False)
    assert select_reading(found, JAN, counted=True, divides=plainly) == no_cash
    # None of them divides: the earliest reading, so the rows can say why.
    assert select_reading([no_cash, unread], JAN, counted=True, divides=divides) == unread
    assert select_reading([], JAN, counted=True, divides=divides) is None


def test_rows_read_by_a_holding_count_as_synced_in_the_summary():
    read = held_reading(JAN, "50101.82")
    rows = propose([acct(1), acct(2)], feeds=[by_holding(9, 1, 2, read)])
    assert summarize(rows, None)["synced"] == 2
