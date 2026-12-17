"""Data health (2026-09-03 data-lifecycle spec §11): one cheap query per check, each
answering a HealthCheckOut with its severity and, when there is something to do, a fix —
a link into the app or an action the Data-health card runs (`delete_spending_month` per
month in `months`, `snapshot_now`). The instant `now` is injected so the AGE rules are
clock-testable; the calendar-day rules stand on the product day of the month status that
`load_coverage` computes (services/month_status.py, 2026-09-23 spec §T5).
Thresholds are twins of src/utils/staleness.ts; test_health_checks pins them."""

import asyncio
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    AccountBalance,
    AppSetting,
    Connection,
    ConnectionAccount,
    LatestPrice,
    MonthlySpending,
    Security,
)
from app.schemas.lifecycle import HealthCheckOut, HealthFixOut
from app.schemas.system import BackupStatusOut
from app.services.clock import PRODUCT_TIMEZONE
from app.services.connections.runs import read_last_run
from app.services.coverage import Coverage, load_coverage
from app.services.month_review import day_label, month_shift
from app.services.month_status import MonthStatus, overdue_through
from app.services.snapshot import SNAPSHOT_NAME_RE, snapshot_stamp, snapshots_dir

STALE_QUOTE_DAYS = 4  # staleness.ts STALE_AFTER_DAYS
BACKUP_WARN_HOURS = 48  # staleness.ts BACKUP_STALE_HOURS
BACKUP_ERROR_DAYS = 7  # staleness.ts BACKUP_OVERDUE_DAYS
SNAPSHOT_WARN_HOURS = 36
COVERAGE_WINDOW_MONTHS = 12
BACKUP_STATUS_KEY = "backup_status"  # app/api/system.py's key, read here without the router
# Account connections (2026-12-17 account connections spec §13.1): the job reads daily, so three
# days without a read is two missed runs and a third under way; consent is said two weeks out.
CONNECTION_STALE_HOURS = 72
CONSENT_WARN_DAYS = 14


def _ok(check_id: str, title: str) -> HealthCheckOut:
    return HealthCheckOut(id=check_id, severity="ok", title=title, detail="")


def _label(month: date) -> str:
    return f"{month:%b %Y}"


def _months_back(month: date, n: int) -> date:
    index = month.year * 12 + (month.month - 1) - n
    return date(index // 12, index % 12 + 1, 1)


def _month_gap(
    check_id: str, title: str, months: list[date], step: str, verb: str
) -> HealthCheckOut:
    """A warn-level "these months are not on file" card with a link into the wizard's
    step for the FIRST of them. Shared by every gap rule so one sentence shape, one
    severity and one link format cover them all."""
    if not months:
        return _ok(check_id, title)
    first = months[0]
    return HealthCheckOut(
        id=check_id,
        severity="warn",
        title=title,
        detail=f"{', '.join(_label(m) for m in months)}: {verb}.",
        count=len(months),
        months=months,
        fix=HealthFixOut(
            kind="link",
            to=f"/update?month={first.isoformat()}&step={step}",
            label=f"Enter {_label(first)} {step}",
        ),
    )


def check_zero_filled_spending(coverage: Coverage) -> HealthCheckOut:
    """Months saved with rows that are ALL $0.00 — the audit's phantom month, in its two
    shapes, both from `coverage` so this card, the footer and the ribbon can never disagree.

    `coverage.empty` (2026-09-04 honest-numbers spec §3) is a month with no take-home
    either: nothing about it is real, so it is an ERROR. `coverage.zero_with_net_pay`
    (2026-09-09 audit item 1) is the wizard's own phantom — the old save shipped all
    nineteen seeded "0.00" boxes behind a single take-home figure — but a deliberately
    confirmed $0 month with pay has the very same shape, so it can only be a WARN and its
    sentence has to leave that reading open.

    Both offer the same repair, and it removes the zero spending rows only: the take-home is
    the one figure the user really typed, and a month left with it reads honestly as
    "take-home entered, spending missing" on the very next card.
    """
    months = sorted({*coverage.empty, *coverage.zero_with_net_pay})
    if not months:
        return _ok("zero_filled_spending", "Spending months carry real amounts")
    plural = "s" if len(months) > 1 else ""
    sentences = []
    if coverage.empty:
        sentences.append(
            f"{', '.join(_label(m) for m in coverage.empty)}: every category is $0.00 and no "
            "take-home was entered — an empty month that reads as spending nothing."
        )
    if coverage.zero_with_net_pay:
        sentences.append(
            "All-zero spending beside a take-home figure for "
            f"{', '.join(_label(m) for m in coverage.zero_with_net_pay)} — delete the zero "
            "rows unless you recorded a genuine $0 month."
        )
    return HealthCheckOut(
        id="zero_filled_spending",
        # The louder of the two shapes wins when a book carries both.
        severity="error" if coverage.empty else "warn",
        title=f"Zero-filled spending month{plural}",
        detail=" ".join(sentences),
        count=len(months),
        months=months,
        fix=HealthFixOut(
            kind="action", action="delete_spending_month", label="Delete the zero-filled rows"
        ),
    )


def check_spending_gap(coverage: Coverage) -> HealthCheckOut:
    """Months inside coverage's window with no spending rows and no take-home.

    The window runs from the first snapshot's month through the newest month whose flows are
    OVERDUE (2026-09-23 spec §K3) — past the last snapshot when the balances are behind too — so
    the sentence claims only what holds for every month in it: ended, overdue, nothing entered
    (never "balances cover this month", which a month without its 1st balances would contradict).
    Distinct from `balances_without_spending`, which reads the trailing twelve ended months and
    needs a snapshot in the month itself.
    """
    return _month_gap(
        "spending_gap",
        "Spending months never entered",
        coverage.missing,
        "spending",
        "ended and overdue, with no spending or take-home ever entered",
    )


def check_net_pay_without_spending(coverage: Coverage) -> HealthCheckOut:
    """Take-home saved alone. The month is ENTERED, and its living spend is 0 — so
    without this card it would read as the most frugal month on record (spec §6)."""
    return _month_gap(
        "net_pay_without_spending",
        "Take-home entered, spending missing",
        coverage.net_pay_without_spending,
        "spending",
        "take-home was entered but no spending row exists",
    )


async def check_coverage_gaps(
    db: AsyncSession, *, status: MonthStatus
) -> tuple[HealthCheckOut, HealthCheckOut]:
    """Balances without spending, and the inverse, over the last twelve ENDED months — each half
    only once the part it misses is overdue (2026-09-23 spec §T5). An ended month's spending and
    take-home are due once it is over and overdue from the next month's reminder date + 15 days
    (default: the 16th), so until then the just-ended month is a to-do on Needs attention, not a
    gap here. Its BALANCES were due on its own 1st and are overdue by its last day at the latest
    (month_status.balances_overdue_from), so the inverse half keeps every ended month.

    `status` is load_coverage's month status: one product day and one reminder day with the
    rule /coverage answers. The window is a CALENDAR question, so it stands on that product day,
    never on the UTC instant the age checks use — or the last evening of a month would close
    that month's window early in Pacific eyes (audit item 31)."""
    current = status.current_month
    floor = _months_back(current, COVERAGE_WINDOW_MONTHS)
    flows_through = overdue_through(status.today, status.reminder_day)

    def in_window(month: date) -> bool:
        return floor <= month < current

    # The snapshot months the status already holds (review minor 9); the spending query stays —
    # "no spending row" counts a month saved as all $0.00, which the status's months do not.
    balances = {state.month for state in status.snapshots if in_window(state.month)}
    spending = {
        m
        for m in (await db.execute(select(MonthlySpending.month).distinct())).scalars()
        if in_window(m)
    }
    without_spending = sorted(month for month in balances - spending if month <= flows_through)
    without_balances = sorted(spending - balances)

    return (
        _month_gap(
            "balances_without_spending",
            "Balances entered, spending missing",
            without_spending,
            "spending",
            "balances were saved but no spending row exists",
        ),
        _month_gap(
            "spending_without_balances",
            "Spending entered, balances missing",
            without_balances,
            "balances",
            "spending was saved but no balances snapshot exists",
        ),
    )


async def check_stale_quotes(db: AsyncSession, *, now: datetime) -> HealthCheckOut:
    # DATES, not instants: staleness.ts truncates quoted_at to its bar DAY and compares it
    # against today's UTC midnight, so an instant cutoff would have this card and the
    # holdings table disagree about the same row for a day (a Friday bar reading stale here
    # on Monday evening). `quoted_at < midnight(today - 4d)` is exactly the twin's
    # `today - bar_date > 4 days`, because date(q) < D iff q < midnight(D).
    cutoff = datetime.combine(now.date() - timedelta(days=STALE_QUOTE_DAYS), time.min, tzinfo=UTC)
    tickers = list(
        (
            await db.execute(
                select(Security.ticker)
                .join(LatestPrice, LatestPrice.security_id == Security.id)
                .where(
                    Security.is_active.is_(True),
                    Security.is_manual_priced.is_(False),
                    LatestPrice.quoted_at < cutoff,
                )
                .order_by(Security.ticker)
            )
        ).scalars()
    )
    if not tickers:
        return _ok("stale_quotes", "Quotes are fresh")
    return HealthCheckOut(
        id="stale_quotes",
        severity="warn",
        title="Stale quotes",
        detail=(
            f"{len(tickers)} active holding(s) quoted more than {STALE_QUOTE_DAYS} days ago: "
            f"{', '.join(tickers)}."
        ),
        count=len(tickers),
        fix=HealthFixOut(kind="link", to="/portfolio", label="Open Portfolio"),
    )


async def check_identical_snapshot(db: AsyncSession, *, status: MonthStatus) -> HealthCheckOut:
    """The latest two FINAL snapshots carry exactly the same balances (2026-09-23 spec §T5).
    An early snapshot — next month's balances typed before its 1st, usually by copying this
    month's — is provisional until saved again on or after its date, so comparing it would
    flag the very copy the routine makes. The states are the month status's (snapshot_state's
    rule), so no second query decides what "final" means."""
    final = [state for state in status.snapshots if not state.provisional]
    if len(final) < 2:
        return _ok("identical_snapshot", "Latest balances differ from the month before")
    snapshots = [final[-1], final[-2]]
    rows = (
        await db.execute(
            select(
                AccountBalance.snapshot_id, AccountBalance.account_id, AccountBalance.balance
            ).where(AccountBalance.snapshot_id.in_([s.id for s in snapshots]))
        )
    ).all()
    latest = {(a, b) for s, a, b in rows if s == snapshots[0].id}
    previous = {(a, b) for s, a, b in rows if s == snapshots[1].id}
    if not latest or latest != previous:
        return _ok("identical_snapshot", "Latest balances differ from the month before")
    return HealthCheckOut(
        id="identical_snapshot",
        severity="info",
        title="Two identical months",
        detail=(
            f"{_label(snapshots[0].month)} carries exactly {_label(snapshots[1].month)}'s "
            "balances — a copied month, or a month nothing moved."
        ),
        count=1,
        months=[snapshots[0].month],
        fix=HealthFixOut(
            kind="link",
            to=f"/update?month={snapshots[0].month.isoformat()}",
            label=f"Review {_label(snapshots[0].month)}",
        ),
    )


def _joined(months: list[date]) -> str:
    """'Dec 2026' / 'Dec 2026 and Jan 2027' / 'Dec 2026, Jan 2027 and Feb 2027'."""
    labels = [_label(month) for month in months]
    return labels[0] if len(labels) == 1 else f"{', '.join(labels[:-1])} and {labels[-1]}"


def check_future_snapshot(status: MonthStatus) -> HealthCheckOut:
    """Balances filed more than a month ahead (2026-09-23 spec §T5, §0.4(b)). The current
    snapshot is the latest one up to NEXT month — the routine records next month's balances
    early, never further — so these are never used as your balances: not on the Overview, not
    by Projection, not by card utilization. Only an API client or a workbook import can store
    one, and no other surface would say where it went. The fix opens that month's Balances
    step: its saves stay shut that far ahead (§M3), but the part's actions keep "Delete Dec 1
    balances" (§M6) — the copy names that button, in the wizard's words."""
    bound = month_shift(status.current_month, 1)
    ahead = [state.month for state in status.snapshots if state.month > bound]
    if not ahead:
        return _ok("future_snapshot", "No balances filed ahead of their month")
    first = ahead[0]
    # The wizard's own name for each part: "Dec 1 balances" (", 2027" outside today's year) —
    # each month's delete named, one link (the first's).
    names = [f"{day_label(month, status.today)} balances" for month in ahead]
    deletes = [f"Delete {name}" for name in names]
    buttons = deletes[0] if len(deletes) == 1 else f"{', '.join(deletes[:-1])} and {deletes[-1]}"
    where = "that month's" if len(ahead) == 1 else "each month's"
    return HealthCheckOut(
        id="future_snapshot",
        severity="warn",
        title="Balances filed ahead of their month",
        detail=(
            f"Balances filed for {_joined(ahead)}, more than a month ahead — they are not used "
            f"as your current balances. Delete them on {where} Balances step — its actions (⋯), "
            f"then {buttons} — or file them under the right month."
        ),
        count=len(ahead),
        months=ahead,
        fix=HealthFixOut(
            kind="link",
            to=f"/update?month={first.isoformat()}&step=balances",
            label=f"Open {names[0]}",
        ),
    )


async def check_backup(db: AsyncSession, *, now: datetime, environment: str) -> HealthCheckOut:
    if environment != "prod":
        return HealthCheckOut(
            id="backup",
            severity="info",
            title="Backups are not configured here",
            detail="Nightly database dumps run on the production host only.",
        )
    fix = HealthFixOut(kind="link", to="/settings#backups", label="Open Backups")
    setting = await db.get(AppSetting, BACKUP_STATUS_KEY)
    marker: BackupStatusOut | None = None
    if setting is not None and isinstance(setting.value, dict):
        try:
            marker = BackupStatusOut.model_validate(setting.value)
        except ValueError:
            marker = None
    if marker is None:
        return HealthCheckOut(
            id="backup",
            severity="error",
            title="No backup recorded",
            detail="No nightly dump has ever been recorded on this server.",
            count=1,
            fix=fix,
        )
    age = now - marker.last_success_at
    if age > timedelta(days=BACKUP_ERROR_DAYS):
        return HealthCheckOut(
            id="backup",
            severity="error",
            title="Backup overdue",
            detail=f"The last successful dump was {age.days} days ago.",
            count=1,
            fix=fix,
        )
    if age > timedelta(hours=BACKUP_WARN_HOURS):
        return HealthCheckOut(
            id="backup",
            severity="warn",
            title="Backup stale",
            detail=(f"The last successful dump was {int(age.total_seconds() // 3600)} hours ago."),
            count=1,
            fix=fix,
        )
    if marker.verified is False:
        return HealthCheckOut(
            id="backup",
            severity="warn",
            title="Last backup not verified",
            detail=marker.verify_error or "The verify phase reported no reason.",
            count=1,
            fix=fix,
        )
    return _ok("backup", "Nightly backup is recent" + (" and verified" if marker.verified else ""))


def check_snapshot(*, now: datetime, snapshot_enabled: bool) -> HealthCheckOut:
    """Sync (filesystem) — run_checks wraps it in asyncio.to_thread."""
    if not snapshot_enabled:
        return _ok("snapshot", "Stored snapshots are disabled here")
    directory = snapshots_dir()
    names = (
        sorted(
            (p.name for p in directory.iterdir() if SNAPSHOT_NAME_RE.fullmatch(p.name)),
            reverse=True,
        )
        if directory.is_dir()
        else []
    )
    newest = snapshot_stamp(names[0]) if names else None
    fix = HealthFixOut(kind="action", action="snapshot_now", label="Snapshot now")
    if newest is None:
        return HealthCheckOut(
            id="snapshot",
            severity="warn",
            title="No stored snapshot yet",
            detail="The nightly snapshot has not written a file to the data volume.",
            count=1,
            fix=fix,
        )
    age = now - newest
    if age > timedelta(hours=SNAPSHOT_WARN_HOURS):
        return HealthCheckOut(
            id="snapshot",
            severity="warn",
            title="Stored snapshot is old",
            detail=(f"The newest stored snapshot is {int(age.total_seconds() // 3600)} hours old."),
            count=1,
            fix=fix,
        )
    return _ok("snapshot", "A stored snapshot is recent")


async def check_connections(db: AsyncSession, *, now: datetime) -> HealthCheckOut:
    """Linked logins that need the reader (spec §13.1): one that needs signing in again or could
    not be read, one whose consent ends within CONSENT_WARN_DAYS, and one whose newest
    successful read is older than CONNECTION_STALE_HOURS (counted from when it was linked if it
    was never read). One sentence per login, the most pressing first. A removed login never
    warns: it is kept only as the record of a spent Plaid slot.

    Two more that no login's own state shows: an external account that fills a dashboard
    account and that its (working) login has stopped listing, so the row has quietly gone back
    to being carried; and a newest read that did not finish, which leaves every login looking
    as it did the day before."""
    logins = list(
        (
            await db.execute(
                select(Connection).where(Connection.status != "removed").order_by(Connection.id)
            )
        ).scalars()
    )
    if not logins:
        return _ok("connections", "No linked logins")
    stale_before = now - timedelta(hours=CONNECTION_STALE_HOURS)
    zone = ZoneInfo(PRODUCT_TIMEZONE)
    sentences = []
    for login in logins:
        name = login.institution_name
        last = login.last_synced_at
        if login.status == "needs_reconnect":
            sentences.append(f"{name} needs you to sign in again")
        elif login.status == "error":
            sentences.append(f"{name} could not be read")
        elif (last or login.created_at) < stale_before:
            sentences.append(
                f"{name} was last read {int((now - last).total_seconds() // 86400)} days ago"
                if last is not None
                else f"{name} has not been read since it was linked"
            )
        elif login.consent_expires_at is not None and login.consent_expires_at <= now + timedelta(
            days=CONSENT_WARN_DAYS
        ):
            ends = login.consent_expires_at.astimezone(zone)
            sentences.append(
                f"{name}'s consent ends {ends:%b} {ends.day}; sign in again to renew it"
            )
    gone = await db.execute(
        select(Connection.institution_name, ConnectionAccount.name)
        .join(Connection, Connection.id == ConnectionAccount.connection_id)
        .where(
            Connection.status == "active",
            ConnectionAccount.is_gone.is_(True),
            ConnectionAccount.mapping_mode.in_(("direct", "split")),
        )
        .order_by(Connection.id, ConnectionAccount.id)
    )
    sentences += [
        f"{institution} no longer lists {name}, which fills a dashboard account"
        for institution, name in gone
    ]
    last_run = await read_last_run(db)
    if last_run is not None and last_run.get("error"):
        sentences.append("The last read did not finish")
    if not sentences:
        return _ok("connections", "Linked logins are reading")
    return HealthCheckOut(
        id="connections",
        severity="warn",
        title="Linked logins need attention",
        detail="; ".join(sentences) + ".",
        count=len(sentences),
        fix=HealthFixOut(
            kind="link",
            to="/settings?section=integrations#connections",
            label="Open Account connections",
        ),
    )


async def run_checks(
    db: AsyncSession, *, now: datetime, environment: str, snapshot_enabled: bool
) -> list[HealthCheckOut]:
    # ONE coverage read for every rule that shares its definition — and its month status, the
    # product day the calendar rules stand on (2026-09-23 spec §T5). `now` is UTC ON PURPOSE
    # (check_stale_quotes' note) and stays that way for the AGE comparisons.
    coverage = await load_coverage(db)
    without_spending, without_balances = await check_coverage_gaps(db, status=coverage.status)
    return [
        check_zero_filled_spending(coverage),
        check_spending_gap(coverage),
        check_net_pay_without_spending(coverage),
        without_spending,
        without_balances,
        # `sec199a_in_itemized` was here from 2026-09-09 to 2026-09-11. It named years whose
        # STORED itemized total still had the §199A line inside it, deducting those dollars
        # twice. The nine derived totals are computed now (taxes spec §1.3), so there is no
        # stored total left to go stale and nothing for the card to repair.
        await check_stale_quotes(db, now=now),
        await check_identical_snapshot(db, status=coverage.status),
        await check_backup(db, now=now, environment=environment),
        await asyncio.to_thread(check_snapshot, now=now, snapshot_enabled=snapshot_enabled),
        # The tenth, APPENDED so the nine keep their order and ids (2026-09-23 spec §T5).
        check_future_snapshot(coverage.status),
        # The eleventh, appended the same way (2026-12-17 account connections spec §13.1).
        await check_connections(db, now=now),
    ]
