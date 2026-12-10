// Núcleo de la SPA: estado compartido, peticiones, utilidades de UI.

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------- operador
const OP_KEY = 'easycab.op';
export const op = {
  get token() { try { return sessionStorage.getItem(OP_KEY) || ''; } catch { return ''; } },
  set token(v) { try { v ? sessionStorage.setItem(OP_KEY, v) : sessionStorage.removeItem(OP_KEY); } catch { /* sin storage */ } },
  get on() { return !!this.token; },
};

export async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (op.token) headers['X-Admin-Token'] = op.token;
  const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  let data = null;
  try { data = await res.json(); } catch { /* vacío */ }
  if (!res.ok) {
    const err = new Error((data && (data.detail?.[0]?.msg || data.detail)) || `HTTP ${res.status}`);
    err.status = res.status; err.offline = data && data.offline;
    if (res.status === 401 && op.on) { op.token = ''; document.dispatchEvent(new CustomEvent('op-change')); }
    throw err;
  }
  return data;
}

// ------------------------------------------------------------------- store
export const store = {
  state: null, online: false, modules: { taxis: [], customers: [] }, audit: [], lastAudit: 0,
  subs: new Set(),
  sub(fn) { this.subs.add(fn); return () => this.subs.delete(fn); },
  emit() { for (const fn of this.subs) { try { fn(this.state); } catch (e) { console.error(e); } } },
};

let pollTimer;
async function poll() {
  try {
    store.state = await api('/api/state');
    if (!store.online) { store.online = true; if (store._wasOffline) toast('OK', 'API_Central disponible', 'Conexión recuperada'); }
  } catch {
    if (store.online || !store._wasOffline) toast('ERROR', 'API_Central no responde', 'Reintentando conexión…');
    store.online = false; store._wasOffline = true;
  }
  store.emit();
  pollTimer = setTimeout(poll, 600);
}

const seenToast = new Set();
const recentToast = new Map();
async function pollAudit() {
  try {
    const first = store.lastAudit === 0;
    const rows = await api(`/api/audit?after_id=${store.lastAudit}&limit=${first ? 300 : 100}`);
    if (rows.length) {
      store.lastAudit = rows[rows.length - 1].id;
      store.audit.push(...rows);
      if (store.audit.length > 1000) store.audit.splice(0, store.audit.length - 1000);
      if (!first) for (const r of rows) {
        const key = `${r.action}|${r.details}`;
        const now = Date.now();
        if ((r.level === 'ERROR' || r.level === 'WARN') && !seenToast.has(r.id) && !(now - (recentToast.get(key) || 0) < 20000)) {
          seenToast.add(r.id); recentToast.set(key, now); toast(r.level, r.action, `${r.actor} · ${r.details || ''}`);
        }
      }
      document.dispatchEvent(new CustomEvent('audit', { detail: rows }));
    }
  } catch { /* la API caída ya se avisa en poll() */ }
  setTimeout(pollAudit, 1500);
}

export async function startStore() {
  poll(); pollAudit();
  try { store.modules = await api('/gw/modules'); } catch { /* sin gateway */ }
}

// ------------------------------------------------------------------ toasts
const ICON = { OK: '✓', ERROR: '!', WARN: '!', INFO: 'i' };
export function toast(level, title, text = '') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${level}`;
  el.innerHTML = `<div class="ic">${ICON[level] || 'i'}</div><div><b>${esc(title)}</b><span>${esc(text)}</span></div>`;
  box.appendChild(el);
  while (box.children.length > 4) box.firstChild.remove();
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, level === 'ERROR' ? 6500 : 4200);
}

// ----------------------------------------------------------------- helpers
/** Sustituye el HTML solo si cambia y si el usuario no está interactuando dentro. */
export function patch(el, html) {
  if (!el || el._html === html) return;
  if (el.contains(document.activeElement) && document.activeElement !== document.body
      && ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
  el._html = html; el.innerHTML = html;
}

export function animateNumber(el, value) {
  if (!el) return;
  const from = Number(el.dataset.v || 0); const to = Number(value || 0);
  if (from === to && el.textContent !== '') return;
  el.dataset.v = to;
  const t0 = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - t0) / 600); const e = 1 - Math.pow(1 - p, 3);
    el.textContent = Math.round(from + (to - from) * e);
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export const fmtTime = (iso) => {
  const d = typeof iso === 'number' ? new Date(iso * 1000) : new Date(iso);
  return isNaN(d) ? '' : d.toLocaleTimeString('es-ES', { hour12: false });
};

export function stateBadge(state) {
  const map = {
    RUN: ['ok', 'En ruta'], END: ['ko', 'Fin'], IDLE: ['ko', 'Libre'], WAIT: ['warn', 'Asignado'], STOPPED: ['ko', 'Parado'],
    INCIDENT: ['ko', 'Incidencia'], OFFLINE: ['', 'Offline'],
  };
  const [cls, txt] = map[state] || ['', state];
  return `<span class="badge ${cls}">${txt}</span>`;
}

export function custBadge(state) {
  const map = { ASSIGNED: ['warn', 'Taxi en camino'], ONBOARD: ['ok', 'A bordo'], DONE: ['info', 'Finalizado'], DENIED: ['ko', 'Denegado'],
    IDLE: ['', 'En espera'], REQUESTING: ['violet', 'Solicitando'], FINISHED: ['', 'Sin servicios'], INTERRUPTED: ['ko', 'Interrumpido'] };
  const [cls, txt] = map[state] || ['', state];
  return `<span class="badge ${cls}">${txt}</span>`;
}

export const ICONS = {
  lock: '<svg viewBox="0 0 24 24"><path d="M12 1a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-1V6a5 5 0 0 0-5-5zm-3 5a3 3 0 0 1 6 0v3H9z"/></svg>',
  unlock: '<svg viewBox="0 0 24 24"><path d="M12 1a5 5 0 0 0-5 5h2a3 3 0 0 1 6 0v3H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-1V6a5 5 0 0 0-5-5z"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M12 3 2 12h3v8h5v-6h4v6h5v-8h3z"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 14.5 9 2.5 2.5 0 0 1 12 11.5z"/></svg>',
  key: '<svg viewBox="0 0 24 24"><path d="M7 14a2 2 0 1 1 2-2 2 2 0 0 1-2 2zm5.6-4A6 6 0 1 0 12.6 14H17v4h4v-4h2v-4z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6zM19 4h-3.5l-1-1h-5l-1 1H5v2h14z"/></svg>',
  logout: '<svg viewBox="0 0 24 24"><path d="M10 17v-3H3v-4h7V7l5 5zm9-14H12v2h7v14h-7v2h7a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>',
  car: '<svg viewBox="0 0 24 24"><path d="M18.9 6a1.5 1.5 0 0 0-1.4-1h-11a1.5 1.5 0 0 0-1.4 1L3 12v8a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-1h12v1a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-8z"/></svg>',
  empty: '<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm1 15h-2v-2h2zm0-4h-2V7h2z"/></svg>',
};

export function weatherIcon(temp, ko) {
  if (temp == null) return '<svg class="wx-icon" viewBox="0 0 64 64"><circle cx="32" cy="32" r="14" fill="#cbd5e1"/></svg>';
  if (ko || temp < 0) return `<svg class="wx-icon" viewBox="0 0 64 64"><g stroke="#38bdf8" stroke-width="3" stroke-linecap="round">
    <path d="M32 8v48M11 20l42 24M11 44l42-24"/><path d="M26 12l6 5 6-5M26 52l6-5 6 5M10 27l8 1-3 7M54 37l-8-1 3-7M10 37l8-1-3-7M54 27l-8 1 3 7"/></g></svg>`;
  if (temp < 15) return `<svg class="wx-icon" viewBox="0 0 64 64"><circle cx="24" cy="24" r="10" fill="#fde047"/>
    <path d="M20 50h26a10 10 0 0 0 0-20 14 14 0 0 0-26 4 8 8 0 0 0 0 16z" fill="#ffffff" stroke="#94a3b8" stroke-width="1.5"/></svg>`;
  return `<svg class="wx-icon" viewBox="0 0 64 64"><g stroke="#fde047" stroke-width="3" stroke-linecap="round">
    <path d="M32 6v7M32 51v7M6 32h7M51 32h7M13.6 13.6l5 5M45.4 45.4l5 5M13.6 50.4l5-5M45.4 18.6l5-5"/></g><circle cx="32" cy="32" r="12" fill="#facc15" stroke="#f59e0b" stroke-width="2"/></svg>`;
}
