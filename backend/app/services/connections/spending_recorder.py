"""The month's spending, recorded from its transactions (spending-from-transactions spec §8).

The daily read calls ``record_spending`` once the month's balances have had their turn. This is
the skeleton's stand-in: it says "nothing to say" until the recorder lane fills it in, so the read
can already call it.
"""

from __future__ import annotations

from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession


async def record_spending(db: AsyncSession, *, today: date, actor: str | None) -> dict | None:
    """Record or refresh last month's spending; None when it is off or has nothing to say."""
    return None
