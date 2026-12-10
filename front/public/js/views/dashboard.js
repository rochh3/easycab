import { animateNumber, custBadge, esc, fmtTime, patch, stateBadge, store, weatherIcon } from '../core.js';
import { mountMap } from './mapPanel.js';

export function weatherCard(c, central = true) {
  c = c || {};
  const t = c.temperature;
  const pct = t == null ? 37.5 : Math.max(0, Math.min(100, ((t + 15) / 40) * 100));
  return `
    <div class="card-head"><h3>Tráfico de la ciudad</h3><span class="badge ${c.status === 'KO' ? 'ko' : c.status === 'OK' ? 'ok' : 'warn'}">${esc(c.status || '…')}</span></div>
    <div class="weather-main">
      ${weatherIcon(t, c.status === 'KO')}
      <div>
        <div class="temp-big">${t == null ? '—' : Number(t).toFixed(1)}<small> °C</small></div>
        <div class="muted">${esc(c.city || '—')} · ${esc(c.source || 'sin datos')}</div>
      </div>
    </div>
    <div class="thermo"><span class="zero"></span><span class="knob" style="left:${pct}%"></span></div>
    <div class="thermo-scale"><span>-15°</span><span>0°</span><span>25°</span></div>
    <p class="small muted" style="margin:10px 0 0">${esc(c.message || '')}${central && c.checked_at ? ` · consultado ${fmtTime(c.checked_at)}` : ''}${central && c.reachable === false ? ' · <b style="color:var(--ko-text)">EC_CTC no responde</b>' : ''}</p>`;
}

export function weatherChip(c) {
  c = c || {};
  const t = c.temperature;
  const st = c.status === 'KO' ? 'ko' : c.status === 'OK' ? 'ok' : 'warn';
  return `${weatherIcon(t, c.status === 'KO')}
    <div class="wx-txt"><b>${t == null ? '—' : Number(t).toFixed(1)}°C</b><span>${esc(c.city || '—')}</span></div>
    <span class="badge ${st}" title="${esc(c.message || '')}">${c.status === 'KO' ? 'Tráfico KO' : c.status === 'OK' ? 'Tráfico OK' : '…'}</span>
    ${c.reachable === false ? '<span class="badge ko">CTC caído</span>' : ''}`;
}

export function eventItem(r) {
  return `<div class="ev ${esc(r.level)}"><span class="bar"></span><div>
    <div class="t"><span>${esc(r.action)}</span><time>${fmtTime(r.ts)}</time></div>
    <div class="d">${esc(r.details || '')}</div>
    <div class="m">${esc(r.module || '')} · ${esc(r.actor || '')} · ${esc(r.source_ip || '-')}</div></div></div>`;
}

export function taxiTable(taxis) {
  if (!taxis.length) return '<div class="empty">Sin taxis registrados</div>';
  return `<div class="table-wrap"><table class="table"><thead><tr><th>Id</th><th>Destino</th><th>Estado</th><th>Pos.</th><th>Sensores</th><th>Token</th></tr></thead><tbody>
    ${taxis.map((t) => `<tr>
      <td><a href="#/taxis/${t.id}"><span class="chip-id ${t.connected ? t.color : 'gray'}">${t.id}${esc(t.customer || '')}</span></a></td>
      <td>${t.dest ? `<span class="chip-id ${t.job === 'PICKUP' ? 'cust' : t.dest.length === 1 ? 'loc' : 'gray'}" style="height:26px">${esc(t.dest)}</span>` : '<span class="muted">—</span>'}</td>
      <td>${stateBadge(t.state)} <span class="small muted">${esc(t.status)}</span></td>
      <td class="mono">${t.connected ? `[${t.x},${t.y}]` : '—'}</td>
      <td>${t.connected ? `<span class="badge ${t.sensors === 'OK' ? 'ok' : 'ko'}">${esc(t.sensors)}</span>` : '<span class="muted">—</span>'}</td>
      <td>${t.token ? `<span class="token">${esc(t.token)}</span>` : `<span class="badge ${t.registered ? '' : 'ko'}">${t.registered ? 'Sin sesión' : 'No registrado'}</span>`}</td>
    </tr>`).join('')}</tbody></table></div>`;
}

export function customerTable(customers) {
  if (!customers.length) return '<div class="empty">Sin clientes conectados</div>';
  return `<div class="table-wrap"><table class="table"><thead><tr><th>Id</th><th>Destino</th><th>Estado</th><th>Pos.</th><th>Hechos</th></tr></thead><tbody>
    ${customers.map((c) => `<tr style="${c.connected ? '' : 'opacity:.5'}">
      <td><a href="#/customers"><span class="chip-id cust">${esc(c.id)}</span></a></td>
      <td>${c.dest ? `<span class="chip-id loc" style="height:26px">${esc(c.dest)}</span>` : '<span class="muted">—</span>'}</td>
      <td>${custBadge(c.state)} <span class="small muted">${esc(c.status)}</span></td>
      <td class="mono">[${c.x},${c.y}]</td>
      <td class="mono">${c.done} <span class="muted">/ ${c.denied} KO</span></td>
    </tr>`).join('')}</tbody></table></div>`;
}

export default {
  title: 'Dashboard',
  sub: 'Estado en tiempo real de la ciudad y de la flota autónoma',
  mount(root) {
    root.innerHTML = `
      <div class="grid">
        <div class="js-map map-hero"></div>
        <div class="kpis">
          <div class="card kpi" style="--kpi-c:#bbf7d0"><div class="label">Taxis activos</div><div class="value js-k1">0</div><div class="foot js-k1f"></div></div>
          <div class="card kpi" style="--kpi-c:#bae6fd"><div class="label">En servicio</div><div class="value js-k2">0</div><div class="foot js-k2f"></div></div>
          <div class="card kpi" style="--kpi-c:#fef08a"><div class="label">Clientes esperando</div><div class="value js-k3">0</div><div class="foot js-k3f"></div></div>
          <div class="card kpi" style="--kpi-c:#ddd6fe"><div class="label">Servicios completados</div><div class="value js-k4">0</div><div class="foot js-k4f"></div></div>
        </div>
        <div class="dash-bottom">
          <div class="card"><div class="card-head"><h3>Taxis</h3><span class="sub js-tsub"></span></div><div class="js-taxis"></div></div>
          <div class="card"><div class="card-head"><h3>Clientes</h3><span class="sub js-csub"></span></div><div class="js-cust"></div></div>
          <div class="card"><div class="card-head"><h3>Actividad en vivo</h3><a class="sub" href="#/audit">Ver auditoría →</a></div><div class="feed js-feed"></div></div>
        </div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    const map = mountMap($('.js-map'), {
      title: 'Ciudad EasyCab', subtitle: 'Zona de servicio 20×20 · los bordes conectan · arrastra para girar',
      onPick: (u) => { if (u.kind === 'taxi') location.hash = `#/taxis/${u.id}`; else if (u.kind === 'cust') location.hash = '#/customers'; },
    });
    const wx = document.createElement('a');
    wx.className = 'wx-chip'; wx.href = '#/ctc'; wx.title = 'Tráfico de la ciudad (EC_CTC)';
    root.querySelector('.map-stage').appendChild(wx);
    const feed = $('.js-feed');
    const renderFeed = () => patch(feed, store.audit.slice(-40).reverse().map(eventItem).join('') || '<div class="empty">Sin eventos todavía</div>');
    renderFeed();
    const onAudit = () => renderFeed();
    document.addEventListener('audit', onAudit);

    const unsub = store.sub((s) => {
      if (!s) return;
      map.update(s.map);
      const st = s.stats;
      animateNumber($('.js-k1'), st.taxis_active); $('.js-k1f').textContent = `de ${st.taxis_registered} registrados`;
      animateNumber($('.js-k2'), st.taxis_busy); $('.js-k2f').textContent = `${st.customers_onboard} clientes a bordo`;
      animateNumber($('.js-k3'), st.customers_waiting); $('.js-k3f').textContent = `${s.customers.length} clientes conectados`;
      animateNumber($('.js-k4'), st.services_ok); $('.js-k4f').textContent = `${st.services_ko} denegados / interrumpidos`;
      patch(wx, weatherChip(s.ctc));
      patch($('.js-taxis'), taxiTable(s.taxis));
      patch($('.js-cust'), customerTable(s.customers));
      $('.js-tsub').textContent = `${st.tokens_in_db} token(s) en vigor`;
      $('.js-csub').textContent = `${st.customers_onboard} a bordo`;
    });
    if (store.state) store.emit();
    return () => { unsub(); document.removeEventListener('audit', onAudit); map.dispose(); };
  },
};
