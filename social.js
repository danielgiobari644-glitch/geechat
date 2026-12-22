/* GeeChat — social.js
   Data layer for the social layer: The Daily Question (questions, answers,
   likes, replies, featuring) and Moments (stories with audiences, views,
   reactions, archives, highlights). All writes are shaped exactly for the
   Firestore security rules; nothing here can bypass them. */

import {
  db,
  collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  query, where, orderBy, limit, serverTimestamp, onSnapshot, runTransaction,
  writeBatch, arrayUnion, arrayRemove, increment, Timestamp, deleteField,
} from './firebase.js';
import { state, addUnsub } from './store.js';
import { watchWithFallback, createNotification, getUser } from './database.js';

/* ═══════════════ THE DAILY QUESTION ═══════════════ */

export const DAY_MS = 864e5;

export function isQuestionOpen(q) {
  if (!q || q.status !== 'published') return false;
  const closes = q.closesAt?.toMillis?.() ?? 0;
  return !closes || closes > Date.now();
}

/* the currently published question (newest first; client picks the open one
   or falls back to the most recent so the card never goes empty) */
export function watchCurrentQuestion(cb) {
  const primary = query(collection(db, 'dailyQuestions'), where('status', '==', 'published'), orderBy('publishAt', 'desc'), limit(1));
  const fallback = query(collection(db, 'dailyQuestions'), where('status', '==', 'published'), limit(5));
  const pick = rows => {
    const sorted = rows.sort((a, b) => (b.publishAt?.toMillis?.() ?? 0) - (a.publishAt?.toMillis?.() ?? 0));
    return sorted.find(q => isQuestionOpen(q)) || sorted[0] || null;
  };
  const off = watchWithFallback(primary, fallback, rows => cb(pick(rows)));
  return addUnsub(off);
}

/* admin: every question, newest first */
export function watchAllQuestions(cb) {
  const primary = query(collection(db, 'dailyQuestions'), orderBy('createdAt', 'desc'), limit(100));
  const fallback = query(collection(db, 'dailyQuestions'), limit(100));
  const sort = rows => rows.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
  return addUnsub(watchWithFallback(primary, fallback, rows => cb(sort(rows))));
}

export async function createQuestion({ question, description = '', closesInDays = 1, publishAt = null }) {
  const ref = await addDoc(collection(db, 'dailyQuestions'), {
    question: question.trim(),
    description: String(description || '').trim(),
    status: publishAt ? 'scheduled' : 'draft',
    publishAt: publishAt || null,
    closesAt: null,
    answerCount: 0,
    createdBy: state.user.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return ref.id;
}

export async function updateQuestion(id, patch) {
  await updateDoc(doc(db, 'dailyQuestions', id), { ...patch, updatedAt: serverTimestamp() });
}

/* publish now (or at a future time — the client re-publishes when the clock
   reaches publishAt; the rules only allow the admin to touch these fields) */
export async function publishQuestion(q, closesInDays = 1) {
  const closes = new Date(Date.now() + Math.max(1, closesInDays) * DAY_MS);
  await updateDoc(doc(db, 'dailyQuestions', q.id), {
    status: 'published',
    publishAt: q.publishAt || serverTimestamp(),
    closesAt: Timestamp.fromDate(closes),
    updatedAt: serverTimestamp(),
  });
}

export async function archiveQuestion(id) {
  await updateDoc(doc(db, 'dailyQuestions', id), { status: 'archived', updatedAt: serverTimestamp() });
}
export async function deleteQuestion(id) {
  await deleteDoc(doc(db, 'dailyQuestions', id));
}

/* one answer per user: the document id IS `questionId_uid`, so a second
   submission can only ever be an update of the author's own answer */
export const answerId = (qid, uid) => `${qid}_${uid}`;

export async function submitAnswer(q, text) {
  if (!isQuestionOpen(q)) throw new Error('This question has closed.');
  const uid = state.user.uid;
  const clean = String(text || '').trim();
  if (!clean) throw new Error('Write something first.');
  if (clean.length > 600) throw new Error('Answers are limited to 600 characters.');
  const ref = doc(db, 'dqAnswers', answerId(q.id, uid));
  await runTxOrSet(ref, {
    questionId: q.id,
    uid,
    displayName: state.me.displayName,
    username: state.me.username,
    photoURL: state.me.photoURL || '',
    text: clean,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    likes: [],
    likeCount: 0,
    replyCount: 0,
    featured: false,
  });
  incrementAnswerCount(q.id, 1).catch(() => { });
  return ref.id;
}

async function runTxOrSet(ref, data) {
  try {
    await runTransaction(db, async tx => {
      const s = await tx.get(ref);
      if (s.exists()) throw new Error('ALREADY_ANSWERED');
      tx.set(ref, data);
    });
  } catch (err) {
    if (err?.message === 'ALREADY_ANSWERED') {
      /* update instead — same shape the rules allow before the deadline */
      const { text, updatedAt } = data;
      await updateDoc(ref, { text, updatedAt });
      return;
    }
    throw err;
  }
}

async function incrementAnswerCount(qid, delta) {
  await updateDoc(doc(db, 'dailyQuestions', qid), { answerCount: increment(delta) });
}

export async function editAnswer(a, text) {
  const clean = String(text || '').trim();
  if (!clean) throw new Error('The answer can\'t be empty.');
  await updateDoc(doc(db, 'dqAnswers', a.id), { text: clean, updatedAt: serverTimestamp() });
}

export async function deleteAnswer(q, a) {
  await deleteDoc(doc(db, 'dqAnswers', a.id));
  if (!a.featured) incrementAnswerCount(q.id, -1).catch(() => { });
}

/* likes: array of uids on the answer (atomic toggle in a transaction) */
export async function toggleAnswerLike(a) {
  const uid = state.user.uid;
  const ref = doc(db, 'dqAnswers', a.id);
  let liked = false;
  await runTransaction(db, async tx => {
    const s = await tx.get(ref);
    if (!s.exists()) return;
    const d = s.data();
    const likes = d.likes || [];
    if (likes.includes(uid)) {
      tx.update(ref, { likes: likes.filter(x => x !== uid), likeCount: Math.max(0, (d.likeCount || 1) - 1) });
      liked = false;
    } else {
      tx.update(ref, { likes: [...likes, uid], likeCount: (d.likeCount || 0) + 1 });
      liked = true;
    }
  }).catch(async () => {
    /* non-transactional fallback (emulator / transient) */
    const s = await getDoc(ref);
    if (!s.exists()) return;
    const d = s.data();
    const likes = d.likes || [];
    if (likes.includes(uid)) {
      liked = false;
      await updateDoc(ref, { likes: likes.filter(x => x !== uid), likeCount: Math.max(0, (d.likeCount || 1) - 1) });
    } else {
      liked = true;
      await updateDoc(ref, { likes: [...likes, uid], likeCount: (d.likeCount || 0) + 1 });
    }
  });
  if (liked && a.uid !== uid) {
    await createNotification({
      uid: a.uid, type: 'dq_like', title: 'New like on your answer',
      body: `${state.me.displayName} liked your Daily Question answer.`,
      link: `daily:${a.questionId}`, fromUid: uid, fromName: state.me.displayName, fromPhoto: state.me.photoURL || '',
    });
  }
  return liked;
}

/* replies to answers */
export async function postReply(a, text) {
  const clean = String(text || '').trim();
  if (!clean) throw new Error('Write a reply first.');
  if (clean.length > 400) throw new Error('Replies are limited to 400 characters.');
  const ref = await addDoc(collection(db, 'dqReplies'), {
    answerId: a.id, questionId: a.questionId,
    uid: state.user.uid,
    displayName: state.me.displayName,
    username: state.me.username,
    photoURL: state.me.photoURL || '',
    text: clean,
    createdAt: serverTimestamp(),
  });
  updateDoc(doc(db, 'dqAnswers', a.id), { replyCount: increment(1) }).catch(() => { });
  if (a.uid !== state.user.uid) {
    await createNotification({
      uid: a.uid, type: 'dq_reply', title: 'New reply to your answer',
      body: `${state.me.displayName}: ${clean.slice(0, 80)}`,
      link: `daily:${a.questionId}`, fromUid: state.user.uid, fromName: state.me.displayName, fromPhoto: state.me.photoURL || '',
    });
  }
  return ref.id;
}

export function watchReplies(answerId_, cb) {
  const q = query(collection(db, 'dqReplies'), where('answerId', '==', answerId_), limit(60));
  const sort = rows => rows.sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0));
  const un = onSnapshot(q, snap => cb(sort(snap.docs.map(d => ({ id: d.id, ...d.data() })))), () => cb([]));
  return () => { try { un(); } catch { /* */ } };
}

export async function deleteReply(r) {
  await deleteDoc(doc(db, 'dqReplies', r.id));
  updateDoc(doc(db, 'dqAnswers', r.answerId), { replyCount: increment(-1) }).catch(() => { });
}

/* featuring (admin): only one featured answer per question. The featured
   recognition is mirrored onto the author's profile (rules: admin-only key) */
export async function featureAnswer(q, a) {
  const prev = (await getDocs(query(collection(db, 'dqAnswers'), where('questionId', '==', q.id), where('featured', '==', true), limit(5))))
    .docs.map(d => ({ id: d.id, ...d.data() }));
  const batch = writeBatch(db);
  prev.filter(p => p.id !== a.id).forEach(p => batch.update(doc(db, 'dqAnswers', p.id), { featured: false, featuredAt: null }));
  batch.update(doc(db, 'dqAnswers', a.id), { featured: true, featuredAt: serverTimestamp(), featuredBy: state.user.uid });
  await batch.commit();
  await updateDoc(doc(db, 'users', a.uid), {
    featuredAnswer: { questionId: q.id, question: q.question, answerId: a.id, text: a.text, featuredAt: Date.now() },
  }).catch(() => { });
  await createNotification({
    uid: a.uid, type: 'dq_featured', title: '⭐ Your answer was featured!',
    body: `Your Daily Question answer was picked as the featured answer. Check your profile!`,
    link: `daily:${q.id}`, fromUid: state.user.uid, fromName: state.me.displayName, fromPhoto: state.me.photoURL || '',
  });
}

export async function unfeatureAnswer(q, a) {
  await updateDoc(doc(db, 'dqAnswers', a.id), { featured: false, featuredAt: null });
  await updateDoc(doc(db, 'users', a.uid), { featuredAnswer: deleteField() }).catch(() => { });
}

export function watchAnswers(qid, cb) {
  const primary = query(collection(db, 'dqAnswers'), where('questionId', '==', qid), orderBy('createdAt', 'desc'), limit(80));
  const fallback = query(collection(db, 'dqAnswers'), where('questionId', '==', qid), limit(80));
  const sort = rows => rows.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
  return addUnsub(watchWithFallback(primary, fallback, rows => cb(sort(rows))));
}

/* ═══════════════ MOMENTS ═══════════════ */

export const AUDIENCE_MODES = ['everyone', 'friends', 'close', 'selected', 'hide'];

export function momentLive(m) {
  const exp = m.expiresAt?.toMillis?.() ?? 0;
  return !m.archived && (!exp || exp > Date.now());
}

export function canSeeMoment(m, meUid = state.user?.uid) {
  if (!m) return false;
  if (m.uid === meUid) return true;
  if (!momentLive(m)) return false;
  const aud = m.audience || { mode: 'friends' };
  const friend = (state.friends || []).some(f => f.uid === m.uid);
  switch (aud.mode) {
    case 'everyone': return true;
    case 'friends': return friend;
    case 'close': return (aud.closeUids || []).includes(meUid);
    case 'selected': return (aud.uids || []).includes(meUid);
    case 'hide': return friend && !(aud.uids || []).includes(meUid);
    default: return false;
  }
}

function audienceValid(aud) {
  return aud && AUDIENCE_MODES.includes(aud.mode)
    && (aud.mode !== 'selected' && aud.mode !== 'hide' || (Array.isArray(aud.uids) && aud.uids.length <= 100));
}

export async function createMoment({ items, audience, mutedReplies = false }) {
  if (!items?.length) throw new Error('A moment needs at least one item.');
  if (!audienceValid(audience)) throw new Error('Choose an audience for this moment.');
  /* Close Circle is snapshotted onto the moment at publish time so the
     security rules can authorize viewers without reading the owner's
     private profile */
  const aud = { ...audience };
  if (aud.mode === 'close') aud.closeUids = [...(state.me?.closeCircle || [])];
  const ref = await addDoc(collection(db, 'moments'), {
    uid: state.user.uid,
    username: state.me.username,
    displayName: state.me.displayName,
    photoURL: state.me.photoURL || '',
    items: items.map(it => ({
      type: it.type, url: it.url || '', thumb: it.thumb || '', text: it.text || '',
      bg: it.bg || '', font: it.font || '', color: it.color || '',
      overlays: it.overlays || [], durationMs: it.durationMs || 5000,
      mediaDuration: it.mediaDuration || 0,
    })),
    audience: aud,
    allowReplies: !mutedReplies,
    archived: false,
    viewCount: 0,
    reactionCount: 0,
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromDate(new Date(Date.now() + DAY_MS)),
  });
  return ref.id;
}

export async function deleteMoment(m) {
  await deleteDoc(doc(db, 'moments', m.id));
}
export async function setMomentArchived(m, archived) {
  await updateDoc(doc(db, 'moments', m.id), { archived: !!archived });
}
export async function updateMomentAudience(m, audience) {
  if (!audienceValid(audience)) throw new Error('Invalid audience.');
  await updateDoc(doc(db, 'moments', m.id), { audience });
}
export async function setMomentReplies(m, allow) {
  await updateDoc(doc(db, 'moments', m.id), { allowReplies: !!allow });
}

/* my moments (all states — the archive view filters client-side) */
export function watchMyMoments(cb) {
  const q = query(collection(db, 'moments'), where('uid', '==', state.user.uid), limit(100));
  const sort = rows => rows.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
  return addUnsub(onSnapshot(q, snap => cb(sort(snap.docs.map(d => ({ id: d.id, ...d.data() })))), () => cb([])));
}

/* the strip: my moments + friends' moments (chunked `in` queries —
   Firestore caps `in` at 10 values per query) */
export function watchCircleMoments(cb) {
  const uids = [state.user.uid, ...(state.friends || []).map(f => f.uid)].slice(0, 10);
  const chunks = [];
  for (let i = 0; i < uids.length; i += 10) chunks.push(uids.slice(i, i + 10));
  const merged = new Map();
  let pending = chunks.length;
  const flush = () => {
    const rows = [...merged.values()].sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
    cb(rows);
  };
  const unsubs = chunks.map(chunk => onSnapshot(
    query(collection(db, 'moments'), where('uid', 'in', chunk), limit(60)),
    snap => {
      snap.docs.forEach(d => merged.set(d.id, { id: d.id, ...d.data() }));
      pending--; flush();
    },
    () => { pending--; flush(); }
  ));
  return addUnsub(() => unsubs.forEach(u => { try { u(); } catch { /* */ } }));
}

/* muted moment authors live on my own profile doc */
export async function setMomentMuted(uid, muted) {
  await updateDoc(doc(db, 'users', state.user.uid), {
    momentsMuted: muted ? arrayUnion(uid) : arrayRemove(uid),
  });
}

/* Close Circle management (my profile doc) */
export async function setCloseCircle(uid, member) {
  await updateDoc(doc(db, 'users', state.user.uid), {
    closeCircle: member ? arrayUnion(uid) : arrayRemove(uid),
  });
}

/* views */
export async function addMomentView(m) {
  if (m.uid === state.user.uid) return;
  try {
    await setDoc(doc(db, 'moments', m.id, 'views', state.user.uid), {
      uid: state.user.uid,
      displayName: state.me.displayName,
      username: state.me.username,
      photoURL: state.me.photoURL || '',
      viewedAt: serverTimestamp(),
    }, { merge: true });
    updateDoc(doc(db, 'moments', m.id), { viewCount: increment(1) }).catch(() => { });
  } catch { /* rules prevent viewing moments I can't see — fine */ }
}

export function watchMomentViews(momentId, cb) {
  const q = query(collection(db, 'moments', momentId, 'views'), orderBy('viewedAt', 'desc'), limit(200));
  return onSnapshot(q, snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))), () => cb([]));
}

/* reactions */
export const MOMENT_REACTIONS = ['❤️', '🔥', '😂', '😮', '👏', '💯'];

export async function toggleMomentReaction(m, emoji) {
  const uid = state.user.uid;
  const ref = doc(db, 'moments', m.id, 'reactions', uid);
  const s = await getDoc(ref);
  if (s.exists() && s.data().emoji === emoji) {
    await deleteDoc(ref);
    updateDoc(doc(db, 'moments', m.id), { reactionCount: increment(-1) }).catch(() => { });
    return false;
  }
  await setDoc(ref, {
    uid, emoji,
    displayName: state.me.displayName,
    photoURL: state.me.photoURL || '',
    createdAt: serverTimestamp(),
  }, { merge: true });
  if (!s.exists()) updateDoc(doc(db, 'moments', m.id), { reactionCount: increment(1) }).catch(() => { });
  if (m.uid !== uid) {
    await createNotification({
      uid: m.uid, type: 'moment_reaction', title: 'New reaction to your Moment',
      body: `${state.me.displayName} reacted ${emoji} to your moment.`,
      link: `moment:${m.id}`, fromUid: uid, fromName: state.me.displayName, fromPhoto: state.me.photoURL || '',
    });
  }
  return true;
}

export function watchMomentReactions(momentId, cb) {
  const q = query(collection(db, 'moments', momentId, 'reactions'), limit(100));
  return onSnapshot(q, snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))), () => cb([]));
}

/* mentions inside moment text/captions (@username) */
export function extractMentions(text = '') {
  return [...new Set((String(text).match(/@([a-z0-9_]{3,20})/gi) || [])
    .map(s => s.slice(1).toLowerCase()))];
}

export async function notifyMentions(usernames, { momentId, by }) {
  for (const uname of usernames) {
    if (uname === state.me.username) continue;
    try {
      const { getUserByUsername } = await import('./database.js');
      const u = await getUserByUsername(uname);
      if (!u) continue;
      await createNotification({
        uid: u.uid, type: 'mention', title: 'You were mentioned',
        body: `${state.me.displayName} mentioned you in a moment.`,
        link: `moment:${momentId}`, fromUid: state.user.uid, fromName: state.me.displayName, fromPhoto: state.me.photoURL || '',
      });
    } catch { /* best effort */ }
  }
}

/* ═══════════════ HIGHLIGHTS ═══════════════ */

export async function createHighlight({ title, coverUrl = '', items = [], visibility = 'friends' }) {
  if (!title.trim()) throw new Error('Give the highlight a name.');
  return (await addDoc(collection(db, 'highlights'), {
    uid: state.user.uid,
    username: state.me.username,
    title: title.trim().slice(0, 40),
    coverUrl, items, visibility,
    likes: [],
    likeCount: 0,
    createdAt: serverTimestamp(),
  })).id;
}

export async function updateHighlight(id, patch) {
  await updateDoc(doc(db, 'highlights', id), patch);
}

export async function deleteHighlight(id) {
  await deleteDoc(doc(db, 'highlights', id));
}

export function watchMyHighlights(cb) {
  const q = query(collection(db, 'highlights'), where('uid', '==', state.user.uid), limit(50));
  return addUnsub(onSnapshot(q, snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))), err => {
    console.warn('[highlights] my highlights query failed:', err?.message || err);
    cb([]);
  }));
}

export function watchHighlightsOf(uid, cb) {
  const primary = query(collection(db, 'highlights'), where('uid', '==', uid), where('visibility', '==', 'everyone'), limit(50));
  const fallback = query(collection(db, 'highlights'), where('uid', '==', uid), limit(50));
  const off = watchWithFallback(primary, fallback,
    rows => cb(rows.filter(h => h.uid === uid && (h.visibility === 'everyone' || (state.friends || []).some(f => f.uid === uid)))));
  return addUnsub(off);
}

/* Highlights feed: public highlights + own + friends', ranked by best
   (likes * 3 + item count * 2 + recency boost) — strictly real Firestore data. */
function highlightScore(h) {
  const likes = Number(h.likeCount ?? (Array.isArray(h.likes) ? h.likes.length : 0));
  const items = Array.isArray(h.items) ? h.items.length : 0;
  const ageDays = h.createdAt?.toMillis ? Math.max(0, (Date.now() - h.createdAt.toMillis()) / DAY_MS) : 30;
  const recency = Math.max(0, 14 - ageDays) * 0.4;
  return likes * 3 + items * 2 + recency;
}

export function watchFeedHighlights(cb) {
  const merged = new Map();
  const stops = [];
  const settled = new Set();
  const expected = new Set();
  let lastError = null;
  let sawSuccess = false;
  let stopped = false;

  const emit = () => {
    if (stopped) return;
    const friendSet = new Set((state.friends || []).map(f => f.uid));
    const meUid = state.user?.uid;
    const list = [...merged.values()]
      .filter(h => h && (h.visibility === 'everyone' || h.uid === meUid || friendSet.has(h.uid)))
      .sort((a, b) => {
        const sd = highlightScore(b) - highlightScore(a);
        if (Math.abs(sd) > 0.01) return sd;
        return (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0);
      });
    const loading = expected.size > 0 && settled.size < expected.size && !sawSuccess;
    const error = !list.length && !sawSuccess && lastError ? lastError : null;
    cb(list, { loading, error });
  };

  const markDone = (key, err = null) => {
    settled.add(key);
    if (err) lastError = err;
    else sawSuccess = true;
    emit();
  };

  const attachSource = (key, q, onFallback = null) => {
    expected.add(key);
    const stop = onSnapshot(q, snap => {
      snap.docs.forEach(d => merged.set(d.id, { id: d.id, ...d.data() }));
      markDone(key);
    }, err => {
      console.warn(`[highlights:${key}] query failed:`, err?.message || err);
      if (onFallback) {
        onFallback(err);
      } else {
        markDone(key, err);
      }
    });
    stops.push(stop);
  };

  /* everyone / public highlights (with unfiltered single-collection fallback) */
  const pubQ = query(collection(db, 'highlights'), where('visibility', '==', 'everyone'), limit(60));
  attachSource('pub', pubQ, () => {
    const fbQ = query(collection(db, 'highlights'), limit(60));
    const stopFb = onSnapshot(fbQ, snap => {
      snap.docs.forEach(d => merged.set(d.id, { id: d.id, ...d.data() }));
      markDone('pub');
    }, fbErr => {
      console.warn('[highlights:pub-fallback] query failed:', fbErr?.message || fbErr);
      markDone('pub', fbErr);
    });
    stops.push(stopFb);
  });

  /* own highlights */
  if (state.user?.uid) {
    const myQ = query(collection(db, 'highlights'), where('uid', '==', state.user.uid), limit(30));
    attachSource('mine', myQ);
  }

  /* friends' highlights (including friends-only), chunked in groups of 10 */
  const friendUids = [...new Set((state.friends || []).map(f => f.uid).filter(Boolean))];
  for (let i = 0; i < friendUids.length; i += 10) {
    const chunk = friendUids.slice(i, i + 10);
    const frQ = query(collection(db, 'highlights'), where('uid', 'in', chunk), limit(40));
    attachSource(`fr_${i}`, frQ);
  }

  /* fire initial loading state cleanly */
  emit();

  return addUnsub(() => {
    stopped = true;
    stops.forEach(fn => { try { fn(); } catch { /* */ } });
  });
}

export async function toggleHighlightLike(h) {
  const uid = state.user.uid;
  const ref = doc(db, 'highlights', h.id);
  let liked = false;
  await runTransaction(db, async tx => {
    const s = await tx.get(ref);
    if (!s.exists()) return;
    const d = s.data();
    const likes = Array.isArray(d.likes) ? d.likes : [];
    if (likes.includes(uid)) {
      liked = false;
      tx.update(ref, { likes: likes.filter(x => x !== uid), likeCount: Math.max(0, (d.likeCount || likes.length || 1) - 1) });
    } else {
      liked = true;
      tx.update(ref, { likes: [...likes, uid], likeCount: (d.likeCount || likes.length || 0) + 1 });
    }
  });
  if (liked && h.uid !== uid) {
    createNotification({
      uid: h.uid, type: 'highlight_like', title: 'New like on your Highlight',
      body: `${state.me?.displayName || 'Someone'} liked “${h.title || 'your highlight'}”.`,
      link: 'highlights', fromUid: uid, fromName: state.me?.displayName || '', fromPhoto: state.me?.photoURL || '',
    }).catch(() => {});
  }
  return liked;
}
