"""What the spending routes refuse, and the one way a rule is saved (2026-12-17 spending from
transactions spec §9.3, §9.4).

Where a transaction goes is always the same triple: a target, a category with a `category`
target only, a person with a `take_home` target only. A decision, a rule, a category-list row
and a hand-added transaction all carry it, through two route modules, so the checks and their
codes live here once.
"""

from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Person, SpendingCategory, SpendingRule
from app.models.bank_transactions import RULE_MATCHES, TARGETS
from app.services.connections.placing import MIN_PATTERN, normalise

PATTERN_LENGTH = 160
LABEL_LENGTH = 160


def coded(status: int, code: str, message: str, **extra: object) -> HTTPException:
    """A refusal the page can answer by its code: the phase 1 shape (api/connections.py)."""
    return HTTPException(status_code=status, detail={"code": code, "message": message, **extra})


async def check_target(
    db: AsyncSession,
    target: str | None,
    category_id: int | None,
    person_id: int | None,
    *,
    allow_null_target: bool,
) -> None:
    """Refuse a (target, category, person) triple that does not hold together.

    A category must exist; it need not be active (a retired category still holds the months it
    was used in). A null target means "nowhere yet" (a cleared decision, a list row set to ask
    each time) and is allowed only where the caller says so; it carries no category or person.
    """
    if target is None:
        if not allow_null_target:
            raise coded(422, "target_required", "Choose where it goes.")
    elif target not in TARGETS:
        raise coded(422, "target_unknown", "That is not somewhere a transaction can go.")

    if target == "category":
        if category_id is None:
            raise coded(422, "category_required", "Choose a category.")
        if await db.get(SpendingCategory, category_id) is None:
            raise coded(422, "category_unknown", "That category no longer exists.")
    elif category_id is not None:
        raise coded(422, "category_not_allowed", "Only a category choice names a category.")

    if person_id is not None:
        if target != "take_home":
            raise coded(422, "person_not_allowed", "Only take-home pay names a person.")
        if await db.get(Person, person_id) is None:
            raise coded(422, "person_unknown", "That household member no longer exists.")


def rule_pattern_for(match: str, pattern: str) -> str:
    """A rule's pattern as it is stored: normalised, at least `MIN_PATTERN` characters, and no
    longer than its column. A `text` pattern that is too long is cut at a word (what is left is
    still contained in the descriptions the whole of it was); a `merchant` pattern must equal
    the merchant whole, so one that does not fit is refused rather than cut into a rule that
    could never apply."""
    if match not in RULE_MATCHES:
        raise coded(422, "match_unknown", "A rule matches a merchant or a description.")
    normalised = normalise(pattern)
    if len(normalised) > PATTERN_LENGTH:
        if match == "merchant":
            raise coded(422, "pattern_too_long", "That merchant name is too long for a rule.")
        normalised = normalised[: PATTERN_LENGTH + 1].rsplit(" ", 1)[0][:PATTERN_LENGTH].rstrip()
    if len(normalised) < MIN_PATTERN:
        raise coded(
            422, "pattern_too_short", f"A rule needs at least {MIN_PATTERN} letters or digits."
        )
    return normalised


async def save_rule(
    db: AsyncSession,
    *,
    match: str,
    pattern: str,
    label: str | None,
    target: str,
    category_id: int | None,
    person_id: int | None,
) -> SpendingRule:
    """Create the rule, or replace the one with the same match and pattern in place (its id is
    kept, so what already points at it still does). Flushes; the caller commits."""
    stored_pattern = rule_pattern_for(match, pattern)
    await check_target(db, target, category_id, person_id, allow_null_target=False)
    words = (label or "").strip()[:LABEL_LENGTH].rstrip() or None
    rule = await db.scalar(
        select(SpendingRule).where(
            SpendingRule.match == match, SpendingRule.pattern == stored_pattern
        )
    )
    if rule is None:
        rule = SpendingRule(match=match, pattern=stored_pattern)
        db.add(rule)
    rule.label = words
    rule.target = target
    rule.category_id = category_id
    rule.person_id = person_id
    await db.flush()
    return rule
