"""Hand-run live checks for the provider clients (spec §14). Never run by the suite.

    cd backend
    python -m scripts.connections_live_check --plaid-sandbox
    python -m scripts.connections_live_check --snaptrade

--plaid-sandbox walks the sandbox end to end: a test public token, the exchange, a read, a forced
sign-out, a read that must ask for a reconnect, and the removal. --snaptrade lists the logins and
their accounts read-only.

Keys come from app.config.settings (the environment or backend/.env). The output is counts,
kinds and statuses only: never a balance, a token, a key or an account name, so it can be pasted
anywhere. The exit status is non-zero when a step fails.
"""

import argparse
import asyncio
import sys
from collections import Counter

from app.config import settings
from app.services.connections.providers.base import (
    ProviderError,
    ProviderLogin,
    ReconnectRequired,
)
from app.services.connections.providers.plaid import PlaidClient
from app.services.connections.providers.snaptrade import SnapTradeClient

# Plaid's sandbox test bank ("First Platypus Bank"): non-OAuth, so it needs no browser.
SANDBOX_INSTITUTION = "ins_109508"


def _verify() -> str | bool:
    bundle = settings.connections_ca_bundle
    return bundle.strip() if bundle and bundle.strip() else True


def _describe(login: ProviderLogin) -> str:
    kinds = Counter(account.kind for account in login.accounts)
    with_balance = sum(1 for account in login.accounts if account.balance is not None)
    status = "needs reconnect" if login.needs_reconnect else "broken" if login.broken else "active"
    kind_list = ", ".join(f"{kind} x{count}" for kind, count in sorted(kinds.items())) or "none"
    dated = sum(1 for account in login.accounts if account.as_of is not None)
    return (
        f"{status}; {len(login.accounts)} accounts ({kind_list}); "
        f"{with_balance} with a balance; {dated} with a refresh date of their own; "
        f"login refreshed {'at a known time' if login.refreshed_at else 'time not reported'}; "
        f"consent expiry {'set' if login.consent_expires_at else 'not set'}"
    )


def _fail(step: str, error: ProviderError) -> int:
    # The class and code only: a message can name an institution, and this output is meant to be
    # pasted without being read first.
    print(f"FAIL {step}: {type(error).__name__} {error.code}")
    return 1


async def plaid_sandbox() -> int:
    if not (settings.plaid_client_id and settings.plaid_sandbox_secret):
        print("FAIL plaid: PLAID_CLIENT_ID and PLAID_SANDBOX_SECRET are needed")
        return 1
    plaid = PlaidClient(
        settings.plaid_client_id, settings.plaid_sandbox_secret, "sandbox", verify=_verify()
    )
    try:
        await plaid.create_link_token("bank")
        print("ok   link token (bank)")
        public_token = await plaid.sandbox_public_token(SANDBOX_INSTITUTION, ["transactions"])
        print("ok   sandbox public token")
        access_token, _item_id = await plaid.exchange(public_token)
        print("ok   exchange")
    except ProviderError as error:
        return _fail("plaid setup", error)

    failures = 0
    try:
        login = await plaid.fetch(access_token)
        print(f"ok   read: {_describe(login)}")
        await plaid.create_link_token("update", access_token=access_token)
        print("ok   link token (update)")
        await plaid.sandbox_reset_login(access_token)
        print("ok   reset login")
        try:
            login = await plaid.fetch(access_token)
        except ReconnectRequired as error:
            print(f"ok   read after reset: ReconnectRequired {error.code}")
        else:
            if login.needs_reconnect:
                print("ok   read after reset: the login reports needs reconnect")
            else:
                print("FAIL read after reset: the login still reads as active")
                failures += 1
    except ProviderError as error:
        failures += _fail("plaid", error)
    finally:
        try:
            await plaid.remove(access_token)
            print("ok   remove")
        except ProviderError as error:
            failures += _fail("plaid remove", error)
    return 1 if failures else 0


async def snaptrade() -> int:
    if not (settings.snaptrade_client_id and settings.snaptrade_consumer_key):
        print("FAIL snaptrade: SNAPTRADE_CLIENT_ID and SNAPTRADE_CONSUMER_KEY are needed")
        return 1
    client = SnapTradeClient(
        settings.snaptrade_client_id, settings.snaptrade_consumer_key, verify=_verify()
    )
    try:
        logins = await client.logins()
    except ProviderError as error:
        return _fail("snaptrade logins", error)
    print(f"ok   {len(logins)} logins")
    for index, login in enumerate(logins, start=1):
        print(f"     login {index}: {_describe(login)}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--plaid-sandbox", action="store_true")
    parser.add_argument("--snaptrade", action="store_true")
    args = parser.parse_args()
    if not (args.plaid_sandbox or args.snaptrade):
        parser.error("choose --plaid-sandbox, --snaptrade or both")
    status = 0
    if args.plaid_sandbox:
        status |= asyncio.run(plaid_sandbox())
    if args.snaptrade:
        status |= asyncio.run(snaptrade())
    return status


if __name__ == "__main__":
    sys.exit(main())
