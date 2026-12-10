"""Utilidades de Kafka (gestor de colas / streaming de eventos)."""
from __future__ import annotations

import json
import threading
import time
import uuid

from confluent_kafka import Consumer, KafkaException, Producer
from confluent_kafka.admin import AdminClient, NewTopic

# Topics del sistema
CUSTOMER_REQUESTS = "ec.customer.requests"    # Customer -> Central
CUSTOMER_RESPONSES = "ec.customer.responses"  # Central  -> Customer
TAXI_UPDATES = "ec.taxi.updates"              # Taxi     -> Central  (cifrado)
TAXI_INSTRUCTIONS = "ec.taxi.instructions"    # Central  -> Taxi     (cifrado)
MAP_UPDATES = "ec.map"                        # Central  -> Taxis    (cifrado)

ALL_TOPICS = [CUSTOMER_REQUESTS, CUSTOMER_RESPONSES, TAXI_UPDATES, TAXI_INSTRUCTIONS, MAP_UPDATES]


def ensure_topics(bootstrap: str, topics=ALL_TOPICS, retries: int = 60) -> None:
    """Crea los topics si no existen. Reintenta mientras el broker arranca."""
    last = None
    for _ in range(retries):
        try:
            admin = AdminClient({"bootstrap.servers": bootstrap})
            existing = set(admin.list_topics(timeout=5).topics)
            missing = [t for t in topics if t not in existing]
            if missing:
                futures = admin.create_topics([NewTopic(t, num_partitions=1, replication_factor=1) for t in missing])
                for f in futures.values():
                    try:
                        f.result()
                    except KafkaException as exc:
                        if "TOPIC_ALREADY_EXISTS" not in str(exc):
                            raise
            return
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(2)
    raise RuntimeError(f"No se pudo contactar con Kafka en {bootstrap}: {last}")


def make_producer(bootstrap: str) -> Producer:
    return Producer({"bootstrap.servers": bootstrap, "linger.ms": 5, "acks": "1",
                     "message.timeout.ms": 10000})


def send(producer: Producer, topic: str, obj, key: str | None = None) -> None:
    producer.produce(topic, json.dumps(obj, separators=(",", ":")).encode(), key=key)
    producer.poll(0)


def make_consumer(bootstrap: str, group_prefix: str, topics: list[str], unique: bool = True,
                  wait_assignment: float = 30.0) -> Consumer:
    """Consumer que empieza por el final (solo eventos nuevos).

    Espera a tener particiones asignadas para no perder mensajes enviados justo
    después de arrancar."""
    group = f"{group_prefix}-{uuid.uuid4().hex[:8]}" if unique else group_prefix
    consumer = Consumer({
        "bootstrap.servers": bootstrap,
        "group.id": group,
        "auto.offset.reset": "latest",
        "enable.auto.commit": True,
        "session.timeout.ms": 10000,
    })
    assigned = threading.Event()
    consumer.subscribe(topics, on_assign=lambda c, p: assigned.set())
    deadline = time.time() + wait_assignment
    while not assigned.is_set() and time.time() < deadline:
        consumer.poll(0.2)
    return consumer


def decode(msg):
    try:
        return json.loads(msg.value().decode())
    except (ValueError, UnicodeDecodeError, AttributeError):
        return None


def broker_alive(bootstrap: str, timeout: float = 3.0) -> bool:
    try:
        AdminClient({"bootstrap.servers": bootstrap}).list_topics(timeout=timeout)
        return True
    except Exception:  # noqa: BLE001
        return False
