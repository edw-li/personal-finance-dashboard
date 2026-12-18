"""The month proposal: for month M, what each account's balance would be, and where from
(2026-12-17 spec §8.1, §8.2).

Pure module — no DB, no HTTP, no clock. The automatic recorder (§9) and the Monthly update
(§12) both read it, so "what the machine would write" and "what the wizard offers" have one
definition. The caller gathers the facts (accounts, last month's balances, the feeds with their
readings already selected for M, the rules, and a way to price a person's contributions) and
this module only decides.

Every row is a proposal the reader reviews. Where an input cannot support a figure (no reading,
another currency, an impossible split) the row falls through to a lower source and says why in
its `note`, rather than inventing a number.

A split is one of three things, told apart by its members' kinds and the symbol it is split by
(holding.split_type): a retirement plan's total estimated by contribution source (§8.3,
`estimated`), a stock plan account's total divided by the reader's ESPP shares (§8.5), or a
brokerage account's total divided by one of its holdings (§8.6). The last two follow from the
reading alone and so count as `synced`.
"""

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

from app.services.connections.holding import (
    BY_CONTRIBUTION,
    BY_HOLDING,
    HOLDING,
    divide_reading,
    holds_none,
    is_holding_split,
    split_type,
)
from app.services.connections.providers.base import Holding
from app.services.connections.shares import (
    ESPP,
    divide_by_shares,
    is_share_split,
)
from app.services.connections.split import SplitInput, estimate_split

READING_WINDOW_DAYS = 10
SOURCES = ("synced", "estimated", "rule", "carried", "none")

ZERO = Decimal("0")
CENT = Decimal("0.01")
USD = "USD"
# The split kinds that receive no new money of their own (a rollover bucket, §4.3).
NO_CONTRIBUTION = "none"
UNSPLIT = "The {institution} total could not be split across its accounts this month"
SHORT = (
    "{institution} holds fewer shares than your unsold ESPP lots; check the lots on the ESPP "
    "page and mark any you sold"
)
HOLDS_NONE = "{institution} holds no {symbol}"


@dataclass(frozen=True)
class Reading:
    reading_date: date
    balance: Decimal  # raw provider value
    currency: str | None
    # The account's holding of the employer's stock at this reading, when the provider was
    # asked for it: how many shares, and what it says one is worth. No units = not counted.
    stock_units: Decimal | None = None
    stock_price: Decimal | None = None
    # What the account held and its cash at this reading (§8.6), gathered only for an account
    # split by a holding. No holdings = not read (or not gathered).
    holdings: tuple[Holding, ...] | None = None
    cash: Decimal | None = None


@dataclass(frozen=True)
class AccountFact:
    id: int
    name: str
    is_active: bool
    is_component: bool
    parent_account_id: int | None
    person_id: int | None


@dataclass(frozen=True)
class Feed:  # one external account on a login that is not removed
    connection_account_id: int
    institution_name: str
    person_id: int | None  # the login's person
    mode: str  # "direct" | "split"
    account_id: int | None  # direct target
    invert_sign: bool
    reading: Reading | None  # already selected for the month (select_reading)
    members: tuple[tuple[int, str], ...] = ()  # (account_id, kind) for a split
    # For a split by shares: the reader's unsold ESPP lot shares as of the reading's day.
    lot_units: Decimal | None = None
    # For a split by a holding: the symbol it is split by, and whether what is borrowed on
    # margin comes out of that holding's row. Set exactly for a split by a holding.
    holding_symbol: str | None = None
    holding_less_loan: bool = False


@dataclass(frozen=True)
class RuleFact:
    account_id: int
    kind: str
    amount: Decimal | None


@dataclass(frozen=True)
class ProposalRow:
    account_id: int
    source: str  # one of SOURCES
    value: Decimal | None
    reading_date: date | None
    label: str | None
    note: str | None
    # The split this row is one part of (its external account's id), for a row a split
    # produced: its rows are one reading and are written together or not at all (recorder).
    group: int | None = None


def _first(month: date) -> date:
    return month.replace(day=1)


def window_end(month: date) -> date:
    """The last day whose reading still counts for `month`: its 10th."""
    return _first(month) + timedelta(days=READING_WINDOW_DAYS - 1)


def _countable(reading: Reading) -> bool:
    """Whether the reading's share count can be divided at all: counted, and priced unless
    the account holds none."""
    units, price = reading.stock_units, reading.stock_price
    if units is None:
        return False
    return units == ZERO or (price is not None and price > ZERO)


def holding_divides(reading: Reading, symbol: str | None, less_loan: bool) -> bool:
    """Whether the reading can be divided by `symbol` (§8.6): the holdings were read, the
    symbol's count was read and, when it holds shares, priced, and the cash was read when the
    loan comes out of the holding's row."""
    return (
        divide_reading(reading.balance, reading.holdings, reading.cash, symbol, less_loan)
        is not None
    )


def select_reading(
    readings: Iterable[Reading],
    month: date,
    *,
    counted: bool = False,
    divides: Callable[[Reading], bool] | None = None,
) -> Reading | None:
    """The earliest reading dated the 1st through the 10th of `month`, or None.

    The earliest, because the books record the balance AS OF the 1st: a reading from the 2nd is
    nearer that than one from the 9th. Ten days matches how the books have been kept.

    `counted` is for a split that divides the reading, which can only use a reading it can
    divide: the earliest of those, and when there is none, the earliest reading all the same,
    so the rows can say the total was read and could not be split. A split by shares divides
    a reading whose shares were counted and, when there are any, priced, so a day whose count
    came without a price does not hold the month to that day when the next day's came whole;
    a split by a holding gives its own test as `divides` (holding_divides)."""
    start, end = _first(month), window_end(month)
    inside = [r for r in readings if start <= r.reading_date <= end]
    if counted:
        test = divides or _countable
        inside = [r for r in inside if test(r)] or inside
    return min(inside, key=lambda r: r.reading_date) if inside else None


def derived_parent_ids(accounts: Iterable[AccountFact]) -> set[int]:
    """Accounts that have no balance of their own to propose: the sum of their components.

    A parent here has at least one ACTIVE component (flagged and linked, the pair
    `derived_parent_balances` keys on). The proposal carries no row for an inactive account,
    so a write built from it derives a parent from its active components alone; a parent whose
    components are all retired derives from nothing, keeps a typed figure in the Monthly
    update, and so is proposed, mapped and listed like any other account. Reads four
    attributes only, so the ORM's Account rows pass as well as the facts."""
    listed = list(accounts)
    ids = {account.id for account in listed}
    return {
        account.parent_account_id
        for account in listed
        if account.is_component and account.is_active and account.parent_account_id in ids
    }


def rule_label(rule: RuleFact) -> str:
    """The rule in words: "Stays the same" or "Changes by -50.00 each month"."""
    if rule.kind == "monthly_step" and rule.amount is not None:
        return f"Changes by {rule.amount.quantize(CENT, rounding=ROUND_HALF_UP):+,.2f} each month"
    return "Stays the same"


def _cents(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP) + ZERO


def _problem(feed: Feed) -> str | None:
    """Why `feed` cannot be used for the month, in the reader's words; None when it can.

    A missing currency is US dollars (most providers leave it out for them); any other code is
    not converted, because a rate the app does not have would be a made-up number."""
    if feed.reading is None:
        return f"No reading yet from {feed.institution_name}"
    currency = feed.reading.currency
    if currency is not None and currency.upper() != USD:
        return f"{feed.institution_name} reports {currency}, not US dollars"
    return None


def _said(feed: Feed, problem: str, awaiting: bool) -> bool:
    """Whether `problem` belongs in the row's note. A missing reading is said only while one
    may still arrive: before the month's window opens or after it has shut, "no reading yet"
    is not true, and it would sit on every month from before the account was linked."""
    return awaiting or feed.reading is not None


def _signed(feed: Feed) -> Decimal:
    assert feed.reading is not None
    return -feed.reading.balance if feed.invert_sign else feed.reading.balance


# What a divided split gives: each member's value, sign applied, and the notes each member's
# row carries.
Divided = tuple[dict[int, Decimal], dict[int, list[str]]]


def _by_shares(feed: Feed) -> Divided | None:
    """One split by shares for the month (§8.5): each member's value, sign applied, and SHORT
    on both rows when the lots say more shares than the account holds. None when the reading
    cannot be divided, or the split is not whole (a member's account was deleted): half of it
    is not a split."""
    assert feed.reading is not None
    # Lots that were not gathered are not "no lots": dividing by nothing would put every
    # share in the other row.
    if feed.lot_units is None or not is_share_split(kind for _, kind in feed.members):
        return None
    division = divide_by_shares(
        feed.reading.balance,
        feed.reading.stock_units,
        feed.reading.stock_price,
        feed.lot_units,
    )
    if division is None:
        return None
    sign = -1 if feed.invert_sign else 1
    values = {
        account_id: _cents(sign * (division.espp if kind == ESPP else division.rest))
        for account_id, kind in feed.members
    }
    short = [SHORT.format(institution=feed.institution_name)] if division.short else []
    return values, {account_id: short for account_id, _ in feed.members}


def _holds_none(feed: Feed) -> dict[int, list[str]]:
    """HOLDS_NONE on the holding's row, when the reading's holdings were read and hold none of
    the symbol the split is by."""
    assert feed.reading is not None
    if not holds_none(feed.reading.holdings, feed.holding_symbol):
        return {}
    note = HOLDS_NONE.format(institution=feed.institution_name, symbol=feed.holding_symbol)
    return {account_id: [note] for account_id, kind in feed.members if kind == HOLDING}


def _by_holding(feed: Feed) -> Divided | None:
    """One split by a holding for the month (§8.6): each member's value, sign applied after the
    division. None when the reading cannot be divided, or the split is not whole."""
    assert feed.reading is not None
    if not is_holding_split(kind for _, kind in feed.members):
        return None
    reading = feed.reading
    division = divide_reading(
        reading.balance, reading.holdings, reading.cash, feed.holding_symbol, feed.holding_less_loan
    )
    if division is None:
        return None
    sign = -1 if feed.invert_sign else 1
    values = {
        account_id: _cents(sign * (division.holding if kind == HOLDING else division.rest))
        for account_id, kind in feed.members
    }
    return values, _holds_none(feed)


def _split_type(feed: Feed) -> str:
    return split_type((kind for _, kind in feed.members), feed.holding_symbol)


def _unique(items: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(items))


def _share_equally(amount: Decimal, account_ids: Sequence[int]) -> dict[int, Decimal]:
    """`amount` in equal cents over `account_ids`; leftover cents go one each from the lowest
    account id, so the shares always add back to `amount`."""
    ordered = sorted(account_ids)
    count = len(ordered)
    cents = int(_cents(amount) / CENT)
    base, extra = divmod(cents, count)
    return {
        account_id: (base + (1 if index < extra else 0)) * CENT
        for index, account_id in enumerate(ordered)
    }


def _estimate(
    feed: Feed,
    *,
    persons: Mapping[int, int | None],
    prior: Mapping[int, Decimal],
    start: date,
    contributions: Callable[[int | None, date, date], Mapping[str, Decimal]],
) -> dict[int, Decimal] | None:
    """One split's estimate for the month (§8.3), its members' contributions priced (§8.4)."""
    assert feed.reading is not None
    end = feed.reading.reading_date
    # Members of one person and one kind share that kind's money: the paycheck says how much
    # went in, not which of two same-kind buckets it landed in.
    groups: dict[tuple[int, str], list[int]] = {}
    for account_id, kind in feed.members:
        person = persons.get(account_id)
        if person is None:
            person = feed.person_id
        if person is None or kind == NO_CONTRIBUTION:
            continue
        groups.setdefault((person, kind), []).append(account_id)
    priced: dict[int, Mapping[str, Decimal]] = {}
    new_money: dict[int, Decimal] = {}
    for (person, kind), account_ids in groups.items():
        if person not in priced:
            priced[person] = contributions(person, start, end)
        new_money.update(_share_equally(priced[person].get(kind, ZERO), account_ids))
    members = [
        SplitInput(account_id, prior.get(account_id), new_money.get(account_id, ZERO))
        for account_id, _kind in feed.members
    ]
    return estimate_split(_signed(feed), members)


def build_proposal(
    *,
    month: date,
    accounts: Sequence[AccountFact],
    prior: Mapping[int, Decimal] | None,
    prior_as_of: date | None,
    feeds: Sequence[Feed],
    rules: Sequence[RuleFact],
    contributions: Callable[[int | None, date, date], Mapping[str, Decimal]],
    awaiting: bool = True,
) -> list[ProposalRow]:
    """One row per active account that is not a derived parent, in `accounts` order.

    First match wins (§8.2): synced, estimated, rule, carried, none. `prior` is last month's
    balances (None when last month has no snapshot); `prior_as_of` is that snapshot's
    `recorded_on`, the start of the contributions' window, defaulting to last month's 1st.

    A synced row needs EVERY direct feed into the account to have a usable reading; a feed
    without one names itself in the row's `note`, and the note stays on whatever lower source
    the row falls to, so a row that was expected to be read is visible as such. A split's
    members carry the same notes when the split's reading is missing or unusable, and one of
    their own when the reading is usable but gives no estimate (UNSPLIT).

    A split by shares (§8.5) is read, not estimated: its two members are synced rows from the
    one reading, needing nothing from last month. Lots the account cannot cover are said on
    both (SHORT), and a reading that did not count the shares gives no figures (UNSPLIT). A
    split by a holding (§8.6) is read the same way: a reading whose holdings were not read
    gives no figures (UNSPLIT), and one whose holdings hold none of the symbol says so on the
    holding's row (HOLDS_NONE).

    `awaiting` says the month's reading window is open today (the caller knows the day; this
    module does not): only then is a missing reading named in a note.
    """
    parents = derived_parent_ids(accounts)
    persons = {account.id: account.person_id for account in accounts}
    last = {} if prior is None else prior
    start = prior_as_of or (_first(month) - timedelta(days=1)).replace(day=1)
    rules_by_account = {rule.account_id: rule for rule in rules}

    direct: dict[int, list[Feed]] = {}
    splits: dict[int, list[Feed]] = {}
    shared: dict[int, list[Feed]] = {}
    # The splits that divide their reading (by shares or by a holding), not estimate it.
    dividing = {
        feed.connection_account_id: _split_type(feed)
        for feed in feeds
        if feed.mode == "split" and _split_type(feed) != BY_CONTRIBUTION
    }
    for feed in feeds:
        if feed.mode == "direct" and feed.account_id is not None:
            direct.setdefault(feed.account_id, []).append(feed)
        elif feed.mode == "split":
            into = shared if feed.connection_account_id in dividing else splits
            for account_id, _kind in feed.members:
                into.setdefault(account_id, []).append(feed)

    # Each dividing split is divided once, for both its members; None when it cannot be.
    divisions: dict[int, Divided | None] = {}
    for feed in feeds:
        kind = dividing.get(feed.connection_account_id)
        if kind is None:
            continue
        divide = _by_holding if kind == BY_HOLDING else _by_shares
        divisions[feed.connection_account_id] = divide(feed) if _problem(feed) is None else None

    # Each split is estimated once, for all its members; None when it has no estimate.
    estimates: dict[int, dict[int, Decimal] | None] = {}
    for feed in feeds:
        if feed.mode != "split" or feed.connection_account_id in dividing:
            continue
        usable = prior is not None and _problem(feed) is None
        estimates[feed.connection_account_id] = (
            _estimate(feed, persons=persons, prior=last, start=start, contributions=contributions)
            if usable
            else None
        )

    rows: list[ProposalRow] = []
    for account in accounts:
        if not account.is_active or account.id in parents:
            continue
        notes: list[str] = []

        mine = direct.get(account.id, [])
        problems = [(feed, p) for feed in mine if (p := _problem(feed)) is not None]
        if mine and not problems:
            rows.append(
                ProposalRow(
                    account_id=account.id,
                    source="synced",
                    value=_cents(sum((_signed(feed) for feed in mine), ZERO)),
                    reading_date=max(feed.reading.reading_date for feed in mine if feed.reading),
                    label=", ".join(_unique(feed.institution_name for feed in mine)),
                    note=None,
                )
            )
            continue
        notes.extend(p for feed, p in problems if _said(feed, p, awaiting))

        read = None
        for feed in shared.get(account.id, []):
            division = divisions.get(feed.connection_account_id)
            if division is not None:
                read = (feed, *division)
                break
            problem = _problem(feed)
            if problem is None:
                # The total was read and could not be divided: the shares or the holdings
                # were not read, or have no price. Said whatever the day, as for a split with
                # no estimate.
                notes.append(UNSPLIT.format(institution=feed.institution_name))
                if dividing[feed.connection_account_id] == BY_HOLDING:
                    notes.extend(_holds_none(feed).get(account.id, ()))
            elif _said(feed, problem, awaiting):
                notes.append(problem)
        if read is not None:
            feed, values, remarks = read
            assert feed.reading is not None
            notes.extend(remarks.get(account.id, ()))
            rows.append(
                ProposalRow(
                    account_id=account.id,
                    source="synced",
                    value=values[account.id],
                    reading_date=feed.reading.reading_date,
                    label=feed.institution_name,
                    note="; ".join(_unique(notes)) or None,
                    group=feed.connection_account_id,
                )
            )
            continue

        estimated = None
        for feed in splits.get(account.id, []):
            estimate = estimates.get(feed.connection_account_id)
            if estimate is not None:
                estimated = (feed, estimate[account.id])
                break
            problem = _problem(feed)
            if problem is None:
                # A reading that could be used and still gave no estimate: nothing to grow
                # from last month, or figures no split can honour. Said whatever the day,
                # since the reading is there and the row is not what the reader set up.
                notes.append(UNSPLIT.format(institution=feed.institution_name))
            elif _said(feed, problem, awaiting):
                notes.append(problem)
        note = "; ".join(_unique(notes)) or None
        if estimated is not None:
            feed, value = estimated
            assert feed.reading is not None
            rows.append(
                ProposalRow(
                    account_id=account.id,
                    source="estimated",
                    value=value,
                    reading_date=feed.reading.reading_date,
                    label=feed.institution_name,
                    note=note,
                    group=feed.connection_account_id,
                )
            )
            continue

        previous = last.get(account.id)
        rule = rules_by_account.get(account.id)
        if previous is not None and rule is not None:
            stepped = _rule_value(rule, previous)
            if stepped is not None:
                rows.append(ProposalRow(account.id, "rule", stepped, None, rule_label(rule), note))
                continue
        if previous is not None:
            rows.append(ProposalRow(account.id, "carried", _cents(previous), None, None, note))
            continue
        rows.append(ProposalRow(account.id, "none", None, None, None, note))
    return rows


def _rule_value(rule: RuleFact, previous: Decimal) -> Decimal | None:
    """Last month's value moved by `rule`; None for a rule this module cannot apply (a step
    without an amount, an unknown kind), which then falls through to carried."""
    if rule.kind == "carry_forward":
        return _cents(previous)
    if rule.kind == "monthly_step" and rule.amount is not None:
        return _cents(previous + rule.amount)
    return None


def summarize(rows: Sequence[ProposalRow], stored: Mapping[int, Decimal] | None) -> dict[str, int]:
    """Counts by source, and `differs`: rows whose source is synced, estimated or rule that
    have a stored value other than the proposal's (§10.4)."""
    summary = dict.fromkeys(SOURCES, 0)
    differs = 0
    for row in rows:
        summary[row.source] += 1
        if stored is None or row.source not in ("synced", "estimated", "rule"):
            continue
        held = stored.get(row.account_id)
        if held is not None and row.value is not None and held != row.value:
            differs += 1
    return {**summary, "differs": differs}
