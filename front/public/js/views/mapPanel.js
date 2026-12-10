// Tarjeta reutilizable con el mapa 3D, controles de cámara, leyenda y tooltip.
import { CityScene, webglAvailable } from '../city3d.js';
import { esc } from '../core.js';

export function mountMap(card, { title, subtitle, follow = null, views = ['iso', 'top', 'orbit'], onPick = null, compact = false }) {
  const LABELS = { iso: 'Perspectiva', top: 'Cenital', orbit: 'Órbita', follow: 'Persecución' };
  card.classList.add('card', 'map-card');
  card.innerHTML = `
    <div class="map-stage">
      <div class="map-overlay">
        <div class="map-title"><b>${esc(title)}</b><span class="js-sub">${esc(subtitle || '')}</span></div>
        <div class="seg js-views">${views.map((v) => `<button type="button" data-view="${v}">${LABELS[v]}</button>`).join('')}</div>
      </div>
      <div class="map-banner js-banner">❄ Circulación no viable (CTC KO) · los taxis vuelven a la base</div>
      <div class="legend">
        <span><i style="background:#22c55e"></i>Taxi en marcha</span>
        <span><i style="background:#ef4444"></i>Taxi parado</span>
        <span><i style="background:#2563eb"></i>Edificio destino</span>
        <span><i style="background:#facc15"></i>Cliente</span>
        <span><i style="background:#7c3aed"></i>Base [1,1]</span><span><i style="background:#f59e0b"></i>Ruta a recogida</span>
      </div>
      <div class="map-tip js-tip"></div>
    </div>`;
  const stage = card.querySelector('.map-stage');
  const tip = card.querySelector('.js-tip');
  const banner = card.querySelector('.js-banner');
  if (!webglAvailable()) {
    stage.insertAdjacentHTML('beforeend', '<div class="empty" style="position:absolute;inset:0">Tu navegador no soporta WebGL</div>');
    return { update() {}, dispose() {}, setSub() {} };
  }
  const scene = new CityScene(stage, {
    follow, compact,
    onPick: (u) => onPick && onPick(u),
    onHover: (u, px) => {
      if (!u || !px) { tip.classList.remove('show'); return; }
      let html = '';
      if (u.kind === 'taxi' && u.data) {
        const t = u.data;
        html = `<b>Taxi ${t.id}</b> · ${esc(t.status)}<br><span class="muted">[${t.x},${t.y}] → ${esc(t.dest || '—')} · sensores ${esc(t.sensors)}</span>`;
      } else if (u.kind === 'cust' && u.data) {
        const c = u.data;
        html = `<b>Cliente ${esc(c.id)}</b> · ${esc(c.message || c.state)}<br><span class="muted">[${c.x},${c.y}] → ${esc(c.dest || '—')}</span>`;
      } else if (u.kind === 'loc') html = `<b>Localización ${esc(u.id)}</b>`;
      tip.innerHTML = html; tip.style.left = `${px[0]}px`; tip.style.top = `${px[1]}px`; tip.classList.add('show');
    },
  });
  const seg = card.querySelector('.js-views');
  const mark = () => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.view === scene.view));
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    scene.setView(b.dataset.view); mark();
  });
  mark();
  return {
    scene,
    update(snap) {
      scene.update(snap);
      banner.classList.toggle('show', !!(snap && snap.ctc && snap.ctc.status === 'KO'));
    },
    setSub(text) { card.querySelector('.js-sub').textContent = text; },
    dispose() { scene.dispose(); },
  };
}
