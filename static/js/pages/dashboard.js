import { $, chip, countUp, emptyState, esc, formatDate, icon, imgUrl, plural, timeAgo } from '../core/ui.js';
import { createMap, fitTo, heatLayer, heatPoints } from '../core/maps.js';
import { openIncident } from '../core/modal.js';
import { findIncident, refresh, subscribe } from '../core/store.js';

const ARC = 395.8;   // 270° of a circle with r = 84
const CIRC = 527.8;
let map = null, heat = null, fittedOnce = false, lastIncidents = null;

function setGauge(score, status) {
  const gauge = $('#healthGauge');
  gauge.dataset.status = status;
  gauge.setAttribute('aria-label', `Overall road health ${score} of 100, ${status}`);
  gauge.querySelector('.gauge-value').style.strokeDasharray = `${(score / 100) * ARC} ${CIRC}`;
  countUp($('#gaugeNum'), score, { duration: 1200 });
  const st = $('#gaugeStatus');
  st.className = `gauge-status ${status}`;
  st.textContent = { Good: 'Good condition', Fair: 'Fair condition', Critical: 'Critical condition' }[status];
}

function bars(el, rows) {
  const total = rows.reduce((s, r) => s + r.value, 0) || 1;
  el.innerHTML = rows.map(r => `
    <div class="bar-row">
      <div class="bar-top"><span>${esc(r.label)}</span><span>${r.value}<small>${Math.round((r.value / total) * 100)}%</small></span></div>
      <div class="bar c-${r.key}"><i data-w="${(r.value / total) * 100}"></i></div>
    </div>`).join('');
  requestAnimationFrame(() => el.querySelectorAll('.bar > i').forEach(i => { i.style.width = `${i.dataset.w}%`; }));
}

function renderTopAreas(areas) {
  const el = $('#topAreas');
  if (!areas.length) { el.innerHTML = `<li style="display:block">${emptyState('layers', 'No areas yet', 'Areas appear after the first report.')}</li>`; return; }
  el.innerHTML = areas.slice(0, 5).map((a, i) => `
    <li><span class="rank">${i + 1}</span>
      <button type="button" data-area="${esc(a.area)}"><strong>${esc(a.area)}</strong><small>${plural(a.open, 'open pothole')}${a.severe ? `, ${a.severe} severe` : ''}</small></button>
      <span class="score-pill ${a.health_status}" title="Road health">${a.health_score}</span></li>`).join('');
  el.querySelectorAll('[data-area]').forEach(b => b.addEventListener('click', () => {
    location.hash = 'areas';
    window.dispatchEvent(new CustomEvent('pw:open-area', { detail: b.dataset.area }));
  }));
}

function renderRecent(incidents) {
  const el = $('#recentList');
  const items = incidents.slice(0, 6);
  if (!items.length) { el.innerHTML = `<li>${emptyState('camera', 'No reports yet', 'Report the first pothole from the Report page.')}</li>`; return; }
  el.innerHTML = items.map(i => `
    <li><button type="button" data-id="${esc(i.id)}">
      <span class="cell-place">${i.image_path ? `<img src="${imgUrl(i.image_path)}" alt="" loading="lazy">` : `<span class="thumb-empty">${icon('image')}</span>`}
        <span><strong>${esc(i.area)}</strong><small>${timeAgo(i.created_at)}, ${plural(i.report_count, 'report')}</small></span></span>
      <span class="chips">${chip('sev', i.severity)}${chip('status', i.status)}</span>
    </button></li>`).join('');
  el.querySelectorAll('[data-id]').forEach(b => b.addEventListener('click', () => openIncident(findIncident(b.dataset.id))));
}

function renderRepaired(list) {
  const el = $('#repairedStrip');
  if (!list.length) {
    el.style.display = 'block';
    el.innerHTML = emptyState('wrench', 'No repairs yet', 'When the city marks a pothole repaired, its before and after photos appear here.');
    return;
  }
  el.style.display = '';
  el.innerHTML = list.map(i => `
    <button class="repaired-card" type="button" data-id="${esc(i.id)}">
      <div class="ba-pair">
        <figure><img src="${imgUrl(i.image_path)}" alt="Before" loading="lazy"><figcaption>Before</figcaption></figure>
        <figure><img src="${imgUrl(i.after_image_path)}" alt="After" loading="lazy"><figcaption>After</figcaption></figure>
      </div>
      <div class="repaired-info">
        <div>
          <strong>${esc(i.area)}</strong>
          <small>Repaired ${formatDate(i.repaired_at, false)}</small>
        </div>
        <span class="chip status-Repaired"><svg class="i"><use href="#i-check"/></svg>Repaired</span>
      </div>
    </button>`).join('');
  el.querySelectorAll('[data-id]').forEach(b => b.addEventListener('click', () => openIncident(findIncident(b.dataset.id) || list.find(x => x.id === b.dataset.id))));
}

function renderMap(incidents) {
  lastIncidents = incidents;
  const el = $('#dashMap');
  if (!el.offsetWidth) return; // hidden: drawn when the dashboard is shown
  if (!map) {
    map = createMap($('#dashMap'), { zoom: 11, zoomControl: false, attribution: false, scrollWheelZoom: false });
  }
  if (heat) map.removeLayer(heat);
  heat = heatLayer(heatPoints(incidents), { radius: 22, blur: 16 });
  if (heat) heat.addTo(map);
  if (!fittedOnce && fitTo(map, incidents.filter(i => i.status !== 'Repaired'), { padding: 30, maxZoom: 14 })) fittedOnce = true;
}

function render({ stats, incidents, error, loadedAt }) {
  if (error) {
    $('#dashUpdated').textContent = '';
    $('#gaugeStatus').textContent = 'Could not load data';
    $('#topAreas').innerHTML = `<li style="display:block"><div class="notice notice-bad">${icon('alert')}<span>${esc(error.message)}</span></div></li>`;
    return;
  }
  setGauge(stats.overall_health_score, stats.overall_health_status);
  countUp($('#kpiOpen'), stats.open);
  countUp($('#kpiHigh'), stats.high_priority);
  countUp($('#kpiRepaired'), stats.status_counts.Repaired);
  countUp($('#kpiAreas'), stats.areas_monitored);
  $('#kpiOpenMeta').textContent = `${stats.status_counts['In Progress']} being repaired now`;
  $('#kpiRepairedMeta').textContent = stats.total ? `${Math.round((stats.status_counts.Repaired / stats.total) * 100)}% of all potholes` : 'No potholes yet';
  $('#kpiConf').textContent = stats.total ? `Average AI confidence ${stats.avg_confidence}%` : '\u00a0';

  bars($('#sevBars'), [
    { key: 'Severe', label: 'Severe', value: stats.severity_open.Severe },
    { key: 'Moderate', label: 'Moderate', value: stats.severity_open.Moderate },
    { key: 'Minor', label: 'Minor', value: stats.severity_open.Minor },
  ]);
  bars($('#statusBars'), [
    { key: 'Reported', label: 'Reported', value: stats.status_counts.Reported },
    { key: 'In-Progress', label: 'In progress', value: stats.status_counts['In Progress'] },
    { key: 'Repaired', label: 'Repaired', value: stats.status_counts.Repaired },
  ]);
  renderTopAreas(stats.top_areas);
  renderRecent(incidents);
  renderRepaired(stats.recently_repaired);
  renderMap(incidents);
  $('#dashUpdated').textContent = `Updated ${loadedAt.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
}

export function initDashboard() {
  $('#dashRefresh').addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    await refresh();
    btn.disabled = false;
  });
  subscribe(render);
}

export function showDashboard() {
  setTimeout(() => {
    if (map) map.invalidateSize();
    if (lastIncidents) renderMap(lastIncidents);
  }, 60);
}
