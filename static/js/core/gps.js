// Device location: one-off lookups and continuous tracking with area names.
import { lookupArea } from './api.js';

// Accuracy threshold (in meters). Laptops without GPS rely on IP or Wi-Fi, often giving > 1000m.
export const LOW_ACCURACY_THRESHOLD_M = 300;

export const gps = { lat: null, lon: null, acc: null, area: '', region: '', ready: false, state: 'idle', message: '', lowAccuracy: false };

const listeners = new Set();
export const onGps = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach(fn => fn(gps));

const errorText = err => ({
  1: 'Location permission was denied. Allow location for this site in your browser settings.',
  2: 'Your location is not available right now.',
  3: 'Finding your location took too long. Try again outdoors or near a window.',
}[err?.code] || 'Location is not available on this device.');

export function getOnce() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This browser cannot share location.'));
    if (!window.isSecureContext) return reject(new Error('Location needs a secure (https) connection or localhost.'));
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy }),
      e => reject(new Error(errorText(e))),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 },
    );
  });
}

let watchId = null;
let lastLookup = { lat: null, lon: null, t: 0 };

function movedMetres(aLat, aLon, bLat, bLon) {
  const kx = 111320 * Math.cos(aLat * Math.PI / 180);
  return Math.hypot((bLon - aLon) * kx, (bLat - aLat) * 110540);
}

async function updateArea() {
  const now = Date.now();
  const far = lastLookup.lat == null || movedMetres(lastLookup.lat, lastLookup.lon, gps.lat, gps.lon) > 30;
  if (!far || now - lastLookup.t < 5000) return;
  lastLookup = { lat: gps.lat, lon: gps.lon, t: now };
  const place = await lookupArea(gps.lat, gps.lon);
  if (place) { gps.area = place.area; gps.region = place.region; emit(); }
}

export function startTracking() {
  if (watchId !== null) return;
  if (!navigator.geolocation || !window.isSecureContext) {
    Object.assign(gps, { state: 'error', message: !window.isSecureContext ? 'Location needs https or localhost.' : 'Location is not supported.' });
    emit();
    return;
  }
  Object.assign(gps, { state: 'locating', message: 'Finding your location…' });
  emit();
  watchId = navigator.geolocation.watchPosition(
    p => {
      const isLow = p.coords.accuracy > LOW_ACCURACY_THRESHOLD_M;
      Object.assign(gps, {
        lat: p.coords.latitude,
        lon: p.coords.longitude,
        acc: p.coords.accuracy,
        ready: true,
        state: 'ok',
        lowAccuracy: isLow,
        message: isLow ? `Low accuracy (~${Math.round(p.coords.accuracy)}m). Laptops lack GPS hardware.` : '',
      });
      emit();
      updateArea();
    },
    e => { Object.assign(gps, { state: 'error', lowAccuracy: false, message: errorText(e) }); emit(); },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 },
  );
}
