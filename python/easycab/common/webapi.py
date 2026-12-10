"""Utilidades compartidas: servidor HTTP embebido y buffer de logs para la consola web."""
from __future__ import annotations

import threading
import time
from collections import deque

import uvicorn


def serve(app, host: str, port: int, ssl_certfile: str | None = None, ssl_keyfile: str | None = None):
    """Arranca uvicorn en un hilo daemon y devuelve el servidor."""
    config = uvicorn.Config(app, host=host, port=port, log_level="warning", access_log=False,
                            ssl_certfile=ssl_certfile, ssl_keyfile=ssl_keyfile)
    server = uvicorn.Server(config)
    threading.Thread(target=server.run, name=f"http-{port}", daemon=True).start()
    return server


class LogBuffer:
    """Últimos eventos del módulo, para mostrarlos en su consola web."""

    def __init__(self, name: str, size: int = 150):
        self.name = name
        self.items = deque(maxlen=size)
        self._seq = 0
        self._lock = threading.Lock()

    def add(self, msg: str, level: str = "INFO") -> None:
        with self._lock:
            self._seq += 1
            self.items.append({"id": self._seq, "ts": time.time(), "level": level, "msg": msg})
        print(f"[{self.name}] {level:<5} {msg}", flush=True)

    def info(self, msg): self.add(msg, "INFO")
    def ok(self, msg): self.add(msg, "OK")
    def warn(self, msg): self.add(msg, "WARN")
    def error(self, msg): self.add(msg, "ERROR")

    def list(self) -> list[dict]:
        with self._lock:
            return list(self.items)


def wait_forever():
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        pass
