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
"""

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

from app.services.connections.split import SplitInput, estimate_split

READING_WINDOW_DAYS = 10
SOURCES = ("synced", "estimated", "rule", "carried", "none")

ZERO = Decimal("0")
CENT = Decimal("0.01")
USD = "USD"
# The split kinds that receive no new money of their own (a rollover bucket, §4.3).
NO_CONTRIBUTION = "none"
UNSPLIT = "The {institution} total could not be split across its accounts this month"


@dataclass(frozen=True)
class Reading:
    reading_date: date
    balance: Decimal  # raw provider value
    currency: str | None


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


def _first(month: date) -> date:
    return month.replace(day=1)


def window_end(month: date) -> date:
    """The last day whose reading still counts for `month`: its 10th."""
    return _first(month) + timedelta(days=READING_WINDOW_DAYS - 1)


def select_reading(readings: Iterable[Reading], month: date) -> Reading | None:
    """The earliest reading dated the 1st through the 10th of `month`, or None.

    The earliest, because the books record the balance AS OF the 1st: a reading from the 2nd is
    nearer that than one from the 9th. Ten days matches how the books have been kept."""
    start, end = _first(month), window_end(month)
    inside = [r for r in readings if start <= r.reading_date <= end]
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
    for feed in feeds:
        if feed.mode == "direct" and feed.account_id is not None:
            direct.setdefault(feed.account_id, []).append(feed)
        elif feed.mode == "split":
            for account_id, _kind in feed.members:
                splits.setdefault(account_id, []).append(feed)

    # Each split is estimated once, for all its members; None when it has no estimate.
    estimates: dict[int, dict[int, Decimal] | None] = {}
    for feed in feeds:
        if feed.mode != "split":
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
