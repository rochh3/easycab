#!/usr/bin/env python3
"""Genera una CA propia y los certificados TLS de EC_Central y EC_Registry.

Idempotente: si ya existen no se regeneran. Para despliegues en varios PCs añade
las IPs/nombres en CERT_EXTRA_SANS (separados por comas).
"""
from __future__ import annotations

import datetime as dt
import ipaddress
import os
import sys

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

OUT = sys.argv[1] if len(sys.argv) > 1 else "/certs"
EXTRA = [s.strip() for s in os.environ.get("CERT_EXTRA_SANS", "").split(",") if s.strip()]


def _name(cn: str) -> x509.Name:
    return x509.Name([x509.NameAttribute(NameOID.ORGANIZATION_NAME, "EasyCab SD 24/25"),
                      x509.NameAttribute(NameOID.COMMON_NAME, cn)])


def _write(path: str, data: bytes, private: bool = False):
    with open(path, "wb") as fh:
        fh.write(data)
    os.chmod(path, 0o640 if private else 0o644)


def _san(names):
    out = []
    for n in names:
        try:
            out.append(x509.IPAddress(ipaddress.ip_address(n)))
        except ValueError:
            out.append(x509.DNSName(n))
    return x509.SubjectAlternativeName(out)


def main():
    os.makedirs(OUT, exist_ok=True)
    if os.path.exists(os.path.join(OUT, "central.crt")):
        print("Certificados ya presentes, nada que hacer")
        return
    now = dt.datetime.now(dt.timezone.utc)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_cert = (x509.CertificateBuilder().subject_name(_name("EasyCab Root CA")).issuer_name(_name("EasyCab Root CA"))
               .public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
               .not_valid_before(now - dt.timedelta(minutes=5)).not_valid_after(now + dt.timedelta(days=825))
               .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
               .sign(ca_key, hashes.SHA256()))
    _write(os.path.join(OUT, "ca.crt"), ca_cert.public_bytes(serialization.Encoding.PEM))
    for name in ("central", "registry"):
        key = ec.generate_private_key(ec.SECP256R1())
        cert = (x509.CertificateBuilder().subject_name(_name(name)).issuer_name(ca_cert.subject)
                .public_key(key.public_key()).serial_number(x509.random_serial_number())
                .not_valid_before(now - dt.timedelta(minutes=5)).not_valid_after(now + dt.timedelta(days=397))
                .add_extension(_san([name, "localhost", "127.0.0.1", *EXTRA]), critical=False)
                .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
                .sign(ca_key, hashes.SHA256()))
        _write(os.path.join(OUT, f"{name}.crt"), cert.public_bytes(serialization.Encoding.PEM))
        _write(os.path.join(OUT, f"{name}.key"), key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()), True)
    print(f"Certificados generados en {OUT}")


if __name__ == "__main__":
    main()
