// Consola web de cada taxi: Digital Engine (EC_DE) + sensores (EC_S) + vista 3D en persecución.
import { api, esc, fmtTime, ICONS, op, patch, stateBadge, store, toast } from '../core.js';
import { mountMap } from './mapPanel.js';

const INC_ICON = { obstacle: '⛔', red_light: '🚦', pedestrian: '🚶', vehicle: '🚗', other: '⚠' };

function logList(items) {
  return items.slice(-60).reverse().map((l) => `<div><time>${fmtTime(l.ts)}</time><span class="${esc(l.level)}">${esc(l.msg)}</span></div>`).join('')
    || '<div class="muted">Sin eventos</div>';
}

function deCard(de, id) {
  if (!de) return `<div class="card-head"><h3>Digital Engine · EC_DE</h3><span class="badge ko">Sin conexión</span></div>
    <div class="empty">${ICONS.empty}La aplicación del taxi ${id} no responde</div>`;
  const dis = op.on ? '' : 'disabled';
  return `
    <div class="card-head"><h3>Digital Engine · EC_DE</h3>${stateBadge(de.state)}</div>
    <div class="kv" style="margin-bottom:12px">
      <div><span>Registro</span><b style="color:${de.registered ? 'var(--ok-text)' : 'var(--ko-text)'}">${de.registered ? 'Alta' : 'Sin alta'}</b></div>
      <div><span>Sesión</span><b style="color:${de.authenticated ? 'var(--ok-text)' : 'var(--ko-text)'}">${de.authenticated ? 'Activa' : 'No'}</b></div>
      <div><span>Central</span><b style="color:${de.central_link ? 'var(--ok-text)' : 'var(--ko-text)'}">${de.central_link ? 'Enlazada' : 'Sin enlace'}</b></div>
      <div><span>Posición</span><b>${de.x ? `[${de.x},${de.y}]` : '—'}</b></div>
      <div><span>Destino</span><b>${esc(de.label || '—')}</b></div>
      <div><span>Pasos</span><b>${de.steps}</b></div>
    </div>
    <div class="row wrap small" style="margin-bottom:12px">
      ${de.token ? `<span class="token">token ${esc(de.token)}</span><span class="muted">solo en memoria</span>` : '<span class="muted">Sin token</span>'}
      ${de.auth_error ? `<span class="badge ko">${esc(de.auth_error)}</span>` : ''}
      ${de.auto ? '<span class="badge violet">Modo automático</span>' : ''}
    </div>
    <div class="cmd-row" style="grid-template-columns:1fr 1fr">
      <button class="btn sm" data-de="register" ${dis}>${ICONS.plus}${de.registered ? 'Renovar alta' : 'Alta en Registry'}</button>
      <button class="btn ko sm" data-de="unregister" ${dis || (de.registered ? '' : 'disabled')}>${ICONS.trash}Baja</button>
      <button class="btn primary sm" data-de="auth" ${dis || (de.registered && !de.authenticated ? '' : 'disabled')}>${ICONS.key}Autenticar</button>
      <button class="btn sm" data-de="logout" ${dis || (de.authenticated ? '' : 'disabled')}>${ICONS.logout}Desconectar</button>
    </div>
    ${op.on ? '' : `<div class="locked-note" style="margin-top:10px">${ICONS.lock}<span>Menú del taxi bloqueado: activa el <a href="#" data-act="op" style="color:var(--accent)">modo operador</a></span></div>`}`;
}

function sensorCard(s) {
  if (!s) return `<div class="card-head"><h3>Sensores · EC_S</h3><span class="badge ko">Sin conexión</span></div><div class="empty">${ICONS.empty}EC_S no responde</div>`;
  const ring = !s.connected ? 'off' : s.incident ? 'ko' : 'ok';
  const dis = op.on ? '' : 'disabled';
  return `
    <div class="card-head"><h3>Sensores · EC_S</h3><span class="sub">${s.connected ? `→ ${esc(s.de)}` : 'buscando Digital Engine…'}</span></div>
    <div class="sensor-ring ${ring}"><div class="sensor-core">${ring === 'off' ? '—' : s.status}<small>${ring === 'off' ? 'SIN ENLACE' : s.incident ? 'INCIDENCIA' : 'RUTA LIBRE'}</small></div></div>
    <p class="small muted" style="text-align:center;margin:-6px 0 12px">${s.incident ? esc(s.incident_label) : 'Lidar, proximidad y GPS sin anomalías'} · ${s.sent} lecturas (1/s)</p>
    <div class="inc-grid">
      ${Object.entries(s.incidents).filter(([k]) => k !== 'other').map(([k, label]) => `<button class="btn sm ${s.incident === k ? 'on' : ''}" data-inc="${k}" ${dis}>${INC_ICON[k]} ${esc(label)}</button>`).join('')}
    </div>
    <button class="btn ok sm" data-inc="clear" style="width:100%;margin-top:8px" ${dis || (s.incident ? '' : 'disabled')}>${ICONS.check}Contingencia resuelta (OK)</button>`;
}

export default {
  title: 'Taxis',
  sub: 'Consola de cada vehículo: Digital Engine, sensores y vista en persecución',
  mount(root, params) {
    const ids = store.modules.taxis || [];
    let current = Number(params[0] ?? ids[0]);
    if (!ids.length) { root.innerHTML = '<div class="card empty">No hay consolas de taxi configuradas en el Front</div>'; return null; }
    if (!ids.includes(current)) current = ids[0];
    root.innerHTML = `
      <div class="tabs js-tabs"></div>
      <div class="grid taxi-layout">
        <div class="grid">
          <div class="js-map"></div>
          <div class="card"><div class="card-head"><h3>Registro del vehículo</h3><span class="seg js-logsel"><button data-log="de" class="on">Digital Engine</button><button data-log="s">Sensores</button></span></div><div class="log js-log"></div></div>
        </div>
        <div class="grid">
          <div class="card js-de"><div class="skeleton" style="height:220px"></div></div>
          <div class="card js-s"><div class="skeleton" style="height:300px"></div></div>
        </div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    const map = mountMap($('.js-map'), { title: `Taxi ${current}`, subtitle: 'Mapa recibido por el taxi (cifrado AES-GCM)', follow: current,
      views: ['follow', 'iso', 'top'], compact: true });
    let de = null, sensor = null, logSel = 'de', alive = true, timer;

    const renderTabs = () => {
      const st = store.state;
      patch($('.js-tabs'), ids.map((id) => {
        const t = st && st.taxis.find((x) => x.id === id);
        const cls = t && t.connected ? t.color : 'gray';
        return `<a class="tab ${id === current ? 'on' : ''}" href="#/taxis/${id}"><span class="chip-id ${cls}">${id}</span>Taxi ${id}</a>`;
      }).join(''));
    };
    const render = () => {
      patch($('.js-de'), deCard(de, current));
      patch($('.js-s'), sensorCard(sensor));
      patch($('.js-log'), logList(logSel === 'de' ? (de?.log || []) : (sensor?.log || [])));
      const snap = de && de.map ? de.map : store.state && store.state.map;
      if (snap) map.update(snap);
      map.setSub(de && de.map ? 'Mapa recibido por el taxi (cifrado AES-GCM)' : 'Vista de la central (taxi sin sesión)');
    };
    const tick = async () => {
      const [a, b] = await Promise.allSettled([api(`/gw/taxi/${current}/status`), api(`/gw/sensor/${current}/status`)]);
      de = a.status === 'fulfilled' ? a.value : null;
      sensor = b.status === 'fulfilled' ? b.value : null;
      if (!alive) return;
      render(); renderTabs();
      timer = setTimeout(tick, 700);
    };
    tick();

    const onClick = async (e) => {
      if (e.target.closest('[data-act="op"]')) { e.preventDefault(); document.dispatchEvent(new CustomEvent('need-op')); return; }
      const ls = e.target.closest('[data-log]');
      if (ls) { logSel = ls.dataset.log; root.querySelectorAll('[data-log]').forEach((x) => x.classList.toggle('on', x === ls)); render(); return; }
      const b = e.target.closest('[data-de],[data-inc]'); if (!b) return;
      b.disabled = true;
      try {
        if (b.dataset.de) {
          const r = await api(`/gw/taxi/${current}/${b.dataset.de}`, { method: 'POST' });
          toast('OK', `Taxi ${current}`, r.result);
        } else if (b.dataset.inc === 'clear') {
          await api(`/gw/sensor/${current}/clear`, { method: 'POST' });
          toast('OK', `Sensores taxi ${current}`, 'Contingencia resuelta');
        } else {
          await api(`/gw/sensor/${current}/incident`, { method: 'POST', body: { type: b.dataset.inc } });
          toast('WARN', `Sensores taxi ${current}`, 'Incidencia provocada: el taxi se detiene');
        }
      } catch (err) { toast('ERROR', `Taxi ${current}`, err.message); }
      finally { b.disabled = false; }
    };
    root.addEventListener('click', onClick);
    const unsub = store.sub(() => { renderTabs(); if (!de || !de.map) render(); });
    const onOp = () => { $('.js-de')._html = null; $('.js-s')._html = null; render(); };
    document.addEventListener('op-change', onOp);
    return () => { alive = false; clearTimeout(timer); unsub(); root.removeEventListener('click', onClick); document.removeEventListener('op-change', onOp); map.dispose(); };
  },
};
