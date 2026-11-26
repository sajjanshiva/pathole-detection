// Admin app: repair overview and status updates.
import { $, chip, countUp, emptyState, esc, icon, imgUrl, plural, setLoading, timeAgo, toast, initTheme } from './core/ui.js';
import { api } from './core/api.js';
import { initRouter } from './core/router.js';
import { autoRefresh, findIncident, refresh, subscribe } from './core/store.js';
import { dataTable } from './core/table.js';
import { openIncident, openOverlay } from './core/modal.js';
import { incidentColumns, incidentFilters } from './pages/reports.js';

initTheme();

document.querySelectorAll('[data-logout]').forEach(b => b.addEventListener('click', async () => {
  try { await api.logout(); } finally { location.href = '/admin/login'; }
}));

const PRIO = { High: 0, Medium: 1, Low: 2 };
const SEV = { Severe: 0, Moderate: 1, Minor: 2 };

// ── Status update dialog ────────────────────────────────
function openStatusDialog(inc) {
  const statuses = ['Reported', 'In Progress', 'Repaired'];
  const ov = openOverlay({
    size: 'modal-sm',
    title: 'Update status',
    subtitle: `${esc(inc.area)}, pothole ${esc(inc.id)}`,
    body: `
      <div class="inc-photos"><figure class="single">${inc.image_path ? `<img src="${imgUrl(inc.image_path)}" alt="Pothole as reported">` : `<div class="no-photo">${icon('image')}</div>`}<figcaption>As reported</figcaption></figure></div>
      <fieldset style="border:0;padding:0;margin:0">
        <legend class="section-title">New status</legend>
        <div class="status-options">${statuses.map(s => `
          <label class="status-opt o-${s.replace(' ', '-')}"><input type="radio" name="status" value="${s}" ${inc.status === s ? 'checked' : ''}><span>${s}</span></label>`).join('')}
        </div>
      </fieldset>
      <div data-after hidden>
        <p class="section-title">After photo ${inc.after_image_path ? '<span class="muted">(upload a new one to replace it)</span>' : '<span class="muted">(required)</span>'}</p>
        <label class="dropzone after-drop ${inc.after_image_path ? 'has-file' : ''}" data-drop>
          <input type="file" accept="image/jpeg,image/png,image/webp" data-file>
          <div class="dropzone-empty" data-empty ${inc.after_image_path ? 'hidden' : ''}>${icon('image', 'i i-xl')}<p><strong>Add a photo of the repaired road</strong></p><p class="muted small">JPG, PNG or WebP</p></div>
          <div class="dropzone-preview" data-preview ${inc.after_image_path ? '' : 'hidden'}><img data-img alt="After photo preview" ${inc.after_image_path ? `src="${imgUrl(inc.after_image_path)}"` : ''}></div>
        </label>
        <button class="btn btn-ghost btn-sm" type="button" data-change style="margin-top:8px" ${inc.after_image_path ? '' : 'hidden'}>Choose a different photo</button>
      </div>
      <p class="form-error" data-error hidden></p>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" data-save>Save status</button>`,
  });
  const el = ov.el;
  const after = el.querySelector('[data-after]');
  const fileInput = el.querySelector('[data-file]');
  const drop = el.querySelector('[data-drop]');
  let file = null;

  const selected = () => el.querySelector('input[name="status"]:checked')?.value;
  const sync = () => { after.hidden = selected() !== 'Repaired'; };
  el.querySelectorAll('input[name="status"]').forEach(r => r.addEventListener('change', sync));
  sync();

  const pick = f => {
    if (!f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { toast('Choose a JPG, PNG or WebP photo.', 'bad'); return; }
    file = f;
    el.querySelector('[data-img]').src = URL.createObjectURL(f);
    el.querySelector('[data-empty]').hidden = true;
    el.querySelector('[data-preview]').hidden = false;
    drop.classList.add('has-file');
    el.querySelector('[data-change]').hidden = false;
  };
  fileInput.addEventListener('change', e => pick(e.target.files[0]));
  drop.addEventListener('click', e => { if (drop.classList.contains('has-file')) e.preventDefault(); });
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => pick(e.dataTransfer.files[0]));
  el.querySelector('[data-change]').addEventListener('click', () => { drop.classList.remove('has-file'); fileInput.click(); });

  el.querySelector('[data-save]').addEventListener('click', async e => {
    const btn = e.currentTarget;
    const err = el.querySelector('[data-error]');
    const status = selected();
    err.hidden = true;
    if (status === 'Repaired' && !file && !inc.after_image_path) {
      err.textContent = 'Add an after photo to mark this pothole repaired.';
      err.hidden = false;
      return;
    }
    if (status === inc.status && !file) { ov.close(); return; }
    const fd = new FormData();
    fd.append('status', status);
    if (status === 'Repaired' && file) fd.append('after_image', file);
    setLoading(btn, true);
    try {
      await api.updateStatus(inc.id, fd);
      toast(`Status changed to ${status}.`, 'ok');
      ov.close();
      refresh();
    } catch (ex) {
      if (ex.status === 401) { location.href = '/admin/login'; return; }
      err.textContent = ex.message;
      err.hidden = false;
      setLoading(btn, false);
    }
  });
}

function openWithActions(inc) {
  const ov = openIncident(inc, { footer: `<button class="btn btn-primary" type="button" data-update>${icon('wrench')}Update status</button>` });
  ov.el.querySelector('[data-update]').addEventListener('click', () => { ov.close(); setTimeout(() => openStatusDialog(findIncident(inc.id) || inc), 250); });
}

// ── Overview ────────────────────────────────────────────
function renderOverview({ incidents, stats, error, loadedAt }) {
  if (error) {
    if (error.status === 401) { location.href = '/admin/login'; return; }
    $('#attentionList').innerHTML = `<li><div class="notice notice-bad">${icon('alert')}<span>${esc(error.message)}</span></div></li>`;
    return;
  }
  countUp($('#admReported'), stats.status_counts.Reported);
  countUp($('#admProgress'), stats.status_counts['In Progress']);
  countUp($('#admRepaired'), stats.status_counts.Repaired);
  countUp($('#admHigh'), stats.high_priority);
  $('#admRepairedMeta').textContent = stats.total ? `${Math.round((stats.status_counts.Repaired / stats.total) * 100)}% of all potholes` : 'No potholes yet';
  $('#admUpdated').textContent = `Updated ${loadedAt.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;

  const open = incidents.filter(i => i.status !== 'Repaired')
    .sort((a, b) => PRIO[a.priority] - PRIO[b.priority] || SEV[a.severity] - SEV[b.severity] || b.report_count - a.report_count)
    .slice(0, 8);
  const list = $('#attentionList');
  list.innerHTML = open.length ? open.map(i => `
    <li><div class="attention-row">
      <button type="button" class="cell-place" data-view="${esc(i.id)}" style="all:unset;cursor:pointer;display:flex;gap:12px;align-items:center;min-width:0">
        ${i.image_path ? `<img src="${imgUrl(i.image_path)}" alt="" style="width:44px;height:44px;border-radius:10px;object-fit:cover">` : `<span class="thumb-empty">${icon('image')}</span>`}
        <span style="min-width:0"><strong>${esc(i.area)}</strong><small class="muted" style="display:block">${esc(i.id)}, ${plural(i.report_count, 'report')}, ${timeAgo(i.created_at)}</small>
        <span class="chips">${chip('prio', i.priority)}${chip('sev', i.severity)}${chip('status', i.status)}</span></span>
      </button>
      <button class="btn btn-secondary btn-sm" type="button" data-status="${esc(i.id)}">Update</button>
    </div></li>`).join('')
    : `<li>${emptyState('check', 'Nothing waiting', 'Every reported pothole has been repaired.')}</li>`;
  list.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => openWithActions(findIncident(b.dataset.view))));
  list.querySelectorAll('[data-status]').forEach(b => b.addEventListener('click', () => openStatusDialog(findIncident(b.dataset.status))));

  api.areas().then(areas => {
    const el = $('#admAreas');
    const worst = [...areas].sort((a, b) => a.health_score - b.health_score).slice(0, 8);
    el.innerHTML = worst.length ? worst.map((a, n) => `
      <li><span class="rank">${n + 1}</span><span style="display:grid;min-width:0"><strong>${esc(a.area)}</strong>
        <small>${plural(a.open, 'open pothole')}, ${a.repaired} repaired</small></span>
        <span class="score-pill ${a.health_status}">${a.health_score}</span></li>`).join('')
      : `<li style="display:block">${emptyState('layers', 'No areas yet')}</li>`;
  }).catch(() => {});
}

// ── Manage table ────────────────────────────────────────
const table = dataTable({
  toolbar: $('#manageToolbar'),
  table: $('#manageTable'),
  pager: $('#managePager'),
  columns: [
    ...incidentColumns.filter(c => c.key !== 'confidence'),
    { key: 'actions', label: '', className: 'td-actions', render: i => `<button class="btn btn-secondary btn-sm" type="button" data-status="${esc(i.id)}">${icon('wrench')}Update status</button>` },
  ],
  filters: incidentFilters,
  searchPlaceholder: 'Search area, region or ID',
  searchKeys: ['area', 'region', 'id'],
  defaultSort: { key: 'status', dir: 'asc' },
  onRowClick: inc => openWithActions(inc),
  emptyTitle: 'No potholes reported yet',
  emptyText: 'Citizen reports will appear here.',
});
table.loading();
$('#manageTable').addEventListener('click', e => {
  const b = e.target.closest('[data-status]');
  if (b) openStatusDialog(findIncident(b.dataset.status));
});

subscribe(state => {
  renderOverview(state);
  if (!state.error) table.setRows(state.incidents);
});

$('#admRefresh').addEventListener('click', async e => { const btn = e.currentTarget; btn.disabled = true; await refresh(); btn.disabled = false; });

initRouter({ pages: ['overview', 'manage'], fallback: 'overview' });
refresh();
autoRefresh();
