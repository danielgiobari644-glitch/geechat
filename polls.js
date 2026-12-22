/* GeeChat — polls.js
   Poll creation dialog + live interactive poll cards inside conversations. */

import { state } from './store.js';
import { createPoll, watchPoll, votePoll, closePoll } from './database.js';
import { $, $$, esc, icon, renderIcons, openModal, toast, fmtTime } from './ui.js';

export function createDialog(conv) {
  let options = ['', ''];
  let multiple = false;
  let anonymous = false;
  let expiry = 0;

  const m = openModal({
    title: 'Create a poll',
    wide: true,
    body: `
      <label class="field" style="background:var(--surface)">
        <span class="field-ico">${icon('help-circle')}</span>
        <input id="pollQ" placeholder="Ask a question…" maxlength="160" />
      </label>
      <div id="pollOpts" style="display:grid;gap:10px;margin:14px 0 10px"></div>
      <button class="btn btn-secondary btn-sm" id="pollAddOpt">${icon('plus')} <span>Add option</span></button>
      <div style="display:flex;flex-wrap:wrap;gap:16px;margin-top:16px;align-items:center">
        <label class="check"><input type="checkbox" id="pollMultiple"/><i></i>Allow multiple choices</label>
        <label class="check"><input type="checkbox" id="pollAnon"/><i></i>Anonymous votes</label>
      </div>
      <div class="setting-row" style="margin-top:10px">
        <div class="setting-label"><b>Voting ends</b><small>Optional — results lock automatically</small></div>
        <select id="pollExpiry" style="background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:9px 12px;outline:0">
          <option value="0">No end time</option>
          <option value="1">1 hour</option>
          <option value="24">1 day</option>
          <option value="72">3 days</option>
          <option value="168">1 week</option>
        </select>
      </div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button><button class="btn btn-primary btn-sm" data-create>Create poll</button>`,
  });

  function renderOpts() {
    const wrap = $('#pollOpts', m.el);
    wrap.innerHTML = options.map((v, i) => `
      <label class="field" style="background:var(--surface);margin:0">
        <span class="field-ico">${icon('hash')}</span>
        <input data-opt="${i}" value="${esc(v)}" placeholder="Option ${i + 1}" maxlength="80"/>
        ${options.length > 2 ? `<button class="icon-btn" data-del="${i}" style="width:36px;height:36px">${icon('x')}</button>` : ''}
      </label>`).join('');
    $$('[data-opt]', wrap).forEach(inp => inp.oninput = () => { options[+inp.dataset.opt] = inp.value; });
    $$('[data-del]', wrap).forEach(b => b.onclick = () => { options.splice(+b.dataset.del, 1); renderOpts(); });
    renderIcons(wrap);
  }
  renderOpts();
  $('#pollAddOpt', m.el).onclick = () => { if (options.length < 8) { options.push(''); renderOpts(); } };
  $('[data-cancel]', m.el).onclick = m.close;
  $('[data-create]', m.el).onclick = async () => {
    const q = $('#pollQ', m.el).value.trim();
    const opts = options.map(o => o.trim()).filter(Boolean);
    if (!q) { toast('Please enter a question', 'error'); return; }
    if (opts.length < 2) { toast('Add at least two options', 'error'); return; }
    if (new Set(opts.map(o => o.toLowerCase())).size !== opts.length) { toast('Options must be unique', 'error'); return; }
    expiry = parseInt($('#pollExpiry', m.el).value, 10);
    multiple = $('#pollMultiple', m.el).checked;
    anonymous = $('#pollAnon', m.el).checked;
    try {
      await createPoll(conv.id, conv, {
        question: q,
        options: opts.map((t, i) => ({ id: `o${i}`, text: t })),
        multiple, anonymous,
        expiresAt: expiry ? Date.now() + expiry * 3600e3 : null,
      });
      m.close();
      toast('Poll created', 'success', 1800);
    } catch (e) { toast(e.message, 'error'); }
  };
  $('#pollQ', m.el).focus();
}

/* ── live poll card inside a message ───────────────────────────────── */
const live = new Map();
export function hydrate(el, pollId, text) {
  if (!pollId) {
    el.innerHTML = `<div class="poll-card"><div class="poll-head">${icon('bar-chart-3')}<span class="poll-q">${esc(text || 'Poll')}</span></div>
      <div class="muted" style="font-size:13px">Poll data unavailable.</div></div>`;
    return;
  }
  el.innerHTML = `<div class="poll-card"><div class="skeleton" style="height:90px"></div></div>`;
  const un = watchPoll(pollId, poll => {
    if (!poll) {
      el.innerHTML = `<div class="poll-card"><div class="muted" style="font-size:13px">Poll unavailable.</div></div>`;
      un(); return;
    }
    render(el, poll);
  }, err => {});
  live.set(el, un);
}

function render(el, poll) {
  const me = state.user.uid;
  const myVotes = poll.votes?.[me] || [];
  const ended = poll.closed || (poll.expiresAt && Date.now() > poll.expiresAt);
  /* legacy poll docs predate the {id, text} schema and store plain strings —
     normalize every shape into {id, text} with stable index-derived ids */
  const opts = poll.options.map((o, i) => typeof o === 'string'
    ? { id: 'o' + i, text: o }
    : { id: o.id || ('o' + i), text: o.text || '' });
  const counts = opts.map(opt => (poll.votes ? Object.values(poll.votes).filter(v => v.includes(opt.id)).length : 0));
  const total = counts.reduce((a, b) => a + b, 0) || 0;
  const maxCount = Math.max(...counts, 1);

  const optsHtml = opts.map((o, i) => {
    const n = counts[i];
    const pct = total ? Math.round((n / total) * 100) : 0;
    const voted = myVotes.includes(o.id);
    const interactive = !ended;
    return `<button class="poll-opt ${interactive ? '' : 'voted-mode'} ${voted ? 'voted' : ''}" data-opt="${esc(o.id)}">
      ${ended ? '' : `<span class="fill ${voted ? 'my-vote' : ''}" style="scale:${maxCount ? (n / maxCount) : 0} 1"></span>`}
      <span class="radio ${poll.multiple ? 'check' : ''} ${voted ? 'on' : ''}"></span>
      <span class="opt-label">${esc(o.text)}</span>
      ${!ended ? `<span class="opt-pct">${pct}%</span>` : ''}
      ${voted ? `<span class="opt-check">${icon('check')}</span>` : ''}
    </button>`;
  }).join('');

  const expiry = poll.expiresAt
    ? (Date.now() > poll.expiresAt
      ? `<span class="poll-expired">Ended</span>`
      : `<span>Ends ${new Date(poll.expiresAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>`)
    : '';

  const mine = poll.createdBy === me;
  const voters = poll.anonymous ? '' : Object.keys(poll.votes || {}).length;

  el.innerHTML = `<div class="poll-card">
    <div class="poll-head">${icon('bar-chart-3')}<span class="poll-q">${esc(poll.question)}</span></div>
    ${optsHtml}
    <div class="poll-foot">
      ${icon('users')}
      <span class="poll-total-votes">${total} vote${total === 1 ? '' : 's'}</span>
      ${poll.anonymous ? '<span>· anonymous</span>' : (voters ? `<span>· ${voters} voter${voters === 1 ? '' : 's'}</span>` : '')}
      ${expiry ? `· ${expiry}` : ''}
      <span style="margin-left:auto"></span>
      ${mine && !ended ? `<button class="link" data-end-poll style="font-size:12px;font-weight:700">End poll</button>` : ''}
    </div>
  </div>`;
  renderIcons(el);

  $$('[data-opt]', el).forEach(b => b.onclick = async () => {
    if (ended) { toast('Voting has ended for this poll', 'info', 2200); return; }
    try { await votePoll(poll, [b.dataset.opt]); }
    catch (e) { toast(e.message, 'error'); }
  });
  $('[data-end-poll]', el)?.addEventListener('click', async () => {
    const { confirmDialog } = await import('./ui.js');
    if (await confirmDialog({ title: 'End poll', message: 'Close voting and freeze the results?', okLabel: 'End poll', danger: true })) {
      closePoll(poll.id).then(() => toast('Poll ended', 'success', 1600));
    }
  });
}
