"""Base de datos compartida por EC_Central y EC_Registry (SQLite en modo WAL)."""
from __future__ import annotations

import sqlite3
import threading
from datetime import datetime, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS taxis (
    id            INTEGER PRIMARY KEY CHECK (id BETWEEN 0 AND 99),
    cred_hash     TEXT NOT NULL,
    cred_salt     TEXT NOT NULL,
    registered_at TEXT NOT NULL,
    last_x        INTEGER NOT NULL DEFAULT 1,
    last_y        INTEGER NOT NULL DEFAULT 1,
    last_state    TEXT NOT NULL DEFAULT 'IDLE'
);
-- Tokens en vigor: solo el hash y solo mientras no expiran (tabla temporal).
CREATE TABLE IF NOT EXISTS tokens (
    taxi_id    INTEGER PRIMARY KEY,
    token_hash TEXT NOT NULL,
    issued_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    ts        TEXT NOT NULL,
    source_ip TEXT,
    actor     TEXT,
    module    TEXT,
    action    TEXT NOT NULL,
    level     TEXT NOT NULL,
    details   TEXT
);
CREATE INDEX IF NOT EXISTS audit_ts ON audit(id);
"""


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="milliseconds")


class Database:
    def __init__(self, path: str):
        self.path = path
        self._lock = threading.Lock()
        with self._conn() as c:
            c.execute("PRAGMA journal_mode=WAL")
            c.executescript(SCHEMA)

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        conn.row_factory = sqlite3.Row
        return conn

    def _exec(self, sql: str, params=()):
        with self._lock:
            conn = self._conn()
            try:
                return conn.execute(sql, params).fetchall()
            finally:
                conn.close()

    # ------------------------------------------------------------------ taxis
    def register_taxi(self, taxi_id: int, cred_hash: str, cred_salt: str) -> None:
        self._exec(
            "INSERT INTO taxis(id, cred_hash, cred_salt, registered_at) VALUES (?,?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET cred_hash=excluded.cred_hash, cred_salt=excluded.cred_salt",
            (taxi_id, cred_hash, cred_salt, now_iso()))

    def delete_taxi(self, taxi_id: int) -> bool:
        existed = bool(self._exec("SELECT 1 FROM taxis WHERE id=?", (taxi_id,)))
        self._exec("DELETE FROM taxis WHERE id=?", (taxi_id,))
        self._exec("DELETE FROM tokens WHERE taxi_id=?", (taxi_id,))
        return existed

    def get_taxi(self, taxi_id: int):
        rows = self._exec("SELECT * FROM taxis WHERE id=?", (taxi_id,))
        return dict(rows[0]) if rows else None

    def list_taxis(self) -> list[dict]:
        return [dict(r) for r in self._exec(
            "SELECT id, registered_at, last_x, last_y, last_state FROM taxis ORDER BY id")]

    def update_taxi_position(self, taxi_id: int, x: int, y: int, state: str) -> None:
        self._exec("UPDATE taxis SET last_x=?, last_y=?, last_state=? WHERE id=?", (x, y, state, taxi_id))

    # ----------------------------------------------------------------- tokens
    def set_token(self, taxi_id: int, token_hash: str) -> None:
        self._exec("INSERT OR REPLACE INTO tokens(taxi_id, token_hash, issued_at) VALUES (?,?,?)",
                   (taxi_id, token_hash, now_iso()))

    def delete_token(self, taxi_id: int) -> None:
        self._exec("DELETE FROM tokens WHERE taxi_id=?", (taxi_id,))

    def clear_tokens(self) -> None:
        self._exec("DELETE FROM tokens")

    def count_tokens(self) -> int:
        return self._exec("SELECT COUNT(*) AS n FROM tokens")[0]["n"]

    # ------------------------------------------------------------------ audit
    def add_audit(self, entry: dict) -> int:
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.execute(
                    "INSERT INTO audit(ts, source_ip, actor, module, action, level, details) VALUES (?,?,?,?,?,?,?)",
                    (entry["ts"], entry.get("ip"), entry.get("actor"), entry.get("module"),
                     entry["action"], entry["level"], entry.get("details")))
                return cur.lastrowid
            finally:
                conn.close()

    def recent_audit(self, after_id: int = 0, limit: int = 100) -> list[dict]:
        if after_id:
            rows = self._exec("SELECT * FROM audit WHERE id>? ORDER BY id ASC LIMIT ?", (after_id, limit))
        else:
            rows = list(reversed(self._exec("SELECT * FROM audit ORDER BY id DESC LIMIT ?", (limit,))))
        return [dict(r) for r in rows]
