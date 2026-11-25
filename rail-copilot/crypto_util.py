"""Local-only encryption for secrets at rest (API keys, SMTP password).

Nothing here talks to the network. A Fernet key is generated on first run and
stored in data/secret.key (0600 permissions). Everything encrypted with it is
only ever decrypted in-process to make an outbound call the user configured
(OpenRouter, a rail-data API, SMTP) — never logged, never re-transmitted
elsewhere.
"""
import os
import stat
from cryptography.fernet import Fernet

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
KEY_PATH = os.path.join(BASE_DIR, "data", "secret.key")

_fernet = None


def _load_key() -> bytes:
    os.makedirs(os.path.dirname(KEY_PATH), exist_ok=True)
    if os.path.exists(KEY_PATH):
        with open(KEY_PATH, "rb") as f:
            return f.read()
    key = Fernet.generate_key()
    with open(KEY_PATH, "wb") as f:
        f.write(key)
    os.chmod(KEY_PATH, stat.S_IRUSR | stat.S_IWUSR)
    return key


def _get_fernet() -> Fernet:
    global _fernet
    if _fernet is None:
        _fernet = Fernet(_load_key())
    return _fernet


def encrypt(plaintext: str) -> str:
    if not plaintext:
        return ""
    return _get_fernet().encrypt(plaintext.encode("utf-8")).decode("utf-8")


def decrypt(ciphertext: str) -> str:
    if not ciphertext:
        return ""
    try:
        return _get_fernet().decrypt(ciphertext.encode("utf-8")).decode("utf-8")
    except Exception:
        return ""
