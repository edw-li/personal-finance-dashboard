"""The comp router's writes are change-logged (2026-09-25 polish spec §6.1, lane L3b): every
comp-review and RSU-grant create, edit and delete is one batch with an Activity label and the
X-Change-Batch header, and the Activity card undoes a delete exactly — same id, same row. A
review's delete also unlinks its grants inside the same batch, so its Undo relinks them.

Invented figures throughout: the repository is public."""

from app.models import CompEvent, RsuGrant
from app.services.changelog import REPLAY_REFUSAL
from tests.exact_undo import images, label_of, logged, shape, table_images, undo

EVENTS = "/api/v1/comp/events"
GRANTS = "/api/v1/comp/rsu-grants"

EVENT = {
    "label": "FY31 Focal",
    "focal_year": 2030,
    "base_effective_date": "2030-03-16",
    "current_base": "104000",
    "new_base": "111000",
    "unvested_rsus": "130",
    "unvested_value": "51234.56",
    "unvested_as_of": "2030-03-27",
    "refresh_rsus": "80",
    "grant_price": "243.17",
    "notes": "mid-cycle focal",
}
GRANT = {
    "kind": "refresh",
    "label": "FY31 grant",
    "focal_year": 2030,
    "shares": 80,
    "grant_price": "243.17",
    "first_vest_date": "2030-06-19",
    "cliff_pct": "0.0625",
    "notes": "refresh grant",
}


async def test_comp_event_create_edit_delete_each_log_one_labelled_batch(auth_client, db):
    created = await auth_client.post(EVENTS, json=EVENT)
    assert created.status_code == 201, created.text
    rows = await logged(db, created)
    assert shape(rows) == [("insert", "comp_events")]
    assert label_of(rows) == 'Added the comp review "FY31 Focal"'
    assert rows[0].after["current_base"] == "104000.00"
    event_id = created.json()["id"]

    edited = await auth_client.patch(f"{EVENTS}/{event_id}", json={"new_base": "112000"})
    assert edited.status_code == 200, edited.text
    rows = await logged(db, edited)
    assert shape(rows) == [("update", "comp_events")]
    assert label_of(rows) == 'Edited the comp review "FY31 Focal"'
    assert (rows[0].before["new_base"], rows[0].after["new_base"]) == ("111000.00", "112000.00")

    deleted = await auth_client.delete(f"{EVENTS}/{event_id}")
    assert deleted.status_code == 204
    rows = await logged(db, deleted)
    assert shape(rows) == [("delete", "comp_events")]
    assert label_of(rows) == 'Deleted the comp review "FY31 Focal"'
    assert rows[0].before["label"] == "FY31 Focal" and rows[0].after is None


async def test_an_unchanged_comp_event_edit_logs_nothing_and_names_no_batch(auth_client):
    event_id = (await auth_client.post(EVENTS, json=EVENT)).json()["id"]
    same = await auth_client.patch(f"{EVENTS}/{event_id}", json={"new_base": "111000.00"})
    assert same.status_code == 200, same.text
    assert "x-change-batch" not in same.headers  # the client offers no Undo for a no-op


async def test_undo_restores_a_deleted_comp_event_exactly(auth_client, db):
    event_id = (await auth_client.post(EVENTS, json=EVENT)).json()["id"]
    before = await images(db, CompEvent)
    deleted = await auth_client.delete(f"{EVENTS}/{event_id}")
    assert await images(db, CompEvent) == []
    resp = await undo(auth_client, deleted)
    assert resp.status_code == 200, resp.text
    assert resp.json()["label"] == 'Undid: Deleted the comp review "FY31 Focal"'
    assert await images(db, CompEvent) == before


async def test_a_review_delete_unlinks_its_grants_and_undo_puts_both_back_exactly(auth_client, db):
    """Spec §4.4: the review goes, its grants stay. The links are nulled through the ORM and
    imaged BEFORE the review's own delete, so the Undo (which replays in reverse) restores the
    review first and then relinks its grants — both tables come back to the very same images."""
    event_id = (await auth_client.post(EVENTS, json=EVENT)).json()["id"]
    linked = await auth_client.post(GRANTS, json={**GRANT, "comp_event_id": event_id})
    assert linked.status_code == 201, linked.text
    other = await auth_client.post(GRANTS, json={**GRANT, "label": "Unlinked grant"})
    assert other.status_code == 201, other.text
    before = await table_images(db, CompEvent, RsuGrant)

    deleted = await auth_client.delete(f"{EVENTS}/{event_id}")
    assert deleted.status_code == 204
    rows = await logged(db, deleted)
    # Only the linked grant is touched; the unlinked one is not in the batch at all.
    assert shape(rows) == [("update", "rsu_grants"), ("delete", "comp_events")]
    assert label_of(rows) == 'Deleted the comp review "FY31 Focal"'
    assert (rows[0].before["comp_event_id"], rows[0].after["comp_event_id"]) == (event_id, None)
    assert [row["comp_event_id"] for row in await images(db, RsuGrant)] == [None, None]

    resp = await undo(auth_client, deleted)
    assert resp.status_code == 200, resp.text
    assert await table_images(db, CompEvent, RsuGrant) == before


async def test_rsu_grant_create_edit_delete_each_log_one_labelled_batch(auth_client, db):
    created = await auth_client.post(GRANTS, json=GRANT)
    assert created.status_code == 201, created.text
    rows = await logged(db, created)
    assert shape(rows) == [("insert", "rsu_grants")]
    assert label_of(rows) == "Added RSU grant FY31 grant"
    grant_id = created.json()["id"]

    edited = await auth_client.patch(f"{GRANTS}/{grant_id}", json={"shares": 96})
    assert edited.status_code == 200, edited.text
    rows = await logged(db, edited)
    assert shape(rows) == [("update", "rsu_grants")]
    assert label_of(rows) == "Edited RSU grant FY31 grant"
    assert (rows[0].before["shares"], rows[0].after["shares"]) == (80, 96)

    deleted = await auth_client.delete(f"{GRANTS}/{grant_id}")
    assert deleted.status_code == 204
    rows = await logged(db, deleted)
    assert shape(rows) == [("delete", "rsu_grants")]
    assert label_of(rows) == "Deleted RSU grant FY31 grant"


async def test_undo_restores_a_deleted_rsu_grant_exactly(auth_client, db):
    grant_id = (await auth_client.post(GRANTS, json=GRANT)).json()["id"]
    before = await images(db, RsuGrant)
    deleted = await auth_client.delete(f"{GRANTS}/{grant_id}")
    resp = await undo(auth_client, deleted)
    assert resp.status_code == 200, resp.text
    assert await images(db, RsuGrant) == before


async def test_undoing_a_grant_delete_after_its_label_was_reused_refuses(auth_client, db):
    """Accepted (spec §6.1): the label is the grant's unique name, so the replayed row cannot
    sit beside the new grant that took it — the replay refusal, never a 500 and never an
    overwrite of the newer grant."""
    grant_id = (await auth_client.post(GRANTS, json=GRANT)).json()["id"]
    deleted = await auth_client.delete(f"{GRANTS}/{grant_id}")
    again = await auth_client.post(GRANTS, json=GRANT)
    assert again.status_code == 201, again.text
    again_id = again.json()["id"]
    refused = await undo(auth_client, deleted)
    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"] == REPLAY_REFUSAL
    assert [row["id"] for row in await images(db, RsuGrant)] == [again_id]


async def test_undoing_a_review_delete_after_its_label_was_reused_refuses(auth_client, db):
    """Accepted (spec §6.1): the label is the review's natural key, so the replayed row cannot
    sit beside the new review that took it — the replay refusal, never a 500 and never an
    overwrite of the newer review."""
    event_id = (await auth_client.post(EVENTS, json=EVENT)).json()["id"]
    deleted = await auth_client.delete(f"{EVENTS}/{event_id}")
    assert deleted.status_code == 204
    again = await auth_client.post(EVENTS, json={**EVENT, "new_base": "112000"})
    assert again.status_code == 201, again.text
    again_id = again.json()["id"]
    refused = await undo(auth_client, deleted)
    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"] == REPLAY_REFUSAL
    assert [(row["id"], row["new_base"]) for row in await images(db, CompEvent)] == [
        (again_id, "112000.00")
    ]


async def test_a_new_review_in_the_same_focal_year_does_not_block_the_undo(auth_client, db):
    """The focal year is no longer a key (an accelerated focal shares its calendar year with the
    standard one), so only a reused LABEL refuses the replay."""
    event_id = (await auth_client.post(EVENTS, json=EVENT)).json()["id"]
    before = await images(db, CompEvent)
    deleted = await auth_client.delete(f"{EVENTS}/{event_id}")
    accelerated = await auth_client.post(
        EVENTS, json={**EVENT, "label": "FY31 Accelerated", "cycle": "accelerated"}
    )
    assert accelerated.status_code == 201, accelerated.text
    resp = await undo(auth_client, deleted)
    assert resp.status_code == 200, resp.text
    assert [row["label"] for row in await images(db, CompEvent)] == [
        "FY31 Focal",
        "FY31 Accelerated",
    ]
    assert (await images(db, CompEvent))[0] == before[0]
