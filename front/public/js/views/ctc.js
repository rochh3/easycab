// Consola de EC_CTC (City Traffic Control): ciudad, temperatura y simulación.
import { api, esc, fmtTime, ICONS, op, patch, store, toast, weatherIcon } from '../core.js';

const CITIES = ['Alicante', 'Madrid', 'Barcelona', 'Oslo', 'Helsinki', 'Moscú', 'Reikiavik', 'Ushuaia', 'Yakutsk'];

export default {
  title: 'Tráfico · CTC',
  sub: 'EC_CTC consulta el clima (OpenWeather) y decide si la circulación es viable',
  mount(root) {
    root.innerHTML = `
      <div class="grid ctc-layout">
        <div class="card ctc-hero js-hero"><div class="skeleton" style="height:280px"></div></div>
        <div class="grid">
          <div class="card">
            <div class="card-head"><h3>Ciudad del servicio</h3><span class="sub">Cambio en caliente, sin reiniciar</span></div>
            <form class="goto-row js-city"><input name="city" placeholder="Escribe una ciudad…" maxlength="80" required><button class="btn primary" type="submit">Aplicar</button></form>
            <div class="cities" style="margin-top:10px">${CITIES.map((c) => `<button class="btn sm ghost" data-city="${c}">${c}</button>`).join('')}</div>
          </div>
          <div class="card">
            <div class="card-head"><h3>Simulación de temperatura</h3><span class="sub">Para pruebas de corrección</span></div>
            <div class="row"><input type="range" min="-20" max="40" step="0.5" value="10" class="js-range" style="flex:1"><span class="slider-val js-val">10.0 °C</span></div>
            <div class="row" style="margin-top:12px"><button class="btn warn sm js-sim">Forzar temperatura</button><button class="btn sm js-clear">Usar clima real</button></div>
          </div>
          <div class="card"><div class="card-head"><h3>Registro de EC_CTC</h3><span class="sub js-prov"></span></div><div class="log js-log"></div></div>
        </div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    let data = null; let alive = true; let timer;
    const guard = () => { if (!op.on) { document.dispatchEvent(new CustomEvent('need-op')); return false; } return true; };

    const render = () => {
      const s = store.state;
      if (!data) { patch($('.js-hero'), `<div class="empty">${ICONS.empty}EC_CTC no responde</div>`); return; }
      const cold = data.temperature != null && data.temperature < 0;
      $('.js-hero').classList.toggle('cold', cold); $('.js-hero').classList.toggle('warm', !cold);
      const centralSaw = s && s.ctc;
      patch($('.js-hero'), `
        ${cold ? '<div class="snowfx"></div>' : ''}
        <div class="row" style="justify-content:space-between;align-items:flex-start">
          <div><div class="small muted">Ciudad del servicio</div><div class="city">${esc(data.city)}${data.country ? ` <span class="muted" style="font-size:18px">${esc(data.country)}</span>` : ''}</div>
            <div class="muted">${esc(data.description || '')}</div></div>
          ${weatherIcon(data.temperature, data.status === 'KO')}
        </div>
        <div class="temp-big">${data.temperature == null ? '—' : Number(data.temperature).toFixed(1)}<small> °C</small></div>
        <div class="row wrap small muted">
          ${data.humidity != null ? `<span>Humedad ${esc(data.humidity)}%</span>` : ''}${data.wind != null ? `<span>· Viento ${esc(data.wind)} m/s</span>` : ''}
          <span>· Fuente: ${esc(data.source)}</span>${data.override != null ? '<span class="badge warn">Simulación</span>' : ''}
        </div>
        <div class="ctc-verdict ${data.status === 'KO' ? 'ko' : 'ok'}">
          <span style="font-size:22px">${data.status === 'KO' ? '⛔' : '✅'}</span>
          <div>${data.status === 'KO' ? 'KO · circulación no viable: los taxis vuelven a la base' : 'OK · circulación viable'}
            <div class="small" style="font-weight:500;opacity:.8">${esc(data.message || '')}</div>
            ${centralSaw ? `<div class="small" style="font-weight:500;opacity:.7">EC_Central vio: ${esc(centralSaw.status)} ${centralSaw.checked_at ? `a las ${fmtTime(centralSaw.checked_at)}` : ''} (consulta cada 10 s)</div>` : ''}
          </div>
        </div>`);
      $('.js-prov').textContent = `${data.provider}${data.api_key ? ' · API key configurada' : ''} · ${data.queries} consultas`;
      patch($('.js-log'), (data.log || []).slice(-50).reverse().map((l) => `<div><time>${fmtTime(l.ts)}</time><span class="${esc(l.level)}">${esc(l.msg)}</span></div>`).join(''));
    };
    const tick = async () => {
      try { data = await api('/gw/ctc/status'); } catch { data = null; }
      if (!alive) return;
      render(); timer = setTimeout(tick, 2000);
    };
    tick();

    const setCity = async (city) => {
      if (!guard()) return;
      try { data = { ...data, ...(await api('/gw/ctc/city', { method: 'PUT', body: { city } })) }; toast(data.status === 'KO' ? 'WARN' : 'OK', `Ciudad: ${city}`, data.message); render(); }
      catch (err) { toast('ERROR', 'EC_CTC', err.message); }
    };
    $('.js-city').addEventListener('submit', (e) => { e.preventDefault(); const v = e.target.city.value.trim(); if (v) setCity(v); });
    root.addEventListener('click', (e) => { const b = e.target.closest('[data-city]'); if (b) setCity(b.dataset.city); });
    $('.js-range').addEventListener('input', (e) => { $('.js-val').textContent = `${Number(e.target.value).toFixed(1)} °C`; });
    $('.js-sim').addEventListener('click', async () => {
      if (!guard()) return;
      try { await api('/gw/ctc/simulation', { method: 'PUT', body: { temperature: Number($('.js-range').value) } }); toast('WARN', 'Simulación activa', `${$('.js-range').value} °C`); tick(); }
      catch (err) { toast('ERROR', 'EC_CTC', err.message); }
    });
    $('.js-clear').addEventListener('click', async () => {
      if (!guard()) return;
      try { await api('/gw/ctc/simulation', { method: 'PUT', body: { temperature: null } }); toast('OK', 'Simulación desactivada', 'Se usa el clima real'); tick(); }
      catch (err) { toast('ERROR', 'EC_CTC', err.message); }
    });
    const unsub = store.sub(() => render());
    return () => { alive = false; clearTimeout(timer); unsub(); };
  },
};
