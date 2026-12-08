"""The clone copies a status' deductions & credits (2026-12-07 filing-status spec §10.3): the
source year's SINGLE figures, into a target status with none at all, never over a stored
one, with `review_flags.figures` saying how far to trust the copy. Invented figures."""

from app.tax_keys import STATUS_FIGURE_KEYS
from tests.status_figures import (
    FLAT_TABLES,
    SINGLE_FIGURES,
    YEARS,
    as_stored,
    figure_values,
    get_brackets,
    put_brackets,
    put_figures,
)

EMPTY = dict.fromkeys(STATUS_FIGURE_KEYS)


async def _clone(auth_client, year: int, source_year: int, status: str) -> dict:
    resp = await auth_client.post(
        f"{YEARS}/{year}/clone-brackets-from/{source_year}", params={"target_status": status}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _single_2026(auth_client) -> None:
    await put_brackets(auth_client, 2026, FLAT_TABLES)
    await put_figures(auth_client, 2026, SINGLE_FIGURES)


async def test_a_years_own_single_figures_clone_verbatim_into_mfs(auth_client):
    await _single_2026(auth_client)
    body = await _clone(auth_client, 2026, 2026, "married_separate")
    assert body["review_flags"] == {
        "verbatim_ok": ["social_security", "disability"],
        "review": ["federal", "state", "capital_gains", "medicare"],
        "figures": "verbatim_ok",
    }
    assert figure_values(body) == as_stored(SINGLE_FIGURES)


async def test_figures_cloned_into_mfj_need_review(auth_client):
    await _single_2026(auth_client)
    body = await _clone(auth_client, 2026, 2026, "married_joint")
    assert body["review_flags"]["figures"] == "review"
    assert figure_values(body) == as_stored(SINGLE_FIGURES)


async def test_another_years_figures_need_review_even_into_mfs(auth_client):
    await put_brackets(auth_client, 2025, FLAT_TABLES)
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    body = await _clone(auth_client, 2026, 2025, "married_separate")
    assert body["review_flags"]["figures"] == "review"
    stored = await get_brackets(auth_client, 2026, "married_separate")
    assert figure_values(stored) == as_stored(SINGLE_FIGURES)


async def test_a_partial_target_is_left_alone(auth_client):
    await _single_2026(auth_client)
    await put_figures(auth_client, 2026, {"standard_deduction": "30000"}, status="married_joint")
    body = await _clone(auth_client, 2026, 2026, "married_joint")
    assert body["review_flags"]["figures"] is None
    assert figure_values(body) == EMPTY | {"standard_deduction": "30000.0000"}


async def test_a_source_without_figures_copies_none(auth_client):
    await put_brackets(auth_client, 2026, FLAT_TABLES)
    body = await _clone(auth_client, 2026, 2026, "married_separate")
    assert body["review_flags"]["figures"] is None
    assert figure_values(body) == EMPTY
