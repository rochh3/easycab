# EasyCab · Sistemas Distribuidos 24/25 (Release 1 + Release 2)

Simulación de una flota de taxis autónomos con **sockets**, **Kafka**, **API REST**, **seguridad** y un
**Front web con mapa 3D**. Toda la interfaz es web: cada módulo expone una pequeña API de control y el Front
las agrupa en una sola aplicación.

<p align="center">
  <img src="docs/img/dashboard.png" width="900" alt="Dashboard: ciudad 3D de 20×20 con los taxis y clientes en tiempo real">
  <br><sub><b>Dashboard</b> · la ciudad en 3D con los taxis circulando, el clima del CTC y la salud de cada módulo</sub>
</p>

## 📸 Capturas

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/img/dashboard-tablas.png"><br><sub><b>Estado de la flota</b> · KPIs, tablas de taxis y clientes y actividad en vivo</sub></td>
    <td align="center" width="50%"><img src="docs/img/taxis.png"><br><sub><b>Taxis</b> · cámara de persecución, Digital Engine (EC_DE) y sensores (EC_S)</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/img/clientes.png"><br><sub><b>Clientes</b> · app de cada EC_Customer: progreso, minimapa e historial</sub></td>
    <td align="center"><img src="docs/img/central.png"><br><sub><b>Central</b> · salud de los módulos y órdenes a la flota</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/img/ctc.png"><br><sub><b>Tráfico · CTC</b> · clima real de la ciudad y simulación de temperatura</sub></td>
    <td align="center"><img src="docs/img/auditoria.png"><br><sub><b>Auditoría</b> · todos los eventos con fecha, módulo, IP y detalle</sub></td>
  </tr>
</table>

## Arranque rápido (todo en Docker)

```bash
cp .env.example .env        # ajusta ADMIN_TOKEN, ENROLL_KEY, OPENWEATHER_API_KEY...
docker compose up -d --build
```

Abre **http://localhost:8080**. Para dar órdenes pulsa **Modo operador** e introduce `ADMIN_TOKEN`
(por defecto `easycab-admin`).

| Servicio | Puerto host | Qué es |
|---|---|---|
| `front` | 8080 | Front web (dashboard 3D + consolas de todos los módulos) |
| `central` | 9000 (TLS) / 8001 (API) | EC_Central: sockets de autenticación + API_Central |
| `registry` | 8443 (HTTPS) | EC_Registry |
| `ctc` | 8100 | EC_CTC |
| `kafka` | 29092 | Broker (KRaft) |
| `taxi-N`, `sensor-N` | — | EC_DE y EC_S de cada taxi (3 taxis) |
| `customer-x` | — | EC_Customer (clientes a, b, c, d) |

Comandos útiles:

```bash
docker compose logs -f central taxi-1          # ver qué pasa
docker compose kill taxi-2                     # simular caída de un taxi
docker compose start taxi-2                    # se recupera y se reautentica
docker attach easycab-sensor-1-1               # teclas 1-4 provocan incidencias (Ctrl+P Ctrl+Q para salir)
docker run --rm easycab-python python -m pytest -q tests   # tests unitarios
docker compose down -v                         # parar y borrar BD/certificados
```

## Vistas del Front

- **Dashboard**: mapa 3D (perspectiva/cenital/órbita), KPIs, clima, actividad en vivo y las tablas
  de taxis/clientes de la Figura 1. Nieve en la escena cuando el CTC da KO.
- **Central**: salud de módulos y las opciones del punto 10 (parar, reanudar, ir a destino, volver a base).
- **Taxis**: consola de cada vehículo: menú del EC_DE (alta/baja en Registry, autenticar, desconectar),
  sensores EC_S con botones de incidencia, cámara de persecución sobre el mapa que **recibe el propio taxi**.
- **Clientes**: app de cada EC_Customer: progreso del servicio, minimapa, cola de destinos, historial.
- **Tráfico · CTC**: cambio de ciudad en caliente y simulación de temperatura para la corrección.
- **Auditoría**: todos los eventos (fecha, quién, IP, acción, detalle) con filtros.

## Arquitectura

```
 Browser ──HTTP──► Front (Node) ──REST──► API_Central ─┐
                        │  └─/gw──► consolas EC_DE / EC_S / EC_Customer / EC_CTC
                        │
 EC_Customer ──Kafka──► EC_Central ◄──REST (10 s)── EC_CTC ──► OpenWeather / Open-Meteo
                         ▲    │  ▲
          TLS sockets    │    │  └── SQLite compartida ◄── EC_Registry (HTTPS)
          (auth STX/ETX) │  Kafka (AES-GCM)                    ▲
                         │    ▼                                │ HTTPS (alta/baja)
                       EC_DE ◄──sockets STX/ETX/LRC── EC_S     │
                         └─────────────────────────────────────┘
```

Topics: `ec.customer.requests`, `ec.customer.responses`, `ec.taxi.updates` (cifrado), `ec.taxi.instructions`
(cifrado), `ec.map` (cifrado).

### Mapa
Matriz 20×20, coordenadas 1..20 (`x` = columna, `y` = fila), base en `[1,1]`, topología esférica
(los bordes conectan). Los taxis se mueven una celda adyacente (8 direcciones) por segundo por el camino
más corto del toro. Fichero `config/map.txt`: `<ID> <X> <Y>`. Servicios del cliente:
`config/customers/<id>.txt` (un destino por línea).

### Protocolo de sockets
`<ENQ>` → `<ACK>`, `<STX>DATA<ETX><LRC>` → `<ACK>/<NACK>` (reintento ante NACK), respuesta, `<EOT>`.
LRC = XOR byte a byte de DATA; campos separados por `#`.

- Autenticación taxi → central (sobre TLS): `AUTH#id#credencial[#x#y]` → `OK#token#clave_taxi#clave_mapa#x#y` | `KO#motivo`
- Cierre de sesión: `LOGOUT#id#token`
- Sensores → Digital Engine (cada segundo): `SENSOR#OK` | `SENSOR#KO#<incidencia>`

### Seguridad (Release 2)
- **Registry**: HTTPS (CA propia generada por el servicio `certs`). Alta con clave de enrolamiento de flota;
  se devuelve una credencial una sola vez y en BD solo se guarda su hash PBKDF2-SHA256 con sal.
  Baja solo con la credencial del propio taxi (o token de operador).
- **Autenticación**: socket TLS; credencial verificada contra la BD; sin registro → denegación.
  Bloqueo de 60 s tras 5 intentos fallidos (por IP y por taxi).
- **Token**: aleatorio, solo en memoria del taxi; en BD solo su hash en una tabla temporal que se limpia al
  expirar y al arrancar la central. Expira cuando el taxi vuelve a la base por orden de desconexión
  (CTC KO), al darse de baja, al caerse o al desconectarse.
- **Cifrado Central ↔ Taxis**: AES-256-GCM con clave por taxi (entregada por el canal TLS) y AAD ligado al
  topic/taxi; contador anti-replay; el token viaja dentro del mensaje cifrado.
- **Auditoría**: JSON Lines (`/data/audit_*.log`, listo para un SIEM) + tabla `audit`, visible en el Front.
- **Front**: CSP estricta, órdenes protegidas con `ADMIN_TOKEN`, pasarela con lista blanca de destinos,
  tokens mostrados enmascarados.

### Resiliencia
- Taxi caído (4 s sin noticias) → desaparece del mapa y se revoca su token; si llevaba cliente, a los 15 s
  se reasigna a otro taxi libre. Al volver, se reautentica y retoma su posición/instrucción.
- Central reiniciada → los taxis detectan el cambio de clave del mapa y se reautentican solos; los clientes
  reenvían su petición pendiente en el heartbeat.
- Sensores caídos → el taxi se detiene y lo notifica. CTC caído → se mantiene el último estado y se alerta.

### CTC (OpenWeather)
Con `OPENWEATHER_API_KEY` usa *Current weather data*; sin clave usa Open-Meteo (gratis, sin clave).
KO si la temperatura es < 0 ºC: la central deniega servicios, manda todos los taxis a la base y los
desconecta. La ciudad y una temperatura simulada se cambian desde la vista **Tráfico · CTC**.

## Despliegue en varios PCs
Cada módulo acepta los argumentos del enunciado, p. ej.:

```bash
python EC_Central.py 9000 IP_KAFKA:29092 --db /data/easycab.db --ctc http://IP_CTC:8100 --registry https://IP_REG:8443
python EC_DE.py IP_CENTRAL:9000 IP_KAFKA:29092 0.0.0.0:7000 5 --auto --registry https://IP_REG:8443
python EC_S.py IP_DE:7000
python EC_Customer.py IP_KAFKA:29092 e --pos 4,4
python EC_CTC.py --port 8100
```

Pon las IPs en `CERT_EXTRA_SANS` (certificados) y `KAFKA_EXTERNAL_HOST` (anuncio de Kafka) en `.env`.
La BD SQLite debe estar en un volumen compartido por Central y Registry (en un despliegue multi-PC real
conviene migrar `easycab/common/db.py` a MySQL/PostgreSQL).
