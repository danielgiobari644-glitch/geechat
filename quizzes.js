/* GeeChat — quizzes.js
   Quiz builder, quiz cards in conversations, in-app quiz runner,
   scoring and results. */

import { state } from './store.js';
import { createQuiz, watchQuiz, submitQuiz } from './database.js';
import { $, $$, esc, icon, renderIcons, openModal, toast, fmtClock } from './ui.js';

export function createDialog(conv) {
  const questions = [blankQuestion()];

  const m = openModal({
    title: 'Create a quiz',
    wide: true,
    body: `
      <label class="field" style="background:var(--surface)">
        <span class="field-ico">${icon('graduation-cap')}</span>
        <input id="quizTitle" placeholder="Quiz title" maxlength="120"/>
      </label>
      <label class="field" style="background:var(--surface)">
        <span class="field-ico">${icon('text')}</span>
        <input id="quizDesc" placeholder="Description (optional)" maxlength="160"/>
      </label>
      <div class="setting-row">
        <div class="setting-label"><b>Time limit</b><small>0 = no limit</small></div>
        <select id="quizTime" style="background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:9px 12px;outline:0">
          <option value="0">No limit</option>
          <option value="30">30 seconds / question</option>
          <option value="60">1 minute / question</option>
          <option value="120">2 minutes / question</option>
        </select>
      </div>
      <div id="quizQs" style="display:grid;gap:16px;margin-top:16px"></div>
      <button class="btn btn-secondary btn-sm" id="quizAddQ">${icon('plus')} <span>Add question</span></button>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button><button class="btn btn-primary btn-sm" data-create>Publish quiz</button>`,
  });

  function renderQs() {
    const wrap = $('#quizQs', m.el);
    wrap.innerHTML = questions.map((q, qi) => `
      <div class="card" style="margin:0" data-qi="${qi}">
        <div class="row-split" style="margin-bottom:10px">
          <b style="font-size:14px">Question ${qi + 1}</b>
          ${questions.length > 1 ? `<button class="icon-btn danger" data-delq="${qi}" title="Remove">${icon('trash-2')}</button>` : ''}
        </div>
        <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('message-square')}</span><input data-qtext="${qi}" value="${esc(q.q)}" placeholder="Question text" maxlength="200"/></label>
        <div style="display:grid;gap:8px">
          ${q.options.map((o, oi) => `
            <div class="row-gap">
              <label class="radio-pick" title="Mark as correct answer">
                <input type="radio" name="correct-${qi}" data-correct="${qi}-${oi}" ${q.correct === oi ? 'checked' : ''}/>
                <span class="rp-dot"></span>
              </label>
              <input class="q-opt-input" data-opt="${qi}-${oi}" value="${esc(o)}" placeholder="Option ${oi + 1}" maxlength="120"/>
              ${q.options.length > 2 ? `<button class="icon-btn" data-delopt="${qi}-${oi}" style="width:34px;height:34px">${icon('x')}</button>` : ''}
            </div>`).join('')}
        </div>
        <button class="link" data-addopt="${qi}" style="font-size:13px;margin-top:8px">+ Add option</button>
        <label class="field" style="background:var(--surface);margin-top:10px"><span class="field-ico">${icon('info')}</span><input data-expl="${qi}" value="${esc(q.explanation || '')}" placeholder="Explanation shown after answering (optional)" maxlength="200"/></label>
      </div>`).join('');

    $$('[data-qtext]', wrap).forEach(inp => inp.oninput = () => { questions[+inp.dataset.qtext].q = inp.value; });
    $$('[data-opt]', wrap).forEach(inp => inp.oninput = () => {
      const [qi, oi] = inp.dataset.opt.split('-').map(Number);
      questions[qi].options[oi] = inp.value;
    });
    $$('[data-correct]', wrap).forEach(r => r.onchange = () => {
      const [qi, oi] = r.dataset.correct.split('-').map(Number);
      questions[qi].correct = oi;
    });
    $$('[data-expl]', wrap).forEach(inp => inp.oninput = () => { questions[+inp.dataset.expl].explanation = inp.value; });
    $$('[data-delopt]', wrap).forEach(b => b.onclick = () => {
      const [qi, oi] = b.dataset.delopt.split('-').map(Number);
      const q = questions[qi];
      q.options.splice(oi, 1);
      if (q.correct >= q.options.length) q.correct = 0;
      else if (q.correct > oi) q.correct -= 1;
      renderQs();
    });
    $$('[data-addopt]', wrap).forEach(b => b.onclick = () => {
      const q = questions[+b.dataset.addopt];
      if (q.options.length < 6) { q.options.push(''); renderQs(); }
    });
    $$('[data-delq]', wrap).forEach(b => b.onclick = () => { questions.splice(+b.dataset.delq, 1); renderQs(); });
    renderIcons(wrap);
  }
  renderQs();
  $('#quizAddQ', m.el).onclick = () => { if (questions.length < 10) { questions.push(blankQuestion()); renderQs(); } else toast('Maximum 10 questions', 'info'); };
  $('[data-cancel]', m.el).onclick = m.close;
  $('[data-create]', m.el).onclick = async () => {
    const title = $('#quizTitle', m.el).value.trim();
    const desc = $('#quizDesc', m.el).value.trim();
    const timeLimitSec = parseInt($('#quizTime', m.el).value, 10) * questions.length;
    const cleaned = [];
    for (const q of questions) {
      const qt = q.q.trim();
      const opts = q.options.map(o => o.trim()).filter(Boolean);
      if (!qt && !opts.length) continue;
      if (!qt) { toast('Every question needs text', 'error'); return; }
      if (opts.length < 2) { toast('Each question needs at least two options', 'error'); return; }
      if (q.correct >= opts.length) { toast('Mark the correct answer for every question', 'error'); return; }
      cleaned.push({ q: qt, options: opts, correct: q.correct, explanation: q.explanation?.trim() || '' });
    }
    if (!title) { toast('Give the quiz a title', 'error'); return; }
    if (!cleaned.length) { toast('Add at least one question', 'error'); return; }
    try {
      await createQuiz(conv.id, conv, { title, description: desc, timeLimitSec, questions: cleaned, showScores: true });
      m.close();
      toast('Quiz published', 'success', 1800);
    } catch (e) { toast(e.message, 'error'); }
  };
  $('#quizTitle', m.el).focus();
}

function blankQuestion() { return { q: '', options: ['', '', '', ''], correct: 0, explanation: '' }; }

/* ── quiz card inside a message ────────────────────────────────────── */
export function hydrate(el, quizId, fallbackJson) {
  let fallback = {};
  try { fallback = JSON.parse(fallbackJson || '{}'); } catch { /* */ }
  if (!quizId) {
    el.innerHTML = `<div class="quiz-card"><div class="quiz-inner">
      <span class="quiz-ico">${icon('clipboard-check')}</span>
      <div class="quiz-info"><div class="quiz-title">${esc(fallback.text || 'Quiz')}</div>
      <div class="quiz-desc">Quiz data unavailable.</div></div></div></div>`;
    return;
  }
  el.innerHTML = `<div class="quiz-card"><div class="skeleton" style="height:110px"></div></div>`;
  watchQuiz(quizId, quiz => {
    if (!quiz) {
      el.innerHTML = `<div class="quiz-card"><div class="muted" style="font-size:13px">Quiz unavailable.</div></div>`;
      return;
    }
    renderCard(el, quiz);
  });
}

function renderCard(el, quiz) {
  const me = state.user.uid;
  const mine = quiz.createdBy === me;
  const myResult = quiz.results?.[me];
  const attempts = Object.keys(quiz.results || {}).length;
  const meta = [];
  meta.push(`${quiz.questions.length} question${quiz.questions.length === 1 ? '' : 's'}`);
  if (quiz.timeLimitSec) meta.push(`${Math.round(quiz.timeLimitSec / quiz.questions.length)}s each`);
  if (attempts) meta.push(`${attempts} attempt${attempts === 1 ? '' : 's'}`);

  el.innerHTML = `<div class="quiz-card">
    <div class="quiz-inner">
      <span class="quiz-ico">${icon('clipboard-check')}</span>
      <div class="quiz-info">
        <div class="quiz-title">${esc(quiz.title)}</div>
        <div class="quiz-desc">${esc(quiz.description || 'Test your knowledge!')}</div>
        <div class="quiz-meta">${meta.map(x => `<span>${esc(x)}</span>`).join('<span>·</span>')}</div>
      </div>
    </div>
    ${myResult
      ? `<div class="quiz-done-tag" style="margin-top:12px">${icon('check-circle-2')} You scored ${myResult.score}/${myResult.total}</div>`
      : `<button class="quiz-cta" data-start>${icon('play')} Start Quiz</button>`}
    ${mine && attempts ? `<button class="link" data-results style="margin-top:10px;font-size:13px;font-weight:700">View results (${attempts})</button>` : ''}
  </div>`;
  renderIcons(el);
  $('[data-start]', el)?.addEventListener('click', () => openQuizRunner(quiz));
  $('[data-results]', el)?.addEventListener('click', () => resultsDialog(quiz));
}

/* ── the runner ────────────────────────────────────────────────────── */
export function openQuizRunner(quiz) {
  const qs = quiz.questions;
  const answers = new Array(qs.length).fill(null);
  let idx = 0;
  const perQ = quiz.timeLimitSec ? Math.round(quiz.timeLimitSec / qs.length) : 0;
  let timer = null, remaining = perQ, finished = false;

  const m = openModal({
    title: quiz.title,
    wide: true,
    onClose: () => clearInterval(timer),
    body: `<div id="quizRun"></div>`,
  });

  function tick() {
    remaining -= 1;
    const tEl = $('[data-timer]');
    if (tEl) {
      tEl.textContent = fmtClock(remaining * 1000);
      tEl.style.color = remaining <= 5 ? 'var(--danger)' : 'var(--text-2)';
    }
    if (remaining <= 0) {
      if (idx < qs.length - 1) { idx++; remaining = perQ; render(); }
      else finish();
    }
  }

  function render() {
    const wrap = $('#quizRun', m.el);
    const q = qs[idx];
    const picked = answers[idx];
    wrap.innerHTML = `
      <div class="row-split" style="margin-bottom:6px">
        <span class="muted" style="font-size:13px">Question ${idx + 1} of ${qs.length}</span>
        ${perQ ? `<span data-timer style="font-variant-numeric:tabular-nums;font-weight:700;font-size:13.5px">${fmtClock(remaining * 1000)}</span>` : ''}
      </div>
      <div class="q-progress"><i style="width:${((idx) / qs.length) * 100}%"></i></div>
      <div class="q-question">${esc(q.q)}</div>
      ${q.options.map((o, oi) => `
        <button class="q-opt ${picked === oi ? 'picked' : ''}" data-pick="${oi}">
          <span class="radio ${picked === oi ? 'on' : ''}" style="width:17px;height:17px;border-radius:50%;border:1.7px solid ${picked === oi ? 'var(--primary)' : 'var(--text-2)'};display:grid;place-items:center"></span>
          <span>${esc(o)}</span>
        </button>`).join('')}
      <div style="display:flex;justify-content:space-between;margin-top:14px;gap:10px">
        <button class="btn btn-secondary btn-sm" data-prev ${idx === 0 ? 'disabled' : ''}>Back</button>
        <button class="btn btn-primary btn-sm" data-next>${idx === qs.length - 1 ? 'Submit' : 'Next'}</button>
      </div>`;
    renderIcons(wrap);
    $$('[data-pick]', wrap).forEach(b => b.onclick = () => { answers[idx] = +b.dataset.pick; render(); });
    $('[data-prev]', wrap).onclick = () => { if (idx > 0) { idx--; if (perQ) remaining = perQ; render(); } };
    $('[data-next]', wrap).onclick = () => {
      if (answers[idx] === null) { toast('Pick an answer first', 'info', 1800); return; }
      if (idx < qs.length - 1) { idx++; if (perQ) remaining = perQ; render(); }
      else finish();
    };
    clearInterval(timer);
    if (perQ) timer = setInterval(tick, 1000);
  }

  async function finish() {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    const wrap = $('#quizRun', m.el);
    wrap.innerHTML = `<div style="display:grid;place-items:center;padding:30px"><span class="spinner" style="color:var(--primary);width:26px;height:26px;border-width:3px"></span></div>`;
    try {
      const result = await submitQuiz(quiz, answers);
      showResult(wrap, quiz, result, answers);
    } catch (e) {
      wrap.innerHTML = `<div class="empty-state"><h3>Couldn't save your attempt</h3><p>${esc(e.message)}</p></div>`;
    }
  }

  function showResult(wrap, quiz, result, answers) {
    const pct = result.total ? Math.round((result.score / result.total) * 100) : 0;
    wrap.innerHTML = `
      <div class="q-score-hero">
        <div class="q-score-num">${result.score}/${result.total}</div>
        <div class="q-score-sub">${pct}% — ${pct === 100 ? 'Perfect!' : pct >= 70 ? 'Well done!' : pct >= 40 ? 'Keep practising' : 'Better luck next time'}</div>
      </div>
      <div style="margin-top:16px;display:grid;gap:8px">
        ${quiz.questions.map((q, i) => `
          <div style="font-size:13.5px;display:flex;gap:9px;align-items:baseline">
            <span style="color:${answers[i] === q.correct ? 'var(--primary)' : 'var(--danger)'};font-weight:800">${answers[i] === q.correct ? '✓' : '✗'}</span>
            <span style="flex:1">${esc(q.q)}</span>
          </div>
          ${answers[i] !== q.correct && q.explanation ? `<div class="q-explain" style="margin-left:22px">${esc(q.explanation)}</div>` : ''}`).join('')}
      </div>
      <button class="btn btn-primary btn-sm" style="margin-top:18px" data-done>Done</button>`;
    $('[data-done]', wrap).onclick = m.close;
    renderIcons(wrap);
  }

  render();
}

async function resultsDialog(quiz) {
  const results = Object.entries(quiz.results || {});
  const total = quiz.questions.length;
  const m = openModal({
    title: `Results — ${quiz.title}`,
    body: `<div style="display:grid;gap:6px" id="quizResultsBody">${
      results.length ? `<div class="skeleton" style="height:120px"></div>` : `<div class="empty-state"><h3>No attempts yet</h3><p>Results appear here as people complete the quiz.</p></div>`
    }</div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-close2>Close</button>`,
  });
  $('[data-close2]', m.el).onclick = m.close;
  if (!results.length) return;
  const { getUser } = await import('./database.js');
  const rows = [];
  for (const [uid, r] of results.sort((a, b) => b[1].score - a[1].score)) {
    const u = uid === state.user.uid ? { displayName: 'You' } : (await getUser(uid)) || { displayName: 'Former member' };
    rows.push(`
      <div class="row-split" style="padding:9px 4px;border-bottom:1px solid var(--border)">
        <span style="font-size:14px;font-weight:600">${esc(u.displayName)}</span>
        <span style="font-weight:800;color:var(--primary)">${r.score}/${r.total} <span class="muted" style="font-weight:500;font-size:12px">· ${r.total ? Math.round((r.score / r.total) * 100) : 0}%</span></span>
      </div>`);
  }
  $('#quizResultsBody', m.el).innerHTML = rows.join('');
}
