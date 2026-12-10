"""Lectura de ficheros de configuración."""
from __future__ import annotations

import re

from .geometry import valid

_LINE = re.compile(r"^\s*([A-Z])\s*[,;\s]\s*(\d{1,2})\s*[,;\s]\s*(\d{1,2})\s*$")


def load_locations(path: str) -> dict[str, list[int]]:
    """Fichero de mapa: una línea por localización ``<ID> <X> <Y>``.

    Se aceptan separadores espacio, coma o punto y coma. Líneas con # son comentarios."""
    locations: dict[str, list[int]] = {}
    with open(path, encoding="utf-8") as fh:
        for n, raw in enumerate(fh, 1):
            line = raw.split("#", 1)[0].strip()
            if not line:
                continue
            m = _LINE.match(line)
            if not m:
                raise ValueError(f"{path}:{n}: línea inválida: {raw.strip()!r}")
            loc, x, y = m.group(1), int(m.group(2)), int(m.group(3))
            if not valid(x, y):
                raise ValueError(f"{path}:{n}: coordenadas fuera del mapa")
            locations[loc] = [x, y]
    return locations


def load_services(path: str) -> list[str]:
    """Fichero de servicios del cliente: un ``<ID_LOCALIZACION>`` por línea."""
    services = []
    with open(path, encoding="utf-8") as fh:
        for raw in fh:
            line = raw.split("#", 1)[0].strip().upper()
            if line:
                services.append(line)
    return services
