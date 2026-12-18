"""What each external account fills and which accounts follow a rule (2026-12-17 account
connections spec §10.3, §14 "API"). Each refusal has its own sentence: the Settings card shows
it as is. Invented names and figures only."""

from decimal import Decimal

import pytest
from sqlalchemy import select

from app.models import AccountRule, ConnectionAccount, ConnectionSplitMember
from app.services.connections import mapping
from app.services.connections.mapping import NotFound, Refused
from tests.connections_factories import account, external, login


async def members_of(db, row_id: int) -> list[tuple[int, str]]:
    rows = await db.execute(
        select(ConnectionSplitMember.account_id, ConnectionSplitMember.kind)
        .where(ConnectionSplitMember.connection_account_id == row_id)
        .order_by(ConnectionSplitMember.account_id)
    )
    return list(rows.tuples().all())


async def fresh(db, row_id: int) -> ConnectionAccount:
    return await db.get(ConnectionAccount, row_id, populate_existing=True)


@pytest.fixture
async def book(db):
    """A login with two external accounts, and the dashboard accounts they may fill."""
    checking = await account(db, "Everyday Checking", sort_order=1)
    card = await account(db, "Rewards Card", group="credit", sort_order=2)
    plan = await account(db, "Example Plan", group="retirement", sort_order=3)
    pre_tax = await account(
        db, "Plan Pre-tax", group="retirement", sort_order=4, is_component=True, parent=plan
    )
    roth = await account(
        db, "Plan Roth", group="retirement", sort_order=5, is_component=True, parent=plan
    )
    match = await account(
        db, "Plan Match", group="retirement", sort_order=6, is_component=True, parent=plan
    )
    closed = await account(db, "Old Savings", sort_order=7, is_active=False)
    bank = await login(db, "item-1")
    ext_checking = await external(db, bank, "a-1")
    ext_card = await external(db, bank, "c-1", kind="credit", name="Rewards Card")
    ext_plan = await external(db, bank, "p-1", kind="investment", name="Example Plan")
    await db.commit()
    return {
        "checking": checking,
        "card": card,
        "plan": plan,
        "pre_tax": pre_tax,
        "roth": roth,
        "match": match,
        "closed": closed,
        "login": bank,
        "ext_checking": ext_checking,
        "ext_card": ext_card,
        "ext_plan": ext_plan,
    }


async def refused(coroutine) -> str:
    with pytest.raises(Refused) as caught:
        await coroutine
    return caught.value.message


# --- direct --------------------------------------------------------------------------------


async def test_direct_points_the_external_account_at_one_dashboard_account(db, book):
    row = await mapping.set_mapping(
        db, book["ext_checking"].id, mode="direct", account_id=book["checking"].id
    )
    await db.commit()
    row = await fresh(db, row.id)
    assert (row.mapping_mode, row.account_id, row.invert_sign) == (
        "direct",
        book["checking"].id,
        False,
    )


async def test_an_omitted_invert_sign_keeps_the_stored_flag_and_a_given_one_is_saved(db, book):
    card = book["ext_card"]
    assert card.invert_sign is True  # a credit account's default
    await mapping.set_mapping(db, card.id, mode="direct", account_id=book["card"].id)
    assert (await fresh(db, card.id)).invert_sign is True
    await mapping.set_mapping(
        db, card.id, mode="direct", account_id=book["card"].id, invert_sign=False
    )
    assert (await fresh(db, card.id)).invert_sign is False
    await mapping.set_mapping(db, card.id, mode="direct", account_id=book["card"].id)
    assert (await fresh(db, card.id)).invert_sign is False


async def test_several_external_accounts_may_fill_one_dashboard_account(db, book):
    await mapping.set_mapping(
        db, book["ext_checking"].id, mode="direct", account_id=book["checking"].id
    )
    await mapping.set_mapping(
        db, book["ext_card"].id, mode="direct", account_id=book["checking"].id
    )
    await db.commit()
    targets = (
        await db.execute(
            select(ConnectionAccount.account_id).where(ConnectionAccount.mapping_mode == "direct")
        )
    ).scalars()
    assert list(targets) == [book["checking"].id, book["checking"].id]


async def test_an_unknown_external_account_is_not_found(db, book):
    with pytest.raises(NotFound):
        await mapping.set_mapping(db, 9999, mode="ignored")


async def test_direct_needs_an_account(db, book):
    message = await refused(mapping.set_mapping(db, book["ext_checking"].id, mode="direct"))
    assert message == "Choose the dashboard account this account fills."


async def test_an_unknown_dashboard_account_is_refused(db, book):
    message = await refused(
        mapping.set_mapping(db, book["ext_checking"].id, mode="direct", account_id=9999)
    )
    assert message == "There is no dashboard account 9999."


async def test_an_inactive_dashboard_account_is_refused(db, book):
    message = await refused(
        mapping.set_mapping(
            db, book["ext_checking"].id, mode="direct", account_id=book["closed"].id
        )
    )
    assert message == "Old Savings is inactive: reactivate it first, or choose another account."


async def test_a_derived_parent_is_refused(db, book):
    message = await refused(
        mapping.set_mapping(db, book["ext_plan"].id, mode="direct", account_id=book["plan"].id)
    )
    assert message == "Example Plan is the sum of its components: link the components instead."


async def test_a_parent_whose_components_are_all_retired_can_be_linked(db, book):
    for name in ("pre_tax", "roth", "match"):
        book[name].is_active = False
    await db.commit()

    await mapping.set_mapping(db, book["ext_plan"].id, mode="direct", account_id=book["plan"].id)
    row = await fresh(db, book["ext_plan"].id)
    assert (row.mapping_mode, row.account_id) == ("direct", book["plan"].id)


async def test_a_parent_with_one_live_component_is_still_refused(db, book):
    for name in ("pre_tax", "roth"):
        book[name].is_active = False
    await db.commit()

    message = await refused(
        mapping.set_mapping(db, book["ext_plan"].id, mode="direct", account_id=book["plan"].id)
    )
    assert message == "Example Plan is the sum of its components: link the components instead."


async def test_direct_onto_a_member_of_a_split_is_refused(db, book):
    await mapping.set_mapping(
        db,
        book["ext_plan"].id,
        mode="split",
        members=[(book["pre_tax"].id, "pre_tax"), (book["match"].id, "employer_match")],
    )
    message = await refused(
        mapping.set_mapping(
            db, book["ext_checking"].id, mode="direct", account_id=book["pre_tax"].id
        )
    )
    assert message == (
        "Plan Pre-tax is part of a split: an account filled by a split cannot also be filled "
        "directly."
    )


async def test_an_external_account_of_a_removed_login_is_refused(db, book):
    book["login"].status = "removed"
    await db.commit()
    message = await refused(mapping.set_mapping(db, book["ext_checking"].id, mode="ignored"))
    assert message == "This account belongs to a removed login."


async def test_an_unknown_mode_is_refused(db, book):
    message = await refused(mapping.set_mapping(db, book["ext_checking"].id, mode="mirror"))
    assert message == ("Unknown mapping 'mirror': choose direct, split, ignored or unmapped.")


# --- split ---------------------------------------------------------------------------------


async def test_a_split_stores_its_members_and_no_direct_account(db, book):
    row = await mapping.set_mapping(
        db,
        book["ext_plan"].id,
        mode="split",
        members=[(book["roth"].id, "roth"), (book["pre_tax"].id, "pre_tax")],
        invert_sign=False,
    )
    await db.commit()
    row = await fresh(db, row.id)
    assert (row.mapping_mode, row.account_id) == ("split", None)
    assert await members_of(db, row.id) == [
        (book["pre_tax"].id, "pre_tax"),
        (book["roth"].id, "roth"),
    ]


async def test_a_split_saved_again_replaces_its_members(db, book):
    plan = book["ext_plan"].id
    await mapping.set_mapping(
        db, plan, mode="split", members=[(book["pre_tax"].id, "pre_tax"), (book["roth"].id, "roth")]
    )
    await mapping.set_mapping(
        db,
        plan,
        mode="split",
        members=[(book["pre_tax"].id, "pre_tax"), (book["match"].id, "employer_match")],
    )
    await db.commit()
    assert await members_of(db, plan) == [
        (book["pre_tax"].id, "pre_tax"),
        (book["match"].id, "employer_match"),
    ]


async def test_a_split_needs_two_members(db, book):
    message = await refused(
        mapping.set_mapping(
            db, book["ext_plan"].id, mode="split", members=[(book["pre_tax"].id, "pre_tax")]
        )
    )
    assert message == "A split needs at least two accounts."


async def test_a_split_names_each_member_once(db, book):
    message = await refused(
        mapping.set_mapping(
            db,
            book["ext_plan"].id,
            mode="split",
            members=[(book["pre_tax"].id, "pre_tax"), (book["pre_tax"].id, "roth")],
        )
    )
    assert message == "Plan Pre-tax is named twice in the split."


async def test_a_split_member_kind_must_be_known(db, book):
    message = await refused(
        mapping.set_mapping(
            db,
            book["ext_plan"].id,
            mode="split",
            members=[(book["pre_tax"].id, "pre_tax"), (book["roth"].id, "bonus")],
        )
    )
    assert message == (
        "Unknown kind 'bonus': choose pre_tax, roth, after_tax, employer_match or none."
    )


async def test_a_split_member_that_is_already_a_direct_target_is_refused(db, book):
    await mapping.set_mapping(
        db, book["ext_checking"].id, mode="direct", account_id=book["roth"].id
    )
    message = await refused(
        mapping.set_mapping(
            db,
            book["ext_plan"].id,
            mode="split",
            members=[(book["pre_tax"].id, "pre_tax"), (book["roth"].id, "roth")],
        )
    )
    assert message == "Plan Roth is already filled directly by a linked account."


async def test_a_split_member_of_another_split_is_refused(db, book):
    await mapping.set_mapping(
        db,
        book["ext_plan"].id,
        mode="split",
        members=[(book["pre_tax"].id, "pre_tax"), (book["roth"].id, "roth")],
    )
    message = await refused(
        mapping.set_mapping(
            db,
            book["ext_checking"].id,
            mode="split",
            members=[(book["roth"].id, "roth"), (book["match"].id, "employer_match")],
        )
    )
    assert message == "Plan Roth is already part of another split."


async def test_split_members_are_checked_like_direct_targets(db, book):
    assert (
        await refused(
            mapping.set_mapping(
                db,
                book["ext_plan"].id,
                mode="split",
                members=[(book["pre_tax"].id, "pre_tax"), (9999, "roth")],
            )
        )
        == "There is no dashboard account 9999."
    )
    assert (
        await refused(
            mapping.set_mapping(
                db,
                book["ext_plan"].id,
                mode="split",
                members=[(book["pre_tax"].id, "pre_tax"), (book["plan"].id, "roth")],
            )
        )
        == "Example Plan is the sum of its components: link the components instead."
    )


# --- changing mode -------------------------------------------------------------------------


async def test_changing_mode_clears_what_the_old_mode_held(db, book):
    plan = book["ext_plan"].id
    await mapping.set_mapping(
        db, plan, mode="split", members=[(book["pre_tax"].id, "pre_tax"), (book["roth"].id, "roth")]
    )
    # Its own split's member may become its direct target: the old split goes with the change.
    await mapping.set_mapping(db, plan, mode="direct", account_id=book["pre_tax"].id)
    assert await members_of(db, plan) == []
    assert (await fresh(db, plan)).account_id == book["pre_tax"].id
    await mapping.set_mapping(db, plan, mode="ignored")
    row = await fresh(db, plan)
    assert (row.mapping_mode, row.account_id) == ("ignored", None)
    await mapping.set_mapping(
        db, plan, mode="split", members=[(book["pre_tax"].id, "pre_tax"), (book["roth"].id, "roth")]
    )
    await mapping.set_mapping(db, plan, mode="unmapped")
    await db.commit()
    assert await members_of(db, plan) == []
    assert (await fresh(db, plan)).mapping_mode == "unmapped"


# --- rules ---------------------------------------------------------------------------------


async def test_a_carry_forward_rule_has_no_amount(db, book):
    rule = await mapping.set_rule(db, book["checking"].id, kind="carry_forward", amount=None)
    await db.commit()
    assert (rule.account_id, rule.kind, rule.amount) == (book["checking"].id, "carry_forward", None)


async def test_a_monthly_step_keeps_its_signed_amount_in_cents_and_replaces_a_rule(db, book):
    await mapping.set_rule(db, book["card"].id, kind="carry_forward", amount=None)
    rule = await mapping.set_rule(
        db, book["card"].id, kind="monthly_step", amount=Decimal("-50.004")
    )
    await db.commit()
    stored = await db.get(AccountRule, book["card"].id, populate_existing=True)
    assert (rule.kind, stored.kind, stored.amount) == (
        "monthly_step",
        "monthly_step",
        Decimal("-50.00"),
    )


@pytest.mark.parametrize(
    ("kind", "amount", "sentence"),
    [
        ("monthly_step", None, "A monthly change needs an amount."),
        (
            "monthly_step",
            Decimal("0.001"),
            "A monthly change of zero is no change: use Stays the same.",
        ),
        ("carry_forward", Decimal("10"), "Stays the same takes no amount."),
        ("doubling", None, "Unknown rule 'doubling': choose carry_forward or monthly_step."),
        ("monthly_step", Decimal("1e15"), "The amount is too large."),
    ],
)
async def test_a_rule_is_refused_with_its_sentence(db, book, kind, amount, sentence):
    assert (
        await refused(mapping.set_rule(db, book["card"].id, kind=kind, amount=amount)) == sentence
    )


async def test_a_rule_needs_an_account_that_is_not_a_derived_parent(db, book):
    assert (
        await refused(mapping.set_rule(db, 9999, kind="carry_forward", amount=None))
        == "There is no dashboard account 9999."
    )
    assert (
        await refused(mapping.set_rule(db, book["plan"].id, kind="carry_forward", amount=None))
        == "Example Plan is the sum of its components: link the components instead."
    )
    assert (
        await refused(mapping.set_rule(db, book["closed"].id, kind="carry_forward", amount=None))
        == "Old Savings is inactive: reactivate it first, or choose another account."
    )


async def test_deleting_a_rule_also_succeeds_when_none_exists(db, book):
    await mapping.set_rule(db, book["card"].id, kind="carry_forward", amount=None)
    await mapping.delete_rule(db, book["card"].id)
    await mapping.delete_rule(db, book["card"].id)
    await db.commit()
    assert await db.get(AccountRule, book["card"].id, populate_existing=True) is None


# -- A split by ESPP shares (§8.5) ---------------------------------------------------------


@pytest.fixture
async def stock_plan(db):
    """A brokerage login listing one stock plan account, the two rows it fills, and the
    employer's ticker."""
    from app.models import AppSetting

    espp = await account(db, "Purchase Plan Shares", group="taxable", sort_order=20)
    awards = await account(db, "Award Shares", group="taxable", sort_order=21)
    spare = await account(db, "Spare Brokerage", group="taxable", sort_order=22)
    brokerage = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    ext = await external(db, brokerage, "st-1", kind="investment", name="Stock Plan")
    db.add(AppSetting(key="espp_ticker", value={"value": "ACME"}))
    await db.commit()
    return {"espp": espp, "awards": awards, "spare": spare, "login": brokerage, "ext": ext}


async def test_a_split_by_shares_stores_one_espp_member_and_one_rest_member(db, stock_plan):
    b = stock_plan
    row = await mapping.set_mapping(
        db, b["ext"].id, mode="split", members=[(b["awards"].id, "rest"), (b["espp"].id, "espp")]
    )
    await db.commit()
    assert (row.mapping_mode, row.account_id) == ("split", None)
    assert await members_of(db, b["ext"].id) == sorted(
        [(b["espp"].id, "espp"), (b["awards"].id, "rest")]
    )


@pytest.mark.parametrize(
    "kinds",
    [
        ("espp", "espp"),
        ("rest", "rest"),
        ("espp", "none"),
        ("rest", "pre_tax"),
        ("espp", "rest", "rest"),
        ("espp", "rest", "none"),
    ],
)
async def test_a_split_by_shares_is_exactly_one_of_each_and_nothing_else(db, stock_plan, kinds):
    b = stock_plan
    targets = [b["espp"].id, b["awards"].id, b["spare"].id]
    with pytest.raises(Refused) as caught:
        await mapping.set_mapping(
            db, b["ext"].id, mode="split", members=list(zip(targets, kinds, strict=False))
        )
    assert caught.value.message == (
        "A split by ESPP shares takes two accounts: one for the ESPP shares and one for "
        "everything else."
    )
    assert await members_of(db, b["ext"].id) == []


async def test_only_a_brokerage_login_can_be_split_by_shares(db, book, stock_plan):
    # A Plaid login reports a total and no share count.
    with pytest.raises(Refused) as caught:
        await mapping.set_mapping(
            db,
            book["ext_plan"].id,
            mode="split",
            members=[(stock_plan["espp"].id, "espp"), (stock_plan["awards"].id, "rest")],
        )
    assert caught.value.message == (
        "Only a brokerage login reports its shares: Example Plan cannot be split by ESPP shares."
    )


async def test_only_one_account_can_be_split_by_shares(db, stock_plan):
    # The lots are one list: two accounts dividing by it would each claim every lot.
    b = stock_plan
    second = await external(db, b["login"], "st-2", kind="investment", name="Second Plan")
    other = await account(db, "Other Shares", group="taxable", sort_order=23)
    await mapping.set_mapping(
        db, b["ext"].id, mode="split", members=[(b["espp"].id, "espp"), (b["awards"].id, "rest")]
    )
    await db.commit()
    with pytest.raises(Refused) as caught:
        await mapping.set_mapping(
            db, second.id, mode="split", members=[(b["spare"].id, "espp"), (other.id, "rest")]
        )
    assert caught.value.message == (
        "Stock Plan is already split by ESPP shares: your lots can be counted against one "
        "account only."
    )
    assert await members_of(db, second.id) == []
    # Saving the first one again is not a second split, and once it is let go the other may be.
    await mapping.set_mapping(
        db, b["ext"].id, mode="split", members=[(b["awards"].id, "espp"), (b["espp"].id, "rest")]
    )
    await mapping.set_mapping(db, b["ext"].id, mode="unmapped")
    await db.commit()
    await mapping.set_mapping(
        db, second.id, mode="split", members=[(b["spare"].id, "espp"), (other.id, "rest")]
    )
    assert await members_of(db, second.id) == sorted([(b["spare"].id, "espp"), (other.id, "rest")])


@pytest.mark.parametrize("stored", [None, "", "  "])
async def test_a_split_by_shares_needs_the_espp_ticker(db, stock_plan, stored):
    from app.models import AppSetting

    b = stock_plan
    setting = await db.get(AppSetting, "espp_ticker")
    if stored is None:
        await db.delete(setting)
    else:
        setting.value = {"value": stored}
    await db.commit()
    with pytest.raises(Refused) as caught:
        await mapping.set_mapping(
            db,
            b["ext"].id,
            mode="split",
            members=[(b["espp"].id, "espp"), (b["awards"].id, "rest")],
        )
    assert caught.value.message == (
        "Set the ESPP ticker in Settings first: the split counts that stock's shares."
    )


async def test_the_members_of_a_split_by_shares_are_checked_like_any_split_members(
    db, book, stock_plan
):
    b = stock_plan
    # Already filled directly by another linked account.
    await mapping.set_mapping(db, book["ext_checking"].id, mode="direct", account_id=b["espp"].id)
    await db.commit()
    with pytest.raises(Refused) as caught:
        await mapping.set_mapping(
            db,
            b["ext"].id,
            mode="split",
            members=[(b["espp"].id, "espp"), (b["awards"].id, "rest")],
        )
    assert "already filled directly" in caught.value.message
    # The same account for both halves.
    with pytest.raises(Refused) as caught:
        await mapping.set_mapping(
            db,
            b["ext"].id,
            mode="split",
            members=[(b["awards"].id, "espp"), (b["awards"].id, "rest")],
        )
    assert caught.value.message == "Award Shares is named twice in the split."
    # A derived parent.
    with pytest.raises(Refused) as caught:
        await mapping.set_mapping(
            db,
            b["ext"].id,
            mode="split",
            members=[(book["plan"].id, "espp"), (b["awards"].id, "rest")],
        )
    assert "sum of its components" in caught.value.message


async def test_a_split_by_shares_and_a_contribution_split_replace_each_other(db, stock_plan):
    b = stock_plan
    await mapping.set_mapping(
        db, b["ext"].id, mode="split", members=[(b["espp"].id, "espp"), (b["awards"].id, "rest")]
    )
    await mapping.set_mapping(
        db, b["ext"].id, mode="split", members=[(b["espp"].id, "none"), (b["spare"].id, "none")]
    )
    await db.commit()
    assert await members_of(db, b["ext"].id) == sorted(
        [(b["espp"].id, "none"), (b["spare"].id, "none")]
    )
    await mapping.set_mapping(
        db, b["ext"].id, mode="split", members=[(b["spare"].id, "espp"), (b["awards"].id, "rest")]
    )
    await db.commit()
    assert await members_of(db, b["ext"].id) == sorted(
        [(b["spare"].id, "espp"), (b["awards"].id, "rest")]
    )


async def test_the_sign_flip_of_a_split_by_shares_can_be_saved_with_it(db, stock_plan):
    b = stock_plan
    row = await mapping.set_mapping(
        db,
        b["ext"].id,
        mode="split",
        invert_sign=True,
        members=[(b["espp"].id, "espp"), (b["awards"].id, "rest")],
    )
    assert row.invert_sign is True


# -- A split by a holding (§8.6) -----------------------------------------------------------

HOLDING_SHAPE = (
    "A split by a holding takes two accounts: one for the holding and one for everything else."
)
NO_HOLDING = "Choose the holding to split by."


async def by_holding(db, row_id, holding_id, rest_id, symbol="ACMT", **extra):
    return await mapping.set_mapping(
        db,
        row_id,
        mode="split",
        members=[(holding_id, "holding"), (rest_id, "rest")],
        holding_symbol=symbol,
        **extra,
    )


async def test_a_split_by_a_holding_stores_its_members_and_its_symbol(db, stock_plan):
    b = stock_plan
    row = await by_holding(db, b["ext"].id, b["espp"].id, b["awards"].id, symbol="  acmt ")
    await db.commit()
    row = await fresh(db, b["ext"].id)
    assert (row.mapping_mode, row.account_id) == ("split", None)
    assert (row.holding_symbol, row.holding_less_loan) == ("ACMT", False)
    assert await members_of(db, b["ext"].id) == sorted(
        [(b["espp"].id, "holding"), (b["awards"].id, "rest")]
    )


async def test_the_loan_choice_is_stored_with_the_split(db, stock_plan):
    b = stock_plan
    await by_holding(db, b["ext"].id, b["espp"].id, b["awards"].id, holding_less_loan=True)
    await db.commit()
    assert (await fresh(db, b["ext"].id)).holding_less_loan is True
    # Omitted, it is false: the default of §8.6, not the stored choice.
    await by_holding(db, b["ext"].id, b["espp"].id, b["awards"].id)
    await db.commit()
    assert (await fresh(db, b["ext"].id)).holding_less_loan is False


@pytest.mark.parametrize(
    "kinds",
    [
        ("holding", "holding"),
        ("holding",),
        ("holding", "espp"),
        ("holding", "pre_tax"),
        ("holding", "none"),
        ("holding", "rest", "rest"),
        ("holding", "rest", "espp"),
    ],
)
async def test_a_split_by_a_holding_is_exactly_one_of_each_and_nothing_else(db, stock_plan, kinds):
    b = stock_plan
    targets = [b["espp"].id, b["awards"].id, b["spare"].id]
    with pytest.raises(Refused) as caught:
        await mapping.set_mapping(
            db,
            b["ext"].id,
            mode="split",
            members=list(zip(targets, kinds, strict=False)),
            holding_symbol="ACMT",
        )
    assert caught.value.message == HOLDING_SHAPE
    assert await members_of(db, b["ext"].id) == []


async def test_only_a_brokerage_login_can_be_split_by_a_holding(db, book, stock_plan):
    with pytest.raises(Refused) as caught:
        await by_holding(db, book["ext_plan"].id, stock_plan["espp"].id, stock_plan["awards"].id)
    assert caught.value.message == (
        "Only a brokerage login reports its holdings: Example Plan cannot be split by a holding."
    )


@pytest.mark.parametrize(
    "symbol", [None, "", "   ", ".ACMT", "-ACMT", "AC MT", "ACM$", "A" * 21, "ÄCMT"]
)
async def test_a_split_by_a_holding_needs_a_well_formed_symbol(db, stock_plan, symbol):
    b = stock_plan
    with pytest.raises(Refused) as caught:
        await by_holding(db, b["ext"].id, b["espp"].id, b["awards"].id, symbol=symbol)
    assert caught.value.message == NO_HOLDING
    assert await members_of(db, b["ext"].id) == []


@pytest.mark.parametrize("symbol", ["A", "BRK.B", "ACM-T", "9ACMT", "a" * 20])
async def test_symbols_of_letters_digits_dots_and_dashes_are_taken(db, stock_plan, symbol):
    b = stock_plan
    row = await by_holding(db, b["ext"].id, b["espp"].id, b["awards"].id, symbol=symbol)
    assert row.holding_symbol == symbol.upper()


async def test_a_split_by_a_holding_needs_no_employer_ticker(db, stock_plan):
    from app.models import AppSetting

    b = stock_plan
    await db.delete(await db.get(AppSetting, "espp_ticker"))
    await db.commit()
    row = await by_holding(db, b["ext"].id, b["espp"].id, b["awards"].id)
    assert row.holding_symbol == "ACMT"


async def test_any_number_of_accounts_can_be_split_by_a_holding(db, stock_plan):
    b = stock_plan
    second = await external(db, b["login"], "st-2", kind="investment", name="Second Account")
    other = await account(db, "Other Savings", sort_order=23)
    await by_holding(db, b["ext"].id, b["espp"].id, b["awards"].id)
    await by_holding(db, second.id, b["spare"].id, other.id, symbol="ACMT")
    await db.commit()
    assert await members_of(db, second.id) == sorted(
        [(b["spare"].id, "holding"), (other.id, "rest")]
    )


async def test_a_split_by_a_holding_is_no_split_by_espp_shares(db, stock_plan):
    # Its `rest` member is a share kind too; it must not count as the one split by shares.
    b = stock_plan
    second = await external(db, b["login"], "st-2", kind="investment", name="Second Plan")
    other = await account(db, "Other Shares", group="taxable", sort_order=23)
    await by_holding(db, second.id, b["spare"].id, other.id)
    await db.commit()
    await mapping.set_mapping(
        db, b["ext"].id, mode="split", members=[(b["espp"].id, "espp"), (b["awards"].id, "rest")]
    )
    await db.commit()
    assert await members_of(db, b["ext"].id) == sorted(
        [(b["espp"].id, "espp"), (b["awards"].id, "rest")]
    )


async def test_the_members_of_a_split_by_a_holding_are_checked_like_any_split_members(
    db, book, stock_plan
):
    b = stock_plan
    await mapping.set_mapping(db, book["ext_checking"].id, mode="direct", account_id=b["espp"].id)
    await db.commit()
    with pytest.raises(Refused) as caught:
        await by_holding(db, b["ext"].id, b["espp"].id, b["awards"].id)
    assert "already filled directly" in caught.value.message
    with pytest.raises(Refused) as caught:
        await by_holding(db, b["ext"].id, b["awards"].id, b["awards"].id)
    assert caught.value.message == "Award Shares is named twice in the split."
    with pytest.raises(Refused) as caught:
        await by_holding(db, b["ext"].id, book["plan"].id, b["awards"].id)
    assert "sum of its components" in caught.value.message
    with pytest.raises(Refused) as caught:
        await by_holding(db, b["ext"].id, book["closed"].id, b["awards"].id)
    assert "inactive" in caught.value.message


@pytest.mark.parametrize(
    ("mode", "extra"),
    [
        ("unmapped", {}),
        ("ignored", {}),
        ("direct", {"account_id": "spare"}),
        ("split", {"members": [("espp", "espp"), ("awards", "rest")]}),
        ("split", {"members": [("espp", "none"), ("spare", "none")]}),
    ],
)
async def test_any_other_mapping_clears_the_symbol_and_the_loan_choice(db, stock_plan, mode, extra):
    b = stock_plan
    await by_holding(db, b["ext"].id, b["espp"].id, b["awards"].id, holding_less_loan=True)
    await db.commit()
    given = dict(extra)
    if "account_id" in given:
        given["account_id"] = b[given["account_id"]].id
    if "members" in given:
        given["members"] = [(b[name].id, kind) for name, kind in given["members"]]
    # A symbol sent with another mapping is not stored either.
    await mapping.set_mapping(
        db, b["ext"].id, mode=mode, holding_symbol="ACMT", holding_less_loan=True, **given
    )
    await db.commit()
    row = await fresh(db, b["ext"].id)
    assert (row.mapping_mode, row.holding_symbol, row.holding_less_loan) == (mode, None, False)


async def test_a_refused_split_by_a_holding_leaves_what_was_stored(db, stock_plan):
    b = stock_plan
    await by_holding(db, b["ext"].id, b["espp"].id, b["awards"].id, holding_less_loan=True)
    await db.commit()
    with pytest.raises(Refused):
        await by_holding(db, b["ext"].id, b["espp"].id, b["awards"].id, symbol="")
    await db.rollback()
    row = await fresh(db, b["ext"].id)
    assert (row.holding_symbol, row.holding_less_loan) == ("ACMT", True)
