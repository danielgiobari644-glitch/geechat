/* GeeChat — database.js
   All data access: profiles, settings, presence, discovery, friendships,
   conversations, messages, polls, quizzes, groups and notifications. */

import {
  db, auth,
  collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  query, where, orderBy, limit, serverTimestamp, onSnapshot, runTransaction,
  writeBatch, arrayUnion, arrayRemove, increment, documentId, deleteField,
  startAfter,
} from './firebase.js';
import { EMULATOR_MODE } from './firebase.js';

/* The Firestore emulator does not attach auth tokens to transactions.
   Production Firestore is unaffected. When running under the emulator we
   transparently fall back to an equivalent read-then-write that is still
   fully protected by the security rules. */
export async function runTxOrFallback(txBody, fallbackFn) {
  try {
    return await runTransaction(db, txBody);
  } catch (err) {
    if (EMULATOR_MODE && (err?.code === 'permission-denied' || /permission/i.test(err?.message || ''))) {
      return fallbackFn();
    }
    throw err;
  }
}
import { state, bus, addUnsub } from './store.js';
import { toast } from './ui.js';

/* ── helpers ───────────────────────────────────────────────────────── */
export const dmId = (a, b) => `dm_${[a, b].sort().join('_')}`;
const convMembers = c => c?.type === 'group' ? (c.members || []) : (c.participants || []);
export const isMember = c => convMembers(c).includes(state.user?.uid);
export const isAdmin = c => c?.admins?.includes(state.user?.uid) || c?.ownerId === state.user?.uid;
export function isBlocked(uid) { return (state.blocked || []).includes(uid); }

/* Resilient realtime listener: subscribes to `primaryQ`; if the query fails
   (typically "the query requires an index" when composite indexes haven't
   been deployed yet) it transparently switches to `fallbackQ`, which must
   be satisfiable with auto-generated single-field indexes only. Rows are
   sorted/filtered client-side by the caller in that case. */
export function watchWithFallback(primaryQ, fallbackQ, cb) {
  let stopFallback = null;
  const stopPrimary = onSnapshot(primaryQ, snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))), err => {
    console.warn('primary query failed, using fallback:', err?.message || err);
    try { stopPrimary(); } catch { /* */ }
    if (stopFallback) return;
    stopFallback = onSnapshot(fallbackQ, s2 => cb(s2.docs.map(d => ({ id: d.id, ...d.data() }))), () => cb([]));
  });
  return () => { try { stopPrimary(); } catch { /* */ } try { stopFallback?.(); } catch { /* */ } };
}

function stripUser(u) {
  /* public projection — never exposes email or private data */
  return {
    uid: u.uid, username: u.username, displayName: u.displayName,
    bio: u.bio || '', photoURL: u.photoURL || '',
    online: !!u.online, lastSeen: u.lastSeen || null,
    settings: u.settings || {}, createdAt: u.createdAt || null,
  };
}

/* ── my profile & settings ─────────────────────────────────────────── */
export async function ensureUserDoc(user) {
  const ref = doc(db, 'users', user.uid);
  const snap = await getDoc(ref);
  if (snap.exists()) return snap.data();

  /* First sign-in with Google (or doc missing): build a profile. */
  let base = (user.displayName || '').trim() || user.email.split('@')[0];
  let username = (user.email.split('@')[0]).toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 15) || 'user';
  if (!/^[a-z0-9_]{3,20}$/.test(username)) username = 'user' + username.slice(0, 12);
  for (let i = 0; i < 6; i++) {
    const candidate = i === 0 ? username : `${username}${Math.floor(1000 + Math.random() * 9000)}`;
    try {
      await runTxOrFallback(
        async tx => {
          const r = doc(db, 'usernames', candidate);
          const s = await tx.get(r);
          if (s.exists()) throw new Error('taken');
          tx.set(r, { uid: user.uid, createdAt: serverTimestamp() });
        },
        async () => {
          const s = await getDoc(doc(db, 'usernames', candidate));
          if (s.exists()) throw new Error('taken');
          await setDoc(doc(db, 'usernames', candidate), { uid: user.uid, createdAt: serverTimestamp() });
        }
      );
      username = candidate;
      break;
    } catch (err) {
      if (i === 5) { username = `user_${user.uid.slice(0, 8).toLowerCase()}`; }
    }
  }
  const data = {
    uid: user.uid,
    username,
    usernameLower: username,
    displayName: base,
    bio: '',
    photoURL: user.photoURL || '',
    online: true,
    createdAt: serverTimestamp(),
    lastSeen: serverTimestamp(),
    settings: {
      requireFriendApproval: true, requireGroupApproval: true,
      showOnline: true, showLastSeen: true, readReceipts: true,
      profileVisibility: 'everyone',
    },
  };
  await setDoc(ref, data, { merge: true });
  await setDoc(doc(db, 'userSettings', user.uid), {
    theme: 'auto',
    notif: { push: true, sound: true, messages: true, groups: true, friendRequests: true, previews: true },
    updatedAt: serverTimestamp(),
  }, { merge: true });
  return { ...data, username };
}

export function watchMe(uid, cb) {
  return addUnsub(onSnapshot(doc(db, 'users', uid), snap => cb(snap.exists() ? snap.data() : null)));
}
export function watchSettings(uid, cb) {
  return addUnsub(onSnapshot(doc(db, 'userSettings', uid), snap => cb(snap.exists() ? snap.data() : null)));
}
export async function saveSettings(patch) {
  await updateDoc(doc(db, 'userSettings', state.user.uid), { ...patch, updatedAt: serverTimestamp() });
}
export async function savePrivacy(patch) {
  await updateDoc(doc(db, 'users', state.user.uid), { [`settings.${Object.keys(patch)[0]}`]: Object.values(patch)[0] });
}
export async function saveProfile(patch) {
  await updateDoc(doc(db, 'users', state.user.uid), patch);
}

/* ── presence heartbeat ────────────────────────────────────────────── */
let heartbeatTimer = null;
export function startPresence() {
  const touch = async (on) => {
    try {
      const privacy = state.me?.settings || {};
      const patch = { online: on && !!privacy.showOnline };
      if (privacy.showLastSeen || privacy.showOnline) patch.lastSeen = serverTimestamp();
      await updateDoc(doc(db, 'users', state.user.uid), patch);
    } catch { /* transient */ }
  };
  touch(true);
  clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    if (!document.hidden && state.online) touch(true);
  }, 45000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) touch(true); });
  window.addEventListener('pagehide', () => touch(false));
}
export function stopPresence() { clearInterval(heartbeatTimer); heartbeatTimer = null; }
export function isRecentlyActive(u) {
  if (!u?.lastSeen) return false;
  const t = u.lastSeen.toMillis ? u.lastSeen.toMillis() : Date.now() - 0;
  return Date.now() - t < 120000;
}

/* ── blocks & reports ──────────────────────────────────────────────── */
export function watchBlocks(uid, cb) {
  const q = query(collection(db, 'blocks'), where('blocker', '==', uid));
  return addUnsub(onSnapshot(q, snap => cb(snap.docs.map(d => d.data().blocked))));
}
export async function blockUser(uid) {
  await setDoc(doc(db, 'blocks', `${state.user.uid}_${uid}`), {
    blocker: state.user.uid, blocked: uid, createdAt: serverTimestamp(),
  });
  await removeFriendship(state.user.uid, uid);
}
export async function unblockUser(uid) {
  await deleteDoc(doc(db, 'blocks', `${state.user.uid}_${uid}`));
}

/* ── follows (real Firestore collection: follows/{follower}_{following}) ── */
export function watchMyFollows(cb) {
  if (!state.user) { cb([]); return () => {}; }
  const q = query(collection(db, 'follows'), where('follower', '==', state.user.uid));
  return addUnsub(onSnapshot(q,
    snap => cb(snap.docs.map(d => d.data().following).filter(Boolean)),
    () => {
      /* fallback to profile doc array if follows collection is restricted */
      cb(Array.isArray(state.me?.following) ? state.me.following : []);
    }));
}
export async function followUser(target) {
  const me = state.user.uid;
  const targetUid = typeof target === 'string' ? target : target?.uid;
  if (!targetUid || targetUid === me) return;
  try {
    await setDoc(doc(db, 'follows', `${me}_${targetUid}`), {
      follower: me,
      following: targetUid,
      createdAt: serverTimestamp(),
    });
  } catch {
    /* fallback to own profile doc so follow always persists under strict rules */
    await updateDoc(doc(db, 'users', me), { following: arrayUnion(targetUid) });
  }
  if (state.following && !state.following.includes(targetUid)) state.following.push(targetUid);
  if (targetUid !== me) {
    createNotification({
      uid: targetUid, type: 'follow', title: 'New follower',
      body: `${state.me?.displayName || 'Someone'} (@${state.me?.username || ''}) started following you.`,
      link: 'highlights', fromUid: me, fromName: state.me?.displayName || '', fromPhoto: state.me?.photoURL || '',
    }).catch(() => {});
  }
}
export async function unfollowUser(targetUid) {
  const me = state.user.uid;
  if (!targetUid) return;
  try {
    await deleteDoc(doc(db, 'follows', `${me}_${targetUid}`));
  } catch {
    await updateDoc(doc(db, 'users', me), { following: arrayRemove(targetUid) });
  }
  if (state.following) state.following = state.following.filter(id => id !== targetUid);
}

export async function reportTarget({ targetId, targetType, reason, details, conversationId = '' }) {
  await addDoc(collection(db, 'reports'), {
    reporterId: state.user.uid, targetType, targetId,
    conversationId, reason, details: details || '', createdAt: serverTimestamp(),
  });
}

/* ── discovery ─────────────────────────────────────────────────────── */
export async function searchUsernames(prefix) {
  const p = prefix.trim().toLowerCase();
  if (!p) return [];
  const q = query(
    collection(db, 'usernames'),
    orderBy(documentId()),
    where(documentId(), '>=', p),
    where(documentId(), '<=', p + '\uf8ff'),
    limit(12)
  );
  const snap = await getDocs(q);
  const uids = snap.docs.map(d => d.data().uid).filter(uid => uid && uid !== state.user.uid && !isBlocked(uid));
  const users = [];
  for (const uid of [...new Set(uids)]) {
    const us = await getDoc(doc(db, 'users', uid));
    if (!us.exists()) continue;
    const u = us.data();
    if (u.settings?.profileVisibility === 'friends' && !state.friends.some(f => f.uid === uid)) continue;
    users.push(stripUser(u));
  }
  return users;
}
export async function getUserByUsername(username) {
  const snap = await getDoc(doc(db, 'usernames', username.trim().toLowerCase()));
  if (!snap.exists()) return null;
  const u = await getDoc(doc(db, 'users', snap.data().uid));
  return u.exists() ? stripUser(u.data()) : null;
}
export async function getUser(uid) {
  const s = await getDoc(doc(db, 'users', uid));
  return s.exists() ? stripUser(s.data()) : null;
}
export function watchUser(uid, cb) {
  return onSnapshot(doc(db, 'users', uid), s => cb(s.exists() ? stripUser(s.data()) : null));
}

export async function discoverableGroups() {
  /* Public groups live in the conversations collection (type 'group' +
     discoverable flag). Query with both equality constraints so the query
     matches the security rules (see conversations list rule). */
  const snap = await getDocs(query(collection(db, 'conversations'),
    where('type', '==', 'group'), where('discoverable', '==', true), limit(30)));
  return snap.docs.map(d => ({ id: d.id, type: 'group', ...d.data() }))
    .filter(g => !(g.members || []).includes(state.user.uid))
    .filter(g => !(g.members || []).some(m => isBlocked(m)));
}

/* ── friendships ───────────────────────────────────────────────────── */
export async function removeFriendship(a, b) {
  const id = [a, b].sort().join('_');
  await deleteDoc(doc(db, 'friendships', id)).catch(() => {});
}
export function watchFriends(cb) {
  const q = query(collection(db, 'friendships'), where('users', 'array-contains', state.user.uid));
  return addUnsub(onSnapshot(q, async snap => {
    state.friendsLoaded = true;   /* gate checks wait for this before blocking */
    const others = snap.docs.map(d => d.data().users.find(u => u !== state.user.uid)).filter(Boolean);
    const profiles = [];
    for (const uid of others) {
      const cached = state.friends.find(f => f.uid === uid);
      profiles.push(cached || await getUser(uid));
    }
    cb(profiles.filter(Boolean));
  }, err => { state.friendsLoaded = true; console.warn('friends watcher', err); }));
}

/* Friend requests */
export async function sendFriendRequest(target) {
  const me = state.user.uid;
  if (isBlocked(target.uid)) throw new Error('You have blocked this user.');
  if (state.friends.some(f => f.uid === target.uid)) throw new Error('You are already friends.');
  if (target.settings?.requireFriendApproval === false) {
    /* the recipient allows direct adds */
    await setDoc(doc(db, 'friendships', [me, target.uid].sort().join('_')), {
      users: [me, target.uid].sort(), createdAt: serverTimestamp(),
    });
    await createNotification({
      uid: target.uid, type: 'friend_accept', title: 'New friend',
      body: `${state.me.displayName} (@${state.me.username}) added you as a friend.`,
      link: 'friends', fromUid: me, fromName: state.me.displayName,
    });
    await createNotification({
      uid: me, type: 'friend_accept', title: 'Friend added',
      body: `You are now friends with ${target.displayName} (@${target.username}).`,
      link: 'friends', fromUid: target.uid, fromName: target.displayName,
    });
    return { instant: true };
  }
  const dup = await getDocs(query(collection(db, 'friendRequests'),
    where('from', '==', me), where('to', '==', target.uid), where('status', '==', 'pending'), limit(1)));
  if (!dup.empty) throw new Error('Request already sent.');
  await addDoc(collection(db, 'friendRequests'), {
    from: me, fromName: state.me.displayName, fromUsername: state.me.username,
    fromPhoto: state.me.photoURL || '',
    to: target.uid, toName: target.displayName, toUsername: target.username,
    status: 'pending', createdAt: serverTimestamp(),
  });
  await createNotification({
    uid: target.uid, type: 'friend_request', title: 'Friend request',
    body: `${state.me.displayName} (@${state.me.username}) wants to connect.`,
    link: 'friends', fromUid: me, fromName: state.me.displayName,
  });
  return { instant: false };
}
export async function respondFriendRequest(req, accept) {
  if (accept) {
    const me = state.user.uid;
    await runTxOrFallback(
      async tx => {
        tx.update(doc(db, 'friendRequests', req.id), { status: 'accepted', updatedAt: serverTimestamp() });
        tx.set(doc(db, 'friendships', [me, req.from].sort().join('_')), {
          users: [me, req.from].sort(), createdAt: serverTimestamp(),
        });
      },
      async () => {
        await updateDoc(doc(db, 'friendRequests', req.id), { status: 'accepted', updatedAt: serverTimestamp() });
        await setDoc(doc(db, 'friendships', [me, req.from].sort().join('_')), {
          users: [me, req.from].sort(), createdAt: serverTimestamp(),
        });
      }
    );
    await createNotification({
      uid: req.from, type: 'friend_accept', title: 'Request accepted',
      body: `${state.me.displayName} (@${state.me.username}) accepted your friend request.`,
      link: 'friends', fromUid: me, fromName: state.me.displayName,
    });
  } else {
    await updateDoc(doc(db, 'friendRequests', req.id), { status: 'declined', updatedAt: serverTimestamp() });
  }
}
export async function cancelFriendRequest(req) {
  /* keep an auditable status instead of deleting the request outright */
  try {
    await updateDoc(doc(db, 'friendRequests', req.id), { status: 'cancelled', updatedAt: serverTimestamp() });
  } catch {
    await deleteDoc(doc(db, 'friendRequests', req.id));
  }
}
export function watchIncomingRequests(cb) {
  const q = query(collection(db, 'friendRequests'), where('to', '==', state.user.uid), where('status', '==', 'pending'));
  return addUnsub(onSnapshot(q, snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() })))));
}
export function watchOutgoingRequests(cb) {
  const q = query(collection(db, 'friendRequests'), where('from', '==', state.user.uid), where('status', '==', 'pending'));
  return addUnsub(onSnapshot(q, snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() })))));
}

/* ── notifications ─────────────────────────────────────────────────── */
export async function createNotification({ uid, type, title, body, link = '', fromUid = '', fromName = '', fromPhoto = '' }) {  if (!uid || uid === state.user.uid) return;
  try {
    await addDoc(collection(db, 'notifications'), {
      uid, type, title, body, link, fromUid, fromName, fromPhoto,
      read: false, createdAt: serverTimestamp(),
    });
  } catch { /* non-fatal */ }
}
export function watchNotifications(cb) {
  /* composite index (uid + createdAt) → auto-index fallback when indexes
     haven't been deployed yet; sorted client-side either way */
  const primary = query(collection(db, 'notifications'), where('uid', '==', state.user.uid), orderBy('createdAt', 'desc'), limit(60));
  const fallback = query(collection(db, 'notifications'), where('uid', '==', state.user.uid), limit(60));
  const sortNewest = rows => rows.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
  return addUnsub(watchWithFallback(primary, fallback, rows => cb(sortNewest(rows))));
}
export async function markNotificationRead(id) {
  await updateDoc(doc(db, 'notifications', id), { read: true });
}
export async function markAllNotificationsRead(ids) {
  const b = writeBatch(db);
  ids.forEach(id => b.update(doc(db, 'notifications', id), { read: true }));
  await b.commit();
}

/* ── conversations ─────────────────────────────────────────────────── */
export function watchMyDms(cb) {
  const primary = query(collection(db, 'conversations'), where('type', '==', 'dm'), where('participants', 'array-contains', state.user.uid));
  const fallback = query(collection(db, 'conversations'), where('participants', 'array-contains', state.user.uid));
  const tidy = rows => rows
    .filter(r => r.type === 'dm')
    .sort((a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0))
    .map(d => ({ ...d, type: 'dm' }));
  return addUnsub(watchWithFallback(primary, fallback, rows => cb(tidy(rows))));
}
export function watchMyGroups(cb) {
  const primary = query(collection(db, 'conversations'), where('type', '==', 'group'), where('members', 'array-contains', state.user.uid));
  const fallback = query(collection(db, 'conversations'), where('members', 'array-contains', state.user.uid));
  const tidy = rows => rows
    .filter(r => r.type === 'group')
    .sort((a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0))
    .map(d => ({ ...d, type: 'group' }));
  return addUnsub(watchWithFallback(primary, fallback, rows => cb(tidy(rows))));
}

export async function openDm(otherUid) {
  /* Conversation doc is created lazily with the first message.
     New DMs require an accepted friendship (enforced by the security
     rules as well — this guard gives a friendly message). */
  const id = dmId(state.user.uid, otherUid);
  const snap = await getDoc(doc(db, 'conversations', id));
  if (snap.exists()) return { id, type: 'dm', ...snap.data() };
  if (state.friendsLoaded === true && !state.friends.some(f => f.uid === otherUid)) {
    const err = new Error(FRIEND_GATE_MESSAGE);
    err.code = 'friend-gate';
    throw err;
  }
  return { id, type: 'dm', participants: [state.user.uid, otherUid], peerUid: otherUid, unread: {}, readAt: {}, deliveredAt: {}, typing: {} };
}

/* Exact guidance shown when private chat is attempted before friendship */
export const FRIEND_GATE_MESSAGE = 'Send a friend request and wait for it to be accepted before starting a conversation.';

/* Validated document helpers — every message reference goes through these.
   Guards against malformed paths (odd segment counts) such as the
   "conversations/{conv}/messages/{mid}/{extra}" concatenation bug. */
export function assertDocPath(path) {
  const segs = String(path).split('/').filter(Boolean);
  if (segs.length % 2 !== 0) {
    throw new Error(`Invalid document reference (odd segment count): ${path}`);
  }
  if (segs.some(s => !s || s.includes('//'))) {
    throw new Error(`Invalid document path segment: ${path}`);
  }
  return path;
}
/* Recover a conversation / message id that was accidentally built as a path
   fragment ("dm_X/messages/METG…" or "METG…/HjY…"): keep the first segment
   when it looks like a real id, so a stale composed id degrades to a working
   reference instead of an odd-segment FirebaseError. */
function saneId(value, kind) {
  const s = String(value ?? '').trim();
  if (!s) throw new Error(`Missing ${kind} id.`);
  if (!s.includes('/')) return s;
  const first = s.split('/')[0];
  console.warn(`${kind} id contained a path fragment — recovered:`, s, '→', first);
  return first;
}
export function msgDoc(convId, msgId) {
  const conv = saneId(convId, 'conversation');
  const mid = saneId(msgId, 'message');
  return doc(db, 'conversations', conv, 'messages', mid);
}

export async function sendDmFirstMessage(peerUid, payload) {
  if (!peerUid || typeof peerUid !== 'string') throw new Error('Invalid conversation partner.');
  peerUid = saneId(peerUid, 'conversation partner');
  const id = dmId(state.user.uid, peerUid);
  const ref = doc(db, 'conversations', id);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    /* mandatory friendship gate for NEW private conversations —
       the Firestore rules enforce the same requirement server-side.
       The pre-check only blocks when the friends list has actually
       loaded, so a slow first snapshot can never block a real friend. */
    if (state.friendsLoaded === true && !state.friends.some(f => f.uid === peerUid)) {
      const err = new Error(FRIEND_GATE_MESSAGE);
      err.code = 'friend-gate';
      throw err;
    }
    try {
      await setDoc(ref, {
        type: 'dm',
        participants: [state.user.uid, peerUid],
        createdAt: serverTimestamp(),
        unread: {}, readAt: {}, deliveredAt: {}, typing: {},
        lastMessage: null, updatedAt: serverTimestamp(),
      }, { merge: true });
    } catch (err) {
      /* the security rules reject conversation creation without friendship */
      if (err?.code === 'permission-denied' || /permission/i.test(err?.message || '')) {
        const gate = new Error(FRIEND_GATE_MESSAGE);
        gate.code = 'friend-gate';
        throw gate;
      }
      throw err;
    }
  }
  return sendMessage(id, payload, { participants: [state.user.uid, peerUid], type: 'dm' });
}

/* Unified message send — used by chat, polls and quizzes. */
export async function sendMessage(convId, payload, convSnapshot = null) {
  const uid = state.user.uid;
  const convIdStr = saneId(convId, 'conversation');
  /* addDoc expects a COLLECTION reference and appends its own document id —
     passing a doc() reference here appended a second auto-id and produced
     "conversations/{conv}/messages/{id}/{id}" (5 segments) on every send */
  const msgCol = collection(db, 'conversations', convIdStr, 'messages');
  const convRef = doc(db, 'conversations', convIdStr);

  const message = {
    senderId: uid,
    senderName: state.me.displayName,
    senderUsername: state.me.username,
    type: payload.type || 'text',
    text: payload.text || '',
    createdAt: serverTimestamp(),
    clientTime: Date.now(),
    reactions: {},
    ...(payload.mediaURL ? { mediaURL: payload.mediaURL } : {}),
    ...(payload.mediaName ? { mediaName: payload.mediaName } : {}),
    ...(payload.mediaSize ? { mediaSize: payload.mediaSize } : {}),
    ...(payload.mediaDuration ? { mediaDuration: payload.mediaDuration } : {}),
    ...(payload.mediaType ? { mediaType: payload.mediaType } : {}),
    ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
    ...(payload.pollId ? { pollId: payload.pollId } : {}),
    ...(payload.quizId ? { quizId: payload.quizId } : {}),
  };
  const msgRef = await addDoc(msgCol, message);

  const previewText = payload.type === 'poll' ? `📊 ${payload.text || 'Poll'}`
    : payload.type === 'quiz' ? `🧠 ${payload.text || 'Quiz'}`
    : payload.type === 'image' ? '📷 Photo'
    : payload.type === 'video' ? '🎬 Video'
    : payload.type === 'audio' ? '🎤 Voice message'
    : payload.type === 'file' ? `📎 ${payload.mediaName || 'File'}`
    : payload.type === 'gif' ? 'GIF'
    : payload.type === 'sticker' ? 'Sticker'
    : (payload.text || '');

  let convData;
  if (convSnapshot) {
    convData = convSnapshot;
  } else {
    const s = await getDoc(convRef);
    convData = s.exists() ? s.data() : null;
  }
  const recipients = (convData?.participants || convData?.members || []).filter(u => u !== uid);

  const patch = {
    lastMessage: { text: previewText, senderId: uid, senderName: state.me.displayName, type: message.type, createdAt: Date.now() },
    updatedAt: serverTimestamp(),
    [`typing.${uid}`]: deleteField(),
  };
  recipients.forEach(r => { patch[`unread.${r}`] = increment(1); patch[`deliveredAt.${r}`] = 0; });

  await updateDoc(convRef, patch);

  /* Notify recipients who are away (no recent heartbeat). */
  for (const r of recipients) {
    try {
      const u = await getUser(r);
      const away = !u || !isRecentlyActive(u);
      if (away) {
        await createNotification({
          uid: r,
          type: convData?.type === 'group' ? 'group_message' : 'message',
          title: convData?.type === 'group' ? `${convData?.name || 'Group'}` : `${state.me.displayName} (@${state.me.username})`,
          body: `${state.me.displayName}: ${previewText}`,
          link: `chat:${convId}`,
          fromUid: uid, fromName: state.me.displayName, fromPhoto: state.me.photoURL || '',
        });
      }
    } catch { /* notification is best-effort */ }
  }
  return msgRef.id;
}

export function watchMessages(convId, cb, pageSize = 30) {
  const q = query(collection(db, 'conversations', convId, 'messages'), orderBy('createdAt', 'desc'), limit(pageSize));
  let first = true;
  const un = onSnapshot(q, snap => {
    const msgs = snap.docs.map(d => ({ id: d.id, ...d.data() })).reverse();
    cb(msgs, { first, hasMore: snap.docs.length === pageSize, oldest: snap.docs[snap.docs.length - 1] || null, snap });
    first = false;
  });
  return { un, loadMore: async (startAfterDoc, cb2) => {
    const q2 = query(collection(db, 'conversations', convId, 'messages'), orderBy('createdAt', 'desc'), limit(pageSize), startAfter(startAfterDoc));
    const s = await getDocs(q2);
    cb2(s.docs.map(d => ({ id: d.id, ...d.data() })).reverse(), s.docs[s.docs.length - 1] || null);
  } };
}

export async function markConvRead(convId, convData) {
  const uid = state.user.uid;
  const patch = {
    [`readAt.${uid}`]: Date.now(),
    [`deliveredAt.${uid}`]: Date.now(),
    [`unread.${uid}`]: 0,
  };
  await updateDoc(doc(db, 'conversations', convId), patch);
}
export async function markConvDelivered(convId) {
  const uid = state.user.uid;
  await updateDoc(doc(db, 'conversations', convId), { [`deliveredAt.${uid}`]: Date.now() });
}
export async function setTyping(convId, on) {
  const uid = state.user.uid;
  try {
    if (on) await updateDoc(doc(db, 'conversations', convId), { [`typing.${uid}`]: Date.now() + 4200 });
    else await updateDoc(doc(db, 'conversations', convId), { [`typing.${uid}`]: deleteField() });
  } catch { /* typing is best-effort */ }
}

export async function editMessage(convId, mid, text) {
  await updateDoc(msgDoc(convId, mid), { text, editedAt: serverTimestamp() });
}
export async function deleteMessageForEveryone(convId, mid) {
  await updateDoc(msgDoc(convId, mid), {
    deleted: true, text: '', mediaURL: '', mediaName: '', deletedAt: serverTimestamp(),
  });
}
export async function deleteMessageForMe(convId, mid) {
  const uid = state.user.uid;
  await updateDoc(msgDoc(convId, mid), { deletedFor: arrayUnion(uid) });
}
export async function toggleReaction(convId, mid, emoji) {
  const uid = state.user.uid;
  const apply = (reactions) => updateDoc(msgDoc(convId, mid), { reactions });
  await runTxOrFallback(
    async tx => {
      const ref = msgDoc(convId, mid);
      const snap = await tx.get(ref);
      if (!snap.exists()) return;
      const reactions = { ...(snap.data().reactions || {}) };
      const arr = reactions[emoji] || [];
      if (arr.includes(uid)) {
        const next = arr.filter(x => x !== uid);
        if (next.length) reactions[emoji] = next; else delete reactions[emoji];
      } else {
        reactions[emoji] = [...arr, uid];
      }
      tx.update(ref, { reactions });
    },
    async () => {
      const snap = await getDoc(msgDoc(convId, mid));
      if (!snap.exists()) return;
      const reactions = { ...(snap.data().reactions || {}) };
      const arr = reactions[emoji] || [];
      if (arr.includes(uid)) {
        const next = arr.filter(x => x !== uid);
        if (next.length) reactions[emoji] = next; else delete reactions[emoji];
      } else {
        reactions[emoji] = [...arr, uid];
      }
      await apply(reactions);
    }
  );
}

/* ── polls ─────────────────────────────────────────────────────────── */
export async function createPoll(convId, convData, poll) {
  const ref = await addDoc(collection(db, 'polls'), {
    conversationId: convId,
    createdBy: state.user.uid,
    createdByName: state.me.displayName,
    question: poll.question,
    options: poll.options,
    multiple: !!poll.multiple,
    anonymous: !!poll.anonymous,
    expiresAt: poll.expiresAt || null,
    closed: false,
    votes: {},
    createdAt: serverTimestamp(),
  });
  await sendMessage(convId, { type: 'poll', text: poll.question, pollId: ref.id }, convData);
  return ref.id;
}
export function watchPoll(pollId, cb) {
  return onSnapshot(doc(db, 'polls', pollId), s => cb(s.exists() ? { id: s.id, ...s.data() } : null));
}
export async function votePoll(poll, optionIds) {
  const uid = state.user.uid;
  if (poll.closed || (poll.expiresAt && Date.now() > poll.expiresAt)) throw new Error('This poll has ended.');
  /* my next choice from this poll's current votes: array of option ids, or
     null when the vote is being removed entirely */
  const myNext = (votes) => {
    const prev = votes?.[uid] || [];
    if (poll.multiple) {
      const next = prev.includes(optionIds[0]) ? prev.filter(x => x !== optionIds[0]) : [...prev, optionIds[0]];
      return next.length ? next : null;
    }
    if (prev.length === 1 && prev[0] === optionIds[0]) return null;
    return [optionIds[0]];
  };
  /* write ONLY the caller's own vote field (`votes.{uid}`): the rules allow
     nothing else, and a whole-map write would clobber concurrent voters */
  const writeMyVote = (writer, prevVotes) => {
    const next = myNext(prevVotes);
    return next
      ? writer.update({ [`votes.${uid}`]: next })
      : writer.update({ [`votes.${uid}`]: deleteField() });
  };
  await runTxOrFallback(
    async tx => {
      const ref = doc(db, 'polls', poll.id);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Poll not found.');
      if (snap.data().closed || (snap.data().expiresAt && Date.now() > snap.data().expiresAt)) throw new Error('This poll has ended.');
      writeMyVote({ update: patch => tx.update(ref, patch) }, snap.data().votes);
    },
    async () => {
      const snap = await getDoc(doc(db, 'polls', poll.id));
      if (!snap.exists()) throw new Error('Poll not found.');
      writeMyVote({ update: patch => updateDoc(doc(db, 'polls', poll.id), patch) }, snap.data().votes);
    }
  );
}
export async function closePoll(pollId) {
  await updateDoc(doc(db, 'polls', pollId), { closed: true });
}

/* ── quizzes ───────────────────────────────────────────────────────── */
export async function createQuiz(convId, convData, quiz) {
  const ref = await addDoc(collection(db, 'quizzes'), {
    conversationId: convId,
    createdBy: state.user.uid,
    createdByName: state.me.displayName,
    title: quiz.title,
    description: quiz.description || '',
    timeLimitSec: quiz.timeLimitSec || 0,
    showScores: quiz.showScores !== false,
    questions: quiz.questions,
    results: {},
    createdAt: serverTimestamp(),
  });
  await sendMessage(convId, {
    type: 'quiz', text: quiz.title, quizId: ref.id,
    quizMeta: { questions: quiz.questions.length, timeLimitSec: quiz.timeLimitSec || 0, description: quiz.description || '' },
  }, convData);
  return ref.id;
}
export function watchQuiz(quizId, cb) {
  return onSnapshot(doc(db, 'quizzes', quizId), s => cb(s.exists() ? { id: s.id, ...s.data() } : null));
}
export async function submitQuiz(quiz, answers) {
  const uid = state.user.uid;
  let score = 0;
  quiz.questions.forEach((q, i) => { if (answers[i] === q.correct) score++; });
  const total = quiz.questions.length;
  const result = { score, total, answers, completedAt: Date.now() };
  /* Prefer the trusted cloud function when it's deployed; fall back to a
     direct (rules-protected) write so the feature always works. */
  try {
    const { httpsCallable, functions } = await import('./firebase.js');
    const call = httpsCallable(functions, 'submitQuizScore');
    await call({ quizId: quiz.id, answers });
  } catch {
    await updateDoc(doc(db, 'quizzes', quiz.id), { [`results.${uid}`]: result });
  }
  /* let the quiz author know */
  if (quiz.createdBy !== uid) {
    const pct = total ? Math.round((score / total) * 100) : 0;
    await createNotification({
      uid: quiz.createdBy, type: 'quiz', title: 'Quiz completed',
      body: `${state.me.displayName} scored ${score}/${total} (${pct}%) on “${quiz.title}”.`,
      link: `chat:${quiz.conversationId}`,
      fromUid: uid, fromName: state.me.displayName, fromPhoto: state.me.photoURL || '',
    });
  }
  return result;
}

/* ── groups ────────────────────────────────────────────────────────── */
export async function createGroup({ name, description, photoURL, memberProfiles = [], discoverable = false, joinApproval = true }) {
  const uid = state.user.uid;
  const members = [uid];
  const invites = [];
  for (const p of memberProfiles) {
    if (p.uid === uid) continue;
    if (p.settings?.requireGroupApproval === false) members.push(p.uid);
    else invites.push(p);
  }
  const ref = await addDoc(collection(db, 'conversations'), {
    type: 'group',
    name,
    description: description || '',
    photoURL: photoURL || '',
    ownerId: uid,
    admins: [uid],
    members,
    discoverable: !!discoverable,
    joinApproval: !!joinApproval,
    createdAt: serverTimestamp(),
    createdBy: uid,
    unread: {}, readAt: {}, deliveredAt: {}, typing: {},
    lastMessage: null, updatedAt: serverTimestamp(),
  });

  for (const p of invites) {
    await addDoc(collection(db, 'groupInvitations'), {
      groupId: ref.id, groupName: name, groupPhoto: photoURL || '',
      from: uid, fromName: state.me.displayName, fromUsername: state.me.username,
      to: p.uid, kind: 'invite', status: 'pending', createdAt: serverTimestamp(),
    });
    await createNotification({
      uid: p.uid, type: 'group_invite', title: 'Group invitation',
      body: `${state.me.displayName} invited you to join “${name}”.`,
      link: 'groups', fromUid: uid, fromName: state.me.displayName, fromPhoto: state.me.photoURL || '',
    });
  }
  for (const m of members) {
    if (m === uid) continue;
    await createNotification({
      uid: m, type: 'group_add', title: 'Added to a group',
      body: `${state.me.displayName} added you to “${name}”.`,
      link: 'groups', fromUid: uid, fromName: state.me.displayName, fromPhoto: state.me.photoURL || '',
    });
  }
  await addDoc(collection(db, 'conversations', ref.id, 'messages'), {
    senderId: uid, senderName: state.me.displayName, type: 'system',
    text: `${state.me.displayName} created the group “${name}”.`,
    createdAt: serverTimestamp(), clientTime: Date.now(), reactions: {},
  });
  return ref.id;
}

export function watchGroupInvitations(cb) {
  const q = query(collection(db, 'groupInvitations'), where('to', '==', state.user.uid), where('status', '==', 'pending'));
  return addUnsub(onSnapshot(q, snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() })))));
}

export async function respondGroupInvite(inv, accept) {
  if (accept) {
    await runTxOrFallback(
      async tx => {
        tx.update(doc(db, 'groupInvitations', inv.id), { status: 'accepted', updatedAt: serverTimestamp() });
        tx.update(doc(db, 'conversations', inv.groupId), {
          members: arrayUnion(state.user.uid),
          [`readAt.${state.user.uid}`]: Date.now(),
          [`unread.${state.user.uid}`]: 0,
        });
      },
      async () => {
        await updateDoc(doc(db, 'groupInvitations', inv.id), { status: 'accepted', updatedAt: serverTimestamp() });
        await updateDoc(doc(db, 'conversations', inv.groupId), {
          members: arrayUnion(state.user.uid),
          [`readAt.${state.user.uid}`]: Date.now(),
          [`unread.${state.user.uid}`]: 0,
        });
      }
    );
    await addDoc(collection(db, 'conversations', inv.groupId, 'messages'), {
      senderId: state.user.uid, senderName: state.me.displayName, type: 'system',
      text: `${state.me.displayName} joined the group.`,
      createdAt: serverTimestamp(), clientTime: Date.now(), reactions: {},
    });
    await createNotification({
      uid: inv.from, type: 'group_accept', title: 'Invitation accepted',
      body: `${state.me.displayName} joined “${inv.groupName}”.`,
      link: `chat:${inv.groupId}`, fromUid: state.user.uid, fromName: state.me.displayName,
    });
  } else {
    await updateDoc(doc(db, 'groupInvitations', inv.id), { status: 'declined', updatedAt: serverTimestamp() });
  }
}

export async function requestToJoinGroup(group) {
  await addDoc(collection(db, 'groupInvitations'), {
    groupId: group.id, groupName: group.name, groupPhoto: group.photoURL || '',
    from: state.user.uid, fromName: state.me.displayName, fromUsername: state.me.username,
    to: group.ownerId, kind: 'joinRequest', status: 'pending', createdAt: serverTimestamp(),
  });
  await createNotification({
    uid: group.ownerId, type: 'group_join_request', title: 'Join request',
    body: `${state.me.displayName} (@${state.me.username}) asked to join “${group.name}”.`,
    link: 'groups', fromUid: state.user.uid, fromName: state.me.displayName, fromPhoto: state.me.photoURL || '',
  });
}

export async function respondJoinRequest(req, accept) {
  if (accept) {
    const profile = await getUserByUsername(req.fromUsername);
    if (!profile) throw new Error('User not found.');
    await runTxOrFallback(
      async tx => {
        tx.update(doc(db, 'groupInvitations', req.id), { status: 'accepted', updatedAt: serverTimestamp() });
        tx.update(doc(db, 'conversations', req.groupId), { members: arrayUnion(profile.uid) });
      },
      async () => {
        await updateDoc(doc(db, 'groupInvitations', req.id), { status: 'accepted', updatedAt: serverTimestamp() });
        await updateDoc(doc(db, 'conversations', req.groupId), { members: arrayUnion(profile.uid) });
      }
    );
    await addDoc(collection(db, 'conversations', req.groupId, 'messages'), {
      senderId: profile.uid, senderName: profile.displayName, type: 'system',
      text: `${profile.displayName} joined the group.`,
      createdAt: serverTimestamp(), clientTime: Date.now(), reactions: {},
    });
    await createNotification({
      uid: profile.uid, type: 'group_add', title: 'Request approved',
      body: `Your request to join “${req.groupName}” was approved.`,
      link: `chat:${req.groupId}`, fromUid: state.user.uid, fromName: state.me.displayName,
    });
  } else {
    await updateDoc(doc(db, 'groupInvitations', req.id), { status: 'declined', updatedAt: serverTimestamp() });
  }
}

export async function deleteGroup(group) {
  await deleteDoc(doc(db, 'conversations', group.id));
}

export async function joinPublicGroup(group) {
  await updateDoc(doc(db, 'conversations', group.id), {
    members: arrayUnion(state.user.uid),
    [`readAt.${state.user.uid}`]: Date.now(),
    [`unread.${state.user.uid}`]: 0,
  });
  await addDoc(collection(db, 'conversations', group.id, 'messages'), {
    senderId: state.user.uid, senderName: state.me.displayName, type: 'system',
    text: `${state.me.displayName} joined the group.`,
    createdAt: serverTimestamp(), clientTime: Date.now(), reactions: {},
  });
}

export async function addMembersDirect(group, profiles) {
  const uids = profiles.map(p => p.uid);
  await updateDoc(doc(db, 'conversations', group.id), { members: arrayUnion(...uids) });
  await addDoc(collection(db, 'conversations', group.id, 'messages'), {
    senderId: state.user.uid, senderName: state.me.displayName, type: 'system',
    text: `${profiles.map(p => p.displayName).join(', ')} ${profiles.length > 1 ? 'were' : 'was'} added by ${state.me.displayName}.`,
    createdAt: serverTimestamp(), clientTime: Date.now(), reactions: {},
  });
  for (const p of profiles) {
    await createNotification({
      uid: p.uid, type: 'group_add', title: 'Added to a group',
      body: `${state.me.displayName} added you to “${group.name}”.`,
      link: `chat:${group.id}`, fromUid: state.user.uid, fromName: state.me.displayName,
    });
  }
}
export async function inviteMember(group, profile) {
  const dup = await getDocs(query(collection(db, 'groupInvitations'),
    where('groupId', '==', group.id), where('to', '==', profile.uid), where('status', '==', 'pending'), limit(1)));
  if (!dup.empty) throw new Error('Already invited.');
  await addDoc(collection(db, 'groupInvitations'), {
    groupId: group.id, groupName: group.name, groupPhoto: group.photoURL || '',
    from: state.user.uid, fromName: state.me.displayName, fromUsername: state.me.username,
    to: profile.uid, kind: 'invite', status: 'pending', createdAt: serverTimestamp(),
  });
  await createNotification({
    uid: profile.uid, type: 'group_invite', title: 'Group invitation',
    body: `${state.me.displayName} invited you to join “${group.name}”.`,
    link: 'groups', fromUid: state.user.uid, fromName: state.me.displayName, fromPhoto: state.me.photoURL || '',
  });
}

export async function leaveGroup(group) {
  const uid = state.user.uid;
  const members = (group.members || []).filter(m => m !== uid);
  const admins = (group.admins || []).filter(a => a !== uid);
  if (group.ownerId === uid && members.length) {
    const nextOwner = admins[0] || members[0];
    await updateDoc(doc(db, 'conversations', group.id), {
      members, admins, ownerId: nextOwner,
      [`unread.${uid}`]: deleteField(), [`readAt.${uid}`]: deleteField(), [`typing.${uid}`]: deleteField(),
    });
    await addDoc(collection(db, 'conversations', group.id, 'messages'), {
      senderId: uid, senderName: state.me.displayName, type: 'system',
      text: `${state.me.displayName} left the group.`,
      createdAt: serverTimestamp(), clientTime: Date.now(), reactions: {},
    });
  } else if (members.length === 0) {
    await deleteDoc(doc(db, 'conversations', group.id));
  } else {
    await updateDoc(doc(db, 'conversations', group.id), {
      members, admins,
      [`unread.${uid}`]: deleteField(), [`readAt.${uid}`]: deleteField(), [`typing.${uid}`]: deleteField(),
    });
    await addDoc(collection(db, 'conversations', group.id, 'messages'), {
      senderId: uid, senderName: state.me.displayName, type: 'system',
      text: `${state.me.displayName} left the group.`,
      createdAt: serverTimestamp(), clientTime: Date.now(), reactions: {},
    });
  }
}

export async function removeMember(group, uid) {
  const members = (group.members || []).filter(m => m !== uid);
  const admins = (group.admins || []).filter(a => a !== uid);
  const u = await getUser(uid);
  await updateDoc(doc(db, 'conversations', group.id), {
    members, admins,
    [`unread.${uid}`]: deleteField(), [`readAt.${uid}`]: deleteField(), [`typing.${uid}`]: deleteField(),
  });
  await addDoc(collection(db, 'conversations', group.id, 'messages'), {
    senderId: state.user.uid, senderName: state.me.displayName, type: 'system',
    text: `${u?.displayName || 'A member'} was removed by ${state.me.displayName}.`,
    createdAt: serverTimestamp(), clientTime: Date.now(), reactions: {},
  });
  await createNotification({
    uid, type: 'group_remove', title: 'Removed from group',
    body: `You were removed from “${group.name}”.`, link: 'groups', fromUid: state.user.uid, fromName: state.me.displayName,
  });
}
export async function setAdmin(group, uid, make) {
  if (make) await updateDoc(doc(db, 'conversations', group.id), { admins: arrayUnion(uid) });
  else await updateDoc(doc(db, 'conversations', group.id), { admins: arrayRemove(uid) });
}
export async function updateGroupInfo(group, patch) {
  await updateDoc(doc(db, 'conversations', group.id), patch);
}

/* ── account deletion ──────────────────────────────────────────────── */
export async function deleteMyAccount() {
  const uid = state.user.uid;
  /* remove username reservation + profile + settings */
  if (state.me?.usernameLower) {
    const r = doc(db, 'usernames', state.me.usernameLower);
    const s = await getDoc(r);
    if (s.exists() && s.data().uid === uid) await deleteDoc(r);
  }
  const myDms = await getDocs(query(collection(db, 'conversations'), where('participants', 'array-contains', uid)));
  for (const d of myDms.docs) {
    const members = (d.data().participants || []).filter(m => m !== uid);
    if (members.length === 0) await deleteDoc(d.ref);
    else await updateDoc(d.ref, { participants: members });
  }
  const myGroups = await getDocs(query(collection(db, 'conversations'), where('members', 'array-contains', uid)));
  for (const d of myGroups.docs) {
    const g = d.data();
    if (g.type !== 'group') continue;
    const members = (g.members || []).filter(m => m !== uid);
    const admins = (g.admins || []).filter(a => a !== uid);
    if (members.length === 0 || (g.ownerId === uid && admins.length === 0)) await deleteDoc(d.ref);
    else await updateDoc(d.ref, { members, admins, ...(g.ownerId === uid ? { ownerId: admins[0] || members[0] } : {}) });
  }
  const myNotifs = await getDocs(query(collection(db, 'notifications'), where('uid', '==', uid)));
  for (const d of myNotifs.docs) await deleteDoc(d.ref);
  const myTokens = await getDocs(query(collection(db, 'deviceTokens'), where('uid', '==', uid)));
  for (const d of myTokens.docs) await deleteDoc(d.ref);
  await deleteDoc(doc(db, 'userSettings', uid)).catch(() => {});
  const myFriends = await getDocs(query(collection(db, 'friendships'), where('users', 'array-contains', uid)));
  for (const d of myFriends.docs) await deleteDoc(d.ref);
  const myReqs = await getDocs(query(collection(db, 'friendRequests'), where('from', '==', uid)));
  const myReqs2 = await getDocs(query(collection(db, 'friendRequests'), where('to', '==', uid)));
  for (const d of [...myReqs.docs, ...myReqs2.docs]) await deleteDoc(d.ref);
  const myInvites = await getDocs(query(collection(db, 'groupInvitations'), where('to', '==', uid)));
  const myInvites2 = await getDocs(query(collection(db, 'groupInvitations'), where('from', '==', uid)));
  for (const d of [...myInvites.docs, ...myInvites2.docs]) await deleteDoc(d.ref);
  await deleteDoc(doc(db, 'users', uid));
}
