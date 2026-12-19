"""Load-compare-write appliers: parsed dataclasses -> ORM upserts + report counts.

No openpyxl imports. Every applier preloads existing rows by natural key in one query,
diffs in memory, and mutates/creates through the ORM (row volumes are ~2k total). The
caller (service.py) owns the transaction: nothing here commits.
"""

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import NamedTuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.importer.cells import slugify, synthetic_ticker
from app.importer.parsers import (
    ParsedEspp,
    ParsedEsppLot,
    ParsedFocalHistory,
    ParsedNetWorth,
    ParsedPaycheck,
    ParsedPortfolio,
    ParsedPositions,
    ParsedReferenceData,
    ParsedSpending,
    ParsedTaxes,
    ParsedTransaction,
)
from app.importer.report import SheetReport
from app.models import (
    Account,
    AccountBalance,
    CompEvent,
    EsppLot,
    EsppOffering,
    EsppPeriod,
    LatestPrice,
    MonthlyCashflow,
    MonthlySpending,
    NetWorthSnapshot,
    PaycheckProfile,
    PortfolioAccount,
    PortfolioValueHistory,
    PositionTransaction,
    PriceHistory,
    Security,
    SpendingCategory,
    TaxBracket,
    TaxInput,
    TaxInputDefinition,
    TaxStatusFigure,
    TaxYear,
)
from app.seed import seed_tax_definitions
from app.services import clock
from app.services.connections.position_guards import linked_labels
from app.services.employer_ticker import read_employer_ticker
from app.services.espp_calc import (
    EmployerCloses,
    OfferingInfo,
    covering_offering,
    qualifying_bounds,
)
from app.services.month_review import day_label
from app.services.ordering import ORDERED_LISTS, SORT_INDEX_STEP, next_sort_index, order_lock
from app.services.people import load_people, primary_person
from app.services.portfolio_accounts import resolve_portfolio_account
from app.services.spending_guard import records_something
from app.services.tax_service import FOLDED_TO_BASE_CG
from app.tax_keys import DERIVED_KEYS, PER_PERSON_KEYS, SINGLE, STATUS_FIGURE_KEYS


def _diff_update(obj, fields: dict, counts, report: SheetReport, sample_key: str) -> bool:
    """Set the fields that differ, count and sample the change; True when anything changed."""
    changed: list[str] = []
    for attr, new in fields.items():
        old = getattr(obj, attr)
        if old != new:
            setattr(obj, attr, new)
            changed.append(f"{attr} {old} -> {new}")
    if changed:
        counts.updates += 1
        report.add_sample(f"{sample_key}: " + "; ".join(changed))
    else:
        counts.skips += 1
    return bool(changed)


async def lock_ordered_lists(db: AsyncSession) -> None:
    """Take the three lists' order locks (services.ordering.order_lock), once, before any
    applier reads them, in services.ordering.ORDERED_LISTS' fixed order: the importer's
    creates append after each list's max, so they serialize with the reorder routes like
    every other append (plan decision 16). Held until the import's commit or rollback — dry
    runs included, whose reads then match."""
    for model in ORDERED_LISTS:
        await db.execute(order_lock(model))


async def apply_reference_data(
    db: AsyncSession, parsed: ParsedReferenceData, report: SheetReport
) -> dict[str, Security]:
    """Upsert securities; seed latest_prices insert-only. Returns name -> Security."""
    security_counts = report.counts("securities")
    price_counts = report.counts("latest_prices")
    existing = {s.ticker: s for s in (await db.execute(select(Security))).scalars()}
    by_name: dict[str, Security] = {}
    for row in parsed.securities:
        fields = {
            "name": row.name,
            "industry": row.industry,
            "holding_type": row.holding_type,
        }
        # annual_dividend/ex_div_date seed on CREATE only — post-Plan-4 the price
        # refresh owns them (Yahoo TTM), same insert-only posture as latest_prices
        # below; a re-import must not revert live metadata to sheet leftovers.
        seed_only = {
            "annual_dividend": row.annual_dividend,
            "ex_div_date": row.ex_div_date,
        }
        security = existing.get(row.ticker)
        if security is None:
            # is_manual_priced/is_active stay user-owned after creation
            security = Security(ticker=row.ticker, **fields, **seed_only)
            db.add(security)
            security_counts.creates += 1
            report.add_sample(f"securities[{row.ticker}]: created")
        else:
            old_name = security.name
            _diff_update(security, fields, security_counts, report, f"securities[{row.ticker}]")
            if old_name != row.name:
                # Positions rows may still carry the old name; keep resolving it to this
                # ticker instead of minting a synthetic duplicate and reassigning holdings.
                by_name.setdefault(old_name, security)
                report.warnings.append(
                    f"ReferenceData: {row.ticker} renamed {old_name!r} -> {row.name!r}; "
                    "Positions rows using the old name still match this ticker"
                )
        by_name[row.name] = security
    await db.flush()  # ids needed for latest_prices and callers

    priced = [row for row in parsed.securities if row.last_price is not None]
    existing_prices = {p.security_id for p in (await db.execute(select(LatestPrice))).scalars()}
    for row in priced:
        security = by_name[row.name]
        if security.id in existing_prices:
            price_counts.skips += 1  # price service owns updates; import only seeds
            continue
        db.add(
            LatestPrice(
                security_id=security.id,
                price=row.last_price,
                quoted_at=datetime.now(UTC),
                source="manual",
            )
        )
        price_counts.creates += 1
        report.add_sample(f"latest_prices[{row.ticker}]: seeded {row.last_price} (manual)")
    return by_name


class _Trade(NamedTuple):
    """What makes two import rows the same trade (2026-09-23 reorder spec §3.4, amended):
    every column a sheet row writes, the account by id. Not the sheet key — that is only
    where the row sits in the sheet, and rows shift."""

    security_id: int
    portfolio_account_id: int
    type: str
    txn_date: date | None
    shares: Decimal
    price: Decimal
    fees: Decimal | None
    split_factor: Decimal | None

    @classmethod
    def of(cls, row: PositionTransaction) -> "_Trade":
        return cls(
            row.security_id,
            row.portfolio_account_id,
            row.type,
            row.txn_date,
            row.shares,
            row.price,
            row.fees,
            row.split_factor,
        )

    @property
    def identity(self) -> tuple[int, int, str]:
        """Security, account and type: a sheet EDIT of a trade keeps them."""
        return self.security_id, self.portfolio_account_id, self.type


async def apply_positions(
    db: AsyncSession,
    parsed: ParsedPositions,
    securities_by_name: dict[str, Security],
    report: SheetReport,
) -> None:
    txn_counts = report.counts("position_transactions")
    security_counts = report.counts("securities")
    # An account a brokerage link keeps up to date is the link's, not the sheet's (2026-12-18
    # portfolio positions spec §6.6): its sheet rows are skipped, one warning per account, and
    # its import rows are left out of the matching below, so they are neither matched nor
    # deleted. Skipped before anything else, so a skipped row creates nothing, not even its
    # security.
    linked = await linked_labels(db)
    skipped: dict[str, int] = {}
    for txn in parsed.transactions:
        if txn.account in linked:
            skipped[txn.account] = skipped.get(txn.account, 0) + 1
    for label, count in sorted(skipped.items()):
        report.warnings.append(
            f"Positions: skipped {count} row(s) of {label!r}: that account is kept up to date "
            "from a linked brokerage account"
        )
    transactions = [txn for txn in parsed.transactions if txn.account not in linked]
    # Merge the DB view over the ReferenceData map: on RE-imports, previously auto-created
    # securities (synthetic tickers) exist in the DB but not in the refdata map — without
    # this merge they would be created twice and violate the unique ticker constraint.
    all_securities = (await db.execute(select(Security))).scalars().all()
    taken_tickers = {s.ticker for s in all_securities}
    lookup = {s.name: s for s in all_securities}
    lookup.update(securities_by_name)
    for txn in transactions:
        if txn.name not in lookup:
            ticker = synthetic_ticker(txn.name, taken_tickers)
            taken_tickers.add(ticker)
            security = Security(
                ticker=ticker,
                name=txn.name,
                industry=None,
                holding_type="private",
                is_manual_priced=True,  # a synthetic ticker can never be quoted
            )
            db.add(security)
            lookup[txn.name] = security
            security_counts.creates += 1
            report.warnings.append(
                f"Positions: security {txn.name!r} not in ReferenceData — auto-created "
                f"active with synthetic ticker {ticker} (private, manual-priced)"
            )
    await db.flush()

    # Existing importer-owned rows in REPLAY order: of two identical trades, the one the
    # user put earlier is matched first. UI rows are invisible here throughout (Plan 4), and
    # so are the import rows of a linked account.
    imported = list(
        (
            await db.execute(
                select(PositionTransaction)
                .join(
                    PortfolioAccount,
                    PortfolioAccount.id == PositionTransaction.portfolio_account_id,
                )
                .where(
                    PositionTransaction.source == "import",
                    PortfolioAccount.label.not_in(linked),
                )
                .order_by(PositionTransaction.sort_index, PositionTransaction.id)
            )
        ).scalars()
    )
    # New sheet rows land at the END of the ledger in sheet order, exactly where a UI row
    # lands; the user drags them into place. Existing rows never move.
    next_index = (await db.execute(next_sort_index())).scalar_one()
    # One get-or-create per DISTINCT sheet label, not per row: a re-import of ~200 position
    # rows touches a handful of platforms. New labels land owned by the primary person;
    # a label the user re-tagged in Settings keeps its owner (resolve_portfolio_account).
    accounts = {
        label: (await resolve_portfolio_account(db, label))[0]
        for label in sorted({txn.account for txn in transactions})
    }
    incoming: list[tuple[ParsedTransaction, dict, _Trade]] = []
    for txn in transactions:
        account = accounts[txn.account]
        fields = {
            "security_id": lookup[txn.name].id,
            # The relationship, not the id: _diff_update's sample prints the row's
            # __repr__ (the label), and assigning it keeps the loaded attribute in step
            # with the FK it writes.
            "portfolio_account": account,
            "type": txn.type,
            "txn_date": txn.txn_date,
            "shares": txn.shares,
            "price": txn.price,
            "fees": txn.fees,
            "split_factor": txn.split_factor,
        }
        trade = _Trade(
            fields["security_id"],
            account.id,
            txn.type,
            txn.txn_date,
            txn.shares,
            txn.price,
            txn.fees,
            txn.split_factor,
        )
        incoming.append((txn, fields, trade))

    # Which existing row IS each sheet row (2026-09-23 reorder spec §3.4, amended)? Not
    # simply the one holding its key: the key is the sheet row x 10 (the parser still calls
    # it `sort_index`), and a row inserted or deleted mid-sheet shifts every key below it.
    # Matched by key alone, one trade's fields would be poured into another trade's row — a
    # row that keeps the replay position the user gave the OLD trade.
    # 1. Content: an identical trade is the same row, wherever the sheet now has it.
    by_trade: dict[_Trade, list[PositionTransaction]] = {}
    for row in imported:  # replay order, so each list's first row is the earliest replayed
        by_trade.setdefault(_Trade.of(row), []).append(row)
    matched: dict[int, PositionTransaction] = {}  # sheet key -> the row it is
    #    1a. Over EVERY sheet row first: the identical trade still holding its own key. Were
    #        the rows taken in sheet order instead, an earlier row made identical to a later
    #        one (a typo fixed) would claim the later row while it sits unchanged at its own
    #        key — the fixed row deleted, its position lost, a copy appended at the end.
    for txn, _fields, trade in incoming:
        candidates = by_trade.get(trade, [])
        row = next((c for c in candidates if c.import_key == txn.sort_index), None)
        if row is not None:
            candidates.remove(row)
            matched[txn.sort_index] = row
    #    1b. Then, for the rows still unmatched, an identical trade at another key — the
    #        sheet moved it — the earliest in replay order first.
    for txn, _fields, trade in incoming:
        candidates = by_trade.get(trade)
        if candidates and txn.sort_index not in matched:
            matched[txn.sort_index] = candidates.pop(0)
    # 2. The same key AND the same security, account and type: a sheet edit of that trade,
    #    made in place — the row keeps its id and its replay position.
    taken = {row.id for row in matched.values()}
    by_key = {
        row.import_key: row
        for row in imported
        if row.id not in taken and row.import_key is not None
    }
    edited: set[int] = set()
    for txn, _fields, trade in incoming:
        row = by_key.get(txn.sort_index)
        if row is not None and txn.sort_index not in matched:
            if _Trade.of(row).identity == trade.identity:
                matched[txn.sort_index] = row
                edited.add(txn.sort_index)
    # 3. Every other existing import row has left the sheet. Delete those, and clear the key
    #    of every kept row whose key moves, BEFORE any key is written: a key can pass from a
    #    deleted row to a created one, or between two kept rows, and the partial unique index
    #    must never see two rows holding one key mid-flush.
    old_keys = {row.id: row.import_key for row in imported}
    kept_ids = {row.id for row in matched.values()}
    gone = [row for row in imported if row.id not in kept_ids]
    for row in gone:
        await db.delete(row)
    for key, row in matched.items():
        if row.import_key != key:
            row.import_key = None
    await db.flush()
    # 4. In sheet order: keep (re-keyed where the sheet moved it), edit in place, or create.
    for txn, fields, _trade in incoming:
        key = txn.sort_index
        row = matched.get(key)
        if row is None:
            db.add(
                PositionTransaction(
                    import_key=key, sort_index=next_index, source="import", **fields
                )
            )
            next_index += SORT_INDEX_STEP
            txn_counts.creates += 1
            report.add_sample(
                f"position_transactions[{key}]: {txn.type} {txn.shares} {txn.name} @ {txn.price}"
            )
        elif key in edited:
            _diff_update(row, fields, txn_counts, report, f"position_transactions[{key}]")
        elif old_keys[row.id] == key:
            txn_counts.skips += 1
        else:
            # The same trade in another sheet row: a write (its key), so an update.
            row.import_key = key
            txn_counts.updates += 1
            was = old_keys[row.id]
            report.add_sample(
                f"position_transactions[{key}]: kept (was {was})"
                if was is not None
                else f"position_transactions[{key}]: kept (had no sheet key)"
            )
    for row in gone:
        txn_counts.deletes += 1
        key = old_keys[row.id]
        # A key-less row is named by its id: it has no sheet key to print.
        report.add_sample(
            f"position_transactions[id {row.id}]: deleted (no sheet key)"
            if key is None
            else f"position_transactions[{key}]: deleted (row left sheet)"
        )


# The five Net Worth source-bucket columns whose sums ALSO appear as their own sheet
# columns (Fidelity Traditional 401(k) = employer match + reverse rollover + traditional;
# Fidelity Roth 401(k) = roth basic + after-tax — exact at every snapshot). Counting both
# sides double-counts pre/post-tax totals, so these import flagged out of the rollups,
# linked to their aggregate so the UI nests them under it (the sheet lists them BEFORE
# the aggregate). Seeded at CREATION only: after that both fields are user-owned
# (accounts CRUD) and re-imports never touch them. Migration f1b36c0cf33c backfilled the
# same five flags but is a no-op on a fresh DB (migrations run at boot, before the
# accounts exist to flip); e5b93d0a416f does the same for the parent links.
COMPONENT_PARENT_SLUG_AT_CREATE: dict[str, str] = {
    "employer-match-401-k": "fidelity-traditional-401-k",
    "reverse-rollover-401-k": "fidelity-traditional-401-k",
    "traditional-401-k": "fidelity-traditional-401-k",
    "roth-basic-401-k": "fidelity-roth-401-k",
    "after-tax-401-k": "fidelity-roth-401-k",
}
COMPONENT_SLUGS_AT_CREATE = frozenset(COMPONENT_PARENT_SLUG_AT_CREATE)


def _kept_date_warning(month: date, stored: date | None, sheet: date) -> str:
    """K5 (2026-09-23 spec): an existing snapshot's recorded date is never taken from column B;
    when the sheet disagrees, the report says which date stays."""
    held = (
        "stored with no recorded date"
        if stored is None
        else f"stored as recorded on {stored.isoformat()}"
    )
    return (
        f"Net Worth: {month:%b %Y} is {held}; the sheet says {sheet.isoformat()} — "
        "the stored date is kept."
    )


async def apply_net_worth(db: AsyncSession, parsed: ParsedNetWorth, report: SheetReport) -> None:
    account_counts = report.counts("accounts")
    snapshot_counts = report.counts("net_worth_snapshots")
    balance_counts = report.counts("account_balances")

    existing_accounts = {a.slug: a for a in (await db.execute(select(Account))).scalars()}
    # The importer no longer owns order (2026-09-23 drag-to-reorder spec §3.4): sort_order
    # is set at CREATE only, appended after the current last account in sheet order, and a
    # re-import never moves an existing row. An empty database gets the sheet's order.
    next_order = max((a.sort_order for a in existing_accounts.values()), default=-1) + 1
    accounts_by_name: dict[str, Account] = {}
    seen_slugs: set[str] = set()
    created_component_slugs: list[str] = []
    for column in parsed.accounts:
        slug = slugify(column.name)
        if not slug:
            report.errors.append(
                f"Net Worth: account name {column.name!r} has no ASCII alphanumeric "
                "characters — cannot derive a slug; rename it in the sheet"
            )
            continue
        if slug in seen_slugs:
            report.errors.append(
                f"Net Worth: accounts {column.name!r} and another column share slug "
                f"{slug!r} — rename one in the sheet"
            )
            continue
        seen_slugs.add(slug)
        account = existing_accounts.get(slug)
        fields = {"name": column.name, "group": column.group}
        if account is None:
            is_component = slug in COMPONENT_SLUGS_AT_CREATE
            # is_active default True; both flags are user-owned after creation
            account = Account(slug=slug, is_component=is_component, sort_order=next_order, **fields)
            next_order += 1
            db.add(account)
            account_counts.creates += 1
            if is_component:
                created_component_slugs.append(slug)
            suffix = ", component" if is_component else ""
            report.add_sample(f"accounts[{slug}]: created ({column.group}{suffix})")
        else:
            _diff_update(account, fields, account_counts, report, f"accounts[{slug}]")
        accounts_by_name[column.name] = account

    if created_component_slugs:
        # Wire just-created components to their aggregate (create-time only, mirroring
        # the flag). The parent may itself be new this pass — flush for ids first; a
        # parent absent from both the sheet and the DB simply leaves the link unset.
        await db.flush()
        accounts_by_slug = {a.slug: a for a in existing_accounts.values()}
        accounts_by_slug.update({a.slug: a for a in accounts_by_name.values()})
        for slug in created_component_slugs:
            parent = accounts_by_slug.get(COMPONENT_PARENT_SLUG_AT_CREATE[slug])
            if parent is not None:
                accounts_by_slug[slug].parent_account_id = parent.id

    sheet_slugs = {slugify(column.name) for column in parsed.accounts}
    for slug, account in existing_accounts.items():
        if account.is_active and slug not in sheet_slugs:
            report.warnings.append(
                f"Net Worth: account {account.name!r} ({slug}) exists in the database but "
                "has no column in the sheet — left untouched; deactivate or merge manually "
                "if it was renamed"
            )

    # K5 (2026-09-23 spec): an EXISTING snapshot's recorded date is never taken from column B —
    # it decides provisional vs final, and a closed month's digest fingerprints it. A new
    # snapshot takes column B as always (NULL when blank); one dated before its month imports
    # provisional, and the sheet cannot say so, so the report does.
    today = clock.product_today()
    existing_snapshots = {
        s.month: s for s in (await db.execute(select(NetWorthSnapshot))).scalars()
    }
    snapshots_by_month = {}
    for snap in parsed.snapshots:
        row = existing_snapshots.get(snap.month)
        if row is None:
            row = NetWorthSnapshot(month=snap.month, recorded_on=snap.recorded_on)
            db.add(row)
            snapshot_counts.creates += 1
            if snap.recorded_on is not None and snap.recorded_on < snap.month:
                report.warnings.append(
                    f"Net Worth: {snap.month:%b %Y} is dated {snap.recorded_on.isoformat()}, "
                    "before its month — it imports as provisional "
                    f"{day_label(snap.month)} balances."
                )
        snapshots_by_month[snap.month] = row
    await db.flush()

    existing_balances = {
        (b.snapshot_id, b.account_id): b
        for b in (await db.execute(select(AccountBalance))).scalars()
    }
    changed_snapshots: set[int] = set()
    for snap in parsed.snapshots:
        snapshot = snapshots_by_month[snap.month]
        for account_name, balance in snap.balances.items():
            account = accounts_by_name.get(account_name)
            if account is None:
                continue  # slug-collision error above already reported
            key = (snapshot.id, account.id)
            row = existing_balances.get(key)
            if row is None:
                db.add(
                    AccountBalance(snapshot_id=snapshot.id, account_id=account.id, balance=balance)
                )
                balance_counts.creates += 1
                changed_snapshots.add(snapshot.id)
            elif _diff_update(
                row,
                {"balance": balance},
                balance_counts,
                report,
                f"account_balances[{snap.month.isoformat()}/{account.slug}]",
            ):
                changed_snapshots.add(snapshot.id)

    # K4's rule on an import (spec §K5): an existing PROVISIONAL snapshot (its stored date is
    # before its month) whose balances this import changed is restamped to the import's product
    # day — final on or after its 1st, still provisional with the new date before it. The balance
    # change itself already moves the month's review digest (even a batch-closed legacy month
    # recorded early turns "changed since review"), so the new date moves nothing further.
    # Otherwise the stored date stays, and a different column B is reported, never applied.
    for snap in parsed.snapshots:
        if snap.month not in existing_snapshots:
            continue
        row = snapshots_by_month[snap.month]
        stored = row.recorded_on
        if stored is not None and stored < row.month and row.id in changed_snapshots:
            row.recorded_on = today
            snapshot_counts.updates += 1
            standing = "now final" if today >= row.month else "still provisional"
            report.add_sample(
                f"net_worth_snapshots[{snap.month.isoformat()}]: recorded_on {stored} -> {today} "
                f"(balances changed; {standing})"
            )
            continue
        snapshot_counts.skips += 1
        if snap.recorded_on is not None and snap.recorded_on != stored:
            report.warnings.append(_kept_date_warning(snap.month, stored, snap.recorded_on))


async def apply_portfolio_history(
    db: AsyncSession, parsed: ParsedPortfolio, report: SheetReport
) -> None:
    """Upsert the weekly value-history series by snapshot_date, then delete rows the
    workbook doesn't carry, up to its last date: a re-upload OVERRIDES whatever the live
    Monday snapshots wrote (user directive 2026-08-21, superseding the original
    no-deletes posture) — which also flushes any stray rows from the retired daily-append
    era. Rows PAST the sheet's last date survive: they are the live continuation the
    sheet hasn't caught up to yet. An empty parsed series deletes nothing (hollow history
    columns must read as 'nothing to say', never as 'wipe the table')."""
    counts = report.counts("portfolio_value_history")
    existing = {
        row.snapshot_date: row
        for row in (await db.execute(select(PortfolioValueHistory))).scalars()
    }
    imported_dates = {point.snapshot_date for point in parsed.history}
    for point in parsed.history:
        fields = {
            "market_value": point.market_value,
            "cost_basis": point.cost_basis,
            "sp500_value": point.sp500_value,
        }
        row = existing.get(point.snapshot_date)
        if row is None:
            db.add(PortfolioValueHistory(snapshot_date=point.snapshot_date, **fields))
            counts.creates += 1
        else:
            _diff_update(
                row,
                fields,
                counts,
                report,
                f"portfolio_value_history[{point.snapshot_date.isoformat()}]",
            )
    if not parsed.history:
        return
    last_imported = max(imported_dates)
    for snapshot_date in sorted(existing):
        if snapshot_date <= last_imported and snapshot_date not in imported_dates:
            await db.delete(existing[snapshot_date])
            counts.deletes += 1
            report.add_sample(
                f"portfolio_value_history[{snapshot_date.isoformat()}]: deleted "
                "(absent from workbook — the sheet owns the series up to its last row)"
            )


async def apply_spending(db: AsyncSession, parsed: ParsedSpending, report: SheetReport) -> None:
    category_counts = report.counts("spending_categories")
    spend_counts = report.counts("monthly_spending")
    cashflow_counts = report.counts("monthly_cashflow")

    existing_categories = {
        c.slug: c for c in (await db.execute(select(SpendingCategory))).scalars()
    }
    # Same order rule as the accounts (spec §3.4): set at create only, appended in sheet order.
    next_order = max((c.sort_order for c in existing_categories.values()), default=-1) + 1
    categories_by_name: dict[str, SpendingCategory] = {}
    seen_slugs: set[str] = set()
    for column in parsed.categories:
        slug = slugify(column.name)
        if not slug:
            report.errors.append(
                f"Spending: category name {column.name!r} has no ASCII alphanumeric "
                "characters — cannot derive a slug; rename it in the sheet"
            )
            continue
        if slug in seen_slugs:
            report.errors.append(
                f"Spending: categories {column.name!r} and another column share slug "
                f"{slug!r} — rename one in the sheet"
            )
            continue
        seen_slugs.add(slug)
        category = existing_categories.get(slug)
        fields = {"name": column.name}
        if category is None:
            category = SpendingCategory(slug=slug, sort_order=next_order, **fields)
            next_order += 1
            db.add(category)
            category_counts.creates += 1
            report.add_sample(f"spending_categories[{slug}]: created")
        else:
            _diff_update(category, fields, category_counts, report, f"spending_categories[{slug}]")
        categories_by_name[column.name] = category
    await db.flush()

    existing_spend = {
        (s.month, s.category_id): s for s in (await db.execute(select(MonthlySpending))).scalars()
    }
    existing_cashflow = {c.month: c for c in (await db.execute(select(MonthlyCashflow))).scalars()}
    for month_row in parsed.months:
        if not records_something(month_row.amounts.values(), month_row.net_pay):
            # Spec §4: a sheet row of zeros with no net pay is not a $0 month. Skipping it
            # here IS the importer's confirm_zero — True only for a row carrying a net pay
            # figure or a non-zero amount, and never for a month the sheet does not have
            # (those never reach this loop: the parser drops all-blank rows as templates).
            # Rows already stored for such a month are left alone; the importer never
            # deletes, and lane A's health rule is what reports them.
            report.warnings.append(
                f"Spending {month_row.month.isoformat()[:7]}: every category is 0 and no "
                "net pay — month skipped (nothing to record)"
            )
            continue
        for category_name, amount in month_row.amounts.items():
            category = categories_by_name.get(category_name)
            if category is None:
                continue  # empty-slug error above already reported
            key = (month_row.month, category.id)
            row = existing_spend.get(key)
            if row is None:
                db.add(
                    MonthlySpending(month=month_row.month, category_id=category.id, amount=amount)
                )
                spend_counts.creates += 1
            else:
                _diff_update(
                    row,
                    {"amount": amount},
                    spend_counts,
                    report,
                    f"monthly_spending[{month_row.month.isoformat()}/{category.slug}]",
                )
        if month_row.net_pay is None:
            continue  # no cashflow recorded for this month
        cashflow = existing_cashflow.get(month_row.month)
        if cashflow is None:
            db.add(MonthlyCashflow(month=month_row.month, net_pay=month_row.net_pay))
            cashflow_counts.creates += 1
        else:
            _diff_update(
                cashflow,
                {
                    "net_pay": month_row.net_pay,
                    **(
                        {"net_pay_by_person": None} if cashflow.net_pay != month_row.net_pay else {}
                    ),
                },
                cashflow_counts,
                report,
                f"monthly_cashflow[{month_row.month.isoformat()}]",
            )


async def apply_taxes(db: AsyncSession, parsed: ParsedTaxes, report: SheetReport) -> None:
    year_counts = report.counts("tax_years")
    input_counts = report.counts("tax_inputs")
    figure_counts = report.counts("tax_status_figures")
    bracket_counts = report.counts("tax_brackets")

    # The parser still emits the standard deduction and the two state figures under their
    # input keys (2026-12-07 filing-status spec §13). The workbook is a single filer's sheet,
    # so they are the years' SINGLE figures, split off here BEFORE the known-keys check,
    # which would reject them: they are not input definitions any more.
    figure_items = [item for item in parsed.inputs if item.key in STATUS_FIGURE_KEYS]
    input_items = [item for item in parsed.inputs if item.key not in STATUS_FIGURE_KEYS]

    # The importer FKs tax_inputs.key -> tax_input_definitions; make sure the (insert-only)
    # seed has run so the Task 2 keys exist on older databases.
    await seed_tax_definitions(db)
    await db.flush()
    known_keys = set((await db.execute(select(TaxInputDefinition.key))).scalars().all())
    for item in input_items:
        if item.key not in known_keys:
            report.errors.append(
                f"Taxes: input key {item.key!r} is not defined in app/tax_keys.py — "
                "the parser's label sequence and TAX_INPUT_DEFINITIONS have drifted"
            )
            return

    # The sheet is ONE person's return: every per-person value it carries is the primary's
    # (spec §7). On a roster-less database the owner stays NULL — which is exactly what
    # every imported row was before the person migration.
    primary = primary_person(await load_people(db))
    primary_id = None if primary is None else primary.id

    def owner_of(key: str) -> int | None:
        return primary_id if key in PER_PERSON_KEYS else None

    imported_years = sorted({i.year for i in parsed.inputs} | {b.year for b in parsed.brackets})
    existing_years = {y.year for y in (await db.execute(select(TaxYear))).scalars()}
    for year in imported_years:
        if year in existing_years:
            year_counts.skips += 1
        else:
            # Single, explicitly: never the marriage-date default the editors' `_ensure_year`
            # applies. The workbook is a single filer's sheet and only ever writes Single
            # data (2026-12-07 filing-status spec §5).
            db.add(TaxYear(year=year, filing_status=SINGLE))
            year_counts.creates += 1
            report.add_sample(f"tax_years[{year}]: created")
    await db.flush()

    # Sheet wins on re-import WITHIN imported years; other years are never touched.
    existing_inputs = {
        (i.year, i.key, i.person_id): i
        for i in (
            await db.execute(select(TaxInput).where(TaxInput.year.in_(imported_years)))
        ).scalars()
    }
    # The sweep below may only touch keys the workbook itself carries. A key with no value in
    # any year column never reaches parsed.inputs, so hand-entered / UI-only rows (and the
    # sheet-absent per-person keys the married-taxes batch adds) are invisible to the sweep
    # and survive. Person-scoped rows under sheet-carried keys still sweep until that batch
    # adds its person_id clause here.
    # Union across parsed years on purpose: a cell blanked in ONE year while the same sheet
    # row still carries another year is still a sheet key, and still sync-deletes as today.
    # The nine computed totals are invisible to this importer from end to end (2026-09-11
    # taxes spec §1.5): the parser still reads the sheet's grey cells — they are how the
    # workbook is shaped — and nothing is written from them, nothing is diffed against them,
    # and the sweep below cannot delete a stored one either, because a key it never carries
    # was never the sheet's to retire. That last clause matters on a database that has not
    # run the deletion migration yet: the totals there are simply left alone.
    skipped_derived = sum(1 for item in parsed.inputs if item.key in DERIVED_KEYS)
    if skipped_derived:
        report.add_sample(
            f"tax_inputs: {skipped_derived} computed cells skipped "
            "(derived totals are computed, never stored)"
        )
    sheet_input_keys = {item.key for item in input_items if item.key not in DERIVED_KEYS}
    incoming_input_keys: set[tuple[int, str, int | None]] = set()
    for item in input_items:
        if item.key in DERIVED_KEYS:
            continue
        key = (item.year, item.key, owner_of(item.key))
        incoming_input_keys.add(key)
        row = existing_inputs.get(key)
        if row is None and key[2] is not None:
            # A row written before the person migration (or before the roster existed)
            # carries NULL on a per-person key: adopt it rather than inserting a second row
            # the (year, key, person) unique constraint would reject.
            row = existing_inputs.get((item.year, item.key, None))
        if row is None:
            db.add(
                TaxInput(
                    year=item.year, key=item.key, person_id=owner_of(item.key), value=item.value
                )
            )
            input_counts.creates += 1
        else:
            _diff_update(
                row,
                {"value": item.value, "person_id": owner_of(item.key)},
                input_counts,
                report,
                f"tax_inputs[{item.year}/{item.key}]",
            )
    for key, row in existing_inputs.items():
        if key in incoming_input_keys:
            continue
        # The sheet's own vocabulary only (the P0 scoping): a key the workbook does not
        # carry was never the sheet's to delete.
        if key[1] not in sheet_input_keys:
            continue
        # ...and somebody else's row is not the sheet's either. The sheet is one person's
        # return, so it may only retire the primary's rows (and the NULL rows that used to
        # spell the same thing).
        if key[2] is not None and key[2] != primary_id:
            continue
        await db.delete(row)
        input_counts.deletes += 1
        report.add_sample(f"tax_inputs[{key[0]}/{key[1]}]: deleted (cell left sheet)")

    # The Single figures, with the inputs' sheet-wins posture (spec §13): upserted within
    # the imported years, and a figure whose cell left the sheet is deleted for that year.
    # Only the Single figures of the imported years are read, and only keys the sheet
    # carries in some year are swept: other statuses' figures and other years' are
    # dashboard-only data the workbook has no opinion about, as married bracket tables are.
    existing_figures = {
        (f.year, f.key): f
        for f in (
            await db.execute(
                select(TaxStatusFigure).where(
                    TaxStatusFigure.year.in_(imported_years),
                    TaxStatusFigure.filing_status == SINGLE,
                )
            )
        ).scalars()
    }
    sheet_figure_keys = {item.key for item in figure_items}
    incoming_figure_keys: set[tuple[int, str]] = set()
    for item in figure_items:
        key = (item.year, item.key)
        incoming_figure_keys.add(key)
        row = existing_figures.get(key)
        if row is None:
            db.add(
                TaxStatusFigure(
                    year=item.year, filing_status=SINGLE, key=item.key, value=item.value
                )
            )
            figure_counts.creates += 1
        else:
            _diff_update(
                row,
                {"value": item.value},
                figure_counts,
                report,
                f"tax_status_figures[{item.year}/{item.key}]",
            )
    for key, row in existing_figures.items():
        if key in incoming_figure_keys or key[1] not in sheet_figure_keys:
            continue
        await db.delete(row)
        figure_counts.deletes += 1
        report.add_sample(f"tax_status_figures[{key[0]}/{key[1]}]: deleted (cell left sheet)")

    # SINGLE-status rows only, at every step: the married tables are dashboard-only data
    # the workbook has no opinion about, so the importer cannot diff, write or delete them.
    existing_brackets = {
        (b.year, b.jurisdiction, b.bracket_index): b
        for b in (
            await db.execute(
                select(TaxBracket).where(
                    TaxBracket.year.in_(imported_years),
                    TaxBracket.filing_status == SINGLE,
                    # ...and DEFAULT rows only: a per-worker table entered against a person
                    # (2026-09-11 spec §2.3) shares its (year, jurisdiction, index) with the
                    # default it overrides, so without this the diff below would read the
                    # sheet's rate against the wrong row and rewrite an earner's own table.
                    TaxBracket.person_id.is_(None),
                )
            )
        ).scalars()
    }
    # Defensive scoping, mirroring sheet_input_keys above: jurisdictions the workbook never
    # mentions are invisible to the sweep. Today parse_taxes hard-errors unless all six of
    # BRACKET_SECTIONS are present, so this changes nothing for sheet-carried tables.
    sheet_jurisdictions = {item.jurisdiction for item in parsed.brackets}
    incoming_bracket_keys: set[tuple[int, str, int]] = set()
    for item in parsed.brackets:
        key = (item.year, item.jurisdiction, item.bracket_index)
        incoming_bracket_keys.add(key)
        row = existing_brackets.get(key)
        rate = item.rate
        # The sheet folds the 3.8% NIIT into its two upper CG rates; the engine computes
        # NIIT as its own line (2026-08-31 spec C2), so the exact folded pair translates
        # to base rates on EVERY apply — the same two values migration f7d3b2a91c40
        # rewrote — or a re-import would quietly reintroduce the double-charge.
        if item.jurisdiction == "capital_gains" and rate in FOLDED_TO_BASE_CG:
            base = FOLDED_TO_BASE_CG[rate]
            report.warnings.append(
                f"tax_brackets[{item.year}/capital_gains/{item.bracket_index}]: sheet "
                f"rate {rate.normalize()} folds NIIT in — imported as {base.normalize()} "
                "(the app computes NIIT separately)"
            )
            rate = base
        fields = {"rate": rate, "threshold": item.threshold}
        if row is None:
            db.add(
                TaxBracket(
                    year=item.year,
                    jurisdiction=item.jurisdiction,
                    filing_status=SINGLE,
                    bracket_index=item.bracket_index,
                    **fields,
                )
            )
            bracket_counts.creates += 1
        else:
            _diff_update(
                row,
                fields,
                bracket_counts,
                report,
                f"tax_brackets[{item.year}/{item.jurisdiction}/{item.bracket_index}]",
            )
    # Stale brackets are load-bearing wrong data for the Plan 5 engine — sync-delete them,
    # but only within jurisdictions the workbook actually carries (see sheet_jurisdictions).
    for key, row in existing_brackets.items():
        if key not in incoming_bracket_keys and key[1] in sheet_jurisdictions:
            await db.delete(row)
            bracket_counts.deletes += 1
            report.add_sample(f"tax_brackets[{key[0]}/{key[1]}/{key[2]}]: deleted (row left sheet)")


async def _employer_closes(db: AsyncSession) -> EmployerCloses:
    """The espp_ticker security's stored closes, read-only: the grant date a qualifying date
    counts from is the offering's first trading day (rule A). A dangling soft link reads as
    no history, and the stored offering start then stands (api/espp.py's reader posture)."""
    ticker = await read_employer_ticker(db)
    if ticker is None:
        return EmployerCloses()
    security = (
        (await db.execute(select(Security).where(Security.ticker == ticker))).scalars().first()
    )
    if security is None:
        return EmployerCloses()
    rows = (
        await db.execute(
            select(PriceHistory.price_date, PriceHistory.close).where(
                PriceHistory.security_id == security.id
            )
        )
    ).all()
    return EmployerCloses((row[0], row[1]) for row in rows)


def _first_qualifying_or_sheet(
    lot: ParsedEsppLot,
    offerings: list[OfferingInfo],
    closes: EmployerCloses,
    report: SheetReport,
) -> date:
    """Rule H (2026-12-06 spec §2): the sheet's qualifying date, unless it is EARLIER than
    the first qualifying day the covering offering derives (from its grant date — its first
    trading day when the stored closes reach its start) — a sale between the two would be
    labelled qualifying when it is not, so the derived day is stored and the report names
    both. A later or equal sheet date is kept. With no covering offering there is no grant
    leg to derive, but the purchase leg still holds: a sheet date not MORE than 1 year
    after the purchase is replaced by the day after its first anniversary, the same way.
    A purchase year so late that the anniversaries do not exist (a typo; the importer
    bounds no dates) keeps the sheet's date: there is nothing to check it against."""
    bounds = qualifying_bounds(
        lot.purchase_date, covering_offering(offerings, lot.purchase_date), closes
    )
    if bounds is None:
        return lot.qualifying_date
    derived, floor = bounds
    if derived is None:
        if lot.qualifying_date >= floor:
            return lot.qualifying_date
        report.warnings.append(
            f"ESPP: lot {lot.purchase_date.isoformat()} qualifying date "
            f"{lot.qualifying_date.isoformat()} is earlier than its earliest qualifying day "
            f"{floor.isoformat()} (more than 1 year after the purchase) — stored "
            f"{floor.isoformat()}"
        )
        return floor
    if lot.qualifying_date >= derived:
        return lot.qualifying_date
    report.warnings.append(
        f"ESPP: lot {lot.purchase_date.isoformat()} qualifying date "
        f"{lot.qualifying_date.isoformat()} is earlier than its first qualifying day "
        f"{derived.isoformat()} (more than 2 years after the offering's first trading day "
        f"and more than 1 year after the purchase) — stored {derived.isoformat()}"
    )
    return derived


async def apply_espp(db: AsyncSession, parsed: ParsedEspp, report: SheetReport) -> None:
    lot_counts = report.counts("espp_lots")
    period_counts = report.counts("espp_periods")

    existing_lots = {
        lot.purchase_date: lot for lot in (await db.execute(select(EsppLot))).scalars()
    }
    # READ-only: offerings stay dashboard-only (the importer never writes them), but the
    # covering offering's start is the grant date every qualifying date derives from.
    offerings = [
        OfferingInfo(offering_start=row.offering_start, subscription_price=row.subscription_price)
        for row in (await db.execute(select(EsppOffering))).scalars()
    ]
    closes = await _employer_closes(db)
    for lot in parsed.lots:
        fields = {
            "qualifying_date": _first_qualifying_or_sheet(lot, offerings, closes, report),
            "shares": lot.shares,
            "subscription_price": lot.subscription_price,
            "purchase_fmv": lot.purchase_fmv,
            "purchase_price": lot.purchase_price,
            # sold_date/sold_price/notes are user-owned: the sheet records no real sales
        }
        row = existing_lots.get(lot.purchase_date)
        if row is None:
            db.add(EsppLot(purchase_date=lot.purchase_date, **fields))
            lot_counts.creates += 1
            report.add_sample(f"espp_lots[{lot.purchase_date.isoformat()}]: created")
        else:
            _diff_update(
                row,
                fields,
                lot_counts,
                report,
                f"espp_lots[{lot.purchase_date.isoformat()}]",
            )

    existing_periods = {p.label: p for p in (await db.execute(select(EsppPeriod))).scalars()}
    for period in parsed.periods:
        fields = {
            "period_start": period.period_start,
            "period_end": period.period_end,
            "semi_annual_base": period.semi_annual_base,
            "additional_payments": period.additional_payments,
            "contribution_pct": period.contribution_pct,
        }
        row = existing_periods.get(period.label)
        if row is None:
            db.add(EsppPeriod(label=period.label, **fields))
            period_counts.creates += 1
            report.add_sample(f"espp_periods[{period.label}]: created")
        else:
            _diff_update(row, fields, period_counts, report, f"espp_periods[{period.label}]")

    incoming_labels = {period.label for period in parsed.periods}
    for label in existing_periods:
        if label not in incoming_labels:
            report.warnings.append(
                f"ESPP: period {label!r} exists in the database but is no longer derived "
                "from the sheet — left untouched; delete manually once concluded"
            )


# The Focal History columns a kept review can differ in, as the sheet names them.
FOCAL_LABELS = {
    "current_base": "Current base",
    "new_base": "New base",
    "unvested_rsus": "Unvested RSUs",
    "unvested_value": "Unvested value",
    "refresh_rsus": "Refresh RSUs",
    "grant_price": "Grant price",
}


def _free_label(wanted: str, taken: set[str]) -> str:
    """`wanted`, or the first of "wanted (2)", "wanted (3)", … no review is named yet: the label
    is the review's unique natural key."""
    label, n = wanted, 2
    while label in taken:
        label, n = f"{wanted} ({n})", n + 1
    return label


async def apply_focal_history(
    db: AsyncSession, parsed: ParsedFocalHistory, report: SheetReport
) -> None:
    """CREATE-ONLY (2026-12-06 spec §7): the dashboard's reviews hold more than the sheet can
    say — names, dates, stated totals, linked grants — so a sheet row whose year already has a
    review is skipped and its differences reported, never written over. A year without one is
    created as "<year> focal", its stated unvested value the sheet's count x price."""
    counts = report.counts("comp_events")
    existing = list((await db.execute(select(CompEvent).order_by(CompEvent.id))).scalars())
    # A year may hold more than one review (an accelerated focal beside the standard one): the
    # earliest recorded stands for the year.
    by_year: dict[int, CompEvent] = {}
    for review in existing:
        by_year.setdefault(review.focal_year, review)
    labels = {review.label for review in existing}
    for event in parsed.events:
        fields = {
            "current_base": event.current_base,
            "new_base": event.new_base,
            "unvested_rsus": event.unvested_rsus,
            "unvested_value": event.unvested_value,  # bounds-checked by parse_focal_history
            "refresh_rsus": event.refresh_rsus,
            "grant_price": event.grant_price,
        }
        row = by_year.get(event.focal_year)
        if row is None:
            label = _free_label(f"{event.focal_year} focal", labels)
            labels.add(label)
            db.add(CompEvent(focal_year=event.focal_year, label=label, **fields))
            counts.creates += 1
            report.add_sample(f"comp_events[{event.focal_year}]: created")
            continue
        counts.skips += 1
        differs = [FOCAL_LABELS[name] for name, new in fields.items() if getattr(row, name) != new]
        if differs:
            report.warnings.append(
                f"Focal History: kept the dashboard's {event.focal_year} review ({row.label}); "
                f"the sheet differs in {', '.join(differs)}"
            )


async def apply_paycheck(
    db: AsyncSession,
    parsed: ParsedPaycheck,
    focal: ParsedFocalHistory,
    report: SheetReport,
) -> None:
    counts = report.counts("paycheck_profiles")
    if parsed.profile is None:
        return
    primary = primary_person(await load_people(db))
    if primary is None:
        # paycheck_profiles.person_id is NOT NULL: with no roster there is nobody to own
        # the row. Named, never silent — and unreachable on a migrated database, where
        # f3a91c7e2b45 seeds the primary member.
        report.warnings.append(
            "Paycheck Modeler: the household has no primary person — profile not imported"
        )
        return
    # CREATE-ONLY (2026-12-06 spec §7): the sheet has no effective date, so it cannot say WHEN
    # its figures took effect — a person with any profile keeps them all, and a raise is a new
    # profile dated in the UI. Only the primary person's timeline is ever read (apply_taxes'
    # person clause, spec §4.1): a partner's profile — even on the derived date — is
    # invisible here, import-immune, pinned by test.
    has_profiles = (
        await db.execute(
            select(PaycheckProfile.id).where(PaycheckProfile.person_id == primary.id).limit(1)
        )
    ).first() is not None
    if has_profiles:
        counts.skips += 1
        report.warnings.append(
            "Paycheck Modeler: kept your paycheck profiles — the sheet has no effective date; "
            "add a new profile dated when a raise took effect"
        )
        return
    # The first profile's date. Deterministic rule: Jan 1 of the latest focal year with a New
    # Base (comp changes drive paycheck changes).
    dated_years = [e.focal_year for e in focal.events if e.new_base is not None]
    if not dated_years:
        report.warnings.append(
            "Paycheck Modeler: no focal year with a New Base — cannot derive "
            "effective_date; profile not imported"
        )
        return
    focal_year = max(dated_years)
    effective_date = date(focal_year, 1, 1)
    report.warnings.append(
        f"Paycheck Modeler: effective_date derived as {effective_date.isoformat()} "
        f"(Jan 1 of latest focal year with a New Base)"
    )
    latest_new_base = next(e.new_base for e in focal.events if e.focal_year == focal_year)
    if latest_new_base != parsed.profile.annual_salary:
        report.warnings.append(
            f"Paycheck Modeler: Annual Salary {parsed.profile.annual_salary} != focal "
            f"{focal_year} New Base {latest_new_base} — derived effective_date may be stale"
        )
    fields = {
        "annual_salary": parsed.profile.annual_salary,
        "trad_401k_pct": parsed.profile.trad_401k_pct,
        "roth_401k_pct": parsed.profile.roth_401k_pct,
        "after_tax_401k_pct": parsed.profile.after_tax_401k_pct,
        "espp_pct": parsed.profile.espp_pct,
        "withholding_pct": parsed.profile.withholding_pct,
        "dental_vision_per_check": parsed.profile.dental_vision_per_check,
        "hsa_per_check": parsed.profile.hsa_per_check,
        # pay_periods_per_year stays at its default (24); every later change is the UI's
    }
    db.add(PaycheckProfile(person_id=primary.id, effective_date=effective_date, **fields))
    counts.creates += 1
    report.add_sample(f"paycheck_profiles[{effective_date.isoformat()}]: created")
