/* GeeChat — pwa.js
   Real installable-PWA plumbing: the reference install banner with the
   genuine beforeinstallprompt flow, honest iOS "Add to Home Screen"
   instructions, dismissal memory (7 days), engagement gating and
   standalone detection. */

import { state, bus } from './store.js';
import { $, esc, icon, renderIcons, toast, openModal } from './ui.js';

const DISMISS_KEY = 'geechat.install.dismissedAt';
const FAB_DISMISS_KEY = 'geechat.install.fabDismissed';
const ENGAGE_KEY = 'geechat.install.engaged';
const ENGAGE_THRESHOLD = 2;          /* meaningful interactions before the banner shows */
const DISMISS_DAYS = 7;

let deferredPrompt = null;
let bannerShown = false;
let pwaInited = false;
let fabBound = false;

function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches
    || navigator.standalone === true;
}

function isFabDismissed() {
  try { return sessionStorage.getItem(FAB_DISMISS_KEY) === '1'; } catch { return false; }
}

function setFabDismissed() {
  try { sessionStorage.setItem(FAB_DISMISS_KEY, '1'); } catch { /* */ }
}

export function updateFloatingInstall() {
  const wrap = $('#floatingInstallBtn');
  if (!wrap) return;
  const shouldHide = isStandalone() || isFabDismissed();
  wrap.classList.toggle('hidden', shouldHide);
  wrap.setAttribute('aria-hidden', shouldHide ? 'true' : 'false');
}

export function initFloatingInstall() {
  const wrap = $('#floatingInstallBtn');
  if (!wrap) return;
  if (!fabBound) {
    fabBound = true;
    const actionBtn = $('[data-fab-install]', wrap);
    const closeBtn = $('[data-fab-dismiss]', wrap);
    actionBtn?.addEventListener('click', () => installNow());
    closeBtn?.addEventListener('click', e => {
      e.stopPropagation();
      setFabDismissed();
      updateFloatingInstall();
    });
    renderIcons(wrap);
  }
  updateFloatingInstall();
}

export function initPWA() {
  initFloatingInstall();
  if (pwaInited) return;
  pwaInited = true;

  /* standalone = already installed → never show the banner or FAB */
  const standalone = isStandalone();

  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredPrompt = e;
    updateFloatingInstall();
    if (!isStandalone()) maybeShowBanner();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    bannerShown = false;
    window.__pwaBanner = 'hide';
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* */ }
    updateFloatingInstall();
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
  if (isStandalone()) return;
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
      updateFloatingInstall();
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
  bus.emit('pwa:banner');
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
  return {
    installed: isStandalone(),
    canPrompt: !!deferredPrompt,
    ios: isIOS(),
  };
}
