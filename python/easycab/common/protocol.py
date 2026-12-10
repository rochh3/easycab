"""Protocolo de sockets <STX><DATA><ETX><LRC> recomendado por el enunciado.

Flujo (cliente -> servidor):

    <ENQ>                      ->
                               <- <ACK>/<NACK>
    <STX><REQUEST><ETX><LRC>   ->
                               <- <ACK>/<NACK>
                               <- <STX><ANSWER><ETX><LRC>
    <ACK>/<NACK>               ->
    <EOT>                      ->

El LRC es el XOR byte a byte del mensaje (DATA). Los campos de DATA van
separados por '#': ``CODIGO_OPERACION#campo1#...#campoN``.
"""
from __future__ import annotations

import socket

STX = 0x02
ETX = 0x03
EOT = 0x04
ENQ = 0x05
ACK = 0x06
NACK = 0x15

SEP = "#"
MAX_DATA = 64 * 1024
MAX_RETRIES = 3


class ProtocolError(Exception):
    """Error de protocolo (trama mal formada, NACK repetido, cierre inesperado)."""


def lrc(data: bytes) -> int:
    value = 0
    for b in data:
        value ^= b
    return value


def build_frame(data: str) -> bytes:
    payload = data.encode("utf-8")
    if STX in payload or ETX in payload:
        raise ProtocolError("DATA no puede contener STX/ETX")
    return bytes([STX]) + payload + bytes([ETX, lrc(payload)])


def join(*fields) -> str:
    return SEP.join("" if f is None else str(f) for f in fields)


def split(data: str) -> list[str]:
    return data.split(SEP)


class Channel:
    """Envuelve un socket (plano o TLS) y habla el protocolo de tramas."""

    def __init__(self, sock: socket.socket, timeout: float | None = 10.0):
        self.sock = sock
        self.sock.settimeout(timeout)
        self._buf = bytearray()

    # ---------------------------------------------------------------- bajo nivel
    def _read_byte(self) -> int:
        if not self._buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("conexión cerrada por el otro extremo")
            self._buf.extend(chunk)
        return self._buf.pop(0)

    def _write(self, data: bytes) -> None:
        self.sock.sendall(data)

    def settimeout(self, timeout: float | None) -> None:
        self.sock.settimeout(timeout)

    def read_control(self) -> int:
        """Lee un byte de control (ENQ, ACK, NACK, EOT)."""
        return self._read_byte()

    def read_frame(self) -> tuple[str | None, bool]:
        """Lee una trama completa. Devuelve (data, lrc_ok).

        Si el primer byte es EOT devuelve (None, True)."""
        first = self._read_byte()
        while first not in (STX, EOT):
            # Basura entre tramas: se descarta hasta encontrar inicio.
            first = self._read_byte()
        if first == EOT:
            return None, True
        payload = bytearray()
        while True:
            b = self._read_byte()
            if b == ETX:
                break
            payload.append(b)
            if len(payload) > MAX_DATA:
                raise ProtocolError("trama demasiado larga")
        received_lrc = self._read_byte()
        ok = lrc(bytes(payload)) == received_lrc
        try:
            text = payload.decode("utf-8")
        except UnicodeDecodeError:
            return "", False
        return text, ok

    # --------------------------------------------------------------- alto nivel
    def send_control(self, code: int) -> None:
        self._write(bytes([code]))

    def send_frame(self, data: str) -> None:
        """Envía una trama y espera ACK; reintenta ante NACK."""
        frame = build_frame(data)
        for _ in range(MAX_RETRIES):
            self._write(frame)
            reply = self.read_control()
            if reply == ACK:
                return
            if reply != NACK:
                raise ProtocolError(f"se esperaba ACK/NACK y llegó 0x{reply:02x}")
        raise ProtocolError("demasiados NACK: el receptor no valida el LRC")

    def receive_frame(self) -> str | None:
        """Recibe una trama, valida el LRC y responde ACK/NACK.

        Devuelve None si el otro extremo envía EOT."""
        for _ in range(MAX_RETRIES):
            data, ok = self.read_frame()
            if data is None:
                return None
            if ok:
                self.send_control(ACK)
                return data
            self.send_control(NACK)
        raise ProtocolError("demasiadas tramas con LRC incorrecto")

    def client_handshake(self) -> None:
        self.send_control(ENQ)
        reply = self.read_control()
        if reply != ACK:
            raise ProtocolError("el servidor rechazó el ENQ")

    def server_handshake(self) -> None:
        code = self.read_control()
        if code != ENQ:
            self.send_control(NACK)
            raise ProtocolError("se esperaba ENQ")
        self.send_control(ACK)

    def request(self, data: str) -> str:
        """Petición completa: envía REQUEST y devuelve ANSWER."""
        self.send_frame(data)
        answer = self.receive_frame()
        if answer is None:
            raise ProtocolError("el servidor cerró la sesión sin responder")
        return answer

    def close(self, send_eot: bool = True) -> None:
        try:
            if send_eot:
                self.send_control(EOT)
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass
