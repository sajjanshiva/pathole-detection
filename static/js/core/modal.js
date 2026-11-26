// Overlay (modal / drawer / bottom sheet on phones) and the pothole details view.
import { chip, esc, formatDate, icon, imgUrl, pct, timeAgo } from './ui.js';
import { createMap, destroyMap, pinIcon } from './maps.js';

let openCount = 0;

export function openOverlay({ title, subtitle = '', body, footer = '', drawer = false, size = '', onClose } = {}) {
  const lastFocus = document.activeElement;
  const overlay = document.createElement('div');
  overlay.className = `overlay${drawer ? ' overlay-drawer' : ''}`;
  overlay.innerHTML = `
    <div class="modal ${size}" role="dialog" aria-modal="true" aria-labelledby="ov-title">
      <div class="modal-head">
        <div><h2 id="ov-title">${title}</h2>${subtitle ? `<p class="muted">${subtitle}</p>` : ''}</div>
        <button class="btn-icon" type="button" data-close aria-label="Close">${icon('x')}</button>
      </div>
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div>`;
  document.body.appendChild(overlay);
  openCount++;
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => overlay.classList.add('open'));

  const close = () => {
    if (!overlay.isConnected) return;
    overlay.classList.remove('open');
    document.removeEventListener('keydown', onKey);
    onClose?.();
    setTimeout(() => {
      overlay.remove();
      openCount = Math.max(0, openCount - 1);
      if (!openCount) document.body.style.overflow = '';
      lastFocus?.focus?.();
    }, 240);
  };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(); });
  overlay.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
  setTimeout(() => overlay.querySelector('[data-close]')?.focus(), 60);
  return { el: overlay, close };
}

function photosHtml(inc) {
  const before = inc.image_path
    ? `<img src="${imgUrl(inc.image_path)}" alt="Pothole as first reported">`
    : `<div class="no-photo">${icon('image')}</div>`;
  if (inc.status === 'Repaired' && inc.after_image_path) {
    return `<div class="inc-photos"><div class="ba-pair">
        <figure>${before}<figcaption>Before</figcaption></figure>
        <figure><img src="${imgUrl(inc.after_image_path)}" alt="Road after repair"><figcaption>After repair</figcaption></figure>
      </div></div>`;
  }
  return `<div class="inc-photos"><figure class="single">${before}<figcaption>First photo</figcaption></figure></div>`;
}

function timelineHtml(inc) {
  const s = inc.status;
  const steps = [
    { name: 'Reported', done: true, when: inc.created_at },
    { name: 'In Progress', done: s === 'In Progress' || s === 'Repaired', when: s === 'In Progress' ? inc.status_updated_at : null },
    { name: 'Repaired', done: s === 'Repaired', when: inc.repaired_at },
  ];
  return `<ol class="timeline">${steps.map(st => `
      <li class="${st.done ? 'done' : ''} t-${st.name.replace(' ', '-')}">
        <span class="tl-dot"></span>
        <div><strong>${st.name}</strong><small>${st.done ? (st.when ? formatDate(st.when) : 'Done') : 'Not yet'}</small></div>
      </li>`).join('')}</ol>`;
}

export function incidentDetailsHtml(inc) {
  const gmaps = `https://www.google.com/maps/search/?api=1&query=${inc.latitude},${inc.longitude}`;
  return `
    ${photosHtml(inc)}
    <div class="inc-cols">
      <div>
        <p class="section-title">Details</p>
        <dl class="facts-grid">
          <div><dt>Severity</dt><dd>${chip('sev', inc.severity)}</dd></div>
          <div><dt>Priority</dt><dd>${inc.status === 'Repaired' ? '<span class="muted">Closed</span>' : chip('prio', inc.priority)}</dd></div>
          <div><dt>Reports</dt><dd class="num">${inc.report_count}</dd></div>
          <div><dt>AI confidence</dt><dd class="num">${pct(inc.confidence)}</dd></div>
          <div><dt>First reported</dt><dd>${formatDate(inc.created_at)}</dd></div>
          <div><dt>Latest report</dt><dd>${timeAgo(inc.updated_at || inc.created_at)}</dd></div>
          <div><dt>Reported with</dt><dd>${inc.source === 'upload' ? 'Photo upload' : 'Camera'}</dd></div>
          <div><dt>Coordinates</dt><dd class="num">${Number(inc.latitude).toFixed(5)}, ${Number(inc.longitude).toFixed(5)}</dd></div>
        </dl>
      </div>
      <div>
        <p class="section-title">Repair status</p>
        ${timelineHtml(inc)}
      </div>
    </div>
    <div>
      <div class="inc-map" data-inc-map></div>
      <p style="margin-top:10px"><a class="link" href="${gmaps}" target="_blank" rel="noopener">Open in Google Maps ${icon('external')}</a></p>
    </div>`;
}

export function openIncident(inc, { footer = '' } = {}) {
  let map = null;
  const ov = openOverlay({
    title: esc(inc.area),
    subtitle: `${esc(inc.region || '')}${inc.region ? ', ' : ''}pothole ${esc(inc.id)}`,
    body: incidentDetailsHtml(inc),
    footer,
    onClose: () => destroyMap(map),
  });
  const mapEl = ov.el.querySelector('[data-inc-map]');
  setTimeout(() => {
    if (!mapEl.isConnected) return;
    const center = [Number(inc.latitude), Number(inc.longitude)];
    map = createMap(mapEl, { center, zoom: 16, attribution: false });
    L.marker(center, { icon: pinIcon(inc) }).addTo(map);
  }, 180);
  return ov;
}
