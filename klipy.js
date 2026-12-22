/* GeeChat — klipy.js
   GIF & sticker discovery through the Klipy API.

   ⚠ Credential handling: the API key is NOT stored in this (or any) source
   file. It lives in Firestore at `system_config/klipy`, is streamed to the
   client with onSnapshot (live updates, no refresh), cached in memory only,
   and can be rotated by the administrator in Admin → Media service.
   A client-delivered key is inspectable at runtime by any user of the
   browser app — use Klipy's domain/usage restrictions and quotas.

   Without a configured key the picker explains itself gracefully. */

import { state, bus } from './store.js';
import { db, doc, onSnapshot } from './firebase.js';

let config = null;          // { apiKey, enabled, provider, updatedAt }
let configReady = false;
let readyWaiters = [];

/* the credential lives in Firestore at `system_config/klipy` and streams
   to every client in real time — never stored in source files */
let klipyUnsub = null;
function watchKlipyConfig(cb) {
  klipyUnsub?.();
  klipyUnsub = onSnapshot(doc(db, 'system_config', 'klipy'),
    s => cb(s.exists() ? { id: s.id, ...s.data() } : null),
    () => cb(null));
  return klipyUnsub;
}

export function initKlipy() {
  watchKlipyConfig(doc => {
    config = doc && doc.apiKey && doc.enabled !== false ? doc : null;
    state.capabilities.gif = klipyConfigured();
    configReady = true;
    readyWaiters.splice(0).forEach(fn => { try { fn(config); } catch { /* */ } });
    bus.emit('klipy:config', config);
  });
}

export function klipyConfigured() {
  return !!(config && config.apiKey && config.enabled !== false);
}
export function klipyWhenReady(cb) {
  if (configReady) cb(config);
  else readyWaiters.push(cb);
}

const KLIPY_BASE = 'https://api.klipy.com/api/v1';
const GIF_RECENT_KEY = 'geechat.gif.recents';

export function gifRecents(kind = 'gifs') {
  try {
    const all = JSON.parse(localStorage.getItem(GIF_RECENT_KEY)) || {};
    return all[kind] || [];
  } catch { return []; }
}
export function pushGifRecent(gif, kind = 'gifs') {
  if (!gif?.url) return;
  let all = {};
  try { all = JSON.parse(localStorage.getItem(GIF_RECENT_KEY)) || {}; } catch { /* */ }
  const list = (all[kind] || []).filter(g => g.url !== gif.url);
  list.unshift(gif);
  all[kind] = list.slice(0, 12);
  try { localStorage.setItem(GIF_RECENT_KEY, JSON.stringify(all)); } catch { /* ignore */ }
}

async function klipyFetch(path, params = {}) {
  if (!klipyConfigured()) {
    const err = new Error('not-configured');
    err.code = 'not-configured';
    throw err;
  }
  const url = new URL(`${KLIPY_BASE}/${encodeURIComponent(config.apiKey)}${path}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  let res;
  try {
    res = await fetch(url.toString());
  } catch {
    throw new Error('Network error reaching the media service.');
  }
  if (!res.ok) throw new Error(`Media service responded ${res.status}`);
  return res.json();
}

/* Klipy response shapes (verified against the live API):
   lists → { result:true, data:{ data:[ item ] } }
   item  → { id, title, file:{ hd:{gif,webp,jpg,mp4,webm}, md:{…}, sm:{…}, xs:{…} } }
   the gif objects carry { url, width, height }; the jpg is the still frame */
function pickFile(item, kind, format) {
  return item?.file?.[kind]?.[format]?.url || null;
}

function extractGifs(payload) {
  const out = [];
  const seen = new Set();
  const visit = node => {
    if (!node || out.length >= 60) return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (typeof node !== 'object') return;
    if (node.file && typeof node.file === 'object') {
      const gif = pickFile(node, 'md', 'gif') || pickFile(node, 'hd', 'gif');
      const thumb = pickFile(node, 'sm', 'jpg') || pickFile(node, 'md', 'jpg') || pickFile(node, 'hd', 'jpg') || gif;
      const dims = node.file.md?.gif || node.file.hd?.gif || {};
      if (gif && !seen.has(gif)) {
        seen.add(gif);
        out.push({ url: gif, thumb: thumb || gif, w: +dims.width || 200, h: +dims.height || 200 });
      }
      return;
    }
    Object.values(node).forEach(visit);
  };
  visit(payload);
  return out;
}

export async function gifTrending() {
  return extractGifs(await klipyFetch('/gifs/trending', { per_page: '36' }));
}
export async function gifPopular() {
  try {
    return extractGifs(await klipyFetch('/gifs/popular', { per_page: '36' }));
  } catch {
    return gifTrending(); /* older Klipy plans only expose trending */
  }
}
export async function gifSearch(q) {
  return extractGifs(await klipyFetch('/gifs/search', { q, per_page: '36' }));
}
export async function gifCategories() {
  try {
    const raw = await klipyFetch('/gifs/categories');
    const cats = raw?.data?.categories || [];
    return cats.slice(0, 18).map(c => ({
      name: c.category || c.query,
      query: c.query || c.category,   /* used as the search term */
    })).filter(c => c.name);
  } catch { return []; }
}
export async function stickerTrending() {
  return extractGifs(await klipyFetch('/stickers/trending', { per_page: '36' }));
}
export async function stickerSearch(q) {
  return extractGifs(await klipyFetch('/stickers/search', { q, per_page: '36' }));
}

/* ═══════════ Shared media picker panel (GIFs + stickers) ═══════════ */
import { $, $$, esc, icon, renderIcons, debounce } from './ui.js';

export function openMediaPicker(anchor, onPick) {
  const pk = $('#gifPicker');
  pk.classList.remove('hidden');
  if (!klipyConfigured()) {
    pk.innerHTML = `<div class="picker-note">${icon('plug-zap')}
      <div style="font-weight:700;color:var(--text);margin-bottom:4px">GIFs &amp; stickers coming right up</div>
      This service is being configured — an administrator adds the media
      credential once, and trending GIFs, stickers and search appear here
      instantly (no refresh needed).
    </div>`;
    positionPicker(pk, anchor);
    bindCloser(pk, anchor);
    return;
  }

  let tab = 'gifs';
  let category = '';
  let cache = { gifs: [], stickers: [], cats: [] };

  pk.innerHTML = `
    <div class="mp-tabs" role="tablist">
      <button class="mp-tab active" data-tab="gifs" role="tab" aria-selected="true">GIFs</button>
      <button class="mp-tab" data-tab="stickers" role="tab" aria-selected="false">Stickers</button>
      <button class="icon-btn mp-close" data-mp-close aria-label="Close">${icon('x')}</button>
    </div>
    <div class="emoji-search searchbar">${icon('search')}<input id="mpSearch" type="text" placeholder="Search GIFs…" aria-label="Search media"/></div>
    <div class="mp-cats" data-mp-cats></div>
    <div class="gif-grid mp-grid" data-mp-grid aria-live="polite"><div class="skeleton" style="grid-column:1/-1;height:120px"></div></div>`;

  positionPicker(pk, anchor);
  renderIcons(pk);
  bindCloser(pk, anchor, '[data-mp-close]');

  const grid = $('[data-mp-grid]', pk);
  const input = $('#mpSearch', pk);
  const catsBox = $('[data-mp-cats]', pk);

  const show = items => {
    grid.innerHTML = items.length ? items.map((g, i) =>
      `<button class="gif-cell" data-mp-item="${i}" title="Send"><img src="${esc(g.thumb)}" alt="${tab === 'gifs' ? 'GIF' : 'Sticker'} preview" loading="lazy"/></button>`).join('')
      : `<div class="picker-note">${icon('search-x')}<div>Nothing found${input.value ? ' — try another word' : ''}</div></div>`;
    $$('[data-mp-item]', grid).forEach(b => b.onclick = () => {
      const g = items[+b.dataset.mpItem];
      pushGifRecent(g, tab);
      onPick({ ...g, kind: tab });
      pk.classList.add('hidden');
    });
  };

  const loadCats = async () => {
    cache.cats = cache.cats.length ? cache.cats : await gifCategories();
    catsBox.innerHTML = ['Trending', ...cache.cats.map(c => c.name)].slice(0, 12).map((name, i) =>
      `<button class="mp-cat ${(!category && i === 0) || category === name ? 'active' : ''}" data-cat="${esc(name)}">${esc(name)}</button>`).join('');
    $$('[data-cat]', catsBox).forEach(b => b.onclick = () => {
      category = b.dataset.cat === 'Trending' ? '' : (cache.cats.find(c => c.name === b.dataset.cat)?.query || b.dataset.cat);
      input.value = '';
      $$('[data-cat]', catsBox).forEach(x => x.classList.toggle('active', x === b));
      runQuery();
    });
    renderIcons(catsBox);
  };

  const runQuery = async () => {
    const q = input.value.trim();
    grid.innerHTML = `<div class="skeleton" style="grid-column:1/-1;height:120px"></div>`;
    try {
      if (q) {
        show(tab === 'gifs' ? await gifSearch(q) : await stickerSearch(q));
      } else if (category && category !== 'Trending') {
        show(tab === 'gifs' ? await gifSearch(category) : await stickerSearch(category));
      } else {
        show(tab === 'gifs' ? await gifTrending() : await stickerTrending());
      }
    } catch (e) {
      grid.innerHTML = `<div class="picker-note">${icon('plug-zap')}<div>${esc(e.message || 'Media service unavailable right now.')}</div></div>`;
    }
  };

  $$('[data-tab]', pk).forEach(b => b.onclick = () => {
    tab = b.dataset.tab;
    $$('[data-tab]', pk).forEach(x => { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', x === b ? 'true' : 'false'); });
    input.placeholder = tab === 'gifs' ? 'Search GIFs…' : 'Search stickers…';
    category = '';
    const recents = gifRecents(tab);
    if (recents.length && !input.value) show(recents);
    else runQuery();
  });
  input.oninput = debounce(runQuery, 320);

  gifRecents('gifs').length ? show(gifRecents('gifs')) : runQuery();
  loadCats().catch(() => { });
}

function positionPicker(pk, anchor) {
  const r = anchor.getBoundingClientRect();
  const pw = pk.offsetWidth || 320, ph = pk.offsetHeight || 380;
  let x = Math.min(r.left, innerWidth - pw - 12);
  let y = r.top - ph - 8;
  if (y < 10) y = r.bottom + 8;
  if (y + ph > innerHeight - 8) y = Math.max(10, innerHeight - ph - 10);
  pk.style.left = `${Math.max(10, x)}px`;
  pk.style.top = `${y}px`;
}

function bindCloser(pk, anchor, closeSel = null) {
  const closer = e => {
    const hitClose = closeSel && e.target.closest && e.target.closest(closeSel);
    if (hitClose) { pk.classList.add('hidden'); document.removeEventListener('mousedown', closer); return; }
    if (!pk.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) {
      pk.classList.add('hidden');
      document.removeEventListener('mousedown', closer);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', closer), 0);
}
