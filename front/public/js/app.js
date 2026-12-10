// Shell de la aplicación: navegación, salud de módulos, modo operador.
import { api, esc, ICONS, op, patch, startStore, store, toast } from './core.js';
import dashboard from './views/dashboard.js';
import central from './views/central.js';
import taxis from './views/taxis.js';
import customers from './views/customers.js';
import ctc from './views/ctc.js';
import audit from './views/audit.js';

const ROUTES = { '': dashboard, central, taxis, customers, ctc, audit };
const view = document.getElementById('view');
let cleanup = null;

function route() {
  const [name = '', ...params] = location.hash.replace(/^#\/?/, '').split('/');
  const v = ROUTES[name] || dashboard;
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', (a.dataset.route === (name || 'dashboard'))));
  document.getElementById('pageTitle').textContent = v.title;
  document.getElementById('pageSub').textContent = v.sub;
  document.title = `EasyCab · ${v.title}`;
  view.innerHTML = '';
  view.style.animation = 'none'; void view.offsetWidth; view.style.animation = '';
  cleanup = v.mount(view, params) || null;
  window.scrollTo({ top: 0 });
}

// ------------------------------------------------------------- barra lateral
const health = document.getElementById('health');
const pills = document.getElementById('topPills');
store.sub((s) => {
  const h = (s && s.health) || {};
  const on = store.online;
  const row = (name, ok) => `<div class="health-row"><span>${name}</span><span class="dot ${ok ? 'ok' : 'ko'}"></span></div>`;
  patch(health, `<h4>Módulos</h4>${row('API_Central', on)}${row('Kafka', on && h.kafka)}${row('EC_Registry', on && h.registry)}${row('EC_CTC', on && h.ctc)}`);
  if (!s || !on) { patch(pills, `<span class="pill ko"><span class="dot ko"></span>Sin conexión con la central</span>`); return; }
  const c = s.ctc || {};
  const temp = c.temperature != null ? `${Number(c.temperature).toFixed(1)} °C` : '—';
  patch(pills, `
    <span class="pill ${s.system === 'OK' ? 'ok' : 'ko'}"><span class="dot ${s.system === 'OK' ? 'ok' : 'ko'}"></span>Sistema ${esc(s.system)}</span>
    <span class="pill ${c.status === 'KO' ? 'ko' : c.status === 'OK' ? 'ok' : 'warn'}">CTC ${esc(c.status || '…')} · ${esc(c.city || '—')} ${esc(temp)}</span>
    <span class="pill">${s.stats.taxis_active}/${s.stats.taxis_registered} taxis activos</span>`);
});

// ---------------------------------------------------------------- operador
const opBtn = document.getElementById('opBtn');
const modal = document.getElementById('opModal');
function renderOp() {
  opBtn.classList.toggle('on', op.on);
  opBtn.innerHTML = op.on ? `${ICONS.unlock}<span>Operador activo</span>` : `${ICONS.lock}<span>Modo operador</span>`;
}
export function askOperator() {
  document.getElementById('opErr').textContent = '';
  document.getElementById('opToken').value = '';
  modal.showModal();
  setTimeout(() => document.getElementById('opToken').focus(), 50);
}
opBtn.addEventListener('click', () => {
  if (op.on) { op.token = ''; renderOp(); document.dispatchEvent(new CustomEvent('op-change')); toast('INFO', 'Modo operador desactivado'); }
  else askOperator();
});
document.getElementById('opCancel').addEventListener('click', () => modal.close());
document.getElementById('opForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const token = document.getElementById('opToken').value.trim();
  const prev = op.token; op.token = token;
  try {
    await api('/gw/admin/verify'); await api('/api/admin/verify');
    modal.close(); renderOp(); document.dispatchEvent(new CustomEvent('op-change'));
    toast('OK', 'Modo operador activado', 'Ya puedes dar órdenes a la flota');
  } catch {
    op.token = prev; document.getElementById('opErr').textContent = 'Token incorrecto';
  }
});
document.addEventListener('op-change', renderOp);
document.addEventListener('need-op', askOperator);

// Fuentes: carga no bloqueante (si no hay Internet se usan las del sistema).
const fonts = document.createElement('link');
fonts.rel = 'stylesheet';
fonts.href = 'https://fonts.googleapis.com/css2?family=Fredoka:wght@500;600;700&family=Nunito:wght@500;600;700;800;900&family=JetBrains+Mono:wght@400;600&display=swap';
document.head.appendChild(fonts);

renderOp();
window.addEventListener('hashchange', route);
startStore().then(route);
