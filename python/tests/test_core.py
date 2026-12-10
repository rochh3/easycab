import os
import socket
import sys
import threading

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

from easycab.common import crypto as C
from easycab.common import geometry as G
from easycab.common import protocol as P
from easycab.common.config import load_locations
from easycab.common.db import Database


def test_lrc_and_frame():
    frame = P.build_frame("AUTH#1#x")
    assert frame[0] == P.STX and frame[-2] == P.ETX
    assert frame[-1] == P.lrc(b"AUTH#1#x")


def test_channel_roundtrip():
    a, b = socket.socketpair()
    server, client = P.Channel(a), P.Channel(b)

    def srv():
        server.server_handshake()
        req = server.receive_frame()
        server.send_frame("OK#" + req)
        assert server.receive_frame() is None  # EOT

    th = threading.Thread(target=srv)
    th.start()
    client.client_handshake()
    assert client.request("PING") == "OK#PING"
    client.close()
    th.join(2)


def test_channel_nack_on_bad_lrc():
    a, b = socket.socketpair()
    rx = P.Channel(a)
    bad = bytearray(P.build_frame("HOLA"))
    bad[-1] ^= 0xFF
    b.sendall(bytes(bad) + P.build_frame("HOLA"))
    assert rx.receive_frame() == "HOLA"
    assert b.recv(2) == bytes([P.NACK, P.ACK])


def test_torus_movement():
    assert G.step_towards((1, 1), (20, 20)) == (20, 20)  # cruza ambos bordes
    assert G.step_towards((5, 5), (8, 5)) == (6, 5)
    assert G.distance((1, 1), (20, 20)) == 1
    assert G.distance((1, 1), (11, 1)) == 10
    pos = (3, 4)
    for _ in range(30):
        pos = G.step_towards(pos, (17, 12))
    assert pos == (17, 12)


def test_crypto_roundtrip_and_tamper():
    key = C.new_key()
    data = C.encrypt_json(key, {"a": 1}, "upd:1")
    assert C.decrypt_json(key, data, "upd:1") == {"a": 1}
    with pytest.raises(C.CryptoError):
        C.decrypt_json(key, data, "upd:2")
    with pytest.raises(C.CryptoError):
        C.decrypt_json(C.new_key(), data, "upd:1")


def test_secret_hashing():
    h, s = C.hash_secret("s3cr3t")
    assert C.verify_secret("s3cr3t", h, s)
    assert not C.verify_secret("nope", h, s)


def test_locations(tmp_path):
    p = tmp_path / "map.txt"
    p.write_text("# comentario\nA 3 5\nB,17,18\n")
    assert load_locations(str(p)) == {"A": [3, 5], "B": [17, 18]}
    p.write_text("A 30 5\n")
    with pytest.raises(ValueError):
        load_locations(str(p))


def test_db_tokens(tmp_path):
    db = Database(str(tmp_path / "t.db"))
    db.register_taxi(1, "h", "s")
    db.set_token(1, "th")
    assert db.count_tokens() == 1
    db.delete_taxi(1)
    assert db.count_tokens() == 0 and db.get_taxi(1) is None
