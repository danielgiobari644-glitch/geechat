/* GeeChat — friends.js
   Friends view: list, incoming/outgoing requests, friend profile detail. */

import { state, bus } from './store.js';
import {
  respondFriendRequest, cancelFriendRequest, removeFriendship,
  sendFriendRequest, blockUser, openDm, getUserByUsername, isRecentlyActive,
} from './database.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, emptyState, toast,
  confirmDialog, lastSeenLabel, fmtDate,
} from './ui.js';

let tab = 'all';
let selected = null;
let query = '';

export function render() {
  selected = null;
  renderMid();
  renderWorkspace();
}

export function renderMid() {
  const mid = $('#midPanel');
  const incoming = state.friendRequests || [];
  const outgoing = state.outgoingRequests || [];
  const friends = state.friends.filter(f => (f.displayName || '').toLowerCase().includes(query.toLowerCase()) || (f.username || '').includes(query.toLowerCase()));

  mid.innerHTML = `
    <div class="mid-head">
      <div class="mid-topline">
        <h2 class="mid-title">Friends</h2>
        <button class="icon-btn" data-add-friend title="Add friend by username">${icon('user-plus')}</button>
      </div>
      <div class="searchbar">
        ${icon('search')}
        <input type="text" id="friendSearch" placeholder="Search friends…" value="${esc(query)}" />
      </div>
      <div class="filter-row" style="padding:0">
        <button class="chip ${tab === 'all' ? 'active' : ''}" data-tab="all">All <span class="n">${state.friends.length}</span></button>
        <button class="chip ${tab === 'requests' ? 'active' : ''}" data-tab="requests">Requests <span class="n">${incoming.length}</span></button>
        <button class="chip ${tab === 'sent' ? 'active' : ''}" data-tab="sent">Sent <span class="n">${outgoing.length}</span></button>
      </div>
    </div>
    <div class="list-scroll" id="friendsList"></div>`;

  const list = $('#friendsList', mid);
  if (tab === 'all') {
    list.innerHTML = friends.length
      ? friends.map(f => friendItem(f)).join('')
      : emptyState({
        iconName: 'users', title: 'No friends yet',
        text: 'Find someone by their username and send a friend request.',
        actions: [{ id: 'discover', label: 'Find friends' }],
      });
  } else if (tab === 'requests') {
    list.innerHTML = incoming.length
      ? incoming.map(reqItem).join('')
      : emptyState({ iconName: 'inbox', title: 'No pending requests', text: 'Incoming friend requests will appear here.' });
  } else {
    list.innerHTML = outgoing.length
      ? outgoing.map(sentItem).join('')
      : emptyState({ iconName: 'send', title: 'Nothing sent', text: 'Requests you send will appear here while pending.' });
  }
  renderIcons(list);
  bindMid(mid);
}

function friendItem(f) {
  const online = f.online && isRecentlyActive(f) && f.settings?.showOnline !== false;
  return `<button class="item" data-friend="${esc(f.uid)}">
    ${avatarHTML(f, '', online)}
    <span class="item-body">
      <span class="item-name">${esc(f.displayName)}</span>
      <span class="item-preview">@${esc(f.username)}</span>
    </span>
    ${online ? '<span class="typing-dot" style="font-size:11px">online</span>' : ''}
  </button>`;
}

function reqItem(r) {
  const u = { displayName: r.fromName, username: r.fromUsername, photoURL: r.fromPhoto };
  return `<div class="item" data-req="${esc(r.id)}">
    ${avatarHTML(u, '')}
    <span class="item-body">
      <span class="item-name">${esc(r.fromName)}</span>
      <span class="item-preview">@${esc(r.fromUsername)} wants to connect</span>
      <span class="req-actions">
        <button class="btn btn-primary btn-sm" data-accept="${esc(r.id)}">Accept</button>
        <button class="btn btn-secondary btn-sm" data-decline="${esc(r.id)}">Decline</button>
      </span>
    </span>
  </div>`;
}

function sentItem(r) {
  const u = { displayName: r.toName, username: r.toUsername, photoURL: r.toPhoto || '' };
  return `<div class="item">
    ${avatarHTML(u, '')}
    <span class="item-body">
      <span class="item-name">${esc(r.toName)}</span>
      <span class="item-preview">Request pending · @${esc(r.toUsername)}</span>
    </span>
    <button class="btn btn-secondary btn-sm" data-cancel="${esc(r.id)}">Cancel</button>
  </div>`;
}

function bindMid(mid) {
  $('#friendSearch', mid).oninput = e => { query = e.target.value; renderMid(); };
  $$('[data-tab]', mid).forEach(b => b.onclick = () => { tab = b.dataset.tab; renderMid(); });
  $('[data-add-friend]', mid).onclick = addFriendDialog;
  $$('[data-friend]', mid).forEach(b => b.onclick = () => {
    selected = state.friends.find(f => f.uid === b.dataset.friend);
    renderWorkspace();
    $$('#friendsList .item').forEach(x => x.classList.toggle('active', x === b));
  });
  $$('[data-accept]', mid).forEach(b => b.onclick = async e => {
    e.stopPropagation();
    const req = state.friendRequests.find(r => r.id === b.dataset.accept);
    try { await respondFriendRequest(req, true); toast(`You are now friends with ${req.fromName}`, 'success'); }
    catch (err) { toast(err.message, 'error'); }
  });
  $$('[data-decline]', mid).forEach(b => b.onclick = async e => {
    e.stopPropagation();
    const req = state.friendRequests.find(r => r.id === b.dataset.decline);
    await respondFriendRequest(req, false);
    toast('Request declined', 'info', 1800);
  });
  $$('[data-cancel]', mid).forEach(b => b.onclick = async () => {
    const req = state.outgoingRequests.find(r => r.id === b.dataset.cancel);
    await cancelFriendRequest(req);
    toast('Request cancelled', 'info', 1800);
  });
  $('[data-es-action="discover"]', mid)?.addEventListener('click', () => bus.emit('nav:go', 'discover'));
}

export function renderWorkspace() {
  const ws = $('#workspace');
  ws.classList.add('deco');
  if (!selected) {
    ws.classList.remove('open');   /* mobile: back to the friends list */
    ws.innerHTML = emptyState({
      iconName: 'users', title: 'Select a friend',
      text: 'Choose a friend to see their profile, message them, or manage the friendship.',
    });
    return;
  }
  const f = selected;
  const online = f.online && isRecentlyActive(f) && f.settings?.showOnline !== false;
  const showLastSeen = f.settings?.showLastSeen !== false;
  ws.classList.add('open');   /* mobile: the profile slides in like a chat */
  ws.innerHTML = `
    <div class="page-wrap scroll-y"><div class="page-narrow">
      <div class="page-top"><button class="icon-btn back-btn" data-fs-back aria-label="Back">${icon('arrow-left')}</button></div>
      <div class="card">
        <div class="profile-hero">
          ${avatarHTML(f, '', online)}
          <div class="profile-id grow">
            <h2>${esc(f.displayName)}</h2>
            <div class="uname">@${esc(f.username)}</div>
            ${f.bio ? `<div class="bio">${esc(f.bio)}</div>` : ''}
          </div>
        </div>
        <div class="stat-row">
          <div class="stat"><b>${online ? 'Online' : showLastSeen ? esc(lastSeenLabel(f)) : 'Offline'}</b><span>Status</span></div>
          <div class="stat"><b>${f.createdAt ? fmtDate(f.createdAt) : '—'}</b><span>Friend since</span></div>
        </div>
      </div>
      <div class="card">
        <h3>${icon('zap')} Actions</h3>
        <div style="display:flex;flex-wrap:wrap;gap:10px">
          <button class="btn btn-primary btn-sm" data-msg>${icon('message-circle')} Message</button>
          <button class="btn btn-secondary btn-sm" data-remove>${icon('user-minus')} Remove friend</button>
          <button class="btn btn-danger btn-sm" data-block>${icon('shield')} Block</button>
          <button class="btn btn-secondary btn-sm" data-report>${icon('flag')} Report</button>
        </div>
      </div>
    </div></div>`;
  renderIcons(ws);
  $('[data-fs-back]', ws).onclick = () => { selected = null; renderMid(); renderWorkspace(); $$('#friendsList .item').forEach(x => x.classList.remove('active')); };

  $('[data-msg]', ws).onclick = async () => {
    const conv = await openDm(f.uid);
    bus.emit('nav:go', 'chats');
    window.app?.openConversation({ ...conv, peerUid: f.uid });
  };
  $('[data-remove]', ws).onclick = async () => {
    const ok = await confirmDialog({ title: 'Remove friend', message: `Remove ${f.displayName} from your friends? You can add each other again later.`, okLabel: 'Remove', danger: true });
    if (!ok) return;
    await removeFriendship(state.user.uid, f.uid);
    toast('Friend removed', 'success', 1800);
    selected = null;
    renderMid(); renderWorkspace();
  };
  $('[data-block]', ws).onclick = async () => {
    const ok = await confirmDialog({ title: 'Block user', message: `Block ${f.displayName}? They won't be able to message you or find you in search.`, okLabel: 'Block', danger: true });
    if (!ok) return;
    await blockUser(f.uid);
    toast('User blocked', 'success', 1800);
    selected = null;
    renderMid(); renderWorkspace();
  };
  $('[data-report]', ws).onclick = async () => {
    const { reportTarget } = await import('./database.js');
    await reportTarget({ targetType: 'user', targetId: f.uid, reason: 'Reported from profile' });
    toast('Report submitted — thank you', 'success');
  };
}

export async function addFriendDialog() {
  let found = null;
  const { openModal } = await import('./ui.js');
  const mod = openModal({
    title: 'Add a friend',
    body: `
      <label class="field" style="background:var(--surface)">
        <span class="field-ico">${icon('at-sign')}</span>
        <input id="afUsername" placeholder="username" spellcheck="false" autocomplete="off"/>
      </label>
      <div id="afResult"></div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button><button class="btn btn-primary btn-sm" data-send disabled>Send request</button>`,
  });
  $('[data-cancel]', mod.el).onclick = mod.close;
  const input = $('#afUsername', mod.el);
  input.focus();
  input.oninput = async () => {
    const u = input.value.trim().toLowerCase().replace(/^@/, '');
    found = null;
    $('[data-send]', mod.el).disabled = true;
    const box = $('#afResult', mod.el);
    if (!u) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="skeleton" style="height:56px;border-radius:14px"></div>`;
    try {
      const { getUserByUsername } = await import('./database.js');
      found = await getUserByUsername(u);
    } catch { found = null; }
    if (!found || found.uid === state.user.uid) {
      box.innerHTML = `<div class="picker-note" style="padding:16px">${icon('user-search')}<div>${u === state.me?.username ? 'That\'s you!' : `No user named “${esc(u)}”.`}</div></div>`;
      renderIcons(box);
      return;
    }
    box.innerHTML = `<div class="item" style="pointer-events:none">${avatarHTML(found, '')}
      <span class="item-body"><span class="item-name">${esc(found.displayName)}</span><span class="item-preview">@${esc(found.username)}</span></span></div>`;
    $('[data-send]', mod.el).disabled = false;
    renderIcons(box);
  };
  $('[data-send]', mod.el).onclick = async () => {
    if (!found) return;
    try {
      const res = await sendFriendRequest(found);
      mod.close();
      toast(res.instant ? `${found.displayName} is now your friend` : `Request sent to ${found.displayName}`, 'success');
    } catch (e) { toast(e.message, 'error'); }
  };
}
