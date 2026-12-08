"""Taxes API: inputs/brackets editors, bracket cloning, and the computed summaries.

The 2024 fixtures are imported from `test_tax_service` on purpose — they are the Plan 5
Workbook reference pins, and one copy of them keeps a golden from drifting against the
engine's. Here they are pushed through the REAL endpoints (PUT inputs + PUT brackets), so
the summary golden also proves the DB round-trip: Numeric(14,4) inputs and Numeric(7,4)/
Numeric(12,2) brackets come back at column scale and still land on the canonical cents
(the sheet's, except the documented CA capital-gains divergence on the state chain — see
test_tax_service.py).
"""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID

import pytest
from sqlalchemy import func, select, text

from app.api.taxes import COUNT_MESSAGE
from app.models import (
    ChangeLog,
    EsppLot,
    EsppOffering,
    LatestPrice,
    PaycheckProfile,
    Person,
    PositionTransaction,
    Security,
    TaxBracket,
    TaxInput,
    TaxInputDefinition,
    TaxYear,
)
from app.seed import seed_tax_definitions
from app.services import clock
from app.services.tax_service import JURISDICTION_WARN_MISSING, SUGGESTION_KEYS
from app.tax_keys import (
    DERIVED_KEYS,
    FORMULA_CAPTIONS,
    JURISDICTIONS,
    SECTIONS,
    TAX_INPUT_DEFINITIONS,
    is_derived_key,
)
from tests.portfolio_factories import acct
from tests.test_tax_service import YEAR_BRACKETS, YEAR_INPUTS

YEARS = "/api/v1/taxes/years"
ALL_SUMMARY = "/api/v1/taxes/summary"
WHAT_IF = "/api/v1/taxes/what-if"


@pytest.fixture
async def definitions(db):
    """The 43 tax_input_definitions rows — inputs FK to them, so they precede every seed."""
    await seed_tax_definitions(db)
    await db.commit()


def inputs_payload(year: int) -> dict[str, str]:
    """The year's ENTERED cells — the nine computed totals are not in a PUT body since
    2026-09-11 (spec §1.5): nothing stores them and the route refuses them."""
    return {key: str(value) for key, value in YEAR_INPUTS[year].items() if not is_derived_key(key)}


def brackets_payload(year: int) -> dict:
    return {
        "jurisdictions": {
            name: [{"rate": str(rate), "threshold": str(threshold)} for rate, threshold in table]
            for name, table in YEAR_BRACKETS[year].items()
        }
    }


def rows(*pairs: tuple[str, str]) -> list[dict[str, str]]:
    return [{"rate": rate, "threshold": threshold} for rate, threshold in pairs]


def items_by_key(body: dict) -> dict[str, dict]:
    return {item["key"]: item for section in body["sections"] for item in section["items"]}


async def put_inputs(auth_client, year: int, values: dict) -> dict:
    resp = await auth_client.put(f"{YEARS}/{year}/inputs", json={"values": values})
    assert resp.status_code == 200, resp.text  # fail here, not on a later KeyError
    return resp.json()


async def put_brackets(auth_client, year: int, jurisdictions: dict) -> dict:
    resp = await auth_client.put(f"{YEARS}/{year}/brackets", json={"jurisdictions": jurisdictions})
    assert resp.status_code == 200, resp.text
    return resp.json()


# --- years ---


async def test_years_list_empty_then_reports_counts(auth_client, db, definitions):
    assert (await auth_client.get(YEARS)).json() == []

    db.add(TaxYear(year=2024, notes="imported"))
    db.add(TaxYear(year=2023))
    await db.flush()
    db.add_all(
        [
            # Column scale on purpose (conftest contract): Numeric(14,4) / (7,4) / (12,2).
            TaxInput(year=2024, key="annual_salary", value=Decimal("151000.0000")),
            TaxInput(year=2024, key="pay_periods", value=Decimal("18.0000")),
            TaxBracket(
                year=2024,
                jurisdiction="federal",
                bracket_index=1,
                rate=Decimal("0.1000"),
                threshold=Decimal("0.00"),
            ),
        ]
    )
    await db.commit()

    body = (await auth_client.get(YEARS)).json()
    assert [y["year"] for y in body] == [2023, 2024]  # ascending, not insertion order
    assert body[0] == {
        "year": 2023,
        "notes": None,
        "filing_status": "single",
        "input_count": 0,
        "bracket_count": 0,
    }
    assert body[1] == {
        "year": 2024,
        "notes": "imported",
        "filing_status": "single",
        "input_count": 2,
        "bracket_count": 1,
    }


async def test_delete_year_404_when_missing(auth_client, definitions):
    resp = await auth_client.delete(f"{YEARS}/2031")
    assert resp.status_code == 404
    assert resp.json()["detail"] == "tax year 2031 not found"


async def test_delete_year_rejects_out_of_range_year(auth_client, definitions):
    # The century guard is on the delete path too, not just the readers/writers.
    assert (await auth_client.delete(f"{YEARS}/1899")).status_code == 422


async def test_delete_year_removes_the_whole_year_vertical(auth_client, db, definitions):
    """A phantom year (a typo'd 2030) leaves with everything under it, in one statement.

    The neighbor 2029 pins the WHERE clause: it is seeded with a vertical of its own and has
    to survive INTACT, so an unfiltered `delete(TaxYear)` fails here rather than passing.
    """
    await put_inputs(auth_client, 2030, {"annual_salary": "150000"})
    await put_brackets(auth_client, 2030, {"federal": rows(("0.10", "0"))})
    await put_inputs(auth_client, 2029, {"annual_salary": "140000"})
    await put_brackets(auth_client, 2029, {"federal": rows(("0.09", "0"))})

    assert (await auth_client.delete(f"{YEARS}/2030")).status_code == 204
    # 2030 gone and nothing recreated it; 2029 untouched, child counts and all.
    assert (await auth_client.get(YEARS)).json() == [
        {
            "year": 2029,
            "notes": None,
            "filing_status": "single",
            "input_count": 1,
            "bracket_count": 1,
        }
    ]
    assert (await auth_client.get(f"{YEARS}/2030/inputs")).status_code == 404
    n_inputs = (
        await db.execute(select(func.count()).select_from(TaxInput).where(TaxInput.year == 2030))
    ).scalar_one()
    n_brackets = (
        await db.execute(
            select(func.count()).select_from(TaxBracket).where(TaxBracket.year == 2030)
        )
    ).scalar_one()
    assert (n_inputs, n_brackets) == (0, 0)  # the DB-level CASCADE, not an ORM relationship
    # Definitions are year-independent seed data — a year delete must not touch them.
    n_defs = (await db.execute(select(func.count()).select_from(TaxInputDefinition))).scalar_one()
    assert n_defs == len(TAX_INPUT_DEFINITIONS)


async def test_empty_put_recreates_a_deleted_year(auth_client, definitions):
    """Deletion is not a tombstone: empty-PUT-creates stays law after the year is removed."""
    await put_inputs(auth_client, 2029, {})
    assert (await auth_client.delete(f"{YEARS}/2029")).status_code == 204
    await put_inputs(auth_client, 2029, {})

    years = [y["year"] for y in (await auth_client.get(YEARS)).json()]
    assert 2029 in years


# --- inputs ---


async def test_get_inputs_404_when_year_missing(auth_client, definitions):
    resp = await auth_client.get(f"{YEARS}/2024/inputs")
    assert resp.status_code == 404
    assert "2024" in resp.json()["detail"]


async def test_get_inputs_lists_every_definition_with_null_values(auth_client, definitions):
    await put_inputs(auth_client, 2024, {})  # auto-creates the bare year row

    body = (await auth_client.get(f"{YEARS}/2024/inputs")).json()
    assert body["year"] == 2024
    assert [section["section"] for section in body["sections"]] == list(SECTIONS)
    items = items_by_key(body)
    assert len(items) == len(TAX_INPUT_DEFINITIONS) == 46
    for section in body["sections"]:
        orders = [item["sort_order"] for item in section["items"]]
        assert orders == sorted(orders)
    assert items["gross_paycheck"]["label"] == "Gross Paycheck"
    assert items["gross_paycheck"]["is_derived"] is True
    # Null, computed lines included: a year with no components stored has no figure to
    # show, and a computed 0 would read as an entered zero (2026-09-11 spec §1.6).
    assert all(item["value"] is None for item in items.values())
    # One suggestion left, and it is offered even on an empty year — an empty sheet cell IS
    # a zero, and this is the one key the user still types.
    assert (
        {key for key, item in items.items() if item["suggested"] is not None}
        == set(SUGGESTION_KEYS)
        == {"capital_loss_deductions"}
    )
    # A computed line carries its formula instead of a chip.
    assert items["gross_paycheck"]["suggested"] is None
    assert items["gross_paycheck"]["formula"] == "Annual Salary ÷ 24"
    assert items["annual_salary"]["suggested"] is None
    assert items["annual_salary"]["formula"] is None


async def test_get_inputs_serves_computed_values_and_captions(auth_client, definitions):
    """The 2025 column, entered as COMPONENTS: every computed line comes back with the
    figure the engine taxes, a caption instead of a chip, and no suggestion at all."""
    await put_inputs(auth_client, 2025, inputs_payload(2025))

    items = items_by_key((await auth_client.get(f"{YEARS}/2025/inputs")).json())
    assert items["annual_salary"]["value"] == "162000.0000"  # stored at Numeric(14,4)
    assert items["unq_div_state_exempt_pct"]["value"] == "0.9514"
    # The sheet's own grey cells, now computed from the entered ones beside them.
    assert items["gross_paycheck"]["value"] == "6750.0000"
    assert items["gross_paycheck"]["suggested"] is None
    assert items["gross_paycheck"]["formula"] == FORMULA_CAPTIONS["gross_paycheck"]
    assert items["latest_w2_income"]["value"] == "135000.0000"
    assert items["other_w2_income"]["value"] == "141176.7800"
    # The ONE cell that no longer reproduces the sheet's cached figure: its formula dropped
    # the 6.2220 §199A line on 2026-09-09 (spec 4h) and the stored total kept it until the
    # total stopped being stored. 27213.2820 -> 27207.0600, and nothing carries the old one.
    assert items["itemized_deduction"]["value"] == "27207.0600"
    assert items["itemized_deduction"]["suggested"] is None
    assert items["itemized_deduction"]["formula"] == FORMULA_CAPTIONS["itemized_deduction"]
    # Every computed line, in one sweep: a figure, no chip, a caption.
    for key in DERIVED_KEYS:
        item = items[key]
        assert item["is_derived"] is True, key
        assert item["suggested"] is None, key
        assert item["formula"] == FORMULA_CAPTIONS[key], key
    # Chips follow the suggestions map, not is_derived: capital_loss_deductions is stored
    # with is_derived=False yet the sheet computes it (Plan 5 Workbook reference).
    assert items["capital_loss_deductions"]["is_derived"] is False
    assert items["capital_loss_deductions"]["suggested"] == "0.0000"
    assert items["capital_loss_deductions"]["formula"] is None


async def test_get_inputs_nulls_a_computed_line_whose_components_are_all_absent(
    auth_client, definitions
):
    """Absent is not zero, even for a total: a year with SOME components entered still
    shows a dash on the lines nothing feeds."""
    await put_inputs(auth_client, 2025, {"interest_standard": "62.87"})

    items = items_by_key((await auth_client.get(f"{YEARS}/2025/inputs")).json())
    assert items["interest_total"]["value"] == "62.8700"
    assert items["ltcg_total"]["value"] is None  # no brokerage, no ESPP row
    assert items["gross_paycheck"]["value"] is None  # no salary row
    assert items["itemized_deduction"]["value"] is None


async def test_get_inputs_stamps_the_unit_and_the_two_relabelled_rows(auth_client, definitions):
    """Item 2 (2026-09-09 spec §2): every item says which BOX it is entered through.

    Money is the default for 43 of the 45 rows; `pay_periods` is a count of checks and
    `unq_div_state_exempt_pct` a percent stored as a fraction. The unit rides the payload
    from tax_keys rather than from the definition row, so a database seeded before units
    existed still renders the right box — which is also why the two relabels are asserted
    here: seed_tax_definitions syncs the label of a row it already has.
    """
    await put_inputs(auth_client, 2024, {})

    items = items_by_key((await auth_client.get(f"{YEARS}/2024/inputs")).json())
    assert items["pay_periods"]["unit"] == "count"
    assert items["unq_div_state_exempt_pct"]["unit"] == "percent"
    assert {key for key, item in items.items() if item["unit"] != "money"} == {
        "pay_periods",
        "unq_div_state_exempt_pct",
    }
    # The whole year's periods since 2026-09-23 spec §W2: the engine divides the salary by a
    # hard-coded 24, and the withholding side always projects the full year — "so far" set
    # the two sides on different bases.
    assert items["pay_periods"]["label"] == (
        "Pay periods (semi-monthly periods in the whole year — 24 for a full year, including "
        "those still to come)"
    )
    assert (
        items["unq_div_state_exempt_pct"]["label"]
        == "Treasury-fund dividends — state-exempt share (%)"
    )
    # Nothing else about the item moved: `suggestion_source` is null for a sheet formula.
    assert items["gross_paycheck"]["suggestion_source"] is None


async def test_put_inputs_fences_the_count_and_percent_units(auth_client, definitions):
    """A count is whole and 0..53; a percent key stores the FRACTION the engine multiplies.

    A stored 98 on the exempt-share row would have multiplied treasury dividends by
    ninety-eight, and a stored 20.5 checks is not a paycheck — both are refused at the
    boundary in the PUT's own `values.{key}` vocabulary, with no partial write.
    """
    for value in ("54", "-1", "20.5"):
        resp = await auth_client.put(
            f"{YEARS}/2024/inputs", json={"values": {"pay_periods": value}}
        )
        assert resp.status_code == 422, value
        assert "values.pay_periods" in resp.json()["detail"]
    for value in ("98", "-0.5", "1.0001"):
        resp = await auth_client.put(
            f"{YEARS}/2024/inputs", json={"values": {"unq_div_state_exempt_pct": value}}
        )
        assert resp.status_code == 422, value
        assert "values.unq_div_state_exempt_pct" in resp.json()["detail"]
    assert (await auth_client.get(YEARS)).json() == []  # not even the year row

    # The bounds are inclusive, and a legal pair still lands.
    body = await put_inputs(
        auth_client, 2024, {"pay_periods": "53", "unq_div_state_exempt_pct": "1"}
    )
    items = items_by_key(body)
    assert items["pay_periods"]["value"] == "53.0000"
    assert items["unq_div_state_exempt_pct"]["value"] == "1.0000"
    zeroed = await put_inputs(
        auth_client, 2024, {"pay_periods": "0", "unq_div_state_exempt_pct": "0"}
    )
    assert items_by_key(zeroed)["pay_periods"]["value"] == "0.0000"


async def test_get_inputs_carries_the_deduction_rows_forward(auth_client, definitions):
    """4e (2026-09-09 spec): the three published figures are offered from last year.

    standard_deduction, state_standard_deduction and state_exemption_credits are figures OF
    THE YEAR rather than of the filer's behaviour, and a year that never had them entered
    silently taxed AGI in full. Absent, last year's stored value is the honest starting
    point — offered as a chip that says where it came from, never applied.
    """
    await put_inputs(
        auth_client,
        2024,
        {
            "standard_deduction": "14600",
            "state_standard_deduction": "5540",
            "state_exemption_credits": "149",
        },
    )
    await put_inputs(auth_client, 2025, {"annual_salary": "1"})

    items = items_by_key((await auth_client.get(f"{YEARS}/2025/inputs")).json())
    for key, value in (
        ("standard_deduction", "14600.0000"),
        ("state_standard_deduction", "5540.0000"),
        ("state_exemption_credits", "149.0000"),
    ):
        assert items[key]["value"] is None, key
        assert items[key]["suggested"] == value, key
        assert items[key]["suggestion_source"] == "last year's", key
    # A sheet formula is not relabelled by any of this.
    assert items["itemized_deduction"]["suggestion_source"] is None


async def test_the_carry_forward_defers_to_an_answered_row(auth_client, definitions):
    """Absent, strictly: a key the user has already answered — even with a zero — is never
    second-guessed, and a year whose predecessor stored nothing gets no chip at all."""
    await put_inputs(auth_client, 2024, {"standard_deduction": "14600"})
    await put_inputs(auth_client, 2025, {"standard_deduction": "0"})

    items = items_by_key((await auth_client.get(f"{YEARS}/2025/inputs")).json())
    assert items["standard_deduction"]["value"] == "0.0000"
    assert items["standard_deduction"]["suggested"] is None
    assert items["standard_deduction"]["suggestion_source"] is None
    # 2024's own predecessor has no rows, so 2024 is offered nothing.
    prior = items_by_key((await auth_client.get(f"{YEARS}/2024/inputs")).json())
    assert prior["state_standard_deduction"]["suggested"] is None


async def test_summary_names_a_missing_deduction_on_its_own_line(auth_client, definitions):
    """The wire half of 4e: the sentence travels as its own warning, ahead of the muted
    defaulted-to-zero list, which no longer names either deduction key."""
    await put_brackets(auth_client, 2024, brackets_payload(2024)["jurisdictions"])
    await put_inputs(auth_client, 2024, {"w2_bonuses": "100000"})

    body = (await auth_client.get(f"{YEARS}/2024/summary")).json()
    assert body["warnings"][0] == (
        "No standard or itemized deduction entered for 2024 — federal tax is overstated"
    )
    muted = body["warnings"][1].removeprefix("missing inputs defaulted to 0: ").split(", ")
    assert "standard_deduction" not in muted  # split: it is a substring of the state key
    assert "itemized_deduction" not in muted
    assert body["federal"]["taxable_income"] == "100000.00"


async def test_put_inputs_creates_year_upserts_and_deletes(auth_client, definitions):
    created = await put_inputs(auth_client, 2027, {"annual_salary": "150000", "pay_periods": 18})
    items = items_by_key(created)
    assert items["annual_salary"]["value"] == "150000.0000"
    assert items["pay_periods"]["value"] == "18.0000"  # a JSON number is legal too
    years = (await auth_client.get(YEARS)).json()
    assert [(y["year"], y["input_count"]) for y in years] == [(2027, 2)]

    updated = await put_inputs(
        auth_client, 2027, {"annual_salary": "160000.12345", "pay_periods": None}
    )
    items = items_by_key(updated)
    assert items["annual_salary"]["value"] == "160000.1235"  # 4dp HALF_UP
    assert items["pay_periods"]["value"] is None  # null deletes the row
    assert (await auth_client.get(YEARS)).json()[0]["input_count"] == 1
    # Keys absent from the body are untouched, and the PUT body IS the GET shape.
    assert (await auth_client.get(f"{YEARS}/2027/inputs")).json() == updated


async def test_put_inputs_rejects_unknown_key_without_partial_write(auth_client, definitions):
    resp = await auth_client.put(
        f"{YEARS}/2024/inputs", json={"values": {"annual_salary": "1", "nope": "2"}}
    )
    assert resp.status_code == 422
    assert "nope" in resp.json()["detail"]
    assert (await auth_client.get(YEARS)).json() == []  # not even the year row


async def test_put_inputs_never_stores_a_signed_zero(auth_client, definitions):
    """A value that rounds to -0.0000 must echo as "0.0000", the way a later GET reads it.

    The UPDATE path is where it showed: the session keeps the written object
    (expire_on_commit=False), so the PUT echoes the API's own Decimal rather than
    Postgres's, and Postgres has no signed zero to hand back.
    """
    await put_inputs(auth_client, 2032, {"annual_salary": "1000"})  # seed, then UPDATE it
    body = await put_inputs(
        auth_client, 2032, {"annual_salary": "-0.00004", "pay_periods": "-0.00004"}
    )
    items = items_by_key(body)
    assert items["annual_salary"]["value"] == "0.0000"  # updated row
    assert items["pay_periods"]["value"] == "0.0000"  # inserted row
    assert (await auth_client.get(f"{YEARS}/2032/inputs")).json() == body  # byte-for-byte


async def test_put_inputs_bounds_the_year(auth_client, definitions):
    for year in (1800, 2200):
        resp = await auth_client.put(f"{YEARS}/{year}/inputs", json={"values": {}})
        assert resp.status_code == 422, year
    # Reads carry the same century guard (an int4 column would otherwise DataError).
    assert (await auth_client.get(f"{YEARS}/1800/inputs")).status_code == 422
    assert (await put_inputs(auth_client, 1900, {}))["year"] == 1900  # bounds are inclusive
    assert (await put_inputs(auth_client, 2100, {}))["year"] == 2100


async def test_put_inputs_rejects_out_of_range_and_non_numeric_values(auth_client, definitions):
    for value in ("10000000000", "-10000000000"):
        resp = await auth_client.put(
            f"{YEARS}/2024/inputs", json={"values": {"annual_salary": value}}
        )
        assert resp.status_code == 422, value  # Numeric(14,4) holds 10 integer digits
        assert "annual_salary" in resp.json()["detail"]
    non_numeric = await auth_client.put(
        f"{YEARS}/2024/inputs", json={"values": {"annual_salary": "abc"}}
    )
    assert non_numeric.status_code == 422  # pydantic's own Decimal parse
    ok = await put_inputs(auth_client, 2024, {"annual_salary": "9999999999.9999"})
    assert items_by_key(ok)["annual_salary"]["value"] == "9999999999.9999"


# --- computed totals: the write refusal and the live preview (2026-09-11 spec §1.5-1.6) ---


async def test_put_inputs_refuses_a_derived_key_without_partial_write(auth_client, db, definitions):
    """A computed total in the body is a 422 with a sentence that names the rows to edit
    instead — and nothing beside it is written, the resolve-everything-first posture."""
    await put_inputs(auth_client, 2024, {"w2_bonuses": "1000"})

    resp = await auth_client.put(
        f"{YEARS}/2024/inputs",
        json={"values": {"other_w2_income": "1", "w2_other": "500"}},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == (
        "Other W2 Income is computed from its components (W2: Stock/RSUs Sold, W2: Bonuses, "
        "W2: Salary Checkpoint, W2: ESPP Sale Component, W2: Employer HSA Contribution, "
        "W2: Other) — edit those instead"
    )
    # The valid key beside it was NOT written.
    items = items_by_key((await auth_client.get(f"{YEARS}/2024/inputs")).json())
    assert items["w2_other"]["value"] is None
    assert items["w2_bonuses"]["value"] == "1000.0000"

    # A derived key inside `rows` reads the same way.
    resp = await auth_client.put(
        f"{YEARS}/2024/inputs",
        json={"rows": [{"key": "ltcg_total", "value": "5"}]},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == (
        "Long Term Capital Gain/Loss is computed from its components (LTCG: Brokerage "
        "Gain/Loss, LTCG: ESPP Sale Component) — edit those instead"
    )


async def test_the_refusal_sentence_agrees_with_a_single_component(auth_client, definitions):
    """Gross Paycheck is built from exactly ONE row, so the sentence names one.

    "edit those instead" beside a single label reads like an instruction to go and find the
    rows it did not name — the plural is the shape of the list, not of the rule."""
    resp = await auth_client.put(
        f"{YEARS}/2024/inputs", json={"values": {"gross_paycheck": "5000"}}
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == (
        "Gross Paycheck is computed from its component (Annual Salary) — edit that instead"
    )


async def test_preview_returns_derived_values_without_writing(auth_client, db, definitions):
    """The form's live preview: the whole current body in, the computed lines out, and not
    one row, batch or log entry written."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    stored_payload = (await auth_client.get(f"{YEARS}/2024/inputs")).json()
    before_rows = await db.scalar(select(func.count()).select_from(TaxInput))
    before_log = await db.scalar(select(func.count()).select_from(ChangeLog))

    body = dict(inputs_payload(2024))
    body["w2_bonuses"] = "10000"  # 2024 stores 0 of bonuses
    resp = await auth_client.post(f"{YEARS}/2024/inputs/preview", json={"values": body})
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert payload["year"] == 2024
    assert payload["filing_status"] == "single"
    derived = {(item["key"], item["person_id"]): item["value"] for item in payload["derived"]}
    # 122474.46 + the 10000 that is not stored anywhere.
    assert derived[("other_w2_income", None)] == "132474.4600"
    # The lines the edit did not touch come back unchanged.
    assert derived[("latest_w2_income", None)] == "113250.0000"
    assert derived[("interest_total", None)] == "24.7600"
    assert set(FORMULA_CAPTIONS) == {key for key, _person in derived}

    # A null previews the key as unset, exactly as the PUT would delete it.
    cleared = dict(inputs_payload(2024))
    cleared["interest_standard"] = None
    cleared["interest_us_treasuries"] = None
    resp = await auth_client.post(f"{YEARS}/2024/inputs/preview", json={"values": cleared})
    cleared_out = {
        (item["key"], item["person_id"]): item["value"] for item in resp.json()["derived"]
    }
    assert cleared_out[("interest_total", None)] is None

    # Nothing moved.
    assert await db.scalar(select(func.count()).select_from(TaxInput)) == before_rows
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == before_log
    assert (await auth_client.get(f"{YEARS}/2024/inputs")).json() == stored_payload


async def test_preview_per_person_columns(auth_client, db, household, definitions):
    """Each person's computed total carries their own column, the household's carries
    none — the same shape the GET serves."""
    me, partner = household
    await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={
            "rows": [
                {"key": "annual_salary", "person_id": me.id, "value": "240000"},
                {"key": "pay_periods", "person_id": me.id, "value": "24"},
                {"key": "annual_salary", "person_id": partner.id, "value": "120000"},
                {"key": "pay_periods", "person_id": partner.id, "value": "24"},
            ]
        },
    )
    await set_status(auth_client, 2026, "married_joint")

    resp = await auth_client.post(
        f"{YEARS}/2026/inputs/preview",
        json={
            "rows": [
                {"key": "w2_bonuses", "person_id": me.id, "value": "5000"},
                {"key": "w2_bonuses", "person_id": partner.id, "value": "1000"},
            ]
        },
    )
    assert resp.status_code == 200, resp.text
    derived = {(item["key"], item["person_id"]): item["value"] for item in resp.json()["derived"]}
    assert derived[("other_w2_income", me.id)] == "5000.0000"
    assert derived[("other_w2_income", partner.id)] == "1000.0000"
    assert derived[("latest_w2_income", me.id)] == "240000.0000"
    assert derived[("latest_w2_income", partner.id)] == "120000.0000"
    assert ("ltcg_total", None) in derived
    assert ("ltcg_total", me.id) not in derived


async def test_preview_overlays_the_slot_the_put_would_write(
    auth_client, db, household, definitions
):
    """A legacy person_id-NULL row is the PRIMARY's slot, and their line in the body rewrites
    that row rather than adding a second one (`_stored_slot`, the PUT's adoption rule).

    The preview has to overlay the same slot or it previews a body the Save contradicts: two
    rows summed where one was replaced, and a live paycheck where a null emptied the line.
    """
    me, _partner = household

    async def legacy_year(year: int) -> None:
        """A year whose salary was stored before the roster existed — person_id NULL."""
        db.add(TaxYear(year=year))
        await db.flush()
        db.add(TaxInput(year=year, key="annual_salary", value=Decimal("120000.0000")))
        await db.commit()

    async def previewed(year: int, value: str | None) -> str | None:
        resp = await auth_client.post(
            f"{YEARS}/{year}/inputs/preview", json={"values": {"annual_salary": value}}
        )
        assert resp.status_code == 200, resp.text
        return {(item["key"], item["person_id"]): item["value"] for item in resp.json()["derived"]}[
            ("gross_paycheck", me.id)
        ]

    # A value REPLACES the legacy row, so the paycheck is 240000/24 — not the 15000 the two
    # rows summed would make.
    await legacy_year(2026)
    preview = await previewed(2026, "240000")
    saved = await put_inputs(auth_client, 2026, {"annual_salary": "240000"})
    assert preview == items_by_key(saved)["gross_paycheck"]["value"]
    assert preview == "10000.0000"

    # A null DELETES it, so the computed line goes empty — no component left in the column.
    await legacy_year(2027)
    preview = await previewed(2027, None)
    saved = await put_inputs(auth_client, 2027, {"annual_salary": None})
    assert preview == items_by_key(saved)["gross_paycheck"]["value"]
    assert preview is None


async def test_preview_404_matches_the_get_and_422s_match_the_put(auth_client, definitions):
    await put_inputs(auth_client, 2024, {"w2_bonuses": "1000"})

    missing = await auth_client.post(f"{YEARS}/2019/inputs/preview", json={"values": {}})
    assert missing.status_code == 404
    assert "2019" in missing.json()["detail"]

    unknown = await auth_client.post(f"{YEARS}/2024/inputs/preview", json={"values": {"nope": "1"}})
    assert unknown.status_code == 422
    assert unknown.json()["detail"] == "unknown input key(s): ['nope']"

    out_of_unit = await auth_client.post(
        f"{YEARS}/2024/inputs/preview", json={"values": {"pay_periods": "60"}}
    )
    assert out_of_unit.status_code == 422
    assert out_of_unit.json()["detail"] == f"values.pay_periods {COUNT_MESSAGE}"

    derived = await auth_client.post(
        f"{YEARS}/2024/inputs/preview", json={"values": {"stcg_total": "1"}}
    )
    assert derived.status_code == 422
    assert derived.json()["detail"] == (
        "Short Term Capital Gain/Loss is computed from its components (STCG: Standard "
        "Gain/Loss, STCG: ESPP Sale Component, LTCG: Brokerage Gain/Loss, LTCG: ESPP Sale "
        "Component) — edit those instead"
    )


# --- brackets ---


async def test_get_brackets_404_then_all_six_jurisdictions(auth_client, definitions):
    assert (await auth_client.get(f"{YEARS}/2024/brackets")).status_code == 404

    await put_inputs(auth_client, 2024, {})
    body = (await auth_client.get(f"{YEARS}/2024/brackets")).json()
    assert body["year"] == 2024
    assert list(body["jurisdictions"]) == list(JURISDICTIONS)  # always all six keys
    assert all(table == [] for table in body["jurisdictions"].values())


async def test_put_brackets_replaces_one_jurisdiction_at_a_time(auth_client, definitions):
    first = await put_brackets(
        auth_client,
        2030,
        {
            "federal": rows(("0.10", "0"), ("0.20", "1000")),
            "state": rows(("0.05", "0")),
        },
    )
    assert first["jurisdictions"]["federal"] == [
        {"bracket_index": 1, "rate": "0.1000", "threshold": "0.00"},
        {"bracket_index": 2, "rate": "0.2000", "threshold": "1000.00"},
    ]
    assert first["jurisdictions"]["medicare"] == []

    second = await put_brackets(auth_client, 2030, {"federal": rows(("0.01", "0"))})
    # Full replace of federal (indexes restart at 1), state untouched by omission.
    assert second["jurisdictions"]["federal"] == [
        {"bracket_index": 1, "rate": "0.0100", "threshold": "0.00"}
    ]
    assert second["jurisdictions"]["state"] == [
        {"bracket_index": 1, "rate": "0.0500", "threshold": "0.00"}
    ]
    assert (await auth_client.get(f"{YEARS}/2030/brackets")).json() == second
    assert (await auth_client.get(YEARS)).json() == [
        {
            "year": 2030,
            "notes": None,
            "filing_status": "single",
            "input_count": 0,
            "bracket_count": 2,
        }
    ]


async def test_put_brackets_empty_list_deletes_that_jurisdiction(auth_client, definitions):
    await put_brackets(
        auth_client, 2030, {"federal": rows(("0.10", "0")), "state": rows(("0.05", "0"))}
    )
    body = await put_brackets(auth_client, 2030, {"state": []})
    assert body["jurisdictions"]["state"] == []  # legal: a full replace with nothing
    assert len(body["jurisdictions"]["federal"]) == 1


async def test_put_brackets_validation_rejects_bad_tables(auth_client, definitions):
    # Each case pins the DETAIL too: every guard here answers 422, so a body that trips the
    # wrong one would otherwise pass silently.
    cases = {
        "mis-scaled rate (37.43 meant as 37.43%)": (
            {"federal": rows(("37.43", "0"))},
            "jurisdictions.federal[1].rate must be between 0 and 1",
        ),
        "negative rate": (
            {"federal": rows(("-0.01", "0"))},
            "jurisdictions.federal[1].rate must be between 0 and 1",
        ),
        "first threshold not 0": (
            {"federal": rows(("0.10", "100"))},
            "federal: the first bracket threshold must be 0",
        ),
        "thresholds not ascending": (
            {"federal": rows(("0.10", "0"), ("0.20", "0"))},
            "federal: thresholds must be strictly ascending",
        ),
        # Equal thresholds away from the first row: the ascending guard, not the "first
        # threshold must be 0" one, has to be the one that fires.
        "equal thresholds mid-table": (
            {"federal": rows(("0.10", "0"), ("0.20", "1000"), ("0.30", "1000"))},
            "federal: thresholds must be strictly ascending",
        ),
        "13 rows": (
            {"federal": [{"rate": "0.10", "threshold": str(i * 1000)} for i in range(13)]},
            "federal: at most 12 brackets per jurisdiction",
        ),
        "unknown jurisdiction": (
            {"martian": rows(("0.10", "0"))},
            "unknown jurisdiction(s): ['martian']",
        ),
        "absurd threshold": (
            {"federal": rows(("0.10", "0"), ("0.20", "10000000000"))},
            "jurisdictions.federal[2].threshold: |value| must be below 10^10",
        ),
    }
    for label, (jurisdictions, detail) in cases.items():
        resp = await auth_client.put(
            f"{YEARS}/2031/brackets", json={"jurisdictions": jurisdictions}
        )
        assert resp.status_code == 422, label
        assert detail in resp.json()["detail"], label
    # A valid jurisdiction alongside an invalid one writes nothing at all.
    mixed = await auth_client.put(
        f"{YEARS}/2031/brackets",
        json={"jurisdictions": {"federal": rows(("0.10", "0")), "state": rows(("0.10", "5"))}},
    )
    assert mixed.status_code == 422
    assert "state: the first bracket threshold must be 0" in mixed.json()["detail"]
    assert (await auth_client.get(YEARS)).json() == []


async def test_put_brackets_rejects_a_mixed_body_on_its_first_table(auth_client, definitions):
    """All-or-nothing in BOTH orders: the mixed case above fails on the second jurisdiction,
    this one on the first — neither writes a bracket row, nor the year row itself."""
    resp = await auth_client.put(
        f"{YEARS}/2031/brackets",
        json={"jurisdictions": {"federal": rows(("0.10", "5")), "state": rows(("0.05", "0"))}},
    )
    assert resp.status_code == 422
    assert "federal: the first bracket threshold must be 0" in resp.json()["detail"]
    assert (await auth_client.get(YEARS)).json() == []
    assert (await auth_client.get(f"{YEARS}/2031/brackets")).status_code == 404


async def test_put_brackets_accepts_the_inclusive_boundaries(auth_client, definitions):
    """Both guards are inclusive: a rate of exactly 1 and exactly MAX_BRACKETS rows pass."""
    body = await put_brackets(
        auth_client,
        2031,
        {
            "federal": rows(("1", "0")),
            "state": [{"rate": "0.01", "threshold": str(index * 1000)} for index in range(12)],
        },
    )
    assert body["jurisdictions"]["federal"] == [
        {"bracket_index": 1, "rate": "1.0000", "threshold": "0.00"}
    ]
    assert len(body["jurisdictions"]["state"]) == 12
    assert body["jurisdictions"]["state"][-1]["bracket_index"] == 12
    assert (await auth_client.get(f"{YEARS}/2031/brackets")).json() == body


async def test_put_brackets_never_serializes_a_signed_zero(auth_client, definitions):
    """A rate/threshold that rounds to a signed zero renders as the GET renders it.

    Unlike the inputs UPDATE path, this one already survived the round trip — the ORM
    re-reads the replaced rows, and Postgres has no signed zero. The pin keeps the PUT
    echo tied to the GET so a future in-memory echo cannot reintroduce "-0.0000".
    """
    body = await put_brackets(auth_client, 2031, {"federal": rows(("-0.00004", "-0.004"))})
    assert body["jurisdictions"]["federal"] == [
        {"bracket_index": 1, "rate": "0.0000", "threshold": "0.00"}
    ]
    assert (await auth_client.get(f"{YEARS}/2031/brackets")).json() == body


# --- clone ---


async def test_clone_brackets_copies_every_jurisdiction(auth_client, db, definitions):
    await put_brackets(auth_client, 2024, brackets_payload(2024)["jurisdictions"])

    resp = await auth_client.post(f"{YEARS}/2025/clone-brackets-from/2024")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["year"] == 2025
    source = (await auth_client.get(f"{YEARS}/2024/brackets")).json()
    assert body["jurisdictions"] == source["jurisdictions"]  # verbatim, index for index
    assert sum(len(table) for table in body["jurisdictions"].values()) == 25
    assert await db.get(TaxYear, 2025) is not None  # target year row created on the way
    copied = (await db.execute(select(TaxBracket).where(TaxBracket.year == 2025))).scalars().all()
    assert len(copied) == 25


async def test_clone_brackets_conflicts_and_missing_source(auth_client, definitions):
    await put_brackets(auth_client, 2024, {"federal": rows(("0.10", "0"))})
    assert (await auth_client.post(f"{YEARS}/2025/clone-brackets-from/2024")).status_code == 200

    conflict = await auth_client.post(f"{YEARS}/2025/clone-brackets-from/2024")
    assert conflict.status_code == 409
    assert "2025" in conflict.json()["detail"]

    missing = await auth_client.post(f"{YEARS}/2026/clone-brackets-from/2029")
    assert missing.status_code == 404
    assert "2029" in missing.json()["detail"]


async def test_clone_brackets_self_clone_is_never_a_no_op(auth_client, definitions):
    """Source == target hits the same two guards, so it can only 404 or 409 — never
    duplicate a year's own rows onto itself."""
    empty = await auth_client.post(f"{YEARS}/2029/clone-brackets-from/2029")
    assert empty.status_code == 404  # nothing to clone; the source check runs first
    assert "2029" in empty.json()["detail"]

    await put_brackets(auth_client, 2024, {"federal": rows(("0.10", "0"))})
    conflict = await auth_client.post(f"{YEARS}/2024/clone-brackets-from/2024")
    assert conflict.status_code == 409
    assert "2024" in conflict.json()["detail"]
    assert (await auth_client.get(YEARS)).json()[0]["bracket_count"] == 1  # still one row


async def test_clone_brackets_from_a_partial_source(auth_client, definitions):
    """Only the source's populated jurisdictions travel; the other five arrive as empty
    tables, not as absent keys."""
    await put_brackets(auth_client, 2024, {"state": rows(("0.05", "0"), ("0.09", "1000"))})

    resp = await auth_client.post(f"{YEARS}/2025/clone-brackets-from/2024")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["jurisdictions"]["state"] == [
        {"bracket_index": 1, "rate": "0.0500", "threshold": "0.00"},
        {"bracket_index": 2, "rate": "0.0900", "threshold": "1000.00"},
    ]
    assert list(body["jurisdictions"]) == list(JURISDICTIONS)
    assert [name for name, table in body["jurisdictions"].items() if table] == ["state"]


# --- summaries ---


async def test_summary_computes_totals_from_components_alone(auth_client, db, definitions):
    """The 2024 golden with NOT ONE of the nine totals in the database (2026-09-11 §1.4).

    `inputs_payload` sends the entered cells only; the summary below is the same figure the
    stored-totals era produced, because the assembly door rebuilds every total from the
    components on the way to the engine.
    """
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_brackets(auth_client, 2024, brackets_payload(2024)["jurisdictions"])

    stored = set((await db.execute(select(TaxInput.key).where(TaxInput.year == 2024))).scalars())
    assert stored, "the components really were written"
    assert not stored & set(DERIVED_KEYS)

    body = (await auth_client.get(f"{YEARS}/2024/summary")).json()
    assert body["warnings"] == []
    assert body["medicare"]["w2_income"] == "235724.46"  # 113250 + 122474.46, computed
    assert body["totals"]["gross_income"] == "237973.17"
    assert body["totals"]["total_tax"] == "72824.61"
    assert body["federal"]["taxable_income"] == "197176.20"


async def test_summary_2024_matches_the_sheet_except_the_state_chain(auth_client, definitions):
    """The 2024 wire golden. Sheet-exact everywhere but the state chain and the CG/NIIT
    split, which carry the deliberate CA capital-gains divergence (2026-08-25 spec §1) and
    the unfolded NIIT surcharge (2026-08-31 spec C2) — the engine-level sheet-vs-canonical
    deltas are pinned in test_tax_service.py; this test pins the quantized strings the
    client actually renders."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_brackets(auth_client, 2024, brackets_payload(2024)["jurisdictions"])

    body = (await auth_client.get(f"{YEARS}/2024/summary")).json()
    assert body["year"] == 2024
    assert body["warnings"] == []  # every input present, every jurisdiction present
    # The federal Base is TRUE AGI since 2026-09-09 (spec 4f): ordinary AGI 211776.20 plus
    # the 179.13 of netted gains, and the effective rate divides by it (was 0.192575 over
    # the ordinary figure). The sheet's own Total Income row is still 211776.20, below.
    assert body["federal"] == {
        "agi": "211955.33",
        "taxable_income": "197176.20",
        "tax": "40782.88",
        "effective_rate": "0.192413",
    }
    assert body["state"] == {
        "agi": "215301.15",
        "taxable_income": "209761.15",
        "tax": "15901.12",
        "effective_rate": "0.073855",
    }
    assert body["medicare"] == {
        "w2_income": "235724.46",
        "taxable_wages": "231274.46",
        "tax": "3634.95",
        "effective_rate": "0.015420",
        # Combined by statute, so Medicare names no earners (2026-09-11 spec §2.5).
        "per_person": [],
    }
    assert body["social_security"]["taxable_wages"] == "168600.00"  # capped at the wage base
    assert body["social_security"]["tax"] == "10453.20"
    assert body["disability"] == {
        "w2_income": "235724.46",
        "taxable_wages": "235424.46",
        "tax": "1950.00",
        "effective_rate": "0.008272",
        # The per-worker families DO name them — one line here, for the single bundle the
        # engine synthesized, nameless because `create_all` seeds no people. Its figures
        # are the aggregate's, which is what an earner list of one has to mean.
        "per_person": [
            {
                "person_id": None,
                "name": None,
                "w2_income": "235724.46",
                "taxable_wages": "235424.46",
                "tax": "1950.00",
                "effective_rate": "0.008272",
                "table": "default",
            }
        ],
    }
    # CG unfolded to the 15% base + the explicit NIIT line: derivations in
    # test_tax_service.py's _CANONICAL_TABLE.
    assert body["capital_gains"] == {
        "taxable_income": "197176.20",
        "gains_amount": "179.13",
        "tax": "26.87",
        "effective_rate": "0.150000",
    }
    assert body["niit"] == {
        # Same wire shape as capital_gains: gains_amount is NII (24.76 + 833.46 + 951.93
        # + 179.13 = 1989.28), taxable_income the surcharged base min(NII, MAGI excess
        # 11955.33) — NII binds, so the effective rate over NII is the full 3.8%.
        "taxable_income": "1989.28",
        "gains_amount": "1989.28",
        "tax": "75.59",
        "effective_rate": "0.038000",
    }
    # CG unfolded to the 15% base + the explicit NIIT line: derivations in
    # test_tax_service.py's _CANONICAL_TABLE.
    assert body["totals"] == {
        "gross_income": "237973.17",
        "total_income": "211776.20",
        "total_tax": "72824.61",
        "take_home": "165148.56",
        "effective_rate": "0.306020",
    }


async def test_summary_2026_has_no_gains_so_no_capital_gains_rate(auth_client, definitions):
    """2026 is the pinned year with zero gains: the CG rate is the sheet's #DIV/0!, i.e.
    null rather than 0.000000. Its two headline canonical figures ride along."""
    await put_inputs(auth_client, 2026, inputs_payload(2026))
    await put_brackets(auth_client, 2026, brackets_payload(2026)["jurisdictions"])

    body = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert body["warnings"] == []
    assert body["capital_gains"] == {
        # 250296.21 between 2026-09-09 and 2026-09-11: §199A briefly counted twice, once
        # inside the STORED itemized total and once below the line. The total is computed
        # now (spec §1.3) and excludes it, so the line is deducted once and this is back.
        "taxable_income": "250304.21",
        "gains_amount": "0.00",
        "tax": "0.00",
        "effective_rate": None,
    }
    assert body["niit"] == {
        "taxable_income": "0.00",
        "gains_amount": "0.00",
        "tax": "0.00",
        "effective_rate": None,  # NII of 0 is the sheet's #DIV/0!
    }
    # Both moved with §199A and moved BACK when the itemized total stopped being stored
    # (2026-09-11 spec §1.3): federal tax 57160.35 -> 57157.79 -> 57160.35, because the 8
    # is deducted once rather than twice.
    assert body["federal"]["tax"] == "57160.35"
    assert body["totals"]["total_tax"] == "98584.56"


async def test_summary_warns_on_stored_folded_niit_rates(auth_client, definitions):
    """A hand-stored (or pre-migration) folded CG table surfaces the advisory on the
    wire, normalized despite Numeric(7,4) scale — and the summary still computes."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    payload = brackets_payload(2024)["jurisdictions"]
    payload["capital_gains"] = [
        {"rate": "0", "threshold": "0"},
        {"rate": "0.188", "threshold": "47026"},
        {"rate": "0.238", "threshold": "518900"},
    ]
    await put_brackets(auth_client, 2024, payload)

    body = (await auth_client.get(f"{YEARS}/2024/summary")).json()
    assert body["warnings"] == [
        "stored capital-gains rate(s) 0.188/0.238 appear to fold the NIIT surcharge in — "
        "NIIT is computed as its own line; store the base rates 0.15/0.2"
    ]
    assert body["capital_gains"]["tax"] == "33.68"  # walked verbatim: the double-charge
    assert body["niit"]["tax"] == "75.59"


async def test_summary_never_serializes_a_signed_zero(auth_client, definitions):
    """Exemption credits with no tax to offset drive state tax to -0.001, which quantizes
    to Decimal("-0.00") — "-0.00" on the wire unless the serializer collapses the sign.

    On a SETTLED year (was 2033): a table-less single year in the future refuses to compute
    at all since 2026-09-09 (spec 4g), and this test needs the numbers.
    """
    await put_inputs(auth_client, 2023, {"state_exemption_credits": "0.001"})

    body = (await auth_client.get(f"{YEARS}/2023/summary")).json()
    assert body["state"]["tax"] == "0.00"
    assert body["totals"]["total_tax"] == "0.00"
    assert body["totals"]["take_home"] == "0.00"
    assert (await auth_client.get(ALL_SUMMARY)).json()["years"] == [body]


async def test_summary_404_when_year_missing(auth_client, definitions):
    resp = await auth_client.get(f"{YEARS}/2024/summary")
    assert resp.status_code == 404
    assert "2024" in resp.json()["detail"]


async def test_all_years_summary_skips_input_less_years(auth_client, definitions):
    await put_brackets(auth_client, 2023, brackets_payload(2023)["jurisdictions"])  # no inputs
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_brackets(auth_client, 2024, brackets_payload(2024)["jurisdictions"])
    await put_inputs(auth_client, 2025, {"annual_salary": "1"})  # sparse but non-empty

    body = (await auth_client.get(ALL_SUMMARY)).json()
    assert [year["year"] for year in body["years"]] == [2024, 2025]  # 2023 has no inputs
    assert body["years"][0]["totals"]["total_tax"] == "72824.61"

    sparse = body["years"][1]
    assert sparse["totals"]["total_tax"] == "0.00"
    assert sparse["federal"]["effective_rate"] is None  # 0 AGI: the sheet's #DIV/0!
    assert any(w.startswith("missing inputs defaulted to 0: ") for w in sparse["warnings"])
    assert JURISDICTION_WARN_MISSING.format(j="federal", year=2025) in sparse["warnings"]


async def test_summary_guards_absurd_but_legal_inputs(auth_client, definitions):
    """A GET must never 422/500 on values the API itself accepted (Task 1 review I3).

    MOVED 2026-09-09 (spec §2, units): this test used to build its absurdity from the
    engine's one PRODUCT of two inputs, treasury dividends x a -9999999999.9999 exempt
    share, for a ~10^20 state AGI. That share is now a percent key fenced to 0..1, so the
    API no longer accepts the factor and the product is unreachable — the guard is proved
    from money keys instead. Four bound-legal (|v| < 10^10) NEGATIVE pre-tax deductions
    each ADD to AGI, none of them appears in gross income, and the result is a ~4x10^10
    AGI over a 0.0001 gross income: money past the 10^10 column bound serializes anyway
    (plain quantize, never money.py's bounded one), and only the ~10^14 totals rate
    degrades to null plus a warning. Old figures: state AGI 99999999999998000000.00,
    total tax 12299999999999735394.73.
    """
    await put_brackets(auth_client, 2024, brackets_payload(2024)["jurisdictions"])
    await put_inputs(
        auth_client,
        2024,
        {
            "trad_401k_contributions": "-9999999999.9999",
            "hsa_contributions": "-9999999999.9999",
            "hsa_contributions_employer": "-9999999999.9999",
            "pretax_dental": "-9999999999.9999",
            "unq_div_other": "0.0001",
        },
    )

    resp = await auth_client.get(f"{YEARS}/2024/summary")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["federal"]["agi"] == "40000000000.00"
    assert body["state"]["agi"] == "20000000000.00"  # the two HSA legs are added back
    assert body["state"]["tax"] == "2459981394.73"
    assert body["totals"]["total_tax"] == "17964950185.68"
    assert body["totals"]["take_home"] == "-17964950185.68"
    assert body["state"]["effective_rate"] == "0.122999"  # in range: still served
    assert body["totals"]["effective_rate"] is None  # ~10^14 over 0.0001: nulled, not 500
    assert "totals effective rate out of range" in body["warnings"]


# --- what-if ---


async def seeded_2024(auth_client) -> None:
    """The pinned 2024 column through the real editors — the what-if's baseline."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_brackets(auth_client, 2024, brackets_payload(2024)["jurisdictions"])


async def what_if(auth_client, **body) -> dict:
    resp = await auth_client.post(WHAT_IF, json={"year": 2024, **body})
    assert resp.status_code == 200, resp.text  # fail here, not on a later KeyError
    return resp.json()


async def seed_holding(db, *, held: str = "100.000000", quote: str | None = "62.5000") -> int:
    """100 NVDA at 50 (avg cost 50), DATELESS like the imported book, quoted at 62.50.

    Column scale on purpose (conftest contract): shares Numeric(16,6), prices Numeric(14,4).
    """
    security = Security(ticker="NVDA", name="NVIDIA", holding_type="stock")
    db.add(security)
    await db.flush()
    db.add(
        PositionTransaction(
            security_id=security.id,
            portfolio_account=acct("Taxable"),
            type="buy",
            txn_date=None,  # the dateless book: the term default has to warn
            shares=Decimal(held),
            price=Decimal("50.0000"),
            sort_index=1,
        )
    )
    if quote is not None:
        db.add(
            LatestPrice(
                security_id=security.id,
                price=Decimal(quote),
                quoted_at=datetime(2026, 8, 14, 20, 30, tzinfo=UTC),
                source="yfinance",
            )
        )
    await db.commit()
    return security.id


async def seed_lot(
    db,
    *,
    sold: bool = False,
    purchase_date: date = date(2020, 2, 28),
    qualifying_date: date = date(2099, 1, 1),
) -> int:
    """One unsold ESPP lot, hand-computable: 10 sh, sub 100, FMV 120, price 85.

    The default dates are chosen so BOTH the disposition and the term are the same on any day
    the suite runs — the router reads the real clock, so a lot whose qualifying date is
    decades out is always disqualified, and a purchase decades back is always long-term.
    """
    lot = EsppLot(
        purchase_date=purchase_date,
        qualifying_date=qualifying_date,
        shares=Decimal("10.0000"),
        subscription_price=Decimal("100.00000"),
        purchase_fmv=Decimal("120.00000"),
        purchase_price=Decimal("85.00000"),
        sold_date=date(2021, 3, 1) if sold else None,
        sold_price=Decimal("99.00000") if sold else None,
    )
    db.add(lot)
    await db.commit()
    return lot.id


async def test_what_if_empty_scenario_echoes_baseline(auth_client, definitions):
    """The legal no-op: the engine runs twice over the same inputs, so the two panels are
    identical and every delta is a zero. The baseline is also the SUMMARY endpoint's body,
    field for field — one quantization discipline, not two."""
    await seeded_2024(auth_client)

    body = await what_if(auth_client)
    assert body["year"] == 2024
    assert body["scenario"] == body["baseline"]
    assert body["baseline"] == (await auth_client.get(f"{YEARS}/2024/summary")).json()
    assert body["delta"] == {
        "total_tax": "0.00",
        "take_home": "0.00",
        "federal_tax": "0.00",
        "state_tax": "0.00",
        "medicare_tax": "0.00",
        "social_security_tax": "0.00",
        "disability_tax": "0.00",
        "capital_gains_tax": "0.00",
        "niit_tax": "0.00",
        "effective_rate": "0.000000",
    }
    assert body["changed_inputs"] == []
    assert body["sale_details"] == []
    assert body["espp_sale_details"] == []
    assert body["warnings"] == []


async def test_what_if_override_crosses_the_niit_threshold(auth_client, definitions):
    """C5: the endpoint changed NOT AT ALL — scenarios inherit the NIIT line through
    compute_breakdown. Raising the 401k deduction pulls MAGI back under the threshold,
    so the baseline's NIIT line vanishes from the scenario and the totals delta carries
    the move (delta stays the rendered-totals subtraction, never a third computation)."""
    await seeded_2024(auth_client)

    # Baseline MAGI = 211776.20 + 179.13 = 211955.33 (11955.33 over the single 200000);
    # override 21567.84 -> 36567.84 (-15000 of AGI): scenario MAGI 196955.33, excess 0.
    body = await what_if(auth_client, overrides={"trad_401k_contributions": "36567.84"})

    assert body["baseline"]["niit"]["tax"] == "75.59"
    assert body["scenario"]["niit"]["tax"] == "0.00"
    assert body["scenario"]["niit"]["taxable_income"] == "0.00"
    assert body["scenario"]["niit"]["gains_amount"] == "1989.28"  # NII itself is untouched
    # Scenario totals, derived: fed_ti 182176.20 -> fed 36764.788; state_ti 194761.146385
    # -> state 14506.115613805; FICA unchanged (3634.94981 + 10453.20 + 1950 — trad-401k
    # stays IN the wage bases); cg 26.8695 (same stack, lower floor, same 15% tier); niit
    # 0. Total 67335.922923805 -> 67335.92 vs baseline 72824.61.
    assert body["scenario"]["totals"]["total_tax"] == "67335.92"
    assert body["delta"]["total_tax"] == "-5488.69"
    assert Decimal(body["delta"]["total_tax"]) == Decimal(
        body["scenario"]["totals"]["total_tax"]
    ) - Decimal(body["baseline"]["totals"]["total_tax"])
    # C5's NIIT move now has its own delta line (2026-09-03 planning-sandboxes spec §13):
    # scenario NIIT 0.00 − baseline 75.59, the two summaries' subtraction and nothing else.
    assert body["delta"]["niit_tax"] == "-75.59"
    assert Decimal(body["delta"]["niit_tax"]) == Decimal(body["scenario"]["niit"]["tax"]) - Decimal(
        body["baseline"]["niit"]["tax"]
    )


async def test_what_if_long_sale_moves_ltcg_and_delta(auth_client, db, definitions):
    """A 40-share sale at the stored quote: average cost in, BOTH LTCG keys out."""
    await seeded_2024(auth_client)
    security_id = await seed_holding(db)

    body = await what_if(auth_client, sales=[{"security_id": security_id, "shares": "40"}])

    assert body["sale_details"] == [
        {
            "security_id": security_id,
            "ticker": "NVDA",
            "shares": "40.000000",
            "price": "62.5000",  # defaulted to the latest quote, at ITS column scale
            "proceeds": "2500.00",
            "cost_basis": "2000.00",  # 40 x the 50.00 average cost
            "gain": "500.00",
            "term": "long",
            "warnings": ["NVDA: acquisition dates unknown — treated as long-term"],
        }
    ]
    # The load-bearing pin: a leg moves the COMPONENT, and only the component. The total
    # it rolls up into is computed (2026-09-11 spec §1.4), so there is no row to list and
    # nothing the user could have typed under that name.
    assert body["changed_inputs"] == [
        {
            "key": "ltcg_brokerage",
            "label": "LTCG: Brokerage Gain/Loss",
            "before": "0.00",
            "after": "500.00",
            "unit": "money",
        },
    ]
    assert body["warnings"] == ["NVDA: acquisition dates unknown — treated as long-term"]

    # The delta is the two RENDERED figures subtracted — never a third computation.
    scenario_tax = Decimal(body["scenario"]["totals"]["total_tax"])
    baseline_tax = Decimal(body["baseline"]["totals"]["total_tax"])
    assert Decimal(body["delta"]["total_tax"]) == scenario_tax - baseline_tax
    assert scenario_tax > baseline_tax  # 500 of long-term gain costs real tax
    assert Decimal(body["delta"]["capital_gains_tax"]) == Decimal(
        body["scenario"]["capital_gains"]["tax"]
    ) - Decimal(body["baseline"]["capital_gains"]["tax"])
    assert Decimal(body["delta"]["take_home"]) == Decimal(
        body["scenario"]["totals"]["take_home"]
    ) - Decimal(body["baseline"]["totals"]["take_home"])
    # The 2026-08-25 CA-CG fix's user-visible symptom: a long-term sale must move STATE
    # tax too — the panel can never again answer "Δ state ≈ $0" for a long sale.
    assert Decimal(body["delta"]["state_tax"]) == Decimal(
        body["scenario"]["state"]["tax"]
    ) - Decimal(body["baseline"]["state"]["tax"])
    assert Decimal(body["delta"]["state_tax"]) > 0
    # Nothing about the sale reached the stored year.
    assert (await auth_client.get(f"{YEARS}/2024/summary")).json() == body["baseline"]


async def test_what_if_espp_disqualified_hits_w2_not_fica(
    auth_client, db, definitions, monkeypatch
):
    """A disqualified disposition splits into W-2 ordinary income and a capital leg. The
    ordinary half is W-2 income-tax wages and NOT Medicare / Social Security / SDI wages
    (IRC §3121(a)(22); 2026-09-23 spec §W6 — the sheet's structure charged FICA on it)."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    # The leg names no sale day, so it sells on the default one (2026-12-06 spec §9): read on
    # Mon 2026-12-07, a 2024 what-if can only sell today.
    monkeypatch.setattr("app.services.clock.product_today", lambda: date(2026, 12, 7))

    body = await what_if(auth_client, espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000"}])

    # Sold in 2026 and counted in 2024's return: the leg says so, and so does the response.
    out_of_year = (
        f"Lot {lot_id} sells on Dec 7, 2026 — in 2026; this what-if counts it in 2024's return."
    )
    assert body["espp_sale_details"] == [
        {
            "lot_id": lot_id,
            "purchase_date": "2020-02-28",
            "shares": "10.0000",
            "sale_date": "2026-12-07",
            "sale_price": "150.0000",
            "proceeds": "1500.00",
            "adjusted_basis": "1200.00",  # 10 x 85 = 850.00 + the 350.00 ordinary
            "ordinary_income": "350.00",  # (120 - 85) x 10, the bargain element at purchase
            "capital_gain": "300.00",  # (150 - 120) x 10
            "term": "long",
            "disposition": "disqualified",
            "warnings": [out_of_year],
        }
    ]
    assert body["warnings"] == [out_of_year]
    assert body["changed_inputs"] == [
        {
            "key": "ltcg_espp_component",
            "label": "LTCG: ESPP Sale Component",
            "before": "0.00",
            "after": "300.00",
            "unit": "money",
        },
        {
            "key": "w2_espp_sale_component",
            "label": "W2: ESPP Sale Component",
            "before": "0.00",
            "after": "350.00",
            "unit": "money",
        },
    ]
    # FICA does NOT move with the W-2 line: the 350 is not Medicare wages.
    assert body["delta"]["medicare_tax"] == "0.00"
    assert body["scenario"]["medicare"]["taxable_wages"] == "231274.46"  # the baseline's
    # The proof that the ENGINE re-derived the total rather than the scenario carrying one:
    # nothing in the body says `other_w2_income`, and the reported W-2 income moved by the
    # leg anyway (2026-09-11 spec §1.4).
    assert body["baseline"]["medicare"]["w2_income"] == "235724.46"
    assert body["scenario"]["medicare"]["w2_income"] == "236074.46"  # + the 350 ordinary leg
    assert not any(row["key"] == "other_w2_income" for row in body["changed_inputs"])
    # ...nor Social Security nor SDI — and income tax does move.
    assert body["delta"]["social_security_tax"] == "0.00"
    assert body["delta"]["disability_tax"] == "0.00"
    assert Decimal(body["delta"]["federal_tax"]) > 0


@pytest.mark.parametrize(
    ("today", "expected"),
    [
        (date(2024, 6, 14), "2024-06-14"),  # a Friday in the what-if year: today
        (date(2023, 11, 20), "2024-01-01"),  # a Monday the year before: Jan 1 of the year
        (date(2026, 12, 7), "2026-12-07"),  # a Monday after it: never a day already behind us
    ],
)
async def test_an_espp_leg_without_a_sale_date_sells_on_the_default_day(
    auth_client, db, definitions, monkeypatch, today, expected
):
    """2026-12-06 spec §9: today when the what-if year is the current one, else Jan 1 of
    that year, but never earlier than today."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    monkeypatch.setattr("app.services.clock.product_today", lambda: today)
    body = await what_if(auth_client, espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000"}])
    [detail] = body["espp_sale_details"]
    assert detail["sale_date"] == expected
    # Bought 2020-02-28, qualifying 2099: every default day is a long-held disqualifying sale.
    assert (detail["disposition"], detail["term"]) == ("disqualified", "long")


@pytest.mark.parametrize(
    ("today", "sale_date", "warning"),
    [
        # A past year's default day is today, in another year.
        (date(2026, 12, 7), None, "Lot {lot} sells on Dec 7, 2026 — in 2026"),
        (date(2024, 6, 14), None, None),  # the default day inside the year
        (date(2026, 12, 7), "2024-09-03", None),  # a typed day inside the year
        (date(2026, 12, 7), "2027-09-03", "Lot {lot} sells on Sep 3, 2027 — in 2027"),
        (date(2026, 12, 7), "2023-12-29", "Lot {lot} sells on Dec 29, 2023 — in 2023"),
    ],
)
async def test_an_espp_leg_sold_outside_the_what_if_year_warns(
    auth_client, db, definitions, monkeypatch, today, sale_date, warning
):
    """2026-12-06 spec §9: the scenario counts every leg in the what-if year's return, so a
    leg whose sale day, typed or defaulted, falls in another year says so: on the leg, and in
    the response's warnings, which the page and the assistant both read."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    monkeypatch.setattr("app.services.clock.product_today", lambda: today)
    leg = {"lot_id": lot_id, "sale_price": "150.0000"}
    if sale_date is not None:
        leg["sale_date"] = sale_date
    body = await what_if(auth_client, espp_sales=[leg])
    expected = (
        []
        if warning is None
        else [warning.format(lot=lot_id) + "; this what-if counts it in 2024's return."]
    )
    [detail] = body["espp_sale_details"]
    assert detail["warnings"] == expected
    assert body["warnings"] == expected


@pytest.mark.parametrize(
    ("today", "purchase_date", "expected", "warning"),
    [
        # Bought later in the what-if year than today: its purchase day, inside the year.
        (date(2024, 6, 14), date(2024, 8, 30), "2024-08-30", None),
        # Bought in a later year: its purchase day again, which the out-of-year warning names.
        (
            date(2026, 12, 7),
            date(2030, 2, 28),
            "2030-02-28",
            "Lot {lot} sells on Feb 28, 2030 — in 2030; this what-if counts it in 2024's return.",
        ),
    ],
)
async def test_a_defaulted_leg_never_sells_before_its_lot_was_bought(
    auth_client, db, definitions, monkeypatch, today, purchase_date, expected, warning
):
    """A future-dated lot's default day would fall before its purchase: the leg sells on the
    purchase day instead, as a typed day before it would 422."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db, purchase_date=purchase_date)
    monkeypatch.setattr("app.services.clock.product_today", lambda: today)
    body = await what_if(auth_client, espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000"}])
    [detail] = body["espp_sale_details"]
    assert detail["sale_date"] == expected
    # Sold the day it was bought: a disqualifying, short-term sale.
    assert (detail["disposition"], detail["term"]) == ("disqualified", "short")
    assert detail["warnings"] == ([] if warning is None else [warning.format(lot=lot_id)])


async def test_what_if_espp_sells_part_of_a_lot(auth_client, db, definitions):
    """2026-12-06 spec §9: `shares` sells part of the lot, and every figure scales with it."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    body = await what_if(
        auth_client, espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000", "shares": "4"}]
    )
    [detail] = body["espp_sale_details"]
    assert detail["shares"] == "4.0000"  # the lot column's 4 dp
    assert detail["proceeds"] == "600.00"  # 4 x 150
    assert detail["ordinary_income"] == "140.00"  # (120 - 85) x 4
    assert detail["capital_gain"] == "120.00"  # (150 - 120) x 4
    assert detail["adjusted_basis"] == "480.00"  # 4 x 85 = 340.00 + 140.00
    assert body["sale_summary"]["proceeds"] == "600.00"
    assert body["sale_summary"]["gain"] == "260.00"  # 140.00 ordinary + 120.00 capital


@pytest.mark.parametrize(
    ("shares", "message"),
    [
        ("12", "selling 12.0000 shares of lot {lot} — only 10.0000 held"),
        ("0", "shares must be positive"),
        ("-1", "shares must be positive"),
        ("0.00001", "shares must be positive"),  # 0.0000 at the column's 4 dp
        ("1e9", "shares: |value| must be below 10^8"),  # espp_lots.shares is Numeric(12,4)
    ],
)
async def test_what_if_espp_shares_stay_inside_the_lot(
    auth_client, db, definitions, shares, message
):
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    resp = await auth_client.post(
        WHAT_IF,
        json={
            "year": 2024,
            "espp_sales": [{"lot_id": lot_id, "sale_price": "150", "shares": shares}],
        },
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == message.format(lot=lot_id)


@pytest.mark.parametrize(
    ("sale_date", "day", "disposition", "term", "ordinary", "capital", "basis"),
    [
        # Fri: the first anniversary itself is still short-term.
        ("2031-02-28", "Feb 28, 2031", "disqualified", "short", "350.00", "300.00", "1200.00"),
        # Mon: the next trading day is past it.
        ("2031-03-03", "Mar 3, 2031", "disqualified", "long", "350.00", "300.00", "1200.00"),
        # Thu: the day before the first qualifying day.
        ("2031-09-04", "Sep 4, 2031", "disqualified", "long", "350.00", "300.00", "1200.00"),
        # Fri: the first qualifying day; ordinary = min(650.00 gain, 10 x 100 x 15 % = 150.00).
        ("2031-09-05", "Sep 5, 2031", "qualified", "long", "150.00", "500.00", "1000.00"),
    ],
)
async def test_what_if_espp_judges_each_leg_on_its_sale_date(
    auth_client, db, definitions, sale_date, day, disposition, term, ordinary, capital, basis
):
    """2026-12-06 spec §9: QD/DD and the capital term follow the leg's own sale day. The lot
    was bought Thu 2030-02-28 in an offering granted Tue 2029-09-04 (Mon Sep 3 is Labor Day),
    so its first qualifying day is max(2031-09-04, 2031-02-28) + 1 = 2031-09-05. Disqualified:
    ordinary (120 - 85) x 10, capital (150 - 120) x 10, basis 850.00 + 350.00."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db, purchase_date=date(2030, 2, 28), qualifying_date=date(2031, 9, 5))
    body = await what_if(
        auth_client,
        espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000", "sale_date": sale_date}],
    )
    [detail] = body["espp_sale_details"]
    assert (detail["sale_date"], detail["disposition"], detail["term"]) == (
        sale_date,
        disposition,
        term,
    )
    assert (detail["ordinary_income"], detail["capital_gain"], detail["adjusted_basis"]) == (
        ordinary,
        capital,
        basis,
    )
    # A 2031 sale modelled in the 2024 what-if (the one year seeded) counts in 2024's return.
    assert detail["warnings"] == [
        f"Lot {lot_id} sells on {day} — in 2031; this what-if counts it in 2024's return."
    ]


async def test_what_if_espp_judges_a_lot_on_the_plan_rule_not_an_early_stored_day(
    auth_client, db, definitions
):
    """A lot stored with a qualifying day one day early — a row typed before the writers
    enforced the rule, or imported — is judged on the rule's day (2026-12-06 spec §2, rules A
    and H): more than 2 years after its offering's grant date. Granted Tue 2029-09-04, bought
    Thu 2030-02-28, stored as qualifying on Thu 2031-09-04, the grant's anniversary itself.
    A sale that day is long-term but still disqualified; Fri Sep 5 is the first qualifying
    day. The stored day alone would have called the Sep 4 sale qualified."""
    await seeded_2024(auth_client)
    db.add(EsppOffering(offering_start=date(2029, 9, 4), subscription_price=Decimal("100.00000")))
    await db.commit()
    lot_id = await seed_lot(db, purchase_date=date(2030, 2, 28), qualifying_date=date(2031, 9, 4))
    for sale_date, disposition, ordinary in (
        ("2031-09-04", "disqualified", "350.00"),
        ("2031-09-05", "qualified", "150.00"),
    ):
        body = await what_if(
            auth_client,
            espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000", "sale_date": sale_date}],
        )
        [detail] = body["espp_sale_details"]
        assert (detail["disposition"], detail["term"], detail["ordinary_income"]) == (
            disposition,
            "long",
            ordinary,
        ), sale_date


@pytest.mark.parametrize(
    ("sale_date", "message"),
    [
        ("2020-02-27", "sale_date must be on or after the lot's purchase date (2020-02-28)"),
        ("3026-01-01", "sale_date: date must be between 1900-01-01 and 2100-12-31"),
    ],
)
async def test_what_if_espp_sale_date_is_fenced(auth_client, db, definitions, sale_date, message):
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    resp = await auth_client.post(
        WHAT_IF,
        json={
            "year": 2024,
            "espp_sales": [{"lot_id": lot_id, "sale_price": "150", "sale_date": sale_date}],
        },
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == message


async def test_sale_summary_with_legs_only_is_the_delta(auth_client, db, definitions):
    """2026-09-23 spec §W7: a sale reads in cash — proceeds, the tax the sale adds, what is
    left, and the gain after tax — instead of a "take-home" that never counts proceeds."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    security_id = await seed_holding(db)
    body = await what_if(
        auth_client,
        sales=[{"security_id": security_id, "shares": "40"}],
        espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000"}],
    )
    summary = body["sale_summary"]
    assert summary["proceeds"] == "4000.00"  # 2,500.00 brokerage + 1,500.00 ESPP
    assert summary["gain"] == "1150.00"  # 500 brokerage + 350 ordinary + 300 capital
    # No overrides: the tax due IS the scenario's total-tax delta, to the cent.
    assert summary["tax_due"] == body["delta"]["total_tax"]
    assert Decimal(summary["net_cash"]) == Decimal(summary["proceeds"]) - Decimal(
        summary["tax_due"]
    )
    assert Decimal(summary["after_tax_gain"]) == Decimal(summary["gain"]) - Decimal(
        summary["tax_due"]
    )


async def test_sale_summary_with_an_override_prices_the_legs_alone(auth_client, db, definitions):
    """With overrides also in the scenario the tax due counts the SALES only (one more
    engine run), so it matches the legs-only scenario and not the whole delta."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    legs = await what_if(auth_client, espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000"}])
    both = await what_if(
        auth_client,
        espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000"}],
        overrides={"qualified_dividends": "2500"},
    )
    assert both["sale_summary"]["tax_due"] == legs["sale_summary"]["tax_due"]
    assert both["sale_summary"]["tax_due"] != both["delta"]["total_tax"]
    assert both["sale_summary"]["proceeds"] == legs["sale_summary"]["proceeds"] == "1500.00"


async def test_no_sale_summary_without_legs(auth_client, definitions):
    await seeded_2024(auth_client)
    body = await what_if(auth_client, overrides={"qualified_dividends": "2500"})
    assert body["sale_summary"] is None
    empty = await what_if(auth_client)
    assert empty["sale_summary"] is None


async def test_what_if_oversell_422(auth_client, db, definitions):
    await seeded_2024(auth_client)
    security_id = await seed_holding(db)

    resp = await auth_client.post(
        WHAT_IF,
        json={"year": 2024, "sales": [{"security_id": security_id, "shares": "150"}]},
    )
    assert resp.status_code == 422
    # Both figures at share scale, so the sentence reads like the holdings table.
    assert (
        resp.json()["detail"]
        == "selling 150.000000 NVDA across the scenario — only 100.000000 held"
    )


async def test_what_if_duplicate_legs_cannot_oversell_in_aggregate(auth_client, db, definitions):
    """The fence sums ACROSS legs (branch review I1): two 60-share legs against a
    100-share position must 422 even though each leg alone would pass."""
    await seeded_2024(auth_client)
    security_id = await seed_holding(db)

    resp = await auth_client.post(
        WHAT_IF,
        json={
            "year": 2024,
            "sales": [
                {"security_id": security_id, "shares": "60"},
                {"security_id": security_id, "shares": "60"},
            ],
        },
    )
    assert resp.status_code == 422
    assert (
        resp.json()["detail"]
        == "selling 120.000000 NVDA across the scenario — only 100.000000 held"
    )


@pytest.mark.parametrize(
    ("legs", "message"),
    [
        # Two whole-lot legs: the sale the old one-leg-per-lot rule was there to stop.
        ([{"sale_price": "150"}, {"sale_price": "160"}], "selling 20.0000"),
        ([{"shares": "4"}, {"shares": "7"}], "selling 11.0000"),  # one share over
        ([{}, {"shares": "0.0001"}], "selling 10.0001"),  # the whole lot, then a sliver more
    ],
)
async def test_what_if_legs_of_one_lot_cannot_oversell_it_in_aggregate(
    auth_client, db, definitions, legs, message
):
    """The fence sums the legs of a lot, as the brokerage fence does across a security:
    listing a lot twice must not double-count its ordinary income and capital gain."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    resp = await auth_client.post(
        WHAT_IF,
        json={
            "year": 2024,
            "espp_sales": [{"lot_id": lot_id, "sale_price": "150", **leg} for leg in legs],
        },
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == (
        f"{message} shares of lot {lot_id} across the scenario — only 10.0000 held"
    )


async def test_what_if_two_partial_legs_of_one_lot_price_independently(
    auth_client, db, definitions
):
    """Legs whose shares sum within the lot are two sales of it, each judged on its own
    shares, price and day: 4 shares at 150 in March and 6 at 130 in September."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    body = await what_if(
        auth_client,
        espp_sales=[
            {"lot_id": lot_id, "sale_price": "150", "shares": "4", "sale_date": "2024-03-15"},
            {"lot_id": lot_id, "sale_price": "130", "shares": "6", "sale_date": "2024-09-03"},
        ],
    )
    march, september = body["espp_sale_details"]
    assert (march["shares"], march["sale_date"], march["proceeds"]) == (
        "4.0000",
        "2024-03-15",
        "600.00",
    )
    # (120 - 85) x 4 ordinary; 600.00 - (340.00 + 140.00) capital.
    assert (march["ordinary_income"], march["capital_gain"]) == ("140.00", "120.00")
    assert (september["shares"], september["sale_date"], september["proceeds"]) == (
        "6.0000",
        "2024-09-03",
        "780.00",
    )
    # (120 - 85) x 6 ordinary; 780.00 - (510.00 + 210.00) capital.
    assert (september["ordinary_income"], september["capital_gain"]) == ("210.00", "60.00")
    # The two legs add up in the scenario, not one of them twice.
    changed = {row["key"]: row["after"] for row in body["changed_inputs"]}
    assert changed == {"ltcg_espp_component": "180.00", "w2_espp_sale_component": "350.00"}
    assert body["sale_summary"]["proceeds"] == "1380.00"
    assert body["warnings"] == []


async def test_what_if_no_price_paths_422(auth_client, db, definitions):
    """Both defaulted-price branches refuse when nothing is quoted (branch review M2):
    a sale leg against an unquoted security, and an ESPP leg with no ESPP quote
    configured (no espp_ticker setting seeded here)."""
    await seeded_2024(auth_client)
    security_id = await seed_holding(db, quote=None)
    lot_id = await seed_lot(db)

    resp = await auth_client.post(
        WHAT_IF,
        json={"year": 2024, "sales": [{"security_id": security_id, "shares": "10"}]},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == "no price for NVDA — provide one"

    resp = await auth_client.post(WHAT_IF, json={"year": 2024, "espp_sales": [{"lot_id": lot_id}]})
    assert resp.status_code == 422
    assert resp.json()["detail"] == "no ESPP quote available — provide a sale_price"


async def test_what_if_refuses_an_override_of_a_computed_total(auth_client, definitions):
    """The what-if's own door (2026-09-11 spec §1.4): a scenario cannot set a figure the
    engine is about to rebuild, so the sentence names the components to override instead."""
    await seeded_2024(auth_client)

    resp = await auth_client.post(
        WHAT_IF, json={"year": 2024, "overrides": {"other_w2_income": "80000"}}
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == (
        "Other W2 Income is computed from its components (W2: Stock/RSUs Sold, W2: Bonuses, "
        "W2: Salary Checkpoint, W2: ESPP Sale Component, W2: Employer HSA Contribution, "
        "W2: Other) — override those instead"
    )
    # The component it names is accepted, and moves the scenario.
    ok = await auth_client.post(WHAT_IF, json={"year": 2024, "overrides": {"w2_other": "80000"}})
    assert ok.status_code == 200, ok.text
    assert [row["key"] for row in ok.json()["changed_inputs"]] == ["w2_other"]


async def test_what_if_unknown_security_404(auth_client, definitions):
    await seeded_2024(auth_client)

    resp = await auth_client.post(
        WHAT_IF, json={"year": 2024, "sales": [{"security_id": 9999, "shares": "1"}]}
    )
    assert resp.status_code == 404
    assert resp.json()["detail"] == "unknown security 9999"


async def test_what_if_sold_lot_409(auth_client, db, definitions):
    """A sold lot has already happened — modelling its sale is a stale link, not a scenario."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db, sold=True)

    resp = await auth_client.post(
        WHAT_IF, json={"year": 2024, "espp_sales": [{"lot_id": lot_id, "sale_price": "150"}]}
    )
    assert resp.status_code == 409
    assert resp.json()["detail"] == f"lot {lot_id} already sold"

    missing = await auth_client.post(
        WHAT_IF, json={"year": 2024, "espp_sales": [{"lot_id": 9999, "sale_price": "150"}]}
    )
    assert missing.status_code == 404
    assert missing.json()["detail"] == "unknown lot 9999"


async def test_what_if_unknown_override_key_422(auth_client, definitions):
    """Overrides speak the PUT-inputs vocabulary, down to the sentence."""
    await seeded_2024(auth_client)

    resp = await auth_client.post(
        WHAT_IF, json={"year": 2024, "overrides": {"nope": "2", "qualified_dividends": "2500"}}
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == "unknown input key(s): ['nope']"

    # A known key is a plain replacement, applied over the stored value.
    body = await what_if(auth_client, overrides={"qualified_dividends": "2500"})
    assert body["changed_inputs"] == [
        {
            "key": "qualified_dividends",
            "label": "Qualified Dividends",
            "before": "179.13",
            "after": "2500.00",
            "unit": "money",
        }
    ]


async def test_changed_inputs_carry_their_unit_and_its_precision(auth_client, definitions):
    """2026-09-23 spec §W10: a moved input says which box it lives in and is quantized in it —
    a percent to 4 dp (the fraction the engine multiplies by), a count whole, money at
    cents — so the list and the Apply confirm can print 97.53 % → 95 % and 18 → 20."""
    await seeded_2024(auth_client)
    body = await what_if(
        auth_client, overrides={"unq_div_state_exempt_pct": "0.95", "pay_periods": "20"}
    )
    rows = {row["key"]: row for row in body["changed_inputs"]}
    assert rows["unq_div_state_exempt_pct"] == {
        "key": "unq_div_state_exempt_pct",
        "label": "Treasury-fund dividends — state-exempt share (%)",
        "before": "0.9753",
        "after": "0.9500",
        "unit": "percent",
    }
    assert rows["pay_periods"]["before"] == "18"
    assert rows["pay_periods"]["after"] == "20"
    assert rows["pay_periods"]["unit"] == "count"


async def test_what_if_year_404(auth_client, definitions):
    """The sandbox models a REAL year: no tax_years row, no scenario."""
    resp = await auth_client.post(WHAT_IF, json={"year": 2029})
    assert resp.status_code == 404
    assert resp.json()["detail"] == "tax year 2029 not found"

    # The century guard rides on the body here, where a Path() bound cannot reach it — an
    # int4 column would otherwise answer a mistyped year with a bare DataError 500.
    out_of_range = await auth_client.post(WHAT_IF, json={"year": 99999999999})
    assert out_of_range.status_code == 422
    assert out_of_range.json()["detail"] == "year must be between 1900 and 2100"


async def test_what_if_writes_nothing(auth_client, db, definitions):
    """The whole feature's contract: a full scenario is a computation, not an edit."""
    await seeded_2024(auth_client)
    security_id = await seed_holding(db)
    lot_id = await seed_lot(db)
    before_payload = (await auth_client.get(f"{YEARS}/2024/inputs")).json()
    before_rows = {
        row.key: str(row.value)
        for row in (await db.execute(select(TaxInput).where(TaxInput.year == 2024))).scalars()
    }

    body = await what_if(
        auth_client,
        sales=[{"security_id": security_id, "shares": "40", "term": "short"}],
        espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000"}],
        overrides={"qualified_dividends": "2500", "interest_standard": None},
    )
    assert body["scenario"] != body["baseline"]  # the scenario really did move

    db.expire_all()  # re-read from Postgres, not from the identity map
    after_rows = {
        row.key: str(row.value)
        for row in (await db.execute(select(TaxInput).where(TaxInput.year == 2024))).scalars()
    }
    assert after_rows == before_rows  # byte-identical, key for key
    assert (await auth_client.get(f"{YEARS}/2024/inputs")).json() == before_payload
    # Nor did the scenario touch the lot it modelled, or invent a year row.
    lot = await db.get(EsppLot, lot_id)
    assert (lot.sold_date, lot.sold_price) == (None, None)
    years = (await db.execute(select(func.count()).select_from(TaxYear))).scalar_one()
    assert years == 1


def test_what_if_delta_without_a_niit_line_still_validates():
    """Additive: the assistant's compact result and stored older payloads carry no niit_tax."""
    from app.schemas.taxes import WhatIfDelta

    delta = WhatIfDelta(
        total_tax=Decimal("0.00"),
        take_home=Decimal("0.00"),
        federal_tax=Decimal("0.00"),
        state_tax=Decimal("0.00"),
        medicare_tax=Decimal("0.00"),
        social_security_tax=Decimal("0.00"),
        disability_tax=Decimal("0.00"),
        capital_gains_tax=Decimal("0.00"),
        effective_rate=None,
    )
    assert delta.niit_tax is None


async def test_taxes_endpoints_require_auth(client):
    assert (await client.get(YEARS)).status_code == 401
    assert (await client.delete(f"{YEARS}/2024")).status_code == 401
    assert (await client.get(f"{YEARS}/2024/inputs")).status_code == 401
    assert (await client.put(f"{YEARS}/2024/inputs", json={"values": {}})).status_code == 401
    assert (await client.get(f"{YEARS}/2024/brackets")).status_code == 401
    put_brackets_resp = await client.put(f"{YEARS}/2024/brackets", json={"jurisdictions": {}})
    assert put_brackets_resp.status_code == 401
    assert (await client.post(f"{YEARS}/2025/clone-brackets-from/2024")).status_code == 401
    assert (await client.get(f"{YEARS}/2024/summary")).status_code == 401
    assert (await client.get(ALL_SUMMARY)).status_code == 401
    assert (await client.post(WHAT_IF, json={"year": 2024})).status_code == 401


# --- filing status ---


@pytest.fixture
async def household(db):
    """Me + Partner. `create_all` seeds no people, so every OTHER test in this file runs
    on an empty roster — which is exactly the pre-household spelling the API still has to
    support."""
    from app.models import Person

    me = Person(name="Me", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([me, partner])
    await db.commit()
    return me, partner


async def set_status(auth_client, year: int, status: str) -> dict:
    resp = await auth_client.patch(f"{YEARS}/{year}", json={"filing_status": status})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def test_years_default_to_single_and_patch_sets_the_status(auth_client, definitions):
    await put_inputs(auth_client, 2026, {"annual_salary": "150000"})
    assert (await auth_client.get(YEARS)).json()[0]["filing_status"] == "single"

    body = await set_status(auth_client, 2026, "married_joint")
    assert body == {
        "year": 2026,
        "notes": None,
        "filing_status": "married_joint",
        "input_count": 1,
        "bracket_count": 0,
    }
    assert (await auth_client.get(YEARS)).json()[0]["filing_status"] == "married_joint"


async def test_patch_year_rejects_unknown_status_and_missing_year(auth_client, definitions):
    await put_inputs(auth_client, 2026, {})
    bad = await auth_client.patch(f"{YEARS}/2026", json={"filing_status": "widow"})
    assert bad.status_code == 422
    assert (await auth_client.get(YEARS)).json()[0]["filing_status"] == "single"
    # No auto-create: a status is a statement ABOUT a year that must already exist.
    missing = await auth_client.patch(f"{YEARS}/2027", json={"filing_status": "married_joint"})
    assert missing.status_code == 404
    assert "2027" in missing.json()["detail"]


async def test_a_status_change_is_change_logged_and_undoable(auth_client, db, definitions):
    """2026-09-23 spec §W8: the status is a deliberate, undoable setting — the PATCH records the
    year row's update in a change batch, names it, and hands the batch back for the Undo."""
    await put_inputs(auth_client, 2026, {"annual_salary": "150000"})
    resp = await auth_client.patch(f"{YEARS}/2026", json={"filing_status": "married_joint"})
    assert resp.status_code == 200
    batch = resp.headers["X-Change-Batch"]
    logged = (
        (await db.execute(select(ChangeLog).where(ChangeLog.batch_id == UUID(batch))))
        .scalars()
        .all()
    )
    assert [(row.table_name, row.op) for row in logged] == [("tax_years", "update")]
    assert logged[0].label == "Changed 2026 filing status to Married filing jointly"
    assert logged[0].before["filing_status"] == "single"
    assert logged[0].after["filing_status"] == "married_joint"

    undone = await auth_client.post(f"/api/v1/activity/batches/{batch}/undo")
    assert undone.status_code == 200, undone.text
    assert (await auth_client.get(YEARS)).json()[0]["filing_status"] == "single"


async def test_an_unchanged_status_logs_nothing_and_offers_no_undo(auth_client, db, definitions):
    await put_inputs(auth_client, 2026, {})
    resp = await auth_client.patch(f"{YEARS}/2026", json={"filing_status": "single"})
    assert resp.status_code == 200
    assert "X-Change-Batch" not in resp.headers
    count = (
        await db.execute(
            select(func.count()).select_from(ChangeLog).where(ChangeLog.table_name == "tax_years")
        )
    ).scalar_one()
    assert count == 0


async def test_status_options_are_the_servers_rules(
    auth_client, household, definitions, monkeypatch
):
    """What each status would mean for the year, from the rules the engine itself applies —
    `_return_people` and `_missing_for_status` — so the dialog never re-derives them."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: date(2026, 9, 23))
    me, partner = household
    await put_inputs(auth_client, 2026, {})
    await put_brackets(auth_client, 2026, brackets_payload(2024)["jurisdictions"])  # single only
    resp = await auth_client.get(f"{YEARS}/2026/status-options")
    assert resp.status_code == 200
    body = resp.json()
    assert (body["year"], body["current"]) == (2026, "single")
    assert [option["status"] for option in body["options"]] == [
        "single",
        "married_joint",
        "married_separate",
    ]
    options = {option["status"]: option for option in body["options"]}
    assert options["single"] == {
        "status": "single",
        "label": "Single",
        "people": [{"id": me.id, "name": "Me"}],
        "tables_missing": [],
        "computable": True,
        # Whose withholding the Will I owe? card would count (code-quality M3): the card's
        # own people, so the dialog names who joins or leaves it without a rule of its own.
        "withholding_people": [{"id": me.id, "name": "Me"}],
        # No marriage date on file, so the Dec 31 rule refuses nothing (2026-12-07 spec §5).
        "available": True,
        "unavailable_reason": None,
    }
    assert options["married_joint"]["label"] == "Married filing jointly"
    assert options["married_joint"]["people"] == [
        {"id": me.id, "name": "Me"},
        {"id": partner.id, "name": "Partner"},
    ]
    assert options["married_separate"]["people"] == [{"id": me.id, "name": "Me"}]
    assert options["married_separate"]["tables_missing"] == list(JURISDICTIONS)
    assert options["married_separate"]["computable"] is False
    assert options["married_joint"]["withholding_people"] == [
        {"id": me.id, "name": "Me"},
        {"id": partner.id, "name": "Partner"},
    ]
    assert options["married_separate"]["withholding_people"] == [{"id": me.id, "name": "Me"}]
    assert (await auth_client.get(f"{YEARS}/2031/status-options")).status_code == 404


async def test_status_options_count_nobodys_withholding_off_the_cards_year(
    auth_client, household, definitions, monkeypatch
):
    """The Will I owe? card answers for the product year alone, so no status of another year
    moves anybody's withholding on or off it."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: date(2026, 9, 23))
    await put_inputs(auth_client, 2025, {})
    body = (await auth_client.get(f"{YEARS}/2025/status-options")).json()
    assert [option["withholding_people"] for option in body["options"]] == [[], [], []]


async def test_single_summary_shape_is_unchanged(auth_client, definitions):
    """The additive keys, and nothing else: a single year still carries every section."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_brackets(auth_client, 2024, brackets_payload(2024)["jurisdictions"])

    body = (await auth_client.get(f"{YEARS}/2024/summary")).json()
    assert body["filing_status"] == "single"
    assert body["brackets_missing_for_status"] == []
    assert body["totals"]["total_tax"] == "72824.61"


async def test_settled_single_year_with_no_brackets_still_computes(auth_client, definitions):
    """The grandfathered half of 4g: a single year BEFORE this calendar year computes.

    Imported history carries real, checked figures for years whose payroll table was never
    typed in, and the per-jurisdiction warnings are how that gap is reported. (This test
    used to run on 2033 and assert that 'single' NEVER gates — see its sibling below.)
    """
    await put_inputs(auth_client, 2020, {"w2_bonuses": "1000"})

    body = (await auth_client.get(f"{YEARS}/2020/summary")).json()
    assert body["brackets_missing_for_status"] == []
    assert body["totals"]["total_tax"] == "0.00"
    assert JURISDICTION_WARN_MISSING.format(j="federal", year=2020) in body["warnings"]


async def test_current_or_future_single_year_without_core_tables_refuses(auth_client, definitions):
    """GOLDEN MOVED (2026-09-09 spec 4g). `test_single_year_with_no_brackets_still_computes`
    asserted that a single 2033 with no tables computed a total tax of "0.00" with a muted
    warning; a year the user is living in reported a federal tax of zero with a straight
    face. It now takes the same refusal path a married year does: no sections, the
    call-to-action warning, and the tiles read "—".
    """
    await put_inputs(auth_client, 2033, {"w2_bonuses": "1000"})

    body = (await auth_client.get(f"{YEARS}/2033/summary")).json()
    assert body["brackets_missing_for_status"] == list(JURISDICTIONS)
    for section in ("federal", "state", "capital_gains", "totals"):
        assert body[section] is None, section
    assert body["warnings"] == [
        "2033 is filed as single and has no single bracket table for: "
        "federal, state, medicare, social_security, disability, capital_gains"
    ]


async def test_future_single_year_missing_only_a_payroll_table_still_computes(
    auth_client, definitions
):
    """The three CORE income tables are what a refusal is judged on. A missing payroll
    table reports 0 for that jurisdiction with its own named warning — a gap the reader can
    see, rather than a wrong total hidden behind an em-dash."""
    await put_inputs(auth_client, 2033, inputs_payload(2026))
    tables = dict(brackets_payload(2026)["jurisdictions"])
    del tables["disability"]
    await put_brackets(auth_client, 2033, tables)

    body = (await auth_client.get(f"{YEARS}/2033/summary")).json()
    assert body["brackets_missing_for_status"] == []
    assert body["disability"]["tax"] == "0.00"
    assert JURISDICTION_WARN_MISSING.format(j="disability", year=2033) in body["warnings"]


async def test_the_single_grandfather_boundary_is_this_calendar_year(
    auth_client, definitions, monkeypatch
):
    """One clock, one boundary: the year BEFORE the current one is grandfathered and the
    current one is not. The PRODUCT clock is patched rather than the helper that reads it,
    so `_current_tax_year` — the only place a tax year meets "now" — is exercised too."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: date(2030, 6, 15))
    await put_inputs(auth_client, 2029, {"w2_bonuses": "1000"})
    await put_inputs(auth_client, 2030, {"w2_bonuses": "1000"})

    settled = (await auth_client.get(f"{YEARS}/2029/summary")).json()
    assert settled["brackets_missing_for_status"] == []
    assert settled["totals"]["total_tax"] == "0.00"
    current = (await auth_client.get(f"{YEARS}/2030/summary")).json()
    assert current["brackets_missing_for_status"] == list(JURISDICTIONS)
    assert current["totals"] is None


async def test_married_year_without_its_tables_refuses_to_compute(auth_client, definitions):
    """Never garbage, never a 500: the single-filer tables are RIGHT THERE and would
    produce a confident, wrong number."""
    await put_inputs(auth_client, 2026, inputs_payload(2026))
    await put_brackets(auth_client, 2026, brackets_payload(2026)["jurisdictions"])
    await set_status(auth_client, 2026, "married_joint")

    resp = await auth_client.get(f"{YEARS}/2026/summary")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["year"] == 2026
    assert body["filing_status"] == "married_joint"
    assert body["brackets_missing_for_status"] == list(JURISDICTIONS)
    for section in (
        "federal",
        "state",
        "medicare",
        "social_security",
        "disability",
        "capital_gains",
        "totals",
    ):
        assert body[section] is None, section
    assert body["warnings"] == [
        "2026 is filed as married_joint and has no married_joint bracket table for: "
        "federal, state, medicare, social_security, disability, capital_gains"
    ]


async def test_trend_feed_skips_and_names_the_refused_years(auth_client, definitions):
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_brackets(auth_client, 2024, brackets_payload(2024)["jurisdictions"])
    await put_inputs(auth_client, 2026, inputs_payload(2026))
    await put_brackets(auth_client, 2026, brackets_payload(2026)["jurisdictions"])
    await set_status(auth_client, 2026, "married_separate")

    body = (await auth_client.get(ALL_SUMMARY)).json()
    assert [year["year"] for year in body["years"]] == [2024]  # 2026 cannot be drawn
    assert body["incomplete"] == [
        {
            "year": 2026,
            "filing_status": "married_separate",
            "brackets_missing_for_status": list(JURISDICTIONS),
        }
    ]


def test_filing_status_literal_matches_the_constant():
    from typing import get_args

    from app.schemas.taxes import FilingStatus
    from app.tax_keys import FILING_STATUSES

    assert get_args(FilingStatus) == FILING_STATUSES


# --- per-person inputs ---


async def test_inputs_payload_shape_is_unchanged_without_a_roster(auth_client, definitions):
    """No people seeded (the `create_all` default): one column, person_id null, exactly
    the payload shipped today plus the additive keys."""
    await put_inputs(auth_client, 2024, {"annual_salary": "150000"})

    body = (await auth_client.get(f"{YEARS}/2024/inputs")).json()
    assert body["filing_status"] == "single"
    assert body["people"] == []
    items = items_by_key(body)
    assert len(items) == len(TAX_INPUT_DEFINITIONS) == 46
    assert items["annual_salary"]["value"] == "150000.0000"
    assert items["annual_salary"]["person_id"] is None
    assert items["annual_salary"]["is_per_person"] is True
    assert items["interest_standard"]["is_per_person"] is False
    assert items["w2_fed_withholding"]["is_per_person"] is True
    assert items["w2_fed_withholding"]["suggested"] is None  # tracker-only, never derived


async def test_inputs_render_one_column_per_person_on_a_joint_year(
    auth_client, db, household, definitions
):
    me, partner = household
    await put_inputs(auth_client, 2026, {"annual_salary": "150000"})
    await set_status(auth_client, 2026, "married_joint")

    body = (await auth_client.get(f"{YEARS}/2026/inputs")).json()
    assert body["people"] == [
        {"id": me.id, "name": "Me"},
        {"id": partner.id, "name": "Partner"},
    ]
    salary = [
        item
        for section in body["sections"]
        for item in section["items"]
        if item["key"] == "annual_salary"
    ]
    assert [item["person_id"] for item in salary] == [me.id, partner.id]
    # The legacy `values` write landed on the PRIMARY person.
    assert [item["value"] for item in salary] == ["150000.0000", None]
    # Household keys stay single-column.
    interest = [
        item
        for section in body["sections"]
        for item in section["items"]
        if item["key"] == "interest_standard"
    ]
    assert [item["person_id"] for item in interest] == [None]


async def test_person_qualified_write_round_trip(auth_client, db, household, definitions):
    me, partner = household
    resp = await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={
            "values": {"interest_standard": "2000"},
            "rows": [
                {"key": "annual_salary", "person_id": me.id, "value": "150000"},
                {"key": "annual_salary", "person_id": partner.id, "value": "90000"},
                {"key": "w2_fed_withholding", "person_id": partner.id, "value": "12000"},
            ],
        },
    )
    assert resp.status_code == 200, resp.text
    await set_status(auth_client, 2026, "married_joint")

    body = (await auth_client.get(f"{YEARS}/2026/inputs")).json()
    by_slot = {
        (item["key"], item["person_id"]): item["value"]
        for section in body["sections"]
        for item in section["items"]
    }
    assert by_slot[("annual_salary", me.id)] == "150000.0000"
    assert by_slot[("annual_salary", partner.id)] == "90000.0000"
    assert by_slot[("w2_fed_withholding", partner.id)] == "12000.0000"
    assert by_slot[("interest_standard", None)] == "2000.0000"
    # ...and the line it feeds is computed from it, once, with no person column.
    assert by_slot[("interest_total", None)] == "2000.0000"
    # The PUT body IS the GET shape.
    assert (await auth_client.get(f"{YEARS}/2026/inputs")).json() == body

    # A null clears one PERSON's row and leaves the other alone.
    await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={"rows": [{"key": "annual_salary", "person_id": partner.id, "value": None}]},
    )
    after = (await auth_client.get(f"{YEARS}/2026/inputs")).json()
    remaining = {
        (item["key"], item["person_id"]): item["value"]
        for section in after["sections"]
        for item in section["items"]
    }
    assert remaining[("annual_salary", partner.id)] is None
    assert remaining[("annual_salary", me.id)] == "150000.0000"


async def test_computed_totals_are_per_column(auth_client, db, household, definitions):
    """The derived-W2 chain is one PERSON's: the partner's pay_periods x gross_paycheck
    must not be built from the primary's salary (2026-09-11 spec §1.2 — the sum of the
    products, never the product of the sums)."""
    me, partner = household
    await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={
            "rows": [
                {"key": "pay_periods", "person_id": me.id, "value": "24"},
                {"key": "annual_salary", "person_id": me.id, "value": "144000"},
                {"key": "pay_periods", "person_id": partner.id, "value": "24"},
                {"key": "annual_salary", "person_id": partner.id, "value": "96000"},
                {"key": "itemized_salt", "value": "9000"},
            ]
        },
    )
    await set_status(auth_client, 2026, "married_joint")

    body = (await auth_client.get(f"{YEARS}/2026/inputs")).json()
    values = {
        (item["key"], item["person_id"]): item["value"]
        for section in body["sections"]
        for item in section["items"]
    }
    assert values[("gross_paycheck", me.id)] == "6000.0000"
    assert values[("gross_paycheck", partner.id)] == "4000.0000"
    assert values[("latest_w2_income", me.id)] == "144000.0000"
    assert values[("latest_w2_income", partner.id)] == "96000.0000"
    # A household total is column-invariant, so it renders once with no person.
    assert values[("itemized_deduction", None)] == "9000.0000"
    # A column with no component of a line shows a dash there, not a computed zero.
    assert values[("other_w2_income", me.id)] is None


async def test_annual_salary_suggests_each_persons_in_force_profile(
    auth_client, db, household, definitions, monkeypatch
):
    """The head of the derived-W2 chain has no sheet formula — but a person with a
    paycheck profile has already told the app their salary, so the Taxes page offers it
    instead of asking twice (spec §4.1). One profile in force PER PERSON."""
    # Frozen inside 2026: the chip reads a PAST year's Dec 31 (2026-12-06 spec §6), so on
    # the real clock in 2027 the "30 days ago" raise below would fall after 2026 ended.
    monkeypatch.setattr("app.services.clock.product_today", lambda: date(2026, 9, 23))
    me, partner = household
    today = clock.product_today()
    db.add_all(
        [
            PaycheckProfile(
                person_id=me.id,
                effective_date=today - timedelta(days=800),
                annual_salary=Decimal("150000.00"),
            ),
            PaycheckProfile(
                person_id=me.id,
                effective_date=today - timedelta(days=30),
                annual_salary=Decimal("188930.00"),
            ),
            PaycheckProfile(
                person_id=partner.id,
                effective_date=today - timedelta(days=30),
                annual_salary=Decimal("96000.00"),
            ),
        ]
    )
    await db.commit()
    await put_inputs(auth_client, 2026, {})
    await set_status(auth_client, 2026, "married_joint")

    body = (await auth_client.get(f"{YEARS}/2026/inputs")).json()
    suggested = {
        (item["key"], item["person_id"]): item["suggested"]
        for section in body["sections"]
        for item in section["items"]
    }
    # The LATER profile, at the suggestion scale (4dp) every other suggestion uses.
    assert suggested[("annual_salary", me.id)] == "188930.0000"
    assert suggested[("annual_salary", partner.id)] == "96000.0000"
    # Downstream of the head is a COMPUTED cell with no chip at all, and no salary row is
    # stored here — so it shows a dash rather than a zero.
    assert suggested[("gross_paycheck", me.id)] is None
    values = {
        (item["key"], item["person_id"]): item["value"]
        for section in body["sections"]
        for item in section["items"]
    }
    assert values[("gross_paycheck", me.id)] is None


async def test_annual_salary_has_no_suggestion_without_a_profile(
    auth_client, db, household, definitions, monkeypatch
):
    # Frozen inside 2026, like the sister test above: the chip reads a PAST year's Dec 31,
    # so on the real clock in 2027 the "30 days ago" profile would start after 2026 ended.
    monkeypatch.setattr("app.services.clock.product_today", lambda: date(2026, 9, 23))
    me, partner = household
    db.add(
        PaycheckProfile(
            person_id=me.id,
            effective_date=clock.product_today() - timedelta(days=30),
            annual_salary=Decimal("123456.00"),
        )
    )
    await db.commit()
    await put_inputs(auth_client, 2026, {})
    await set_status(auth_client, 2026, "married_joint")

    body = (await auth_client.get(f"{YEARS}/2026/inputs")).json()
    suggested = {
        (item["key"], item["person_id"]): item["suggested"]
        for section in body["sections"]
        for item in section["items"]
    }
    assert suggested[("annual_salary", me.id)] == "123456.0000"
    # Nothing is invented for a person the app has no paycheck for.
    assert suggested[("annual_salary", partner.id)] is None


async def test_salary_chip_offers_the_profile_in_force_in_that_tax_year(
    auth_client, household, definitions, monkeypatch
):
    """A past year's chip is the salary that year ENDED on — the profile in force on its
    Dec 31 — never today's: a 2025 return viewed in December 2026 must not be offered the
    March 2026 raise (2026-12-06 spec §6). The current year's chip is still today's."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: date(2026, 12, 6))
    for effective, salary in (("2025-01-01", "100000"), ("2026-03-01", "150000")):
        resp = await auth_client.post(
            "/api/v1/paycheck/profiles",
            json={"effective_date": effective, "annual_salary": salary},
        )
        assert resp.status_code == 201, resp.text
    for year in (2024, 2025, 2026):
        await put_inputs(auth_client, year, {})

    async def salary_chip(year: int) -> str | None:
        body = (await auth_client.get(f"{YEARS}/{year}/inputs")).json()
        return items_by_key(body)["annual_salary"]["suggested"]

    # A past year: the profile in force on its Dec 31, never today's.
    assert await salary_chip(2025) == "100000.0000"
    # A past year that ended before the first profile has no salary on file: no chip, not
    # the paycheck page's "earliest future profile" fallback.
    assert await salary_chip(2024) is None
    # The current year: the profile in force today.
    assert await salary_chip(2026) == "150000.0000"


async def test_salary_chip_skips_a_profile_that_starts_after_the_tax_year(
    auth_client, household, definitions, monkeypatch
):
    """The paycheck page falls back to a person's earliest FUTURE profile ("the check that
    is coming"), but a profile that starts after a tax year ends is not that year's salary:
    a partner whose job starts next January gets no chip for this year, and next year's
    chip is that job's salary."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: date(2026, 12, 6))
    _me, partner = household
    resp = await auth_client.post(
        "/api/v1/paycheck/profiles",
        json={"person_id": partner.id, "effective_date": "2027-01-01", "annual_salary": "90000"},
    )
    assert resp.status_code == 201, resp.text
    for year in (2026, 2027):
        await put_inputs(auth_client, year, {})
    await set_status(auth_client, 2026, "married_joint")
    await set_status(auth_client, 2027, "married_joint")

    async def partner_chip(year: int) -> str | None:
        body = (await auth_client.get(f"{YEARS}/{year}/inputs")).json()
        return {
            (item["key"], item["person_id"]): item["suggested"]
            for section in body["sections"]
            for item in section["items"]
        }[("annual_salary", partner.id)]

    assert await partner_chip(2026) is None
    assert await partner_chip(2027) == "90000.0000"


async def test_put_inputs_rejects_person_on_a_household_key(auth_client, household, definitions):
    me, _partner = household
    resp = await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={"rows": [{"key": "interest_standard", "person_id": me.id, "value": "5"}]},
    )
    assert resp.status_code == 422
    assert "interest_standard" in resp.json()["detail"]
    assert (await auth_client.get(YEARS)).json() == []  # not even the year row


async def test_put_inputs_rejects_unknown_person_and_duplicate_slots(
    auth_client, household, definitions
):
    me, _partner = household
    unknown = await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={"rows": [{"key": "annual_salary", "person_id": 9999, "value": "1"}]},
    )
    assert unknown.status_code == 422
    assert "9999" in unknown.json()["detail"]

    duplicate = await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={
            "values": {"annual_salary": "1"},
            "rows": [{"key": "annual_salary", "person_id": me.id, "value": "2"}],
        },
    )
    # `values` resolves to the primary person, so this IS the same slot twice.
    assert duplicate.status_code == 422
    assert "annual_salary" in duplicate.json()["detail"]
    assert (await auth_client.get(YEARS)).json() == []


async def test_a_legacy_null_row_is_adopted_not_duplicated(auth_client, db, household, definitions):
    """A row written before the roster existed carries person_id NULL on a per-person key.
    The next write must move it, never insert a second row the unique key would reject."""
    from app.models import TaxInput as TaxInputModel

    me, _partner = household
    db.add(TaxYear(year=2026))
    await db.flush()
    db.add(TaxInputModel(year=2026, key="annual_salary", value=Decimal("100000.0000")))
    await db.commit()

    await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={"rows": [{"key": "annual_salary", "person_id": me.id, "value": "150000"}]},
    )
    stored = (
        (
            await db.execute(
                select(TaxInputModel).where(
                    TaxInputModel.year == 2026, TaxInputModel.key == "annual_salary"
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(stored) == 1
    assert (stored[0].person_id, stored[0].value) == (me.id, Decimal("150000.0000"))


async def test_one_legacy_null_row_is_adopted_by_only_one_column(
    auth_client, db, household, definitions
):
    """Both columns written in ONE body, over a single legacy NULL row.

    Only one person can inherit that row; the other needs a fresh insert. Handing it to
    each of them in turn would keep just the last column's value and silently drop the
    first — a wrong-money bug on exactly the write the household migration invites."""
    from app.models import TaxInput as TaxInputModel

    me, partner = household
    db.add(TaxYear(year=2026))
    await db.flush()
    db.add(TaxInputModel(year=2026, key="annual_salary", value=Decimal("100000.0000")))
    await db.commit()

    resp = await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={
            "rows": [
                {"key": "annual_salary", "person_id": me.id, "value": "150000"},
                {"key": "annual_salary", "person_id": partner.id, "value": "90000"},
            ]
        },
    )
    assert resp.status_code == 200, resp.text
    stored = {
        row.person_id: row.value
        for row in (
            await db.execute(
                select(TaxInputModel).where(
                    TaxInputModel.year == 2026, TaxInputModel.key == "annual_salary"
                )
            )
        ).scalars()
    }
    assert stored == {me.id: Decimal("150000.0000"), partner.id: Decimal("90000.0000")}


async def test_a_partner_write_never_adopts_the_primarys_legacy_null_row(
    auth_client, db, household, definitions
):
    """Only the PRIMARY may adopt a legacy NULL row — every read already says it is theirs.

    `_owner_column` folds a per-person NULL onto columns[0], so the summary has been
    counting that 100000 as the primary's all along. A partner write of the same key must
    therefore insert its OWN row: adopting would move the money into the partner's column
    without the primary's line being touched, and a partner `null` would delete it outright.
    """
    from app.models import TaxInput as TaxInputModel

    me, partner = household
    db.add(TaxYear(year=2026))
    await db.flush()
    db.add(TaxInputModel(year=2026, key="annual_salary", value=Decimal("100000.0000")))
    await db.commit()

    async def salaries() -> dict[int | None, Decimal]:
        return {
            row.person_id: row.value
            for row in (
                await db.execute(
                    select(TaxInputModel).where(
                        TaxInputModel.year == 2026, TaxInputModel.key == "annual_salary"
                    )
                )
            ).scalars()
        }

    async def write(person_id: int, value: str | None):
        resp = await auth_client.put(
            f"{YEARS}/2026/inputs",
            json={"rows": [{"key": "annual_salary", "person_id": person_id, "value": value}]},
        )
        assert resp.status_code == 200, resp.text

    await write(partner.id, "90000")
    assert await salaries() == {None: Decimal("100000.0000"), partner.id: Decimal("90000.0000")}

    # ...and unsetting the partner's line takes only the partner's row with it.
    await write(partner.id, None)
    assert await salaries() == {None: Decimal("100000.0000")}

    # The primary still adopts, exactly as before: one row, never two.
    await write(me.id, "150000")
    assert await salaries() == {me.id: Decimal("150000.0000")}


# --- brackets by status ---


async def test_brackets_default_to_single_and_statuses_are_independent(auth_client, definitions):
    await put_brackets(auth_client, 2026, {"federal": rows(("0.10", "0"))})
    joint = await auth_client.put(
        f"{YEARS}/2026/brackets",
        json={"filing_status": "married_joint", "jurisdictions": {"federal": rows(("0.12", "0"))}},
    )
    assert joint.status_code == 200, joint.text
    assert joint.json()["filing_status"] == "married_joint"

    single_body = (await auth_client.get(f"{YEARS}/2026/brackets")).json()
    assert single_body["filing_status"] == "single"
    assert single_body["statuses_with_rows"] == ["married_joint", "single"]
    assert single_body["jurisdictions"]["federal"] == [
        {"bracket_index": 1, "rate": "0.1000", "threshold": "0.00"}
    ]
    joint_body = (
        await auth_client.get(f"{YEARS}/2026/brackets", params={"filing_status": "married_joint"})
    ).json()
    assert joint_body["jurisdictions"]["federal"] == [
        {"bracket_index": 1, "rate": "0.1200", "threshold": "0.00"}
    ]
    # A full replace of one status leaves the other's TABLES alone...
    await auth_client.put(
        f"{YEARS}/2026/brackets",
        json={"filing_status": "married_joint", "jurisdictions": {"federal": []}},
    )
    after = (await auth_client.get(f"{YEARS}/2026/brackets")).json()
    assert after["filing_status"] == single_body["filing_status"]
    assert after["jurisdictions"] == single_body["jurisdictions"]
    # ...while the emptied status honestly drops off the year's tab list.
    assert after["statuses_with_rows"] == ["single"]


async def test_get_brackets_rejects_an_unknown_status(auth_client, definitions):
    await put_brackets(auth_client, 2026, {"federal": rows(("0.10", "0"))})
    resp = await auth_client.get(f"{YEARS}/2026/brackets", params={"filing_status": "widow"})
    assert resp.status_code == 422


async def test_clone_as_married_joint_copies_the_single_tables_with_review_flags(
    auth_client, definitions
):
    """The "Clone as MFJ" flow: same year, single tables in, MFJ tables out."""
    await put_brackets(auth_client, 2026, brackets_payload(2026)["jurisdictions"])

    resp = await auth_client.post(
        f"{YEARS}/2026/clone-brackets-from/2026", params={"target_status": "married_joint"}
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["filing_status"] == "married_joint"
    source = (await auth_client.get(f"{YEARS}/2026/brackets")).json()
    assert body["jurisdictions"] == source["jurisdictions"]  # verbatim, index for index
    assert body["review_flags"] == {
        "verbatim_ok": ["social_security", "disability"],
        "review": ["federal", "state", "capital_gains", "medicare"],
        # 2026 single has no figures stored, so the clone copied none (2026-12-07 spec §10.3).
        "figures": None,
    }

    # A second clone into the same status is a 409, never a silent merge.
    conflict = await auth_client.post(
        f"{YEARS}/2026/clone-brackets-from/2026", params={"target_status": "married_joint"}
    )
    assert conflict.status_code == 409
    assert "2026" in conflict.json()["detail"]
    assert "married_joint" in conflict.json()["detail"]
    # ...and the single tables it cloned FROM are untouched.
    assert (await auth_client.get(f"{YEARS}/2026/brackets")).json() == source


async def test_clone_only_ever_reads_the_source_years_single_tables(auth_client, definitions):
    """MFJ tables are never a clone SOURCE: the helper's whole job is "start my married
    tables from my single ones"."""
    await auth_client.put(
        f"{YEARS}/2024/brackets",
        json={"filing_status": "married_joint", "jurisdictions": {"federal": rows(("0.12", "0"))}},
    )
    missing = await auth_client.post(f"{YEARS}/2025/clone-brackets-from/2024")
    assert missing.status_code == 404
    assert "2024" in missing.json()["detail"]


async def test_clone_target_status_defaults_to_single(auth_client, definitions):
    await put_brackets(auth_client, 2024, {"federal": rows(("0.10", "0"))})
    body = (await auth_client.post(f"{YEARS}/2025/clone-brackets-from/2024")).json()
    assert body["filing_status"] == "single"
    assert body["jurisdictions"]["federal"] == [
        {"bracket_index": 1, "rate": "0.1000", "threshold": "0.00"}
    ]


async def test_brackets_missing_state_clears_once_the_tables_are_cloned(auth_client, definitions):
    """End to end: flip to MFJ, get the call-to-action, clone, get numbers."""
    await put_inputs(auth_client, 2026, inputs_payload(2026))
    await put_brackets(auth_client, 2026, brackets_payload(2026)["jurisdictions"])
    await set_status(auth_client, 2026, "married_joint")
    assert (await auth_client.get(f"{YEARS}/2026/summary")).json()["totals"] is None

    await auth_client.post(
        f"{YEARS}/2026/clone-brackets-from/2026", params={"target_status": "married_joint"}
    )
    body = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert body["brackets_missing_for_status"] == []
    # Cloned verbatim from the single tables, so the figures are the single goldens
    # (98584.56 until §199A moved below the line on 2026-09-09, spec 4h).
    assert body["totals"]["total_tax"] == "98584.56"


async def test_married_year_reports_only_the_missing_tables(auth_client, definitions):
    await put_inputs(auth_client, 2026, inputs_payload(2026))
    await set_status(auth_client, 2026, "married_joint")
    await auth_client.put(
        f"{YEARS}/2026/brackets",
        json={
            "filing_status": "married_joint",
            "jurisdictions": {"federal": rows(("0.10", "0")), "state": rows(("0.05", "0"))},
        },
    )
    body = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert body["brackets_missing_for_status"] == [
        "medicare",
        "social_security",
        "disability",
        "capital_gains",
    ]
    assert body["totals"] is None


async def test_married_joint_sums_both_people_and_splits_the_wage_base(
    auth_client, db, household, definitions
):
    """The end-to-end wrong-money fix: two W-2s, two Social-Security wage bases."""
    me, partner = household
    await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={
            "rows": [
                {"key": "pay_periods", "person_id": me.id, "value": "20"},
                {"key": "annual_salary", "person_id": me.id, "value": "240000"},
                {"key": "pay_periods", "person_id": partner.id, "value": "20"},
                {"key": "annual_salary", "person_id": partner.id, "value": "120000"},
            ]
        },
    )
    tables = {
        "federal": rows(("0.10", "0")),
        "state": rows(("0.05", "0")),
        "medicare": rows(("0.0145", "0")),
        "social_security": rows(("0.062", "0"), ("0", "180000")),
        "disability": rows(("0.01", "0")),
        "capital_gains": rows(("0.15", "0")),
    }
    for status in ("single", "married_joint"):
        resp = await auth_client.put(
            f"{YEARS}/2026/brackets", json={"filing_status": status, "jurisdictions": tables}
        )
        assert resp.status_code == 200, resp.text

    single = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    # One shared wage base: min(300000, 180000) x .062.
    assert single["social_security"]["tax"] == "11160.00"
    assert single["social_security"]["w2_income"] == "200000.00"  # partner is off this return

    await set_status(auth_client, 2026, "married_joint")
    joint = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert joint["social_security"]["w2_income"] == "300000.00"  # both W-2s now
    # 180000 x .062 + 100000 x .062 = 11160 + 6200.
    assert joint["social_security"]["tax"] == "17360.00"
    assert joint["social_security"]["taxable_wages"] == "280000.00"
    assert joint["medicare"]["taxable_wages"] == "300000.00"  # combined walk, as designed


async def test_married_separate_covers_the_primary_person_alone(
    auth_client, db, household, definitions
):
    """An MFS return carries one spouse's income. The partner's rows stay stored — they
    belong to the joint year — but they are not on THIS return."""
    me, partner = household
    await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={
            "rows": [
                {"key": "pay_periods", "person_id": me.id, "value": "20"},
                {"key": "annual_salary", "person_id": me.id, "value": "240000"},
                {"key": "pay_periods", "person_id": partner.id, "value": "20"},
                {"key": "annual_salary", "person_id": partner.id, "value": "120000"},
            ]
        },
    )
    await put_brackets(auth_client, 2026, {"medicare": rows(("0.0145", "0"))})
    await auth_client.put(
        f"{YEARS}/2026/brackets",
        json={
            "filing_status": "married_separate",
            "jurisdictions": {
                name: (rows(("0.0145", "0")) if name == "medicare" else rows(("0.10", "0")))
                for name in JURISDICTIONS
            },
        },
    )
    await set_status(auth_client, 2026, "married_separate")

    body = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert body["medicare"]["w2_income"] == "200000.00"
    assert body["brackets_missing_for_status"] == []


# --- the what-if on a married year ---


async def test_what_if_refuses_a_year_whose_status_has_no_tables(auth_client, definitions):
    await seeded_2024(auth_client)
    await set_status(auth_client, 2024, "married_joint")

    resp = await auth_client.post(WHAT_IF, json={"year": 2024})
    assert resp.status_code == 409
    assert "married_joint" in resp.json()["detail"]


async def test_what_if_moves_the_primary_earners_fica_on_a_joint_year(
    auth_client, db, household, definitions
):
    """A what-if leg is the PRIMARY person's sale, so its wage delta lands on their
    bundle — with the partner's own wage base untouched beside it."""
    me, partner = household
    await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={
            "rows": [
                {"key": "pay_periods", "person_id": me.id, "value": "20"},
                {"key": "annual_salary", "person_id": me.id, "value": "120000"},
                {"key": "pay_periods", "person_id": partner.id, "value": "20"},
                {"key": "annual_salary", "person_id": partner.id, "value": "120000"},
            ]
        },
    )
    tables = {
        "federal": rows(("0.10", "0")),
        "state": rows(("0.05", "0")),
        "medicare": rows(("0.0145", "0")),
        "social_security": rows(("0.062", "0"), ("0", "150000")),
        "disability": rows(("0.01", "0")),
        "capital_gains": rows(("0.15", "0")),
    }
    for status in ("single", "married_joint"):
        await auth_client.put(
            f"{YEARS}/2026/brackets", json={"filing_status": status, "jurisdictions": tables}
        )
    await set_status(auth_client, 2026, "married_joint")

    body = (
        await auth_client.post(
            WHAT_IF,
            json={"year": 2026, "overrides": {"w2_other": "80000"}},
        )
    ).json()
    # Baseline: 100000 + 100000, both under the 150000 base -> 200000 x .062 = 12400.
    assert body["baseline"]["social_security"]["tax"] == "12400.00"
    # Scenario: the primary's bundle becomes 180000, capped at 150000; the partner stays
    # at 100000. (150000 + 100000) x .062 = 15500.
    assert body["scenario"]["social_security"]["tax"] == "15500.00"
    assert body["delta"]["social_security_tax"] == "3100.00"


async def test_earner_bundles_follow_column_order_not_a_string_sort(auth_client, db, definitions):
    """Primary id=2, partner id=10 — the roster where the two orderings DISAGREE.

    Every other household test runs on conftest's RESTART IDENTITY ids (1, 2), where
    column order and `sorted(per_person, key=str)` happen to agree, so none of them can
    see the bug this pins: with a 10 in the roster the string sort puts "10" ahead of "2"
    and `shift_earners` — which re-bases the what-if on `earners[0]` because that is
    meant to be the PRIMARY's — silently moves the primary's sale onto the partner's
    wage base. Asymmetric wages (100000 vs 40000) and a Social Security cap at 150000
    make the two orderings answer with different money.

    PROVEN discriminating. Reverting `_assemble_earners`' last line to
    `[earner_from_inputs(per_person[c]) for c in sorted(per_person, key=str)]` fails it
    twice over:

        At index 0 diff: Decimal('40000.0000') != Decimal('100000')  # bundle[0] is theirs
        AssertionError: assert '13640.00' == '11780.00'              # social_security

    (13640 is the partner absorbing the 80000 leg and still sitting under the base —
    100000 + 120000 — while the primary's own wages never move. The BASELINE stays
    8680.00 under either ordering, because that side only ever sums the two bundles.)
    """
    from app.api.taxes import _engine_feed
    from app.models import Person

    # EXPLICIT ids. `people.id` is a plain identity column, so an explicit insert does not
    # advance the sequence — push it past 10 so a later auto-id person in this test could
    # not collide on 2.
    db.add_all(
        [
            Person(id=2, name="Me", is_primary=True),
            Person(id=10, name="Partner", is_primary=False),
        ]
    )
    await db.flush()
    await db.execute(text("SELECT setval('people_id_seq', 10, true)"))
    await db.commit()

    await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={
            "rows": [
                {"key": "pay_periods", "person_id": 2, "value": "20"},
                {"key": "annual_salary", "person_id": 2, "value": "120000"},
                {"key": "pay_periods", "person_id": 10, "value": "20"},
                {"key": "annual_salary", "person_id": 10, "value": "48000"},
            ]
        },
    )
    tables = {
        "federal": rows(("0.10", "0")),
        "state": rows(("0.05", "0")),
        "medicare": rows(("0.0145", "0")),
        "social_security": rows(("0.062", "0"), ("0", "150000")),
        "disability": rows(("0.01", "0")),
        "capital_gains": rows(("0.15", "0")),
    }
    for status in ("single", "married_joint"):
        await auth_client.put(
            f"{YEARS}/2026/brackets", json={"filing_status": status, "jurisdictions": tables}
        )
    await set_status(auth_client, 2026, "married_joint")

    # The ordering contract itself: bundle[0] is the primary's, whatever the ids sort like.
    feed = await _engine_feed(db, 2026)
    assert [earner.w2_wages for earner in feed.earners] == [Decimal("100000"), Decimal("40000")]

    # ...and the money it decides. Baseline: 100000 + 40000, both under the 150000 base,
    # (140000) x .062 = 8680.
    body = (
        await auth_client.post(WHAT_IF, json={"year": 2026, "overrides": {"w2_other": "80000"}})
    ).json()
    assert body["baseline"]["social_security"]["tax"] == "8680.00"
    # The 80000 is the PRIMARY's leg: their bundle becomes 180000, capped at 150000, next
    # to the partner's untouched 40000. (150000 + 40000) x .062 = 11780.
    assert body["scenario"]["social_security"]["tax"] == "11780.00"
    assert body["delta"]["social_security_tax"] == "3100.00"


# --- person-summed engine feed (2026-08-26 spec §5.4/§5.7) ---
#
# `tax_inputs` is unique on (year, key, person_id), so ONE key legitimately carries several
# rows. Every engine caller must SUM them; a dict keyed on `key` alone silently keeps
# whichever row the planner returned last, which is a partner's whole W-2 disappearing from
# the liability, the money flow and the YTD tile depending on nothing but query order.
# `_engine_feed`/`_assemble_inputs` own that sum; these pins are on the PUBLIC endpoints, so
# they keep holding whatever the loader is called next.


async def _seed_people(db):
    """(primary id, partner id) — the household this batch's fixtures share."""
    me = Person(name="Me", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([me, partner])
    await db.flush()
    return me.id, partner.id


async def _seed_two_earner_year(db, year: int, status: str = "married_joint"):
    """One married year: 240k of primary W-2 + 150k of partner W-2, flat MFJ tables.

    Wages as COMPONENTS (2026-09-11 spec §1.1): 20 checks against a 288000 salary is the
    primary's 240000, 20 against 180000 is the partner's 150000, and each column
    materializes its own product — which is the sum this test is about."""
    me_id, partner_id = await _seed_people(db)
    db.add(TaxYear(year=year, filing_status=status))
    await db.flush()
    db.add_all(
        [
            TaxInput(year=year, key="pay_periods", value=Decimal("20"), person_id=me_id),
            TaxInput(year=year, key="annual_salary", value=Decimal("288000"), person_id=me_id),
            TaxInput(year=year, key="pay_periods", value=Decimal("20"), person_id=partner_id),
            TaxInput(year=year, key="annual_salary", value=Decimal("180000"), person_id=partner_id),
            # A HOUSEHOLD key: one NULL row, which must survive the sum verbatim.
            TaxInput(year=year, key="interest_standard", value=Decimal("2500"), person_id=None),
        ]
    )
    for name, table in (
        ("federal", [("0.1000", "0.00")]),
        ("state", [("0.0500", "0.00")]),
        ("medicare", [("0.0145", "0.00"), ("0.0235", "250000.00")]),
        ("social_security", [("0.0620", "0.00"), ("0.0000", "168600.00")]),
        ("disability", [("0.0110", "0.00")]),
        ("capital_gains", [("0.1500", "0.00")]),
    ):
        for index, (rate, threshold) in enumerate(table, start=1):
            db.add(
                TaxBracket(
                    year=year,
                    jurisdiction=name,
                    bracket_index=index,
                    rate=Decimal(rate),
                    threshold=Decimal(threshold),
                    filing_status=status,
                )
            )
    await db.commit()
    return me_id, partner_id


async def test_summary_sums_w2_across_people_instead_of_keeping_one_row(
    auth_client, db, definitions
):
    await _seed_two_earner_year(db, 2026)
    resp = await auth_client.get(f"{YEARS}/2026/summary")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    # 240000 + 150000 — NOT 240000 and NOT 150000. This is the whole bug: a point read
    # returns one of the two and the assertion below fails on whichever the planner picked.
    assert body["medicare"]["w2_income"] == "390000.00"
    # The household key rides along untouched: gross = 390000 wages + 2500 interest.
    assert body["totals"]["gross_income"] == "392500.00"


async def test_all_summaries_feed_sums_people_too(auth_client, db, definitions):
    # /taxes/summary builds ONE feed per year over an all-years roster read, so it is a
    # SECOND place the collapse could reappear and needs its own pin — this is the feed
    # behind the Overview page's YTD effective-tax tile.
    await _seed_two_earner_year(db, 2026)
    resp = await auth_client.get(ALL_SUMMARY)  # the file's own constant, already defined
    assert resp.status_code == 200, resp.text
    years = resp.json()["years"]
    assert [row["year"] for row in years] == [2026]
    assert years[0]["medicare"]["w2_income"] == "390000.00"
    assert years[0]["totals"]["gross_income"] == "392500.00"


async def test_single_year_inputs_are_byte_identical_under_summing(auth_client, db, definitions):
    # The single path must not move: after the migration a single filer's per-person keys sit
    # on the PRIMARY person, and summing exactly one row is that row.
    me = Person(name="Me", is_primary=True)
    db.add(me)
    await db.flush()
    db.add(TaxYear(year=2025, filing_status="single"))
    await db.flush()
    db.add_all(
        [
            TaxInput(year=2025, key="pay_periods", value=Decimal("20"), person_id=me.id),
            TaxInput(year=2025, key="annual_salary", value=Decimal("288000"), person_id=me.id),
            TaxInput(year=2025, key="interest_standard", value=Decimal("2500"), person_id=None),
            TaxInput(
                year=2025,
                key="unq_div_state_exempt_pct",
                value=Decimal("0.4500"),
                person_id=None,
            ),
        ]
    )
    db.add_all(
        [
            TaxBracket(
                year=2025,
                jurisdiction="federal",
                bracket_index=1,
                rate=Decimal("0.1000"),
                threshold=Decimal("0.00"),
                filing_status="single",
            ),
            TaxBracket(
                year=2025,
                jurisdiction="medicare",
                bracket_index=1,
                rate=Decimal("0.0145"),
                threshold=Decimal("0.00"),
                filing_status="single",
            ),
        ]
    )
    await db.commit()

    body = (await auth_client.get(f"{YEARS}/2025/summary")).json()
    assert body["medicare"]["w2_income"] == "240000.00"
    assert body["totals"]["gross_income"] == "242500.00"
    assert body["federal"]["tax"] == "24250.00"  # 10% of 242500, no deductions stored


# --- per-person payroll tables reach the engine (2026-09-11 spec §2.3) ---
#
# The motive, from production: the household's Disability table is one spouse's employer
# Voluntary Plan (1% to a ceiling) while the other spouse's payroll withholds California
# statutory SDI (1.3%, no ceiling). One table cannot hold both, so a table may carry a
# person — and `_engine_tables` has to keep the DEFAULT table apart from the person rows
# it loads beside it, or every person row would merge into the table everybody walks.


def person_rows(
    year: int,
    person_id: int,
    jurisdiction: str,
    pairs: list[tuple[str, str]],
    status: str = "single",
) -> list[TaxBracket]:
    return [
        TaxBracket(
            year=year,
            jurisdiction=jurisdiction,
            filing_status=status,
            person_id=person_id,
            bracket_index=index,
            rate=Decimal(rate),
            threshold=Decimal(threshold),
        )
        for index, (rate, threshold) in enumerate(pairs, start=1)
    ]


async def test_a_person_row_never_merges_into_the_default_table(auth_client, db, definitions):
    """The row belongs to somebody this single year's return does not even cover, and it
    would still corrupt the default Disability table if the loader did not filter it out."""
    _me_id, partner_id = await _seed_two_earner_year(db, 2026, status="single")
    before = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert before["disability"]["tax"] == "2640.00"  # 240000 x .011, the default table

    db.add_all(person_rows(2026, partner_id, "disability", [("0.0200", "0"), ("0", "100000")]))
    await db.commit()

    assert (await auth_client.get(f"{YEARS}/2026/summary")).json() == before


async def test_summary_walks_the_primarys_own_table_on_a_single_year(auth_client, db, definitions):
    """The 2026 production shape: ONE person with rows, and it is their own table that has
    to be walked — so a return with a person table is a bundle list even when it is a list
    of one, where the engine would otherwise synthesize a table-less bundle."""
    me_id, _partner_id = await _seed_two_earner_year(db, 2026, status="single")
    # A PROGRESSIVE default, so the three possible answers are three different numbers: the
    # default's 4300, this earner's own 3120, and 4450 if the person rows were merged into
    # the default table instead of replacing it.
    await put_brackets(auth_client, 2026, {"disability": rows(("0.01", "0"), ("0.02", "50000"))})
    db.add_all(person_rows(2026, me_id, "disability", [("0.0130", "0")]))
    await db.commit()

    body = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert body["disability"]["tax"] == "3120.00"  # 240000 x .013, flat and all theirs
    assert body["social_security"]["tax"] == "10453.20"  # no own SS table: 168600 x .062


async def test_joint_summary_uses_each_persons_table(auth_client, db, definitions):
    """Two earners, two Disability schedules: the default is the Voluntary Plan and the
    partner walks statutory SDI."""
    _me_id, partner_id = await _seed_two_earner_year(db, 2026)
    db.add_all(
        person_rows(2026, partner_id, "disability", [("0.0130", "0")], status="married_joint")
    )
    await db.commit()

    body = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    # 240000 x .011 (the default) + 150000 x .013 (their own).
    assert body["disability"]["tax"] == "4590.00"


async def test_a_person_table_never_satisfies_a_missing_default(auth_client, db, definitions):
    """A person table is an OVERLAY on the year's tables, never a substitute for one: a
    married year with nothing but one is still a year with no tables."""
    me_id, _partner_id = await _seed_people(db)
    db.add(TaxYear(year=2026, filing_status="married_joint"))
    await db.flush()
    db.add(TaxInput(year=2026, key="annual_salary", value=Decimal("240000"), person_id=me_id))
    db.add_all(
        person_rows(
            2026,
            me_id,
            "social_security",
            [("0.0620", "0"), ("0", "100000")],
            status="married_joint",
        )
    )
    await db.commit()

    body = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert body["brackets_missing_for_status"] == list(JURISDICTIONS)


async def test_clone_copies_person_rows(auth_client, db, definitions):
    """Per-worker tables do not depend on filing status, so the copy is right — and a
    household that clones its single tables as MFJ must not silently lose them."""
    me_id, _partner_id = await _seed_people(db)
    await db.commit()
    await put_brackets(auth_client, 2026, {"disability": rows(("0.01", "0"))})
    db.add_all(person_rows(2026, me_id, "disability", [("0.0130", "0")]))
    await db.commit()

    resp = await auth_client.post(
        f"{YEARS}/2026/clone-brackets-from/2026", params={"target_status": "married_joint"}
    )
    assert resp.status_code == 200, resp.text
    cloned = (
        (await db.execute(select(TaxBracket).where(TaxBracket.filing_status == "married_joint")))
        .scalars()
        .all()
    )
    assert sorted(((row.person_id, row.rate) for row in cloned), key=lambda pair: pair[1]) == [
        (None, Decimal("0.0100")),
        (me_id, Decimal("0.0130")),
    ]


# --- the brackets editor's per-person strip (2026-09-11 spec §2.4) ---


PER_WORKER_ONLY = "{name}: per-person tables exist only for social_security and disability"
OFF_THE_RETURN = "person {id} is not on a {status} return"
UNKNOWN_PERSON = "unknown person {id}"  # the PUT-inputs sentence, shared


async def put_person_brackets(auth_client, year, person_id, jurisdictions, status="single"):
    return await auth_client.put(
        f"{YEARS}/{year}/brackets",
        json={
            "filing_status": status,
            "person_id": person_id,
            "jurisdictions": jurisdictions,
        },
    )


async def test_brackets_payload_is_unchanged_without_a_roster(auth_client, definitions):
    """`create_all` seeds no people, and a database older than the household migration is
    the same state: the two new fields are empty rather than absent."""
    body = await put_brackets(auth_client, 2026, {"disability": rows(("0.01", "0"))})
    assert body["people"] == []
    assert body["per_person"] == []


async def test_get_brackets_carries_the_roster_of_the_tab_status(
    auth_client, db, household, definitions
):
    me, partner = household
    await put_brackets(auth_client, 2026, {"disability": rows(("0.01", "0"))})
    resp = await put_person_brackets(auth_client, 2026, me.id, {"disability": rows(("0.013", "0"))})
    assert resp.status_code == 200, resp.text

    single = (await auth_client.get(f"{YEARS}/2026/brackets")).json()
    # Single is one return for ONE person, so the strip offers one card.
    assert single["people"] == [{"id": me.id, "name": "Me"}]
    assert single["per_person"] == [
        {
            "person_id": me.id,
            "name": "Me",
            "jurisdictions": {
                "social_security": [],
                "disability": [{"bracket_index": 1, "rate": "0.0130", "threshold": "0.00"}],
            },
        }
    ]
    # ...and the DEFAULT table is still everyone's, untouched by the person's copy.
    assert single["jurisdictions"]["disability"] == [
        {"bracket_index": 1, "rate": "0.0100", "threshold": "0.00"}
    ]

    joint = (
        await auth_client.get(f"{YEARS}/2026/brackets", params={"filing_status": "married_joint"})
    ).json()
    assert joint["people"] == [{"id": me.id, "name": "Me"}, {"id": partner.id, "name": "Partner"}]
    # One entry per person either way; the MFJ tab has no person rows of its own yet.
    assert [entry["person_id"] for entry in joint["per_person"]] == [me.id, partner.id]
    assert all(
        entry["jurisdictions"] == {"social_security": [], "disability": []}
        for entry in joint["per_person"]
    )


async def test_put_brackets_writes_replaces_and_deletes_one_persons_table(
    auth_client, db, household, definitions
):
    """A full replace is per (year, jurisdiction, status, PERSON) — never wider. The joint
    tab, because that is the return whose roster has two earners on it."""
    me, partner = household
    joint = {"filing_status": "married_joint", "jurisdictions": {"disability": rows(("0.01", "0"))}}
    assert (await auth_client.put(f"{YEARS}/2026/brackets", json=joint)).status_code == 200
    for person, rate in ((me, "0.013"), (partner, "0.009")):
        resp = await put_person_brackets(
            auth_client, 2026, person.id, {"disability": rows((rate, "0"))}, status="married_joint"
        )
        assert resp.status_code == 200, resp.text

    # The echo IS the editor's re-read (it re-syncs the saved table from `per_person`).
    echo = (
        await put_person_brackets(
            auth_client,
            2026,
            me.id,
            {"disability": rows(("0.014", "0"), ("0", "200000"))},
            status="married_joint",
        )
    ).json()
    mine, theirs = echo["per_person"]
    assert (mine["person_id"], theirs["person_id"]) == (me.id, partner.id)
    assert mine["jurisdictions"]["disability"] == [
        {"bracket_index": 1, "rate": "0.0140", "threshold": "0.00"},
        {"bracket_index": 2, "rate": "0.0000", "threshold": "200000.00"},
    ]
    assert theirs["jurisdictions"]["disability"] == [
        {"bracket_index": 1, "rate": "0.0090", "threshold": "0.00"}
    ]
    assert echo["jurisdictions"]["disability"] == [
        {"bracket_index": 1, "rate": "0.0100", "threshold": "0.00"}
    ]

    # An empty list is "use the default": that person's table goes, nobody else's does.
    gone = (
        await put_person_brackets(
            auth_client, 2026, me.id, {"disability": []}, status="married_joint"
        )
    ).json()
    assert gone["per_person"][0]["jurisdictions"]["disability"] == []
    assert gone["per_person"][1]["jurisdictions"]["disability"] == [
        {"bracket_index": 1, "rate": "0.0090", "threshold": "0.00"}
    ]
    assert gone["jurisdictions"]["disability"] == [
        {"bracket_index": 1, "rate": "0.0100", "threshold": "0.00"}
    ]

    # ...and a DEFAULT replace leaves the person tables standing, the other direction of
    # the same rule.
    after = await auth_client.put(
        f"{YEARS}/2026/brackets",
        json={
            "filing_status": "married_joint",
            "jurisdictions": {"disability": rows(("0.011", "0"))},
        },
    )
    assert after.json()["per_person"][1]["jurisdictions"]["disability"] == [
        {"bracket_index": 1, "rate": "0.0090", "threshold": "0.00"}
    ]


async def test_put_brackets_refuses_a_person_on_a_per_return_jurisdiction(
    auth_client, household, definitions
):
    me, _partner = household
    resp = await put_person_brackets(auth_client, 2026, me.id, {"federal": rows(("0.10", "0"))})
    assert resp.status_code == 422
    assert resp.json()["detail"] == PER_WORKER_ONLY.format(name="federal")
    # ...and nothing was written on the way to refusing.
    assert (await auth_client.get(f"{YEARS}/2026/brackets")).status_code == 404


async def test_put_brackets_refuses_a_person_who_is_not_on_that_return(
    auth_client, household, definitions
):
    _me, partner = household
    resp = await put_person_brackets(
        auth_client, 2026, partner.id, {"disability": rows(("0.013", "0"))}
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == OFF_THE_RETURN.format(id=partner.id, status="single")
    # The same body under the status whose return DOES cover them is fine.
    ok = await put_person_brackets(
        auth_client, 2026, partner.id, {"disability": rows(("0.013", "0"))}, status="married_joint"
    )
    assert ok.status_code == 200, ok.text


async def test_put_brackets_refuses_an_unknown_person(auth_client, household, definitions):
    """An id nobody has is not "off this return" — it is the PUT-inputs sentence, because
    the two editors are answering the same question about the same roster."""
    resp = await put_person_brackets(auth_client, 2026, 4242, {"disability": rows(("0.013", "0"))})
    assert resp.status_code == 422
    assert resp.json()["detail"] == UNKNOWN_PERSON.format(id=4242)


async def test_a_persons_table_belongs_to_one_status(auth_client, household, definitions):
    """Person rows carry a status like every other bracket row, and a tab shows its own."""
    me, _partner = household
    await put_person_brackets(
        auth_client, 2026, me.id, {"social_security": rows(("0.062", "0"), ("0", "100000"))}
    )
    joint = (
        await auth_client.get(f"{YEARS}/2026/brackets", params={"filing_status": "married_joint"})
    ).json()
    assert joint["per_person"][0]["jurisdictions"]["social_security"] == []
    single = (await auth_client.get(f"{YEARS}/2026/brackets")).json()
    assert len(single["per_person"][0]["jurisdictions"]["social_security"]) == 2


async def test_person_tables_obey_the_same_table_rules(auth_client, household, definitions):
    """`_validated_table` is unchanged: a person's copy is a bracket table like any other."""
    me, _partner = household
    ascending = await put_person_brackets(
        auth_client, 2026, me.id, {"disability": rows(("0.01", "0"), ("0.02", "0"))}
    )
    assert ascending.status_code == 422
    assert ascending.json()["detail"] == "disability: thresholds must be strictly ascending"
    floored = await put_person_brackets(
        auth_client, 2026, me.id, {"disability": rows(("0.01", "1000"))}
    )
    assert floored.status_code == 422
    assert floored.json()["detail"] == "disability: the first bracket threshold must be 0"


# --- the summary's per-earner payroll lines (2026-09-11 spec §2.5) ---


async def test_summary_reports_each_earners_payroll_line(auth_client, db, definitions):
    """Two earners, two wage bases, two tables — and the summary says whose is whose."""
    me_id, partner_id = await _seed_two_earner_year(db, 2026)
    db.add_all(
        person_rows(2026, partner_id, "disability", [("0.0130", "0")], status="married_joint")
    )
    await db.commit()

    body = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert body["social_security"]["per_person"] == [
        {
            "person_id": me_id,
            "name": "Me",
            "w2_income": "240000.00",
            "taxable_wages": "168600.00",  # capped by the year's default table
            "tax": "10453.20",
            "effective_rate": "0.043555",
            "table": "default",
        },
        {
            "person_id": partner_id,
            "name": "Partner",
            "w2_income": "150000.00",
            "taxable_wages": "150000.00",  # under the cap, so the whole wage
            "tax": "9300.00",
            "effective_rate": "0.062000",
            "table": "default",
        },
    ]
    disability = body["disability"]["per_person"]
    assert [(line["name"], line["tax"], line["table"]) for line in disability] == [
        ("Me", "2640.00", "default"),  # 240000 x .011
        ("Partner", "1950.00", "own"),  # 150000 x .013
    ]
    # Medicare is a combined walk by statute and carries no earner lines at all.
    assert body["medicare"]["per_person"] == []
    # The aggregates the sub-rows sit under are still their sums.
    assert body["disability"]["tax"] == "4590.00"


async def test_summary_per_person_is_nameless_without_a_roster(auth_client, definitions):
    """A database with no people still reports the single bundle the engine synthesized —
    it just cannot say whose it is. The client renders no sub-row for it (one entry, and
    it is the default table), which is what keeps every single-filer year looking the same.
    """
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_brackets(auth_client, 2024, brackets_payload(2024)["jurisdictions"])
    body = (await auth_client.get(f"{YEARS}/2024/summary")).json()
    line = body["social_security"]["per_person"]
    assert [(entry["person_id"], entry["name"], entry["table"]) for entry in line] == [
        (None, None, "default")
    ]
    assert line[0]["taxable_wages"] == body["social_security"]["taxable_wages"]
    assert line[0]["tax"] == body["social_security"]["tax"]


async def test_a_single_earner_with_their_own_table_is_named(auth_client, db, definitions):
    """Production's 2026: one person with rows, and the table walked is theirs."""
    me_id, _partner_id = await _seed_two_earner_year(db, 2026, status="single")
    db.add_all(person_rows(2026, me_id, "disability", [("0.0130", "0")]))
    await db.commit()

    body = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert body["disability"]["per_person"] == [
        {
            "person_id": me_id,
            "name": "Me",
            "w2_income": "240000.00",
            "taxable_wages": "240000.00",
            "tax": "3120.00",
            "effective_rate": "0.013000",
            "table": "own",
        }
    ]


async def test_the_wage_sections_of_a_refused_year_carry_no_lines(auth_client, db, definitions):
    """A year waiting for its tables reports no numbers at all, per_person included."""
    await _seed_people(db)
    db.add(TaxYear(year=2026, filing_status="married_joint"))
    await db.flush()
    await db.commit()
    body = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert body["brackets_missing_for_status"] == list(JURISDICTIONS)
    assert body["social_security"] is None


async def test_the_partners_own_table_is_walked_without_the_primarys_rows(
    auth_client, db, definitions
):
    """The one-bundle rule is a question about the RETURN, not about the primary's column.

    A joint year whose only W-2 rows are the PARTNER's, and whose partner holds their own
    Disability table: every column gets a bundle, so their table is really walked, and the
    head is still the primary's — a zero-wage line that says so out loud rather than a
    silent omission.
    """
    me_id, partner_id = await _seed_people(db)
    db.add(TaxYear(year=2026, filing_status="married_joint"))
    await db.flush()
    db.add_all(
        [
            TaxInput(year=2026, key="pay_periods", value=Decimal("20"), person_id=partner_id),
            TaxInput(year=2026, key="annual_salary", value=Decimal("180000"), person_id=partner_id),
        ]
    )
    for name, table in (
        ("federal", [("0.1000", "0.00")]),
        ("state", [("0.0500", "0.00")]),
        ("medicare", [("0.0145", "0.00")]),
        ("social_security", [("0.0620", "0.00")]),
        ("disability", [("0.0110", "0.00")]),
        ("capital_gains", [("0.1500", "0.00")]),
    ):
        for index, (rate, threshold) in enumerate(table, start=1):
            db.add(
                TaxBracket(
                    year=2026,
                    jurisdiction=name,
                    filing_status="married_joint",
                    bracket_index=index,
                    rate=Decimal(rate),
                    threshold=Decimal(threshold),
                )
            )
    db.add_all(
        person_rows(2026, partner_id, "disability", [("0.0500", "0")], status="married_joint")
    )
    await db.commit()

    body = (await auth_client.get(f"{YEARS}/2026/summary")).json()
    assert body["disability"]["tax"] == "7500.00"  # 150000 x .05, the partner's OWN table
    assert body["disability"]["per_person"] == [
        {
            "person_id": me_id,
            "name": "Me",
            "w2_income": "0.00",
            "taxable_wages": "0.00",
            "tax": "0.00",
            "effective_rate": None,
            "table": "default",
        },
        {
            "person_id": partner_id,
            "name": "Partner",
            "w2_income": "150000.00",
            "taxable_wages": "150000.00",
            "tax": "7500.00",
            "effective_rate": "0.050000",
            "table": "own",
        },
    ]
    # The jurisdiction nobody has a table of their own for is unmoved: the primary's empty
    # bundle contributes a zero line and the partner walks the year's default.
    assert body["social_security"]["tax"] == "9300.00"  # 150000 x .062
    assert [line["table"] for line in body["social_security"]["per_person"]] == [
        "default",
        "default",
    ]


async def test_what_if_keeps_the_partners_wage_base_when_only_they_have_rows(
    auth_client, household, definitions
):
    """The scenario's leg is the PRIMARY's on that same year — the head really is theirs.

    This is what the one-bundle rule has to protect: `shift_earners` re-bases the what-if
    on bundle[0], so a list whose head was the partner would move the primary's sale onto
    the partner's wage base and cap it there.
    """
    _me, partner = household
    await auth_client.put(
        f"{YEARS}/2026/inputs",
        json={
            "rows": [
                {"key": "pay_periods", "person_id": partner.id, "value": "20"},
                {"key": "annual_salary", "person_id": partner.id, "value": "120000"},
            ]
        },
    )
    tables = {
        "federal": rows(("0.10", "0")),
        "state": rows(("0.05", "0")),
        "medicare": rows(("0.0145", "0")),
        "social_security": rows(("0.062", "0"), ("0", "150000")),
        "disability": rows(("0.01", "0")),
        "capital_gains": rows(("0.15", "0")),
    }
    for status in ("single", "married_joint"):
        await auth_client.put(
            f"{YEARS}/2026/brackets", json={"filing_status": status, "jurisdictions": tables}
        )
    # The partner's own SDI schedule — what makes this return a bundle list at all.
    own = await put_person_brackets(
        auth_client, 2026, partner.id, {"disability": rows(("0.013", "0"))}, status="married_joint"
    )
    assert own.status_code == 200, own.text
    await set_status(auth_client, 2026, "married_joint")

    body = (
        await auth_client.post(WHAT_IF, json={"year": 2026, "overrides": {"w2_other": "80000"}})
    ).json()
    # Baseline: the partner's 100000 alone. 100000 x .062, and their own 1.3% SDI table.
    assert body["baseline"]["social_security"]["tax"] == "6200.00"
    assert body["baseline"]["disability"]["tax"] == "1300.00"
    # Scenario: the 80000 lands on the PRIMARY's empty bundle, under the 150000 base.
    # (80000 + 100000) x .062 = 11160, and SDI is 80000 x .01 — the default, because the
    # primary has no table of their own — plus the partner's untouched 1300. Landing on the
    # PARTNER's base instead, SS would cap at 150000 (9300) and the whole 180000 would meet
    # their own 1.3% (2340).
    assert body["scenario"]["social_security"]["tax"] == "11160.00"
    assert body["scenario"]["disability"]["tax"] == "2100.00"
    assert body["delta"]["social_security_tax"] == "4960.00"
