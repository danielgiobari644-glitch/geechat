/* GeeChat — tutorial.js
   Genuine interactive, responsive in-app walkthrough shown ONLY to users
   who haven't completed or skipped it yet. Spotlights real live UI elements
   and advances when the user clicks the highlighted control or taps Next. */

import { state, bus } from './store.js';
import { saveProfile } from './database.js';
import { $, $$, icon, renderIcons } from './ui.js';

const KEY_PREFIX = 'geechat.tutorial.seen.';

let active = false;
let stepIdx = 0;
let overlay = null;
let ro = null;
let currentTarget = null;
let targetClickCleanup = null;
let maybeTimer = null;
let settleTimers = [];

function seenKey(uid) {
  return `${KEY_PREFIX}${uid || 'anon'}`;
}

export function hasSeenTutorial(uid = state.user?.uid) {
  if (!uid) return true;
  try {
    if (localStorage.getItem(seenKey(uid)) === '1') return true;
  } catch { /* ignore */ }
  if (state.me?.tutorialSeen === true) return true;
  return false;
}

function markSeen() {
  const uid = state.user?.uid;
  if (!uid) return;
  try { localStorage.setItem(seenKey(uid), '1'); } catch { /* ignore */ }
  if (state.me) state.me.tutorialSeen = true;
  saveProfile({ tutorialSeen: true }).catch(() => { /* best effort */ });
}

function isVisible(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0' && r.width > 6 && r.height > 6;
}

function pickVisible(selectors) {
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (isVisible(el)) return el;
  }
  return null;
}

function clearTimers() {
  settleTimers.forEach(t => clearTimeout(t));
  settleTimers = [];
}

function schedulePosition() {
  clearTimers();
  requestAnimationFrame(positionActive);
  settleTimers.push(setTimeout(positionActive, 90));
  settleTimers.push(setTimeout(positionActive, 280));
}

function ensureHome() {
  if (state.view !== 'home') bus.emit('nav:go', 'home');
}

/* Interactive steps — each points to real elements across mobile & desktop */
const STEPS = [
  {
    id: 'welcome',
    title: 'Welcome to GeeChat!',
    text: 'Take a quick interactive tour of your space — tap the highlighted buttons or use Next to follow along.',
    selectors: ['.home-brand', '.rail-brand', '#midPanel'],
    advanceOnClick: false,
    onBefore: () => ensureHome(),
  },
  {
    id: 'moments',
    title: 'Moments',
    text: 'Share photos, videos, text, GIFs, or voice notes in any aspect ratio for 24 hours — tap Moments to explore.',
    selectors: ['[data-hmoments]', '.tab-center[data-view="moments"]', '#homeMomentsStrip'],
    advanceOnClick: true,
    onBefore: () => {
      if (!pickVisible(['[data-hmoments]', '.tab-center[data-view="moments"]', '#homeMomentsStrip'])) {
        ensureHome();
      }
    },
  },
  {
    id: 'daily',
    title: 'The Daily Question',
    text: 'Answer today’s community question, like replies, and get featured on your profile.',
    selectors: ['#homeDQ .dq-card', '#homeDQ', '.tabbar [data-view="daily"]'],
    advanceOnClick: true,
    onBefore: () => {
      if (!pickVisible(['#homeDQ .dq-card', '#homeDQ', '.tabbar [data-view="daily"]'])) {
        ensureHome();
      }
    },
  },
  {
    id: 'discover',
    title: 'Discover & Find People',
    text: 'Search people by username and join public groups right here — tap it anytime to connect.',
    selectors: ['.tabbar [data-view="discover"]', '#railNav [data-view="discover"]'],
    advanceOnClick: true,
  },
  {
    id: 'highlights',
    title: 'Explore Highlights',
    text: 'Browse the best highlights from the community, follow creators, and request to chat.',
    selectors: ['.tabbar [data-view="highlights"]', '#railNav [data-view="highlights"]'],
    advanceOnClick: true,
  },
  {
    id: 'compose',
    title: 'Start a Chat',
    text: 'Tap the + button whenever you want to message a friend or start a new conversation.',
    selectors: ['[data-hfab]', '[data-compose]', '#railNav [data-view="chats"]'],
    advanceOnClick: false,
    onBefore: () => {
      if (!pickVisible(['[data-hfab]', '[data-compose]', '#railNav [data-view="chats"]'])) {
        ensureHome();
      }
    },
  },
  {
    id: 'menu',
    title: 'Quick Navigation Menu',
    text: 'Open the menu anytime to jump to Friends, Groups, Notifications, Profile, or Settings.',
    selectors: ['[data-hmenu]', '#railNav'],
    advanceOnClick: false,
    onBefore: () => {
      if (!pickVisible(['[data-hmenu]', '#railNav'])) {
        ensureHome();
      }
    },
  },
];

export function maybeStart() {
  if (active || !state.user?.uid) return;
  if (hasSeenTutorial(state.user.uid)) return;
  /* wait until profile snapshot has loaded (so tutorialSeen is accurate) */
  if (!state.me) return;
  clearTimeout(maybeTimer);
  maybeTimer = setTimeout(() => {
    maybeTimer = null;
    if (active || !state.user?.uid || hasSeenTutorial(state.user.uid)) return;
    if (state.view !== 'home') return;
    if (!$('#appShell') || $('#appShell').classList.contains('hidden')) return;
    start();
  }, 650);
}

export function start() {
  if (active) {
    /* already running — bring to front & reposition */
    stepIdx = 0;
    showStep();
    return;
  }
  clearTimeout(maybeTimer);
  maybeTimer = null;
  bus.emit('drawer:close');

  let root = $('#tutorialRoot');
  if (!root) {
    root = document.createElement('div');
    root.id = 'tutorialRoot';
    document.body.appendChild(root);
  }

  active = true;
  stepIdx = 0;

  try {
    root.innerHTML = `
      <div class="tut-overlay" role="dialog" aria-modal="true" aria-label="Interactive tutorial">
        <div class="tut-blocker tut-b-top"></div>
        <div class="tut-blocker tut-b-left"></div>
        <div class="tut-blocker tut-b-right"></div>
        <div class="tut-blocker tut-b-bottom"></div>
        <div class="tut-ring" aria-hidden="true"></div>
        <div class="tut-card">
          <div class="tut-head">
            <span class="tut-step-badge" data-tut-count></span>
            <button class="icon-btn tut-skip-x" data-tut-skip type="button" aria-label="Skip tutorial">${icon('x')}</button>
          </div>
          <h3 class="tut-title" data-tut-title></h3>
          <p class="tut-text" data-tut-text></p>
          <div class="tut-hint" data-tut-hint></div>
          <div class="tut-foot">
            <button class="btn btn-secondary btn-xs" data-tut-skip type="button">Skip</button>
            <div class="row-gap" style="gap:6px">
              <button class="btn btn-secondary btn-xs" data-tut-prev type="button">Back</button>
              <button class="btn btn-primary btn-xs" data-tut-next type="button">Next</button>
            </div>
          </div>
        </div>
      </div>`;
    overlay = $('.tut-overlay', root);
    renderIcons(overlay);

    $$('[data-tut-skip]', overlay).forEach(b => { b.onclick = finish; });
    $('[data-tut-prev]', overlay).onclick = () => {
      if (stepIdx > 0) { stepIdx--; showStep(); }
    };
    $('[data-tut-next]', overlay).onclick = () => {
      if (stepIdx < STEPS.length - 1) { stepIdx++; showStep(); }
      else finish();
    };

    window.addEventListener('resize', positionActive, { passive: true });
    window.addEventListener('scroll', positionActive, true);
    window.addEventListener('keydown', onKey);
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(positionActive);
      ro.observe(document.body);
    }

    showStep();
  } catch (err) {
    console.error('[tutorial] failed to start:', err);
    stop();
  }
}

function onKey(e) {
  if (!active) return;
  if (e.key === 'Escape') finish();
  else if (e.key === 'ArrowRight') $('[data-tut-next]', overlay)?.click();
  else if (e.key === 'ArrowLeft') $('[data-tut-prev]', overlay)?.click();
}

function clearTargetBinding() {
  if (targetClickCleanup) { try { targetClickCleanup(); } catch { /* */ } targetClickCleanup = null; }
  currentTarget = null;
}

function showStep() {
  if (!active || !overlay) return;
  clearTargetBinding();
  bus.emit('drawer:close');

  const step = STEPS[stepIdx];
  step.onBefore?.();

  $('[data-tut-count]', overlay).textContent = `Step ${stepIdx + 1} of ${STEPS.length}`;
  $('[data-tut-title]', overlay).textContent = step.title;
  $('[data-tut-text]', overlay).textContent = step.text;
  const hint = $('[data-tut-hint]', overlay);
  hint.textContent = step.advanceOnClick
    ? 'Tip: Tap the highlighted item to try it live, or press Next.'
    : '';
  hint.hidden = !step.advanceOnClick;

  $('[data-tut-prev]', overlay).disabled = stepIdx === 0;
  $('[data-tut-next]', overlay).textContent = stepIdx === STEPS.length - 1 ? 'Done' : 'Next';

  const bindStepTarget = () => {
    if (!active || !overlay) return;
    const el = pickVisible(step.selectors);
    if (el) {
      try { el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' }); } catch { /* */ }
    }
    if (el !== currentTarget) {
      clearTargetBinding();
      currentTarget = el;
      if (el && step.advanceOnClick) {
        const onTap = () => {
          if (!active) return;
          setTimeout(() => {
            if (!active) return;
            if (stepIdx < STEPS.length - 1) { stepIdx++; showStep(); }
            else finish();
          }, 260);
        };
        el.addEventListener('click', onTap, { once: true, capture: true });
        targetClickCleanup = () => el.removeEventListener('click', onTap, { capture: true });
      }
    }
    positionActive();
  };

  clearTimers();
  requestAnimationFrame(bindStepTarget);
  settleTimers.push(setTimeout(bindStepTarget, 120));
  settleTimers.push(setTimeout(positionActive, 320));
}

function positionActive() {
  if (!active || !overlay) return;
  const ring = $('.tut-ring', overlay);
  const card = $('.tut-card', overlay);
  const bTop = $('.tut-b-top', overlay);
  const bLeft = $('.tut-b-left', overlay);
  const bRight = $('.tut-b-right', overlay);
  const bBottom = $('.tut-b-bottom', overlay);

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const step = STEPS[stepIdx];
  const el = currentTarget && isVisible(currentTarget) ? currentTarget : pickVisible(step.selectors);
  currentTarget = el;

  const cw = Math.min(340, vw - 24);
  card.style.width = `${cw}px`;
  const ch = card.offsetHeight || 190;

  if (!el) {
    ring.style.display = 'none';
    bTop.style.cssText = 'display:block;top:0;left:0;right:0;bottom:0;';
    bLeft.style.cssText = 'display:none;';
    bRight.style.cssText = 'display:none;';
    bBottom.style.cssText = 'display:none;';
    card.style.left = `${Math.max(12, (vw - cw) / 2)}px`;
    card.style.top = `${Math.max(16, (vh - ch) / 2)}px`;
    return;
  }

  const r = el.getBoundingClientRect();
  const pad = 6;
  const top = Math.max(0, r.top - pad);
  const left = Math.max(0, r.left - pad);
  const right = Math.min(vw, r.right + pad);
  const bottom = Math.min(vh, r.bottom + pad);
  const w = Math.max(0, right - left);
  const h = Math.max(0, bottom - top);

  ring.style.display = 'block';
  ring.style.top = `${top}px`;
  ring.style.left = `${left}px`;
  ring.style.width = `${w}px`;
  ring.style.height = `${h}px`;

  /* 4 surrounding dimmers let clicks pass straight through the spotlight hole */
  bTop.style.cssText = `display:block;top:0;left:0;width:100%;height:${top}px;`;
  bBottom.style.cssText = `display:block;top:${bottom}px;left:0;width:100%;height:${Math.max(0, vh - bottom)}px;`;
  bLeft.style.cssText = `display:block;top:${top}px;left:0;width:${left}px;height:${h}px;`;
  bRight.style.cssText = `display:block;top:${top}px;left:${right}px;width:${Math.max(0, vw - right)}px;height:${h}px;`;

  /* keep card cleanly inside viewport without covering the target or bottom chrome */
  const maxBottom = vh - 12;
  const spaceBelow = maxBottom - bottom;
  const spaceAbove = top - 12;
  let cy;
  if (spaceBelow >= ch + 14) cy = bottom + 12;
  else if (spaceAbove >= ch + 14) cy = top - ch - 12;
  else cy = Math.max(12, Math.min(maxBottom - ch, vh / 2 - ch / 2));

  let cx = left + w / 2 - cw / 2;
  cx = Math.max(12, Math.min(vw - cw - 12, cx));
  card.style.left = `${cx}px`;
  card.style.top = `${cy}px`;
}

export function stop() {
  active = false;
  clearTimeout(maybeTimer);
  maybeTimer = null;
  clearTimers();
  clearTargetBinding();
  window.removeEventListener('resize', positionActive);
  window.removeEventListener('scroll', positionActive, true);
  window.removeEventListener('keydown', onKey);
  ro?.disconnect();
  ro = null;
  const root = $('#tutorialRoot');
  if (root) root.innerHTML = '';
  overlay = null;
}

function finish() {
  markSeen();
  stop();
  ensureHome();
}
