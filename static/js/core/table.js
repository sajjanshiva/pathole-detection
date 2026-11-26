// Filterable, sortable, paginated table. Rows become cards on phones (see base.css).
import { esc, icon, emptyState, plural } from './ui.js';

const ORDER = {
  severity: { Severe: 3, Moderate: 2, Minor: 1 },
  priority: { High: 3, Medium: 2, Low: 1 },
  status: { Reported: 1, 'In Progress': 2, Repaired: 3 },
};

export function dataTable({ toolbar, table, pager, columns, filters = [], searchPlaceholder = 'Search', searchKeys = [],
  pageSize = 10, defaultSort = { key: 'created_at', dir: 'desc' }, onRowClick, emptyTitle = 'Nothing here yet', emptyText = '' }) {
  let rows = [];
  let view = [];
  let page = 1;
  let sort = { ...defaultSort };
  const state = { q: '' };
  filters.forEach(f => { state[f.key] = 'ALL'; });

  toolbar.innerHTML = `
    <div class="input-icon grow">${icon('search')}<input class="input" type="search" data-q placeholder="${esc(searchPlaceholder)}" aria-label="${esc(searchPlaceholder)}"></div>
    ${filters.map(f => `<select class="select" data-filter="${f.key}" aria-label="${esc(f.label)}"><option value="ALL">${esc(f.label)}</option></select>`).join('')}
    <button class="btn btn-ghost btn-sm" type="button" data-reset>${icon('refresh')}Reset</button>
    <span class="filter-count" data-count></span>`;

  const qInput = toolbar.querySelector('[data-q]');
  qInput.addEventListener('input', () => { state.q = qInput.value.trim().toLowerCase(); page = 1; apply(); });
  toolbar.querySelectorAll('[data-filter]').forEach(sel => sel.addEventListener('change', () => {
    state[sel.dataset.filter] = sel.value; page = 1; apply();
  }));
  toolbar.querySelector('[data-reset]').addEventListener('click', () => {
    qInput.value = ''; state.q = '';
    filters.forEach(f => { state[f.key] = 'ALL'; toolbar.querySelector(`[data-filter="${f.key}"]`).value = 'ALL'; });
    page = 1; apply();
  });

  function fillFilterOptions() {
    filters.forEach(f => {
      const sel = toolbar.querySelector(`[data-filter="${f.key}"]`);
      const opts = typeof f.options === 'function' ? f.options(rows) : f.options;
      const keep = state[f.key];
      sel.innerHTML = `<option value="ALL">${esc(f.label)}</option>` + opts.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
      sel.value = opts.includes(keep) ? keep : 'ALL';
      state[f.key] = sel.value;
    });
  }

  function compare(a, b) {
    const { key, dir } = sort;
    let va = a[key], vb = b[key];
    if (ORDER[key]) { va = ORDER[key][va] || 0; vb = ORDER[key][vb] || 0; }
    else if (key.endsWith('_at')) { va = new Date(va || 0).getTime(); vb = new Date(vb || 0).getTime(); }
    else if (typeof va === 'number' || typeof vb === 'number') { va = Number(va) || 0; vb = Number(vb) || 0; }
    else { va = String(va || '').toLowerCase(); vb = String(vb || '').toLowerCase(); }
    const primary = (va < vb ? -1 : va > vb ? 1 : 0) * (dir === 'asc' ? 1 : -1);
    if (primary || key === 'priority') return primary;
    // tie-break: higher priority first, then newest
    return (ORDER.priority[b.priority] || 0) - (ORDER.priority[a.priority] || 0)
      || new Date(b.created_at || 0) - new Date(a.created_at || 0);
  }

  function apply() {
    view = rows.filter(r => {
      if (state.q && !searchKeys.some(k => String(r[k] || '').toLowerCase().includes(state.q))) return false;
      return filters.every(f => state[f.key] === 'ALL' || String(r[f.key]) === state[f.key]);
    }).sort(compare);
    const pages = Math.max(1, Math.ceil(view.length / pageSize));
    page = Math.min(page, pages);
    render();
  }

  function render() {
    const start = (page - 1) * pageSize;
    const slice = view.slice(start, start + pageSize);
    toolbar.querySelector('[data-count]').textContent =
      view.length === rows.length ? plural(rows.length, 'pothole') : `${view.length} of ${plural(rows.length, 'pothole')}`;

    if (!slice.length) {
      table.innerHTML = rows.length
        ? emptyState('filter', 'No potholes match these filters', 'Change the search or press Reset.')
        : emptyState('pin', emptyTitle, emptyText);
    } else {
      table.innerHTML = `<table class="table"><thead><tr>${columns.map(c => {
        const ind = sort.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : '';
        return `<th ${c.sortable ? `data-sort="${c.key}" aria-sort="${ind ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"` : ''}>${esc(c.label)}${c.sortable ? `<span class="sort-ind">${ind}</span>` : ''}</th>`;
      }).join('')}</tr></thead><tbody>${slice.map((r, i) => `<tr class="${onRowClick ? 'clickable' : ''}" data-row="${start + i}">${columns.map(c =>
        `<td class="${c.className || ''}" ${c.className === 'td-main' || c.className === 'td-actions' ? '' : `data-label="${esc(c.label)}"`}>${c.render(r)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      table.querySelectorAll('th[data-sort]').forEach(th => th.addEventListener('click', () => {
        const key = th.dataset.sort;
        sort = sort.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' };
        apply();
      }));
      if (onRowClick) table.querySelectorAll('tbody tr').forEach(tr => tr.addEventListener('click', e => {
        if (e.target.closest('button, a')) return;
        onRowClick(view[Number(tr.dataset.row)]);
      }));
    }
    renderPager();
  }

  function renderPager() {
    const pages = Math.max(1, Math.ceil(view.length / pageSize));
    if (!view.length) { pager.innerHTML = ''; return; }
    const start = (page - 1) * pageSize + 1;
    const end = Math.min(page * pageSize, view.length);
    const nums = [];
    for (let p = 1; p <= pages; p++) {
      if (p === 1 || p === pages || Math.abs(p - page) <= 1) nums.push(p);
      else if (nums[nums.length - 1] !== '…') nums.push('…');
    }
    pager.innerHTML = `<span class="pager-info">Showing ${start}–${end} of ${view.length}</span>
      <div class="pager-btns">
        <button type="button" data-p="${page - 1}" ${page === 1 ? 'disabled' : ''} aria-label="Previous page">${icon('chevron-left')}</button>
        ${nums.map(n => n === '…' ? '<button type="button" disabled>…</button>'
          : `<button type="button" data-p="${n}" class="${n === page ? 'active' : ''}" ${n === page ? 'aria-current="page"' : ''}>${n}</button>`).join('')}
        <button type="button" data-p="${page + 1}" ${page === pages ? 'disabled' : ''} aria-label="Next page">${icon('chevron-right')}</button>
      </div>`;
    pager.querySelectorAll('button[data-p]').forEach(b => b.addEventListener('click', () => {
      page = Number(b.dataset.p); render();
      table.closest('.page')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
  }

  return {
    setRows(next) { rows = next || []; fillFilterOptions(); apply(); },
    setFilter(key, value) {
      const sel = toolbar.querySelector(`[data-filter="${key}"]`);
      if (sel) { sel.value = value; state[key] = sel.value; page = 1; apply(); }
    },
    loading() {
      table.innerHTML = `<div style="padding:18px">${Array.from({ length: 5 }, () => '<div class="skel" style="height:44px;margin:10px 0"></div>').join('')}</div>`;
    },
  };
}
