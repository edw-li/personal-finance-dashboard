from datetime import date
from decimal import Decimal

from sqlalchemy import CheckConstraint, Date, ForeignKey, Numeric, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class EsppLot(Base):
    __tablename__ = "espp_lots"

    id: Mapped[int] = mapped_column(primary_key=True)
    purchase_date: Mapped[date] = mapped_column(Date, unique=True)
    qualifying_date: Mapped[date] = mapped_column(Date)
    shares: Mapped[Decimal] = mapped_column(Numeric(12, 4))
    # Numeric(14,5), not (14,4): a lot bought before a stock split carries its
    # split-adjusted price (61.23 / 8 = 7.65375 after a 2-for-1 and a 4-for-1), and 4 dp
    # would break cent-exact cost-basis reconciliation for it.
    subscription_price: Mapped[Decimal] = mapped_column(Numeric(14, 5))
    purchase_fmv: Mapped[Decimal] = mapped_column(Numeric(14, 5))
    purchase_price: Mapped[Decimal] = mapped_column(Numeric(14, 5))
    sold_date: Mapped[date | None] = mapped_column(Date)
    sold_price: Mapped[Decimal | None] = mapped_column(Numeric(14, 5))
    notes: Mapped[str | None] = mapped_column(Text)


class EsppPeriod(Base):
    __tablename__ = "espp_periods"

    id: Mapped[int] = mapped_column(primary_key=True)
    label: Mapped[str] = mapped_column(String(60), unique=True)
    period_start: Mapped[date] = mapped_column(Date)
    period_end: Mapped[date] = mapped_column(Date)
    semi_annual_base: Mapped[Decimal] = mapped_column(Numeric(12, 2))
    additional_payments: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=0)
    contribution_pct: Mapped[Decimal] = mapped_column(Numeric(10, 9))


class PaycheckProfile(Base):
    __tablename__ = "paycheck_profiles"
    # ONE timeline PER PERSON: the effective date is unique within an owner, not across
    # the household, so a couple can both have a profile effective the same January 1.
    # The old bare-`effective_date` unique lived in three places — this model,
    # api/paycheck.py's 409 pre-check and migration e301f88ed241 — and all three moved
    # together (2026-08-27 spec §3.1). It must live HERE too, because the pytest database
    # is built by Base.metadata.create_all, which never runs a migration (Person's rule).
    __table_args__ = (UniqueConstraint("person_id", "effective_date"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    # NOT NULL: a paycheck belongs to somebody. RESTRICT, not CASCADE — there is no
    # person delete route, and pay history must not vanish behind a roster edit
    # (tax_inputs.person_id's rule).
    person_id: Mapped[int] = mapped_column(ForeignKey("people.id", ondelete="RESTRICT"))
    effective_date: Mapped[date] = mapped_column(Date)
    annual_salary: Mapped[Decimal] = mapped_column(Numeric(12, 2))
    pay_periods_per_year: Mapped[int] = mapped_column(default=24)
    trad_401k_pct: Mapped[Decimal] = mapped_column(Numeric(10, 9), default=0)
    roth_401k_pct: Mapped[Decimal] = mapped_column(Numeric(10, 9), default=0)
    after_tax_401k_pct: Mapped[Decimal] = mapped_column(Numeric(10, 9), default=0)
    espp_pct: Mapped[Decimal] = mapped_column(Numeric(10, 9), default=0)
    withholding_pct: Mapped[Decimal] = mapped_column(Numeric(10, 9), default=0)
    dental_vision_per_check: Mapped[Decimal] = mapped_column(Numeric(8, 2), default=0)
    hsa_per_check: Mapped[Decimal] = mapped_column(Numeric(8, 2), default=0)
    # 'none' | 'self' | 'family' — which HSA cap applies to this person (Plan 4's limit
    # registry reads it). Python-validated by api/paycheck.py rather than a DB enum or
    # CHECK (rsu_grants.kind's posture): the vocabulary is the app's, and a constraint
    # would need a migration every time it grew. The server_default is repeated from the
    # migration so `alembic check` stays clean (rsu_grants.vest_quantum's precedent).
    hsa_coverage: Mapped[str] = mapped_column(String(10), default="self", server_default="self")
    # Employer 401(k) match, per person and effective-dated with the rest of the row (spec
    # §2.1): `rate_1` on the first `band_1` DOLLARS of elective deferrals, `rate_2` on the
    # next `band_2`. Zero bands mean "no match" — the app has never asked, so it must not
    # invent a policy. server_defaults repeated from the migration (hsa_coverage's rule).
    match_rate_1: Mapped[Decimal] = mapped_column(Numeric(10, 9), default=0, server_default="0")
    match_band_1: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=0, server_default="0")
    match_rate_2: Mapped[Decimal] = mapped_column(Numeric(10, 9), default=0, server_default="0")
    match_band_2: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=0, server_default="0")
    # Employer HSA policy, per person and effective-dated with the rest of the row (2026-09-07
    # spec): a flat annual deposit for the employee's own coverage plus a fixed amount per
    # ADDITIONAL covered individual (`hsa_dependents`, 0 for self-only). Annual, not per
    # check, because the money lands in one January deposit — the pace strip only needs the
    # year's total. Zero means "no employer deposit", the only honest default for a row
    # nobody was asked about. server_defaults repeated from the migration (hsa_coverage's
    # rule) so `alembic check` stays clean.
    hsa_employer_annual: Mapped[Decimal] = mapped_column(
        Numeric(8, 2), default=0, server_default="0"
    )
    hsa_employer_per_dependent: Mapped[Decimal] = mapped_column(
        Numeric(8, 2), default=0, server_default="0"
    )
    hsa_dependents: Mapped[int] = mapped_column(default=0, server_default="0")
    # The all-in `withholding_pct` above, split by jurisdiction (2026-09-09 audit item 3):
    # what a paystub says was withheld for FEDERAL and for the STATE, each as a fraction of
    # the SAME taxable base the all-in rate applies to. Read only by the Taxes page's
    # withholding tracker — the per-check waterfall is still the all-in rate's, unchanged.
    # NULLABLE, and the one pair on this row with no `default`/`server_default`: absent is
    # not zero, because a profile nobody has split has no federal rate at all and the card
    # must refuse to split rather than price a jurisdiction at 0%. NULL is therefore also
    # the whole backfill, which is why `alembic check` needs no server_default repeated
    # here (hsa_coverage's rule applies to columns that HAVE one).
    fed_withholding_pct: Mapped[Decimal | None] = mapped_column(Numeric(10, 9))
    state_withholding_pct: Mapped[Decimal | None] = mapped_column(Numeric(10, 9))
    notes: Mapped[str | None] = mapped_column(Text)


class CompEvent(Base):
    """One compensation REVIEW as its statement states it (2026-12-06 spec §4.1). Share counts
    and prices are in STATEMENT units (`split_factor` converts: 1 statement share = N today);
    grants (`RsuGrant`) are stored in today's units because the vest engine vests them."""

    __tablename__ = "comp_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    # The review's own name ("FY31 Focal") — the natural key since focal_year stopped being one.
    label: Mapped[str] = mapped_column(String(60), unique=True)
    # 'standard' | 'accelerated' | 'off_cycle' (API-validated). server_default repeated from
    # the migration so `alembic check` stays clean (rsu_grants.vest_quantum's precedent).
    cycle: Mapped[str] = mapped_column(String(12), default="standard", server_default="standard")
    level: Mapped[str | None] = mapped_column(String(60))
    # Calendar year of the review. NOT unique: an accelerated focal can share a year.
    focal_year: Mapped[int] = mapped_column()
    base_effective_date: Mapped[date | None] = mapped_column(Date)
    # The equity effective date — the day the review's grants were made.
    grant_date: Mapped[date | None] = mapped_column(Date)
    current_base: Mapped[Decimal] = mapped_column(Numeric(12, 2))
    new_base: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    unvested_rsus: Mapped[Decimal | None] = mapped_column(Numeric(12, 4))
    # "Total unvested value" as stated — it INCLUDES this review's grants.
    unvested_value: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    unvested_as_of: Mapped[date | None] = mapped_column(Date)
    refresh_rsus: Mapped[Decimal | None] = mapped_column(Numeric(12, 4))
    # The statement's conversion price.
    grant_price: Mapped[Decimal | None] = mapped_column(Numeric(14, 4))
    split_factor: Mapped[int] = mapped_column(default=1, server_default="1")
    stated_annual_pay: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    notes: Mapped[str | None] = mapped_column(Text)


class RsuGrant(Base):
    """Dashboard-only equity grants (2026-08-21 spec). NOT in the spreadsheet: the importer
    never reads or writes this table (pinned in test_importer_apply.py) — still true now that a
    grant can link to the comp review that made it (2026-12-06 spec §3). Vest rows are never
    stored — rsu_vesting computes the schedule from these parameters at read time."""

    __tablename__ = "rsu_grants"

    id: Mapped[int] = mapped_column(primary_key=True)
    # 'new_hire' | 'refresh' | 'special' (API-validated)
    kind: Mapped[str] = mapped_column(String(10))
    label: Mapped[str] = mapped_column(String(60), unique=True)
    focal_year: Mapped[int | None] = mapped_column()
    shares: Mapped[int] = mapped_column()  # whole shares by definition
    grant_price: Mapped[Decimal] = mapped_column(Numeric(14, 4))
    first_vest_date: Mapped[date] = mapped_column(Date)
    cliff_pct: Mapped[Decimal] = mapped_column(Numeric(7, 4))
    # Shares-per-vest rounding: cumulative entitlement floors to a multiple of this (the
    # final vest trues up to `shares`). 1 = single shares (refresh grants); the user's real
    # offer grant vests in tens (broker-verified 2026-08-21, spec §8.2).
    vest_quantum: Mapped[int] = mapped_column(default=1, server_default="1")
    # Each later vest adds this share of the grant (2026-12-06 spec §2.2): 6.25% quarterly for
    # 4-year grants, 12.5% for a 2-year special. Python default too: tests build ORM rows directly.
    step_pct: Mapped[Decimal] = mapped_column(
        Numeric(7, 4), default=Decimal("0.0625"), server_default="0.0625"
    )
    grant_date: Mapped[date | None] = mapped_column(Date)
    # The statement's target value — the RSU count is ceil(value / conversion price).
    grant_value: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    award_id: Mapped[str | None] = mapped_column(String(40), unique=True)
    comp_event_id: Mapped[int | None] = mapped_column(
        ForeignKey("comp_events.id", ondelete="SET NULL"), index=True
    )
    notes: Mapped[str | None] = mapped_column(Text)


class VestDateException(Base):
    """A company vest day that moved off the grid (2026-12-06 spec §2.4): every grant's tranche
    scheduled on `scheduled_date` vests on `actual_date` instead. Company-wide by design — one
    vest day is shared by every grant."""

    __tablename__ = "vest_date_exceptions"

    id: Mapped[int] = mapped_column(primary_key=True)
    scheduled_date: Mapped[date] = mapped_column(Date, unique=True)
    actual_date: Mapped[date] = mapped_column(Date)
    note: Mapped[str | None] = mapped_column(String(200))


class EsppOffering(Base):
    """A ~24-month ESPP enrollment window: the subscription price fixed at its start.

    Dashboard-only — the workbook has no offerings concept, so the importer never writes
    this table (rsu_grants' posture, pinned by test); it only READS it, because a lot's
    first qualifying day derives from its covering offering (2026-12-06 spec §2). Purchases
    link to offerings BY DATE, never FK: a purchase's offering is the row with the greatest
    offering_start <= its purchase date (espp_calc.covering_offering), and offering_start
    is the grant date — the offering's first trading day. Adding an offering therefore
    re-prices later purchases with zero re-linking, and a mid-cycle reset is just another
    row.
    """

    __tablename__ = "espp_offerings"
    # run_modeler DIVIDES by the subscription price; the API rejects <= 0, but nothing else
    # stops a hand-edited row from reaching that division.
    __table_args__ = (
        CheckConstraint("subscription_price > 0", name="subscription_price_positive"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    offering_start: Mapped[date] = mapped_column(Date, unique=True)
    # Numeric(14,5): the espp lot price family (espp_lots.subscription_price), NOT the
    # app-wide 4dp — the two columns hold the same real-world number.
    subscription_price: Mapped[Decimal] = mapped_column(Numeric(14, 5))
    notes: Mapped[str | None] = mapped_column(Text)
