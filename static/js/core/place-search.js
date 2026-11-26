// Search box that looks up places by name (via /api/geocode/search).
import { api } from './api.js';
import { debounce, esc } from './ui.js';

export function placeSearch(container, { onSelect } = {}) {
  const input = container.querySelector('input');
  const list = container.querySelector('.place-results');
  let results = [];
  let active = -1;
  let lastQuery = '';

  const hide = () => { list.hidden = true; active = -1; };
  const showState = text => { list.innerHTML = `<li class="state">${esc(text)}</li>`; list.hidden = false; };

  const render = () => {
    if (!results.length) { showState('No places found. Try a nearby landmark, or tap the map.'); return; }
    list.innerHTML = results.map((r, i) => `
      <li><button type="button" role="option" data-i="${i}" class="${i === active ? 'kbd' : ''}">
        <strong>${esc(r.name)}</strong><small>${esc(r.label)}</small>
      </button></li>`).join('');
    list.hidden = false;
  };

  const choose = i => {
    const r = results[i];
    if (!r) return;
    input.value = r.name;
    hide();
    onSelect?.(r);
  };

  const run = async q => {
    q = q.trim();
    if (q.length < 3) { hide(); return; }
    if (q === lastQuery && results.length) { render(); return; }
    lastQuery = q;
    showState('Searching…');
    try {
      results = await api.searchPlaces(q);
      if (q === lastQuery) { active = -1; render(); }
    } catch (e) {
      showState(e.message);
    }
  };
  const runLater = debounce(run, 550);

  input.addEventListener('input', () => runLater(input.value));
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); if (active >= 0) choose(active); else run(input.value); }
    else if (e.key === 'ArrowDown' && results.length) { e.preventDefault(); active = (active + 1) % results.length; render(); }
    else if (e.key === 'ArrowUp' && results.length) { e.preventDefault(); active = (active - 1 + results.length) % results.length; render(); }
    else if (e.key === 'Escape') hide();
  });
  input.addEventListener('focus', () => { if (results.length && input.value.trim() === lastQuery) render(); });
  input.addEventListener('blur', () => setTimeout(hide, 180));
  list.addEventListener('mousedown', e => e.preventDefault());
  list.addEventListener('click', e => {
    const b = e.target.closest('button[data-i]');
    if (b) choose(Number(b.dataset.i));
  });

  return {
    setValue: text => { input.value = text; lastQuery = ''; results = []; hide(); },
    clear: () => { input.value = ''; lastQuery = ''; results = []; hide(); },
    input,
  };
}
