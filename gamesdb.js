/* GeeChat Games — gamesdb.js
   Data layer for the games platform: game library, community submissions,
   multiplayer rooms, matchmaking, invitations, match results, leaderboards,
   in-game chat and the Klipy configuration (stored in Firestore, never in code). */

import {
  db, auth,
  collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  query, where, orderBy, limit, serverTimestamp, onSnapshot, runTransaction,
  writeBatch, arrayUnion, deleteField, increment,
} from './firebase.js';
import {
  getDatabase, ref, set as rtdbSet, onValue as rtdbOnValue, onDisconnect as rtdbOnDisconnect,
  serverTimestamp as rtdbStamp,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';
import { state, addUnsub } from './store.js';
import { createNotification } from './database.js';
import { TicTacToe } from './engine-ttt.js';
import { ConnectFour } from './engine-c4.js';
import { Chess } from './engine-chess.js';

const ENGINES = { ttt: TicTacToe, c4: ConnectFour, chess: Chess };

/* ═══════════ BUILT-IN GAMES ═══════════ */
export const BUILT_IN_GAMES = [
  {
    id: 'chess', title: 'Chess', builtin: true, status: 'approved',
    category: 'Classic board', modes: ['solo', 'multiplayer'], featured: true,
    plays: 0, rating: 4.9,
    description: 'The classic game of strategy with full rules — castling, en passant, promotion and more. Play the AI or challenge anyone worldwide.',
  },
  {
    id: 'tictactoe', title: 'Tic Tac Toe', builtin: true, status: 'approved',
    category: 'Quick play', modes: ['solo', 'multiplayer'], featured: true,
    plays: 0, rating: 4.7,
    description: 'Three in a row wins. Simple to learn, hard to master — take on a smart AI or a friend in best-of series.',
  },
  {
    id: 'connect4', title: 'Connect 4', builtin: true, status: 'approved',
    category: 'Classic board', modes: ['solo', 'multiplayer'], featured: true,
    plays: 0, rating: 4.8,
    description: 'Drop your discs and build a row of four — horizontally, vertically or diagonally — before your rival does.',
  },
];

export const GAME_META = {
  chess: { engine: 'chess', symbols: ['w', 'b'], turnMs: 0, name: 'Chess' },
  tictactoe: { engine: 'ttt', symbols: ['X', 'O'], turnMs: 30000, name: 'Tic Tac Toe' },
  connect4: { engine: 'c4', symbols: ['R', 'Y'], turnMs: 30000, name: 'Connect 4' },
};

export function engineFor(gameId) {
  const meta = GAME_META[gameId];
  if (!meta) return null;
  return ENGINES[meta.engine] || null;
}

export function gameById(id, community = []) {
  return BUILT_IN_GAMES.find(g => g.id === id) || community.find(g => g.id === id) || null;
}

/* ═══════════ ADMIN ═══════════ */
export const PRIMARY_ADMIN_EMAIL = 'danielgiobari644@gmail.com';

let adminDocsUnsub = null;
export function watchAdminState(cb) {
  /* trusted sources: the signed-in email on the auth token + the
     system_config/admins allow-list (writable only by the primary admin). */
  const update = adminsDoc => {
    const email = (auth.currentUser?.email || '').toLowerCase();
    const verified = !!auth.currentUser?.emailVerified;
    const inList = !!(adminsDoc && adminsDoc.emails?.some(e => String(e).toLowerCase() === email));
    cb(!!email && verified && (email === PRIMARY_ADMIN_EMAIL || inList));
  };
  adminDocsUnsub?.();
  adminDocsUnsub = onSnapshot(doc(db, 'system_config', 'admins'), s => update(s.exists() ? s.data() : null),
    () => update(null));
  return () => { adminDocsUnsub?.(); adminDocsUnsub = null; };
}

export function isAdminNow() {
  const email = (auth.currentUser?.email || '').toLowerCase();
  return !!email && auth.currentUser?.emailVerified
    && (email === PRIMARY_ADMIN_EMAIL || !!state.isAdmin);
}

/* ═══════════ KLIPY CONFIG (Firestore-held, live) ═══════════ */
let klipyUnsub = null;
export function watchKlipyConfig(cb) {
  klipyUnsub?.();
  klipyUnsub = onSnapshot(doc(db, 'system_config', 'klipy'),
    s => cb(s.exists() ? { id: s.id, ...s.data() } : null),
    () => cb(null));
  return klipyUnsub;
}
export async function saveKlipyConfig({ apiKey, enabled = true }) {
  await setDoc(doc(db, 'system_config', 'klipy'), {
    apiKey: String(apiKey || '').trim(),
    enabled: !!enabled,
    provider: 'Klipy',
    updatedAt: serverTimestamp(),
  }, { merge: true });
}
export async function clearKlipyConfig() {
  await deleteDoc(doc(db, 'system_config', 'klipy'));
}

/* ═══════════ GAME LIBRARY ═══════════ */
const byNewest = key => rows => rows.sort((a, b) => (b[key]?.toMillis?.() ?? 0) - (a[key]?.toMillis?.() ?? 0));

/* subscribe to a query; when the primary fails (typically a missing
   composite index) re-subscribe to the simpler fallback query */
function watchWithFallback(primary, fallback, cb) {
  let unsub = null, stopped = false;
  const stop = () => { stopped = true; unsub?.(); unsub = null; };
  const start = (q, isFallback) => {
    if (stopped) return;
    unsub = onSnapshot(q,
      snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
      err => {
        console.warn('query failed, using fallback:', err?.code || err?.message || err);
        unsub?.(); unsub = null;
        if (!isFallback && fallback) start(fallback, true);
        else cb([]);
      });
  };
  start(primary, false);
  return stop;
}

export function watchApprovedGames(cb) {
  /* falls back to an auto-index query (status equality only) when the
     composite indexes haven't been deployed — sorted client-side */
  const primary = query(collection(db, 'games'), where('status', '==', 'approved'), orderBy('createdAt', 'desc'), limit(60));
  const fallback = query(collection(db, 'games'), where('status', '==', 'approved'), limit(60));
  return addUnsub(watchWithFallback(primary, fallback, rows => cb(byNewest('createdAt')(rows))));
}
export function watchAllGames(cb) {
  const q = query(collection(db, 'games'), orderBy('updatedAt', 'desc'), limit(100));
  return addUnsub(onSnapshot(q, snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))), () => cb([])));
}
export async function getGame(id) {
  const s = await getDoc(doc(db, 'games', id));
  return s.exists() ? { id: s.id, ...s.data() } : null;
}
export async function bumpGamePlays(id) {
  if (!id) return;
  try { await updateDoc(doc(db, 'games', id), { plays: increment(1) }); } catch { /* builtin or missing */ }
}

/* ═══════════ SUBMISSIONS (creator → admin pipeline) ═══════════ */
export async function saveSubmission({ id = null, ...data }) {
  const mine = {
    ownerId: state.user.uid,
    ownerName: state.me?.displayName || '',
    ownerUsername: state.me?.username || '',
    ownerPhoto: state.me?.photoURL || '',
    updatedAt: serverTimestamp(),
    ...data,
  };
  if (id) {
    await updateDoc(doc(db, 'gameSubmissions', id), mine);
    return id;
  }
  const ref = await addDoc(collection(db, 'gameSubmissions'), { ...mine, status: data.status || 'draft', createdAt: serverTimestamp() });
  return ref.id;
}
export async function submitForApproval(sub) {
  await updateDoc(doc(db, 'gameSubmissions', sub.id), {
    status: 'pending', submittedAt: serverTimestamp(), updatedAt: serverTimestamp(),
    rejectionReason: deleteField(),
  });
}
export async function deleteSubmission(id) {
  await deleteDoc(doc(db, 'gameSubmissions', id));
}
export function watchMySubmissions(cb) {
  if (!state.user) { cb([]); return () => { }; }
  const primary = query(collection(db, 'gameSubmissions'), where('ownerId', '==', state.user.uid), orderBy('updatedAt', 'desc'), limit(50));
  const fallback = query(collection(db, 'gameSubmissions'), where('ownerId', '==', state.user.uid), limit(50));
  return addUnsub(watchWithFallback(primary, fallback, rows => cb(byNewest('updatedAt')(rows))));
}
export function watchPendingSubmissions(cb) {
  const primary = query(collection(db, 'gameSubmissions'), where('status', '==', 'pending'), orderBy('submittedAt', 'desc'), limit(60));
  const fallback = query(collection(db, 'gameSubmissions'), where('status', '==', 'pending'), limit(60));
  return addUnsub(watchWithFallback(primary, fallback, rows => cb(byNewest('submittedAt')(rows))));
}

/* admin moderation — publishes to the library & notifies the creator */
export async function moderateSubmission(sub, action, reason = '') {
  const subRef = doc(db, 'gameSubmissions', sub.id);
  if (action === 'approve') {
    await runTransaction(db, async tx => {
      const s = await tx.get(subRef);
      if (!s.exists()) throw new Error('Submission not found.');
      tx.update(subRef, { status: 'approved', reviewedAt: serverTimestamp(), rejectionReason: deleteField() });
      tx.set(doc(db, 'games', sub.id), {
        ...s.data(),
        status: 'approved',
        approvedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
    await createNotification({
      uid: sub.ownerId, type: 'game_approved', title: 'Game approved 🎉',
      body: `“${sub.title}” is now live in GeeChat Games.`,
      link: 'games', fromUid: state.user.uid, fromName: 'GeeChat Games',
    });
  } else if (action === 'reject') {
    await updateDoc(subRef, { status: 'rejected', rejectionReason: reason || 'No reason given', reviewedAt: serverTimestamp() });
    await createNotification({
      uid: sub.ownerId, type: 'game_rejected', title: 'Game needs changes',
      body: `“${sub.title}” wasn't approved. ${reason || ''}`.trim(),
      link: 'games', fromUid: state.user.uid, fromName: 'GeeChat Games',
    });
  } else if (action === 'suspend') {
    await updateDoc(subRef, { status: 'suspended', reviewedAt: serverTimestamp() });
    await updateDoc(doc(db, 'games', sub.id), { status: 'suspended', updatedAt: serverTimestamp() }).catch(() => { });
    await createNotification({
      uid: sub.ownerId, type: 'game_moderation', title: 'Game suspended',
      body: `“${sub.title}” was suspended by a moderator.${reason ? ` ${reason}` : ''}`,
      link: 'games', fromUid: state.user.uid, fromName: 'GeeChat Games',
    });
  } else if (action === 'restore') {
    await updateDoc(subRef, { status: 'approved', reviewedAt: serverTimestamp() });
    await updateDoc(doc(db, 'games', sub.id), { status: 'approved', updatedAt: serverTimestamp() }).catch(() => { });
  } else if (action === 'delete') {
    await deleteDoc(subRef);
    await deleteDoc(doc(db, 'games', sub.id)).catch(() => { });
  }
}

/* admin edits a published game in place (rules grant the admin full
   control of games/{id}) */
export async function adminUpdateGame(id, patch) {
  await updateDoc(doc(db, 'games', id), { ...patch, updatedAt: serverTimestamp() });
}

/* live list of every open public waiting room, across all games —
   powers the hub's room browser */
export function watchAllOpenRooms(cb, limitN = 24) {
  const primary = query(collection(db, 'gameRooms'),
    where('visibility', '==', 'public'), where('status', '==', 'waiting'),
    orderBy('createdAt', 'asc'), limit(limitN));
  const fallback = query(collection(db, 'gameRooms'),
    where('visibility', '==', 'public'), where('status', '==', 'waiting'), limit(limitN));
  const tidy = rows => rows.sort((a, b) =>
    (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0));
  return watchWithFallback(primary, fallback, rows => cb(tidy(rows)));
}

/* ═══════════ ROOMS & MATCHMAKING ═══════════ */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newRoomCode() {
  let c = '';
  for (let i = 0; i < 6; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return c;
}

export async function createRoom({ game, mode, visibility = 'public', bestOf = 1, timed = false, hostProfile }) {
  const meta = GAME_META[game];
  const room = {
    game, mode, visibility, bestOf, timed,
    code: mode === 'private' ? newRoomCode() : '',
    hostUid: state.user.uid,
    hostName: hostProfile?.displayName || state.me?.displayName || 'Player',
    hostUsername: hostProfile?.username || state.me?.username || '',
    hostPhoto: hostProfile?.photoURL || state.me?.photoURL || '',
    hostRank: rankOf(state.me).tier || 0,
    hostStreak: state.streaks?.[game] ?? 0,
    guestUid: '', guestName: '', guestUsername: '', guestPhoto: '', guestRank: 0, guestStreak: 0,
    status: 'waiting',          // waiting | active | finished | abandoned
    matchNo: 1,
    state: null,                // engine state (set when the match starts)
    scores: { host: 0, guest: 0 },
    rematch: {},
    forfeit: '',
    turnDeadline: 0,
    turnMs: meta.turnMs || 0,
    result: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  const ref = await addDoc(collection(db, 'gameRooms'), room);
  return { id: ref.id, ...room };
}

/* join a room with a transaction so two players can never take the same seat;
   the match (initial state + first turn deadline) starts atomically with the join */
export async function joinRoom(roomId) {
  const ref = doc(db, 'gameRooms', roomId);
  return runTransaction(db, async tx => {
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error('Room not found.');
    const r = s.data();
    const me = state.user.uid;
    if (r.hostUid === me || r.guestUid === me) return { id: roomId, ...r };
    if (r.status !== 'waiting' || r.guestUid) throw new Error('That room is already full.');
    const engine = engineFor(r.game);
    const fresh = engine ? engine.initial() : null;
    tx.update(ref, {
      guestUid: me,
      guestName: state.me?.displayName || 'Player',
      guestUsername: state.me?.username || '',
      guestPhoto: state.me?.photoURL || '',
      guestRank: rankOf(state.me).tier || 0,
      guestStreak: state.streaks?.[r.game] ?? 0,
      status: 'active',
      state: fresh,
      turnDeadline: r.turnMs ? Date.now() + r.turnMs : 0,
      updatedAt: serverTimestamp(),
    });
    return { id: roomId, ...r, guestUid: me };
  });
}

export async function joinByCode(code) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) throw new Error('Enter a room code first.');
  const q = query(collection(db, 'gameRooms'), where('code', '==', clean), where('status', '==', 'waiting'), limit(1));
  let snap;
  try {
    snap = await getDocs(q);
  } catch (err) {
    if (err?.code === 'permission-denied' || /permission/i.test(err?.message || '')) {
      throw new Error('No open room with that code.');
    }
    throw err;
  }
  if (snap.empty) throw new Error('No open room with that code.');
  const r = snap.docs[0];
  if (r.data().hostUid === state.user.uid) return { id: r.id, ...r.data() };
  return joinRoom(r.id);
}

/* "random opponent": auto-join any open public room for the game,
   otherwise open a new one and wait (both players' screens update live). */
export async function quickMatch(game) {
  const constraints = [where('game', '==', game), where('mode', '==', 'public'),
    where('visibility', '==', 'public'), where('status', '==', 'waiting')];
  let snap;
  try {
    snap = await getDocs(query(collection(db, 'gameRooms'), ...constraints, orderBy('createdAt', 'asc'), limit(5)));
  } catch {
    /* composite index not deployed — equality filters merge without it */
    snap = await getDocs(query(collection(db, 'gameRooms'), ...constraints, limit(5)));
  }
  const candidate = snap.docs.find(d => d.data().hostUid !== state.user.uid);
  if (candidate) return joinRoom(candidate.id);
  return createRoom({ game, mode: 'public', visibility: 'public', bestOf: 1 });
}

export function watchOpenRooms(game, cb) {
  const primary = query(collection(db, 'gameRooms'),
    where('game', '==', game), where('mode', '==', 'public'),
    where('visibility', '==', 'public'), where('status', '==', 'waiting'),
    orderBy('createdAt', 'asc'), limit(20));
  const fallback = query(collection(db, 'gameRooms'),
    where('game', '==', game), where('mode', '==', 'public'),
    where('visibility', '==', 'public'), where('status', '==', 'waiting'), limit(20));
  return watchWithFallback(primary, fallback, rows => cb(rows.filter(r => r.hostUid !== state.user.uid)));
}

export function watchRoom(roomId, cb) {
  return onSnapshot(doc(db, 'gameRooms', roomId),
    s => cb(s.exists() ? { id: s.id, ...s.data() } : null),
    err => { console.warn('room listener', err); cb(null); });
}

export async function cancelRoom(roomId) {
  await deleteDoc(doc(db, 'gameRooms', roomId)).catch(() => { });
}

export async function leaveRoom(room) {
  if (room.status === 'waiting' && room.hostUid === state.user.uid) return cancelRoom(room.id);
  return updateDoc(doc(db, 'gameRooms', room.id), {
    status: 'abandoned', updatedAt: serverTimestamp(),
  }).catch(() => { });
}

/* make a move — the transaction is the turn validator: it re-checks the
   authoritative state server-side (Firestore) before accepting the move. */
export async function submitMove(roomId, moveFn, opts = {}) {
  return runTransaction(db, async tx => {
    const ref = doc(db, 'gameRooms', roomId);
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error('Room not found.');
    const r = s.data();
    if (r.status !== 'active') throw new Error('The match is not running.');
    if (r.turnDeadline && Date.now() > r.turnDeadline + 8000) throw new Error('Your time ran out.');
    const { next, patch } = moveFn(r, opts);
    tx.update(ref, { ...patch, state: next, updatedAt: serverTimestamp() });
    return next;
  });
}

/* finalize a match exactly once — deterministic match document id */
export async function finalizeMatch({ room, winner, reason }) {
  const meta = GAME_META[room.game];
  const matchId = `${room.id}_${room.matchNo || 1}`;
  const result = { winner, reason, matchNo: room.matchNo || 1, endedAt: Date.now() };
  await runTransaction(db, async tx => {
    const ref = doc(db, 'gameRooms', room.id);
    const s = await tx.get(ref);
    if (!s.exists()) return;
    const r = s.data();
    if (r.status === 'finished' && r.result?.matchNo >= result.matchNo) return; // already recorded
    const scores = { ...(r.scores || { host: 0, guest: 0 }) };
    if (winner === 'host') scores.host = (scores.host || 0) + 1;
    if (winner === 'guest') scores.guest = (scores.guest || 0) + 1;
    const seriesOver = (bestOf) => {
      const need = Math.ceil(bestOf / 2);
      return scores.host >= need || scores.guest >= need
        || (r.matchNo || 1) >= bestOf;
    };
    const patch = {
      status: 'finished',
      result: { ...result, scores, seriesOver: seriesOver(r.bestOf || 1) },
      scores,
      updatedAt: serverTimestamp(),
    };
    tx.update(ref, patch);
    tx.set(doc(db, 'gameMatches', matchId), {
      roomId: room.id,
      game: room.game,
      bestOf: room.bestOf || 1,
      matchNo: room.matchNo || 1,
      players: [r.hostUid, r.guestUid].filter(Boolean),
      hostUid: r.hostUid, guestUid: r.guestUid || '',
      hostName: r.hostName, guestName: r.guestName,
      winnerUid: winner === 'host' ? r.hostUid : winner === 'guest' ? (r.guestUid || '') : '',
      loserUid: winner === 'host' ? (r.guestUid || '') : winner === 'guest' ? r.hostUid : '',
      draw: winner === 'draw',
      reason: reason || '',
      hostRank: r.hostRank || 0, guestRank: r.guestRank || 0,
      endedAt: serverTimestamp(),
    });
  });
  /* each player updates their own leaderboard entry from real match records */
  await refreshMyLeaderboard(room.game);
  const me = state.user.uid;
  const iWon = winner === (me === room.hostUid ? 'host' : 'guest');
  const oppUid = me === room.hostUid ? room.guestUid : room.hostUid;
  if (oppUid) {
    await createNotification({
      uid: oppUid, type: iWon ? 'match_lost' : 'match_won', title: iWon ? 'Match finished' : 'Victory!',
      body: iWon
        ? `${state.me?.displayName || 'Your opponent'} won the ${meta.name} match.`
        : `You beat ${state.me?.displayName || 'your opponent'} in ${meta.name}. Ready for a rematch?`,
      link: `game:${room.game}:${room.id}`, fromUid: me, fromName: state.me?.displayName || '',
    });
  }
  return result;
}

export async function forfeitRoom(room) {
  const me = state.user.uid;
  const winner = me === room.hostUid ? 'guest' : 'host';
  await submitMove(room.id, r => {
    if (r.status !== 'active' && r.status !== 'waiting') throw new Error('Nothing to forfeit.');
    return { next: r.state, patch: { forfeit: me } };
  }).catch(() => { });
  return finalizeMatch({ room: { ...room }, winner, reason: 'Opponent forfeited' });
}

export async function claimTimeoutWin(room) {
  const me = state.user.uid;
  const winner = me === room.hostUid ? 'guest' : 'host';
  return finalizeMatch({ room: { ...room }, winner, reason: 'Opponent ran out of time' });
}

export async function requestRematch(room) {
  await updateDoc(doc(db, 'gameRooms', room.id), { [`rematch.${state.user.uid}`]: true, updatedAt: serverTimestamp() });
}

/* when both flags are set, either client may start the next match */
export async function startRematchIfReady(room) {
  const flags = room.rematch || {};
  if (!(flags[room.hostUid] && flags[room.guestUid])) return null;
  return runTransaction(db, async tx => {
    const ref = doc(db, 'gameRooms', room.id);
    const s = await tx.get(ref);
    if (!s.exists()) return null;
    const r = s.data();
    if (r.status !== 'finished') return null;
    const matchNo = (r.matchNo || 1) + 1;
    if (matchNo > (r.bestOf || 1)) return null;
    const engine = engineFor(r.game);
    const symbols = symbolsFor(r, matchNo);
    const fresh = engine.initial();
    const deadline = r.turnMs ? Date.now() + r.turnMs : 0;
    tx.update(ref, {
      status: 'active', matchNo, state: fresh, rematch: {}, forfeit: '',
      result: null, turnDeadline: deadline, updatedAt: serverTimestamp(),
      _symbols: symbols,
    });
    return matchNo;
  });
}

/* host = symbols[0] on odd matches, swapped on even matches */
export function symbolsFor(room, matchNo = room.matchNo || 1) {
  const meta = GAME_META[room.game];
  if (!meta) return { host: '', guest: '' };
  const swap = (matchNo - 1) % 2 === 1;
  return swap
    ? { host: meta.symbols[1], guest: meta.symbols[0] }
    : { host: meta.symbols[0], guest: meta.symbols[1] };
}

export function mySymbol(room) {
  const s = symbolsFor(room);
  return state.user.uid === room.hostUid ? s.host : s.guest;
}

/* ── in-game chat ──────────────────────────────────────────────────── */
export function watchRoomChat(roomId, cb) {
  const q = query(collection(db, 'gameRooms', roomId, 'messages'), orderBy('createdAt', 'desc'), limit(40));
  return onSnapshot(q, snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() })).reverse()),
    () => cb([]));
}
export async function sendRoomChat(roomId, { text = '', quick = '' }) {
  await addDoc(collection(db, 'gameRooms', roomId, 'messages'), {
    senderId: state.user.uid,
    senderName: state.me?.displayName || '',
    senderPhoto: state.me?.photoURL || '',
    text, quick,
    createdAt: serverTimestamp(),
  });
}

/* ── game invitations (chat → real room) ───────────────────────────── */
export async function sendGameInvitation({ toUid, toName, game, roomId, roomCode, bestOf = 1 }) {
  await addDoc(collection(db, 'gameInvitations'), {
    from: state.user.uid, fromName: state.me?.displayName || '', fromUsername: state.me?.username || '',
    fromPhoto: state.me?.photoURL || '',
    to: toUid, toName, game, roomId: roomId || '', roomCode: roomCode || '',
    bestOf, status: 'pending', createdAt: serverTimestamp(),
  });
  await createNotification({
    uid: toUid, type: 'game_invite', title: 'Game invitation 🎮',
    body: `${state.me?.displayName || 'A friend'} challenges you to ${GAME_META[game]?.name || game}.${roomCode ? ` Code ${roomCode}` : ''}`,
    link: `game:${game}:${roomId || ''}`, fromUid: state.user.uid, fromName: state.me?.displayName || '',
  });
}
export function watchGameInvitations(cb) {
  const q = query(collection(db, 'gameInvitations'), where('to', '==', state.user.uid), where('status', '==', 'pending'), limit(20));
  return addUnsub(onSnapshot(q, snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))), () => cb([])));
}
export async function respondGameInvitation(inv, accept) {
  await updateDoc(doc(db, 'gameInvitations', inv.id), { status: accept ? 'accepted' : 'declined', updatedAt: serverTimestamp() });
  if (accept && inv.roomId) return joinRoom(inv.roomId);
  return null;
}

/* ── match history, stats & leaderboards ──────────────────────────── */
export function watchMyMatches(cb, limitN = 30) {
  const primary = query(collection(db, 'gameMatches'), where('players', 'array-contains', state.user.uid), orderBy('endedAt', 'desc'), limit(limitN));
  const fallback = query(collection(db, 'gameMatches'), where('players', 'array-contains', state.user.uid), limit(60));
  return addUnsub(watchWithFallback(primary, fallback, rows => cb(byNewest('endedAt')(rows))));
}

export function computeStats(matches, uid, gameId = null) {
  const rows = matches.filter(m => gameId ? m.game === gameId : true);
  let wins = 0, losses = 0, draws = 0, streak = 0, bestStreak = 0;
  for (const m of rows) {
    if (m.draw || !m.winnerUid) draws++;
    else if (m.winnerUid === uid) { wins++; streak++; bestStreak = Math.max(bestStreak, streak); }
    else { losses++; streak = 0; }
  }
  const byGame = {};
  rows.forEach(m => { byGame[m.game] = (byGame[m.game] || 0) + 1; });
  const favourite = Object.entries(byGame).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  const played = wins + losses + draws;
  return {
    played, wins, losses, draws,
    winRate: played ? Math.round((wins / played) * 100) : 0,
    streak, bestStreak, favourite,
  };
}

/* leaderboard entries are refreshed from real match records — never hand-edited */
export async function refreshMyLeaderboard(game) {
  try {
    let mine;
    try {
      const snap = await getDocs(query(collection(db, 'gameMatches'),
        where('players', 'array-contains', state.user.uid), where('game', '==', game), orderBy('endedAt', 'desc'), limit(120)));
      mine = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch {
      /* composite index not deployed — equality filters merge without it */
      const snap = await getDocs(query(collection(db, 'gameMatches'),
        where('players', 'array-contains', state.user.uid), where('game', '==', game), limit(120)));
      mine = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }
    const stats = computeStats(mine, state.user.uid, game);
    await setDoc(doc(db, 'leaderboard', `${game}_${state.user.uid}`), {
      uid: state.user.uid,
      displayName: state.me?.displayName || '',
      username: state.me?.username || '',
      photo: state.me?.photoURL || '',
      game,
      wins: stats.wins, losses: stats.losses, draws: stats.draws,
      played: stats.played, winRate: stats.winRate,
      bestStreak: stats.bestStreak,
      updatedAt: serverTimestamp(),
    }, { merge: true });
  } catch { /* leaderboard refresh is best-effort */ }
}

export function watchLeaderboard(game, cb) {
  const primary = query(collection(db, 'leaderboard'), where('game', '==', game), orderBy('wins', 'desc'), limit(10));
  const fallback = query(collection(db, 'leaderboard'), where('game', '==', game), limit(10));
  const byWins = rows => rows.sort((a, b) => (b.wins || 0) - (a.wins || 0));
  return watchWithFallback(primary, fallback, rows => cb(byWins(rows)));
}

/* rank title from lifetime wins (used on player cards) */
export function rankOf(profile) {
  const wins = profile?.stats?.wins || profile?.wins || 0;
  if (wins >= 200) return { label: 'MASTER', tier: 'master' };
  if (wins >= 100) return { label: 'DIAMOND', tier: 'diamond' };
  if (wins >= 50) return { label: 'PLATINUM', tier: 'platinum' };
  if (wins >= 20) return { label: 'GOLD', tier: 'gold' };
  if (wins >= 5) return { label: 'SILVER', tier: 'silver' };
  return { label: 'BRONZE', tier: 'bronze' };
}

/* public gaming stats snapshot for profiles (kept in users/{uid}.stats) */
export async function syncMyStats() {
  try {
    let matches;
    try {
      const snap = await getDocs(query(collection(db, 'gameMatches'),
        where('players', 'array-contains', state.user.uid), orderBy('endedAt', 'desc'), limit(200)));
      matches = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch {
      const snap = await getDocs(query(collection(db, 'gameMatches'),
        where('players', 'array-contains', state.user.uid), limit(200)));
      matches = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }
    const stats = computeStats(matches, state.user.uid);
    await updateDoc(doc(db, 'users', state.user.uid), { stats: { ...stats, updatedAt: Date.now() } });
  } catch { /* best effort */ }
}

/* ── reports (games & players) ─────────────────────────────────────── */
export async function reportGame(game, reason, details = '') {
  await addDoc(collection(db, 'reports'), {
    reporterId: state.user.uid, targetType: 'game', targetId: game.id,
    gameTitle: game.title || '', reason, details, status: 'open',
    createdAt: serverTimestamp(),
  });
}

/* ── RTDB presence for rooms (instant disconnect detection) ────────── */
let rtdb = null;
function rtdbInstance() {
  rtdb = rtdb || getDatabase();
  return rtdb;
}
export function joinRoomPresence(roomId, uid, onGone) {
  const dbRef = rtdbInstance();
  const connRef = ref(dbRef, `rooms/${roomId}/conn/${uid}`);
  rtdbSet(connRef, { online: true, at: rtdbStamp() }).catch(() => { });
  rtdbOnDisconnect(connRef).set({ online: false, at: rtdbStamp() }).catch(() => { });
  const off = onValue(ref(dbRef, `rooms/${roomId}/conn`), snap => {
    const val = snap.val() || {};
    const foe = Object.entries(val).find(([k, v]) => k !== uid && (!v || v.online === false || v === false));
    if (foe) onGone(foe[0]);
  });
  return () => {
    off();
    rtdbSet(connRef, null).catch(() => { });
  };
}

/* server clock offset (RTDB .info/serverTimeOffset) so turn timers agree */
export function watchClockOffset(cb) {
  try {
    const off = onValue(ref(rtdbInstance(), '.info/serverTimeOffset'), snap => cb(snap.val() || 0));
    return off;
  } catch { cb(0); return () => { }; }
}
