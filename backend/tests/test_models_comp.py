from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.models import (
    AppSetting,
    CompEvent,
    EsppLot,
    EsppOffering,
    EsppPeriod,
    PaycheckProfile,
    Person,
    RsuGrant,
    VestDateException,
)


async def test_espp_lot_roundtrip(db):
    db.add(
        EsppLot(
            purchase_date=date(2024, 2, 29),
            qualifying_date=date(2025, 9, 1),
            shares=Decimal("260"),
            subscription_price=Decimal("48.509"),
            purchase_fmv=Decimal("79.112"),
            purchase_price=Decimal("41.23265"),
        )
    )
    await db.commit()
    lot = (await db.execute(select(EsppLot))).scalar_one()
    assert lot.sold_date is None
    assert lot.shares == Decimal("260")
    assert lot.purchase_price == Decimal("41.23265")  # 5 dp must survive exactly


async def test_paycheck_profile_roundtrip(db):
    me = Person(name="Me", is_primary=True)
    db.add(me)
    await db.flush()
    db.add(
        PaycheckProfile(
            person_id=me.id,
            effective_date=date(2026, 3, 1),
            annual_salary=Decimal("188930"),
            trad_401k_pct=Decimal("0.13"),
            roth_401k_pct=Decimal("0"),
            after_tax_401k_pct=Decimal("0.03"),
            espp_pct=Decimal("0.11"),
            withholding_pct=Decimal("0.334009166"),
            dental_vision_per_check=Decimal("12.50"),
            hsa_per_check=Decimal("100.00"),
        )
    )
    await db.commit()
    p = (await db.execute(select(PaycheckProfile))).scalar_one()
    assert p.pay_periods_per_year == 24
    assert p.withholding_pct == Decimal("0.334009166")
    assert p.person_id == me.id


async def test_paycheck_profiles_are_unique_per_person_not_per_date(db):
    """Two earners, one household, the same January 1: the unique key is
    (person_id, effective_date), so both profiles coexist — and a SECOND profile for the
    same person on that date is still refused."""
    me = Person(name="Me", is_primary=True)
    partner = Person(name="Partner")
    db.add_all([me, partner])
    await db.flush()
    db.add_all(
        [
            PaycheckProfile(
                person_id=me.id,
                effective_date=date(2026, 1, 1),
                annual_salary=Decimal("188930"),
            ),
            PaycheckProfile(
                person_id=partner.id,
                effective_date=date(2026, 1, 1),
                annual_salary=Decimal("96000"),
            ),
        ]
    )
    await db.commit()
    assert len((await db.execute(select(PaycheckProfile))).scalars().all()) == 2

    db.add(
        PaycheckProfile(
            person_id=me.id, effective_date=date(2026, 1, 1), annual_salary=Decimal("1")
        )
    )
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_comp_event_and_period_and_setting(db):
    db.add(
        CompEvent(
            label="2025 focal",
            focal_year=2025,
            current_base=Decimal("120000"),
            new_base=Decimal("126000"),
            unvested_rsus=Decimal("1500"),
            unvested_value=Decimal("187654.321"),
            refresh_rsus=Decimal("400"),
            grant_price=Decimal("118.25"),
        )
    )
    db.add(
        EsppPeriod(
            label="2026 Feb purchase",
            period_start=date(2025, 9, 1),
            period_end=date(2026, 2, 27),
            semi_annual_base=Decimal("81000"),
            additional_payments=Decimal("0"),
            contribution_pct=Decimal("0.14"),
        )
    )
    db.add(AppSetting(key="swr_pct", value={"value": 0.04}))
    await db.commit()
    setting = await db.get(AppSetting, "swr_pct")
    assert setting.value == {"value": 0.04}
    ev = (await db.execute(select(CompEvent))).scalar_one()
    # Numeric(14,2): the stated unvested value is money — a third decimal rounds to cents.
    assert ev.unvested_value == Decimal("187654.32")


async def test_rsu_grant_roundtrip(db):
    db.add(
        RsuGrant(
            kind="new_hire",
            label="Offer letter",
            focal_year=None,
            shares=700,
            grant_price=Decimal("45.1200"),
            first_vest_date=date(2024, 9, 18),
            cliff_pct=Decimal("0.2500"),
            notes=None,
        )
    )
    await db.commit()
    grant = (await db.execute(select(RsuGrant))).scalar_one()
    assert (grant.kind, grant.label, grant.shares) == ("new_hire", "Offer letter", 700)
    assert grant.cliff_pct == Decimal("0.2500")
    assert grant.first_vest_date == date(2024, 9, 18)


async def test_rsu_grant_label_unique(db):
    # The API answers a taken label with a 409 from a pre-select, so it never reaches this
    # constraint — which is exactly why the constraint itself needs its own test.
    def grant(**overrides) -> RsuGrant:
        fields = {
            "kind": "refresh",
            "label": "FY26 refresh",
            "shares": 320,
            "grant_price": Decimal("129.5651"),
            "first_vest_date": date(2025, 6, 18),
            "cliff_pct": Decimal("0.0625"),
        }
        fields.update(overrides)
        return RsuGrant(**fields)

    db.add(grant())
    await db.commit()
    db.add(grant(shares=400, first_vest_date=date(2026, 6, 17)))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_espp_offering_roundtrip_and_unique_start(db):
    db.add(
        EsppOffering(
            offering_start=date(2023, 9, 1),
            subscription_price=Decimal("48.50900"),
            notes="first enrollment",
        )
    )
    await db.commit()
    row = (await db.execute(select(EsppOffering))).scalar_one()
    assert row.offering_start == date(2023, 9, 1)
    # Numeric(14,5) — the lot price family, 5dp survives the round trip.
    assert row.subscription_price == Decimal("48.50900")
    assert row.notes == "first enrollment"

    db.add(EsppOffering(offering_start=date(2023, 9, 1), subscription_price=Decimal("1")))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_espp_offering_subscription_price_must_be_positive(db):
    # The API rejects <= 0 before this fires; the CHECK is what stops a hand-edited row
    # from reaching run_modeler's division by the subscription price.
    db.add(EsppOffering(offering_start=date(2023, 9, 1), subscription_price=Decimal("0")))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_focal_year_repeats_and_label_is_the_unique_key(db):
    # An accelerated focal can land in the same calendar year as that year's standard focal
    # (2026-12-06 spec §4.1): focal_year is no longer a key — label is.
    db.add(CompEvent(label="FY31 Focal", focal_year=2030, current_base=Decimal("1")))
    db.add(CompEvent(label="FY32 Accelerated Focal", focal_year=2030, current_base=Decimal("2")))
    await db.commit()
    db.add(CompEvent(label="FY31 Focal", focal_year=2031, current_base=Decimal("3")))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_comp_event_defaults(db):
    event = CompEvent(label="FY31 Focal", focal_year=2030, current_base=Decimal("1"))
    db.add(event)
    await db.commit()
    await db.refresh(event)
    assert (event.cycle, event.split_factor) == ("standard", 1)
    assert event.unvested_value is None and event.stated_annual_pay is None


async def test_rsu_grant_new_columns_and_award_id_unique(db):
    grant = RsuGrant(
        kind="special",
        label="A special",
        shares=40,
        grant_price=Decimal("50"),
        first_vest_date=date(2031, 3, 19),
        cliff_pct=Decimal("0.125"),
        award_id="A-1",
    )
    db.add(grant)
    await db.commit()
    await db.refresh(grant)
    assert grant.step_pct == Decimal("0.0625")  # Python default; server_default matches
    assert grant.comp_event_id is None and grant.grant_date is None and grant.grant_value is None
    db.add(
        RsuGrant(
            kind="refresh",
            label="Another",
            shares=1,
            grant_price=Decimal("1"),
            first_vest_date=date(2031, 3, 19),
            cliff_pct=Decimal("0.0625"),
            award_id="A-1",
        )
    )
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_deleting_a_review_nulls_its_grants_link(db):
    event = CompEvent(label="FY31 Focal", focal_year=2030, current_base=Decimal("1"))
    db.add(event)
    await db.flush()
    grant = RsuGrant(
        kind="refresh",
        label="FY31 grant",
        shares=10,
        grant_price=Decimal("5"),
        first_vest_date=date(2030, 6, 19),
        cliff_pct=Decimal("0.0625"),
        comp_event_id=event.id,
    )
    db.add(grant)
    await db.commit()
    await db.delete(event)
    await db.commit()
    await db.refresh(grant)
    assert grant.comp_event_id is None  # ON DELETE SET NULL


async def test_vest_date_exception_scheduled_date_unique(db):
    db.add(VestDateException(scheduled_date=date(2031, 3, 19), actual_date=date(2031, 3, 18)))
    await db.commit()
    db.add(VestDateException(scheduled_date=date(2031, 3, 19), actual_date=date(2031, 3, 20)))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_paycheck_profile_match_columns_round_trip(db):
    me = Person(name="Match", is_primary=True)
    db.add(me)
    await db.flush()
    db.add(
        PaycheckProfile(
            person_id=me.id, effective_date=date(2026, 1, 1), annual_salary=Decimal("100000")
        )
    )
    db.add(
        PaycheckProfile(
            person_id=me.id,
            effective_date=date(2026, 2, 1),
            annual_salary=Decimal("188930"),
            match_rate_1=Decimal("1"),
            match_band_1=Decimal("6000.00"),
            match_rate_2=Decimal("0.5"),
            match_band_2=Decimal("11000.00"),
        )
    )
    await db.commit()
    bare, policy = (
        await db.execute(
            select(PaycheckProfile)
            .where(PaycheckProfile.person_id == me.id)
            .order_by(PaycheckProfile.effective_date)
        )
    ).scalars()
    # Zero bands mean "no match" — the only honest backfill for a row nobody was asked about.
    assert (bare.match_rate_1, bare.match_band_1) == (Decimal("0"), Decimal("0"))
    assert (bare.match_rate_2, bare.match_band_2) == (Decimal("0"), Decimal("0"))
    assert policy.match_rate_2 == Decimal("0.5")  # Numeric(10,9) keeps a half-rate exactly
    assert (policy.match_rate_1, policy.match_band_2) == (Decimal("1"), Decimal("11000.00"))


async def test_paycheck_profile_employer_hsa_columns_round_trip(db):
    me = Person(name="HSA", is_primary=True)
    db.add(me)
    await db.flush()
    db.add(
        PaycheckProfile(
            person_id=me.id, effective_date=date(2026, 1, 1), annual_salary=Decimal("100000")
        )
    )
    db.add(
        PaycheckProfile(
            person_id=me.id,
            effective_date=date(2026, 2, 1),
            annual_salary=Decimal("188930"),
            hsa_employer_annual=Decimal("2000.00"),
            hsa_employer_per_dependent=Decimal("500.00"),
            hsa_dependents=2,
        )
    )
    await db.commit()
    bare, policy = (
        await db.execute(
            select(PaycheckProfile)
            .where(PaycheckProfile.person_id == me.id)
            .order_by(PaycheckProfile.effective_date)
        )
    ).scalars()
    # No employer deposit is the only honest backfill for a row nobody was asked about.
    assert bare.hsa_employer_annual == Decimal("0.00")
    assert bare.hsa_employer_per_dependent == Decimal("0.00")
    assert bare.hsa_dependents == 0
    assert policy.hsa_employer_annual == Decimal("2000.00")
    assert policy.hsa_employer_per_dependent == Decimal("500.00")
    assert policy.hsa_dependents == 2  # additional individuals covered, 0 for self-only
