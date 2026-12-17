"""The Connections page's one read (2026-12-17 account connections spec §10.1, §11).

What the page needs to say where everything stands: which providers this server has keys for
(and which variables are missing), how many lifetime Plaid logins are spent, the logins with
their accounts and what each fills, how every active dashboard account updates (`coverage`,
which answers "is everything covered"), the runs, when the next read is, and what needs the
reader (`attention`, attention.py's list).

`coverage` describes the arrangement, not one month's figures (that is the month proposal's
job, §8): an account is `synced` when an external account on a login that is read fills it
directly, `estimated` when it is a member of such a split, `rule` when it follows a rule,
`derived` when the server sums it from its components, and `manual` otherwise. "A login that is
read" is the proposal's own test (store.py): not removed, and for Plaid only this server's
environment, since a sandbox login's figures never reach real books (§3.7).

prune_dangling runs first and is committed, so no reference to a deleted account is shown.
"""

from collections import defaultdict
from datetime import UTC, datetime

from pydantic import ValidationError
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import (
    Account,
    AccountRule,
    Connection,
    ConnectionAccount,
    ConnectionSplitMember,
)
from app.schemas.connections import (
    AccountMappingOut,
    ConnectionAccountOut,
    ConnectionOut,
    ConnectionsOverviewOut,
    CoverageCountsOut,
    CoverageRowOut,
    PlaidProviderOut,
    ProvidersOut,
    RuleOut,
    SnaptradeProviderOut,
    SplitMemberOut,
    SyncRunOut,
)
from app.services.connections.attention import attention_sentences
from app.services.connections.books import prune_dangling
from app.services.connections.keys import PLAID_ITEM_LIMIT
from app.services.connections.proposal import RuleFact, derived_parent_ids, rule_label
from app.services.connections.runs import (
    read_auto_record,
    read_auto_record_spending,
    read_last_run,
    read_runs,
)
from app.services.scheduler import get_connections_next_run_time, is_scheduler_running

DERIVED = "Sum of its components"
MANUAL = "Typed each month"


async def plaid_items_used(db: AsyncSession) -> int:
    """Plaid logins of the production environment ever created here, removed ones included:
    the Trial plan never gives a slot back (§1)."""
    count = await db.scalar(
        select(func.count())
        .select_from(Connection)
        .where(Connection.provider == "plaid", Connection.environment == "production")
    )
    return int(count or 0)


def _members_by_row(pairs) -> dict[int, list[SplitMemberOut]]:
    members: dict[int, list[SplitMemberOut]] = defaultdict(list)
    for row_id, account_id, kind in pairs:
        members[row_id].append(SplitMemberOut(account_id=account_id, kind=kind))
    return members


def _account_out(row: ConnectionAccount, members: list[SplitMemberOut]) -> ConnectionAccountOut:
    return ConnectionAccountOut(
        id=row.id,
        name=row.name,
        official_name=row.official_name,
        mask=row.mask,
        kind=row.kind,
        subtype=row.subtype,
        currency=row.currency,
        is_gone=row.is_gone,
        last_balance=row.last_balance,
        last_balance_at=row.last_balance_at,
        mapping=AccountMappingOut(
            mode=row.mapping_mode,
            account_id=row.account_id,
            invert_sign=row.invert_sign,
            members=members if row.mapping_mode == "split" else [],
        ),
    )


async def _members(db: AsyncSession, row_ids: list[int]) -> dict[int, list[SplitMemberOut]]:
    if not row_ids:
        return {}
    pairs = await db.execute(
        select(
            ConnectionSplitMember.connection_account_id,
            ConnectionSplitMember.account_id,
            ConnectionSplitMember.kind,
        )
        .where(ConnectionSplitMember.connection_account_id.in_(row_ids))
        .order_by(ConnectionSplitMember.account_id)
    )
    return _members_by_row(pairs.tuples())


async def _connections_out(db: AsyncSession, connections: list[Connection]) -> list[ConnectionOut]:
    ids = [connection.id for connection in connections]
    rows: dict[int, list[ConnectionAccount]] = defaultdict(list)
    if ids:
        for row in (
            await db.execute(
                select(ConnectionAccount)
                .where(ConnectionAccount.connection_id.in_(ids))
                .order_by(ConnectionAccount.id)
                .execution_options(populate_existing=True)
            )
        ).scalars():
            rows[row.connection_id].append(row)
    members = await _members(db, [row.id for group in rows.values() for row in group])
    return [
        ConnectionOut(
            id=connection.id,
            provider=connection.provider,
            environment=connection.environment,
            institution_name=connection.institution_name,
            person_id=connection.person_id,
            status=connection.status,
            status_detail=connection.status_detail,
            consent_expires_at=connection.consent_expires_at,
            last_synced_at=connection.last_synced_at,
            created_at=connection.created_at,
            accounts=[_account_out(row, members.get(row.id, [])) for row in rows[connection.id]],
        )
        for connection in connections
    ]


async def connection_out(db: AsyncSession, connection_id: int) -> ConnectionOut:
    """One login as the overview lists it, read afresh: a sync's rollback expires every object
    in the session, so nothing held from before it is trusted."""
    connection = await db.get(Connection, connection_id, populate_existing=True)
    assert connection is not None
    return (await _connections_out(db, [connection]))[0]


async def account_out(db: AsyncSession, row_id: int) -> ConnectionAccountOut:
    """One external account as the overview lists it, read afresh."""
    row = await db.get(ConnectionAccount, row_id, populate_existing=True)
    assert row is not None
    return _account_out(row, (await _members(db, [row.id])).get(row.id, []))


async def listed_connections(
    db: AsyncSession, *, provider: str | None = None
) -> list[ConnectionOut]:
    """Every login that is not removed, oldest first (optionally of one provider)."""
    query = select(Connection).where(Connection.status != "removed").order_by(Connection.id)
    if provider is not None:
        query = query.where(Connection.provider == provider)
    connections = list(
        (await db.execute(query.execution_options(populate_existing=True))).scalars()
    )
    return await _connections_out(db, connections)


def _login_is_read():
    # store.py's test, repeated: what the overview calls synced is what the proposal reads.
    return (Connection.status != "removed") & or_(
        Connection.provider != "plaid", Connection.environment == settings.resolved_plaid_env
    )


async def _coverage(db: AsyncSession) -> tuple[list[CoverageRowOut], CoverageCountsOut]:
    accounts = list(
        (await db.execute(select(Account).order_by(Account.sort_order, Account.id))).scalars()
    )
    parents = derived_parent_ids(accounts)
    direct: dict[int, list[str]] = defaultdict(list)
    for account_id, institution in await db.execute(
        select(ConnectionAccount.account_id, Connection.institution_name)
        .join(Connection, Connection.id == ConnectionAccount.connection_id)
        .where(
            _login_is_read(),
            ConnectionAccount.mapping_mode == "direct",
            ConnectionAccount.account_id.is_not(None),
        )
        .order_by(Connection.id, ConnectionAccount.id)
    ):
        if institution not in direct[account_id]:
            direct[account_id].append(institution)
    split: dict[int, str] = {}
    for account_id, institution in await db.execute(
        select(ConnectionSplitMember.account_id, Connection.institution_name)
        .join(
            ConnectionAccount, ConnectionAccount.id == ConnectionSplitMember.connection_account_id
        )
        .join(Connection, Connection.id == ConnectionAccount.connection_id)
        .where(_login_is_read(), ConnectionAccount.mapping_mode == "split")
        .order_by(ConnectionAccount.id)
    ):
        split.setdefault(account_id, institution)
    rules = {rule.account_id: rule for rule in (await db.execute(select(AccountRule))).scalars()}

    rows: list[CoverageRowOut] = []
    counts = dict.fromkeys(("synced", "estimated", "rule", "manual"), 0)
    for account in accounts:
        if not account.is_active:
            continue
        if account.id in parents:
            rows.append(
                CoverageRowOut(
                    account_id=account.id, mechanism="derived", detail=DERIVED, rule=None
                )
            )
            continue
        rule = rules.get(account.id)
        if account.id in direct:
            row = CoverageRowOut(
                account_id=account.id,
                mechanism="synced",
                detail=", ".join(direct[account.id]),
                rule=None,
            )
        elif account.id in split:
            row = CoverageRowOut(
                account_id=account.id, mechanism="estimated", detail=split[account.id], rule=None
            )
        elif rule is not None:
            row = CoverageRowOut(
                account_id=account.id,
                mechanism="rule",
                detail=rule_label(RuleFact(rule.account_id, rule.kind, rule.amount)),
                rule=RuleOut(kind=rule.kind, amount=rule.amount),
            )
        else:
            row = CoverageRowOut(
                account_id=account.id, mechanism="manual", detail=MANUAL, rule=None
            )
        rows.append(row)
        counts[row.mechanism] += 1
    return rows, CoverageCountsOut(accounts=sum(counts.values()), **counts)


def _run(raw: object) -> SyncRunOut | None:
    """A stored run record, or None when its shape is not one: the trail is an operational
    nicety, and a malformed entry is dropped rather than failing the card (runs.py's posture)."""
    try:
        return SyncRunOut.model_validate(raw)
    except ValidationError:
        return None


async def load_overview(db: AsyncSession, *, now: datetime | None = None) -> ConnectionsOverviewOut:
    """`now` is the instant the attention list is judged at (a stale read, a consent about to
    end); the caller's clock in tests, this moment otherwise."""
    await prune_dangling(db)
    await db.commit()
    coverage, counts = await _coverage(db)
    runs = [run for run in map(_run, await read_runs(db)) if run is not None]
    return ConnectionsOverviewOut(
        providers=ProvidersOut(
            plaid=PlaidProviderOut(
                configured=settings.plaid_configured,
                environment=settings.resolved_plaid_env,
                items_used=await plaid_items_used(db),
                items_limit=PLAID_ITEM_LIMIT,
                missing=settings.plaid_missing,
            ),
            snaptrade=SnaptradeProviderOut(
                configured=settings.snaptrade_configured, missing=settings.snaptrade_missing
            ),
        ),
        auto_record=await read_auto_record(db),
        auto_record_spending=await read_auto_record_spending(db),
        connections=await listed_connections(db),
        coverage=coverage,
        counts=counts,
        last_run=_run(await read_last_run(db)),
        runs=runs,
        next_run_at=get_connections_next_run_time(),
        scheduler_running=is_scheduler_running(),
        attention=await attention_sentences(db, now=now or datetime.now(UTC)),
    )
