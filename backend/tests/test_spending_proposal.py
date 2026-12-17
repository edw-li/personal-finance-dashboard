"""The month's spending proposal: totals from placed transactions, when it is active, and what
it is still waiting for (2026-12-17 spending from transactions spec §6.2, §7).

Pure module, so no database: transactions arrive already placed. Every institution, figure
and person is invented.
"""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest

from app.services.connections.placing import Placement, Txn
from app.services.connections.spending_proposal import (
    FEED_STALE_DAYS,
    RECENT_REACH_DAYS,
    SETTLE_DAY,
    CategoryLine,
    FeedFact,
    SpendingProposal,
    TakeHome,
    build_proposal,
    is_active,
    waiting_sentences,
)

D = Decimal
NOV = date(2026, 11, 1)
GROCERIES, DINING, BILLS = 4, 5, 6
ORDER = (BILLS, GROCERIES, DINING)
ALEX, SAM = 1, 2
# Mid-December, well after November settled: nothing in the month's own calendar is waiting.
TODAY = date(2026, 12, 10)
NOW = datetime(2026, 12, 10, 18, 0, tzinfo=UTC)

_ids = iter(range(1, 10_000))


def txn(amount, *, day=date(2026, 11, 12), account=7):
    return Txn(
        id=next(_ids),
        connection_account_id=account,
        spent_on=day,
        amount=D(amount),
        currency=None,
        description="EXAMPLE MARKET 0042",
        merchant="Example Market",
        pfc_primary="FOOD_AND_DRINK",
        pfc_detailed="FOOD_AND_DRINK_GROCERIES",
        decision=None,
        decision_category_id=None,
        decision_person_id=None,
    )


def cat(category_id, how="suggested"):
    return Placement("category", category_id, None, how)


def pay(person=None, how="suggested"):
    return Placement("take_home", None, person, how)


NOT_COUNTED = Placement("not_counted", None, None, "suggested")
ACCOUNT_OFF = Placement("not_counted", None, None, "account")
CURRENCY = Placement("not_counted", None, None, "currency")
UNPLACED = Placement(None, None, None, "none")


def feed(
    connection_id=1,
    *,
    institution="Example Bank",
    login="active",
    status="complete",
    read_at=NOW - timedelta(hours=4),
    counting=1,
):
    return FeedFact(
        connection_id=connection_id,
        institution_name=institution,
        login_status=login,
        feed_status=status,
        read_at=read_at,
        counting_accounts=counting,
    )


LIVE = [feed()]


def build(placed, *, month=NOV, today=TODAY, now=NOW, order=ORDER, feeds=LIVE):
    return build_proposal(
        month, today=today, now=now, placed=placed, category_order=order, feeds=feeds
    )


def waiting(feeds, *, month=NOV, today=TODAY, now=NOW):
    return waiting_sentences(month, today=today, now=now, feeds=feeds)


# --- constants ------------------------------------------------------------------------------


def test_constants():
    assert (SETTLE_DAY, FEED_STALE_DAYS, RECENT_REACH_DAYS) == (5, 3, 30)


# --- totals (§6.2) --------------------------------------------------------------------------


def test_a_categorys_amount_is_the_sum_of_its_transactions_with_refunds_lowering_it():
    proposal = build(
        [
            (txn("54.10"), cat(GROCERIES)),
            (txn("20.00"), cat(GROCERIES)),
            (txn("-4.10"), cat(GROCERIES)),
            (txn("31.25"), cat(DINING)),
        ]
    )
    assert proposal.lines == [
        CategoryLine(GROCERIES, D("70.00"), 3),
        CategoryLine(DINING, D("31.25"), 1),
    ]


def test_a_category_may_come_out_negative():
    proposal = build([(txn("-80.00"), cat(DINING)), (txn("12.50"), cat(DINING))])
    assert proposal.lines == [CategoryLine(DINING, D("-67.50"), 2)]


def test_a_category_that_nets_to_zero_still_has_a_line():
    proposal = build([(txn("40.00"), cat(DINING)), (txn("-40.00"), cat(DINING))])
    assert proposal.lines == [CategoryLine(DINING, D("0.00"), 2)]
    assert str(proposal.lines[0].value) == "0.00"


def test_lines_follow_the_readers_order_and_unknown_categories_go_last():
    proposal = build(
        [
            (txn("1.00"), cat(DINING)),
            (txn("2.00"), cat(99)),
            (txn("3.00"), cat(GROCERIES)),
            (txn("4.00"), cat(BILLS)),
            (txn("5.00"), cat(98)),
        ]
    )
    assert [line.category_id for line in proposal.lines] == [BILLS, GROCERIES, DINING, 98, 99]


def test_a_category_without_a_transaction_has_no_line():
    proposal = build([(txn("3.00"), cat(GROCERIES))])
    assert [line.category_id for line in proposal.lines] == [GROCERIES]


def test_values_are_in_cents():
    proposal = build([(txn("0.1"), cat(DINING)), (txn("0.2"), cat(DINING))])
    assert str(proposal.lines[0].value) == "0.30"


def test_take_home_is_money_in_made_positive_per_person_and_unassigned():
    proposal = build(
        [
            (txn("-2500.00"), pay(ALEX)),
            (txn("-2500.00"), pay(ALEX)),
            (txn("-1600.00"), pay(SAM)),
            (txn("-300.00"), pay(None)),
        ]
    )
    assert proposal.take_home == TakeHome(
        value=D("6900.00"),
        by_person={ALEX: D("5000.00"), SAM: D("1600.00")},
        unassigned_value=D("300.00"),
        unassigned_count=1,
        count=4,
    )


def test_a_reversed_deposit_lowers_take_home():
    proposal = build(
        [(txn("-2500.00"), pay(ALEX)), (txn("2500.00"), pay(ALEX)), (txn("-1200.00"), pay(ALEX))]
    )
    assert proposal.take_home.value == D("1200.00")
    assert proposal.take_home.by_person == {ALEX: D("1200.00")}


def test_take_home_may_come_out_negative():
    proposal = build([(txn("150.00"), pay(None))])
    assert proposal.take_home.value == D("-150.00")
    assert proposal.take_home.unassigned_value == D("-150.00")


def test_no_take_home():
    assert build([(txn("5.00"), cat(DINING))]).take_home == TakeHome(
        value=D("0.00"), by_person={}, unassigned_value=D("0.00"), unassigned_count=0, count=0
    )


def test_take_home_by_person_is_in_person_order():
    proposal = build([(txn("-1.00"), pay(SAM)), (txn("-1.00"), pay(ALEX))])
    assert list(proposal.take_home.by_person) == [ALEX, SAM]


def test_unplaced_count_and_value():
    proposal = build(
        [
            (txn("19.99"), UNPLACED),
            (txn("-5.00"), UNPLACED),
            (txn("200.00"), UNPLACED),
            (txn("1.00"), cat(DINING)),
        ]
    )
    assert (proposal.unplaced_count, proposal.unplaced_value) == (3, D("214.99"))


def test_not_counted_includes_every_reason():
    proposal = build(
        [
            (txn("500.00"), NOT_COUNTED),
            (txn("9.00"), ACCOUNT_OFF),
            (txn("12.00"), CURRENCY),
            (txn("1.00"), cat(DINING)),
        ]
    )
    assert proposal.not_counted == 3
    assert proposal.lines == [CategoryLine(DINING, D("1.00"), 1)]
    assert proposal.unplaced_count == 0


def test_transactions_counts_every_one_in_the_month():
    proposal = build(
        [
            (txn("1.00"), cat(DINING)),
            (txn("-10.00"), pay(ALEX)),
            (txn("2.00"), UNPLACED),
            (txn("3.00"), NOT_COUNTED),
            (txn("4.00"), ACCOUNT_OFF),
        ]
    )
    assert proposal.transactions == 5


def test_accounts_counts_distinct_counting_accounts_with_a_transaction():
    proposal = build(
        [
            (txn("1.00", account=7), cat(DINING)),
            (txn("1.00", account=7), UNPLACED),
            (txn("1.00", account=8), NOT_COUNTED),
            (txn("1.00", account=9), ACCOUNT_OFF),
            (txn("1.00", account=10), CURRENCY),
            (txn("1.00", account=None), cat(DINING, how="you")),
        ]
    )
    # 9 does not count; a hand-added transaction has no account. 10 counts, even though this
    # one transaction of it is in another currency.
    assert proposal.accounts == 3


def test_an_empty_month():
    proposal = build([])
    assert proposal == SpendingProposal(
        month=NOV,
        active=True,
        ready_on=date(2026, 12, 5),
        lines=[],
        take_home=TakeHome(D("0.00"), {}, D("0.00"), 0, 0),
        unplaced_count=0,
        unplaced_value=D("0.00"),
        not_counted=0,
        transactions=0,
        accounts=0,
        waiting=[],
    )


def test_hand_added_transactions_count_when_active():
    proposal = build([(txn("42.00", account=None), cat(DINING, how="you"))])
    assert proposal.lines == [CategoryLine(DINING, D("42.00"), 1)]
    assert proposal.transactions == 1


# --- the month's bounds ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("day", "inside"),
    [
        (date(2026, 10, 31), False),
        (date(2026, 11, 1), True),
        (date(2026, 11, 30), True),
        (date(2026, 12, 1), False),
    ],
)
def test_only_the_months_own_days_count(day, inside):
    proposal = build([(txn("10.00", day=day), cat(DINING))])
    assert proposal.transactions == (1 if inside else 0)
    assert proposal.lines == ([CategoryLine(DINING, D("10.00"), 1)] if inside else [])


def test_the_last_day_counts_and_the_next_months_first_does_not():
    proposal = build(
        [
            (txn("10.00", day=date(2026, 11, 30)), cat(DINING)),
            (txn("99.00", day=date(2026, 12, 1)), cat(DINING)),
        ]
    )
    assert proposal.lines == [CategoryLine(DINING, D("10.00"), 1)]


def test_a_transaction_counts_on_its_spent_on_day():
    # Authorised on Nov 30 and posted Dec 2: the store sets spent_on to the authorised day,
    # and the proposal reads spent_on only.
    proposal = build([(txn("25.00", day=date(2026, 11, 30)), cat(DINING))])
    assert proposal.transactions == 1
    december = build(
        [(txn("25.00", day=date(2026, 11, 30)), cat(DINING))],
        month=date(2026, 12, 1),
        today=date(2027, 1, 10),
        now=datetime(2027, 1, 10, 18, tzinfo=UTC),
    )
    assert december.transactions == 0


def test_a_month_given_as_any_day_is_its_first():
    proposal = build([(txn("10.00"), cat(DINING))], month=date(2026, 11, 17))
    assert proposal.month == NOV
    assert proposal.transactions == 1


@pytest.mark.parametrize(
    ("month", "ready_on"),
    [
        (NOV, date(2026, 12, 5)),
        (date(2026, 12, 1), date(2027, 1, 5)),
        (date(2027, 1, 1), date(2027, 2, 5)),
    ],
)
def test_ready_on_is_the_fifth_of_the_next_month(month, ready_on):
    assert build([], month=month, today=date(2027, 3, 1)).ready_on == ready_on


# --- active (§7.1) --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("feeds", "active"),
    [
        ([], False),
        ([feed(status=None)], False),
        ([feed(status="waiting")], False),
        ([feed(status="none")], False),
        ([feed(status="recent")], True),
        ([feed(status="complete")], True),
        ([feed(status="complete", counting=0)], False),
        ([feed(status="complete", login="removed")], False),
        ([feed(status="complete", login="needs_reconnect")], True),
        ([feed(status="complete", login="error")], True),
        ([feed(1, status="waiting"), feed(2, status="recent")], True),
        ([feed(1, status="complete", counting=0), feed(2, status="waiting", counting=2)], False),
    ],
)
def test_is_active(feeds, active):
    assert is_active(feeds) is active


def test_inactive_the_proposal_is_empty_whatever_it_holds():
    placed = [
        (txn("54.10"), cat(GROCERIES)),
        (txn("-2500.00"), pay(ALEX)),
        (txn("9.99"), UNPLACED),
        (txn("1.00"), NOT_COUNTED),
        (txn("42.00", account=None), cat(DINING, how="you")),
    ]
    for feeds in ([], [feed(status="waiting")], [feed(counting=0)], [feed(status=None)]):
        proposal = build(placed, feeds=feeds)
        assert proposal == SpendingProposal(
            month=NOV,
            active=False,
            ready_on=date(2026, 12, 5),
            lines=[],
            take_home=TakeHome(D("0.00"), {}, D("0.00"), 0, 0),
            unplaced_count=0,
            unplaced_value=D("0.00"),
            not_counted=0,
            transactions=0,
            accounts=0,
            waiting=[],
        )


def test_hand_added_transactions_are_ignored_when_inactive():
    proposal = build([(txn("42.00", account=None), cat(DINING, how="you"))], feeds=[])
    assert (proposal.lines, proposal.transactions) == ([], 0)


# --- waiting (§7.2) -------------------------------------------------------------------------


def test_nothing_waits_for_a_settled_month_with_fresh_feeds():
    assert waiting(LIVE) == []


def test_a_waiting_feed_is_still_arriving():
    assert waiting([feed(status="waiting")]) == ["Example Bank's transactions are still arriving."]


def test_a_login_with_no_feed_row_yet_is_still_arriving():
    assert waiting([feed(status=None, read_at=None)]) == [
        "Example Bank's transactions are still arriving."
    ]


@pytest.mark.parametrize(("days", "arriving"), [(29, False), (30, False), (31, True)])
def test_a_recent_feed_reaches_thirty_days_back_from_its_read(days, arriving):
    # Read at noon in the product's day: the read's day is NOV + days.
    read_at = datetime.combine(NOV + timedelta(days=days), datetime.min.time(), UTC) + timedelta(
        hours=20
    )
    sentences = waiting(
        [feed(status="recent", read_at=read_at)],
        today=NOV + timedelta(days=days),
        now=read_at + timedelta(hours=1),
    )
    assert ("Example Bank's transactions are still arriving." in sentences) is arriving


def test_a_recent_feed_counts_days_on_the_products_calendar():
    # 03:00 UTC on Dec 2 is still Dec 1 in the product's time zone: 30 days after Nov 1, so
    # November is within reach.
    read_at = datetime(2026, 12, 2, 3, 0, tzinfo=UTC)
    sentences = waiting([feed(status="recent", read_at=read_at)], now=read_at)
    assert "Example Bank's transactions are still arriving." not in sentences


def test_a_complete_feed_is_never_still_arriving():
    read_at = NOW - timedelta(hours=1)
    assert waiting([feed(status="complete", read_at=read_at)], month=date(2025, 1, 1)) == []


def at(day, hour=20):
    """A read at `hour` UTC on `day`: 20:00 UTC is midday of the same day in Los Angeles."""
    return datetime.combine(day, datetime.min.time(), UTC) + timedelta(hours=hour)


DEC5, DEC = date(2026, 12, 5), date(2026, 12, 1)


def on(today, feeds, month=NOV):
    """The sentences for `month` with `today` the product day and now its midday read."""
    return waiting(feeds, month=month, today=today, now=at(today, 21))


def test_on_the_fifth_a_login_read_that_day_is_not_named():
    assert on(DEC5, [feed(read_at=at(DEC5))]) == []


def test_on_the_fifth_a_login_last_read_the_day_before_is_named():
    assert on(DEC5, [feed(read_at=at(date(2026, 12, 4)))]) == [
        "Example Bank's transactions were last read 1 day ago."
    ]


def test_on_the_sixth_a_login_last_read_on_the_fourth_is_named():
    assert on(date(2026, 12, 6), [feed(read_at=at(date(2026, 12, 4)))]) == [
        "Example Bank's transactions were last read 2 days ago."
    ]


def test_a_signed_out_login_read_after_the_months_ready_day_is_named_only_for_later_months():
    signed_out = [feed(login="needs_reconnect", read_at=at(date(2026, 12, 6)))]
    today = date(2026, 12, 7)
    # Read on the 6th, after November's ready day: November's transactions are all in.
    assert on(today, signed_out, month=NOV) == []
    # December's ready day is Jan 5, so December is still missing what this login holds.
    assert on(today, signed_out, month=DEC) == [
        "Example Bank needs you to sign in again.",
        "December has not ended.",
    ]


def test_an_old_month_never_names_a_login_read_after_its_ready_day():
    feeds = [
        feed(1, read_at=at(date(2026, 12, 1))),
        feed(2, institution="Example Card", login="needs_reconnect", read_at=at(date(2026, 12, 1))),
        feed(3, institution="Example Credit Union", login="error", read_at=at(date(2026, 11, 2))),
    ]
    assert on(date(2026, 12, 10), feeds, month=date(2025, 11, 1)) == []


@pytest.mark.parametrize(
    ("age", "sentence"),
    [
        (timedelta(days=2), None),
        (timedelta(days=3), None),
        (timedelta(days=3, seconds=1), "Example Bank's transactions were last read 3 days ago."),
        (timedelta(days=4), "Example Bank's transactions were last read 4 days ago."),
    ],
)
def test_before_its_ready_day_a_month_names_a_login_only_after_three_days(age, sentence):
    now = at(date(2026, 12, 10), 21)
    sentences = waiting([feed(read_at=now - age)], month=DEC, today=date(2026, 12, 10), now=now)
    expected = [] if sentence is None else [sentence]
    assert sentences == [*expected, "December has not ended."]


def test_a_login_in_error_read_before_the_ready_day_is_named_on_the_fifth():
    assert on(DEC5, [feed(login="error", read_at=at(date(2026, 12, 3)))]) == [
        "Example Bank's transactions were last read 2 days ago."
    ]


def test_a_readable_feed_never_read():
    assert waiting([feed(status="complete", read_at=None)]) == [
        "Example Bank's transactions have not been read since it was linked."
    ]


def test_a_signed_out_login_never_read_is_asked_to_sign_in():
    assert waiting([feed(login="needs_reconnect", read_at=None)]) == [
        "Example Bank needs you to sign in again."
    ]


def test_the_read_day_is_the_products_calendar_day():
    # 06:00 UTC on Dec 5 is 22:00 on Dec 4 in Los Angeles: read before the ready day.
    assert on(DEC5, [feed(read_at=datetime(2026, 12, 5, 6, 0, tzinfo=UTC))]) == [
        "Example Bank's transactions were last read 1 day ago."
    ]
    # 09:00 UTC on Dec 5 is 01:00 on Dec 5 there: read on the ready day.
    assert on(DEC5, [feed(read_at=datetime(2026, 12, 5, 9, 0, tzinfo=UTC))]) == []


def test_a_login_is_named_by_the_first_sentence_that_applies_only():
    old = at(date(2026, 11, 20))
    assert on(DEC5, [feed(status="waiting", read_at=old, login="needs_reconnect")]) == [
        "Example Bank's transactions are still arriving."
    ]
    # Signed out and behind: asked to sign in, not told how long ago it was read.
    assert on(DEC5, [feed(status="complete", read_at=old, login="needs_reconnect")]) == [
        "Example Bank needs you to sign in again."
    ]


def test_a_login_with_no_counting_account_is_never_named():
    assert waiting([feed(status="waiting", counting=0, login="needs_reconnect")]) == []


def test_a_none_feed_is_never_named():
    assert (
        waiting([feed(status="none", read_at=NOW - timedelta(days=30), login="needs_reconnect")])
        == []
    )


def test_a_removed_login_is_never_named():
    assert waiting([feed(status="waiting", login="removed")]) == []


def test_a_month_that_has_not_ended():
    assert waiting(LIVE, today=date(2026, 11, 30)) == ["November has not ended."]
    assert waiting(LIVE, today=NOV) == ["November has not ended."]


@pytest.mark.parametrize(
    ("today", "settling"),
    [
        (date(2026, 12, 1), True),
        (date(2026, 12, 4), True),
        (date(2026, 12, 5), False),
        (date(2026, 12, 31), False),
        (date(2027, 1, 2), False),
    ],
)
def test_the_settle_window_is_the_first_to_the_fourth_of_the_next_month(today, settling):
    expected = ["Purchases from the last days of November may still be posting."]
    now = datetime.combine(today, datetime.min.time(), UTC) + timedelta(hours=20)
    assert waiting([feed(read_at=now)], today=today, now=now) == (expected if settling else [])


def test_month_words_name_the_year_when_it_is_not_this_one():
    today, now = date(2027, 1, 3), datetime(2027, 1, 3, 18, tzinfo=UTC)
    assert waiting([feed(read_at=now)], month=date(2026, 12, 1), today=today, now=now) == [
        "Purchases from the last days of December 2026 may still be posting."
    ]


def test_every_sentence_together_in_the_specs_order():
    today = date(2026, 12, 2)
    now = datetime(2026, 12, 2, 18, tzinfo=UTC)
    old = now - timedelta(days=5)
    feeds = [
        feed(1, institution="Example Bank", login="needs_reconnect", read_at=now),
        feed(8, institution="Example Fresh Bank", read_at=now - timedelta(days=1)),
        feed(2, institution="Example Card", read_at=old),
        feed(3, institution="Example Credit Union", status="waiting", read_at=None),
        feed(4, institution="Example Savings", status="none", read_at=None),
        feed(5, institution="Example Thrift", counting=0, status="waiting"),
        feed(6, institution="Example Online Bank", status=None, read_at=None),
        feed(7, institution="Example Brokerage Cash", read_at=None),
    ]
    assert waiting(feeds, today=today, now=now) == [
        "Example Credit Union's transactions are still arriving.",
        "Example Online Bank's transactions are still arriving.",
        "Example Card's transactions were last read 5 days ago.",
        "Example Brokerage Cash's transactions have not been read since it was linked.",
        "Example Bank needs you to sign in again.",
        "Purchases from the last days of November may still be posting.",
    ]
    # And while the month itself is not over, that sentence follows the logins'.
    assert waiting(feeds, today=date(2026, 11, 20), now=now)[-1] == "November has not ended."


def test_the_proposal_carries_its_waiting_sentences():
    proposal = build([(txn("1.00"), cat(DINING))], today=date(2026, 12, 3))
    assert proposal.waiting == ["Purchases from the last days of November may still be posting."]
    assert proposal.active
