import os
from datetime import date
from pathlib import Path

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.services.clock import PRODUCT_TODAY_ENV

DEV_SECRET_KEY = "dev-only-change-me-to-a-random-secret"
DEV_ADMIN_PASSWORD = "changeme123"

# HS256 keys under 32 bytes weaken the MAC (RFC 7518 3.2) and make PyJWT warn on every
# encode/decode. bcrypt raises above 72 bytes, which would crash seed.py at container boot.
MIN_SECRET_KEY_BYTES = 32
MIN_PASSWORD_BYTES = 8
MAX_PASSWORD_BYTES = 72

PLAID_ENVIRONMENTS = ("production", "sandbox")
# The account-connection settings (2026-12-17 account connections spec §5.1). Listed once:
# the blank-is-unset validator and the test suite's fixture that clears them both read it.
PROVIDER_FIELDS = (
    "plaid_client_id",
    "plaid_secret",
    "plaid_sandbox_secret",
    "plaid_env",
    "snaptrade_client_id",
    "snaptrade_consumer_key",
    "connections_ca_bundle",
    "connections_key",
)


class Settings(BaseSettings):
    environment: str = "dev"
    database_url: str = "postgresql+asyncpg://finance:finance@localhost:5433/finance"
    secret_key: str = DEV_SECRET_KEY
    access_token_expire_hours: int = 24
    cors_origins: str = "http://localhost:5173"
    admin_email: str = "admin@example.com"
    admin_password: str = DEV_ADMIN_PASSWORD
    # Path to a PEM bundle for yfinance's curl_cffi session. Needed ONLY behind
    # TLS-intercepting proxies (this dev box — see plan probe 2); prod leaves it unset.
    yfinance_ca_bundle: str | None = None
    # ── Assistant (2026-09-01 spec §3) ────────────────────────────────────────────
    # The deploy-time baseline key; a Settings-page override (app_settings row) wins.
    nvidia_api_key: str | None = None
    # Tests point this at a mock; never user-facing.
    nvidia_base_url: str = "https://integrate.api.nvidia.com/v1"
    # Dev-box only: PEM bundle when a TLS-intercepting proxy sits in the way (the
    # yfinance_ca_bundle precedent above); prod leaves it unset.
    nvidia_ca_bundle: str | None = None
    scheduler_enabled: bool = True

    # ── Data lifecycle (2026-09-03 spec §8) ────────────────────────────────────────
    # Where the nightly logical snapshots and pre-restore points live. Relative to the
    # process cwd on a dev box (./data, gitignored); prod mounts the finance-data volume at
    # /data and sets DATA_DIR=/data (docker-compose.prod.yml).
    data_dir: str = "./data"
    # Mirrors scheduler_enabled: the nightly snapshot job is added only when true (off in
    # tests — conftest pins it).
    snapshot_enabled: bool = True

    # ── Calendar feed (2026-09-03 calendar spec §11) ───────────────────────────────
    # The site's public origin, e.g. https://finance.example.com — prefixes the page links
    # inside ICS descriptions so a phone can open them. Unset → bare paths.
    public_url: str | None = None

    # ── Account connections (2026-12-17 account connections spec §5.1) ────────────────
    # Every one optional: an unconfigured provider is simply absent (no job work, no errors,
    # and the Settings card names the variables still needed). A blank value is unset,
    # because compose passes `${NAME:-}` (_blank_is_unset below).
    plaid_client_id: str | None = None
    plaid_secret: str | None = None  # the production secret
    plaid_sandbox_secret: str | None = None  # dev only
    # `production` | `sandbox`. Unset: sandbox in dev, production everywhere else
    # (resolved_plaid_env). Sandbox outside dev refuses to start: sandbox data never
    # reaches real books (spec §3.7).
    plaid_env: str | None = None
    snaptrade_client_id: str | None = None
    snaptrade_consumer_key: str | None = None
    # Dev-box only: PEM bundle when a TLS-intercepting proxy sits in front of the providers
    # (the yfinance_ca_bundle precedent).
    connections_ca_bundle: str | None = None
    # Key material for the access-token encryption (services/connections/crypto.py); unset
    # means SECRET_KEY. Set it to the OLD SECRET_KEY before rotating that key, or every stored
    # Plaid token becomes unreadable and re-linking spends lifetime Plaid slots.
    connections_key: str | None = None

    @field_validator(*PROVIDER_FIELDS, mode="before")
    @classmethod
    def _blank_is_unset(cls, value: object) -> object:
        if isinstance(value, str):
            value = value.strip()
            return value or None
        return value

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def resolved_plaid_env(self) -> str:
        if self.plaid_env is not None:
            return self.plaid_env
        return "sandbox" if self.environment == "dev" else "production"

    @property
    def plaid_active_secret(self) -> str | None:
        """The Plaid secret of the resolved environment: each environment has its own."""
        if self.resolved_plaid_env == "sandbox":
            return self.plaid_sandbox_secret
        return self.plaid_secret

    @property
    def plaid_configured(self) -> bool:
        return not self.plaid_missing

    @property
    def plaid_missing(self) -> list[str]:
        """The variables still needed for Plaid in the resolved environment, in the order the
        Settings card lists them."""
        missing = []
        if self.plaid_client_id is None:
            missing.append("PLAID_CLIENT_ID")
        if self.plaid_active_secret is None:
            sandbox = self.resolved_plaid_env == "sandbox"
            missing.append("PLAID_SANDBOX_SECRET" if sandbox else "PLAID_SECRET")
        return missing

    @property
    def snaptrade_configured(self) -> bool:
        return not self.snaptrade_missing

    @property
    def snaptrade_missing(self) -> list[str]:
        missing = []
        if self.snaptrade_client_id is None:
            missing.append("SNAPTRADE_CLIENT_ID")
        if self.snaptrade_consumer_key is None:
            missing.append("SNAPTRADE_CONSUMER_KEY")
        return missing

    @model_validator(mode="after")
    def _validate_safety(self) -> "Settings":
        # The dev-only clock override (2026-09-23 spec §K1) is read from the PROCESS
        # environment, exactly as the clock reads it — a PRODUCT_TODAY line in backend/.env
        # reaches neither (no field is declared for it). Outside dev it must never be honoured
        # or ignored silently: refuse to start. In dev a malformed day fails here, at boot,
        # rather than as a 500 on every request.
        override = os.environ.get(PRODUCT_TODAY_ENV, "").strip()
        if override:
            if self.environment != "dev":
                raise ValueError(
                    f"{PRODUCT_TODAY_ENV} is a dev-only clock override — unset it outside dev"
                )
            try:
                date.fromisoformat(override)
            except ValueError:
                raise ValueError(f"{PRODUCT_TODAY_ENV} must be a date, YYYY-MM-DD") from None
        if self.environment != "dev":
            if self.secret_key == DEV_SECRET_KEY:
                raise ValueError("SECRET_KEY must be set outside dev")
            if self.admin_password == DEV_ADMIN_PASSWORD:
                raise ValueError("ADMIN_PASSWORD must be set outside dev")
            if len(self.secret_key.encode()) < MIN_SECRET_KEY_BYTES:
                raise ValueError(f"SECRET_KEY must be at least {MIN_SECRET_KEY_BYTES} bytes")
            # bcrypt's limit is BYTES, not characters: 40 accented chars is 80 bytes.
            if not MIN_PASSWORD_BYTES <= len(self.admin_password.encode()) <= MAX_PASSWORD_BYTES:
                raise ValueError(
                    f"ADMIN_PASSWORD must be {MIN_PASSWORD_BYTES}-{MAX_PASSWORD_BYTES} bytes"
                )
        if self.plaid_env is not None and self.plaid_env not in PLAID_ENVIRONMENTS:
            raise ValueError("PLAID_ENV must be production or sandbox")
        if self.plaid_env == "sandbox" and self.environment != "dev":
            raise ValueError("PLAID_ENV=sandbox is dev-only: unset it outside dev")
        if "*" in self.cors_origin_list:
            raise ValueError("CORS_ORIGINS must list explicit origins, not '*'")
        return self

    model_config = SettingsConfigDict(
        env_file=Path(__file__).resolve().parent.parent / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
