import { api, esc, ICONS, op, patch, stateBadge, store, toast } from '../core.js';
import { eventItem } from './dashboard.js';

function healthCard(name, ok, detail) {
  return `<div class="card kpi" style="--kpi-c:${ok ? '#bbf7d0' : '#fecdd3'}">
    <div class="label">${esc(name)}</div>
    <div class="row" style="margin-top:8px"><span class="dot ${ok ? 'ok' : 'ko'}"></span><b>${ok ? 'Operativo' : 'Caído'}</b></div>
    <div class="foot" style="margin-top:6px">${esc(detail)}</div></div>`;
}

function taxiCard(t, locations) {
  const offline = !t.connected;
  const lockNote = `<div class="locked-note">${ICONS.lock}<span>Activa el <a href="#" data-act="op" style="color:var(--accent)">modo operador</a> para dar órdenes</span></div>`;
  const controls = offline ? `<div class="locked-note">${t.registered ? 'Taxi sin sesión activa: debe autenticarse' : 'Taxi no registrado'}</div>`
    : !op.on ? lockNote : `
    <div class="cmd-row">
      <button class="btn ko sm" data-cmd="stop" data-id="${t.id}" ${t.manual_stop ? 'disabled' : ''}>${ICONS.stop}Parar</button>
      <button class="btn ok sm" data-cmd="resume" data-id="${t.id}" ${t.manual_stop ? '' : 'disabled'}>${ICONS.play}Reanudar</button>
      <button class="btn sm" data-cmd="base" data-id="${t.id}">${ICONS.home}Base</button>
    </div>
    <div class="goto-row">
      <select data-goto="${t.id}">${Object.keys(locations).map((l) => `<option value="${l}">Localización ${l} [${locations[l]}]</option>`).join('')}
        <option value="custom">Coordenadas…</option></select>
      <button class="btn primary sm" data-cmd="goto" data-id="${t.id}">${ICONS.pin}Ir</button>
    </div>`;
  return `<div class="card taxi-card ${offline ? 'offline' : t.color}">
    <div class="taxi-top">
      <span class="chip-id ${offline ? 'gray' : t.color}">${t.id}</span>
      <div><b>Taxi ${t.id}</b><div class="small muted">${esc(t.status)}</div></div>
      <span class="spacer"></span>${stateBadge(t.state)}
    </div>
    <div class="kv">
      <div><span>Posición</span><b>${offline ? '—' : `[${t.x},${t.y}]`}</b></div>
      <div><span>Destino</span><b>${esc(t.dest || '—')}</b></div>
      <div><span>Cliente</span><b>${esc(t.assigned_customer || '—')}</b></div>
      <div><span>Sensores</span><b style="color:${t.sensors === 'OK' ? 'var(--ok-text)' : 'var(--ko-text)'}">${offline ? '—' : esc(t.sensors)}</b></div>
      <div><span>Servicios</span><b>${t.services}</b></div>
      <div><span>IP</span><b>${esc(t.ip)}</b></div>
    </div>
    <div class="row wrap small">
      <span class="badge ${t.registered ? 'ok' : 'ko'}">${t.registered ? 'Registrado' : 'No registrado'}</span>
      <span class="badge ${t.authenticated ? 'ok' : ''}">${t.authenticated ? 'Autenticado' : 'Sin autenticar'}</span>
      ${t.token ? `<span class="token" title="Token de sesión (enmascarado)">${esc(t.token)}</span>` : ''}
      ${t.manual_stop ? '<span class="badge ko">Parado por la central</span>' : ''}
    </div>
    ${controls}
  </div>`;
}

export default {
  title: 'Central',
  sub: 'EC_Central · gobierno de la flota y órdenes a los taxis',
  mount(root) {
    root.innerHTML = `
      <div class="grid">
        <div class="kpis js-health"></div>
        <div class="card-head" style="margin:6px 0 -4px"><h3>Flota</h3><span class="sub">Opciones del punto 10: parar, reanudar, ir a destino y volver a la base</span></div>
        <div class="cmd-grid js-cards"></div>
        <div class="card"><div class="card-head"><h3>Órdenes y eventos de seguridad</h3><a class="sub" href="#/audit">Auditoría completa →</a></div><div class="feed js-feed" style="max-height:340px"></div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);

    const onClick = async (e) => {
      if (e.target.closest('[data-act="op"]')) { e.preventDefault(); document.dispatchEvent(new CustomEvent('need-op')); return; }
      const b = e.target.closest('[data-cmd]'); if (!b) return;
      const id = b.dataset.id; const action = b.dataset.cmd;
      let destination = null;
      if (action === 'goto') {
        destination = root.querySelector(`[data-goto="${id}"]`).value;
        if (destination === 'custom') {
          destination = prompt('Coordenadas destino (x,y) entre 1 y 20', '10,10');
          if (!destination) return;
        }
      }
      b.disabled = true;
      try {
        const r = await api(`/api/taxis/${id}/command`, { method: 'PUT', body: { action, destination } });
        toast('OK', `Taxi ${id}`, r.result);
      } catch (err) { toast('ERROR', `Orden rechazada (taxi ${id})`, err.message); }
      finally { b.disabled = false; }
    };
    root.addEventListener('click', onClick);

    const renderFeed = () => patch($('.js-feed'), store.audit.filter((r) => /Orden|Token|Autentic|Bloqueo|Replay|MITM|rechaz|Baja|Alta|TLS/i.test(r.action + r.details))
      .slice(-40).reverse().map(eventItem).join('') || '<div class="empty">Sin eventos</div>');
    document.addEventListener('audit', renderFeed); renderFeed();

    const render = (s) => {
      if (!s) return;
      const h = s.health; const st = s.stats;
      const up = `${Math.floor(st.uptime / 3600)}h ${Math.floor((st.uptime % 3600) / 60)}m`;
      patch($('.js-health'), healthCard('API_Central', store.online, `Activa ${up}`) + healthCard('Kafka', h.kafka, 'Streaming de eventos')
        + healthCard('EC_Registry', h.registry, 'HTTPS · alta/baja') + healthCard('EC_CTC', h.ctc, `Tráfico ${s.ctc.status} · ${s.ctc.city || ''}`));
      patch($('.js-cards'), s.taxis.map((t) => taxiCard(t, s.map.locations)).join('') || '<div class="card empty">No hay taxis registrados</div>');
    };
    const unsub = store.sub(render);
    const onOp = () => { $('.js-cards')._html = null; render(store.state); };
    document.addEventListener('op-change', onOp);
    render(store.state);
    return () => { unsub(); root.removeEventListener('click', onClick); document.removeEventListener('audit', renderFeed); document.removeEventListener('op-change', onOp); };
  },
};
