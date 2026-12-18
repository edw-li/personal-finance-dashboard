"""The database side of the month proposal (2026-12-17 account connections spec §8, §10.4).

proposal.py decides; this module gathers what it decides from: the accounts in roster order,
the month's and last month's snapshots, the feeds (external accounts mapped `direct` or
`split` on logins that are not removed, Plaid ones only of the server's resolved environment)
each with the reading select_reading picks for the month, the rules, and the paycheck profiles
and 402(g) caps the split's contributions are priced from. The recorder and the month route
both read it, so what the job writes and what the wizard offers cannot differ.

For a split by ESPP shares (§8.5) it also gathers what that divides by: the reading's count of
the employer's stock, used only when it is a count of the ticker set NOW (a reading from before
the ticker was changed counted another stock), and the reader's unsold purchase lots as of the
reading's day. For a split by a holding (§8.6) it gathers what each reading of the account held
and its cash, for those accounts only.

A reference to an account that no longer exists is absent here (spec §4.7): prune_dangling
clears such references at the start of every sync, and until then nothing is proposed for or
from them. Read-only: nothing here writes or commits.
"""

from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import date
from decimal import Decimal
from functools import partial

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.limit_keys import LIMIT_401K_ELECTIVE
from app.models import (
    Account,
    AccountBalance,
    AccountRule,
    BalanceReading,
    Connection,
    ConnectionAccount,
    ConnectionSplitMember,
    ContributionLimit,
    EsppLot,
    NetWorthSnapshot,
    PaycheckProfile,
    SyncMonth,
)
from app.services import clock
from app.services.connections.contributions import CONTRIBUTION_KINDS, contributions_between
from app.services.connections.holding import (
    BY_HOLDING,
    BY_SHARES,
    holdings_from_json,
    split_type,
)
from app.services.connections.proposal import (
    AccountFact,
    Feed,
    ProposalRow,
    Reading,
    RuleFact,
    build_proposal,
    holding_divides,
    select_reading,
    summarize,
    window_end,
)
from app.services.connections.shares import Lot, unsold_units
from app.services.employer_ticker import read_employer_ticker
from app.services.money import require_first_of_month
from app.services.month_review import month_shift

FED_MODES = ("direct", "split")
NO_CONTRIBUTIONS = {kind: Decimal("0.00") for kind in CONTRIBUTION_KINDS}


@dataclass(frozen=True)
class MonthProposal:
    month: date
    rows: list[ProposalRow]
    stored: dict[int, Decimal] | None  # the month's stored balances; None = no snapshot
    prior: dict[int, Decimal] | None  # last month's; None = no snapshot
    # False when nothing is linked (no login that is not removed has a mapped account) and no
    # rule exists: the wizard then shows nothing new and the recorder has nothing to do.
    active: bool
    recorded: SyncMonth | None  # the job's marker for the month, when it recorded it
    summary: dict[str, int]


def _of_this_environment():
    """Logins whose figures may reach these books at all: every SnapTrade login, and for Plaid
    only the server's environment (a sandbox login's figures must never reach real books,
    spec §3.7)."""
    return or_(
        Connection.provider != "plaid", Connection.environment == settings.resolved_plaid_env
    )


def _login_is_read():
    """Logins whose feeds count: not removed, and of this environment."""
    return (Connection.status != "removed") & _of_this_environment()


async def _snapshot(db: AsyncSession, month: date) -> tuple[NetWorthSnapshot | None, dict | None]:
    row = (
        await db.execute(select(NetWorthSnapshot).where(NetWorthSnapshot.month == month))
    ).scalar_one_or_none()
    if row is None:
        return None, None
    balances = await db.execute(
        select(AccountBalance.account_id, AccountBalance.balance).where(
            AccountBalance.snapshot_id == row.id
        )
    )
    return row, dict(balances.tuples().all())


async def espp_lots(db: AsyncSession) -> list[Lot]:
    """Every purchase lot, as far as counting its shares goes (shares.unsold_units)."""
    rows = await db.execute(select(EsppLot.purchase_date, EsppLot.sold_date, EsppLot.shares))
    return [Lot(bought, sold, shares) for bought, sold, shares in rows.tuples()]


def counted_reading(
    day: date,
    balance: Decimal,
    currency: str | None,
    symbol: str | None,
    units: Decimal | None,
    price: Decimal | None,
    ticker: str | None,
) -> Reading:
    """A stored reading as the proposal takes it: its share count kept only when it is a count
    of `ticker`, the employer's stock as set now."""
    if ticker is None or symbol != ticker:
        units = price = None
    return Reading(day, balance, currency, units, price)


async def _feeds(db: AsyncSession, month: date, existing: set[int]) -> list[Feed]:
    fed = (
        await db.execute(
            select(ConnectionAccount, Connection.institution_name, Connection.person_id)
            .join(Connection, Connection.id == ConnectionAccount.connection_id)
            .where(_login_is_read(), ConnectionAccount.mapping_mode.in_(FED_MODES))
            .order_by(ConnectionAccount.id)
        )
    ).all()
    if not fed:
        return []
    ids = [row.id for row, _, _ in fed]
    members: dict[int, list[tuple[int, str]]] = {}
    for parent, account_id, kind in (
        await db.execute(
            select(
                ConnectionSplitMember.connection_account_id,
                ConnectionSplitMember.account_id,
                ConnectionSplitMember.kind,
            )
            .where(ConnectionSplitMember.connection_account_id.in_(ids))
            .order_by(ConnectionSplitMember.account_id)
        )
    ).tuples():
        if account_id in existing:
            members.setdefault(parent, []).append((account_id, kind))
    # Which splits divide their reading, by the kinds stored (whichever of the accounts still
    # exist) and the symbol stored: half a split is still one that was meant as such, and the
    # proposal says it cannot be made.
    kind_of = {
        row.id: split_type((kind for _, kind in members.get(row.id, ())), row.holding_symbol)
        for row, _, _ in fed
        if row.mapping_mode == "split"
    }
    by_shares = {row_id for row_id, kind in kind_of.items() if kind == BY_SHARES}
    by_holding = {row_id for row_id, kind in kind_of.items() if kind == BY_HOLDING}

    ticker = await read_employer_ticker(db)
    readings: dict[int, list[Reading]] = {}
    for owner, day, balance, currency, symbol, units, price in (
        await db.execute(
            select(
                BalanceReading.connection_account_id,
                BalanceReading.reading_date,
                BalanceReading.balance,
                BalanceReading.currency,
                BalanceReading.stock_symbol,
                BalanceReading.stock_units,
                BalanceReading.stock_price,
            ).where(
                BalanceReading.connection_account_id.in_(ids),
                BalanceReading.reading_date.between(month, window_end(month)),
            )
        )
    ).tuples():
        readings.setdefault(owner, []).append(
            counted_reading(day, balance, currency, symbol, units, price, ticker)
        )
    if by_holding:
        await _with_holdings(db, readings, by_holding, month)
    lots = await espp_lots(db) if by_shares else []

    feeds = []
    for row, institution, person_id in fed:
        if row.mapping_mode == "direct" and row.account_id not in existing:
            continue
        if row.mapping_mode == "split" and not members.get(row.id):
            continue
        holding = row.id in by_holding
        chosen = select_reading(
            readings.get(row.id, ()),
            month,
            counted=row.id in by_shares or holding,
            divides=partial(
                holding_divides, symbol=row.holding_symbol, less_loan=row.holding_less_loan
            )
            if holding
            else None,
        )
        feeds.append(
            Feed(
                connection_account_id=row.id,
                institution_name=institution,
                person_id=person_id,
                mode=row.mapping_mode,
                account_id=row.account_id if row.mapping_mode == "direct" else None,
                invert_sign=row.invert_sign,
                reading=chosen,
                members=tuple(members.get(row.id, ())),
                lot_units=unsold_units(lots, chosen.reading_date)
                if row.id in by_shares and chosen is not None
                else None,
                holding_symbol=row.holding_symbol if holding else None,
                holding_less_loan=row.holding_less_loan if holding else False,
            )
        )
    return feeds


async def _with_holdings(
    db: AsyncSession, readings: dict[int, list[Reading]], row_ids: set[int], month: date
) -> None:
    """Add what each account held and its cash to its readings in `month`'s window, for the
    accounts split by a holding only: the holdings are a list per reading, and no other
    account needs them."""
    held = {
        (owner, day): (holdings_from_json(stored), cash)
        for owner, day, stored, cash in (
            await db.execute(
                select(
                    BalanceReading.connection_account_id,
                    BalanceReading.reading_date,
                    BalanceReading.holdings,
                    BalanceReading.cash,
                ).where(
                    BalanceReading.connection_account_id.in_(row_ids),
                    BalanceReading.reading_date.between(month, window_end(month)),
                )
            )
        ).tuples()
    }
    for owner in row_ids:
        readings[owner] = [
            replace(reading, holdings=found[0], cash=found[1])
            if (found := held.get((owner, reading.reading_date))) is not None
            else reading
            for reading in readings.get(owner, ())
        ]


async def _contributions(db: AsyncSession):
    """The callback build_proposal prices a split's new money with (§8.4): one person's
    profiles, and the year's 402(g) cap when one is on file. No person, or a person with no
    profile, puts in nothing."""
    profiles: dict[int, list[PaycheckProfile]] = {}
    for profile in (
        await db.execute(select(PaycheckProfile).order_by(PaycheckProfile.effective_date))
    ).scalars():
        profiles.setdefault(profile.person_id, []).append(profile)
    limits = dict(
        (
            await db.execute(
                select(ContributionLimit.year, ContributionLimit.value).where(
                    ContributionLimit.key == LIMIT_401K_ELECTIVE
                )
            )
        )
        .tuples()
        .all()
    )

    def priced(person_id: int | None, start: date, end: date) -> Mapping[str, Decimal]:
        own = profiles.get(person_id) if person_id is not None else None
        if not own:
            return NO_CONTRIBUTIONS
        return contributions_between(own, start, end, elective_limit=limits.get)

    return priced


async def load_month_proposal(db: AsyncSession, month: date) -> MonthProposal:
    """What each account's balance on `month`'s 1st would be, and where from (§8)."""
    require_first_of_month(month)
    accounts = list(
        (await db.execute(select(Account).order_by(Account.sort_order, Account.id))).scalars()
    )
    existing = {account.id for account in accounts}
    _, stored = await _snapshot(db, month)
    last, prior = await _snapshot(db, month_shift(month, -1))
    rules = [
        RuleFact(rule.account_id, rule.kind, rule.amount)
        for rule in (await db.execute(select(AccountRule))).scalars()
        if rule.account_id in existing
    ]
    feeds = await _feeds(db, month, existing)
    rows = build_proposal(
        month=month,
        accounts=[
            AccountFact(
                id=account.id,
                name=account.name,
                is_active=account.is_active,
                is_component=account.is_component,
                parent_account_id=account.parent_account_id,
                person_id=account.person_id,
            )
            for account in accounts
        ],
        prior=prior,
        prior_as_of=None if last is None else last.recorded_on,
        feeds=feeds,
        rules=rules,
        contributions=await _contributions(db),
        # A reading can still arrive only from the 1st to the 10th of the month it is for.
        awaiting=month <= clock.product_today() <= window_end(month),
    )
    return MonthProposal(
        month=month,
        rows=rows,
        stored=stored,
        prior=prior,
        # Linked = a feed or a rule that names an account that exists (spec §4.7).
        active=bool(feeds or rules),
        recorded=await db.get(SyncMonth, month),
        summary=summarize(rows, stored),
    )
