"""Company vest-date exceptions (2026-12-06 spec §2.4): one row moves EVERY grant's tranche on a
grid day the company moved. Small, logged CRUD; the vesting schedule maps through it and marks
the tranches it moved.

Date facts: 2031-03-01 is a Saturday, so March 2031's Wednesdays are the 5th, 12th and 19th;
2031-06-01 is a Sunday, so June's are the 4th, 11th and 18th — 2031-03-19 and 2031-06-18 are
both company grid days. December 2026's grid day is the 9th (the 2nd Wednesday), not the 16th.
"""

from datetime import date, timedelta

import pytest

from app.models import VestDateException

EXCEPTIONS = "/api/v1/comp/vest-date-exceptions"
GRANTS = "/api/v1/comp/rsu-grants"
SCHEDULE = "/api/v1/comp/vesting-schedule"
NOT_A_GRID_DATE = (
    "Scheduled date must be a company vest date — the 3rd Wednesday of March, June or "
    "September, or the 2nd Wednesday of December"
)


async def test_exception_crud_round_trip_with_undo_header(auth_client):
    created = await auth_client.post(
        EXCEPTIONS,
        json={"scheduled_date": "2031-03-19", "actual_date": "2031-03-18", "note": "moved"},
    )
    assert created.status_code == 201, created.text
    assert created.headers.get("x-change-batch")
    row = created.json()
    assert row == {
        "id": row["id"],
        "scheduled_date": "2031-03-19",
        "actual_date": "2031-03-18",
        "note": "moved",
    }
    listed = (await auth_client.get(EXCEPTIONS)).json()
    assert [r["scheduled_date"] for r in listed] == ["2031-03-19"]
    patched = await auth_client.patch(f"{EXCEPTIONS}/{row['id']}", json={"note": None})
    assert patched.status_code == 200 and patched.json()["note"] is None
    deleted = await auth_client.delete(f"{EXCEPTIONS}/{row['id']}")
    assert deleted.status_code == 204 and deleted.headers.get("x-change-batch")


@pytest.mark.parametrize(
    ("body", "detail"),
    [
        ({"scheduled_date": "2031-03-18", "actual_date": "2031-03-17"}, NOT_A_GRID_DATE),
        (
            {"scheduled_date": "2031-03-19", "actual_date": "2031-03-19"},
            "Actual date must differ from the scheduled date",
        ),
        (
            {"scheduled_date": "2031-03-19", "actual_date": "2031-06-19"},
            "Actual date must be within 45 days of the scheduled date",
        ),
        # December's grid day is the 9th: the 3rd Wednesday is not a December vest day.
        ({"scheduled_date": "2026-12-16", "actual_date": "2026-12-15"}, NOT_A_GRID_DATE),
        # A 3rd Wednesday outside the company's vest months (Apr 15, Jan 21 2026) is no
        # company vest date: an exception there would never move a grid tranche.
        ({"scheduled_date": "2026-04-15", "actual_date": "2026-04-14"}, NOT_A_GRID_DATE),
        ({"scheduled_date": "2026-01-21", "actual_date": "2026-01-20"}, NOT_A_GRID_DATE),
    ],
)
async def test_exception_validation(auth_client, body, detail):
    resp = await auth_client.post(EXCEPTIONS, json=body)
    assert resp.status_code == 422
    assert resp.json()["detail"] == detail


@pytest.mark.parametrize("scheduled", ["2026-03-18", "2026-06-17", "2026-09-16", "2026-12-09"])
async def test_every_company_vest_day_takes_an_exception(auth_client, scheduled):
    # The 3rd Wednesday of March, June and September, and December's 2nd — each moved a day
    # earlier.
    actual = (date.fromisoformat(scheduled) - timedelta(days=1)).isoformat()
    resp = await auth_client.post(
        EXCEPTIONS, json={"scheduled_date": scheduled, "actual_date": actual}
    )
    assert resp.status_code == 201, resp.text


async def test_duplicate_scheduled_date_is_409(auth_client):
    body = {"scheduled_date": "2031-03-19", "actual_date": "2031-03-18"}
    assert (await auth_client.post(EXCEPTIONS, json=body)).status_code == 201
    dup = await auth_client.post(EXCEPTIONS, json={**body, "actual_date": "2031-03-20"})
    assert dup.status_code == 409
    assert dup.json()["detail"] == "an exception for 2031-03-19 already exists"


async def test_exception_moves_the_schedules_tranche_and_marks_it(auth_client):
    created = await auth_client.post(
        GRANTS,
        json={
            "kind": "refresh",
            "label": "Moved grant",
            "shares": 160,
            "grant_price": "50",
            "first_vest_date": "2031-03-19",
            "cliff_pct": "0.0625",
        },
    )
    assert created.status_code == 201, created.text
    moved = await auth_client.post(
        EXCEPTIONS, json={"scheduled_date": "2031-06-18", "actual_date": "2031-06-17"}
    )
    assert moved.status_code == 201, moved.text
    body = (await auth_client.get(SCHEDULE)).json()
    days = {v["vest_date"]: v for v in body["vests"]}
    assert "2031-06-18" not in days
    assert days["2031-06-17"]["moved_from"] == "2031-06-18"
    assert days["2031-03-19"]["moved_from"] is None
    # The day row carries the mark too, and the grant echo still counts the full 16-vest term.
    day = next(d for d in body["vest_days"] if d["vest_date"] == "2031-06-17")
    assert day["moved_from"] == "2031-06-18"
    assert body["grants"][0]["vest_count"] == 16


async def test_patch_validates_the_merged_row_and_rechecks_a_moved_scheduled_date(auth_client):
    first = (
        await auth_client.post(
            EXCEPTIONS, json={"scheduled_date": "2031-03-19", "actual_date": "2031-03-18"}
        )
    ).json()
    second = (
        await auth_client.post(
            EXCEPTIONS, json={"scheduled_date": "2031-06-18", "actual_date": "2031-06-17"}
        )
    ).json()
    # The merged row is what is validated: moving only the actual date out of the window fails.
    far = await auth_client.patch(f"{EXCEPTIONS}/{first['id']}", json={"actual_date": "2031-05-19"})
    assert far.status_code == 422
    assert far.json()["detail"] == "Actual date must be within 45 days of the scheduled date"
    # Taking another row's scheduled date is the 409; keeping its own is not a conflict.
    clash = await auth_client.patch(
        f"{EXCEPTIONS}/{second['id']}",
        json={"scheduled_date": "2031-03-19", "actual_date": "2031-03-20"},
    )
    assert clash.status_code == 409
    kept = await auth_client.patch(
        f"{EXCEPTIONS}/{first['id']}", json={"scheduled_date": "2031-03-19", "note": "kept"}
    )
    assert kept.status_code == 200, kept.text
    # An explicit null on a NOT NULL date is the house no-op.
    noop = await auth_client.patch(
        f"{EXCEPTIONS}/{first['id']}", json={"scheduled_date": None, "actual_date": None}
    )
    assert noop.status_code == 200
    assert (noop.json()["scheduled_date"], noop.json()["actual_date"]) == (
        "2031-03-19",
        "2031-03-18",
    )


async def test_exception_404s_and_the_id_fence(auth_client):
    missing = await auth_client.patch(f"{EXCEPTIONS}/999", json={"note": "x"})
    assert missing.status_code == 404
    assert missing.json()["detail"] == "vest-date exception not found"
    assert (await auth_client.delete(f"{EXCEPTIONS}/999")).status_code == 404
    assert (await auth_client.delete(f"{EXCEPTIONS}/99999999999")).status_code == 422


async def test_the_list_is_ascending_by_scheduled_date(auth_client, db):
    db.add_all(
        [
            VestDateException(scheduled_date=date(2031, 6, 18), actual_date=date(2031, 6, 17)),
            VestDateException(scheduled_date=date(2031, 3, 19), actual_date=date(2031, 3, 18)),
        ]
    )
    await db.commit()
    listed = (await auth_client.get(EXCEPTIONS)).json()
    assert [r["scheduled_date"] for r in listed] == ["2031-03-19", "2031-06-18"]


async def test_exception_endpoints_require_auth(client):
    assert (await client.get(EXCEPTIONS)).status_code == 401
    body = {"scheduled_date": "2031-03-19", "actual_date": "2031-03-18"}
    assert (await client.post(EXCEPTIONS, json=body)).status_code == 401
    assert (await client.patch(f"{EXCEPTIONS}/1", json={"note": None})).status_code == 401
    assert (await client.delete(f"{EXCEPTIONS}/1")).status_code == 401
