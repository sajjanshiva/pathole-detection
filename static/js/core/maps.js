// Leaflet helpers shared by every map: themed tiles, pins, popups, heat.
import { chip, esc, formatDate, icon, imgUrl, currentTheme, onThemeChange } from './ui.js';

export const BENGALURU = [12.9716, 77.5946];

const TILE_CONFIG = {
  dark: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    options: {
      attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ &bull; Map data &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
      maxNativeZoom: 16,
    },
  },
  light: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    options: {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
      maxNativeZoom: 19,
    },
  },
};

const maps = new Set();

function applyThemeTiles(map, theme) {
  const cfg = TILE_CONFIG[theme] || TILE_CONFIG.dark;
  if (map._pwTiles) {
    map.removeLayer(map._pwTiles);
  }
  map._pwTiles = L.tileLayer(cfg.url, cfg.options).addTo(map);
}

onThemeChange(theme => maps.forEach(m => applyThemeTiles(m, theme)));

export function createMap(el, { center = BENGALURU, zoom = 12, zoomControl = true, attribution = true, ...opts } = {}) {
  const map = L.map(el, { zoomControl, attributionControl: attribution, ...opts }).setView(center, zoom);
  applyThemeTiles(map, currentTheme());
  maps.add(map);
  return map;
}

export function destroyMap(map) {
  if (!map) return;
  maps.delete(map);
  map.remove();
}

export const hasLocation = inc => {
  const lat = Number(inc.latitude), lon = Number(inc.longitude);
  return Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0);
};

export function pinIcon(inc, { drop = false, delay = 0 } = {}) {
  const repaired = inc.status === 'Repaired';
  const cls = repaired ? 'pin pin-repaired' : `pin pin-${esc(inc.priority || 'Low')}`;
  const inner = repaired ? `<svg viewBox="0 0 24 24"><use href="#i-check"/></svg>` : '';
  return L.divIcon({
    className: `pin-wrap${drop ? ' drop' : ''}`,
    html: `<span class="${cls}" style="animation-delay:${delay}ms">${inner}</span>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8],
    popupAnchor: [0, -8],
  });
}

export const meIcon = () => L.divIcon({ className: 'pin-wrap', html: '<span class="me-dot"></span>', iconSize: [16, 16], iconAnchor: [8, 8] });
export const pickIcon = () => L.divIcon({ className: 'pin-wrap', html: '<span class="pin-pick"></span>', iconSize: [26, 26], iconAnchor: [13, 30] });
export const endIcon = kind => L.divIcon({ className: 'pin-wrap', html: `<span class="route-end ${kind}"></span>`, iconSize: [18, 18], iconAnchor: [9, 9] });

export function popupHtml(inc) {
  const repaired = inc.status === 'Repaired' && inc.after_image_path;
  const photos = repaired
    ? `<div class="ba-pair">
         <figure><img src="${imgUrl(inc.image_path)}" alt="Before repair" loading="lazy"><figcaption>Before</figcaption></figure>
         <figure><img src="${imgUrl(inc.after_image_path)}" alt="After repair" loading="lazy"><figcaption>After</figcaption></figure>
       </div>`
    : (inc.image_path ? `<img class="pop-img" src="${imgUrl(inc.image_path)}" alt="Pothole photo" loading="lazy">` : '');
  return `<div class="pop">
      <strong>${esc(inc.area)}</strong>
      <div class="chips">${chip('status', inc.status)}${chip('sev', inc.severity)}${inc.status !== 'Repaired' ? chip('prio', inc.priority) : ''}</div>
      ${photos}
      <span class="muted">${inc.report_count} report${inc.report_count === 1 ? '' : 's'}, first on ${formatDate(inc.created_at, false)}</span>
      <button class="btn btn-secondary btn-sm" type="button" data-inc-id="${esc(inc.id)}">View details ${icon('chevron-right')}</button>
    </div>`;
}

// Opens the details modal when "View details" in a popup is clicked.
export function wirePopupDetails(map, findIncident, open) {
  map.on('popupopen', e => {
    const btn = e.popup.getElement()?.querySelector('[data-inc-id]');
    if (btn) btn.addEventListener('click', () => {
      const inc = findIncident(btn.dataset.incId);
      if (inc) { map.closePopup(); open(inc); }
    });
  });
}

const HEAT_WEIGHT = { Severe: 1, Moderate: 0.7, Minor: 0.45 };
export function heatPoints(incidents) {
  return incidents
    .filter(i => i.status !== 'Repaired' && hasLocation(i))
    .map(i => [Number(i.latitude), Number(i.longitude),
      (HEAT_WEIGHT[i.severity] || 0.6) * Math.min(1, 0.6 + (i.report_count || 1) * 0.08)]);
}

export function heatLayer(points, { radius = 26, blur = 18 } = {}) {
  if (typeof L.heatLayer !== 'function') return null;
  const layer = L.heatLayer(points, {
    radius, blur, maxZoom: 16, minOpacity: 0.3,
    gradient: { 0.25: '#5aaed6', 0.55: '#f2c230', 0.8: '#f2913d', 1: '#f0564f' },
  });
  // Skip drawing while the map is on a hidden page (it has no size then).
  const redraw = layer._redraw;
  layer._redraw = function () {
    if (!this._map || !this._map.getSize().x || !this._canvas?.width) { this._frame = null; return this; }
    return redraw.call(this);
  };
  return layer;
}

export function fitTo(map, incidents, { padding = 40, maxZoom = 16 } = {}) {
  const pts = incidents.filter(hasLocation).map(i => [Number(i.latitude), Number(i.longitude)]);
  if (!pts.length) return false;
  if (pts.length === 1) map.setView(pts[0], 16);
  else map.fitBounds(L.latLngBounds(pts), { padding: [padding, padding], maxZoom });
  return true;
}
