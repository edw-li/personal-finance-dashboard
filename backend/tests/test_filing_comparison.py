"""The filing-status comparison's rules (2026-12-07 filing-status spec §11, §15.1), tested
without a database: `services/filing_comparison` over hand-built feeds, and the router's
pure assembly (`_comparison_scenarios`) over in-memory rows.

Invented, deliberately round figures throughout — nothing here is anyone's real return.
The household is "Me" (15 checks of a 248000 salary: 155000 of W-2 wages) and "Partner"
(20 checks of 72000: 60000); every expected figure is worked in a comment beside it.
"""

import ast
from decimal import Decimal
from pathlib import Path

import pytest

from app.api import taxes as taxes_api
from app.models import Person
from app.services import filing_comparison as fc
from app.services import tax_service
from app.tax_keys import MARRIED_JOINT, MARRIED_SEPARATE, SINGLE

D = Decimal
YEAR = 2026


def stored(key: str, value: str, person_id: int | None = None) -> taxes_api._InputRow:
    """A row as the router holds one — the frozen triple the preview overlays with."""
    return taxes_api._InputRow(key=key, person_id=person_id, value=D(value))


def table(*pairs: tuple[str, str]) -> list[tax_service.Bracket]:
    return [(D(rate), D(threshold)) for rate, threshold in pairs]


# --------------------------------------------------------------------------------------
# The module's own vocabulary and helpers
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize("value", ["1.005", "-1.005", "-0.004", "2.675", "123456789.99999", None])
def test_cents_is_the_routers_money(value):
    """`cents` is the router's `_money` (spec §11.5), spelled twice only because of the
    import direction: same quantum, same rounding, same collapsed signed zero."""
    amount = None if value is None else D(value)
    assert str(fc.cents(amount)) == str(taxes_api._money(amount))


def test_status_jurisdictions_are_the_routers_review_set():
    assert set(fc.STATUS_JURISDICTIONS) == set(taxes_api.REVIEW_JURISDICTIONS)


def test_the_scenario_plans():
    assert fc.SCENARIOS_MARRIED == (
        (MARRIED_JOINT, fc.ROLE_OPTION),
        (MARRIED_SEPARATE, fc.ROLE_OPTION),
        (SINGLE, fc.ROLE_REFERENCE),
    )
    assert fc.SCENARIOS_UNMARRIED == ((SINGLE, fc.ROLE_OPTION),)


def test_the_separate_capital_loss_limit_is_the_engines_halved():
    assert fc.MFS_CAPITAL_LOSS_LIMIT == tax_service.CAPITAL_LOSS_LIMIT / tax_service.MFS_HALF
    assert fc.MFS_CAPITAL_LOSS_LIMIT == 1500


def test_separate_rows_put_household_and_null_rows_on_the_primary():
    household = stored("interest_standard", "2000")
    legacy = stored("w2_other", "500")  # a per-person key stored with no person: the primary's
    mine = stored("annual_salary", "248000", 1)
    theirs = stored("annual_salary", "72000", 2)
    stranger = stored("annual_salary", "1000", 9)  # on nobody's roster: on no return
    routed = fc.separate_rows([household, legacy, mine, theirs, stranger], [1, 2])
    assert routed == [[household, legacy, mine], [theirs]]


def test_separate_rows_without_a_roster():
    rows = [stored("interest_standard", "2000"), stored("annual_salary", "248000")]
    assert fc.separate_rows(rows, [None]) == [rows]
    assert fc.separate_rows(rows, []) == []


def test_scenario_tables_take_payroll_from_the_year_and_nothing_else():
    status = {
        name: table(("0.1", "0"))
        for name in ("federal", "state", "medicare", "capital_gains", "social_security")
    } | {"disability": table(("0.03", "0"))}
    year = {"social_security": table(("0.062", "0")), "disability": table(("0.02", "0"))}
    tables = fc.scenario_tables(status, year)
    assert tables["federal"] == table(("0.1", "0"))
    assert tables["social_security"] == table(("0.062", "0"))
    assert tables["disability"] == table(("0.02", "0"))
    # A payroll table the YEAR lacks stays absent — never borrowed from the column's status.
    no_disability = {"social_security": year["social_security"]}
    assert "disability" not in fc.scenario_tables(status, no_disability)


def test_the_readiness_helpers():
    assert fc.tables_missing({"federal": table(("0.1", "0")), "state": []}) == [
        "state",
        "medicare",
        "capital_gains",
    ]
    # A stored zero is an answer; only absence is missing.
    assert fc.figures_missing({"standard_deduction": D("0")}) == [
        "state_standard_deduction",
        "state_exemption_credits",
    ]
    assert fc.payroll_tables_missing({"disability": table(("0.01", "0"))}) == ["social_security"]


def test_the_module_stays_pure():
    """Spec §11.1: no database and no FastAPI — the engine, the key vocabulary and the
    standard library, nothing else."""
    tree = ast.parse(Path(fc.__file__).read_text(encoding="utf-8"))
    imported = {node.module for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)}
    imported |= {
        alias.name
        for node in ast.walk(tree)
        if isinstance(node, ast.Import)
        for alias in node.names
    }
    assert imported <= {
        "collections.abc",
        "dataclasses",
        "decimal",
        "typing",
        "app.services.tax_service",
        "app.tax_keys",
    }


# --------------------------------------------------------------------------------------
# compare(): the columns, readiness, the recommendation
# --------------------------------------------------------------------------------------

# Payroll is the same under every status (the comparison takes it from the year's own).
PAYROLL = {
    "social_security": table(("0.062", "0"), ("0", "150000")),
    "disability": table(("0.01", "0")),
}
TABLES = {
    SINGLE: PAYROLL
    | {
        "federal": table(("0.10", "0"), ("0.20", "50000")),
        "state": table(("0.05", "0")),
        "medicare": table(("0.0145", "0"), ("0.0235", "200000")),
        "capital_gains": table(("0", "0"), ("0.15", "40000")),
    },
    MARRIED_JOINT: PAYROLL
    | {
        "federal": table(("0.10", "0"), ("0.20", "100000")),
        "state": table(("0.05", "0")),
        "medicare": table(("0.0145", "0"), ("0.0235", "250000")),
        "capital_gains": table(("0", "0"), ("0.15", "80000")),
    },
    MARRIED_SEPARATE: PAYROLL
    | {
        "federal": table(("0.10", "0"), ("0.20", "50000")),
        "state": table(("0.05", "0")),
        "medicare": table(("0.0145", "0"), ("0.0235", "125000")),
        "capital_gains": table(("0", "0"), ("0.15", "40000")),
    },
}
FIGURES = {
    SINGLE: {
        "standard_deduction": D("15000"),
        "state_standard_deduction": D("5000"),
        "state_exemption_credits": D("100"),
    },
    MARRIED_JOINT: {
        "standard_deduction": D("30000"),
        "state_standard_deduction": D("10000"),
        "state_exemption_credits": D("200"),
    },
    MARRIED_SEPARATE: {
        "standard_deduction": D("15000"),
        "state_standard_deduction": D("5000"),
        "state_exemption_credits": D("100"),
    },
}
ME = {"annual_salary": D("248000"), "pay_periods": D("15")}  # 155000 of W-2 wages
PARTNER = {"annual_salary": D("72000"), "pay_periods": D("20")}  # 60000
COUPLE = ((1, "Me", ME), (2, "Partner", PARTNER))


def merged(*parts: dict[str, Decimal]) -> dict[str, Decimal]:
    """Dicts summed key by key, the way the router sums a return's columns."""
    total: dict[str, Decimal] = {}
    for part in parts:
        for key, value in part.items():
            total[key] = total.get(key, D("0")) + value
    return total


def joint_feed(figures, household=None, people=COUPLE) -> fc.ReturnFeed:
    """One joint return: the household's rows, the status' figures and everybody's rows,
    one wage bundle per person — the shape `_assemble_earners` gives a two-earner year."""
    rows = [person for _id, _name, person in people]
    return fc.ReturnFeed(
        None,
        None,
        inputs=merged(figures, household or {}, *rows),
        earners=[tax_service.earner_from_inputs(person) for person in rows],
    )


def separate_feeds(figures, household=None, people=COUPLE) -> list[fc.ReturnFeed]:
    """One return per person: the household's rows on the primary's alone, the status'
    figures on every one (spec §11.2)."""
    feeds = []
    for index, (person_id, name, rows) in enumerate(people):
        own = (household or {}) if index == 0 else {}
        feeds.append(fc.ReturnFeed(person_id, name, inputs=merged(figures, own, rows)))
    return feeds


def married_scenarios(
    tables=TABLES, figures=FIGURES, household=None, year_status=MARRIED_JOINT, people=COUPLE
):
    """A married year's three columns, built the way the router builds them."""
    built = []
    for status, role in fc.SCENARIOS_MARRIED:
        status_figures = figures.get(status, {})
        if status == MARRIED_JOINT:
            returns = [joint_feed(status_figures, household, people)]
        else:
            returns = separate_feeds(status_figures, household, people)
        built.append(
            fc.ScenarioFeed(
                status,
                role,
                status == year_status,
                returns,
                fc.scenario_tables(tables.get(status, {}), tables[year_status]),
                status_figures,
            )
        )
    return built


def by_status(comparison: fc.Comparison) -> dict[str, fc.ScenarioResult]:
    return {scenario.filing_status: scenario for scenario in comparison.scenarios}


def test_the_joint_column_is_compute_breakdown_on_the_joint_feed():
    joint = by_status(fc.compare(YEAR, married_scenarios(), married=True))[MARRIED_JOINT]
    feed = joint_feed(FIGURES[MARRIED_JOINT])
    engine = tax_service.compute_breakdown(
        YEAR,
        feed.inputs,
        TABLES[MARRIED_JOINT],
        filing_status=MARRIED_JOINT,
        earners=feed.earners,
    )
    assert joint.total_tax == fc.cents(engine.totals.total_tax) == D("55337.50")
    [only] = joint.returns
    assert (only.person_id, only.name, only.total_tax) == (None, None, D("55337.50"))
    assert only.agi == D("215000.00")
    assert (only.deduction_method, only.deduction_amount) == ("standard", D("30000.00"))
    # 10% x 100000 + 20% x (215000 - 30000 - 100000) = 27000 federal; 5% x (215000 -
    # 10000) - 200 = 10050 state; 1.45% x 215000 = 3117.50 Medicare, under MFJ's 250000
    # tier; 6.2% x (150000 capped + 60000) = 13020; 1% x 215000 = 2150 disability.
    assert joint.lines == fc.Lines(
        federal=D("27000.00"),
        capital_gains=D("0.00"),
        niit=D("0.00"),
        state=D("10050.00"),
        medicare=D("3117.50"),
        social_security=D("13020.00"),
        disability=D("2150.00"),
    )
    assert only.lines == joint.lines


def test_mfs_is_the_sum_of_two_returns():
    separate = by_status(fc.compare(YEAR, married_scenarios(), married=True))[MARRIED_SEPARATE]
    me, partner = separate.returns
    # Me: 5000 + 20% x (155000 - 15000 - 50000) = 23000 federal; 5% x 150000 - 100 = 7400
    # state; 1.45% x 125000 + 2.35% x 30000 = 2517.50 Medicare (MFS's tier is 125000);
    # 6.2% x 150000 = 9300; 1% x 155000 = 1550.
    assert (me.person_id, me.name, me.total_tax) == (1, "Me", D("43767.50"))
    # Partner: 10% x 45000 = 4500; 5% x 55000 - 100 = 2650; 870; 3720; 600.
    assert (partner.person_id, partner.name, partner.total_tax) == (2, "Partner", D("12340.00"))
    assert separate.total_tax == me.total_tax + partner.total_tax == D("56107.50")
    assert separate.lines.federal == D("27500.00")


def test_the_single_reference_is_two_single_returns():
    single = by_status(fc.compare(YEAR, married_scenarios(), married=True))[SINGLE]
    # Me as above but under Single's 200000 Medicare tier: 1.45% x 155000 = 2247.50.
    assert [result.total_tax for result in single.returns] == [D("43497.50"), D("12340.00")]
    assert single.total_tax == D("55837.50")
    assert (single.role, single.deduction_rule) == (fc.ROLE_REFERENCE, fc.RULE_EACH_BEST)


def test_the_additional_medicare_tier_is_each_columns_own():
    """Spec §11.2: each column walks its own status' Medicare table over each return's
    combined wages. 215000 jointly is under MFJ's 250000; Me's 155000 alone is over MFS's
    125000 (2.35% on 30000) but under Single's 200000."""
    columns = by_status(fc.compare(YEAR, married_scenarios(), married=True))
    assert columns[MARRIED_JOINT].lines.medicare == D("3117.50")
    assert columns[MARRIED_SEPARATE].lines.medicare == D("3387.50")
    assert columns[SINGLE].lines.medicare == D("3117.50")


def test_payroll_lines_are_identical_in_every_column():
    columns = fc.compare(YEAR, married_scenarios(), married=True).scenarios
    assert {(column.lines.social_security, column.lines.disability) for column in columns} == {
        (D("13020.00"), D("2150.00"))
    }


def test_the_cheaper_option_is_recommended_and_differences_run_from_it():
    comparison = fc.compare(YEAR, married_scenarios(), married=True)
    assert comparison.recommended == MARRIED_JOINT
    assert [(column.filing_status, column.difference) for column in comparison.scenarios] == [
        (MARRIED_JOINT, D("0.00")),
        (MARRIED_SEPARATE, D("770.00")),
        (SINGLE, D("500.00")),
    ]


def test_separate_is_recommended_when_it_is_cheaper():
    cheap = TABLES | {
        MARRIED_SEPARATE: TABLES[MARRIED_SEPARATE] | {"federal": table(("0.05", "0"))}
    }
    comparison = fc.compare(YEAR, married_scenarios(tables=cheap), married=True)
    columns = by_status(comparison)
    # A 5% MFS federal: Me 7000 + 7400 + 2517.50 + 9300 + 1550; Partner 2250 + 2650 + 870 +
    # 3720 + 600.
    assert columns[MARRIED_SEPARATE].total_tax == D("37857.50")
    assert comparison.recommended == MARRIED_SEPARATE
    assert columns[MARRIED_SEPARATE].difference == D("0.00")
    assert columns[MARRIED_JOINT].difference == D("17480.00")
    assert columns[SINGLE].difference == D("17980.00")


def test_the_reference_is_never_recommended_even_when_cheapest():
    cheap = TABLES | {SINGLE: TABLES[SINGLE] | {"federal": table(("0.01", "0"))}}
    comparison = fc.compare(YEAR, married_scenarios(tables=cheap), married=True)
    single = by_status(comparison)[SINGLE]
    # A 1% Single federal: Me 1400 + 7400 + 2247.50 + 9300 + 1550; Partner 450 + 2650 + 870
    # + 3720 + 600.
    assert single.total_tax == D("30187.50")
    assert comparison.recommended == MARRIED_JOINT
    # What marrying costs this couple, read backwards: the reference is negative.
    assert single.difference == D("-25150.00")


def test_an_exact_tie_goes_to_mfj():
    flat = {
        "federal": table(("0.20", "0")),
        "state": table(("0.05", "0")),
        "medicare": table(("0.0145", "0")),
        "capital_gains": table(("0.15", "0")),
        "social_security": table(("0.062", "0")),
        "disability": table(("0.01", "0")),
    }
    tables = dict.fromkeys((SINGLE, MARRIED_JOINT, MARRIED_SEPARATE), flat)
    comparison = fc.compare(YEAR, married_scenarios(tables=tables), married=True)
    columns = by_status(comparison)
    # Flat rates, and MFJ's figures exactly twice MFS's: the two totals cannot differ.
    assert columns[MARRIED_JOINT].total_tax == columns[MARRIED_SEPARATE].total_tax
    assert columns[MARRIED_JOINT].total_tax == D("65647.50")
    assert comparison.recommended == MARRIED_JOINT
    assert columns[MARRIED_SEPARATE].difference == D("0.00")


def test_a_missing_status_table_leaves_the_column_without_totals():
    gap = TABLES | {
        MARRIED_SEPARATE: {k: v for k, v in TABLES[MARRIED_SEPARATE].items() if k != "federal"}
    }
    comparison = fc.compare(YEAR, married_scenarios(tables=gap), married=True)
    separate = by_status(comparison)[MARRIED_SEPARATE]
    assert separate.tables_missing == ["federal"]
    assert (separate.computable, separate.comparable) == (False, False)
    assert separate.total_tax is None and separate.lines is None and separate.returns == []
    assert separate.difference is None
    assert separate.deduction_rule == fc.RULE_BOTH_STANDARD
    # MFJ has nothing to be compared with: it still computes, but nothing is recommended.
    assert by_status(comparison)[MARRIED_JOINT].total_tax == D("55337.50")
    assert comparison.recommended is None
    assert [column.difference for column in comparison.scenarios] == [None, None, None]


def test_missing_figures_compute_but_never_decide():
    figures = FIGURES | {MARRIED_SEPARATE: {}}
    comparison = fc.compare(YEAR, married_scenarios(figures=figures), married=True)
    separate = by_status(comparison)[MARRIED_SEPARATE]
    assert separate.figures_missing == [
        "standard_deduction",
        "state_standard_deduction",
        "state_exemption_credits",
    ]
    assert (separate.computable, separate.comparable) == (True, False)
    # Nothing deducted anywhere: Me 26000 + 7750 + 2517.50 + 9300 + 1550; Partner 7000 +
    # 3000 + 870 + 3720 + 600.
    assert separate.total_tax == D("62307.50")
    assert tax_service.DEDUCTION_MISSING_WARNING.format(year=YEAR) in separate.warnings
    assert comparison.recommended is None
    assert [column.difference for column in comparison.scenarios] == [None, None, None]


def test_a_stored_zero_figure_is_present():
    zero = FIGURES[MARRIED_SEPARATE] | {"state_exemption_credits": D("0")}
    comparison = fc.compare(
        YEAR, married_scenarios(figures=FIGURES | {MARRIED_SEPARATE: zero}), married=True
    )
    separate = by_status(comparison)[MARRIED_SEPARATE]
    assert separate.figures_missing == []
    assert separate.comparable is True


def test_a_payroll_table_missing_under_the_years_status_is_zero_in_every_column():
    """The year is MFJ and MFJ has no Social Security table. MFS and Single DO have one,
    but payroll comes from the year's own status, so every column carries the same zero."""
    no_ss = TABLES | {
        MARRIED_JOINT: {k: v for k, v in TABLES[MARRIED_JOINT].items() if k != "social_security"}
    }
    comparison = fc.compare(YEAR, married_scenarios(tables=no_ss), married=True)
    assert fc.payroll_tables_missing(no_ss[MARRIED_JOINT]) == ["social_security"]
    assert {column.lines.social_security for column in comparison.scenarios} == {D("0.00")}
    # Every total above less its 13020 of Social Security.
    assert [column.total_tax for column in comparison.scenarios] == [
        D("42317.50"),
        D("43087.50"),
        D("42817.50"),
    ]
    assert all(column.computable and column.comparable for column in comparison.scenarios)
    warning = tax_service.JURISDICTION_WARN_MISSING.format(j="social_security", year=YEAR)
    # Raised by both separate returns, said once (spec §11.5).
    assert by_status(comparison)[MARRIED_SEPARATE].warnings.count(warning) == 1


def test_an_unmarried_year_is_single_alone():
    def single(tables):
        return fc.ScenarioFeed(
            SINGLE,
            fc.ROLE_OPTION,
            True,
            separate_feeds(FIGURES[SINGLE], people=COUPLE[:1]),
            tables,
            FIGURES[SINGLE],
        )

    comparison = fc.compare(YEAR, [single(TABLES[SINGLE])], married=False)
    assert comparison.recommended == SINGLE
    [only] = comparison.scenarios
    assert (only.total_tax, only.difference) == (D("43497.50"), D("0.00"))
    # Still Single when the column cannot run: it is the only status the year can file.
    stuck = fc.compare(YEAR, [single({})], married=False)
    assert stuck.recommended == SINGLE
    assert stuck.scenarios[0].difference is None


# --------------------------------------------------------------------------------------
# Married filing separately: deduction coupling and the capital-loss clamp
# --------------------------------------------------------------------------------------

# Flat rates and no wage base, so a deduction moves federal tax by exactly 20% of itself.
FLAT = {
    "federal": table(("0.20", "0")),
    "state": table(("0.05", "0")),
    "medicare": table(("0.0145", "0")),
    "capital_gains": table(("0.15", "0")),
    "social_security": table(("0.062", "0")),
    "disability": table(("0.01", "0")),
}
EARNER = {"annual_salary": D("132000"), "pay_periods": D("20")}  # 110000 of W-2 wages


def separate_only(household: dict[str, Decimal]) -> fc.ScenarioResult:
    """MFS alone over FLAT: EARNER with every household row, and PARTNER.

    Both standard: EARNER 20% x 95000 = 19000 + 5% x 105000 - 100 = 5150 + 1595 + 6820 +
    1100 = 33665; PARTNER 9000 + 2650 + 870 + 3720 + 600 = 16840; 50505 together.
    """
    returns = separate_feeds(
        FIGURES[MARRIED_SEPARATE], household, people=((1, "Me", EARNER), (2, "Partner", PARTNER))
    )
    scenario = fc.ScenarioFeed(
        MARRIED_SEPARATE, fc.ROLE_OPTION, True, returns, FLAT, FIGURES[MARRIED_SEPARATE]
    )
    [result] = fc.compare(YEAR, [scenario], married=True).scenarios
    return result


def test_coupling_itemizes_both_returns_when_that_is_cheaper():
    # 15000 + 25200 = 40200 itemized on Me's return saves 20% x 25200 = 5040 there; Partner,
    # forced to itemize their 0, pays 20% x 15000 = 3000 more. The pair saves 2040.
    result = separate_only({"itemized_salt": D("15000"), "itemized_donations": D("25200")})
    assert result.deduction_rule == fc.RULE_BOTH_ITEMIZED
    assert result.total_tax == D("48465.00")
    assert [(r.deduction_method, r.deduction_amount) for r in result.returns] == [
        ("itemized", D("40200.00")),
        ("itemized", D("0.00")),
    ]


def test_coupling_keeps_both_standard_when_itemizing_costs_more():
    # 10000 itemized: Me pays 20% x 5000 = 1000 more, Partner 3000 more.
    result = separate_only({"itemized_salt": D("10000")})
    assert result.deduction_rule == fc.RULE_BOTH_STANDARD
    assert result.total_tax == D("50505.00")
    assert [r.deduction_method for r in result.returns] == ["standard", "standard"]


def test_a_coupling_tie_keeps_standard():
    # 30000 itemized: Me saves 20% x 15000 = 3000, Partner pays exactly 3000 more.
    result = separate_only({"itemized_donations": D("30000")})
    assert result.deduction_rule == fc.RULE_BOTH_STANDARD
    assert result.total_tax == D("50505.00")


def test_the_single_reference_lets_each_return_take_its_own_best():
    # 21000 itemized on Me's return beats Single's 15000 standard; Partner has nothing to
    # itemize. Filed separately the pair is coupled instead: itemizing saves Me 20% x 6000
    # = 1200 but costs Partner 2500, so both take the standard deduction.
    household = {"itemized_salt": D("12000"), "itemized_donations": D("9000")}
    columns = by_status(fc.compare(YEAR, married_scenarios(household=household), married=True))
    single = columns[SINGLE]
    assert single.deduction_rule == fc.RULE_EACH_BEST
    assert [(r.deduction_method, r.deduction_amount) for r in single.returns] == [
        ("itemized", D("21000.00")),
        ("standard", D("15000.00")),
    ]
    assert single.total_tax == D("54637.50")
    separate = columns[MARRIED_SEPARATE]
    assert separate.deduction_rule == fc.RULE_BOTH_STANDARD
    assert [r.deduction_method for r in separate.returns] == ["standard", "standard"]


def test_the_capital_loss_clamp_is_mfs_only_and_says_so():
    loss = {"capital_loss_deductions": D("-2000")}
    columns = by_status(fc.compare(YEAR, married_scenarios(household=loss), married=True))
    separate = columns[MARRIED_SEPARATE]
    # Only 1500 of the 2000 is deductible on Me's separate return.
    assert separate.returns[0].agi == D("153500.00")
    assert separate.notes == ["Capital loss limited to $1,500 on Me’s separate return."]
    # Clamped, so the engine's over-the-cap warning has nothing left to say.
    assert not any("exceeds the statutory cap" in warning for warning in separate.warnings)
    # A joint return and a single one deduct all 2000 (their limit is 3000), with no note.
    assert columns[MARRIED_JOINT].returns[0].agi == D("213000.00")
    assert columns[SINGLE].returns[0].agi == D("153000.00")
    assert columns[MARRIED_JOINT].notes == columns[SINGLE].notes == []


@pytest.mark.parametrize("stored_loss", ["-1500", "-200", "800"])
def test_a_loss_within_the_limit_or_a_positive_value_is_left_alone(stored_loss):
    household = {"capital_loss_deductions": D(stored_loss)}
    columns = by_status(fc.compare(YEAR, married_scenarios(household=household), married=True))
    separate = columns[MARRIED_SEPARATE]
    assert separate.notes == []
    assert separate.returns[0].agi == D("155000") + D(stored_loss)


def test_the_clamp_note_without_a_name_says_your():
    inputs = merged(FIGURES[MARRIED_SEPARATE], ME, {"capital_loss_deductions": D("-2000")})
    scenario = fc.ScenarioFeed(
        MARRIED_SEPARATE,
        fc.ROLE_OPTION,
        True,
        [fc.ReturnFeed(None, None, inputs=inputs)],
        TABLES[MARRIED_SEPARATE],
        FIGURES[MARRIED_SEPARATE],
    )
    [result] = fc.compare(YEAR, [scenario], married=True).scenarios
    assert result.notes == ["Capital loss limited to $1,500 on your separate return."]


ME_120 = {"annual_salary": D("120000"), "pay_periods": D("24")}  # 120000 of W-2 wages
NO_WAGES = {"annual_salary": D("0"), "pay_periods": D("24")}
CREDITS_150 = {
    SINGLE: FIGURES[SINGLE] | {"state_exemption_credits": D("150")},
    MARRIED_SEPARATE: FIGURES[MARRIED_SEPARATE] | {"state_exemption_credits": D("150")},
    MARRIED_JOINT: FIGURES[MARRIED_JOINT] | {"state_exemption_credits": D("300")},
}


def test_a_separate_returns_state_tax_stops_at_zero():
    """Spec §11.2: the exemption credit is nonrefundable (Form 540: "If less than zero,
    enter -0-"), so a separate return cannot carry a negative state line into its column."""
    people = ((1, "Me", ME_120), (2, "Partner", NO_WAGES))
    scenarios = married_scenarios(figures=CREDITS_150, people=people)
    comparison = fc.compare(YEAR, scenarios, married=True)
    columns = by_status(comparison)
    # The engine leaves Partner's state line at its walk of 0 less the 150 credit.
    partner_feed = scenarios[1].returns[1]
    engine = tax_service.compute_breakdown(
        YEAR, partner_feed.inputs, scenarios[1].tables, filing_status=MARRIED_SEPARATE
    )
    assert (engine.state.tax, engine.totals.total_tax) == (D("-150"), D("-150"))
    notes = {
        MARRIED_SEPARATE: (
            "State exemption credits limited to the state tax on Partner’s separate return."
        ),
        # The reference files two SINGLE returns, so its note names a return, not a
        # separate one.
        SINGLE: "State exemption credits limited to the state tax on Partner’s return.",
    }
    for status in (MARRIED_SEPARATE, SINGLE):
        me, partner = columns[status].returns
        assert (partner.lines.state, partner.total_tax) == (D("0.00"), D("0.00"))
        # Me: 5000 + 20% x 55000 = 16000 federal; 5% x 115000 - 150 = 5600 state; 1740
        # Medicare; 7440 Social Security; 1200 disability.
        assert (me.lines.state, me.total_tax) == (D("5600.00"), D("31980.00"))
        # 150 above the engine's 31980 - 150.
        assert columns[status].total_tax == D("31980.00")
        assert columns[status].lines.state == D("5600.00")
        assert columns[status].notes == [notes[status]]
        assert tax_service.NEGATIVE_STATE_TAX_WARNING not in columns[status].warnings
    # The joint return's state line is positive, so the floor leaves it as the engine has it:
    # 9000 + (5% x 110000 - 300 = 5200) + 1740 + 7440 + 1200.
    joint = columns[MARRIED_JOINT]
    assert (joint.total_tax, joint.lines.state, joint.notes) == (D("24580.00"), D("5200.00"), [])
    assert comparison.recommended == MARRIED_JOINT
    assert columns[MARRIED_SEPARATE].difference == D("7400.00")


def test_the_floor_decides_a_near_tie_for_mfj():
    """Unfloored, MFS would win by 10; floored, it costs 40 more, so MFJ is recommended.

    Flat rates, and MFJ's figures twice MFS's but for a joint state standard deduction 1000
    short, which makes the joint state line 1% x 1000 = 10 dearer. Partner's 15000 uses the
    whole federal standard deduction, while its state line, 1% x 10000 - 150, is -50.
    """
    tables = {status: FLAT | {"state": table(("0.01", "0"))} for status in FIGURES}
    figures = CREDITS_150 | {
        MARRIED_JOINT: CREDITS_150[MARRIED_JOINT] | {"state_standard_deduction": D("9000")}
    }
    partner = {"annual_salary": D("15000"), "pay_periods": D("24")}
    people = ((1, "Me", ME_120), (2, "Partner", partner))
    scenarios = married_scenarios(tables=tables, figures=figures, people=people)
    comparison = fc.compare(YEAR, scenarios, married=True)
    columns = by_status(comparison)
    # MFJ: 20% x 105000 = 21000; 1% x 126000 - 300 = 960; 1957.50; 8370; 1350.
    assert columns[MARRIED_JOINT].total_tax == D("33637.50")
    # MFS: Me 21000 + 1000 + 1740 + 7440 + 1200 = 32380; Partner 0 + 0 (the engine's -50)
    # + 217.50 + 930 + 150 = 1297.50.
    assert [r.total_tax for r in columns[MARRIED_SEPARATE].returns] == [
        D("32380.00"),
        D("1297.50"),
    ]
    assert columns[MARRIED_SEPARATE].total_tax == D("33677.50")
    assert comparison.recommended == MARRIED_JOINT
    assert columns[MARRIED_SEPARATE].difference == D("40.00")
    assert columns[SINGLE].difference == D("40.00")


# --------------------------------------------------------------------------------------
# The router's assembly: `_comparison_scenarios` over in-memory rows, no database
# --------------------------------------------------------------------------------------

ROSTER = [Person(id=1, name="Me", is_primary=True), Person(id=2, name="Partner", is_primary=False)]


def salary_rows(person_id: int | None, salary: str, checks: str = "20") -> list:
    return [stored("annual_salary", salary, person_id), stored("pay_periods", checks, person_id)]


ROWS = [*salary_rows(1, "248000", checks="15"), *salary_rows(2, "72000")]


def every_status(person_tables=None, overrides=None) -> dict[str, taxes_api.StatusTables]:
    """Every status' (defaults, per-person tables) — `_engine_tables_by_status`' shape."""
    person_tables = person_tables or {}
    overrides = overrides or {}
    return {
        status: (TABLES[status] | overrides.get(status, {}), person_tables.get(status, {}))
        for status in TABLES
    }


def assembled(
    rows=ROWS,
    roster=ROSTER,
    year_status=MARRIED_JOINT,
    married=True,
    tables=None,
    figures=FIGURES,
) -> list[fc.ScenarioFeed]:
    return taxes_api._comparison_scenarios(
        YEAR, year_status, married, roster, rows, tables or every_status(), figures
    )


def test_each_column_walks_its_own_status_tables_and_figures():
    scenarios = assembled()
    assert [(s.filing_status, s.role, s.is_current) for s in scenarios] == [
        (MARRIED_JOINT, fc.ROLE_OPTION, True),
        (MARRIED_SEPARATE, fc.ROLE_OPTION, False),
        (SINGLE, fc.ROLE_REFERENCE, False),
    ]
    for scenario in scenarios:
        assert scenario.tables["federal"] == TABLES[scenario.filing_status]["federal"]
        assert scenario.figures == FIGURES[scenario.filing_status]
        standard = FIGURES[scenario.filing_status]["standard_deduction"]
        # Every return carries its column's figures: each has its own standard deduction.
        assert all(feed.inputs["standard_deduction"] == standard for feed in scenario.returns)


def test_household_and_null_rows_ride_on_the_primarys_separate_return():
    rows = [*ROWS, stored("interest_standard", "2000"), stored("w2_other", "500")]
    columns = {scenario.filing_status: scenario for scenario in assembled(rows=rows)}
    for status in (MARRIED_SEPARATE, SINGLE):
        me, partner = columns[status].returns
        assert (me.person_id, me.name, partner.person_id, partner.name) == (1, "Me", 2, "Partner")
        assert me.inputs["interest_total"] == D("2000")
        assert me.inputs["other_w2_income"] == D("500")
        assert "interest_standard" not in partner.inputs
        assert partner.inputs["other_w2_income"] == 0
    [joint] = columns[MARRIED_JOINT].returns
    assert joint.inputs["interest_total"] == D("2000")
    assert joint.inputs["other_w2_income"] == D("500")


def test_payroll_comes_from_the_years_own_status_person_tables_included():
    """The year is MFJ, so every column walks MFJ's payroll tables. Me has an own MFJ
    disability table (1.3%); Partner's own SINGLE table (2%) and MFS's default (3%) are
    never read — Partner walks the MFJ default 1%, never Me's schedule."""
    tables = every_status(
        person_tables={
            MARRIED_JOINT: {1: {"disability": table(("0.013", "0"))}},
            SINGLE: {2: {"disability": table(("0.02", "0"))}},
        },
        overrides={MARRIED_SEPARATE: {"disability": table(("0.03", "0"))}},
    )
    columns = by_status(fc.compare(YEAR, assembled(tables=tables), married=True))
    # 1.3% x 155000 = 2015 for Me and 1% x 60000 = 600 for Partner, in every column.
    assert {column.lines.disability for column in columns.values()} == {D("2615.00")}
    for status in (MARRIED_SEPARATE, SINGLE):
        assert [r.lines.disability for r in columns[status].returns] == [
            D("2015.00"),
            D("600.00"),
        ]


def test_a_roster_of_three_files_three_separate_returns():
    third = Person(id=3, name="Third", is_primary=False)
    rows = [*ROWS, *salary_rows(3, "24000", checks="24")]
    columns = {s.filing_status: s for s in assembled(rows=rows, roster=[*ROSTER, third])}
    for status in (MARRIED_SEPARATE, SINGLE):
        returns = columns[status].returns
        assert [(r.person_id, r.name) for r in returns] == [(1, "Me"), (2, "Partner"), (3, "Third")]
        assert [r.inputs["latest_w2_income"] for r in returns] == [
            D("155000"),
            D("60000"),
            D("24000"),
        ]
    # The joint return is the whole roster, as the Summary's MFJ year is.
    [joint] = columns[MARRIED_JOINT].returns
    assert joint.inputs["latest_w2_income"] == D("239000")
    assert len(joint.earners) == 3


def test_a_roster_of_one_files_one_return_in_every_column():
    scenarios = assembled(rows=salary_rows(1, "248000", checks="15"), roster=ROSTER[:1])
    assert [len(scenario.returns) for scenario in scenarios] == [1, 1, 1]
    assert [scenario.returns[0].person_id for scenario in scenarios] == [None, 1, 1]


def test_a_database_without_a_roster_is_one_unnamed_return():
    rows = [*salary_rows(None, "248000", checks="15"), stored("interest_standard", "2000")]
    for scenario in assembled(rows=rows, roster=[]):
        [only] = scenario.returns
        assert (only.person_id, only.name) == (None, None)
        assert only.inputs["latest_w2_income"] == D("155000")
        assert only.inputs["interest_total"] == D("2000")


def test_the_joint_return_is_the_summarys_feed_on_an_mfj_year():
    tables = every_status(person_tables={MARRIED_JOINT: {2: {"disability": table(("0.013", "0"))}}})
    joint = assembled(tables=tables)[0]
    defaults, person_tables = tables[MARRIED_JOINT]
    summary = taxes_api._engine_feed_from_rows(
        YEAR,
        MARRIED_JOINT,
        ROSTER,
        ROWS,
        defaults,
        person_tables,
        figures=FIGURES[MARRIED_JOINT],
    )
    [only] = joint.returns
    assert only.inputs == summary.inputs
    assert only.earners == summary.earners
    # `EarnerWages` equality skips the tables, so they are compared on their own.
    assert [e.payroll_tables for e in only.earners] == [e.payroll_tables for e in summary.earners]


def test_an_unmarried_year_is_the_summarys_single_return():
    tables = every_status()
    [single] = assembled(year_status=SINGLE, married=False, tables=tables)
    defaults, person_tables = tables[SINGLE]
    summary = taxes_api._engine_feed_from_rows(
        YEAR, SINGLE, ROSTER, ROWS, defaults, person_tables, figures=FIGURES[SINGLE]
    )
    assert (single.filing_status, single.role, single.is_current) == (SINGLE, fc.ROLE_OPTION, True)
    [only] = single.returns
    assert (only.person_id, only.name) == (1, "Me")
    assert (only.inputs, only.earners) == (summary.inputs, summary.earners)
    # Partner's rows are not on an unmarried year's return.
    assert only.inputs["latest_w2_income"] == D("155000")


def test_a_spouses_separate_return_names_only_the_spouses_own_gaps():
    """Spec §11.2: the household's rows ride on the primary's return by design, so the
    spouse's separate return is not "missing" them. It names Partner's own gaps alone, on
    hand-built feeds and through the router's assembly, and no figure moves."""
    partners = tax_service.MISSING_INPUTS_WARNING.format(
        keys=(
            "other_w2_income, trad_401k_contributions, hsa_contributions, "
            "hsa_contributions_employer, other_pretax_deductions"
        )
    )
    for scenarios in (married_scenarios(), assembled()):
        columns = by_status(fc.compare(YEAR, scenarios, married=True))
        for status in (MARRIED_SEPARATE, SINGLE):
            assert partners in columns[status].warnings, status
        # The totals every other test pins.
        assert [column.total_tax for column in columns.values()] == [
            D("55337.50"),
            D("56107.50"),
            D("55837.50"),
        ]


# --------------------------------------------------------------------------------------
# The state line's floor, in every column (spec §11.2)
# --------------------------------------------------------------------------------------

JOINT_FLOOR_NOTE = "State exemption credits limited to the state tax on the joint return."


def floor_note(whose: str, separate: bool) -> str:
    kind = "separate return" if separate else "return"
    return f"State exemption credits limited to the state tax on {whose} {kind}."


def test_every_columns_state_line_stops_at_zero():
    """The exemption credits are nonrefundable in every column, MFJ's included. A married
    year with its tables and figures and not one input row: the engine prices every return
    at minus its credit, the comparison every column at 0.00 — an exact tie, so MFJ, and
    no phantom saving of an unusable 300 credit."""
    scenarios = assembled(rows=[], figures=CREDITS_150)
    comparison = fc.compare(YEAR, scenarios, married=True)
    columns = by_status(comparison)
    [joint_return] = scenarios[0].returns
    engine = tax_service.compute_breakdown(
        YEAR,
        joint_return.inputs,
        scenarios[0].tables,
        filing_status=MARRIED_JOINT,
        earners=joint_return.earners,
    )
    assert (engine.state.tax, engine.totals.total_tax) == (D("-300"), D("-300"))
    assert tax_service.NEGATIVE_STATE_TAX_WARNING in engine.warnings
    for column in columns.values():
        assert (column.total_tax, column.lines.state) == (D("0.00"), D("0.00"))
        assert [(r.total_tax, r.lines.state) for r in column.returns] == [
            (D("0.00"), D("0.00"))
        ] * len(column.returns)
        assert tax_service.NEGATIVE_STATE_TAX_WARNING not in column.warnings
    # Each return carries its note, naming the return the credit could not be used on.
    assert columns[MARRIED_JOINT].notes == [JOINT_FLOOR_NOTE]
    assert columns[MARRIED_SEPARATE].notes == [
        floor_note("Me’s", separate=True),
        floor_note("Partner’s", separate=True),
    ]
    assert columns[SINGLE].notes == [
        floor_note("Me’s", separate=False),
        floor_note("Partner’s", separate=False),
    ]
    assert comparison.recommended == MARRIED_JOINT
    assert [column.difference for column in comparison.scenarios] == [D("0.00")] * 3


def test_an_unmarried_years_single_state_line_stops_at_zero():
    """An unmarried year's Single return is floored too, with the note a Single return
    reads. 6000 of wages: 5% x (6000 - 5000) - 150 = -100 of state tax in the engine, so
    the column carries the 100 of unusable credit back: 87 Medicare + 372 Social Security
    + 60 disability, and no federal tax under the 15000 standard deduction."""
    [single] = assembled(
        rows=salary_rows(1, "6000", checks="24"),
        year_status=SINGLE,
        married=False,
        figures=CREDITS_150,
    )
    [feed] = single.returns
    engine = tax_service.compute_breakdown(
        YEAR, feed.inputs, single.tables, filing_status=SINGLE, earners=feed.earners
    )
    # The engine — and so the Summary — still goes negative, and says so.
    assert (engine.state.tax, engine.totals.total_tax) == (D("-100"), D("419"))
    assert tax_service.NEGATIVE_STATE_TAX_WARNING in engine.warnings
    comparison = fc.compare(YEAR, [single], married=False)
    [column] = comparison.scenarios
    assert (column.total_tax, column.lines.state) == (D("519.00"), D("0.00"))
    assert column.notes == [floor_note("Me’s", separate=False)]
    assert tax_service.NEGATIVE_STATE_TAX_WARNING not in column.warnings
    assert (comparison.recommended, column.difference) == (SINGLE, D("0.00"))


def test_a_positive_state_line_leaves_mfj_and_an_unmarried_single_as_the_engine_has_them():
    """The floor moves nothing that is not negative: with a positive state line, MFJ and
    an unmarried year's Single are still the engine's return — and so the Summary's — to
    the cent on the total and all seven lines, with the engine's warnings and no note."""
    for scenarios, married in (
        (assembled(), True),
        (assembled(year_status=SINGLE, married=False), False),
    ):
        own = scenarios[0]
        [feed] = own.returns
        engine = tax_service.compute_breakdown(
            YEAR, feed.inputs, own.tables, filing_status=own.filing_status, earners=feed.earners
        )
        assert engine.state.tax > 0
        column = fc.compare(YEAR, scenarios, married=married).scenarios[0]
        assert column.filing_status == own.filing_status
        assert column.total_tax == fc.cents(engine.totals.total_tax)
        for line in fc.LINE_NAMES:
            assert getattr(column.lines, line) == fc.cents(getattr(engine, line).tax), line
        assert (column.notes, column.warnings) == ([], list(engine.warnings))


# --------------------------------------------------------------------------------------
# The MFS SALT phase-down deciding the recommendation (spec §7.3)
# --------------------------------------------------------------------------------------


def test_the_mfs_salt_phase_down_decides_the_recommendation():
    """Two 300000 earners with 40000 of household SALT and 30000 of gifts, at flat rates,
    through the router's assembly. Me's separate MAGI of 300000 is 47500 past 2026's halved
    252500 threshold, so the FULL 40400 cap sheds 30% of that and the return keeps half of
    the rest: ½ x (40400 - 14250) = 13075 of SALT. That decides it for MFS. Under the old
    order — half the cap phased down first, to 5950 — MFS came to 278617.50 and MFJ won.

    Payroll per earner, in every column: 1.45% x 300000 = 4350 Medicare, 6.2% = 18600 Social
    Security, 1% = 3000 disability. State per Single-sized return: 5% x (300000 - 5000) - 100
    = 14650; every state line is positive, so the floor has nothing to do.
    """
    flat = {
        "federal": table(("0.35", "0")),
        "state": table(("0.05", "0")),
        "medicare": table(("0.0145", "0")),
        "capital_gains": table(("0.15", "0")),
        "social_security": table(("0.062", "0")),
        "disability": table(("0.01", "0")),
    }
    apart = {
        "standard_deduction": D("16100"),
        "state_standard_deduction": D("5000"),
        "state_exemption_credits": D("100"),
    }
    joint = {key: 2 * value for key, value in apart.items()}
    figures = {SINGLE: apart, MARRIED_JOINT: joint, MARRIED_SEPARATE: apart}
    rows = [
        *salary_rows(1, "300000", checks="24"),
        *salary_rows(2, "300000", checks="24"),
        stored("itemized_salt", "40000"),
        stored("itemized_donations", "30000"),
    ]
    tables = {status: (flat, {}) for status in figures}
    comparison = fc.compare(
        YEAR, assembled(rows=rows, tables=tables, figures=figures), married=True
    )
    columns = by_status(comparison)

    # MFS, both itemizing: Me 35% x (300000 - 43075) = 89923.75 federal, Partner 35% x
    # 300000 = 105000 — 194923.75 against both-standard's 2 x 35% x 283900 = 198730.
    separate = columns[MARRIED_SEPARATE]
    assert comparison.recommended == MARRIED_SEPARATE
    assert (separate.total_tax, separate.difference) == (D("276123.75"), D("0.00"))
    assert separate.deduction_rule == fc.RULE_BOTH_ITEMIZED
    assert [
        (r.name, r.deduction_method, r.deduction_amount, r.total_tax) for r in separate.returns
    ] == [
        # 89923.75 + 14650 + 4350 + 18600 + 3000.
        ("Me", "itemized", D("43075.00"), D("130523.75")),
        # 105000 + 14650 + 4350 + 18600 + 3000.
        ("Partner", "itemized", D("0.00"), D("145600.00")),
    ]
    # MFJ: MAGI 600000 is 95000 past 505000, so SALT keeps 40400 - 28500 = 11900; 41900
    # itemized beats 32200. 35% x 558100 = 195335; 5% x 590000 - 200 = 29300; 8700 Medicare;
    # 37200 Social Security; 6000 disability.
    [joint_return] = columns[MARRIED_JOINT].returns
    assert (joint_return.deduction_method, joint_return.deduction_amount) == (
        "itemized",
        D("41900.00"),
    )
    assert (columns[MARRIED_JOINT].total_tax, columns[MARRIED_JOINT].difference) == (
        D("276535.00"),
        D("411.25"),
    )
    # Two Single returns: Me's 300000 is under Single's 505000, so all 40000 of SALT counts,
    # 70000 itemized: 35% x 230000 = 80500 -> 121100; Partner 35% x 283900 = 99365 -> 139965.
    # Cheaper than either legal option, and never recommended: a negative difference.
    single = columns[SINGLE]
    assert [(r.deduction_method, r.deduction_amount) for r in single.returns] == [
        ("itemized", D("70000.00")),
        ("standard", D("16100.00")),
    ]
    assert (single.total_tax, single.difference) == (D("261065.00"), D("-15058.75"))
    assert all(column.notes == [] for column in columns.values())
