/* GeeChat — chat.js
   Conversation workspace: message list, composer, typing indicators,
   delivery/read receipts, replies, reactions, edit/delete, search,
   media, voice messages, GIFs, polls, quizzes, offline outbox. */

import {
  doc, getDoc, onSnapshot, db,
  collection, getDocs, query, orderBy, limit, startAfter,
} from './firebase.js';
import { state, bus } from './store.js';
import {
  sendMessage, sendDmFirstMessage, markConvRead, markConvDelivered, setTyping,
  editMessage, deleteMessageForEveryone, deleteMessageForMe, toggleReaction,
  watchMessages, watchUser, watchMyDms, isBlocked, createPoll, createQuiz,
  isRecentlyActive,
} from './database.js';
import {
  uploadAny, cancelUpload, detectKind, pickFile, startRecording, stopRecording,
  imgThumb,
} from './media.js';
import { openMediaPicker } from './klipy.js';
import { openGamePanel } from './gameshare.js';
import { openQuizRunner, createDialog as createQuizDialog, hydrate as hydrateQuiz } from './quizzes.js';
import { createDialog as createPollDialog, hydrate as hydratePoll } from './polls.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, fmtTime, fmtBytes, fmtClock,
  listTime, dayLabel, lastSeenLabel, toast, openModal,
  closeModal, confirmDialog, openLightbox, linkify, emptyState, skeletonList,
  debounce, throttle, timeAgoShort, contextMenu,
} from './ui.js';
import { buildEmojiPicker } from './emoji.js';

let unsubMsgs = null;
let unsubPeer = null;
let peerProfile = null;
let messages = [];
let convMeta = null;       // live conversation doc (dm/group)
let convDocUnsub = null;
let replyTo = null;
let attachment = null;     // staged upload {file, kind, url?, uploading}
let recording = null;      // {blob, ms}
let searchMode = false;
let searchHits = [];
let searchIdx = -1;
let emojiTarget = 'composer';

const scrollEl = () => $('#msgScroll');
const composerEl = () => $('#composerInput');

export function setActiveConversation(conv) {
  teardownChat();
  conv = { ...conv, id: saneConvId(conv) };   // strip any path fragment from the id
  state.activeConv = conv;
  renderChatShell(conv);
  if (conv.type === 'dm') bindPeerListener(conv);
  bindConvDoc(conv);
  bindMessages(conv);
  markConvRead(conv.id, conv).catch(() => {});
  bus.emit('chat:opened', conv);
}

export function teardownChat() {
  unsubMsgs?.(); unsubMsgs = null;
  unsubPeer?.(); unsubPeer = null;
  convDocUnsub?.(); convDocUnsub = null;
  messages = []; olderMessages = []; pendingRows = []; peerProfile = null;
  replyTo = null; attachment = null; recording = null;
  searchMode = false; searchHits = []; searchIdx = -1;
}

/* ── shell ─────────────────────────────────────────────────────────── */
export function renderChatShell(conv) {
  const ws = $('#workspace');
  ws.classList.add('open', 'deco');
  const mobileBack = `<button class="icon-btn back-btn" data-back aria-label="Back">${icon('arrow-left')}</button>`;
  ws.innerHTML = `
    <div class="chat-head">
      ${mobileBack}
      <span data-head-avatar></span>
      <div class="chat-head-info" data-head-info>
        <div class="chat-head-name" data-head-name>…</div>
        <div class="chat-head-sub" data-head-sub></div>
      </div>
      <div class="chat-head-actions">
        <button class="icon-btn" data-act="search" title="Search in conversation">${icon('search')}</button>
        <button class="icon-btn" data-act="info" title="Conversation info">${icon('info')}</button>
        <button class="icon-btn" data-act="menu" title="Options">${icon('more-vertical')}</button>
      </div>
    </div>
    <div class="chat-search-bar hidden" data-chat-search>
      <div class="searchbar">
        ${icon('search')}
        <input type="text" placeholder="Search messages…" aria-label="Search in conversation" />
        <button class="icon-btn clear-btn" style="width:32px;height:32px">${icon('x')}</button>
      </div>
      <span class="chat-search-nav" data-search-nav></span>
      <button class="icon-btn" data-search-close title="Close search">${icon('x')}</button>
    </div>
    <div class="msg-scroll scroll-y" id="msgScroll" data-messages></div>
    <div class="composer-wrap" data-composer></div>`;

  $('[data-back]', ws).onclick = () => {
    ws.classList.remove('open');
    state.activeConv = null;
    teardownChat();
    window.app?.renderMid();
  };
  $('[data-act="search"]', ws).onclick = toggleSearch;
  $('[data-search-close]', ws).onclick = toggleSearch;
  $('[data-act="menu"]', ws).onclick = e => convMenu(e);
  $('[data-act="info"]', ws).onclick = () => window.app?.openConvInfo(state.activeConv);
  $('[data-head-info]', ws).onclick = () => window.app?.openConvInfo(state.activeConv);
  $('[data-head-avatar]', ws).onclick = () => window.app?.openConvInfo(state.activeConv);

  renderComposer();
  renderHead();
}

function renderHead() {
  const conv = state.activeConv;
  if (!conv) return;
  const ws = $('#workspace');
  const avSlot = $('[data-head-avatar]', ws);
  const nameEl = $('[data-head-name]', ws);
  const subEl = $('[data-head-sub]', ws);

  if (conv.type === 'dm') {
    const u = peerProfile || { displayName: 'Loading…', username: '' };
    const uid = otherUid(conv);
    const showOnline = u.settings?.showOnline !== false;
    const online = u.online && isRecentlyActive(u) && showOnline;
    const privacyOK = (u.settings?.showLastSeen !== false) || showOnline;
    avSlot.innerHTML = avatarHTML(u, '', online);
    nameEl.textContent = u.displayName || 'Unknown';
    subEl.innerHTML = state.me && state.me.settings?.showOnline !== false
      ? (online ? `<span style="color:var(--primary);font-weight:600">Online</span>`
        : privacyOK ? esc(lastSeenLabel(u)) : 'Offline')
      : '';
  } else {
    avSlot.innerHTML = avatarHTML({ displayName: conv.name, photoURL: conv.photoURL, username: conv.name });
    nameEl.textContent = conv.name || 'Group';
    const members = conv.members || [];
    subEl.textContent = `${members.length} member${members.length === 1 ? '' : 's'}`;
  }
}

function otherUid(conv) {
  if (conv.peerUid) return conv.peerUid;
  const peer = (conv.participants || []).find(p => p !== state.user.uid);
  if (peer) return peer;
  /* last resort: dm ids are dm_<uidA>_<uidB> — recover the peer from the id
     itself when the conversation object lost its participants */
  const m = /^dm_([A-Za-z0-9]+)_([A-Za-z0-9]+)$/.exec(String(conv.id || ''));
  if (m) return m[1] === state.user.uid ? m[2] : m[1];
  return null;
}

/* a conversation id that somehow carries a path fragment ("dm_X/messages/Y…")
   poisons every send — strip it to the real conversation id before writing */
function saneConvId(conv) {
  const id = String(conv?.id ?? '').trim();
  if (!id.includes('/')) return id;
  const first = id.split('/')[0];
  console.warn('conversation id contained a path fragment — recovered:', id, '→', first);
  return first;
}

function bindPeerListener(conv) {
  const uid = otherUid(conv);
  if (!uid) return;
  unsubPeer = watchUser(uid, u => {
    peerProfile = u || { displayName: 'Unknown user', username: '' };
    renderHead();
    bus.emit('chat:peer', peerProfile);
  });
}

function bindConvDoc(conv) {
  convDocUnsub = onSnapshot(doc(db, 'conversations', conv.id), s => {
    if (s.exists()) {
      convMeta = { id: s.id, ...s.data() };
      renderHeadSubTyping();
      bus.emit('chat:convDoc', convMeta);
    }
  }, err => { console.warn('conv listener', err); });
}

function renderHeadSubTyping() {
  const conv = state.activeConv;
  if (!conv || !convMeta || conv.type !== 'group') return;
  const subEl = $('[data-head-sub]');
  if (!subEl) return;
  const typingUid = Object.entries(convMeta.typing || {})
    .find(([uid, exp]) => uid !== state.user.uid && exp > Date.now())?.[0];
  const members = convMeta.members || [];
  subEl.textContent = `${members.length} member${members.length === 1 ? '' : 's'}`;
  if (typingUid) {
    const name = messages.find(m => m.senderId === typingUid)?.senderName;
    subEl.innerHTML = `<span class="typing-dot">Typing…</span>`;
  }
}

/* ── messages ──────────────────────────────────────────────────────── */
function bindMessages(conv) {
  const slot = $('[data-messages]');
  slot.innerHTML = skeletonList(5);
  const sub = watchMessages(conv.id, (msgs, meta) => {
    const prevLen = messages.length;
    const prevLast = messages[messages.length - 1];
    messages = msgs;
    oldestDocSnap = meta.oldest;
    hasMoreMessages = meta.hasMore;
    renderMessages();
    const s = scrollEl();
    if (!s) return;
    const last = messages[messages.length - 1];
    const grew = messages.length > prevLen || (last && prevLast && last.id !== prevLast.id);
    if (meta.first) {
      s.scrollTop = s.scrollHeight;
      /* everything we just received counts as delivered to this device */
      markConvDelivered(conv.id).catch(() => {});
    } else if (grew && (last?.senderId === state.user.uid || nearBottom(s))) {
      s.scrollTop = s.scrollHeight;
    }
  }, 30);
  unsubMsgs = sub.un;
}
let oldestDocSnap = null;
let olderMessages = [];
let pendingRows = [];
async function loadEarlier() {
  const conv = state.activeConv;
  if (!conv || !oldestDocSnap) return;
  try {
    const q = query(collection(db, 'conversations', conv.id, 'messages'),
      orderBy('createdAt', 'desc'), limit(30), startAfter(oldestDocSnap));
    const s = await getDocs(q);
    const older = s.docs.map(d => ({ id: d.id, ...d.data() })).reverse();
    if (older.length) {
      olderMessages = [...older, ...olderMessages];
      oldestDocSnap = s.docs[s.docs.length - 1];
      hasMoreMessages = s.docs.length === 30;
      renderMessages();
    } else {
      hasMoreMessages = false;
      renderMessages();
    }
  } catch (e) { toast(e.message, 'error'); }
}
function nearBottom(s) { return s.scrollHeight - s.scrollTop - s.clientHeight < 160; }

let msgClickHandlersBound = false;
function renderMessages() {
  const slot = $('[data-messages]');
  if (!slot) return;
  const conv = state.activeConv;
  const blockedPeer = conv.type === 'dm' && isBlocked(otherUid(conv));
  const all = [...olderMessages, ...pendingRows, ...messages];

  if (!all.length) {
    const peer = conv.type === 'dm' ? (peerProfile || { displayName: 'this person' }) : null;
    slot.innerHTML = emptyState({
      iconName: 'message-circle',
      title: 'No messages yet',
      text: conv.type === 'dm'
        ? `Say hello to ${peer?.displayName || 'them'} — your messages are private and delivered in real time.`
        : 'Start the conversation! Share an update, a poll or a quiz with the group.',
    });
    return;
  }

  let html = '';
  if (hasMoreMessages) {
    html += `<button class="btn btn-secondary btn-sm load-earlier" data-load-earlier>Load earlier messages</button>`;
  }
  let lastDay = '', lastSender = '';
  all.forEach(m => {
    if (m.deletedFor?.includes(state.user.uid)) return;
    const ts = m.createdAt;
    const day = ts ? dayLabel(ts) : '';
    if (day && day !== lastDay) {
      html += `<div class="day-divider">${esc(day)}</div>`;
      lastDay = day; lastSender = '';
    }
    html += renderMessageRow(m, m.senderId !== lastSender);
    lastSender = m.senderId;
  });
  slot.innerHTML = html;
  renderIcons(slot);
  bindMessageEvents(slot);
  $('[data-load-earlier]', slot)?.addEventListener('click', loadEarlier);
}

let hasMoreMessages = false;

function renderMessageRow(m, showAv) {
  const out = m.senderId === state.user.uid;
  const conv = state.activeConv;
  const cls = ['msg-row', out ? 'out' : 'in'];
  if (showAv && !out) cls.push('show-av'); else if (!out) cls.push('cont');
  if (m._pending) cls.push('pending');

  const showSenderName = conv.type === 'group' && !out && showAv && m.type !== 'system';
  const body = m.deleted ? `<em>Message deleted</em>` : bubbleContent(m, out);
  const reactions = renderReactions(m);
  const replyHtml = m.replyTo ? `
    <button class="reply-quote" data-jump="${esc(m.replyTo.id)}" type="button">
      <span class="rq-name">${esc(m.replyTo.senderName || '')}</span>
      <span class="rq-text">${esc(shortPreview(m.replyTo))}</span>
    </button>` : '';

  const actions = m.type === 'system' || m.deleted ? '' : `
    <div class="msg-actions" data-actions="${esc(m.id)}">
      <button data-act="react" title="React">${icon('smile-plus')}</button>
      <button data-act="reply" title="Reply">${icon('reply')}</button>
      ${m.type === 'text' && !out ? `<button data-act="copy" title="Copy">${icon('copy')}</button>` : ''}
      ${m.type === 'text' ? `<button data-act="forward" title="Forward">${icon('forward')}</button>` : ''}
      ${m.type === 'text' && out && !m._pending ? `<button data-act="edit" title="Edit">${icon('pen-line')}</button>` : ''}
      ${!m._pending ? `<button data-act="delete" class="danger" title="Delete">${icon('trash-2')}</button>` : ''}
      ${!out && !m._pending ? `<button data-act="report" title="Report">${icon('flag')}</button>` : ''}
    </div>`;

  const meta = m.type === 'system' ? '' : `
    <div class="msg-meta">
      ${m._pending ? `<span class="muted">${m._failed ? '<span class="send-failed">Failed · tap to retry</span>' : 'Sending…'}</span>`
      : `<span class="msg-time">${esc(fmtTime(m.createdAt))}</span>${m.editedAt ? '<span class="edited-tag muted">edited</span>' : ''}${out && !m._pending ? receiptsHtml(m) : ''}`}
    </div>`;

  if (m.type === 'system') {
    return `<div class="sys-msg">${esc(m.text)}</div>`;
  }

  return `<div class="${cls.join(' ')}" data-msg="${esc(m.id)}" data-sender="${esc(m.senderId)}">
    ${!out ? avatarHTML({ displayName: m.senderName, username: m.senderUsername, photoURL: m.senderPhoto }, 'xs') : ''}
    <div class="msg-stack">
      ${showSenderName ? `<div class="sender-name">${esc(m.senderName || '')}</div>` : ''}
      <div class="bubble ${['image', 'video', 'gif'].includes(m.type) ? 'media' : ''} ${m.deleted ? 'deleted' : ''}">
        ${replyHtml}${body}
      </div>
      ${reactions}
      ${meta}
    </div>
    ${actions}
  </div>`;
}

function shortPreview(m) {
  return m.type === 'image' ? '📷 Photo' : m.type === 'video' ? '🎬 Video'
    : m.type === 'audio' ? '🎤 Voice message' : m.type === 'file' ? `📎 ${m.mediaName || 'File'}`
    : m.type === 'poll' ? '📊 Poll' : m.type === 'quiz' ? '🧠 Quiz'
    : m.type === 'gif' ? 'GIF' : m.type === 'sticker' ? 'Sticker'
    : m.type === 'game_share' ? `🎮 ${m.gameMeta?.title || 'Game'}${m.gameMeta?.invite ? ' — invitation' : ''}`
    : (m.text || 'Message');
}

function receiptsHtml(m) {
  const conv = state.activeConv;
  const others = conv.type === 'dm'
    ? (conv.participants || convMeta?.participants || []).filter(u => u !== state.user.uid)
    : (conv.members || convMeta?.members || []).filter(u => u !== state.user.uid);
  if (!others.length) return '';
  const myTime = m.clientTime || (m.createdAt?.toMillis?.() || 0);
  const anyRead = others.some(u => (convMeta?.readAt?.[u] || 0) > myTime - 2000);
  const anyDelivered = others.some(u => (convMeta?.deliveredAt?.[u] || 0) > myTime - 2000);
  const cls = anyRead ? 'read' : '';
  if (anyRead) return `<span class="receipts ${cls}" title="Read">${icon('check-check')}</span>`;
  if (anyDelivered) return `<span class="receipts ${cls}" title="Delivered">${icon('check-check')}</span>`;
  return `<span class="receipts" title="Sent">${icon('check')}</span>`;
}

function renderReactions(m) {
  const rx = m.reactions || {};
  const entries = Object.entries(rx).filter(([, uids]) => uids.length);
  if (!entries.length) return '';
  return `<div class="rx-row">${entries.map(([emoji, uids]) => `
    <button class="rx-pill ${uids.includes(state.user.uid) ? 'mine' : ''}" data-rx="${esc(emoji)}" data-msg-id="${esc(m.id)}" title="${esc(uids.map(uid => uid === state.user.uid ? 'You' : uid).join(', '))}">
      <span>${esc(emoji)}</span><span class="n">${uids.length}</span>
    </button>`).join('')}</div>`;
}

function bubbleContent(m, out) {
  switch (m.type) {
    case 'image':
      return `<img class="media-img" src="${esc(imgThumb(m.mediaURL, 720))}" alt="Photo" loading="lazy" data-lightbox="${esc(m.mediaURL)}"/>
        ${m.text ? `<div class="media-caption">${linkify(esc(m.text))}</div>` : ''}`;
    case 'video':
      return `<span class="media-video" data-lightbox-video="${esc(m.mediaURL)}">
          <video src="${esc(m.mediaURL)}" preload="metadata" muted playsinline></video>
          <span class="play-overlay">${icon('play')}</span>
        </span>${m.text ? `<div class="media-caption">${linkify(esc(m.text))}</div>` : ''}`;
    case 'gif':
      return `<img class="gif-bubble" src="${esc(m.mediaURL)}" alt="GIF" loading="lazy" data-lightbox="${esc(m.mediaURL)}"/>`;
    case 'sticker':
      return `<img class="sticker-bubble" src="${esc(m.mediaURL)}" alt="Sticker" loading="lazy"/>`;
    case 'game_share':
      return gameCardHTML(m);
    case 'file':
      return `<a class="file-card" href="${esc(m.mediaURL)}" target="_blank" rel="noopener">
          <span class="file-ico">${icon('file-text')}</span>
          <span class="file-info">
            <span class="file-name">${esc(m.mediaName || 'Document')}</span>
            <span class="file-size">${fmtBytes(m.mediaSize)}</span>
          </span>
          <span class="file-dl">${icon('download')}</span>
        </a>${m.text ? `<div class="media-caption">${linkify(esc(m.text))}</div>` : ''}`;
    case 'audio':
      return voicePlayerHTML(m);
    case 'poll':
      return `<div data-poll-card="${esc(m.pollId || '')}" data-poll-text="${esc(m.text || '')}"></div>`;
    case 'quiz':
      return `<div data-quiz-card="${esc(m.quizId || '')}" data-quiz-fallback="${esc(JSON.stringify({ text: m.text, meta: m.quizMeta || {}, senderName: m.senderName }))}"></div>`;
    case 'text':
    default:
      return linkify(esc(m.text)).replace(/\n/g, '<br/>');
  }
}

/* Rich game card: thumbnail, title, creator, description and Play Now —
   a dedicated message type, never plain text. Invitations join a real room. */
function gameCardHTML(m) {
  const g = m.gameMeta || {};
  const inv = g.invite;
  return `<div class="game-card" data-game-share="${esc(g.id || '')}">
    <span class="gc-thumb">${g.thumbnail ? `<img src="${esc(g.thumbnail)}" alt="" loading="lazy"/>` : ''}</span>
    <div class="gc-body">
      <b class="gc-title">${esc(g.title || 'Game')}</b>
      <small class="gc-creator">by ${esc(g.creator || 'GeeChat Games')}</small>
      ${g.description ? `<p class="gc-desc">${esc(g.description)}</p>` : ''}
      <div class="row-gap" style="gap:8px;margin-top:6px">
        <button class="btn btn-primary btn-sm" data-game-play="${esc(g.id || '')}">${icon('play')} Play Now</button>
        ${inv ? `<span class="gc-invite">${icon('swords')} Room ${esc(inv.roomCode || '')}</span>` : ''}
      </div>
    </div>
  </div>`;
}

function voicePlayerHTML(m) {  const dur = m.mediaDuration || 0;
  const bars = Array.from({ length: 26 }, (_, i) => {
    const seed = Math.sin(i * 3.7 + m.id.length) * 10000;
    const r = Math.abs(seed - Math.floor(seed));
    return `<i style="height:${18 + Math.round(r * 82)}%" data-bar="${i}"></i>`;
  }).join('');
  return `<div class="voice-player" data-voice="${esc(m.mediaURL)}" data-dur="${dur}">
    <button class="voice-play" data-voice-play>${icon('play')}</button>
    <div class="voice-track"><div class="voice-bars">${bars}</div></div>
    <span class="voice-dur" data-voice-dur>${fmtClock(dur)}</span>
  </div>`;
}

/* Voice playback engine (one shared audio element) */
let voiceAudio = null, voiceEl = null;
function bindVoicePlayers(root) {
  $$('[data-voice]', root).forEach(el => {
    const playBtn = $('[data-voice-play]', el);
    const bars = $$('[data-bar]', el);
    const durEl = $('[data-voice-dur]', el);
    const total = parseInt(el.dataset.dur || '0', 10) * 1000;
    playBtn.onclick = () => {
      if (voiceEl === el) { voiceAudio.pause(); return; }
      if (voiceAudio) { voiceAudio.pause(); }
      voiceAudio = voiceAudio && voiceEl === el ? voiceAudio : new Audio(el.dataset.voice);
      voiceEl = el;
      voiceAudio.onloadedmetadata = () => { if (!total && isFinite(voiceAudio.duration)) durEl.textContent = fmtClock(voiceAudio.duration * 1000); };
      voiceAudio.ontimeupdate = () => {
        const d = isFinite(voiceAudio.duration) && voiceAudio.duration ? voiceAudio.duration : (total || 1) / 1000;
        const p = voiceAudio.currentTime / d;
        bars.forEach((b, i) => b.classList.toggle('played', i / bars.length <= p));
      };
      voiceAudio.onended = () => { bars.forEach(b => b.classList.remove('played')); voiceEl = null; playBtn.innerHTML = icon('play'); };
      voiceAudio.play();
      playBtn.innerHTML = icon('pause');
    };
  });
}

/* ── events on the message list ────────────────────────────────────── */
function bindMessageEvents(slot) {
  $$('[data-lightbox]', slot).forEach(el => el.onclick = () => openLightbox(el.dataset.lightbox));
  $$('[data-lightbox-video]', slot).forEach(el => el.onclick = () => openLightbox(el.dataset.lightboxVideo, true));
  bindVoicePlayers(slot);

  $$('[data-jump]', slot).forEach(el => el.onclick = () => {
    const row = slot.querySelector(`[data-msg="${el.dataset.jump}"]`);
    if (row) { row.classList.add('hit'); row.scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => row.classList.remove('hit'), 1400); }
  });

  $$('[data-rx]', slot).forEach(el => el.onclick = () => toggleReaction(state.activeConv.id, el.dataset.msgId, el.dataset.rx).catch(e => toast(e.message, 'error')));

  $$('[data-msg]', slot).forEach(row => {
    const mid = row.dataset.msg;
    const msg = messages.find(x => x.id === mid);
    const act = row.querySelector('.msg-actions');
    if (!act || !msg) return;
    $('[data-act="react"]', act).onclick = e => openReactionPicker(e.currentTarget, mid);
    $('[data-act="reply"]', act).onclick = () => { replyTo = msg; renderReplyBar(); composerEl()?.focus(); };
    $('[data-act="copy"]', act)?.addEventListener('click', () => {
      navigator.clipboard?.writeText(msg.text || '').then(() => toast('Copied to clipboard', 'success', 1600));
    });
    $('[data-act="forward"]', act)?.addEventListener('click', () => forwardDialog(msg));
    $('[data-act="edit"]', act)?.addEventListener('click', () => editDialog(msg));
    $('[data-act="report"]', act)?.addEventListener('click', () => reportDialog(msg));
    const delBtn = $('[data-act="delete"]', act);
    if (delBtn) delBtn.onclick = async () => {
      const mine = msg.senderId === state.user.uid;
      if (mine) {
        const forEveryone = await confirmDialog({
          title: 'Delete message',
          message: 'Delete this message for everyone, or just for you?',
          okLabel: 'Delete for everyone', danger: true,
        });
        if (forEveryone) await deleteMessageForEveryone(state.activeConv.id, msg.id);
        else await deleteMessageForMe(state.activeConv.id, msg.id);
      } else {
        const ok = await confirmDialog({ title: 'Delete message', message: 'Remove this message from your chat?', okLabel: 'Delete for me', danger: true });
        if (ok) await deleteMessageForMe(state.activeConv.id, msg.id);
      }
    };
    /* long-press → same menu on touch */
    let pressTimer;
    row.addEventListener('touchstart', e => {
      pressTimer = setTimeout(() => { row.classList.add('menu-open'); }, 500);
    }, { passive: true });
    row.addEventListener('touchend', () => clearTimeout(pressTimer), { passive: true });
  });

  $$('[data-poll-card]', slot).forEach(el => hydratePoll(el, el.dataset.pollCard, el.dataset.pollText));
  $$('[data-quiz-card]', slot).forEach(el => hydrateQuiz(el, el.dataset.quizCard, el.dataset.quizFallback));

  /* game cards: Play Now opens the real game (and joins a room if invited) */
  $$('[data-game-play]', slot).forEach(b => b.onclick = async () => {
    const id = b.dataset.gamePlay;
    const row = b.closest('[data-msg]');
    const msg = messages.find(x => x.id === row?.dataset.msg) || olderMessages.find(x => x.id === row?.dataset.msg) || pendingRows.find(x => x.id === row?.dataset.msg);
    const meta = msg?.gameMeta || {};
    if (meta.invite?.roomId) {
      const { openRoom } = await import('./gameplay.js');
      openRoom(meta.invite.roomId, meta.id || id);
      return;
    }
    if (meta.builtin || ['chess', 'tictactoe', 'connect4'].includes(id)) {
      const { openGame } = await import('./gameplay.js');
      openGame(id);
    } else {
      const { getGame } = await import('./gamesdb.js');
      const g = meta.id ? await getGame(meta.id) : null;
      if (!g) { toast('That game is no longer available', 'info'); return; }
      const { runCommunityGame } = await import('./creator.js');
      runCommunityGame(g);
    }
  });
}

function openReactionPicker(anchor, mid) {
  const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
  const menu = contextMenu(QUICK.map(em => ({ icon: 'sparkles', label: `${em} ${em}`, onClick: () => toggleReaction(state.activeConv.id, mid, em).catch(e => toast(e.message, 'error')) })), anchor);
  /* replace labels with bare emoji rendering */
  $$('.menu-item span', menu).forEach((s, i) => { s.textContent = QUICK[i]; s.style.fontSize = '18px'; });
  $$('.menu-item svg', menu).forEach(s => s.remove());
}

async function editDialog(msg) {
  const m = openModal({
    title: 'Edit message',
    body: `<textarea id="editTa" style="width:100%;min-height:110px;border:1px solid var(--border);border-radius:12px;padding:12px;background:var(--surface-2);outline:0;resize:vertical;font:inherit">${esc(msg.text)}</textarea>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button><button class="btn btn-primary btn-sm" data-save>Save</button>`,
  });
  $('[data-cancel]', m.el).onclick = m.close;
  $('[data-save]', m.el).onclick = async () => {
    const t = $('#editTa', m.el).value.trim();
    if (!t) return;
    await editMessage(state.activeConv.id, msg.id, t);
    m.close();
    toast('Message updated', 'success', 1600);
  };
}

async function reportDialog(msg) {
  const m = openModal({
    title: 'Report message',
    body: `<p style="color:var(--text-2);font-size:14px;margin:2px 0 12px">Why are you reporting this message from <b>${esc(msg.senderName || 'this member')}</b>?</p>
      ${['Spam', 'Harassment or bullying', 'Hate speech', 'Inappropriate content', 'Something else'].map(r =>
        `<button class="q-opt" data-reason="${esc(r)}">${esc(r)}</button>`).join('')}`,
  });
  $$('#modalRoot .q-opt').forEach(b => b.onclick = async () => {
    const { reportTarget } = await import('./database.js');
    await reportTarget({ targetType: 'message', targetId: msg.id, conversationId: state.activeConv.id, reason: b.dataset.reason, details: msg.text || '' });
    m.close();
    toast('Report submitted — thank you', 'success');
  });
}

async function forwardDialog(msg) {
  const convs = state.convList.filter(c => c.id !== state.activeConv?.id);
  const m = openModal({
    title: 'Forward message',
    body: convs.length ? `<div style="display:grid;gap:2px">${convs.map(c => `
      <button class="item" data-fwd="${esc(c.id)}" data-fwd-type="${esc(c.type)}">
        ${avatarHTML(c.type === 'group' ? { displayName: c.name, photoURL: c.photoURL, username: c.name } : { displayName: c.peerName || c.displayName || 'Chat', photoURL: c.peerPhoto, username: c.peerUsername }, 'sm')}
        <span class="item-body"><span class="item-name">${esc(c.type === 'group' ? c.name : c.peerName || c.displayName || '')}</span></span>
        ${icon('forward')}
      </button>`).join('')}</div>`
      : emptyState({ iconName: 'send', title: 'No other chats', text: 'You need another conversation to forward to.' }),
  });
  $$('#modalRoot [data-fwd]').forEach(b => b.onclick = async () => {
    const payload = msg.type === 'text' ? { type: 'text', text: msg.text } : { ...msg, replyTo: null };
    delete payload.id; delete payload.createdAt; delete payload._pending; delete payload.reactions;
    try {
      if (b.dataset.fwdType === 'group') {
        await sendMessage(b.dataset.fwd, payload);
      } else {
        const target = convs.find(c => c.id === b.dataset.fwd);
        await sendDmFirstMessage(otherUid(target), payload);
      }
      m.close();
      toast('Forwarded', 'success', 1600);
    } catch (e) { toast(e.message, 'error'); }
  });
}

/* ── search within conversation ────────────────────────────────────── */
function toggleSearch() {
  const bar = $('[data-chat-search]');
  searchMode = !searchMode;
  bar.classList.toggle('hidden', !searchMode);
  if (searchMode) {
    $('input', bar).focus();
    $('input', bar).oninput = debounce(e => runConvSearch(e.target.value), 220);
  } else {
    $$('[data-msg].hit').forEach(el => el.classList.remove('hit'));
    $('[data-search-nav]').textContent = '';
  }
}
function runConvSearch(q) {
  q = q.trim().toLowerCase();
  const slot = $('[data-messages]');
  $$('.msg-row.hit', slot).forEach(el => el.classList.remove('hit'));
  searchHits = [];
  $('[data-search-nav]').textContent = '';
  if (!q) return;
  searchHits = messages.filter(m => {
    if (m.deleted) return false;
    const hay = (m.text || m.mediaName || '').toLowerCase();
    return hay.includes(q) || m.type === 'image' && 'photo'.includes(q)
      || m.type === 'video' && 'video'.includes(q)
      || m.type === 'audio' && 'voice audio'.includes(q)
      || m.type === 'file' && 'file document'.includes(q)
      || m.type === 'poll' && 'poll'.includes(q)
      || m.type === 'quiz' && 'quiz'.includes(q);
  });
  if (searchHits.length) {
    searchIdx = 0;
    jumpToHit(0);
  } else {
    $('[data-search-nav]').textContent = 'No results';
  }
}
function jumpToHit(i) {
  const m = searchHits[i];
  if (!m) return;
  searchIdx = i;
  $('[data-search-nav]').textContent = `${i + 1}/${searchHits.length}`;
  const row = $(`[data-msg="${m.id}"]`);
  if (row) {
    row.classList.add('hit');
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => row.classList.remove('hit'), 1600);
  }
}

/* ── composer ──────────────────────────────────────────────────────── */
function renderComposer() {
  const wrap = $('[data-composer]');
  const blocked = state.activeConv?.type === 'dm' && isBlocked(otherUid(state.activeConv));
  if (blocked) {
    wrap.innerHTML = `<div class="empty-state" style="padding:20px"><p style="margin:0">You blocked this user. Unblock them from Settings → Privacy or their profile to send messages.</p></div>`;
    return;
  }
  wrap.innerHTML = `
    <div data-attach-slot></div>
    <div class="composer" id="composer">
      <button class="icon-btn" data-c="emoji" title="Emoji">${icon('smile')}</button>
      <textarea id="composerInput" rows="1" placeholder="Type a message…" aria-label="Message"></textarea>
      <button class="icon-btn" data-c="attach" title="Attach">${icon('paperclip')}</button>
      <button class="icon-btn" data-c="image" title="Photo">${icon('image')}</button>
      <button class="send-btn" data-c="send" title="Send">${icon('send')}</button>
    </div>
    <div class="quick-row">
      <button class="quick-btn" data-c="image"><span data-icon="image"></span><span class="q-label">Photo</span></button>
      <button class="quick-btn" data-c="video"><span data-icon="video"></span><span class="q-label">Video</span></button>
      <button class="quick-btn" data-c="file"><span data-icon="file"></span><span class="q-label">File</span></button>
      <button class="quick-btn" data-c="poll"><span data-icon="bar-chart-3"></span><span class="q-label">Poll</span></button>
      <button class="quick-btn" data-c="quiz"><span data-icon="graduation-cap"></span><span class="q-label">Quiz</span></button>
      <button class="quick-btn" data-c="gif"><span class="gif-tag">GIF</span></button>
      <button class="quick-btn" data-c="games"><span data-icon="gamepad-2"></span><span class="q-label">Games</span></button>
    </div>`;

  const input = composerEl();
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 132)}px`;
    onTyping();
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitComposer(); }
  });
  input.addEventListener('blur', () => setTyping(state.activeConv.id, false));

  $$('[data-c]', wrap).forEach(btn => btn.onclick = () => composerAction(btn.dataset.c, btn));
  renderIcons(wrap);
}

const notifyTyping = throttle((on) => setTyping(state.activeConv?.id, on), 2200);
function onTyping() { notifyTyping(true); }

function composerAction(action, btn) {
  const conv = state.activeConv;
  switch (action) {
    case 'emoji': openEmojiPicker(btn); break;
    case 'attach': attachMenu(btn); break;
    case 'image': pickAndStage('image'); break;
    case 'video': pickAndStage('video'); break;
    case 'file': pickAndStage('file'); break;
    case 'poll': createPollDialog(conv); break;
    case 'quiz': createQuizDialog(conv); break;
    case 'gif': openMediaPicker(btn, picked => {
      deliver(state.activeConv, { type: picked.kind === 'stickers' ? 'sticker' : 'gif', mediaURL: picked.url, text: '' });
    }); break;
    case 'games': openGamePanel(btn); break;
    case 'send': submitComposer(); break;
    case 'cancel-rec': stopRecording(true).then(() => { recording = null; renderComposer(); toast('Recording discarded', 'info', 1600); }); break;
  }
}

function attachMenu(anchor) {
  const items = [
    { icon: 'image', label: 'Photo', onClick: () => pickAndStage('image') },
    { icon: 'video', label: 'Video', onClick: () => pickAndStage('video') },
    { icon: 'file', label: 'Document', onClick: () => pickAndStage('file') },
    { icon: 'mic', label: 'Voice message (hold mic or use 🎤)', onClick: () => startVoiceFlow() },
    '-',
    { icon: 'bar-chart-3', label: 'Create poll', onClick: () => createPollDialog(state.activeConv) },
    { icon: 'graduation-cap', label: 'Create quiz', onClick: () => createQuizDialog(state.activeConv) },
    { icon: 'gift', label: 'Send a GIF or sticker', onClick: () => composerAction('gif', anchor) },
    { icon: 'gamepad-2', label: 'Share a game', onClick: () => composerAction('games', anchor) },
  ];
  contextMenu(items, anchor);
}

function pickAndStage(kind) {
  const accepts = {
    image: 'image/*', video: 'video/*',
    file: '.pdf,.txt,.zip,.doc,.docx,.xls,.xlsx,.ppt,.pptx',
  };
  pickFile(accepts[kind], file => {
    const id = `up_${Date.now()}`;
    attachment = { file, kind, id, uploading: true, progress: 0 };
    renderAttachment();
    uploadAny(file, p => {
      attachment && (attachment.progress = p);
      const bar = $('#attachSlotBar');
      if (bar) bar.style.width = `${p}%`;
    }, id).then(({ kind: k, result }) => {
      attachment = { ...attachment, uploading: false, kind: k, url: result.secure_url, name: file.name, size: result.bytes, duration: result.duration, result };
      renderAttachment();
    }).catch(err => {
      if (err.message?.includes('cancel')) { attachment = null; renderAttachment(); return; }
      attachment = null; renderAttachment();
      toast(err.message, 'error');
    });
  });
}

function renderAttachment() {
  const slot = $('[data-attach-slot]');
  if (!slot) return;
  if (!attachment) { slot.innerHTML = ''; return; }
  if (attachment.uploading) {
    slot.innerHTML = `<div class="uploading-chip">
      <span class="attach-thumb">${icon(detectIcon(attachment.kind))}</span>
      <div class="attach-info"><div class="attach-name">${esc(attachment.file.name)}</div>
      <div class="attach-sub">Uploading… ${attachment.progress}%</div></div>
      <div class="upload-bar"><i id="attachSlotBar" style="width:${attachment.progress}%"></i></div>
      <button class="up-cancel" data-up-cancel title="Cancel upload">${icon('x')}</button>
    </div>`;
    renderIcons(slot);
    $('[data-up-cancel]', slot).onclick = () => { cancelUpload(attachment.id); attachment = null; renderAttachment(); };
    return;
  }
  slot.innerHTML = `<div class="attach-bar">
    <div class="attach-preview">
      <span class="attach-thumb">${attachment.kind === 'image' ? `<img src="${esc(imgThumb(attachment.url, 160))}"/>` : icon(detectIcon(attachment.kind))}</span>
      <div class="attach-info">
        <input class="attach-input" id="attachCaption" placeholder="Add a caption…" maxlength="300"/>
        <div class="attach-sub">${esc(attachment.name || attachment.kind)} · ${fmtBytes(attachment.size)}</div>
      </div>
      <button class="icon-btn" data-attach-remove>${icon('trash-2')}</button>
    </div>
    <button class="btn btn-primary btn-sm" data-attach-send>Send</button>
  </div>`;
  renderIcons(slot);
  $('[data-attach-remove]', slot).onclick = () => { attachment = null; renderAttachment(); };
  $('[data-attach-send]', slot).onclick = sendAttachment;
  $('#attachCaption', slot)?.focus();
}

function detectIcon(kind) {
  return { image: 'image', video: 'video', audio: 'mic', file: 'file-text' }[kind] || 'file';
}

async function sendAttachment() {
  const conv = state.activeConv;
  if (!attachment?.url) return;
  const caption = $('#attachCaption')?.value.trim() || '';
  const payload = {
    type: attachment.kind,
    mediaURL: attachment.url,
    mediaName: attachment.name,
    mediaSize: attachment.size,
    ...(attachment.duration ? { mediaDuration: attachment.duration } : {}),
    text: caption,
  };
  attachment = null;
  renderAttachment();
  await deliver(conv, payload);
}

/* ── emoji picker ──────────────────────────────────────────────────── */
function openEmojiPicker(anchor) {
  const pk = $('#emojiPicker');
  pk.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  positionPicker(pk, anchor);
  buildEmojiPicker(em => {
    if (emojiTarget === 'composer') {
      const input = composerEl();
      if (!input) return;
      const { selectionStart: s, selectionEnd: e2, value } = input;
      input.value = value.slice(0, s) + em + value.slice(e2);
      input.selectionStart = input.selectionEnd = s + em.length;
      input.focus();
    } else if (emojiTarget.startsWith('rx:')) {
      const mid = emojiTarget.slice(3);
      toggleReaction(state.activeConv.id, mid, em).catch(e => toast(e.message, 'error'));
    }
  });
  const closer = e => {
    if (!pk.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) {
      pk.classList.add('hidden');
      document.removeEventListener('mousedown', closer);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', closer), 0);
}
function positionPicker(pk, anchor) {
  const r = anchor.getBoundingClientRect();
  const pw = pk.offsetWidth, ph = pk.offsetHeight;
  let x = Math.min(r.left, innerWidth - pw - 12);
  let y = r.top - ph - 8;
  if (y < 10) y = r.bottom + 8;
  if (y + ph > innerHeight - 8) y = Math.max(10, innerHeight - ph - 10);
  pk.style.left = `${Math.max(10, x)}px`;
  pk.style.top = `${y}px`;
}

/* ── GIF / sticker picker (klipy.js) ───────────────────────────────── */
/* The shared media panel (GIFs + stickers + categories + search) lives in
   klipy.js; the composer opens it with openMediaPicker(). */

/* the mandatory private-chat gate: offer to send the friend request */
function showFriendGateDialog(conv, message) {
  const uid = otherUid(conv);
  const name = peerProfile?.displayName || 'this person';
  const m = openModal({
    title: 'Become friends first',
    body: `<div class="friend-gate">
      <p>${esc(message)}</p>
      <p class="muted" style="font-size:13.5px">Private chats unlock as soon as ${esc(name)} accepts your request.</p>
    </div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-fg-close>Not now</button>
      <button class="btn btn-primary btn-sm" data-fg-send>${icon('user-plus')} Send friend request</button>`,
  });
  renderIcons(m.el);
  $('[data-fg-close]', m.el).onclick = m.close;
  $('[data-fg-send]', m.el).onclick = async () => {
    try {
      const { sendFriendRequest, getUser } = await import('./database.js');
      const profile = await getUser(uid);
      if (!profile) { toast('User not found', 'error'); return; }
      const res = await sendFriendRequest(profile);
      m.close();
      toast(res.instant ? `${profile.displayName} is now your friend` : `Request sent to ${profile.displayName}`, 'success');
    } catch (e) { toast(e.message, 'error'); }
  };
}

/* ── voice message flow ────────────────────────────────────────────── */
async function startVoiceFlow() {
  const conv = state.activeConv;
  try {
    await startRecording(ms => {
      const send = $('[data-c="send"]');
      if (send) send.title = `Recording… ${fmtClock(ms)}`;
    });
    /* swap send button into "stop & send" mode */
    const send = $('[data-c="send"]');
    send.classList.add('mic-mode');
    send.innerHTML = icon('square');
    send.onclick = async () => {
      const res = await stopRecording(false);
      send.classList.remove('mic-mode');
      send.innerHTML = icon('send');
      send.onclick = () => composerAction('send');
      if (!res) return;
      toast('Uploading voice message…', 'info', 1800);
      const file = new File([res.blob], `voice_${Date.now()}.${res.ext}`, { type: res.blob.type });
      try {
        const { result } = await uploadAny(file, () => {});
        await deliver(conv, { type: 'audio', mediaURL: result.secure_url, mediaDuration: Math.round(res.ms / 1000), mediaSize: res.blob.size });
      } catch (e) { toast(`Voice message failed: ${e.message}`, 'error'); }
    };
  } catch (e) {
    toast(e.message || 'Microphone unavailable', 'error');
  }
}

/* ── reply bar ─────────────────────────────────────────────────────── */
function renderReplyBar() {
  const slot = $('[data-attach-slot]');
  if (!slot) return;
  if (!replyTo) return;
  if (attachment) { toast('Send or remove the attachment first', 'info', 2200); replyTo = null; return; }
  slot.innerHTML = `<div class="attach-bar" style="border-left:3px solid var(--primary)">
    <div class="attach-preview">
      <span class="attach-thumb">${icon('reply')}</span>
      <div class="attach-info">
        <div class="attach-name" style="color:var(--primary)">${esc(replyTo.senderName || 'Message')}</div>
        <div class="attach-sub ellipsis">${esc(shortPreview(replyTo))}</div>
      </div>
      <button class="icon-btn" data-reply-cancel>${icon('x')}</button>
    </div>
  </div>`;
  renderIcons(slot);
  $('[data-reply-cancel]', slot).onclick = () => { replyTo = null; renderReplyBarClear(); composerEl()?.focus(); };
  composerEl()?.focus();
}
function renderReplyBarClear() { const s = $('[data-attach-slot]'); if (s && !attachment) s.innerHTML = ''; }

/* ── send pipeline with offline outbox ─────────────────────────────── */
const OUTBOX_KEY = 'geechat.outbox';
function loadOutbox() { try { return JSON.parse(localStorage.getItem(OUTBOX_KEY)) || []; } catch { return []; } }
function saveOutbox(list) { try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(list.slice(0, 50))); } catch { /* */ } }

function stagePending(conv, payload) {
  /* offline queue: keep text rows visible locally until connectivity returns */
  pendingRows.push({
    _pending: true, _failed: !state.online, id: `tmp_${Date.now()}`,
    senderId: state.user.uid, senderName: state.me.displayName,
    ...payload, createdAt: null, clientTime: Date.now(),
  });
  renderMessages();
  const s = scrollEl(); if (s) s.scrollTop = s.scrollHeight;
}

export async function deliver(conv, payload, opts = {}) {
  if (!payload.text?.trim() && !payload.mediaURL && !payload.pollId && !payload.quizId && !payload.gameMeta) return;
  try {
    let id;
    if (conv.type === 'dm') id = await sendDmFirstMessage(otherUid(conv), payload);
    else id = await sendMessage(conv.id, payload);
    replyTo = null;
    renderReplyBarClear();
    return id;
  } catch (err) {
    /* friendship gate: new private chats need an accepted friend request */
    if (err?.code === 'friend-gate' || /friend request and wait/i.test(err?.message || '')) {
      showFriendGateDialog(conv, err.message);
      return null;
    }
    console.warn('send failed', err);
    if (payload.type === 'text') {
      const ob = loadOutbox();
      ob.push({ convId: conv.type === 'dm' ? conv.id : conv.id, convType: conv.type, peerUid: conv.type === 'dm' ? otherUid(conv) : null, payload, at: Date.now() });
      saveOutbox(ob);
      stagePending(conv, { ...payload, _failed: !state.online });
      toast(state.online ? 'Message queued — will retry' : 'Offline — message saved and will send when you reconnect', 'info', 4200);
      bus.emit('chat:queued');
    } else {
      toast(err.message || 'Could not send — check your connection', 'error');
    }
    return null;
  }
}

function submitComposer() {
  const conv = state.activeConv;
  const input = composerEl();
  if (!conv || !input) return;
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  input.style.height = 'auto';
  setTyping(conv.id, false);
  if (replyTo) {
    deliver(conv, {
      type: 'text', text,
      replyTo: { id: replyTo.id, text: shortPreview(replyTo), senderName: replyTo.senderName, type: replyTo.type },
    });
  } else {
    deliver(conv, { type: 'text', text });
  }
  input.focus();
}

export async function flushOutbox() {
  const ob = loadOutbox();
  if (!ob.length) return;
  const remaining = [];
  for (const item of ob) {
    try {
      /* ids that carry a path fragment can never deliver — recover or drop */
      const convId = item.convId?.includes('/') ? item.convId.split('/')[0] : item.convId;
      const peerUid = item.peerUid?.includes('/') ? item.peerUid.split('/')[0] : item.peerUid;
      if (!convId && item.convType !== 'dm') { continue; }
      if (item.convType === 'dm') await sendDmFirstMessage(peerUid, item.payload);
      else await sendMessage(convId, item.payload);
    } catch {
      remaining.push(item);
    }
  }
  saveOutbox(remaining);
  if (ob.length > remaining.length) {
    toast(`${ob.length - remaining.length} queued message${ob.length - remaining.length > 1 ? 's' : ''} delivered`, 'success');
    pendingRows = [];
    renderMessages();
  }
}
bus.on('net:online', () => flushOutbox());

/* ── conversation options menu ─────────────────────────────────────── */
function convMenu(e) {
  const conv = state.activeConv;
  const items = [
    { icon: 'search', label: 'Search in conversation', onClick: () => { if (!searchMode) toggleSearch(); } },
    { icon: 'info', label: 'Conversation info', onClick: () => window.app?.openConvInfo(conv) },
    '-',
    { icon: 'flag', label: 'Report conversation', onClick: async () => {
      const { reportTarget } = await import('./database.js');
      await reportTarget({ targetType: 'conversation', targetId: conv.id, conversationId: conv.id, reason: 'Reported from chat' });
      toast('Report submitted', 'success');
    } },
  ];
  if (conv.type === 'group') {
    items.push('-', { icon: 'log-out', label: 'Leave group', danger: true, onClick: () => window.app?.leaveGroupFlow(conv) });
  } else {
    const uid = otherUid(conv);
    const blocked = isBlocked(uid);
    items.push('-', blocked
      ? { icon: 'shield-off', label: 'Unblock user', onClick: async () => { const { unblockUser } = await import('./database.js'); await unblockUser(uid); toast('User unblocked', 'success'); } }
      : { icon: 'shield', label: 'Block user', danger: true, onClick: async () => {
          const ok = await confirmDialog({ title: 'Block user', message: 'They will no longer be able to message you or appear in search.', okLabel: 'Block', danger: true });
          if (ok) { const { blockUser } = await import('./database.js'); await blockUser(uid); toast('User blocked', 'success'); }
        } });
  }
  contextMenu(items, e.currentTarget);
}

/* typing expiry ticker (updates group header text without extra reads) */
setInterval(() => {
  if (state.activeConv?.type === 'group' && convMeta) {
    const anyTyping = Object.entries(convMeta.typing || {}).some(([uid, exp]) => uid !== state.user.uid && exp > Date.now());
    const sub = $('[data-head-sub]');
    if (sub && anyTyping && !sub.querySelector('.typing-dot')) renderHeadSubTyping();
    else if (sub && !anyTyping && sub.querySelector('.typing-dot')) renderHeadSubTyping();
  }
}, 1500);

/* keyboard-aware composer on mobile */
if (window.visualViewport) {
  const vv = window.visualViewport;
  const onResize = () => {
    const s = scrollEl();
    if (s && state.activeConv) s.scrollTop = s.scrollHeight;
    document.body.classList.toggle('kb-open', (innerHeight - vv.height) > 120);
  };
  vv.addEventListener('resize', debounce(onResize, 120));
}

/* expose for other modules (real functions, not empty stubs) */
window.polls = { ...(window.polls || {}), hydrate: hydratePoll, createDialog: createPollDialog };
window.quizzes = { ...(window.quizzes || {}), hydrate: hydrateQuiz, createDialog: createQuizDialog, openRunner: openQuizRunner };
