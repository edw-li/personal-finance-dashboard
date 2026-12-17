"""Access-token encryption (2026-12-17 account connections spec §5.2). Fake keys only."""

import base64

import pytest
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.config import settings
from app.services.connections import keys
from app.services.connections.crypto import SecretUnreadable, decrypt, encrypt

TOKEN = "access-sandbox-00000000-test"


@pytest.fixture(autouse=True)
def _fake_keys(monkeypatch):
    monkeypatch.setattr(settings, "secret_key", "test-secret-key-" + "x" * 32)
    monkeypatch.setattr(settings, "connections_key", None)


def test_the_constants_are_the_spec_values():
    assert keys.AUTO_RECORD_KEY == "connections_auto_record"
    assert keys.LAST_SYNC_KEY == "connections_last_sync"
    assert keys.SYNC_RUNS_KEY == "connections_sync_runs"
    assert keys.SYNC_RUNS_KEEP == 10
    assert keys.READING_RETENTION_DAYS == 730
    assert keys.PLAID_ITEM_LIMIT == 10


def test_a_round_trip_returns_the_text():
    stored = encrypt(TOKEN)
    assert stored != TOKEN and TOKEN not in stored
    assert decrypt(stored) == TOKEN


def test_two_encryptions_of_one_text_differ():
    assert encrypt(TOKEN) != encrypt(TOKEN)


def test_a_token_made_under_another_key_is_unreadable(monkeypatch):
    stored = encrypt(TOKEN)
    monkeypatch.setattr(settings, "secret_key", "another-secret-key-" + "y" * 32)
    with pytest.raises(SecretUnreadable) as excinfo:
        decrypt(stored)
    # The reader-safe sentence the sync reports for that login; never the token itself.
    assert str(excinfo.value) == "The stored credential cannot be read: the server's key changed"
    assert excinfo.value.__cause__ is None and excinfo.value.__suppress_context__


@pytest.mark.parametrize("garbage", ["", "not a token", "gAAAAA" + "A" * 80, "é∑", "\x00"])
def test_garbage_is_unreadable(garbage):
    with pytest.raises(SecretUnreadable):
        decrypt(garbage)


def test_the_connections_key_wins_over_the_secret_key(monkeypatch):
    monkeypatch.setattr(settings, "connections_key", "test-connections-key")
    stored = encrypt(TOKEN)
    # Rotating SECRET_KEY changes nothing while CONNECTIONS_KEY holds.
    monkeypatch.setattr(settings, "secret_key", "rotated-secret-key-" + "z" * 32)
    assert decrypt(stored) == TOKEN
    # And without it, the same token is unreadable under the secret key.
    monkeypatch.setattr(settings, "connections_key", None)
    with pytest.raises(SecretUnreadable):
        decrypt(stored)


def test_the_key_is_hkdf_sha256_over_the_key_material():
    """Pinned to the spec's derivation, so a stored token stays readable across releases."""
    derived = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=b"finance-dashboard",
        info=b"connections-v1",
    ).derive(settings.secret_key.encode())
    independent = Fernet(base64.urlsafe_b64encode(derived))
    assert independent.decrypt(encrypt(TOKEN).encode()).decode() == TOKEN
    assert decrypt(independent.encrypt(TOKEN.encode()).decode()) == TOKEN
