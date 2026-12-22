/* GeeChat — notifications.js
   In-app notifications page + background push (web push) plumbing,
   notification sounds and per-category sound settings. */

import {
  state, bus,
} from './store.js';
import {
  markNotificationRead, markAllNotificationsRead, saveSettings,
} from './database.js';
import { VAPID_PUBLIC_KEY } from './firebase.js';
import {
  $, $$, esc, icon, renderIcons, emptyState, toast, avatarHTML, timeAgoShort,
} from './ui.js';

let selected = null;

export function render() {
  selected = null;
  renderMid();
  renderWorkspace();
}

export function renderMid() {
  const mid = $('#midPanel');
  const items = state.notifs || [];
  const unread = items.filter(n => !n.read).length;

  mid.innerHTML = `
    <div class="mid-head">
      <div class="mid-topline">
        <h2 class="mid-title">Notifications</h2>
        <button class="icon-btn" data-mark-all title="Mark all as read" ${unread ? '' : 'disabled'}>${icon('check-check')}</button>
      </div>
    </div>
    <div class="list-scroll" id="notifList">
      ${items.length ? items.map(notifItem).join('')
      : emptyState({
        iconName: 'bell', title: 'All caught up',
        text: 'New messages, friend requests and group activity will appear here.',
      })}
    </div>`;
  renderIcons(mid);
  bindMid(mid);
}

function notifIcon(n) {
  switch (n.type) {
    case 'friend_request': return { i: 'user-plus', cls: 'request' };
    case 'friend_accept': return { i: 'users', cls: '' };
    case 'group_invite': return { i: 'users-round', cls: 'request' };
    case 'group_add': return { i: 'user-plus', cls: '' };
    case 'group_join_request': return { i: 'user-plus', cls: 'request' };
    case 'group_accept': return { i: 'users-round', cls: '' };
    case 'group_remove': return { i: 'log-out', cls: '' };
    case 'poll': return { i: 'bar-chart-3', cls: '' };
    case 'quiz': return { i: 'graduation-cap', cls: '' };
    case 'game_invite': return { i: 'gamepad-2', cls: 'request' };
    case 'game_approved': return { i: 'badge-check', cls: '' };
    case 'game_rejected': return { i: 'pencil-off', cls: '' };
    case 'game_moderation': return { i: 'shield-ban', cls: '' };
    case 'match_won': return { i: 'trophy', cls: '' };
    case 'match_lost': return { i: 'shield-x', cls: '' };
    case 'dq_like': return { i: 'heart', cls: '' };
    case 'dq_reply': return { i: 'message-circle', cls: '' };
    case 'dq_featured': return { i: 'award', cls: 'request' };
    case 'moment_reaction': return { i: 'smile', cls: '' };
    case 'moment_reply': return { i: 'message-circle', cls: '' };
    case 'mention': return { i: 'at-sign', cls: 'request' };
    default: return { i: 'message-circle', cls: '' };
  }
}

function notifItem(n) {
  const { i, cls } = notifIcon(n);
  const from = n.fromPhoto ? avatarHTML({ displayName: n.fromName, photoURL: n.fromPhoto, username: '' }, 'sm')
    : `<span class="notif-ico ${cls}">${icon(i)}</span>`;
  const preview = (state.settings?.notif?.previews !== false) ? esc(n.body || '') : 'New activity';
  return `<button class="notif-item ${n.read ? '' : 'unread'}" data-notif="${esc(n.id)}">
    ${from}
    <span class="notif-body">
      <span class="notif-title">${esc(n.title)}</span>
      <span class="notif-text">${preview}</span>
    </span>
    <span class="notif-time">${n.createdAt?.toMillis ? timeAgoShort(n.createdAt.toMillis()) : ''}</span>
  </button>`;
}

function bindMid(mid) {
  $('[data-mark-all]', mid)?.addEventListener('click', async () => {
    const unreadIds = (state.notifs || []).filter(n => !n.read).map(n => n.id);
    if (unreadIds.length) {
      await markAllNotificationsRead(unreadIds);
      toast('All notifications marked as read', 'success', 1800);
    }
  });
  $$('[data-notif]', mid).forEach(b => b.onclick = async () => {
    const n = (state.notifs || []).find(x => x.id === b.dataset.notif);
    if (!n) return;
    selected = n;
    renderWorkspace();
    if (!n.read) {
      await markNotificationRead(n.id);
      bus.emit('notif:read', n.id);
    }
    navigate(n);
  });
}

function navigate(n) {
  const link = n.link || '';
  if (link.startsWith('chat:')) {
    bus.emit('nav:go', 'chats');
    window.app?.openConversationById(link.slice(5));
  } else if (link.startsWith('daily:') || link.startsWith('moment:')) {
    bus.emit('nav:link', link);
  } else if (link.startsWith('game:')) {
    /* game:<gameId>:<roomId> — join the room live */
    const [, gameId, roomId] = link.split(':');
    if (roomId) {
      import('./gameplay.js').then(({ openRoom }) => openRoom(roomId, gameId));
    } else {
      bus.emit('nav:go', 'games');
    }
  } else if (['friends', 'groups', 'discover', 'games'].includes(link)) {
    bus.emit('nav:go', link);
  } else {
    bus.emit('nav:go', 'chats');
  }
}

export function renderWorkspace() {
  const ws = $('#workspace');
  ws.classList.add('deco');
  if (!selected) {
    const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
    ws.innerHTML = emptyState({
      iconName: 'bell', title: 'Select a notification',
      text: 'Choose an item to jump straight to the conversation or activity behind it.',
    }) + (perm === 'default' ? `
      <div class="card" style="max-width:420px;margin:0 auto 20px;display:grid;gap:12px;text-align:center">
        <b style="font-size:15px">Enable background notifications</b>
        <p class="muted" style="font-size:13.5px;margin:0">Get alerts for messages and requests even when GeeChat is in the background.</p>
        <button class="btn btn-primary btn-sm" data-enable-push style="justify-self:center">${icon('bell-ring')} Enable</button>
      </div>` : perm === 'denied' ? `
      <div class="card" style="max-width:420px;margin:0 auto 20px;text-align:center">
        <p class="muted" style="font-size:13.5px;margin:0">Background notifications are blocked in your browser settings. You can re-enable them via the padlock icon in the address bar.</p>
      </div>` : '');
    renderIcons(ws);
    $('[data-enable-push]', ws)?.addEventListener('click', () => enablePush(true));
    return;
  }
  const n = selected;
  const { i } = notifIcon(n);
  ws.innerHTML = `
    <div class="page-wrap scroll-y"><div class="page-narrow">
      <div class="card">
        <div class="row-gap" style="margin-bottom:12px">
          <span class="notif-ico ${notifIcon(n).cls}">${icon(i)}</span>
          <div><b style="font-size:16px">${esc(n.title)}</b>
            <div class="muted" style="font-size:12.5px">${n.createdAt?.toDate ? n.createdAt.toDate().toLocaleString() : ''}</div>
          </div>
        </div>
        <p style="margin:6px 0 16px;color:var(--text-2);font-size:14.5px">${esc(n.body || '')}</p>
        <button class="btn btn-primary btn-sm" data-go>${icon('arrow-right')} Open</button>
      </div>
    </div></div>`;
  renderIcons(ws);
  $('[data-go]', ws).onclick = () => navigate(n);
}

/* ── web push (background notifications) ───────────────────────────── */
let fcmUnsub = null;

export async function enablePush(askPermission = false) {
  if (typeof Notification === 'undefined' || !('serviceWorker' in navigator)) {
    toast('Background notifications aren\'t supported on this browser', 'info');
    return false;
  }
  if (!VAPID_PUBLIC_KEY) {
    toast('Background push needs a server configuration step — see the deployment guide.', 'info', 5200);
    return false;
  }
  try {
    if (askPermission && Notification.permission === 'default') {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { toast('Notification permission wasn\'t granted', 'info'); return false; }
    }
    if (Notification.permission !== 'granted') return false;

    const reg = await navigator.serviceWorker.register('firebase-messaging-sw.js');
    const { getMessaging, getToken, onMessage, isSupported } = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js');
    if (!isSupported()) return false;
    const messaging = getMessaging();
    const token = await getToken(messaging, {
      vapidKey: VAPID_PUBLIC_KEY,
      serviceWorkerRegistration: reg,
    });
    if (!token) return false;
    const { db, doc, setDoc, serverTimestamp, deleteDoc, getDoc } = await import('./firebase.js');
    const existing = await getDoc(doc(db, 'deviceTokens', token));
    await setDoc(doc(db, 'deviceTokens', token), {
      uid: state.user.uid,
      platform: navigator.userAgent.includes('Android') ? 'android' : navigator.userAgent.includes('iPhone') ? 'ios' : 'web',
      updatedAt: serverTimestamp(),
    }, { merge: true });

    fcmUnsub?.();
    fcmUnsub = onMessage(messaging, payload => {
      const n = payload.notification || {};
      if (document.hidden) return;
      if (state.settings?.notif?.previews === false) toast(n.title || 'New message', 'info');
      else toast(`${n.title || 'New message'} — ${n.body || ''}`, 'info', 5200);
      playChime();
    });
    state.capabilities.push = true;
    return true;
  } catch (e) {
    console.warn('push setup', e);
    return false;
  }
}

export async function disablePush() {
  try {
    if (typeof Notification === 'undefined') return;
    if (!VAPID_PUBLIC_KEY) return;
    const reg = await navigator.serviceWorker.getRegistration('firebase-messaging-sw.js');
    const { getMessaging, getToken, deleteToken } = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js');
    const messaging = getMessaging(reg);
    const token = await getToken(messaging, { vapidKey: VAPID_PUBLIC_KEY, serviceWorkerRegistration: reg });
    if (token) {
      await deleteToken(messaging);
      const { db, doc, deleteDoc } = await import('./firebase.js');
      await deleteDoc(doc(db, 'deviceTokens', token)).catch(() => {});
    }
    state.capabilities.push = false;
  } catch { /* best effort */ }
}

/* ── sound ─────────────────────────────────────────────────────────── */
/* Chrome refuses to start an AudioContext before a user gesture: chimes
   that fire on page load (e.g. an instant notification) are queued and
   flushed on the first pointer/key interaction instead of warning. */
let audioCtx = null;
let gestured = false;
let queuedChimes = 0;
['pointerdown', 'keydown', 'touchstart'].forEach(ev =>
  window.addEventListener(ev, () => {
    gestured = true;
    if (queuedChimes) {
      try {
        audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        audioCtx.resume?.().then(() => { if (audioCtx.state === 'running') flushChimes(); }).catch(() => { });
      } catch { queuedChimes = 0; }
    }
  }, { passive: true }));

function flushChimes() {
  while (queuedChimes > 0) { queuedChimes--; ringChime(); }
}
function ringChime() {
  const t = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(880, t);
  osc.frequency.setValueAtTime(660, t + .1);
  gain.gain.setValueAtTime(.0001, t);
  gain.gain.exponentialRampToValueAtTime(.12, t + .02);
  gain.gain.exponentialRampToValueAtTime(.0001, t + .3);
  osc.connect(gain); gain.connect(audioCtx.destination);
  osc.start(t); osc.stop(t + .32);
}
export function playChime(kind = 'message') {
  if (state.settings?.notif && state.settings.notif.sound === false) return;
  /* never create OR resume the context outside the gesture handler —
     Chrome blocks it and logs an autoplay warning; queue for the next
     gesture, whose handler owns the create/resume/flush cycle */
  if (!gestured || !audioCtx || audioCtx.state !== 'running') {
    queuedChimes = Math.min(queuedChimes + 1, 3);
    return;
  }
  try { ringChime(); } catch { /* autoplay policies */ }
}
