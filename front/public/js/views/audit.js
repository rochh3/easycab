// Registro de auditoría (EC_Central + EC_Registry): fecha, quién/desde dónde, acción y detalle.
import { esc, patch, store } from '../core.js';

export default {
  title: 'Auditoría',
  sub: 'Eventos estructurados: fecha y hora, origen (IP), acción y parámetros',
  mount(root) {
    root.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div class="filters">
            <input type="search" class="js-q" placeholder="Buscar acción, actor, IP o detalle…">
            <div class="seg js-lvl"><button data-l="" class="on">Todos</button><button data-l="OK">OK</button><button data-l="INFO">Info</button><button data-l="WARN">Avisos</button><button data-l="ERROR">Errores</button></div>
          </div>
          <span class="sub js-count"></span>
        </div>
        <div class="table-wrap"><table class="table audit-table"><thead><tr><th>Fecha y hora</th><th>Módulo</th><th>Quién</th><th>Desde (IP)</th><th>Acción</th><th>Detalle</th></tr></thead><tbody class="js-body"></tbody></table></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    let level = ''; let lastTop = 0;
    const render = () => {
      const q = $('.js-q').value.toLowerCase();
      const rows = store.audit.filter((r) => (!level || r.level === level)
        && (!q || `${r.action} ${r.actor} ${r.source_ip} ${r.details} ${r.module}`.toLowerCase().includes(q))).slice(-400).reverse();
      $('.js-count').textContent = `${rows.length} eventos`;
      patch($('.js-body'), rows.map((r) => `<tr class="${esc(r.level)} ${r.id > lastTop && lastTop ? 'new' : ''}">
        <td class="mono small">${esc(new Date(r.ts).toLocaleString('es-ES', { hour12: false }))}</td>
        <td><span class="badge ${r.module === 'EC_Registry' ? 'violet' : 'info'}">${esc(r.module)}</span></td>
        <td>${esc(r.actor)}</td><td class="mono small">${esc(r.source_ip)}</td>
        <td><b>${esc(r.action)}</b></td><td class="d">${esc(r.details)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Sin eventos</td></tr>');
      lastTop = store.audit.length ? store.audit[store.audit.length - 1].id : 0;
    };
    $('.js-q').addEventListener('input', render);
    $('.js-lvl').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      level = b.dataset.l; $('.js-lvl').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); render();
    });
    document.addEventListener('audit', render);
    render();
    return () => document.removeEventListener('audit', render);
  },
};
