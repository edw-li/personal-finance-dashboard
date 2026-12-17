import pytest

from app.config import DEV_ADMIN_PASSWORD, DEV_SECRET_KEY, PROVIDER_FIELDS, Settings
from app.services import clock


def test_dev_secret_key_rejected_outside_dev():
    with pytest.raises(ValueError, match="SECRET_KEY"):
        Settings(environment="prod", secret_key=DEV_SECRET_KEY)


def test_dev_admin_password_rejected_outside_dev():
    with pytest.raises(ValueError, match="ADMIN_PASSWORD"):
        Settings(environment="prod", secret_key="x" * 64, admin_password=DEV_ADMIN_PASSWORD)


def test_prod_with_real_secrets_ok():
    s = Settings(environment="prod", secret_key="x" * 64, admin_password="real-password")
    assert s.environment == "prod"


def test_wildcard_cors_rejected():
    with pytest.raises(ValueError, match="CORS_ORIGINS"):
        Settings(cors_origins="*")


def test_short_secret_key_rejected_outside_dev():
    with pytest.raises(ValueError, match="SECRET_KEY"):
        Settings(environment="prod", secret_key="x" * 31, admin_password="real-password")


def test_out_of_range_admin_password_rejected_outside_dev():
    # Empty passes the "is it still the dev default" check but yields a working empty login.
    with pytest.raises(ValueError, match="ADMIN_PASSWORD"):
        Settings(environment="prod", secret_key="x" * 64, admin_password="")
    # bcrypt's limit is BYTES: 40 accented chars is 80 bytes and would crash seed at boot.
    with pytest.raises(ValueError, match="ADMIN_PASSWORD"):
        Settings(environment="prod", secret_key="x" * 64, admin_password="é" * 40)


def test_assistant_config_defaults(monkeypatch):
    # A developer shell that exports these would flip the asserts — and pytest's assertion
    # rewriting would print the real key through the Settings repr. Clear them first.
    monkeypatch.delenv("NVIDIA_API_KEY", raising=False)
    monkeypatch.delenv("NVIDIA_BASE_URL", raising=False)
    monkeypatch.delenv("NVIDIA_CA_BUNDLE", raising=False)
    s = Settings(_env_file=None)
    assert s.nvidia_api_key is None
    assert s.nvidia_base_url == "https://integrate.api.nvidia.com/v1"
    assert s.nvidia_ca_bundle is None


def test_lifecycle_config_defaults(monkeypatch):
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.delenv("SNAPSHOT_ENABLED", raising=False)
    s = Settings(_env_file=None)
    # ./data relative to the process cwd (backend/ in start.sh); prod mounts a volume at
    # /data and sets DATA_DIR=/data in docker-compose.prod.yml.
    assert s.data_dir == "./data"
    assert s.snapshot_enabled is True


# --- the dev-only clock override (2026-09-23 spec §K1) ---


def test_a_process_environment_clock_override_is_refused_outside_dev(monkeypatch):
    monkeypatch.setenv("PRODUCT_TODAY", "2026-10-01")
    with pytest.raises(ValueError, match="PRODUCT_TODAY"):
        Settings(
            _env_file=None, environment="prod", secret_key="x" * 64, admin_password="real-password"
        )


def test_the_override_starts_in_dev_and_a_malformed_one_does_not(monkeypatch):
    monkeypatch.setenv("PRODUCT_TODAY", "2026-10-01")
    assert Settings(_env_file=None).environment == "dev"
    monkeypatch.setenv("PRODUCT_TODAY", "Oct 1")
    with pytest.raises(ValueError, match="PRODUCT_TODAY"):
        Settings(_env_file=None)


def test_a_product_today_line_in_the_env_file_changes_nothing(monkeypatch, tmp_path):
    """backend/.env is not the process environment: the validator and the clock both ignore a
    PRODUCT_TODAY there (spec §K1) — Settings declares no field for it."""
    monkeypatch.delenv("PRODUCT_TODAY", raising=False)
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    env_file = tmp_path / ".env"
    env_file.write_text(
        "PRODUCT_TODAY=2026-10-01\nENVIRONMENT=prod\n"
        f"SECRET_KEY={'x' * 64}\nADMIN_PASSWORD=real-password\n"
    )
    settings = Settings(_env_file=env_file)
    assert settings.environment == "prod"  # the file WAS read …
    assert not hasattr(settings, "product_today")  # … but no field exists for the override
    assert clock.product_today_override() is None  # and the clock never sees it


# --- account connections (2026-12-17 account connections spec §5.1) ---

PROVIDER_ENV = (
    "PLAID_CLIENT_ID",
    "PLAID_SECRET",
    "PLAID_SANDBOX_SECRET",
    "PLAID_ENV",
    "SNAPTRADE_CLIENT_ID",
    "SNAPTRADE_CONSUMER_KEY",
    "CONNECTIONS_CA_BUNDLE",
    "CONNECTIONS_KEY",
)
PROD = {"environment": "prod", "secret_key": "x" * 64, "admin_password": "real-password"}


@pytest.fixture
def no_provider_env(monkeypatch):
    """A developer shell that exports any of these would decide the asserts (and pytest's
    assertion rewriting could print a real key through the Settings repr): clear them, and
    read no .env file in the tests below."""
    for name in PROVIDER_ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.delenv("ENVIRONMENT", raising=False)


def test_the_provider_settings_default_to_unset(no_provider_env):
    s = Settings(_env_file=None)
    for field in PROVIDER_FIELDS:
        assert getattr(s, field) is None, field


def test_a_blank_value_is_unset(no_provider_env, monkeypatch):
    # Compose passes `${NAME:-}`, so an unset variable arrives as an empty string.
    for name in PROVIDER_ENV:
        monkeypatch.setenv(name, "")
    monkeypatch.setenv("SNAPTRADE_CLIENT_ID", "   ")
    s = Settings(_env_file=None, **PROD)
    assert s.plaid_client_id is None and s.plaid_secret is None and s.plaid_env is None
    assert s.snaptrade_client_id is None and s.connections_key is None
    assert s.resolved_plaid_env == "production"
    assert s.plaid_configured is False and s.snaptrade_configured is False


def test_the_plaid_environment_follows_the_server_when_unset(no_provider_env):
    assert Settings(_env_file=None).resolved_plaid_env == "sandbox"
    assert Settings(_env_file=None, **PROD).resolved_plaid_env == "production"
    assert Settings(_env_file=None, plaid_env="production").resolved_plaid_env == "production"


def test_sandbox_is_refused_outside_dev(no_provider_env, monkeypatch):
    # Spec §3.7: sandbox data never reaches real books.
    monkeypatch.setenv("PLAID_ENV", "sandbox")
    with pytest.raises(ValueError, match="PLAID_ENV"):
        Settings(_env_file=None, **PROD)
    assert Settings(_env_file=None).resolved_plaid_env == "sandbox"  # dev may


@pytest.mark.parametrize("value", ["development", "Production", "prod", "live"])
def test_an_unknown_plaid_environment_is_refused(no_provider_env, monkeypatch, value):
    monkeypatch.setenv("PLAID_ENV", value)
    with pytest.raises(ValueError, match="PLAID_ENV"):
        Settings(_env_file=None)


def test_plaid_is_configured_by_the_secret_of_the_resolved_environment(no_provider_env):
    prod_secret = Settings(
        _env_file=None, plaid_client_id="test-client-id", plaid_secret="test-secret", **PROD
    )
    assert prod_secret.plaid_configured is True
    assert prod_secret.plaid_active_secret == "test-secret"
    assert prod_secret.plaid_missing == []

    # In dev the resolved environment is sandbox, so the production secret alone is not enough.
    dev = Settings(_env_file=None, plaid_client_id="test-client-id", plaid_secret="test-secret")
    assert dev.plaid_configured is False
    assert dev.plaid_active_secret is None
    assert dev.plaid_missing == ["PLAID_SANDBOX_SECRET"]

    sandbox = Settings(
        _env_file=None, plaid_client_id="test-client-id", plaid_sandbox_secret="test-sandbox"
    )
    assert sandbox.plaid_configured is True
    assert sandbox.plaid_active_secret == "test-sandbox"

    # And a dev box that asks for production reads the production secret.
    dev_prod = Settings(
        _env_file=None,
        plaid_env="production",
        plaid_client_id="test-client-id",
        plaid_sandbox_secret="test-sandbox",
    )
    assert dev_prod.plaid_configured is False
    assert dev_prod.plaid_missing == ["PLAID_SECRET"]

    nothing = Settings(_env_file=None, **PROD)
    assert nothing.plaid_missing == ["PLAID_CLIENT_ID", "PLAID_SECRET"]


def test_snaptrade_is_configured_by_both_of_its_values(no_provider_env):
    nothing = Settings(_env_file=None)
    assert nothing.snaptrade_configured is False
    assert nothing.snaptrade_missing == ["SNAPTRADE_CLIENT_ID", "SNAPTRADE_CONSUMER_KEY"]
    half = Settings(_env_file=None, snaptrade_client_id="test-client")
    assert half.snaptrade_configured is False
    assert half.snaptrade_missing == ["SNAPTRADE_CONSUMER_KEY"]
    both = Settings(
        _env_file=None, snaptrade_client_id="test-client", snaptrade_consumer_key="test-key"
    )
    assert both.snaptrade_configured is True and both.snaptrade_missing == []


def test_the_test_suite_never_sees_a_provider_configured(request):
    """conftest clears every provider setting on the singleton for every test, so a
    developer's backend/.env can never reach a provider from the suite (spec §14). A
    worktree has no .env, so the fixture is pinned as autouse too, not only its effect."""
    from app.config import settings

    assert "_no_provider_settings" in request.fixturenames
    # The fixture clears PROVIDER_FIELDS: every setting of spec §5.1 must be in it.
    assert set(PROVIDER_FIELDS) == {name.lower() for name in PROVIDER_ENV}
    for field in PROVIDER_FIELDS:
        assert getattr(settings, field) is None, field
    assert settings.plaid_configured is False and settings.snaptrade_configured is False
