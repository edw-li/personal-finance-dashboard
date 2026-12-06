# Comp lane 1 — backend: reviews, grants, vest engine: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Make the comp backend able to store and check the employer's review statements:
- one-time special grants on their own vest schedule;
- the December 2nd-Wednesday vest date and the prior-day-close vest value;
- repeatable focal years (an accelerated focal);
- one-step review entry with follow-up suggestions;
- an importer that never overwrites.

**Architecture:** This is spec `docs/superpowers/specs/2026-12-06-comp-review-statements-design.md` §2–§5, §7 and §10.
- **Vest engine.** The pure `rsu_vesting` module gains a per-grant step, the December grid date,
  zero-tranche omission, a company exception map, `prior_close` and `suggest_first_vest`.
- **Statement math.** The pure `comp_calc` gains statement metrics and checks.
- **API.** `api/comp.py` gains the new columns, the vest-date exception CRUD, `POST /comp/reviews`
  (+ `/preview`) and `GET /comp/events/{id}/follow-ups`.
- **Consumers.** Every other caller of `rsu_vesting.schedule()` loads the exception map once per request
  and passes it in.

**Tech Stack:** FastAPI, SQLAlchemy 2 async, Alembic, Pydantic v2, pytest + pytest-asyncio + xdist, ruff.

## Ground rules (read before Task 1)

- **The repo is PUBLIC.** Never put the user's real compensation figures into code, tests, comments,
  docstrings or commit messages. That covers salaries, share counts, grant values, award IDs and statement
  dates. Every number in this plan is invented. Some older tests carry real-looking salary and share figures.
  **When you rewrite such a test, switch it to invented numbers.**
- **Where to work:** the worktree `C:\Users\edyli\personal-finance-dashboard\.worktrees\comp-backend`
  (branch `comp-backend`). Never edit the main checkout.
- **Tests:** run them from the worktree's `backend/` directory:
  `FINANCE_TEST_DB=finance_test_compbe ../../../backend/.venv/Scripts/python.exe -m pytest <paths> -q`
  (full suite: `-q -n 4`). The dev Postgres is on 127.0.0.1:5433 (user `finance`, password `finance`).
- **Migrations against a scratch DB.** Create it once:
  `docker compose -f ../../../backend/docker-compose.yml exec -T db createdb -U finance finance_comp_lane1`.
  Then run, from the worktree's `backend/`:
  `DATABASE_URL=postgresql+asyncpg://finance:finance@127.0.0.1:5433/finance_comp_lane1 ../../../backend/.venv/Scripts/python.exe -m alembic upgrade head`.
  `alembic check` and `alembic downgrade -1` work the same way. Never point alembic at the `finance` DB.
- **Lint:** `../../../backend/.venv/Scripts/python.exe -m ruff check app tests` and `... ruff format --check app tests`.
- **House conventions:**
  - GETs never reject stored data: degrade to null + a warning, never a 500.
  - Writers quantize to the column scale and fence bounds (money.py).
  - Every write goes through `ChangeBatch` (`record_insert` after flush, `record_update` with
    `row_image(obj)` taken BEFORE mutation, `record_delete` before `db.delete`), sets `batch.label` and
    returns `batch_header(await batch.commit())`.
  - Comments explain *why*, in the file's existing voice.
- **Lane 2** (another agent) edits `withholding_calc.check_dates` and `taxes._profile_salaries` (≈ taxes.py
  lines 708–790). Do not touch those. Your `taxes.py` edits stay in the vest block (≈ lines 2290–2360) and the imports.
- **Commits:** one per task, `feat(comp): …` / `fix(comp): …`, ending with
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Do not push, merge or rebase.

## File map

| File | Responsibility | Tasks |
|---|---|---|
| `backend/alembic/versions/20261206_0100_f12026120601_comp_review_statements.py` | NEW migration | 1 |
| `backend/app/models/comp.py` | `CompEvent` / `RsuGrant` columns, NEW `VestDateException` | 1 |
| `backend/app/models/__init__.py` | export `VestDateException` | 1 |
| `backend/app/services/rsu_vesting.py` | grid date, step, exceptions, zero omission, `prior_close`, `suggest_first_vest` | 2 |
| `backend/app/services/vest_exceptions.py` | NEW `load_vest_exceptions(db)` | 3 |
| `backend/app/services/comp_calc.py` | statement metrics + checks | 5 |
| `backend/app/services/comp_followups.py` | NEW pure `eligible_pay` | 7 |
| `backend/app/schemas/comp.py` | wire shapes | 3–7 |
| `backend/app/api/comp.py` | events/reviews, grants, exceptions, schedule, composite, follow-ups | 3–7 |
| `backend/app/api/taxes.py` · `projection.py` · `portfolio.py` · `calendar.py` + `services/calendar/generators/rsu.py` | pass exceptions; prior-day FMV (taxes) | 3 |
| `backend/app/services/read_cache.py` · `snapshot.py` | list the new table | 3 |
| `backend/app/importer/apply.py` | create-only focal history + paycheck | 8 |
| `backend/app/services/assistant_context.py` | pass drift warnings | 9 |

---

### Task 1: Schema: migration + models

**Files:**
- Create: `backend/alembic/versions/20261206_0100_f12026120601_comp_review_statements.py`
- Modify: `backend/app/models/comp.py` (`CompEvent` ≈ line 106, `RsuGrant` ≈ line 118), `backend/app/models/__init__.py`
- Test: `backend/tests/test_models_comp.py`

- [ ] **Step 1: Failing model tests.** In `tests/test_models_comp.py`, replace `test_focal_year_unique` with
  the following and add the rest:

```python
async def test_focal_year_repeats_and_label_is_the_unique_key(db):
    # An accelerated focal can land in the same calendar year as that year's standard focal
    # (2026-12-06 spec §4.1): focal_year is no longer a key — label is.
    db.add(CompEvent(label="FY31 Focal", focal_year=2030, current_base=Decimal("1")))
    db.add(CompEvent(label="FY32 Accelerated Focal", focal_year=2030, current_base=Decimal("2")))
    await db.commit()
    db.add(CompEvent(label="FY31 Focal", focal_year=2031, current_base=Decimal("3")))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_comp_event_defaults(db):
    event = CompEvent(label="FY31 Focal", focal_year=2030, current_base=Decimal("1"))
    db.add(event)
    await db.commit()
    await db.refresh(event)
    assert (event.cycle, event.split_factor) == ("standard", 1)
    assert event.unvested_value is None and event.stated_annual_pay is None


async def test_rsu_grant_new_columns_and_award_id_unique(db):
    grant = RsuGrant(
        kind="special", label="A special", shares=40, grant_price=Decimal("50"),
        first_vest_date=date(2031, 3, 19), cliff_pct=Decimal("0.125"), award_id="A-1",
    )
    db.add(grant)
    await db.commit()
    await db.refresh(grant)
    assert grant.step_pct == Decimal("0.0625")  # Python default; server_default matches
    assert grant.comp_event_id is None and grant.grant_date is None and grant.grant_value is None
    db.add(RsuGrant(
        kind="refresh", label="Another", shares=1, grant_price=Decimal("1"),
        first_vest_date=date(2031, 3, 19), cliff_pct=Decimal("0.0625"), award_id="A-1",
    ))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_deleting_a_review_nulls_its_grants_link(db):
    event = CompEvent(label="FY31 Focal", focal_year=2030, current_base=Decimal("1"))
    db.add(event)
    await db.flush()
    grant = RsuGrant(
        kind="refresh", label="FY31 grant", shares=10, grant_price=Decimal("5"),
        first_vest_date=date(2030, 6, 19), cliff_pct=Decimal("0.0625"), comp_event_id=event.id,
    )
    db.add(grant)
    await db.commit()
    await db.delete(event)
    await db.commit()
    await db.refresh(grant)
    assert grant.comp_event_id is None  # ON DELETE SET NULL


async def test_vest_date_exception_scheduled_date_unique(db):
    db.add(VestDateException(scheduled_date=date(2031, 3, 19), actual_date=date(2031, 3, 18)))
    await db.commit()
    db.add(VestDateException(scheduled_date=date(2031, 3, 19), actual_date=date(2031, 3, 20)))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()
```

Import `VestDateException` from `app.models`, and `RsuGrant` / `date` if the file lacks them. Some existing
tests in this file construct `CompEvent(...)` without `label` or with `unvested_price`. Give them a `label`
and drop `unvested_price`.

- [ ] **Step 2: Run.** `... -m pytest tests/test_models_comp.py -q`. Expected: FAIL. The columns and
  `VestDateException` do not exist yet.

- [ ] **Step 3: Models.** In `backend/app/models/comp.py`:

```python
class CompEvent(Base):
    """One compensation REVIEW as its statement states it (2026-12-06 spec §4.1). Share counts
    and prices are in STATEMENT units (`split_factor` converts: 1 statement share = N today);
    grants (`RsuGrant`) are stored in today's units because the vest engine vests them."""

    __tablename__ = "comp_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    # The review's own name ("FY31 Focal") — the natural key since focal_year stopped being one.
    label: Mapped[str] = mapped_column(String(60), unique=True)
    # 'standard' | 'accelerated' | 'off_cycle' (API-validated)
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
```

Add to `RsuGrant`, after `vest_quantum`:

```python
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
```

Update the `kind` comment to `# 'new_hire' | 'refresh' | 'special' (API-validated)`. Update the class
docstring: the importer still never writes this table.

Add the new model:

```python
class VestDateException(Base):
    """A company vest day that moved off the grid (2026-12-06 spec §2.4): every grant's tranche
    scheduled on `scheduled_date` vests on `actual_date` instead. Company-wide by design — one
    vest day is shared by every grant."""

    __tablename__ = "vest_date_exceptions"

    id: Mapped[int] = mapped_column(primary_key=True)
    scheduled_date: Mapped[date] = mapped_column(Date, unique=True)
    actual_date: Mapped[date] = mapped_column(Date)
    note: Mapped[str | None] = mapped_column(String(200))
```

Export `VestDateException` from `app/models/__init__.py`. Add it to the import list and to `__all__`.

- [ ] **Step 4: Migration.** Create
  `backend/alembic/versions/20261206_0100_f12026120601_comp_review_statements.py`:

```python
"""Comp reviews hold their statement; grants gain a vest step, the special kind, grant facts and
a review link; company vest-date exceptions (2026-12-06 spec §10).

downgrade() re-creates uq_comp_events_focal_year and FAILS while two reviews share a focal
year — delete or re-year one first. unvested_price comes back as unvested_value /
unvested_rsus (4dp); a value with no RSU count comes back null.
"""

import sqlalchemy as sa

from alembic import op

revision = "f12026120601"
down_revision = "f12026092901"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # comp_events: label becomes the key, focal_year may repeat.
    op.add_column("comp_events", sa.Column("label", sa.String(60), nullable=True))
    op.execute("UPDATE comp_events SET label = focal_year::text || ' focal'")
    op.alter_column("comp_events", "label", nullable=False)
    op.create_unique_constraint(op.f("uq_comp_events_label"), "comp_events", ["label"])
    op.drop_constraint("uq_comp_events_focal_year", "comp_events", type_="unique")
    op.add_column(
        "comp_events",
        sa.Column("cycle", sa.String(12), nullable=False, server_default="standard"),
    )
    op.add_column("comp_events", sa.Column("level", sa.String(60), nullable=True))
    op.add_column("comp_events", sa.Column("base_effective_date", sa.Date(), nullable=True))
    op.add_column("comp_events", sa.Column("grant_date", sa.Date(), nullable=True))
    op.add_column("comp_events", sa.Column("unvested_value", sa.Numeric(14, 2), nullable=True))
    op.add_column("comp_events", sa.Column("unvested_as_of", sa.Date(), nullable=True))
    op.add_column("comp_events", sa.Column("stated_annual_pay", sa.Numeric(14, 2), nullable=True))
    op.add_column(
        "comp_events",
        sa.Column("split_factor", sa.Integer(), nullable=False, server_default="1"),
    )
    op.execute(
        "UPDATE comp_events SET unvested_value = round(unvested_rsus * unvested_price, 2) "
        "WHERE unvested_rsus IS NOT NULL AND unvested_price IS NOT NULL"
    )
    op.drop_column("comp_events", "unvested_price")

    # rsu_grants
    op.add_column(
        "rsu_grants",
        sa.Column("step_pct", sa.Numeric(7, 4), nullable=False, server_default="0.0625"),
    )
    op.add_column("rsu_grants", sa.Column("grant_date", sa.Date(), nullable=True))
    op.add_column("rsu_grants", sa.Column("grant_value", sa.Numeric(14, 2), nullable=True))
    op.add_column("rsu_grants", sa.Column("award_id", sa.String(40), nullable=True))
    op.create_unique_constraint(op.f("uq_rsu_grants_award_id"), "rsu_grants", ["award_id"])
    op.add_column("rsu_grants", sa.Column("comp_event_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        op.f("fk_rsu_grants_comp_event_id_comp_events"),
        "rsu_grants",
        "comp_events",
        ["comp_event_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(op.f("ix_rsu_grants_comp_event_id"), "rsu_grants", ["comp_event_id"])

    op.create_table(
        "vest_date_exceptions",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("scheduled_date", sa.Date(), nullable=False),
        sa.Column("actual_date", sa.Date(), nullable=False),
        sa.Column("note", sa.String(200), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_vest_date_exceptions")),
        sa.UniqueConstraint("scheduled_date", name=op.f("uq_vest_date_exceptions_scheduled_date")),
    )


def downgrade() -> None:
    op.drop_table("vest_date_exceptions")
    op.drop_index(op.f("ix_rsu_grants_comp_event_id"), table_name="rsu_grants")
    op.drop_constraint(
        op.f("fk_rsu_grants_comp_event_id_comp_events"), "rsu_grants", type_="foreignkey"
    )
    op.drop_column("rsu_grants", "comp_event_id")
    op.drop_constraint(op.f("uq_rsu_grants_award_id"), "rsu_grants", type_="unique")
    for column in ("award_id", "grant_value", "grant_date", "step_pct"):
        op.drop_column("rsu_grants", column)

    op.add_column("comp_events", sa.Column("unvested_price", sa.Numeric(14, 4), nullable=True))
    op.execute(
        "UPDATE comp_events SET unvested_price = round(unvested_value / unvested_rsus, 4) "
        "WHERE unvested_value IS NOT NULL AND unvested_rsus IS NOT NULL AND unvested_rsus > 0"
    )
    for column in (
        "split_factor", "stated_annual_pay", "unvested_as_of", "unvested_value",
        "grant_date", "base_effective_date", "level", "cycle",
    ):
        op.drop_column("comp_events", column)
    op.create_unique_constraint("uq_comp_events_focal_year", "comp_events", ["focal_year"])
    op.drop_constraint(op.f("uq_comp_events_label"), "comp_events", type_="unique")
    op.drop_column("comp_events", "label")
```

Check the naming against an existing migration that adds a unique constraint and a foreign key, e.g.
`grep -rn "create_foreign_key\|create_unique_constraint" alembic/versions | head`. Match their `op.f()` usage.

- [ ] **Step 5: Run.**
  - Model tests: `... -m pytest tests/test_models_comp.py -q`. Expected: PASS.
  - Migration round trip on the scratch DB: `alembic upgrade head`, then `alembic check`, which should
    report "No new upgrade operations detected". Then `alembic downgrade -1` and `alembic upgrade head`
    again. All must succeed.
- [ ] **Step 6: Expect breakage elsewhere.** Run the full suite (`-n 4`). Many comp tests now fail, because
  `unvested_price` and `label` changed. That is expected and fixed in later tasks. **Do not fix them here.**
  Record the failing test names in your notes.
- [ ] **Step 7: Commit:** `feat(comp): review/grant columns and vest-date exceptions (schema)`.

---

### Task 2: Vest engine

**Files:**
- Modify: `backend/app/services/rsu_vesting.py` (full rewrite below)
- Test: `backend/tests/test_rsu_vesting.py`

- [ ] **Step 1: Failing tests.** Append to `tests/test_rsu_vesting.py`. Its duck-typed `Grant` helper
  gains a `step_pct` attribute defaulting to `Decimal("0.0625")`; update that helper first.

```python
from app.services.rsu_vesting import (
    COMPANY_VEST_MONTHS,
    prior_close,
    schedule,
    step_label,
    suggest_first_vest,
    vest_count,
    vest_dates,
    vest_grid_date,
    vest_shares,
)


def test_december_vests_on_the_second_wednesday_other_months_the_third():
    assert vest_grid_date(2026, 12) == date(2026, 12, 9)
    assert vest_grid_date(2027, 12) == date(2027, 12, 8)
    assert vest_grid_date(2027, 3) == date(2027, 3, 17)
    assert vest_grid_date(2026, 9) == date(2026, 9, 16)


def test_vest_dates_walk_the_company_grid_and_keep_the_first_verbatim():
    dates = vest_dates(date(2026, 6, 17), 4)
    assert dates == [date(2026, 6, 17), date(2026, 9, 16), date(2026, 12, 9), date(2027, 3, 17)]


def test_exceptions_move_grid_dates_but_never_the_stored_first_vest():
    moved = {date(2026, 9, 16): date(2026, 9, 15), date(2026, 6, 17): date(2026, 6, 1)}
    dates = vest_dates(date(2026, 6, 17), 3, moved)
    assert dates == [date(2026, 6, 17), date(2026, 9, 15), date(2026, 12, 9)]


def test_two_year_step_vests_eight_times_by_cumulative_floor():
    # 45 shares at 12.5%/12.5%: cum floors 5, 11, 16, 22, 28, 33, 39, then the true-up to 45.
    assert vest_count(Decimal("0.125"), Decimal("0.125")) == 8
    assert vest_shares(45, Decimal("0.125"), 1, Decimal("0.125")) == [5, 6, 5, 6, 6, 5, 6, 6]


def test_step_errors_name_the_step():
    assert step_label(Decimal("0.0625")) == "6.25"
    assert step_label(Decimal("0.125")) == "12.5"
    assert step_label(Decimal("0.25")) == "25"
    with pytest.raises(ValueError, match=r"whole number of 12\.5% steps"):
        vest_count(Decimal("0.0625"), Decimal("0.125"))
    # The historical 6.25% sentence is byte-identical (projection/API pins read it).
    with pytest.raises(ValueError, match=r"^\(1 - cliff_pct\) must be a whole number of 6\.25% steps$"):
        vest_count(Decimal("0.3"))


def test_schedule_omits_zero_share_tranches():
    # 30 shares vesting in whole tens at 6.25%: cumulative floors are 0 until 11.25 -> 10, then
    # 20 at 20.625, then the true-up. Three real vests; thirteen empty quarters are not vests.
    grant = Grant(shares=30, cliff_pct=Decimal("0.0625"), first_vest_date=date(2026, 6, 17), vest_quantum=10)
    assert schedule(grant) == [
        (date(2027, 9, 15), 10),
        (date(2028, 12, 13), 10),
        (date(2030, 3, 20), 10),
    ]
    assert vest_count(grant.cliff_pct, grant.step_pct) == 16  # the term is still 16 quarters


def test_schedule_applies_exceptions_to_every_tranche_on_the_moved_day():
    grant = Grant(shares=160, cliff_pct=Decimal("0.0625"), first_vest_date=date(2026, 6, 17))
    moved = {date(2026, 12, 9): date(2026, 12, 8)}
    days = [day for day, _ in schedule(grant, moved)]
    assert date(2026, 12, 8) in days and date(2026, 12, 9) not in days


def test_prior_close_is_the_last_bar_strictly_before_the_vest():
    days = [date(2026, 12, 4), date(2026, 12, 7), date(2026, 12, 8), date(2026, 12, 9)]
    closes = [Decimal("10"), Decimal("11"), Decimal("12"), Decimal("13")]
    assert prior_close(days, closes, date(2026, 12, 9)) == (date(2026, 12, 8), Decimal("12"))
    # A missing Tuesday bar (holiday) falls back to Monday's close.
    assert prior_close(days[:2], closes[:2], date(2026, 12, 9)) == (date(2026, 12, 7), Decimal("11"))
    assert prior_close(days, closes, date(2026, 12, 4)) is None  # nothing before the first bar


@pytest.mark.parametrize(
    ("grant_date", "cliff", "step", "expected"),
    [
        (date(2025, 4, 7), "0.0625", "0.0625", date(2025, 9, 17)),  # Jun 18 < Jul 7 -> Sep
        (date(2026, 3, 11), "0.0625", "0.0625", date(2026, 6, 17)),
        (date(2026, 12, 10), "0.125", "0.125", date(2027, 3, 17)),
        (date(2023, 9, 5), "0.25", "0.0625", date(2024, 9, 18)),  # one-year cliff
        (date(2024, 12, 20), "0.0625", "0.0625", date(2025, 6, 18)),  # Mar 19 < Mar 20 -> Jun
        (date(2025, 9, 12), "0.0625", "0.0625", date(2026, 3, 18)),  # Dec 10 < Dec 12 -> Mar
        (date(2025, 11, 30), "0.0625", "0.0625", date(2026, 3, 18)),  # Feb 28 (clamped) -> Mar
    ],
)
def test_suggest_first_vest(grant_date, cliff, step, expected):
    assert suggest_first_vest(grant_date, Decimal(cliff), Decimal(step)) == expected
    assert expected.month in COMPANY_VEST_MONTHS
```

Before running, verify the zero-omission dates in `test_schedule_omits_zero_share_tranches` by hand.
Vest index k (0-based) lands on the grid date of month(first) + 3k:
- k = 5 → Sep 2027 (3rd Wed = Sep 15);
- k = 10 → Dec 2028 (**2nd** Wed = Dec 13);
- k = 15 → Mar 2030 (3rd Wed = Mar 20).

If a date is off, fix the **expected value only after** re-deriving it with a calendar. Never change the
engine to fit a wrong expectation.

Existing tests in this file that pin `(2026, 12) → Dec 16` via `third_wednesday` stay. `third_wednesday`
still exists and still returns the 3rd Wednesday. Any test that pins a December date through
`vest_dates`/`schedule` must move to the 2nd Wednesday. Re-derive it.

- [ ] **Step 2: Run** `... -m pytest tests/test_rsu_vesting.py -q`. Expected: FAIL (ImportError).

- [ ] **Step 3: Implement.** Replace `backend/app/services/rsu_vesting.py` with:

```python
"""Computed RSU vest schedules (2026-08-21 spec §3; 2026-12-06 spec §2). Pure module — no DB,
no HTTP, no clock (tax_whatif's posture).

Whole-share tranches by CUMULATIVE FLOOR so every grant's vests sum exactly to its share count.
Dates ride the company vest grid — the 3rd Wednesday of the month, except December, which vests
on the 2nd (verified against four consecutive Decembers of broker records) — except the stored
first_vest_date, which is always taken verbatim (off-convention grants stay expressible), and
any company-wide exception the caller passes in (a grid day the company moved).

Each grant carries its own step (2026-12-06 spec §2.2): the cumulative share at vest k is
cliff + step x k. 6.25%/6.25% is the 4-year quarterly grant, 25%/6.25% the 1-year cliff,
12.5%/12.5% a 2-year special grant.

Preconditions (enforced at the API boundary, not here): cliff_pct and step_pct are fenced into
(0, 1]. vest_quantum DOES carry a guard (`vest_shares` raises on < 1): unlike a bad cliff, a
zero divides and a negative silently CEILINGS, so a hand-edited row must land in the computed
GETs' ValueError degradation rather than a 500 or a wrong schedule.
"""

from bisect import bisect_left
from calendar import monthrange
from collections.abc import Mapping
from datetime import date, timedelta
from decimal import Decimal

ONE = Decimal("1")
QUARTERLY_STEP = Decimal("0.0625")  # 6.25% — exact at Numeric(7,4)
# The months the company vests in — only the first-vest SUGGESTION reads this; a stored
# schedule steps quarterly from its own first vest.
COMPANY_VEST_MONTHS = (3, 6, 9, 12)
# A typo fence for the writer (a 0.0001 step would be 10,000 vests), not a plan.
MAX_VESTS = 64


def third_wednesday(year: int, month: int) -> date:
    """weekday(): Monday=0 ... Wednesday=2."""
    offset = (2 - date(year, month, 1).weekday()) % 7
    return date(year, month, 1 + offset + 14)


def vest_grid_date(year: int, month: int) -> date:
    """The company's vest day in a month: the 3rd Wednesday, except December's 2nd."""
    third = third_wednesday(year, month)
    return third - timedelta(days=7) if month == 12 else third


def step_label(step_pct: Decimal) -> str:
    """The step as a percentage with trailing zeros trimmed: 6.25, 12.5, 25."""
    return format((step_pct * 100).normalize(), "f")


def vest_count(cliff_pct: Decimal, step_pct: Decimal = QUARTERLY_STEP) -> int:
    """1 cliff vest + the steps that finish the grant. Raises ValueError when (1 - cliff) does
    not divide into whole steps — the API maps that to a 422, the GETs to a warning."""
    remainder = ONE - cliff_pct
    if step_pct <= 0 or remainder < 0 or remainder % step_pct != 0:
        raise ValueError(
            f"(1 - cliff_pct) must be a whole number of {step_label(step_pct)}% steps"
        )
    return 1 + int(remainder / step_pct)


def vest_dates(
    first_vest_date: date, count: int, exceptions: Mapping[date, date] | None = None
) -> list[date]:
    """First vest verbatim; vest k is the grid date of month(first) + 3k, mapped through the
    company's exceptions (a moved vest day moves every grant's tranche on it). The first vest
    is never mapped: it is stored exactly as the grant states it."""
    moved = exceptions or {}
    serial = first_vest_date.year * 12 + (first_vest_date.month - 1)
    dates = [first_vest_date]
    for k in range(1, count):
        month_serial = serial + 3 * k
        grid = vest_grid_date(month_serial // 12, month_serial % 12 + 1)
        dates.append(moved.get(grid, grid))
    return dates


def vest_shares(
    total: int, cliff_pct: Decimal, quantum: int = 1, step_pct: Decimal = QUARTERLY_STEP
) -> list[int]:
    """Cumulative floor TO A MULTIPLE OF `quantum`: vest_k = floor_q(total x cum%_k) - already
    vested, and the FINAL vest trues up to `total` itself (so conservation holds even when total
    is not a multiple of the quantum). quantum=1 is the plain cumulative floor.

    The quantum is real broker behavior (2026-08-21 spec §8.2; 2026-12-06 spec §1): a grant made
    before a stock split vests in whole PRE-split shares, i.e. multiples of the split factor."""
    if quantum < 1:
        raise ValueError("vest_quantum must be a positive integer")
    count = vest_count(cliff_pct, step_pct)
    shares: list[int] = []
    vested = 0
    for k in range(count):
        cum_pct = cliff_pct + step_pct * k
        if k == count - 1:
            cum_shares = total  # the true-up: everything granted has vested by the last date
        else:
            # positive Decimals: int() truncation IS floor, and flooring the floor to the
            # quantum is flooring to the quantum.
            cum_shares = int(total * cum_pct) // quantum * quantum
        shares.append(cum_shares - vested)
        vested = cum_shares
    return shares


def schedule(grant, exceptions: Mapping[date, date] | None = None) -> list[tuple[date, int]]:
    """(date, shares) per REAL vest of a grant-shaped object (shares, cliff_pct, step_pct,
    first_vest_date, vest_quantum).

    Zero-share tranches are dropped (2026-12-06 spec §2.3): with a quantum above 1 a small grant
    floors some quarters to nothing, and a vest that deposits nothing is not a vest — the broker
    lists none, and the calendar must not show a $0 event. `vest_count` still reports the
    grant's full term."""
    counts = vest_shares(grant.shares, grant.cliff_pct, grant.vest_quantum, grant.step_pct)
    dates = vest_dates(grant.first_vest_date, len(counts), exceptions)
    return [(day, shares) for day, shares in zip(dates, counts, strict=True) if shares > 0]


def prior_close(
    days: list[date], closes: list[Decimal], vest_date: date
) -> tuple[date, Decimal] | None:
    """The employer's taxable value of a vest: the last stored close strictly BEFORE the vest
    date (2026-12-06 spec §1 — the prior trading day's close reproduces two years of W-2 RSU
    income to the cent; the vest-day close does not). `days` is ascending. bisect_left lands on
    the first bar dated >= vest_date, so index-1 is the last bar before it; -1 means none."""
    index = bisect_left(days, vest_date) - 1
    return (days[index], closes[index]) if index >= 0 else None


def _add_months(day: date, months: int) -> date:
    serial = day.year * 12 + (day.month - 1) + months
    year, month0 = divmod(serial, 12)
    month = month0 + 1
    return date(year, month, min(day.day, monthrange(year, month)[1]))


def suggest_first_vest(
    grant_date: date, cliff_pct: Decimal, step_pct: Decimal = QUARTERLY_STEP
) -> date:
    """The first company vest date on or after grant_date + 3 x (cliff / step) months
    (2026-12-06 spec §5.3): 3 months for a 6.25%- or 12.5%-a-quarter grant, 12 for a 25% one-year
    cliff. A form PREFILL only — the stored first vest stays verbatim."""
    quarters = max(int(cliff_pct / step_pct), 1) if step_pct > 0 else 1
    earliest = _add_months(grant_date, 3 * quarters)
    serial = earliest.year * 12 + (earliest.month - 1)
    while True:
        year, month0 = divmod(serial, 12)
        if month0 + 1 in COMPANY_VEST_MONTHS:
            candidate = vest_grid_date(year, month0 + 1)
            if candidate >= earliest:
                return candidate
        serial += 1
```

- [ ] **Step 4: Run** `... -m pytest tests/test_rsu_vesting.py -q`. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(comp): vest engine — December 2nd Wednesday, per-grant step, exceptions, prior-day close, first-vest suggestion`.

---

### Task 3: Exceptions CRUD + thread exceptions and prior-day pricing through every consumer

**Files:**
- Create: `backend/app/services/vest_exceptions.py`
- Modify:
  - `backend/app/schemas/comp.py`
  - `backend/app/api/comp.py`
  - `backend/app/api/taxes.py` (vest block ≈ 2296–2360)
  - `backend/app/api/projection.py` (`_scheduled_vests` ≈ 590–679)
  - `backend/app/api/calendar.py` (`_load_sources` ≈ 438–447)
  - `backend/app/services/calendar/generators/rsu.py` (`resolve`)
  - `backend/app/api/portfolio.py` (≈ 1052–1057)
  - `backend/app/services/read_cache.py`
  - `backend/app/services/snapshot.py`
- Test:
  - `backend/tests/test_vest_exceptions_api.py` (new)
  - `tests/test_changelog_pin.py`
  - `tests/test_export_api.py`
  - `tests/test_projection_cache.py`
  - `tests/test_withholding_cache.py`
  - every test pinning a December vest date or a zero-share tranche

- [ ] **Step 1: Loader.** Create `backend/app/services/vest_exceptions.py`:

```python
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
```

- [ ] **Step 2: Failing API tests.** Create `backend/tests/test_vest_exceptions_api.py`:

```python
from datetime import date

import pytest

EXCEPTIONS = "/api/v1/comp/vest-date-exceptions"
GRANTS = "/api/v1/comp/rsu-grants"
SCHEDULE = "/api/v1/comp/vesting-schedule"


async def test_exception_crud_round_trip_with_undo_header(auth_client):
    created = await auth_client.post(
        EXCEPTIONS, json={"scheduled_date": "2031-03-19", "actual_date": "2031-03-18", "note": "moved"}
    )
    assert created.status_code == 201, created.text
    assert created.headers.get("x-change-batch")
    row = created.json()
    assert row == {"id": row["id"], "scheduled_date": "2031-03-19", "actual_date": "2031-03-18", "note": "moved"}
    listed = (await auth_client.get(EXCEPTIONS)).json()
    assert [r["scheduled_date"] for r in listed] == ["2031-03-19"]
    patched = await auth_client.patch(f"{EXCEPTIONS}/{row['id']}", json={"note": None})
    assert patched.status_code == 200 and patched.json()["note"] is None
    deleted = await auth_client.delete(f"{EXCEPTIONS}/{row['id']}")
    assert deleted.status_code == 204 and deleted.headers.get("x-change-batch")


@pytest.mark.parametrize(
    ("body", "detail"),
    [
        ({"scheduled_date": "2031-03-18", "actual_date": "2031-03-17"},
         "Scheduled date must be a company vest date — the 3rd Wednesday, or the 2nd in December"),
        ({"scheduled_date": "2031-03-19", "actual_date": "2031-03-19"},
         "Actual date must differ from the scheduled date"),
        ({"scheduled_date": "2031-03-19", "actual_date": "2031-06-19"},
         "Actual date must be within 45 days of the scheduled date"),
        ({"scheduled_date": "2026-12-16", "actual_date": "2026-12-15"},  # Dec's grid day is the 9th
         "Scheduled date must be a company vest date — the 3rd Wednesday, or the 2nd in December"),
    ],
)
async def test_exception_validation(auth_client, body, detail):
    resp = await auth_client.post(EXCEPTIONS, json=body)
    assert resp.status_code == 422
    assert resp.json()["detail"] == detail


async def test_duplicate_scheduled_date_is_409(auth_client):
    body = {"scheduled_date": "2031-03-19", "actual_date": "2031-03-18"}
    assert (await auth_client.post(EXCEPTIONS, json=body)).status_code == 201
    dup = await auth_client.post(EXCEPTIONS, json={**body, "actual_date": "2031-03-20"})
    assert dup.status_code == 409


async def test_exception_moves_the_schedules_tranche_and_marks_it(auth_client):
    await auth_client.post(GRANTS, json={
        "kind": "refresh", "label": "Moved grant", "shares": 160, "grant_price": "50",
        "first_vest_date": "2031-03-19", "cliff_pct": "0.0625",
    })
    await auth_client.post(EXCEPTIONS, json={"scheduled_date": "2031-06-18", "actual_date": "2031-06-17"})
    body = (await auth_client.get(SCHEDULE)).json()
    days = {v["vest_date"]: v for v in body["vests"]}
    assert "2031-06-18" not in days
    assert days["2031-06-17"]["moved_from"] == "2031-06-18"
    assert days["2031-03-19"]["moved_from"] is None
```

Before relying on the dates, verify 2031-03-19 and 2031-06-18 are 3rd Wednesdays. 2031-03-01 is a Saturday,
so the Wednesdays are the 5th, 12th and 19th. 2031-06-01 is a Sunday, so they are the 4th, 11th and 18th.
Both are correct.

- [ ] **Step 3: Schemas.** In `backend/app/schemas/comp.py`, add:

```python
class VestDateExceptionIn(BaseModel):
    scheduled_date: date
    actual_date: date
    note: str | None = Field(default=None, max_length=200)


class VestDateExceptionUpdate(BaseModel):
    # scheduled_date/actual_date are NOT NULL: explicit null is the house no-op; note clears.
    scheduled_date: date | None = None
    actual_date: date | None = None
    note: str | None = Field(default=None, max_length=200)


class VestDateExceptionOut(BaseModel):
    id: int
    scheduled_date: date
    actual_date: date
    note: str | None
```

Add `fmv_date: date | None` and `moved_from: date | None` to `VestOut`, and `moved_from: date | None` to
`VestDayOut`. Explain each in a comment: the close the value used, and the grid day an exception moved
this vest from.

- [ ] **Step 4: Routes.** In `backend/app/api/comp.py`, add a section after the grants routes:

```python
# --- company vest-date exceptions (2026-12-06 spec §2.4): one row moves EVERY grant's tranche
# on a grid day the company moved. Small, logged CRUD — the schedule reads the map on every GET.

EXCEPTION_WINDOW_DAYS = 45
NOT_A_GRID_DATE = (
    "Scheduled date must be a company vest date — the 3rd Wednesday, or the 2nd in December"
)


def _validated_exception(scheduled_date: date, actual_date: date) -> None:
    require_reasonable_date(scheduled_date, "scheduled_date")
    require_reasonable_date(actual_date, "actual_date")
    if scheduled_date != rsu_vesting.vest_grid_date(scheduled_date.year, scheduled_date.month):
        raise HTTPException(status_code=422, detail=NOT_A_GRID_DATE)
    if actual_date == scheduled_date:
        raise HTTPException(
            status_code=422, detail="Actual date must differ from the scheduled date"
        )
    if abs((actual_date - scheduled_date).days) > EXCEPTION_WINDOW_DAYS:
        raise HTTPException(
            status_code=422,
            detail=f"Actual date must be within {EXCEPTION_WINDOW_DAYS} days of the scheduled date",
        )
```

Then add four routes: `list_vest_date_exceptions` (GET, ascending `scheduled_date`),
`create_vest_date_exception` (POST, 201), `update_vest_date_exception` (PATCH) and
`delete_vest_date_exception` (DELETE, 204). Mirror the grant routes exactly: an `IdPath` id, a 404
"vest-date exception not found", and a 409 `f"an exception for {scheduled_date} already exists"` checked
before the insert/update. The PATCH merge uses `_merged` for the two dates; `note` is taken literally.
Logging and the header:

```python
    batch.label = f"Added the vest-date exception {exc.scheduled_date} → {exc.actual_date}"
```

Edits and deletes say "Edited" and "Deleted".

- [ ] **Step 5: Pins.**
  - `tests/test_changelog_pin.py`: add `create_vest_date_exception`, `update_vest_date_exception` and
    `delete_vest_date_exception` to `LOGGED["comp.py"]`. Task 6 adds `create_review`.
  - `app/services/snapshot.py` `EXPORTED_TABLES`: add `(VestDateException, "vest_date_exceptions")` right
    after `(RsuGrant, "rsu_grants")`, plus the import. Update `tests/test_export_api.py`'s table-list pin.
  - `app/services/read_cache.py`: add `VestDateException` to `WITHHOLDING_TABLES` (after `RsuGrant`) and
    to `PROJECTION_TABLES` (after `RsuGrant`), plus the import. In `tests/test_projection_cache.py`,
    `len(PROJECTION_TABLES) == 16` becomes `17`.

- [ ] **Step 6: Thread the map and the prior-day close through every consumer.**

`api/comp.py`:

```python
def _grant_out(grant: RsuGrant, today: date, exceptions: Mapping[date, date] | None = None) -> RsuGrantOut:
    events = rsu_vesting.schedule(grant, exceptions)
    vested = sum(shares for vest_date, shares in events if vest_date <= today)
    return RsuGrantOut(
        ...,  # every stored column, including the Task 4 ones
        # The grant's TERM, not its non-empty tranches: schedule() drops zero-share quarters.
        vest_count=rsu_vesting.vest_count(grant.cliff_pct, grant.step_pct),
        vested_shares=vested,
        unvested_shares=grant.shares - vested,
    )
```

- `list_grants`, `create_grant` and `update_grant` load `await load_vest_exceptions(db)` and pass it.
- `_unvested_shares(grants, today, exceptions)` passes the map. Its only caller is `vesting_schedule`.
- In `vesting_schedule`:
  - Load the map once: `exceptions = await load_vest_exceptions(db)`, and
    `moved_from = {actual: scheduled for scheduled, actual in exceptions.items()}`.
  - Schedule with `rsu_vesting.schedule(grant, exceptions)`.
  - Price each past vest with
    `priced = rsu_vesting.prior_close(bar_days, bar_closes, vest_date) if is_past else None`, then
    `fmv = priced[1] if priced else None` and `fmv_date = priced[0] if priced else None`.
  - Set `VestOut.moved_from = moved_from.get(vest_date)`.
  - `VestDayOut.moved_from` takes the group's first row's value.
  - Delete the comment that says zero-share tranches stay. Replace it with one saying `schedule()` drops them.
  - `_close_on_or_before` stays: taxes' reconciliation imports it for a different purpose. Grep before
    deleting anything.

`api/taxes.py`, the withholding vest block:
- Load the map once beside `_employer_bars`.
- Call `rsu_vesting.schedule(grant, exceptions)`.
- Price past vests with `priced = rsu_vesting.prior_close(bar_days, bar_closes, vest_date)` and
  `close = priced[1] if priced else None`.
- Update the comment: "the prior trading day's close — the employer's taxable FMV (2026-12-06 spec §2.5)".
- Remove the `_close_on_or_before` import only if nothing else in the file uses it (grep).

`api/projection.py` `_scheduled_vests`, `api/portfolio.py` (the unvested-awards block) and
`api/calendar.py` `_load_sources`: load the map once and pass it. In
`services/calendar/generators/rsu.py`, `resolve(grants, exceptions=None)` passes it to
`rsu_vesting.schedule(grant, exceptions)`. The calendar's `_load_sources` calls
`resolve_vests(grants, await load_vest_exceptions(db))`.

- [ ] **Step 7: Run the whole suite and fix the pins this task moved (re-derive, never weaken):**
  - **December dates:**
    - `tests/test_withholding_api.py`'s `seed_grants` "3rd-Wednesday grid" (a Dec 16 2026 vest is now Dec 9);
    - calendar keys or tests with a December `rsu:vest:` date;
    - projection month buckets.
  - **Zero tranches:** `test_rsu_api.py::test_schedule_emits_the_zero_share_tranches_of_a_tiny_grant`
    becomes `test_schedule_omits_the_zero_share_tranches_of_a_tiny_grant`. The 5-share grant then has 5
    vests of 1 share on the quarters where the cumulative floor ticks: k = 3, 6, 9, 12, 15. Re-derive the
    dates from the grid. The pricing pin moves to the first REAL vest.
  - **Prior-day pricing:** tests that price a past vest at the vest-day bar now get the previous bar. The
    `priced_employer` fixture's bars decide the new expected values. Re-derive each and comment the
    arithmetic ("the bar BEFORE the vest").
  - **Fakes:** `tests/calendar/test_generators.py`'s `SimpleNamespace` grants need `step_pct=Decimal("0.0625")`.
    `tests/test_calendar_api.py`'s `counting_schedule(grant)` monkeypatch must accept
    `(grant, exceptions=None)`.

  Run: `... -m pytest -q -n 4`. Remaining failures should only be the Task 4/5 territory: events and
  grants payload shapes. List them.

- [ ] **Step 8: Commit:** `feat(comp): vest-date exceptions + prior-day vest value across every vest consumer`.

---

### Task 4: Grants API: special kind, step, grant facts, review link, pending

**Files:**
- Modify: `backend/app/schemas/comp.py`, `backend/app/api/comp.py`
- Test: `backend/tests/test_rsu_api.py`

- [ ] **Step 1: Failing tests** (append to `tests/test_rsu_api.py`):

```python
async def test_special_two_year_grant_with_statement_facts(auth_client, frozen_today):
    created = await create_grant(
        auth_client, kind="special", label="A special", shares=45, grant_price="125.0000",
        cliff_pct="0.125", step_pct="0.125", first_vest_date="2025-03-19",
        grant_date="2024-12-11", grant_value="5600", award_id="  X-123  ",
    )
    assert created["kind"] == "special"
    assert created["step_pct"] == "0.1250"
    assert created["vest_count"] == 8
    assert created["grant_date"] == "2024-12-11"
    assert created["grant_value"] == "5600.00"
    assert created["award_id"] == "X-123"  # trimmed
    assert created["value_at_grant"] == "5600.00"  # the stated value wins over shares x price
    assert created["pending"] is False  # granted before the pinned day
    assert created["comp_event_id"] is None


async def test_pending_while_the_grant_date_is_ahead(auth_client, frozen_today):
    created = await create_grant(
        auth_client, label="Future", grant_date="2025-02-01", first_vest_date="2025-06-18",
        kind="refresh", cliff_pct="0.0625",
    )
    assert created["pending"] is True
    assert created["value_at_grant"] == "31584.00"  # 700 x 45.12 when no value is stated


@pytest.mark.parametrize(
    ("overrides", "detail"),
    [
        ({"kind": "bonus"}, "kind must be 'new_hire', 'refresh' or 'special'"),
        ({"step_pct": "0"}, "step_pct must be in (0, 1]"),
        ({"cliff_pct": "0.0625", "step_pct": "0.125"},
         "cliff_pct must leave a whole number of 12.5% quarterly vests"),
        ({"grant_date": "2024-09-19"}, "first_vest_date must be on or after grant_date"),
        ({"grant_value": "-1"}, "grant_value must be >= 0"),
        ({"comp_event_id": 999}, "comp_event_id does not name a comp review"),
    ],
)
async def test_grant_validation_new_fields(auth_client, overrides, detail):
    resp = await auth_client.post(GRANTS, json=grant_payload(**overrides))
    assert resp.status_code == 422, resp.text
    assert resp.json()["detail"] == detail


async def test_award_id_is_unique_across_grants(auth_client):
    await create_grant(auth_client, award_id="X-1")
    dup = await auth_client.post(GRANTS, json=grant_payload(label="Other", award_id="X-1"))
    assert dup.status_code == 409
    assert dup.json()["detail"] == "award ID 'X-1' is already on another grant"


async def test_blank_award_id_stores_null(auth_client):
    created = await create_grant(auth_client, award_id="   ")
    assert created["award_id"] is None
```

The existing kind-error pin at ≈ L138 changes to the three-kind sentence. Update it.

- [ ] **Step 2: Run.** Expected: FAIL.

- [ ] **Step 3: Implement.**

Schemas: `RsuGrantIn` gains:

```python
    step_pct: Decimal = Decimal("0.0625")
    grant_date: date | None = None
    grant_value: Decimal | None = None
    award_id: str | None = Field(default=None, max_length=40)
    comp_event_id: int | None = Field(default=None, ge=1, le=2**31 - 1)
```

`RsuGrantUpdate` gains the same five fields, all `None`-defaulted. `step_pct` is NOT NULL (null is a
no-op); the other four are nullable (null clears). `RsuGrantOut` gains `step_pct`, `grant_date`,
`grant_value`, `award_id`, `comp_event_id`, `pending: bool` and `value_at_grant: Decimal | None`.

`api/comp.py`:
- `GRANT_KINDS = ("new_hire", "refresh", "special")`, with error text
  `"kind must be 'new_hire', 'refresh' or 'special'"`.
- `_validated_grant` gains `step_pct`, `grant_date`, `grant_value` and `award_id` parameters, and returns
  them in its dict:

```python
    quantized_step = quantize_price(step_pct, "step_pct", max_abs=CLIFF_MAX_ABS)
    if not 0 < quantized_step <= 1:
        raise HTTPException(status_code=422, detail="step_pct must be in (0, 1]")
    try:
        count = rsu_vesting.vest_count(quantized_cliff, quantized_step)
    except ValueError:
        raise HTTPException(
            status_code=422,
            detail=(
                "cliff_pct must leave a whole number of "
                f"{rsu_vesting.step_label(quantized_step)}% quarterly vests"
            ),
        ) from None
    if count > rsu_vesting.MAX_VESTS:
        raise HTTPException(
            status_code=422, detail=f"a grant may have at most {rsu_vesting.MAX_VESTS} vests"
        )
    if grant_date is not None:
        require_reasonable_date(grant_date, "grant_date")
        if first_vest_date < grant_date:
            raise HTTPException(
                status_code=422, detail="first_vest_date must be on or after grant_date"
            )
    value = None
    if grant_value is not None:
        value = quantize_money(grant_value, "grant_value") + ZERO
        if grant_value < 0 or value < 0:
            raise HTTPException(status_code=422, detail="grant_value must be >= 0")
    clean_award = (award_id or "").strip() or None
```

  This replaces the old cliff `try` block. Return the dict with `step_pct`, `grant_date`,
  `grant_value=value` and `award_id=clean_award` added.
- New helpers:

```python
async def _require_free_award_id(db, award_id: str | None, exclude_id: int | None = None) -> None:
    if award_id is None:
        return
    query = select(RsuGrant).where(RsuGrant.award_id == award_id)
    if exclude_id is not None:
        query = query.where(RsuGrant.id != exclude_id)
    if (await db.execute(query)).scalars().first() is not None:
        raise HTTPException(status_code=409, detail=f"award ID {award_id!r} is already on another grant")


async def _require_review(db, comp_event_id: int | None) -> None:
    if comp_event_id is not None and await db.get(CompEvent, comp_event_id) is None:
        raise HTTPException(status_code=422, detail="comp_event_id does not name a comp review")
```

- `create_grant` and `update_grant` pass the new fields through `_validated_grant`, merging per the null
  rules. They call `_require_free_award_id` (update excludes its own id) and `_require_review`, and store
  `comp_event_id`.
- `_grant_out` echoes the new columns, plus:

```python
        pending=grant.grant_date is not None and grant.grant_date > today,
        value_at_grant=(
            grant.grant_value
            if grant.grant_value is not None
            else (Decimal(grant.shares) * grant.grant_price).quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP) + ZERO
        ),
```

  `value_at_grant` is never null for a stored grant. Type it `Decimal | None` anyway for the GET-degrade law.

- [ ] **Step 4: Run** `tests/test_rsu_api.py`. Update the existing full-body pins (`created` dicts) to
  include the new keys, then run the full suite.
- [ ] **Step 5: Commit:** `feat(comp): special grants, per-grant step and statement facts on grants`.

---

### Task 5: Reviews: columns, statement metrics, checks; seed and drift by link

**Files:**
- Modify: `backend/app/services/comp_calc.py`, `backend/app/schemas/comp.py`, `backend/app/api/comp.py`
- Test:
  - `backend/tests/test_comp_calc.py` (create if absent; else extend)
  - `backend/tests/test_paycheck_comp_api.py` (the events half ≈ L960–1300)
  - `backend/tests/test_changelog_comp.py`
  - `backend/tests/test_rsu_api.py` (seed and drift tests ≈ L634–682)

- [ ] **Step 1: Failing unit tests for the math** (`tests/test_comp_calc.py`):

```python
from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from app.services.comp_calc import metrics, rsu_checks, unvested_check


def review(**over):
    base = dict(
        id=1, label="FY31 Focal", current_base=Decimal("100000"), new_base=Decimal("110000"),
        unvested_rsus=Decimal("130"), unvested_value=Decimal("40000"), unvested_as_of=date(2030, 3, 27),
        refresh_rsus=Decimal("80"), grant_price=Decimal("250"), split_factor=1,
        stated_annual_pay=Decimal("130000"), grant_date=date(2030, 3, 11),
    )
    base.update(over)
    return SimpleNamespace(**base)


def grant(**over):
    base = dict(
        id=10, label="FY31 grant", kind="refresh", shares=80, grant_price=Decimal("250"),
        grant_value=Decimal("20000"), grant_date=date(2030, 3, 11), first_vest_date=date(2030, 6, 19),
        cliff_pct=Decimal("0.0625"), step_pct=Decimal("0.0625"), vest_quantum=1,
    )
    base.update(over)
    return SimpleNamespace(**base)


def test_statement_metrics_take_unvested_as_stated_and_exclude_specials_from_annual_pay():
    special = grant(id=11, label="Special", kind="special", shares=12, grant_value=Decimal("3000"))
    out = metrics(review(), [grant(), special])
    assert out["equity_delta"] == Decimal("23000.00")  # focal 20000 + special 3000
    assert out["annual_pay"] == Decimal("130000.00")  # 110000 + focal only
    assert out["annual_pay_status"] == "match"
    assert out["unvested_equity"] == Decimal("40000.00")  # as stated, already including the grants
    assert out["unvested_before"] == Decimal("17000.00")  # 40000 - 23000
    assert out["tc_before"] == Decimal("117000.00")  # 100000 + 17000
    assert out["tc_after"] == Decimal("150000.00")  # 110000 + 40000 — no double count
    assert out["equity_delta_pct"] == Decimal("1.352941")  # 23000 / 17000


def test_legacy_review_without_linked_grants_falls_back_to_its_own_pair():
    out = metrics(review(stated_annual_pay=None), [])
    assert out["equity_delta"] == Decimal("20000.00")  # refresh_rsus x grant_price
    assert out["annual_pay_status"] is None


def test_rsu_checks_ceil_in_statement_units_then_scale_by_the_split():
    # A pre-split statement: 4 statement shares at a 1000 conversion price for 3500 of value,
    # stored as 40 shares today (split 10).
    r = review(grant_price=Decimal("1000"), split_factor=10)
    g = grant(shares=40, grant_value=Decimal("3500"))
    assert rsu_checks(r, [g]) == [
        {"grant_id": 10, "label": "FY31 grant", "expected_shares": 40, "shares": 40, "status": "match"}
    ]
    assert rsu_checks(r, [grant(shares=30, grant_value=Decimal("3500"))])[0]["status"] == "differs"


def test_unvested_check_counts_grants_made_by_the_as_of_date_and_vests_after_it():
    older = grant(id=9, label="Older", shares=160, grant_value=None, grant_date=date(2028, 3, 8),
                  first_vest_date=date(2028, 6, 21))
    newer = grant()
    later = grant(id=12, label="Later", grant_date=date(2030, 12, 11), first_vest_date=date(2031, 3, 19))
    out = unvested_check(review(unvested_rsus=Decimal("130")), [older, newer, later], {})
    # Older: 160 over 16 quarters from Jun 2028 = 10/quarter; vests on or before Mar 27 2030 are
    # Jun 2028 ... Mar 2030 = 8 quarters -> 80 vested, 80 unvested. Newer: 80, nothing vested yet.
    # Later: granted after the as-of date — not on that statement.
    assert out["dashboard_shares"] == 160
    assert out["stated_shares"] == 130
    assert (out["difference"], out["status"]) == (30, "differs")
    assert out["by_grant"] == [
        {"grant_id": 9, "label": "Older", "unvested_shares": 80},
        {"grant_id": 10, "label": "FY31 grant", "unvested_shares": 80},
    ]
    assert out["undated_grants"] == []


def test_unvested_check_is_incomplete_while_a_grant_has_no_date():
    out = unvested_check(review(), [grant(grant_date=None)], {})
    assert out["status"] == "incomplete"
    assert out["undated_grants"] == ["FY31 grant"]


def test_unvested_check_needs_a_count_and_a_date():
    assert unvested_check(review(unvested_as_of=None), [grant()], {}) is None
```

Re-derive the `Older` arithmetic before running. The first vest is Jun 21 2028 (3rd Wed of June 2028:
Jun 1 2028 is a Thursday, so the Wednesdays are the 7th, 14th and 21st). The quarters then run Sep 2028,
Dec 2028 (2nd Wed), Mar 2029, Jun 2029, Sep 2029, Dec 2029 and Mar 2030 (3rd Wed = Mar 20 ≤ Mar 27).
That is 8 vests of 10 = 80 vested. If your count differs, recompute from the grid; do not bend the engine.

- [ ] **Step 2: Implement `comp_calc`.** Keep `half_up2`, `pct6`, `_product` and `_ratio`, and rewrite
  `metrics` plus two checks:

```python
import math  # noqa: F401  (if unused, drop)
from collections.abc import Mapping, Sequence
from datetime import date
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal

from app.services import rsu_vesting

# Statement annual pay is new base + the focal grant's TARGET value (specials excluded); a
# match within a dollar absorbs the statement's own rounding.
ANNUAL_PAY_TOLERANCE = Decimal("1")


def grant_value(grant) -> Decimal:
    """The stated target value, else shares x grant price (today's units on both sides)."""
    if grant.grant_value is not None:
        return grant.grant_value
    return Decimal(grant.shares) * grant.grant_price


def metrics(event, grants: Sequence = ()) -> dict:
    """One review's computed columns (2026-12-06 spec §4.2). `grants` are the review's LINKED
    grants; with none, the legacy pair refresh_rsus x grant_price stands in for the focal value."""
    current_base = event.current_base
    new_base = event.new_base
    base_after = current_base if new_base is None else new_base
    if grants:
        focal = [g for g in grants if g.kind != "special"]
        special = [g for g in grants if g.kind == "special"]
        focal_value = sum((grant_value(g) for g in focal), ZERO) if focal else None
        special_value = sum((grant_value(g) for g in special), ZERO) if special else None
    else:
        focal_value = _product(event.refresh_rsus, event.grant_price)
        special_value = None
    equity_delta = (
        None
        if focal_value is None and special_value is None
        else (ZERO if focal_value is None else focal_value)
        + (ZERO if special_value is None else special_value)
    )
    unvested = event.unvested_value
    unvested_before = (
        None
        if unvested is None
        else max(ZERO, unvested - (ZERO if equity_delta is None else equity_delta))
    )
    base_delta = None if new_base is None else new_base - current_base
    annual_pay = base_after + (ZERO if focal_value is None else focal_value)
    stated = event.stated_annual_pay
    return {
        "base_delta": None if base_delta is None else half_up2(base_delta),
        "base_delta_pct": _ratio(base_delta, current_base),
        "unvested_equity": None if unvested is None else half_up2(unvested),
        "unvested_before": None if unvested_before is None else half_up2(unvested_before),
        "equity_delta": None if equity_delta is None else half_up2(equity_delta),
        "equity_delta_pct": _ratio(equity_delta, unvested_before),
        "annual_pay": half_up2(annual_pay),
        "annual_pay_status": (
            None
            if stated is None
            else ("match" if (annual_pay - stated).copy_abs() < ANNUAL_PAY_TOLERANCE else "differs")
        ),
        "tc_before": half_up2(
            current_base + (ZERO if unvested_before is None else unvested_before)
        ),
        "tc_after": half_up2(base_after + (ZERO if unvested is None else unvested)),
    }


def rsu_checks(event, grants: Sequence) -> list[dict]:
    """ceil(value / conversion price) per linked grant with a stated value, in STATEMENT units,
    scaled to today's by the split factor (2026-12-06 spec §4.3)."""
    price = event.grant_price
    if price is None or price <= 0:
        return []
    out: list[dict] = []
    for grant in grants:
        if grant.grant_value is None:
            continue
        statement_shares = int((grant.grant_value / price).to_integral_value(rounding=ROUND_CEILING))
        expected = statement_shares * event.split_factor
        out.append(
            {
                "grant_id": grant.id,
                "label": grant.label,
                "expected_shares": expected,
                "shares": grant.shares,
                "status": "match" if expected == grant.shares else "differs",
            }
        )
    return out


def unvested_check(event, grants: Sequence, exceptions: Mapping[date, date]) -> dict | None:
    """Dashboard unvested shares on the statement's as-of day vs the stated count (spec §4.3).
    `grants` is EVERY grant: the statement's total covers everything held, not just this
    review's. Grants made after the as-of day were not on that statement."""
    if event.unvested_rsus is None or event.unvested_as_of is None:
        return None
    as_of = event.unvested_as_of
    stated = int(
        (event.unvested_rsus * event.split_factor).to_integral_value(rounding=ROUND_HALF_UP)
    )
    undated: list[str] = []
    by_grant: list[dict] = []
    total = 0
    for grant in grants:
        if grant.grant_date is None:
            undated.append(grant.label)
            continue
        if grant.grant_date > as_of:
            continue
        try:
            tranches = rsu_vesting.schedule(grant, exceptions)
        except (ValueError, OverflowError):
            undated.append(f"{grant.label} (cannot be scheduled)")
            continue
        unvested = sum(shares for day, shares in tranches if day > as_of)
        if unvested:
            by_grant.append({"grant_id": grant.id, "label": grant.label, "unvested_shares": unvested})
        total += unvested
    status = "incomplete" if undated else ("match" if total == stated else "differs")
    return {
        "as_of": as_of,
        "stated_shares": stated,
        "dashboard_shares": total,
        "difference": total - stated,
        "status": status,
        "by_grant": by_grant,
        "undated_grants": undated,
    }
```

Rewrite the module docstring so it describes the statement semantics: the stated unvested includes the new
grants, so `tc_after` no longer adds the grant again.

- [ ] **Step 3: Schemas.**

`CompEventIn`:

```python
REVIEW_FIELDS_DOC = "statement units when split_factor > 1"  # (comment, not code)

class CompEventIn(BaseModel):
    label: str | None = Field(default=None, max_length=60)
    cycle: str = "standard"
    level: str | None = Field(default=None, max_length=60)
    focal_year: int | None = None
    base_effective_date: date | None = None
    grant_date: date | None = None
    current_base: Decimal
    new_base: Decimal | None = None
    unvested_rsus: Decimal | None = None
    unvested_value: Decimal | None = None
    unvested_as_of: date | None = None
    refresh_rsus: Decimal | None = None
    grant_price: Decimal | None = None
    split_factor: int = 1
    stated_annual_pay: Decimal | None = None
    notes: str | None = None
```

- `CompEventUpdate`: every field optional. `label`, `cycle`, `focal_year`, `current_base` and
  `split_factor` are NOT NULL, so their null is a no-op; every other null clears.
- `CompEventOut`: every stored column (no `unvested_price`), plus the computed fields: `base_delta`,
  `base_delta_pct`, `unvested_equity`, `unvested_before`, `equity_delta`, `equity_delta_pct`,
  `annual_pay`, `annual_pay_status: str | None`, `tc_before`, `tc_after`, `grant_ids: list[int]`,
  `rsu_checks: list[RsuCheckOut]` and `unvested_check: UnvestedCheckOut | None`.
- New shapes:

```python
class RsuCheckOut(BaseModel):
    grant_id: int
    label: str
    expected_shares: int
    shares: int
    status: str  # 'match' | 'differs'


class UnvestedGrantOut(BaseModel):
    grant_id: int
    label: str
    unvested_shares: int


class UnvestedCheckOut(BaseModel):
    as_of: date
    stated_shares: int
    dashboard_shares: int
    difference: int
    status: str  # 'match' | 'differs' | 'incomplete'
    by_grant: list[UnvestedGrantOut]
    undated_grants: list[str]
```

`SeedCandidateOut` is re-keyed by review:

```python
class SeedCandidateOut(BaseModel):
    comp_event_id: int
    review_label: str
    focal_year: int
    label: str
    kind: str
    # refresh_rsus x split_factor at 4dp — a form prefill; the grant writer enforces whole shares.
    shares: Decimal
    grant_price: Decimal  # conversion price / split_factor, 4dp
    vest_quantum: int  # the split factor: pre-split grants vest in whole pre-split shares
    grant_date: date | None
    first_vest_date: date
```

- [ ] **Step 4: Routes.**
  - `REVIEW_CYCLES = ("standard", "accelerated", "off_cycle")`.
  - `_validated_event` gains every new column:
    - `label`: stripped; blank → 422 "label must not be blank". On create, an absent label defaults to
      `f"{focal_year} focal"`.
    - `cycle`: must be in `REVIEW_CYCLES`, else 422 "cycle must be 'standard', 'accelerated' or 'off_cycle'".
    - `level`: stripped or None.
    - `focal_year`: defaults to `base_effective_date.year`. Both absent → 422
      "focal_year or base_effective_date is required".
    - Dates: `require_reasonable_date` on each.
    - `unvested_value` and `stated_annual_pay`: `quantize_money` (default bound = Numeric(14,2)), each ≥ 0
      → else "<field> must be >= 0".
    - `split_factor`: 1..1000 → else "split_factor must be between 1 and 1000".
  - `PRICE_FIELDS` becomes `("grant_price",)`.
  - `_require_free_review_label(db, label, exclude_id=None)` → 409
    `f"a comp review named {label!r} already exists"`. It replaces `_require_free_focal_year`; delete that.
  - `list_events`:
    - Load the reviews, every grant and the exception map once.
    - Order the reviews in Python: `key=lambda e: (e.base_effective_date or date(e.focal_year, 1, 1), e.id)`.
    - Build each row with `_event_out(event, linked, grants, exceptions)`, where
      `linked = [g for g in grants if g.comp_event_id == event.id]`:

```python
def _event_out(event, linked, grants, exceptions) -> CompEventOut:
    return CompEventOut(
        id=event.id, label=event.label, cycle=event.cycle, level=event.level,
        focal_year=event.focal_year, base_effective_date=event.base_effective_date,
        grant_date=event.grant_date, current_base=event.current_base, new_base=event.new_base,
        unvested_rsus=event.unvested_rsus, unvested_value=event.unvested_value,
        unvested_as_of=event.unvested_as_of, refresh_rsus=event.refresh_rsus,
        grant_price=event.grant_price, split_factor=event.split_factor,
        stated_annual_pay=event.stated_annual_pay, notes=event.notes,
        grant_ids=[g.id for g in linked],
        rsu_checks=rsu_checks(event, linked),
        unvested_check=unvested_check(event, grants, exceptions),
        **metrics(event, linked),
    )
```

  - `create_event`, `update_event` and `delete_event` echo through `_event_out` the same way. Load what
    it needs after the write.
  - Batch labels become `f'Added the comp review "{event.label}"'`, then "Edited …" and "Deleted …".
  - `delete_event` first nulls each linked grant's `comp_event_id` with
    `before = row_image(grant); grant.comp_event_id = None; batch.record_update(grant, before)`, then
    `record_delete(event)` and `db.delete(event)`. The batch's Undo then restores the review AND the links.
  - The `/vesting-schedule` seed candidates and drift warnings follow links. Replace the year-keyed block
    with:

```python
    reviews = list((await db.execute(select(CompEvent))).scalars())
    linked_by_review: dict[int, list[RsuGrant]] = {}
    for grant in grants:
        if grant.comp_event_id is not None:
            linked_by_review.setdefault(grant.comp_event_id, []).append(grant)
    unlinked_focal_years = {
        g.focal_year for g in grants if g.comp_event_id is None and g.kind != "special"
    }
    seed_candidates = []
    drift_warnings = []
    for review in sorted(reviews, key=lambda e: (e.base_effective_date or date(e.focal_year, 1, 1), e.id)):
        focal_grants = [g for g in linked_by_review.get(review.id, []) if g.kind != "special"]
        if focal_grants:
            if review.refresh_rsus is not None:
                expected = review.refresh_rsus * review.split_factor
                held = sum(g.shares for g in focal_grants)
                if Decimal(held) != expected:
                    drift_warnings.append(
                        f"{review.label}: its focal grants hold {held} shares; "
                        f"the statement lists {format(expected.normalize(), 'f')}"
                    )
            continue
        if (
            MIN_FOCAL_YEAR <= review.focal_year <= MAX_FOCAL_YEAR
            and review.focal_year not in unlinked_focal_years
            and review.refresh_rsus is not None and review.refresh_rsus > ZERO
            and review.grant_price is not None and review.grant_price > ZERO
        ):
            split = review.split_factor
            seed_candidates.append(SeedCandidateOut(
                comp_event_id=review.id, review_label=review.label, focal_year=review.focal_year,
                label=f"{review.label} grant"[:60], kind="refresh",
                shares=(review.refresh_rsus * split).quantize(PRICE_QUANTUM),
                grant_price=(review.grant_price / split).quantize(PRICE_QUANTUM, rounding=ROUND_HALF_UP),
                vest_quantum=split, grant_date=review.grant_date,
                first_vest_date=(
                    rsu_vesting.suggest_first_vest(review.grant_date, QUARTERLY, QUARTERLY)
                    if review.grant_date is not None
                    else rsu_vesting.vest_grid_date(review.focal_year, 6)
                ),
            ))
```

  `QUARTERLY = rsu_vesting.QUARTERLY_STEP`. Import `PRICE_QUANTUM` from money.

- [ ] **Step 5: Route tests.** Rewrite the events half of `tests/test_paycheck_comp_api.py` with invented
  numbers:
  - `event_payload` now has `label`, `unvested_value` (no `unvested_price`), `base_effective_date`, etc.
  - Duplicate `focal_year` succeeds (two reviews, one year). A duplicate `label` is a 409.
  - Ordering is by effective date.
  - The computed columns are pinned to hand-derived values, as `test_comp_calc` does.
  - The validation sentences for `cycle`, `split_factor`, a blank label and a missing year.
  - Deleting a review keeps its grants, nulls the link and returns `x-change-batch`. Undo
    (`POST /api/v1/activity/{batch}/undo`; find the exact route in `api/activity.py`) restores both the
    review and the grant's `comp_event_id`.
  - `GET /events` carries `grant_ids`, `rsu_checks` and `unvested_check` for a linked grant.

  In `tests/test_changelog_comp.py`, the focal-year-reuse 409 test (≈ L122–137) becomes label reuse.
  Undoing a delete after a new review took the same LABEL refuses with the replay sentence.

  In `tests/test_rsu_api.py`, the seed and drift tests (≈ L634–682) are rewritten for links, with the
  seed-candidate shape above. Cover:
  - a review with no linked focal grant offers one candidate;
  - a linked one does not;
  - an unlinked same-year focal grant suppresses it;
  - a split-10 review prefills 10× shares, price ÷ 10 and quantum 10;
  - drift text for a mismatched link.

- [ ] **Step 6: Run** the whole suite (`-n 4`). Fix only what this task moved.
- [ ] **Step 7: Commit:** `feat(comp): statement-shaped comp reviews with checks; seed and drift by link`.

---

### Task 6: One-step review: `POST /comp/reviews/preview` and `POST /comp/reviews`

**Files:**
- Modify: `backend/app/schemas/comp.py`, `backend/app/api/comp.py`, `tests/test_changelog_pin.py`
- Test: `backend/tests/test_comp_reviews_api.py` (new)

- [ ] **Step 1: Failing tests** (`tests/test_comp_reviews_api.py`). Use invented numbers:

```python
REVIEWS = "/api/v1/comp/reviews"
PREVIEW = "/api/v1/comp/reviews/preview"
EVENTS = "/api/v1/comp/events"
GRANTS = "/api/v1/comp/rsu-grants"


def statement(**over) -> dict:
    body = {
        "label": "FY31 Accelerated Focal", "cycle": "accelerated", "level": "Engineer V",
        "current_base": "200000", "new_base": "220000", "base_effective_date": "2030-12-01",
        "grant_date": "2030-12-11", "grant_price": "123.45", "split_factor": 1,
        "unvested_rsus": "600", "unvested_value": "74070", "unvested_as_of": "2030-12-20",
        "stated_annual_pay": "270000",
        "grants": [
            {"label": "FY31 Accelerated Focal Grant", "kind": "refresh", "shares": 406, "grant_value": "50000"},
            {"label": "FY31 Special Grant", "kind": "special", "shares": 49, "grant_value": "6000",
             "cliff_pct": "0.125", "step_pct": "0.125"},
        ],
    }
    body.update(over)
    return body


async def test_preview_checks_suggests_and_writes_nothing(auth_client):
    resp = await auth_client.post(PREVIEW, json=statement())
    assert resp.status_code == 200, resp.text
    body = resp.json()
    # ceil(50000 / 123.45) = ceil(405.02) = 406; ceil(6000 / 123.45) = ceil(48.6) = 49
    assert [(g["expected_shares"], g["shares_status"]) for g in body["grants"]] == [(406, "match"), (49, "match")]
    # Dec 11 + 3 months = Mar 11 -> the 3rd Wednesday of Mar 2031 (Mar 19)
    assert [g["suggested_first_vest_date"] for g in body["grants"]] == ["2031-03-19", "2031-03-19"]
    assert body["grants"][1]["vest_count"] == 8
    assert body["review"]["annual_pay"] == "270000.00"  # 220000 + 50000; the special is excluded
    assert body["review"]["annual_pay_status"] == "match"
    assert body["unvested_check"]["dashboard_shares"] == 455  # nothing else held; 406 + 49
    assert body["problems"] == []
    assert (await auth_client.get(EVENTS)).json() == []  # nothing saved


async def test_preview_reports_conflicts_instead_of_409(auth_client):
    assert (await auth_client.post(REVIEWS, json=statement())).status_code == 201
    body = (await auth_client.post(PREVIEW, json=statement())).json()
    assert body["problems"] == [
        "A comp review named 'FY31 Accelerated Focal' already exists",
        "A grant named 'FY31 Accelerated Focal Grant' already exists",
        "A grant named 'FY31 Special Grant' already exists",
    ]


async def test_create_writes_review_and_linked_grants_in_one_undoable_batch(auth_client):
    resp = await auth_client.post(REVIEWS, json=statement())
    assert resp.status_code == 201, resp.text
    batch = resp.headers["x-change-batch"]
    body = resp.json()
    event = body["event"]
    assert event["label"] == "FY31 Accelerated Focal" and event["focal_year"] == 2030
    assert sorted(event["grant_ids"]) == sorted(g["id"] for g in body["grants"])
    special = next(g for g in body["grants"] if g["kind"] == "special")
    assert (special["step_pct"], special["grant_date"], special["first_vest_date"]) == ("0.1250", "2030-12-11", "2031-03-19")
    assert special["comp_event_id"] == event["id"]
    # One Undo removes all three rows (find the undo route in api/activity.py).
    undo = await auth_client.post(f"/api/v1/activity/{batch}/undo")
    assert undo.status_code in (200, 204), undo.text
    assert (await auth_client.get(EVENTS)).json() == []
    assert (await auth_client.get(GRANTS)).json() == []


async def test_pre_split_statement_converts_units_and_sets_the_quantum(auth_client):
    body = statement(
        label="FY26 Focal", cycle="standard", grant_price="900", split_factor=10,
        base_effective_date="2024-04-01", grant_date="2024-04-10",
        unvested_rsus=None, unvested_value=None, unvested_as_of=None, stated_annual_pay=None,
        grants=[{"label": "FY26 Grant", "shares": 4, "grant_value": "3500"}],
    )
    created = (await auth_client.post(REVIEWS, json=body)).json()
    g = created["grants"][0]
    assert (g["shares"], g["grant_price"], g["vest_quantum"]) == (40, "90.0000", 10)
    assert created["event"]["rsu_checks"][0]["status"] == "match"  # ceil(3500/900)=4 -> 40


async def test_grants_need_the_conversion_price_and_grant_date(auth_client):
    resp = await auth_client.post(REVIEWS, json=statement(grant_date=None))
    assert resp.status_code == 422
    assert resp.json()["detail"] == "A review with grants needs its conversion price and grant date"


async def test_create_conflict_is_409_naming_the_first_problem(auth_client):
    await auth_client.post(REVIEWS, json=statement())
    resp = await auth_client.post(REVIEWS, json=statement(label="Another"))
    assert resp.status_code == 409
    assert resp.json()["detail"] == "A grant named 'FY31 Accelerated Focal Grant' already exists"
```

Check the activity undo route's path and method in `app/api/activity.py` and use it. A partially empty
`unvested_check` in the preview is fine as long as the dashboard count is pinned.

- [ ] **Step 2: Schemas.**

```python
class ReviewGrantIn(BaseModel):
    label: str = Field(min_length=1, max_length=60)
    kind: str = "refresh"
    shares: int  # statement units
    grant_value: Decimal | None = None
    first_vest_date: date | None = None  # null -> suggest_first_vest
    cliff_pct: Decimal = Decimal("0.0625")
    step_pct: Decimal = Decimal("0.0625")
    award_id: str | None = Field(default=None, max_length=40)
    notes: str | None = None


class ReviewIn(CompEventIn):
    grants: list[ReviewGrantIn] = Field(default_factory=list, max_length=10)


class VestPreviewOut(BaseModel):
    vest_date: date
    shares: int


class ReviewGrantPreviewOut(BaseModel):
    label: str
    kind: str
    shares: int  # today's units
    grant_price: Decimal  # today's units
    vest_quantum: int
    first_vest_date: date
    suggested_first_vest_date: date
    expected_shares: int | None  # today's units; null without a stated value
    shares_status: str | None
    vest_count: int
    vests: list[VestPreviewOut]


class ReviewMetricsOut(BaseModel):
    base_delta: Decimal | None
    base_delta_pct: Decimal | None
    unvested_equity: Decimal | None
    unvested_before: Decimal | None
    equity_delta: Decimal | None
    equity_delta_pct: Decimal | None
    annual_pay: Decimal
    annual_pay_status: str | None
    tc_before: Decimal
    tc_after: Decimal


class ReviewPreviewOut(BaseModel):
    review: ReviewMetricsOut
    grants: list[ReviewGrantPreviewOut]
    unvested_check: UnvestedCheckOut | None
    problems: list[str]


class ReviewCreatedOut(BaseModel):
    event: CompEventOut
    grants: list[RsuGrantOut]
```

- [ ] **Step 3: Routes.** In `api/comp.py`, one shared builder used by both routes:

```python
async def _review_plan(db: AsyncSession, body: ReviewIn) -> tuple[dict, list[dict], list[str]]:
    """The review's validated columns, its grants' validated columns (today's units) and the
    conflicts a save would hit — the ONE conversion both /preview and the create run, so the
    preview shows exactly what Save will store (2026-12-06 spec §5)."""
    review = _validated_event(...)  # from body, with the create defaults (label, focal_year)
    if body.grants and (review["grant_price"] is None or review["grant_date"] is None):
        raise HTTPException(
            status_code=422, detail="A review with grants needs its conversion price and grant date"
        )
    split = review["split_factor"]
    grants: list[dict] = []
    for item in body.grants:
        price = (review["grant_price"] / split).quantize(PRICE_QUANTUM, rounding=ROUND_HALF_UP)
        first_vest = item.first_vest_date or rsu_vesting.suggest_first_vest(
            review["grant_date"], item.cliff_pct, item.step_pct
        )
        grants.append(_validated_grant(
            kind=item.kind, label=item.label, focal_year=review["focal_year"],
            shares=item.shares * split, grant_price=price, first_vest_date=first_vest,
            cliff_pct=item.cliff_pct, step_pct=item.step_pct, vest_quantum=split,
            grant_date=review["grant_date"], grant_value=item.grant_value, award_id=item.award_id,
        ) | {"notes": item.notes})
    problems: list[str] = []
    if (await db.execute(select(CompEvent).where(CompEvent.label == review["label"]))).scalars().first():
        problems.append(f"A comp review named {review['label']!r} already exists")
    seen: set[str] = set()
    for fields in grants:
        label = fields["label"]
        taken = (await db.execute(select(RsuGrant).where(RsuGrant.label == label))).scalars().first()
        if taken is not None or label in seen:
            problems.append(f"A grant named {label!r} already exists")
        seen.add(label)
        award = fields["award_id"]
        if award is not None and (await db.execute(select(RsuGrant).where(RsuGrant.award_id == award))).scalars().first():
            problems.append(f"Award ID {award!r} is already on another grant")
    return review, grants, problems
```

Keep `_validated_grant`'s raising contract. A bad grant row is a 422 in both routes, with the validator's
own sentence; the UI shows it as a problem.

- **`POST /comp/reviews/preview` → `ReviewPreviewOut`:**
  - Build transient `SimpleNamespace` stand-ins for the review and grants, with `id=0` for the review and
    `-1, -2, …` for the grants.
  - Compute `metrics(review_ns, grant_nss)`.
  - For each grant compute:
    - `rsu_checks` (map onto `expected_shares` / `shares_status`);
    - the suggestion (always `suggest_first_vest(grant_date, cliff, step)`, even when a date was given);
    - `vest_count`;
    - `vests` (from `rsu_vesting.schedule(ns, exceptions)`).
  - Compute `unvested_check(review_ns, existing_grants + grant_nss, exceptions)`.
  - Never write.
- **`POST /comp/reviews` (201, `ReviewCreatedOut`):**
  - Run the plan. If `problems`, raise 409 with `problems[0]` as the detail.
  - Insert the `CompEvent`, then `flush` and `record_insert`.
  - Insert each `RsuGrant(**fields, comp_event_id=event.id)`, then `flush` and `record_insert` each.
  - Set `batch.label = f'Added the comp review "{event.label}" with {n} grant(s)'`.
  - Commit through the batch, set the header, and echo via `_event_out` and `_grant_out`.
- `tests/test_changelog_pin.py`: add `create_review` to `LOGGED["comp.py"]`. If the pin's AST walk flags
  `preview_review` (it never commits), name it EXEMPT with the reason "read-only POST: computes a preview,
  writes nothing".

- [ ] **Step 4: Run** the new file, then the suite. **Step 5: Commit:** `feat(comp): record a comp review in one step, with a live preview`.

---

### Task 7: Follow-ups: `GET /comp/events/{id}/follow-ups`

**Files:**
- Create: `backend/app/services/comp_followups.py`
- Modify: `backend/app/schemas/comp.py`, `backend/app/api/comp.py`
- Test:
  - `backend/tests/test_comp_followups.py` (pure)
  - `backend/tests/test_comp_reviews_api.py` (route)

- [ ] **Step 1: Failing pure tests.**

```python
from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from app.services.comp_followups import eligible_pay


def profile(effective, salary, periods=24):
    return SimpleNamespace(effective_date=effective, annual_salary=Decimal(salary), pay_periods_per_year=periods)


def test_eligible_pay_sums_real_paydays_with_the_raise_from_its_effective_date():
    # Sep 1 2026 – Feb 26 2027: 12 semi-monthly paydays (Feb 26 2027 is the month-end payday,
    # moved back from Sunday the 28th). Sep–Nov at 120000, Dec–Feb at 132000:
    # (6 x 120000 + 6 x 132000) / 24 = 63000.00
    got = eligible_pay(
        date(2026, 9, 1), date(2027, 2, 26),
        new_base=Decimal("132000"), effective=date(2026, 12, 1),
        current_base=Decimal("120000"), profiles=[profile(date(2026, 1, 1), "120000")],
    )
    assert got == Decimal("63000.00")


def test_eligible_pay_reads_older_profiles_before_the_raise():
    # A Jan 1 profile at 96000 and a Mar 1 one at 120000; the raise to 132000 is effective Jun 1.
    # Jan–Feb 4 checks x 96000, Mar–May 6 x 120000, Jun 2 x 132000 over Jan 1 – Jun 30 2026:
    # (4 x 96000 + 6 x 120000 + 2 x 132000) / 24 = 57000.00
    got = eligible_pay(
        date(2026, 1, 1), date(2026, 6, 30),
        new_base=Decimal("132000"), effective=date(2026, 6, 1), current_base=Decimal("120000"),
        profiles=[profile(date(2026, 1, 1), "96000"), profile(date(2026, 3, 1), "120000")],
    )
    assert got == Decimal("57000.00")


def test_non_semi_monthly_cadence_prorates_by_day():
    # 26 periods: prorated salary x days / 365 over Jan 1 – Jan 31 2027 (31 days) at 73000 = 6200.00
    got = eligible_pay(
        date(2027, 1, 1), date(2027, 1, 31),
        new_base=Decimal("73000"), effective=date(2026, 12, 1), current_base=Decimal("70000"),
        profiles=[profile(date(2026, 1, 1), "70000", periods=26)],
    )
    assert got == Decimal("6200.00")
```

- [ ] **Step 2: Implement `app/services/comp_followups.py`:**

```python
"""What a recorded comp review implies elsewhere (2026-12-06 spec §5.4) — pure arithmetic; the
route reads the rows. ESPP eligible pay over a purchase window = the salary each paycheck in the
window paid, summed: semi-monthly payroll pays on the real paydays (the pace strip's and the
calendar's dates), any other cadence is prorated by day."""

from collections.abc import Sequence
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

from app.services.business_days import semi_monthly_paydays

MONEY = Decimal("0.01")


def _salary_on(day, *, new_base, effective, current_base, profiles) -> Decimal:
    if day >= effective:
        return new_base
    in_force = [p for p in profiles if p.effective_date <= day]
    return in_force[-1].annual_salary if in_force else current_base


def eligible_pay(
    start: date, end: date, *, new_base: Decimal, effective: date,
    current_base: Decimal, profiles: Sequence,
) -> Decimal:
    ordered = sorted(profiles, key=lambda p: p.effective_date)
    in_force = [p for p in ordered if p.effective_date <= effective] or ordered
    periods = in_force[-1].pay_periods_per_year if in_force else 24
    salary = lambda day: _salary_on(  # noqa: E731
        day, new_base=new_base, effective=effective, current_base=current_base, profiles=ordered
    )
    if periods == 24:
        total = Decimal(0)
        year, month = start.year, start.month
        while (year, month) <= (end.year, end.month):
            for payday in semi_monthly_paydays(year, month):
                if start <= payday <= end:
                    total += salary(payday)
            year, month = (year + 1, 1) if month == 12 else (year, month + 1)
        return (total / 24).quantize(MONEY, rounding=ROUND_HALF_UP)
    total = Decimal(0)
    day = start
    while day <= end:
        total += salary(day) / 365
        day += timedelta(days=1)
    return total.quantize(MONEY, rounding=ROUND_HALF_UP)
```

Replace the lambda with a nested `def` if ruff objects. Re-check the second test's payday split by hand:
- Jan–Feb 2026: Jan 15, Jan 30, Feb 13, Feb 27 = 4 checks at 96000.
- Mar–May: 6 checks at 120000.
- Jun 15 and Jun 30 are ≥ Jun 1: 2 checks at 132000.

- [ ] **Step 3: Route.** Schemas:

```python
class PaycheckFollowUpOut(BaseModel):
    person_id: int
    person_name: str
    effective_date: date
    annual_salary: Decimal
    exists: bool
    body: ProfileIn  # from app.schemas.paycheck — POST /paycheck/profiles takes it verbatim


class EsppFollowUpOut(BaseModel):
    period_id: int
    label: str
    start_date: date
    end_date: date
    current_base: Decimal
    suggested_base: Decimal
    contribution_pct: Decimal


class ReviewFollowUpsOut(BaseModel):
    paycheck: PaycheckFollowUpOut | None
    espp_periods: list[EsppFollowUpOut]
    tax_year: int | None
```

`GET /comp/events/{event_id}/follow-ups` in `api/comp.py`:
- Who: the primary person (`primary_person(await load_people(db))`) and their profiles, ordered by
  `effective_date`.
- `paycheck`: present when the review has `new_base` and `base_effective_date`, and the person exists with
  at least one profile.
  - The source is the profile in force on `base_effective_date`, else the earliest profile.
  - `body = ProfileIn(**{column: getattr(source, column) for column in PROFILE_COPY}, person_id=..., effective_date=..., annual_salary=new_base, notes=None)`.
    `PROFILE_COPY` = `ProfileIn.model_fields` minus `person_id`, `effective_date`, `annual_salary` and `notes`.
  - `exists` = any profile with exactly that date and salary.
- `espp_periods`: periods with `period_end >= max(today, base_effective_date)` whose `eligible_pay(...)`
  differs from `semi_annual_base` by ≥ 0.01. They are ordered by `period_start`, and
  `current_base = period.semi_annual_base`.
- `tax_year` = `base_effective_date.year` or None.

Route tests in `tests/test_comp_reviews_api.py`:
- Create a profile and an ESPP period through their APIs. Find the ESPP period POST body in
  `tests/test_espp_api.py` or the schema.
- Record a review effective inside the period.
- Assert the paycheck body copies the source profile's fields with the new salary and date, and that
  `exists` is False.
- POST the body to `/api/v1/paycheck/profiles` (201), then check that `exists` flips to True.
- Assert the ESPP suggestion's arithmetic (comment it).
- A review without `new_base` has `paycheck: null`.

- [ ] **Step 4: Run.** **Step 5: Commit:** `feat(comp): follow-ups after a review — paycheck profile and ESPP eligible pay`.

---

### Task 8: Importer: create-only focal history and paycheck

**Files:**
- Modify: `backend/app/importer/apply.py` (`apply_focal_history` ≈ L912, `apply_paycheck` ≈ L935)
- Test: `backend/tests/test_importer_apply.py` (≈ L1340–1427 and the paycheck tests)

- [ ] **Step 1: Failing tests.** Rewrite the focal-history update test (≈ L1374–1427): an existing review
  for the sheet's year is **kept**. Assert:
  - `counts.updates == 0`;
  - `counts.skips == 1`;
  - the row is unchanged;
  - the sheet warning
    `"Focal History: kept the dashboard's 2027 review (2027 focal); the sheet differs in New base, Unvested value"`
    (build the exact differing set from your fixture).

  A sheet year with no review is created with `label == "<year> focal"` and `unvested_value = rsus × price`
  (2dp). If that label is already taken by another year's review, the next free `"<year> focal (2)"` is
  used. Paycheck:
  - a primary person who already has ANY profile keeps them all: no create, no update, warning
    `"Paycheck Modeler: kept your paycheck profiles — the sheet has no effective date; add a new profile dated when a raise took effect"`;
  - a person with none still gets the Jan-1-of-latest-year profile (the existing create test stays).

- [ ] **Step 2: Implement.**

```python
FOCAL_LABELS = {
    "current_base": "Current base",
    "new_base": "New base",
    "unvested_rsus": "Unvested RSUs",
    "unvested_value": "Unvested value",
    "refresh_rsus": "Refresh RSUs",
    "grant_price": "Grant price",
}


def _free_label(wanted: str, taken: set[str]) -> str:
    label, n = wanted, 2
    while label in taken:
        label, n = f"{wanted} ({n})", n + 1
    return label


async def apply_focal_history(db, parsed, report) -> None:
    """CREATE-ONLY (2026-12-06 spec §7): the dashboard's reviews hold more than the sheet can say
    (labels, dates, stated totals, linked grants), so a sheet row whose year already has a review
    is skipped and its differences reported — never written over."""
    counts = report.counts("comp_events")
    existing = list((await db.execute(select(CompEvent).order_by(CompEvent.id))).scalars())
    by_year: dict[int, CompEvent] = {}
    for event in existing:
        by_year.setdefault(event.focal_year, event)
    labels = {event.label for event in existing}
    for event in parsed.events:
        value = (
            None
            if event.unvested_rsus is None or event.unvested_price is None
            else (event.unvested_rsus * event.unvested_price).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        )
        fields = {
            "current_base": event.current_base, "new_base": event.new_base,
            "unvested_rsus": event.unvested_rsus, "unvested_value": value,
            "refresh_rsus": event.refresh_rsus, "grant_price": event.grant_price,
        }
        row = by_year.get(event.focal_year)
        if row is None:
            label = _free_label(f"{event.focal_year} focal", labels)
            labels.add(label)
            db.add(CompEvent(focal_year=event.focal_year, label=label, **fields))
            counts.creates += 1
            report.add_sample(f"comp_events[{event.focal_year}]: created")
            continue
        counts.skips += 1
        differs = [FOCAL_LABELS[name] for name, new in fields.items() if getattr(row, name) != new]
        if differs:
            report.warnings.append(
                f"Focal History: kept the dashboard's {event.focal_year} review ({row.label}); "
                f"the sheet differs in {', '.join(differs)}"
            )
```

In `apply_paycheck`, right after `primary` is resolved and before the effective-date warnings, do the
following. Hoist the `primary` lookup above the effective-date logic so this check can run first:

```python
    has_profiles = (
        await db.execute(select(PaycheckProfile.id).where(PaycheckProfile.person_id == primary.id).limit(1))
    ).first() is not None
    if has_profiles:
        counts.skips += 1
        report.warnings.append(
            "Paycheck Modeler: kept your paycheck profiles — the sheet has no effective date; "
            "add a new profile dated when a raise took effect"
        )
        return
```

The existing-row update branch then becomes unreachable. Delete it, and keep the create branch.

- [ ] **Step 3: Run** `tests/test_importer_apply.py tests/test_importer_parsers.py`, then the suite.
- [ ] **Step 4: Commit:** `fix(importer): never overwrite comp reviews or paycheck profiles`.

---

### Task 9: Assistant context, README, final gates

- [ ] **Step 1: Assistant.** `backend/app/services/assistant_context.py` `_comp` gains
  `"drift_warnings": schedule.drift_warnings`. Extend the nearest existing `_comp` test in
  `tests/test_assistant_context.py` to assert the key is present.
- [ ] **Step 2: README.** Run `rg -n "focal|vesting|3rd Wednesday" README.md docs/README* 2>/dev/null`.
  Update any sentence that now lies: one row per focal year, the 3rd Wednesday only, vest-day close pricing.
- [ ] **Step 3: Gates.**
  - `ruff check app tests` and `ruff format --check app tests`.
  - Full `pytest -q -n 4`.
  - `alembic upgrade head` + `alembic check` on the scratch DB.

  Every gate must be green, apart from failures that already exist on `main` (prove them with
  `git stash`/a clean checkout and name them).
- [ ] **Step 4: Commit:** `chore(comp): assistant sees drift warnings; docs follow the new vest rules`.

## Contract handed to the UI lane (must match exactly)

- **Endpoints:**

  | Request | Behaviour |
  |---|---|
  | `GET/POST /comp/events`, `PATCH/DELETE /comp/events/{id}` | `CompEventOut` as in Task 5 |
  | `GET /comp/events/{id}/follow-ups` | `ReviewFollowUpsOut` |
  | `POST /comp/reviews/preview` | `ReviewPreviewOut` |
  | `POST /comp/reviews` | 201 `ReviewCreatedOut` + `X-Change-Batch` |
  | `GET/POST /comp/rsu-grants`, `PATCH/DELETE /comp/rsu-grants/{id}` | `RsuGrantOut` with `step_pct`, `grant_date`, `grant_value`, `award_id`, `comp_event_id`, `pending`, `value_at_grant` |
  | `GET/POST /comp/vest-date-exceptions`, `PATCH/DELETE /comp/vest-date-exceptions/{id}` | the exception CRUD |
  | `GET /comp/vesting-schedule` | `VestOut.fmv_date`, `VestOut.moved_from`, `VestDayOut.moved_from` and the re-keyed `SeedCandidateOut` |

- **Removed:** `unvested_price` everywhere; `SeedCandidateOut.suggested_first_vest_date` and
  `suggested_label` (now `first_vest_date` and `label`).

## Self-review (run before reporting)

- Spec §2–§5, §7 and §10 each map to a task above.
- No real figures anywhere (`git diff main --stat`, then skim each test file you touched).
- Every pin you changed carries its arithmetic.
- Report:
  - the commits;
  - the test counts before and after;
  - every pin changed (old → new, why);
  - deviations from this plan;
  - pre-existing failures on main.
