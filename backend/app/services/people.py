"""Household reads shared by the taxes router, the household router and the tax importer.

The household router owns people CRUD and the marriage-date write; these are the READS every
other module needs, in one place, so "who is the primary person" and "when did the household
marry" can never be answered two ways.
"""

from datetime import date

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AppSetting, Person

# The app_settings row the marriage date lives under, written only by the household router's
# PUT /household/marriage-date, as {"value": "YYYY-MM-DD"} ("" is the stored form of unset).
MARRIAGE_DATE_KEY = "marriage_date"


async def load_people(db: AsyncSession) -> list[Person]:
    """Every person, PRIMARY FIRST then by id — the column order the taxes payloads use."""
    people = list((await db.execute(select(Person))).scalars())
    return sorted(people, key=lambda person: (not person.is_primary, person.id))


def primary_person(people: list[Person]) -> Person | None:
    """The primary row, or None on a database whose roster has not been seeded — a
    create_all test database, or any deploy older than the household migration. Callers
    treat None as "person_id stays NULL", which is exactly the pre-migration spelling."""
    return people[0] if people and people[0].is_primary else None


async def read_marriage_date(db: AsyncSession) -> date | None:
    """The household's marriage date, or None. Degrade-to-None on anything unreadable, the
    app_settings readers' posture (employer_ticker.read_employer_ticker): a malformed stored
    blob means 'unset', never a 500 on a GET. Read by the household router, which serves it
    back, and by the taxes router, whose Dec 31 rules it decides (services.filing_status)."""
    setting = await db.get(AppSetting, MARRIAGE_DATE_KEY)
    if setting is None or not isinstance(setting.value, dict):
        return None
    raw = setting.value.get("value")
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        return date.fromisoformat(raw.strip())
    except ValueError:
        return None
