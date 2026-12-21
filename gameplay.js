/* GeeChat Games — gameplay.js
   The live game screen (multiplayer & solo vs AI).

   Layout follows the GeeChat Games multiplayer reference: header with the
   games brand + circular back button, a "BEST OF N" scoreboard with round
   pips, player cards on both sides (avatar, rank badge, streak, score,
   countdown timer, turn indicator), the board in the centre, quick-chat
   reactions under the board and Forfeit/Rematch + Chat controls.

   Multiplayer state lives in Firestore (gameRooms) and streams in real
   time; turn changes are transactional, so conflicting or out-of-turn
   moves can never both land. Solo mode runs the same engines locally. */

import { state, bus } from './store.js';
import {
  engineFor, GAME_META, mySymbol, symbolsFor,
  watchRoom, submitMove, finalizeMatch, forfeitRoom, claimTimeoutWin,
  requestRematch, startRematchIfReady, cancelRoom,
  watchRoomChat, sendRoomChat, joinRoomPresence, watchClockOffset,
  rankOf, bumpGamePlays,
} from './gamesdb.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, toast, openModal, confirmDialog,
  fmtClock, contextMenu,
} from './ui.js';
import { TicTacToe } from './engine-ttt.js';
import { ConnectFour } from './engine-c4.js';
import { Chess } from './engine-chess.js';

const ENGINES = { ttt: TicTacToe, c4: ConnectFour, chess: Chess };
window.__GEE_ENGINES = ENGINES;

let session = null;   // active session object
let uiTimer = null;
let clockOff = 0;
let chatUnsub = null;
let presenceOff = null;
let oppGoneAt = 0;

const QUICK_REACTIONS = ['Good game!', 'Well played!', 'Nice move!', 'GG', '🔥', '😂', '👏'];

function myUid() { return state.user?.uid || ''; }

/* ═══════════ PUBLIC ENTRY POINTS ═══════════ */
export function openGame(gameId, opts = {}) {
  const meta = GAME_META[gameId];
  if (!meta) { toast('Unknown game', 'error'); return; }
  if (opts.roomId) return openRoom(opts.roomId, gameId);
  showModeDialog(gameId, opts);
}

export function openRoom(roomId, gameId) {
  startSession({ kind: 'room', roomId, gameId: gameId || 'chess' });
}

export function teardownGame() {
  clearInterval(uiTimer);
  if (session?._esc) document.removeEventListener('keydown', session._esc);
  chatUnsub?.(); chatUnsub = null;
  presenceOff?.(); presenceOff = null;
  session = null;
  $('#gameScreen')?.classList.add('hidden');
}

/* ═══════════ MODE CHOOSER ═══════════ */
function showModeDialog(gameId, opts = {}) {
  const meta = GAME_META[gameId];
  const m = openModal({
    title: `${meta.name} — how do you want to play?`,
    body: `
      <div class="mode-grid">
        <button class="mode-card" data-mode="ai">
          <span class="mode-ico">${icon('bot')}</span>
          <b>Play vs AI</b><small>Easy · Medium · Hard</small>
        </button>
        <button class="mode-card" data-mode="public">
          <span class="mode-ico">${icon('globe')}</span>
          <b>Quick match</b><small>Random player worldwide</small>
        </button>
        <button class="mode-card" data-mode="friend">
          <span class="mode-ico">${icon('user-plus')}</span>
          <b>Invite a friend</b><small>Send an invitation in chat</small>
        </button>
        <button class="mode-card" data-mode="private">
          <span class="mode-ico">${icon('key-round')}</span>
          <b>Private room</b><small>Share a room code</small>
        </button>
        <button class="mode-card" data-mode="join">
          <span class="mode-ico">${icon('door-open')}</span>
          <b>Join with code</b><small>Enter a friend's code</small>
        </button>
      </div>
      <div class="seg" id="bestOfSeg" style="margin-top:14px;justify-content:center">
        <button data-bo="1" class="active">Single</button>
        <button data-bo="3">Best of 3</button>
        <button data-bo="5">Best of 5</button>
      </div>`,
  });
  let bestOf = 1;
  $$('[data-bo]', m.el).forEach(b => b.onclick = () => {
    bestOf = +b.dataset.bo;
    $$('[data-bo]', m.el).forEach(x => x.classList.toggle('active', x === b));
  });
  const withBo = fn => () => { m.close(); fn(bestOf); };

  $('[data-mode="ai"]', m.el).onclick = withBo(bo => startSession({ kind: 'local', gameId, bestOf, difficulty: null }));
  $('[data-mode="public"]', m.el).onclick = withBo(async bo => {
    const { quickMatch } = await import('./gamesdb.js');
    toast('Looking for an opponent…', 'info', 2500);
    try { const room = await quickMatch(gameId); startSession({ kind: 'room', roomId: room.id, gameId }); }
    catch (e) { toast(e.message, 'error'); }
  });
  $('[data-mode="friend"]', m.el).onclick = withBo(bo => inviteFriendDialog(gameId, bo, m));
  $('[data-mode="private"]', m.el).onclick = withBo(async bo => {
    const { createRoom } = await import('./gamesdb.js');
    const room = await createRoom({ game: gameId, mode: 'private', visibility: 'private', bestOf: bo });
    startSession({ kind: 'room', roomId: room.id, gameId });
    const copy = async () => {
      const link = `${location.origin}${location.pathname}#game=${gameId}&room=${room.id}&code=${room.code}`;
      try { await navigator.clipboard.writeText(`${room.code} — join me in ${meta.name} on GeeChat Games: ${link}`); toast('Invitation copied to clipboard', 'success'); }
      catch { toast(`Room code: ${room.code}`, 'info', 6000); }
    };
    copy();
  });
  $('[data-mode="join"]', m.el).onclick = withBo(async bo => {
    const { joinByCode } = await import('./gamesdb.js');
    const { promptDialog } = await import('./ui.js');
    m.close();
    const code = await promptDialog({ title: 'Join a private room', label: 'Room code', placeholder: 'ABC123', okLabel: 'Join' });
    if (!code) return;
    try {
      const room = await joinByCode(code);
      startSession({ kind: 'room', roomId: room.id, gameId: room.game || gameId });
    } catch (e) { toast(e.message, 'error'); }
  });
}

async function inviteFriendDialog(gameId, bestOf, modeModal) {
  const { createRoom, sendGameInvitation } = await import('./gamesdb.js');
  const friends = state.friends || [];
  const m = openModal({
    title: 'Invite a friend',
    body: friends.length ? `<div style="display:grid;gap:2px">${friends.map(f => `
      <button class="item" data-inv="${esc(f.uid)}">
        ${avatarHTML(f, 'sm')}
        <span class="item-body"><span class="item-name">${esc(f.displayName)}</span><span class="item-preview">@${esc(f.username)}</span></span>
        ${icon('send')}
      </button>`).join('')}</div>`
      : `<div class="picker-note">${icon('users')}<div>Add friends first — invitations are sent through your friends list.</div></div>`,
  });
  modeModal?.close();
  $$('[data-inv]', m.el).forEach(b => b.onclick = async () => {
    const f = friends.find(x => x.uid === b.dataset.inv);
    if (!f) return;
    try {
      const room = await createRoom({ game: gameId, mode: 'private', visibility: 'private', bestOf });
      await sendGameInvitation({ toUid: f.uid, toName: f.displayName, game: gameId, roomId: room.id, roomCode: room.code, bestOf });
      m.close();
      startSession({ kind: 'room', roomId: room.id, gameId });
      toast(`Invitation sent to ${f.displayName}`, 'success');
    } catch (e) { toast(e.message, 'error'); }
  });
}

/* ═══════════ SESSION BOOTSTRAP ═══════════ */
function baseSession(partial) {
  return {
    kind: 'room', roomId: '', gameId: 'chess',
    bestOf: 1, difficulty: 'medium',
    room: null, state: null, symbols: { host: '', guest: '' },
    selected: -1, over: false, drawMode: false,
    ...partial,
  };
}

function startSession(partial) {
  teardownGame();
  session = baseSession(partial);
  const meta = GAME_META[session.gameId];
  const gs = ensureGameScreen();
  gs.classList.remove('hidden');
  gs.dataset.game = session.gameId;
  /* Escape always offers the way out */
  session._esc = e => { if (e.key === 'Escape' && session) backFromGame(); };
  document.addEventListener('keydown', session._esc);
  renderSkeleton();
  watchClockOffset(v => { clockOff = v || 0; });

  bumpGamePlays(session.gameId).catch(() => { });

  if (session.kind === 'room') {
    session.unsub = watchRoom(session.roomId, room => {
      if (!room) {
        if (session && !session.over) { toast('The room was closed', 'info'); closeGameScreen(); }
        return;
      }
      session.room = room;
      if (room.status === 'waiting') renderWaiting();
      else if (room.status === 'active') {
        session.state = room.state;
        session.symbols = symbolsFor(room);
        session.over = false;
        if (!presenceOff) presenceOff = joinRoomPresence(room.id, myUid(), () => {
          oppGoneAt = Date.now();
          toast('Your opponent disconnected — they have 60s to return.', 'info', 6000);
        });
        /* safety net: if the position is over but finalization failed, retry */
        if (session.state) {
          const engine = engineFor(room.game);
          const st = engine.status(session.state, room.positions || null);
          if (st.over) {
            const sym = mySymbol(room);
            const winner = !st.result || st.result === 'draw' ? 'draw'
              : st.result === sym ? (myUid() === room.hostUid ? 'host' : 'guest')
                : (myUid() === room.hostUid ? 'guest' : 'host');
            finalizeAfterMove(room, winner, st.reason);
          }
        }
        renderLive();
      } else if (room.status === 'finished') {
        session.state = room.state;
        session.symbols = symbolsFor(room);
        /* let me know when the opponent asks for a rematch */
        const oppUid = state.user?.uid === room.hostUid ? room.guestUid : room.hostUid;
        if (oppUid && room.rematch?.[oppUid] && !session._rematchToastShown) {
          session._rematchToastShown = true;
          toast(`${room.guestUid === oppUid ? room.guestName : room.hostName} wants a rematch — tap Rematch!`, 'info', 6000);
        }
        renderLive();
        showResult(room.result);
      } else if (room.status === 'abandoned') {
        toast('The match was abandoned', 'info');
        closeGameScreen();
      }
      renderScoreboard();
    });
    chatUnsub = watchRoomChat(session.roomId, msgs => {
      session.chat = msgs;
      renderChatDrawer();
    });
  } else {
    /* local AI session */
    session.state = ENGINES[GAME_META[session.gameId].engine].initial();
    session.symbols = { host: GAME_META[session.gameId].symbols[0], guest: GAME_META[session.gameId].symbols[1] };
    session.scores = { host: 0, guest: 0 };
    session.matchNo = 1;
    session.turnDeadline = Date.now() + 30000;
    if (!session.difficulty) askDifficulty();
    renderLive();
    renderScoreboard();
  }
}

function askDifficulty() {
  const m = openModal({
    title: 'Choose AI difficulty',
    body: `<div class="mode-grid">
      <button class="mode-card" data-d="easy"><span class="mode-ico">${icon('smile')}</span><b>Easy</b><small>Learns as it goes</small></button>
      <button class="mode-card" data-d="medium"><span class="mode-ico">${icon('zap')}</span><b>Medium</b><small>Solid club player</small></button>
      <button class="mode-card" data-d="hard"><span class="mode-ico">${icon('flame')}</span><b>Hard</b><small>Brings its best moves</small></button>
    </div>`,
    onClose: () => { if (!session?.difficulty) session.difficulty = 'medium'; },
  });
  $$('[data-d]', m.el).forEach(b => b.onclick = () => {
    session.difficulty = b.dataset.d;
    m.close();
    toast(`AI difficulty: ${session.difficulty}`, 'info', 1800);
    renderLive();
  });
}

/* ═══════════ SCREEN SHELL ═══════════ */
function ensureGameScreen() {
  let gs = $('#gameScreen');
  if (gs) return gs;
  gs = document.createElement('div');
  gs.id = 'gameScreen';
  gs.className = 'game-screen hidden';
  gs.setAttribute('role', 'application');
  gs.setAttribute('aria-label', 'GeeChat Games');
  gs.innerHTML = `
    <div class="gs-decor" aria-hidden="true"><i></i><i></i></div>
    <header class="gs-head">
      <div class="gs-brand">
        <span class="gs-logo" data-glogo></span>
        <span class="gs-wordmark">Gee<b>Chat</b> <em>Games</em></span>
      </div>
      <button class="gs-back" data-gs-back aria-label="Back to Games">${icon('arrow-left')}</button>
    </header>
    <div class="gs-body scroll-y" data-gs-body></div>
    <div class="gs-chat-drawer hidden" data-gs-drawer aria-label="Game chat"></div>`;
  document.body.appendChild(gs);
  $('[data-gs-back]', gs).onclick = backFromGame;
  paintGameLogo(gs);
  return gs;
}

function paintGameLogo(gs) {
  const slot = gs.querySelector('[data-glogo]');
  if (!slot) return;
  slot.innerHTML = `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <defs><linearGradient id="gsg1" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
      <stop stop-color="#54D99A"/><stop offset="1" stop-color="#168B50"/></linearGradient></defs>
    <rect x="3" y="8" width="58" height="48" rx="18" fill="url(#gsg1)"/>
    <path d="M20 26h6m-3-3v6" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
    <circle cx="41" cy="25" r="3.4" fill="#fff"/><circle cx="48" cy="31" r="3.4" fill="#fff"/>
    <rect x="14" y="38" width="36" height="4" rx="2" fill="#fff" opacity=".55"/>
  </svg>`;
}

function renderSkeleton() {
  const body = $('[data-gs-body]');
  body.innerHTML = `<div class="gs-loading"><span class="skeleton" style="width:180px;height:26px;display:block"></span>
    <span class="skeleton" style="width:min(420px,70vw);aspect-ratio:1;display:block"></span></div>`;
}

function closeGameScreen() {
  const finish = teardownGame;
  finish();
}

async function backFromGame() {
  const s = session;
  if (!s) { teardownGame(); return; }
  if (s.kind === 'room' && s.room && !s.over) {
    const active = s.room.status === 'active';
    const ok = await confirmDialog({
      title: 'Leave the match?',
      message: active
        ? 'Leaving now counts as a forfeit and your opponent wins the round. Leave?'
        : 'Your room will stay open so your opponent can join — you can return any time.',
      okLabel: active ? 'Forfeit & leave' : 'Leave room', danger: active,
    });
    if (!ok) return;
    if (active) { await forfeitRoom(s.room).catch(() => { }); }
    else if (s.room.status === 'waiting' && s.room.hostUid === myUid()) { await cancelRoom(s.room.id).catch(() => { }); }
  }
  bus.emit('games:open');
  teardownGame();
}

/* ═══════════ RENDER: waiting room ═══════════ */
function renderWaiting() {
  const r = session.room;
  const body = $('[data-gs-body]');
  const isHost = r.hostUid === myUid();
  const codeHtml = r.mode === 'private'
    ? `<div class="gs-code"><span>Room code</span><b>${esc(r.code || '—')}</b>
        <button class="btn btn-secondary btn-sm" data-copy-code>${icon('copy')} Copy invitation</button></div>`
    : '';
  body.innerHTML = `
    <div class="gs-waiting card glass">
      <div class="gs-vs">${avatarHTML({ displayName: r.hostName, photoURL: r.hostPhoto, username: r.hostUsername }, 'lg')}
        <span class="gs-vs-x">${icon('loader-2')}<small>waiting…</small></span>
        <span class="avatar lg gs-empty-av">${icon('user')}</span></div>
      <h3>${isHost ? 'Share this room to start playing' : 'Waiting for the host to start'}</h3>
      <p class="muted">${isHost ? `Playing ${esc(GAME_META[r.game].name)}${r.bestOf > 1 ? ` · best of ${r.bestOf}` : ''}. The match starts the moment your opponent joins.` : 'You\'re in! The match begins right away.'}</p>
      ${codeHtml}
      <div class="row-gap" style="justify-content:center;margin-top:8px">
        ${isHost ? `<button class="btn btn-secondary btn-sm" data-cancel-room>${icon('trash-2')} Cancel room</button>` : `<button class="btn btn-secondary btn-sm" data-leave-wait>${icon('log-out')} Leave</button>`}
      </div>
    </div>`;
  renderIcons(body);
  $('[data-copy-code]', body)?.addEventListener('click', async () => {
    const link = `${location.origin}${location.pathname}#game=${r.game}&room=${r.id}&code=${r.code}`;
    try { await navigator.clipboard.writeText(`${r.code} — join me in ${GAME_META[r.game].name} on GeeChat Games: ${link}`); toast('Invitation copied', 'success'); }
    catch { toast(`Room code: ${r.code}`, 'info', 6000); }
  });
  $('[data-cancel-room]', body)?.addEventListener('click', async () => { await cancelRoom(r.id); bus.emit('games:open'); teardownGame(); });
  $('[data-leave-wait]', body)?.addEventListener('click', () => { bus.emit('games:open'); teardownGame(); });
}

/* ═══════════ RENDER: live match ═══════════ */
function renderLive() {
  const s = session;
  const r = s.room;
  const body = $('[data-gs-body]');
  const meta = GAME_META[s.gameId];

  const meHost = !r || myUid() === r.hostUid;
  const mine = meHost ? {
    name: r?.hostName || state.me?.displayName || 'You',
    photo: r?.hostPhoto || state.me?.photoURL || '',
    uid: r?.hostUid || myUid(),
    rank: r ? rankLabel(r.hostRank) : rankLabel(rankOf(state.me).tier),
    streak: r?.guestUid ? (meHost ? r.hostStreak : r.guestStreak) || 0 : 0,
  } : {
    name: r?.guestName || 'Opponent', photo: r?.guestPhoto || '', uid: r?.guestUid || '',
    rank: rankLabel(r?.guestRank || 0), streak: r?.guestStreak || 0,
  };
  const other = meHost ? {
    name: r?.guestName || 'Waiting…', photo: r?.guestPhoto || '', uid: r?.guestUid || '',
    rank: rankLabel(r?.guestRank || 0), streak: r?.guestStreak || 0,
  } : {
    name: r?.hostName || 'Host', photo: r?.hostPhoto || '', uid: r?.hostUid || '',
    rank: rankLabel(r?.hostRank || 0), streak: r?.hostStreak || 0,
  };
  if (s.kind === 'local') {
    mine.name = `${state.me?.displayName || 'You'} (You)`;
    mine.uid = state.user?.uid || '';
    mine.photo = state.me?.photoURL || '';
    other.name = `AI · ${s.difficulty}`;
    other.uid = '';
    other.rank = rankLabel(s.difficulty === 'hard' ? 'diamond' : s.difficulty === 'medium' ? 'silver' : 'bronze');
  }

  const sym = r ? s.symbols : s.symbols;
  const mySym = r ? (myUid() === r.hostUid ? sym.host : sym.guest) : sym.host;
  const myTurn = s.state?.turn === mySym && !s.over;
  const left = {
    ...mine, sym: mySym, isTurn: myTurn,
    score: r ? (r.scores?.[meHost ? 'host' : 'guest'] || 0) : (s.scores?.host || 0),
    deadline: myTurn ? currentDeadline() : 0,
  };
  const oppSym = mySym === meta.symbols[0] ? meta.symbols[1] : meta.symbols[0];
  const right = {
    ...other, sym: oppSym, isTurn: s.state?.turn === oppSym && !s.over,
    score: r ? (r.scores?.[meHost ? 'guest' : 'host'] || 0) : (s.scores?.guest || 0),
    deadline: !myTurn && s.state?.turn === oppSym ? currentDeadline() : 0,
  };

  body.innerHTML = `
    <div class="gs-scorebar" data-scorebar></div>
    <div class="gs-stage game-${s.gameId}">
      <aside class="gs-player ${left.isTurn ? 'turn-me' : ''}" data-pc="me"></aside>
      <div class="gs-board-wrap">
        <div class="gs-board-slot" data-board role="grid" aria-label="${esc(meta.name)} board"></div>
        <div class="gs-quickchat" data-quickchat></div>
        <div class="gs-controls">
          <button class="gs-btn gs-btn-primary" data-gs-forfeit>${s.over ? `${icon('rotate-ccw')} Rematch` : `${icon('flag')} Forfeit`}</button>
          ${r ? `<button class="gs-btn gs-btn-ghost" data-gs-chat>${icon('message-circle')} Chat</button>` : ''}
        </div>
        <div class="gs-status" data-gs-status aria-live="polite"></div>
      </div>
      <aside class="gs-player ${right.isTurn ? 'turn-opp' : ''}" data-pc="opp"></aside>
    </div>`;

  renderPlayerCard($('[data-pc="me"]', body), left, 'YOU');
  renderPlayerCard($('[data-pc="opp"]', body), right, s.kind === 'local' ? 'AI' : 'FRIEND');
  renderScorebar();
  renderQuickChat();
  renderBoard();
  renderStatus();
  bindControls();

  clearInterval(uiTimer);
  uiTimer = setInterval(() => {
    tickTimers();
    if (s.kind === 'room' && s.room?.status === 'active' && s.room.turnDeadline) checkTimeout();
    if (s.kind === 'local' && s.state && !s.over && s.state.turn !== meta.symbols[0]) aiMoveSoon();
  }, 450);
}

function rankLabel(tier) {
  const tiers = { bronze: 'BRONZE', silver: 'SILVER', gold: 'GOLD', platinum: 'PLATINUM', diamond: 'DIAMOND', master: 'MASTER' };
  return tiers[tier] || 'BRONZE';
}

function renderPlayerCard(el, p, tag) {
  if (!el) return;
  el.innerHTML = `
    <span class="gsp-tag ${p.isTurn ? 'on' : ''}">${esc(tag)}</span>
    <span class="gsp-avatar ${p.isTurn ? 'ring' : ''}">${p.uid ? avatarHTML({ displayName: p.name, photoURL: p.photo, username: '' }, 'lg') : `<span class="avatar lg bot-av">${icon('bot')}</span>`}</span>
    <b class="gsp-name">${esc(p.name)}</b>
    <span class="gsp-rank rank-${(p.rank || '').toLowerCase()}">${icon('medal')} ${esc(p.rank)}</span>
    <span class="gsp-streak">${p.streak ? `${icon('flame')} ${p.streak} Streak` : ''}</span>
    <span class="gsp-score ${p.sym === 'X' || p.sym === 'R' || p.sym === 'w' ? 'red' : 'blue'}">${p.score}</span>
    <span class="gsp-timer ${p.isTurn ? 'active' : ''}" data-timer="${p.isTurn ? 'me' : 'opp'}"><i></i><b>${p.deadline ? fmtClock(remaining(p.deadline)) : '∞'}</b></span>
    <span class="gsp-turn">${p.isTurn ? (p.uid === myUid() ? 'YOUR TURN' : 'THEIR MOVE') : 'INACTIVE'}</span>
    ${p.uid && p.uid !== myUid() ? `<button class="gsp-more icon-btn" title="Player options">${icon('more-horizontal')}</button>` : ''}`;
  renderIcons(el);
  el.querySelector('.gsp-more')?.addEventListener('click', e => playerMenu(e.currentTarget, p));
}

function playerMenu(anchor, p) {
  contextMenu([
    { icon: 'user', label: 'View profile', onClick: () => showPlayerProfile(p) },
    ...(isFriend(p.uid) ? [] : [{ icon: 'user-plus', label: 'Add friend', onClick: () => addFriendFromGame(p) }]),
    { icon: 'flag', label: 'Report player', onClick: () => reportPlayerFromGame(p) },
    '-',
    { icon: 'shield', label: 'Block player', danger: true, onClick: () => blockFromGame(p) },
  ], anchor);
}

function isFriend(uid) { return (state.friends || []).some(f => f.uid === uid); }

async function addFriendFromGame(p) {
  const { sendFriendRequest, getUser } = await import('./database.js');
  try {
    const profile = await getUser(p.uid);
    const res = await sendFriendRequest(profile);
    toast(res.instant ? 'Friend added' : `Request sent to ${profile.displayName}`, 'success');
  } catch (e) { toast(e.message, 'error'); }
}

async function reportPlayerFromGame(p) {
  const { reportTarget } = await import('./database.js');
  await reportTarget({ targetType: 'user', targetId: p.uid, reason: 'Reported from a game' });
  toast('Report submitted — thank you', 'success');
}

async function blockFromGame(p) {
  const ok = await confirmDialog({ title: 'Block player', message: 'They will no longer be able to message you or appear in search.', okLabel: 'Block', danger: true });
  if (!ok) return;
  const { blockUser } = await import('./database.js');
  await blockUser(p.uid);
  toast('Player blocked', 'success');
}

function showPlayerProfile(p) {
  import('./database.js').then(async ({ getUser }) => {
    const u = await getUser(p.uid);
    const { openModal: om, avatarHTML: av, renderIcons: ri, esc: e2, icon: ic } = await import('./ui.js');
    const stats = u?.stats;
    const m = om({
      title: 'Player profile',
      body: `
        <div class="profile-hero">${av(u || { displayName: p.name, photoURL: p.photo, username: '' }, '')}
          <div class="profile-id grow"><h2>${e2(p.name)}</h2><div class="uname">@${e2(u?.username || '')}</div>
          ${u?.bio ? `<div class="bio">${e2(u.bio)}</div>` : ''}</div></div>
        <div class="stat-row">
          <div class="stat"><b>${stats?.played ?? '—'}</b><span>Games</span></div>
          <div class="stat"><b>${stats?.wins ?? '—'}</b><span>Wins</span></div>
          <div class="stat"><b>${stats?.winRate != null ? stats.winRate + '%' : '—'}</b><span>Win rate</span></div>
          <div class="stat"><b>${stats?.streak ?? '—'}</b><span>Streak</span></div>
        </div>`,
    });
    ri(m.el);
  });
}

/* ── scoreboard ────────────────────────────────────────────────────── */
function renderScorebar() {
  const bar = $('[data-scorebar]');
  if (!bar) return;
  const s = session;
  const r = s.room;
  const bestOf = r?.bestOf || s.bestOf || 1;
  const scores = r ? (r.scores || {}) : (s.scores || {});
  const need = Math.ceil(bestOf / 2);
  const done = r?.status === 'finished';
  const meHost = !r || myUid() === r.hostUid;
  const myScore = meHost ? scores.host || 0 : scores.guest || 0;
  const opScore = meHost ? scores.guest || 0 : scores.host || 0;
  const matchNo = Math.min(r?.matchNo || s.matchNo || 1, bestOf);
  const pips = [];
  for (let i = 0; i < bestOf; i++) pips.push('<i></i>');
  bar.innerHTML = `
    <span class="gs-bestof">BEST OF ${bestOf}</span>
    <div class="gs-scoreline">
      <span class="gs-side-label">You</span>
      <span class="gs-pips me">${pips.join('')}</span>
      <b class="gs-score">${myScore} – ${opScore}</b>
      <span class="gs-pips opp">${pips.join('')}</span>
      <span class="gs-side-label">${s.kind === 'local' ? 'AI' : 'Friend'}</span>
    </div>
    <span class="gs-round">Round ${matchNo}<small>/${bestOf}</small>${done ? ' · finished' : ''}</span>`;
  /* first pips = my wins, then opponent's wins */
  bar.querySelectorAll('.gs-pips.me i').forEach((el, i) => el.className = i < myScore ? 'filled' : '');
  bar.querySelectorAll('.gs-pips.opp i').forEach((el, i) => el.className = i < opScore ? 'filled' : '');
}

function renderScoreboard() { renderScorebar(); }

/* ── quick chat + drawer ───────────────────────────────────────────── */
function renderQuickChat() {
  const box = $('[data-quickchat]');
  if (!box) return;
  box.innerHTML = `<span class="qc-label">QUICK CHAT</span>` + QUICK_REACTIONS.map((q, i) =>
    `<button class="qc-btn ${q.length > 4 ? 'qc-text' : ''}" data-qc="${i}" title="${esc(q)}">${/^[A-Za-z !]+$/.test(q) ? esc(q) : q}</button>`).join('');
  $$('[data-qc]', box).forEach(b => b.onclick = () => sendQuick(QUICK_REACTIONS[+b.dataset.qc]));
}

async function sendQuick(text) {
  if (session.kind === 'local') { toast(text, 'info', 1600); return; }
  if (!session.room) return;
  const { sendRoomChat } = await import('./gamesdb.js');
  try { await sendRoomChat(session.room.id, { quick: text }); } catch (e) { toast(e.message, 'error'); }
}

function renderChatDrawer() {
  const drawer = $('[data-gs-drawer]');
  if (!drawer || !session?.room) return;
  const msgs = session.chat || [];
  drawer.innerHTML = `
    <div class="gsd-head"><b>Match chat</b><button class="icon-btn" data-gsd-close aria-label="Close chat">${icon('x')}</button></div>
    <div class="gsd-list scroll-y">
      ${msgs.length ? msgs.map(m => `
        <div class="gsd-msg ${m.senderId === myUid() ? 'mine' : ''}">
          ${m.senderId !== myUid() ? avatarHTML({ displayName: m.senderName, photoURL: m.senderPhoto, username: '' }, 'xs') : ''}
          <div class="gsd-bubble">${esc(m.quick || m.text || '')}</div>
        </div>`).join('') : `<div class="picker-note" style="margin:20px auto">${icon('message-circle')}<div>Say hello — sportsmanship is free.</div></div>`}
    </div>
    <div class="gsd-compose">
      <input id="gsdInput" type="text" placeholder="Send a message…" maxlength="200" aria-label="Chat message"/>
      <button class="send-btn" data-gsd-send aria-label="Send">${icon('send')}</button>
    </div>`;
  renderIcons(drawer);
  $('[data-gsd-close]', drawer).onclick = () => drawer.classList.add('hidden');
  const send = () => {
    const inp = $('#gsdInput', drawer);
    const t = inp.value.trim();
    if (!t) return;
    inp.value = '';
    sendRoomChat(session.room.id, { text: t }).catch(e => toast(e.message, 'error'));
  };
  $('[data-gsd-send]', drawer).onclick = send;
  $('#gsdInput', drawer).onkeydown = e => { if (e.key === 'Enter') send(); };
  const list = $('.gsd-list', drawer);
  if (list) list.scrollTop = list.scrollHeight;
}

/* ── controls ──────────────────────────────────────────────────────── */
function bindControls() {
  const body = $('[data-gs-body]');
  $('[data-gs-forfeit]', body).onclick = async () => {
    const s = session;
    if (s.over || s.room?.status === 'finished') { doRematch(); return; }
    if (s.kind === 'local') {
      const ok = await confirmDialog({ title: 'Restart', message: 'Give up this round and restart the match?', okLabel: 'Restart', danger: true });
      if (ok) restartLocal(true);
      return;
    }
    const ok = await confirmDialog({ title: 'Forfeit', message: 'Forfeit this round? Your opponent wins it.', okLabel: 'Forfeit', danger: true });
    if (!ok || !s.room) return;
    forfeitRoom(s.room).catch(e => toast(e.message, 'error'));
  };
  $('[data-gs-chat]', body)?.addEventListener('click', () => {
    const drawer = $('[data-gs-drawer]');
    drawer.classList.toggle('hidden');
    if (!drawer.classList.contains('hidden')) renderChatDrawer();
  });
}

async function doRematch() {
  const s = session;
  if (s.kind === 'local') return restartLocal();
  if (!s.room) return;
  await requestRematch(s.room).catch(() => { });
  const started = await startRematchIfReady(s.room).catch(() => null);
  if (started) toast('Rematch started!', 'success');
  else toast('Rematch requested — waiting for your opponent', 'info');
}

function restartLocal(opponentWon = false) {
  const s = session;
  const meta = GAME_META[s.gameId];
  s.state = ENGINES[meta.engine].initial();
  s.scores = s.scores || { host: 0, guest: 0 };
  if (opponentWon) s.scores.guest = (s.scores.guest || 0) + 1;
  s.matchNo = (s.matchNo || 1) + 1;
  s.over = false;
  s.selected = -1;
  session.turnDeadline = Date.now() + 30000;
  renderLive();
  renderScoreboard();
  hideResult();
}

/* ── timers ────────────────────────────────────────────────────────── */
function currentDeadline() {
  const s = session;
  if (s.kind === 'local') return s.turnDeadline || 0;
  const d = s.room?.turnDeadline || 0;
  return d ? d + clockOff : 0;
}
function remaining(deadline) { return Math.max(0, deadline - Date.now()); }

function tickTimers() {
  const s = session;
  if (!s || s.over) return;
  const meta = GAME_META[s.gameId];
  const mySym = s.kind === 'local' ? meta.symbols[0] : mySymbol(s.room);
  const mineEl = $('[data-timer="me"] b');
  const oppEl = $('[data-timer="opp"] b');
  const d = currentDeadline();
  const myTurn = s.state?.turn === mySym;
  const ms = remaining(d);
  if (d) {
    if (mineEl && myTurn) mineEl.textContent = fmtClock(ms);
    if (oppEl && !myTurn && s.state?.turn) oppEl.textContent = fmtClock(ms);
  }
  /* pulse animation flag */
  document.querySelectorAll('.gsp-timer').forEach(el => el.classList.toggle('urgent', d && ms < 6000 && ms > 0));
}

async function checkTimeout() {
  const s = session;
  const r = s.room;
  if (!r || s.over) return;
  const d = (r.turnDeadline || 0) + clockOff;
  if (!d) return;
  const mySym = mySymbol(r);
  const onTurn = s.state?.turn === mySym;
  if (Date.now() > d + 5000 && !onTurn) {
    await claimTimeoutWin(r).catch(() => { });
    toast('Your opponent ran out of time — round awarded to you', 'success');
  }
}

/* ═══════════ BOARD RENDERERS ═══════════ */
function renderBoard() {
  const s = session;
  if (!s?.state) return;
  const meta = GAME_META[s.gameId];
  const slot = $('[data-board]');
  if (!slot) return;
  if (s.gameId === 'tictactoe') renderTTT(slot, s);
  else if (s.gameId === 'connect4') renderC4(slot, s);
  else renderChess(slot, s);
}

/* — Tic Tac Toe — */
function renderTTT(slot, s) {
  const engine = ENGINES.ttt;
  const st = engine.status(s.state);
  const winLine = st?.line || [];
  slot.innerHTML = `<div class="ttt-board">${s.state.board.map((cell, i) => `
    <button class="ttt-cell ${winLine.includes(i) ? 'win' : ''} ${s.state.lastMove === i ? 'last' : ''}"
      data-cell="${i}" aria-label="Cell ${i + 1}${cell ? `, ${cell}` : ', empty'}"
      ${cell || s.over || !canPlayNow() ? 'disabled' : ''}>
      ${cell === 'X' ? TTT_X : cell === 'O' ? TTT_O : ''}
    </button>`).join('')}</div>`;
  $$('[data-cell]', slot).forEach(b => b.onclick = () => playTTT(+b.dataset.cell));
}

const TTT_X = `<svg viewBox="0 0 48 48" class="px" aria-hidden="true"><path d="M10 10 L38 38 M38 10 L10 38" stroke="currentColor" stroke-width="7" stroke-linecap="round"/></svg>`;
const TTT_O = `<svg viewBox="0 0 48 48" class="po" aria-hidden="true"><circle cx="24" cy="24" r="15" fill="none" stroke="currentColor" stroke-width="7"/></svg>`;

function canPlayNow() {
  const s = session;
  if (!s || s.over) return false;
  if (s.kind === 'local') {
    const meta = GAME_META[s.gameId];
    return s.state.turn === meta.symbols[0]; // human is symbols[0] locally
  }
  return s.state.turn === mySymbol(s.room);
}

async function playTTT(cell) {
  const s = session;
  const engine = ENGINES.ttt;
  if (!canPlayNow()) return;
  try {
    if (s.kind === 'local') {
      s.state = engine.apply(s.state, cell);
      afterLocalMove();
    } else {
      await submitMove(s.room.id, r => {
        const next = engine.apply(r.state, cell);
        const st = engine.status(next);
        return { next, patch: moveEndPatch(st, r) };
      });
    }
  } catch (e) { toast(e.message, 'error'); }
}

/* — Connect Four — */
function renderC4(slot, s) {
  const engine = ENGINES.c4;
  const st = engine.status(s.state);
  const winLine = st?.line || [];
  const meta = GAME_META.connect4;
  /* engine row 0 = bottom → draw visual rows top-first */
  const at = (vr, c) => s.state.board[(5 - vr) * 7 + c];
  const visIndex = (vr, c) => (5 - vr) * 7 + c;
  slot.innerHTML = `
    <div class="c4-board">
      ${Array.from({ length: 7 }, (_, c) => `<button class="c4-col-hit" data-col="${c}" aria-label="Drop in column ${c + 1}" ${s.over || !canPlayNow() ? 'disabled' : ''}></button>`).join('')}
      <div class="c4-grid" role="grid">
        ${Array.from({ length: 42 }, (_, k) => {
    const vr = Math.floor(k / 7), c = k % 7;
    const i = visIndex(vr, c);
    const v = at(vr, c);
    return `<span class="c4-cell ${winLine.includes(i) ? 'win' : ''} ${s.state.lastMove === i ? 'last' : ''}">
            ${v ? `<span class="c4-disc ${v === 'R' ? 'red' : 'yellow'} ${s.state.lastMove === i ? 'drop' : ''}"></span>` : ''}
          </span>`;
  }).join('')}
      </div>
    </div>`;
  $$('[data-col]', slot).forEach(b => b.onclick = () => playC4(+b.dataset.col));
}

async function playC4(col) {
  const s = session;
  const engine = ENGINES.c4;
  if (!canPlayNow()) return;
  try {
    if (s.kind === 'local') {
      s.state = engine.apply(s.state, col);
      afterLocalMove();
    } else {
      await submitMove(s.room.id, r => {
        const next = engine.apply(r.state, col);
        const st = engine.status(next);
        return { next, patch: moveEndPatch(st, r) };
      });
    }
  } catch (e) { toast(e.message, 'error'); }
}

/* — Chess — */
const GLYPHS = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙', k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

function renderChess(slot, s) {
  const engine = ENGINES.chess;
  const flipped = s.kind === 'room' ? mySymbol(s.room) === 'b' : false;
  const lastMoves = s.lastMoveIdx || [];
  const inCheck = engine.inCheck(s.state);
  const kingSq = inCheck ? engine.kingSq(s.state, s.state.turn) : -1;
  const order = flipped ? [...Array(64).keys()].reverse() : [...Array(64).keys()];
  const targets = s.selected >= 0 && canPlayNow()
    ? engine.movesFrom(s.state, s.selected).map(m => m.to) : [];
  const fromTargets = new Set(targets);

  slot.innerHTML = `<div class="chess-board ${flipped ? 'flipped' : ''}">
    ${order.map(i => {
    const p = s.state.board[i];
    const file = i % 8, rank = 8 - Math.floor(i / 8);
    return `<button class="ch-cell ${Math.floor(i / 8 + i) % 2 ? 'light' : 'dark'} ${s.selected === i ? 'sel' : ''}
        ${fromTargets.has(i) ? 'target' : ''} ${i === kingSq ? 'check' : ''} ${lastMoves.includes(i) ? 'lastm' : ''}"
        data-sq="${i}" data-file="${file}" data-rank="${rank}"
        aria-label="${'abcdefgh'[file]}${rank}${p ? `, ${engine.colorOf(p) === 'w' ? 'white' : 'black'} ${p.toUpperCase()}` : ''}">
        ${p ? `<span class="ch-piece ${engine.colorOf(p) === 'w' ? 'white' : 'black'}">${GLYPHS[p]}</span>` : ''}
        ${fromTargets.has(i) ? '<i class="ch-dot"></i>' : ''}
      </button>`;
  }).join('')}
  </div>`;
  $$('[data-sq]', slot).forEach(b => b.onclick = () => chessSquare(+b.dataset.sq));
}

async function chessSquare(sq) {
  const s = session;
  const engine = ENGINES.chess;
  if (s.over || !canPlayNow()) return;
  const p = s.state.board[sq];
  if (s.selected >= 0) {
    const mv = engine.findMove(s.state, s.selected, sq);
    const promos = engine.movesFrom(s.state, s.selected).filter(m => m.to === sq && m.promo);
    if (promos.length) return choosePromotion(promos);
    if (mv) {
      s.lastMoveIdx = [mv.from, mv.to];
      return submitChess(mv);
    }
  }
  if (p && engine.colorOf(p) === s.state.turn) {
    s.selected = s.selected === sq ? -1 : sq;
    renderBoard();
  } else {
    s.selected = -1;
    renderBoard();
  }
}

function choosePromotion(promos) {
  const s = session;
  const engine = ENGINES.chess;
  const m = openModal({
    title: 'Promote your pawn',
    body: `<div class="mode-grid" style="grid-template-columns:repeat(4,1fr)">
      ${['Q', 'R', 'B', 'N'].map(k => `<button class="mode-card" data-promo="${k}"><span class="ch-piece white" style="font-size:34px">${GLYPHS[s.state.turn === 'w' ? k : k.toLowerCase()]}</span><b>${k === 'N' ? 'Knight' : k === 'B' ? 'Bishop' : k === 'R' ? 'Rook' : 'Queen'}</b></button>`).join('')}
    </div>`,
  });
  $$('[data-promo]', m.el).forEach(b => b.onclick = () => {
    const mv = promos.find(p2 => p2.promo === b.dataset.promo);
    m.close();
    if (mv) {
      s.lastMoveIdx = [mv.from, mv.to];
      submitChess(mv);
    }
  });
}

async function submitChess(mv) {
  const s = session;
  const engine = ENGINES.chess;
  try {
    if (s.kind === 'local') {
      s.state = engine.makeMove(s.state, mv);
      afterLocalMove();
    } else {
      await submitMove(s.room.id, r => {
        const next = engine.makeMove(r.state, mv);
        const st = engine.status(next, r.positions || null);
        const positions = { ...(r.positions || {}) };
        const key = engine.posKey(r.state);
        positions[key] = (positions[key] || 0) + 1;
        return { next, patch: { ...moveEndPatch(st, r), positions } };
      });
    }
  } catch (e) { toast(e.message, 'error'); }
}

/* patch builder: refresh the turn deadline; match finalization (scores,
   match record, notifications) happens atomically in finalizeMatch so the
   result can never be recorded twice */
function moveEndPatch(st, room) {
  const patch = {
    turnDeadline: room.turnMs ? Date.now() + room.turnMs : 0,
    lastMoveAt: serverStamp(),
  };
  if (st.over) {
    const sym = mySymbol(room);
    let winner = 'draw';
    if (st.result && st.result !== 'draw') winner = st.result === sym ? (myUid() === room.hostUid ? 'host' : 'guest') : (myUid() === room.hostUid ? 'guest' : 'host');
    setTimeout(() => { finalizeAfterMove(room, winner, st.reason); }, 30);
  }
  return patch;
}
function serverStamp() { return Date.now(); }

async function finalizeAfterMove(room, winner, reason) {
  try {
    await finalizeMatch({ room, winner, reason });
  } catch { /* the opponent's client races us; the deterministic match id dedupes */ }
}

/* ── local AI flow ─────────────────────────────────────────────────── */
let aiThinking = false;
function aiMoveSoon() {
  const s = session;
  if (!s || s.kind !== 'local' || s.over || aiThinking) return;
  const meta = GAME_META[s.gameId];
  if (s.state.turn === meta.symbols[0]) return;
  aiThinking = true;
  setTimeout(() => {
    aiThinking = false;
    if (!session || session.over) return;
    const engine = ENGINES[meta.engine];
    const st0 = engine.status(session.state);
    if (st0.over) return;
    try {
      if (meta.engine === 'chess') {
        const mv = engine.bestMove(session.state, session.difficulty);
        if (mv) { session.lastMoveIdx = [mv.from, mv.to]; session.state = engine.makeMove(session.state, mv); }
      } else {
        const move = engine.bestMove(session.state, session.difficulty);
        if (move !== undefined && move >= 0) session.state = engine.apply(session.state, move);
      }
      const st = engine.status(session.state);
      if (st.over) {
        session.over = true;
        if (st.result && st.result !== 'draw') {
          const aiSym = meta.symbols[1];
          if (st.result === aiSym) session.scores.guest = (session.scores.guest || 0) + 1;
          else session.scores.host = (session.scores.host || 0) + 1;
        }
        renderLive();
        renderScoreboard();
        showLocalResult(st);
        return;
      }
      session.turnDeadline = Date.now() + 30000;
      renderBoard();
      renderStatus();
      renderPlayerCardsTimers();
    } catch { /* ignore AI hiccups */ }
  }, 420 + Math.random() * 500);
}

function afterLocalMove() {
  const s = session;
  const engine = ENGINES[GAME_META[s.gameId].engine];
  const st = engine.status(s.state);
  s.turnDeadline = Date.now() + 30000;
  if (st.over) {
    s.over = true;
    if (st.result && st.result !== 'draw') {
      const meta = GAME_META[s.gameId];
      if (st.result === meta.symbols[0]) s.scores.host = (s.scores.host || 0) + 1;
      else s.scores.guest = (s.scores.guest || 0) + 1;
    }
    renderLive();
    renderScoreboard();
    showLocalResult(st);
    return;
  }
  renderBoard();
  renderStatus();
  aiMoveSoon();
}

function renderPlayerCardsTimers() {
  /* light refresh of timers + turn highlighting without a full re-render */
  const s = session;
  const meta = GAME_META[s.gameId];
  const meEl = $('[data-pc="me"]');
  const oppEl = $('[data-pc="opp"]');
  if (!meEl || !oppEl) return;
  meEl.classList.toggle('turn-me', s.state.turn === meta.symbols[0]);
  oppEl.classList.toggle('turn-opp', s.state.turn !== meta.symbols[0]);
  const myTurnEl = $('.gsp-turn', meEl);
  const opTurnEl = $('.gsp-turn', oppEl);
  if (myTurnEl) myTurnEl.textContent = s.state.turn === meta.symbols[0] ? 'YOUR TURN' : 'INACTIVE';
  if (opTurnEl) opTurnEl.textContent = s.state.turn !== meta.symbols[0] ? 'THEIR MOVE' : 'INACTIVE';
}

/* ═══════════ STATUS + RESULTS ═══════════ */
function renderStatus() {
  const el = $('[data-gs-status]');
  if (!el || !session?.state) return;
  const s = session;
  const engine = ENGINES[GAME_META[s.gameId].engine];
  const st = engine.status(s.state);
  const meta = GAME_META[s.gameId];
  const mySym = s.kind === 'local' ? meta.symbols[0] : mySymbol(s.room);
  let txt = '';
  if (st.over) {
    if (st.result === 'draw') txt = 'Draw — nobody gave an inch.';
    else txt = st.result === mySym ? 'You win this round!' : (s.kind === 'local' ? 'The AI wins this round.' : 'Your opponent wins this round.');
  } else {
    if (s.kind === 'local') txt = s.state.turn === meta.symbols[0] ? 'Your move.' : 'The AI is thinking…';
    else txt = s.state.turn === mySym ? 'Your move.' : 'Waiting for your opponent…';
    if (s.gameId === 'chess' && engine.inCheck(s.state)) txt += ' Check!';
  }
  el.textContent = txt;
}

function showLocalResult(st) {
  const meta = GAME_META[session.gameId];
  const winnerName = st.result === 'draw' ? '' : st.result === meta.symbols[0] ? 'You' : 'The AI';
  showResult({
    winner: st.result === 'draw' ? 'draw' : st.result === meta.symbols[0] ? 'host' : 'guest',
    reason: st.reason,
    scores: session.scores,
    local: true,
    winnerName,
  });
}

function showResult(result) {
  const s = session;
  if (!result || s.over) return;
  s.over = true;
  const scores = result.scores || s.room?.scores || { host: 0, guest: 0 };
  const bestOf = s.room?.bestOf || s.bestOf || 1;
  const seriesOver = result.seriesOver || scores.host >= Math.ceil(bestOf / 2) || scores.guest >= Math.ceil(bestOf / 2) || (s.room?.matchNo || s.matchNo || 1) >= bestOf;
  const meHost = !s.room || myUid() === s.room.hostUid;
  const myScore = meHost ? scores.host || 0 : scores.guest || 0;
  const opScore = meHost ? scores.guest || 0 : scores.host || 0;
  const iWon = result.winner === (meHost ? 'host' : 'guest');
  const draw = result.winner === 'draw' || !result.winner;
  const overlay = document.createElement('div');
  overlay.className = 'gs-result';
  overlay.setAttribute('role', 'status');
  overlay.innerHTML = `
    <div class="gsr-card glass">
      <span class="gsr-ico">${draw ? icon('handshake') : iWon ? icon('trophy') : icon('shield-x')}</span>
      <h3>${draw ? "It's a draw!" : iWon ? 'Victory!' : (result.local ? 'The AI wins' : 'Defeat')}</h3>
      <p class="muted">${esc(result.reason || (draw ? 'Evenly matched.' : iWon ? 'Well played.' : 'Better luck next round.'))}</p>
      <div class="gsr-score"><b>${myScore}</b><span>–</span><b>${opScore}</b></div>
      ${seriesOver ? `<p class="gsr-series">${myScore > opScore ? 'You win the series! 🏆' : opScore > myScore ? (s.kind === 'local' && opScore > myScore ? 'The AI takes the series.' : 'Your opponent takes the series.') : 'Series tied.'}</p>` : ''}
      <div class="row-gap" style="justify-content:center">
        ${!seriesOver ? `<button class="btn btn-primary" data-gsr-next>${icon('rotate-ccw')} ${s.kind === 'local' ? 'Next round' : 'Rematch'}</button>` : ''}
        ${s.kind === 'room' ? `<button class="btn btn-secondary" data-gsr-rematch>${icon('repeat')} Request rematch</button>` : ''}
        <button class="btn btn-secondary" data-gsr-back>${icon('layout-grid')} Back to Games</button>
      </div>
    </div>`;
  $('[data-gs-body]').appendChild(overlay);
  renderIcons(overlay);
  $('[data-gsr-next]', overlay)?.addEventListener('click', () => {
    overlay.remove();
    s.over = false;
    if (s.kind === 'local') restartLocal();
    else startRematchIfReady(s.room).then(n => { if (n) toast('Rematch started!', 'success'); }).catch(() => { });
  });
  $('[data-gsr-rematch]', overlay)?.addEventListener('click', () => { overlay.remove(); s.over = false; doRematch(); });
  $('[data-gsr-back]', overlay)?.addEventListener('click', () => { overlay.remove(); bus.emit('games:open'); teardownGame(); });
  if (s.kind === 'local' && seriesOver) { }
}

function hideResult() { $('.gs-result')?.remove(); }
