// Full-screen map: heatmap, priority pins, repaired toggle, center on me, fit all.
import { $, $$, toast } from '../core/ui.js';
import { BENGALURU, createMap, fitTo, hasLocation, heatLayer, heatPoints, meIcon, pinIcon, popupHtml, wirePopupDetails } from '../core/maps.js';
import { openIncident } from '../core/modal.js';
import { getOnce } from '../core/gps.js';
import { findIncident, store, subscribe } from '../core/store.js';

let map = null, heat = null, pins = null, me = null, meCircle = null;
let firstDraw = true;
const layers = { heat: true, pins: true };

function draw() {
  if (!map || !map.getContainer().offsetWidth) return;
  const incidents = store.incidents;
  const showRepaired = $('#showRepaired').checked;

  if (heat) { map.removeLayer(heat); heat = null; }
  if (layers.heat && map.getSize().x > 0) { heat = heatLayer(heatPoints(incidents)); heat?.addTo(map); }

  pins.clearLayers();
  if (layers.pins) {
    incidents
      .filter(i => hasLocation(i) && (showRepaired || i.status !== 'Repaired'))
      .forEach((i, n) => {
        L.marker([i.latitude, i.longitude], {
          icon: pinIcon(i, { drop: firstDraw, delay: Math.min(n * 12, 600) }),
          keyboard: true, title: `${i.area}, ${i.severity}`,
          zIndexOffset: i.status === 'Repaired' ? -100 : (i.priority === 'High' ? 200 : 0),
        }).bindPopup(popupHtml(i), { maxWidth: 280 }).addTo(pins);
      });
  }
  if (firstDraw && incidents.length) {
    fitTo(map, incidents);
    firstDraw = false;
  }
}

async function centerOnMe(btn) {
  btn.disabled = true;
  try {
    const p = await getOnce();
    if (!me) {
      me = L.marker([p.lat, p.lon], { icon: meIcon(), zIndexOffset: 1000, title: 'You are here' }).addTo(map);
      meCircle = L.circle([p.lat, p.lon], { radius: p.acc, color: '#3b82f6', weight: 1, fillOpacity: 0.08 }).addTo(map);
    } else {
      me.setLatLng([p.lat, p.lon]);
      meCircle.setLatLng([p.lat, p.lon]).setRadius(p.acc);
    }
    map.flyTo([p.lat, p.lon], 16, { duration: 1 });
  } catch (err) {
    toast(err.message, 'bad', 6000);
  } finally {
    btn.disabled = false;
  }
}

export function initMapView() {
  $$('[data-layer]').forEach(b => b.addEventListener('click', () => {
    layers[b.dataset.layer] = !layers[b.dataset.layer];
    b.classList.toggle('active', layers[b.dataset.layer]);
    b.setAttribute('aria-pressed', String(layers[b.dataset.layer]));
    draw();
  }));
  $('#showRepaired').addEventListener('change', draw);
  $('#mapLocate').addEventListener('click', e => centerOnMe(e.currentTarget));
  $('#mapFit').addEventListener('click', () => {
    if (!fitTo(map, store.incidents)) toast('There are no potholes on the map yet.', 'warn');
  });
  subscribe(draw);
}

export function showMapView() {
  if (!map) {
    map = createMap($('#fullMap'), { center: BENGALURU, zoom: 12 });
    map.zoomControl.setPosition('topright');
    pins = L.layerGroup().addTo(map);
    wirePopupDetails(map, findIncident, openIncident);
    draw();
  } else {
    setTimeout(() => { map.invalidateSize(); draw(); }, 60);
  }
}
