"""GET /taxes/years/{year}/filing-comparison and the one-query table loader behind it
(2026-12-07 filing-status spec §11, §15.1).

Invented, deliberately round figures throughout — nothing here is anyone's real return.
"Me" earns 155000 (15 checks of a 248000 salary) and "Partner" 60000 (20 checks of 72000);
test_filing_comparison.py works the same household figure by figure. People, years, inputs
and bracket rows are seeded through the ORM, as test_taxes_api's married tests seed them;
the status figures and the marriage date go through the endpoints that own them.
"""

import re
from decimal import Decimal

import pytest
from sqlalchemy import text

from app.api import taxes as taxes_api
from app.models import Person, TaxBracket, TaxInput, TaxYear
from app.seed import seed_tax_definitions
from app.tax_keys import MARRIED_JOINT, MARRIED_SEPARATE, SINGLE
from tests.ordering_helpers import recorded_sql

YEARS = "/api/v1/taxes/years"
MARRIAGE_DATE = "/api/v1/household/marriage-date"
YEAR = 2026
URL = f"{YEARS}/{YEAR}/filing-comparison"

STATUS_TABLES = {
    SINGLE: {
        "federal": [("0.10", "0"), ("0.20", "50000")],
        "state": [("0.05", "0")],
        "medicare": [("0.0145", "0"), ("0.0235", "200000")],
        "capital_gains": [("0", "0"), ("0.15", "40000")],
    },
    MARRIED_JOINT: {
        "federal": [("0.10", "0"), ("0.20", "100000")],
        "state": [("0.05", "0")],
        "medicare": [("0.0145", "0"), ("0.0235", "250000")],
        "capital_gains": [("0", "0"), ("0.15", "80000")],
    },
    MARRIED_SEPARATE: {
        "federal": [("0.10", "0"), ("0.20", "50000")],
        "state": [("0.05", "0")],
        "medicare": [("0.0145", "0"), ("0.0235", "125000")],
        "capital_gains": [("0", "0"), ("0.15", "40000")],
    },
}
PAYROLL_TABLES = {
    "social_security": [("0.062", "0"), ("0", "150000")],
    "disability": [("0.01", "0")],
}
FIGURES = {
    SINGLE: {
        "standard_deduction": "15000",
        "state_standard_deduction": "5000",
        "state_exemption_credits": "100",
    },
    MARRIED_JOINT: {
        "standard_deduction": "30000",
        "state_standard_deduction": "10000",
        "state_exemption_credits": "200",
    },
    MARRIED_SEPARATE: {
        "standard_deduction": "15000",
        "state_standard_deduction": "5000",
        "state_exemption_credits": "100",
    },
}


@pytest.fixture
async def definitions(db):
    """Inputs FK to the definition rows, so they precede every seed."""
    await seed_tax_definitions(db)
    await db.commit()


def bracket_rows(
    status: str, jurisdiction: str, pairs: list[tuple[str, str]], person_id: int | None = None
) -> list[TaxBracket]:
    return [
        TaxBracket(
            year=YEAR,
            filing_status=status,
            jurisdiction=jurisdiction,
            person_id=person_id,
            bracket_index=index,
            rate=Decimal(rate),
            threshold=Decimal(threshold),
        )
        for index, (rate, threshold) in enumerate(pairs, start=1)
    ]


async def seed_year(
    db, auth_client, status: str, *, leave_out=(), inputs: bool = True
) -> tuple[int, int]:
    """Me + Partner, their salaries, every status' default tables and figures, and the year
    filed as `status`. `leave_out` names (status, jurisdiction) tables NOT to seed, and
    `inputs=False` leaves the year without a single input row."""
    me = Person(name="Me", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([me, partner])
    await db.flush()
    db.add(TaxYear(year=YEAR, filing_status=status))
    await db.flush()
    if inputs:
        db.add_all(
            [
                TaxInput(year=YEAR, key="annual_salary", person_id=me.id, value=Decimal("248000")),
                TaxInput(year=YEAR, key="pay_periods", person_id=me.id, value=Decimal("15")),
                TaxInput(
                    year=YEAR, key="annual_salary", person_id=partner.id, value=Decimal("72000")
                ),
                TaxInput(year=YEAR, key="pay_periods", person_id=partner.id, value=Decimal("20")),
            ]
        )
    for each in (SINGLE, MARRIED_JOINT, MARRIED_SEPARATE):
        for jurisdiction, pairs in (STATUS_TABLES[each] | PAYROLL_TABLES).items():
            if (each, jurisdiction) not in leave_out:
                db.add_all(bracket_rows(each, jurisdiction, pairs))
    await db.commit()
    for each in (SINGLE, MARRIED_JOINT, MARRIED_SEPARATE):
        await put_figures(auth_client, each, FIGURES[each])
    return me.id, partner.id


async def put_figures(auth_client, status: str, figures: dict[str, str | None]) -> None:
    resp = await auth_client.put(
        f"{YEARS}/{YEAR}/figures", json={"filing_status": status, "figures": figures}
    )
    assert resp.status_code == 200, resp.text


async def set_marriage_date(auth_client, value: str | None) -> None:
    resp = await auth_client.put(MARRIAGE_DATE, json={"marriage_date": value})
    assert resp.status_code == 200, resp.text


async def get_json(auth_client, url: str) -> dict:
    resp = await auth_client.get(url)
    assert resp.status_code == 200, resp.text
    return resp.json()


def columns(body: dict) -> dict[str, dict]:
    return {scenario["filing_status"]: scenario for scenario in body["scenarios"]}


def lines(federal, state, medicare, social_security="13020.00", disability="2150.00") -> dict:
    return {
        "federal": federal,
        "capital_gains": "0.00",
        "niit": "0.00",
        "state": state,
        "medicare": medicare,
        "social_security": social_security,
        "disability": disability,
    }


async def test_every_status_loads_in_one_query(auth_client, db, definitions):
    """`_engine_tables_by_status` is `_engine_tables` for every status at once: the same
    partition, the same order, from ONE query."""
    me_id, partner_id = await seed_year(db, auth_client, MARRIED_JOINT)
    db.add_all(
        [
            *bracket_rows(MARRIED_JOINT, "disability", [("0.013", "0")], partner_id),
            *bracket_rows(SINGLE, "disability", [("0.02", "0")], me_id),
        ]
    )
    await db.commit()
    with recorded_sql(db) as statements:
        by_status = await taxes_api._engine_tables_by_status(db, YEAR)
    assert sum(1 for sql, _ in statements if re.search(r"\bFROM tax_brackets\b", sql)) == 1
    assert set(by_status) == {SINGLE, MARRIED_JOINT, MARRIED_SEPARATE}
    for status, tables in by_status.items():
        assert tables == await taxes_api._engine_tables(db, YEAR, status), status
    defaults, person_tables = by_status[MARRIED_JOINT]
    assert person_tables == {partner_id: {"disability": [(Decimal("0.013"), Decimal("0"))]}}
    assert defaults["disability"] == [(Decimal("0.01"), Decimal("0"))]
    assert by_status[SINGLE][1] == {me_id: {"disability": [(Decimal("0.02"), Decimal("0"))]}}


async def test_a_status_without_rows_is_absent(db, definitions):
    db.add(TaxYear(year=YEAR, filing_status=SINGLE))
    await db.flush()
    db.add_all(bracket_rows(SINGLE, "federal", [("0.10", "0")]))
    await db.commit()
    assert set(await taxes_api._engine_tables_by_status(db, YEAR)) == {SINGLE}


async def test_an_unknown_year_is_a_404(auth_client, definitions):
    resp = await auth_client.get(f"{YEARS}/2031/filing-comparison")
    assert resp.status_code == 404
    assert resp.json()["detail"] == "tax year 2031 not found"
    # The path's century guard, as on every taxes route.
    assert (await auth_client.get(f"{YEARS}/1899/filing-comparison")).status_code == 422


async def test_a_married_year_compares_three_columns(auth_client, db, definitions, forbid_writes):
    me_id, partner_id = await seed_year(db, auth_client, MARRIED_JOINT)
    await set_marriage_date(auth_client, "2025-06-14")
    with forbid_writes():
        body = await get_json(auth_client, URL)
    assert {key: value for key, value in body.items() if key != "scenarios"} == {
        "year": YEAR,
        "filing_status": "married_joint",
        "married_at_year_end": True,
        "married_basis": "marriage_date",
        "marriage_date": "2025-06-14",
        "recommended": "married_joint",
        "payroll_tables_missing": [],
    }
    joint, separate, single = body["scenarios"]
    for scenario in body["scenarios"]:
        assert isinstance(scenario.pop("warnings"), list)
    assert joint == {
        "filing_status": "married_joint",
        "label": "Married filing jointly",
        "role": "option",
        "is_current": True,
        "tables_missing": [],
        "figures_missing": [],
        "computable": True,
        "comparable": True,
        "total_tax": "55337.50",
        "difference": "0.00",
        "lines": lines("27000.00", "10050.00", "3117.50"),
        "deduction_rule": "each_best",
        "returns": [
            {
                "person_id": None,
                "name": None,
                "total_tax": "55337.50",
                "lines": lines("27000.00", "10050.00", "3117.50"),
                "agi": "215000.00",
                "deduction_method": "standard",
                "deduction_amount": "30000.00",
            }
        ],
        "notes": [],
    }
    assert {key: separate[key] for key in ("label", "role", "is_current", "deduction_rule")} == {
        "label": "Married filing separately",
        "role": "option",
        "is_current": False,
        "deduction_rule": "both_standard",
    }
    assert (separate["total_tax"], separate["difference"]) == ("56107.50", "770.00")
    assert separate["lines"] == lines("27500.00", "10050.00", "3387.50")
    assert [(r["person_id"], r["name"], r["total_tax"]) for r in separate["returns"]] == [
        (me_id, "Me", "43767.50"),
        (partner_id, "Partner", "12340.00"),
    ]
    assert (single["label"], single["role"], single["is_current"]) == ("Single", "reference", False)
    assert (single["total_tax"], single["difference"]) == ("55837.50", "500.00")
    assert [r["total_tax"] for r in single["returns"]] == ["43497.50", "12340.00"]


@pytest.mark.parametrize(
    ("marriage_date", "status", "married", "basis"),
    [
        # A marriage date decides, whatever the year is stored as.
        ("2025-06-14", SINGLE, True, "marriage_date"),
        ("2027-03-01", MARRIED_JOINT, False, "marriage_date"),
        # Without one the year's own status decides.
        (None, MARRIED_JOINT, True, "filing_status"),
        (None, SINGLE, False, "filing_status"),
    ],
)
async def test_married_at_year_end_on_both_bases(
    auth_client, db, definitions, marriage_date, status, married, basis
):
    await seed_year(db, auth_client, status)
    if marriage_date is not None:
        await set_marriage_date(auth_client, marriage_date)
    body = await get_json(auth_client, URL)
    assert (body["married_at_year_end"], body["married_basis"]) == (married, basis)
    assert body["marriage_date"] == marriage_date
    expected = (
        [("married_joint", "option"), ("married_separate", "option"), ("single", "reference")]
        if married
        else [("single", "option")]
    )
    assert [(s["filing_status"], s["role"]) for s in body["scenarios"]] == expected
    assert [s["filing_status"] for s in body["scenarios"] if s["is_current"]] == (
        [status] if married or status == SINGLE else []
    )


async def test_a_stored_status_outside_the_three_is_served(auth_client, db, definitions):
    """Every write path validates the status, but raw SQL or a hand-edited restore can still
    store another: the year's own status is a plain str on the wire, as on the Summary, so
    the GET answers rather than failing its response model."""
    await seed_year(db, auth_client, SINGLE)
    await db.execute(
        text("UPDATE tax_years SET filing_status = 'head_of_household' WHERE year = :year"),
        {"year": YEAR},
    )
    await db.commit()
    body = await get_json(auth_client, URL)
    assert body["filing_status"] == "head_of_household"
    # Not MFJ or MFS and no marriage date: unmarried, with no column of its own status.
    assert (body["married_at_year_end"], body["recommended"]) == (False, "single")
    assert [(s["filing_status"], s["is_current"]) for s in body["scenarios"]] == [("single", False)]


async def test_an_unmarried_year_is_single_alone_and_equals_the_summary(
    auth_client, db, definitions
):
    me_id, _partner_id = await seed_year(db, auth_client, SINGLE)
    body = await get_json(auth_client, URL)
    summary = await get_json(auth_client, f"{YEARS}/{YEAR}/summary")
    [single] = body["scenarios"]
    assert body["recommended"] == "single"
    assert single["total_tax"] == summary["totals"]["total_tax"] == "43497.50"
    assert single["difference"] == "0.00"
    [only] = single["returns"]
    assert (only["person_id"], only["name"]) == (me_id, "Me")


async def test_the_joint_column_equals_the_summary_to_the_cent(auth_client, db, definitions):
    """Spec §11.2: when the year IS MFJ, the MFJ column is the Summary — its state line is
    positive here; a negative one the comparison floors and the Summary keeps
    (`test_the_comparison_floors_the_state_line_the_summary_keeps`). The year carries
    everything the assembly can be wrong about — household rows, a per-person row stored
    with no person, gains, itemized deductions above the joint standard one, and person
    tables under two statuses."""
    me_id, partner_id = await seed_year(db, auth_client, MARRIED_JOINT)
    await set_marriage_date(auth_client, "2025-06-14")
    db.add_all(
        [
            TaxInput(year=YEAR, key="interest_standard", value=Decimal("2000")),
            TaxInput(year=YEAR, key="ltcg_brokerage", value=Decimal("12000")),
            TaxInput(year=YEAR, key="qualified_dividends", value=Decimal("1500")),
            TaxInput(year=YEAR, key="itemized_salt", value=Decimal("18000")),
            TaxInput(year=YEAR, key="itemized_donations", value=Decimal("16000")),
            # A per-person key with no person: the pre-household spelling of the primary's.
            TaxInput(year=YEAR, key="w2_other", value=Decimal("500")),
            # Partner's own MFJ disability schedule — the year's own status, so it applies.
            *bracket_rows(MARRIED_JOINT, "disability", [("0.013", "0")], partner_id),
            # Me's own SINGLE schedule — not the year's status, so no column reads it.
            *bracket_rows(SINGLE, "disability", [("0.02", "0")], me_id),
        ]
    )
    await db.commit()
    body = await get_json(auth_client, URL)
    summary = await get_json(auth_client, f"{YEARS}/{YEAR}/summary")
    joint = columns(body)[MARRIED_JOINT]
    assert joint["total_tax"] == summary["totals"]["total_tax"]
    for line in ("federal", "capital_gains", "niit", "state", "medicare", "social_security"):
        assert joint["lines"][line] == summary[line]["tax"], line
    assert joint["lines"]["disability"] == summary["disability"]["tax"]
    assert joint["warnings"] == summary["warnings"]
    # 1% x (155000 + 500) for Me on the MFJ default, 1.3% x 60000 for Partner on theirs —
    # the same in every column.
    assert {s["lines"]["disability"] for s in body["scenarios"]} == {"2335.00"}
    # 34000 itemized beats the 30000 joint standard deduction.
    assert joint["returns"][0]["deduction_method"] == "itemized"
    # Apart, itemizing still wins for the pair, so Partner must itemize their nothing.
    separate = columns(body)[MARRIED_SEPARATE]
    assert separate["deduction_rule"] == "both_itemized"
    assert [(r["deduction_method"], r["deduction_amount"]) for r in separate["returns"]] == [
        ("itemized", "34000.00"),
        ("itemized", "0.00"),
    ]
    # As two single filers, each takes their own best.
    single = columns(body)[SINGLE]
    assert [r["deduction_method"] for r in single["returns"]] == ["itemized", "standard"]


async def test_an_mfs_year_compares_both_returns_while_the_summary_files_one(
    auth_client, db, definitions
):
    me_id, partner_id = await seed_year(db, auth_client, MARRIED_SEPARATE)
    body = await get_json(auth_client, URL)
    summary = await get_json(auth_client, f"{YEARS}/{YEAR}/summary")
    assert (body["married_at_year_end"], body["married_basis"]) == (True, "filing_status")
    separate = columns(body)[MARRIED_SEPARATE]
    assert separate["is_current"] is True
    assert [(r["person_id"], r["total_tax"]) for r in separate["returns"]] == [
        (me_id, "43767.50"),
        (partner_id, "12340.00"),
    ]
    # The Summary of an MFS year is the primary's return alone (spec §18), and only Me's
    # wages are on it. Here it equals the comparison's first separate return, but not in
    # general: the comparison couples the two returns' deductions, which can hold the primary
    # to a standard deduction the Summary would itemize past; it clamps a capital loss beyond
    # the separate return's 1,500 limit on that return; and it floors a negative state line at
    # zero. The Summary does none of these.
    assert summary["totals"]["total_tax"] == separate["returns"][0]["total_tax"]
    assert summary["medicare"]["w2_income"] == "155000.00"


async def test_the_comparison_floors_the_state_line_the_summary_keeps(auth_client, db, definitions):
    """Spec §11.2: the exemption credits are nonrefundable, so the comparison floors every
    return's state line at zero; the engine, and so the Summary, keep the line as it walks.
    A married year with its tables and figures and not one input row: the Summary reads
    -300.00 with the engine's warning, the MFJ column 0.00 with a note — and with nothing
    to choose between, MFJ wins the tie rather than a 300 credit nobody can use."""
    await seed_year(db, auth_client, MARRIED_JOINT, inputs=False)
    await set_marriage_date(auth_client, "2025-06-14")
    for status, credits in ((SINGLE, "150"), (MARRIED_JOINT, "300"), (MARRIED_SEPARATE, "150")):
        await put_figures(
            auth_client, status, FIGURES[status] | {"state_exemption_credits": credits}
        )
    negative = "state tax negative after exemption credits"
    summary = await get_json(auth_client, f"{YEARS}/{YEAR}/summary")
    assert (summary["state"]["tax"], summary["totals"]["total_tax"]) == ("-300.00", "-300.00")
    assert negative in summary["warnings"]
    body = await get_json(auth_client, URL)
    joint = columns(body)[MARRIED_JOINT]
    assert (joint["total_tax"], joint["lines"]["state"]) == ("0.00", "0.00")
    assert joint["notes"] == [
        "State exemption credits limited to the state tax on the joint return."
    ]
    assert negative not in joint["warnings"]
    assert body["recommended"] == "married_joint"
    assert [(s["total_tax"], s["difference"]) for s in body["scenarios"]] == [("0.00", "0.00")] * 3


async def test_a_payroll_table_missing_under_the_years_status_is_reported_once(
    auth_client, db, definitions
):
    await seed_year(db, auth_client, MARRIED_JOINT, leave_out={(MARRIED_JOINT, "social_security")})
    await set_marriage_date(auth_client, "2025-06-14")
    body = await get_json(auth_client, URL)
    assert body["payroll_tables_missing"] == ["social_security"]
    # MFS and Single still have their own Social Security tables, but payroll is the year's.
    assert {s["lines"]["social_security"] for s in body["scenarios"]} == {"0.00"}
    assert [s["total_tax"] for s in body["scenarios"]] == ["42317.50", "43087.50", "42817.50"]
    assert all(s["computable"] and s["comparable"] for s in body["scenarios"])
    # The Summary refuses this year outright; the comparison is never a 409 or 422.
    summary = await get_json(auth_client, f"{YEARS}/{YEAR}/summary")
    assert summary["brackets_missing_for_status"] == ["social_security"]


async def test_a_status_missing_a_table_is_not_computable(auth_client, db, definitions):
    await seed_year(db, auth_client, MARRIED_JOINT, leave_out={(MARRIED_SEPARATE, "federal")})
    await set_marriage_date(auth_client, "2025-06-14")
    body = await get_json(auth_client, URL)
    separate = columns(body)[MARRIED_SEPARATE]
    assert separate["tables_missing"] == ["federal"]
    assert (separate["computable"], separate["comparable"]) == (False, False)
    assert (separate["total_tax"], separate["lines"], separate["returns"]) == (None, None, [])
    assert body["recommended"] is None
    assert [s["difference"] for s in body["scenarios"]] == [None, None, None]
    assert columns(body)[MARRIED_JOINT]["total_tax"] == "55337.50"


async def test_missing_figures_leave_totals_but_no_recommendation(auth_client, db, definitions):
    await seed_year(db, auth_client, MARRIED_JOINT)
    await set_marriage_date(auth_client, "2025-06-14")
    await put_figures(auth_client, MARRIED_SEPARATE, dict.fromkeys(FIGURES[MARRIED_SEPARATE]))
    body = await get_json(auth_client, URL)
    separate = columns(body)[MARRIED_SEPARATE]
    assert separate["figures_missing"] == [
        "standard_deduction",
        "state_standard_deduction",
        "state_exemption_credits",
    ]
    assert (separate["computable"], separate["comparable"]) == (True, False)
    assert separate["total_tax"] == "62307.50"
    headline = "No standard or itemized deduction entered for 2026 — federal tax is overstated"
    assert headline in separate["warnings"]
    assert body["recommended"] is None
    assert [s["difference"] for s in body["scenarios"]] == [None, None, None]


async def test_the_comparison_reads_each_table_family_once(auth_client, db, definitions):
    """Spec §11.5: a handful of queries, however many columns and returns there are — SIX,
    one per table: the year (read once, though the 404 and the status both need it), the
    marriage date, the roster, the rows, every status' tables and every status' figures."""
    await seed_year(db, auth_client, MARRIED_JOINT)
    await set_marriage_date(auth_client, "2025-06-14")
    with recorded_sql(db) as statements:
        await get_json(auth_client, URL)
    # The signed-in user is the auth dependency's read, not the route's: whether the session
    # already holds it (conftest's `seeded_user` does) must not decide this count.
    route = [sql for sql, _ in statements if not re.search(r"\bFROM users\b", sql)]
    tables = (
        "tax_years",
        "app_settings",
        "people",
        "tax_inputs",
        "tax_brackets",
        "tax_status_figures",
    )
    for table in tables:
        pattern = re.compile(rf"\bFROM {table}\b")
        assert sum(1 for sql in route if pattern.search(sql)) == 1, table
    # Nothing else.
    assert len(route) == len(tables)
