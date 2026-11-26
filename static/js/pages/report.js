// Report page: live camera (manual + auto scan) and photo upload with a location picker.
import { $, $$, chip, esc, icon, pct, plural, setLoading, toast } from '../core/ui.js';
import { api, deviceId, lookupArea } from '../core/api.js';
import { gps, getOnce, onGps, startTracking } from '../core/gps.js';
import { BENGALURU, createMap, pickIcon } from '../core/maps.js';
import { placeSearch } from '../core/place-search.js';
import { openIncident } from '../core/modal.js';
import { refresh } from '../core/store.js';

const AUTO_MS = 3000;
const session = { scans: 0, found: 0 };

// ── Result card ─────────────────────────────────────────
function renderResult(el, res, err) {
  el.hidden = false;
  el.className = 'result';
  if (err) {
    el.classList.add('error');
    el.innerHTML = `<div class="result-head"><span class="result-icon">${icon('alert')}</span>
      <div><strong>Could not check the photo</strong><p>${esc(err.message)}</p></div></div>`;
    return;
  }
  if (!res.detected) {
    el.classList.add('none');
    el.innerHTML = `<div class="result-head"><span class="result-icon">${icon('check')}</span>
      <div><strong>No pothole found</strong><p>Highest AI confidence was ${pct(res.confidence)}. Move closer and keep the damage in the middle of the frame.</p></div></div>`;
    return;
  }
  const inc = res.incident;
  let title, text;
  if (!res.saved) { title = 'Pothole found, not saved'; text = res.message; }
  else if (!res.is_duplicate) { title = 'New pothole saved'; text = `It is now on the map as ${inc.priority.toLowerCase()} priority.`; }
  else if (res.counted) { title = 'Added to an existing pothole'; text = `This pothole was already reported nearby. It now has ${plural(inc.report_count, 'report')} and is ${inc.priority.toLowerCase()} priority.`; }
  else { title = 'Already counted from this device'; text = `You reported this pothole in the last few minutes, so its count stays at ${inc.report_count}.`; }

  el.classList.add('found');
  el.innerHTML = `
    <div class="result-head"><span class="result-icon">${icon('alert')}</span><div><strong>${esc(title)}</strong><p>${esc(text)}</p></div></div>
    ${res.annotated_image ? `<img src="${res.annotated_image}" alt="Photo with the detected pothole outlined">` : ''}
    <dl class="facts-grid">
      <div><dt>Severity</dt><dd>${chip('sev', res.severity)}</dd></div>
      <div><dt>Confidence</dt><dd class="num">${pct(res.confidence)}</dd></div>
      <div><dt>Potholes in photo</dt><dd class="num">${res.box_count}</dd></div>
      ${inc ? `<div><dt>Area</dt><dd>${esc(inc.area)}</dd></div>` : ''}
    </dl>
    ${inc ? `<div style="padding:0 18px 18px"><button class="btn btn-secondary btn-sm" type="button" data-open>View pothole details ${icon('chevron-right')}</button></div>` : ''}`;
  el.querySelector('[data-open]')?.addEventListener('click', () => openIncident(inc));
}

function addSnapshot(inc) {
  const strip = $('#snapStrip');
  strip.querySelector('.empty-inline')?.remove();
  if (strip.querySelector(`[data-id="${CSS.escape(inc.id)}"]`)) return;
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.id = inc.id;
  b.title = `${inc.area}, ${inc.severity}`;
  b.innerHTML = `<img src="/uploads/${encodeURIComponent(inc.image_path)}" alt="${esc(inc.area)}">${chip('sev', inc.severity)}`;
  b.addEventListener('click', () => openIncident(inc));
  strip.prepend(b);
}

function updateSession(res) {
  session.scans++;
  if (res?.detected) session.found++;
  $('#sessScans').textContent = session.scans;
  $('#sessFound').textContent = session.found;
  if (res) {
    $('#sessConf').textContent = pct(res.confidence);
    $('#sessSev').innerHTML = res.detected ? chip('sev', res.severity) : '<span class="muted">None</span>';
  }
}

async function detect(image, { lat, lon, area, region, source }) {
  return api.detect({ image, latitude: lat, longitude: lon, area, region, source, device_id: deviceId() });
}

// ── Location card (camera mode) ─────────────────────────
function paintGps() {
  const c = $('#gpsChip');
  const chipClass = gps.state === 'ok' ? (gps.lowAccuracy ? 'warn' : 'ok') : ({ locating: 'warn', error: 'bad' }[gps.state] || '');
  c.className = 'chip ' + chipClass;
  c.textContent = gps.state === 'ok' ? (gps.lowAccuracy ? 'Approx' : 'Live') : ({ locating: 'Locating', error: 'Unavailable', idle: 'Not started' }[gps.state] || '—');
  c.title = gps.message || '';
  $('#gpsArea').textContent = gps.area || (gps.ready ? 'Looking up…' : '—');
  $('#gpsRegion').textContent = gps.region || '—';
  $('#gpsCoords').textContent = gps.ready ? `${gps.lat.toFixed(5)}, ${gps.lon.toFixed(5)}` : (gps.message || '—');
  $('#gpsAcc').textContent = gps.ready ? `±${Math.round(gps.acc)} m${gps.lowAccuracy ? ' (Laptop IP)' : ''}` : '—';
}

// ── Camera ──────────────────────────────────────────────
const cam = { stream: null, facing: 'environment', auto: false, timer: null, busy: false, frozen: null };

function frameToDataUrl(freeze) {
  const video = $('#video');
  const canvas = freeze ? $('#freezeCanvas') : document.createElement('canvas');
  let w = video.videoWidth || 640, h = video.videoHeight || 480;
  if (w > 640) { h = Math.round(h * 640 / w); w = 640; }
  canvas.width = w; canvas.height = h;
  canvas.getContext('2d').drawImage(video, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', 0.82);
}

function setLive(text, auto = false) {
  const live = $('#camLive');
  live.hidden = !text;
  live.classList.toggle('auto', auto);
  $('#camLiveText').textContent = text || '';
}

function showTag(res) {
  const tag = $('#camTag');
  if (!res?.detected) { tag.hidden = true; return; }
  tag.hidden = false;
  tag.innerHTML = `${chip('sev', res.severity)}<span>${pct(res.confidence)} confidence</span>`;
  const flash = $('#camFlash');
  flash.classList.remove('on'); void flash.offsetWidth; flash.classList.add('on');
  navigator.vibrate?.(120);
  clearTimeout(showTag.t);
  showTag.t = setTimeout(() => { tag.hidden = true; }, 4000);
}

async function startCamera() {
  startTracking();
  if (!navigator.mediaDevices?.getUserMedia) {
    toast(window.isSecureContext ? 'This browser cannot open the camera.' : 'The camera needs a secure (https) connection or localhost.', 'bad', 6000);
    return;
  }
  const btn = $('#camStart');
  setLoading(btn, true);
  try {
    cam.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: cam.facing }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
    });
    const video = $('#video');
    video.srcObject = cam.stream;
    await video.play();
    $('#camPlaceholder').hidden = true;
    $('#camFlip').hidden = false;
    $('#camStop').disabled = false;
    $('#camCapture').disabled = cam.auto;
    setLive(cam.auto ? 'Auto scanning' : 'Live', cam.auto);
    if (cam.auto) startAuto();
  } catch (err) {
    const msg = err.name === 'NotAllowedError' ? 'Camera permission was denied. Allow the camera for this site and try again.'
      : err.name === 'NotFoundError' ? 'No camera was found on this device.'
      : `Could not start the camera: ${err.message}`;
    toast(msg, 'bad', 6000);
  } finally {
    setLoading(btn, false);
  }
}

function stopCamera() {
  stopAuto();
  cam.stream?.getTracks().forEach(t => t.stop());
  cam.stream = null;
  $('#video').srcObject = null;
  $('#viewport').classList.remove('frozen', 'scanning');
  $('#camPlaceholder').hidden = false;
  $('#camFlip').hidden = true;
  $('#camCapture').disabled = true;
  $('#camStop').disabled = true;
  $('#liveActions').hidden = false;
  $('#reviewActions').hidden = true;
  $('#camTag').hidden = true;
  setLive('');
}

async function flipCamera() {
  cam.facing = cam.facing === 'environment' ? 'user' : 'environment';
  if (cam.stream) { stopCamera(); await startCamera(); }
}

function capture() {
  if (!cam.stream) return;
  cam.frozen = frameToDataUrl(true);
  $('#viewport').classList.add('frozen');
  $('#liveActions').hidden = true;
  $('#reviewActions').hidden = false;
  $('#camTag').hidden = true;
  setLive('Photo taken');
}

function retake() {
  cam.frozen = null;
  $('#viewport').classList.remove('frozen', 'scanning');
  $('#liveActions').hidden = false;
  $('#reviewActions').hidden = true;
  setLive(cam.stream ? 'Live' : '');
}

async function sendFrame(image, manual) {
  cam.busy = true;
  const vp = $('#viewport');
  vp.classList.add('scanning');
  let res = null;
  try {
    res = await detect(image, { lat: gps.lat, lon: gps.lon, area: gps.area, region: gps.region, source: 'camera' });
    updateSession(res);
    showTag(res);
    if (manual || res.detected) renderResult($('#cameraResult'), res);
    if (res.detected && res.saved) {
      addSnapshot(res.incident);
      refresh();
    }
    if (res.detected && !res.saved) toast(res.message, 'warn', 5000);
  } catch (err) {
    updateSession(null);
    if (manual) renderResult($('#cameraResult'), null, err);
    else { toast(err.message, 'bad'); if (err.status === 503) setScanMode(false); }
  } finally {
    vp.classList.remove('scanning');
    cam.busy = false;
  }
  return res;
}

async function reportFrozen() {
  if (!cam.frozen) return;
  const btn = $('#camReport');
  setLoading(btn, true);
  const res = await sendFrame(cam.frozen, true);
  setLoading(btn, false);
  if (res?.detected && res.saved) setTimeout(retake, 2200);
}

function startAuto() {
  stopAuto();
  cam.timer = setInterval(() => {
    if (!cam.stream || cam.busy) return;
    sendFrame(frameToDataUrl(false), false);
  }, AUTO_MS);
}
function stopAuto() { clearInterval(cam.timer); cam.timer = null; }

function setScanMode(auto) {
  cam.auto = auto;
  $$('[data-scan-mode]').forEach(b => b.classList.toggle('active', (b.dataset.scanMode === 'auto') === auto));
  $('#autoHint').hidden = !auto;
  if (cam.frozen) retake();
  $('#camCapture').disabled = auto || !cam.stream;
  if (auto && cam.stream) { startAuto(); setLive('Auto scanning', true); }
  else { stopAuto(); if (cam.stream) setLive('Live'); }
}

// ── Upload + location picker ────────────────────────────
const up = { file: null, dataUrl: null, point: null, place: null, map: null, marker: null, search: null };

function readImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 1280;
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.88));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This file could not be opened as an image.')); };
    img.src = url;
  });
}

async function chooseFile(file) {
  if (!file) return;
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { toast('Choose a JPG, PNG or WebP photo.', 'bad'); return; }
  if (file.size > 16 * 1024 * 1024) { toast('That photo is larger than 16 MB.', 'bad'); return; }
  try {
    up.dataUrl = await readImage(file);
  } catch (err) { toast(err.message, 'bad'); return; }
  up.file = file;
  $('#uploadImg').src = up.dataUrl;
  $('#dropEmpty').hidden = true;
  $('#dropPreview').hidden = false;
  $('#dropzone').classList.add('has-file');
  $('#uploadClear').hidden = false;
  $('#uploadResult').hidden = true;
  syncAnalyze();
}

function clearFile() {
  Object.assign(up, { file: null, dataUrl: null });
  $('#fileInput').value = '';
  $('#dropEmpty').hidden = false;
  $('#dropPreview').hidden = true;
  $('#dropzone').classList.remove('has-file');
  $('#uploadClear').hidden = true;
  $('#uploadResult').hidden = true;
  syncAnalyze();
}

function syncAnalyze() {
  $('#uploadAnalyze').disabled = !(up.dataUrl && up.point);
  $('#uploadAnalyze').title = !up.dataUrl ? 'Choose a photo first' : !up.point ? 'Pick the pothole location first' : '';
}

async function setPoint(lat, lon, { fly = true, label } = {}) {
  up.point = { lat, lon };
  up.place = null;
  if (!up.marker) {
    up.marker = L.marker([lat, lon], { icon: pickIcon(), draggable: true, autoPan: true }).addTo(up.map);
    up.marker.on('dragend', () => { const p = up.marker.getLatLng(); setPoint(p.lat, p.lng, { fly: false }); });
  } else up.marker.setLatLng([lat, lon]);
  if (fly) up.map.flyTo([lat, lon], Math.max(up.map.getZoom(), 17), { duration: 0.8 });
  syncAnalyze();
  const lbl = $('#pickLabel');
  lbl.innerHTML = `<strong>${esc(label || 'Finding area name…')}</strong><br>${lat.toFixed(5)}, ${lon.toFixed(5)}. Drag the pin to adjust.`;
  const place = await lookupArea(lat, lon);
  if (!up.point || up.point.lat !== lat || up.point.lon !== lon) return; // moved again meanwhile
  up.place = place;
  lbl.innerHTML = `<strong>${esc(place ? `${place.area}${place.region ? `, ${place.region}` : ''}` : 'Area name not found')}</strong><br>${lat.toFixed(5)}, ${lon.toFixed(5)}. Drag the pin to adjust.`;
}

function initPicker() {
  if (up.map) { setTimeout(() => up.map.invalidateSize(), 60); return; }
  up.map = createMap($('#pickMap'), { center: BENGALURU, zoom: 12 });
  setTimeout(() => up.map.invalidateSize(), 80);
  up.map.on('click', e => setPoint(e.latlng.lat, e.latlng.lng, { fly: false }));
  up.search = placeSearch($('[data-place-search="pick"]'), { onSelect: r => setPoint(r.lat, r.lon, { label: r.name }) });
}

async function useMyLocationForPick(btn) {
  setLoading(btn, true);
  try {
    const p = await getOnce();
    await setPoint(p.lat, p.lon);
    if (p.acc > 300) {
      toast(`Device location is approximate (±${Math.round(p.acc)}m). Drag the pin to your exact spot.`, 'warn', 5000);
    }
  } catch (err) { toast(err.message, 'bad', 6000); }
  finally { setLoading(btn, false); }
}

async function analyzeUpload() {
  if (!up.dataUrl || !up.point) return;
  const btn = $('#uploadAnalyze');
  setLoading(btn, true);
  $('#dropPreview').classList.add('scanning');
  try {
    const res = await detect(up.dataUrl, {
      lat: up.point.lat, lon: up.point.lon, area: up.place?.area || '', region: up.place?.region || '', source: 'upload',
    });
    renderResult($('#uploadResult'), res);
    if (res.detected && res.saved) { refresh(); toast(res.is_duplicate ? 'Report added to an existing pothole.' : 'Pothole saved.', 'ok'); }
  } catch (err) {
    renderResult($('#uploadResult'), null, err);
  } finally {
    $('#dropPreview').classList.remove('scanning');
    setLoading(btn, false);
  }
}

function setReportMode(mode) {
  $$('[data-report-mode]').forEach(b => {
    const on = b.dataset.reportMode === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  $('#panel-camera').classList.toggle('active', mode === 'camera');
  $('#panel-upload').classList.toggle('active', mode === 'upload');
  if (mode === 'upload') { if (cam.stream) stopCamera(); initPicker(); }
}

export function initReport() {
  onGps(paintGps);
  paintGps();
  $$('[data-report-mode]').forEach(b => b.addEventListener('click', () => setReportMode(b.dataset.reportMode)));
  $$('[data-scan-mode]').forEach(b => b.addEventListener('click', () => setScanMode(b.dataset.scanMode === 'auto')));
  $('#camStart').addEventListener('click', startCamera);
  $('#camStop').addEventListener('click', stopCamera);
  $('#camFlip').addEventListener('click', flipCamera);
  $('#camCapture').addEventListener('click', capture);
  $('#camRetake').addEventListener('click', retake);
  $('#camReport').addEventListener('click', reportFrozen);

  const dz = $('#dropzone');
  dz.addEventListener('click', e => { if (dz.classList.contains('has-file')) e.preventDefault(); });
  $('#fileInput').addEventListener('change', e => chooseFile(e.target.files[0]));
  ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
  dz.addEventListener('drop', e => chooseFile(e.dataTransfer.files[0]));
  $('#uploadClear').addEventListener('click', clearFile);
  $('#uploadAnalyze').addEventListener('click', analyzeUpload);
  $('#pickUseGps').addEventListener('click', e => useMyLocationForPick(e.currentTarget));
}

export function showReport() {
  if ($('#panel-upload').classList.contains('active')) initPicker();
}

export function hideReport() {
  if (cam.stream) stopCamera();
}
