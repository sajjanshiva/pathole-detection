// Citizen app entry point.
import { $, initTheme } from './core/ui.js';
import { api } from './core/api.js';
import { initRouter } from './core/router.js';
import { autoRefresh, refresh } from './core/store.js';
import { initDashboard, showDashboard } from './pages/dashboard.js';
import { hideReport, initReport, showReport } from './pages/report.js';
import { initReports } from './pages/reports.js';
import { initAreas } from './pages/areas.js';
import { initMapView, showMapView } from './pages/mapview.js';
import { initRoute, showRoute } from './pages/route.js';

initTheme();

// "More" sheet on phones
const sheet = $('#moreSheet'), backdrop = $('#moreBackdrop');
const openSheet = () => { sheet.hidden = backdrop.hidden = false; requestAnimationFrame(() => { sheet.classList.add('open'); backdrop.classList.add('open'); }); };
const closeSheet = () => {
  sheet.classList.remove('open'); backdrop.classList.remove('open');
  setTimeout(() => { sheet.hidden = backdrop.hidden = true; }, 260);
};
$('#moreBtn').addEventListener('click', openSheet);
backdrop.addEventListener('click', closeSheet);
sheet.addEventListener('click', e => { if (e.target.closest('a')) closeSheet(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });

initDashboard();
initReport();
initReports();
initAreas();
initMapView();
initRoute();

let current = null;
initRouter({
  pages: ['dashboard', 'report', 'reports', 'areas', 'map', 'route', 'about'],
  fallback: 'dashboard',
  onShow: page => {
    if (current === 'report' && page !== 'report') hideReport();
    current = page;
    $('#moreBtn').classList.toggle('active', ['reports', 'route', 'about'].includes(page));
    ({ dashboard: showDashboard, report: showReport, map: showMapView, route: showRoute }[page])?.();
  },
});

refresh();
autoRefresh();

// System status in the sidebar
api.health().then(h => {
  const el = $('#systemStatus');
  const ok = h.model_loaded && !String(h.storage).includes('error');
  el.className = `system-status ${ok ? 'ok' : 'warn'}`;
  el.lastElementChild.textContent = !h.model_loaded ? 'AI model not loaded'
    : h.storage === 'supabase' ? 'AI ready, Supabase connected'
    : String(h.storage).includes('error') ? 'Database connection problem' : 'AI ready, local storage';
}).catch(() => {
  const el = $('#systemStatus');
  el.className = 'system-status bad';
  el.lastElementChild.textContent = 'Server not reachable';
});
