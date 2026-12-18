"""What each external account fills, and which dashboard accounts follow a rule (2026-12-17
account connections spec §10.3).

The checks here are what keep a reading from landing in the wrong row: a derived parent is
never a target (the server derives it from its components on every write, so a value written
there would be overwritten or, worse, disagree with them), an account is filled either directly
or by one split and never both, and a split splits something only with two members or more.
Several external accounts may fill one account directly: their readings are summed (§4.2).

A split is one of three things, told apart by its members' kinds: a retirement plan's total by
contribution source (§8.3), a stock plan account's by ESPP shares (§8.5), or a brokerage
account's by one of its holdings (§8.6). The second is exactly two members, one `espp` and one
`rest`, on a brokerage login (the only kind that reports a share count), with the ESPP ticker
set (the stock whose shares are counted), and there is at most one of it: the reader's lots are
one list, and two accounts dividing by it would each claim every lot. The third is exactly two
members, one `holding` and one `rest`, on a brokerage login, with the symbol it is split by;
any number of accounts may be split that way. A split naming `holding` is a split by a
holding, one naming `espp` is a split by ESPP shares, and a mix of either with any other kind
is refused.

Every refusal is a `Refused` with a sentence the Settings card shows as is. Nothing here
commits: the router owns the transaction.
"""

import re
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
from app.services.connections.holding import (
    HOLDING,
    HOLDING_KINDS,
    is_holding_split,
    names_holding,
)
from app.services.connections.proposal import derived_parent_ids
from app.services.connections.shares import SHARE_KINDS, is_share_split, names_shares
from app.services.employer_ticker import read_employer_ticker

CENT = Decimal("0.01")
# account_rules.amount is Numeric(14,2): anything at or past 10^12 cannot be stored.
MAX_ABS_AMOUNT = Decimal(10) ** 12
SHARES_SHAPE = (
    "A split by ESPP shares takes two accounts: one for the ESPP shares and one for "
    "everything else."
)
NO_TICKER = "Set the ESPP ticker in Settings first: the split counts that stock's shares."
HOLDING_SHAPE = (
    "A split by a holding takes two accounts: one for the holding and one for everything else."
)
NO_HOLDING = "Choose the holding to split by."
# The one provider whose logins report a share count and their holdings (providers/snaptrade.py).
COUNTS_SHARES = "snaptrade"
# A symbol a split by a holding may be by, once trimmed and upper-cased.
SYMBOL = re.compile(r"[A-Z0-9][A-Z0-9.\-]{0,19}")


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
    # The proposal's own rule, so what can be mapped is exactly what is proposed.
    if account_id in derived_parent_ids(accounts):
        raise Refused(f"{account.name} is the sum of its components: link the components instead.")
    return account


async def _split_member_ids(db: AsyncSession, *, other_than: int) -> set[int]:
    rows = await db.execute(
        select(ConnectionSplitMember.account_id).where(
            ConnectionSplitMember.connection_account_id != other_than
        )
    )
    return set(rows.scalars())


def split_by_shares():
    """External accounts split by ESPP shares: a split naming a share kind that is not a split
    by a holding (whose `rest` member is a share kind too). The SQL form of
    holding.split_type, for the readers that ask the database."""
    return (
        (ConnectionAccount.mapping_mode == "split")
        & ConnectionAccount.holding_symbol.is_(None)
        & ConnectionAccount.id.in_(
            select(ConnectionSplitMember.connection_account_id).where(
                ConnectionSplitMember.kind.in_(SHARE_KINDS)
            )
        )
        & ConnectionAccount.id.not_in(
            select(ConnectionSplitMember.connection_account_id).where(
                ConnectionSplitMember.kind == HOLDING
            )
        )
    )


async def _other_share_split(db: AsyncSession, *, other_than: int) -> str | None:
    """The name of another external account that is split by ESPP shares, if there is one."""
    return await db.scalar(
        select(ConnectionAccount.name)
        .where(ConnectionAccount.id != other_than, split_by_shares())
        .order_by(ConnectionAccount.id)
        .limit(1)
    )


def checked_symbol(value: str | None) -> str | None:
    """The symbol a split by a holding is by, trimmed and upper-cased; None when it is not
    one: 1 to 20 of A-Z, 0-9, `.` and `-`, starting with a letter or a digit."""
    if value is None:
        return None
    symbol = value.strip().upper()
    return symbol if SYMBOL.fullmatch(symbol) else None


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
    holding_symbol: str | None = None,
    holding_less_loan: bool | None = None,
) -> ConnectionAccount:
    """Point one external account at what it fills. Changing mode clears what the old mode
    held (a direct target, a split's members, the symbol a split by a holding is by); an
    omitted `invert_sign` keeps the stored one. `holding_symbol` and `holding_less_loan` are
    read only for a split by a holding (§8.6), whose members name `holding`; every other
    mapping stores neither."""
    row = await db.get(ConnectionAccount, connection_account_id)
    if row is None:
        raise NotFound()
    connection = await db.get(Connection, row.connection_id)
    if connection is None or connection.status == "removed":
        raise Refused("This account belongs to a removed login.")
    if mode not in MAPPING_MODES:
        raise Refused(f"Unknown mapping {mode!r}: choose direct, split, ignored or unmapped.")

    split: list[tuple[int, str]] = []
    symbol: str | None = None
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
        split = list(members or [])
        if names_holding(kind for _, kind in split):
            symbol = _checked_holding(row, connection, split, holding_symbol)
        split = await _checked_members(db, row, connection, split)

    row.mapping_mode = mode
    row.account_id = account_id if mode == "direct" else None
    row.holding_symbol = symbol
    row.holding_less_loan = symbol is not None and bool(holding_less_loan)
    if invert_sign is not None:
        row.invert_sign = invert_sign
    await db.execute(
        delete(ConnectionSplitMember).where(ConnectionSplitMember.connection_account_id == row.id)
    )
    for member_id, kind in split:
        db.add(ConnectionSplitMember(connection_account_id=row.id, account_id=member_id, kind=kind))
    await db.flush()
    return row


def _checked_holding(
    row: ConnectionAccount,
    connection: Connection,
    members: Sequence[tuple[int, str]],
    symbol: str | None,
) -> str:
    """A split by a holding's own shape, where it can be made, and its symbol (§8.6). Mixed
    with any other kind it is no split at all, so it is refused rather than guessed at. Any
    number of accounts may be split this way: nothing is shared between them."""
    if not is_holding_split(kind for _, kind in members):
        raise Refused(HOLDING_SHAPE)
    if connection.provider != COUNTS_SHARES:
        raise Refused(
            f"Only a brokerage login reports its holdings: {row.name} cannot be split by a holding."
        )
    checked = checked_symbol(symbol)
    if checked is None:
        raise Refused(NO_HOLDING)
    return checked


async def _checked_members(
    db: AsyncSession,
    row: ConnectionAccount,
    connection: Connection,
    members: Sequence[tuple[int, str]],
) -> list[tuple[int, str]]:
    kinds = [kind for _, kind in members]
    # A split by a holding had its shape and its symbol checked already (_checked_holding).
    if names_shares(kinds) and not names_holding(kinds):
        # A split by shares: its own shape, then where it can be made at all. Mixed with a
        # contribution kind it is neither split, so it is refused rather than guessed at.
        if not is_share_split(kinds):
            raise Refused(SHARES_SHAPE)
        if connection.provider != COUNTS_SHARES:
            raise Refused(
                f"Only a brokerage login reports its shares: {row.name} cannot be split by "
                "ESPP shares."
            )
        if await read_employer_ticker(db) is None:
            raise Refused(NO_TICKER)
        # The lots are one list: counted against two accounts, each would claim them all.
        other = await _other_share_split(db, other_than=row.id)
        if other is not None:
            raise Refused(
                f"{other} is already split by ESPP shares: your lots can be counted against "
                "one account only."
            )
    elif len(members) < 2:
        raise Refused("A split needs at least two accounts.")
    direct = await _direct_target_ids(db, other_than=row.id)
    elsewhere = await _split_member_ids(db, other_than=row.id)
    seen: set[int] = set()
    for member_id, kind in members:
        if kind not in SPLIT_KINDS and kind not in SHARE_KINDS and kind not in HOLDING_KINDS:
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
