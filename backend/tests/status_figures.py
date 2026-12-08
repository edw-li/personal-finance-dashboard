"""Shared by the filing-status batch's tests (2026-12-07 filing-status spec): the per-status
figures, the calls that write them, and six flat tables that make every expected tax one
product. Invented figures only. Not a test module (pytest collects test_*.py), like
ordering_helpers and portfolio_factories."""

from datetime import date
from decimal import Decimal

from app.models import TaxStatusFigure, TaxYear

YEARS = "/api/v1/taxes/years"
WHAT_IF = "/api/v1/taxes/what-if"
MARRIAGE_DATE = "/api/v1/household/marriage-date"

# An invented wedding day: it puts 2025 on a married year and leaves 2024 unmarried.
WEDDING = date(2025, 6, 14)


def flat(rate: str) -> list[dict[str, str]]:
    """A one-bracket table: every dollar at `rate`."""
    return [{"rate": rate, "threshold": "0"}]


# All six jurisdictions, flat, so any status computes and no graduated bracket hides a figure.
FLAT_TABLES = {
    "federal": flat("0.10"),
    "state": flat("0.05"),
    "medicare": flat("0.0145"),
    "social_security": flat("0.062"),
    "disability": flat("0.01"),
    "capital_gains": flat("0"),
}

# Invented figures; the joint set is twice the single one, as the published ones usually are.
SINGLE_FIGURES = {
    "standard_deduction": "14000",
    "state_standard_deduction": "5000",
    "state_exemption_credits": "100",
}
JOINT_FIGURES = {
    "standard_deduction": "28000",
    "state_standard_deduction": "10000",
    "state_exemption_credits": "200",
}


def decimals(figures: dict[str, str]) -> dict[str, Decimal]:
    return {key: Decimal(value) for key, value in figures.items()}


def as_stored(figures: dict[str, str]) -> dict[str, str]:
    """The wire spelling of stored figures: Numeric(14,4), four places."""
    return {key: f"{Decimal(value):.4f}" for key, value in figures.items()}


def figure_values(body: dict) -> dict[str, str | None]:
    """A brackets payload's figures card as {key: value}."""
    return {figure["key"]: figure["value"] for figure in body["figures"]}


async def seed_figures(db, year: int, figures: dict[str, str], status: str = "single") -> None:
    """Figures straight into the table. The year is created first when it does not exist,
    with the model's default status, as an editor's auto-create would."""
    if await db.get(TaxYear, year) is None:
        db.add(TaxYear(year=year))
        await db.flush()
    db.add_all(
        TaxStatusFigure(year=year, filing_status=status, key=key, value=Decimal(value))
        for key, value in figures.items()
    )
    await db.commit()


async def put_figures(
    auth_client, year: int, figures: dict[str, str | None], status: str = "single"
) -> dict:
    resp = await auth_client.put(
        f"{YEARS}/{year}/figures", json={"filing_status": status, "figures": figures}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def put_inputs(auth_client, year: int, values: dict, rows: list | None = None) -> dict:
    resp = await auth_client.put(
        f"{YEARS}/{year}/inputs", json={"values": values, "rows": rows or []}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def put_brackets(auth_client, year: int, tables: dict, status: str = "single") -> dict:
    resp = await auth_client.put(
        f"{YEARS}/{year}/brackets", json={"filing_status": status, "jurisdictions": tables}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def get_brackets(auth_client, year: int, status: str = "single") -> dict:
    resp = await auth_client.get(f"{YEARS}/{year}/brackets", params={"filing_status": status})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def set_status(auth_client, year: int, status: str) -> dict:
    resp = await auth_client.patch(f"{YEARS}/{year}", json={"filing_status": status})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def set_marriage_date(auth_client, day: date | None) -> None:
    resp = await auth_client.put(
        MARRIAGE_DATE, json={"marriage_date": None if day is None else day.isoformat()}
    )
    assert resp.status_code == 200, resp.text
