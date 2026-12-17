"""Placing a bank transaction: in one of the reader's categories, as take-home pay, as not
counted, or nowhere yet (2026-12-17 spending from transactions spec §6).

Pure module — no DB, no HTTP, no clock, like `proposal.py`. The month's proposal, the
transactions list and the recorder all place through `place`, so "where a transaction goes"
has one definition. The caller gathers the facts (the transaction, whether its account counts,
the login's person, the rules, the category list, and which categories and people still exist)
and this module only decides.

The order is the spec's, first match wins: an account that does not count, a currency that is
not dollars, the reader's own decision, a rule, the category list, and otherwise nothing. The
first two come before the reader's choice because no choice can change them: a figure in
another currency cannot be added to dollar totals, and an account the reader has said does not
count would otherwise be counted one transaction at a time.

A reference to something that no longer exists (a category, a person) is read as absent here
rather than trusted, so a row the start-of-read prune (books.py) has not reached yet places as
it will once pruned.
"""

import unicodedata
from collections.abc import Mapping, Sequence, Set
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

USD = "USD"
# The shortest rule pattern the reader is offered or may save (spec §9.3, §9.4): two letters
# match too much to be anyone's intent.
MIN_PATTERN = 3


@dataclass(frozen=True)
class Txn:
    id: int
    connection_account_id: int | None  # None = added by hand
    spent_on: date
    amount: Decimal  # positive = money out
    currency: str | None
    description: str
    merchant: str | None
    pfc_primary: str | None
    pfc_detailed: str | None
    decision: str | None
    decision_category_id: int | None
    decision_person_id: int | None


@dataclass(frozen=True)
class Rule:
    id: int
    match: str  # "merchant" | "text"
    pattern: str  # normalised
    target: str
    category_id: int | None
    person_id: int | None


@dataclass(frozen=True)
class MapRow:
    target: str | None
    category_id: int | None
    chosen_by: str  # "suggested" | "you"


@dataclass(frozen=True)
class Placement:
    target: str | None  # "category" | "take_home" | "not_counted" | None (needs the reader)
    category_id: int | None
    person_id: int | None
    how: str  # "you" | "rule" | "list" | "suggested" | "account" | "currency" | "none"
    rule_id: int | None = None


NEEDS_READER = Placement(target=None, category_id=None, person_id=None, how="none")


def normalise(text: str | None) -> str:
    """Text as rules compare it: Unicode NFKC (full-width forms and composed accents fold to
    one spelling), casefolded, every run of characters that are not letters or digits one
    space, trimmed. "  Example-Market #0042 " is "example market 0042"."""
    if not text:
        return ""
    folded = unicodedata.normalize("NFKC", text).casefold()
    return " ".join("".join(c if c.isalnum() else " " for c in folded).split())


def rule_pattern(description: str | None) -> str:
    """A description as a text rule's pattern: normalised, without the words that hold a
    digit. Store numbers, dates and reference numbers change from one transaction to the next,
    and a pattern that kept them would match only the transaction it was made from."""
    return " ".join(
        word for word in normalise(description).split() if not any(c.isdigit() for c in word)
    )


def _usable(target: str | None, category_id: int | None, categories: Set[int]) -> bool:
    """Whether a target can place a transaction: a category target needs a category that
    still exists; the other two need nothing."""
    if target == "category":
        return category_id is not None and category_id in categories
    return target in ("take_home", "not_counted")


def matching_rule(txn: Txn, rules: Sequence[Rule], categories: Set[int]) -> Rule | None:
    """The rule that places `txn`, or None (spec §6.3).

    A merchant rule wins over a text rule: it names the merchant whole, where a text rule only
    finds words in the description. Among text rules the longest pattern is the most specific,
    and the lowest id breaks a tie so the answer never depends on the order rules arrive in.
    A rule whose category is gone does not apply."""
    live = [r for r in rules if r.pattern and _usable(r.target, r.category_id, categories)]
    merchant = normalise(txn.merchant)
    if merchant:
        by_merchant = [r for r in live if r.match == "merchant" and r.pattern == merchant]
        if by_merchant:
            return min(by_merchant, key=lambda r: r.id)
    # Padding both sides with a space makes "contains" mean "contains on word boundaries":
    # "art" is found in "the art shop" and not in "party".
    words = f" {normalise(txn.description)} "
    by_text = [r for r in live if r.match == "text" and f" {r.pattern} " in words]
    if by_text:
        return min(by_text, key=lambda r: (-len(r.pattern), r.id))
    return None


def placeable(txn: Txn, *, counts: bool) -> bool:
    """False when step 1 or 2 decides `txn` (its account does not count, or it is not in US
    dollars): no decision of the reader's could place it anywhere else."""
    if txn.connection_account_id is not None and not counts:
        return False
    return txn.currency is None or txn.currency.upper() == USD


def _person(given: int | None, owner: int | None, people: Set[int]) -> int | None:
    """Take-home's person: the one the decision or rule names, else the login's owner; a
    person who no longer exists is as good as none."""
    if given is not None and given in people:
        return given
    if owner is not None and owner in people:
        return owner
    return None


def _placed(
    target: str,
    category_id: int | None,
    person_id: int | None,
    *,
    owner: int | None,
    people: Set[int],
    how: str,
    rule_id: int | None = None,
) -> Placement:
    return Placement(
        target=target,
        category_id=category_id if target == "category" else None,
        person_id=_person(person_id, owner, people) if target == "take_home" else None,
        how=how,
        rule_id=rule_id,
    )


def place(
    txn: Txn,
    *,
    counts: bool,
    owner_person_id: int | None,
    rules: Sequence[Rule],
    category_map: Mapping[str, MapRow],
    categories: Set[int],
    people: Set[int],
) -> Placement:
    """Where `txn` goes (spec §6), first match wins.

    `counts` is whether its account counts as spending (ignored for one added by hand, which
    always counts); `owner_person_id` the login's person; `categories` every category id that
    exists, active or not (a decision for a retired category still stands); `people` every
    person id that exists."""
    if txn.connection_account_id is not None and not counts:
        return Placement(target="not_counted", category_id=None, person_id=None, how="account")
    if not placeable(txn, counts=counts):
        return Placement(target="not_counted", category_id=None, person_id=None, how="currency")
    if _usable(txn.decision, txn.decision_category_id, categories):
        assert txn.decision is not None
        return _placed(
            txn.decision,
            txn.decision_category_id,
            txn.decision_person_id,
            owner=owner_person_id,
            people=people,
            how="you",
        )
    rule = matching_rule(txn, rules, categories)
    if rule is not None:
        return _placed(
            rule.target,
            rule.category_id,
            rule.person_id,
            owner=owner_person_id,
            people=people,
            how="rule",
            rule_id=rule.id,
        )
    row = category_map.get(txn.pfc_detailed) if txn.pfc_detailed else None
    if row is not None and _usable(row.target, row.category_id, categories):
        assert row.target is not None
        return _placed(
            row.target,
            row.category_id,
            None,
            owner=owner_person_id,
            people=people,
            how="list" if row.chosen_by == "you" else "suggested",
        )
    return NEEDS_READER


def rule_offer(txn: Txn) -> tuple[str, str, str] | None:
    """The rule the reader could make from `txn`, as (match, pattern, label) (spec §9.4): by
    merchant when it has one long enough, else by the description without its numbers, else
    None. The label is the merchant or description as written, for the screen."""
    merchant = (txn.merchant or "").strip()
    pattern = normalise(merchant)
    if len(pattern) >= MIN_PATTERN:
        return ("merchant", pattern, merchant)
    pattern = rule_pattern(txn.description)
    if len(pattern) >= MIN_PATTERN:
        return ("text", pattern, (txn.description or "").strip())
    return None
