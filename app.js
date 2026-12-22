/* GeeChat — app.js
   Application bootstrap: theme engine, routing, realtime watchers,
   the chats view, discover view, navigation, PWA install & updates. */

import {
  state, bus, teardownListeners,
} from './store.js';
import {
  auth, db, onAuthStateChanged, signOut,
  doc, getDoc, collection,
} from './firebase.js';
import {
  ensureUserDoc, watchMe, watchSettings, saveSettings, watchBlocks,
  watchFriends, watchIncomingRequests, watchOutgoingRequests,
  watchMyDms, watchMyGroups, watchGroupInvitations, watchNotifications,
  startPresence, stopPresence, isRecentlyActive, getUser, getUserByUsername, openDm,
} from './database.js';
import { initAuthScreen, authErrorMessage, isRegistering } from './auth.js';
import * as chat from './chat.js';
import * as friendsView from './friends.js';
import * as groupsView from './groups.js';
import * as notificationsView from './notifications.js';
import * as profileView from './profile.js';
import * as settingsView from './settings.js';
import * as adminView from './admin.js';
import { playChime } from './notifications.js';
import { requestToJoinGroup, joinPublicGroup } from './database.js';
import { initKlipy } from './klipy.js';
import { watchGameInvitations, syncMyStats, BUILT_IN_GAMES } from './gamesdb.js';
import { openHub, closeHub } from './games.js';
import { openRoom, teardownGame } from './gameplay.js';
import {
  $, $$, esc, icon, renderIcons, paintLogos, avatarHTML, toast, listTime,
  emptyState, skeletonList, openModal, closeModal, contextMenu,
  confirmDialog, debounce,
} from './ui.js';

const VERSION = '2.0.9';

/* Stale-bundle guard. Two independent freshness probes:
   1. GEECHAT_BUILD — inlined in index.html (always revalidated on navigate)
   2. version.json  — fetched with cache: 'no-store', catches hosts that
      cache index.html itself
   On a mismatch: purge caches + unregister old workers + reload, up to
   4 attempts (bounded — no infinite loops), then ask for a hard refresh. */
(function () {
  const GUARD_KEY = 'geechat.reloadCount';
  let cleaning = false;
  async function cleanAndReload() {
    if (cleaning) return;
    cleaning = true;
    try {
      if (window.caches) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
      const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
      await Promise.all(regs.map(r => r.unregister()));
    } catch { /* best effort — reload regardless */ }
    location.reload();
  }
  function staleCheck(source, deployed) {
    const count = Number(sessionStorage.getItem(GUARD_KEY) || 0);
    if (count >= 4) {
      console.error(`[GeeChat] build mismatch persists (running ${VERSION}, ${source} says ${deployed}) — do a hard refresh: Ctrl+Shift+R`);
      return;
    }
    console.warn(`[GeeChat] ${source} reports build ${deployed}, running ${VERSION} — reloading (attempt ${count + 1}/4)`);
    sessionStorage.setItem(GUARD_KEY, String(count + 1));
    cleanAndReload();
  }
  const marker = String(window.GEECHAT_BUILD || '');
  if (marker && marker !== VERSION) { staleCheck('index.html', marker); return; }
  /* counter is ONLY cleared when version.json agrees (or is unreachable) —
     a marker match alone must not reset a pending mismatch count */
  fetch('version.json', { cache: 'no-store' })
    .then(r => r.ok ? r.json() : null)
    .then(j => {
      const live = String(j?.version || '');
      if (live && live !== VERSION) { staleCheck('version.json', live); return; }
      sessionStorage.removeItem(GUARD_KEY);
    })
    .catch(() => sessionStorage.removeItem(GUARD_KEY)); /* offline: nothing to compare */
})();
console.info(`%cGeeChat ${VERSION}`, 'background:#31B875;color:#fff;padding:2px 8px;border-radius:3px;font-weight:bold');

/* ═══════════ THEME ENGINE ═══════════ */
function computeAuto() {
  const h = new Date().getHours();
  return (h >= 6 && h < 18) ? 'light' : 'dark';
}
function themePref() { return localStorage.getItem('geechat.theme') || 'auto'; }
function applyTheme(pref, { persist = false } = {}) {
  if (persist) localStorage.setItem('geechat.theme', pref);
  const theme = pref === 'auto' ? computeAuto() : pref;
  document.documentElement.setAttribute('data-theme', theme);
  const meta = $$('meta[name="theme-color"]');
  const color = theme === 'light' ? '#F5F8F6' : '#091525';
  if (meta.length >= 2) {
    meta[0].setAttribute('content', theme === 'light' ? '#F5F8F6' : '#091525');
    meta[1].setAttribute('content', theme === 'light' ? '#F5F8F6' : '#091525');
  }
  $('#railTheme')?.setAttribute('data-mode', pref);
  if (!pref || pref === 'auto') {
    /* re-evaluate periodically while in auto mode */
    clearInterval(autoTimer);
    if (pref === 'auto') autoTimer = setInterval(() => {
      if (computeAuto() !== document.documentElement.getAttribute('data-theme')) applyTheme('auto');
    }, 60000);
  } else clearInterval(autoTimer);
}
let autoTimer = null;
setInterval(() => { /* hourly clock rollover for auto theme */ }, 3600e3);
bus.on('theme:set', pref => applyTheme(pref, { persist: true }));

/* ═══════════ USERS CACHE ═══════════ */
const usersCache = new Map();
async function userById(uid) {
  if (usersCache.has(uid)) return usersCache.get(uid);
  const u = await getUser(uid);
  if (u) usersCache.set(uid, u);
  return u;
}

/* ═══════════ BOOT ═══════════ */
let booted = false;
let authHandlersBound = false;

onAuthStateChanged(auth, async user => {
  if (user) {
    if (isRegistering()) {
      /* boot once the registration flow finishes its writes */
      const wait = () => {
        if (isRegistering()) return setTimeout(wait, 200);
        bootUser(user);
      };
      wait();
      return;
    }
    bootUser(user);
  } else {
    state.user = null;
    booted = false;
    stopPresence();
    teardownListeners();
    chat.teardownChat();
    teardownAppWatchers();
    closeHub();
    teardownGame();
    $('#appShell').classList.add('hidden');
    $('#authScreen').classList.remove('hidden');
    paintLogos($('#authScreen'));
    renderIcons($('#authScreen'));
  }
});

function bootUser(user) {
  ensureUserDoc(user)
    .catch(e => toast(authErrorMessage(e?.code), 'error'))
    .finally(() => {
      state.user = user;
      startApp();
    });
}

const appUnsubs = [];
function teardownAppWatchers() {
  appUnsubs.forEach(fn => { try { fn(); } catch { /* */ } });
  appUnsubs.length = 0;
  state.friends = []; state.groups = []; state.convList = [];
  state.notifs = []; state.friendRequests = []; state.outgoingRequests = [];
  state.groupInvites = []; state.blocked = [];
  usersCache.clear();
}

async function startApp() {
  if (!authHandlersBound) { bindRail(); bindGlobalEvents(); authHandlersBound = true; }
  applyTheme(themePref());

  /* profile + settings watchers */
  appUnsubs.push(watchMe(state.user.uid, me => {
    state.me = me;
    if (me) usersCache.set(me.uid, { ...me, photoURL: me.photoURL || '' });
    if (state.view === 'profile' || state.view === 'settings') renderCurrent();
    updateHeaderBits();
  }));
  appUnsubs.push(watchSettings(state.user.uid, s => {
    state.settings = s;
    if (s?.theme && !localStorage.getItem('geechat.theme')) {
      localStorage.setItem('geechat.theme', s.theme);
      applyTheme(s.theme);
    }
  }));
  appUnsubs.push(watchBlocks(state.user.uid, list => {
    state.blocked = list;
    if (state.view === 'settings' && settingsView.section === 'blocked') renderCurrent();
  }));
  appUnsubs.push(watchFriends(friends => {
    state.friends = friends;
    friends.forEach(f => usersCache.set(f.uid, f));
    renderCurrent();
    updateBadges();
  }));
  appUnsubs.push(watchIncomingRequests(reqs => {
    state.friendRequests = reqs;
    renderCurrent();
    updateBadges();
  }));
  appUnsubs.push(watchOutgoingRequests(reqs => { state.outgoingRequests = reqs; renderCurrent(); }));
  appUnsubs.push(watchGroupInvitations(invs => {
    state.groupInvites = invs;
    renderCurrent();
    updateBadges();
  }));
  appUnsubs.push(watchNotifications(list => {
    const prevIds = new Set((state.notifs || []).map(n => n.id));
    const fresh = list.filter(n => !n.read && !prevIds.has(n.id));
    state.notifs = list;
    state.unread.notifs = list.filter(n => !n.read).length;
    if (fresh.length && booted) {
      const n = fresh[0];
      const kind = n.type?.startsWith('friend') ? 'friendRequests'
        : n.type?.startsWith('group') ? 'groups' : 'messages';
      if (state.settings?.notif?.[kind] !== false) {
        playChime();
        toast(`${n.title}: ${n.body}`, 'info', 5000, {
          label: 'View', onClick: () => { bus.emit('nav:go', 'notifications'); notificationsView.render(); },
        });
      }
    }
    renderCurrent();
    updateBadges();
  }));
  appUnsubs.push(watchMyDms(dms => {
    state._dms = dms;
    reconcileConvList();
  }));
  appUnsubs.push(watchMyGroups(groups => {
    state._groupsLive = groups;
    state.groups = groups;
    groupsView.refreshSelected();
    reconcileConvList();
  }));
  /* game invitations: live toasts so a friend's challenge is one tap away */
  appUnsubs.push(watchGameInvitations(invs => {
    const fresh = invs.filter(i => !(state.gameInvites || []).some(x => x.id === i.id));
    state.gameInvites = invs;
    if (fresh.length && booted) {
      const inv = fresh[0];
      toast(`${inv.fromName} challenges you to ${BUILT_IN_GAMES.find(g => g.id === inv.game)?.title || inv.game}!`, 'info', 8000, {
        label: 'Play', onClick: () => {
          import('./gamesdb.js').then(({ respondGameInvitation }) => respondGameInvitation(inv, true))
            .then(room => { if (room) openRoom(room.id, inv.game); });
        },
      });
    }
  }));
  initKlipy();
  adminView.initAdmin();
  /* keep the public gaming-stats snapshot fresh (profile cards, rankings) */
  setTimeout(() => syncMyStats().catch(() => { }), 4000);
  startPresence();

  /* show shell */
  $('#authScreen').classList.add('hidden');
  $('#appShell').classList.remove('hidden');
  booted = true;
  state.view = 'chats';
  renderAll();
  paintLogos(document);
  renderIcons(document);

  /* deep links from shared invitations: #game=<gameId>&room=<roomId> */
  checkGameDeepLink();
}

function checkGameDeepLink() {
  try {
    const m = location.hash.match(/game=([\w-]+)&room=([\w]+)/);
    if (!m) return;
    const [, gameId, roomId] = m;
    history.replaceState(null, '', location.pathname + location.search);
    toast('Joining your friend\'s game…', 'info', 2600);
    openRoom(roomId, gameId);
  } catch { /* bad links are ignored */ }
}

/* ═══════════ CONVERSATION LIST ═══════════ */
async function reconcileConvList() {
  const dms = state._dms || [];
  /* resolve peer profiles (cached) */
  await Promise.all(dms.map(async c => {
    const peerUid = (c.participants || []).find(p => p !== state.user.uid);
    if (!peerUid) return;
    const u = await userById(peerUid);
    if (u) {
      c.peerName = u.displayName;
      c.peerUsername = u.username;
      c.peerPhoto = u.photoURL || '';
      c.peerOnline = u.online && isRecentlyActive(u) && u.settings?.showOnline !== false;
    }
  }));
  const all = [...dms, ...(state._groupsLive || [])];
  all.sort((a, b) => {
    const ta = a.lastMessage?.createdAt || a.updatedAt?.toMillis?.() || 0;
    const tb = b.lastMessage?.createdAt || b.updatedAt?.toMillis?.() || 0;
    return tb - ta;
  });
  state.convList = all;
  state.unread.chats = all.reduce((n, c) => n + (c.unread?.[state.user.uid] || 0), 0);
  if (state.view === 'chats') renderMid();
  updateBadges();
}

function convSubtitle(c) {
  const uid = state.user.uid;
  if (c.type === 'group') {
    const lm = c.lastMessage;
    const typingBy = Object.entries(c.typing || {}).find(([u, exp]) => u !== uid && exp > Date.now());
    if (typingBy) return `<span class="typing-row">Typing…</span>`;
    if (!lm) return `${(c.members || []).length} members`;
    const who = lm.senderId === uid ? 'You' : (lm.senderName || '').split(' ')[0];
    return `<span>${esc(who)}: ${esc(previewText(lm))}</span>`;
  }
  const peerTyping = Object.entries(c.typing || {}).find(([u, exp]) => u !== uid && exp > Date.now());
  if (peerTyping) return `<span class="typing-row">Typing…</span>`;
  const lm = c.lastMessage;
  if (!lm) return `<span>New conversation</span>`;
  const who = lm.senderId === uid ? 'You: ' : '';
  return `<span>${who}${esc(previewText(lm))}</span>`;
}
function previewText(lm) {
  return lm.text || (lm.type === 'image' ? '📷 Photo' : lm.type === 'video' ? '🎬 Video'
    : lm.type === 'audio' ? '🎤 Voice message' : lm.type === 'file' ? '📎 File'
    : lm.type === 'poll' ? 'Poll' : lm.type === 'quiz' ? 'Quiz' : '');
}

/* ═══════════ CHATS VIEW ═══════════ */
let chatQuery = '';
let chatFilter = 'all';

function renderChatsMid() {
  const mid = $('#midPanel');
  const convs = state.convList.filter(c => {
    if (chatFilter === 'direct' && c.type !== 'dm') return false;
    if (chatFilter === 'groups' && c.type !== 'group') return false;
    if (chatQuery) {
      const hay = `${c.peerName || c.name || ''} ${c.peerUsername || ''} ${c.lastMessage?.text || ''}`.toLowerCase();
      return hay.includes(chatQuery.toLowerCase());
    }
    return true;
  });

  mid.innerHTML = `
    <div class="mid-head">
      <div class="searchbar-row" style="display:flex;gap:8px">
        <div class="searchbar grow">
          ${icon('search')}
          <input type="text" id="chatSearch" placeholder="Search chats…" value="${esc(chatQuery)}"/>
        </div>
        <button class="icon-btn" data-avatar-menu title="Account" style="background:var(--pale);border:1px solid var(--glass-border)">
          ${avatarHTML({ displayName: state.me?.displayName, photoURL: state.me?.photoURL, username: state.me?.username }, 'xs')}
        </button>
        <button class="icon-btn" data-compose title="New conversation" style="background:var(--pale);color:var(--primary)">${icon('square-pen')}</button>
      </div>
      <div class="filter-row" style="padding:0">
        <button class="chip ${chatFilter === 'all' ? 'active' : ''}" data-filter="all">All <span class="n">${state.convList.length}</span></button>
        <button class="chip ${chatFilter === 'direct' ? 'active' : ''}" data-filter="direct">Direct <span class="n">${state.convList.filter(c => c.type === 'dm').length}</span></button>
        <button class="chip ${chatFilter === 'groups' ? 'active' : ''}" data-filter="groups">Groups <span class="n">${state.convList.filter(c => c.type === 'group').length}</span></button>
      </div>
    </div>
    <div class="list-scroll" id="convList">
      ${convs.length ? convs.map(convItem).join('')
      : (chatQuery ? emptyState({ iconName: 'search-x', title: 'No results', text: `Nothing matches “${chatQuery}”.` })
        : emptyState({
          iconName: 'message-circle', title: 'No conversations yet',
          text: 'Find someone by username and start a conversation.',
          actions: [{ id: 'discover', label: 'Find people' }],
        }))}
    </div>`;
  renderIcons(mid);
  bindChatsMid(mid);
}

function convItem(c) {
  const uid = state.user.uid;
  const unread = c.unread?.[uid] || 0;
  const isGroup = c.type === 'group';
  const avData = isGroup
    ? { displayName: c.name, photoURL: c.photoURL, username: c.name }
    : { displayName: c.peerName || 'Loading…', photoURL: c.peerPhoto, username: c.peerUsername };
  const lm = c.lastMessage;
  const receipts = !isGroup && lm?.senderId === uid
    ? `<span class="receipts ${((c.readAt?.[(c.participants || []).find(p => p !== uid)] || 0) >= (lm.createdAt || 0)) ? 'read' : ''}">${icon('check-check')}</span>` : '';
  return `<button class="item" data-conv="${esc(c.id)}" data-type="${c.type}">
    ${avatarHTML(avData, '', !isGroup && c.peerOnline)}
    <span class="item-body">
      <span class="item-name">${esc(isGroup ? c.name : c.peerName || 'Loading…')}</span>
      <span class="item-preview ellipsis">${convSubtitle(c)}</span>
    </span>
    <span class="item-side">
      <span class="item-time">${lm?.createdAt ? listTime(lm.createdAt) : ''}</span>
      ${unread ? `<span class="unread-pill">${unread > 99 ? '99+' : unread}</span>` : receipts}
    </span>
  </button>`;
}

function bindChatsMid(mid) {
  const search = $('#chatSearch', mid);
  search.oninput = debounce(e => { chatQuery = e.target.value; renderChatsMid(); }, 160);
  $$('[data-filter]', mid).forEach(b => b.onclick = () => { chatFilter = b.dataset.filter; renderChatsMid(); });
  $('[data-compose]', mid).onclick = composeDialog;
  $$('[data-conv]', mid).forEach(b => b.onclick = () => {
    const conv = state.convList.find(c => c.id === b.dataset.conv);
    if (conv) openConversation(conv);
  });
  $('[data-es-action="discover"]', mid)?.addEventListener('click', () => go('discover'));
}

async function openConversation(conv) {
  bus.emit('nav:go', 'chats');
  chatFilter = 'all';
  await chat.setActiveConversation(conv);
  renderMid();
  /* mark read */
  const uid = state.user.uid;
  if (conv.unread?.[uid]) {
    const { markConvRead } = await import('./database.js');
    markConvRead(conv.id, conv).catch(() => {});
    conv.unread[uid] = 0;
    state.unread.chats = state.convList.reduce((n, c) => n + (c.unread?.[uid] || 0), 0);
    updateBadges();
  }
}

async function openConversationById(id) {
  const known = state.convList.find(c => c.id === id);
  if (known) return openConversation(known);
  try {
    const s = await getDoc(doc(db, 'conversations', id));
    if (!s.exists()) { toast('Conversation not found', 'error'); return; }
    const data = { id: s.id, ...s.data() };
    if (data.type === 'dm') {
      const peerUid = (data.participants || []).find(p => p !== state.user.uid);
      if (peerUid) { await userById(peerUid); await openDm(peerUid); return openConversation({ ...data, peerUid }); }
    }
    openConversation(data);
  } catch (e) { toast('Can\'t open that conversation', 'error'); }
}

/* compose: start a new conversation */
function composeDialog() {
  const m = openModal({
    title: 'New conversation',
    body: `
      <label class="field" style="background:var(--surface)">
        <span class="field-ico">${icon('at-sign')}</span>
        <input id="cmpUser" placeholder="Message someone by username…" spellcheck="false" autocomplete="off"/>
      </label>
      <div id="cmpResult"></div>
      <div style="font-size:12.5px;font-weight:700;color:var(--text-2);margin:14px 0 6px">YOUR FRIENDS</div>
      <div id="cmpFriends">${state.friends.length
      ? state.friends.map(f => `
          <button class="item" data-fuid="${esc(f.uid)}">
            ${avatarHTML(f, 'sm', f.online && isRecentlyActive(f) && f.settings?.showOnline !== false)}
            <span class="item-body"><span class="item-name">${esc(f.displayName)}</span><span class="item-preview">@${esc(f.username)}</span></span>
          </button>`).join('')
      : `<p class="muted" style="font-size:13.5px;margin:4px 0">No friends yet — search a username above or add friends from Discover.</p>`}</div>`,
  });
  const input = $('#cmpUser', m.el);
  let found = null;
  input.oninput = debounce(async () => {
    const box = $('#cmpResult', m.el);
    const u = input.value.trim().toLowerCase().replace(/^@/, '');
    found = null;
    if (!u) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="skeleton" style="height:56px;border-radius:14px"></div>`;
    try { found = await getUserByUsername(u); } catch { found = null; }
    if (!found) { box.innerHTML = ''; return; }
    if (found.uid === state.user.uid || (state.blocked || []).includes(found.uid)) { box.innerHTML = ''; return; }
    box.innerHTML = `<button class="item" data-found>${avatarHTML(found, 'sm', found.online && isRecentlyActive(found))}
      <span class="item-body"><span class="item-name">${esc(found.displayName)}</span><span class="item-preview">@${esc(found.username)}${state.friends.some(f => f.uid === found.uid) ? '' : ' · not in friends yet'}</span></span></button>`;
    $('[data-found]', box).onclick = () => startDmWith(found);
    renderIcons(box);
  }, 300);
  $$('[data-fuid]', m.el).forEach(b => b.onclick = () => {
    const f = state.friends.find(x => x.uid === b.dataset.fuid);
    if (f) startDmWith(f);
  });
  async function startDmWith(profile) {
    m.close();
    const conv = await openDm(profile.uid);
    openConversation({ ...conv, peerUid: profile.uid });
  }
}

/* ═══════════ DISCOVER VIEW ═══════════ */
let discoverQuery = '';
let discoverResults = [];
let discoverGroups = [];
let discoverSel = null; // {kind:'user'|'group', data}

async function renderDiscoverMid() {
  const mid = $('#midPanel');
  mid.innerHTML = `
    <div class="mid-head">
      <div class="mid-topline"><h2 class="mid-title">Discover</h2></div>
      <div class="searchbar">
        ${icon('search')}
        <input type="text" id="discSearch" placeholder="Search by username…" value="${esc(discoverQuery)}"/>
      </div>
    </div>
    <div class="list-scroll" id="discList">
      <div style="font-size:12px;font-weight:700;color:var(--text-2);padding:8px 12px 4px">PEOPLE</div>
      <div id="discPeople">${skeletonList(3)}</div>
      <div style="font-size:12px;font-weight:700;color:var(--text-2);padding:14px 12px 4px">PUBLIC GROUPS</div>
      <div id="discGroups">${skeletonList(2)}</div>
    </div>`;
  renderIcons(mid);
  const input = $('#discSearch', mid);
  input.oninput = debounce(async () => {
    discoverQuery = input.value;
    await runDiscoverSearch();
  }, 300);
  await runDiscoverSearch();
}

async function runDiscoverSearch() {
  const { searchUsernames, discoverableGroups } = await import('./database.js');
  const peopleBox = $('#discPeople');
  const groupBox = $('#discGroups');
  try {
    discoverResults = discoverQuery.trim() ? await searchUsernames(discoverQuery) : state.friends;
    discoverGroups = await discoverableGroups();
  } catch (e) {
    const friendly = /permission/i.test(e.message || '') || e.code === 'permission-denied';
    peopleBox.innerHTML = `<div class="picker-note">${icon('wifi-off')}<div>${friendly
      ? 'Search is warming up — your connection to the directory was blocked. Sign out and back in once, then try again.'
      : `Couldn't search right now. ${esc(e.message || '')}`}</div></div>`;
    groupBox.innerHTML = '';
    renderIcons(peopleBox);
    return;
  }
  peopleBox.innerHTML = discoverResults.length ? discoverResults.map(u => `
    <button class="item" data-duser="${esc(u.uid)}">
      ${avatarHTML(u, '', u.online && isRecentlyActive(u) && u.settings?.showOnline !== false)}
      <span class="item-body">
        <span class="item-name">${esc(u.displayName)}${state.friends.some(f => f.uid === u.uid) ? '' : ''}</span>
        <span class="item-preview">@${esc(u.username)}${u.bio ? ` · ${esc(u.bio.slice(0, 34))}` : ''}</span>
      </span>
      ${state.friends.some(f => f.uid === u.uid) ? '<span class="member-role">Friend</span>' : ''}
    </button>`).join('')
    : `<div class="empty-state" style="padding:18px"><p style="margin:0">No ${discoverQuery ? 'results' : 'suggestions'} — type a username to find people.</p></div>`;
  groupBox.innerHTML = discoverGroups.length ? discoverGroups.map(g => `
    <button class="item" data-dgroup="${esc(g.id)}">
      ${avatarHTML({ displayName: g.name, photoURL: g.photoURL, username: g.name }, '')}
      <span class="item-body">
        <span class="item-name">${esc(g.name)}</span>
        <span class="item-preview">${(g.members || []).length} members${g.description ? ` · ${esc(g.description.slice(0, 30))}` : ''}</span>
      </span>
    </button>`).join('')
    : `<div class="empty-state" style="padding:18px"><p style="margin:0">No public groups right now — create one from the Groups tab!</p></div>`;
  renderIcons(peopleBox); renderIcons(groupBox);
  $$('[data-duser]', peopleBox).forEach(b => b.onclick = () => {
    discoverSel = { kind: 'user', data: discoverResults.find(u => u.uid === b.dataset.duser) };
    renderDiscoverWorkspace();
  });
  $$('[data-dgroup]', groupBox).forEach(b => b.onclick = () => {
    discoverSel = { kind: 'group', data: discoverGroups.find(g => g.id === b.dataset.dgroup) };
    renderDiscoverWorkspace();
  });
}

function renderDiscoverWorkspace() {
  const ws = $('#workspace');
  ws.classList.add('deco');
  if (!discoverSel) {
    ws.innerHTML = emptyState({
      iconName: 'compass', title: 'Find people and communities',
      text: 'Search a username to find people, or explore public groups you can join.',
    });
    return;
  }
  const d = discoverSel;
  if (d.kind === 'user') {
    const u = d.data;
    const isFriend = state.friends.some(f => f.uid === u.uid);
    const pendingSent = (state.outgoingRequests || []).some(r => r.to === u.uid);
    ws.innerHTML = `
      <div class="page-wrap scroll-y"><div class="page-narrow">
        <div class="card">
          <div class="profile-hero">
            ${avatarHTML(u, '', u.online && isRecentlyActive(u) && u.settings?.showOnline !== false)}
            <div class="profile-id grow">
              <h2>${esc(u.displayName)}</h2>
              <div class="uname">@${esc(u.username)}</div>
              ${u.bio ? `<div class="bio">${esc(u.bio)}</div>` : ''}
            </div>
          </div>
        </div>
        <div class="card">
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            ${isFriend ? `<button class="btn btn-primary btn-sm" data-d-msg>${icon('message-circle')} Message</button>` : ''}
            ${!isFriend && !pendingSent ? `<button class="btn btn-primary btn-sm" data-d-add>${icon('user-plus')} Add friend</button>` : ''}
            ${pendingSent ? '<span class="chip amber">Request pending</span>' : ''}
            <button class="btn btn-secondary btn-sm" data-d-report>${icon('flag')} Report</button>
          </div>
          ${!isFriend ? `<p class="muted" style="font-size:13.5px;margin:12px 0 0">Send a friend request and wait for it to be accepted before starting a conversation.</p>` : ''}
        </div>
        ${renderGamingStatsCard(u)}
      </div></div>`;
    renderIcons(ws);
    $('[data-d-msg]', ws)?.addEventListener('click', async () => {
      try {
        const conv = await openDm(u.uid);
        openConversation({ ...conv, peerUid: u.uid });
      } catch (e) { toast(e.message, 'error'); }
    });
    $('[data-d-add]', ws)?.addEventListener('click', async () => {
      const { sendFriendRequest } = await import('./database.js');
      try {
        const res = await sendFriendRequest(u);
        toast(res.instant ? `${u.displayName} is now your friend` : `Request sent to ${u.displayName}`, 'success');
        renderDiscoverWorkspace();
      } catch (e) { toast(e.message, 'error'); }
    });
    $('[data-d-report]', ws)?.addEventListener('click', async () => {
      const { reportTarget } = await import('./database.js');
      await reportTarget({ targetType: 'user', targetId: u.uid, reason: 'Reported from Discover' });
      toast('Report submitted', 'success');
    });
  } else {
    const g = d.data;
    ws.innerHTML = `
      <div class="page-wrap scroll-y"><div class="page-narrow">
        <div class="card">
          <div class="profile-hero">
            ${avatarHTML({ displayName: g.name, photoURL: g.photoURL, username: g.name }, '')}
            <div class="profile-id grow">
              <h2>${esc(g.name)}</h2>
              <div class="uname">Public group · ${(g.members || []).length} members</div>
              ${g.description ? `<div class="bio">${esc(g.description)}</div>` : ''}
            </div>
          </div>
        </div>
        <div class="card">
          <button class="btn btn-primary btn-sm" data-d-join>${icon('users-round')} ${g.joinApproval ? 'Request to join' : 'Join group'}</button>
        </div>
      </div></div>`;
    renderIcons(ws);
    $('[data-d-join]', ws).onclick = async () => {
      try {
        if (g.joinApproval) {
          await requestToJoinGroup(g);
          toast(`Join request sent to the owner of “${g.name}”`, 'success');
        } else {
          await joinPublicGroup(g);
          toast(`Welcome to “${g.name}”!`, 'success');
          go('chats');
          const conv = state.convList.find(c => c.id === g.id);
          if (conv) openConversation(conv);
        }
      } catch (e) { toast(e.message, 'error'); }
    };
  }
}

/* small public gaming-stats card for Discover profiles */
function renderGamingStatsCard(u) {
  const s = u.stats;
  if (!s || !s.played) return '';
  return `<div class="card">
    <h3>${icon('gamepad-2')} Gaming</h3>
    <div class="stat-row">
      <div class="stat"><b>${s.played}</b><span>Games</span></div>
      <div class="stat"><b>${s.wins}</b><span>Wins</span></div>
      <div class="stat"><b>${s.losses}</b><span>Losses</span></div>
      <div class="stat"><b>${s.winRate}%</b><span>Win rate</span></div>
      <div class="stat"><b>${s.streak}</b><span>Streak</span></div>
    </div>
    ${s.favourite ? `<p class="muted" style="font-size:13px;margin:8px 0 0">Favourite: ${esc(BUILT_IN_GAMES.find(g => g.id === s.favourite)?.title || s.favourite)}</p>` : ''}
  </div>`;
}

/* ═══════════ ROUTING ═══════════ */
function renderMid() {
  switch (state.view) {
    case 'chats': renderChatsMid(); break;
    case 'friends': friendsView.renderMid(); break;
    case 'groups': groupsView.renderMid(); break;
    case 'discover': renderDiscoverMid(); break;
    case 'notifications': notificationsView.renderMid(); break;
    case 'profile': profileView.render(); break;
    case 'settings': settingsView.render(); break;
  }
}
function renderWorkspace() {
  switch (state.view) {
    case 'chats':
      if (state.activeConv) { /* chat already rendered */ }
      else {
        const ws = $('#workspace');
        ws.classList.add('deco');
        ws.innerHTML = `
          <div class="empty-state" style="height:100%">
            <span class="logo-mark lg" data-logo></span>
            <h3 style="margin-top:12px">Welcome to GeeChat</h3>
            <p>Select a conversation, or find someone new to start chatting.</p>
            <button class="btn btn-primary btn-sm" data-es-action="discover">Find people</button>
          </div>`;
        paintLogos(ws);
        renderIcons(ws);
        $('[data-es-action="discover"]', ws)?.addEventListener('click', () => go('discover'));
      }
      break;
    case 'friends': friendsView.renderWorkspace(); break;
    case 'groups': groupsView.renderWorkspace(); break;
    case 'discover': renderDiscoverWorkspace(); break;
    case 'notifications': notificationsView.renderWorkspace(); break;
  }
}
let renderQueued = false;
function renderCurrent() {
  if (!booted || renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    if (state.view === 'chats') {
      renderMid();
      if (!state.activeConv) renderWorkspace();
    } else if (state.view === 'profile' || state.view === 'settings') {
      renderMid();
    } else {
      renderMid();
    }
    updateBadges();
    updateHeaderBits();
  });
}
function renderAll() { renderMid(); renderWorkspace(); renderIcons(document); updateBadges(); }

function go(view) {
  if (view === 'games') { closeHub(); openHub(); return; }
  state.view = view;
  $$('#railNav .rail-btn, .tabbar .rail-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  if (view !== 'chats') {
    $('#workspace').classList.remove('open');
    chat.teardownChat();
    state.activeConv = null;
  }
  renderMid();
  if (view === 'chats') renderWorkspace();
  if (view === 'friends') friendsView.render();
  if (view === 'groups') groupsView.render();
  if (view === 'notifications') notificationsView.render();
  if (view === 'profile') profileView.render();
  if (view === 'settings') settingsView.render();
  if (view === 'admin') adminView.render();
  if (view === 'discover') renderDiscoverMid();
}
bus.on('nav:go', view => go(view));

function bindRail() {
  $$('#railNav .rail-btn').forEach(b => b.onclick = () => go(b.dataset.view));  $('#railTheme').onclick = () => {
    /* cycle auto → light → dark → auto */
    const order = ['auto', 'light', 'dark'];
    const next = order[(order.indexOf(themePref()) + 1) % 3];
    applyTheme(next, { persist: true });
    saveSettings({ theme: next }).catch(() => {});
    toast(next === 'auto' ? 'Theme: automatic (day light / night dark)' : `Theme: ${next}`, 'info', 1800);
  };
  $('#installBtn')?.addEventListener('click', async () => {
    const ep = window.__installEvent;
    if (!ep) { toast('Use your browser menu → “Install app” to install GeeChat.', 'info', 4200); return; }
    ep.prompt();
    const { outcome } = await ep.userChoice;
    if (outcome === 'accepted') { $('#installBtn').classList.add('hidden'); toast('GeeChat installed!', 'success'); }
    window.__installEvent = null;
  });

  /* mobile tab bar */
  const tabbar = document.createElement('div');
  tabbar.className = 'tabbar';
  tabbar.innerHTML = ['chats', 'friends', 'games', 'discover', 'notifications'].map(v => `
    <button class="rail-btn" data-view="${v}">
      <span class="rail-ico">${icon(v === 'chats' ? 'message-circle' : v === 'friends' ? 'users' : v === 'games' ? 'gamepad-2' : v === 'groups' ? 'users-round' : v === 'discover' ? 'compass' : 'bell')}</span>
      <span class="rail-label"></span>
      <span class="rail-badge red" data-badge="${v}" hidden></span>
    </button>`).join('');
  $('#appShell').appendChild(tabbar);
  $$('.tabbar .rail-btn').forEach(b => b.onclick = () => go(b.dataset.view));
  renderIcons(tabbar);
}

function updateBadges() {
  const uid = state.user.uid;
  const set = (el, n) => {
    if (!el) return;
    el.hidden = !n;
    el.textContent = n > 99 ? '99+' : n;
  };
  set($('#badgeChats'), state.unread.chats);
  set($('#badgeNotifs'), state.notifs?.filter(n => !n.read).length || 0);
  set($('#badgeFriends'), state.friendRequests?.length || 0);
  set($('#badgeGroups'), state.groupInvites?.filter(i => i.kind === 'invite').length || 0);
  set($('.tabbar [data-badge="chats"]'), state.unread.chats);
  set($('.tabbar [data-badge="notifications"]'), state.notifs?.filter(n => !n.read).length || 0);
}

function updateHeaderBits() {
  /* rail install visibility */
  if (window.__installEvent) $('#installBtn')?.classList.remove('hidden');
}

/* ═══════════ GLOBAL EVENTS ═══════════ */
function bindGlobalEvents() {
  window.addEventListener('online', () => {
    state.online = true;
    $('#offlineBar').classList.add('hidden');
    bus.emit('net:online');
  });
  window.addEventListener('offline', () => {
    state.online = false;
    $('#offlineBar').classList.remove('hidden');
  });
  if (!navigator.onLine) $('#offlineBar').classList.remove('hidden');

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.activeConv) {
      import('./database.js').then(({ markConvRead }) => markConvRead(state.activeConv.id, state.activeConv).catch(() => {}));
    }
  });

  /* avatar + quick actions on mobile chats panel */
  document.addEventListener('click', e => {
    const avBtn = e.target.closest('[data-avatar-menu]');
    if (avBtn) {
      const items = [
        { icon: 'circle-user', label: 'Profile', onClick: () => go('profile') },
        { icon: 'settings', label: 'Settings', onClick: () => go('settings') },
        '-',
        { icon: 'log-out', label: 'Sign out', danger: true, onClick: async () => {
          if (await confirmDialog({ title: 'Sign out', message: 'Sign out of GeeChat on this device?', okLabel: 'Sign out' })) await signOut(auth);
        } },
      ];
      if (window.__installEvent) items.splice(2, 0, { icon: 'download', label: 'Install app', onClick: () => $('#installBtn').click() });
      contextMenu(items, avBtn);
    }
  });

  /* PWA install prompt */
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    window.__installEvent = e;
    $('#installBtn')?.classList.remove('hidden');
  });

  /* service worker + update toast */
  if ('serviceWorker' in navigator) {
    /* query-busted registration: the browser must re-fetch the SW script
       itself instead of trusting its HTTP cache (stale SW = stale modules) */
    navigator.serviceWorker.register('sw.js?v=' + VERSION, { updateViaCache: 'none' }).then(reg => {
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw?.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            toast('A new version of GeeChat is ready', 'info', 8000, {
              label: 'Reload', onClick: () => location.reload(),
            });
          }
        });
      });
    }).catch(() => { /* SW optional (e.g. plain file://) */ });
  }

  /* expose chat app helpers */
  window.app = {
    renderMid, renderWorkspace,
    openConversation, openConversationById,
    openConvInfo,
    leaveGroupFlow,
  };
}

/* conversation info: dm → friend profile, group → group management */
function openConvInfo(conv) {
  if (conv.type === 'dm') {
    const uid = conv.peerUid || (conv.participants || []).find(p => p !== state.user.uid);
    go('friends');
    friendsView.render();
    const btn = $(`#friendsList [data-friend="${uid}"]`);
    if (btn) btn.click();
    else friendsView.renderWorkspace();
  } else {
    const g = state.groups.find(x => x.id === conv.id) || conv;
    go('groups');
    groupsView.render();
    const btn = $(`#groupList [data-group="${g.id}"]`);
    if (btn) btn.click();
  }
}

async function leaveGroupFlow(group) {
  const ok = await confirmDialog({
    title: 'Leave group',
    message: `Leave “${group.name}”?${group.ownerId === state.user.uid ? ' As owner, leadership passes to another admin or member.' : ''}`,
    okLabel: 'Leave group', danger: true,
  });
  if (!ok) return;
  const { leaveGroup } = await import('./database.js');
  await leaveGroup(group);
  $('#workspace').classList.remove('open');
  chat.teardownChat();
  state.activeConv = null;
  go('groups');
  toast(`You left “${group.name}”`, 'success', 2000);
}

/* ═══════════ WELCOME SCREEN BOOT ═══════════ */
applyTheme(themePref());
paintLogos(document);
renderIcons(document);
initAuthScreen();
