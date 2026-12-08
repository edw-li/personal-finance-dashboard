"""The three per-status figures are not inputs any more (2026-12-07 filing-status spec §6,
§8.4, §9): the inputs PUT refuses them as unknown keys, the Inputs payload no longer lists
them, and a What-if can no longer override one. Invented figures."""

import pytest

from app.seed import seed_tax_definitions
from app.tax_keys import STATUS_FIGURE_KEYS
from tests.status_figures import (
    FLAT_TABLES,
    SINGLE_FIGURES,
    WHAT_IF,
    YEARS,
    put_brackets,
    put_figures,
    put_inputs,
)


@pytest.fixture
async def definitions(db):
    """tax_input_definitions rows: inputs FK to them, so they precede every PUT."""
    await seed_tax_definitions(db)
    await db.commit()


@pytest.mark.parametrize("key", STATUS_FIGURE_KEYS)
async def test_the_inputs_put_refuses_a_figure_key(auth_client, definitions, key):
    resp = await auth_client.put(f"{YEARS}/2025/inputs", json={"values": {key: "14000"}})
    assert resp.status_code == 422
    assert resp.json()["detail"] == f"unknown input key(s): [{key!r}]"
    # Refused before the first write: not even the year was created.
    assert (await auth_client.get(YEARS)).json() == []


async def test_the_inputs_payload_no_longer_lists_them(auth_client, definitions):
    await put_inputs(auth_client, 2025, {})
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    body = (await auth_client.get(f"{YEARS}/2025/inputs")).json()
    keys = {item["key"] for section in body["sections"] for item in section["items"]}
    assert keys
    assert not keys & set(STATUS_FIGURE_KEYS)


async def test_a_what_if_cannot_override_one(auth_client, definitions):
    """An old What-if URL that overrides one of the three gets the existing unknown-key
    sentence (spec §19); the panel shows it as a raw row the user can remove."""
    await put_inputs(auth_client, 2025, {"other_income_1099": "95000"})
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    await put_brackets(auth_client, 2025, FLAT_TABLES)
    resp = await auth_client.post(
        WHAT_IF, json={"year": 2025, "overrides": {"state_exemption_credits": "0"}}
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == "unknown input key(s): ['state_exemption_credits']"
