"""The change-log's hand-maintained path list (2026-09-03 data-lifecycle spec §9), pinned
the way EXPORTED_TABLES is: every route in the money-bearing routers that commits must
either be listed as LOGGED (and commit THROUGH its ChangeBatch) or be named EXEMPT with a
reason. A new write path lands here red until someone decides — that decision is the
feature.

`taxes.py` joined the list on 2026-09-09: its inputs PUT became change-logged so the
Data-health card's §199A repair could offer Undo, and the four routes beside it are named
EXEMPT rather than left unlisted, so the next person to touch one has to decide about it
too."""

import ast
from pathlib import Path

API = Path(__file__).resolve().parents[1] / "app" / "api"

LOGGED: dict[str, set[str]] = {
    # Exact undo everywhere (2026-09-25 polish spec §6.1, lane L3b): every user-intent write in
    # these routers records through its ChangeBatch and answers X-Change-Batch. The card
    # router's deletes image their dependents (pins, credits, cells, limit history) so the
    # Activity card's Undo restores them with their ids, and its two list reorders are logged
    # like the accounts' — unlogged, an older edit's Undo could silently move a row back.
    "comp.py": {
        "create_event",
        "update_event",
        "delete_event",
        "create_review",
        "create_grant",
        "update_grant",
        "delete_grant",
        "create_vest_date_exception",
        "update_vest_date_exception",
        "delete_vest_date_exception",
    },
    "credit_cards.py": {
        "create_reward_category",
        "reorder_reward_categories",
        "update_reward_category",
        "delete_reward_category",
        "put_reward_rates",
        "create_credit_card",
        "reorder_credit_cards",
        "update_credit_card",
        "delete_credit_card",
        "create_card_credit",
        "update_card_credit",
        "delete_card_credit",
        "create_limit_event",
        "delete_limit_event",
    },
    "espp.py": {
        "create_lot",
        "update_lot",
        "delete_lot",
        "create_period",
        "update_period",
        "delete_period",
        "create_offering",
        "update_offering",
        "delete_offering",
    },
    "paycheck.py": {"create_profile", "update_profile", "delete_profile"},
    "net_worth.py": {
        "create_account",
        "update_account",
        "delete_account",
        "reorder_accounts",
        "put_month",
        "delete_month",
    },
    "spending.py": {
        "create_category",
        "update_category",
        "delete_category",
        "reorder_categories",
        "put_category_budget",
        "seed_budgets",
        "delete_category_budget",
        "put_month",
        "delete_month",
    },
    # The Data-health card repairs a year's itemized total through this route (2026-09-09
    # taxes spec 4h), and a repair that rewrites money has to be undoable. The filing status
    # joined on 2026-09-23 (spec §W8): it moves every figure the year computes, so it is a
    # deliberate setting with an Undo, not a toggle. The per-status figures joined on
    # 2026-12-07 (filing-status spec §10.2): they were logged input rows until then.
    "taxes.py": {"put_inputs", "update_year", "put_figures"},
    # Exact undo everywhere (2026-09-25 polish spec §6.1, D1): every user-intent write in these
    # records its rows, and a delete images what hangs off the row it removes. The two
    # allocation routes have logged since 2026-09-13 and are pinned here now too.
    "portfolio.py": {
        "update_portfolio_account",
        "create_security",
        "update_security",
        "delete_security",
        "reorder_transactions",
        "create_transaction",
        "update_transaction",
        "delete_transaction",
        "create_dividend",
        "update_dividend",
        "delete_dividend",
        "update_classification",
        "save_allocation_targets",
    },
    "calendar.py": {
        "create_custom_event",
        "update_custom_event",
        "delete_custom_event",
        "put_override",
        "delete_override",
        "create_feed_token",
    },
}
# module -> {function: reason}. An exempt route still commits directly; the reason says
# why that is the right answer for now, not that nobody looked.
EXEMPT: dict[str, dict[str, str]] = {
    "taxes.py": {
        "delete_year": "removes a whole year vertical through an ON DELETE CASCADE, which "
        "a row-image undo cannot replay — a snapshot restore is the exit",
        "put_brackets": "replaces a jurisdiction's rate table wholesale; the tables are "
        "reference data the user retypes from the IRS/FTB, not their own figures",
        "clone_brackets": "copies those same tables into another filing status, and refuses "
        "when the target already has rows — the undo is a second clone; the status' "
        "deductions & credits come across only into an empty set, never over a stored one",
    },
    "calendar.py": {
        "feed_ics": "bumps a token's last_used_at at most hourly on the unauthenticated feed "
        "route — machine bookkeeping, with no signed-in user to own a batch",
        "revoke_feed_token": "an undo would revive a revoked credential; a new link is the way "
        "back",
    },
    # 2026-12-18 portfolio positions spec §8: a linked holding's figures and settings are a
    # link's settings, kept in tables the export leaves out, like the connection routes'.
    "positions.py": {
        "patch_position": "stores a link's settings and applies the link's reading; the ledger "
        "rows it rewrites are a read's, undone by the link's own way back (spec §7.4)",
        "delete_position": "removes a holding the brokerage no longer lists, which the next "
        "whole read would remove anyway; the link's settings are not book data",
    },
}


def _committing_functions(source: str):
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.AsyncFunctionDef | ast.FunctionDef):
            body = ast.get_source_segment(source, node) or ""
            if "db.commit(" in body or "batch.commit(" in body:
                yield node.name, body


def test_every_write_path_in_the_two_routers_is_logged_or_exempt():
    for module, expected in LOGGED.items():
        source = (API / module).read_text(encoding="utf-8")
        seen: set[str] = set()
        for name, body in _committing_functions(source):
            seen.add(name)
            if name in EXEMPT.get(module, {}):
                continue
            assert name in expected, f"{module}:{name} commits but is neither logged nor exempt"
            assert "batch.commit(" in body and "db.commit(" not in body, (
                f"{module}:{name} must commit through its ChangeBatch, not db.commit()"
            )
        assert expected <= seen, (
            f"{module}: listed paths missing or no longer writing: {expected - seen}"
        )


def test_a_router_with_no_logged_route_names_every_write_exempt():
    for module, entries in EXEMPT.items():
        if module in LOGGED:
            continue
        source = (API / module).read_text(encoding="utf-8")
        seen = {name for name, _ in _committing_functions(source)}
        assert seen == set(entries), f"{module}: writes {seen}, exempt {set(entries)}"


def test_exempt_entries_name_a_reason():
    for module, entries in EXEMPT.items():
        for name, reason in entries.items():
            assert reason.strip(), f"{module}:{name} is exempt without a reason"
