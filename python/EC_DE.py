#!/usr/bin/env python3
"""EC_DE — Digital Engine (cerebro del taxi).

Uso:
    python EC_DE.py <central_ip:puerto> <kafka_ip:puerto> <ec_s_ip:puerto> <id_taxi> [opciones]

* Se registra/da de baja en EC_Registry vía API REST sobre HTTPS.
* Se autentica en EC_Central por socket TLS (protocolo STX/ETX/LRC) y recibe un
  token (solo en memoria) y las claves AES de sesión.
* Escucha a sus sensores (EC_S) por socket en <ec_s_ip:puerto>.
* Publica sus movimientos cifrados en Kafka y obedece las instrucciones de la central.
* Expone una consola web (API HTTP) con el menú del taxi.
"""
from __future__ import annotations

import argparse
import os
import socket
import ssl
import threading
import time

import requests
from fastapi import FastAPI, HTTPException

from easycab.common import crypto as C
from easycab.common import geometry as G
from easycab.common import kafka_utils as K
from easycab.common import protocol as P
from easycab.common.webapi import LogBuffer, serve, wait_forever

SENSOR_TIMEOUT = 3.0
HEARTBEAT = 1.0


class DigitalEngine:
    def __init__(self, args):
        self.args = args
        self.id = args.taxi_id
        if not 0 <= self.id <= 99:
            raise SystemExit("El ID de taxi debe estar entre 0 y 99")
        self.central_host, self.central_port = args.central.rsplit(":", 1)
        self.sensor_host, self.sensor_port = args.sensors.rsplit(":", 1)
        self.cred_path = os.path.join(args.cred_dir, f"taxi_{self.id}.cred")
        self.log = LogBuffer(f"EC_DE {self.id}")
        self.lock = threading.RLock()
        # sesión (solo en memoria; el token NUNCA se persiste)
        self.token: str | None = None
        self.key: bytes | None = None
        self.bkey: bytes | None = None
        self.out_n = 0
        self.in_n = 0
        self.auth_error: str | None = None
        self.want_session = args.auto
        # navegación
        self.x: int | None = None
        self.y: int | None = None
        self.target: tuple[int, int] | None = None
        self.label: str | None = None
        self.kind: str | None = None
        self.seq = -1
        self.manual_stop = False
        self.moving = False
        self.steps = 0
        # sensores
        self.sensor_status = "DESCONECTADO"
        self.sensor_detail = ""
        self.sensor_last = 0.0
        self.sensor_peer = None
        # mapa recibido
        self.map = None
        self.map_ts = 0.0
        self.map_fail = 0
        self.producer = None
        self._last_pub = 0.0

    # ============================================================== arranque
    def start(self):
        serve(build_api(self), "0.0.0.0", self.args.http_port)
        self.log.info(f"Consola web en el puerto {self.args.http_port}")
        threading.Thread(target=self._sensor_server, daemon=True).start()
        K.ensure_topics(self.args.kafka)
        self.producer = K.make_producer(self.args.kafka)
        self.consumer = K.make_consumer(self.args.kafka, f"ec-de-{self.id}", [K.TAXI_INSTRUCTIONS, K.MAP_UPDATES])
        self.log.ok("Conectado a Kafka")
        threading.Thread(target=self._kafka_loop, daemon=True).start()
        threading.Thread(target=self._drive_loop, daemon=True).start()
        if self.args.auto:
            threading.Thread(target=self._auto_loop, daemon=True).start()
        wait_forever()

    # ============================================================= registry
    def _secret(self) -> str | None:
        try:
            with open(self.cred_path, encoding="utf-8") as fh:
                return fh.read().strip() or None
        except FileNotFoundError:
            return None

    def register(self) -> str:
        url = f"{self.args.registry}/taxis/{self.id}"
        headers = {"X-Enroll-Key": self.args.enroll_key}
        secret = self._secret()
        if secret:
            headers["X-Taxi-Secret"] = secret
        try:
            r = requests.put(url, headers=headers, timeout=6, verify=self.args.ca)
        except requests.RequestException as exc:
            self.log.error(f"EC_Registry no disponible: {exc.__class__.__name__}")
            raise RuntimeError("EC_Registry no disponible") from exc
        if r.status_code not in (200, 201):
            detail = r.json().get("detail", r.text) if r.headers.get("content-type", "").startswith("application/json") else r.text
            self.log.error(f"Registro rechazado ({r.status_code}): {detail}")
            raise RuntimeError(f"Registro rechazado: {detail}")
        data = r.json()
        os.makedirs(os.path.dirname(self.cred_path), exist_ok=True)
        fd = os.open(self.cred_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as fh:
            fh.write(data["secret"])
        self.log.ok("Registrado en EC_Registry por HTTPS; credencial guardada (0600)")
        return "Taxi registrado"

    def unregister(self) -> str:
        secret = self._secret()
        if not secret:
            raise RuntimeError("Este taxi no tiene credenciales: no está registrado")
        if self.token:
            self.logout()
        try:
            r = requests.delete(f"{self.args.registry}/taxis/{self.id}", headers={"X-Taxi-Secret": secret},
                                timeout=6, verify=self.args.ca)
        except requests.RequestException as exc:
            raise RuntimeError("EC_Registry no disponible") from exc
        if r.status_code not in (200, 204, 404):
            raise RuntimeError(f"Baja rechazada ({r.status_code})")
        os.remove(self.cred_path)
        self.want_session = False
        self.log.ok("Baja completada en EC_Registry; credencial eliminada")
        return "Taxi dado de baja"

    # ========================================================= autenticación
    def _tls_channel(self) -> P.Channel:
        ctx = ssl.create_default_context(cafile=self.args.ca)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        raw = socket.create_connection((self.central_host, int(self.central_port)), timeout=6)
        conn = ctx.wrap_socket(raw, server_hostname=self.args.tls_name or self.central_host)
        ch = P.Channel(conn, timeout=8)
        ch.client_handshake()
        return ch

    def authenticate(self) -> str:
        secret = self._secret()
        if not secret:
            raise RuntimeError("Primero hay que registrarse en EC_Registry")
        with self.lock:
            pos = (self.x, self.y) if self.x else ("", "")
        try:
            ch = self._tls_channel()
            try:
                answer = ch.request(P.join("AUTH", self.id, secret, *pos))
            finally:
                ch.close()
        except (OSError, P.ProtocolError, ssl.SSLError) as exc:
            self.auth_error = "EC_Central no disponible"
            raise RuntimeError(f"No se pudo contactar con EC_Central: {exc.__class__.__name__}") from exc
        parts = P.split(answer)
        if parts[0] != "OK":
            self.auth_error = parts[1] if len(parts) > 1 else "Denegado"
            self.log.warn(f"Autenticación denegada: {self.auth_error}")
            raise RuntimeError(self.auth_error)
        with self.lock:
            self.token, self.key, self.bkey = parts[1], C.b64d(parts[2]), C.b64d(parts[3])
            self.x, self.y = int(parts[4]), int(parts[5])
            self.out_n = self.in_n = 0
            self.seq = -1
            self.target = self.label = self.kind = None
            self.manual_stop = False
            self.map_fail = 0
            self.auth_error = None
            self.want_session = True
        self.log.ok(f"Autenticado en EC_Central (TLS). Token {C.mask(self.token)} en [{self.x},{self.y}]")
        self._publish("AUTH")
        return "Autenticado"

    def logout(self) -> str:
        with self.lock:
            token = self.token
            self._drop_session("Sesión cerrada por el taxi")
            self.want_session = False
        if token:
            try:
                ch = self._tls_channel()
                try:
                    ch.request(P.join("LOGOUT", self.id, token))
                finally:
                    ch.close()
            except (OSError, P.ProtocolError, ssl.SSLError):
                pass
        return "Sesión cerrada"

    def _drop_session(self, reason: str):
        if self.token:
            self.log.warn(f"Sesión finalizada: {reason}")
        self.token = self.key = self.bkey = None
        self.target = self.label = self.kind = None
        self.moving = False

    def _auto_loop(self):
        """Modo automático: registrarse si hace falta y (re)autenticarse."""
        while True:
            try:
                if self.want_session and not self.token:
                    if not self._secret():
                        self.register()
                    self.authenticate()
            except RuntimeError:
                pass
            time.sleep(5 if not self.auth_error else 10)

    # =============================================================== sensores
    def _sensor_server(self):
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind((self.sensor_host, int(self.sensor_port)))
        srv.listen(4)
        self.log.info(f"Esperando sensores EC_S en {self.sensor_host}:{self.sensor_port}")
        threading.Thread(target=self._sensor_watchdog, daemon=True).start()
        while True:
            conn, addr = srv.accept()
            threading.Thread(target=self._sensor_conn, args=(conn, addr), daemon=True).start()

    def _sensor_conn(self, conn, addr):
        ch = P.Channel(conn, timeout=SENSOR_TIMEOUT)
        try:
            ch.server_handshake()
            self.sensor_peer = f"{addr[0]}:{addr[1]}"
            self.log.ok(f"Sensores conectados desde {self.sensor_peer}")
            while True:
                data = ch.receive_frame()
                if data is None:
                    break
                parts = P.split(data)
                if parts[0] != "SENSOR" or len(parts) < 2:
                    continue
                status = "OK" if parts[1] == "OK" else "KO"
                detail = parts[2] if len(parts) > 2 else ""
                self._set_sensor(status, detail)
        except (OSError, P.ProtocolError, ConnectionError):
            pass
        finally:
            ch.close(send_eot=False)
            self.log.warn("Conexión con sensores perdida")
            self._set_sensor("DESCONECTADO", "Sin señal de EC_S")

    def _set_sensor(self, status: str, detail: str):
        with self.lock:
            self.sensor_last = time.time()
            changed = (status, detail) != (self.sensor_status, self.sensor_detail)
            self.sensor_status, self.sensor_detail = status, detail
        if changed:
            if status == "OK":
                self.log.ok("Sensores OK: ruta despejada")
            else:
                self.log.warn(f"Sensores {status}: {detail or 'incidencia'} → parada inmediata")
            self._publish("SENSOR")

    def _sensor_watchdog(self):
        while True:
            time.sleep(1)
            if self.sensor_status != "DESCONECTADO" and time.time() - self.sensor_last > SENSOR_TIMEOUT:
                self._set_sensor("DESCONECTADO", "Sin señal de EC_S")

    # ================================================================== kafka
    def _publish(self, event: str):
        with self.lock:
            if not self.token or not self.producer:
                return
            self.out_n += 1
            payload = {"token": self.token, "n": self.out_n, "x": self.x, "y": self.y, "moving": self.moving,
                       "seq": self.seq, "sensors": self.sensor_status, "sensor_detail": self.sensor_detail,
                       "event": event, "ts": time.time()}
            env = {"taxi_id": self.id, "payload": C.encrypt_json(self.key, payload, f"upd:{self.id}")}
            self._last_pub = time.time()
        K.send(self.producer, K.TAXI_UPDATES, env, key=str(self.id))

    def _kafka_loop(self):
        while True:
            msg = self.consumer.poll(0.5)
            if msg is None or msg.error():
                continue
            data = K.decode(msg)
            if not isinstance(data, dict):
                continue
            if msg.topic() == K.MAP_UPDATES:
                self._on_map(data)
            elif data.get("taxi_id") == self.id:
                self._on_instruction(data)

    def _on_map(self, data):
        with self.lock:
            if not self.bkey:
                return
            try:
                self.map = C.decrypt_json(self.bkey, data.get("payload", ""), "map")
                self.map_ts, self.map_fail = time.time(), 0
            except C.CryptoError:
                self.map_fail += 1
                if self.map_fail == 3:
                    # La central ha cambiado de clave: se ha reiniciado. Reautenticamos.
                    self.log.warn("Mapa no descifrable: la central se ha reiniciado → reautenticando")
                    self._drop_session("Central reiniciada")
                    self.want_session = True
                    threading.Thread(target=self._safe_auth, daemon=True).start()

    def _safe_auth(self):
        try:
            self.authenticate()
        except RuntimeError:
            pass

    def _on_instruction(self, data):
        if data.get("type") == "REAUTH":
            with self.lock:
                if self.token:
                    self.log.warn("La central no reconoce la sesión → reautenticando")
                    self._drop_session("Sesión desconocida por la central")
                    threading.Thread(target=self._safe_auth, daemon=True).start()
            return
        with self.lock:
            if not self.key:
                return
            try:
                ins = C.decrypt_json(self.key, data.get("payload", ""), f"instr:{self.id}")
            except C.CryptoError:
                self.log.error("Instrucción rechazada: no se puede verificar (¿MITM?)")
                return
            if int(ins.get("n", 0)) <= self.in_n:
                self.log.error("Instrucción repetida descartada (replay)")
                return
            self.in_n = int(ins["n"])
            if ins.get("type") == "JOB":
                old = (self.target, self.manual_stop)
                self.seq = ins["seq"]
                self.target = tuple(ins["target"]) if ins.get("target") else None
                self.label, self.kind = ins.get("label"), ins.get("kind")
                self.manual_stop = bool(ins.get("stop"))
                if old != (self.target, self.manual_stop):
                    if self.manual_stop and not old[1]:
                        self.log.warn("Orden de la central: PARAR")
                    elif old[1] and not self.manual_stop:
                        self.log.ok("Orden de la central: REANUDAR")
                    if self.target and self.target != old[0]:
                        what = {"PICKUP": "recoger cliente", "DROPOFF": "llevar cliente", "BASE": "volver a base",
                                "MANUAL": "ir a destino"}.get(self.kind, "destino")
                        self.log.info(f"Nueva ruta: {what} {self.label} → {list(self.target)}")
            elif ins.get("type") == "REVOKE":
                self._drop_session(ins.get("reason", "Token revocado"))
                self.want_session = self.args.auto
                self.auth_error = ins.get("reason")
        self._publish("ACK")

    # ============================================================ conducción
    def _drive_loop(self):
        last_step = 0.0
        while True:
            time.sleep(0.1)
            now = time.time()
            publish = None
            with self.lock:
                if not self.token or self.x is None:
                    continue
                can_move = (self.target is not None and (self.x, self.y) != self.target and not self.manual_stop
                            and self.sensor_status == "OK")
                if can_move != self.moving:
                    self.moving = can_move
                    publish = "STATE"
                if can_move and now - last_step >= self.args.step:
                    last_step = now
                    self.x, self.y = G.step_towards((self.x, self.y), self.target)
                    self.steps += 1
                    if (self.x, self.y) == self.target:
                        self.moving = False
                        self.log.ok(f"Destino alcanzado {self.label} [{self.x},{self.y}]")
                    publish = "MOVE"
                elif publish is None and now - self._last_pub >= HEARTBEAT:
                    publish = "HEARTBEAT"
            if publish:
                self._publish(publish)

    # ================================================================ estado
    def status(self) -> dict:
        with self.lock:
            central_ok = bool(self.token) and time.time() - self.map_ts < 5
            state = "OFFLINE"
            if self.token:
                state = ("RUN" if self.moving else "STOPPED" if self.manual_stop else
                         "INCIDENT" if self.sensor_status != "OK" else "WAIT" if self.target and
                         (self.x, self.y) != self.target else "END")
            return {
                "id": self.id, "registered": self._secret() is not None, "authenticated": bool(self.token),
                "token": C.mask(self.token), "auth_error": self.auth_error, "auto": self.args.auto,
                "x": self.x, "y": self.y, "target": list(self.target) if self.target else None,
                "label": self.label, "kind": self.kind, "moving": self.moving, "manual_stop": self.manual_stop,
                "state": state, "color": "green" if self.moving else "red", "steps": self.steps,
                "sensors": self.sensor_status, "sensor_detail": self.sensor_detail, "sensor_peer": self.sensor_peer,
                "central_link": central_ok, "map": self.map if self.token else None,
                "log": self.log.list(),
            }


def build_api(de: DigitalEngine) -> FastAPI:
    app = FastAPI(title=f"EC_DE taxi {de.id}")

    def run(fn):
        try:
            return {"ok": True, "result": fn()}
        except RuntimeError as exc:
            raise HTTPException(409, str(exc)) from None

    @app.get("/status")
    def status():
        return de.status()

    @app.get("/health")
    def health():
        return {"status": "ok", "id": de.id}

    @app.post("/register")
    def register():
        return run(de.register)

    @app.post("/unregister")
    def unregister():
        return run(de.unregister)

    @app.post("/auth")
    def auth():
        return run(de.authenticate)

    @app.post("/logout")
    def logout():
        return run(de.logout)

    return app


def main():
    ap = argparse.ArgumentParser(description="EC_DE - Digital Engine del taxi")
    ap.add_argument("central", help="IP:puerto de EC_Central")
    ap.add_argument("kafka", help="IP:puerto del broker Kafka")
    ap.add_argument("sensors", help="IP:puerto donde escuchar a EC_S")
    ap.add_argument("taxi_id", type=int, help="ID del taxi [0..99]")
    ap.add_argument("--registry", default=os.environ.get("EC_REGISTRY_URL", "https://registry:8443"))
    ap.add_argument("--enroll-key", default=os.environ.get("ENROLL_KEY", ""))
    ap.add_argument("--ca", default="/certs/ca.crt")
    ap.add_argument("--tls-name", default=os.environ.get("CENTRAL_TLS_NAME"))
    ap.add_argument("--cred-dir", default=os.environ.get("EC_CRED_DIR", "/creds"))
    ap.add_argument("--http-port", type=int, default=int(os.environ.get("EC_HTTP_PORT", "8080")))
    ap.add_argument("--step", type=float, default=float(os.environ.get("EC_STEP", "1.0")),
                    help="Segundos por movimiento")
    ap.add_argument("--auto", action="store_true", default=os.environ.get("EC_AUTO", "0") == "1",
                    help="Registrarse y autenticarse automáticamente")
    DigitalEngine(ap.parse_args()).start()


if __name__ == "__main__":
    main()
