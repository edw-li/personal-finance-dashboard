"""Portfolio › Manage › Positions over HTTP (2026-12-18 portfolio positions spec §8).

Every route sits behind the session. The list reads; an edit or a removal runs under the sync's
one-read-at-a-time lock (409 `sync_busy` while a read runs), because both apply a link's reading
and a read in flight would apply it too. A refusal is 422 with a sentence for the reader.

Not change-logged (tests/test_changelog_pin.py names these routes EXEMPT): a linked holding's
figures and settings are a link's settings, kept in tables the export leaves out, like the
connection routes' (api/connections.py). What they lead the link to write to the ledger is a
read's write, undone by the link's own way back (spec §7.4), not by the Activity card.
"""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.portfolio import OwnerQuery, _owner_filter
from app.database import get_db
from app.schemas.positions import PositionPatch, PositionRowOut, PositionsOut
from app.services import clock
from app.services.connections import sync
from app.services.connections.mapping import NotFound, Refused
from app.services.connections.position_view import (
    edit_position,
    load_positions,
    position_row,
    remove_position,
)

router = APIRouter(
    prefix="/portfolio/positions", tags=["portfolio"], dependencies=[Depends(get_current_user)]
)

# Ids are 32-bit in the database: a larger one in a path is no position, not a server error.
RowId = Annotated[int, Path(ge=1, le=2_147_483_647)]
UNKNOWN_POSITION = "There is no such position."
BUSY = str(sync.SyncBusy())


def _busy() -> HTTPException:
    return HTTPException(status_code=409, detail={"code": "sync_busy", "message": BUSY})


@router.get("", response_model=PositionsOut)
async def list_positions(
    owner: OwnerQuery = None, db: AsyncSession = Depends(get_db)
) -> PositionsOut:
    """Every holding in the owner scope, grouped by Portfolio account (§8.1). `owner` means what
    it means on GET /portfolio/transactions: the same clause scopes both."""
    return await load_positions(
        db, owner=_owner_filter(owner), today=clock.product_today(), now=datetime.now(UTC)
    )


@router.patch("/{position_id}", response_model=PositionRowOut)
async def patch_position(
    position_id: RowId, body: PositionPatch, db: AsyncSession = Depends(get_db)
) -> PositionRowOut:
    """A linked holding's figures and settings (§8.2), applied at once; answers its row."""
    today, now = clock.product_today(), datetime.now(UTC)
    try:
        async with sync.exclusive():
            await edit_position(db, position_id, body, today=today, now=now)
            await db.commit()
    except sync.SyncBusy:
        raise _busy() from None
    except NotFound:
        raise HTTPException(status_code=404, detail=UNKNOWN_POSITION) from None
    except Refused as exc:
        raise HTTPException(status_code=422, detail=exc.message) from None
    return await position_row(db, position_id, today=today, now=now)


@router.delete("/{position_id}", status_code=204)
async def delete_position(position_id: RowId, db: AsyncSession = Depends(get_db)) -> Response:
    """Remove at once a holding the brokerage no longer lists (§8.3)."""
    try:
        async with sync.exclusive():
            await remove_position(db, position_id, now=datetime.now(UTC))
            await db.commit()
    except sync.SyncBusy:
        raise _busy() from None
    except NotFound:
        raise HTTPException(status_code=404, detail=UNKNOWN_POSITION) from None
    except Refused as exc:
        raise HTTPException(status_code=422, detail=exc.message) from None
    return Response(status_code=204)
