"""Paycheck waterfall + comp reviews: the paycheck calc module and both routers.

The paycheck golden is the Workbook reference profile (salary 188930, 24 periods, trad
.13 / roth 0 / after-tax .03 / espp .11, withholding 0.334009167 at 9dp, dental 12.50,
HSA 100) pushed through `paycheck_calc.breakdown` AND through the endpoint. Every line is
pinned at the cent, and the full-precision net is pinned too: the chain must stay
full-precision internally, because the DISPLAYED lines disagree with the displayed net by
a cent (4486.26 - 236.16 - 865.93 = 3384.17, but the net is 3384.16 — net is the
authoritative one).

The comp half pins the review router (2026-12-06 spec §4) on invented figures; the statement
math behind its computed columns is pinned on its own in test_comp_calc.py.

Both routers write at column scale before the first insert, so the shared-session
contract (conftest) hands the endpoint back the very object it built — a wire string
that is short here means the WRITER skipped a quantize, not a re-read.
"""

from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.models import CompEvent, PaycheckProfile, Person
from app.services import clock
from app.services.paycheck_calc import breakdown, half_up2
from tests.exact_undo import undo

PROFILES = "/api/v1/paycheck/profiles"
BREAKDOWN = "/api/v1/paycheck/breakdown"
EVENTS = "/api/v1/comp/events"
GRANTS = "/api/v1/comp/rsu-grants"

D = Decimal


def profile(**overrides) -> PaycheckProfile:
    """The real profile, at the scale the router quantizes to: salary Numeric(12,2),
    pcts Numeric(10,9), dental/HSA Numeric(8,2)."""
    fields = {
        "effective_date": date(2026, 1, 1),
        "annual_salary": D("188930.00"),
        "pay_periods_per_year": 24,
        "trad_401k_pct": D("0.130000000"),
        "roth_401k_pct": D("0.000000000"),
        "after_tax_401k_pct": D("0.030000000"),
        "espp_pct": D("0.110000000"),
        "withholding_pct": D("0.334009167"),
        "dental_vision_per_check": D("12.50"),
        "hsa_per_check": D("100.00"),
    }
    fields.update(overrides)
    return PaycheckProfile(**fields)


def cents(profile_row: PaycheckProfile) -> dict[str, Decimal]:
    """The waterfall as the router serializes it: every full-precision line at 2dp."""
    return {name: half_up2(value) for name, value in breakdown(profile_row).items()}


# --- paycheck_calc (pure) ---


def test_paycheck_waterfall_golden_over_the_real_profile():
    lines = cents(profile())
    assert lines == {
        "gross": D("7872.08"),  # 188930 / 24
        "trad_401k": D("1023.37"),
        "dental_vision": D("12.50"),
        "hsa": D("100.00"),
        "taxable": D("6736.21"),
        "withholding": D("2249.96"),
        "post_tax": D("4486.26"),
        "roth_401k": D("0.00"),
        "after_tax_401k": D("236.16"),
        "espp": D("865.93"),
        "net_pay": D("3384.16"),
        "monthly_net": D("6768.33"),
    }
    # The displayed lines do NOT reconcile to the displayed net — that cent is why the
    # chain must never quantize an intermediate.
    assert lines["post_tax"] - lines["roth_401k"] - lines["after_tax_401k"] - lines["espp"] == D(
        "3384.17"
    )
    full = breakdown(profile())
    assert full["net_pay"] == D("3384.164107473345833333333333")
    assert full["monthly_net"] == full["net_pay"] * 24 / 12


def test_paycheck_waterfall_at_26_periods():
    lines = cents(profile(pay_periods_per_year=26))
    assert lines["gross"] == D("7266.54")  # 188930 / 26
    assert lines["taxable"] == D("6209.39")
    assert lines["net_pay"] == D("3118.08")
    # monthly = net x 26 / 12, not net x 2 — the sheet's hardcoded 24 is a parameter here.
    assert lines["monthly_net"] == D("6755.84")


def test_paycheck_waterfall_with_no_contributions_nets_the_post_tax_line():
    lines = cents(
        profile(
            annual_salary=D("120000.00"),
            trad_401k_pct=D("0.000000000"),
            after_tax_401k_pct=D("0.000000000"),
            espp_pct=D("0.000000000"),
            withholding_pct=D("0.000000000"),
        )
    )
    assert lines["gross"] == D("5000.00")
    assert lines["trad_401k"] == D("0.00")
    assert lines["taxable"] == D("4887.50")  # only dental + HSA come off
    assert lines["withholding"] == D("0.00")
    assert lines["net_pay"] == lines["post_tax"] == D("4887.50")
    assert lines["monthly_net"] == D("9775.00")


def test_paycheck_waterfall_collapses_a_negative_zero_net():
    # 1.00 gross, half withheld, and a roth pct one ulp over the half: the net is
    # -1E-9, which quantizes to Decimal("-0.00") without the house `+ ZERO` collapse.
    lines = cents(
        profile(
            annual_salary=D("24.00"),
            trad_401k_pct=D("0.000000000"),
            roth_401k_pct=D("0.500000001"),
            after_tax_401k_pct=D("0.000000000"),
            espp_pct=D("0.000000000"),
            withholding_pct=D("0.500000000"),
            dental_vision_per_check=D("0.00"),
            hsa_per_check=D("0.00"),
        )
    )
    assert str(lines["net_pay"]) == "0.00"
    assert str(lines["monthly_net"]) == "0.00"


def test_waterfall_keys_are_the_breakdown_keys_in_sheet_order():
    """The preview and the projection read the chain by NAME; the tuples pin the names."""
    from app.services.paycheck_calc import PAYROLL_SAVING_KEYS, WATERFALL_KEYS

    lines = breakdown(
        type(
            "P",
            (),
            {
                "annual_salary": D("120000"),
                "pay_periods_per_year": 24,
                "trad_401k_pct": D("0.1"),
                "roth_401k_pct": D("0"),
                "after_tax_401k_pct": D("0"),
                "espp_pct": D("0.05"),
                "withholding_pct": D("0.2"),
                "dental_vision_per_check": D("0"),
                "hsa_per_check": D("100"),
            },
        )()
    )
    assert WATERFALL_KEYS == (
        "gross",
        "trad_401k",
        "dental_vision",
        "hsa",
        "taxable",
        "withholding",
        "post_tax",
        "roth_401k",
        "after_tax_401k",
        "espp",
        "net_pay",
    )
    assert set(WATERFALL_KEYS) | {"monthly_net"} == set(lines)
    assert PAYROLL_SAVING_KEYS == ("trad_401k", "roth_401k", "after_tax_401k", "espp", "hsa")
    assert sum(lines[key] for key in PAYROLL_SAVING_KEYS) == D("850")  # 500 + 0 + 0 + 250 + 100


# --- paycheck API ---


def profile_payload(**overrides) -> dict:
    body = {
        "effective_date": "2026-01-01",
        "annual_salary": "188930",
        "pay_periods_per_year": 24,
        "trad_401k_pct": "0.13",
        "roth_401k_pct": "0",
        "after_tax_401k_pct": "0.03",
        "espp_pct": "0.11",
        "withholding_pct": "0.334009167",
        "dental_vision_per_check": "12.50",
        "hsa_per_check": "100",
    }
    body.update(overrides)
    return body


async def create_profile(auth_client, **overrides) -> dict:
    resp = await auth_client.post(PROFILES, json=profile_payload(**overrides))
    assert resp.status_code == 201, resp.text  # fail here, not on a later KeyError
    return resp.json()


@pytest.fixture
async def me(db):
    """The primary person a profile belongs to. `create_all` seeds no roster, so every
    test that WRITES a profile asks for this explicitly — and the two that must see an
    empty database (the 404 and the auth wall) deliberately do not."""
    person = Person(name="Me", is_primary=True)
    db.add(person)
    await db.commit()
    return person


async def test_profiles_crud_roundtrip(auth_client, db, me):
    assert (await auth_client.get(PROFILES)).json() == []

    older = await create_profile(auth_client, effective_date="2025-01-01")
    newer = await create_profile(auth_client)  # 2026-01-01, inserted second

    body = (await auth_client.get(PROFILES)).json()
    assert [row["effective_date"] for row in body] == ["2026-01-01", "2025-01-01"]  # DESC
    assert body[0]["annual_salary"] == "188930.00"  # Numeric(12,2)
    assert body[0]["pay_periods_per_year"] == 24
    assert body[0]["trad_401k_pct"] == "0.130000000"  # Numeric(10,9)
    assert body[0]["withholding_pct"] == "0.334009167"
    assert body[0]["dental_vision_per_check"] == "12.50"  # Numeric(8,2)
    assert body[0]["hsa_per_check"] == "100.00"
    assert body[0]["notes"] is None

    patched = await auth_client.patch(
        f"{PROFILES}/{newer['id']}",
        json={"annual_salary": "200000", "espp_pct": "0.15", "notes": "post-refresh"},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["annual_salary"] == "200000.00"
    assert patched.json()["espp_pct"] == "0.150000000"
    assert patched.json()["notes"] == "post-refresh"
    assert patched.json()["trad_401k_pct"] == "0.130000000"  # untouched

    assert (await auth_client.delete(f"{PROFILES}/{older['id']}")).status_code == 204
    assert await db.get(PaycheckProfile, older["id"]) is None
    assert len((await auth_client.get(PROFILES)).json()) == 1


async def test_create_profile_defaults_every_optional_pct_to_zero(auth_client, me):
    resp = await auth_client.post(
        PROFILES, json={"effective_date": "2026-01-01", "annual_salary": "120000"}
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["pay_periods_per_year"] == 24
    assert body["trad_401k_pct"] == "0.000000000"
    assert body["withholding_pct"] == "0.000000000"
    assert body["hsa_per_check"] == "0.00"


async def test_a_zero_pct_crosses_the_wire_in_plain_notation(auth_client, me):
    # Numeric(10,9) zero is Decimal("0E-9") and pydantic renders Decimals with str():
    # without the schema's plain-format serializer this reaches the frontend as "0E-9".
    created = await create_profile(auth_client)
    assert created["roth_401k_pct"] == "0.000000000"
    assert (await auth_client.get(PROFILES)).json()[0]["roth_401k_pct"] == "0.000000000"

    patched = await auth_client.patch(f"{PROFILES}/{created['id']}", json={"espp_pct": "0.0"})
    assert patched.status_code == 200, patched.text
    assert patched.json()["espp_pct"] == "0.000000000"
    breakdown_body = (await auth_client.get(BREAKDOWN)).json()
    assert breakdown_body["profile"]["espp_pct"] == "0.000000000"


async def test_create_profile_rejects_a_duplicate_effective_date(auth_client, me):
    await create_profile(auth_client)
    clash = await auth_client.post(PROFILES, json=profile_payload(annual_salary="1"))
    assert clash.status_code == 409
    assert "2026-01-01" in clash.json()["detail"]


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"annual_salary": "0"}, "annual_salary must be positive"),
        ({"annual_salary": "-1"}, "annual_salary must be positive"),
        ({"annual_salary": "0.004"}, "annual_salary must be positive"),  # 0.00 at 2dp
        # THE divide-by-zero guard (Plan 1 forward note): gross = salary / periods.
        ({"pay_periods_per_year": 0}, "pay_periods_per_year must be between 1 and 366"),
        ({"pay_periods_per_year": -12}, "pay_periods_per_year must be between 1 and 366"),
        ({"pay_periods_per_year": 367}, "pay_periods_per_year must be between 1 and 366"),
        ({"trad_401k_pct": "1.000000001"}, "trad_401k_pct must be between 0 and 1"),
        ({"roth_401k_pct": "-0.01"}, "roth_401k_pct must be between 0 and 1"),
        # -0.000000000 after the 9dp quantize — the raw value still says negative.
        ({"after_tax_401k_pct": "-0.0000000001"}, "after_tax_401k_pct must be between 0 and 1"),
        ({"espp_pct": "11"}, "espp_pct must be between 0 and 1"),  # 11%, mis-scaled
        ({"withholding_pct": "33.4"}, "withholding_pct must be between 0 and 1"),
        ({"dental_vision_per_check": "-1"}, "dental_vision_per_check must be >= 0"),
        ({"hsa_per_check": "-0.001"}, "hsa_per_check must be >= 0"),  # -0.00 after 2dp
        ({"effective_date": "1026-01-01"}, "effective_date: date must be between"),
        ({"annual_salary": "10000000000"}, "annual_salary: |value| must be below 10^10"),
        # Numeric(8,2) keeps only 6 integer digits.
        ({"hsa_per_check": "1000000"}, "hsa_per_check: |value| must be below 10^6"),
    ],
)
async def test_create_profile_validation_rules(auth_client, me, overrides, message):
    resp = await auth_client.post(PROFILES, json=profile_payload(**overrides))
    assert resp.status_code == 422, resp.text
    assert message in resp.json()["detail"]


async def test_create_profile_writes_nothing_when_a_late_rule_fires(auth_client, db, me):
    resp = await auth_client.post(
        PROFILES, json=profile_payload(hsa_per_check="-1", notes="never stored")
    )
    assert resp.status_code == 422
    assert (await db.execute(select(PaycheckProfile))).scalars().all() == []


async def test_patch_profile_validates_the_merged_row(auth_client, me):
    created = await create_profile(auth_client)
    resp = await auth_client.patch(f"{PROFILES}/{created['id']}", json={"pay_periods_per_year": 0})
    assert resp.status_code == 422
    assert "pay_periods_per_year must be between 1 and 366" in resp.json()["detail"]

    other = await create_profile(auth_client, effective_date="2025-01-01")
    clash = await auth_client.patch(
        f"{PROFILES}/{other['id']}", json={"effective_date": "2026-01-01"}
    )
    assert clash.status_code == 409
    kept = await auth_client.patch(
        f"{PROFILES}/{other['id']}", json={"effective_date": "2025-01-01"}
    )
    assert kept.status_code == 200, kept.text  # its own date is not a conflict with itself


async def test_patch_profile_explicit_null_is_a_no_op_on_a_not_null_column(auth_client, me):
    # House PATCH convention (portfolio.py's update_security): a null on a column that
    # cannot hold one reads as "no change" rather than a 422. `notes` IS nullable, so a
    # null there really clears it.
    created = await create_profile(auth_client, notes="original")
    resp = await auth_client.patch(
        f"{PROFILES}/{created['id']}",
        json={"annual_salary": None, "pay_periods_per_year": None, "trad_401k_pct": None},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["annual_salary"] == "188930.00"
    assert resp.json()["pay_periods_per_year"] == 24
    assert resp.json()["trad_401k_pct"] == "0.130000000"

    cleared = await auth_client.patch(f"{PROFILES}/{created['id']}", json={"notes": None})
    assert cleared.json()["notes"] is None


async def test_patch_profile_404_and_delete_404(auth_client):
    assert (await auth_client.patch(f"{PROFILES}/999", json={})).status_code == 404
    assert (await auth_client.delete(f"{PROFILES}/999")).status_code == 404
    # The PK is an int4: an out-of-range id must be a 422 at the boundary, never the bare
    # asyncpg DataError 500 it would otherwise reach the driver as.
    assert (await auth_client.delete(f"{PROFILES}/99999999999")).status_code == 422
    huge = await auth_client.get(BREAKDOWN, params={"profile_id": 99999999999})
    assert huge.status_code == 422


async def test_breakdown_golden_over_the_real_profile(auth_client, me):
    created = await create_profile(auth_client)
    body = (await auth_client.get(BREAKDOWN)).json()
    assert body["profile"]["id"] == created["id"]
    assert body["gross"] == "7872.08"
    assert body["trad_401k"] == "1023.37"
    assert body["dental_vision"] == "12.50"
    assert body["hsa"] == "100.00"
    assert body["taxable"] == "6736.21"
    assert body["withholding"] == "2249.96"
    assert body["post_tax"] == "4486.26"
    assert body["roth_401k"] == "0.00"
    assert body["after_tax_401k"] == "236.16"
    assert body["espp"] == "865.93"
    assert body["net_pay"] == "3384.16"
    assert body["monthly_net"] == "6768.33"
    assert body["warnings"] == []


async def test_breakdown_defaults_to_the_latest_profile_effective_today_or_earlier(auth_client, me):
    # Dates relative to the run, never frozen: "today" is read at the ENDPOINT.
    today = clock.product_today()
    await create_profile(auth_client, effective_date=str(today - timedelta(days=400)))
    current = await create_profile(auth_client, effective_date=str(today), annual_salary="200000")
    await create_profile(
        auth_client, effective_date=str(today + timedelta(days=30)), annual_salary="250000"
    )

    body = (await auth_client.get(BREAKDOWN)).json()
    assert body["profile"]["id"] == current["id"]  # today counts as effective
    assert body["profile"]["annual_salary"] == "200000.00"


async def test_breakdown_falls_back_to_the_earliest_future_profile(auth_client, me):
    today = clock.product_today()
    soon = await create_profile(
        auth_client, effective_date=str(today + timedelta(days=10)), annual_salary="120000"
    )
    await create_profile(auth_client, effective_date=str(today + timedelta(days=400)))

    body = (await auth_client.get(BREAKDOWN)).json()
    assert body["profile"]["id"] == soon["id"]
    assert body["profile"]["annual_salary"] == "120000.00"


async def test_breakdown_accepts_an_explicit_profile_id(auth_client, me):
    old = await create_profile(auth_client, effective_date="2020-01-01", annual_salary="90000")
    await create_profile(auth_client)

    body = (await auth_client.get(BREAKDOWN, params={"profile_id": old["id"]})).json()
    assert body["profile"]["id"] == old["id"]
    assert body["gross"] == "3750.00"

    missing = await auth_client.get(BREAKDOWN, params={"profile_id": old["id"] + 999})
    assert missing.status_code == 404
    assert missing.json()["detail"] == "paycheck profile not found"


async def test_breakdown_takes_a_person_and_defaults_to_the_primary(auth_client, db, me):
    partner = Person(name="Partner")
    db.add(partner)
    await db.commit()
    today = clock.product_today()
    await create_profile(auth_client, effective_date=str(today - timedelta(days=30)))
    await create_profile(
        auth_client,
        person_id=partner.id,
        effective_date=str(today - timedelta(days=30)),
        annual_salary="96000",
    )

    mine = (await auth_client.get(BREAKDOWN)).json()
    assert mine["profile"]["person_id"] == me.id
    assert mine["profile"]["annual_salary"] == "188930.00"

    theirs = (await auth_client.get(BREAKDOWN, params={"person_id": partner.id})).json()
    assert theirs["profile"]["person_id"] == partner.id
    assert theirs["gross"] == "4000.00"  # 96000 / 24

    # Absent = primary, byte for byte.
    assert (await auth_client.get(BREAKDOWN, params={"person_id": me.id})).json() == mine


async def test_breakdown_404s_an_unknown_person_and_an_empty_timeline(auth_client, db, me):
    partner = Person(name="Partner")
    db.add(partner)
    await db.commit()
    await create_profile(auth_client)

    unknown = await auth_client.get(BREAKDOWN, params={"person_id": 999})
    assert unknown.status_code == 404
    assert unknown.json()["detail"] == "person not found"

    # A real person with an empty timeline never borrows somebody else's profile.
    empty = await auth_client.get(BREAKDOWN, params={"person_id": partner.id})
    assert empty.status_code == 404
    assert empty.json()["detail"] == "no paycheck profiles"

    huge = await auth_client.get(BREAKDOWN, params={"person_id": 99999999999})
    assert huge.status_code == 422


async def test_breakdown_profile_id_wins_over_person_id(auth_client, db, me):
    # An explicit ROW is explicit: person_id only names whose profile in force to pick,
    # and there is nothing to pick once the row itself is named.
    partner = Person(name="Partner")
    db.add(partner)
    await db.commit()
    mine = await create_profile(auth_client)
    body = (
        await auth_client.get(BREAKDOWN, params={"profile_id": mine["id"], "person_id": partner.id})
    ).json()
    assert body["profile"]["id"] == mine["id"]
    assert body["profile"]["person_id"] == me.id


async def test_breakdown_404_when_nothing_is_stored(auth_client):
    resp = await auth_client.get(BREAKDOWN)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "no paycheck profiles"


async def test_breakdown_warns_on_over_100pct_contributions_and_a_negative_net(auth_client, me):
    await create_profile(
        auth_client,
        annual_salary="60000",
        trad_401k_pct="0.5",
        roth_401k_pct="0.3",
        after_tax_401k_pct="0.2",
        espp_pct="0.2",
    )
    body = (await auth_client.get(BREAKDOWN)).json()
    assert body["net_pay"] == "-992.44"
    assert body["monthly_net"] == "-1984.87"
    assert body["warnings"] == ["contribution percentages exceed 100%", "net pay is negative"]


async def test_breakdown_warns_on_a_negative_net_alone(auth_client, me):
    # The contributions sum to EXACTLY 1, so only the second warning may fire: 90% into
    # the traditional 401(k) leaves too little post-tax pay for the 10% ESPP line.
    await create_profile(
        auth_client,
        annual_salary="60000",
        trad_401k_pct="0.9",
        roth_401k_pct="0",
        after_tax_401k_pct="0",
        espp_pct="0.1",
        withholding_pct="0.5",
        dental_vision_per_check="0",
        hsa_per_check="0",
    )
    body = (await auth_client.get(BREAKDOWN)).json()
    assert body["net_pay"] == "-125.00"
    assert body["warnings"] == ["net pay is negative"]


async def test_breakdown_is_silent_at_exactly_100pct_and_a_zero_net(auth_client, me):
    created = await create_profile(
        auth_client,
        annual_salary="60000",
        trad_401k_pct="0.5",
        roth_401k_pct="0.3",
        after_tax_401k_pct="0.2",
        espp_pct="0",
        withholding_pct="0",
        dental_vision_per_check="0",
        hsa_per_check="0",
    )
    body = (await auth_client.get(BREAKDOWN, params={"profile_id": created["id"]})).json()
    assert body["net_pay"] == "0.00"
    # Exactly 100% is not "exceeds", and a 0.00 net is not negative.
    assert body["warnings"] == []


async def test_breakdown_judges_the_negative_net_warning_on_the_displayed_net(auth_client, me):
    # The canary for THE warning rule: 1.00 gross, half of it withheld, and a roth pct one
    # ulp over the other half. The full-precision net is -1E-9 — genuinely negative — while
    # the line the warning would sit next to reads "0.00". Judging the rule on the
    # full-precision net instead prints "net pay is negative" beside a zero.
    created = await create_profile(
        auth_client,
        annual_salary="24",
        trad_401k_pct="0",
        roth_401k_pct="0.500000001",
        after_tax_401k_pct="0",
        espp_pct="0",
        withholding_pct="0.5",
        dental_vision_per_check="0",
        hsa_per_check="0",
    )
    body = (await auth_client.get(BREAKDOWN, params={"profile_id": created["id"]})).json()
    assert body["net_pay"] == "0.00"
    assert body["monthly_net"] == "0.00"
    assert body["warnings"] == []


async def test_breakdown_degrades_on_a_stored_zero_pay_period_count(auth_client, db, me):
    # Written STRAIGHT to the table: the API's bounds never saw this row, and
    # `gross = annual_salary / periods` would make a plain GET a DivisionByZero 500.
    stored = profile(pay_periods_per_year=0, person_id=me.id)
    db.add(stored)
    await db.commit()

    resp = await auth_client.get(BREAKDOWN, params={"profile_id": stored.id})
    assert resp.status_code == 422
    assert resp.json()["detail"] == "pay_periods_per_year must be between 1 and 366"
    # The default-profile branch resolves to the same row, and refuses the same way.
    assert (await auth_client.get(BREAKDOWN)).status_code == 422
    # ... but the row is still listable: only the line that cannot be computed refuses.
    listed = await auth_client.get(PROFILES)
    assert listed.status_code == 200
    assert listed.json()[0]["pay_periods_per_year"] == 0


async def test_paycheck_endpoints_require_auth(client):
    assert (await client.get(PROFILES)).status_code == 401
    assert (await client.post(PROFILES, json=profile_payload())).status_code == 401
    assert (await client.patch(f"{PROFILES}/1", json={"annual_salary": "1"})).status_code == 401
    assert (await client.delete(f"{PROFILES}/1")).status_code == 401
    assert (await client.get(BREAKDOWN)).status_code == 401


async def test_create_profile_defaults_to_the_primary_person(auth_client, me):
    # Absent person_id = the primary. Every pre-P3 caller passes nothing and means the
    # one earner the app modeled, so the wire keeps working untouched.
    created = await create_profile(auth_client)
    assert created["person_id"] == me.id
    assert (await auth_client.get(PROFILES)).json()[0]["person_id"] == me.id


async def test_create_profile_accepts_an_explicit_person_and_scopes_the_409(auth_client, db, me):
    partner = Person(name="Partner")
    db.add(partner)
    await db.commit()

    mine = await create_profile(auth_client)
    theirs = await create_profile(auth_client, person_id=partner.id, annual_salary="96000")
    assert theirs["person_id"] == partner.id
    # The SAME date on two timelines is not a conflict — that is the whole point of the key.
    assert theirs["effective_date"] == mine["effective_date"] == "2026-01-01"
    assert theirs["annual_salary"] == "96000.00"

    clash = await auth_client.post(PROFILES, json=profile_payload(person_id=partner.id))
    assert clash.status_code == 409
    assert "2026-01-01" in clash.json()["detail"]


async def test_create_profile_404s_an_unknown_person_and_422s_without_a_roster(auth_client, db):
    missing = await auth_client.post(PROFILES, json=profile_payload(person_id=999))
    assert missing.status_code == 404
    assert missing.json()["detail"] == "person not found"
    # No roster at all: there is no primary to default to, and person_id is NOT NULL.
    empty = await auth_client.post(PROFILES, json=profile_payload())
    assert empty.status_code == 422
    assert empty.json()["detail"] == "household has no primary person"
    assert (await db.execute(select(PaycheckProfile))).scalars().all() == []
    # int4 fence at the boundary: an out-of-range id must never reach asyncpg as a 500.
    huge = await auth_client.post(PROFILES, json=profile_payload(person_id=99999999999))
    assert huge.status_code == 422


async def test_patch_profile_never_changes_the_owner(auth_client, db, me):
    # `person_id` is deliberately absent from ProfileUpdate: a profile does not change
    # hands, and pydantic drops the unknown key rather than 422ing on it.
    partner = Person(name="Partner")
    db.add(partner)
    await db.commit()
    created = await create_profile(auth_client)
    patched = await auth_client.patch(
        f"{PROFILES}/{created['id']}",
        json={"person_id": partner.id, "annual_salary": "200000"},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["person_id"] == me.id
    assert patched.json()["annual_salary"] == "200000.00"


async def test_hsa_coverage_defaults_to_self_and_round_trips(auth_client, me):
    created = await create_profile(auth_client)
    assert created["hsa_coverage"] == "self"

    patched = await auth_client.patch(
        f"{PROFILES}/{created['id']}", json={"hsa_coverage": "family"}
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["hsa_coverage"] == "family"
    assert (await auth_client.get(PROFILES)).json()[0]["hsa_coverage"] == "family"
    assert (await auth_client.get(BREAKDOWN)).json()["profile"]["hsa_coverage"] == "family"

    # The house PATCH convention: an explicit null on a NOT NULL column is a no-op.
    kept = await auth_client.patch(f"{PROFILES}/{created['id']}", json={"hsa_coverage": None})
    assert kept.json()["hsa_coverage"] == "family"


@pytest.mark.parametrize("coverage", ["none", "self", "family"])
async def test_hsa_coverage_accepts_every_tier(auth_client, me, coverage):
    created = await create_profile(auth_client, hsa_coverage=coverage)
    assert created["hsa_coverage"] == coverage


async def test_hsa_coverage_rejects_anything_else(auth_client, me):
    resp = await auth_client.post(PROFILES, json=profile_payload(hsa_coverage="HDHP"))
    assert resp.status_code == 422
    assert resp.json()["detail"] == "hsa_coverage must be 'none', 'self' or 'family'"
    # A PATCH validates the MERGED row, so it refuses in the same words — and casing is
    # not a near-miss the writer forgives.
    created = await create_profile(auth_client)
    bad = await auth_client.patch(f"{PROFILES}/{created['id']}", json={"hsa_coverage": "Self"})
    assert bad.status_code == 422
    assert bad.json()["detail"] == "hsa_coverage must be 'none', 'self' or 'family'"


async def test_a_primary_only_database_answers_exactly_as_it_did_before_people(auth_client, db, me):
    """The legacy wire, pinned. A one-person household is what every existing deployment
    is, and its two read endpoints must answer character for character as they did before
    profiles had owners — the only difference being the two additive fields."""
    await create_profile(auth_client, effective_date="2025-01-01", annual_salary="162000")
    await create_profile(auth_client)

    listed = (await auth_client.get(PROFILES)).json()
    assert [row["effective_date"] for row in listed] == ["2026-01-01", "2025-01-01"]
    assert {row["person_id"] for row in listed} == {me.id}
    assert {row["hsa_coverage"] for row in listed} == {"self"}
    # Additive ONLY: the row is the old row plus `person_id`, `hsa_coverage`, the four
    # employer-match columns, the three employer-HSA columns, the two withholding-split
    # columns and the derived `in_force` —
    # nothing was ever taken away.
    assert set(listed[0]) == {
        "id",
        "person_id",
        "effective_date",
        "annual_salary",
        "pay_periods_per_year",
        "trad_401k_pct",
        "roth_401k_pct",
        "after_tax_401k_pct",
        "espp_pct",
        "withholding_pct",
        "dental_vision_per_check",
        "hsa_per_check",
        "hsa_coverage",
        "match_rate_1",
        "match_band_1",
        "match_rate_2",
        "match_band_2",
        "hsa_employer_annual",
        "hsa_employer_per_dependent",
        "hsa_dependents",
        "fed_withholding_pct",
        "state_withholding_pct",
        "in_force",
        "notes",
    }

    # No params at all = the primary's profile in force, the pre-P3 call verbatim.
    legacy = (await auth_client.get(BREAKDOWN)).json()
    assert legacy["profile"]["effective_date"] == "2026-01-01"
    assert legacy["gross"] == "7872.08"
    assert legacy["net_pay"] == "3384.16"
    assert legacy["warnings"] == []
    # ... and naming the primary explicitly changes nothing.
    assert (await auth_client.get(BREAKDOWN, params={"person_id": me.id})).json() == legacy


async def test_a_partner_timeline_is_independent_end_to_end(auth_client, db, me):
    """One household, two timelines that never touch: same dates, own 409s, own
    profile-in-force, and a delete on one leaves the other alone."""
    partner = Person(name="Partner")
    db.add(partner)
    await db.commit()

    mine_old = await create_profile(auth_client, effective_date="2025-01-01")
    theirs_old = await create_profile(
        auth_client, person_id=partner.id, effective_date="2025-01-01", annual_salary="80000"
    )
    theirs_new = await create_profile(auth_client, person_id=partner.id, annual_salary="96000")
    assert mine_old["id"] != theirs_old["id"]

    # One ordered list for the whole household; the UI groups it by person.
    listed = (await auth_client.get(PROFILES)).json()
    assert len(listed) == 3
    assert [row["effective_date"] for row in listed] == [
        "2026-01-01",
        "2025-01-01",
        "2025-01-01",
    ]

    assert (await auth_client.delete(f"{PROFILES}/{theirs_new['id']}")).status_code == 204
    remaining = {row["id"] for row in (await auth_client.get(PROFILES)).json()}
    assert remaining == {mine_old["id"], theirs_old["id"]}
    assert await db.get(PaycheckProfile, mine_old["id"]) is not None


# --- comp API: comp reviews (2026-12-06 spec §4) ---
#
# Invented figures throughout (the repository is public). The pinned review is a standard focal
# statement: 104,000 -> 111,111.11, a stated 51,234.56 unvested that ALREADY includes the new
# grant, and an 80-RSU refresh at a 243.17 conversion price.


def event_payload(**overrides) -> dict:
    body = {
        "label": "FY31 Focal",
        "level": "Engineer III",
        "focal_year": 2030,
        "base_effective_date": "2030-03-16",
        "grant_date": "2030-03-11",
        "current_base": "104000",
        "new_base": "111111.11",
        "unvested_rsus": "130",
        "unvested_value": "51234.56",
        "unvested_as_of": "2030-03-27",
        "refresh_rsus": "80",
        "grant_price": "243.17",
        "stated_annual_pay": "130565",
    }
    body.update(overrides)
    return body


async def create_event(auth_client, **overrides) -> dict:
    resp = await auth_client.post(EVENTS, json=event_payload(**overrides))
    assert resp.status_code == 201, resp.text
    return resp.json()


def grant_payload(**overrides) -> dict:
    """The review's focal grant: 80 RSUs on the 4-year quarterly schedule, with a stated target
    value of 19,400 — deliberately NOT 80 x 243.17, so a metric that reads it is visibly
    reading the link."""
    body = {
        "kind": "refresh",
        "label": "FY31 grant",
        "focal_year": 2030,
        "shares": 80,
        "grant_price": "243.17",
        "first_vest_date": "2030-06-19",  # 3rd Wednesday of June 2030
        "cliff_pct": "0.0625",
        "grant_date": "2030-03-11",
        "grant_value": "19400",
    }
    body.update(overrides)
    return body


async def test_comp_events_carry_stored_and_computed_columns(auth_client):
    created = await create_event(auth_client)
    body = (await auth_client.get(EVENTS)).json()
    assert body == [created]  # the create's echo IS the next GET's row

    row = body[0]
    # Stored, at column scale.
    assert (row["label"], row["cycle"], row["level"], row["focal_year"]) == (
        "FY31 Focal",
        "standard",
        "Engineer III",
        2030,
    )
    assert (row["base_effective_date"], row["grant_date"], row["unvested_as_of"]) == (
        "2030-03-16",
        "2030-03-11",
        "2030-03-27",
    )
    assert row["current_base"] == "104000.00"  # Numeric(12,2)
    assert row["new_base"] == "111111.11"
    assert row["unvested_rsus"] == "130.0000"  # Numeric(12,4)
    assert row["unvested_value"] == "51234.56"  # Numeric(14,2)
    assert row["refresh_rsus"] == "80.0000"
    assert row["grant_price"] == "243.1700"  # Numeric(14,4)
    assert row["split_factor"] == 1
    assert row["stated_annual_pay"] == "130565.00"
    assert row["notes"] is None
    # Computed. No grant links to the review yet, so its own 80 x 243.17 = 19,453.60 pair stands
    # in for the focal grant (the legacy fallback).
    assert row["base_delta"] == "7111.11"
    assert row["base_delta_pct"] == "0.068376"  # 7111.11 / 104000
    assert row["unvested_equity"] == "51234.56"  # as stated: it already holds the new grant
    assert row["equity_delta"] == "19453.60"
    assert row["unvested_before"] == "31780.96"  # 51234.56 - 19453.60
    assert row["equity_delta_pct"] == "0.612115"  # 19453.60 / 31780.96
    assert row["annual_pay"] == "130564.71"  # 111111.11 + 19453.60
    assert row["annual_pay_status"] == "match"  # 0.29 off the stated 130,565: inside a dollar
    assert row["tc_before"] == "135780.96"  # 104000 + 31780.96
    assert row["tc_after"] == "162345.67"  # 111111.11 + 51234.56: the grant counted once
    assert (row["grant_ids"], row["rsu_checks"]) == ([], [])
    # Nothing on the dashboard yet against the statement's 130 unvested.
    assert row["unvested_check"] == {
        "as_of": "2030-03-27",
        "stated_shares": 130,
        "dashboard_shares": 0,
        "difference": -130,
        "status": "differs",
        "by_grant": [],
        "undated_grants": [],
    }


async def test_reviews_order_by_effective_date_and_a_focal_year_may_repeat(auth_client):
    # Inserted out of order. Three reviews share 2030 (an accelerated and an off-cycle review
    # beside the standard focal), and a review with no effective date sorts at Jan 1 of its year.
    await create_event(
        auth_client,
        label="FY31 Accelerated",
        cycle="accelerated",
        base_effective_date="2030-09-14",
        current_base="111111.11",
        new_base="118000",
    )
    await create_event(auth_client)
    await create_event(
        auth_client, label="FY31 Off-cycle", cycle="off_cycle", base_effective_date=None
    )
    await create_event(auth_client, label="FY30 Focal", focal_year=2029, base_effective_date=None)

    body = (await auth_client.get(EVENTS)).json()
    assert [(row["label"], row["focal_year"], row["cycle"]) for row in body] == [
        ("FY30 Focal", 2029, "standard"),
        ("FY31 Off-cycle", 2030, "off_cycle"),
        ("FY31 Focal", 2030, "standard"),
        ("FY31 Accelerated", 2030, "accelerated"),
    ]


async def test_a_review_with_only_a_current_base_computes_nulls(auth_client):
    resp = await auth_client.post(EVENTS, json={"focal_year": 2031, "current_base": "111111.11"})
    assert resp.status_code == 201, resp.text
    created = resp.json()
    # The defaults: a label from the year, the standard cycle, no split.
    assert (created["label"], created["cycle"], created["split_factor"]) == (
        "2031 focal",
        "standard",
        1,
    )
    for key in (
        "level",
        "new_base",
        "unvested_rsus",
        "unvested_value",
        "refresh_rsus",
        "grant_price",
        "stated_annual_pay",
        "base_delta",
        "base_delta_pct",
        "unvested_equity",
        "unvested_before",
        "equity_delta",
        "equity_delta_pct",
        "annual_pay_status",
        "unvested_check",
    ):
        assert created[key] is None, key
    # The open year reads base -> base.
    assert (created["annual_pay"], created["tc_before"], created["tc_after"]) == (
        "111111.11",
        "111111.11",
        "111111.11",
    )


async def test_a_review_takes_its_year_from_the_effective_date_when_none_is_given(auth_client):
    created = await create_event(
        auth_client, label=None, focal_year=None, base_effective_date="2032-03-15"
    )
    assert (created["focal_year"], created["label"]) == (2032, "2032 focal")


async def test_a_review_trims_its_label_and_level_before_the_width_fence(auth_client):
    created = await create_event(auth_client, label="   " + "x" * 60, level="  Engineer IV  ")
    assert (created["label"], created["level"]) == ("x" * 60, "Engineer IV")
    blank_level = await create_event(auth_client, label="Blank level", level="   ")
    assert blank_level["level"] is None
    for overrides in ({"label": "x" * 61}, {"level": "x" * 61}):
        resp = await auth_client.post(EVENTS, json=event_payload(**overrides))
        assert resp.status_code == 422, resp.text


async def test_comp_events_crud_roundtrip(auth_client, db):
    assert (await auth_client.get(EVENTS)).json() == []
    created = await create_event(auth_client)

    patched = await auth_client.patch(
        f"{EVENTS}/{created['id']}", json={"new_base": "120000", "notes": "promo"}
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["new_base"] == "120000.00"
    assert patched.json()["base_delta"] == "16000.00"  # recomputed, not stored
    assert patched.json()["notes"] == "promo"

    assert (await auth_client.delete(f"{EVENTS}/{created['id']}")).status_code == 204
    assert await db.get(CompEvent, created["id"]) is None
    assert (await auth_client.get(EVENTS)).json() == []


async def test_patch_comp_event_clears_a_nullable_column_with_an_explicit_null(auth_client):
    # The real semantic difference from the espp lots table: these columns ARE nullable,
    # so an explicit null means "clear it", not "no change".
    created = await create_event(auth_client)
    cleared = await auth_client.patch(
        f"{EVENTS}/{created['id']}", json={"new_base": None, "refresh_rsus": None, "level": None}
    )
    assert cleared.status_code == 200, cleared.text
    body = cleared.json()
    assert (body["new_base"], body["refresh_rsus"], body["level"]) == (None, None, None)
    assert (body["base_delta"], body["equity_delta"], body["equity_delta_pct"]) == (
        None,
        None,
        None,
    )
    # No new equity known: the whole stated unvested was already on the table, and the base
    # stayed where it was.
    assert body["unvested_before"] == "51234.56"
    assert (body["tc_before"], body["tc_after"]) == ("155234.56", "155234.56")
    assert (body["annual_pay"], body["annual_pay_status"]) == ("104000.00", "differs")

    # ... while the NOT NULL columns keep the house no-op reading.
    kept = await auth_client.patch(
        f"{EVENTS}/{created['id']}",
        json={
            "label": None,
            "cycle": None,
            "focal_year": None,
            "current_base": None,
            "split_factor": None,
        },
    )
    assert kept.status_code == 200, kept.text
    body = kept.json()
    assert (body["label"], body["cycle"], body["focal_year"]) == ("FY31 Focal", "standard", 2030)
    assert (body["current_base"], body["split_factor"]) == ("104000.00", 1)


async def test_a_duplicate_review_label_is_a_409_and_a_patch_keeps_its_own(auth_client):
    await create_event(auth_client)
    clash = await auth_client.post(EVENTS, json=event_payload(current_base="1"))
    assert clash.status_code == 409
    assert clash.json()["detail"] == "a comp review named 'FY31 Focal' already exists"
    # The TRIMMED label is the key: padding does not make a second review.
    padded = await auth_client.post(EVENTS, json=event_payload(label="  FY31 Focal  "))
    assert padded.status_code == 409

    other = await create_event(auth_client, label="FY31 Accelerated", cycle="accelerated")
    taken = await auth_client.patch(f"{EVENTS}/{other['id']}", json={"label": "FY31 Focal"})
    assert taken.status_code == 409
    kept = await auth_client.patch(f"{EVENTS}/{other['id']}", json={"label": " FY31 Accelerated "})
    assert kept.status_code == 200, kept.text  # its own label is not a conflict
    assert kept.json()["label"] == "FY31 Accelerated"


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"label": "   "}, "label must not be blank"),
        ({"cycle": "annual"}, "cycle must be 'standard', 'accelerated' or 'off_cycle'"),
        (
            {"focal_year": None, "base_effective_date": None},
            "focal_year or base_effective_date is required",
        ),
        ({"focal_year": 1989}, "focal_year must be between 1990 and 2100"),
        ({"focal_year": 2101}, "focal_year must be between 1990 and 2100"),
        # A year taken from the effective date meets the same fence ...
        (
            {"focal_year": None, "base_effective_date": "1989-12-31"},
            "focal_year must be between 1990 and 2100",
        ),
        # ... after the century fence, which names the date itself.
        (
            {"base_effective_date": "1899-12-31"},
            "base_effective_date: date must be between 1900-01-01 and 2100-12-31",
        ),
        ({"grant_date": "2101-01-01"}, "grant_date: date must be between"),
        ({"unvested_as_of": "1899-12-31"}, "unvested_as_of: date must be between"),
        ({"split_factor": 0}, "split_factor must be between 1 and 1000"),
        ({"split_factor": 1001}, "split_factor must be between 1 and 1000"),
        ({"current_base": "0"}, "current_base must be positive"),
        ({"current_base": "-1"}, "current_base must be positive"),
        ({"new_base": "0"}, "new_base must be positive"),
        ({"new_base": "-5"}, "new_base must be positive"),
        ({"unvested_rsus": "-1"}, "unvested_rsus must be >= 0"),
        ({"refresh_rsus": "-0.00001"}, "refresh_rsus must be >= 0"),  # -0.0000 at 4dp
        ({"grant_price": "-0.00001"}, "grant_price must be >= 0"),
        ({"unvested_value": "-1"}, "unvested_value must be >= 0"),
        ({"stated_annual_pay": "-0.001"}, "stated_annual_pay must be >= 0"),  # -0.00 at 2dp
        ({"current_base": "10000000000"}, "current_base: |value| must be below 10^10"),
        # Numeric(12,4) keeps 8 integer digits, Numeric(14,4) 10, Numeric(14,2) 12.
        ({"unvested_rsus": "100000000"}, "unvested_rsus: |value| must be below 10^8"),
        ({"grant_price": "10000000000"}, "grant_price: |value| must be below 10^10"),
        ({"unvested_value": "1000000000000"}, "unvested_value: |value| must be below 10^12"),
    ],
)
async def test_create_comp_event_validation_rules(auth_client, overrides, message):
    resp = await auth_client.post(EVENTS, json=event_payload(**overrides))
    assert resp.status_code == 422, resp.text
    assert message in resp.json()["detail"]


async def test_patch_comp_event_validates_the_merged_row(auth_client):
    created = await create_event(auth_client)
    for body, message in (
        ({"new_base": "-1"}, "new_base must be positive"),
        ({"cycle": "weekly"}, "cycle must be 'standard', 'accelerated' or 'off_cycle'"),
        ({"split_factor": 0}, "split_factor must be between 1 and 1000"),
        ({"label": " "}, "label must not be blank"),
    ):
        resp = await auth_client.patch(f"{EVENTS}/{created['id']}", json=body)
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"] == message
    # Clearing the effective date keeps the stored focal year: a NOT NULL column never
    # re-derives.
    cleared = await auth_client.patch(
        f"{EVENTS}/{created['id']}", json={"base_effective_date": None}
    )
    assert cleared.status_code == 200, cleared.text
    assert (cleared.json()["base_effective_date"], cleared.json()["focal_year"]) == (None, 2030)


async def test_a_review_reads_its_linked_grants_and_checks_them_against_the_statement(
    auth_client,
):
    review = await create_event(auth_client, unvested_rsus="160")
    older = await auth_client.post(
        GRANTS,
        json=grant_payload(
            label="FY29 grant",
            focal_year=2028,
            shares=160,
            grant_price="200",
            first_vest_date="2028-06-21",
            grant_date="2028-03-08",
            grant_value=None,
        ),
    )
    linked = await auth_client.post(GRANTS, json=grant_payload(comp_event_id=review["id"]))
    assert (older.status_code, linked.status_code) == (201, 201), (older.text, linked.text)
    older_id, linked_id = older.json()["id"], linked.json()["id"]

    [row] = (await auth_client.get(EVENTS)).json()
    assert row["grant_ids"] == [linked_id]
    # The LINKED grant's stated 19,400 is the new equity now, not the review's own 80 x 243.17.
    assert row["equity_delta"] == "19400.00"
    assert row["unvested_before"] == "31834.56"  # 51234.56 - 19400
    assert row["equity_delta_pct"] == "0.609401"
    assert (row["annual_pay"], row["annual_pay_status"]) == ("130511.11", "differs")  # 53.89 short
    assert (row["tc_before"], row["tc_after"]) == ("135834.56", "162345.67")
    # ceil(19400 / 243.17) = ceil(79.78) = 80 RSUs: what the grant holds.
    assert row["rsu_checks"] == [
        {
            "grant_id": linked_id,
            "label": "FY31 grant",
            "expected_shares": 80,
            "shares": 80,
            "status": "match",
        }
    ]
    # EVERY grant counts toward the statement's unvested total, linked or not. The FY29 grant has
    # vested 8 of its 16 quarters by Mar 27 2030 (Jun 2028 ... Mar 2030): 80 left, + the new 80.
    assert row["unvested_check"] == {
        "as_of": "2030-03-27",
        "stated_shares": 160,
        "dashboard_shares": 160,
        "difference": 0,
        "status": "match",
        "by_grant": [
            {"grant_id": older_id, "label": "FY29 grant", "unvested_shares": 80},
            {"grant_id": linked_id, "label": "FY31 grant", "unvested_shares": 80},
        ],
        "undated_grants": [],
    }

    # A grant with no grant date cannot be placed either side of the as-of day.
    undated = await auth_client.post(
        GRANTS, json=grant_payload(label="Undated grant", grant_date=None, grant_value=None)
    )
    assert undated.status_code == 201, undated.text
    [row] = (await auth_client.get(EVENTS)).json()
    assert (row["unvested_check"]["status"], row["unvested_check"]["undated_grants"]) == (
        "incomplete",
        ["Undated grant"],
    )


async def test_deleting_a_review_keeps_its_grants_and_undo_relinks_them(auth_client):
    review = await create_event(auth_client)
    grant = await auth_client.post(GRANTS, json=grant_payload(comp_event_id=review["id"]))
    assert grant.status_code == 201, grant.text
    grant_id = grant.json()["id"]

    deleted = await auth_client.delete(f"{EVENTS}/{review['id']}")
    assert deleted.status_code == 204
    assert "x-change-batch" in deleted.headers
    assert (await auth_client.get(EVENTS)).json() == []
    [kept] = (await auth_client.get(GRANTS)).json()
    assert (kept["id"], kept["comp_event_id"]) == (grant_id, None)  # kept, unlinked

    undone = await undo(auth_client, deleted)
    assert undone.status_code == 200, undone.text
    [back] = (await auth_client.get(EVENTS)).json()
    assert (back["id"], back["label"], back["grant_ids"]) == (
        review["id"],
        "FY31 Focal",
        [grant_id],
    )
    [relinked] = (await auth_client.get(GRANTS)).json()
    assert relinked["comp_event_id"] == review["id"]


async def test_patch_comp_event_404_and_delete_404(auth_client):
    assert (await auth_client.patch(f"{EVENTS}/999", json={})).status_code == 404
    assert (await auth_client.delete(f"{EVENTS}/999")).status_code == 404
    # Same int4 fence as the paycheck router's ids.
    assert (await auth_client.delete(f"{EVENTS}/99999999999")).status_code == 422


async def test_comp_endpoints_require_auth(client):
    assert (await client.get(EVENTS)).status_code == 401
    assert (await client.post(EVENTS, json=event_payload())).status_code == 401
    assert (await client.patch(f"{EVENTS}/1", json={"current_base": "1"})).status_code == 401
    assert (await client.delete(f"{EVENTS}/1")).status_code == 401


async def test_breakdown_embeds_pace_for_the_current_year(auth_client, db, me):
    """The strip's rows ride the breakdown the page already fetches — one request, and
    the pace can never describe a different profile than the waterfall above it."""
    from app.models import ContributionLimit

    db.add(
        ContributionLimit(
            year=clock.product_today().year, key="limit_401k_elective", value=D("24500.00")
        )
    )
    await db.commit()
    created = await auth_client.post(
        PROFILES,
        json={
            "effective_date": "2020-01-01",
            "annual_salary": "100000",
            "pay_periods_per_year": 24,
            "trad_401k_pct": "0.1",
            "espp_pct": "0",
            "hsa_per_check": "0",
        },
    )
    assert created.status_code == 201, created.text

    resp = await auth_client.get(BREAKDOWN)
    assert resp.status_code == 200, resp.text
    pace = resp.json()["pace"]
    rows = {row["key"]: row for row in pace}
    assert rows["limit_401k_elective"]["annualized"] == "10000.00"
    assert rows["limit_401k_elective"]["limit"] == "24500.00"
    assert rows["limit_401k_elective"]["ratio"] == "0.4082"
    assert rows["limit_401k_elective"]["tone"] == "ok"
    # No cap entered for 415(c): null limit, null ratio, and a label that owns the caveat.
    assert rows["limit_415c_total"]["limit"] is None
    assert rows["limit_415c_total"]["ratio"] is None
    assert "excludes employer match" in rows["limit_415c_total"]["label"]


async def test_breakdown_pace_is_empty_of_optional_rows_without_them(auth_client, me):
    created = await auth_client.post(
        PROFILES,
        json={
            "effective_date": "2020-02-01",
            "annual_salary": "100000",
            "pay_periods_per_year": 24,
            "espp_pct": "0",
            "hsa_per_check": "150",
        },
    )
    assert created.status_code == 201, created.text
    resp = await auth_client.get(BREAKDOWN)
    keys = [row["key"] for row in resp.json()["pace"]]
    # hsa_coverage defaults to 'self' (Plan 1), so the HSA row is present; ESPP is not.
    assert "limit_hsa_self" in keys
    assert "limit_espp_423" not in keys


async def test_breakdown_pace_measures_this_year_not_a_stored_year(auth_client, db, me):
    """The limits year comes from the SAME product-clock read that picks the profile in
    force — entering next year's caps early must not change today's strip."""
    from app.models import ContributionLimit

    db.add(
        ContributionLimit(
            year=clock.product_today().year + 1, key="limit_401k_elective", value=D("25000.00")
        )
    )
    await db.commit()
    await auth_client.post(
        PROFILES,
        json={
            "effective_date": "2020-03-01",
            "annual_salary": "100000",
            "pay_periods_per_year": 24,
            "trad_401k_pct": "0.1",
        },
    )
    resp = await auth_client.get(BREAKDOWN)
    rows = {row["key"]: row for row in resp.json()["pace"]}
    assert rows["limit_401k_elective"]["limit"] is None


MATCH = {
    "match_rate_1": "1",
    "match_band_1": "6000",
    "match_rate_2": "0.5",
    "match_band_2": "11000",
}


async def test_profile_round_trips_the_match_policy(auth_client, me):
    created = await auth_client.post(
        PROFILES, json={"effective_date": "2026-01-01", "annual_salary": "188930", **MATCH}
    )
    assert created.status_code == 201, created.text
    assert created.json()["match_rate_1"] == "1.000000000"
    assert created.json()["match_rate_2"] == "0.500000000"
    assert created.json()["match_band_1"] == "6000.00"
    bare = await auth_client.post(
        PROFILES, json={"effective_date": "2026-02-01", "annual_salary": "100000"}
    )
    assert bare.json()["match_rate_1"] == "0.000000000"
    assert bare.json()["match_band_2"] == "0.00"


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        # A 50 meant as 50 % is the Plan 1 mis-scale guard; the ceiling is 2 because a 200 %
        # match is a real plan shape and 1.0 is not the maximum.
        ("match_rate_1", "50", "match_rate_1 must be between 0 and 2"),
        ("match_rate_2", "-0.1", "match_rate_2 must be between 0 and 2"),
        ("match_band_1", "-1", "match_band_1 must be >= 0"),
    ],
)
async def test_profile_refuses_a_bad_match_policy(auth_client, me, field, value, message):
    resp = await auth_client.post(
        PROFILES,
        json={"effective_date": "2026-03-01", "annual_salary": "100000", field: value},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == message


async def test_patch_validates_the_match_as_a_whole_row(auth_client, me):
    created = await auth_client.post(
        PROFILES, json={"effective_date": "2026-04-01", "annual_salary": "100000", **MATCH}
    )
    pid = created.json()["id"]
    bad = await auth_client.patch(f"{PROFILES}/{pid}", json={"match_rate_2": "3"})
    assert bad.status_code == 422
    assert bad.json()["detail"] == "match_rate_2 must be between 0 and 2"
    good = await auth_client.patch(f"{PROFILES}/{pid}", json={"match_band_2": "12000"})
    assert good.json()["match_band_2"] == "12000.00"
    assert good.json()["match_rate_1"] == "1.000000000"  # untouched by the merge


EMPLOYER_HSA = {
    "hsa_employer_annual": "2000",
    "hsa_employer_per_dependent": "500",
    "hsa_dependents": 2,
}


async def test_profile_round_trips_the_employer_hsa_policy(auth_client, me):
    created = await auth_client.post(
        PROFILES,
        json={"effective_date": "2026-05-01", "annual_salary": "188930", **EMPLOYER_HSA},
    )
    assert created.status_code == 201, created.text
    assert created.json()["hsa_employer_annual"] == "2000.00"
    assert created.json()["hsa_employer_per_dependent"] == "500.00"
    assert created.json()["hsa_dependents"] == 2
    bare = await auth_client.post(
        PROFILES, json={"effective_date": "2026-06-01", "annual_salary": "100000"}
    )
    # An old client that never sends them stores exactly what the migration backfilled.
    assert bare.json()["hsa_employer_annual"] == "0.00"
    assert bare.json()["hsa_employer_per_dependent"] == "0.00"
    assert bare.json()["hsa_dependents"] == 0


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("hsa_employer_annual", "-1", "hsa_employer_annual must be >= 0"),
        # -0.001 quantizes to -0.00, which compares == 0: the RAW value is checked too.
        ("hsa_employer_per_dependent", "-0.001", "hsa_employer_per_dependent must be >= 0"),
        ("hsa_dependents", 21, "hsa_dependents must be between 0 and 20"),
        ("hsa_dependents", -1, "hsa_dependents must be between 0 and 20"),
    ],
)
async def test_profile_refuses_a_bad_employer_hsa_policy(auth_client, me, field, value, message):
    resp = await auth_client.post(
        PROFILES,
        json={"effective_date": "2026-07-01", "annual_salary": "100000", field: value},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == message


async def test_patch_validates_the_employer_hsa_as_a_whole_row(auth_client, me):
    created = await auth_client.post(
        PROFILES,
        json={"effective_date": "2026-08-01", "annual_salary": "100000", **EMPLOYER_HSA},
    )
    pid = created.json()["id"]
    bad = await auth_client.patch(f"{PROFILES}/{pid}", json={"hsa_dependents": 25})
    assert bad.status_code == 422
    assert bad.json()["detail"] == "hsa_dependents must be between 0 and 20"
    good = await auth_client.patch(f"{PROFILES}/{pid}", json={"hsa_employer_annual": "2400"})
    assert good.json()["hsa_employer_annual"] == "2400.00"
    assert good.json()["hsa_dependents"] == 2  # untouched by the merge
    assert good.json()["hsa_employer_per_dependent"] == "500.00"


# The per-jurisdiction withholding split (2026-09-09 audit item 3): two OPTIONAL rates read
# off a paystub. Absent is not zero — a profile nobody has split stores NULL in both, and the
# Taxes card refuses to split its balance rather than pricing a jurisdiction at 0%.
SPLIT = {"fed_withholding_pct": "0.22", "state_withholding_pct": "0.08"}


async def test_profile_round_trips_the_withholding_split(auth_client, me):
    created = await auth_client.post(
        PROFILES,
        json={"effective_date": "2026-09-01", "annual_salary": "188930", **SPLIT},
    )
    assert created.status_code == 201, created.text
    # 9dp, the pcts' own column scale, in plain notation (Pct9's rule).
    assert created.json()["fed_withholding_pct"] == "0.220000000"
    assert created.json()["state_withholding_pct"] == "0.080000000"
    # The all-in rate is untouched by the split: it still drives the per-check waterfall.
    assert created.json()["withholding_pct"] == "0.000000000"
    bare = await auth_client.post(
        PROFILES, json={"effective_date": "2026-09-02", "annual_salary": "100000"}
    )
    # NULL, not "0.000000000": an old client that never sends them has entered nothing.
    assert bare.json()["fed_withholding_pct"] is None
    assert bare.json()["state_withholding_pct"] is None


async def test_patch_sets_and_clears_the_withholding_split(auth_client, me):
    created = await auth_client.post(
        PROFILES, json={"effective_date": "2026-09-03", "annual_salary": "100000", **SPLIT}
    )
    pid = created.json()["id"]
    one = await auth_client.patch(f"{PROFILES}/{pid}", json={"fed_withholding_pct": "0.24"})
    assert one.json()["fed_withholding_pct"] == "0.240000000"
    assert one.json()["state_withholding_pct"] == "0.080000000"  # untouched by the merge
    # An EXPLICIT null really clears these two (the `notes` rule, not the NOT NULL one):
    # they are the only way to say "I no longer have a figure from a paystub".
    cleared = await auth_client.patch(f"{PROFILES}/{pid}", json={"state_withholding_pct": None})
    assert cleared.json()["state_withholding_pct"] is None
    assert cleared.json()["fed_withholding_pct"] == "0.240000000"


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("fed_withholding_pct", "1.5", "fed_withholding_pct must be between 0 and 1"),
        # The Plan 1 mis-scale guard: a 22 meant as 22% must never reach the estimate.
        ("fed_withholding_pct", "22", "fed_withholding_pct must be between 0 and 1"),
        ("state_withholding_pct", "-0.01", "state_withholding_pct must be between 0 and 1"),
    ],
)
async def test_profile_refuses_a_bad_withholding_split(auth_client, me, field, value, message):
    resp = await auth_client.post(
        PROFILES,
        json={"effective_date": "2026-09-04", "annual_salary": "100000", field: value},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == message


async def test_profiles_list_marks_the_one_in_force(auth_client, me):
    old = await auth_client.post(
        PROFILES, json={"effective_date": "2020-01-01", "annual_salary": "100000"}
    )
    now = await auth_client.post(
        PROFILES,
        json={"effective_date": clock.product_today().isoformat(), "annual_salary": "110000"},
    )
    later = await auth_client.post(
        PROFILES,
        json={
            "effective_date": (clock.product_today() + timedelta(days=400)).isoformat(),
            "annual_salary": "120000",
        },
    )
    rows = {row["id"]: row["in_force"] for row in (await auth_client.get(PROFILES)).json()}
    # `_default_profile`'s rule, one place: the latest effective TODAY or earlier.
    assert rows[now.json()["id"]] is True
    assert rows[old.json()["id"]] is False
    assert rows[later.json()["id"]] is False
    assert (await auth_client.get(BREAKDOWN)).json()["profile"]["in_force"] is True


async def test_breakdown_reports_the_employer_match_per_check(auth_client, db, me):
    from app.models import ContributionLimit

    db.add(
        ContributionLimit(
            year=clock.product_today().year, key="limit_401k_elective", value=D("24500.00")
        )
    )
    await db.commit()
    await auth_client.post(
        PROFILES,
        json={
            "effective_date": "2026-05-01",
            "annual_salary": "188930",
            "pay_periods_per_year": 24,
            "trad_401k_pct": "0.13",
            **MATCH,
        },
    )
    # 11,500 a year over 24 checks. Not a waterfall line: it never touches this pay.
    assert (await auth_client.get(BREAKDOWN)).json()["employer_match"] == "479.17"


async def test_breakdown_employer_match_is_zero_without_a_policy(auth_client, me):
    await auth_client.post(
        PROFILES,
        json={
            "effective_date": "2026-06-01",
            "annual_salary": "100000",
            "trad_401k_pct": "0.1",
        },
    )
    assert (await auth_client.get(BREAKDOWN)).json()["employer_match"] == "0.00"


async def test_breakdown_espp_row_grades_the_purchase_year(auth_client, db, me):
    from app.models import AppSetting, ContributionLimit

    db.add(
        ContributionLimit(
            year=clock.product_today().year, key="limit_espp_423", value=D("25000.00")
        )
    )
    await db.commit()
    await auth_client.post(
        PROFILES,
        json={
            "effective_date": "2020-01-01",
            "annual_salary": "188930",
            "pay_periods_per_year": 24,
            "espp_pct": "0.11",
        },
    )
    rows = {r["key"]: r for r in (await auth_client.get(BREAKDOWN)).json()["pace"]}
    assert rows["limit_espp_423"]["measure"] == "window"
    assert rows["limit_espp_423"]["soft_limit"] == "21250.00"  # 25,000 x (1 - 0.15)
    assert len(rows["limit_espp_423"]["halves"]) == 2
    assert rows["limit_espp_423"]["window_label"].endswith("purchases")
    assert rows["limit_espp_423"]["projected_full_year"] == "20782.30"  # 11 % of 188,930
    assert rows["limit_espp_423"]["current_rate"] == "0.110000000"
    # Every other row keeps the annualized shape and none of the ESPP extras.
    assert rows["limit_401k_elective"]["measure"] == "annualized"
    assert rows["limit_401k_elective"]["soft_limit"] is None
    assert rows["limit_401k_elective"]["halves"] is None

    db.add(AppSetting(key="espp_discount_pct", value={"value": "0.10"}))
    await db.commit()
    again = {r["key"]: r for r in (await auth_client.get(BREAKDOWN)).json()["pace"]}
    assert again["limit_espp_423"]["soft_limit"] == "22500.00"  # 25,000 x (1 - 0.10)


async def test_breakdown_pace_walks_the_year_into_so_far_and_projected(auth_client, db, me):
    """Spec §2.6: one payday walk answers "what has gone in" and "where does it land" at
    once — the reason a September HSA row reading 2,400 of 4,400 was never a bug."""
    from app.models import ContributionLimit
    from app.services.business_days import semi_monthly_paydays

    this_year = clock.product_today().year
    db.add(ContributionLimit(year=this_year, key="limit_401k_elective", value=D("24500.00")))
    db.add(ContributionLimit(year=this_year, key="limit_hsa_self", value=D("4400.00")))
    await db.commit()
    # 240,000 over 24 checks at 10 % is exactly 1,000 a payday, so a walked figure is a whole
    # number of paydays — and nothing but a walk produces one.
    created = await auth_client.post(
        PROFILES,
        json={
            "effective_date": f"{this_year}-01-01",
            "annual_salary": "240000",
            "pay_periods_per_year": 24,
            "trad_401k_pct": "0.10",
            "espp_pct": "0",
            "hsa_per_check": "100",
            "hsa_coverage": "self",
            "hsa_employer_annual": "2000",
        },
    )
    assert created.status_code == 201, created.text

    rows = {row["key"]: row for row in (await auth_client.get(BREAKDOWN)).json()["pace"]}
    elective = rows["limit_401k_elective"]
    # The projection is the whole year's paydays, wherever in the year today falls.
    assert elective["annualized"] == "24000.00"
    so_far = D(elective["so_far"])
    assert so_far % 1000 == 0  # whole paydays, never a prorated slice of the year
    assert D("0") <= so_far <= D("24000")
    hsa = rows["limit_hsa_self"]
    assert hsa["annualized"] == "4400.00"  # 100 x 24 + the employer's 2,000
    # ONE walk behind both rows: the HSA leg is a tenth of the elective one payday for
    # payday, plus the January deposit once that check has been cut.
    # The deposit rides the first payday the walk credits: January's first, for a Jan 1 start.
    first_payday = semi_monthly_paydays(this_year, 1)[0]
    deposit = D("2000.00") if first_payday < clock.product_today() else D("0")
    assert D(hsa["so_far"]) == so_far / 10 + deposit
    # And 415(c) walks too — it is the only row that adds three legs together.
    assert rows["limit_415c_total"]["so_far"] is not None
    # A timeline that opens with the year borrowed nothing to build these figures from.
    assert [row["backfilled_from"] for row in rows.values()] == [None] * 3


async def test_breakdown_pace_counts_nothing_before_the_first_profile(auth_client, db, me):
    """A new hire has no profile for January, so those paydays credit nothing (2026-09-23 spec
    §W1) — and EVERY walked row says when the job starts, not just the ESPP one."""
    from app.models import ContributionLimit

    this_year = clock.product_today().year
    db.add(ContributionLimit(year=this_year, key="limit_401k_elective", value=D("24500.00")))
    await db.commit()
    started = date(this_year, 3, 1)
    created = await auth_client.post(
        PROFILES,
        json={
            "effective_date": started.isoformat(),
            "annual_salary": "240000",
            "pay_periods_per_year": 24,
            "trad_401k_pct": "0.10",
            "espp_pct": "0",
            "hsa_per_check": "0",
            "hsa_coverage": "none",
        },
    )
    assert created.status_code == 201, created.text
    rows = {row["key"]: row for row in (await auth_client.get(BREAKDOWN)).json()["pace"]}
    # Whatever today is, the Jan 15 … Feb 27 paydays of this year's window fall on or before
    # Mar 1: nothing counts before it, and both rows name the start.
    assert rows["limit_401k_elective"]["starts_on"] == started.isoformat()
    assert rows["limit_415c_total"]["starts_on"] == started.isoformat()
    assert rows["limit_401k_elective"]["backfilled_from"] is None
    # 20 paydays after Mar 1 at 10 % of 240,000 / 24.
    assert rows["limit_401k_elective"]["annualized"] == "20000.00"
