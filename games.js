/* GeeChat Games — games.js
   The Games homepage: GeeChat Games branding, green "Create Game" button,
   a hero carousel with an enlarged central card and partially visible side
   cards, navigation arrows, pagination dots, Play buttons, and library
   sections (Featured, Popular, Recently added, Multiplayer, Solo, My Games).
   Everything streams from Firebase (built-ins + approved community games). */

import { state, bus } from './store.js';
import {
  BUILT_IN_GAMES, GAME_META, watchApprovedGames, watchMySubmissions,
  bumpGamePlays, watchLeaderboard, deleteSubmission, submitForApproval,
  watchAllOpenRooms,
} from './gamesdb.js';
import {
  $, $$, esc, icon, renderIcons, toast, openModal, confirmDialog,
  avatarHTML, timeAgoShort,
} from './ui.js';
import { openGame, teardownGame } from './gameplay.js';

let unsubGames = null;
let unsubMine = null;
let roomsUnsub = null;
let openRooms = [];
let unsubLb = null;
let community = [];
let mine = [];
let active = 0;
let hubOpen = false;

/* ── hand-drawn SVG thumbnails (no external assets) ─────────────────── */
export function gameThumb(id) {
  if (id === 'chess') {
    /* flat isometric-ish board with king, rook and pawns */
    return `<svg viewBox="0 0 200 170" class="gt" role="img" aria-label="Chess">
      <defs>
        <linearGradient id="gc4a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#EFD3A0"/><stop offset="1" stop-color="#D9A96A"/></linearGradient>
        <linearGradient id="gc4b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#C89050"/><stop offset="1" stop-color="#A9723A"/></linearGradient>
      </defs>
      <ellipse cx="100" cy="150" rx="80" ry="12" fill="rgba(23,43,34,.12)"/>
      <path d="M30 104 L100 76 L170 104 L100 132 Z" fill="url(#gc4a)"/>
      <path d="M30 104 L100 132 L100 146 L30 118 Z" fill="url(#gc4b)"/>
      <path d="M170 104 L100 132 L100 146 L170 118 Z" fill="#8F5E2E"/>
      <g opacity=".5" stroke="#B87B3F" stroke-width="2">
        <path d="M65 91 L135 119 M100 76 L100 132 M135 91 L65 119"/>
      </g>
      <g fill="#2E2A26">
        <path d="M74 84 Q76 70 84 68 Q92 70 94 84 L94 92 Q84 96 74 92 Z"/>
        <circle cx="84" cy="62" r="8"/>
        <rect x="82.6" y="47" width="2.8" height="8" rx="1.4"/>
        <rect x="78.8" y="50" width="10.4" height="2.8" rx="1.4"/>
        <path d="M58 100 Q60 88 66 87 Q72 88 74 100 L74 105 Q66 108 58 105 Z"/>
        <circle cx="66" cy="82" r="5.5"/>
      </g>
      <g fill="#F7EBD3">
        <path d="M118 100 L124 84 Q126 82 128 84 L134 100 Q126 104 118 100 Z"/>
        <circle cx="126" cy="80" r="7"/>
        <path d="M112 78 Q114 70 118 69 Q122 70 124 78 Z"/>
        <circle cx="118" cy="64" r="5.5"/>
        <path d="M104 94 L108 84 Q110 82 112 84 L116 94 Q110 97 104 94 Z"/>
        <circle cx="110" cy="80" r="4.8"/>
      </g>
    </svg>`;
  }
  if (id === 'tictactoe') {
    /* precise 3×3 grid with X / O pieces centred in cells */
    return `<svg viewBox="0 0 200 170" class="gt" role="img" aria-label="Tic Tac Toe">
      <ellipse cx="100" cy="152" rx="72" ry="10" fill="rgba(23,43,34,.12)"/>
      <g stroke="#2E2A26" stroke-width="6.5" stroke-linecap="round" opacity=".9">
        <path d="M81.7 34 V142 M118.3 34 V142"/>
        <path d="M46 66.7 H154 M46 103.3 H154"/>
      </g>
      <g stroke="#E5484D" stroke-width="7" stroke-linecap="round">
        <path d="M52.5 37.5 L74 59 M74 37.5 L52.5 59"/>
        <path d="M52.5 110.5 L74 132 M74 110.5 L52.5 132"/>
      </g>
      <circle cx="137" cy="48" r="12" fill="none" stroke="#2D8FC4" stroke-width="6.5"/>
      <circle cx="100" cy="85" r="12" fill="none" stroke="#2D8FC4" stroke-width="6.5"/>
      <circle cx="100" cy="122" r="12" fill="none" stroke="#2D8FC4" stroke-width="6.5"/>
    </svg>`;
  }
  if (id === 'connect4') {
    /* blue rack, 7×6 holes, gravity-filled red/yellow discs */
    const holes = [];
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 7; c++) {
        const cx = 50.5 + c * 16.5, cy = 40 + r * 15;
        holes.push(`<circle cx="${cx}" cy="${cy}" r="6.4" fill="#F5F9F7"/>`);
      }
    }
    const discs = [];
    const fills = { 0: 2, 1: 3, 2: 1, 3: 4, 4: 2, 5: 0, 6: 3 };
    const palette = ['#E5484D', '#F2C33C'];
    for (let c = 0; c < 7; c++) {
      for (let r = 5; r > 5 - fills[c]; r--) {
        const cx = 50.5 + c * 16.5, cy = 40 + r * 15;
        discs.push(`<circle cx="${cx}" cy="${cy}" r="6.4" fill="${palette[(c + r) % 2]}" stroke="rgba(0,0,0,.14)"/>`);
      }
    }
    return `<svg viewBox="0 0 200 170" class="gt" role="img" aria-label="Connect 4">
      <ellipse cx="100" cy="152" rx="76" ry="10" fill="rgba(23,43,34,.12)"/>
      <path d="M34 118 L44 148 L56 148 L48 118 Z" fill="#1B6FA8"/>
      <path d="M166 118 L156 148 L144 148 L152 118 Z" fill="#1B6FA8"/>
      <rect x="38" y="26" width="124" height="102" rx="12" fill="#2D8FC4"/>
      <rect x="38" y="26" width="124" height="12" rx="6" fill="#3D9BD4"/>
      ${holes.join('')}
      ${discs.join('')}
    </svg>`;
  }
  /* community game placeholder */
  return `<svg viewBox="0 0 200 170" class="gt" role="img" aria-label="Community game">
    <ellipse cx="100" cy="152" rx="70" ry="10" fill="rgba(23,43,34,.12)"/>
    <rect x="52" y="34" width="96" height="100" rx="14" fill="#E6F5EC"/>
    <rect x="52" y="34" width="96" height="100" rx="14" fill="none" stroke="#168B50" stroke-width="3" stroke-dasharray="6 6"/>
    <path d="M78 96 l12 -20 10 12 8 -20 14 28" fill="none" stroke="#168B50" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="122" cy="60" r="8" fill="#F2C33C"/>
  </svg>`;
}

/* ═══════════ HUB ═══════════ */
export function openHub(focusGameId = null) {
  const existing = $('#gamesHub');
  if (existing) existing.remove();
  teardownGame();
  const hub = document.createElement('div');
  hub.id = 'gamesHub';
  hub.className = 'games-hub';
  hub.setAttribute('role', 'region');
  hub.setAttribute('aria-label', 'GeeChat Games');
  hub.innerHTML = `
    <div class="gh-top">
      <div class="gh-brand">
        <span class="gh-logo" data-ghlogo></span>
        <span class="gh-wordmark">Gee<b>Chat</b><em>Games</em></span>
      </div>
      <div class="row-gap">
        <button class="gs-back" data-gh-close aria-label="Back to GeeChat" title="Back to GeeChat">${icon('arrow-left')}</button>
        <button class="gh-create" data-gh-create><span class="gh-create-plus">+</span> Create Game</button>
      </div>
    </div>
    <div class="gh-carousel-zone">
      <button class="gh-arrow left" data-gh-prev aria-label="Previous game">${icon('chevron-left')}</button>
      <div class="gh-carousel" data-gh-track aria-live="polite"></div>
      <button class="gh-arrow right" data-gh-next aria-label="Next game">${icon('chevron-right')}</button>
    </div>
    <div class="gh-dots" data-gh-dots role="tablist" aria-label="Featured games"></div>
    <div class="gh-sections scroll-y" data-gh-sections></div>`;
  document.body.appendChild(hub);
  hubOpen = true;
  paintHubLogo(hub);
  renderIcons(hub);
  /* paint the carousel immediately from the built-ins — the live Firebase
     listener merges approved community games in as they arrive */
  renderCarousel(BUILT_IN_GAMES, focusGameId);
  renderSections();

  $('[data-gh-create]', hub).onclick = () => import('./creator.js').then(m => m.openCreator());
  $('[data-gh-close]', hub).onclick = () => closeHub();
  $('[data-gh-prev]', hub).onclick = () => stepCarousel(-1);
  $('[data-gh-next]', hub).onclick = () => stepCarousel(1);

  hub.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft') stepCarousel(-1);
    if (e.key === 'ArrowRight') stepCarousel(1);
  });
  const escListener = e => { if (e.key === 'Escape' && hubOpen) closeHub(); };
  document.addEventListener('keydown', escListener);
  hub._escListener = escListener;
  bindSwipe(hub);

  unsubGames?.(); unsubGames = watchApprovedGames(games => {
    const myUid = state.user?.uid;
    community = games.filter(g => g.ownerId && g.ownerId !== myUid);
    const mineApproved = myUid ? games.filter(g => g.ownerId === myUid) : [];
    renderCarousel([...BUILT_IN_GAMES, ...mineApproved, ...community], focusGameId);
    renderSections();
  });
  unsubMine?.(); unsubMine = watchMySubmissions(subs => {
    mine = subs;
    renderSections();
  });
  roomsUnsub?.(); roomsUnsub = watchAllOpenRooms(rows => {
    openRooms = rows;
    renderSections();
  });
  bus.emit('games:hub-opened');
}
function paintHubLogo(hub) {
  const slot = hub.querySelector('[data-ghlogo]');
  if (!slot) return;
  slot.innerHTML = `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <defs><linearGradient id="ghl" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
      <stop stop-color="#54D99A"/><stop offset="1" stop-color="#168B50"/></linearGradient></defs>
    <rect x="3" y="8" width="58" height="48" rx="18" fill="url(#ghl)"/>
    <path d="M20 26h6m-3-3v6" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
    <circle cx="41" cy="25" r="3.4" fill="#fff"/><circle cx="48" cy="31" r="3.4" fill="#fff"/>
    <rect x="14" y="38" width="36" height="4" rx="2" fill="#fff" opacity=".55"/>
  </svg>`;
}

export function closeHub() {
  unsubGames?.(); unsubGames = null;
  unsubMine?.(); unsubMine = null;
  roomsUnsub?.(); roomsUnsub = null;
  const hub = $('#gamesHub');
  document.removeEventListener('keydown', hub?._escListener || (() => { }));
  hubOpen = false;
  hub?.remove();
}

/* ── carousel ──────────────────────────────────────────────────────── */
function renderCarousel(games, focusId = null) {
  const track = $('[data-gh-track]');
  const dots = $('[data-gh-dots]');
  if (!track) return;
  if (focusId) {
    const idx = games.findIndex(g => g.id === focusId);
    if (idx >= 0) active = idx;
  }
  if (active >= games.length) active = 0;
  track.innerHTML = games.map((g, i) => `
    <article class="gh-card ${i === active ? 'center' : ''} ${i === active - 1 ? 'left' : ''} ${i === active + 1 ? 'right' : ''}"
      data-gh-card="${i}" role="group" aria-roledescription="slide" aria-label="${esc(g.title)}${i === active ? ' (selected)' : ''}">
      <h3 class="gh-card-title">${esc((g.title || '').toUpperCase())}</h3>
      <div class="gh-card-art">${g.thumbnail ? `<img src="${esc(g.thumbnail)}" alt="" loading="lazy"/>` : gameThumb(g.id)}</div>
      <button class="gh-play ${i === active ? 'show' : ''}" data-gh-play="${esc(g.id)}" data-idx="${i}">Play</button>
      ${g.builtin ? '' : `<span class="gh-creator">by ${esc(g.ownerUsername || g.ownerName || 'community')}</span>`}
    </article>`).join('');
  dots.innerHTML = games.map((_, i) =>
    `<button role="tab" aria-selected="${i === active}" aria-label="Go to game ${i + 1}" data-gh-dot="${i}" class="${i === active ? 'active' : ''}"></button>`).join('');
  $$('[data-gh-dot]', dots).forEach(d => d.onclick = () => { active = +d.dataset.ghDot; renderCarousel(games); });
  $$('[data-gh-card]', track).forEach(c => c.onclick = e => {
    if (e.target.closest('[data-gh-play]')) return;
    const i = +c.dataset.ghCard;
    if (i !== active) { active = i; renderCarousel(games); }
    else gameInfoDialog(games[i]);
  });
  $$('[data-gh-play]', track).forEach(b => b.onclick = e => {
    e.stopPropagation();
    playGame(games[+b.dataset.idx]);
  });
  /* keep the selected card visually centred (reference layout) */
  const el = $$('[data-gh-card]', track)[active];
  if (el) {
    const t = el.offsetLeft + el.offsetWidth / 2;
    track.style.transform = `translateX(${track.offsetWidth / 2 - t}px)`;
  }
}

function stepCarousel(dir) {
  const total = BUILT_IN_GAMES.length + community.length;
  active = (active + dir + total) % total;
  renderCarousel([...BUILT_IN_GAMES, ...community]);
}

function bindSwipe(hub) {
  let x0 = null;
  hub.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
  hub.addEventListener('touchend', e => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0;
    if (Math.abs(dx) > 48) stepCarousel(dx < 0 ? 1 : -1);
    x0 = null;
  }, { passive: true });
}

async function playGame(g) {
  if (g.builtin) {
    openGame(g.id);
    return;
  }
  /* community game: sandboxed player (no access to this app or Firebase) */
  const { runCommunityGame } = await import('./creator.js');
  runCommunityGame(g);
}

function gameInfoDialog(g) {
  const m = openModal({
    title: g.title || 'Game',
    body: `
      <div class="gh-info-art">${g.thumbnail ? `<img src="${esc(g.thumbnail)}" alt=""/>` : gameThumb(g.id)}</div>
      <p class="muted" style="font-size:14px">${esc(g.description || 'No description yet.')}</p>
      <div class="stat-row">
        <div class="stat"><b>${esc(g.category || 'Community')}</b><span>Category</span></div>
        <div class="stat"><b>${(g.modes || ['solo']).join(', ')}</b><span>Modes</span></div>
        <div class="stat"><b>${g.plays || 0}</b><span>Plays</span></div>
      </div>
      ${g.builtin ? '' : `<div class="row-gap"><span class="gh-creator" style="margin:0">${icon('user')} by ${esc(g.ownerUsername || g.ownerName || 'community')}</span>
        <button class="btn btn-secondary btn-sm" data-gi-report>${icon('flag')} Report</button></div>`}`,
    foot: `<button class="btn btn-secondary btn-sm" data-gi-close>Close</button>
      <button class="btn btn-primary btn-sm" data-gi-play>${icon('play')} Play now</button>`,
  });
  renderIcons(m.el);
  $('[data-gi-close]', m.el).onclick = m.close;
  $('[data-gi-play]', m.el).onclick = () => { m.close(); playGame(g); };
  $('[data-gi-report]', m.el)?.addEventListener('click', async () => {
    const { reportGame } = await import('./gamesdb.js');
    await reportGame(g, 'Reported from Games hub');
    toast('Report submitted — thank you', 'success');
  });
}

/* ── library sections ──────────────────────────────────────────────── */
function renderSections() {
  const box = $('[data-gh-sections]');
  if (!box) return;
  const all = [...BUILT_IN_GAMES, ...community];
  const popular = [...all].sort((a, b) => (b.plays || 0) - (a.plays || 0)).slice(0, 6);
  const recent = [...community].slice(0, 6);
  const multi = all.filter(g => (g.modes || ['multiplayer']).includes('multiplayer'));
  const solo = all.filter(g => (g.modes || ['solo']).includes('solo'));
  const mineApproved = community.filter(g => g.ownerId === state.user?.uid);

  box.innerHTML = `
    ${roomsSection()}
    ${section('Featured games', BUILT_IN_GAMES)}
    ${section('Popular games', popular)}
    ${community.length ? section('Recently added', recent) : ''}
    ${section('Multiplayer', multi)}
    ${section('Solo games', solo)}
    ${myGamesSection()}`;
  renderIcons(box);
  bindSectionCards(box);
}

/* ═══════════ OPEN ROOMS (live browser) ═══════════ */
function roomsSection() {
  const joinable = openRooms.filter(r => r.hostUid !== state.user?.uid);
  return `<section class="gh-section">
    <h3>${icon('radio')} Open rooms <span class="chip green">${joinable.length}</span>
      <button class="btn btn-secondary btn-xs" data-gh-joincode style="margin-left:auto">${icon('key-round')} Join with code</button></h3>
    ${joinable.length ? `<div class="gh-rooms">${joinable.map(roomCard).join('')}</div>`
      : `<div class="gh-empty"><p class="muted">No open rooms right now — open any multiplayer game and tap <b>Quick match</b>, or create a private room and share its code. Rooms appear here the moment they open.</p></div>`}
  </section>`;
}

function roomCard(r) {
  const meta = GAME_META[r.game];
  return `<div class="gh-room">
    <span class="gh-mini-art">${r.game && r.game !== 'community' ? gameThumb(r.game) : gameThumb('community')}</span>
    <div class="grow">
      <b>${esc(meta?.name || r.game || 'Game')}</b>
      <small>${esc(r.hostName || 'Player')} is waiting · best of ${r.bestOf || 1}${r.code ? ` · code <b class="gh-code">${esc(r.code)}</b>` : ''}</small>
    </div>
    <span class="muted gh-room-age">${timeAgoShort(r.createdAt?.toMillis?.() || Date.now())}</span>
    <button class="btn btn-primary btn-xs" data-room-join="${esc(r.id)}">${icon('door-open')} Join</button>
  </div>`;
}

function section(title, games) {
  if (!games?.length) return '';
  return `<section class="gh-section">
    <h3>${esc(title)}</h3>
    <div class="gh-row">${games.map(g => `
      <button class="gh-mini" data-mini="${esc(g.id)}" title="${esc(g.title)}">
        <span class="gh-mini-art">${g.thumbnail ? `<img src="${esc(g.thumbnail)}" alt="" loading="lazy"/>` : gameThumb(g.id)}</span>
        <b>${esc(g.title)}</b>
        <small>${g.builtin ? GAME_META[g.id]?.name || '' : esc(g.ownerUsername || 'community')} · ${g.plays || 0} plays</small>
      </button>`).join('')}</div>
  </section>`;
}

function myGamesSection() {
  if (!mine.length) {
    return `<section class="gh-section">
      <h3>My Games</h3>
      <div class="gh-empty">
        <p class="muted">You haven't created a game yet — build one with the editor, publish it, and share it in any chat.</p>
        <button class="btn btn-primary btn-sm" data-gh-create2>${icon('sparkles')} Create your first game</button>
      </div>
    </section>`;
  }
  return `<section class="gh-section">
    <h3>My Games</h3>
    <div class="gh-my">${mine.map(g => `
      <div class="gh-mycard" data-my="${esc(g.id)}">
        <span class="gh-mini-art">${g.thumbnail ? `<img src="${esc(g.thumbnail)}" alt=""/>` : gameThumb('community')}</span>
        <div class="grow">
          <b>${esc(g.title)}</b>
          <small>${statusChip(g.status)} · ${esc(timeAgoShort(g.updatedAt?.toMillis?.() || Date.now()))} ago</small>
          ${g.status === 'rejected' && g.rejectionReason ? `<small class="gh-reject">Reviewer: ${esc(g.rejectionReason)}</small>` : ''}
        </div>
        <div class="row-gap" style="gap:6px">
          ${g.status === 'approved' ? `<button class="btn btn-primary btn-xs" data-my-play="${esc(g.id)}">${icon('play')} Play</button>` : ''}
          ${g.status === 'rejected' || g.status === 'draft' ? `<button class="btn btn-primary btn-xs" data-my-submit="${esc(g.id)}">${icon('send')} Submit</button>` : ''}
          <button class="btn btn-secondary btn-xs" data-my-edit="${esc(g.id)}">${icon('pen-line')} Edit</button>
          <button class="btn btn-danger btn-xs" data-my-del="${esc(g.id)}">${icon('trash-2')}</button>
        </div>
      </div>`).join('')}</div>
  </section>`;
}

function statusChip(status) {
  const map = {
    draft: ['Draft', 'chip'], pending: ['Pending review', 'chip amber'],
    approved: ['Live', 'chip green'], rejected: ['Changes needed', 'chip red'],
    suspended: ['Suspended', 'chip red'],
  };
  const [label, cls] = map[status] || [status, 'chip'];
  return `<span class="${cls}">${esc(label)}</span>`;
}

function bindSectionCards(box) {
  const all = [...BUILT_IN_GAMES, ...community];
  $('[data-gh-joincode]', box)?.addEventListener('click', async () => {
    const { promptDialog } = await import('./ui.js');
    const { joinByCode } = await import('./gamesdb.js');
    const code = await promptDialog({ title: 'Join a private room', label: 'Room code', placeholder: 'ABC123', okLabel: 'Join' });
    if (!code) return;
    try {
      const room = await joinByCode(code);
      openGame(room.game || 'chess', { roomId: room.id });
    } catch (e) { toast(e.message, 'error'); }
  });
  $$('[data-room-join]', box).forEach(b => b.onclick = async () => {
    const r = openRooms.find(x => x.id === b.dataset.roomJoin);
    if (!r) return;
    if (r.hostUid === state.user?.uid) { toast('That is your own room — waiting for an opponent', 'info'); return; }
    b.disabled = true;
    try {
      const { joinRoom } = await import('./gamesdb.js');
      await joinRoom(r.id);
      openGame(r.game || 'chess', { roomId: r.id });
    } catch (e) {
      toast(e.message, 'error');
      b.disabled = false;
    }
  });
  $$('[data-mini]', box).forEach(b => b.onclick = () => {
    const g = all.find(x => x.id === b.dataset.mini);
    if (!g) return;
    active = Math.max(0, all.indexOf(g));
    renderCarousel(all);
    gameInfoDialog(g);
  });
  $('[data-gh-create2]', box)?.addEventListener('click', () => import('./creator.js').then(m => m.openCreator()));
  $$('[data-my-play]', box).forEach(b => b.onclick = () => {
    const g = mine.find(x => x.id === b.dataset.myPlay);
    if (g) { active = Math.max(0, all.findIndex(x => x.id === g.id)); renderCarousel(all); playGame({ ...g, builtin: false }); }
  });
  $$('[data-my-edit]', box).forEach(b => b.onclick = () => {
    const g = mine.find(x => x.id === b.dataset.myEdit);
    if (g) import('./creator.js').then(m => m.openCreator(g));
  });
  $$('[data-my-submit]', box).forEach(b => b.onclick = async () => {
    const g = mine.find(x => x.id === b.dataset.mySubmit);
    if (!g) return;
    const ok = await confirmDialog({ title: 'Submit for approval', message: `Send “${g.title}” to the GeeChat Games team for review? You'll be notified when it's reviewed.`, okLabel: 'Submit' });
    if (!ok) return;
    try { await submitForApproval(g); toast('Submitted for approval', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  });
  $$('[data-my-del]', box).forEach(b => b.onclick = async () => {
    const g = mine.find(x => x.id === b.dataset.myDel);
    if (!g) return;
    const ok = await confirmDialog({ title: 'Delete draft', message: `Delete “${g.title}”? This can't be undone.`, okLabel: 'Delete', danger: true });
    if (!ok) return;
    deleteSubmission(g.id).then(() => toast('Deleted', 'success')).catch(e => toast(e.message, 'error'));
  });
}

/* ═══════════ LEADERBOARD PANEL (used by hub + profiles) ═══════════ */
export function watchLeaderboardFor(gameId, cb) {
  unsubLb?.();
  unsubLb = watchLeaderboard(gameId, cb);
  return () => { unsubLb?.(); unsubLb = null; };
}

bus.on('games:open', () => {
  if (!hubOpen) openHub();
});
