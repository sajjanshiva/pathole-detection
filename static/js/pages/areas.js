// Areas: road health per area, with a drawer showing that area's potholes.
import { $, chip, emptyState, esc, icon, plural, timeAgo } from '../core/ui.js';
import { createMap, destroyMap, fitTo, pinIcon, wirePopupDetails, popupHtml } from '../core/maps.js';
import { openIncident, openOverlay } from '../core/modal.js';
import { findIncident, store, subscribe } from '../core/store.js';
import { api } from '../core/api.js';

let areas = [];
let healthFilter = 'ALL';

function ring(score, status) {
  const c = 2 * Math.PI * 25;
  return `<div class="ring ${status}" title="Road health ${score} of 100">
    <svg viewBox="0 0 58 58" aria-hidden="true"><circle class="r-track" cx="29" cy="29" r="25"/>
    <circle class="r-val" cx="29" cy="29" r="25" stroke-dasharray="${c}" stroke-dashoffset="${c}" data-off="${c * (1 - score / 100)}"/></svg>
    <span>${score}</span></div>`;
}

function sevStack(a) {
  const total = a.severe + a.moderate + a.minor;
  if (!total) return '<div class="sev-stack" title="No open potholes"></div>';
  return `<div class="sev-stack" title="${a.severe} severe, ${a.moderate} moderate, ${a.minor} minor">${
    ['Severe', 'Moderate', 'Minor'].map(s => { const n = a[s.toLowerCase()]; return n ? `<i class="s-${s}" style="flex:${n}"></i>` : ''; }).join('')}</div>`;
}

function renderSummary() {
  const counts = { Critical: 0, Fair: 0, Good: 0 };
  areas.forEach(a => { counts[a.health_status]++; });
  $('#areaSummary').innerHTML = ['Critical', 'Fair', 'Good'].map(s => `
    <button type="button" class="${s} ${healthFilter === s ? 'active' : ''}" data-health="${s}" aria-pressed="${healthFilter === s}">
      <span class="label">${s} roads</span><span class="count">${counts[s]}</span></button>`).join('');
  $('#areaSummary').querySelectorAll('[data-health]').forEach(b => b.addEventListener('click', () => {
    healthFilter = healthFilter === b.dataset.health ? 'ALL' : b.dataset.health;
    $('#areaHealthFilter').value = healthFilter;
    renderSummary(); renderGrid();
  }));
}

function sorted(list) {
  const by = $('#areaSort').value;
  const fn = {
    open: (a, b) => b.open - a.open || a.health_score - b.health_score,
    health: (a, b) => a.health_score - b.health_score || b.open - a.open,
    severe: (a, b) => b.severe - a.severe || b.open - a.open,
    repaired: (a, b) => b.repaired - a.repaired || a.area.localeCompare(b.area),
    name: (a, b) => a.area.localeCompare(b.area),
  }[by];
  return [...list].sort(fn);
}

function renderGrid() {
  const q = $('#areaSearch').value.trim().toLowerCase();
  const list = sorted(areas.filter(a =>
    (healthFilter === 'ALL' || a.health_status === healthFilter) &&
    (!q || a.area.toLowerCase().includes(q) || (a.region || '').toLowerCase().includes(q))));
  const grid = $('#areaGrid');
  if (!areas.length) { grid.innerHTML = emptyState('layers', 'No areas yet', 'Each reported pothole adds its area here.'); return; }
  if (!list.length) { grid.innerHTML = emptyState('filter', 'No areas match', 'Clear the search or choose another road health filter.'); return; }
  grid.innerHTML = list.map(a => `
    <button class="area-card" type="button" data-area="${esc(a.area)}">
      <div class="area-card-top">
        <div><h3>${esc(a.area)}</h3><span class="region">${esc(a.region || '')}</span>
          <div style="margin-top:8px">${chip('health', a.health_status)}</div></div>
        ${ring(a.health_score, a.health_status)}
      </div>
      ${sevStack(a)}
      <dl class="area-stats">
        <div><dt>Open</dt><dd>${a.open}</dd></div>
        <div><dt>Severe</dt><dd>${a.severe}</dd></div>
        <div><dt>Repaired</dt><dd>${a.repaired}</dd></div>
      </dl>
      <div class="area-card-foot"><span>Last report ${timeAgo(a.last_reported)}</span>${icon('chevron-right')}</div>
    </button>`).join('');
  requestAnimationFrame(() => grid.querySelectorAll('.r-val').forEach(c => { c.style.strokeDashoffset = c.dataset.off; }));
  grid.querySelectorAll('[data-area]').forEach(b => b.addEventListener('click', () => openArea(b.dataset.area)));
}

export function openArea(name) {
  const a = areas.find(x => x.area === name);
  const items = store.incidents.filter(i => i.area === name);
  if (!a) return;
  const order = { Reported: 0, 'In Progress': 1, Repaired: 2 };
  const sev = { Severe: 0, Moderate: 1, Minor: 2 };
  items.sort((x, y) => order[x.status] - order[y.status] || sev[x.severity] - sev[y.severity]);
  let map = null;
  const ov = openOverlay({
    drawer: true,
    title: esc(a.area),
    subtitle: `${esc(a.region || '')}${a.region ? ', ' : ''}road health ${a.health_score} of 100 (${a.health_status})`,
    body: `
      <dl class="area-stats">
        <div><dt>Open potholes</dt><dd>${a.open}</dd></div>
        <div><dt>In progress</dt><dd>${a.in_progress}</dd></div>
        <div><dt>Repaired</dt><dd>${a.repaired}</dd></div>
      </dl>
      <div class="drawer-map" data-area-map></div>
      <div>
        <p class="section-title">${plural(items.length, 'pothole')} in this area</p>
        <div class="drawer-list">${items.map(i => `
          <button type="button" data-id="${esc(i.id)}">
            <span><strong>${esc(i.id)}</strong><br><small class="muted">${plural(i.report_count, 'report')}, ${timeAgo(i.created_at)}</small></span>
            <span class="chips">${chip('sev', i.severity)}${chip('status', i.status)}</span>
          </button>`).join('')}</div>
      </div>`,
    onClose: () => destroyMap(map),
  });
  ov.el.querySelectorAll('[data-id]').forEach(b => b.addEventListener('click', () => openIncident(findIncident(b.dataset.id))));
  setTimeout(() => {
    const el = ov.el.querySelector('[data-area-map]');
    if (!el.isConnected) return;
    map = createMap(el, { zoom: 15, attribution: false });
    items.forEach((i, n) => L.marker([i.latitude, i.longitude], { icon: pinIcon(i, { drop: true, delay: n * 30 }) }).bindPopup(popupHtml(i)).addTo(map));
    wirePopupDetails(map, findIncident, openIncident);
    fitTo(map, items, { padding: 30, maxZoom: 17 });
  }, 200);
}

export function initAreas() {
  $('#areaSearch').addEventListener('input', renderGrid);
  $('#areaSort').addEventListener('change', renderGrid);
  $('#areaHealthFilter').addEventListener('change', e => { healthFilter = e.target.value; renderSummary(); renderGrid(); });
  $('#areaGrid').innerHTML = Array.from({ length: 6 }, () => '<div class="skel" style="height:220px;border-radius:16px"></div>').join('');
  subscribe(async ({ error }) => {
    if (error) { $('#areaGrid').innerHTML = `<div class="notice notice-bad">${icon('alert')}<span>${esc(error.message)}</span></div>`; return; }
    try { areas = await api.areas(); } catch (e) { return; }
    renderSummary(); renderGrid();
    if (pendingOpen) { const n = pendingOpen; pendingOpen = null; openArea(n); }
  });
  window.addEventListener('pw:open-area', e => {
    if (areas.length && store.loaded) openArea(e.detail); else pendingOpen = e.detail;
  });
}
let pendingOpen = null;
