"""The connection tables' soft references to the dashboard's accounts (2026-12-17 account
connections spec §4.7).

Three tables point at `accounts.id` with plain integers instead of foreign keys (a restore's
TRUNCATE … CASCADE would otherwise empty them): a `direct` mapping's `account_id`, a split
member's `account_id`, and a rule's `account_id`. This module keeps them honest.

- prune_dangling: a reference whose account is gone is cleared. Run at the start of every sync
  and before the overview is read.
- mapped_account_names / relink_after_restore: a restore may bring back the same accounts under
  other ids (another server's snapshot), or other accounts under the same ids. apply_restore
  reads the referenced accounts' names before its truncate and relinks by name after its
  inserts, in its own transaction: a reference keeps its id when that id still has its name,
  follows the name when exactly one restored account has it, and is cleared otherwise. A
  mapping can therefore never land on a different account.

Clearing means: a direct mapping becomes `unmapped`, a split member or a rule is deleted, and a
split left with fewer than two members becomes `unmapped` with its last member removed.
Nothing here commits: every caller owns its transaction.
"""

from collections import defaultdict
from collections.abc import Mapping

from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Account, AccountRule, ConnectionAccount, ConnectionSplitMember

# Where a referenced account id goes: a new id, or None to clear the reference. Ids that keep
# their account are simply absent.
Moves = Mapping[int, int | None]


async def _referenced_ids(db: AsyncSession) -> set[int]:
    direct = select(ConnectionAccount.account_id).where(
        ConnectionAccount.mapping_mode == "direct", ConnectionAccount.account_id.is_not(None)
    )
    members = select(ConnectionSplitMember.account_id)
    rules = select(AccountRule.account_id)
    ids: set[int] = set()
    for query in (direct, members, rules):
        ids.update((await db.execute(query)).scalars())
    return ids


async def _account_names(db: AsyncSession) -> dict[int, str]:
    return dict((await db.execute(select(Account.id, Account.name))).tuples().all())


async def _move_direct(db: AsyncSession, moves: Moves) -> int:
    """Re-point or unmap the direct mappings; a direct mapping with no account at all is
    unmapped too (it names nothing to fill)."""
    rows = (
        await db.execute(
            select(ConnectionAccount.id, ConnectionAccount.account_id).where(
                ConnectionAccount.mapping_mode == "direct"
            )
        )
    ).tuples()
    changed = 0
    for row_id, account_id in rows.all():
        if account_id is not None and account_id not in moves:
            continue
        target = None if account_id is None else moves[account_id]
        values = (
            {"account_id": target}
            if target is not None
            else {"mapping_mode": "unmapped", "account_id": None}
        )
        await db.execute(
            update(ConnectionAccount).where(ConnectionAccount.id == row_id).values(values)
        )
        changed += 1
    return changed


async def _move_members(db: AsyncSession, moves: Moves) -> int:
    """Re-point or delete split members. Every moved member is deleted first and the
    re-pointed ones inserted after: a restore can swap two members' ids, and moving them one
    row at a time would collide on (connection_account_id, account_id) halfway through. The
    moves are one-to-one (account names are unique), so the inserts cannot collide."""
    rows = (
        await db.execute(
            select(
                ConnectionSplitMember.id,
                ConnectionSplitMember.connection_account_id,
                ConnectionSplitMember.account_id,
                ConnectionSplitMember.kind,
            ).where(ConnectionSplitMember.account_id.in_(list(moves)))
        )
    ).tuples()
    moved = rows.all()
    if not moved:
        return 0
    await db.execute(
        delete(ConnectionSplitMember).where(
            ConnectionSplitMember.id.in_([row_id for row_id, *_ in moved])
        )
    )
    kept = [
        {"connection_account_id": parent, "account_id": moves[account_id], "kind": kind}
        for _, parent, account_id, kind in moved
        if moves[account_id] is not None
    ]
    if kept:
        await db.execute(insert(ConnectionSplitMember), kept)
    return len(moved)


async def _move_rules(db: AsyncSession, moves: Moves) -> int:
    """Re-point or delete rules: the key IS the account id, so a re-point is a delete and an
    insert, all deletes first (the members' reasoning)."""
    rows = (
        await db.execute(
            select(
                AccountRule.account_id, AccountRule.kind, AccountRule.amount, AccountRule.updated_at
            ).where(AccountRule.account_id.in_(list(moves)))
        )
    ).tuples()
    moved = rows.all()
    if not moved:
        return 0
    await db.execute(
        delete(AccountRule).where(AccountRule.account_id.in_([row[0] for row in moved]))
    )
    kept = [
        {"account_id": moves[account_id], "kind": kind, "amount": amount, "updated_at": at}
        for account_id, kind, amount, at in moved
        if moves[account_id] is not None
    ]
    if kept:
        await db.execute(insert(AccountRule), kept)
    return len(moved)


async def _unmap_thin_splits(db: AsyncSession) -> int:
    """A split needs two members to split anything: one left with fewer is unmapped, and its
    last member removed."""
    member_count = (
        select(func.count())
        .where(ConnectionSplitMember.connection_account_id == ConnectionAccount.id)
        .scalar_subquery()
    )
    thin = (
        (
            await db.execute(
                select(ConnectionAccount.id).where(
                    ConnectionAccount.mapping_mode == "split", member_count < 2
                )
            )
        )
        .scalars()
        .all()
    )
    if not thin:
        return 0
    removed = await db.execute(
        delete(ConnectionSplitMember).where(ConnectionSplitMember.connection_account_id.in_(thin))
    )
    await db.execute(
        update(ConnectionAccount)
        .where(ConnectionAccount.id.in_(thin))
        .values(mapping_mode="unmapped", account_id=None)
    )
    return len(thin) + removed.rowcount


async def _apply(db: AsyncSession, moves: Moves) -> int:
    changed = await _move_direct(db, moves)
    changed += await _move_members(db, moves)
    changed += await _move_rules(db, moves)
    changed += await _unmap_thin_splits(db)
    return changed


async def prune_dangling(db: AsyncSession) -> int:
    """Clear every reference to an account that no longer exists. Returns the rows changed."""
    existing = set(await _account_names(db))
    gone = await _referenced_ids(db) - existing
    return await _apply(db, dict.fromkeys(gone))


async def mapped_account_names(db: AsyncSession) -> dict[int, str]:
    """The name of every account a mapping, a split member or a rule references, read before
    a restore's truncate. A reference to a missing account has no name, and is cleared by the
    relink."""
    names = await _account_names(db)
    return {
        account_id: names[account_id]
        for account_id in await _referenced_ids(db)
        if account_id in names
    }


async def relink_after_restore(db: AsyncSession, before: dict[int, str]) -> None:
    """Re-check every reference against the restored accounts by name (see the module
    docstring)."""
    names = await _account_names(db)
    ids_by_name: dict[str, list[int]] = defaultdict(list)
    for account_id, name in names.items():
        ids_by_name[name].append(account_id)
    moves: dict[int, int | None] = {}
    for account_id in await _referenced_ids(db):
        name = before.get(account_id)
        if name is not None and names.get(account_id) == name:
            continue  # the same account, at the same id
        candidates = ids_by_name.get(name, []) if name is not None else []
        moves[account_id] = candidates[0] if len(candidates) == 1 else None
    await _apply(db, moves)
