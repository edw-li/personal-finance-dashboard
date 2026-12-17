"""The Connections page's Spending card over HTTP (2026-12-17 spending from transactions spec
§9.1-§9.3, §9.6): which linked accounts count as spending, how Plaid's categories become the
reader's, the reader's rules, and how the transactions compare with what was entered.

Mounted on the phase 1 router's prefix, behind the same session. A refusal the page acts on is
`{"detail": {"code", "message"}}` (spending_validate.coded, the phase 1 shape); the codes of
the (target, category, person) triple and of a rule's pattern are spending_validate's, shared
with the transactions routes.

Not change-logged, as the phase 1 connections routes are not (tests/test_changelog_pin.py
lists the money-bearing routers): the switch, the category list and the rules are this
server's settings, kept in tables the export leaves out, and none of these routes writes a
dashboard figure. The only book writes they lead to, the job's recording of a month, go
through the recorder's own ChangeBatch.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.database import get_db
from app.models import SpendingCategoryMap, SpendingRule
from app.schemas.spending_feed import (
    CategoryMapIn,
    CategoryMapRowOut,
    SpendingAccountIn,
    SpendingCardOut,
    SpendingCompareOut,
    SpendingFeedAccountOut,
    SpendingRuleIn,
    SpendingRuleOut,
)
from app.services import clock
from app.services.connections import spending_card
from app.services.connections.feed_accounts import set_counts
from app.services.connections.spending_validate import check_target, coded, save_rule

router = APIRouter(
    prefix="/connections", tags=["connections"], dependencies=[Depends(get_current_user)]
)

# Ids are 32-bit in the database: a larger one in a path is no row, not a server error.
RowId = Annotated[int, Path(ge=1, le=2_147_483_647)]
# A Plaid detailed code fits its column; anything longer names no row.
Pfc = Annotated[str, Path(min_length=1, max_length=96)]
COMPARE_MONTHS_MAX = 24

UNKNOWN_ACCOUNT = "There is no such linked account whose transactions are read."
UNKNOWN_CODE = "Plaid's category list has no such entry."


@router.get("/spending", response_model=SpendingCardOut)
async def get_spending(db: AsyncSession = Depends(get_db)) -> SpendingCardOut:
    return await spending_card.load_card(db)


@router.put("/spending/accounts/{connection_account_id}", response_model=SpendingFeedAccountOut)
async def put_spending_account(
    connection_account_id: RowId, body: SpendingAccountIn, db: AsyncSession = Depends(get_db)
) -> SpendingFeedAccountOut:
    """Whether an account's transactions count as spending; null takes it back to its type's
    default. Only an account the card lists (a Plaid account of a live login of this
    environment) can be switched."""
    if await spending_card.account_answer(db, connection_account_id) is None:
        raise coded(404, "account_unknown", UNKNOWN_ACCOUNT)
    await set_counts(db, connection_account_id, body.counts)
    await db.commit()
    answer = await spending_card.account_answer(db, connection_account_id)
    assert answer is not None
    return answer


@router.put("/spending/category-map/{pfc}", response_model=CategoryMapRowOut)
async def put_category_map(
    pfc: Pfc, body: CategoryMapIn, db: AsyncSession = Depends(get_db)
) -> CategoryMapRowOut:
    """Where transactions with this code go, now the reader's own choice even when it is the
    suggestion (the card stops calling it suggested). Null asks the reader each time."""
    row = await db.get(SpendingCategoryMap, pfc, populate_existing=True)
    if row is None:
        raise coded(404, "pfc_unknown", UNKNOWN_CODE)
    await check_target(db, body.target, body.category_id, None, allow_null_target=True)
    row.target = body.target
    row.category_id = body.category_id
    row.chosen_by = "you"
    await db.commit()
    return await spending_card.map_row_answer(db, row)


@router.post("/spending/rules", response_model=SpendingRuleOut)
async def post_rule(body: SpendingRuleIn, db: AsyncSession = Depends(get_db)) -> SpendingRuleOut:
    """Create a rule, or replace the one with the same match and pattern in place."""
    rule = await save_rule(
        db,
        match=body.match,
        pattern=body.pattern,
        label=body.label,
        # Null reaches check_target, which refuses it with its own code (target_required).
        target=body.target,  # type: ignore[arg-type]
        category_id=body.category_id,
        person_id=body.person_id,
    )
    await db.commit()
    return await spending_card.rule_answer(db, rule)


@router.delete("/spending/rules/{rule_id}", status_code=204)
async def delete_rule(rule_id: RowId, db: AsyncSession = Depends(get_db)) -> Response:
    """Gone either way: removing a rule that is already gone is no refusal, as phase 1's rule
    delete."""
    await db.execute(delete(SpendingRule).where(SpendingRule.id == rule_id))
    await db.commit()
    return Response(status_code=204)


@router.get("/spending/compare", response_model=SpendingCompareOut)
async def get_compare(
    months: Annotated[int, Query(ge=1, le=COMPARE_MONTHS_MAX)] = 6,
    db: AsyncSession = Depends(get_db),
) -> SpendingCompareOut:
    return await spending_card.load_compare(db, months, today=clock.product_today())
