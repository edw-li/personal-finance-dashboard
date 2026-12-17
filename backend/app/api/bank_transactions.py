"""Bank transactions over HTTP (2026-12-17 spending from transactions spec §9.4, §9.5): the
list with each row's placement, the reader's decision on one (and the rule `remember` makes),
transactions added by hand, and a month's spending proposal for the Monthly update.

Every route sits behind the session, on phase 1's `/connections` prefix. A refusal the page
acts on is `{"detail": {"code", "message"}}` (spending_validate.coded); a malformed request is
FastAPI's own 422.

Not change-logged, like the phase 1 connections routes: a decision, a rule and a hand-added
transaction live in tables the export leaves out, not in book data an Undo would restore. The
only book writes they lead to are the recorder's, through its own ChangeBatch. Nothing about a
transaction is logged (spec §3.5).
"""

from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.connections import MONTH_MAX, MONTH_MIN, RowId
from app.api.deps import get_current_user
from app.database import get_db
from app.models import BankTransaction
from app.schemas.bank_transactions import (
    BankTransactionOut,
    BankTransactionsPageOut,
    HandTransactionIn,
    MonthSpendingOut,
    PersonValueOut,
    PlaceIn,
    PlaceOut,
    ProposalLineOut,
    ProposalTakeHomeOut,
    SpendingSummaryOut,
)
from app.services import clock
from app.services.connections import transaction_list
from app.services.connections.placing import placeable, rule_offer
from app.services.connections.spending_store import as_txn, load_context, load_spending_proposal
from app.services.connections.spending_validate import check_target, coded, save_rule
from app.services.money import require_first_of_month

router = APIRouter(
    prefix="/connections", tags=["connections"], dependencies=[Depends(get_current_user)]
)

UNKNOWN_TRANSACTION = "There is no such transaction."


def _month_in_range(month: date) -> date:
    if not MONTH_MIN <= month <= MONTH_MAX:
        raise HTTPException(status_code=422, detail="That month is outside the dashboard's range.")
    return require_first_of_month(month)


async def _transaction(db: AsyncSession, txn_id: int) -> BankTransaction:
    row = await transaction_list.find(db, txn_id)
    if row is None:
        raise HTTPException(status_code=404, detail=UNKNOWN_TRANSACTION)
    return row


async def _hand_added(db: AsyncSession, txn_id: int) -> BankTransaction:
    row = await _transaction(db, txn_id)
    if row.connection_account_id is not None:
        # The bank's record: placed, never rewritten or removed by the reader.
        raise coded(
            409, "not_yours", "This transaction came from your bank; it can only be placed."
        )
    return row


# ── The list (§9.4) ───────────────────────────────────────────────────────────────────────


@router.get("/transactions", response_model=BankTransactionsPageOut)
async def list_transactions(
    month: date | None = None,
    state: Literal["all", "unplaced", "not_counted", "counted"] = "all",
    category_id: int | None = None,
    take_home: bool = False,
    connection_account_id: int | None = None,
    q: str | None = None,
    limit: int = Query(200, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
) -> BankTransactionsPageOut:
    if month is not None:
        _month_in_range(month)
    return await transaction_list.list_page(
        db,
        await load_context(db),
        month=month,
        today=clock.product_today(),
        state=state,
        category_id=category_id,
        take_home=take_home,
        connection_account_id=connection_account_id,
        q=q,
        limit=limit,
        offset=offset,
    )


# ── The reader's decision ─────────────────────────────────────────────────────────────────


@router.patch("/transactions/{txn_id}", response_model=PlaceOut)
async def place_transaction(
    txn_id: RowId, body: PlaceIn, db: AsyncSession = Depends(get_db)
) -> PlaceOut:
    """Set or clear the reader's choice; with `remember`, also create or replace the rule the
    transaction offers, with the same target. Everything is checked before anything is
    written, so a refusal leaves nothing behind."""
    row = await _transaction(db, txn_id)
    ctx = await load_context(db)
    account_id = row.connection_account_id
    counts = True if account_id is None else ctx.counts.get(account_id, False)
    if not placeable(as_txn(row), counts=counts):
        raise coded(
            409,
            "not_placeable",
            "This transaction is left out by its account or its currency; no choice can count it.",
        )
    await check_target(db, body.target, body.category_id, body.person_id, allow_null_target=True)

    rule_id = None
    if body.remember:
        offer = rule_offer(as_txn(row))
        if body.target is None or offer is None:
            raise coded(422, "nothing_to_remember", "There is no rule to make from this choice.")
        match, pattern, label = offer
        rule = await save_rule(
            db,
            match=match,
            pattern=pattern,
            label=label,
            target=body.target,
            category_id=body.category_id,
            person_id=body.person_id,
        )
        rule_id = rule.id

    transaction_list.set_decision(row, body.target, body.category_id, body.person_id)
    await db.commit()

    ctx = await load_context(db)
    row = await _transaction(db, txn_id)
    also = (
        0
        if rule_id is None
        else await transaction_list.placed_by_rule(db, ctx, rule_id, besides=txn_id)
    )
    return PlaceOut(transaction=await transaction_list.placed_one(db, ctx, row), also_placed=also)


# ── Transactions added by hand ────────────────────────────────────────────────────────────


def _write_hand(row: BankTransaction, body: HandTransactionIn, description: str, amount) -> None:
    row.spent_on = row.posted_on = body.spent_on
    row.authorized_on = None
    row.description = description
    row.amount = amount
    transaction_list.set_decision(row, body.target, body.category_id, body.person_id)


@router.post("/transactions", response_model=BankTransactionOut, status_code=201)
async def add_transaction(
    body: HandTransactionIn, db: AsyncSession = Depends(get_db)
) -> BankTransactionOut:
    description, amount = await transaction_list.checked_hand(db, body)
    row = BankTransaction(connection_account_id=None, external_id=None, currency=None)
    _write_hand(row, body, description, amount)
    db.add(row)
    await db.commit()
    return await transaction_list.placed_one(db, await load_context(db), row)


@router.put("/transactions/{txn_id}", response_model=BankTransactionOut)
async def edit_transaction(
    txn_id: RowId, body: HandTransactionIn, db: AsyncSession = Depends(get_db)
) -> BankTransactionOut:
    row = await _hand_added(db, txn_id)
    description, amount = await transaction_list.checked_hand(db, body)
    _write_hand(row, body, description, amount)
    await db.commit()
    return await transaction_list.placed_one(db, await load_context(db), row)


@router.delete("/transactions/{txn_id}", status_code=204)
async def remove_transaction(txn_id: RowId, db: AsyncSession = Depends(get_db)) -> Response:
    row = await _hand_added(db, txn_id)
    await db.delete(row)
    await db.commit()
    return Response(status_code=204)


# ── The month's spending proposal (§9.5) ──────────────────────────────────────────────────


@router.get("/months/{month}/spending", response_model=MonthSpendingOut)
async def get_month_spending(month: date, db: AsyncSession = Depends(get_db)) -> MonthSpendingOut:
    """What the month's transactions come to beside what its books hold. Read-only: the
    Monthly update asks it after its own load. Inactive, it carries no lines and zeros, and
    still names what is stored."""
    found = await load_spending_proposal(db, _month_in_range(month))
    proposal, stored = found.proposal, found.stored
    take_home = proposal.take_home
    return MonthSpendingOut(
        month=proposal.month,
        active=proposal.active,
        recorded_automatically=found.recorded_automatically,
        recorded_on=found.recorded_on,
        ready_on=proposal.ready_on,
        lines=[
            ProposalLineOut(
                category_id=line.category_id,
                value=line.value,
                count=line.count,
                stored=stored.amounts.get(line.category_id),
            )
            for line in proposal.lines
        ],
        take_home=ProposalTakeHomeOut(
            value=take_home.value,
            count=take_home.count,
            by_person=[
                PersonValueOut(person_id=person_id, value=value)
                for person_id, value in sorted(take_home.by_person.items())
            ],
            unassigned_value=take_home.unassigned_value,
            unassigned_count=take_home.unassigned_count,
            stored=stored.take_home,
            stored_by_person=[
                PersonValueOut(person_id=person_id, value=value)
                for person_id, value in sorted(stored.take_home_by_person.items())
            ],
        ),
        summary=SpendingSummaryOut(
            transactions=proposal.transactions,
            accounts=proposal.accounts,
            unplaced=proposal.unplaced_count,
            unplaced_value=proposal.unplaced_value,
            not_counted=proposal.not_counted,
            differs=found.differs,
        ),
        waiting=proposal.waiting,
    )
