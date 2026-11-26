// Thin wrapper around the Flask API.

async function request(url, options = {}) {
  let res;
  try {
    res = await fetch(url, { credentials: 'same-origin', ...options });
  } catch (_) {
    throw new Error('Could not reach the server. Check that it is running.');
  }
  let data = null;
  try { data = await res.json(); } catch (_) { /* empty body */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status}).`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const api = {
  health: () => request('/api/health'),
  incidents: () => request('/api/incidents'),
  stats: () => request('/api/stats'),
  areas: () => request('/api/areas'),
  detect: payload => request('/api/detect', json(payload)),
  searchPlaces: q => request(`/api/geocode/search?q=${encodeURIComponent(q)}`),
  reverse: (lat, lon) => request(`/api/geocode/reverse?lat=${lat}&lon=${lon}`),
  route: (start, end) => request('/api/route', json({ start, end })),
  login: (username, password) => request('/api/admin/login', json({ username, password })),
  logout: () => request('/api/admin/logout', { method: 'POST' }),
  updateStatus: (id, formData) => request(`/api/admin/incidents/${encodeURIComponent(id)}/status`, { method: 'POST', body: formData }),
};

// A random id kept on this device, so the server can ignore repeat
// reports of the same pothole from the same phone for a while.
export function deviceId() {
  try {
    let id = localStorage.getItem('pw-device');
    if (!id) {
      id = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
      localStorage.setItem('pw-device', id);
    }
    return id;
  } catch (_) {
    return '';
  }
}

// Area name for a point: server (Nominatim + cache) first, then BigDataCloud from the browser.
export async function lookupArea(lat, lon) {
  try {
    return await api.reverse(lat, lon);
  } catch (_) { /* try the fallback */ }
  try {
    const r = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`);
    if (r.ok) {
      const g = await r.json();
      const area = g.locality || g.city;
      if (area) return { area, region: g.city || g.principalSubdivision || '', label: '' };
    }
  } catch (_) { /* offline */ }
  return null;
}
