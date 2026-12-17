"""Seeding helpers for the spending-from-transactions tests (2026-12-17 spending from
transactions spec §4, §14). They sit beside connections_factories.py, whose `login`, `external`
and `account` make the logins and accounts these hang from.

Every helper flushes and never commits. Invented names, merchants and figures only.
"""

import itertools
from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy import func, select

from app.models import (
    BankTransaction,
    BankTransactionFeed,
    Connection,
    ConnectionAccount,
    Person,
    SpendingCategory,
    SpendingCategoryMap,
    SpendingFeedAccount,
    SpendingRule,
)

# Plaid's primary codes. A detailed code is its primary, an underscore, and the rest; several
# primaries hold underscores themselves, so the primary is read by the longest that fits.
PLAID_PRIMARIES = (
    "INCOME",
    "TRANSFER_IN",
    "TRANSFER_OUT",
    "LOAN_PAYMENTS",
    "LOAN_DISBURSEMENTS",
    "BANK_FEES",
    "ENTERTAINMENT",
    "FOOD_AND_DRINK",
    "GENERAL_MERCHANDISE",
    "HOME_IMPROVEMENT",
    "MEDICAL",
    "PERSONAL_CARE",
    "GENERAL_SERVICES",
    "GOVERNMENT_AND_NON_PROFIT",
    "TRANSPORTATION",
    "TRAVEL",
    "RENT_AND_UTILITIES",
    "OTHER",
)

# Fresh invented transaction ids for feed rows, unique across a whole run.
_ids = itertools.count(1)


def primary_of(pfc: str) -> str:
    """The primary code a detailed code begins with: the longest known primary that fits,
    else everything before the first underscore."""
    known = [p for p in PLAID_PRIMARIES if pfc.startswith(f"{p}_")]
    if known:
        return max(known, key=len)
    return pfc.split("_", 1)[0]


async def category(db, name: str, *, kind: str = "living", active: bool = True) -> SpendingCategory:
    """A spending category, appended after the ones already there."""
    last = await db.scalar(select(func.max(SpendingCategory.sort_order)))
    row = SpendingCategory(
        name=name,
        slug=name.lower().replace(" ", "-"),
        sort_order=0 if last is None else last + 1,
        kind=kind,
        is_active=active,
    )
    db.add(row)
    await db.flush()
    return row


async def person(db, name: str) -> Person:
    """A household member; the first one made is the primary (there must be exactly one)."""
    anyone = await db.scalar(select(func.count()).select_from(Person))
    row = Person(name=name, is_primary=anyone == 0)
    db.add(row)
    await db.flush()
    return row


async def feed(
    db,
    connection: Connection,
    *,
    status: str = "complete",
    read_at: datetime | None = None,
    cursor: str | None = "cursor-1",
    detail: str | None = None,
) -> BankTransactionFeed:
    row = BankTransactionFeed(
        connection_id=connection.id,
        status=status,
        read_at=read_at,
        cursor=cursor,
        detail=detail,
    )
    db.add(row)
    await db.flush()
    return row


async def bank_txn(
    db,
    account_row: ConnectionAccount | None = None,
    *,
    spent_on: date,
    amount: Decimal | str,
    external_id: str | None = None,
    description: str = "EXAMPLE MARKET 0042",
    merchant: str | None = "Example Market",
    pfc_primary: str | None = "FOOD_AND_DRINK",
    pfc_detailed: str | None = "FOOD_AND_DRINK_GROCERIES",
    posted_on: date | None = None,
    authorized_on: date | None = None,
    currency: str | None = None,
    decision: str | None = None,
    decision_category_id: int | None = None,
    decision_person_id: int | None = None,
) -> BankTransaction:
    """A stored transaction. `account_row=None` is one the reader added by hand (no external
    id); a feed row gets a fresh invented id unless one is given. `posted_on` defaults to
    `spent_on`; a decision is stamped as made now."""
    by_hand = account_row is None
    row = BankTransaction(
        connection_account_id=None if by_hand else account_row.id,
        external_id=None if by_hand else (external_id or f"txn-{next(_ids)}"),
        posted_on=posted_on or spent_on,
        authorized_on=authorized_on,
        spent_on=spent_on,
        amount=Decimal(str(amount)),
        currency=currency,
        description=description,
        merchant=merchant,
        pfc_primary=pfc_primary,
        pfc_detailed=pfc_detailed,
        decision=decision,
        decision_category_id=decision_category_id,
        decision_person_id=decision_person_id,
        decided_at=None if decision is None else datetime.now(UTC),
    )
    db.add(row)
    await db.flush()
    return row


async def rule(
    db,
    *,
    match: str,
    pattern: str,
    target: str,
    category_id: int | None = None,
    person_id: int | None = None,
    label: str | None = None,
) -> SpendingRule:
    row = SpendingRule(
        match=match,
        pattern=pattern,
        target=target,
        category_id=category_id,
        person_id=person_id,
        label=label,
    )
    db.add(row)
    await db.flush()
    return row


async def map_row(
    db,
    pfc: str,
    *,
    target: str | None,
    category_id: int | None = None,
    chosen_by: str = "suggested",
    primary: str | None = None,
) -> SpendingCategoryMap:
    row = SpendingCategoryMap(
        pfc=pfc,
        primary=primary or primary_of(pfc),
        target=target,
        category_id=category_id,
        chosen_by=chosen_by,
    )
    db.add(row)
    await db.flush()
    return row


async def counts(db, account_row: ConnectionAccount, value: bool) -> SpendingFeedAccount:
    """The reader's word on whether an external account counts as spending."""
    row = SpendingFeedAccount(connection_account_id=account_row.id, counts=value)
    db.add(row)
    await db.flush()
    return row
