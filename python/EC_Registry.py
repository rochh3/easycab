#!/usr/bin/env python3
"""EC_Registry — alta y baja de taxis (API REST sobre HTTPS).

Endpoints:
    PUT    /taxis/{id}   alta (cabecera X-Enroll-Key). Devuelve la credencial del taxi una sola vez.
    DELETE /taxis/{id}   baja (cabecera X-Taxi-Secret del propio taxi, o X-Admin-Token)
    GET    /taxis        listado de taxis registrados (sin datos sensibles)
    GET    /taxis/{id}   estado de registro de un taxi

La credencial se guarda en la BD como hash PBKDF2 con sal; el canal es TLS.
"""
from __future__ import annotations

import argparse
import hmac
import os

from fastapi import FastAPI, Header, HTTPException, Path, Request

from easycab.common import crypto as C
from easycab.common.audit import AuditLog
from easycab.common.db import Database
from easycab.common.webapi import serve, wait_forever


def build_api(db: Database, audit: AuditLog, enroll_key: str, admin_token: str) -> FastAPI:
    app = FastAPI(title="EC_Registry · EasyCab", version="2.0")
    TaxiId = Path(..., ge=0, le=99)

    def ip(req: Request) -> str:
        return req.client.host if req.client else "-"

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/taxis")
    def list_taxis():
        return [{"id": t["id"], "registered_at": t["registered_at"]} for t in db.list_taxis()]

    @app.get("/taxis/{tid}")
    def get_taxi(req: Request, tid: int = TaxiId):
        t = db.get_taxi(tid)
        if not t:
            raise HTTPException(404, "Taxi no registrado")
        return {"id": t["id"], "registered": True, "registered_at": t["registered_at"]}

    @app.put("/taxis/{tid}", status_code=201)
    def register(req: Request, tid: int = TaxiId, x_enroll_key: str | None = Header(None),
                 x_taxi_secret: str | None = Header(None)):
        actor = f"Taxi {tid}"
        if enroll_key and not (x_enroll_key and hmac.compare_digest(x_enroll_key, enroll_key)):
            audit.log("Alta rechazada", "Clave de enrolamiento de flota inválida", actor=actor, ip=ip(req),
                      level="WARN")
            raise HTTPException(403, "Clave de enrolamiento inválida")
        existing = db.get_taxi(tid)
        if existing:
            if not (x_taxi_secret and C.verify_secret(x_taxi_secret, existing["cred_hash"], existing["cred_salt"])):
                audit.log("Alta rechazada", "ID ya registrado por otro taxi", actor=actor, ip=ip(req), level="WARN")
                raise HTTPException(409, "Ese ID de taxi ya está registrado")
        secret = C.new_secret()
        h, salt = C.hash_secret(secret)
        db.register_taxi(tid, h, salt)
        audit.log("Alta de taxi" if not existing else "Rotación de credencial",
                  "Credencial emitida (almacenada como hash PBKDF2)", actor=actor, ip=ip(req), level="OK")
        return {"id": tid, "secret": secret, "registered": True}

    @app.delete("/taxis/{tid}")
    def unregister(req: Request, tid: int = TaxiId, x_taxi_secret: str | None = Header(None),
                   x_admin_token: str | None = Header(None)):
        actor = f"Taxi {tid}"
        t = db.get_taxi(tid)
        if not t:
            raise HTTPException(404, "Taxi no registrado")
        is_admin = bool(admin_token and x_admin_token and hmac.compare_digest(x_admin_token, admin_token))
        is_owner = bool(x_taxi_secret and C.verify_secret(x_taxi_secret, t["cred_hash"], t["cred_salt"]))
        if not (is_admin or is_owner):
            audit.log("Baja rechazada", "Credencial inválida", actor=actor, ip=ip(req), level="WARN")
            raise HTTPException(403, "Credencial inválida")
        db.delete_taxi(tid)
        audit.log("Baja de taxi", "Taxi eliminado del registro" + (" (operador)" if is_admin else ""),
                  actor=actor, ip=ip(req), level="WARN")
        return {"id": tid, "registered": False}

    return app


def main():
    ap = argparse.ArgumentParser(description="EC_Registry - registro de taxis")
    ap.add_argument("--port", type=int, default=int(os.environ.get("EC_REGISTRY_PORT", "8443")))
    ap.add_argument("--db", default=os.environ.get("EC_DB", "/data/easycab.db"))
    ap.add_argument("--cert", default="/certs/registry.crt")
    ap.add_argument("--key", default="/certs/registry.key")
    ap.add_argument("--data-dir", default=os.environ.get("EC_DATA", "/data"))
    args = ap.parse_args()
    db = Database(args.db)
    audit = AuditLog("EC_Registry", os.path.join(args.data_dir, "audit_registry.log"), db)
    app = build_api(db, audit, os.environ.get("ENROLL_KEY", ""), os.environ.get("ADMIN_TOKEN", ""))
    serve(app, "0.0.0.0", args.port, ssl_certfile=args.cert, ssl_keyfile=args.key)
    audit.log("Arranque", f"EC_Registry escuchando en HTTPS :{args.port}", level="OK")
    wait_forever()


if __name__ == "__main__":
    main()
