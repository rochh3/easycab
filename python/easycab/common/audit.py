"""Registro de auditoría estructurado.

Cada evento contiene: fecha y hora, quién (actor) y desde dónde (IP), qué acción
y los parámetros/descripción. Se escribe en JSON Lines (formato fácil de
ingerir por un SIEM) y en la tabla ``audit`` de la BD.
"""
from __future__ import annotations

import json
import os
import threading
from collections import deque

from .db import Database, now_iso


class AuditLog:
    def __init__(self, module: str, path: str, db: Database | None = None, on_event=None):
        self.module = module
        self.path = path
        self.db = db
        self.on_event = on_event
        self.recent = deque(maxlen=200)
        self._lock = threading.Lock()
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)

    def log(self, action: str, details: str = "", actor: str = "", ip: str = "", level: str = "INFO") -> dict:
        entry = {"ts": now_iso(), "module": self.module, "ip": ip or "-", "actor": actor or self.module,
                 "action": action, "level": level, "details": details}
        with self._lock:
            with open(self.path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
            if self.db is not None:
                try:
                    entry["id"] = self.db.add_audit(entry)
                except Exception:  # noqa: BLE001 - la auditoría a fichero no debe caer por la BD
                    pass
            self.recent.append(entry)
        if self.on_event:
            self.on_event(entry)
        return entry
