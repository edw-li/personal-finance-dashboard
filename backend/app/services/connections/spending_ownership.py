"""Whether a month the job recorded is still the job's own (2026-12-17 spending from
transactions spec §7, §8).

One answer for the two readers that must agree on it: the recorder refreshes a month only while
it is the job's, and the month's spending proposal calls it "recorded automatically" (and counts
a category the job wrote that lost its transactions as differing) on exactly the same terms. If
they disagreed, the wizard would show figures the reader typed or imported under the "Recorded
automatically" banner, or the job would keep moving a month the screen calls the reader's.

Read-only: nothing here writes or commits. It sits apart from spending_store.py and
spending_recorder.py so both can import it.
"""

import uuid
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import MonthReview, SpendingSyncMonth
from app.services.connections.recorder import _written_since

# Why a recorded month is no longer the job's: its rows are gone (deleted or undone), the
# reader vouched for its spending, saved its spending, or someone else wrote to it.
REMOVED = "removed"
REVIEWED = "reviewed"
SAVED = "saved"
CHANGED = "changed"

# The review row's marks that speak for a month's spending. A row holding only the balances
# mark is about the 1st-of-month snapshot, usually confirmed weeks before the month's spending
# exists, and says nothing about the spending the job records later.
SPENDING_MARKS = ("spending_reviewed", "take_home_reviewed", "zero_spending_confirmed")


def speaks_for_spending(review: MonthReview | None) -> bool:
    """Whether the month's review row is the reader's word on its spending: closed, or one of
    the spending marks set."""
    if review is None:
        return False
    return review.closed_at is not None or any(getattr(review, mark) for mark in SPENDING_MARKS)


def _batch_id(text: str) -> uuid.UUID | None:
    """The marker keeps its batch as text; one that does not parse proves nothing, so
    _written_since counts it as written."""
    try:
        return uuid.UUID(text)
    except ValueError:
        return None


async def taken_over(
    db: AsyncSession,
    month: date,
    marker: SpendingSyncMonth,
    *,
    has_rows: bool,
    review: MonthReview | None,
) -> str | None:
    """Why the month the job recorded (`marker`) is no longer its own, or None while it is:
    the month still has spending rows (`has_rows`), its review row does not speak for its
    spending, nobody has saved its spending since (the marker's `reader_saved_at`, which also
    catches a save that changed nothing), and nobody but the job has written to it since the
    record batch (recorder.py's `_written_since`: another source's row for the month, or an
    import or restore summary). The first that applies, in that order."""
    if not has_rows:
        return REMOVED
    if speaks_for_spending(review):
        return REVIEWED
    if marker.reader_saved_at is not None:
        return SAVED
    if await _written_since(db, month, _batch_id(marker.batch_id)):
        return CHANGED
    return None
