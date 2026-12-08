"""PUT /taxes/years/{year}/figures and the brackets payload's figures card (2026-12-07
filing-status spec §10.1-§10.2): one status' deductions & credits beside last year's for the
same status, change-logged like the input rows they used to be, and `married_at_year_end`
answering for the YEAR whichever tab asks. Invented figures only."""

from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.models import TaxStatusFigure, TaxYear
from app.tax_keys import STATUS_FIGURE_KEYS
from tests.exact_undo import images, label_of, logged, shape, undo
from tests.status_figures import (
    FLAT_TABLES,
    JOINT_FIGURES,
    SINGLE_FIGURES,
    WEDDING,
    YEARS,
    as_stored,
    figure_values,
    get_brackets,
    put_brackets,
    put_figures,
    set_marriage_date,
    set_status,
)


async def _figure_count(db) -> int:
    statement = select(func.count()).select_from(TaxStatusFigure)
    return (await db.execute(statement)).scalar_one()


async def test_the_card_always_carries_three_figures_in_order(auth_client):
    # An empty save is legal: it auto-creates the year, like every editor's PUT.
    body = await put_figures(auth_client, 2025, {})
    assert body["figures"] == [
        {"key": key, "label": label, "value": None, "last_year": None}
        for key, label in (
            ("standard_deduction", "Standard deduction"),
            ("state_standard_deduction", "State standard deduction"),
            ("state_exemption_credits", "State exemption credits"),
        )
    ]
    assert body["married_at_year_end"] is False


async def test_a_save_creates_updates_and_deletes(auth_client, db):
    created = await put_figures(
        auth_client, 2025, {"standard_deduction": "14000.12345", "state_exemption_credits": "100"}
    )
    # Four places, half up, as an input row was; the year came into being with the save.
    assert figure_values(created) == {
        "standard_deduction": "14000.1235",
        "state_standard_deduction": None,
        "state_exemption_credits": "100.0000",
    }
    assert await db.get(TaxYear, 2025) is not None

    updated = await put_figures(
        auth_client, 2025, {"standard_deduction": "15000", "state_exemption_credits": None}
    )
    # A null deletes; a key the body leaves out is untouched; the order never moves.
    assert figure_values(updated) == {
        "standard_deduction": "15000.0000",
        "state_standard_deduction": None,
        "state_exemption_credits": None,
    }
    assert [figure["key"] for figure in updated["figures"]] == list(STATUS_FIGURE_KEYS)
    assert await _figure_count(db) == 1


async def test_last_year_comes_from_the_same_status(auth_client):
    await put_figures(auth_client, 2024, SINGLE_FIGURES)
    await put_figures(auth_client, 2024, JOINT_FIGURES, status="married_joint")
    await put_figures(auth_client, 2025, {"standard_deduction": "15000"})

    single = await get_brackets(auth_client, 2025)
    # Served beside a stored value too: the card decides where the chip shows.
    assert [
        (figure["key"], figure["value"], figure["last_year"]) for figure in single["figures"]
    ] == [
        ("standard_deduction", "15000.0000", "14000.0000"),
        ("state_standard_deduction", None, "5000.0000"),
        ("state_exemption_credits", None, "100.0000"),
    ]
    joint = await get_brackets(auth_client, 2025, "married_joint")
    assert {figure["key"]: figure["last_year"] for figure in joint["figures"]} == as_stored(
        JOINT_FIGURES
    )
    separate = await get_brackets(auth_client, 2025, "married_separate")
    assert [figure["last_year"] for figure in separate["figures"]] == [None, None, None]


async def test_figures_alone_open_a_status_tab(auth_client):
    await put_brackets(auth_client, 2025, FLAT_TABLES)
    await put_figures(auth_client, 2025, {"standard_deduction": "7000"}, status="married_separate")
    body = await get_brackets(auth_client, 2025)
    assert body["statuses_with_rows"] == ["married_separate", "single"]


@pytest.mark.parametrize(
    ("figures", "detail"),
    [
        ({"itemized_salt": "1"}, "unknown figure key(s): ['itemized_salt']"),
        ({"standard_deduction": "-1"}, "figures.standard_deduction must not be negative"),
        ({"standard_deduction": "1e10"}, "figures.standard_deduction: |value| must be below 10^10"),
    ],
)
async def test_a_refused_save_writes_nothing(auth_client, figures, detail):
    resp = await auth_client.put(
        f"{YEARS}/2025/figures", json={"filing_status": "single", "figures": figures}
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == detail
    # Refused before the first write: not even the year was created.
    assert (await auth_client.get(YEARS)).json() == []


async def test_an_unknown_status_is_refused_at_the_boundary(auth_client):
    resp = await auth_client.put(
        f"{YEARS}/2025/figures", json={"filing_status": "widowed", "figures": {}}
    )
    assert resp.status_code == 422


async def test_a_value_that_rounds_to_zero_is_a_zero(auth_client):
    # Rounded first, checked second: -0.00004 is 0.0000, never "-0.0000" and never a refusal.
    body = await put_figures(auth_client, 2025, {"state_exemption_credits": "-0.00004"})
    assert figure_values(body)["state_exemption_credits"] == "0.0000"


async def test_a_save_is_change_logged_and_undoable(auth_client, db):
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    before = await images(db, TaxStatusFigure)
    resp = await auth_client.put(
        f"{YEARS}/2025/figures",
        json={
            "filing_status": "single",
            "figures": {"standard_deduction": "15000", "state_exemption_credits": None},
        },
    )
    assert resp.status_code == 200, resp.text
    rows = await logged(db, resp)
    assert shape(rows) == [("update", "tax_status_figures"), ("delete", "tax_status_figures")]
    assert label_of(rows) == "Changed 2025 Single deductions & credits"

    undone = await undo(auth_client, resp)
    assert undone.status_code == 200, undone.text
    assert await images(db, TaxStatusFigure) == before


async def test_an_unchanged_save_offers_no_undo(auth_client):
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    resp = await auth_client.put(
        f"{YEARS}/2025/figures", json={"filing_status": "single", "figures": SINGLE_FIGURES}
    )
    assert resp.status_code == 200, resp.text
    assert "X-Change-Batch" not in resp.headers


async def test_a_first_save_is_change_logged_too(auth_client, db):
    """Every save that changes anything offers Undo, a first one (all inserts) included."""
    before = await images(db, TaxStatusFigure)
    resp = await auth_client.put(
        f"{YEARS}/2025/figures", json={"filing_status": "single", "figures": SINGLE_FIGURES}
    )
    assert resp.status_code == 200, resp.text
    assert shape(await logged(db, resp)) == [("insert", "tax_status_figures")] * 3
    undone = await undo(auth_client, resp)
    assert undone.status_code == 200, undone.text
    assert await images(db, TaxStatusFigure) == before


async def test_one_save_that_inserts_updates_and_deletes_undoes_exactly(auth_client, db):
    """One batch of all three kinds, replayed in reverse: the Undo puts back the very rows
    the save took, ids included, not just figures that read the same."""
    await put_figures(
        auth_client, 2025, {"standard_deduction": "14000", "state_standard_deduction": "5000"}
    )
    before = await images(db, TaxStatusFigure)
    resp = await auth_client.put(
        f"{YEARS}/2025/figures",
        json={
            "filing_status": "single",
            "figures": {
                "standard_deduction": "15000",
                "state_standard_deduction": None,
                "state_exemption_credits": "100",
            },
        },
    )
    assert resp.status_code == 200, resp.text
    assert shape(await logged(db, resp)) == [
        ("update", "tax_status_figures"),
        ("delete", "tax_status_figures"),
        ("insert", "tax_status_figures"),
    ]
    assert await images(db, TaxStatusFigure) != before

    undone = await undo(auth_client, resp)
    assert undone.status_code == 200, undone.text
    assert await images(db, TaxStatusFigure) == before


async def test_the_figures_put_requires_auth(client):
    resp = await client.put(
        f"{YEARS}/2025/figures", json={"filing_status": "single", "figures": {}}
    )
    assert resp.status_code == 401


async def test_married_at_year_end_describes_the_year_not_the_tab(auth_client):
    """No marriage date: the YEAR's stored status is the evidence whichever tab asks, so the
    married tabs never come and go with the tab the editor opened."""
    await put_figures(auth_client, 2025, {})
    await set_status(auth_client, 2025, "married_joint")
    await put_figures(auth_client, 2024, {})  # stays single
    for status in ("single", "married_joint", "married_separate"):
        assert (await get_brackets(auth_client, 2025, status))["married_at_year_end"] is True
        assert (await get_brackets(auth_client, 2024, status))["married_at_year_end"] is False
    # The PUT answers with the same payload, so it says the same.
    joint = await put_figures(auth_client, 2024, {}, status="married_joint")
    assert joint["married_at_year_end"] is False


async def test_with_a_marriage_date_the_date_decides(auth_client):
    # Created before the date was entered, so all three start single.
    for year in (2023, 2024, 2025):
        await put_figures(auth_client, year, {})
    await set_status(auth_client, 2023, "married_separate")
    await set_marriage_date(auth_client, WEDDING)
    assert {
        year: (await get_brackets(auth_client, year))["married_at_year_end"]
        for year in (2023, 2024, 2025)
    } == {2023: False, 2024: False, 2025: True}


async def test_every_brackets_reply_carries_the_card_and_the_flag(auth_client):
    """The editor replaces its whole payload with a save's echo, so every reply shaped as
    BracketsOut carries the three figures and the year's married flag: the GET, the PUT
    /brackets and PUT /figures replies, and the clone's. A reply without them would make the
    card or the married tabs vanish mid-session."""
    await put_brackets(auth_client, 2025, FLAT_TABLES)
    await set_status(auth_client, 2025, "married_joint")
    clone = await auth_client.post(
        f"{YEARS}/2025/clone-brackets-from/2025", params={"target_status": "married_separate"}
    )
    assert clone.status_code == 200, clone.text
    replies = [
        clone.json(),
        await put_brackets(auth_client, 2025, FLAT_TABLES),
        await put_figures(auth_client, 2025, SINGLE_FIGURES),
        await get_brackets(auth_client, 2025, "married_separate"),
    ]
    for body in replies:
        assert [figure["key"] for figure in body["figures"]] == list(STATUS_FIGURE_KEYS)
        assert body["married_at_year_end"] is True


async def test_deleting_the_year_takes_its_figures(auth_client, db):
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    await put_figures(auth_client, 2025, JOINT_FIGURES, status="married_joint")
    assert (await auth_client.delete(f"{YEARS}/2025")).status_code == 204
    assert await _figure_count(db) == 0


async def test_a_stored_negative_still_renders(auth_client, db):
    """GET never rejects stored data: a figure the PUT would refuse, written some other way,
    is served as it is stored."""
    await put_figures(auth_client, 2025, {})
    db.add(
        TaxStatusFigure(
            year=2025, filing_status="single", key="standard_deduction", value=Decimal("-5")
        )
    )
    await db.commit()
    assert figure_values(await get_brackets(auth_client, 2025))["standard_deduction"] == "-5.0000"
