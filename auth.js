/* GeeChat — auth.js
   Welcome screen: registration (unique username reservation), login,
   Google sign-in, password reset, password visibility, theme toggle. */

import {
  auth, db, GoogleProvider,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, signInWithPopup,
  sendPasswordResetEmail, setPersistence, browserLocalPersistence,
  browserSessionPersistence, updateProfile,
  doc, getDoc, setDoc, runTransaction, serverTimestamp,
} from './firebase.js';
import { state, bus } from './store.js';
import { runTxOrFallback } from './database.js';
import { $, $$, esc, toast, renderIcons, debounce } from './ui.js';
import { uploadImageFile } from './media.js';

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

let registering = false;
export function isRegistering() { return registering; }

export function authErrorMessage(code) {
  const map = {
    'auth/invalid-email': 'That email address doesn\'t look right.',
    'auth/missing-password': 'Please enter your password.',
    'auth/wrong-password': 'Incorrect email or password.',
    'auth/invalid-credential': 'Incorrect email or password.',
    'auth/user-not-found': 'No account found with that email.',
    'auth/email-already-in-use': 'An account with this email already exists. Try signing in.',
    'auth/weak-password': 'Password is too weak — use at least 6 characters.',
    'auth/too-many-requests': 'Too many attempts. Please wait a moment and try again.',
    'auth/network-request-failed': 'You appear to be offline. Check your connection and try again.',
    'auth/popup-blocked': 'The sign-in window was blocked by the browser. Allow popups and try again.',
    'auth/popup-closed-by-user': 'Sign-in was cancelled.',
    'auth/cancelled-popup-request': 'Sign-in was cancelled.',
    'auth/unauthorized-domain': 'Sign-in from this address is not enabled yet. The app owner needs to allow this domain in the console.',
    'auth/operation-not-allowed': 'This sign-in method is not enabled for the app yet.',
  };
    return map[code] || (code ? `Something went wrong (${code}). Please try again.` : 'Something went wrong. Please try again.');
}

function showMsg(id, text, kind = 'error') {
  const el = $(id);
  el.hidden = false;
  el.textContent = text;
  el.className = `form-msg ${kind}`;
}
function clearMsg(id) { const el = $(id); el.hidden = true; el.textContent = ''; }
function busy(btn, on, labelBusy = 'Please wait…') {
  if (on) {
    btn.dataset.label = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span><span>${esc(labelBusy)}</span>`;
  } else {
    btn.disabled = false;
    btn.innerHTML = btn.dataset.label;
    renderIcons(btn);
  }
}

/* ── Mode switching ────────────────────────────────────────────────── */
function switchMode(mode) {
  ['login', 'register', 'reset'].forEach(m => {
    $(`#auth${m[0].toUpperCase()}${m.slice(1)}`).classList.toggle('hidden', m !== mode);
  });
}
export function initAuthScreen() {
  $('#toRegister').onclick = () => switchMode('register');
  $('#toLogin').onclick = () => switchMode('login');
  $('#toReset').onclick = () => switchMode('reset');
  $('#backToLogin').onclick = () => switchMode('login');

  /* password visibility */
  $$('.eye').forEach(btn => {
    btn.onclick = () => {
      const input = $(`#${btn.dataset.eyeFor}`);
      input.type = input.type === 'password' ? 'text' : 'password';
    };
  });

  /* theme toggle on welcome screen */
  $('#authThemeToggle').onclick = () => {
    const cur = document.documentElement.getAttribute('data-theme');
    bus.emit('theme:set', cur === 'light' ? 'dark' : 'light');
  };

  /* live username availability */
  const unameInput = $('#regUsername');
  unameInput.addEventListener('input', debounce(checkUsername, 350));

  /* profile picture preview */
  $('#regPhoto').addEventListener('change', e => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 8 * 1048576) { toast('Image is too large (max 8 MB)', 'error'); e.target.value = ''; return; }
    if (!f.type.startsWith('image/')) { toast('Please choose an image file', 'error'); e.target.value = ''; return; }
    const url = URL.createObjectURL(f);
    const prev = $('#regPhotoPrev');
    prev.src = url; prev.hidden = false;
    $('#regPhotoIco').style.display = 'none';
  });

  $('#loginForm').addEventListener('submit', onLogin);
  $('#registerForm').addEventListener('submit', onRegister);
  $('#resetForm').addEventListener('submit', onReset);
  $('#googleBtn').onclick = onGoogle;
  renderIcons($('#authScreen'));
}

async function checkUsername() {
  const raw = $('#regUsername').value.trim().toLowerCase();
  const el = $('#unameState');
  el.textContent = ''; el.className = 'uname-state';
  if (!raw) return;
  if (!USERNAME_RE.test(raw)) {
    el.textContent = '3–20 chars: a-z, 0-9, _';
    el.classList.add('bad');
    return;
  }
  try {
    const snap = await getDoc(doc(db, 'usernames', raw));
    if (snap.exists()) { el.textContent = 'Username taken'; el.classList.add('bad'); }
    else { el.textContent = 'Username available'; el.classList.add('ok'); }
  } catch { /* offline — will be validated again at submit */ }
}

/* ── Login ─────────────────────────────────────────────────────────── */
async function onLogin(e) {
  e.preventDefault();
  clearMsg('#loginMsg');
  const email = $('#loginEmail').value.trim();
  const password = $('#loginPassword').value;
  if (!email || !password) return showMsg('#loginMsg', 'Please fill in both fields.');
  const btn = $('#loginBtn');
  try {
    busy(btn, true, 'Signing in…');
    await setPersistence(auth, $('#rememberMe').checked
      ? browserLocalPersistence
      : browserSessionPersistence);
    await signInWithEmailAndPassword(auth, email, password);
    /* app.js reacts to the auth state change */
  } catch (err) {
    busy(btn, false);
    showMsg('#loginMsg', authErrorMessage(err?.code));
  }
}

/* ── Google ────────────────────────────────────────────────────────── */
async function onGoogle() {
  clearMsg('#loginMsg');
  const btn = $('#googleBtn');
  try {
    busy(btn, true, 'Opening Google…');
    await setPersistence(auth, $('#rememberMe').checked
      ? browserLocalPersistence
      : browserSessionPersistence);
    await signInWithPopup(auth, GoogleProvider);
  } catch (err) {
    busy(btn, false);
    showMsg('#loginMsg', authErrorMessage(err?.code));
  }
}

/* ── Registration ──────────────────────────────────────────────────── */
async function onRegister(e) {
  e.preventDefault();
  clearMsg('#regMsg');
  const name = $('#regName').value.trim();
  const usernameRaw = $('#regUsername').value.trim().toLowerCase();
  const email = $('#regEmail').value.trim();
  const p1 = $('#regPassword').value;
  const p2 = $('#regPassword2').value;
  const bio = $('#regBio').value.trim();
  const photoFile = $('#regPhoto').files?.[0] || null;

  if (!name) return showMsg('#regMsg', 'Please enter a display name.');
  if (!USERNAME_RE.test(usernameRaw)) return showMsg('#regMsg', 'Username must be 3–20 characters (letters, numbers, underscores).');
  if (!email) return showMsg('#regMsg', 'Please enter an email address.');
  if (p1.length < 6) return showMsg('#regMsg', 'Password must be at least 6 characters.');
  if (p1 !== p2) return showMsg('#regMsg', 'Passwords don\'t match.');

  const btn = $('#registerBtn');
  try {
    busy(btn, true, 'Creating account…');

    /* Real media upload for the optional profile picture (failure is non-fatal). */
    let photoURL = '';
    if (photoFile) {
      try {
        const up = await uploadImageFile(photoFile, uid => `avatar_${uid}_${Date.now()}`, p => busy(btn, true, `Uploading photo… ${p}%`));
        photoURL = up.secure_url;
      } catch {
        toast('Profile picture couldn\'t be uploaded right now — you can add one later from your profile.', 'info', 5000);
      }
    }

    /* Create the auth account. */
    registering = true;
    const cred = await createUserWithEmailAndPassword(auth, email, p1);
    const uid = cred.user.uid;

    /* Reserve the username atomically — this fails when the name was taken
       in the seconds between the availability check and now. */
    try {
      await runTxOrFallback(
        async tx => {
          const ref = doc(db, 'usernames', usernameRaw);
          const snap = await tx.get(ref);
          if (snap.exists()) throw new Error('username-taken');
          tx.set(ref, { uid, createdAt: serverTimestamp() });
        },
        async () => {
          const snap = await getDoc(doc(db, 'usernames', usernameRaw));
          if (snap.exists()) throw new Error('username-taken');
          await setDoc(doc(db, 'usernames', usernameRaw), { uid, createdAt: serverTimestamp() });
        }
      );
    } catch (err) {
      if (err.message === 'username-taken') {
        registering = false;
        await cred.user.delete();
        busy(btn, false);
        return showMsg('#regMsg', 'That username was just taken — please pick another one.');
      }
      throw err;
    }

    const profilePatch = { displayName: name };
    if (photoURL) profilePatch.photoURL = photoURL;
    await updateProfile(cred.user, profilePatch);

    const [c1, c2] = ['#31B875', '#168B50'];
    try {
      await setDoc(doc(db, 'users', uid), {
        uid,
        username: usernameRaw,
        usernameLower: usernameRaw,
        displayName: name,
        bio: bio || '',
        photoURL: photoURL || '',
        online: true,
        createdAt: serverTimestamp(),
        lastSeen: serverTimestamp(),
        settings: {
          requireFriendApproval: true,
          requireGroupApproval: true,
          showOnline: true,
          showLastSeen: true,
          readReceipts: true,
          profileVisibility: 'everyone',
        },
      });
    } catch (e) { console.warn('profile doc', e); }
    try {
      await setDoc(doc(db, 'userSettings', uid), {
        theme: 'auto',
        notif: { push: true, sound: true, messages: true, groups: true, friendRequests: true, previews: true },
        updatedAt: serverTimestamp(),
      }, { merge: true });
    } catch (e) { console.warn('settings doc', e); }
    registering = false;

    /* app.js takes over once the auth state change fires. */
  } catch (err) {
    registering = false;
    busy(btn, false);
    if (err.message === 'username-taken') {
      try { await cred.user.delete(); } catch { /* already gone */ }
      return showMsg('#regMsg', 'That username was just taken — please pick another one.');
    }
    showMsg('#regMsg', authErrorMessage(err?.code));
  }
}

/* ── Password reset ────────────────────────────────────────────────── */
async function onReset(e) {
  e.preventDefault();
  clearMsg('#resetMsg');
  const email = $('#resetEmail').value.trim();
  if (!email) return showMsg('#resetMsg', 'Please enter your email address.');
  const btn = $('#resetBtn');
  try {
    busy(btn, true, 'Sending…');
    await sendPasswordResetEmail(auth, email);
    busy(btn, false);
    showMsg('#resetMsg', 'Reset link sent — check your inbox (and spam folder).', 'ok');
  } catch (err) {
    busy(btn, false);
    if (err?.code === 'auth/user-not-found') {
      showMsg('#resetMsg', 'If an account exists for that email, a reset link has been sent.', 'ok');
    } else {
      showMsg('#resetMsg', authErrorMessage(err?.code));
    }
  }
}

/* Used by settings.js for account deletion re-auth. */
export { updateProfile };
