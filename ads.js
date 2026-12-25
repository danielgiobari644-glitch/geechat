/* GeeChat — ads.js
   Dedicated sponsored space (Google AdSense display unit).

   How it stays out of the app's way:
   - the dock is a real element in the list column's flow, so it reserves
     its own space and never overlays content;
   - the dedicated space becomes visible as soon as the app shell is visible
     and the real AdSense unit has requested — the creative renders inside
     when Google fills the slot; if Google reports unfilled (site not yet
     approved by AdSense, no fill available) their own code auto-hides the
     unit and the slim sponsored bar remains. Nothing is ever faked;
   - the unit is requested exactly once per page load, and only once the
     app shell is actually visible and measurable (a responsive unit
     inside display:none reports no width and would fail);
   - when the ad fills on mobile, body.ad-ready + --ad-dock-h lift the
     floating install button above it so the two can never overlap. */

const POLL_STEP_MS = 1000;
const POLL_MAX_MS = 20000;

let requested = false;
let ro = null;

function dock() { return document.getElementById('adDock'); }
function slot() { return dock()?.querySelector('ins.adsbygoogle'); }

export function initAds() { /* the loader tag lives in index.html <head> — nothing to bind at boot */ }

/* Call whenever the app shell becomes visible (after sign-in).
   Safe to call repeatedly: it is a no-op once the request went out. */
export function syncAds() {
  const d = dock(), ins = slot();
  if (!d || !ins) return;
  const shell = document.getElementById('appShell');
  if (!shell || shell.classList.contains('hidden')) return;  /* auth screen: nothing is laid out yet */
  if (d.classList.contains('ready')) { syncHeightVar(d); return; }  /* re-login: re-arm the FAB lift */
  if (requested) return;
  if (!(ins.offsetWidth > 0)) return;                        /* responsive unit needs a real width */
  requested = true;
  requestAd(ins, d);
}

/* Called when the user signs out: disarm the FAB lift while the dock is
   hidden behind the auth screen (the served ad survives for re-login). */
export function onShellHidden() {
  document.body.classList.remove('ad-ready');
  document.body.style.removeProperty('--ad-dock-h');
}

function requestAd(ins, d) {
  try {
    /* official push for this <ins> — mirrors the inline snippet of the unit */
    (window.adsbygoogle = window.adsbygoogle || []).push({});
  } catch (e) {
    console.warn('[GeeChat] sponsored space: request failed —', e?.message || e);
    return; /* dock stays collapsed: zero footprint */
  }
  /* the space shows from the moment the real unit requests; watchFill
     keeps syncing the FAB lift while Google decides the fill verdict */
  expand(d);
  watchFill(ins, d);
}

/* Track AdSense's fill verdict for the height sync (a filled unit changes
   the dock's height; an unfilled one collapses the <ins> via Google's own
   CSS). No iframe sniffing — AdSense injects a measurement iframe before
   deciding, so iframe presence cannot be trusted as a fill signal. The
   attribute observer stays alive until the verdict arrives, however slow
   the network is. */
function watchFill(ins, d) {
  let settled = false;
  const mo = new MutationObserver(() => {
    const status = ins.getAttribute('data-ad-status');
    if (status === 'filled') { settled = true; expand(d); }
    else if (status === 'unfilled') settled = true;
    if (settled) mo.disconnect();
  });
  mo.observe(ins, { attributes: true, attributeFilter: ['data-ad-status'] });
  const poll = setInterval(() => {
    const status = ins.getAttribute('data-ad-status');
    if (status === 'filled') { settled = true; expand(d); }
    else if (status === 'unfilled') settled = true;
    if (settled) clearInterval(poll);
  }, POLL_STEP_MS);
  setTimeout(() => clearInterval(poll), POLL_MAX_MS); /* observer keeps listening for a late verdict */
}

function expand(d) {
  d.classList.add('ready');
  d.setAttribute('aria-hidden', 'false');
  document.body.classList.add('ad-ready');
  syncHeightVar(d);
}

/* keep --ad-dock-h in sync so the mobile install FAB always sits above
   the ad (ResizeObserver fires on the expand transition, window resizes
   and orientation changes alike) */
function syncHeightVar(d) {
  if ('ResizeObserver' in window) {
    if (!ro) { ro = new ResizeObserver(() => syncHeightVar(d)); ro.observe(d); }
  } else {
    window.addEventListener('resize', () => syncHeightVar(d));
  }
  document.body.style.setProperty('--ad-dock-h', `${Math.round(d.offsetHeight)}px`);
}
