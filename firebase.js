/* GeeChat — firebase.js
   Initialises the app backend services and exposes shared instances.
   (Infrastructure layer only — never referenced by name in the user interface.) */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth, browserLocalPersistence, browserSessionPersistence,
  setPersistence, GoogleAuthProvider, onAuthStateChanged,
  createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signInWithPopup, signOut, sendPasswordResetEmail,
  updatePassword, reauthenticateWithCredential, EmailAuthProvider,
  updateProfile, deleteUser, reauthenticateWithPopup
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, updateDoc,
  deleteDoc, addDoc, query, where, orderBy, limit, serverTimestamp,
  onSnapshot, runTransaction, writeBatch, arrayUnion, arrayRemove,
  increment, enableIndexedDbPersistence, Timestamp, documentId,
  deleteField, startAfter,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import {
  getFunctions, httpsCallable, connectFunctionsEmulator,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-functions.js';

/* Project configuration — supplied by the application owner. */
export const firebaseConfig = {
  apiKey: "AIzaSyADYoxE4PrnzpA3bebDyG1wdzbNOFa_8p0",
  authDomain: "geevox.firebaseapp.com",
  databaseURL: "https://geevox-default-rtdb.firebaseio.com",
  projectId: "geevox",
  storageBucket: "geevox.firebasestorage.app",
  messagingSenderId: "755614550046",
  appId: "1:755614550046:web:61e36ca92a92af5668c60f"
};

/* Web-push subscription key for background notifications.
   ⚠ Deployment requirement: generate with
     `firebase functions:shell` or the Console → Cloud Messaging → Web Push certificates.
   Until a value is provided, in-app notifications keep working and
   background push is offered once the key is configured. */
export const VAPID_PUBLIC_KEY = "BP6xdESWdAEHrC8QGQQ0uXmLKhURWVEC0UmuZd3hYmOY1Saxh28snyIDQwZyRuBtfnm_fzcRE2i1sgMC3gXZbno";

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app);

/* Local testing hook: open the app with  ?emulator=1  to run against the
   local Firebase Emulator Suite (auth :9099, firestore :8080, functions :5001)
   instead of the production project. Never active for normal visitors. */
export const EMULATOR_MODE = typeof location !== 'undefined'
  && new URLSearchParams(location.search).has('emulator');
if (EMULATOR_MODE) {
  import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js').then(m => m.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }));
  import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js').then(m => m.connectFirestoreEmulator(db, '127.0.0.1', 8080));
  connectFunctionsEmulator(functions, '127.0.0.1', 5001);
  console.info('[GeeChat] connected to local emulator suite');
}

export const GoogleProvider = new GoogleAuthProvider();
GoogleProvider.setCustomParameters({ prompt: 'select_account' });

/* Re-export everything the data layer needs, so modules import from one place. */
export {
  // auth
  onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signInWithPopup, signOut, sendPasswordResetEmail, setPersistence,
  browserLocalPersistence, browserSessionPersistence, GoogleAuthProvider,
  updatePassword, reauthenticateWithCredential, EmailAuthProvider,
  reauthenticateWithPopup, deleteUser, updateProfile,
  // firestore
  collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  query, where, orderBy, limit, serverTimestamp, onSnapshot, runTransaction,
  writeBatch, arrayUnion, arrayRemove, increment, Timestamp, documentId,
  deleteField, startAfter,
  // functions
  getFunctions, httpsCallable
};
