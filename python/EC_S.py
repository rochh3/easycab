#!/usr/bin/env python3
"""EC_S — sensores del vehículo (lidar, proximidad, semáforos...).

Uso:
    python EC_S.py <ec_de_ip:puerto> [--id N]

Envía cada segundo al Digital Engine ``SENSOR#OK`` o ``SENSOR#KO#<incidencia>`` usando
el protocolo de tramas. Las incidencias se provocan en tiempo de ejecución desde la
consola web (botones) o, si hay terminal, pulsando una tecla.
"""
from __future__ import annotations

import argparse
import os
import socket
import sys
import threading
import time

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from easycab.common import protocol as P
from easycab.common.webapi import LogBuffer, serve, wait_forever

INCIDENTS = {
    "obstacle": "Obstáculo al frente",
    "red_light": "Semáforo en rojo",
    "pedestrian": "Peatón cruzando",
    "vehicle": "Vehículo cercano",
    "other": "Anomalía en sensores",
}
KEYS = {"1": "obstacle", "2": "red_light", "3": "pedestrian", "4": "vehicle"}


class Sensors:
    def __init__(self, args):
        self.args = args
        self.host, self.port = args.de.rsplit(":", 1)
        self.log = LogBuffer(f"EC_S {args.id or ''}".strip())
        self.incident: str | None = None
        self.connected = False
        self.sent = 0
        self.lock = threading.Lock()

    def start(self):
        serve(build_api(self), "0.0.0.0", self.args.http_port)
        threading.Thread(target=self._loop, daemon=True).start()
        if sys.stdin.isatty():
            threading.Thread(target=self._keyboard, daemon=True).start()
        wait_forever()

    def set_incident(self, kind: str | None):
        with self.lock:
            self.incident = kind
        if kind:
            self.log.warn(f"Incidencia provocada: {INCIDENTS[kind]}")
        else:
            self.log.ok("Incidencia resuelta: todo OK")

    def _keyboard(self):
        import termios
        import tty
        fd = sys.stdin.fileno()
        old = termios.tcgetattr(fd)
        try:
            tty.setcbreak(fd)
            while True:
                ch = sys.stdin.read(1)
                if ch in KEYS:
                    self.set_incident(KEYS[ch])
                else:
                    self.set_incident(None if self.incident else "other")
        finally:
            termios.tcsetattr(fd, termios.TCSADRAIN, old)

    def _loop(self):
        while True:
            try:
                sock = socket.create_connection((self.host, int(self.port)), timeout=5)
                ch = P.Channel(sock, timeout=5)
                ch.client_handshake()
                self.connected = True
                self.log.ok(f"Conectado al Digital Engine {self.host}:{self.port}")
                while True:
                    with self.lock:
                        inc = self.incident
                    msg = P.join("SENSOR", "KO", INCIDENTS[inc]) if inc else P.join("SENSOR", "OK")
                    ch.send_frame(msg)
                    self.sent += 1
                    time.sleep(1)
            except (OSError, P.ProtocolError, ConnectionError):
                if self.connected:
                    self.log.error("Conexión con el Digital Engine perdida; reintentando...")
                self.connected = False
                time.sleep(2)

    def status(self):
        return {"id": self.args.id, "de": self.args.de, "connected": self.connected, "sent": self.sent,
                "incident": self.incident, "incident_label": INCIDENTS.get(self.incident or "", None),
                "status": "KO" if self.incident else "OK", "incidents": INCIDENTS, "log": self.log.list()}


class IncidentBody(BaseModel):
    type: str


def build_api(s: Sensors) -> FastAPI:
    app = FastAPI(title="EC_S sensores")

    @app.get("/status")
    def status():
        return s.status()

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.post("/incident")
    def incident(body: IncidentBody):
        if body.type not in INCIDENTS:
            raise HTTPException(422, "Tipo de incidencia desconocido")
        s.set_incident(body.type)
        return {"ok": True}

    @app.post("/clear")
    def clear():
        s.set_incident(None)
        return {"ok": True}

    return app


def main():
    ap = argparse.ArgumentParser(description="EC_S - sensores del taxi")
    ap.add_argument("de", help="IP:puerto del EC_DE")
    ap.add_argument("--id", type=int, default=int(os.environ.get("EC_TAXI_ID", "0")) or None)
    ap.add_argument("--http-port", type=int, default=int(os.environ.get("EC_HTTP_PORT", "8080")))
    Sensors(ap.parse_args()).start()


if __name__ == "__main__":
    main()
