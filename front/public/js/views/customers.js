// Aplicación de cada cliente (EC_Customer), presentada como una app móvil de ride-hailing.
import { api, custBadge, esc, fmtTime, ICONS, op, patch, store, toast } from '../core.js';

const N = 20;
function minimap(c, snap) {
  if (!snap) return '';
  const cell = 100 / N;
  const loc = Object.entries(snap.locations || {}).map(([id, [x, y]]) => `
    <rect x="${(x - 1) * cell + .6}" y="${(y - 1) * cell + .6}" width="${cell - 1.2}" height="${cell - 1.2}" rx="1.2" fill="${c && c.current && c.current.dest === id ? '#2563eb' : '#7c95c9'}" stroke="#fff" stroke-width=".4"/>
    <text x="${(x - .5) * cell}" y="${(y - .5) * cell + 1.3}" font-size="3.4" text-anchor="middle" fill="#fff" font-weight="800">${id}</text>`).join('');
  const taxis = (snap.taxis || []).map((t) => `<circle cx="${(t.x - .5) * cell}" cy="${(t.y - .5) * cell}" r="${c && c.taxi === t.id ? 2.4 : 1.6}"
    fill="${t.color === 'green' ? '#22c55e' : '#ef4444'}" stroke="#fff" stroke-width="${c && c.taxi === t.id ? '.8' : '.4'}" ${c && c.taxi === t.id ? '' : 'opacity=".7"'}/>`).join('');
  const me = c ? `<circle cx="${(c.x - .5) * cell}" cy="${(c.y - .5) * cell}" r="2.4" fill="#facc15" stroke="#1a1400" stroke-width=".5">
    <animate attributeName="r" values="2.2;3;2.2" dur="1.6s" repeatCount="indefinite"/></circle>` : '';
  const grid = Array.from({ length: N + 1 }, (_, i) => `<path d="M${i * cell} 0V100M0 ${i * cell}H100" stroke="rgba(255,255,255,.18)" stroke-width=".25" stroke-dasharray="1 1"/>`).join('');
  return `<svg class="minimap" viewBox="0 0 100 100">${grid}${loc}${taxis}${me}</svg>`;
}

const STEPS = ['Solicitud', 'Asignado', 'A bordo', 'Destino'];
function progress(state) {
  const idx = { REQUESTING: 0, ASSIGNED: 1, ONBOARD: 2, DONE: 4, DENIED: -1, INTERRUPTED: -1 }[state];
  return `<div class="progress">${STEPS.map((s, i) => {
    let cls = '';
    if (idx === -1) cls = i === 0 ? 'fail' : '';
    else if (idx !== undefined) cls = i < idx ? 'done' : i === idx ? 'cur' : '';
    return `<div class="st ${cls}"><i></i>${s}</div>`;
  }).join('')}</div>`;
}

function phone(id, c, central, snap) {
  if (!c) return `<div class="phone-top row"><div class="avatar">${esc(id)}</div><div><b>Cliente ${esc(id)}</b><div class="small muted">EC_Customer no responde</div></div></div>
    <div class="trip"><div class="empty">${ICONS.empty}Aplicación del cliente desconectada</div></div>`;
  const locs = Object.keys((snap && snap.locations) || {});
  const dest = c.current ? c.current.dest : null;
  return `
    <div class="phone-top row">
      <div class="avatar">${esc(c.id)}</div>
      <div><b>Cliente ${esc(c.id)}</b><div class="small muted">Posición [${c.x},${c.y}] · ${c.total - c.queue.length}/${c.total} servicios</div></div>
      <span class="spacer"></span>${custBadge(c.state)}
    </div>
    <div class="trip">
      ${progress(c.state)}
      <div class="row">
        ${dest ? `<span class="chip-id loc" style="width:42px;height:42px;font-size:18px">${esc(dest)}</span>` : ''}
        <div><div class="trip-msg">${esc(c.message)}</div><div class="small muted">${c.taxi != null ? `Taxi ${c.taxi}` : 'Sin taxi asignado'}${central && central.connected === false ? ' · desconectado de la central' : ''}</div></div>
      </div>
      ${minimap(c, snap)}
      <div><div class="small muted" style="margin-bottom:6px">Próximos destinos (fichero de servicios)</div>
        <div class="queue">${c.queue.map((q) => `<span class="chip-id loc" style="height:26px">${esc(q)}</span>`).join('') || '<span class="small muted">Ninguno</span>'}</div></div>
      <div class="goto-row">
        <select data-add="${esc(c.id)}" ${op.on ? '' : 'disabled'}>${locs.map((l) => `<option>${l}</option>`).join('')}</select>
        <button class="btn primary sm" data-addbtn="${esc(c.id)}" ${op.on ? '' : 'disabled'}>${ICONS.plus}Pedir taxi</button>
      </div>
      <div class="hist">${c.history.slice().reverse().map((h) => `<div><span><b>${esc(h.dest)}</b> · ${esc(h.message || '')}</span>
        <span class="badge ${h.status === 'OK' ? 'ok' : 'ko'}">${esc(h.status)} ${fmtTime(h.ended)}</span></div>`).join('')}</div>
    </div>`;
}

export default {
  title: 'Clientes',
  sub: 'Aplicación EC_Customer de cada usuario: solicitud, seguimiento y destinos',
  mount(root) {
    const ids = store.modules.customers || [];
    if (!ids.length) { root.innerHTML = '<div class="card empty">No hay clientes configurados en el Front</div>'; return null; }
    root.innerHTML = `<div class="cust-grid">${ids.map((id) => `<div class="card phone" data-c="${id}"><div class="skeleton" style="height:420px;margin:18px"></div></div>`).join('')}</div>`;
    const data = {}; let alive = true; let timer;
    const render = () => {
      const s = store.state;
      for (const id of ids) {
        const central = s && s.customers.find((c) => c.id === id);
        patch(root.querySelector(`[data-c="${id}"]`), phone(id, data[id], central, s && s.map));
      }
    };
    const tick = async () => {
      const res = await Promise.allSettled(ids.map((id) => api(`/gw/customer/${id}/status`)));
      res.forEach((r, i) => { data[ids[i]] = r.status === 'fulfilled' ? r.value : null; });
      if (!alive) return;
      render(); timer = setTimeout(tick, 900);
    };
    tick();
    const onClick = async (e) => {
      const b = e.target.closest('[data-addbtn]'); if (!b) return;
      const id = b.dataset.addbtn; const dest = root.querySelector(`[data-add="${id}"]`).value;
      try { await api(`/gw/customer/${id}/services`, { method: 'POST', body: { dest } }); toast('OK', `Cliente ${id}`, `Destino ${dest} añadido a la cola`); }
      catch (err) { toast('ERROR', `Cliente ${id}`, err.message); }
    };
    root.addEventListener('click', onClick);
    const onOp = () => { root.querySelectorAll('[data-c]').forEach((el) => { el._html = null; }); render(); };
    document.addEventListener('op-change', onOp);
    return () => { alive = false; clearTimeout(timer); root.removeEventListener('click', onClick); document.removeEventListener('op-change', onOp); };
  },
};
