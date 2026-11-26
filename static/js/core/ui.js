// Shared UI helpers: formatting, icons, toasts, count-up, theme.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const icon = (name, cls = 'i') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

export const statusKey = s => String(s || 'Reported').replace(/\s+/g, '-');
export const chip = (kind, value, extra = '') =>
  `<span class="chip ${kind}-${statusKey(value)} ${extra}">${esc(value)}</span>`;

export const imgUrl = path => (path ? `/uploads/${encodeURIComponent(path)}` : '');

export function pct(conf) {
  return `${Math.round((Number(conf) || 0) * 100)}%`;
}

export function formatDate(iso, withTime = true) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const opts = { day: 'numeric', month: 'short', year: 'numeric' };
  if (withTime) Object.assign(opts, { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleString('en-IN', opts);
}

export function timeAgo(iso) {
  if (!iso) return '—';
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (Number.isNaN(diff)) return '—';
  if (diff < 45) return 'just now';
  const units = [[60, 'minute'], [3600, 'hour'], [86400, 'day'], [604800, 'week'], [2629800, 'month'], [31557600, 'year']];
  let label = 'minute', size = 60;
  for (const [s, name] of units) { if (diff >= s) { size = s; label = name; } }
  const n = Math.max(1, Math.floor(diff / size));
  return `${n} ${label}${n > 1 ? 's' : ''} ago`;
}

export function plural(n, word, many = `${word}s`) {
  return `${n} ${n === 1 ? word : many}`;
}

export function debounce(fn, ms = 300) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// Animate a number from its current value to `to`.
export function countUp(el, to, { duration = 900, suffix = '' } = {}) {
  if (!el) return;
  const target = Number(to) || 0;
  const from = Number(el.dataset.value || 0);
  el.dataset.value = target;
  const decimals = Number.isInteger(target) ? 0 : 1;
  if (reducedMotion() || from === target) { el.textContent = target.toFixed(decimals) + suffix; return; }
  const start = performance.now();
  const step = now => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = (from + (target - from) * eased).toFixed(decimals) + suffix;
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ── Toasts ─────────────────────────────────────────────
export function toast(message, type = 'ok', ms = 3800) {
  const host = $('#toasts');
  if (!host) return;
  const name = { ok: 'check', bad: 'alert', warn: 'alert' }[type] || 'info';
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', type === 'bad' ? 'alert' : 'status');
  el.innerHTML = `${icon(name)}<span>${esc(message)}</span>`;
  host.appendChild(el);
  setTimeout(() => { el.classList.add('leaving'); setTimeout(() => el.remove(), 220); }, ms);
}

// ── Theme ──────────────────────────────────────────────
const themeListeners = new Set();
export const currentTheme = () => document.documentElement.dataset.theme || 'dark';
export const onThemeChange = fn => themeListeners.add(fn);

function paintThemeLabels() {
  const next = currentTheme() === 'dark' ? 'Light mode' : 'Dark mode';
  $$('[data-theme-label]').forEach(el => { el.textContent = next; });
  $$('[data-theme-toggle]').forEach(el => el.setAttribute('aria-label', `Switch to ${next.toLowerCase()}`));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = currentTheme() === 'dark' ? '#17191d' : '#eceef1';
}

export function initTheme() {
  paintThemeLabels();
  $$('[data-theme-toggle]').forEach(btn => btn.addEventListener('click', () => {
    const root = document.documentElement;
    root.classList.add('theme-anim');
    root.dataset.theme = currentTheme() === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('pw-theme', root.dataset.theme); } catch (_) { /* private mode */ }
    paintThemeLabels();
    themeListeners.forEach(fn => fn(root.dataset.theme));
    setTimeout(() => root.classList.remove('theme-anim'), 320);
  }));
}

// ── Small render helpers ───────────────────────────────
export function emptyState(iconName, title, text = '') {
  return `<div class="empty">${icon(iconName)}<strong>${esc(title)}</strong>${text ? `<span>${esc(text)}</span>` : ''}</div>`;
}

export function skeletonLines(n = 3) {
  return Array.from({ length: n }, (_, i) => `<div class="skel skel-line" style="width:${90 - i * 15}%"></div>`).join('');
}

export function thumb(path, alt = '') {
  return path
    ? `<img src="${imgUrl(path)}" alt="${esc(alt)}" loading="lazy" />`
    : `<span class="thumb-empty">${icon('image')}</span>`;
}

export function setLoading(btn, on) {
  if (!btn) return;
  btn.classList.toggle('is-loading', on);
  btn.disabled = on;
}
