// Shared data for the page: incidents + stats, loaded once and refreshed.
import { api } from './api.js';

const listeners = new Set();
export const store = { incidents: [], stats: null, loaded: false, error: null, loadedAt: null };

export function subscribe(fn) {
  listeners.add(fn);
  if (store.loaded) fn(store);
  return () => listeners.delete(fn);
}

let inflight = null;
export function refresh() {
  if (inflight) return inflight;
  inflight = Promise.all([api.incidents(), api.stats()])
    .then(([incidents, stats]) => {
      Object.assign(store, { incidents, stats, loaded: true, error: null, loadedAt: new Date() });
    })
    .catch(err => { store.error = err; store.loaded = true; })
    .finally(() => {
      inflight = null;
      listeners.forEach(fn => { try { fn(store); } catch (e) { console.error(e); } });
    });
  return inflight;
}

export const findIncident = id => store.incidents.find(i => i.id === id);

// Refresh every 30 s while the tab is visible, so new reports show up on their own.
export function autoRefresh(ms = 30000) {
  setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, ms);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && store.loadedAt && Date.now() - store.loadedAt > ms) refresh();
  });
}
