// Safe route: fastest route vs up to two routes that avoid open potholes (balanced and safest).
import { $, $$, chip, esc, icon, plural, setLoading, toast } from '../core/ui.js';
import { api, lookupArea } from '../core/api.js';
import { BENGALURU, createMap, endIcon, pinIcon, popupHtml, wirePopupDetails } from '../core/maps.js';
import { placeSearch } from '../core/place-search.js';
import { getOnce } from '../core/gps.js';
import { openIncident } from '../core/modal.js';
import { findIncident } from '../core/store.js';

const COLORS = { fastest: '#f0564f', balanced: '#4c8dff', safer: '#3fbf87', single: '#f2c230' };
const st = { map: null, start: null, end: null, markers: {}, picking: null, layers: [], lines: {}, searches: {}, result: null };

const fmtTime = s => { const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const fmtKm = m => `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;

function syncGo() { $('#routeGo').disabled = !(st.start && st.end); }

function clearRoutes() {
  st.layers.forEach(l => st.map.removeLayer(l));
  st.layers = [];
  st.lines = {};
  st.result = null;
  $('#routeResults').innerHTML = '';
}

async function setEnd(which, lat, lon, label) {
  st[which] = { lat, lon, label: label || '' };
  if (!st.markers[which]) {
    st.markers[which] = L.marker([lat, lon], { icon: endIcon(which), draggable: true, zIndexOffset: 800, title: which === 'start' ? 'Start' : 'Destination' }).addTo(st.map);
    st.markers[which].on('dragend', () => {
      const p = st.markers[which].getLatLng();
      setEnd(which, p.lat, p.lng);
    });
  } else st.markers[which].setLatLng([lat, lon]);
  clearRoutes();
  syncGo();
  if (st.start && st.end) st.map.fitBounds(L.latLngBounds([[st.start.lat, st.start.lon], [st.end.lat, st.end.lon]]), { padding: [60, 60], maxZoom: 15 });
  else st.map.flyTo([lat, lon], 14, { duration: 0.7 });
  if (!label) {
    st.searches[which].setValue(`${lat.toFixed(4)}, ${lon.toFixed(4)}`);
    const place = await lookupArea(lat, lon);
    if (place && st[which] && st[which].lat === lat) { st[which].label = place.area; st.searches[which].setValue(place.area); }
  }
}

function setPicking(which) {
  st.picking = st.picking === which ? null : which;
  $$('[data-pick]').forEach(b => b.classList.toggle('active', b.dataset.pick === st.picking));
  $('.route-map-card').classList.toggle('picking', !!st.picking);
  $('#routeHint').textContent = st.picking ? `Tap the map to set the ${st.picking === 'start' ? 'start point' : 'destination'}.` : 'Search for places, or tap the pin button and then tap the map.';
}

function animateLine(layer) {
  const path = layer.getElement?.() || layer._path;
  if (!path || !path.getTotalLength) return;
  const len = path.getTotalLength();
  path.style.setProperty('--len', len);
  path.classList.add('draw');
  setTimeout(() => { path.classList.remove('draw'); path.style.removeProperty('--len'); }, 1300);
}

function focusRoute(id) {
  Object.entries(st.lines).forEach(([rid, line]) => {
    line.setStyle({ opacity: rid === id ? 0.95 : 0.35, weight: rid === id ? 7 : 5 });
    if (rid === id) line.bringToFront();
  });
  $$('.route-card').forEach(c => c.classList.toggle('active', c.dataset.route === id));
}

function routeCard(r, all) {
  const kind = all.length === 1 ? 'single' : r.id;
  const hz = r.hazards;
  const fastest = all[0];
  let compare = '';
  if (r.id !== 'fastest') {
    const extra = Math.round((r.duration_s - fastest.duration_s) / 60);
    const avoided = fastest.hazards.total - hz.total;
    compare = `<p class="route-note muted">${extra > 0 ? `${extra} min longer` : extra < 0 ? `${-extra} min quicker` : 'About the same time'}${avoided > 0 ? `, passes ${plural(avoided, 'fewer pothole')}` : ''}.</p>`;
  }
  return `
    <button class="route-card ${kind}" type="button" data-route="${r.id}">
      <div class="route-card-head"><strong><span class="route-swatch"></span>${esc(all.length === 1 ? 'Best route' : r.label)}</strong>${chip('health', r.health_status)}</div>
      <dl class="route-metrics">
        <div><dt>Time</dt><dd>${fmtTime(r.duration_s)}</dd></div>
        <div><dt>Distance</dt><dd>${fmtKm(r.distance_m)}</dd></div>
        <div><dt>Road health</dt><dd>${r.health_score}</dd></div>
      </dl>
      <div class="route-hz">${hz.total
        ? ['Severe', 'Moderate', 'Minor'].filter(s => hz[s]).map(s => `<span class="chip sev-${s}">${hz[s]} ${s.toLowerCase()}</span>`).join('')
        : `<span class="chip ok">No open potholes</span>`}</div>
      ${compare}
    </button>`;
}

function render(res) {
  st.result = res;
  const { routes } = res;
  const potholeIds = new Set(routes.flatMap(r => r.pothole_ids));
  const bounds = L.latLngBounds([]);

  [...routes].reverse().forEach(r => {
    const color = routes.length === 1 ? COLORS.single : (COLORS[r.id] || COLORS.safer);
    const casing = L.polyline(r.geometry, { color: '#000', weight: 9, opacity: 0.18, interactive: false }).addTo(st.map);
    const line = L.polyline(r.geometry, { color, weight: 6, opacity: 0.95, className: 'route-line' }).addTo(st.map);
    line.on('click', () => focusRoute(r.id));
    st.layers.push(casing, line);
    st.lines[r.id] = line;
    r.geometry.forEach(p => bounds.extend(p));
    animateLine(line);
  });
  potholeIds.forEach(id => {
    const inc = findIncident(id);
    if (!inc) return;
    const m = L.marker([inc.latitude, inc.longitude], { icon: pinIcon(inc, { drop: true, delay: 600 }), zIndexOffset: 500 }).bindPopup(popupHtml(inc));
    m.addTo(st.map);
    st.layers.push(m);
  });
  if (bounds.isValid()) st.map.fitBounds(bounds, { padding: [50, 50] });

  const providerMap = {
    openrouteservice: 'OpenRouteService',
    valhalla: 'Valhalla (OpenStreetMap)',
    osrm: 'OSRM',
  };
  const provider = providerMap[res.provider] || res.provider || 'Valhalla';
  $('#routeResults').innerHTML = `
    <div class="route-cards">${routes.map(r => routeCard(r, routes)).join('')}</div>
    ${res.note ? `<div class="notice" style="margin-top:12px">${icon('info')}<span>${esc(res.note)}</span></div>` : ''}
    <p class="route-attr" style="margin-top:12px">Routes by ${provider}. Road data © OpenStreetMap contributors. Potholes within 25 m of a route are counted. Detours more than 60% longer than the fastest route are not suggested.</p>`;
  $$('.route-card').forEach(c => c.addEventListener('click', () => focusRoute(c.dataset.route)));
  const preferred = ['balanced', 'safer'].find(id => routes.some(r => r.id === id));
  focusRoute(preferred || routes[0].id);
}

async function go() {
  if (!st.start || !st.end) return;
  const btn = $('#routeGo');
  setLoading(btn, true);
  clearRoutes();
  setPicking(null);
  $('#routeResults').innerHTML = `<div class="route-cards">${'<div class="skel" style="height:150px;border-radius:16px"></div>'.repeat(3)}</div>`;
  try {
    render(await api.route([st.start.lat, st.start.lon], [st.end.lat, st.end.lon]));
  } catch (err) {
    $('#routeResults').innerHTML = `<div class="notice notice-bad">${icon('alert')}<span>${esc(err.message)}</span></div>`;
  } finally {
    setLoading(btn, false);
    syncGo();
  }
}

export function initRoute() {
  st.searches.start = placeSearch($('[data-place-search="start"]'), { onSelect: r => setEnd('start', r.lat, r.lon, r.name) });
  st.searches.end = placeSearch($('[data-place-search="end"]'), { onSelect: r => setEnd('end', r.lat, r.lon, r.name) });
  $$('[data-pick]').forEach(b => b.addEventListener('click', () => setPicking(b.dataset.pick)));
  $('#routeGo').addEventListener('click', go);
  $('#routeSwap').addEventListener('click', () => {
    if (!st.start && !st.end) return;
    const a = st.start, b = st.end;
    ['start', 'end'].forEach(k => { if (st.markers[k]) { st.map.removeLayer(st.markers[k]); st.markers[k] = null; } st[k] = null; st.searches[k].clear(); });
    if (b) setEnd('start', b.lat, b.lon, b.label || `${b.lat.toFixed(4)}, ${b.lon.toFixed(4)}`);
    if (a) setEnd('end', a.lat, a.lon, a.label || `${a.lat.toFixed(4)}, ${a.lon.toFixed(4)}`);
    [['start', b], ['end', a]].forEach(([k, v]) => { if (v) st.searches[k].setValue(v.label || `${v.lat.toFixed(4)}, ${v.lon.toFixed(4)}`); });
  });
  $('#routeMyLoc').addEventListener('click', async e => {
    const btn = e.currentTarget;
    setLoading(btn, true);
    try {
      const p = await getOnce();
      await setEnd('start', p.lat, p.lon, 'My location');
      st.searches.start.setValue('My location');
    } catch (err) { toast(err.message, 'bad', 6000); }
    finally { setLoading(btn, false); }
  });
}

export function showRoute() {
  if (!st.map) {
    st.map = createMap($('#routeMap'), { center: BENGALURU, zoom: 12 });
    st.map.on('click', e => {
      if (!st.picking) return;
      const which = st.picking;
      setPicking(null);
      setEnd(which, e.latlng.lat, e.latlng.lng);
    });
    wirePopupDetails(st.map, findIncident, openIncident);
  } else setTimeout(() => st.map.invalidateSize(), 60);
}