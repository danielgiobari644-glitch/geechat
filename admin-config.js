/* GeeChat — admin-config.js
   Verified admin state & live Klipy configuration stored in Firestore
   (extracted cleanly from the removed games module). */

import {
  db, auth, doc, setDoc, deleteDoc, serverTimestamp, onSnapshot,
} from './firebase.js';
import { state } from './store.js';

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
