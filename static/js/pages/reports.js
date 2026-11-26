// All reports: searchable, filterable, sortable list of every pothole.
import { $, chip, esc, formatDate, pct, thumb } from '../core/ui.js';
import { dataTable } from '../core/table.js';
import { openIncident } from '../core/modal.js';
import { subscribe } from '../core/store.js';

const uniq = (rows, key) => [...new Set(rows.map(r => r[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b));

export const incidentColumns = [
  {
    key: 'area', label: 'Pothole', sortable: true, className: 'td-main',
    render: i => `<div class="cell-place">${thumb(i.image_path, i.area)}<div><strong>${esc(i.area)}</strong><small>${esc(i.id)}${i.region ? `, ${esc(i.region)}` : ''}</small></div></div>`,
  },
  { key: 'severity', label: 'Severity', sortable: true, render: i => chip('sev', i.severity) },
  { key: 'priority', label: 'Priority', sortable: true, render: i => (i.status === 'Repaired' ? '<span class="muted">Closed</span>' : chip('prio', i.priority)) },
  { key: 'status', label: 'Status', sortable: true, render: i => chip('status', i.status) },
  { key: 'report_count', label: 'Reports', sortable: true, render: i => `<span class="num">${i.report_count}</span>` },
  { key: 'confidence', label: 'Confidence', sortable: true, render: i => `<span class="num">${pct(i.confidence)}</span>` },
  { key: 'created_at', label: 'First reported', sortable: true, render: i => formatDate(i.created_at) },
];

export const incidentFilters = [
  { key: 'status', label: 'Any status', options: ['Reported', 'In Progress', 'Repaired'] },
  { key: 'severity', label: 'Any severity', options: ['Severe', 'Moderate', 'Minor'] },
  { key: 'priority', label: 'Any priority', options: ['High', 'Medium', 'Low'] },
  { key: 'area', label: 'All areas', options: rows => uniq(rows, 'area') },
];

let table;

export function initReports() {
  table = dataTable({
    toolbar: $('#reportsToolbar'),
    table: $('#reportsTable'),
    pager: $('#reportsPager'),
    columns: incidentColumns,
    filters: incidentFilters,
    searchPlaceholder: 'Search area, region or ID',
    searchKeys: ['area', 'region', 'id'],
    onRowClick: inc => openIncident(inc),
    emptyTitle: 'No potholes reported yet',
    emptyText: 'Reports from the camera or photo upload will appear here.',
  });
  table.loading();
  subscribe(({ incidents, error }) => { if (!error) table.setRows(incidents); });
}
