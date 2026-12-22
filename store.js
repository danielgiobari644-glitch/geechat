/* GeeChat — store.js
   Shared application state + a tiny event bus, imported by every module
   to avoid circular dependencies. */

export const state = {
  user: null,            // auth user (uid, email, displayName, photoURL…)
  me: null,              // users/{uid} profile doc
  settings: null,        // userSettings/{uid} doc
  view: 'chats',         // chats | friends | groups | discover | notifications | profile | settings
  activeConv: null,      // { id, type, data } — conversation currently open
  convList: [],          // rendered conversation summaries
  friends: [],           // friend profiles
  following: [],         // followed user uids
  groups: [],            // my groups
  unread: { chats: 0, notifs: 0, friendReqs: 0, groupInvites: 0 },
  online: navigator.onLine,
  filters: { chats: 'all' },
  gifRecent: [],
  capabilities: { push: false, gif: false }, // resolved at runtime
  _unsubs: new Set(),                        // realtime listener teardowns
};

export function unreadTotal() {
  const u = state.unread;
  return (u.chats || 0) + (u.notifs || 0) + (u.friendReqs || 0) + (u.groupInvites || 0);
}

/* ── Event bus ─────────────────────────────────────────────────────── */
const listeners = new Map();

export const bus = {
  on(evt, fn) {
    if (!listeners.has(evt)) listeners.set(evt, new Set());
    listeners.get(evt).add(fn);
    return () => bus.off(evt, fn);
  },
  off(evt, fn) { listeners.get(evt)?.delete(fn); },
  emit(evt, payload) {
    listeners.get(evt)?.forEach(fn => {
      try { fn(payload); } catch (err) { console.error(`[bus:${evt}]`, err); }
    });
  },
};

/* Unsubscribe registry — every realtime listener registers here so we can
   tear everything down on logout without leaking sockets. */
export function addUnsub(fn) { state._unsubs.add(fn); return fn; }
export function teardownListeners() {
  state._unsubs.forEach(fn => { try { fn(); } catch { /* already closed */ } });
  state._unsubs.clear();
}
