"""Encryption of the stored Plaid access tokens (2026-12-17 account connections spec §5.2).

Fernet, keyed by HKDF-SHA256 over CONNECTIONS_KEY, else SECRET_KEY. The key is derived on
every call rather than cached, so a changed setting takes effect at once (and the tests can
swap keys freely); one HKDF is microseconds next to the provider call it precedes.

Rotating SECRET_KEY without first setting CONNECTIONS_KEY to the old value makes every stored
token unreadable, and re-linking spends lifetime Plaid slots: README says so. A token that
does not decrypt raises SecretUnreadable, which the sync reports as that one login's error,
never as a crash. Nothing here logs, and no exception carries the token or the key.
"""

import base64

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.config import settings

_SALT = b"finance-dashboard"
_INFO = b"connections-v1"


class SecretUnreadable(Exception):
    """A stored credential that does not decrypt under this server's key."""

    def __init__(self) -> None:
        super().__init__("The stored credential cannot be read: the server's key changed")


def _fernet() -> Fernet:
    material = settings.connections_key or settings.secret_key
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=_SALT, info=_INFO).derive(
        material.encode()
    )
    return Fernet(base64.urlsafe_b64encode(key))


def encrypt(text: str) -> str:
    return _fernet().encrypt(text.encode()).decode()


def decrypt(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode()).decode()
    # InvalidToken: a wrong key or a damaged token. ValueError: input that is not even
    # base64 text, or plaintext that is not UTF-8. `from None`: the chained error must not
    # carry the token into a traceback.
    except (InvalidToken, ValueError):
        raise SecretUnreadable() from None
