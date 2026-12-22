/* GeeChat — tutorial.js
   First-visit INTERACTIVE walkthrough. No slideshow: coach marks point at
   the real app and several steps only advance when the user actually does
   the thing (open the menu, open Moments, start a moment, visit the
   Highlights feed, search in Discover). Runs once per device
   (localStorage), positions itself responsively on every screen size and
   can never trap the user — Skip is always one tap away. */

import { state } from './store.js';
import { $, $$, icon, renderIcons, esc, closeModal } from './ui.js';

const KEY = 'geechat.tutorial.done';
const POLL_MS = 250;

let layer = null;
let spot = null;
let bubble = null;
let stepIdx = -1;
let pollTimer = null;
let stepStartedAt = 0;
let busy = false;

export function tutorialSeen() {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}
export function markTutorialDone() {
  try { localStorage.setItem(KEY, '1'); } catch { /* */ }
}

/* called once the shell has rendered after sign-in */
export function tutorialMaybeStart() {
  if (tutorialSeen()) return;
  setTimeout(() => {
    if (tutorialSeen() || !state.user || !booted()) return;
    if ($('#modalRoot')?.children.length) return;      /* never over a dialog */
    if (document.querySelector('.mom-viewer')) return; /* never over the viewer */
    startTutorial();
  }, 900);
}

function booted() { return !!$('#appShell') && !$('#appShell').classList.contains('hidden'); }

/* ── step definitions ──────────────────────────────────────────────── */
/* target: () => Element|null — always the real, live element
   wait: () => boolean      — interactive steps advance when this turns true
   next closes the step manually (and may clean up after itself)           */
const STEPS = [
  {
    title: 'Welcome to GeeChat 👋',
    text: 'This 60-second tour runs inside the real app — no slides. You\'ll tap actual buttons as we go, and you can skip any time.',
    cta: 'Let\'s go',
    skip: 'Skip tour',
    center: true,
  },
  {
    n: 2, title: 'The menu',
    text: 'Everything lives behind the menu button — Chats, Friends, Groups, Discover, Highlights, Notifications and Settings.',
    target: () => visible('[data-hmenu]'),
    wait: () => !!document.querySelector('.side-drawer'),
    hint: 'Try it — tap the menu button',
    cta: 'Open it for me',
    next: () => document.querySelector('[data-hmenu]')?.click(),
    maxWaitMs: 45000,
    skip: 'Skip tour',
  },
  {
    n: 3, title: 'Your sidebar',
    text: 'Solid, blurred and closeable: tap ✕, tap the dark background or press Esc. Pick any item to jump straight to it.',
    target: () => document.querySelector('.side-drawer'),
    wait: () => !document.querySelector('.side-drawer'),
    hint: 'Close it to continue — or',
    cta: 'Close it for me',
    next: () => document.querySelector('.side-drawer')?.querySelector('[data-side-close]')?.click(),
    maxWaitMs: 45000,
    skip: 'Skip tour',
  },
  {
    n: 4, title: 'Moments',
    text: 'Moments are your 24-hour stories — photos, clips, GIFs and voice notes for the audience you choose.',
    target: () => visible('.tabbar .tab-center') || visible('[data-hmoments]'),
    wait: () => state.view === 'moments',
    hint: 'Try it — open Moments',
    cta: 'Open it for me',
    next: () => (visible('.tabbar .tab-center') || visible('[data-hmoments]'))?.click(),
    maxWaitMs: 45000,
    skip: 'Skip tour',
  },
  {
    n: 5, title: 'Create a moment',
    text: 'From the Moments screen, “New” opens the composer.',
    target: () => visible('[data-moment-new]'),
    wait: () => !!document.querySelector('.mom-composer'),
    hint: 'Try it — tap New',
    cta: 'Open it for me',
    next: () => visible('[data-moment-new]')?.click(),
    maxWaitMs: 45000,
    skip: 'Skip tour',
  },
  {
    n: 6, title: 'Uploads you can see',
    text: 'Pick photos, video, text, GIF or voice. Every upload shows a live progress card, the Publish button waits while files transfer, and you decide who can see each moment.',
    target: () => document.querySelector('.mom-composer'),
    wait: () => !document.querySelector('.mom-composer'),
    hint: 'Add something or close the composer to continue — or',
    cta: 'Continue',
    next: () => { closeModal(); },
    maxWaitMs: 120000,
    skip: 'Skip tour',
  },
  {
    n: 7, title: 'The Highlights feed',
    text: 'The best highlights from people on GeeChat, in one feed. Follow people — or request to chat with them — right from their highlight.',
    target: () => visible('[data-view="highlights"]'),
    wait: () => state.view === 'highlights',
    hint: 'Try it — open Highlights',
    cta: 'Open it for me',
    next: () => visible('[data-view="highlights"]')?.click(),
    maxWaitMs: 45000,
    skip: 'Skip tour',
  },
  {
    n: 8, title: 'Follow & request to chat',
    text: state.view === 'highlights'
      ? 'Each highlight shows its author. “Request to chat” sends a real chat request (or opens the DM if you\'re already friends), and “Follow” notifies them that you follow their highlights.'
      : 'On any highlight in the feed: “Request to chat” sends a real chat request (or opens the DM if you\'re already friends), and “Follow” notifies them that you follow their highlights.',
    target: () => visible('.hl-card'),
    cta: 'Got it',
    skip: 'Skip tour',
  },
  {
    n: 9, title: 'Find people',
    text: 'Discover is where you meet new people — search any @username or browse public groups.',
    target: () => visible('[data-view="discover"]'),
    wait: () => state.view === 'discover',
    hint: 'Try it — open Discover',
    cta: 'Open it for me',
    next: () => visible('[data-view="discover"]')?.click(),
    maxWaitMs: 45000,
    skip: 'Skip tour',
  },
  {
    n: 10, title: 'Search by username',
    text: 'Type a friend\'s exact @username here, or scroll the public groups below. From a profile you can add a friend, message or report.',
    target: () => visible('#discSearch') || visible('[data-duser]'),
    cta: 'Got it',
    skip: 'Skip tour',
  },
  {
    title: 'You\'re all set 🎉',
    text: 'That\'s the heart of GeeChat: chat, moments, the Daily Question and highlights. Have fun — and install the app from the floating button for the full experience.',
    cta: 'Finish tour',
    center: true,
  },
];

/* ── engine ─────────────────────────────────────────────────────────── */
function visible(sel) {
  const el = typeof sel === 'string' ? document.querySelector(sel) : sel;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return (r.width > 0 && r.height > 0) ? el : null;
}

export function startTutorial() {
  if (busy) return;
  cleanup();
  busy = true;
  layer = document.createElement('div');
  layer.className = 'tut-layer';
  layer.innerHTML = `
    <div class="tut-spot"></div>
    <div class="tut-bubble" role="dialog" aria-label="GeeChat tour"></div>`;
  document.body.appendChild(layer);
  spot = $('.tut-spot', layer);
  bubble = $('.tut-bubble', layer);
  renderIcons(layer);
  stepIdx = -1;
  nextStep();
}

function nextStep() {
  stepIdx++;
  if (stepIdx >= STEPS.length) return finish();
  stepStartedAt = Date.now();
  paintStep();
  clearInterval(pollTimer);
  pollTimer = setInterval(poll, POLL_MS);
  poll();
}

function current() { return STEPS[stepIdx]; }

function paintStep() {
  const s = current();
  bubble.innerHTML = `
    ${s.n ? `<div class="tut-step-n">STEP ${s.n} / ${STEPS.length - 1}</div>` : ''}
    <h3>${esc(s.title)}</h3>
    <p>${esc(s.text)}</p>
    ${s.hint ? `<div class="tut-wait">${icon('pointer')}<span>${esc(s.hint)}</span></div>` : ''}
    <div class="tut-progress">${STEPS.map((_, i) => `<i class="${i <= stepIdx ? 'on' : ''}"></i>`).join('')}</div>
    <div class="tut-foot">
      ${s.skip ? `<button class="tut-skip" data-tut-skip>${esc(s.skip)}</button>` : ''}
      <button class="btn btn-primary btn-sm" data-tut-next>${esc(s.cta || 'Next')}</button>
    </div>`;
  renderIcons(bubble);
  $('[data-tut-skip]', bubble).onclick = () => finish();
  $('[data-tut-next]', bubble).onclick = () => {
    try { s.next?.(); } catch { /* keep going regardless */ }
    if (!s.wait) advance();
  };
  position();
}

function poll() {
  const s = current();
  if (!s) return;
  /* signed out mid-tour → stop cleanly (the tour may run again later) */
  if (!state.user || !booted()) { cleanup(false); return; }

  position();
  if (s.wait && s.wait()) { advance(); return; }

  /* never trap the user: if an interactive target never appears, move on */
  if (s.wait && s.maxWaitMs && (Date.now() - stepStartedAt) > s.maxWaitMs) {
    advance();
  }
}

function advance() {
  clearInterval(pollTimer);
  /* interactive steps that were force-skipped may leave state behind */
  const s = current();
  if (s && s.title === 'Your sidebar') document.querySelector('.side-drawer')?.querySelector('[data-side-close]')?.click();
  if (s && s.title === 'Uploads you can see') closeModal();
  setTimeout(nextStep, 60);
}

function finish() {
  markTutorialDone();
  cleanup();
}

function cleanup(markDone = false) {
  clearInterval(pollTimer);
  pollTimer = null;
  busy = false;
  layer?.remove();
  layer = spot = bubble = null;
  if (markDone) markTutorialDone();
}

function position() {
  if (!layer || !bubble) return;
  const s = current();
  const t = s?.target?.() || null;

  if (t) {
    const r = t.getBoundingClientRect();
    const pad = 7;
    spot.style.display = 'block';
    spot.style.top = `${Math.max(0, r.top - pad)}px`;
    spot.style.left = `${Math.max(0, r.left - pad)}px`;
    spot.style.width = `${r.width + pad * 2}px`;
    spot.style.height = `${r.height + pad * 2}px`;
    spot.style.borderRadius = `${Math.min(22, r.height / 2 + pad)}px`;
    /* scroll the target into view (gently) */
    const vr = t.getBoundingClientRect();
    if (vr.top < 70 || vr.bottom > innerHeight - 90) {
      t.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    placeBubbleNear(r);
  } else {
    spot.style.display = 'none';
    /* centered card */
    bubble.style.left = '50%';
    bubble.style.top = '50%';
    bubble.style.transform = 'translate(-50%, -50%)';
  }
}

function placeBubbleNear(r) {
  bubble.style.transform = 'none';
  const bw = Math.min(370, innerWidth - 28);
  const bh = bubble.offsetHeight || 190;
  const margin = 14;
  let left = Math.min(Math.max(margin, r.left), innerWidth - bw - margin);
  let top = r.bottom + 12;
  if (top + bh > innerHeight - (innerWidth <= 940 ? 84 : 16)) {
    top = r.top - bh - 12;
  }
  if (top < 10) top = Math.max(10, (innerHeight - bh) / 2);
  bubble.style.left = `${left}px`;
  bubble.style.top = `${top}px`;
  bubble.style.maxWidth = `${bw}px`;
}

/* keep the spotlight glued to the real element on resize/scroll */
addEventListener('resize', () => { if (layer) position(); }, { passive: true });
addEventListener('scroll', () => { if (layer) position(); }, { capture: true, passive: true });
