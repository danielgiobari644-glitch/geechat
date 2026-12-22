/* GeeChat — highlights.js
   The Highlights feed: the best highlights from the community and your
   circle in one scrollable page. From here people can request to chat
   (friend request, or straight into the DM when already connected) and
   follow people — both are real, rule-respecting writes, never faked. */

import { state, bus } from './store.js';
import {
  watchPublicHighlights, watchCircleHighlights, followUser, unfollowUser,
} from './social.js';
import { getUser, sendFriendRequest, openDm } from './database.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, toast, emptyState, timeAgoShort,
} from './ui.js';

let unsubPub = null, unsubCircle = null;
let publicRows = [], circleRows = [];
let loadedOnce = false;
const authors = new Map();        /* uid → profile (public projection) */
const authorPending = new Set();

export function render() {
  teardown(true);
  unsubPub = watchPublicHighlights(rows => { publicRows = rows; loadedOnce = true; paint(); });
  unsubCircle = watchCircleHighlights(rows => { circleRows = rows; loadedOnce = true; paint(); });
  paint();
}

export function teardown(keepCache = false) {
  [unsubPub, unsubCircle].forEach(fn => { try { fn?.(); } catch { /* */ } });
  unsubPub = unsubCircle = null;
  publicRows = []; circleRows = []; loadedOnce = false;
  if (!keepCache) { /* keep the author cache warm across visits */ }
}

/* ── merge public + circle rows into one safe, deduped feed ─────────── */
function feedRows() {
  const me = state.user.uid;
  const friends = new Set((state.friends || []).map(f => f.uid));
  const blocked = new Set(state.blocked || []);
  const byId = new Map();
  [...circleRows, ...publicRows].forEach(h => {
    if (byId.has(h.id)) return;
    if (h.uid !== me) {
      if (blocked.has(h.uid)) return;
      if (!friends.has(h.uid) && h.visibility !== 'everyone') return;
    }
    if (!Array.isArray(h.items) || !h.items.length) return;
    byId.set(h.id, h);
  });
  /* the best first: richest highlights lead, newest wins ties */
  return [...byId.values()].sort((a, b) => {
    const items = (b.items || []).length - (a.items || []).length;
    if (items !== 0) return items;
    return (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0);
  });
}

/* ═══════════════ SCREEN (mid panel, like Moments/Daily) ═══════════════ */
export function paint() {
  const mid = $('#midPanel');
  const rows = feedRows();
  ensureAuthors(rows);

  mid.innerHTML = `
    <div class="mid-head">
      <div class="mid-topline"><h2 class="mid-title">Highlights</h2></div>
      <p class="muted" style="font-size:13px;margin:0">The best highlights from people on GeeChat — follow them or request to chat straight from the feed.</p>
    </div>
    <div class="list-scroll">
      ${rows.length ? `<div class="hl-feed">${rows.map(cardHTML).join('')}</div>` : loadingOrEmpty()}
    </div>`;
  renderIcons(mid);
  bindCards(mid, rows);
}

function loadingOrEmpty() {
  if (!loadedOnce) {
    return `<div class="empty-state"><div class="es-ico">${icon('loader')}</div><h3>Loading highlights…</h3></div>`;
  }
  return emptyState({
    iconName: 'star', title: 'No highlights here yet',
    text: 'Highlights are permanent collections built from Moments. Share moments, archive your favourites, and they can appear in this feed.',
    actions: [{ id: 'gomoments', label: 'Open Moments' }],
  });
}

function cardHTML(h) {
  const a = authors.get(h.uid);
  const isMine = h.uid === state.user.uid;
  const cover = h.coverUrl
    ? `<img src="${esc(h.coverUrl)}" alt="" loading="lazy"/>`
    : `<div class="hl-cover-fallback" style="background:linear-gradient(135deg,#7C3AED,#A855F7)">${icon('star')}${esc(h.title || 'Highlight')}</div>`;
  const items = h.items || [];
  const strip = items.slice(0, 6).map(it => it.thumb
    ? `<img src="${esc(it.thumb)}" alt="" loading="lazy"/>`
    : `<span class="moment-text-prev" style="background:${esc(it.bg || '#7C3AED')}">${esc((it.text || '').slice(0, 18) || '•')}</span>`).join('');
  return `
    <article class="hl-card" data-hlcard="${esc(h.id)}">
      <span class="hl-cover" data-hview="${esc(h.id)}">
        ${cover}
        <span class="hl-count">${icon('images')} ${items.length}</span>
      </span>
      <div class="hl-body">
        <div class="row-split">
          <span class="hl-title ellipsis">${esc(h.title || 'Highlight')}</span>
          ${isMine ? `<span class="hl-mine-tag">${icon('user')} You</span>`
                    : `<span class="chip ${h.visibility === 'everyone' ? 'green' : ''} btn-xs">${h.visibility === 'everyone' ? 'Public' : 'Friends'}</span>`}
        </div>
        <div class="hl-author">
          ${avatarHTML(a || { displayName: h.username || '…', username: h.username }, '')}
          <span class="hl-author-name">
            <b>${esc(a?.displayName || h.username || '…')}</b>
            <small>@${esc(a?.username || h.username || '')}${h.createdAt?.toMillis ? ` · ${timeAgoShort(h.createdAt.toMillis())}` : ''}</small>
          </span>
          ${!isMine ? followBtnHTML(h) : ''}
        </div>
        ${!isMine ? chatBtnHTML(h) : `
        <div class="hl-actions">
          <button class="btn btn-secondary btn-xs" data-hview2="${esc(h.id)}">${icon('play')} View</button>
        </div>`}
        ${strip ? `<div class="hl-strip">${strip}</div>` : ''}
      </div>
    </article>`;
}

function followBtnHTML(h) {
  const uid = h.uid;
  const following = (state.me?.following || []).includes(uid);
  return following
    ? `<button class="hl-following-tag" data-hl-unfollow="${esc(uid)}" title="Unfollow">${icon('check')} Following</button>`
    : `<button class="btn btn-secondary btn-xs" data-hl-follow="${esc(uid)}">${icon('user-plus')} Follow</button>`;
}

function chatBtnHTML(h) {
  const uid = h.uid;
  const isFriend = state.friends.some(f => f.uid === uid);
  const pending = (state.outgoingRequests || []).some(r => r.to === uid);
  if (pending) {
    return `
      <div class="hl-actions">
        <button class="btn btn-secondary btn-xs" disabled title="Waiting for ${esc(h.username || 'them')} to accept">${icon('check')} Request sent</button>
        <button class="btn btn-secondary btn-xs" data-hview="${esc(h.id)}">${icon('play')} View</button>
      </div>`;
  }
  return `
    <div class="hl-actions">
      <button class="btn ${isFriend ? 'btn-secondary' : 'btn-primary'} btn-xs" ${isFriend ? `data-hl-msg="${esc(uid)}"` : `data-hl-chat="${esc(uid)}"`}>
        ${icon('message-circle')} ${isFriend ? 'Message' : 'Request to chat'}
      </button>
      <button class="btn btn-secondary btn-xs" data-hview="${esc(h.id)}">${icon('play')} View</button>
    </div>`;
}

/* resolve author profiles (public projection) then repaint once ready */
function ensureAuthors(rows) {
  let missing = false;
  rows.forEach(h => {
    if (h.uid === state.user.uid || authors.has(h.uid) || authorPending.has(h.uid)) return;
    authorPending.add(h.uid);
    missing = true;
    getUser(h.uid).then(u => {
      authorPending.delete(h.uid);
      if (u) { authors.set(h.uid, u); paint(); }
    }).catch(() => authorPending.delete(h.uid));
  });
  return missing;
}

function bindCards(mid, rows) {
  const byId = id => rows.find(x => x.id === id);
  $$('[data-hview]', mid).forEach(el => el.onclick = () => {
    const h = byId(el.dataset.hview);
    if (h) import('./moments.js').then(m => m.openHighlight(h, authors.get(h.uid) || null));
  });
  $$('[data-hview2]', mid).forEach(el => el.onclick = () => {
    const h = byId(el.dataset.hview2);
    if (h) import('./moments.js').then(m => m.openHighlight(h, authors.get(h.uid) || null));
  });
  $('[data-es-action="gomoments"]', mid)?.addEventListener('click', () => bus.emit('nav:go', 'moments'));

  $$('[data-hl-chat]', mid).forEach(b => b.onclick = async () => {
    const uid = b.dataset.hlChat;
    const author = authors.get(uid);
    if (!author) { toast('Still loading that profile — one moment', 'info', 2200); return; }
    b.disabled = true;
    try {
      const res = await sendFriendRequest(author);
      toast(res.instant
        ? `You can now chat with ${author.displayName}`
        : `Chat request sent to ${author.displayName}`, 'success');
      paint();
    } catch (e) {
      toast(e.message, 'error');
      b.disabled = false;
    }
  });

  $$('[data-hl-msg]', mid).forEach(b => b.onclick = async () => {
    const uid = b.dataset.hlMsg;
    const author = authors.get(uid);
    if (!author) return;
    try {
      const conv = await openDm(uid);
      bus.emit('nav:go', 'chats');
      window.app?.openConversation({ ...conv, peerUid: uid });
    } catch (e) { toast(e.message, 'error'); }
  });
  $$('[data-hl-follow]', mid).forEach(b => b.onclick = async () => {
    const uid = b.dataset.hlFollow;
    const author = authors.get(uid);
    if (!author) { toast('Still loading that profile — one moment', 'info', 2200); return; }
    b.disabled = true;
    try {
      await followUser(author);
      toast(`Following ${author.displayName}`, 'success', 1800);
      paint();
    } catch (e) { toast(e.message, 'error'); b.disabled = false; }
  });

  $$('[data-hl-unfollow]', mid).forEach(b => b.onclick = async () => {
    const uid = b.dataset.hlUnfollow;
    try {
      await unfollowUser(uid);
      const author = authors.get(uid);
      toast(author ? `Unfollowed ${author.displayName}` : 'Unfollowed', 'info', 1800);
      paint();
    } catch (e) { toast(e.message, 'error'); }
  });
}
