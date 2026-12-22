/* GeeChat — admin.js
   Admin console: game approval pipeline, games management, moderation
   reports, media-service (Klipy) configuration and platform statistics.

   Access is decided by Firebase authorization, not by anything a user can
   edit: the signed-in account's verified email must be the primary admin
   address (or appear in the system_config/admins allow-list, which only
   the primary admin can change — enforced by the security rules). */

import { state, bus } from './store.js';
import {
  watchAllGames, watchPendingSubmissions, moderateSubmission, adminUpdateGame,
  saveKlipyConfig, clearKlipyConfig, isAdminNow, watchAdminState,
  PRIMARY_ADMIN_EMAIL,
} from './gamesdb.js';
import {
  db, collection, query, where, orderBy, limit, onSnapshot, updateDoc, doc, deleteDoc,
} from './firebase.js';
import {
  $, $$, esc, icon, renderIcons, toast, openModal, confirmDialog, avatarHTML,
  fmtBytes, timeAgoShort,
} from './ui.js';
import { previewGame } from './creator.js';
import { gameThumb as hubThumb } from './games.js';
import { watchAllQuestions } from './social.js';

const SECTIONS = [
  { id: 'daily', name: 'The Daily Question', icon: 'trophy' },
  { id: 'games', name: 'Games management', icon: 'gamepad-2' },
  { id: 'reports', name: 'Reports', icon: 'flag' },
  { id: 'media', name: 'Media service', icon: 'clapperboard' },
  { id: 'overview', name: 'Overview', icon: 'bar-chart-3' },
];
let section = 'games';
let gamesTab = 'pending';
let unsubs = [];
let allGames = [], pendingSubs = [], reports = [];

export function initAdmin() {
  watchAdminState(isAdmin => {
    state.isAdmin = isAdmin;
    const btn = $('#navAdmin');
    if (btn) btn.classList.toggle('hidden', !isAdmin);
    if (!isAdmin && state.view === 'admin') bus.emit('nav:go', 'chats');
  });
}

export function render() {
  if (!isAdminNow()) {
    $('#midPanel').innerHTML = '';
    const ws = $('#workspace');
    ws.classList.add('deco');
    ws.innerHTML = `<div class="empty-state"><div class="es-ico">${icon('shield-off')}</div>
      <h3>Admins only</h3><p>This area is restricted to the verified GeeChat Games administrator.</p></div>`;
    renderIcons(ws);
    return;
  }
  bindAdminStreams();
  const mid = $('#midPanel');
  mid.innerHTML = `
    <div class="mid-head">
      <div class="mid-topline"><h2 class="mid-title">Admin</h2></div>
    </div>
    <div class="list-scroll">
      ${SECTIONS.map(s => `
        <button class="item" data-section="${s.id}">
          <span class="notif-ico" style="background:var(--pale);color:var(--primary)">${icon(s.icon)}</span>
          <span class="item-body"><span class="item-name">${s.name}</span></span>
          ${icon('chevron-right')}
        </button>`).join('')}
    </div>`;
  renderIcons(mid);
  $$('[data-section]', mid).forEach(b => b.onclick = () => gotoSection(b.dataset.section));
  renderPanel();
}

/* switch admin sub-section from anywhere (nav list stays in sync) */
function gotoSection(id) {
  section = id;
  $$('#midPanel [data-section]').forEach(x => x.classList.toggle('active', x.dataset.section === id));
  renderPanel();
}

function bindAdminStreams() {
  unsubs.forEach(fn => fn());
  unsubs = [];
  unsubs.push(watchAllGames(games => { allGames = games; if (section === 'games' || section === 'overview') renderPanel(); }));
  unsubs.push(watchPendingSubmissions(subs => { pendingSubs = subs; if (section === 'games' || section === 'overview') renderPanel(); }));
  const q = query(collection(db, 'reports'), orderBy('createdAt', 'desc'), limit(80));
  unsubs.push(onSnapshot(q, snap => {
    reports = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (section === 'reports' || section === 'overview') renderPanel();
  }, () => { reports = []; }));
  unsubs.push(watchAllQuestions(rows => {
    questions = rows;
    if (section === 'daily') renderDailyPanel();
  }));
}

function renderPanel() {
  const ws = $('#workspace');
  ws.classList.add('deco');
  if (section === 'daily') renderDailyPanel();
  else if (section === 'games') renderGamesPanel(ws);
  else if (section === 'reports') renderReports(ws);
  else if (section === 'media') renderMedia(ws);
  else renderOverview(ws);
}

/* ── The Daily Question dashboard ───────────────────────────────────── */
let questions = [];
let dqView = 'published';   /* published | scheduled | draft | archived */
let dqOpenQ = null;         /* question whose answers are being reviewed */
let dqAnswersList = [], dqSearch = '';
let dqUnsubs = [];

export function gotoDailySection() {
  section = 'daily';
  $$('#midPanel [data-section]').forEach(x => x.classList.toggle('active', x.dataset.section === 'daily'));
  renderPanel();
}

function dqStatusChip(q) {
  const open = q.status === 'published' && (!q.closesAt || (q.closesAt.toMillis?.() ?? 0) > Date.now());
  return q.status === 'published'
    ? (open ? '<span class="chip green btn-xs">Live</span>' : '<span class="chip amber btn-xs">Closed</span>')
    : q.status === 'scheduled' ? '<span class="chip amber btn-xs">Scheduled</span>'
      : q.status === 'draft' ? '<span class="chip btn-xs">Draft</span>'
        : '<span class="chip red btn-xs">Archived</span>';
}

function renderDailyPanel() {
  const ws = $('#workspace');
  const tabs = ['published', 'scheduled', 'draft', 'archived'];
  const list = questions.filter(q => q.status === dqView);
  if (dqOpenQ) { renderDQAnswers(ws); return; }
  ws.innerHTML = `
    <div class="page-wrap scroll-y"><div class="page-narrow wide">
      <div class="row-split" style="margin-bottom:12px">
        <div class="row-gap">
          ${tabs.map(t => `<button class="chip ${dqView === t ? 'active' : ''}" data-dqtab="${t}">${t[0].toUpperCase() + t.slice(1)} <span class="n">${questions.filter(q => q.status === t).length}</span></button>`).join('')}
        </div>
        <button class="btn btn-primary btn-sm" data-dq-new>${icon('plus')} New question</button>
      </div>
      <div class="admin-list">
        ${list.length ? list.map(q => `
          <div class="admin-game" data-dqq="${esc(q.id)}">
            <div class="grow">
              <b>${esc(q.question)}</b>
              <small>${q.answerCount || 0} answers · ${q.closesAt?.toDate ? `closes ${q.closesAt.toDate().toLocaleString()}` : 'no deadline yet'}</small>
            </div>
            ${dqStatusChip(q)}
            <div class="member-actions">
              ${q.status === 'published' ? `<button class="btn btn-secondary btn-xs" data-dqans="${esc(q.id)}">${icon('inbox')} Answers</button>` : ''}
              ${q.status !== 'published' && q.status !== 'archived' ? `<button class="btn btn-primary btn-xs" data-dqpub="${esc(q.id)}">${icon('send')} Publish</button>` : ''}
              <button class="btn btn-secondary btn-xs" data-dqedit="${esc(q.id)}">${icon('pen-line')}</button>
              ${q.status === 'published' ? `<button class="btn btn-secondary btn-xs" data-dqarch="${esc(q.id)}">${icon('archive')}</button>` : ''}
              <button class="btn btn-danger btn-xs" data-dqdel="${esc(q.id)}">${icon('trash-2')}</button>
            </div>
          </div>`).join('')
        : `<div class="empty-state"><div class="es-ico">${icon('trophy')}</div><h3>No ${esc(dqView)} questions</h3><p>Create one and the whole community gets a reason to come back tomorrow.</p></div>`}
      </div>
      <div class="card" style="margin-top:16px">
        <h3>${icon('bar-chart-3')} Participation</h3>
        <div class="stat-row">
          <div class="stat"><b>${questions.filter(q => q.status === 'published').length}</b><span>Live</span></div>
          <div class="stat"><b>${questions.reduce((n, q) => n + (q.answerCount || 0), 0)}</b><span>Total answers</span></div>
          <div class="stat"><b>${Math.round(questions.reduce((n, q) => n + (q.answerCount || 0), 0) / Math.max(1, questions.filter(q => q.status === 'archived' || q.status === 'published').length))}</b><span>Avg per question</span></div>
        </div>
      </div>
    </div></div>`;
  renderIcons(ws);
  $$('[data-dqtab]', ws).forEach(b => b.onclick = () => { dqView = b.dataset.dqtab; renderDailyPanel(); });
  $('[data-dq-new]', ws).onclick = () => openQuestionEditor(null);
  $$('[data-dqedit]', ws).forEach(b => b.onclick = () => openQuestionEditor(questions.find(q => q.id === b.dataset.dqedit)));
  $$('[data-dqpub]', ws).forEach(b => b.onclick = () => {
    const { publishQuestion } = window.__social || {};
    import('./social.js').then(m => m.publishQuestion(questions.find(q => q.id === b.dataset.dqpub), 1))
      .then(() => toast('Question published — closes in 24h', 'success'))
      .catch(e => toast(e.message, 'error'));
  });
  $$('[data-dqarch]', ws).forEach(b => b.onclick = () => import('./social.js').then(m => m.archiveQuestion(b.dataset.dqarch)).then(() => toast('Archived', 'success', 1500)));
  $$('[data-dqdel]', ws).forEach(b => b.onclick = async () => {
    if (await confirmDialog({ title: 'Delete question', message: 'Delete this question and close its answers page? Answers already submitted stay in the database.', okLabel: 'Delete', danger: true })) {
      import('./social.js').then(m => m.deleteQuestion(b.dataset.dqdel)).then(() => toast('Question deleted', 'success', 1500));
    }
  });
  $$('[data-dqans]', ws).forEach(b => b.onclick = () => openDQAnswers(b.dataset.dqans));
}

function openQuestionEditor(q) {
  const m = openModal({
    title: q ? 'Edit question' : 'New Daily Question',
    body: `
      <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('help-circle')}</span>
        <input id="dqeQ" maxlength="200" value="${esc(q?.question || '')}" placeholder="The question (e.g. What is one lesson life has taught you?)"/></label>
      <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('align-left')}</span>
        <input id="dqeDesc" maxlength="160" value="${esc(q?.description || '')}" placeholder="Short supporting description (optional)"/></label>
      <div class="row-split" style="margin-top:6px">
        <div class="setting-label"><b>Close after publishing</b><small>Answers close automatically at the deadline</small></div>
        <select id="dqeDays" style="border:1px solid var(--border);background:var(--surface);border-radius:10px;padding:8px 12px">
          ${[1, 2, 3, 7].map(d => `<option value="${d}" ${d === 1 ? 'selected' : ''}>${d} day${d > 1 ? 's' : ''}</option>`).join('')}
        </select>
      </div>
      <div class="row-split" style="margin-top:10px">
        <div class="setting-label"><b>Schedule publishing</b><small>Leave empty to save as a draft</small></div>
        <input id="dqeWhen" type="datetime-local" style="border:1px solid var(--border);background:var(--surface);border-radius:10px;padding:8px 12px"/>
      </div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button>
           <button class="btn btn-primary btn-sm" data-save>${q ? 'Save changes' : 'Save draft'}</button>
           ${!q || q.status !== 'published' ? `<button class="btn btn-sm btn-primary" data-savepub>${icon('send')} Save &amp; publish</button>` : ''}`,
  });
  renderIcons(m.el);
  $('[data-cancel]', m.el).onclick = m.close;
  const save = async (publish) => {
    const text = $('#dqeQ', m.el).value.trim();
    if (!text) { toast('The question can\'t be empty', 'error'); return; }
    const desc = $('#dqeDesc', m.el).value.trim();
    const days = Number($('#dqeDays', m.el).value);
    const when = $('#dqeWhen', m.el).value ? new Date($('#dqeWhen', m.el).value) : null;
    const social = await import('./social.js');
    try {
      if (q) {
        await social.updateQuestion(q.id, { question: text, description: desc });
        if (publish) await social.publishQuestion({ ...q, question: text, description: desc, publishAt: q.publishAt }, days);
      } else if (publish) {
        const id = await social.createQuestion({ question: text, description: desc });
        await social.publishQuestion({ id, publishAt: null }, days);
      } else if (when && when.getTime() > Date.now()) {
        await social.createQuestion({ question: text, description: desc, publishAt: when });
      } else {
        await social.createQuestion({ question: text, description: desc });
      }
      toast(publish ? 'Published — the community can answer now' : 'Saved', 'success');
      m.close();
    } catch (e) { toast(e.message, 'error'); }
  };
  $('[data-save]', m.el).onclick = () => save(false);
  $('[data-savepub]', m.el)?.addEventListener('click', () => save(true));
}

function openDQAnswers(qid) {
  dqOpenQ = questions.find(q => q.id === qid);
  dqSearch = '';
  dqUnsubs.forEach(fn => { try { fn(); } catch { /* */ } });
  dqUnsubs = [];
  dqUnsubs.push(watchAnswers(qid, rows => { dqAnswersList = rows; if (dqOpenQ) renderDQAnswers(); }));
  renderDQAnswers();
}

function renderDQAnswers(ws) {
  ws = ws || $('#workspace');
  ws.classList.add('deco');
  const q = dqOpenQ;
  const rows = dqAnswersList.filter(a =>
    !dqSearch || `${a.displayName} ${a.username} ${a.text}`.toLowerCase().includes(dqSearch.toLowerCase()));
  const featured = dqAnswersList.find(a => a.featured);
  ws.innerHTML = `
    <div class="page-wrap scroll-y"><div class="page-narrow wide">
      <div class="row-split" style="margin-bottom:12px">
        <div class="row-gap">
          <button class="icon-btn" data-dqback>${icon('arrow-left')}</button>
          <div><b style="font-size:15px">${esc(q?.question || '')}</b>
            <div class="muted" style="font-size:12.5px">${dqAnswersList.length} answers · ${dqAnswersList.reduce((n, a) => n + (a.likeCount || 0), 0)} likes · ${dqAnswersList.reduce((n, a) => n + (a.replyCount || 0), 0)} replies</div></div>
        </div>
      </div>
      <div class="searchbar" style="margin-bottom:10px">${icon('search')}
        <input id="dqASearch" placeholder="Search answers…" value="${esc(dqSearch)}"/></div>
      ${featured ? `<div class="card" style="border-color:var(--warn)"><h3>${icon('award')} Featured answer</h3>
        <div class="row-gap">${avatarHTML(featured, 'sm')}<div class="grow"><b style="font-size:14px">${esc(featured.displayName)}</b>
        <div class="muted" style="font-size:12.5px">@${esc(featured.username)}</div></div>
        <button class="btn btn-secondary btn-xs" data-unfeat="${esc(featured.id)}">${icon('x')} Unfeature</button></div>
        <p style="margin:10px 0 0;font-size:14px">${esc(featured.text)}</p></div>` : ''}
      <div class="admin-list">
        ${rows.length ? rows.map(a => `
          <div class="admin-game" data-da="${esc(a.id)}">
            ${avatarHTML(a, 'sm')}
            <div class="grow"><b style="font-weight:600;font-size:14px">${esc(a.displayName)}</b> ${a.featured ? '<span class="chip amber btn-xs">featured</span>' : ''}
              <small>${esc(a.text.slice(0, 140))}${a.text.length > 140 ? '…' : ''}</small>
              <small>${a.likeCount || 0} likes · ${a.replyCount || 0} replies · ${a.createdAt?.toMillis ? new Date(a.createdAt.toMillis()).toLocaleString() : ''}</small>
            </div>
            <div class="member-actions">
              ${!a.featured ? `<button class="btn btn-primary btn-xs" data-feat="${esc(a.id)}">${icon('award')} Feature</button>` : ''}
              <button class="btn btn-danger btn-xs" data-dadel="${esc(a.id)}">${icon('trash-2')}</button>
            </div>
          </div>`).join('')
        : `<p class="muted" style="padding:10px">No answers match.</p>`}
      </div>
    </div></div>`;
  renderIcons(ws);
  $('[data-dqback]', ws).onclick = () => { dqOpenQ = null; dqUnsubs.forEach(fn => { try { fn(); } catch { /* */ } }); dqUnsubs = []; renderDailyPanel(); };
  $('#dqASearch', ws).oninput = debounceInput(e => { dqSearch = e.target.value; renderDQAnswers(); });
  $$('[data-feat]', ws).forEach(b => b.onclick = () => {
    const a = dqAnswersList.find(x => x.id === b.dataset.feat);
    import('./social.js').then(m => m.featureAnswer(q, a)).then(() => toast('Featured — the author has been notified', 'success')).catch(e => toast(e.message, 'error'));
  });
  $$('[data-unfeat]', ws).forEach(b => b.onclick = () => {
    const a = dqAnswersList.find(x => x.id === b.dataset.unfeat);
    import('./social.js').then(m => m.unfeatureAnswer(q, a)).then(() => toast('No longer featured', 'info', 1600));
  });
  $$('[data-dadel]', ws).forEach(b => b.onclick = async () => {
    const a = dqAnswersList.find(x => x.id === b.dataset.dadel);
    if (a && await confirmDialog({ title: 'Remove answer', message: `Remove ${a.displayName}'s answer? This also removes it from their profile if featured.`, okLabel: 'Remove', danger: true })) {
      const { deleteAnswer: del } = await import('./social.js');
      del(q, a).then(() => toast('Answer removed', 'success', 1500)).catch(e => toast(e.message, 'error'));
    }
  });
}

function debounceInput(fn) {
  let t;
  return e => { clearTimeout(t); t = setTimeout(() => fn(e), 150); };
}

/* ── games management ──────────────────────────────────────────────── */
function renderGamesPanel(ws) {
  const tabs = [
    ['pending', 'Pending', pendingSubs.length],
    ['approved', 'Approved', allGames.filter(g => g.status === 'approved').length],
    ['rejected', 'Rejected', allGames.filter(g => g.status === 'rejected').length],
    ['suspended', 'Suspended', allGames.filter(g => g.status === 'suspended').length],
  ];
  const list = gamesTab === 'pending' ? pendingSubs : allGames.filter(g => g.status === gamesTab);
  ws.innerHTML = `
    <div class="page-wrap scroll-y"><div class="page-narrow wide">
      <div class="filter-row">
        ${tabs.map(([id, label, n]) => `<button class="chip ${gamesTab === id ? 'active' : ''}" data-gtab="${id}">${label} <span class="n">${n}</span></button>`).join('')}
      </div>
      <div class="admin-list">
        ${list.length ? list.map(adminGameCard).join('')
      : `<div class="empty-state"><div class="es-ico">${icon('inbox')}</div><h3>Nothing here</h3><p>No ${esc(gamesTab)} games right now.</p></div>`}
      </div>
    </div></div>`;
  renderIcons(ws);
  $$('[data-gtab]', ws).forEach(b => b.onclick = () => { gamesTab = b.dataset.gtab; renderGamesPanel(ws); });

  $$('[data-adm]', ws).forEach(b => b.onclick = async () => {
    const [action, id] = b.dataset.adm.split(':');
    const g = (gamesTab === 'pending' ? pendingSubs : allGames).find(x => x.id === id) || allGames.find(x => x.id === id);
    if (!g) return;
    if (action === 'preview') { previewGame(g); return; }
    if (action === 'edit') { openGameEditor(g); return; }
    if (action === 'approve') {
      const ok = await confirmDialog({ title: 'Publish game', message: `Publish “${g.title}” to the GeeChat Games library for everyone?`, okLabel: 'Publish' });
      if (!ok) return;
      try { await moderateSubmission(g, 'approve'); toast(`“${g.title}” is now live`, 'success'); }
      catch (e) { toast(e.message, 'error'); }
      return;
    }
    if (action === 'reject' || action === 'suspend') {
      const { promptDialog } = await import('./ui.js');
      const reason = await promptDialog({
        title: action === 'reject' ? 'Reject with a reason' : 'Suspend with a reason',
        label: 'Reason shown to the creator', placeholder: 'e.g. Broken controls, inappropriate content…', multiline: true, okLabel: action === 'reject' ? 'Reject' : 'Suspend',
      });
      if (reason === null) return;
      try { await moderateSubmission(g, action, reason || ''); toast(`“${g.title}” ${action === 'reject' ? 'rejected' : 'suspended'}`, 'success'); }
      catch (e) { toast(e.message, 'error'); }
      return;
    }
    if (action === 'restore') {
      try { await moderateSubmission(g, 'restore'); toast('Game restored', 'success'); }
      catch (e) { toast(e.message, 'error'); }
      return;
    }
    if (action === 'delete') {
      const ok = await confirmDialog({ title: 'Delete game', message: `Permanently delete “${g.title}”? This cannot be undone.`, okLabel: 'Delete', danger: true });
      if (!ok) return;
      try { await moderateSubmission(g, 'delete'); toast('Deleted', 'success'); }
      catch (e) { toast(e.message, 'error'); }
    }
  });
}

function adminGameCard(g) {
  const status = g.status || 'pending';
  const chips = {
    pending: '<span class="chip amber">Pending review</span>',
    approved: '<span class="chip green">Live</span>',
    rejected: `<span class="chip red">Rejected</span>`,
    suspended: '<span class="chip red">Suspended</span>',
  };
  return `<div class="admin-game" data-id="${esc(g.id)}">
    <span class="gh-mini-art">${g.thumbnail ? `<img src="${esc(g.thumbnail)}" alt="" loading="lazy"/>` : hubThumb(g.id || 'community')}</span>
    <div class="grow">
      <b>${esc(g.title || 'Untitled')}</b>
      <small>${esc(g.ownerUsername || g.ownerName || 'unknown creator')} · ${esc(g.category || 'Arcade')} · ${(g.files ? Object.keys(g.files).length : 0)} files · ${fmtBytes(g.bytes || 0)}</small>
      ${g.rejectionReason ? `<small class="gh-reject">Reason: ${esc(g.rejectionReason)}</small>` : ''}
      ${chips[status] || ''}
    </div>
    <div class="row-gap" style="gap:6px;flex-wrap:wrap;justify-content:flex-end">
      <button class="btn btn-secondary btn-xs" data-adm="preview:${esc(g.id)}">${icon('eye')} Preview</button>
      <button class="btn btn-secondary btn-xs" data-adm="edit:${esc(g.id)}">${icon('pen-line')} Edit</button>
      ${status !== 'approved' ? `<button class="btn btn-primary btn-xs" data-adm="approve:${esc(g.id)}">${icon('check')} Approve</button>` : ''}
      ${status === 'pending' ? `<button class="btn btn-danger btn-xs" data-adm="reject:${esc(g.id)}">${icon('x')} Reject</button>` : ''}
      ${status === 'approved' ? `<button class="btn btn-secondary btn-xs" data-adm="suspend:${esc(g.id)}">${icon('shield-ban')} Suspend</button>` : ''}
      ${status === 'suspended' || status === 'rejected' ? `<button class="btn btn-secondary btn-xs" data-adm="restore:${esc(g.id)}">${icon('rotate-ccw')} Restore</button>` : ''}
      <button class="btn btn-danger btn-xs" data-adm="delete:${esc(g.id)}" title="Delete game">${icon('trash-2')}</button>
    </div>
  </div>`;
}

/* ── reports ───────────────────────────────────────────────────────── */
function renderReports(ws) {
  const open = reports.filter(r => !r.status || r.status === 'open');
  const done = reports.filter(r => r.status === 'resolved');
  ws.innerHTML = `
    <div class="page-wrap scroll-y"><div class="page-narrow wide">
      <h3 style="margin:6px 0 10px">${icon('flag')} Open reports <span class="chip red">${open.length}</span></h3>
      <div class="admin-list">
        ${open.length ? open.map(reportCard).join('') : `<div class="empty-state"><div class="es-ico">${icon('check-circle-2')}</div><h3>All clear</h3><p>No open reports.</p></div>`}
      </div>
      ${done.length ? `<h3 style="margin:18px 0 10px">Resolved</h3><div class="admin-list">${done.slice(0, 10).map(reportCard).join('')}</div>` : ''}
    </div></div>`;
  renderIcons(ws);
  $$('[data-rp-resolve]', ws).forEach(b => b.onclick = () =>
    updateDoc(doc(db, 'reports', b.dataset.rpResolve), { status: 'resolved', resolvedAt: new Date().toISOString() })
      .then(() => toast('Report resolved', 'success')).catch(e => toast(e.message, 'error')));
  $$('[data-rp-ban-game]', ws).forEach(b => b.onclick = async () => {
    const g = allGames.find(x => x.id === b.dataset.rpBanGame);
    if (!g) { toast('Game not found in the library', 'info'); return; }
    const ok = await confirmDialog({ title: 'Suspend reported game', message: `Suspend “${g.title}” while you investigate?`, okLabel: 'Suspend', danger: true });
    if (ok) moderateSubmission(g, 'suspend', 'Reported by players — under review').catch(e => toast(e.message, 'error'));
  });
}

function reportCard(r) {
  const when = r.createdAt?.toDate ? r.createdAt.toDate().toLocaleString() : '';
  return `<div class="admin-game">
    <span class="notif-ico">${icon(r.targetType === 'game' ? 'gamepad-2' : r.targetType === 'message' ? 'message-circle' : 'user')}</span>
    <div class="grow">
      <b>${esc(r.reason || 'Report')}</b>
      <small>${esc(r.targetType || '')} · ${esc(r.gameTitle || r.targetId || '')} · by ${esc(r.reporterId || '')} · ${esc(when)}</small>
      ${r.details ? `<small class="gh-reject">${esc(String(r.details).slice(0, 160))}</small>` : ''}
    </div>
    <div class="row-gap" style="gap:6px">
      ${r.targetType === 'game' && r.targetId ? `<button class="btn btn-secondary btn-xs" data-rp-ban-game="${esc(r.targetId)}">${icon('shield-ban')} Suspend game</button>` : ''}
      <button class="btn btn-primary btn-xs" data-rp-resolve="${esc(r.id)}">${icon('check')} Resolve</button>
    </div>
  </div>`;
}

/* ── media service (Klipy) ─────────────────────────────────────────── */
function renderMedia(ws) {
  const { klipyConfigured } = state.capabilities;
  ws.innerHTML = `
    <div class="page-wrap scroll-y"><div class="page-narrow">
      <div class="card">
        <h3>${icon('clapperboard')} GIF &amp; sticker service (Klipy)</h3>
        <p class="muted" style="font-size:13.5px">The credential is stored in <code>system_config/klipy</code> and streamed to the app in real time — users never need to refresh after a change. It is never written into the source code.</p>
        <p class="muted" style="font-size:13px">Status: <b class="${klipyConfigured ? 'ok-text' : ''}">${klipyConfigured ? 'Configured — GIFs &amp; stickers are live' : 'Not configured yet'}</b></p>
        <label class="field" style="background:var(--surface)">
          <span class="field-ico">${icon('key-round')}</span>
          <input id="admKlipyKey" type="password" autocomplete="off" placeholder="${klipyConfigured ? '•••••••••••• (saved — paste a new key to replace)' : 'Paste the Klipy API key'}"/>
        </label>
        <div class="row-gap" style="margin-top:12px">
          <button class="btn btn-primary btn-sm" id="admKlipySave">${icon('save')} Save key</button>
          <button class="btn btn-secondary btn-sm" id="admKlipyTest">${icon('plug-zap')} Test connection</button>
          <button class="btn btn-danger btn-sm" id="admKlipyClear">${icon('trash-2')} Remove key</button>
        </div>
        <p class="muted" id="admKlipyTestOut" style="font-size:13px;margin-top:10px"></p>
        <p class="muted" style="font-size:12.5px;margin-top:6px">Because browsers call Klipy directly, the key is visible to any user at runtime — apply Klipy's domain restrictions and usage quotas as well.</p>
      </div>
    </div></div>`;
  renderIcons(ws);
  $('#admKlipySave', ws).onclick = async () => {
    const key = $('#admKlipyKey', ws).value.trim();
    if (!key) { toast('Paste the key first', 'error'); return; }
    try {
      await saveKlipyConfig({ apiKey: key, enabled: true });
      $('#admKlipyKey', ws).value = '';
      toast('Saved — every open GeeChat picks it up instantly', 'success');
      renderMedia(ws);
    } catch (e) { toast(e.message, 'error'); }
  };
  $('#admKlipyTest', ws).onclick = async () => {
    const out = $('#admKlipyTestOut', ws);
    out.textContent = 'Testing — calling the live media service…';
    try {
      const { gifTrending } = await import('./klipy.js');
      const items = await gifTrending();
      out.innerHTML = items.length
        ? `<span class="ok-text">✓ Connected — ${items.length} trending GIFs loaded, search &amp; stickers are live.</span>`
        : 'Connected, but the service returned no items.';
    } catch (e) {
      out.textContent = `✗ ${e.code === 'not-configured' ? 'Save a key first.' : (e.message || 'Connection failed.')}`;
    }
  };
  $('#admKlipyClear', ws).onclick = async () => {
    const ok = await confirmDialog({ title: 'Remove key', message: 'GIF & sticker search will show the "not configured" state everywhere.', okLabel: 'Remove', danger: true });
    if (!ok) return;
    await clearKlipyConfig();
    toast('Key removed', 'success');
    renderMedia(ws);
  };
}

/* ── overview ──────────────────────────────────────────────────────── */
function renderOverview(ws) {
  const approved = allGames.filter(g => g.status === 'approved');
  const plays = approved.reduce((n, g) => n + (g.plays || 0), 0);
  const most = [...approved].sort((a, b) => (b.plays || 0) - (a.plays || 0)).slice(0, 5);
  ws.innerHTML = `
    <div class="page-wrap scroll-y"><div class="page-narrow wide">
      <div class="stat-row" style="margin:6px 0 14px">
        <div class="stat"><b>${approved.length}</b><span>Live games</span></div>
        <div class="stat"><b>${pendingSubs.length}</b><span>Awaiting review</span></div>
        <div class="stat"><b>${plays}</b><span>Total plays</span></div>
        <div class="stat"><b>${reports.filter(r => !r.status || r.status === 'open').length}</b><span>Open reports</span></div>
      </div>
      <div class="card">
        <h3>${icon('trophy')} Most popular</h3>
        ${most.length ? most.map(g => `
          <div class="setting-row"><div class="setting-label"><b>${esc(g.title)}</b><small>${esc(g.ownerUsername || 'GeeChat')}</small></div>
          <span class="muted">${g.plays || 0} plays</span></div>`).join('')
      : '<p class="muted" style="font-size:13.5px">No plays recorded yet.</p>'}
      </div>
      <div class="card">
        <h3>${icon('clapperboard')} GIF &amp; sticker service</h3>
        <div class="setting-row">
          <div class="setting-label"><b>Klipy media key</b>
            <small>${state.capabilities.klipyConfigured ? 'Configured — GIFs & stickers are live in every chat.' : 'Not configured yet — paste the key to enable GIFs & stickers app-wide.'}</small>
          </div>
          <button class="btn ${state.capabilities.klipyConfigured ? 'btn-secondary' : 'btn-primary'} btn-sm" data-go-media>
            ${state.capabilities.klipyConfigured ? 'Manage' : 'Set up now'}
          </button>
        </div>
      </div>
      <div class="card">
        <h3>${icon('info')} Administrator</h3>
        <div class="setting-row"><div class="setting-label"><b>Primary admin</b></div><span class="muted">${esc(PRIMARY_ADMIN_EMAIL)}</span></div>
        <p class="muted" style="font-size:12.5px">Authorization comes from the verified sign-in email + the Firestore allow-list — never from editable profile fields.</p>
      </div>
    </div></div>`;
  renderIcons(ws);
  $('[data-go-media]', ws).onclick = () => gotoSection('media');
}

/* ── admin game editor ─────────────────────────────────────────────── */
const GAME_CATEGORIES = ['Arcade', 'Puzzle', 'Strategy', 'Board', 'Action', 'Card', 'Trivia', 'Sports', 'Racing', 'Other'];
const GAME_MODE_OPTS = ['solo', 'local', 'multiplayer'];

function openGameEditor(g) {
  const modes = Array.isArray(g.modes) && g.modes.length ? g.modes : ['multiplayer'];
  const files = g.files && typeof g.files === 'object' ? g.files : {};
  const fileNames = Object.keys(files);
  const m = openModal({
    title: `Edit “${g.title || 'Untitled'}”`,
    wide: true,
    body: `
      <div class="form-grid-2">
        <label class="field"><span class="field-ico">${icon('type')}</span>
          <input id="egTitle" maxlength="60" value="${esc(g.title || '')}" placeholder="Game title"/></label>
        <label class="field"><span class="field-ico">${icon('shapes')}</span>
          <select id="egCategory">${GAME_CATEGORIES.map(c =>
            `<option ${c === (g.category || 'Arcade') ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      </div>
      <label class="field" style="margin-top:10px"><span class="field-ico">${icon('align-left')}</span>
        <textarea id="egDesc" rows="2" maxlength="400" placeholder="Short description shown in the library">${esc(g.description || '')}</textarea></label>
      <label class="field" style="margin-top:10px"><span class="field-ico">${icon('image')}</span>
        <input id="egThumb" value="${esc(g.thumbnail || '')}" placeholder="Thumbnail image URL (optional)"/></label>
      <div class="row-gap" style="margin-top:12px;align-items:center">
        <span class="muted" style="font-size:13px">Modes:</span>
        ${GAME_MODE_OPTS.map(mo => `
          <button type="button" class="chip ${modes.includes(mo) ? 'active' : ''}" data-eg-mode="${mo}">${mo}</button>`).join('')}
        <span class="muted" style="font-size:13px;margin-left:auto">Language:</span>
        <select id="egLang">${['js', 'html'].map(l => `<option ${l === (g.language || 'js') ? 'selected' : ''}>${l}</option>`).join('')}</select>
      </div>
      ${fileNames.length ? `
        <p class="muted" style="font-size:12.5px;margin:14px 0 6px">${icon('file-code')} Build files — edit the text content of each file:</p>
        ${fileNames.slice(0, 8).map((name, i) => `
          <details class="eg-file" ${i === 0 ? 'open' : ''}>
            <summary>${esc(name)} <span class="muted">(${fmtBytes(files[name]?.size || (files[name]?.content || '').length)})</span></summary>
            <textarea data-eg-file="${esc(name)}" rows="10" spellcheck="false">${esc(files[name]?.content || '')}</textarea>
          </details>`).join('')}
        ${fileNames.length > 8 ? `<p class="muted" style="font-size:12px">…${fileNames.length - 8} more files left unchanged.</p>` : ''}
        <textarea id="egCode" hidden>${esc(g.code || '')}</textarea>`
      : `
        <label class="field" style="margin-top:14px"><span class="field-ico">${icon('code')}</span>
          <textarea id="egCode" rows="12" spellcheck="false" placeholder="Game source code">${esc(g.code || '')}</textarea></label>`}
      <p class="muted" style="font-size:12.5px;margin-top:10px">Changes apply to the published game immediately (players see them after a reload). The creator's original submission is not modified.</p>`,
    foot: `
      <div class="row-gap" style="justify-content:flex-end;width:100%">
        <button class="btn btn-secondary" data-cancel>Cancel</button>
        <button class="btn btn-primary" data-ok>${icon('save')} Save changes</button>
      </div>`,
  });
  $$('[data-eg-mode]', m.el).forEach(b => b.onclick = () => b.classList.toggle('active'));
  $('[data-cancel]', m.el).onclick = () => m.close();
  $('[data-ok]', m.el).onclick = async () => {
    const title = $('#egTitle', m.el).value.trim();
    if (!title) { toast('Title is required', 'error'); return; }
    const patch = {
      title,
      description: $('#egDesc', m.el).value.trim(),
      category: $('#egCategory', m.el).value,
      thumbnail: $('#egThumb', m.el).value.trim(),
      language: $('#egLang', m.el).value,
      modes: $$('[data-eg-mode]', m.el).filter(x => x.classList.contains('active')).map(x => x.dataset.egMode),
    };
    const codeVal = $('#egCode', m.el)?.value ?? '';
    if (fileNames.length) {
      const nextFiles = { ...files };
      let changed = false;
      $$('[data-eg-file]', m.el).forEach(t => {
        const name = t.dataset.egFile;
        if (t.value !== nextFiles[name]?.content) {
          changed = true;
          nextFiles[name] = { ...nextFiles[name], content: t.value, size: new Blob([t.value]).size };
        }
      });
      if (changed) { patch.files = nextFiles; patch.bytes = fileNames.reduce((n, k) => n + (nextFiles[k]?.size || 0), 0); }
      patch.code = codeVal;
    } else if (codeVal !== (g.code || '')) {
      patch.code = codeVal;
      patch.bytes = new Blob([codeVal]).size;
    }
    try {
      await adminUpdateGame(g.id, patch);
      toast(`“${title}” updated`, 'success');
      m.close();
    } catch (e) { toast(e.message, 'error'); }
  };
}
