import re
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import ColumnElement, Select, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.database import get_db
from app.models import (
    DividendPayment,
    LatestPrice,
    Person,
    PortfolioAccount,
    PortfolioValueHistory,
    PositionTransaction,
    PriceHistory,
    Security,
    SecurityDividendEvent,
)
from app.models.portfolio import AllocationTargetSet
from app.schemas.ordering import OrderIn
from app.schemas.portfolio import (
    AllocationDimension,
    AllocationOut,
    AllocationTargetSave,
    AllocationTargetSetOut,
    ClassificationOut,
    ClassificationUpdate,
    DividendCreate,
    DividendEventOut,
    DividendOut,
    DividendUpdate,
    EmployerExposureOut,
    HoldingOut,
    HoldingsOut,
    HoldingsTotals,
    PortfolioAccountOut,
    PortfolioAccountUpdate,
    PortfolioHistoryOut,
    RealizedOut,
    RealizedRow,
    SecurityCreate,
    SecurityOut,
    SecurityUpdate,
    TransactionCreate,
    TransactionOrderOut,
    TransactionOut,
    TransactionUpdate,
)
from app.services import clock
from app.services.changelog import (
    CHANGE_BATCH_HEADER,
    ChangeBatch,
    batch_header,
    change_batch,
    lock_children,
    lock_parent,
    row_image,
)
from app.services.day_labels import long_day
from app.services.money import (
    MONEY_MAX_ABS_10_2,
    MONEY_MAX_ABS_10_4,
    MONEY_MAX_ABS_12_2,
    quantize_money,
    quantize_pct,
    quantize_price,
    quantize_shares,
    require_reasonable_date,
)
from app.services.ordering import (
    SORT_INDEX_STEP,
    STALE_TRANSACTIONS,
    check_permutation,
    moved_ids,
    next_sort_index,
    order_lock,
    position_changes,
    renumber,
    subset_in_slots,
)
from app.services.portfolio_accounts import portfolio_owner_clause, resolve_portfolio_account
from app.services.portfolio_allocation import (
    ASSET_LABELS,
    GEO_LABELS,
    TYPE_LABELS,
    UNKNOWN,
    WRAPPERS,
    build_allocation,
    classification,
    load_targets,
    money,
    scope_key,
)
from app.services.portfolio_calc import (
    build_holdings,
    fold_transactions,
    load_portfolio,
)
from app.services.value_history import baseline_closes_for, contribution_benchmark

router = APIRouter(
    prefix="/portfolio", tags=["portfolio"], dependencies=[Depends(get_current_user)]
)

# Must START alphanumeric: the provider maps '.' -> '-' for Yahoo, so ".NVDA"/"-NVDA"
# style degenerates would collide on one symbol while occupying two rows.
TICKER_RE = re.compile(r"^[A-Z0-9][A-Z0-9.\-]{0,19}$")


def _normalize_ticker(raw: str) -> str:
    ticker = raw.strip().upper()
    if not TICKER_RE.fullmatch(ticker):
        raise HTTPException(
            status_code=422,
            detail="ticker must be 1-20 characters of A-Z, 0-9, dot or dash, starting alphanumeric",
        )
    return ticker


def _validated_name(raw: str) -> str:
    name = raw.strip()
    if not name:
        raise HTTPException(status_code=422, detail="name must not be blank")
    return name


def _validated_account(raw: str) -> str:
    # A whitespace-only label passes min_length=1 and would fold a position under the
    # empty string (Task 9 review) — same posture as _validated_name.
    account = raw.strip()
    if not account:
        raise HTTPException(status_code=422, detail="account must not be blank")
    return account


# A bounded string, not an int: the value is either a person id or the literal "joint", and
# a length cap keeps a garbage query out of the parser. Same shape as net_worth.py's
# OwnerQuery — the SEMANTICS are shared in services/ownership.parse_owner.
OwnerQuery = Annotated[str | None, Query(max_length=32)]


def _owner_filter(owner: str | None) -> ColumnElement[bool] | None:
    """HTTP contract only — portfolio_owner_clause owns the SEMANTICS. Absent means the
    whole household, and the endpoint's answer is then byte-identical to the
    pre-ownership one."""
    if owner is None:
        return None
    try:
        return portfolio_owner_clause(owner)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


async def _resolve_account(db: AsyncSession, batch: ChangeBatch, label: str) -> PortfolioAccount:
    """resolve_portfolio_account, with the label row it mints — when it mints one — recorded in
    `batch` ahead of the row that needs it. An Undo then removes a label the write brought into
    being (refusing while another row still files under it), never one that was already there."""
    account, minted = await resolve_portfolio_account(db, label)
    if minted:
        batch.record_insert(account)  # the service flushed: the image has its id
    return account


def _txn_name(ticker: str, txn: PositionTransaction) -> str:
    """How an Activity label names a ledger row: "NVDA buy of Sep 2, 2026", or "VOO buy
    (undated)" for the imported rows that carry no date."""
    if txn.txn_date is None:
        return f"{ticker} {txn.type} (undated)"
    return f"{ticker} {txn.type} of {long_day(txn.txn_date)}"


@router.get("/accounts", response_model=list[PortfolioAccountOut])
async def list_portfolio_accounts(db: AsyncSession = Depends(get_db)) -> list[PortfolioAccount]:
    """Every label the ledger has ever seen, label-ordered — the roster Settings edits.
    Rows are never deleted here: a label with no live transactions is still the identity
    of the history that used it."""
    return list(
        (await db.execute(select(PortfolioAccount).order_by(PortfolioAccount.label))).scalars()
    )


@router.patch("/accounts/{account_id}", response_model=PortfolioAccountOut)
async def update_portfolio_account(
    account_id: int,
    body: PortfolioAccountUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> PortfolioAccount:
    """Ownership only. `person_id: null` is a REAL write — it is how an account becomes
    joint (the net-worth NULLABLE_ACCOUNT_FIELDS posture) — while an absent key is a no-op
    request. The label is immutable (PortfolioAccountUpdate forbids extras)."""
    account = await db.get(PortfolioAccount, account_id)
    if account is None:
        raise HTTPException(status_code=404, detail="portfolio account not found")
    provided = body.model_dump(exclude_unset=True)
    if "person_id" not in provided:
        return account
    person_id = provided["person_id"]
    # FK target checked BEFORE the write, so a bad id 422s with a sentence instead of
    # surfacing asyncpg's ForeignKeyViolationError as a 500 (_validate_links' rule).
    if person_id is not None and (await db.get(Person, person_id)) is None:
        raise HTTPException(status_code=422, detail=f"unknown person_id: {person_id}")
    before = row_image(account)
    account.person_id = person_id
    batch.record_update(account, before)
    batch.label = f"Changed the owner of {account.label}"
    response.headers.update(batch_header(await batch.commit()))
    return account


def _validated_annual_dividend(value: Decimal) -> Decimal:
    quantized = quantize_price(value, "annual_dividend", max_abs=MONEY_MAX_ABS_10_4)
    # Check the RAW value too: "-0.00001" quantizes to -0.0000 which compares == 0.
    if value < 0 or quantized < 0:
        raise HTTPException(status_code=422, detail="annual_dividend must be >= 0")
    return quantized


@router.get("/securities", response_model=list[SecurityOut])
async def list_securities(db: AsyncSession = Depends(get_db)) -> list[Security]:
    return list((await db.execute(select(Security).order_by(Security.ticker))).scalars())


@router.post("/securities", response_model=SecurityOut, status_code=201)
async def create_security(
    body: SecurityCreate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Security:
    """Logged (2026-09-25 polish spec §6.1). Accepted: once a refresh has written prices for
    the new security, undoing the create refuses (DEPENDENT_REFUSAL) — the price rows depend
    on it."""
    ticker = _normalize_ticker(body.ticker)
    name = _validated_name(body.name)
    annual = body.annual_dividend
    if annual is not None:
        annual = _validated_annual_dividend(annual)
    ex_div_date = body.ex_div_date
    if ex_div_date is not None:
        ex_div_date = require_reasonable_date(ex_div_date, "ex_div_date")
    existing = (
        (await db.execute(select(Security).where(Security.ticker == ticker))).scalars().first()
    )
    if existing is not None:
        raise HTTPException(status_code=409, detail=f"security {ticker!r} already exists")
    security = Security(
        ticker=ticker,
        name=name,
        industry=body.industry,
        holding_type=body.holding_type,
        is_manual_priced=body.is_manual_priced,
        annual_dividend=annual,
        ex_div_date=ex_div_date,
    )
    db.add(security)
    await db.flush()
    batch.record_insert(security)
    batch.label = f"Added security {security.ticker}"
    response.headers.update(batch_header(await batch.commit()))
    return security


async def _get_security(db: AsyncSession, security_id: int, *, lock: bool = False) -> Security:
    """`lock`: a dependent delete's first read, FOR UPDATE (changelog.lock_parent)."""
    security = (
        await lock_parent(db, Security, security_id)
        if lock
        else await db.get(Security, security_id)
    )
    if security is None:
        raise HTTPException(status_code=404, detail="security not found")
    return security


# ticker is the importer's natural key — PATCH never rewrites it (account-slug posture).
NON_NULLABLE_SECURITY_FIELDS = {"name", "holding_type", "is_manual_priced", "is_active"}


@router.patch("/securities/{security_id}", response_model=SecurityOut)
async def update_security(
    security_id: int,
    body: SecurityUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Security:
    """Accepted (spec §6.1): the change log keeps whole-row images, so undoing an edit also
    writes back the refresh-owned columns (annual dividend, ex-dates) as they stood at the
    edit — the next refresh restores them. The refresh is unlogged, so the overlap refusal
    cannot see it (update_classification has always had this property)."""
    security = await _get_security(db, security_id)
    # Validate EVERY field before touching the ORM object: a 422 raised halfway through a
    # multi-field PATCH would otherwise leave half the row mutated for the next autoflush.
    validated: dict[str, object] = {}
    for field_name, value in body.model_dump(exclude_unset=True).items():
        if value is None and field_name in NON_NULLABLE_SECURITY_FIELDS:
            continue  # explicit null on a NOT NULL column = no-op request
        if value is not None:
            if field_name == "name":
                value = _validated_name(value)
            elif field_name == "annual_dividend":
                value = _validated_annual_dividend(value)
            elif field_name == "ex_div_date":
                value = require_reasonable_date(value, "ex_div_date")
        validated[field_name] = value
    before = row_image(security)
    for field_name, value in validated.items():
        setattr(security, field_name, value)
    batch.record_update(security, before)
    batch.label = f"Edited security {security.ticker}"
    response.headers.update(batch_header(await batch.commit()))
    return security


@router.delete("/securities/{security_id}", status_code=204)
async def delete_security(
    security_id: int,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Response:
    """Refused while transactions or dividends reference the security (deactivate instead).
    Otherwise its derived rows go first — the historical ex-dividend markers, the daily closes
    (~780 for the employer ticker) and the latest quote — each imaged and deleted through the
    ORM rather than left to ON DELETE CASCADE, then the security LAST, so an Undo (which
    replays in reverse) restores the security and then every row that hung off it, ids
    included. Accepted (spec §6.1): once the ticker is created again, that Undo refuses
    (REPLAY_REFUSAL) — the ticker is taken. The security is read FOR UPDATE first, so a
    transaction, dividend or price another tab or the refresh writes meanwhile waits rather than
    leaving with the cascade unimaged."""
    security = await _get_security(db, security_id, lock=True)
    txn_count = (
        await db.execute(
            select(func.count())
            .select_from(PositionTransaction)
            .where(PositionTransaction.security_id == security_id)
        )
    ).scalar_one()
    dividend_count = (
        await db.execute(
            select(func.count())
            .select_from(DividendPayment)
            .where(DividendPayment.security_id == security_id)
        )
    ).scalar_one()
    if txn_count or dividend_count:
        raise HTTPException(
            status_code=409,
            detail=(
                f"security has {txn_count} transactions and {dividend_count} dividends"
                " — deactivate it instead"
            ),
        )
    events = await lock_children(
        db,
        select(SecurityDividendEvent)
        .where(SecurityDividendEvent.security_id == security_id)
        .order_by(SecurityDividendEvent.id),
    )
    history = await lock_children(
        db,
        select(PriceHistory)
        .where(PriceHistory.security_id == security_id)
        .order_by(PriceHistory.id),
    )
    latest = await lock_children(
        db, select(LatestPrice).where(LatestPrice.security_id == security_id)
    )
    for row in [*events, *history, *latest]:
        batch.record_delete(row)
        await db.delete(row)
    # Out before the security's own DELETE: no relationship() orders these mappers, and the
    # unit of work would otherwise delete the security first and let the cascade take the
    # markers from under their own DELETEs.
    await db.flush()
    batch.record_delete(security)
    await db.delete(security)
    batch.label = f"Deleted security {security.ticker}"
    batch_id = await batch.commit()
    return Response(status_code=204, headers=batch_header(batch_id))


def _validated_txn_fields(
    type_: str,
    shares: Decimal | None,
    price: Decimal | None,
    fees: Decimal | None,
    split_factor: Decimal | None,
) -> dict:
    """Type-shape law: buy/sell carry shares>0 + price>=0 (+ optional fees>=0, no
    split_factor); split carries split_factor>0 ONLY — shares/price stored as the
    Plan 1 dummy 0s so folding reads only the factor."""
    if type_ == "split":
        if split_factor is None:
            raise HTTPException(status_code=422, detail="split requires split_factor")
        factor = quantize_price(split_factor, "split_factor", max_abs=MONEY_MAX_ABS_10_4)
        if factor <= 0:
            raise HTTPException(status_code=422, detail="split_factor must be positive")
        if shares not in (None, Decimal("0")) or price not in (None, Decimal("0")):
            raise HTTPException(
                status_code=422, detail="split rows carry no shares/price (dummy 0s)"
            )
        if fees is not None:
            raise HTTPException(status_code=422, detail="split rows carry no fees")
        return {
            # Scale-explicit dummies: every numeric crosses the wire at its column scale.
            "shares": Decimal("0.000000"),
            "price": Decimal("0.0000"),
            "fees": None,
            "split_factor": factor,
        }
    if split_factor is not None:
        raise HTTPException(status_code=422, detail=f"{type_} rows carry no split_factor")
    if shares is None or price is None:
        raise HTTPException(status_code=422, detail=f"{type_} requires shares and price")
    quantized_shares = quantize_shares(shares, "shares")
    if quantized_shares <= 0:
        raise HTTPException(status_code=422, detail="shares must be positive")
    quantized_price = quantize_price(price, "price")
    if quantized_price < 0:
        raise HTTPException(status_code=422, detail="price must be >= 0")
    quantized_fees = None
    if fees is not None:
        quantized_fees = quantize_money(fees, "fees", max_abs=MONEY_MAX_ABS_10_2)
        if quantized_fees < 0:
            raise HTTPException(status_code=422, detail="fees must be >= 0")
    return {
        "shares": quantized_shares,
        "price": quantized_price,
        "fees": quantized_fees,
        "split_factor": None,
    }


# The answer to an edit or a delete of a row a brokerage link keeps (2026-12-18 portfolio
# positions spec §6.6).
LINKED_ROW = "This row is kept up to date from a linked account; change it on Positions."


def _ledger_query(
    owner_filter: ColumnElement[bool] | None, *, with_sync: bool = False
) -> Select[tuple[PositionTransaction]]:
    """The ledger in replay order, (sort_index, id), scoped by `owner_filter` — ONE builder
    for the list GET and the reorder PUT, so "the rows the page shows" and "the rows the
    reorder must be sent" can never be two different filters.

    The rows a brokerage link keeps (source='sync') are left out unless `with_sync`: the ledger
    is what was typed, and linked holdings live on Positions (2026-12-18 portfolio positions
    spec §6.6). Only the reorder's renumbering of the whole ledger asks for them."""
    query = select(PositionTransaction).order_by(
        PositionTransaction.sort_index, PositionTransaction.id
    )
    if not with_sync:
        query = query.where(PositionTransaction.source != "sync")
    if owner_filter is not None:
        query = query.join(
            PortfolioAccount, PortfolioAccount.id == PositionTransaction.portfolio_account_id
        ).where(owner_filter)
    return query


@router.get("/transactions", response_model=list[TransactionOut])
async def list_transactions(
    security_id: int | None = None,
    owner: OwnerQuery = None,
    db: AsyncSession = Depends(get_db),
) -> list[PositionTransaction]:
    query = _ledger_query(_owner_filter(owner))
    if security_id is not None:
        query = query.where(PositionTransaction.security_id == security_id)
    return list((await db.execute(query)).scalars())


@router.put("/transactions/order", response_model=TransactionOrderOut)
async def reorder_transactions(
    body: OrderIn,
    response: Response,
    owner: OwnerQuery = None,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> TransactionOrderOut:
    """Change the REPLAY order (2026-09-23 drag-to-reorder spec §3.2). `ids` is every row
    `GET /transactions?owner=` returns, in its new order. The visible rows take the slots
    the visible rows already hold, hidden rows keep theirs, and the whole ledger is
    renumbered 10, 20, … (only rows whose number moves are written). Both orders are
    folded, and every position whose figures changed is reported, so the page can say what
    the move did to cost basis and gains.

    A scope never splits a holding: a position is keyed by an account label, and a label
    belongs to one owner (or joint), so each position is wholly visible or wholly hidden.

    Change-logged since 2026-09-25 (polish spec §6.1): one update per renumbered row. The
    ledger's CRUD is logged now too, and undo replays whole-row images, so an UNLOGGED reorder
    would let an older edit's Undo write that row's old sort_index back and silently move it;
    logged, that Undo meets the overlap refusal instead. The client's own Undo still re-sends
    the previous order through this route.

    Accepted: undoing a reorder puts back the renumbered rows' old numbers and nothing else, so
    a row APPENDED since keeps the number it was given after the reorder's max — and where the
    old numbers ran higher (a ledger's first renumbering), it lands mid-ledger. Rare in
    practice: once renumbered the ledger is contiguous (10, 20, …), and an append then sorts
    after any number an Undo can restore.

    Serialized per ledger (decision 16): the order lock is the first statement, so two tabs'
    replay orders never blend into one neither sent — the later request wins whole, with fresh
    before-images.

    Declared before the /transactions/{txn_id} routes so a later PUT on that path can never
    shadow it."""
    owner_filter = _owner_filter(owner)  # 422 on a garbage owner before anything is read
    await db.execute(order_lock(PositionTransaction))
    # The whole ledger is renumbered, the rows a link keeps included: they keep their slots
    # exactly as rows an owner scope hides do (2026-12-18 portfolio positions spec §6.6).
    ledger = list((await db.execute(_ledger_query(None, with_sync=True))).scalars())
    visible = list((await db.execute(_ledger_query(owner_filter))).scalars())
    visible_ids = [txn.id for txn in visible]
    check_permutation(visible_ids, body.ids, stale_detail=STALE_TRANSACTIONS)
    if body.ids == visible_ids:
        return TransactionOrderOut(
            transactions=[TransactionOut.model_validate(txn) for txn in visible],
            changed_positions=[],
        )
    tickers = {
        security_id: ticker
        for security_id, ticker in await db.execute(select(Security.id, Security.ticker))
    }
    by_id = {txn.id: txn for txn in ledger}
    before = fold_transactions(ledger)  # folded BEFORE renumber touches a row
    new_order = subset_in_slots([txn.id for txn in ledger], body.ids)
    renumbered = renumber(
        [by_id[txn_id] for txn_id in new_order],
        "sort_index",
        start=SORT_INDEX_STEP,
        step=SORT_INDEX_STEP,
    )
    changed = position_changes(before, fold_transactions(ledger), tickers)
    for txn, old, _new in renumbered:
        if txn.source == "sync":
            # A link's row is renumbered with the ledger but never change-logged, like every
            # other write to it (positions spec §6.6): an Undo of this batch could otherwise put
            # a stale image over the row the link has rewritten since, or `sync` back on a row
            # released since. No unique index holds sort_index, so the typed rows' old numbers
            # coming back beside it can only tie, and a tie replays by id.
            continue
        # renumber set sort_index and nothing else, so the row's image with its OLD number is
        # exactly what the row held — no need to image the whole ledger up front.
        batch.record_update(txn, {**row_image(txn), "sort_index": old})
    moved = moved_ids(visible_ids, body.ids)
    if len(moved) == 1:
        mover = by_id[moved[0]]
        batch.label = f"Moved {_txn_name(tickers[mover.security_id], mover)}"
    else:
        batch.label = f"Reordered {len(moved)} transactions"
    response.headers.update(batch_header(await batch.commit()))
    return TransactionOrderOut(
        transactions=[TransactionOut.model_validate(by_id[txn_id]) for txn_id in body.ids],
        changed_positions=changed,
    )


@router.post("/transactions", response_model=TransactionOut, status_code=201)
async def create_transaction(
    body: TransactionCreate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> PositionTransaction:
    security = await db.get(Security, body.security_id)
    if security is None:
        raise HTTPException(status_code=422, detail=f"unknown security_id: {body.security_id}")
    fields = _validated_txn_fields(body.type, body.shares, body.price, body.fees, body.split_factor)
    if body.txn_date is not None:
        require_reasonable_date(body.txn_date, "txn_date")
    label = _validated_account(body.account)
    # The append position, under the ledger's lock (decision 16): a reorder in flight
    # commits before the max is read, so this row never lands on a number it is writing.
    await db.execute(order_lock(PositionTransaction))
    sort_index = (await db.execute(next_sort_index())).scalar_one()
    # Resolve only after every 422 above: get-or-create flushes, and a label minted for a
    # request that then fails validation would be a row nobody asked for.
    account = await _resolve_account(db, batch, label)
    # UI rows fold chronologically LAST (locked decision) until the user drags them
    # elsewhere (PUT /transactions/order). A later import appends its new sheet rows after
    # the ledger's max the same way — import_key, not sort_index, is the importer's identity.
    txn = PositionTransaction(
        security_id=body.security_id,
        # The ROW, not the id: the response serializes `account` off this relationship.
        portfolio_account=account,
        type=body.type,
        txn_date=body.txn_date,
        sort_index=sort_index,
        source="ui",
        notes=body.notes,
        **fields,
    )
    db.add(txn)
    await db.flush()
    batch.record_insert(txn)
    batch.label = f"Added {_txn_name(security.ticker, txn)}"
    response.headers.update(batch_header(await batch.commit()))
    return txn


async def _get_transaction(db: AsyncSession, txn_id: int) -> PositionTransaction:
    """A ledger row the reader may change. A row a brokerage link keeps answers 409 before
    anything is written: the next read would put it back (2026-12-18 portfolio positions spec
    §6.6)."""
    txn = await db.get(PositionTransaction, txn_id)
    if txn is None:
        raise HTTPException(status_code=404, detail="transaction not found")
    if txn.source == "sync":
        raise HTTPException(status_code=409, detail=LINKED_ROW)
    return txn


@router.patch("/transactions/{txn_id}", response_model=TransactionOut)
async def update_transaction(
    txn_id: int,
    body: TransactionUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> PositionTransaction:
    txn = await _get_transaction(db, txn_id)
    provided = body.model_dump(exclude_unset=True)
    # Validate the MERGED row so a type flip can't leave an inconsistent shape. An explicit
    # null on the NOT NULL type column reads as a no-op request (update_security posture).
    merged_type = provided.get("type") or txn.type
    merged = _validated_txn_fields(
        merged_type,
        provided.get("shares", txn.shares),
        provided.get("price", txn.price),
        provided.get("fees", txn.fees),
        provided.get("split_factor", txn.split_factor),
    )
    if "account" in provided:
        if provided["account"] is None:
            raise HTTPException(status_code=422, detail="account cannot be null")
        provided["account"] = _validated_account(provided["account"])
    if "txn_date" in provided and provided["txn_date"] is not None:
        require_reasonable_date(provided["txn_date"], "txn_date")
    # Resolve after the last raise and before the first mutation: get-or-create flushes,
    # and a flush of a half-mutated row is exactly what the rule below forbids.
    new_account = (
        await _resolve_account(db, batch, provided["account"]) if "account" in provided else None
    )
    before = row_image(txn)
    # Every raise is behind us — mutate only now, or a 422 halfway through a multi-field
    # PATCH would leave part of the row dirty for the next autoflush.
    if new_account is not None:
        txn.portfolio_account = new_account
    if "txn_date" in provided:
        txn.txn_date = provided["txn_date"]
    if "notes" in provided:
        txn.notes = provided["notes"]
    txn.type = merged_type
    txn.shares = merged["shares"]
    txn.price = merged["price"]
    txn.fees = merged["fees"]
    txn.split_factor = merged["split_factor"]
    # source/sort_index/import_key are ownership metadata — never PATCHable (the replay
    # order moves only through PUT /transactions/order). Edits to source='import' rows are
    # legal but the next re-import reverts them (sheet wins).
    # The relationship moves portfolio_account_id only at a flush: image after one.
    await db.flush()
    batch.record_update(txn, before)
    batch.label = f"Edited {_txn_name((await _get_security(db, txn.security_id)).ticker, txn)}"
    response.headers.update(batch_header(await batch.commit()))
    return txn


@router.delete("/transactions/{txn_id}", status_code=204)
async def delete_transaction(
    txn_id: int,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Response:
    """Imaged, so an Undo puts the row back with its id and sort_index — in its old place in
    the replay order, not at the ledger's end."""
    txn = await _get_transaction(db, txn_id)
    # Import-owned rows resurrect on the next re-import — appended at the ledger's end,
    # matched by import_key — documented.
    ticker = (await _get_security(db, txn.security_id)).ticker
    batch.record_delete(txn)
    batch.label = f"Deleted {_txn_name(ticker, txn)}"
    await db.delete(txn)
    batch_id = await batch.commit()
    return Response(status_code=204, headers=batch_header(batch_id))


@router.get("/dividends", response_model=list[DividendOut])
async def list_dividends(
    security_id: int | None = None,
    owner: OwnerQuery = None,
    db: AsyncSession = Depends(get_db),
) -> list[DividendPayment]:
    query = select(DividendPayment).order_by(
        DividendPayment.pay_date.desc(), DividendPayment.id.desc()
    )
    if security_id is not None:
        query = query.where(DividendPayment.security_id == security_id)
    owner_filter = _owner_filter(owner)
    if owner_filter is not None:
        # Inner join: a dividend with no portfolio account is unattributed and stays
        # household-only (load_portfolio's rule, so the list and the analytics agree).
        query = query.join(
            PortfolioAccount, PortfolioAccount.id == DividendPayment.portfolio_account_id
        ).where(owner_filter)
    return list((await db.execute(query)).scalars())


def _validated_dividend_amount(amount: Decimal) -> Decimal:
    quantized = quantize_money(amount, "amount", max_abs=MONEY_MAX_ABS_12_2)
    if quantized <= 0:
        raise HTTPException(status_code=422, detail="amount must be positive")
    return quantized


@router.post("/dividends", response_model=DividendOut, status_code=201)
async def create_dividend(
    body: DividendCreate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> DividendPayment:
    security = await db.get(Security, body.security_id)
    if security is None:
        raise HTTPException(status_code=422, detail=f"unknown security_id: {body.security_id}")
    require_reasonable_date(body.pay_date, "pay_date")
    amount = _validated_dividend_amount(body.amount)
    # Blank/whitespace collapse to None — never persist '' as a second spelling of "no
    # account" (Task 9 review I1), and never mint a portfolio_accounts row for it.
    label = (body.account or "").strip() or None
    account = None if label is None else await _resolve_account(db, batch, label)
    dividend = DividendPayment(
        security_id=body.security_id,
        portfolio_account=account,
        pay_date=body.pay_date,
        amount=amount,
        notes=body.notes,
    )
    db.add(dividend)
    await db.flush()
    batch.record_insert(dividend)
    batch.label = f"Added {security.ticker} dividend of {long_day(dividend.pay_date)}"
    response.headers.update(batch_header(await batch.commit()))
    return dividend


async def _get_dividend(db: AsyncSession, dividend_id: int) -> DividendPayment:
    dividend = await db.get(DividendPayment, dividend_id)
    if dividend is None:
        raise HTTPException(status_code=404, detail="dividend not found")
    return dividend


@router.patch("/dividends/{dividend_id}", response_model=DividendOut)
async def update_dividend(
    dividend_id: int,
    body: DividendUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> DividendPayment:
    """Accepted (spec §6.1, the security-refresh class): the refresh's ingest owns source='auto'
    rows inside its window and rewrites them unlogged, so undoing an edit of an auto dividend
    writes the edit's before-image over whatever the ingest wrote since — until the next
    refresh writes it again. The overlap refusal cannot see the ingest."""
    dividend = await _get_dividend(db, dividend_id)
    provided = body.model_dump(exclude_unset=True)
    # Validate EVERY field before touching the ORM object (update_security posture): a 422
    # raised halfway through would leave part of the row dirty for the next autoflush.
    validated: dict[str, object] = dict(provided)
    for field_name in ("amount", "pay_date"):
        if field_name in provided and provided[field_name] is None:
            raise HTTPException(status_code=422, detail=f"{field_name} cannot be null")
    if "amount" in provided:
        validated["amount"] = _validated_dividend_amount(provided["amount"])
    if "pay_date" in provided:
        validated["pay_date"] = require_reasonable_date(provided["pay_date"], "pay_date")
    account_change = False
    new_account = None
    if "account" in provided:
        validated.pop("account")  # not a column any more — it is the relationship below
        account_change = True
        label = (provided["account"] or "").strip() or None
        new_account = None if label is None else await _resolve_account(db, batch, label)
    before = row_image(dividend)
    for field_name, value in validated.items():
        setattr(dividend, field_name, value)
    if account_change:
        dividend.portfolio_account = new_account
    # The relationship moves portfolio_account_id only at a flush: image after one.
    await db.flush()
    batch.record_update(dividend, before)
    ticker = (await _get_security(db, dividend.security_id)).ticker
    batch.label = f"Edited {ticker} dividend of {long_day(dividend.pay_date)}"
    response.headers.update(batch_header(await batch.commit()))
    return dividend


@router.delete("/dividends/{dividend_id}", status_code=204)
async def delete_dividend(
    dividend_id: int,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Response:
    """Imaged, so an Undo restores the row as it was. Accepted (spec §6.1): once a refresh has
    written the same auto dividend again, that Undo refuses (REPLAY_REFUSAL) — the auto-event
    key is taken."""
    dividend = await _get_dividend(db, dividend_id)
    ticker = (await _get_security(db, dividend.security_id)).ticker
    batch.record_delete(dividend)
    batch.label = f"Deleted {ticker} dividend of {long_day(dividend.pay_date)}"
    await db.delete(dividend)
    batch_id = await batch.commit()
    return Response(status_code=204, headers=batch_header(batch_id))


@router.get("/dividend-events", response_model=list[DividendEventOut])
async def list_dividend_events(db: AsyncSession = Depends(get_db)) -> list[SecurityDividendEvent]:
    """The performance chart's OLDER-era ex-dividend markers — read-only, whole table,
    written only by services.dividend_events (2026-08-28 spec). These are annotations, not
    money: a marker carries a per-share amount because the imported book is dateless and
    the shares held on an old ex-date are unknowable. The ledger and the annotations never
    describe the same event — enforced by exclusion at write time, not by window arithmetic
    (an event dividend_payments carries with source='auto' is never annotated), so a marker
    here and a row in /portfolio/dividends are always two different events.

    NO `owner` query param, deliberately: the performance surface is whole-household by
    design (the weekly value series these annotate has no owner split), and a marker is a
    fact about a SECURITY, not about anyone's account. Ordered (ex_date, security_id) so
    the chart can walk it without sorting."""
    return list(
        (
            await db.execute(
                select(SecurityDividendEvent).order_by(
                    SecurityDividendEvent.ex_date, SecurityDividendEvent.security_id
                )
            )
        ).scalars()
    )


@router.get("/holdings", response_model=HoldingsOut)
async def holdings(owner: OwnerQuery = None, db: AsyncSession = Depends(get_db)) -> HoldingsOut:
    securities, txns, latest, last_two, dividends = await load_portfolio(
        db, owner_filter=_owner_filter(owner)
    )
    positions = fold_transactions(txns)
    rows = build_holdings(
        positions, securities, latest, last_two, dividends, today=clock.product_today()
    )

    total_mv = sum((h.market_value for h in rows if h.market_value is not None), Decimal("0"))
    total_cost = sum((h.cost_basis for h in rows), Decimal("0"))
    day_rows = [h for h in rows if h.day_change_amount is not None]
    day_amount = (
        sum((h.day_change_amount for h in day_rows), Decimal("0")).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )
        if day_rows
        else None
    )
    day_pct = None
    if day_amount is not None:
        # Denominator = yesterday's value of the rows that HAVE day data — using all
        # priced MV understated the header pct 3x when only part of the book carried
        # a prior bar (Task 10 review I2). Can still zero out when long/short prior
        # values cancel — guard stays.
        day_basis = sum((h.market_value for h in day_rows), Decimal("0"))
        if day_basis - day_amount != 0:
            day_pct = quantize_pct(day_amount / (day_basis - day_amount))
    priced_cost = sum((h.cost_basis for h in rows if h.market_value is not None), Decimal("0"))
    unrealized_total = total_mv - priced_cost
    out_rows = [
        HoldingOut(
            security_id=h.security.id,
            ticker=h.security.ticker,
            name=h.security.name,
            industry=h.security.industry,
            holding_type=h.security.holding_type,
            is_manual_priced=h.security.is_manual_priced,
            shares=h.shares,
            avg_cost=h.avg_cost,
            cost_basis=h.cost_basis,
            price=h.price,
            quoted_at=h.quoted_at,
            price_source=h.price_source,
            day_change_pct=h.day_change_pct,
            day_change_amount=h.day_change_amount,
            market_value=h.market_value,
            weight_pct=(
                quantize_pct(h.market_value / total_mv)
                if h.market_value is not None and total_mv > 0
                else None
            ),
            unrealized_gl=h.unrealized_gl,
            unrealized_gl_pct=h.unrealized_gl_pct,
            realized_gl=h.realized_gl,
            dividends_collected=h.dividends_collected,
            annual_dividend=h.security.annual_dividend,
            annual_income=h.annual_income,
            yield_pct=h.yield_pct,
            yoc_pct=h.yoc_pct,
            xirr_pct=h.xirr_pct,
            accounts=h.accounts,
            warnings=h.warnings,
        )
        for h in rows
    ]
    all_realized = sum((p.realized_gl for p in positions.values()), Decimal("0"))
    all_dividends = sum((d.amount for d in dividends), Decimal("0"))
    totals = HoldingsTotals(
        market_value=total_mv.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        cost_basis=total_cost.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        unrealized_gl=unrealized_total.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        unrealized_gl_pct=quantize_pct(unrealized_total / priced_cost) if priced_cost > 0 else None,
        day_change_amount=day_amount,
        day_change_pct=day_pct,
        realized_gl=all_realized.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        dividends_collected=all_dividends.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        annual_income=sum(
            (h.annual_income for h in rows if h.annual_income is not None), Decimal("0")
        ).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        unpriced_count=sum(1 for h in rows if h.market_value is None),
    )
    quote_times = [h.quoted_at for h in rows if h.quoted_at is not None]
    return HoldingsOut(
        # Two clocks on purpose: as_of (oldest) drives staleness, latest_quote_at
        # (newest) dates the live chart ping — see HoldingsOut.
        as_of=min(quote_times, default=None),
        latest_quote_at=max(quote_times, default=None),
        totals=totals,
        holdings=out_rows,
    )


@router.get("/allocation", response_model=AllocationOut)
async def allocation_view(
    by: AllocationDimension = "industry",
    owner: OwnerQuery = None,
    db: AsyncSession = Depends(get_db),
) -> AllocationOut:
    securities, txns, latest, _bars, _dividends = await load_portfolio(
        db, with_last_two_bars=False, with_dividends=False, owner_filter=_owner_filter(owner)
    )
    return build_allocation(
        fold_transactions(txns), securities, latest, by, owner, await load_targets(db, by, owner)
    )


@router.get("/classifications", response_model=list[ClassificationOut])
async def allocation_classifications(db: AsyncSession = Depends(get_db)) -> list[ClassificationOut]:
    securities = (await db.execute(select(Security).order_by(Security.ticker))).scalars()
    return [classification(security) for security in securities]


@router.patch("/securities/{security_id}/classification", response_model=ClassificationOut)
async def update_classification(
    security_id: int,
    body: ClassificationUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> ClassificationOut:
    security = await _get_security(db, security_id)
    if body.industry:
        if security.holding_type in {"etf", "mutual_fund"}:
            raise HTTPException(
                422, "Fund industry is unavailable until constituent data is loaded"
            )
        if body.industry.lower() in WRAPPERS:
            raise HTTPException(422, "A holding type is not an industry")
    before = row_image(security)
    # The editor submits a full classification receipt. Deliberate unknowns are stored.
    security.asset_class = body.asset_class
    security.allocation_industry = body.industry
    security.geography = body.geography
    security.classification_note = body.note
    security.classification_source = "manual"
    security.classification_reviewed_at = datetime.now(UTC)
    await db.flush()
    batch.label = f"Reviewed {security.ticker} allocation classification"
    batch.record_update(security, before)
    batch_id = await batch.commit()
    if batch_id:
        response.headers[CHANGE_BATCH_HEADER] = str(batch_id)
    return classification(security)


@router.put("/allocation/targets", response_model=AllocationTargetSetOut)
async def save_allocation_targets(
    body: AllocationTargetSave,
    response: Response,
    by: AllocationDimension = "asset_class",
    owner: OwnerQuery = None,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> AllocationTargetSet:
    _owner_filter(owner)  # validate before any write
    key = scope_key(owner)
    if key.startswith("person:") and await db.get(Person, int(key.split(":")[1])) is None:
        raise HTTPException(422, "The selected owner no longer exists")
    allowed = {"asset_class": ASSET_LABELS, "geography": GEO_LABELS, "type": TYPE_LABELS}.get(by)
    for target in body.targets:
        if allowed is not None and target.key not in allowed and target.key != UNKNOWN:
            raise HTTPException(422, f"Unknown {by} target category: {target.key}")
        if by == "industry" and target.key.lower() in WRAPPERS:
            raise HTTPException(422, "A holding type is not an industry target")
    # Serialize first saves too: SELECT FOR UPDATE alone cannot lock a missing row.
    await db.execute(
        text("SELECT pg_advisory_xact_lock(hashtext(:key))"),
        {
            "key": f"allocation-target:{key}:{by}",
        },
    )
    plans = await load_targets(db, by, owner)
    existing = next((row for row in plans if row.state == body.state), None)
    before = row_image(existing) if existing is not None else None
    if existing is None:
        existing = AllocationTargetSet(scope_key=key, dimension=by, state=body.state)
        db.add(existing)
    existing.targets = [target.model_dump(mode="json") for target in body.targets]
    existing.updated_at = datetime.now(UTC)
    await db.flush()
    verb = "Activated" if body.state == "active" else "Saved draft"
    batch.label = f"{verb} {by.replace('_', ' ')} targets ({key})"
    if before is None:
        batch.record_insert(existing)
    else:
        batch.record_update(existing, before)
    if body.state == "active":
        for draft in plans:
            if draft.state == "draft":
                batch.record_delete(draft)
                await db.delete(draft)
    batch_id = await batch.commit()
    if batch_id:
        response.headers[CHANGE_BATCH_HEADER] = str(batch_id)
    return existing


@router.get("/employer-exposure", response_model=EmployerExposureOut)
async def employer_exposure(
    owner: OwnerQuery = None,
    db: AsyncSession = Depends(get_db),
) -> EmployerExposureOut:
    from app.api.espp import _espp_quote
    from app.models.comp import RsuGrant
    from app.services import rsu_vesting
    from app.services.vest_exceptions import load_vest_exceptions

    today = clock.product_today()
    securities, txns, latest, _, _ = await load_portfolio(
        db, with_last_two_bars=False, with_dividends=False, owner_filter=_owner_filter(owner)
    )
    positions = fold_transactions(txns)
    priced = build_allocation(positions, securities, latest, "type", owner)
    ticker, quote, quoted_at = await _espp_quote(db)
    employer_ids = {sec.id for sec in securities.values() if sec.ticker == ticker}
    held = sum(
        (pos.shares for pos in positions.values() if pos.security_id in employer_ids), Decimal("0")
    )
    held_value = money(held * quote) if quote is not None else None
    warnings = []
    if ticker is None:
        warnings.append("Set an employer ticker in Settings to identify held employer shares.")
    elif quote is None:
        warnings.append(f"No current quote for {ticker}; employer share values are unavailable.")
    unvested = 0
    # The company's moved vest days, loaded once: a tranche moved across `today` changes the count.
    exceptions = await load_vest_exceptions(db)
    for grant in (await db.execute(select(RsuGrant))).scalars():
        try:
            unvested += sum(
                shares for day, shares in rsu_vesting.schedule(grant, exceptions) if day > today
            )
        except (ValueError, OverflowError):
            warnings.append(f"Grant {grant.label} has an invalid schedule and is excluded.")
    return EmployerExposureOut(
        ticker=ticker,
        scope_key=scope_key(owner),
        as_of=today,
        quoted_at=quoted_at,
        held_shares=held,
        held_value=held_value,
        held_weight_pct=quantize_pct(held_value / priced.total_market_value)
        if held_value is not None and priced.total_market_value > 0
        else None,
        priced_portfolio_value=priced.total_market_value,
        unvested_shares=unvested,
        unvested_value=money(unvested * quote) if quote is not None else None,
        warnings=warnings,
    )


@router.get("/history", response_model=PortfolioHistoryOut)
async def value_history(db: AsyncSession = Depends(get_db)) -> PortfolioHistoryOut:
    """The imported weekly series behind the performance chart — empty arrays (not 404)
    until a workbook carrying the Portfolio sheet's value-history columns is imported.
    The benchmark leg is derived HERE, at read time: a stored column would go stale the
    moment a re-import overrides history rows (apply_portfolio_history's contract), and
    ~190 multiply-adds are free per request (2026-08-24 spec §2)."""
    rows = (
        (
            await db.execute(
                select(PortfolioValueHistory).order_by(PortfolioValueHistory.snapshot_date)
            )
        )
        .scalars()
        .all()
    )
    snapshot_dates = [row.snapshot_date for row in rows]
    closes = await baseline_closes_for(db, snapshot_dates)
    return PortfolioHistoryOut(
        dates=snapshot_dates,
        market_value=[row.market_value for row in rows],
        cost_basis=[row.cost_basis for row in rows],
        sp500=[row.sp500_value for row in rows],
        benchmark=contribution_benchmark(
            [(row.snapshot_date, row.market_value, row.cost_basis) for row in rows], closes
        ),
    )


@router.get("/realized", response_model=RealizedOut)
async def realized(owner: OwnerQuery = None, db: AsyncSession = Depends(get_db)) -> RealizedOut:
    securities, txns, _latest, _bars, _dividends = await load_portfolio(
        db, with_last_two_bars=False, with_dividends=False, owner_filter=_owner_filter(owner)
    )
    positions = fold_transactions(txns)
    per_security: dict[int, Decimal] = {}
    for pos in positions.values():
        per_security[pos.security_id] = (
            per_security.get(pos.security_id, Decimal("0")) + pos.realized_gl
        )
    rows = [
        RealizedRow(
            security_id=sec_id,
            ticker=securities[sec_id].ticker,
            name=securities[sec_id].name,
            realized_gl=value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        )
        for sec_id, value in sorted(
            per_security.items(),
            key=lambda kv: (kv[1], securities[kv[0]].ticker if kv[0] in securities else ""),
        )
        if value != 0 and sec_id in securities
    ]
    total = sum((v for v in per_security.values()), Decimal("0"))
    return RealizedOut(total=total.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), rows=rows)
