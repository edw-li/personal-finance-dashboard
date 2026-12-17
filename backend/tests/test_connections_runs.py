"""The sync's run records and the auto-record preference (2026-12-17 account connections spec
§4.8, §7 step 9): the last run under one app_settings key, the newest ten under another, and
the preference defaulting to on. Invented figures only."""

from app.lifecycle.restore import RESTORE_PRESERVED_SETTINGS
from app.models import AppSetting
from app.services.connections.keys import (
    AUTO_RECORD_KEY,
    AUTO_RECORD_SPENDING_KEY,
    LAST_SYNC_KEY,
    SYNC_RUNS_KEEP,
    SYNC_RUNS_KEY,
)
from app.services.connections.runs import (
    read_auto_record,
    read_auto_record_spending,
    read_last_run,
    read_runs,
    record_run,
    write_auto_record,
    write_auto_record_spending,
)


def run(n: int) -> dict:
    return {
        "at": f"2027-01-{n:02d}T14:00:00+00:00",
        "trigger": "scheduled",
        "ok": True,
        "duration_ms": n,
        "connections": [],
        "month": None,
        "error": None,
    }


async def test_nothing_is_read_before_the_first_run(db):
    assert await read_last_run(db) is None
    assert await read_runs(db) == []


async def test_a_run_is_the_last_run_and_heads_the_history(db):
    await record_run(db, run(1))
    await record_run(db, run(2))
    await db.commit()
    assert await read_last_run(db) == run(2)
    assert await read_runs(db) == [run(2), run(1)]
    stored = await db.get(AppSetting, LAST_SYNC_KEY)
    assert stored.value == {"value": run(2)}


async def test_the_history_keeps_the_newest_ten(db):
    for n in range(1, 14):
        await record_run(db, run(n))
    await db.commit()
    runs = await read_runs(db)
    assert len(runs) == SYNC_RUNS_KEEP == 10
    assert [item["duration_ms"] for item in runs] == list(range(13, 3, -1))


async def test_a_malformed_stored_history_restarts(db):
    db.add(AppSetting(key=SYNC_RUNS_KEY, value={"value": ["junk", run(1)]}))
    db.add(AppSetting(key=LAST_SYNC_KEY, value={"value": "junk"}))
    await db.commit()
    assert await read_last_run(db) is None
    assert await read_runs(db) == [run(1)]
    await record_run(db, run(2))
    await db.commit()
    assert await read_runs(db) == [run(2), run(1)]


async def test_auto_record_defaults_to_on_and_round_trips(db):
    assert await read_auto_record(db) is True
    await write_auto_record(db, False)
    await db.commit()
    assert await read_auto_record(db) is False
    assert (await db.get(AppSetting, AUTO_RECORD_KEY)).value == {"value": False}
    await write_auto_record(db, True)
    await db.commit()
    assert await read_auto_record(db) is True


async def test_a_malformed_auto_record_reads_as_on(db):
    db.add(AppSetting(key=AUTO_RECORD_KEY, value={"value": "no"}))
    await db.commit()
    assert await read_auto_record(db) is True


# The spending preference (2026-12-17 spending from transactions spec §4.8), beside the first.


def test_the_spending_preference_has_its_own_key_and_is_restored_like_the_first():
    assert AUTO_RECORD_SPENDING_KEY == "connections_auto_record_spending"
    # A preference: exported and restored, never kept as this server's.
    assert AUTO_RECORD_SPENDING_KEY not in RESTORE_PRESERVED_SETTINGS


async def test_auto_record_spending_defaults_to_on_and_round_trips(db):
    assert await read_auto_record_spending(db) is True
    await write_auto_record_spending(db, False)
    await db.commit()
    assert await read_auto_record_spending(db) is False
    assert (await db.get(AppSetting, AUTO_RECORD_SPENDING_KEY)).value == {"value": False}
    # The two switches are separate.
    assert await read_auto_record(db) is True
    await write_auto_record_spending(db, True)
    await db.commit()
    assert await read_auto_record_spending(db) is True


async def test_the_balances_switch_leaves_the_spending_switch_alone(db):
    await write_auto_record(db, False)
    await db.commit()
    assert await read_auto_record_spending(db) is True


async def test_a_malformed_auto_record_spending_reads_as_on(db):
    db.add(AppSetting(key=AUTO_RECORD_SPENDING_KEY, value={"value": 0}))
    await db.commit()
    assert await read_auto_record_spending(db) is True
