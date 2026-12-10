"""Primitivas de seguridad.

* Credenciales de taxi: PBKDF2-HMAC-SHA256 con sal (nunca se guarda en claro).
* Tokens de sesión: aleatorios, en BD solo su SHA-256 y solo mientras están en vigor.
* Canal Central <-> Taxis sobre Kafka: AES-256-GCM (cifrado autenticado). La clave
  de sesión se entrega dentro del canal TLS de autenticación, por lo que nunca
  viaja en claro por el broker. El AAD liga cada mensaje a su topic/taxi.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

PBKDF2_ITERATIONS = 200_000


class CryptoError(Exception):
    pass


def hash_secret(secret: str, salt: bytes | None = None) -> tuple[str, str]:
    salt = salt or os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", secret.encode(), salt, PBKDF2_ITERATIONS)
    return digest.hex(), salt.hex()


def verify_secret(secret: str, hash_hex: str, salt_hex: str) -> bool:
    digest, _ = hash_secret(secret, bytes.fromhex(salt_hex))
    return hmac.compare_digest(digest, hash_hex)


def new_secret() -> str:
    return secrets.token_urlsafe(32)


def new_token() -> str:
    return secrets.token_urlsafe(24)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_key() -> bytes:
    return AESGCM.generate_key(bit_length=256)


def b64e(data: bytes) -> str:
    return base64.b64encode(data).decode()


def b64d(text: str) -> bytes:
    return base64.b64decode(text.encode())


def encrypt_json(key: bytes, obj, aad: str) -> str:
    nonce = os.urandom(12)
    ct = AESGCM(key).encrypt(nonce, json.dumps(obj, separators=(",", ":")).encode(), aad.encode())
    return b64e(nonce + ct)


def decrypt_json(key: bytes, data: str, aad: str):
    try:
        raw = b64d(data)
        plain = AESGCM(key).decrypt(raw[:12], raw[12:], aad.encode())
        return json.loads(plain)
    except Exception as exc:  # noqa: BLE001 - cualquier fallo es manipulación/clave errónea
        raise CryptoError("mensaje no descifrable o manipulado") from exc


def mask(token: str | None) -> str | None:
    if not token:
        return None
    return token[:6] + "…" + token[-2:]
