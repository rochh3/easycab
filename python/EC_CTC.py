#!/usr/bin/env python3
"""EC_CTC — City Traffic Control.

Uso:
    python EC_CTC.py [--port 8100] [--city Madrid]

Expone ``GET /traffic`` → ``{"status": "OK"|"KO", ...}``. La viabilidad depende de la
temperatura de la ciudad (KO si está por debajo de 0 ºC), consultada a OpenWeather
("Current weather data"). La ciudad se cambia en caliente desde el menú (consola web).

Si no hay API key de OpenWeather se usa Open-Meteo (sin clave) y, si no hay Internet,
el modo simulación. El modo simulación también permite forzar una temperatura para
las pruebas de corrección.
"""
from __future__ import annotations

import argparse
import os
import threading
import time

import requests
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from easycab.common.webapi import LogBuffer, serve, wait_forever

CACHE_SECONDS = 10


class TrafficControl:
    def __init__(self, args):
        self.args = args
        self.api_key = os.environ.get("OPENWEATHER_API_KEY", "").strip()
        self.city = args.city
        self.override: float | None = None
        self.log = LogBuffer("EC_CTC")
        self.lock = threading.Lock()
        self._cache: dict | None = None
        self._cache_ts = 0.0
        self.queries = 0

    def _openweather(self, city: str) -> dict:
        r = requests.get("https://api.openweathermap.org/data/2.5/weather",
                         params={"q": city, "appid": self.api_key, "units": "metric", "lang": "es"}, timeout=6)
        if r.status_code == 404:
            raise LookupError(f"Ciudad '{city}' no encontrada en OpenWeather")
        r.raise_for_status()
        j = r.json()
        return {"temperature": round(j["main"]["temp"], 1), "description": j["weather"][0]["description"],
                "country": j.get("sys", {}).get("country"), "humidity": j["main"].get("humidity"),
                "wind": j.get("wind", {}).get("speed"), "source": "OpenWeather"}

    def _openmeteo(self, city: str) -> dict:
        g = requests.get("https://geocoding-api.open-meteo.com/v1/search",
                         params={"name": city, "count": 1, "language": "es"}, timeout=6).json()
        if not g.get("results"):
            raise LookupError(f"Ciudad '{city}' no encontrada")
        place = g["results"][0]
        w = requests.get("https://api.open-meteo.com/v1/forecast",
                         params={"latitude": place["latitude"], "longitude": place["longitude"],
                                 "current": "temperature_2m,relative_humidity_2m,wind_speed_10m"}, timeout=6).json()
        cur = w["current"]
        return {"temperature": round(cur["temperature_2m"], 1), "description": None,
                "country": place.get("country_code"), "humidity": cur.get("relative_humidity_2m"),
                "wind": cur.get("wind_speed_10m"), "source": "Open-Meteo (sin API key)"}

    def weather(self, force: bool = False) -> dict:
        with self.lock:
            city, override = self.city, self.override
            if not force and self._cache and time.time() - self._cache_ts < CACHE_SECONDS \
                    and self._cache.get("city") == city and override is None:
                return self._cache
        self.queries += 1
        info: dict = {"city": city}
        if override is not None:
            info.update(temperature=override, source="Simulación manual", description="Valor forzado")
        else:
            try:
                info.update(self._openweather(city) if self.api_key else self._openmeteo(city))
            except LookupError as exc:
                info.update(temperature=None, source="error", error=str(exc))
            except Exception as exc:  # noqa: BLE001 - sin conexión, etc.
                last = self._cache if self._cache and self._cache.get("city") == city else None
                if last and last.get("temperature") is not None:
                    info.update({k: v for k, v in last.items() if k != "error"})
                    info["error"] = f"Proveedor no disponible ({exc.__class__.__name__}); último valor conocido"
                else:
                    info.update(temperature=None, source="error",
                                error=f"Proveedor de clima no disponible ({exc.__class__.__name__})")
        temp = info.get("temperature")
        if temp is None:
            # Sin dato fiable no paramos la ciudad, pero se avisa.
            info.update(status="OK", message=info.get("error", "Sin datos de temperatura"))
        elif temp < 0:
            info.update(status="KO", message=f"{temp} ºC < 0 ºC: circulación NO viable")
        else:
            info.update(status="OK", message=f"{temp} ºC: circulación viable")
        info["checked_at"] = time.time()
        with self.lock:
            prev = self._cache
            self._cache, self._cache_ts = info, time.time()
        if not prev or prev.get("status") != info["status"] or prev.get("city") != info["city"]:
            (self.log.ok if info["status"] == "OK" else self.log.warn)(
                f"{info['city']}: {info.get('temperature')} ºC → {info['status']} ({info.get('source')})")
        return info

    def set_city(self, city: str) -> dict:
        city = city.strip()
        if not city or len(city) > 80:
            raise ValueError("Ciudad inválida")
        with self.lock:
            self.city = city
        self.log.info(f"Ciudad cambiada a {city}")
        return self.weather(force=True)

    def set_override(self, temperature: float | None) -> dict:
        with self.lock:
            self.override = temperature
        self.log.info("Simulación desactivada" if temperature is None else f"Temperatura simulada: {temperature} ºC")
        return self.weather(force=True)


class CityBody(BaseModel):
    city: str


class SimBody(BaseModel):
    temperature: float | None = None


def build_api(ctc: TrafficControl) -> FastAPI:
    app = FastAPI(title="EC_CTC · City Traffic Control", version="2.0")

    @app.get("/traffic")
    def traffic():
        w = ctc.weather()
        return {"status": w["status"], "city": w["city"], "temperature": w.get("temperature"),
                "source": w.get("source"), "message": w.get("message")}

    @app.get("/status")
    def status():
        return {**ctc.weather(), "override": ctc.override, "provider": "OpenWeather" if ctc.api_key else
                "Open-Meteo", "api_key": bool(ctc.api_key), "queries": ctc.queries, "log": ctc.log.list()}

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.put("/city")
    def city(body: CityBody):
        try:
            return ctc.set_city(body.city)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None

    @app.put("/simulation")
    def simulation(body: SimBody):
        if body.temperature is not None and not -60 <= body.temperature <= 60:
            raise HTTPException(422, "Temperatura fuera de rango")
        return ctc.set_override(body.temperature)

    return app


def main():
    ap = argparse.ArgumentParser(description="EC_CTC - City Traffic Control")
    ap.add_argument("--port", type=int, default=int(os.environ.get("EC_CTC_PORT", "8100")))
    ap.add_argument("--city", default=os.environ.get("EC_CITY", "Alicante"))
    ctc = TrafficControl(ap.parse_args())
    serve(build_api(ctc), "0.0.0.0", ctc.args.port)
    ctc.log.ok(f"EC_CTC escuchando en {ctc.args.port}; proveedor: "
               f"{'OpenWeather' if ctc.api_key else 'Open-Meteo (sin API key)'}")
    ctc.weather(force=True)
    wait_forever()


if __name__ == "__main__":
    main()
