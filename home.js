/* GeeChat — home.js
   The main dashboard (the reference screen): brand header, install
   banner, Moments strip, The Daily Question card, chat list, compose
   FAB and the bottom navigation. Rendered inside the mid panel on every
   screen size; desktop keeps the two-pane layout around it. */

import { state, bus } from './store.js';
import {
  isRecentlyActive, openDm,
} from './database.js';
import { watchCurrentQuestion, isQuestionOpen } from './social.js';
import * as momentsView from './moments.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, toast, listTime,
  emptyState, paintLogos,
} from './ui.js';

let dq = null;
let unsubDQ = null;
let homeQuery = '';

/* install banner visibility (PWA rules live in pwa.js) */
function bannerVisible() {
  return window.__pwaBanner === 'show';
}

export function render() {
  const mid = $('#midPanel');
  const convs = state.convList.filter(c => {
    if (!homeQuery) return true;
    const hay = `${c.peerName || c.name || ''} ${c.peerUsername || ''} ${c.lastMessage?.text || ''}`.toLowerCase();
    return hay.includes(homeQuery.toLowerCase());
  });

  mid.innerHTML = `
    <div class="list-scroll home-feed">

      <!-- ── header row (reference: hamburger, brand, search, bell, avatar) ── -->
      <header class="home-head">
        <button class="home-burger" data-hmenu aria-label="Menu">${icon('menu')}</button>
        <span class="home-brand"><span class="logo-mark sm" data-logo></span><span class="wordmark">Gee<span>Chat</span></span></span>
        <span class="home-head-actions">
          <button class="home-icon" data-hsearch aria-label="Search">${icon('search')}</button>
          <button class="home-icon" data-hbell aria-label="Notifications">${icon('bell')}<span class="home-badge" data-hbell-badge ${state.unread.notifs ? '' : 'hidden'}>${state.unread.notifs || ''}</span></button>
          <button class="home-av" data-hprofile aria-label="Profile">${avatarHTML({ displayName: state.me?.displayName, photoURL: state.me?.photoURL, username: state.me?.username }, '')}</button>
        </span>
      </header>

      ${homeQuery ? `
      <div class="home-searchbar">
        ${icon('search')}
        <input id="homeSearch" placeholder="Search chats and moments…" value="${esc(homeQuery)}"/>
        <button class="icon-btn" data-hsearch-clear>${icon('x')}</button>
      </div>` : ''}

      <!-- ── install banner (green, reference) ── -->
      ${bannerVisible() ? `
      <div class="install-banner" data-install-banner>
        <div class="ib-illo" aria-hidden="true">
          <svg viewBox="0 0 120 120" fill="none">
            <rect x="26" y="14" width="62" height="102" rx="14" fill="#0B3B24" transform="rotate(-8 57 65)"/>
            <rect x="31" y="19" width="52" height="92" rx="10" fill="#0E5A33" transform="rotate(-8 57 65)"/>
            <g transform="rotate(-8 57 65)">
              <circle cx="57" cy="56" r="16" fill="#22C55E"/>
              <path d="M50 47 h9 a8 8 0 0 1 8 8 v4 a8 8 0 0 1 -8 8 h-3 l-6 5 v-5 h-0 a8 8 0 0 1 -8 -8 v-4 a8 8 0 0 1 8 -8 Z" fill="#fff"/>
              <path d="M53 56 h10 M58 51 v10" stroke="#16A34A" stroke-width="3.4" stroke-linecap="round"/>
            </g>
            <path d="M88 30 l3 7 7 3 -7 3 -3 7 -3 -7 -7 -3 7 -3 Z" fill="#4ADE80"/>
            <path d="M18 96 q14 10 34 4" stroke="#4ADE80" stroke-width="4" stroke-linecap="round" fill="none"/>
          </svg>
        </div>
        <div class="ib-body">
          <b>Make GeeChat Yours.</b>
          <small>Install GeeChat on your phone for quicker access and an app-like experience.</small>
          <div class="ib-actions">
            <button class="btn btn-primary btn-sm" data-install-now>Install GeeChat</button>
            <button class="ib-later" data-install-later>Maybe Later</button>
          </div>
        </div>
        <button class="ib-close" data-install-close aria-label="Dismiss">${icon('x')}</button>
      </div>` : ''}

      <!-- ── moments strip ── -->
      <section class="home-section">
        <div class="home-sec-head">
          <h2>${icon('play')} Moments</h2>
          <button class="home-link" data-hmoments>See all ${icon('chevron-right')}</button>
        </div>
        <div id="homeMomentsStrip">${momentsView.stripHTML()}</div>
      </section>

      <!-- ── the daily question ── -->
      <section class="home-section" id="homeDQ"></section>

      <!-- ── chats ── -->
      <section class="home-section">
        <div class="home-sec-head">
          <h2>${icon('message-circle')} Chats</h2>
          <button class="home-link" data-hallchats>All ${icon('chevron-right')}</button>
        </div>
        <div class="home-chats">
          ${convs.length ? convs.slice(0, 12).map(homeConvItem).join('')
      : emptyState({
        iconName: 'message-circle', title: 'No conversations yet',
        text: 'Find someone by username and start chatting.',
        actions: [{ id: 'hdiscover', label: 'Find people' }],
      })}
        </div>
      </section>
      <div style="height:8px"></div>

      <!-- ── floating compose (reference) ── -->
      <button class="home-fab" data-hfab aria-label="New conversation">${icon('plus')}</button>
    </div>`;

  paintLogos(mid);
  renderIcons(mid);
  momentsView.bindStrip(mid);
  paintDQ();
  bindHome(mid);
}

function homeConvItem(c) {
  const uid = state.user.uid;
  const unread = c.unread?.[uid] || 0;
  const isGroup = c.type === 'group';
  const avData = isGroup
    ? { displayName: c.name, photoURL: c.photoURL, username: c.name }
    : { displayName: c.peerName || 'Loading…', photoURL: c.peerPhoto, username: c.peerUsername };
  const lm = c.lastMessage;
  const receipts = !isGroup && lm?.senderId === uid
    ? `<span class="receipts ${((c.readAt?.[(c.participants || []).find(p => p !== uid)] || 0) >= (lm.createdAt || 0)) ? 'read' : ''}">${icon('check-check')}</span>` : '';
  return `<button class="home-chat" data-hconv="${esc(c.id)}">
    ${avatarHTML(avData, '', !isGroup && c.peerOnline)}
    <span class="item-body">
      <span class="item-name">${esc(isGroup ? c.name : c.peerName || 'Loading…')}</span>
      <span class="item-preview ellipsis">${esc(convSub(c))}</span>
    </span>
    <span class="item-side">
      <span class="item-time">${lm?.createdAt ? listTime(lm.createdAt) : ''}</span>
      ${unread ? `<span class="unread-pill">${unread > 99 ? '99+' : unread}</span>` : receipts}
    </span>
  </button>`;
}

function convSub(c) {
  const uid = state.user.uid;
  const lm = c.lastMessage;
  const typingBy = Object.entries(c.typing || {}).find(([u, exp]) => u !== uid && exp > Date.now());
  if (typingBy) return 'Typing…';
  if (!lm) return c.type === 'group' ? `${(c.members || []).length} members` : 'Say hello 👋';
  const who = c.type === 'group' ? `${lm.senderId === uid ? 'You' : (lm.senderName || '').split(' ')[0]}: ` : lm.senderId === uid ? 'You: ' : '';
  return `${who}${previewLabel(lm)}`;
}
function previewLabel(lm) {
  return lm.text || (lm.type === 'image' ? '📷 Photo' : lm.type === 'video' ? '🎬 Video'
    : lm.type === 'audio' ? '🎤 Voice message' : lm.type === 'file' ? '📎 File'
    : lm.type === 'poll' ? '📊 Poll' : lm.type === 'quiz' ? '🧠 Quiz' : '');
}

/* ── daily question card on the dashboard ──────────────────────────── */
function paintDQ() {
  const el = $('#homeDQ');
  if (!el) return;
  if (!dq) {
    el.innerHTML = `
      <div class="dq-card home dq-waiting">
        <div class="dq-bubble"><svg viewBox="0 0 64 64" fill="none"><path d="M10 14 h44 a8 8 0 0 1 8 8 v22 a8 8 0 0 1 -8 8 H30 L16 60 V52 h-6 a8 8 0 0 1 -8 -8 V22 a8 8 0 0 1 8 -8 Z" fill="#fff"/><text x="30" y="42" font-size="34" font-weight="800" fill="#7C3AED" text-anchor="middle" font-family="Inter,sans-serif">?</text></svg></div>
        <div class="dq-body">
          <div class="dq-title">The Daily Question</div>
          <div class="dq-text">The next community question is being prepared — check back soon!</div>
        </div>
      </div>`;
    return;
  }
  const open = isQuestionOpen(dq);
  const answered = dq.answered === true;
  el.innerHTML = `
    <div class="dq-card home" data-dq-go role="button" tabindex="0">
      <div class="dq-bubble"><svg viewBox="0 0 64 64" fill="none"><path d="M10 14 h44 a8 8 0 0 1 8 8 v22 a8 8 0 0 1 -8 8 H30 L16 60 V52 h-6 a8 8 0 0 1 -8 -8 V22 a8 8 0 0 1 8 -8 Z" fill="#fff"/><text x="30" y="42" font-size="34" font-weight="800" fill="#7C3AED" text-anchor="middle" font-family="Inter,sans-serif">?</text><path d="M44 6 l2.2 5 5 2.2 -5 2.2 -2.2 5 -2.2 -5 -5 -2.2 5 -2.2 Z" fill="#F5C33B"/></svg></div>
      <div class="dq-body">
        <div class="dq-title">The Daily Question</div>
        <div class="dq-text">${esc(dq.question)}</div>
        <div class="dq-foot">
          <button class="dq-cta" data-dq-answer>${answered ? `${icon('check')} Answered` : open ? 'Answer Now' : 'See answers'} <span class="dq-arrow">${icon('arrow-right')}</span></button>
          <span class="dq-count">${icon('users')} ${dq.answerCount || 0} answered</span>
        </div>
      </div>
    </div>`;
  renderIcons(el);
  $('[data-dq-go]', el).addEventListener('click', () => bus.emit('nav:go', 'daily'));
}

export function watchQuestion(onChange = () => { }) {
  unsubDQ?.();
  unsubDQ = watchCurrentQuestion(next => {
    const prevId = dq?.id;
    const prevCount = dq?.answerCount || 0;
    dq = next;
    if (typeof next?.answered === 'undefined' && next) next.answered = false;
    paintDQ();
    /* announce a NEW question while the app is open */
    if (next && prevId && prevId !== next.id && isQuestionOpen(next)) onChange(next);
    if (next && (next.answerCount || 0) > prevCount) onChange(next, true);
  });
  return () => { try { unsubDQ?.(); } catch { /* */ } unsubDQ = null; };
}

export function setAnswered(is) {
  if (dq) { dq.answered = is; paintDQ(); }
}

/* ── header actions ────────────────────────────────────────────────── */
function bindHome(mid) {
  $('[data-hmenu]', mid)?.addEventListener('click', e => openDrawer(e.currentTarget));
  $('[data-hsearch]', mid)?.addEventListener('click', () => {
    homeQuery = homeQuery || ' ';
    render();
    $('#homeSearch')?.focus();
  });
  $('[data-hsearch-clear]', mid)?.addEventListener('click', () => { homeQuery = ''; render(); });
  const inp = $('#homeSearch', mid);
  if (inp) {
    let t;
    inp.oninput = e => {
      clearTimeout(t);
      t = setTimeout(() => { homeQuery = e.target.value.trim(); render(); }, 220);
    };
  }
  $('[data-hbell]', mid)?.addEventListener('click', () => bus.emit('nav:go', 'notifications'));
  $('[data-hprofile]', mid)?.addEventListener('click', () => bus.emit('nav:go', 'profile'));
  $('[data-hmoments]', mid)?.addEventListener('click', () => bus.emit('nav:go', 'moments'));
  $('[data-hallchats]', mid)?.addEventListener('click', () => bus.emit('nav:go', 'chats'));
  $('[data-hfab]', mid)?.addEventListener('click', () => import('./compose.js').then(m => m.composeDialog()));
  $('[data-es-action="hdiscover"]', mid)?.addEventListener('click', () => bus.emit('nav:go', 'discover'));
  $$('[data-hconv]', mid).forEach(b => b.onclick = () => {
    const conv = state.convList.find(c => c.id === b.dataset.hconv);
    if (conv) window.app.openConversation(conv);
  });

  /* install banner buttons → pwa.js */
  $('[data-install-now]', mid)?.addEventListener('click', () => import('./pwa.js').then(m => m.installNow()));
  $('[data-install-later]', mid)?.addEventListener('click', () => import('./pwa.js').then(m => m.dismissBanner()));
  $('[data-install-close]', mid)?.addEventListener('click', () => import('./pwa.js').then(m => m.dismissBanner()));
}

/* ── the drawer (opaque, closeable mobile sidebar with blurred scrim) ─ */
let drawerKeyHandler = null;

export function closeDrawer() {
  const el = $('#mobileDrawer');
  if (!el) return;
  el.classList.remove('open');
  el.setAttribute('aria-hidden', 'true');
  if (drawerKeyHandler) {
    window.removeEventListener('keydown', drawerKeyHandler);
    drawerKeyHandler = null;
  }
  setTimeout(() => {
    if (!el.classList.contains('open')) el.classList.add('hidden');
  }, 260);
}
bus.on('drawer:close', closeDrawer);

function openDrawer() {
  let el = $('#mobileDrawer');
  if (!el) {
    el = document.createElement('div');
    el.id = 'mobileDrawer';
    el.className = 'mobile-drawer hidden';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
  }

  const unreadChats = state.unread?.chats || 0;
  const unreadNotifs = state.notifs?.filter(n => !n.read).length || 0;
  const friendReqs = state.friendRequests?.length || 0;
  const groupInvs = state.groupInvites?.filter(i => i.kind === 'invite').length || 0;
  const themePref = localStorage.getItem('geechat.theme') || 'auto';

  const navItems = [
    { view: 'home', icon: 'house', label: 'Home' },
    { view: 'chats', icon: 'message-circle', label: 'Chats', badge: unreadChats },
    { view: 'discover', icon: 'compass', label: 'Discover' },
    { view: 'highlights', icon: 'star', label: 'Highlights' },
    { view: 'moments', icon: 'play', label: 'Moments' },
    { view: 'daily', icon: 'trophy', label: 'Daily Question' },
    { view: 'friends', icon: 'users', label: 'Friends', badge: friendReqs },
    { view: 'groups', icon: 'users-round', label: 'Groups', badge: groupInvs },
    { view: 'notifications', icon: 'bell', label: 'Notifications', badge: unreadNotifs, red: true },
    { view: 'profile', icon: 'circle-user', label: 'Profile' },
    ...(state.isAdmin ? [{ view: 'admin', icon: 'shield-check', label: 'Admin' }] : []),
    { view: 'settings', icon: 'settings', label: 'Settings' },
  ];

  el.innerHTML = `
    <div class="drawer-backdrop" data-drawer-close></div>
    <aside class="drawer-panel" role="dialog" aria-modal="true" aria-label="Navigation menu">
      <div class="drawer-head">
        <div class="drawer-user">
          ${avatarHTML({ displayName: state.me?.displayName, photoURL: state.me?.photoURL, username: state.me?.username }, 'sm')}
          <div class="drawer-user-meta">
            <b class="ellipsis">${esc(state.me?.displayName || 'GeeChat member')}</b>
            <small class="ellipsis">@${esc(state.me?.username || '')}</small>
          </div>
        </div>
        <button class="icon-btn drawer-close-btn" data-drawer-close aria-label="Close menu">${icon('x')}</button>
      </div>
      <nav class="drawer-nav scroll-y" aria-label="Sidebar links">
        ${navItems.map(it => `
          <button class="drawer-item ${state.view === it.view ? 'active' : ''}" data-drawer-go="${it.view}">
            <span class="drawer-ico">${icon(it.icon)}</span>
            <span class="drawer-label">${esc(it.label)}</span>
            ${it.badge ? `<span class="rail-badge ${it.red ? 'red' : ''}">${it.badge > 99 ? '99+' : it.badge}</span>` : ''}
          </button>`).join('')}
      </nav>
      <div class="drawer-foot">
        <button class="drawer-item" data-drawer-tour>
          <span class="drawer-ico">${icon('compass')}</span>
          <span class="drawer-label">Take the tour</span>
        </button>
        <button class="drawer-item" data-drawer-theme>
          <span class="drawer-ico">${icon(themePref === 'dark' ? 'moon' : themePref === 'light' ? 'sun' : 'monitor')}</span>
          <span class="drawer-label">Theme: ${esc(themePref)}</span>
        </button>
        <button class="drawer-item drawer-signout" data-drawer-signout>
          <span class="drawer-ico">${icon('log-out')}</span>
          <span class="drawer-label">Sign out</span>
        </button>
      </div>
    </aside>`;

  renderIcons(el);
  el.classList.remove('hidden');
  el.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => el.classList.add('open'));

  $$('[data-drawer-close]', el).forEach(b => b.onclick = closeDrawer);
  $$('[data-drawer-go]', el).forEach(b => b.onclick = () => {
    const view = b.dataset.drawerGo;
    closeDrawer();
    bus.emit('nav:go', view);
  });
  $('[data-drawer-tour]', el)?.addEventListener('click', () => {
    closeDrawer();
    import('./tutorial.js').then(m => m.start());
  });
  $('[data-drawer-theme]', el)?.addEventListener('click', () => {
    const order = ['auto', 'light', 'dark'];
    const cur = localStorage.getItem('geechat.theme') || 'auto';
    const next = order[(order.indexOf(cur) + 1) % 3];
    bus.emit('theme:set', next);
    import('./database.js').then(({ saveSettings }) => saveSettings({ theme: next }).catch(() => {}));
    const lbl = $('[data-drawer-theme] .drawer-label', el);
    if (lbl) lbl.textContent = `Theme: ${next}`;
    toast(next === 'auto' ? 'Theme: automatic' : `Theme: ${next}`, 'info', 1500);
  });
  $('[data-drawer-signout]', el)?.addEventListener('click', async () => {
    closeDrawer();
    const { confirmDialog } = await import('./ui.js');
    if (await confirmDialog({ title: 'Sign out', message: 'Sign out of GeeChat on this device?', okLabel: 'Sign out' })) {
      const { auth, signOut } = await import('./firebase.js');
      await signOut(auth);
    }
  });

  if (drawerKeyHandler) window.removeEventListener('keydown', drawerKeyHandler);
  drawerKeyHandler = e => { if (e.key === 'Escape') closeDrawer(); };
  window.addEventListener('keydown', drawerKeyHandler);
}

export function teardown() {
  try { unsubDQ?.(); } catch { /* */ }
  unsubDQ = null;
}

/* compose FAB — new conversation by username (same flow as the chats view) */
export async function composeNew() {
  const { composeDialog } = await import('./compose.js');
  composeDialog();
}
