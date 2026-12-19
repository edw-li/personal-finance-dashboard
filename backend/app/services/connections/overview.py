"""The Connections page's one read (2026-12-17 account connections spec §10.1, §11).

What the page needs to say where everything stands: which providers this server has keys for
(and which variables are missing), how many lifetime Plaid logins are spent, the logins with
their accounts and what each fills, how every active dashboard account updates (`coverage`,
which answers "is everything covered"), the runs, when the next read is, and what needs the
reader (`attention`, attention.py's list).

`coverage` describes the arrangement, not one month's figures (that is the month proposal's
job, §8): an account is `synced` when an external account on a login that is read fills it
directly, by a split by ESPP shares (§8.5) or by a split by a holding (§8.6) (a reading
divided, not an estimate), `estimated`
when it is a member of a contribution split, `rule` when it follows a rule, `derived` when the
server sums it from its components, and `manual` otherwise. "A login that is read" is the
proposal's own test (store.py): not removed, and for Plaid only this server's environment,
since a sandbox login's figures never reach real books (§3.7).

Each brokerage account also carries `shares`: what a split by ESPP shares makes of it as it
was last read (share_counts.py), for the dialog that sets one up; and what the Portfolio column
needs (2026-12-18 portfolio positions spec §7.5): whether it can keep Portfolio accounts up to
date, how many holdings its newest reading lists, and its link.

prune_dangling runs first and is committed, so no reference to a deleted account is shown.
"""

from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime

from pydantic import ValidationError
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import (
    INVERTED_KINDS,
    Account,
    AccountRule,
    BalanceReading,
    Connection,
    ConnectionAccount,
    ConnectionSplitMember,
    PortfolioLink,
    PortfolioLinkPosition,
)
from app.schemas.connections import (
    AccountMappingOut,
    ConnectionAccountOut,
    ConnectionOut,
    ConnectionsOverviewOut,
    CoverageCountsOut,
    CoverageRowOut,
    PlaidProviderOut,
    PortfolioLinkOut,
    ProvidersOut,
    RuleOut,
    SharesPreviewOut,
    SnaptradeProviderOut,
    SplitMemberOut,
    SyncRunOut,
)
from app.services.connections.attention import attention_sentences
from app.services.connections.books import prune_dangling
from app.services.connections.holding import (
    BY_CONTRIBUTION,
    BY_HOLDING,
    holdings_from_json,
    split_type,
)
from app.services.connections.holding_preview import plain, price_text
from app.services.connections.keys import PLAID_ITEM_LIMIT
from app.services.connections.mapping import COUNTS_SHARES
from app.services.connections.proposal import RuleFact, derived_parent_ids, rule_label
from app.services.connections.runs import (
    read_auto_record,
    read_auto_record_spending,
    read_last_run,
    read_runs,
)
from app.services.connections.share_counts import ShareCount, newest_share_counts
from app.services.employer_ticker import read_employer_ticker
from app.services.scheduler import get_connections_next_run_time, is_scheduler_running

DERIVED = "Sum of its components"
MANUAL = "Typed each month"
BY_SHARES = "{institution}, split by ESPP shares"
BY_SYMBOL = "{institution}, split by {symbol}"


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


def _shares_out(row: ConnectionAccount, count: ShareCount | None) -> SharesPreviewOut | None:
    if count is None:
        return None
    sign = -1 if row.invert_sign else 1
    return SharesPreviewOut(
        symbol=count.symbol,
        read_on=count.read_on,
        units=plain(count.units),
        price=None if count.price is None else price_text(count.price),
        lot_units=plain(count.lot_units),
        espp_units=plain(count.division.counted),
        espp_value=sign * count.division.espp,
        rest_value=sign * count.division.rest,
        short=count.division.short,
    )


@dataclass(frozen=True)
class PortfolioFacts:
    """What the Portfolio column says of one external account (positions spec §7.5)."""

    eligible: bool = False
    holdings: int | None = None
    link: PortfolioLinkOut | None = None


async def portfolio_facts(
    db: AsyncSession, rows: list[tuple[ConnectionAccount, str]]
) -> dict[int, PortfolioFacts]:
    """For each (external account, its login's provider): a SnapTrade account that is not a
    card or loan kind can keep Portfolio accounts up to date; its newest reading's holdings
    are counted with cash positions left out (None when that reading has none); its link is
    summed up from what it remembers of each holding."""
    eligible = [
        row.id
        for row, provider in rows
        if provider == COUNTS_SHARES and row.kind not in INVERTED_KINDS
    ]
    if not eligible:
        return {}
    held: dict[int, int | None] = {}
    newest = await db.execute(
        select(BalanceReading.connection_account_id, BalanceReading.holdings)
        .where(BalanceReading.connection_account_id.in_(eligible))
        .distinct(BalanceReading.connection_account_id)
        .order_by(BalanceReading.connection_account_id, BalanceReading.reading_date.desc())
    )
    for row_id, stored in newest:
        holdings = holdings_from_json(stored)
        held[row_id] = (
            None if holdings is None else sum(1 for item in holdings if not item.cash_equivalent)
        )
    links = {
        link.connection_account_id: link
        for link in (
            await db.execute(
                select(PortfolioLink)
                .where(PortfolioLink.connection_account_id.in_(eligible))
                .execution_options(populate_existing=True)
            )
        ).scalars()
    }
    positions: dict[int, list[PortfolioLinkPosition]] = defaultdict(list)
    if links:
        for position in (
            await db.execute(
                select(PortfolioLinkPosition).where(
                    PortfolioLinkPosition.link_id.in_([link.id for link in links.values()])
                )
            )
        ).scalars():
            positions[position.link_id].append(position)
    facts: dict[int, PortfolioFacts] = {}
    for row_id in eligible:
        link = links.get(row_id)
        out = None
        if link is not None:
            shown = [p for p in positions[link.id] if not p.left_off]
            out = PortfolioLinkOut(
                account=link.account,
                rest_account=link.rest_account,
                award_cost=link.award_cost,
                status=link.status,
                paused_reason=link.paused_reason,
                problem=link.problem,
                positions=len(shown),
                stand_ins=sorted(
                    {p.shown_as for p in shown if p.shown_as is not None and p.shown_as != p.symbol}
                ),
                needs_choice=sum(1 for p in shown if p.needs_choice),
                applied_at=link.applied_at,
            )
        facts[row_id] = PortfolioFacts(eligible=True, holdings=held.get(row_id), link=out)
    return facts


def _account_out(
    row: ConnectionAccount,
    members: list[SplitMemberOut],
    count: ShareCount | None = None,
    facts: PortfolioFacts | None = None,
) -> ConnectionAccountOut:
    facts = facts or PortfolioFacts()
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
            holding_symbol=row.holding_symbol if row.mapping_mode == "split" else None,
            holding_less_loan=row.mapping_mode == "split" and row.holding_less_loan,
        ),
        shares=_shares_out(row, count),
        portfolio_eligible=facts.eligible,
        portfolio_holdings=facts.holdings,
        portfolio=facts.link,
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
    # Only a brokerage login's readings carry a share count (sync.py asks no one else).
    counting = [
        row.id
        for connection in connections
        if connection.provider == COUNTS_SHARES
        for row in rows[connection.id]
    ]
    counts = await newest_share_counts(db, counting, await read_employer_ticker(db))
    facts = await portfolio_facts(
        db,
        [(row, connection.provider) for connection in connections for row in rows[connection.id]],
    )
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
            accounts=[
                _account_out(row, members.get(row.id, []), counts.get(row.id), facts.get(row.id))
                for row in rows[connection.id]
            ],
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
    connection = await db.get(Connection, row.connection_id)
    counts = {}
    facts: dict[int, PortfolioFacts] = {}
    if connection is not None and connection.provider == COUNTS_SHARES:
        counts = await newest_share_counts(db, [row.id], await read_employer_ticker(db))
        facts = await portfolio_facts(db, [(row, connection.provider)])
    return _account_out(
        row,
        (await _members(db, [row.id])).get(row.id, []),
        counts.get(row.id),
        facts.get(row.id),
    )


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
    shared: dict[int, str] = {}
    members = (
        await db.execute(
            select(
                ConnectionAccount.id,
                ConnectionSplitMember.account_id,
                ConnectionSplitMember.kind,
                Connection.institution_name,
                ConnectionAccount.holding_symbol,
            )
            .join(
                ConnectionAccount,
                ConnectionAccount.id == ConnectionSplitMember.connection_account_id,
            )
            .join(Connection, Connection.id == ConnectionAccount.connection_id)
            .where(_login_is_read(), ConnectionAccount.mapping_mode == "split")
            .order_by(ConnectionAccount.id)
        )
    ).all()
    kinds: dict[int, list[str]] = defaultdict(list)
    for row_id, _, kind, _, _ in members:
        kinds[row_id].append(kind)
    for row_id, account_id, _, institution, symbol in members:
        # A split by shares or by a holding is a reading divided (§8.5, §8.6), not an estimate.
        kind = split_type(kinds[row_id], symbol)
        if kind == BY_CONTRIBUTION:
            split.setdefault(account_id, institution)
        elif kind == BY_HOLDING:
            shared.setdefault(account_id, BY_SYMBOL.format(institution=institution, symbol=symbol))
        else:
            shared.setdefault(account_id, BY_SHARES.format(institution=institution))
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
        elif account.id in shared:
            row = CoverageRowOut(
                account_id=account.id,
                mechanism="synced",
                detail=shared[account.id],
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
        employer_ticker=await read_employer_ticker(db),
    )
