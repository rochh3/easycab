"""Geometría del mapa: matriz 20x20 con coordenadas 1..20 y topología esférica
(el borde este conecta con el oeste y el norte con el sur).

Convención: x = columna (1 = oeste), y = fila (1 = norte). La base es [1,1].
"""
from __future__ import annotations

SIZE = 20
BASE = (1, 1)


def wrap(v: int) -> int:
    return ((v - 1) % SIZE) + 1


def delta(a: int, b: int) -> int:
    """Desplazamiento con signo más corto de a hasta b en un eje circular."""
    d = (b - a) % SIZE
    if d > SIZE // 2:
        d -= SIZE
    return d


def sign(v: int) -> int:
    return (v > 0) - (v < 0)


def step_towards(pos: tuple[int, int], target: tuple[int, int]) -> tuple[int, int]:
    """Siguiente coordenada adyacente (8 direcciones) hacia el objetivo."""
    x, y = pos
    tx, ty = target
    return wrap(x + sign(delta(x, tx))), wrap(y + sign(delta(y, ty)))


def distance(a: tuple[int, int], b: tuple[int, int]) -> int:
    """Número de movimientos necesarios (distancia de Chebyshev toroidal)."""
    return max(abs(delta(a[0], b[0])), abs(delta(a[1], b[1])))


def valid(x: int, y: int) -> bool:
    return 1 <= x <= SIZE and 1 <= y <= SIZE


def parse_pos(text: str) -> tuple[int, int]:
    x, y = (int(v) for v in text.replace(" ", "").split(","))
    if not valid(x, y):
        raise ValueError(f"posición fuera del mapa: {text}")
    return x, y
