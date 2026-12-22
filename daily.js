/* GeeChat — daily.js
   The Daily Question — community view: the question card, answering,
   answers feed with likes/replies, featuring badges and sharing. */

import { state, bus } from './store.js';
import {
  watchCurrentQuestion, watchAnswers, watchReplies,
  submitAnswer, editAnswer, deleteAnswer, toggleAnswerLike,
  postReply, deleteReply, isQuestionOpen, answerId,
} from './social.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, toast, confirmDialog,
  emptyState, timeAgoShort, debounce,
} from './ui.js';

let q = null;
let answers = [];
let myAnswer = null;
let expandedReplies = new Map();  // answerId -> replies[]
let unsubQ = null, unsubA = null, unsubsR = [];
let composerOpen = false;

export function teardown() {
  [unsubQ, unsubA, ...unsubsR].forEach(fn => { try { fn?.(); } catch { /* */ } });
  unsubQ = unsubA = null; unsubsR = [];
  expandedReplies.clear();
  composerOpen = false;
}

export function render() {
  teardown();
  const mid = $('#midPanel');
  mid.innerHTML = `
    <div class="mid-head">
      <div class="mid-topline">
        <h2 class="mid-title">The Daily Question</h2>
        ${state.isAdmin ? `<button class="icon-btn" data-dq-admin title="Manage questions">${icon('shield-check')}</button>` : ''}
      </div>
    </div>
    <div class="list-scroll" id="dqScroll">
      <div id="dqCard">${skeletonCard()}</div>
      <div id="dqComposer"></div>
      <div id="dqAnswers">${skeletonCard()}</div>
    </div>`;
  renderIcons(mid);

  unsubQ = watchCurrentQuestion(next => {
    q = next;
    answers = []; myAnswer = null;
    [unsubA, ...unsubsR].forEach(fn => { try { fn?.(); } catch { /* */ } });
    unsubA = null; unsubsR = [];
    paintCard();
    paintComposer();
    if (q) {
      unsubA = watchAnswers(q.id, rows => {
        answers = rows;
        myAnswer = rows.find(a => a.uid === state.user.uid) || null;
        paintAnswers();
        paintComposer();
      });
    } else paintAnswers();
    /* a fresh question just published while the user is in the app */
    bus.emit('dq:question', q);
  });
  $('[data-dq-admin]', mid)?.addEventListener('click', () => {
    bus.emit('nav:go', 'admin');
    import('./admin.js').then(m => m.gotoDailySection?.());
  });
}

function skeletonCard() {
  return `<div class="skeleton" style="height:150px;border-radius:var(--r-lg);margin:6px 10px"></div>`;
}

/* ── the purple card ───────────────────────────────────────────────── */
function paintCard() {
  const el = $('#dqCard');
  if (!el) return;
  if (!q) {
    el.innerHTML = emptyState({
      iconName: 'message-circle-question', title: 'No question right now',
      text: 'The next Daily Question is being prepared — check back soon!',
    });
    return;
  }
  const open = isQuestionOpen(q);
  const count = q.answerCount ?? answers.length;
  const closes = q.closesAt?.toMillis?.();
  const hrs = closes ? Math.max(0, closes - Date.now()) : 0;
  const closedIn = open && hrs ? (hrs > 864e5 ? `${Math.floor(hrs / 864e5)}d left` : `${Math.max(1, Math.floor(hrs / 36e5))}h left`) : '';
  el.innerHTML = `
    <div class="dq-card ${open ? '' : 'closed'}" role="button" tabindex="0" data-dq-open aria-label="Open The Daily Question">
      <div class="dq-bubble" aria-hidden="true">
        <svg viewBox="0 0 64 64" fill="none"><path d="M10 14 h44 a8 8 0 0 1 8 8 v22 a8 8 0 0 1 -8 8 H30 L16 60 V52 h-6 a8 8 0 0 1 -8 -8 V22 a8 8 0 0 1 8 -8 Z" fill="#fff"/><text x="30" y="42" font-size="34" font-weight="800" fill="#7C3AED" text-anchor="middle" font-family="Inter,sans-serif">?</text><path d="M44 6 l2.2 5 5 2.2 -5 2.2 -2.2 5 -2.2 -5 -5 -2.2 5 -2.2 Z" fill="#F5C33B"/></svg>
      </div>
      <div class="dq-body">
        <div class="dq-title">The Daily Question</div>
        <div class="dq-text">${esc(q.question)}</div>
        ${q.description ? `<div class="dq-desc">${esc(q.description)}</div>` : ''}
        <div class="dq-foot">
          <button class="dq-cta" data-dq-answer ${open && !myAnswer ? '' : 'data-dq-view'}>
            ${myAnswer ? `${icon('check')} Your answer` : open ? 'Answer Now' : 'See answers'}
            <span class="dq-arrow">${icon('arrow-right')}</span>
          </button>
          <span class="dq-count">${icon('users')} ${count} answered${closedIn ? ` · ${closedIn}` : ''}</span>
        </div>
      </div>
    </div>`;
  renderIcons(el);
  $('[data-dq-answer]', el)?.addEventListener('click', e => {
    e.stopPropagation();
    if (myAnswer || !isQuestionOpen(q)) scrollToComposer();
    else composerOpen = true;
    paintComposer();
    scrollToComposer();
  });
  $('[data-dq-open]', el).addEventListener('click', () => { composerOpen = true; paintComposer(); scrollToComposer(); });
}

function scrollToComposer() {
  requestAnimationFrame(() => $('#dqComposer')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
}

/* ── my answer composer ────────────────────────────────────────────── */
function paintComposer() {
  const el = $('#dqComposer');
  if (!el) return;
  if (!q) { el.innerHTML = ''; return; }
  const open = isQuestionOpen(q);
  if (myAnswer) {
    const canEdit = open;
    el.innerHTML = `
      <div class="dq-mine">
        <div class="row-split" style="margin-bottom:8px">
          <b style="font-size:14px">${icon('check-circle-2')} Your answer</b>
          ${open ? `<span style="display:flex;gap:4px">
            <button class="icon-btn" data-dq-edit title="Edit">${icon('pen-line')}</button>
            <button class="icon-btn danger" data-dq-del title="Delete">${icon('trash-2')}</button>
          </span>` : `<span class="chip">Closed for edits</span>`}
        </div>
        <p class="dq-mine-text" data-dq-text>${esc(myAnswer.text)}</p>
        ${canEdit ? `<div class="dq-editbox hidden">
          <textarea id="dqEditArea" maxlength="600" rows="3">${esc(myAnswer.text)}</textarea>
          <div class="row-split" style="margin-top:8px">
            <small class="muted"><span id="dqEditCount">${myAnswer.text.length}</span>/600</small>
            <span style="display:flex;gap:8px">
              <button class="btn btn-secondary btn-sm" data-dq-cancel>Cancel</button>
              <button class="btn btn-primary btn-sm" data-dq-save>Save</button>
            </span>
          </div>
        </div>` : ''}
      </div>`;
    renderIcons(el);
    $('[data-dq-edit]', el)?.addEventListener('click', () => {
      const box = $('.dq-editbox', el);
      box.classList.toggle('hidden');
      const area = $('#dqEditArea', el);
      area.oninput = debounce(() => { $('#dqEditCount', el).textContent = area.value.length; }, 100);
      area.focus();
    });
    $('[data-dq-cancel]', el)?.addEventListener('click', () => $('.dq-editbox', el).classList.add('hidden'));
    $('[data-dq-save]', el)?.addEventListener('click', async () => {
      try {
        await editAnswer(myAnswer, $('#dqEditArea', el).value);
        toast('Answer updated', 'success', 1600);
      } catch (e) { toast(e.message, 'error'); }
    });
    $('[data-dq-del]', el)?.addEventListener('click', async () => {
      if (!await confirmDialog({ title: 'Delete answer', message: 'Remove your answer to today\'s question?', okLabel: 'Delete', danger: true })) return;
      try { await deleteAnswer(q, myAnswer); toast('Answer removed', 'success', 1600); }
      catch (e) { toast(e.message, 'error'); }
    });
    return;
  }
  if (!open) { el.innerHTML = ''; return; }
  el.innerHTML = `
    <div class="dq-mine ${composerOpen ? '' : 'collapsed'}">
      <textarea id="dqArea" maxlength="600" rows="${composerOpen ? 3 : 1}"
        placeholder="${esc('Share your answer…')}"></textarea>
      <div class="row-split" style="margin-top:8px">
        <small class="muted"><span id="dqCount">0</span>/600</small>
        <button class="btn btn-primary btn-sm" data-dq-submit>${icon('send')} Submit</button>
      </div>
    </div>`;
  renderIcons(el);
  const area = $('#dqArea', el);
  area.oninput = () => { $('#dqCount', el).textContent = area.value.length; };
  area.onfocus = () => { if (!composerOpen) { composerOpen = true; area.setAttribute('rows', '3'); } };
  $('[data-dq-submit]', el).onclick = async () => {
    const btn = $('[data-dq-submit]', el);
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      await submitAnswer(q, area.value);
      composerOpen = false;
      bus.emit('dq:answer:mine');
      toast('Answer submitted — thanks for sharing!', 'success');
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
    }
  };
}

/* ── answers feed ──────────────────────────────────────────────────── */
function paintAnswers() {
  const el = $('#dqAnswers');
  if (!el || !q) return;
  const ordered = [...answers.filter(a => a.featured), ...answers.filter(a => !a.featured)];
  el.innerHTML = `
    <div class="dq-answers-head">
      <h3>Community answers</h3>
      <span class="muted" style="font-size:12.5px">${answers.length}</span>
    </div>
    ${ordered.length ? ordered.map(a => answerCard(a)).join('')
      : emptyState({ iconName: 'sparkles', title: 'No answers yet', text: 'Be the first to answer today\'s question!' })}`;
  renderIcons(el);
  bindAnswers(el);
}

function answerCard(a) {
  const liked = (a.likes || []).includes(state.user.uid);
  const mine = a.uid === state.user.uid;
  const canEdit = mine && isQuestionOpen(q);
  return `
    <div class="dq-answer ${a.featured ? 'featured' : ''} ${mine ? 'mine' : ''}" data-aid="${esc(a.id)}">
      ${a.featured ? `<div class="dq-featured-tag">${icon('award')} Featured answer</div>` : ''}
      <div class="row-gap">
        ${avatarHTML(a, 'sm')}
        <div class="grow">
          <div style="font-weight:600;font-size:14px">${esc(a.displayName)}${mine ? ' <span class="member-role">You</span>' : ''}</div>
          <div class="muted" style="font-size:12px">@${esc(a.username)} · ${a.createdAt?.toMillis ? timeAgoShort(a.createdAt.toMillis()) : ''}</div>
        </div>
        ${answerMenu(a, mine, canEdit)}
      </div>
      <p class="dq-a-text">${esc(a.text)}</p>
      <div class="dq-a-actions">
        <button class="dq-a-btn ${liked ? 'liked' : ''}" data-like>${icon('heart')} <span>${a.likeCount || 0}</span></button>
        <button class="dq-a-btn" data-replies>${icon('message-circle')} <span>${a.replyCount || 0}</span></button>
        <button class="dq-a-btn" data-share>${icon('share-2')} Share</button>
        ${!mine ? `<button class="dq-a-btn" data-report>${icon('flag')}</button>` : ''}
      </div>
      <div class="dq-thread hidden" data-thread></div>
    </div>`;
}

function answerMenu(a, mine, canEdit) {
  if (!mine && !state.isAdmin) return '';
  return `<button class="icon-btn" data-amenu>${icon('more-horizontal')}</button>`;
}

function bindAnswers(el) {
  $$('.dq-answer', el).forEach(card => {
    const a = answers.find(x => x.id === card.dataset.aid);
    if (!a) return;
    $('[data-like]', card)?.addEventListener('click', () => toggleAnswerLike(a).catch(e => toast(e.message, 'error')));
    $('[data-share]', card)?.addEventListener('click', () => shareAnswer(a));
    $('[data-report]', card)?.addEventListener('click', async () => {
      const { reportTarget } = await import('./database.js');
      await reportTarget({ targetType: 'dq_answer', targetId: a.id, reason: 'Reported Daily Question answer' });
      toast('Report submitted — thank you', 'success');
    });
    $('[data-replies]', card)?.addEventListener('click', () => toggleThread(card, a));
    $('[data-amenu]', card)?.addEventListener('click', async e => {
      const { contextMenu } = await import('./ui.js');
      const items = [];
      if (state.isAdmin && !a.featured) items.push({ icon: 'award', label: 'Feature this answer', onClick: () => featureFlow(a) });
      if (state.isAdmin && a.featured) items.push({ icon: 'award', label: 'Remove feature', onClick: () => import('./social.js').then(m => m.unfeatureAnswer(q, a)) });
      if (canEdit) items.push({ icon: 'trash-2', label: 'Delete my answer', danger: true, onClick: async () => {
        if (await confirmDialog({ title: 'Delete answer', message: 'Remove your answer?', okLabel: 'Delete', danger: true })) deleteAnswer(q, a).catch(err => toast(err.message, 'error'));
      } });
      if (items.length) contextMenu(items, e.currentTarget);
    });
  });
}

async function featureFlow(a) {
  const { featureAnswer } = await import('./social.js');
  try { await featureAnswer(q, a); toast('Answer featured — the author has been notified', 'success'); }
  catch (e) { toast(e.message, 'error'); }
}

async function toggleThread(card, a) {
  const thread = $('[data-thread]', card);
  if (!thread.classList.contains('hidden')) { thread.classList.add('hidden'); return; }
  thread.classList.remove('hidden');
  if (!expandedReplies.has(a.id)) {
    thread.innerHTML = `<div class="skeleton" style="height:44px;margin:8px"></div>`;
    const un = watchReplies(a.id, rows => {
      expandedReplies.set(a.id, rows);
      paintThread(thread, a, rows);
    });
    unsubsR.push(un);
  } else paintThread(thread, a, expandedReplies.get(a.id));
}

function paintThread(thread, a, rows) {
  thread.innerHTML = `
    ${rows.map(r => `
      <div class="dq-reply" data-rid="${esc(r.id)}">
        ${avatarHTML(r, 'xs')}
        <div class="grow">
          <div style="font-size:12.5px"><b>${esc(r.displayName)}</b> ${r.createdAt?.toMillis ? timeAgoShort(r.createdAt.toMillis()) : ''}</div>
          <div style="font-size:13.5px">${esc(r.text)}</div>
        </div>
        ${r.uid === state.user.uid || state.isAdmin ? `<button class="icon-btn" data-rdel title="Delete">${icon('trash-2')}</button>` : ''}
      </div>`).join('')}
    <div class="dq-reply-input">
      <input id="dqReply_${esc(a.id)}" placeholder="Write a reply…" maxlength="400"/>
      <button class="send-btn" data-rsend>${icon('send')}</button>
    </div>`;
  renderIcons(thread);
  const send = () => {
    const inp = $(`#dqReply_${CSS.escape(a.id)}`, thread);
    if (!inp?.value.trim()) return;
    postReply(a, inp.value).then(() => { inp.value = ''; }).catch(e => toast(e.message, 'error'));
  };
  $('[data-rsend]', thread).onclick = send;
  $(`#dqReply_${CSS.escape(a.id)}`, thread).onkeydown = e => { if (e.key === 'Enter') send(); };
  $$('[data-rdel]', thread).forEach(b => b.onclick = () => {
    const r = rows.find(x => x.id === b.closest('[data-rid]').dataset.rid);
    if (r) deleteReply(r).catch(e => toast(e.message, 'error'));
  });
}

/* share an answer into an existing conversation */
async function shareAnswer(a) {
  const { openConversationPicker } = await import('./share.js');
  const conv = await openConversationPicker({ title: 'Share answer to…' });
  if (!conv) return;
  const { sendMessage } = await import('./database.js');
  const text = `💬 The Daily Question\n“${q.question}”\n\n${a.displayName}: “${a.text.slice(0, 220)}”${a.text.length > 220 ? '…' : ''}`;
  await sendMessage(conv.id, { type: 'text', text });
  toast(`Shared to ${conv.type === 'group' ? conv.name : conv.peerName}`, 'success');
  bus.emit('nav:go', 'chats');
  window.app?.openConversationById(conv.id);
}
