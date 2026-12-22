/* GeeChat — pwa.js
   Real installable-PWA plumbing: the reference install banner with the
   genuine beforeinstallprompt flow, honest iOS "Add to Home Screen"
   instructions, dismissal memory (7 days), engagement gating and
   standalone detection. */

import { state } from './store.js';
import { $, esc, icon, renderIcons, toast, openModal } from './ui.js';

const DISMISS_KEY = 'geechat.install.dismissedAt';
const ENGAGE_KEY = 'geechat.install.engaged';
const ENGAGE_THRESHOLD = 2;          /* meaningful interactions before the banner shows */
const DISMISS_DAYS = 7;

let deferredPrompt = null;
let bannerShown = false;

export function initPWA() {
  /* standalone = already installed → never show the banner */
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches
    || navigator.standalone === true;

  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredPrompt = e;
    if (!standalone) maybeShowBanner();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    bannerShown = false;
    window.__pwaBanner = 'hide';
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* */ }
    toast('GeeChat was installed 🎉', 'success', 3000);
    rerenderHome();
  });

  /* engagement counter — the banner appears only after real usage */
  countEngagement();
  setInterval(countEngagement, 30000);

  /* if the browser fires beforeinstallprompt after boot, maybeShowBanner
     runs there; iOS Safari has no such event — offer the honest manual path */
  if (!standalone && deferredPrompt === null && isIOS()) {
    maybeShowBanner(true);
  }
}

function countEngagement() {
  if (bannerShown) return;
  try {
    const n = Number(sessionStorage.getItem(ENGAGE_KEY) || 0) + 1;
    sessionStorage.setItem(ENGAGE_KEY, String(n));
  } catch { /* */ }
}

function engaged() {
  try {
    return Number(sessionStorage.getItem(ENGAGE_KEY) || 0) >= ENGAGE_THRESHOLD
      || Number(localStorage.getItem(ENGAGE_KEY) || 0) >= ENGAGE_THRESHOLD;
  } catch { return false; }
}

function recentlyDismissed() {
  try {
    const t = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return t && (Date.now() - t) < DISMISS_DAYS * 864e5;
  } catch { return false; }
}

function maybeShowBanner(forceIOSPath = false) {
  if (bannerShown || recentlyDismissed()) return;
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches;
  if (standalone) return;
  if (!forceIOSPath && !deferredPrompt && !isIOS()) return;   /* no install path at all yet */
  if (!engaged() && !forceIOSPath) return;
  /* don't interrupt an active conversation */
  if (state.activeConv) return;
  bannerShown = true;
  window.__pwaBanner = 'show';
  rerenderHome();
}

export function installNow() {
  if (deferredPrompt) {
    deferredPrompt.prompt();
    deferredPrompt.userChoice.then(({ outcome }) => {
      if (outcome === 'accepted') toast('Installing GeeChat…', 'success', 2200);
      deferredPrompt = null;
      if (outcome === 'dismissed') dismissBanner();
    }).catch(() => { });
    return;
  }
  if (isIOS()) return showIOSInstructions();
  toast('Your browser doesn\'t offer one-tap install here — use the browser menu → “Install app” / “Add to Home Screen”.', 'info', 6000);
}

export function dismissBanner() {
  bannerShown = false;
  window.__pwaBanner = 'hide';
  try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* */ }
  rerenderHome();
}

function rerenderHome() {
  if (state.view === 'home') import('./app.js').then(m => m.renderCurrentView?.());
}

function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/* honest iOS flow — Safari-only Add to Home Screen */
export function showIOSInstructions() {
  const inSafari = /^((?!chrome|android|crios|fxios|edgios).)*safari/i.test(navigator.userAgent);
  const m = openModal({
    title: 'Add GeeChat to your Home Screen',
    body: `
      ${inSafari ? '' : `<div class="picker-note" style="padding:10px 4px">${icon('info')}<div>GeeChat is best installed from <b>Safari</b>. Open this page in Safari first, then follow the steps below.</div></div>`}
      <ol class="ios-steps">
        <li><b>Open GeeChat in Safari.</b></li>
        <li>Tap the <b>Share</b> icon ${icon('share')} in the toolbar.</li>
        <li>Scroll and tap <b>Add to Home Screen</b>.</li>
        <li>Confirm by tapping <b>Add</b>.</li>
      </ol>
      <p class="muted" style="font-size:12.5px;margin:8px 0 0">GeeChat will launch full-screen from its own icon — just like an app.</p>`,
    foot: `<button class="btn btn-primary btn-sm" data-done>Got it</button>`,
  });
  renderIcons(m.el);
  $('[data-done]', m.el).onclick = () => { m.close(); dismissBanner(); };
}

/* settings/profile entry point */
export function installStatus() {
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches;
  return {
    installed: !!standalone,
    canPrompt: !!deferredPrompt,
    ios: isIOS(),
  };
}
