"""The Connections page's Spending card wire shapes (2026-12-17 spending from transactions spec
§9.1-§9.3, §9.6), key for key with src/api/spendingFeed.ts: the frontend was written against
the same contract.

Money is a decimal string with two places (the phase 1 Money), dates ISO days, months firsts.
Nothing here carries a secret or a cursor: a feed is its status, its last read and its one
sentence, never the cursor Plaid gave it.
"""

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel

from app.schemas.connections import Money

FeedStatus = Literal["waiting", "recent", "complete", "none"]


class SpendingFeedAccountOut(BaseModel):
    connection_account_id: int
    connection_id: int
    institution_name: str
    name: str
    mask: str | None
    kind: str
    subtype: str | None
    counts: bool
    by_default: bool  # no reader's word overrides the type's default
    # What `counts` is with no word from the reader: the type's default, and false for an
    # account standing behind another login. The interface sends null (back to the default)
    # when the reader's choice equals it, so an account never loses its default by a round trip.
    default_counts: bool
    # The account this one stands behind: the same real account under another login, counted
    # there (spec §6.1). Null for an account that is nobody's double.
    same_as: int | None = None
    transactions: int
    oldest_on: date | None
    newest_on: date | None


class SpendingFeedOut(BaseModel):
    connection_id: int
    institution_name: str
    status: FeedStatus
    read_at: datetime | None
    detail: str | None


class CategoryMapRowOut(BaseModel):
    pfc: str
    primary: str
    primary_label: str
    label: str
    target: str | None
    category_id: int | None
    chosen_by: str
    transactions: int  # stored transactions this row places now


class SpendingRuleOut(BaseModel):
    id: int
    match: str
    pattern: str
    label: str  # the stored label, or the pattern when none was kept
    target: str
    category_id: int | None
    person_id: int | None
    transactions: int  # stored transactions this rule places now


class SpendingCountsOut(BaseModel):
    transactions: int
    unplaced: int
    unplaced_months: list[date]  # newest first, at most 24


class SpendingCardOut(BaseModel):
    active: bool
    accounts: list[SpendingFeedAccountOut]
    feeds: list[SpendingFeedOut]
    category_map: list[CategoryMapRowOut]
    rules: list[SpendingRuleOut]
    counts: SpendingCountsOut


class SpendingAccountIn(BaseModel):
    counts: bool | None  # required; null = back to the type's default


class CategoryMapIn(BaseModel):
    # Plain strings, so a target outside the vocabulary is refused with its own code
    # (spending_validate.check_target) rather than a schema error.
    target: str | None
    category_id: int | None = None


class SpendingRuleIn(BaseModel):
    match: str
    pattern: str
    label: str | None = None
    target: str | None = None
    category_id: int | None = None
    person_id: int | None = None


class CompareRowOut(BaseModel):
    category_id: int
    entered: Money | None
    feed: Money | None


class CompareMonthOut(BaseModel):
    month: date
    covered_from: date | None
    transactions: int
    unplaced: int
    entered_total: Money
    feed_total: Money
    rows: list[CompareRowOut]


class SpendingCompareOut(BaseModel):
    months: list[CompareMonthOut]
