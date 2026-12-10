#!/usr/bin/env python3
"""EC_Central — central de control de EasyCab.

Uso:
    python EC_Central.py <puerto_escucha> <kafka_ip:puerto> [--db RUTA] [opciones]

* Sockets TLS (protocolo <STX><DATA><ETX><LRC>) para la autenticación de taxis.
* Kafka para peticiones de clientes, movimientos de taxis, instrucciones y mapa.
* API_Central (REST) para el Front y cualquier consumidor externo.
* Consulta EC_CTC cada 10 s; auditoría estructurada de todos los eventos.
"""
from __future__ import annotations

import argparse
import hmac
import os
import socket
import ssl
import threading
import time

import requests
from fastapi import FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from easycab.common import crypto as C
from easycab.common import geometry as G
from easycab.common import kafka_utils as K
from easycab.common import protocol as P
from easycab.common.audit import AuditLog
from easycab.common.config import load_locations
from easycab.common.db import Database
from easycab.common.webapi import serve, wait_forever

TAXI_TIMEOUT = 4.0        # s sin noticias de un taxi => se considera caído
CUSTOMER_TIMEOUT = 8.0    # s sin heartbeat de un cliente => desconectado
REASSIGN_AFTER = 15.0     # s con un taxi caído antes de reasignar su cliente
CTC_PERIOD = 10.0         # s entre consultas a EC_CTC (enunciado)
MAX_FAILS, FAIL_WINDOW, BLOCK_TIME = 5, 60.0, 60.0


class TaxiSession:
    def __init__(self, tid: int, x: int = 1, y: int = 1):
        self.id, self.x, self.y = tid, x, y
        self.connected = False
        self.token_hash: str | None = None
        self.token_mask: str | None = None
        self.token_issued: float | None = None
        self.key: bytes | None = None
        self.ip = "-"
        self.last_seen = 0.0
        self.last_n = 0
        self.out_n = 0
        self.moving = False
        self.sensors = "DESCONOCIDO"
        self.sensor_detail = ""
        self.job: dict | None = None
        self.seq = 0
        self.manual_stop = False
        self.offline_since: float | None = time.time()
        self.offline_reason = "Sin autenticar"
        self.finished_any = False
        self.services_done = 0
        self.last_reauth_req = 0.0

    @property
    def color(self) -> str:
        return "green" if self.connected and self.moving else "red"

    @property
    def state(self) -> str:
        if not self.connected:
            return "OFFLINE"
        if self.moving:
            return "RUN"
        if self.manual_stop:
            return "STOPPED"
        if self.sensors != "OK":
            return "INCIDENT"
        if self.job:
            return "WAIT"
        return "END" if self.finished_any else "IDLE"


class CustomerSession:
    def __init__(self, cid: str, x: int, y: int):
        self.id, self.x, self.y = cid, x, y
        self.state = "IDLE"            # IDLE, ASSIGNED, ONBOARD, DONE, DENIED
        self.dest: str | None = None
        self.taxi: int | None = None
        self.req_id: str | None = None
        self.last_response: dict | None = None
        self.last_end: dict | None = None
        self.message = "Conectado"
        self.last_seen = time.time()
        self.connected = True
        self.pending = 0
        self.done = 0
        self.denied = 0


class Central:
    def __init__(self, args):
        self.args = args
        self.lock = threading.RLock()
        self.db = Database(args.db)
        self.db.clear_tokens()  # ningún token sobrevive a un reinicio de la central
        self.audit = AuditLog("EC_Central", os.path.join(args.data_dir, "audit_central.log"), self.db)
        self.locations = load_locations(args.map)
        self.taxis: dict[int, TaxiSession] = {}
        self.customers: dict[str, CustomerSession] = {}
        self.registered: dict[int, dict] = {}
        self.broadcast_key = C.new_key()
        self.failures: dict[str, list[float]] = {}
        self.blocked: dict[str, float] = {}
        self.ctc = {"status": "UNKNOWN", "city": None, "temperature": None, "source": None,
                    "reachable": False, "checked_at": None, "message": "Pendiente de primera consulta"}
        self.health = {"central": True, "kafka": False, "registry": False, "ctc": False}
        self.stats = {"services_ok": 0, "services_ko": 0, "started_at": time.time()}
        self.producer = None
        self._map_dirty = True
        for row in self.db.list_taxis():
            self.taxis[row["id"]] = TaxiSession(row["id"], row["last_x"], row["last_y"])

    # ================================================================ arranque
    def start(self):
        a = self.args
        self.audit.log("Arranque", f"EC_Central escuchando en {a.port}, Kafka {a.kafka}, "
                                   f"{len(self.locations)} localizaciones", level="OK")
        K.ensure_topics(a.kafka)
        self.health["kafka"] = True
        self.producer = K.make_producer(a.kafka)
        threading.Thread(target=self._auth_server, name="auth", daemon=True).start()
        threading.Thread(target=self._kafka_loop, name="kafka", daemon=True).start()
        threading.Thread(target=self._ticker, name="ticker", daemon=True).start()
        threading.Thread(target=self._ctc_loop, name="ctc", daemon=True).start()
        threading.Thread(target=self._health_loop, name="health", daemon=True).start()
        serve(build_api(self), "0.0.0.0", a.api_port)
        self.audit.log("API_Central", f"API REST disponible en el puerto {a.api_port}", level="OK")
        wait_forever()

    # =========================================================== autenticación
    def _auth_server(self):
        ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(self.args.cert, self.args.key)
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("0.0.0.0", self.args.port))
        srv.listen(32)
        while True:
            raw, addr = srv.accept()
            threading.Thread(target=self._auth_conn, args=(ctx, raw, addr), daemon=True).start()

    def _auth_conn(self, ctx, raw, addr):
        ip = addr[0]
        try:
            conn = ctx.wrap_socket(raw, server_side=True)
        except (ssl.SSLError, OSError) as exc:
            self.audit.log("TLS fallido", f"Handshake TLS rechazado: {exc}", ip=ip, level="WARN")
            raw.close()
            return
        ch = P.Channel(conn, timeout=10)
        try:
            ch.server_handshake()
            while True:
                req = ch.receive_frame()
                if req is None:
                    break
                ch.send_frame(self._process_auth(req, ip))
        except (P.ProtocolError, OSError, ConnectionError) as exc:
            self.audit.log("Error de protocolo", str(exc), ip=ip, level="WARN")
        finally:
            ch.close(send_eot=False)

    def _is_blocked(self, *keys) -> float:
        now = time.time()
        return max((self.blocked.get(k, 0) - now for k in keys), default=0)

    def _register_failure(self, ip: str, actor: str, *keys):
        now = time.time()
        for k in keys:
            lst = [t for t in self.failures.get(k, []) if now - t < FAIL_WINDOW] + [now]
            self.failures[k] = lst
            if len(lst) >= MAX_FAILS:
                self.blocked[k] = now + BLOCK_TIME
                self.failures[k] = []
                self.audit.log("Bloqueo", f"{k} bloqueado {int(BLOCK_TIME)} s tras {MAX_FAILS} intentos fallidos",
                               actor=actor, ip=ip, level="ERROR")

    def _process_auth(self, req: str, ip: str) -> str:
        parts = P.split(req)
        op = parts[0].upper()
        if op == "AUTH" and len(parts) >= 3:
            actor = f"Taxi {parts[1]}"
            keys = (f"ip:{ip}", f"taxi:{parts[1]}")
            wait = self._is_blocked(*keys)
            if wait > 0:
                self.audit.log("Autenticación bloqueada", f"Intento durante bloqueo ({int(wait)} s restantes)",
                               actor=actor, ip=ip, level="ERROR")
                return P.join("KO", f"Bloqueado temporalmente ({int(wait)} s)")
            try:
                tid = int(parts[1])
                if not 0 <= tid <= 99:
                    raise ValueError
            except ValueError:
                self._register_failure(ip, actor, *keys)
                return P.join("KO", "ID de taxi inválido")
            row = self.db.get_taxi(tid)
            if row is None:
                self._register_failure(ip, actor, *keys)
                self.audit.log("Autenticación fallida", "Taxi no registrado en EC_Registry", actor=actor, ip=ip,
                               level="WARN")
                return P.join("KO", "Taxi no registrado en EC_Registry")
            if not C.verify_secret(parts[2], row["cred_hash"], row["cred_salt"]):
                self._register_failure(ip, actor, *keys)
                self.audit.log("Autenticación fallida", "Credenciales inválidas", actor=actor, ip=ip, level="WARN")
                return P.join("KO", "Credenciales inválidas")
            if self.ctc["status"] == "KO":
                self.audit.log("Autenticación denegada", "Tráfico no viable (CTC KO)", actor=actor, ip=ip,
                               level="WARN")
                return P.join("KO", "Circulación no viable en la ciudad (CTC KO)")
            with self.lock:
                t = self.taxis.get(tid) or TaxiSession(tid, row["last_x"], row["last_y"])
                self.taxis[tid] = t
                if len(parts) >= 5 and parts[3].isdigit() and parts[4].isdigit() \
                        and G.valid(int(parts[3]), int(parts[4])):
                    t.x, t.y = int(parts[3]), int(parts[4])
                token = C.new_token()
                t.token_hash, t.token_mask, t.token_issued = C.token_hash(token), C.mask(token), time.time()
                t.key = C.new_key()
                t.connected, t.ip, t.last_seen = True, ip, time.time()
                t.last_n = t.out_n = 0
                t.offline_since, t.offline_reason = None, ""
                t.sensors = "DESCONOCIDO"
                self.db.set_token(tid, t.token_hash)
                self._map_dirty = True
                self.audit.log("Autenticación correcta", f"Sesión iniciada en [{t.x},{t.y}]; token emitido",
                               actor=actor, ip=ip, level="OK")
                return P.join("OK", token, C.b64e(t.key), C.b64e(self.broadcast_key), t.x, t.y)
        if op == "LOGOUT" and len(parts) >= 3:
            with self.lock:
                t = self.taxis.get(int(parts[1])) if parts[1].isdigit() else None
                if t and t.token_hash and hmac.compare_digest(t.token_hash, C.token_hash(parts[2])):
                    self._release_job(t, "El taxi se desconectó")
                    self._revoke(t, "Desconexión voluntaria del taxi", notify=False, level="INFO")
                    return P.join("OK", "Sesión cerrada")
            return P.join("KO", "Token no válido")
        self.audit.log("Petición inválida", f"Operación desconocida: {op}", ip=ip, level="WARN")
        return P.join("KO", "Operación desconocida")

    def _revoke(self, t: TaxiSession, reason: str, notify: bool = True, level: str = "WARN"):
        if notify and t.key:
            self._send_instr(t, {"type": "REVOKE", "reason": reason})
        t.token_hash = t.token_mask = t.token_issued = None
        t.key = None
        t.connected = t.moving = False
        t.offline_since, t.offline_reason = time.time(), reason
        self.db.delete_token(t.id)
        self._map_dirty = True
        self.audit.log("Token expirado", reason, actor=f"Taxi {t.id}", ip=t.ip, level=level)

    # ================================================================== kafka
    def _kafka_loop(self):
        consumer = K.make_consumer(self.args.kafka, "ec-central", [K.CUSTOMER_REQUESTS, K.TAXI_UPDATES],
                                   unique=False)
        while True:
            msg = consumer.poll(0.5)
            if msg is None or msg.error():
                continue
            data = K.decode(msg)
            if not isinstance(data, dict):
                continue
            try:
                with self.lock:
                    if msg.topic() == K.TAXI_UPDATES:
                        self._on_taxi_update(data)
                    else:
                        self._on_customer_msg(data)
            except Exception as exc:  # noqa: BLE001 - un mensaje erróneo no debe tumbar la central
                self.audit.log("Error", f"Error procesando mensaje de {msg.topic()}: {exc}", level="ERROR")

    def _send_instr(self, t: TaxiSession, payload: dict):
        if not t.key:
            return
        t.out_n += 1
        payload.update(n=t.out_n, ts=time.time())
        env = {"taxi_id": t.id, "payload": C.encrypt_json(t.key, payload, f"instr:{t.id}")}
        K.send(self.producer, K.TAXI_INSTRUCTIONS, env, key=str(t.id))

    def _dest_label(self, t: TaxiSession) -> str | None:
        if not t.job:
            return None
        if t.job["kind"] == "PICKUP":
            return t.job["customer"]
        if t.job.get("dest"):
            return t.job["dest"]
        if t.job["kind"] == "BASE":
            return "BASE"
        return f"[{t.job['target'][0]},{t.job['target'][1]}]"

    def _send_job(self, t: TaxiSession):
        self._send_instr(t, {"type": "JOB", "seq": t.seq, "target": t.job["target"] if t.job else None,
                             "kind": t.job["kind"] if t.job else None, "label": self._dest_label(t),
                             "stop": t.manual_stop})

    def _set_job(self, t: TaxiSession, job: dict | None = None, stop: bool | None = None, keep_job=False):
        if not keep_job:
            t.job = job
        if stop is not None:
            t.manual_stop = stop
        t.seq += 1
        self._send_job(t)
        self._map_dirty = True

    def _on_taxi_update(self, env: dict):
        tid = env.get("taxi_id")
        if not isinstance(tid, int):
            return
        t = self.taxis.get(tid)
        if t is None or t.key is None:
            now = time.time()
            if t is None or now - t.last_reauth_req > 5:
                if t:
                    t.last_reauth_req = now
                K.send(self.producer, K.TAXI_INSTRUCTIONS, {"taxi_id": tid, "type": "REAUTH"}, key=str(tid))
            return
        try:
            msg = C.decrypt_json(t.key, env.get("payload", ""), f"upd:{tid}")
        except C.CryptoError:
            self.audit.log("Mensaje rechazado", "No se pudo descifrar/verificar (posible MITM o clave antigua)",
                           actor=f"Taxi {tid}", ip=t.ip, level="ERROR")
            return
        if not t.token_hash or not hmac.compare_digest(t.token_hash, C.token_hash(str(msg.get("token", "")))):
            self.audit.log("Token inválido", "Mensaje con token no vigente", actor=f"Taxi {tid}", ip=t.ip,
                           level="ERROR")
            return
        n = int(msg.get("n", 0))
        if n <= t.last_n:
            self.audit.log("Replay detectado", f"Contador {n} <= {t.last_n}", actor=f"Taxi {tid}", ip=t.ip,
                           level="ERROR")
            return
        t.last_n = n
        t.last_seen = time.time()
        x, y = int(msg.get("x", t.x)), int(msg.get("y", t.y))
        if G.valid(x, y) and (x, y) != (t.x, t.y):
            if G.distance((t.x, t.y), (x, y)) > 1:
                self.audit.log("Movimiento anómalo", f"Salto de [{t.x},{t.y}] a [{x},{y}]", actor=f"Taxi {tid}",
                               ip=t.ip, level="WARN")
            t.x, t.y = x, y
            self.db.update_taxi_position(tid, x, y, t.state)
            self._map_dirty = True
        moving = bool(msg.get("moving"))
        if moving != t.moving:
            t.moving = moving
            self._map_dirty = True
        sensors, detail = str(msg.get("sensors", "DESCONOCIDO")), str(msg.get("sensor_detail", ""))
        if sensors != t.sensors or detail != t.sensor_detail:
            if sensors == "OK" and t.sensors not in ("OK", "DESCONOCIDO"):
                self.audit.log("Incidencia resuelta", "Sensores OK: el taxi reanuda", actor=f"Taxi {tid}",
                               ip=t.ip, level="OK")
            elif sensors == "KO":
                self.audit.log("Incidencia en ruta", f"Parada inmediata: {detail or 'contingencia'}",
                               actor=f"Taxi {tid}", ip=t.ip, level="WARN")
            elif sensors == "DESCONECTADO":
                self.audit.log("Sensores caídos", "El Digital Engine no recibe datos de EC_S",
                               actor=f"Taxi {tid}", ip=t.ip, level="ERROR")
            t.sensors, t.sensor_detail = sensors, detail
            self._map_dirty = True
        if msg.get("seq") != t.seq:
            self._send_job(t)
        if t.job and t.job.get("customer") and t.job["kind"] == "DROPOFF":
            c = self.customers.get(t.job["customer"])
            if c:
                c.x, c.y = t.x, t.y
        self._progress(t)
        if self._map_dirty:
            self._publish_map()

    # ------------------------------------------------------------ servicios
    def _progress(self, t: TaxiSession):
        job = t.job
        if not job or (t.x, t.y) != tuple(job["target"]):
            return
        kind = job["kind"]
        actor = f"Taxi {t.id}"
        if kind == "PICKUP":
            c = self.customers.get(job["customer"])
            if c is None:
                self._set_job(t, None)
                return
            c.state, c.message = "ONBOARD", f"A bordo del taxi {t.id} rumbo a {c.dest}"
            self.audit.log("Recogida", f"Cliente {c.id} recogido en [{t.x},{t.y}]", actor=actor, ip=t.ip)
            self._set_job(t, {"kind": "DROPOFF", "target": self.locations[c.dest], "customer": c.id,
                              "dest": c.dest})
            self._respond(c, "PICKED", "OK", f"Taxi {t.id} te ha recogido", taxi=t.id)
            self._progress(t)
        elif kind == "DROPOFF":
            c = self.customers.get(job["customer"])
            t.finished_any = True
            t.services_done += 1
            self.stats["services_ok"] += 1
            self._set_job(t, None)
            if c:
                c.x, c.y = t.x, t.y
                c.state, c.taxi, c.done = "DONE", None, c.done + 1
                c.message = f"Servicio completado en {job.get('dest') or 'destino'}"
                self.audit.log("Servicio finalizado", f"Cliente {c.id} en {job.get('dest')} [{t.x},{t.y}]",
                               actor=actor, ip=t.ip, level="OK")
                self._respond(c, "END", "OK", c.message, taxi=t.id, x=c.x, y=c.y)
        elif kind in ("BASE", "MANUAL"):
            t.finished_any = True
            self._set_job(t, None)
            self.audit.log("Destino alcanzado", f"{'Base' if kind == 'BASE' else 'Destino manual'} [{t.x},{t.y}]",
                           actor=actor, ip=t.ip)
            if job.get("disconnect"):
                self._revoke(t, "Taxi en base tras orden de volver y desconectarse", notify=True, level="INFO")
        self._map_dirty = True

    def _respond(self, c: CustomerSession, typ: str, status: str, message: str, **extra):
        msg = {"type": typ, "customer_id": c.id, "req_id": c.req_id, "status": status, "message": message, **extra}
        if typ == "RESPONSE":
            c.last_response, c.last_end = msg, None
        elif typ == "END":
            c.last_end = msg
        K.send(self.producer, K.CUSTOMER_RESPONSES, msg, key=c.id)

    def _choose_taxi(self, pos, exclude: int | None = None) -> TaxiSession | None:
        free = [t for t in self.taxis.values()
                if t.connected and t.job is None and not t.manual_stop and t.sensors == "OK" and t.id != exclude]
        return min(free, key=lambda t: (G.distance((t.x, t.y), pos), t.id), default=None)

    def _on_customer_msg(self, msg: dict):
        cid = str(msg.get("customer_id", ""))[:1]
        if not cid.isalpha():
            return
        x, y = int(msg.get("x", 1)), int(msg.get("y", 1))
        c = self.customers.get(cid)
        if c is None:
            c = self.customers[cid] = CustomerSession(cid, x, y)
            self.audit.log("Cliente conectado", f"Cliente {cid} en [{x},{y}]", actor=f"Cliente {cid}")
            self._map_dirty = True
        if not c.connected:
            c.connected = True
            self.audit.log("Cliente reconectado", f"Cliente {cid}", actor=f"Cliente {cid}", level="OK")
        c.last_seen = time.time()
        c.pending = int(msg.get("pending", c.pending))
        if c.state in ("IDLE", "DONE", "DENIED") and G.valid(x, y) and (x, y) != (c.x, c.y):
            c.x, c.y = x, y
            self._map_dirty = True
        req = msg.get("request") if msg.get("type") == "HEARTBEAT" else msg
        if msg.get("type") in ("REQUEST", "HEARTBEAT") and isinstance(req, dict) and req.get("req_id"):
            self._on_request(c, str(req["req_id"]), str(req.get("dest", "")).upper(),
                             is_heartbeat=msg.get("type") == "HEARTBEAT")

    def _on_request(self, c: CustomerSession, req_id: str, dest: str, is_heartbeat: bool):
        if req_id == c.req_id:
            if not is_heartbeat:  # reintento del cliente: repetimos la última respuesta
                if c.last_response:
                    K.send(self.producer, K.CUSTOMER_RESPONSES, c.last_response, key=c.id)
                if c.last_end:
                    K.send(self.producer, K.CUSTOMER_RESPONSES, c.last_end, key=c.id)
            return
        actor = f"Cliente {c.id}"
        if c.state in ("ASSIGNED", "ONBOARD") and c.taxi is not None:
            t = self.taxis.get(c.taxi)
            if t:
                self._release_job(t, "El cliente solicitó otro servicio", notify_customer=False)
        c.req_id, c.dest, c.taxi = req_id, dest, None
        self.audit.log("Solicitud de servicio", f"Destino {dest} desde [{c.x},{c.y}]", actor=actor)
        reason = None
        if dest not in self.locations:
            reason = f"Destino {dest} desconocido"
        elif self.ctc["status"] == "KO":
            reason = "Circulación no viable en la ciudad (CTC KO)"
        taxi = None if reason else self._choose_taxi((c.x, c.y))
        if not reason and taxi is None:
            reason = "No hay taxis libres en este momento"
        if reason:
            c.state, c.message, c.denied = "DENIED", reason, c.denied + 1
            self.stats["services_ko"] += 1
            self.audit.log("Servicio denegado (KO)", reason, actor=actor, level="WARN")
            self._respond(c, "RESPONSE", "KO", reason)
            self._map_dirty = True
            return
        self._assign(c, taxi)

    def _assign(self, c: CustomerSession, t: TaxiSession, note: str = ""):
        c.state, c.taxi = "ASSIGNED", t.id
        c.message = f"Taxi {t.id} en camino{note}"
        self.audit.log("Servicio aceptado (OK)", f"Taxi {t.id} asignado al cliente {c.id} → {c.dest}",
                       actor=f"Cliente {c.id}", level="OK")
        self._respond(c, "RESPONSE", "OK", c.message, taxi=t.id)
        self._set_job(t, {"kind": "PICKUP", "target": [c.x, c.y], "customer": c.id, "dest": c.dest})
        self._progress(t)

    def _release_job(self, t: TaxiSession, reason: str, notify_customer: bool = True, reassign: bool = False):
        """Libera el trabajo del taxi. Si llevaba un cliente, se reasigna o se le notifica."""
        job = t.job
        if not job or not job.get("customer"):
            return
        c = self.customers.get(job["customer"])
        t.job = None
        if c is None:
            return
        if job["kind"] == "DROPOFF":
            c.x, c.y = t.x, t.y
        c.taxi = None
        if reassign and self.ctc["status"] != "KO":
            other = self._choose_taxi((c.x, c.y), exclude=t.id)
            if other:
                self.audit.log("Reasignación", f"Cliente {c.id}: taxi {t.id} → taxi {other.id} ({reason})",
                               actor=f"Cliente {c.id}", level="WARN")
                self._assign(c, other, note=" (reasignado)")
                return
        c.state, c.message = "DONE", reason
        self.stats["services_ko"] += 1
        if notify_customer:
            self._respond(c, "END", "KO", reason, x=c.x, y=c.y)
        self.audit.log("Servicio interrumpido", f"Cliente {c.id}: {reason}", actor=f"Cliente {c.id}", level="WARN")
        self._map_dirty = True

    # ========================================================== comandos (10)
    def command(self, tid: int, action: str, destination: str | None, ip: str) -> str:
        with self.lock:
            t = self.taxis.get(tid)
            if t is None or not t.connected:
                raise ValueError(f"El taxi {tid} no está activo")
            action = action.lower()
            if action == "stop":
                self._set_job(t, stop=True, keep_job=True)
                result = "Parar: el taxi se detiene donde está"
            elif action == "resume":
                self._set_job(t, stop=False, keep_job=True)
                result = "Reanudar: el taxi continúa su servicio"
            elif action == "base":
                self._release_job(t, "Taxi enviado a la base por la central", reassign=True)
                self._set_job(t, {"kind": "BASE", "target": list(G.BASE)}, stop=False)
                result = "Volver a la base [1,1]"
            elif action == "goto":
                if not destination:
                    raise ValueError("Falta el destino")
                dest = destination.strip().upper()
                if dest in self.locations:
                    target, label = self.locations[dest], dest
                else:
                    try:
                        target, label = list(G.parse_pos(dest)), None
                    except ValueError:
                        raise ValueError("Destino inválido: usa una localización (A-Z) o 'x,y'") from None
                job = t.job
                if job and job["kind"] == "DROPOFF" and job.get("customer"):
                    c = self.customers.get(job["customer"])
                    if c:
                        c.dest = label or f"[{target[0]},{target[1]}]"
                        c.message = f"Destino cambiado por la central a {c.dest}"
                    self._set_job(t, {**job, "target": target, "dest": label or f"[{target[0]},{target[1]}]"},
                                  stop=False)
                else:
                    self._release_job(t, "La central cambió el destino del taxi asignado", reassign=True)
                    self._set_job(t, {"kind": "MANUAL", "target": target, "dest": label}, stop=False)
                result = f"Ir a destino {label or target}"
            else:
                raise ValueError("Acción desconocida")
            self.audit.log("Orden de la central", f"Taxi {tid}: {result}", actor="Operador", ip=ip)
            self._progress(t)
            self._publish_map()
            return result

    # ================================================================ ticker
    def _ticker(self):
        last_map = last_sync = 0.0
        while True:
            time.sleep(0.5)
            now = time.time()
            with self.lock:
                for t in self.taxis.values():
                    if t.connected and now - t.last_seen > TAXI_TIMEOUT:
                        self.audit.log("Fallo de taxi", "Sin respuesta: eliminado del mapa hasta que se "
                                                        "vuelva a autenticar", actor=f"Taxi {t.id}", ip=t.ip,
                                       level="ERROR")
                        self._revoke(t, "Taxi caído (timeout)", notify=False, level="WARN")
                    elif not t.connected and t.job and t.offline_since and now - t.offline_since > REASSIGN_AFTER:
                        if t.job.get("customer"):
                            self._release_job(t, f"Taxi {t.id} averiado", reassign=True)
                        else:
                            t.job = None
                for c in self.customers.values():
                    if c.connected and now - c.last_seen > CUSTOMER_TIMEOUT:
                        c.connected = False
                        self.audit.log("Cliente desconectado", "Sin heartbeat de EC_Customer",
                                       actor=f"Cliente {c.id}", level="WARN")
                        self._map_dirty = True
                if now - last_sync > 3:
                    last_sync = now
                    self._sync_registry()
                if self._map_dirty or now - last_map > 1:
                    last_map = now
                    self._publish_map()

    def _sync_registry(self):
        try:
            rows = {r["id"]: r for r in self.db.list_taxis()}
        except Exception:  # noqa: BLE001
            return
        for tid in rows:
            if tid not in self.taxis:
                self.taxis[tid] = TaxiSession(tid, rows[tid]["last_x"], rows[tid]["last_y"])
                self._map_dirty = True
        for tid, t in list(self.taxis.items()):
            if tid not in rows:
                self._release_job(t, f"Taxi {tid} dado de baja", reassign=True)
                if t.connected:
                    self._revoke(t, "Taxi dado de baja en EC_Registry", notify=True)
                del self.taxis[tid]
                self._map_dirty = True
        self.registered = rows

    # =================================================================== CTC
    def _ctc_loop(self):
        while True:
            try:
                r = requests.get(f"{self.args.ctc}/traffic", timeout=4)
                r.raise_for_status()
                data = r.json()
                self.health["ctc"] = True
                with self.lock:
                    old = self.ctc["status"]
                    self.ctc.update(status=data.get("status", "UNKNOWN"), city=data.get("city"),
                                    temperature=data.get("temperature"), source=data.get("source"),
                                    reachable=True, checked_at=time.time(), message=data.get("message", ""))
                    if old != self.ctc["status"]:
                        self._map_dirty = True
                        level = "OK" if self.ctc["status"] == "OK" else "ERROR"
                        self.audit.log("Cambio de tráfico",
                                       f"CTC {old} → {self.ctc['status']} ({data.get('city')}, "
                                       f"{data.get('temperature')} °C)", actor="EC_CTC", level=level)
                        if self.ctc["status"] == "KO":
                            self._ctc_ko()
            except Exception as exc:  # noqa: BLE001
                with self.lock:
                    if self.health["ctc"] or self.ctc["reachable"]:
                        self.audit.log("CTC no disponible", f"No se puede consultar EC_CTC: {exc.__class__.__name__}",
                                       actor="EC_CTC", level="ERROR")
                    self.health["ctc"] = False
                    self.ctc.update(reachable=False, message="EC_CTC no responde (se mantiene el último estado)")
            time.sleep(CTC_PERIOD)

    def _ctc_ko(self):
        for t in self.taxis.values():
            if not t.connected:
                continue
            self._release_job(t, "Servicio interrumpido: circulación no viable (CTC KO)")
            self._set_job(t, {"kind": "BASE", "target": list(G.BASE), "disconnect": True}, stop=False)
            self._progress(t)
        self.audit.log("Protocolo CTC KO", "Todos los taxis vuelven a la base y se desconectarán", level="ERROR")

    def _health_loop(self):
        while True:
            self.health["kafka"] = K.broker_alive(self.args.kafka)
            try:
                r = requests.get(f"{self.args.registry}/health", timeout=3, verify=self.args.ca)
                ok = r.ok
            except Exception:  # noqa: BLE001
                ok = False
            if ok != self.health["registry"]:
                self.audit.log("Registry " + ("disponible" if ok else "no disponible"), self.args.registry,
                               actor="EC_Registry", level="OK" if ok else "ERROR")
            self.health["registry"] = ok
            time.sleep(5)

    # =================================================================== mapa
    def taxi_dict(self, t: TaxiSession) -> dict:
        reg = self.registered.get(t.id)
        cust = t.job.get("customer") if t.job and t.job["kind"] == "DROPOFF" else None
        status = {"RUN": f"OK. {'Servicio ' + t.job['customer'] if t.job and t.job.get('customer') else 'En ruta'}",
                  "STOPPED": "KO. Parado (central)", "INCIDENT": f"KO. {t.sensor_detail or 'Incidencia'}",
                  "WAIT": "OK. Asignado", "END": "OK. Libre (fin)", "IDLE": "OK. Libre",
                  "OFFLINE": t.offline_reason or "Desconectado"}[t.state]
        return {"id": t.id, "x": t.x, "y": t.y, "color": t.color, "state": t.state, "status": status,
                "connected": t.connected, "dest": self._dest_label(t),
                "target": t.job["target"] if t.job else None, "job": t.job["kind"] if t.job else None,
                "customer": cust, "assigned_customer": t.job.get("customer") if t.job else None,
                "sensors": t.sensors, "sensor_detail": t.sensor_detail, "manual_stop": t.manual_stop,
                "registered": reg is not None, "registered_at": reg["registered_at"] if reg else None,
                "authenticated": t.token_hash is not None, "token": t.token_mask,
                "token_issued": t.token_issued, "ip": t.ip,
                "last_seen": round(time.time() - t.last_seen, 1) if t.last_seen else None,
                "services": t.services_done}

    def customer_dict(self, c: CustomerSession) -> dict:
        return {"id": c.id, "x": c.x, "y": c.y, "state": c.state, "dest": c.dest, "taxi": c.taxi,
                "onboard": c.state == "ONBOARD", "connected": c.connected, "message": c.message,
                "status": {"ASSIGNED": f"OK. Taxi {c.taxi}", "ONBOARD": f"OK. Taxi {c.taxi}",
                           "DENIED": "KO. Denegado", "DONE": "Fin", "IDLE": "Esperando"}.get(c.state, c.state),
                "pending": c.pending, "done": c.done, "denied": c.denied,
                "visible": c.connected or c.state in ("ASSIGNED", "ONBOARD")}

    def snapshot(self) -> dict:
        with self.lock:
            return {"size": G.SIZE, "base": list(G.BASE), "locations": self.locations,
                    "taxis": [self.taxi_dict(t) for t in sorted(self.taxis.values(), key=lambda t: t.id)
                              if t.connected],
                    "customers": [self.customer_dict(c) for c in sorted(self.customers.values(), key=lambda c: c.id)
                                  if c.connected or c.state in ("ASSIGNED", "ONBOARD")],
                    "ctc": dict(self.ctc), "system": self.system_status(), "ts": time.time()}

    def system_status(self) -> str:
        return "OK" if self.ctc["status"] != "KO" and self.health["kafka"] else "KO"

    def _publish_map(self):
        self._map_dirty = False
        if not self.producer:
            return
        snap = self.snapshot()
        K.send(self.producer, K.MAP_UPDATES, {"type": "MAP", "payload": C.encrypt_json(self.broadcast_key, snap, "map")})

    def full_state(self) -> dict:
        with self.lock:
            snap = self.snapshot()
            taxis = [self.taxi_dict(t) for t in sorted(self.taxis.values(), key=lambda t: t.id)]
            customers = [self.customer_dict(c) for c in sorted(self.customers.values(), key=lambda c: c.id)]
            active = [t for t in taxis if t["connected"]]
            return {
                "map": snap, "taxis": taxis, "customers": customers, "ctc": dict(self.ctc),
                "health": dict(self.health), "system": snap["system"],
                "stats": {**self.stats, "taxis_registered": len(self.registered), "taxis_active": len(active),
                          "taxis_busy": sum(1 for t in active if t["assigned_customer"]),
                          "customers_waiting": sum(1 for c in customers if c["state"] == "ASSIGNED"),
                          "customers_onboard": sum(1 for c in customers if c["state"] == "ONBOARD"),
                          "tokens_in_db": self.db.count_tokens(),
                          "uptime": round(time.time() - self.stats["started_at"])},
                "ts": time.time(),
            }


# ======================================================================= API
class CommandBody(BaseModel):
    action: str
    destination: str | None = None


def build_api(central: Central) -> FastAPI:
    app = FastAPI(title="API_Central · EasyCab", version="2.0",
                  description="Estado de taxis, clientes, mapa, CTC y auditoría de EasyCab.")
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET"], allow_headers=["*"])
    admin_token = os.environ.get("ADMIN_TOKEN", "")

    def require_admin(token: str | None):
        if not admin_token or not token or not hmac.compare_digest(token, admin_token):
            raise HTTPException(401, "Se requiere token de operador")

    @app.get("/api/health")
    def health():
        return {"status": "ok", **central.health}

    @app.get("/api/state")
    def state():
        return central.full_state()

    @app.get("/api/map")
    def get_map():
        return central.snapshot()

    @app.get("/api/locations")
    def locations():
        return central.locations

    @app.get("/api/taxis")
    def taxis():
        return central.full_state()["taxis"]

    @app.get("/api/taxis/{tid}")
    def taxi(tid: int):
        for t in central.full_state()["taxis"]:
            if t["id"] == tid:
                return t
        raise HTTPException(404, "Taxi no encontrado")

    @app.get("/api/customers")
    def customers():
        return central.full_state()["customers"]

    @app.get("/api/ctc")
    def ctc():
        return central.ctc

    @app.get("/api/audit")
    def audit(after_id: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=500)):
        return central.db.recent_audit(after_id, limit)

    @app.get("/api/admin/verify")
    def verify(x_admin_token: str | None = Header(None)):
        require_admin(x_admin_token)
        return {"ok": True}

    @app.put("/api/taxis/{tid}/command")
    def command(tid: int, body: CommandBody, x_admin_token: str | None = Header(None),
                x_forwarded_for: str | None = Header(None)):
        require_admin(x_admin_token)
        try:
            return {"ok": True, "result": central.command(tid, body.action, body.destination,
                                                          (x_forwarded_for or "front").split(",")[0])}
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from None

    return app


def main():
    ap = argparse.ArgumentParser(description="EC_Central - central de control EasyCab")
    ap.add_argument("port", type=int, help="Puerto de escucha (sockets de autenticación)")
    ap.add_argument("kafka", help="IP:puerto del broker Kafka")
    ap.add_argument("--db", default=os.environ.get("EC_DB", "/data/easycab.db"), help="Ruta de la BD")
    ap.add_argument("--map", default=os.environ.get("EC_MAP", "/config/map.txt"))
    ap.add_argument("--ctc", default=os.environ.get("EC_CTC_URL", "http://ctc:8100"))
    ap.add_argument("--registry", default=os.environ.get("EC_REGISTRY_URL", "https://registry:8443"))
    ap.add_argument("--api-port", type=int, default=int(os.environ.get("EC_API_PORT", "8000")))
    ap.add_argument("--cert", default="/certs/central.crt")
    ap.add_argument("--key", default="/certs/central.key")
    ap.add_argument("--ca", default="/certs/ca.crt")
    ap.add_argument("--data-dir", default=os.environ.get("EC_DATA", "/data"))
    Central(ap.parse_args()).start()


if __name__ == "__main__":
    main()
