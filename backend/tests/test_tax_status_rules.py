"""The Dec 31 marriage rule on the year endpoints (2026-12-07 filing-status spec §5): which
statuses a year can use, the PATCH that refuses the rest, and the status a new year starts
on. Without a marriage date nothing changes. The wedding day is invented."""

from tests.status_figures import WEDDING, YEARS, put_figures, set_marriage_date, set_status

SINGLE_REFUSED = (
    "Single isn't available for 2025: you were married on Dec 31 (marriage date June 14, 2025)."
)
JOINT_REFUSED = (
    "Married filing jointly isn't available for 2024: your marriage date, June 14, 2025, "
    "is after this year ended."
)
SEPARATE_REFUSED = (
    "Married filing separately isn't available for 2024: your marriage date, June 14, 2025, "
    "is after this year ended."
)


async def _options(auth_client, year: int) -> dict:
    resp = await auth_client.get(f"{YEARS}/{year}/status-options")
    assert resp.status_code == 200, resp.text
    return resp.json()


def _availability(body: dict) -> dict[str, tuple[bool, str | None]]:
    return {
        option["status"]: (option["available"], option["unavailable_reason"])
        for option in body["options"]
    }


async def test_without_a_marriage_date_every_status_is_open(auth_client):
    await put_figures(auth_client, 2025, {})
    single = await _options(auth_client, 2025)
    assert (single["married_at_year_end"], single["married_basis"]) == (False, "filing_status")
    assert _availability(single) == {
        "single": (True, None),
        "married_joint": (True, None),
        "married_separate": (True, None),
    }
    await set_status(auth_client, 2025, "married_joint")
    joint = await _options(auth_client, 2025)
    # No date: the stored status is the only evidence, so a married status means married.
    assert (joint["married_at_year_end"], joint["married_basis"]) == (True, "filing_status")
    assert all(option["available"] for option in joint["options"])


async def test_married_on_dec_31_rules_out_single(auth_client):
    await set_marriage_date(auth_client, WEDDING)
    await put_figures(auth_client, 2025, {})
    body = await _options(auth_client, 2025)
    # Created after the date was entered, so the year started married filing jointly.
    assert body["current"] == "married_joint"
    assert (body["married_at_year_end"], body["married_basis"]) == (True, "marriage_date")
    assert _availability(body) == {
        "single": (False, SINGLE_REFUSED),
        "married_joint": (True, None),
        "married_separate": (True, None),
    }


async def test_a_year_before_the_wedding_rules_out_both_married_statuses(auth_client):
    await set_marriage_date(auth_client, WEDDING)
    await put_figures(auth_client, 2024, {})
    body = await _options(auth_client, 2024)
    assert body["current"] == "single"
    assert (body["married_at_year_end"], body["married_basis"]) == (False, "marriage_date")
    assert _availability(body) == {
        "single": (True, None),
        "married_joint": (False, JOINT_REFUSED),
        "married_separate": (False, SEPARATE_REFUSED),
    }


async def test_the_patch_refuses_a_status_the_date_rules_out(auth_client):
    await set_marriage_date(auth_client, WEDDING)
    await put_figures(auth_client, 2025, {})
    resp = await auth_client.patch(f"{YEARS}/2025", json={"filing_status": "single"})
    assert resp.status_code == 422
    assert resp.json()["detail"] == SINGLE_REFUSED
    assert "X-Change-Batch" not in resp.headers
    assert (await _options(auth_client, 2025))["current"] == "married_joint"
    # A status the rule allows still goes through, with its Undo.
    moved = await auth_client.patch(f"{YEARS}/2025", json={"filing_status": "married_separate"})
    assert moved.status_code == 200, moved.text
    assert moved.json()["filing_status"] == "married_separate"
    assert "X-Change-Batch" in moved.headers


async def test_the_patch_answers_404_before_the_rule(auth_client):
    """A year that does not exist has no status to judge: its 404 comes first, even for a
    status the marriage date would rule out (single, for a year after the wedding)."""
    await set_marriage_date(auth_client, WEDDING)
    resp = await auth_client.patch(f"{YEARS}/2030", json={"filing_status": "single"})
    assert resp.status_code == 404
    assert resp.json()["detail"] == "tax year 2030 not found"


async def test_without_a_marriage_date_the_patch_refuses_nothing(auth_client):
    await put_figures(auth_client, 2024, {})
    for status in ("married_joint", "married_separate", "single"):
        assert (await set_status(auth_client, 2024, status))["filing_status"] == status


async def test_a_stored_status_the_date_rules_out_still_renders(auth_client):
    """The rule binds writes only (spec §5, §19): a year stored married filing jointly before
    the date was entered keeps rendering and says why its status is unavailable; a PATCH that
    repeats that status is a write of it, so it is refused like any other."""
    await put_figures(auth_client, 2024, {})
    await set_status(auth_client, 2024, "married_joint")
    await set_marriage_date(auth_client, WEDDING)
    assert (await auth_client.get(f"{YEARS}/2024/summary")).status_code == 200
    body = await _options(auth_client, 2024)
    assert body["current"] == "married_joint"
    assert _availability(body)["married_joint"] == (False, JOINT_REFUSED)
    resp = await auth_client.patch(f"{YEARS}/2024", json={"filing_status": "married_joint"})
    assert resp.status_code == 422
    assert resp.json()["detail"] == JOINT_REFUSED


async def test_a_new_year_starts_on_the_status_the_date_gives_it(auth_client):
    # Created before the date was entered: an existing year is never moved by it.
    await put_figures(auth_client, 2027, {})
    await set_marriage_date(auth_client, WEDDING)
    for year in (2024, 2025, 2026):
        await put_figures(auth_client, year, {})
    listed = (await auth_client.get(YEARS)).json()
    assert {row["year"]: row["filing_status"] for row in listed} == {
        2024: "single",
        2025: "married_joint",
        2026: "married_joint",
        2027: "single",
    }
