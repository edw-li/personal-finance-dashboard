"""The sync's run records and the two auto-record preferences (2026-12-17 account connections
spec §4.8, §7 step 9; 2026-12-17 spending from transactions spec §4.8).

The price refresh's pair of app_settings rows, repeated: the last run whole under
LAST_SYNC_KEY, and the newest SYNC_RUNS_KEEP runs, newest first, under SYNC_RUNS_KEY, both in
the readers' {"value": ...} envelope. A run record holds institution names and counts, never a
balance. A stored shape that is not what these write is read as absent and restarted: the
trail is an operational nicety, and healing it beats faithfully keeping garbage.

Nothing here commits: the caller owns the transaction.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AppSetting
from app.services.connections.keys import (
    AUTO_RECORD_KEY,
    AUTO_RECORD_SPENDING_KEY,
    LAST_SYNC_KEY,
    SYNC_RUNS_KEEP,
    SYNC_RUNS_KEY,
)


async def _read(db: AsyncSession, key: str) -> object:
    setting = await db.get(AppSetting, key)
    if setting is None or not isinstance(setting.value, dict):
        return None
    return setting.value.get("value")


async def _write(db: AsyncSession, key: str, value: object) -> None:
    setting = await db.get(AppSetting, key)
    if setting is None:
        db.add(AppSetting(key=key, value={"value": value}))
    else:
        setting.value = {"value": value}


async def record_run(db: AsyncSession, run: dict) -> None:
    """Store `run` as the last run and put it at the head of the kept history."""
    prior = await read_runs(db)
    await _write(db, LAST_SYNC_KEY, run)
    await _write(db, SYNC_RUNS_KEY, [run, *prior][:SYNC_RUNS_KEEP])


async def read_last_run(db: AsyncSession) -> dict | None:
    value = await _read(db, LAST_SYNC_KEY)
    return value if isinstance(value, dict) else None


async def read_runs(db: AsyncSession) -> list[dict]:
    """The kept runs, newest first."""
    value = await _read(db, SYNC_RUNS_KEY)
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, dict)]


async def read_auto_record(db: AsyncSession) -> bool:
    """Whether the job records each month's balances on the 1st: on unless set off."""
    value = await _read(db, AUTO_RECORD_KEY)
    return value if isinstance(value, bool) else True


async def write_auto_record(db: AsyncSession, value: bool) -> None:
    await _write(db, AUTO_RECORD_KEY, value)


async def read_auto_record_spending(db: AsyncSession) -> bool:
    """Whether the job records each month's spending from its transactions on the 5th: on
    unless set off."""
    value = await _read(db, AUTO_RECORD_SPENDING_KEY)
    return value if isinstance(value, bool) else True


async def write_auto_record_spending(db: AsyncSession, value: bool) -> None:
    await _write(db, AUTO_RECORD_SPENDING_KEY, value)
