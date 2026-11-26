// Hash-based page switching (#dashboard, #map, ...). Browser back button works.
import { $$ } from './ui.js';

export function initRouter({ pages, fallback, onShow }) {
  const show = () => {
    const id = location.hash.replace('#', '');
    const target = pages.includes(id) ? id : fallback;
    $$('[data-page]').forEach(p => p.classList.toggle('active', p.dataset.page === target));
    $$('[data-tab-link]').forEach(a => {
      const on = a.dataset.tabLink === target;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    window.scrollTo({ top: 0 });
    onShow?.(target);
  };
  window.addEventListener('hashchange', show);
  show();
}
