'use strict';
/**
 * Front de EasyCab (Node.js, sin dependencias de servidor).
 *
 *  - Sirve la SPA (dashboard 3D y consolas de cada módulo).
 *  - /api/*                      -> API_Central (estado público y órdenes del operador)
 *  - /gw/ctc/*                   -> EC_CTC
 *  - /gw/{taxi|sensor}/:id/*     -> consola de EC_DE / EC_S de ese taxi
 *  - /gw/customer/:id/*          -> consola de EC_Customer
 *  Las escrituras sobre /gw/* exigen el token de operador (X-Admin-Token).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 8080);
const API = process.env.API_CENTRAL_URL || 'http://central:8000';
const CTC = process.env.CTC_URL || 'http://ctc:8100';
const TAXIS = (process.env.TAXIS || '').split(',').map(s => s.trim()).filter(s => /^\d{1,2}$/.test(s));
const CUSTOMERS = (process.env.CUSTOMERS || '').split(',').map(s => s.trim()).filter(s => /^[a-z]$/.test(s));
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const PATTERN = {
  taxi: process.env.TAXI_URL_PATTERN || 'http://taxi-{id}:8080',
  sensor: process.env.SENSOR_URL_PATTERN || 'http://sensor-{id}:8080',
  customer: process.env.CUSTOMER_URL_PATTERN || 'http://customer-{id}:8080',
};

const PUBLIC = path.join(__dirname, 'public');
const THREE = path.join(__dirname, 'node_modules', 'three');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2',
};

// CSP con el hash del importmap en línea de index.html
const indexHtml = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const importMap = (indexHtml.match(/<script type="importmap">([\s\S]*?)<\/script>/) || [])[1] || '';
const importMapHash = crypto.createHash('sha256').update(importMap).digest('base64');
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'sha256-${importMapHash}'`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join('; ');

function secHeaders(extra = {}) {
  return {
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...extra,
  };
}

function json(res, status, obj) {
  res.writeHead(status, secHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }));
  res.end(JSON.stringify(obj));
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/** Resuelve el destino de una ruta proxificada. Lista blanca estricta (evita SSRF). */
function resolveTarget(pathname) {
  if (pathname.startsWith('/api/')) return { base: API, path: pathname, gw: false };
  let m = pathname.match(/^\/gw\/ctc(\/[a-z]*)$/);
  if (m) return { base: CTC, path: m[1], gw: true };
  m = pathname.match(/^\/gw\/(taxi|sensor|customer)\/([0-9a-z]{1,2})(\/[a-z]+)$/);
  if (m) {
    const [, kind, id, rest] = m;
    const allowed = kind === 'customer' ? CUSTOMERS : TAXIS;
    if (!allowed.includes(id)) return null;
    return { base: PATTERN[kind].replace('{id}', id), path: rest, gw: true };
  }
  return null;
}

function proxy(req, res, target, search) {
  if (target.gw && req.method !== 'GET' && !safeEqual(req.headers['x-admin-token'], ADMIN_TOKEN)) {
    return json(res, 401, { detail: 'Se requiere token de operador' });
  }
  const url = new URL(target.path + (search || ''), target.base);
  const headers = { 'content-type': req.headers['content-type'] || 'application/json',
                    'x-forwarded-for': req.socket.remoteAddress || '' };
  if (req.headers['x-admin-token']) headers['x-admin-token'] = req.headers['x-admin-token'];
  const up = http.request(url, { method: req.method, headers, timeout: 6000 }, (r) => {
    res.writeHead(r.statusCode || 502, secHeaders({
      'Content-Type': r.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' }));
    r.pipe(res);
  });
  up.on('timeout', () => up.destroy(new Error('timeout')));
  up.on('error', () => { if (!res.headersSent) json(res, 502, { detail: 'Módulo no disponible', offline: true }); });
  let size = 0;
  req.on('data', (chunk) => { size += chunk.length; if (size > 65536) { req.destroy(); up.destroy(); } });
  req.pipe(up);
}

function serveFile(res, file, cache) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, secHeaders({ 'Content-Type': 'text/plain' }));
      return res.end('Not found');
    }
    res.writeHead(200, secHeaders({
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': cache ? 'public, max-age=86400' : 'no-cache',
    }));
    fs.createReadStream(file).pipe(res);
  });
}

function insideDir(base, rel) {
  const full = path.normalize(path.join(base, rel));
  return full.startsWith(base + path.sep) ? full : null;
}

const server = http.createServer((req, res) => {
  let u;
  try { u = new URL(req.url, 'http://front'); } catch { return json(res, 400, { detail: 'URL inválida' }); }
  const p = decodeURIComponent(u.pathname);

  if (p === '/gw/modules') {
    return json(res, 200, { taxis: TAXIS.map(Number), customers: CUSTOMERS });
  }
  if (p === '/gw/admin/verify') {
    return safeEqual(req.headers['x-admin-token'], ADMIN_TOKEN) ? json(res, 200, { ok: true })
      : json(res, 401, { detail: 'Token de operador incorrecto' });
  }
  if (p.startsWith('/api/') || p.startsWith('/gw/')) {
    const target = resolveTarget(p);
    if (!target) return json(res, 404, { detail: 'Ruta no permitida' });
    return proxy(req, res, target, u.search);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { detail: 'Método no permitido' });
  if (p.startsWith('/vendor/three/')) {
    const rel = p.slice('/vendor/three/'.length);
    if (!/^(build|examples\/jsm)\//.test(rel)) return json(res, 404, { detail: 'Not found' });
    const file = insideDir(THREE, rel);
    return file ? serveFile(res, file, true) : json(res, 404, { detail: 'Not found' });
  }
  const file = p === '/' ? path.join(PUBLIC, 'index.html') : insideDir(PUBLIC, p);
  if (!file) return json(res, 404, { detail: 'Not found' });
  if (!path.extname(file)) return serveFile(res, path.join(PUBLIC, 'index.html'));
  return serveFile(res, file);
});

server.listen(PORT, () => {
  console.log(`[Front] EasyCab en http://0.0.0.0:${PORT}  ->  API_Central ${API}`);
});
