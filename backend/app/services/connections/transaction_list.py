"""The transactions list and the helpers behind its writes (2026-12-17 spending from
transactions spec §9.4).

A month is a few hundred rows, so the list places the whole month in Python
(spending_store.placed_month, the same placing the month's proposal and the recorder read) and
filters, counts and pages the placements: `state`, `category_id` and `take_home` are questions
about where a transaction goes, which only placing answers. `q` is matched here too, as plain
text, so a `%` or `_` the reader types is looked for as itself.

Nothing about a transaction is logged here or in the routes (spec §3.5).
"""

from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import BankTransaction, Connection, ConnectionAccount, SpendingRule
from app.schemas.bank_transactions import (
    BankTransactionOut,
    BankTransactionsPageOut,
    HandTransactionIn,
    PlacementOut,
    RuleOfferOut,
    StateCountsOut,
    TransactionAccountOut,
)
from app.services.connections.placing import Placement, rule_offer
from app.services.connections.spending_store import (
    PlacingContext,
    _of_these_books,
    as_txn,
    place_row,
    placed_all,
    placed_month,
)
from app.services.connections.spending_validate import check_target, coded
from app.services.connections.suggest import category_words
from app.services.money import require_reasonable_date

STATES = ("all", "unplaced", "not_counted", "counted")
CENT = Decimal("0.01")
# Numeric(12, 2): ten digits before the point.
AMOUNT_LIMIT = Decimal("10000000000")
DESCRIPTION_LENGTH = 255

Placed = list[tuple[BankTransaction, Placement]]


def state_of(placement: Placement) -> str:
    """Which tab a placement sits under besides `all`."""
    if placement.target is None:
        return "unplaced"
    if placement.target == "not_counted":
        return "not_counted"
    return "counted"


async def month_bounds(db: AsyncSession) -> tuple[date | None, date | None]:
    """The first and last months that hold a transaction of these books; both None when none
    is stored."""
    first, last = (
        await db.execute(
            select(func.min(BankTransaction.spent_on), func.max(BankTransaction.spent_on)).where(
                _of_these_books()
            )
        )
    ).one()
    if first is None:
        return None, None
    return first.replace(day=1), last.replace(day=1)


async def find(db: AsyncSession, txn_id: int) -> BankTransaction | None:
    """A stored transaction of these books, or None. A row under a Plaid login of the other
    environment is never listed, so it is no transaction here either."""
    return (
        await db.execute(
            select(BankTransaction)
            .where(BankTransaction.id == txn_id, _of_these_books())
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


def _plaid_category(row: BankTransaction) -> str | None:
    """Plaid's category in words; None for one added by hand, or a feed row Plaid gave no
    category at all (calling that "Other" would claim Plaid said so)."""
    if row.connection_account_id is None or (row.pfc_primary is None and row.pfc_detailed is None):
        return None
    return category_words(row.pfc_primary, row.pfc_detailed)[1]


async def describe(db: AsyncSession, placed: Placed) -> list[BankTransactionOut]:
    """Each row as §9.4 shows it, its account and its placing rule's words read once for all
    of them."""
    account_ids = {row.connection_account_id for row, _ in placed} - {None}
    accounts: dict[int, TransactionAccountOut] = {}
    if account_ids:
        for account_id, institution, name, mask in (
            await db.execute(
                select(
                    ConnectionAccount.id,
                    Connection.institution_name,
                    ConnectionAccount.name,
                    ConnectionAccount.mask,
                )
                .join(Connection, Connection.id == ConnectionAccount.connection_id)
                .where(ConnectionAccount.id.in_(account_ids))
            )
        ).tuples():
            accounts[account_id] = TransactionAccountOut(
                connection_account_id=account_id,
                institution_name=institution,
                name=name,
                mask=mask,
            )
    rule_ids = {placement.rule_id for _, placement in placed} - {None}
    rule_labels: dict[int, str] = {}
    if rule_ids:
        for rule_id, label, pattern in (
            await db.execute(
                select(SpendingRule.id, SpendingRule.label, SpendingRule.pattern).where(
                    SpendingRule.id.in_(rule_ids)
                )
            )
        ).tuples():
            rule_labels[rule_id] = label or pattern

    out = []
    for row, placement in placed:
        offer = rule_offer(as_txn(row))
        out.append(
            BankTransactionOut(
                id=row.id,
                source="hand" if row.connection_account_id is None else "feed",
                spent_on=row.spent_on,
                posted_on=row.posted_on,
                description=row.description,
                merchant=row.merchant,
                amount=row.amount,
                currency=row.currency,
                account=(
                    None
                    if row.connection_account_id is None
                    else accounts.get(row.connection_account_id)
                ),
                plaid_category=_plaid_category(row),
                placement=PlacementOut(
                    target=placement.target,
                    category_id=placement.category_id,
                    person_id=placement.person_id,
                    how=placement.how,
                    rule_id=placement.rule_id,
                    rule_label=(
                        None if placement.rule_id is None else rule_labels.get(placement.rule_id)
                    ),
                ),
                decided=row.decision is not None,
                rule_offer=(
                    None
                    if offer is None
                    else RuleOfferOut(match=offer[0], pattern=offer[1], label=offer[2])
                ),
            )
        )
    return out


def _matches(row: BankTransaction, needle: str) -> bool:
    return needle in row.description.casefold() or needle in (row.merchant or "").casefold()


async def list_page(
    db: AsyncSession,
    ctx: PlacingContext,
    *,
    month: date | None,
    today: date,
    state: str,
    category_id: int | None,
    take_home: bool,
    connection_account_id: int | None,
    q: str | None,
    limit: int,
    offset: int,
) -> BankTransactionsPageOut:
    """One page of a month's transactions, newest first then by id (§9.4). `month` None is the
    newest month that has a transaction, or `today`'s month when none does."""
    first, last = await month_bounds(db)
    if month is None:
        month = last if last is not None else today.replace(day=1)
    placed = await placed_month(db, ctx, month)

    tabs = {name: 0 for name in STATES}
    tabs["all"] = len(placed)
    for _, placement in placed:
        tabs[state_of(placement)] += 1

    needle = (q or "").strip().casefold()
    kept = [
        (row, placement)
        for row, placement in placed
        if (state == "all" or state_of(placement) == state)
        and (
            category_id is None
            or (placement.target == "category" and placement.category_id == category_id)
        )
        and (not take_home or placement.target == "take_home")
        and (connection_account_id is None or row.connection_account_id == connection_account_id)
        and (not needle or _matches(row, needle))
    ]
    kept.sort(key=lambda pair: (pair[0].spent_on, pair[0].id), reverse=True)
    return BankTransactionsPageOut(
        month=month,
        first_month=first,
        last_month=last,
        total=len(kept),
        counts=StateCountsOut(**tabs),
        items=await describe(db, kept[offset : offset + limit]),
    )


async def placed_one(
    db: AsyncSession, ctx: PlacingContext, row: BankTransaction
) -> BankTransactionOut:
    (item,) = await describe(db, [(row, place_row(ctx, row))])
    return item


async def placed_by_rule(
    db: AsyncSession, ctx: PlacingContext, rule_id: int, *, besides: int
) -> int:
    """How many stored transactions other than `besides` the rule now places (§9.4's
    `also_placed`, any month). One the reader decided is placed by them, not by the rule."""
    return sum(
        1
        for row, placement in await placed_all(db, ctx)
        if row.id != besides and placement.how == "rule" and placement.rule_id == rule_id
    )


def set_decision(
    row: BankTransaction,
    target: str | None,
    category_id: int | None,
    person_id: int | None,
    *,
    now: datetime | None = None,
) -> None:
    """Store the reader's choice on `row`; a null target clears all four decision columns, so
    the rules and the category list place it again."""
    if target is None:
        row.decision = row.decision_category_id = row.decision_person_id = None
        row.decided_at = None
        return
    row.decision = target
    row.decision_category_id = category_id
    row.decision_person_id = person_id
    row.decided_at = now or datetime.now(UTC)


async def checked_hand(db: AsyncSession, body: HandTransactionIn) -> tuple[str, Decimal]:
    """A hand-added transaction's description and amount as they are stored, after every
    check (§9.4): the description trimmed, 1 to 255 characters; the amount in cents, not zero,
    within the column; a reasonable day; a target that holds together."""
    description = body.description.strip()
    if not description:
        raise coded(422, "description_required", "Describe the transaction.")
    if len(description) > DESCRIPTION_LENGTH:
        raise coded(
            422,
            "description_too_long",
            f"A description is at most {DESCRIPTION_LENGTH} characters.",
        )
    # Bounded before it is rounded: a huge figure would overflow the rounding itself, and one
    # a fraction of a cent under the limit rounds up onto it.
    too_large = coded(422, "amount_out_of_range", "That amount is too large to store.")
    if not body.amount.is_finite() or abs(body.amount) >= AMOUNT_LIMIT:
        raise too_large
    amount = body.amount.quantize(CENT, rounding=ROUND_HALF_UP) + 0
    if amount == 0:
        raise coded(422, "amount_zero", "A transaction of nothing has nothing to count.")
    if abs(amount) >= AMOUNT_LIMIT:
        raise too_large
    require_reasonable_date(body.spent_on, "spent_on")
    await check_target(db, body.target, body.category_id, body.person_id, allow_null_target=False)
    return description, amount
