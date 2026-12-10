#!/usr/bin/env python3
"""EC_Customer — aplicación del cliente.

Uso:
    python EC_Customer.py <kafka_ip:puerto> <id_cliente> [--services FICHERO] [--pos X,Y]

Lee de un fichero los destinos a solicitar. Envía el primero a EC_Central por Kafka y,
tras su conclusión (éxito o fracaso), espera 4 segundos y solicita el siguiente.
"""
from __future__ import annotations

import argparse
import os
import random
import threading
import time
import uuid

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from easycab.common import geometry as G
from easycab.common import kafka_utils as K
from easycab.common.config import load_services
from easycab.common.webapi import LogBuffer, serve, wait_forever

WAIT_BETWEEN = 4.0
RESPONSE_TIMEOUT = 8.0


class Customer:
    def __init__(self, args):
        self.args = args
        self.id = args.customer_id.lower()
        if len(self.id) != 1 or not self.id.isalpha():
            raise SystemExit("El ID de cliente debe ser una letra (a-z)")
        self.log = LogBuffer(f"EC_Customer {self.id}")
        self.x, self.y = G.parse_pos(args.pos) if args.pos else (random.randint(1, 20), random.randint(1, 20))
        path = args.services or f"/config/customers/{self.id}.txt"
        self.queue: list[str] = load_services(path) if os.path.exists(path) else []
        self.loop_services = list(self.queue)
        self.total = len(self.queue)
        self.current: dict | None = None
        self.state = "IDLE"
        self.taxi = None
        self.message = "Listo"
        self.history: list[dict] = []
        self.lock = threading.Lock()
        self.inbox: list[dict] = []
        self.cv = threading.Condition()

    def start(self):
        serve(build_api(self), "0.0.0.0", self.args.http_port)
        K.ensure_topics(self.args.kafka)
        self.producer = K.make_producer(self.args.kafka)
        self.consumer = K.make_consumer(self.args.kafka, f"ec-customer-{self.id}", [K.CUSTOMER_RESPONSES])
        self.log.ok(f"Cliente {self.id} en [{self.x},{self.y}] con {len(self.queue)} servicios")
        threading.Thread(target=self._kafka_loop, daemon=True).start()
        threading.Thread(target=self._heartbeat, daemon=True).start()
        threading.Thread(target=self._service_loop, daemon=True).start()
        wait_forever()

    def _kafka_loop(self):
        while True:
            msg = self.consumer.poll(0.5)
            if msg is None or msg.error():
                continue
            data = K.decode(msg)
            if isinstance(data, dict) and data.get("customer_id") == self.id:
                with self.cv:
                    self.inbox.append(data)
                    self.cv.notify_all()

    def _wait(self, req_id: str, types: tuple[str, ...], timeout: float | None) -> dict | None:
        deadline = time.time() + timeout if timeout else None
        with self.cv:
            while True:
                for i, m in enumerate(self.inbox):
                    if m.get("req_id") == req_id and m.get("type") in types:
                        return self.inbox.pop(i)
                # descartar respuestas de otras peticiones
                self.inbox = [m for m in self.inbox if m.get("req_id") == req_id]
                remaining = None if deadline is None else deadline - time.time()
                if remaining is not None and remaining <= 0:
                    return None
                self.cv.wait(remaining if remaining is not None else 1.0)

    def _send(self, obj):
        obj.update(customer_id=self.id, x=self.x, y=self.y, pending=len(self.queue), ts=time.time())
        K.send(self.producer, K.CUSTOMER_REQUESTS, obj, key=self.id)

    def _heartbeat(self):
        while True:
            with self.lock:
                req = dict(self.current) if self.current else None
            self._send({"type": "HEARTBEAT", "request": req})
            time.sleep(2)

    def _service_loop(self):
        time.sleep(self.args.start_delay)
        while True:
            with self.lock:
                if not self.queue and self.args.loop and self.loop_services:
                    self.queue = list(self.loop_services)
                    self.total += len(self.queue)
                    self.log.info("Modo loop: se vuelven a solicitar los servicios del fichero")
                dest = self.queue.pop(0) if self.queue else None
            if dest is None:
                if self.state != "FINISHED":
                    self.state, self.message = "FINISHED", "Sin más servicios pendientes"
                    self.log.info("No quedan servicios en el fichero")
                time.sleep(1)
                continue
            self._do_service(dest)
            time.sleep(WAIT_BETWEEN)

    def _do_service(self, dest: str):
        req_id = uuid.uuid4().hex[:12]
        started = time.time()
        with self.lock:
            self.current = {"req_id": req_id, "dest": dest}
            self.state, self.taxi, self.message = "REQUESTING", None, f"Solicitando taxi a {dest}..."
        self.log.info(f"Solicito servicio a {dest} desde [{self.x},{self.y}]")
        resp, attempt = None, 0
        while resp is None:
            attempt += 1
            self._send({"type": "REQUEST", "req_id": req_id, "dest": dest})
            resp = self._wait(req_id, ("RESPONSE",), RESPONSE_TIMEOUT)
            if resp:
                break
            self.log.warn(f"Sin respuesta de EC_Central (intento {attempt}); reintentando")
            self.message = "EC_Central no responde, reintentando..."
        result = {"dest": dest, "req_id": req_id, "started": started}
        if resp["status"] != "OK":
            self.log.error(f"Servicio DENEGADO (KO): {resp.get('message')}")
            with self.lock:
                self.state, self.message, self.current = "DENIED", f"KO · {resp.get('message')}", None
            self.history.append({**result, "status": "KO", "message": resp.get("message"), "ended": time.time()})
            return
        self.taxi = resp.get("taxi")
        self.log.ok(f"Servicio ACEPTADO (OK): taxi {self.taxi} en camino")
        with self.lock:
            self.state, self.message = "ASSIGNED", f"OK · Taxi {self.taxi} en camino"
        while True:
            m = self._wait(req_id, ("END", "PICKED", "RESPONSE"), None)
            if m["type"] == "PICKED":
                self.state, self.message = "ONBOARD", f"A bordo del taxi {m.get('taxi')} → {dest}"
                self.log.ok(self.message)
            elif m["type"] == "RESPONSE" and m.get("status") == "OK":
                if m.get("taxi") != self.taxi:
                    self.taxi = m.get("taxi")
                    self.state, self.message = "ASSIGNED", f"Reasignado: taxi {self.taxi} en camino"
                    self.log.warn(self.message)
            elif m["type"] == "END":
                break
        if m.get("x"):
            self.x, self.y = m["x"], m["y"]
        ok = m.get("status") == "OK"
        (self.log.ok if ok else self.log.error)(f"Servicio finalizado ({m.get('status')}): {m.get('message')}")
        with self.lock:
            self.state = "DONE" if ok else "INTERRUPTED"
            self.message, self.current = m.get("message"), None
        self.history.append({**result, "status": m.get("status"), "message": m.get("message"),
                             "taxi": self.taxi, "ended": time.time()})
        self.taxi = None

    def add_service(self, dest: str):
        with self.lock:
            self.queue.append(dest)
            self.total += 1
        self.log.info(f"Nuevo destino añadido a la cola: {dest}")

    def status(self):
        with self.lock:
            return {"id": self.id, "x": self.x, "y": self.y, "state": self.state, "message": self.message,
                    "current": self.current, "taxi": self.taxi, "queue": list(self.queue), "total": self.total,
                    "history": self.history[-20:], "log": self.log.list()}


class ServiceBody(BaseModel):
    dest: str


def build_api(c: Customer) -> FastAPI:
    app = FastAPI(title=f"EC_Customer {c.id}")

    @app.get("/status")
    def status():
        return c.status()

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.post("/services")
    def add(body: ServiceBody):
        dest = body.dest.strip().upper()
        if len(dest) != 1 or not dest.isalpha():
            raise HTTPException(422, "El destino debe ser una localización (A-Z)")
        c.add_service(dest)
        return {"ok": True}

    return app


def main():
    ap = argparse.ArgumentParser(description="EC_Customer - cliente de EasyCab")
    ap.add_argument("kafka", help="IP:puerto del broker Kafka")
    ap.add_argument("customer_id", help="ID del cliente (letra minúscula)")
    ap.add_argument("--services", help="Fichero de servicios (un ID de localización por línea)")
    ap.add_argument("--pos", default=os.environ.get("EC_POS"), help="Posición inicial X,Y")
    ap.add_argument("--start-delay", type=float, default=float(os.environ.get("EC_START_DELAY", "0")),
                    help="Segundos de espera antes del primer servicio")
    ap.add_argument("--loop", action="store_true", default=os.environ.get("EC_LOOP", "0") == "1",
                    help="Repetir indefinidamente los servicios del fichero")
    ap.add_argument("--http-port", type=int, default=int(os.environ.get("EC_HTTP_PORT", "8080")))
    Customer(ap.parse_args()).start()


if __name__ == "__main__":
    main()
