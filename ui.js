/* GeeChat — ui.js
   DOM helpers, icons, avatars, time formatting, toasts, modals,
   context menus, lightbox, skeletons and empty states. */

import { state, bus } from './store.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

/* ── Icons (Lucide outline set, rendered inline) ───────────────────── */
export function icon(name, cls = '') {
  return `<span class="${cls}" data-icon="${esc(name)}"></span>`;
}
export function renderIcons(root = document) {
  if (window.lucide?.createIcons) {
    window.lucide.createIcons({ attrs: { 'stroke-width': 2 }, nameAttr: 'data-icon' });
  }
}

/* ── GeeChat logo (green bubble + smiley), inline SVG ──────────────── */
let logoId = 0;
export function logoSVG() {
  const gid = `gc-g${++logoId}`;
  return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <defs><linearGradient id="${gid}" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
      <stop stop-color="#54D99A"/><stop offset="1" stop-color="#168B50"/>
    </linearGradient></defs>
    <rect x="4" y="6" width="56" height="48" rx="22" fill="url(#${gid})"/>
    <path d="M14 50 L14 62 L28 52 Z" fill="#168B50"/>
    <circle cx="24" cy="27" r="3.4" fill="#fff"/>
    <circle cx="40" cy="27" r="3.4" fill="#fff"/>
    <path d="M23 35 Q32 43 41 35" stroke="#fff" stroke-width="3.4" stroke-linecap="round" fill="none"/>
  </svg>`;
}
export function paintLogos(root = document) {
  $$('[data-logo]', root).forEach(el => { el.innerHTML = logoSVG(); });
}

/* ── Avatars ───────────────────────────────────────────────────────── */
const AV_COLORS = [
  ['#31B875', '#168B50'], ['#5a8df2', '#3f6cd9'], ['#f2a15a', '#d96c3f'],
  ['#9a6cf2', '#6d3fd9'], ['#45b06c', '#1d7d47'], ['#f26d8b', '#d93f60'],
  ['#38b6c9', '#1d8ba0'], ['#c9a13d', '#a67c1d'],
];
export function hashHue(str = '') {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return AV_COLORS[h % AV_COLORS.length];
}
export function avatarHTML(p, cls = '', dot = null) {
  if (!p) p = {};
  const name = p.displayName || p.username || '?';
  const initials = name.trim().split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase() || '').join('');
  const [c1, c2] = hashHue(p.username || name);
  const dotHtml = dot ? `<span class="presence-dot"></span>` : '';
  const inner = p.photoURL
    ? `<img src="${esc(p.photoURL)}" alt="" loading="lazy" onerror="this.remove()">`
    : `<span>${esc(initials || '?')}</span>`;
  return `<span class="avatar ${cls}" style="${p.photoURL ? '' : `background:linear-gradient(140deg,${c1},${c2})`}">${inner}${dotHtml}</span>`;
}

/* ── Time formatting ───────────────────────────────────────────────── */
export function fmtTime(ts) {
  if (!ts) return '';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
export function fmtClock(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export function fmtDate(ts) {
  if (!ts) return '—';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleDateString([], { month: 'short', year: 'numeric' });
}
export function fmtBytes(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}
export function listTime(ts) {
  if (!ts) return '';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const yest = new Date(now); yest.setDate(now.getDate() - 1);
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  if (now - d < 6 * 864e5) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
export function dayLabel(ts) {
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Today';
  const yest = new Date(now); yest.setDate(now.getDate() - 1);
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
}
export function lastSeenLabel(u) {
  if (!u) return '';
  if (u.online) return 'Online';
  if (u.lastSeen) {
    const d = u.lastSeen.toDate ? u.lastSeen.toDate() : new Date(u.lastSeen);
    const mins = Math.floor((Date.now() - d.getTime()) / 60000);
    if (mins < 1) return 'last seen just now';
    if (mins < 60) return `last seen ${mins}m ago`;
    if (mins < 1440) return `last seen ${Math.floor(mins / 60)}h ago`;
    return `last seen ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
  }
  return 'Offline';
}

/* ── Toasts ────────────────────────────────────────────────────────── */
export function toast(msg, kind = 'info', ms = 3600, action = null) {
  const wrap = $('#toastWrap');
  const iconName = kind === 'success' ? 'check-circle-2' : kind === 'error' ? 'alert-circle' : 'info';
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `${icon(iconName)}<span class="grow">${esc(msg)}</span>`;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.onclick = () => { action.onClick(); dismiss(); };
    el.appendChild(b);
  }
  wrap.appendChild(el);
  renderIcons(el);
  const dismiss = () => { el.classList.add('leaving'); setTimeout(() => el.remove(), 260); };
  el.addEventListener('click', e => { if (!action) dismiss(); });
  setTimeout(dismiss, ms);
  return dismiss;
}

/* ── Modal ─────────────────────────────────────────────────────────── */
export function openModal({ title, body, foot = '', wide = false, onClose = null, onMount = null }) {
  closeModal();
  const root = $('#modalRoot');
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.innerHTML = `
    <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head"><h3>${esc(title)}</h3><button class="icon-btn" data-close aria-label="Close">${icon('x')}</button></div>
      <div class="modal-body scroll-y">${body}</div>
      ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
    </div>`;
  root.appendChild(back);
  renderIcons(back);
  const close = () => { back.remove(); onClose?.(); };
  back.addEventListener('mousedown', e => { if (e.target === back) close(); });
  $('[data-close]', back).addEventListener('click', close);
  onMount?.(back, close);
  return { el: back, close };
}
export function closeModal() { $('#modalRoot').innerHTML = ''; }

/* ── Confirm dialog ────────────────────────────────────────────────── */
export function confirmDialog({ title, message, okLabel = 'Confirm', danger = false }) {
  return new Promise(resolve => {
    let done = false;
    const m = openModal({
      title,
      body: `<p style="margin:4px 0 6px;color:var(--text-2);font-size:14.5px;line-height:1.55">${esc(message)}</p>`,
      foot: `<button class="btn btn-secondary btn-sm" data-no>Cancel</button>
             <button class="btn btn-sm ${danger ? 'btn-danger' : 'btn-primary'}" data-yes>${esc(okLabel)}</button>`,
      onClose: () => { if (!done) resolve(false); },
    });
    $('[data-no]', m.el).onclick = () => { done = true; resolve(false); m.close(); };
    $('[data-yes]', m.el).onclick = () => { done = true; resolve(true); m.close(); };
  });
}

/* ── Prompt dialog (single input) ──────────────────────────────────── */
export function promptDialog({ title, label, value = '', placeholder = '', okLabel = 'Save', multiline = false }) {
  return new Promise(resolve => {
    let done = false;
    const field = multiline
      ? `<textarea id="pdInput" rows="3" placeholder="${esc(placeholder)}" style="width:100%;border:1px solid var(--border);border-radius:12px;padding:11px 13px;background:var(--surface-2);outline:0;resize:vertical;font:inherit">${esc(value)}</textarea>`
      : `<label class="field" style="background:var(--surface)"><span class="field-ico">${icon('pen-line')}</span><input id="pdInput" value="${esc(value)}" placeholder="${esc(placeholder)}" /></label>`;
    const m = openModal({
      title,
      body: `<label style="display:block;font-size:13px;color:var(--text-2);margin-bottom:8px">${esc(label)}</label>${field}`,
      foot: `<button class="btn btn-secondary btn-sm" data-no>Cancel</button><button class="btn btn-primary btn-sm" data-yes>${esc(okLabel)}</button>`,
      onClose: () => { if (!done) resolve(null); },
    });
    $('[data-no]', m.el).onclick = () => { done = true; resolve(null); m.close(); };
    $('[data-yes]', m.el).onclick = () => {
      const v = $('#pdInput', m.el).value.trim();
      done = true; resolve(v || null); m.close();
    };
    $('#pdInput', m.el).focus();
  });
}

/* ── Context menu ──────────────────────────────────────────────────── */
export function contextMenu(items, anchorEl) {
  closeContextMenu();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu picker';
  menu.innerHTML = `<div class="menu-list">${items.map((it, i) =>
    it === '-' ? '<div class="menu-sep"></div>' :
      `<button class="menu-item ${it.danger ? 'danger' : ''}" data-i="${i}">${icon(it.icon)}<span>${esc(it.label)}</span></button>`
  ).join('')}</div>`;
  document.body.appendChild(menu);
  renderIcons(menu);
  const r = anchorEl.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let x = Math.min(r.left, innerWidth - mw - 10);
  let y = r.bottom + 6;
  if (y + mh > innerHeight - 8) y = Math.max(8, r.top - mh - 6);
  menu.style.left = `${Math.max(8, x)}px`;
  menu.style.top = `${y}px`;
  menu.addEventListener('click', e => {
    const b = e.target.closest('[data-i]');
    if (b) { closeContextMenu(); items[+b.dataset.i].onClick?.(); }
  });
  const closer = e => {
    if (!menu.contains(e.target)) {
      closeContextMenu();
      document.removeEventListener('mousedown', closer);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', closer), 0);
  return menu;
}
export function closeContextMenu() { $$('.ctx-menu').forEach(m => m.remove()); }

/* ── Lightbox ──────────────────────────────────────────────────────── */
export function openLightbox(src, isVideo = false) {
  const lb = $('#lightbox');
  lb.innerHTML = `${isVideo
    ? `<video src="${esc(src)}" controls autoplay playsinline></video>`
    : `<img src="${esc(src)}" alt="Media" />`}<button class="lb-close">${icon('x')}</button>`;
  lb.classList.remove('hidden');
  renderIcons(lb);
  lb.onclick = e => { if (e.target === lb || e.target.closest('.lb-close')) closeLightbox(); };
}
export function closeLightbox() { const lb = $('#lightbox'); lb.classList.add('hidden'); lb.innerHTML = ''; }

/* ── Skeletons / empty states ──────────────────────────────────────── */
export function skeletonList(n = 6) {
  return `<div style="padding:10px">${Array.from({ length: n }, () =>
    `<div class="sk-item"><div class="sk-av skeleton"></div><div class="sk-lines"><div class="sk-l1 skeleton"></div><div class="sk-l2 skeleton"></div></div></div>`
  ).join('')}</div>`;
}
export function emptyState({ iconName, title, text, actions = [] }) {
  return `<div class="empty-state">
    <div class="es-ico">${icon(iconName)}</div>
    <h3>${esc(title)}</h3><p>${esc(text)}</p>
    ${actions.map(a => `<button class="btn btn-primary btn-sm" data-es-action="${esc(a.id)}" style="margin:3px">${esc(a.label)}</button>`).join('')}
  </div>`;
}

/* ── Misc helpers ──────────────────────────────────────────────────── */
export function debounce(fn, ms) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
export function throttle(fn, ms) {
  let last = 0, t;
  return (...a) => {
    const now = Date.now();
    if (now - last >= ms) { last = now; fn(...a); }
    else { clearTimeout(t); t = setTimeout(() => { last = Date.now(); fn(...a); }, ms - (now - last)); }
  };
}
export function timeAgoShort(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / 1440)}d`;
}
/* linkify plain text (URLs only — everything else stays escaped) */
export function linkify(escapedText) {
  return escapedText.replace(/(https?:\/\/[^\s<]+)/g, u =>
    `<a href="${u}" target="_blank" rel="noopener noreferrer">${u.length > 42 ? u.slice(0, 42) + '…' : u}</a>`);
}
bus.on('theme:changed', () => { /* hooks for future theme-aware widgets */ });
