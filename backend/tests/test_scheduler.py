import logging
from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

import pytest
from apscheduler.triggers.cron import CronTrigger
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.models import AppSetting
from app.services import clock
from app.services.connections.runs import record_run
from app.services.scheduler import (
    CATCHUP_DELAY_SECONDS,
    CONNECTIONS_CATCHUP_JOB_ID,
    CONNECTIONS_CRON,
    CONNECTIONS_JOB_ID,
    DEFAULT_PRICE_REFRESH_CRON,
    SCHEDULER_TIMEZONE,
    build_connections_trigger,
    build_trigger,
    get_connections_next_run_time,
    get_next_run_time,
    is_scheduler_running,
    missed_todays_run,
    product_today,
    read_cron_setting,
    reschedule_price_refresh,
)


def test_product_today_is_the_scheduler_zone_day(monkeypatch):
    # The review scenario verbatim: Monday 18:30 PT is already Tuesday 01:30 UTC — the
    # product day must still read Monday, or the weekly value snapshot gates itself off
    # under any post-close-evening cron. The implementation now lives in services/clock
    # (audit item 31, tests/test_clock.py); this asserts the scheduler's re-exported name
    # is still that one clock, so the FIRE zone and the run's "today" cannot drift apart.
    from datetime import UTC

    class _FixedDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 8, 18, 1, 30, tzinfo=UTC).astimezone(tz)

    monkeypatch.setattr("app.services.clock.datetime", _FixedDatetime)
    assert product_today() == date(2026, 8, 17)  # a Monday
    assert product_today().weekday() == 0


def test_build_trigger_parses_valid_cron():
    trigger = build_trigger("10 13 * * mon-fri")
    assert isinstance(trigger, CronTrigger)


def test_default_cron_fires_on_weekdays_not_tue_sat():
    # APScheduler's crontab numbering is 0=Mon: numeric "1-5" means Tue-Sat. The
    # default uses day NAMES so the spec's "weekdays" survives any numbering scheme.
    trigger = build_trigger(DEFAULT_PRICE_REFRESH_CRON)
    tz = ZoneInfo(SCHEDULER_TIMEZONE)
    monday_morning = datetime(2026, 8, 10, 9, 0, tzinfo=tz)
    next_fire = trigger.get_next_fire_time(None, monday_morning)
    assert next_fire is not None
    assert next_fire.weekday() == 0 and next_fire.date() == date(2026, 8, 10)
    saturday = datetime(2026, 8, 15, 9, 0, tzinfo=tz)
    assert trigger.get_next_fire_time(None, saturday).weekday() == 0  # skips the weekend


def test_build_trigger_falls_back_to_the_default_schedule():
    garbage = build_trigger("not a cron at all")
    default = build_trigger(DEFAULT_PRICE_REFRESH_CRON)
    anchor = datetime(2026, 8, 10, 9, 0, tzinfo=ZoneInfo(SCHEDULER_TIMEZONE))
    # Same resolved schedule, not merely "some CronTrigger" (Task 7 review I3).
    assert garbage.get_next_fire_time(None, anchor) == default.get_next_fire_time(None, anchor)


def test_missed_todays_run_judges_from_the_trigger_own_calendar():
    trigger = build_trigger(DEFAULT_PRICE_REFRESH_CRON)  # 13:10 PT, mon-fri
    tz = ZoneInfo(SCHEDULER_TIMEZONE)
    monday_evening = datetime(2026, 8, 10, 18, 0, tzinfo=tz)  # boot AFTER the fire
    monday_morning = datetime(2026, 8, 10, 9, 0, tzinfo=tz)  # boot BEFORE the fire
    saturday = datetime(2026, 8, 15, 18, 0, tzinfo=tz)  # no fire scheduled today

    # The restart-spanning-13:10 hazard (README 7.6): nothing ran today, fire is past.
    assert missed_todays_run(trigger, None, monday_evening) is True
    ran_at_1311 = datetime(2026, 8, 10, 13, 11, tzinfo=tz)
    assert missed_todays_run(trigger, ran_at_1311, monday_evening) is False
    # A run recorded YESTERDAY does not cover today's fire.
    ran_yesterday = datetime(2026, 8, 9, 13, 11, tzinfo=tz)
    assert missed_todays_run(trigger, ran_yesterday, monday_evening) is True
    # Before the fire time there is nothing to have missed yet…
    assert missed_todays_run(trigger, None, monday_morning) is False
    # …and a weekend has no fire at all — the trigger's own calendar answers, not ours.
    assert missed_todays_run(trigger, None, saturday) is False
    # UTC-stamped last runs (record_refresh_run stores UTC) compare correctly across
    # zones: 20:11 UTC IS 13:11 PDT.
    ran_utc = datetime(2026, 8, 10, 20, 11, tzinfo=ZoneInfo("UTC"))
    assert missed_todays_run(trigger, ran_utc, monday_evening) is False


def test_scheduler_accessors_degrade_when_nothing_is_running():
    # pytest never starts the scheduler (module docstring), so the module handle is None:
    # the status endpoint reads None and a settings save reschedules nothing — quietly.
    assert get_next_run_time() is None
    assert reschedule_price_refresh("0 6 * * mon") is False


async def test_read_cron_setting_envelope_and_fallbacks(db):
    assert await read_cron_setting(db) == DEFAULT_PRICE_REFRESH_CRON  # missing row
    db.add(AppSetting(key="price_refresh_cron", value={"value": "0 6 * * *"}))
    await db.commit()
    assert await read_cron_setting(db) == "0 6 * * *"
    setting = await db.get(AppSetting, "price_refresh_cron")
    setting.value = {"value": 123}  # envelope holds a non-string — fall back
    await db.commit()
    assert await read_cron_setting(db) == DEFAULT_PRICE_REFRESH_CRON
    setting.value = "10 13 * * mon-fri"  # bare scalar — envelope is convention-only
    await db.commit()
    assert await read_cron_setting(db) == DEFAULT_PRICE_REFRESH_CRON
    setting.value = {"value": "   "}  # whitespace-only cron
    await db.commit()
    assert await read_cron_setting(db) == DEFAULT_PRICE_REFRESH_CRON


def test_is_scheduler_running_tracks_the_module_handle(monkeypatch):
    # No handle at all — pytest never starts a scheduler (conftest pins the setting off).
    assert is_scheduler_running() is False

    class _Handle:
        def __init__(self, running: bool):
            self.running = running

    # The flag reads APScheduler's own .running, not the handle's mere presence: a
    # shut-down scheduler the module still holds must answer False, or the status card
    # would call a dead process "Running" for the rest of its life.
    monkeypatch.setattr("app.services.scheduler._scheduler", _Handle(True))
    assert is_scheduler_running() is True
    monkeypatch.setattr("app.services.scheduler._scheduler", _Handle(False))
    assert is_scheduler_running() is False


def test_snapshot_trigger_fires_nightly_at_2330_pt():
    from app.services.scheduler import SNAPSHOT_CRON, SNAPSHOT_JOB_ID, build_snapshot_trigger

    assert SNAPSHOT_CRON == "30 23 * * *" and SNAPSHOT_JOB_ID == "snapshot_nightly"
    trigger = build_snapshot_trigger()
    tz = ZoneInfo(SCHEDULER_TIMEZONE)
    anchor = datetime(2026, 9, 4, 9, 0, tzinfo=tz)
    first = trigger.get_next_fire_time(None, anchor)
    assert (first.hour, first.minute, first.date()) == (23, 30, date(2026, 9, 4))
    # Every day, weekends included — a Saturday fires too.
    saturday = datetime(2026, 9, 5, 9, 0, tzinfo=tz)
    assert trigger.get_next_fire_time(None, saturday).date() == date(2026, 9, 5)


def test_snapshot_catch_up_uses_the_shared_missed_run_rule():
    from app.services.scheduler import build_snapshot_trigger

    trigger = build_snapshot_trigger()
    tz = ZoneInfo(SCHEDULER_TIMEZONE)
    after_fire = datetime(2026, 9, 4, 23, 45, tzinfo=tz)
    before_fire = datetime(2026, 9, 4, 9, 0, tzinfo=tz)
    assert missed_todays_run(trigger, None, after_fire) is True
    assert missed_todays_run(trigger, datetime(2026, 9, 4, 23, 31, tzinfo=tz), after_fire) is False
    assert missed_todays_run(trigger, None, before_fire) is False


# --- the daily account read (2026-12-17 account connections spec §7) ----------------------


@pytest.fixture
async def started(engine, db, monkeypatch):
    """start_scheduler for real, its sessions on the test database, shut down afterwards. The
    product clock is pinned, so the catch-up rule answers for a known moment."""
    import app.database
    from app.services import scheduler as scheduler_module

    monkeypatch.setattr(
        app.database, "SessionLocal", async_sessionmaker(engine, expire_on_commit=False)
    )
    monkeypatch.setattr(scheduler_module, "_scheduler", None)
    handles = []

    async def start(now: datetime):
        monkeypatch.setattr(clock, "product_now", lambda: now)
        handle = await scheduler_module.start_scheduler()
        handles.append(handle)
        return handle

    yield start
    for handle in handles:
        handle.shutdown(wait=False)


PT = ZoneInfo(SCHEDULER_TIMEZONE)


def test_the_account_read_fires_every_day_at_six_in_the_product_zone():
    assert (CONNECTIONS_CRON, CONNECTIONS_JOB_ID) == ("0 6 * * *", "connections_sync")
    trigger = build_connections_trigger()
    first = trigger.get_next_fire_time(None, datetime(2027, 1, 2, 5, 0, tzinfo=PT))
    assert first == datetime(2027, 1, 2, 6, 0, tzinfo=PT)
    # Every day: a Sunday fires too.
    sunday = trigger.get_next_fire_time(None, datetime(2027, 1, 3, 7, 0, tzinfo=PT))
    assert sunday == datetime(2027, 1, 4, 6, 0, tzinfo=PT)


def test_the_account_read_has_no_next_run_without_a_scheduler():
    assert get_connections_next_run_time() is None


async def test_the_scheduler_registers_the_account_read_with_its_options(started):
    handle = await started(datetime(2027, 1, 4, 5, 0, tzinfo=PT))  # before 06:00: no catch-up
    job = handle.get_job(CONNECTIONS_JOB_ID)
    assert job is not None
    assert (job.coalesce, job.max_instances, job.misfire_grace_time) == (True, 1, 3600)
    assert str(job.trigger.timezone) == SCHEDULER_TIMEZONE
    assert job.kwargs == {}  # the default label: "scheduled"
    assert handle.get_job(CONNECTIONS_CATCHUP_JOB_ID) is None
    assert get_connections_next_run_time() == job.next_run_time
    # APScheduler computes it from the real clock, not the pinned one: only the time is known.
    assert (job.next_run_time.hour, job.next_run_time.minute) == (6, 0)


async def test_a_boot_after_a_missed_read_catches_up_once(started):
    handle = await started(datetime(2027, 1, 4, 9, 0, tzinfo=PT))  # past 06:00, nothing ran
    catch_up = handle.get_job(CONNECTIONS_CATCHUP_JOB_ID)
    assert catch_up is not None
    assert catch_up.kwargs == {"trigger_label": "catch_up"}
    assert catch_up.next_run_time == datetime(2027, 1, 4, 9, 0, CATCHUP_DELAY_SECONDS, tzinfo=PT)


async def test_a_boot_after_todays_read_ran_does_not_catch_up(started, db):
    await record_run(
        db,
        {
            "at": datetime(2027, 1, 4, 14, 0, 5, tzinfo=UTC).isoformat(),  # 06:00:05 PT
            "trigger": "scheduled",
            "ok": True,
            "duration_ms": 10,
            "connections": [],
            "month": None,
            "error": None,
        },
    )
    await db.commit()
    handle = await started(datetime(2027, 1, 4, 9, 0, tzinfo=PT))
    assert handle.get_job(CONNECTIONS_JOB_ID) is not None
    assert handle.get_job(CONNECTIONS_CATCHUP_JOB_ID) is None


async def test_the_job_reads_through_run_sync_with_its_trigger(engine, db, monkeypatch):
    import app.database
    from app.services import scheduler as scheduler_module
    from app.services.connections import sync

    monkeypatch.setattr(
        app.database, "SessionLocal", async_sessionmaker(engine, expire_on_commit=False)
    )
    triggers = []

    async def run_sync(session, *, trigger, actor=None, wait=False):
        triggers.append((trigger, actor, wait))
        return {"trigger": trigger, "ok": True, "connections": []}

    monkeypatch.setattr(sync, "run_sync", run_sync)
    await scheduler_module._connections_job()
    await scheduler_module._connections_job(trigger_label="catch_up")
    # It waits its turn behind a read the card started: skipped, the day's read (and on the
    # 1st the month's record) would not happen until tomorrow.
    assert triggers == [("scheduled", None, True), ("catch_up", None, True)]


async def test_a_failing_read_is_logged_by_class_name_and_never_raised(
    engine, db, monkeypatch, caplog
):
    import app.database
    from app.services import scheduler as scheduler_module
    from app.services.connections import sync

    monkeypatch.setattr(
        app.database, "SessionLocal", async_sessionmaker(engine, expire_on_commit=False)
    )

    async def broken(session, *, trigger, actor=None, wait=False):
        raise RuntimeError("access-sandbox-secret-text")

    async def busy(session, *, trigger, actor=None, wait=False):
        raise sync.SyncBusy()

    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(sync, "run_sync", broken)
    await scheduler_module._connections_job()  # does not raise
    monkeypatch.setattr(sync, "run_sync", busy)
    await scheduler_module._connections_job()
    assert "RuntimeError" in caplog.text
    assert "access-sandbox-secret-text" not in caplog.text
    assert "already running" in caplog.text
