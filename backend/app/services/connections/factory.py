"""The provider clients, built from settings (2026-12-17 account connections spec §5.1, §6).

The clients read no global settings themselves; this is the one place that does. A provider
that is not configured has no client: callers treat None as "not set up on this server" and do
no work for it, which is how an unconfigured provider stays simply absent.
"""

import httpx

from app.config import settings
from app.services.connections.providers.plaid import PlaidClient
from app.services.connections.providers.snaptrade import SnapTradeClient

# Tests inject httpx.MockTransport here; None = the real network (the assistant's pattern).
TRANSPORT_OVERRIDE: httpx.AsyncBaseTransport | None = None


def _verify() -> str | bool:
    # Inert whenever TRANSPORT_OVERRIDE is set: httpx uses the given transport as is and builds
    # no SSL context. Blank settings are already None (config's validator).
    return settings.connections_ca_bundle or True


def plaid_client() -> PlaidClient | None:
    """A client for the server's resolved Plaid environment, or None when Plaid is not set up."""
    if not settings.plaid_configured:
        return None
    assert settings.plaid_client_id is not None and settings.plaid_active_secret is not None
    return PlaidClient(
        settings.plaid_client_id,
        settings.plaid_active_secret,
        settings.resolved_plaid_env,
        transport=TRANSPORT_OVERRIDE,
        verify=_verify(),
    )


def snaptrade_client() -> SnapTradeClient | None:
    """A client for the personal SnapTrade key pair, or None when it is not set up."""
    if not settings.snaptrade_configured:
        return None
    assert settings.snaptrade_client_id is not None
    assert settings.snaptrade_consumer_key is not None
    return SnapTradeClient(
        settings.snaptrade_client_id,
        settings.snaptrade_consumer_key,
        transport=TRANSPORT_OVERRIDE,
        verify=_verify(),
    )
