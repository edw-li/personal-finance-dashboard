"""What each external account fills, and which dashboard accounts follow a rule (2026-12-17
account connections spec §10.3).

The checks here are what keep a reading from landing in the wrong row: a derived parent is
never a target (the server derives it from its components on every write, so a value written
there would be overwritten or, worse, disagree with them), an account is filled either directly
or by one split and never both, and a split splits something only with two members or more.
Several external accounts may fill one account directly: their readings are summed (§4.2).

Every refusal is a `Refused` with a sentence the Settings card shows as is. Nothing here
commits: the router owns the transaction.
"""

from collections.abc import Sequence
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Account,
    AccountRule,
    Connection,
    ConnectionAccount,
    ConnectionSplitMember,
)
from app.models.connections import MAPPING_MODES, RULE_KINDS, SPLIT_KINDS
from app.services.derived_accounts import derived_parent_balances

CENT = Decimal("0.01")
# account_rules.amount is Numeric(14,2): anything at or past 10^12 cannot be stored.
MAX_ABS_AMOUNT = Decimal(10) ** 12


class Refused(Exception):
    """A mapping or a rule the dashboard will not store; `message` is for the reader."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class NotFound(Exception):
    """The external account named in the path does not exist."""


def _or_list(items: Sequence[str]) -> str:
    return f"{', '.join(items[:-1])} or {items[-1]}"


async def _target(db: AsyncSession, account_id: int) -> Account:
    """A dashboard account a reading or a rule may fill: it exists, it is active, and it is not
    a derived parent."""
    accounts = list((await db.execute(select(Account))).scalars())
    by_id = {account.id: account for account in accounts}
    account = by_id.get(account_id)
    if account is None:
        raise Refused(f"There is no dashboard account {account_id}.")
    if not account.is_active:
        raise Refused(
            f"{account.name} is inactive: reactivate it first, or choose another account."
        )
    # Asked of derived_parent_balances itself, every account at zero, so a parent here is
    # exactly a parent where the server derives it (proposal.derived_parent_ids' reasoning).
    parents = derived_parent_balances(accounts, {other.id: Decimal(0) for other in accounts})
    if account_id in parents:
        raise Refused(f"{account.name} is the sum of its components: link the components instead.")
    return account


async def _split_member_ids(db: AsyncSession, *, other_than: int) -> set[int]:
    rows = await db.execute(
        select(ConnectionSplitMember.account_id).where(
            ConnectionSplitMember.connection_account_id != other_than
        )
    )
    return set(rows.scalars())


async def _direct_target_ids(db: AsyncSession, *, other_than: int) -> set[int]:
    rows = await db.execute(
        select(ConnectionAccount.account_id).where(
            ConnectionAccount.mapping_mode == "direct",
            ConnectionAccount.account_id.is_not(None),
            ConnectionAccount.id != other_than,
        )
    )
    return set(rows.scalars())


async def set_mapping(
    db: AsyncSession,
    connection_account_id: int,
    *,
    mode: str,
    account_id: int | None = None,
    invert_sign: bool | None = None,
    members: Sequence[tuple[int, str]] | None = None,
) -> ConnectionAccount:
    """Point one external account at what it fills. Changing mode clears what the old mode
    held (a direct target, a split's members); an omitted `invert_sign` keeps the stored one."""
    row = await db.get(ConnectionAccount, connection_account_id)
    if row is None:
        raise NotFound()
    connection = await db.get(Connection, row.connection_id)
    if connection is None or connection.status == "removed":
        raise Refused("This account belongs to a removed login.")
    if mode not in MAPPING_MODES:
        raise Refused(f"Unknown mapping {mode!r}: choose direct, split, ignored or unmapped.")

    split: list[tuple[int, str]] = []
    if mode == "direct":
        if account_id is None:
            raise Refused("Choose the dashboard account this account fills.")
        target = await _target(db, account_id)
        # Members of this account's own split do not count: the split goes with the change.
        if account_id in await _split_member_ids(db, other_than=row.id):
            raise Refused(
                f"{target.name} is part of a split: an account filled by a split cannot also "
                "be filled directly."
            )
    elif mode == "split":
        split = await _checked_members(db, row.id, members or [])

    row.mapping_mode = mode
    row.account_id = account_id if mode == "direct" else None
    if invert_sign is not None:
        row.invert_sign = invert_sign
    await db.execute(
        delete(ConnectionSplitMember).where(ConnectionSplitMember.connection_account_id == row.id)
    )
    for member_id, kind in split:
        db.add(ConnectionSplitMember(connection_account_id=row.id, account_id=member_id, kind=kind))
    await db.flush()
    return row


async def _checked_members(
    db: AsyncSession, row_id: int, members: Sequence[tuple[int, str]]
) -> list[tuple[int, str]]:
    if len(members) < 2:
        raise Refused("A split needs at least two accounts.")
    direct = await _direct_target_ids(db, other_than=row_id)
    elsewhere = await _split_member_ids(db, other_than=row_id)
    seen: set[int] = set()
    for member_id, kind in members:
        if kind not in SPLIT_KINDS:
            raise Refused(f"Unknown kind {kind!r}: choose {_or_list(SPLIT_KINDS)}.")
        target = await _target(db, member_id)
        if member_id in seen:
            raise Refused(f"{target.name} is named twice in the split.")
        seen.add(member_id)
        if member_id in direct:
            raise Refused(f"{target.name} is already filled directly by a linked account.")
        if member_id in elsewhere:
            raise Refused(f"{target.name} is already part of another split.")
    return list(members)


async def set_rule(
    db: AsyncSession, account_id: int, *, kind: str, amount: Decimal | None
) -> AccountRule:
    """Make `account_id` follow a rule (§4.5), replacing any it had: `carry_forward` keeps last
    month's value, `monthly_step` adds a signed amount to it each month."""
    if kind not in RULE_KINDS:
        raise Refused(f"Unknown rule {kind!r}: choose {_or_list(RULE_KINDS)}.")
    if kind == "carry_forward" and amount is not None:
        raise Refused("Stays the same takes no amount.")
    if kind == "monthly_step":
        if amount is None:
            raise Refused("A monthly change needs an amount.")
        if not amount.is_finite() or amount.copy_abs() >= MAX_ABS_AMOUNT:
            raise Refused("The amount is too large.")
        amount = amount.quantize(CENT, rounding=ROUND_HALF_UP)
        if amount.copy_abs() >= MAX_ABS_AMOUNT:
            raise Refused("The amount is too large.")
        if amount == 0:
            raise Refused("A monthly change of zero is no change: use Stays the same.")
    await _target(db, account_id)
    rule = await db.get(AccountRule, account_id)
    if rule is None:
        rule = AccountRule(account_id=account_id, kind=kind, amount=amount)
        db.add(rule)
    else:
        rule.kind = kind
        rule.amount = amount
        rule.updated_at = datetime.now(UTC)
    await db.flush()
    return rule


async def delete_rule(db: AsyncSession, account_id: int) -> None:
    """The account is typed each month again. Nothing to delete is not an error."""
    await db.execute(delete(AccountRule).where(AccountRule.account_id == account_id))
