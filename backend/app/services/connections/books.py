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

A login's `person_id` is a fourth soft reference, to `people.id`, kept the same way
(login_person_names / relink_people_after_restore, and prune_dangling): the person prices a
split's contributions, so a login must never come out of a restore belonging to whoever now
holds its old id. Cleared, the login is simply nobody's until the reader says whose it is.

Spending from transactions (2026-12-17 spending from transactions spec §4.7) adds five more,
kept the same three ways (prune_dangling; spending_reference_names /
relink_spending_after_restore): a transaction's decision names a category and a person, a rule
names a category and a person, and a category-list row names a category. What clearing means
differs by kind:

- a decision whose category is gone loses the whole decision (the rules and the list place the
  transaction again); one whose person is gone keeps its target and loses the person;
- a rule whose category is gone is deleted; one whose person is gone loses the person;
- a category-list row whose category is gone asks the reader again (`target` and `category_id`
  null, `chosen_by` back to `suggested`).

note_reader_save and note_reader_spending_save mark a month the job recorded as the reader's.
Nothing here commits: every caller owns its transaction.
"""

from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime

from sqlalchemy import case, delete, func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.models import (
    Account,
    AccountRule,
    BankTransaction,
    Connection,
    ConnectionAccount,
    ConnectionSplitMember,
    Person,
    SpendingCategory,
    SpendingCategoryMap,
    SpendingRule,
    SpendingSyncMonth,
    SyncMonth,
)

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
        .values(
            mapping_mode="unmapped", account_id=None, holding_symbol=None, holding_less_loan=False
        )
    )
    return len(thin) + removed.rowcount


async def _person_names(db: AsyncSession) -> dict[int, str]:
    return dict((await db.execute(select(Person.id, Person.name))).tuples().all())


async def _login_person_ids(db: AsyncSession) -> set[int]:
    query = select(Connection.person_id).where(Connection.person_id.is_not(None))
    return set((await db.execute(query)).scalars())


async def _move_people(db: AsyncSession, moves: Moves) -> int:
    """Re-point or clear the logins' people, one login at a time by the LOGIN's id, so two
    people whose ids a restore swapped cannot be moved onto each other halfway through."""
    if not moves:
        return 0
    rows = (
        await db.execute(
            select(Connection.id, Connection.person_id).where(Connection.person_id.in_(list(moves)))
        )
    ).tuples()
    moved = rows.all()
    for connection_id, person_id in moved:
        await db.execute(
            update(Connection)
            .where(Connection.id == connection_id)
            .values(person_id=moves[person_id])
        )
    return len(moved)


async def _apply(db: AsyncSession, moves: Moves) -> int:
    changed = await _move_direct(db, moves)
    changed += await _move_members(db, moves)
    changed += await _move_rules(db, moves)
    changed += await _unmap_thin_splits(db)
    return changed


async def _category_names(db: AsyncSession) -> dict[int, str]:
    return dict(
        (await db.execute(select(SpendingCategory.id, SpendingCategory.name))).tuples().all()
    )


async def _ids_in(db: AsyncSession, *columns: InstrumentedAttribute[int | None]) -> set[int]:
    ids: set[int] = set()
    for column in columns:
        # Distinct: many decided transactions name the same few categories and people.
        ids.update(
            (await db.execute(select(column).where(column.is_not(None)).distinct())).scalars()
        )
    return ids


async def _spending_category_ids(db: AsyncSession) -> set[int]:
    return await _ids_in(
        db,
        BankTransaction.decision_category_id,
        SpendingRule.category_id,
        SpendingCategoryMap.category_id,
    )


async def _spending_person_ids(db: AsyncSession) -> set[int]:
    return await _ids_in(db, BankTransaction.decision_person_id, SpendingRule.person_id)


async def _repoint(
    db: AsyncSession, column: InstrumentedAttribute[int | None], moves: Moves
) -> int:
    """Move every reference in `column` to its new id in ONE statement: a restore can swap two
    ids, and moving them one value at a time would carry the first move along with the
    second."""
    moved = {old: new for old, new in moves.items() if new is not None}
    if not moved:
        return 0
    result = await db.execute(
        update(column.class_)
        .where(column.in_(list(moved)))
        .values({column.key: case(moved, value=column)})
    )
    return result.rowcount


async def _move_spending_categories(db: AsyncSession, moves: Moves) -> int:
    """Re-point, or clear as the module docstring says, every spending reference to a
    category."""
    cleared = [old for old, new in moves.items() if new is None]
    changed = 0
    if cleared:
        for statement in (
            update(BankTransaction)
            .where(BankTransaction.decision_category_id.in_(cleared))
            .values(
                decision=None, decision_category_id=None, decision_person_id=None, decided_at=None
            ),
            delete(SpendingRule).where(SpendingRule.category_id.in_(cleared)),
            update(SpendingCategoryMap)
            .where(SpendingCategoryMap.category_id.in_(cleared))
            .values(target=None, category_id=None, chosen_by="suggested"),
        ):
            changed += (await db.execute(statement)).rowcount
    for column in (
        BankTransaction.decision_category_id,
        SpendingRule.category_id,
        SpendingCategoryMap.category_id,
    ):
        changed += await _repoint(db, column, moves)
    return changed


async def _move_spending_people(db: AsyncSession, moves: Moves) -> int:
    """Re-point or clear every spending reference to a person; a cleared one keeps its
    target."""
    cleared = [old for old, new in moves.items() if new is None]
    changed = 0
    for column in (BankTransaction.decision_person_id, SpendingRule.person_id):
        if cleared:
            result = await db.execute(
                update(column.class_).where(column.in_(cleared)).values({column.key: None})
            )
            changed += result.rowcount
        changed += await _repoint(db, column, moves)
    return changed


async def prune_dangling(db: AsyncSession) -> int:
    """Clear every reference to an account, a person or a spending category that no longer
    exists. Returns the rows changed."""
    existing = set(await _account_names(db))
    gone = await _referenced_ids(db) - existing
    changed = await _apply(db, dict.fromkeys(gone))
    people = set(await _person_names(db))
    nobody = await _login_person_ids(db) - people
    changed += await _move_people(db, dict.fromkeys(nobody))
    # Categories before people: a decision that loses its category loses its person with it,
    # and is then not counted twice.
    no_category = await _spending_category_ids(db) - set(await _category_names(db))
    changed += await _move_spending_categories(db, dict.fromkeys(no_category))
    no_person = await _spending_person_ids(db) - people
    return changed + await _move_spending_people(db, dict.fromkeys(no_person))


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


async def login_person_names(db: AsyncSession) -> dict[int, str]:
    """The name of every person a login belongs to, read before a restore's truncate."""
    names = await _person_names(db)
    return {
        person_id: names[person_id]
        for person_id in await _login_person_ids(db)
        if person_id in names
    }


async def relink_people_after_restore(db: AsyncSession, before: dict[int, str]) -> None:
    """Re-check every login's person against the restored people by name: the id is kept when
    it still has its name, follows the name to its new id (names are unique), and is cleared
    otherwise."""
    moves = _moves_by_name(await _login_person_ids(db), before, await _person_names(db))
    await _move_people(db, moves)


def _moves_by_name(
    referenced: set[int], before: Mapping[int, str], names: Mapping[int, str]
) -> dict[int, int | None]:
    """Where each referenced id goes after a restore, for a table whose names are unique
    (people, spending categories): nowhere when it still has its name, to the id now carrying
    that name, or None (cleared) when it had no name before or its name is gone."""
    ids_by_name = {name: row_id for row_id, name in names.items()}
    moves: dict[int, int | None] = {}
    for row_id in referenced:
        name = before.get(row_id)
        if name is not None and names.get(row_id) == name:
            continue  # the same row, at the same id
        moves[row_id] = None if name is None else ids_by_name.get(name)
    return moves


@dataclass(frozen=True)
class SpendingNames:
    """The names behind every category and person id the spending tables reference, read
    before a restore's truncate."""

    categories: dict[int, str]
    people: dict[int, str]


async def spending_reference_names(db: AsyncSession) -> SpendingNames:
    """The names of every category and person a decision, a rule or a category-list row
    references. A reference to a missing row has no name, and is cleared by the relink."""
    categories = await _category_names(db)
    people = await _person_names(db)
    return SpendingNames(
        categories={
            row_id: categories[row_id]
            for row_id in await _spending_category_ids(db)
            if row_id in categories
        },
        people={
            row_id: people[row_id] for row_id in await _spending_person_ids(db) if row_id in people
        },
    )


async def relink_spending_after_restore(db: AsyncSession, before: SpendingNames) -> None:
    """Re-check every spending reference against the restored categories and people by name
    (see the module docstring): kept, followed to the namesake's new id, or cleared."""
    await _move_spending_categories(
        db,
        _moves_by_name(
            await _spending_category_ids(db), before.categories, await _category_names(db)
        ),
    )
    await _move_spending_people(
        db,
        _moves_by_name(await _spending_person_ids(db), before.people, await _person_names(db)),
    )


async def note_reader_save(db: AsyncSession, month: date) -> None:
    """Mark a month the job recorded as saved by someone else (spec §9). Called by
    month_writes for every balances save that is not the job's own, whether or not a figure
    changed: a save that changes nothing logs nothing, and without this mark the job could
    not tell that the reader had been there. One UPDATE that touches no row for a month the
    job never recorded. Never commits: it rides the save's own transaction."""
    await db.execute(
        update(SyncMonth)
        .where(SyncMonth.month == month, SyncMonth.reader_saved_at.is_(None))
        .values(reader_saved_at=datetime.now(UTC))
    )


async def note_reader_spending_save(db: AsyncSession, month: date) -> None:
    """note_reader_save for a month's spending (2026-12-17 spending from transactions spec §8):
    called by month_writes for every spending save that is not the job's own, whether or not a
    figure changed, so the job stops refreshing a month the reader has been in. Never
    commits."""
    await db.execute(
        update(SpendingSyncMonth)
        .where(SpendingSyncMonth.month == month, SpendingSyncMonth.reader_saved_at.is_(None))
        .values(reader_saved_at=datetime.now(UTC))
    )
