"""The company's vest-date exceptions as the {scheduled: actual} map `rsu_vesting.schedule`
takes (2026-12-06 spec §2.4). Every caller of `schedule()` loads this once per request: the read
caches fingerprint the table, and an explicit argument keeps rsu_vesting pure."""

from datetime import date

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import VestDateException


async def load_vest_exceptions(db: AsyncSession) -> dict[date, date]:
    rows = (
        await db.execute(select(VestDateException.scheduled_date, VestDateException.actual_date))
    ).all()
    return {scheduled: actual for scheduled, actual in rows}
