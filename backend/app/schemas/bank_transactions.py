"""Bank transactions and the month's spending proposal on the wire (2026-12-17 spending from
transactions spec §9.4, §9.5), key for key with src/api/bankTransactions.ts and
src/api/spendingProposal.ts: the frontend was written against the same contract.

Money is a decimal string with two places (phase 1's Money), dates ISO days, months firsts.
Targets arrive as plain strings rather than a Literal so a wrong one is refused with the
spending routes' own code (`target_unknown`, spending_validate.py), like every other refusal
the page answers by code.
"""

from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel

from app.schemas.connections import Money

# ── The list (§9.4) ───────────────────────────────────────────────────────────────────────


class PlacementOut(BaseModel):
    target: str | None  # None = needs the reader
    category_id: int | None
    person_id: int | None
    how: str  # "you" | "rule" | "list" | "suggested" | "account" | "currency" | "none"
    rule_id: int | None
    # The placing rule's stored label, or its pattern when it has none; None unless a rule
    # placed the transaction.
    rule_label: str | None


class RuleOfferOut(BaseModel):
    match: str  # "merchant" | "text"
    pattern: str
    label: str


class TransactionAccountOut(BaseModel):
    connection_account_id: int
    institution_name: str
    name: str
    mask: str | None


class BankTransactionOut(BaseModel):
    id: int
    source: Literal["feed", "hand"]
    spent_on: date
    posted_on: date
    description: str
    merchant: str | None
    amount: Money  # positive = money out
    currency: str | None  # null reads as US dollars
    account: TransactionAccountOut | None  # None for one added by hand
    plaid_category: str | None  # Plaid's category in words; None for one added by hand
    placement: PlacementOut
    decided: bool  # the reader's own choice is stored on it
    rule_offer: RuleOfferOut | None


class StateCountsOut(BaseModel):
    all: int
    unplaced: int
    not_counted: int
    counted: int


class BankTransactionsPageOut(BaseModel):
    month: date
    first_month: date | None
    last_month: date | None
    total: int  # how many match the filters
    counts: StateCountsOut  # the tabs' numbers: every filter but the month ignored
    items: list[BankTransactionOut]


class PlaceIn(BaseModel):
    target: str | None  # None clears the reader's choice
    category_id: int | None = None
    person_id: int | None = None
    remember: bool = False


class PlaceOut(BaseModel):
    transaction: BankTransactionOut
    also_placed: int  # how many OTHER stored transactions the remembered rule now places


class HandTransactionIn(BaseModel):
    spent_on: date
    description: str
    amount: Decimal  # positive for money spent; negative for a refund in cash; never zero
    target: str | None  # required; null is refused with `target_required`
    category_id: int | None = None
    person_id: int | None = None


# ── The month's proposal (§9.5) ───────────────────────────────────────────────────────────


class ProposalLineOut(BaseModel):
    category_id: int
    value: Money
    count: int
    stored: Money | None  # None where the month has no row for the category


class PersonValueOut(BaseModel):
    person_id: int
    value: Money


class ProposalTakeHomeOut(BaseModel):
    value: Money
    count: int
    by_person: list[PersonValueOut]
    unassigned_value: Money
    unassigned_count: int
    stored: Money | None  # None with no cashflow row
    stored_by_person: list[PersonValueOut]


class SpendingSummaryOut(BaseModel):
    transactions: int
    accounts: int
    unplaced: int
    unplaced_value: Money
    not_counted: int
    differs: int


class MonthSpendingOut(BaseModel):
    month: date
    active: bool
    recorded_automatically: bool
    recorded_on: date | None
    ready_on: date
    lines: list[ProposalLineOut]
    take_home: ProposalTakeHomeOut
    summary: SpendingSummaryOut
    waiting: list[str]
