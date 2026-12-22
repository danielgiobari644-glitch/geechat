/* GeeChat — moments.js
   Moments: a full stories experience — creation (photos, videos, text,
   GIFs, voice), editing overlays, audiences & privacy, the immersive
   viewer (progress bars, tap/swipe/hold), reactions, replies, views,
   archive and Highlights. */

import { state, bus } from './store.js';
import {
  watchCircleMoments, watchMyMoments, watchMyHighlights, watchHighlightsOf,
  watchMomentViews, watchMomentReactions,
  createMoment, deleteMoment, setMomentArchived, updateMomentAudience,
  setMomentReplies, addMomentView, toggleMomentReaction, setMomentMuted,
  setCloseCircle, createHighlight, updateHighlight, deleteHighlight,
  momentLive, canSeeMoment, MOMENT_REACTIONS, extractMentions, notifyMentions,
  AUDIENCE_MODES,
} from './social.js';
import { uploadToCloud, startRecording, stopRecording, imgThumb } from './media.js';
import { openDm } from './database.js';
import { sendMessage, dmId } from './database.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, toast, confirmDialog, openModal,
  contextMenu, emptyState, timeAgoShort, debounce,
} from './ui.js';

let unsubCircle = null, unsubMine = null, unsubHi = null;
let circle = [], mine = [], highlights = [];
let momentsTab = 'live';   /* live | archive | highlights */
let mutedUsers = new Set();
let pendingOpen = null;    /* notification deep-link: moment:<id> */

export function openMomentById(id) {
  pendingOpen = id;
  if (state.view === 'moments') tryPendingOpen();
}

function tryPendingOpen() {
  if (!pendingOpen) return;
  const m = circle.find(x => x.id === pendingOpen);
  if (m) {
    const id = pendingOpen;
    pendingOpen = null;
    openViewer(m.uid, id);
  }
}

export function teardown() {
  [unsubCircle, unsubMine, unsubHi].forEach(fn => { try { fn?.(); } catch { /* */ } });
  unsubCircle = unsubMine = unsubHi = null;
  closeViewer();
}

export function render() {
  teardown();
  mutedUsers = new Set(state.me?.momentsMuted || []);
  unsubCircle = watchCircleMoments(rows => {
    circle = rows.filter(m => canSeeMoment(m) && !mutedUsers.has(m.uid));
    if (momentsTab === 'live') paint();
    tryPendingOpen();
  });
  unsubMine = watchMyMoments(rows => {
    mine = rows;
    if (momentsTab === 'live' || momentsTab === 'archive') paint();
  });
  unsubHi = watchMyHighlights(rows => {
    highlights = rows;
    if (momentsTab === 'highlights') paint();
  });
  paint();
}

/* group live moments by author (my moments first) */
function grouped() {
  const byUser = new Map();
  circle.filter(m => momentLive(m)).forEach(m => {
    if (!byUser.has(m.uid)) byUser.set(m.uid, { uid: m.uid, name: m.displayName, photo: m.photoURL, username: m.username, moments: [] });
    byUser.get(m.uid).moments.push(m);
  });
  const groups = [...byUser.values()];
  groups.sort((a, b) => (a.uid === state.user.uid ? -1 : b.uid === state.user.uid ? 1 : 0));
  return groups;
}

const seen = () => { try { return new Set(JSON.parse(localStorage.getItem('geechat.moments.seen') || '[]')); } catch { return new Set(); } };
function markSeen(ids) {
  try {
    const s = seen();
    ids.forEach(id => s.add(id));
    localStorage.setItem('geechat.moments.seen', JSON.stringify([...s].slice(-500)));
  } catch { /* */ }
}

/* ═══════════════ SCREEN (mid panel + workspace) ═══════════════ */
export function paint() {
  const mid = $('#midPanel');
  const live = grouped();
  const archive = mine.filter(m => !momentLive(m));
  const tabs = [
    ['live', 'Live', live.length],
    ['archive', 'Archive', archive.length],
    ['highlights', 'Highlights', highlights.length],
  ];
  mid.innerHTML = `
    <div class="mid-head">
      <div class="mid-topline">
        <h2 class="mid-title">Moments</h2>
        <button class="btn btn-primary btn-sm" data-moment-new>${icon('plus')} New</button>
      </div>
      <div class="filter-row" style="padding:0">
        ${tabs.map(([id, label, n]) => `<button class="chip ${momentsTab === id ? 'active' : ''}" data-mtab="${id}">${label} <span class="n">${n}</span></button>`).join('')}
      </div>
    </div>
    <div class="list-scroll" id="momentsBody"></div>`;
  renderIcons(mid);
  $$('[data-mtab]', mid).forEach(b => b.onclick = () => { momentsTab = b.dataset.mtab; paint(); });
  $('[data-moment-new]', mid).onclick = openComposer;
  paintBody(live, archive);
}

function paintBody(live, archive) {
  const body = $('#momentsBody');
  if (!body) return;
  if (momentsTab === 'live') {
    body.innerHTML = live.length ? live.map(g => `
      <button class="item" data-mgroup="${esc(g.uid)}" data-seen="${g.moments.every(m => seen().has(m.id))}">
        ${avatarHTML({ displayName: g.name, photoURL: g.photo, username: g.username }, '', !g.moments.every(m => seen().has(m.id)))}
        <span class="item-body">
          <span class="item-name">${esc(g.uid === state.user.uid ? 'Your moments' : g.name)} ${g.moments.length > 1 ? `<span class="chip green btn-xs">${g.moments.length}</span>` : ''}</span>
          <span class="item-preview">${esc(g.moments[0].items[0]?.type === 'text' ? g.moments[0].items[0].text.slice(0, 60) : previewLabel(g.moments[0]))}</span>
        </span>
        <span class="item-side"><span class="item-time">${g.moments[0].createdAt?.toMillis ? timeAgoShort(g.moments[0].createdAt.toMillis()) : ''}</span></span>
      </button>`).join('')
      : emptyState({
        iconName: 'camera', title: 'No moments yet',
        text: 'Share what you\'re up to — photos, clips, GIFs, voice notes or plain text. Moments vanish after 24 hours.',
        actions: [{ id: 'newmoment', label: 'Create your first moment' }],
      });
    $$('[data-mgroup]', body).forEach(b => b.onclick = () => openViewer(b.dataset.mgroup));
    $('[data-es-action="newmoment"]', body)?.addEventListener('click', openComposer);
  } else if (momentsTab === 'archive') {
    body.innerHTML = archive.length ? archive.map(m => `
      <div class="card" style="padding:14px;margin:8px 10px">
        <div class="row-split" style="margin-bottom:8px">
          <b style="font-size:14px">${previewLabel(m)}</b>
          <small class="muted">${m.createdAt?.toMillis ? timeAgoShort(m.createdAt.toMillis()) : ''} · ${(m.viewCount || 0)} views</small>
        </div>
        ${m.items[0]?.thumb ? `<img src="${esc(imgThumb(m.items[0].thumb, 320))}" style="border-radius:12px;max-height:180px;object-fit:cover;width:100%"/>` : m.items[0]?.type === 'text' ? `<div class="moment-text-prev" style="background:${esc(m.items[0].bg || '#7C3AED')}">${esc(m.items[0].text)}</div>` : ''}
        <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
          <button class="btn btn-secondary btn-xs" data-mview="${esc(m.id)}">${icon('eye')} View</button>
          <button class="btn btn-secondary btn-xs" data-mhl="${esc(m.id)}">${icon('star')} Highlight</button>
          <button class="btn btn-danger btn-xs" data-mdel="${esc(m.id)}">${icon('trash-2')} Delete</button>
        </div>
      </div>`).join('')
      : emptyState({ iconName: 'archive', title: 'Archive is empty', text: 'Expired moments are kept here privately so you can re-share them as Highlights.' });
    $$('[data-mview]', body).forEach(b => b.onclick = () => openViewer(state.user.uid, b.dataset.mview));
    $$('[data-mdel]', body).forEach(b => b.onclick = async () => {
      const m = mine.find(x => x.id === b.dataset.mdel);
      if (m && await confirmDialog({ title: 'Delete moment', message: 'Permanently delete this moment?', okLabel: 'Delete', danger: true })) {
        deleteMoment(m).then(() => toast('Moment deleted', 'success', 1500)).catch(e => toast(e.message, 'error'));
      }
    });
    $$('[data-mhl]', body).forEach(b => b.onclick = () => addToHighlight(mine.find(x => x.id === b.dataset.mhl)));
  } else {
    body.innerHTML = highlights.length ? highlights.map(h => `
      <div class="card" style="padding:14px;margin:8px 10px">
        <div class="row-split" style="margin-bottom:8px">
          <b style="font-size:14px">${esc(h.title)}</b>
          <span class="chip green btn-xs">${h.visibility === 'everyone' ? 'Everyone' : 'Friends'}</span>
        </div>
        <div style="display:flex;gap:6px;overflow-x:auto;padding-bottom:4px">
          ${(h.items || []).slice(0, 8).map(it => it.thumb ? `<img src="${esc(imgThumb(it.thumb, 160))}" style="width:64px;height:64px;border-radius:10px;object-fit:cover"/>` : `<span class="moment-text-prev sm" style="background:${esc(it.bg || '#7C3AED')}">${esc((it.text || '').slice(0, 20))}</span>`).join('') || '<span class="muted" style="font-size:13px">Empty</span>'}
        </div>
        <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
          <button class="btn btn-secondary btn-xs" data-hview="${esc(h.id)}">${icon('play')} View</button>
          <button class="btn btn-secondary btn-xs" data-hvis="${esc(h.id)}">${icon('eye')} ${h.visibility === 'everyone' ? 'Everyone' : 'Friends only'}</button>
          <button class="btn btn-danger btn-xs" data-hdel="${esc(h.id)}">${icon('trash-2')}</button>
        </div>
      </div>`).join('')
      : emptyState({
        iconName: 'star', title: 'No Highlights yet',
        text: 'Highlights keep favourite archived moments on your profile permanently. Create one from the Archive tab.',
      });
    $$('[data-hview]', body).forEach(b => b.onclick = () => openHighlight(highlights.find(h => h.id === b.dataset.hview)));
    $$('[data-hdel]', body).forEach(b => b.onclick = async () => {
      if (await confirmDialog({ title: 'Delete highlight', message: 'Remove this highlight from your profile?', okLabel: 'Delete', danger: true }))
        deleteHighlight(b.dataset.hdel).then(() => toast('Highlight removed', 'success', 1500));
    });
    $$('[data-hvis]', body).forEach(b => b.onclick = () => {
      const h = highlights.find(x => x.id === b.dataset.hvis);
      updateHighlight(h.id, { visibility: h.visibility === 'everyone' ? 'friends' : 'everyone' })
        .then(() => toast('Visibility updated', 'success', 1500));
    });
  }
}

function previewLabel(m) {
  const it = m.items?.[0] || {};
  return it.type === 'image' ? '📷 Photo moment' : it.type === 'video' ? '🎬 Video moment'
    : it.type === 'audio' ? '🎤 Voice moment' : it.type === 'gif' ? 'GIF moment' : 'Text moment';
}

/* ═══════════════ COMPOSER ═══════════════ */
let draft = null;   /* { items:[], audience, allowReplies, uploads:[] } */
let uploadSeq = 0;

/* ── visible upload state: every in-flight file is a live progress card ── */
function beginUpload(name) {
  const id = `up${++uploadSeq}`;
  draft.uploads.push({ id, name: name || 'file', pct: 0 });
  paintUploads();
  return id;
}
function progressUpload(id, pct) {
  const u = draft?.uploads.find(x => x.id === id);
  if (!u) return;
  u.pct = pct;
  const card = document.querySelector(`[data-up="${id}"]`);
  if (card) {
    card.querySelector('.mom-upload-bar i').style.width = `${pct}%`;
    card.querySelector('.mom-upload-pct').textContent = `${pct}%`;
  }
}
function endUpload(id) {
  if (!draft) return;
  draft.uploads = draft.uploads.filter(x => x.id !== id);
  paintUploads();
}
function paintUploads() {
  const m = m_current;
  const box = m ? $('#momUploads', m.el) : document.getElementById('momUploads');
  if (!box) return;
  const ups = draft?.uploads || [];
  box.innerHTML = ups.length ? `<div class="mom-uploads">${ups.map(u => `
    <div class="mom-upload" data-up="${esc(u.id)}">
      <span class="spinner"></span>
      <span class="mom-upload-info"><b>${esc(u.name)}</b>
        <span class="mom-upload-bar"><i style="width:${u.pct}%"></i></span>
      </span>
      <span class="mom-upload-pct">${u.pct}%</span>
    </div>`).join('')}</div>` : '';
  /* the Publish button honestly reflects the uploading state */
  const btn = m ? $('[data-publish]', m.el) : null;
  if (btn) {
    if (ups.length) {
      if (!btn.disabled) btn.dataset.label = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner"></span><span>Uploading…</span>`;
    } else if (btn.disabled && btn.dataset.label) {
      btn.disabled = false;
      btn.innerHTML = btn.dataset.label;
      renderIcons(btn);
    }
  }
}

function bgGradients() {
  return ['#7C3AED,#A855F7', '#16A34A,#4ADE80', '#0EA5E9,#38BDF8', '#E5484D,#FB7185', '#F59E0B,#FBBF24', '#0F172A,#334155', '#EC4899,#F472B6'];
}

function openComposer() {
  draft = { items: [], audience: { mode: 'friends', uids: [] }, allowReplies: true, uploads: [] };
  const m = openModal({
    title: 'New moment',
    wide: true,
    body: `
      <div class="mom-composer">
        <div class="mom-types">
          <button class="mode-card" data-mtype="photo">${icon('image')}<b>Photos</b><small>Up to 5</small></button>
          <button class="mode-card" data-mtype="video">${icon('video')}<b>Video</b><small>Record or pick</small></button>
          <button class="mode-card" data-mtype="text">${icon('type')}<b>Text</b><small>Gradient card</small></button>
          <button class="mode-card" data-mtype="gif">${icon('clapperboard')}<b>GIF</b><small>Klipy</small></button>
          <button class="mode-card" data-mtype="audio">${icon('mic')}<b>Voice</b><small>Record</small></button>
        </div>
        <div id="momUploads"></div>
        <div id="momEditor"></div>
        <div class="mom-aud">
          <h3 style="margin:16px 0 8px;font-size:14px">${icon('users')} Who can see this?</h3>
          <div id="momAudience"></div>
          <div class="setting-row" style="border:0">
            <div class="setting-label"><b>Allow replies</b><small>Friends can reply to this moment</small></div>
            <label class="switch"><input type="checkbox" id="momReplies" checked/><span class="track"></span></label>
          </div>
        </div>
      </div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button>
           <button class="btn btn-primary btn-sm" data-publish>${icon('send')} Publish</button>`,
  });
  renderIcons(m.el);
  m_current = m;
  $$('[data-mtype]', m.el).forEach(b => b.onclick = () => pickType(b.dataset.mtype, m));
  $('#momReplies', m.el).onchange = e => { draft.allowReplies = e.target.checked; };
  $('[data-cancel]', m.el).onclick = m.close;
  $('[data-publish]', m.el).onclick = () => publishMoment(m);
  paintAudience(m);
  paintEditor(m);
}

function pickType(type, m) {
  if (type === 'photo') {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = true;
    inp.onchange = async () => {
      const files = [...inp.files].slice(0, 5);
      inp.remove();
      for (const f of files) {
        const up = beginUpload(f.name);
        try {
          const res = await uploadToCloud(f, 'image', { folder: 'geechat/moments', onProgress: p => progressUpload(up, p) });
          endUpload(up);
          draft.items.push({ type: 'image', url: res.secure_url, thumb: res.secure_url, overlays: [], filter: 'none', durationMs: 5000 });
          paintEditor(m);
        } catch (e) { endUpload(up); toast(e.message, 'error'); }
      }
      paintEditor(m);
    };
    inp.click();
  } else if (type === 'video') {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'video/*';
    inp.onchange = async () => {
      const f = inp.files[0]; inp.remove();
      if (!f) return;
      const up = beginUpload(f.name);
      try {
        const res = await uploadToCloud(f, 'video', { folder: 'geechat/moments', onProgress: p => progressUpload(up, p) });
        endUpload(up);
        draft.items.push({ type: 'video', url: res.secure_url, thumb: '', overlays: [], filter: 'none', mediaDuration: Math.round((res.duration || 10) * 1000) });
        paintEditor(m);
      } catch (e) { endUpload(up); toast(e.message, 'error'); }
    };
    inp.click();
  } else if (type === 'text') {
    draft.items.push({ type: 'text', text: '', bg: bgGradients()[0], font: 'Inter', color: '#FFFFFF', overlays: [], durationMs: 6000 });
    paintEditor(m);
  } else if (type === 'gif') {
    import('./klipy.js').then(({ openMediaPicker }) => {
      openMediaPicker(null, gif => {
        draft.items.push({ type: 'gif', url: gif.url, thumb: gif.preview || gif.url, overlays: [], filter: 'none', durationMs: 5000 });
        paintEditor(m);
      });
    });
  } else if (type === 'audio') {
    draft.items.push({ type: 'audio', url: '', recording: true, durationMs: 0 });
    paintEditor(m);
  }
}

function paintEditor(m) {
  const ed = $('#momEditor', m.el);
  if (!ed) return;
  if (!draft.items.length) {
    ed.innerHTML = `<p class="muted" style="font-size:13.5px;margin:14px 0">Pick a moment type above — then add captions, text overlays and choose who can see it.</p>`;
    return;
  }
  ed.innerHTML = draft.items.map((it, i) => momentItemEditor(it, i)).join('');
  renderIcons(ed);
  draft.items.forEach((it, i) => bindItemEditor(it, i, m, ed));
}

function momentItemEditor(it, i) {
  const preview = it.type === 'image' || it.type === 'gif'
    ? `<img src="${esc(imgThumb(it.url, 480))}" style="filter:${esc(it.filter || 'none')}" data-previmg/>`
    : it.type === 'video'
      ? `<video src="${esc(it.url)}" muted playsinline data-prevvid style="filter:${esc(it.filter || 'none')}"></video>`
      : it.type === 'audio'
        ? `<div class="mom-rec">${icon('mic')} <b>${it.url ? 'Voice ready' : 'Recording…'}</b>
             <span style="display:flex;gap:8px">
               ${it.url ? '' : `<button class="btn btn-primary btn-sm" data-rec-start>Start</button>`}
               ${it.url ? `<button class="btn btn-secondary btn-sm" data-rec-redo>Re-record</button>` : `<button class="btn btn-danger btn-sm" data-rec-stop>Stop</button>`}
             </span></div>`
        : `<div class="moment-text-prev edit" style="background:linear-gradient(135deg,${esc(it.bg)})">
             <span contenteditable="plaintext-only" data-mtext style="font-family:${esc(it.font)};color:${esc(it.color)}">${esc(it.text || 'Tap to type…')}</span>
           </div>`;
  const overlays = (it.overlays || []).map((o, oi) => `
    <span class="mom-overlay ${o.pos}" style="color:${esc(o.color)};background:${esc(o.bg)};font-family:${esc(o.font)}">${esc(o.text)}</span>`).join('');
  return `
    <div class="mom-item" data-mi="${i}">
      <div class="mom-preview">${preview}${overlays}</div>
      ${it.type !== 'audio' ? `
      <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('pen-line')}</span>
        <input data-cap value="${esc(it.caption || '')}" placeholder="Caption (optional)" maxlength="200"/></label>` : ''}
      ${it.type === 'text' ? `
        <div class="row-split" style="margin:8px 0">
          <div class="mom-swatches">${bgGradients().map(g => `<button class="mom-swatch ${it.bg === g ? 'on' : ''}" data-bg="${esc(g)}" style="background:linear-gradient(135deg,${esc(g)})"></button>`).join('')}</div>
        </div>
        <div class="row-split" style="margin-bottom:8px">
          <div class="seg">
            ${['Inter', 'Caveat', 'Georgia', 'monospace'].map(f => `<button data-font="${esc(f)}" class="${it.font === f ? 'active' : ''}">${esc(f)}</button>`).join('')}
          </div>
          <div class="mom-swatches">${['#FFFFFF', '#111827', '#FDE047', '#4ADE80', '#F472B6'].map(c => `<button class="mom-swatch round ${it.color === c ? 'on' : ''}" data-color="${esc(c)}" style="background:${esc(c)}"></button>`).join('')}</div>
        </div>` : ''}
      ${it.type === 'image' || it.type === 'video' || it.type === 'gif' ? `
        <div class="row-split" style="margin-bottom:6px">
          <button class="btn btn-secondary btn-xs" data-add-overlay>${icon('plus')} Text overlay</button>
          <div class="seg">
            <button data-filter="none" class="${(it.filter || 'none') === 'none' ? 'active' : ''}">Normal</button>
            <button data-filter="saturate(1.35) contrast(1.06)" class="${it.filter === 'saturate(1.35) contrast(1.06)' ? 'active' : ''}">Vivid</button>
            <button data-filter="grayscale(.9)" class="${it.filter === 'grayscale(.9)' ? 'active' : ''}">Mono</button>
            <button data-filter="brightness(1.15) sepia(.18)" class="${it.filter === 'brightness(1.15) sepia(.18)' ? 'active' : ''}">Warm</button>
          </div>
        </div>` : ''}
      ${draft.items.length > 1 ? `<button class="btn btn-danger btn-xs" data-mi-del="${i}">${icon('trash-2')} Remove</button>` : ''}
    </div>`;
}

function bindItemEditor(it, i, m, ed) {
  const wrap = $(`[data-mi="${i}"]`, ed);
  if (!wrap) return;
  const cap = $('[data-cap]', wrap);
  if (cap) cap.oninput = e => { it.caption = e.target.value; };
  $$('[data-bg]', wrap).forEach(b => b.onclick = () => { it.bg = b.dataset.bg; paintEditor(m); });
  $$('[data-color]', wrap).forEach(b => b.onclick = () => { it.color = b.dataset.color; paintEditor(m); });
  $$('[data-font]', wrap).forEach(b => b.onclick = () => { it.font = b.dataset.font; paintEditor(m); });
  $$('[data-filter]', wrap).forEach(b => b.onclick = () => { it.filter = b.dataset.filter; paintEditor(m); });
  const textEl = $('[data-mtext]', wrap);
  if (textEl) textEl.oninput = e => { it.text = e.target.textContent.trim().slice(0, 280); };
  $('[data-add-overlay]', wrap)?.addEventListener('click', () => {
    it.overlays = it.overlays || [];
    if (it.overlays.length >= 3) { toast('Up to 3 overlays per item', 'info'); return; }
    it.overlays.push({ text: 'New text', pos: ['top', 'center', 'bottom'][it.overlays.length], color: '#FFFFFF', bg: 'rgba(0,0,0,.45)', font: 'Inter' });
    paintEditor(m);
  });
  $$('[data-overlay]', wrap).forEach((ob, oi) => {
    ob.onclick = () => {
      contextMenu([
        { icon: 'arrow-up', label: 'Move to top', onClick: () => { it.overlays[oi].pos = 'top'; paintEditor(m); } },
        { icon: 'minus', label: 'Move to center', onClick: () => { it.overlays[oi].pos = 'center'; paintEditor(m); } },
        { icon: 'arrow-down', label: 'Move to bottom', onClick: () => { it.overlays[oi].pos = 'bottom'; paintEditor(m); } },
        '-',
        { icon: 'palette', label: 'White text', onClick: () => { it.overlays[oi].color = '#FFFFFF'; it.overlays[oi].bg = 'rgba(0,0,0,.45)'; paintEditor(m); } },
        { icon: 'palette', label: 'Yellow text', onClick: () => { it.overlays[oi].color = '#FDE047'; it.overlays[oi].bg = 'rgba(0,0,0,.45)'; paintEditor(m); } },
        '-',
        { icon: 'trash-2', label: 'Remove overlay', danger: true, onClick: () => { it.overlays.splice(oi, 1); paintEditor(m); } },
      ], ob);
    };
  });
  $('[data-mi-del]', wrap)?.addEventListener('click', () => { draft.items.splice(i, 1); paintEditor(m); });
  $('[data-rec-start]', wrap)?.addEventListener('click', () => recordFlow(it, wrap));
  $('[data-rec-stop]', wrap)?.addEventListener('click', () => recordFlow(it, wrap, true));
  $('[data-rec-redo]', wrap)?.addEventListener('click', () => { it.url = ''; paintEditor(m); });
}

/* ui.js contextMenu is imported directly at the top */

async function recordFlow(it, wrap, stop = false) {
  try {
    if (stop) {
      const res = await stopRecording();
      if (!res) { toast('Recording too short', 'error'); return; }
      const up = beginUpload('Voice note');
      try {
        const res2 = await uploadToCloud(new File([res.blob], `voice.${res.ext}`, { type: res.blob.type }), 'audio', { folder: 'geechat/moments', onProgress: p => progressUpload(up, p) });
        endUpload(up);
        it.url = res2.secure_url;
        it.durationMs = Math.max(1000, res.ms);
        paintEditor(m_current);
      } catch (e) { endUpload(up); toast(e.message, 'error'); }
    } else {
      await startRecording(ms => {
        const b = $('[data-rec-stop]', wrap);
        if (b) { b.innerHTML = `${icon('square')} Stop (${Math.floor(ms / 1000)}s)`; renderIcons(b); }
      });
    }
  } catch (e) {
    toast(e?.message?.includes('Permission') || e?.name === 'NotAllowedError'
      ? 'Microphone permission is needed for voice moments — enable it in your browser settings.'
      : e.message, 'error', 4600);
  }
}
let m_current = null;

function paintAudience(m) {
  const box = $('#momAudience', m.el);
  if (!box) return;
  const vis = state.me?.settings?.profileVisibility || 'everyone';
  const opts = [
    ['friends', 'My friends', 'All accepted friends'],
    ['close', 'Close Circle', 'People you picked as closest'],
    ['selected', 'Selected people', 'Choose specific friends'],
    ['hide', 'Hide from…', 'All friends except a few'],
    ...(vis === 'everyone' ? [['everyone', 'Everyone', 'Anyone on GeeChat']] : []),
  ];
  box.innerHTML = opts.map(([mode, label, sub]) => `
    <button class="item" data-aud="${mode}">
      <span class="notif-ico">${icon(mode === 'everyone' ? 'globe' : mode === 'close' ? 'heart-handshake' : mode === 'selected' ? 'list-checks' : mode === 'hide' ? 'eye-off' : 'users')}</span>
      <span class="item-body"><span class="item-name">${label}</span><span class="item-preview">${sub}</span></span>
      ${draft.audience.mode === mode ? `<span class="member-role">${icon('check')}</span>` : ''}
    </button>`).join('');
  renderIcons(box);
  $$('[data-aud]', box).forEach(b => b.onclick = () => {
    const mode = b.dataset.aud;
    if (mode === 'selected' || mode === 'hide') pickUids(mode, m);
    else { draft.audience = { mode, uids: [] }; paintAudience(m); }
  });
}

function pickUids(mode, m) {
  const friends = state.friends || [];
  if (!friends.length) { toast('Add friends first to use this audience', 'info'); return; }
  const picked = new Set(draft.audience.uids || []);
  const pm = openModal({
    title: mode === 'selected' ? 'Selected people' : 'Hide from…',
    body: `<div style="max-height:46vh;overflow-y:auto;display:grid;gap:2px">
      ${friends.map(f => `
        <button class="item" data-pick="${esc(f.uid)}">
          ${avatarHTML(f, 'sm')}
          <span class="item-body"><span class="item-name">${esc(f.displayName)}</span><span class="item-preview">@${esc(f.username)}</span></span>
          ${picked.has(f.uid) ? `<span class="member-role">${icon('check')}</span>` : ''}
        </button>`).join('')}
    </div>`,
    foot: `<button class="btn btn-primary btn-sm" data-done>Done</button>`,
  });
  renderIcons(pm.el);
  $$('[data-pick]', pm.el).forEach(b => b.onclick = () => {
    const uid = b.dataset.pick;
    picked.has(uid) ? picked.delete(uid) : picked.add(uid);
    b.querySelector('.member-role')?.remove();
    if (picked.has(uid)) b.insertAdjacentHTML('beforeend', `<span class="member-role">${icon('check')}</span>`);
    renderIcons(b);
  });
  $('[data-done]', pm.el).onclick = () => {
    draft.audience = { mode, uids: [...picked] };
    pm.close();
    paintAudience(m);
  };
}

async function publishMoment(m) {
  const btn = $('[data-publish]', m.el);
  if (btn.disabled) return;
  if (!draft.items.length) { toast('Add a photo, video, GIF, voice note or text first', 'error'); return; }
  if ((draft.uploads || []).length) { toast('Hold on — your files are still uploading', 'info'); return; }
  const items = draft.items.filter(it => !(it.type === 'text' && !it.text.trim()) && !(it.type === 'audio' && !it.url));
  if (!items.length) { toast('Your moment is empty — add some content', 'error'); return; }
  if (draft.audience.mode === 'selected' && !draft.audience.uids.length) { toast('Pick at least one person', 'error'); return; }
  btn.disabled = true;
  btn.dataset.label = btn.innerHTML;
  btn.innerHTML = `<span class="spinner"></span><span>Publishing…</span>`;
  try {
    const clean = items.map(it => ({ ...it, recording: undefined }));
    const id = await createMoment({ items: clean, audience: draft.audience, mutedReplies: !draft.allowReplies });
    const mentions = extractMentions(clean.map(i => `${i.caption || ''} ${i.text || ''}`).join(' '));
    if (mentions.length) notifyMentions(mentions, { momentId: id, by: state.user.uid }).catch(() => { });
    m.close();
    toast('Moment published — visible for 24 hours', 'success');
    markSeen([id]);
  } catch (e) {
    toast(e.message, 'error');
    btn.disabled = false;
    btn.innerHTML = btn.dataset.label;
    renderIcons(btn);
  }
}

/* ═══════════════ VIEWER ═══════════════ */
let viewer = null;

function openViewer(uid, onlyId = null) {
  const g = grouped().find(x => x.uid === uid) ||
    { uid: state.user.uid, name: state.me.displayName, photo: state.me.photoURL, username: state.me.username, moments: mine.filter(m => !momentLive(m)) };
  let list = g.moments;
  if (onlyId) list = list.filter(m => m.id === onlyId);
  if (!list.length) return;
  closeViewer();
  const root = document.createElement('div');
  root.className = 'mom-viewer';
  document.body.appendChild(root);
  viewer = { root, g, list, mi: 0, ii: 0, timer: null, paused: false, progressRAF: null, started: 0, elapsed: 0 };
  markSeen(list.map(m => m.id));
  if (g.uid !== state.user.uid) addMomentView(list[0]).catch(() => { });
  mountViewer();
}

function closeViewer() {
  if (!viewer) return;
  stopProgress();
  viewer.root.remove();
  viewer = null;
}

function stopProgress() {
  clearTimeout(viewer?.timer);
  cancelAnimationFrame(viewer?.progressRAF);
}

function mountViewer() {
  const v = viewer;
  const m = v.list[v.mi];
  const item = m.items[v.ii];
  const groups = grouped();
  const gIdx = Math.max(0, groups.findIndex(x => x.uid === v.g.uid));
  v.root.innerHTML = `
    <div class="mv-head">
      <div class="mv-progress">${m.items.map((_, i) => `<span class="mv-seg ${i < v.ii ? 'done' : ''}"><i></i></span>`).join('')}</div>
      <div class="mv-user">
        ${avatarHTML({ displayName: v.g.name, photoURL: v.g.photo, username: v.g.username }, 'xs')}
        <b>${esc(v.g.name)}</b>
        <small>${m.createdAt?.toMillis ? timeAgoShort(m.createdAt.toMillis()) : 'now'}</small>
      </div>
      <div class="mv-actions">
        ${v.g.uid === state.user.uid
      ? `<button class="mv-btn" data-mv-views title="Who viewed">${icon('eye')}</button>
           <button class="mv-btn" data-mv-del title="Delete moment">${icon('trash-2')}</button>`
      : `<button class="mv-btn" data-mv-mute title="Mute moments">${icon('bell-off')}</button>
           <button class="mv-btn" data-mv-report title="Report">${icon('flag')}</button>`}
        <button class="mv-btn" data-mv-close title="Close">${icon('x')}</button>
      </div>
    </div>
    <div class="mv-stage">
      ${renderItem(item, m)}
    </div>
    <div class="mv-zones">
      <button class="mv-zone" data-z="prev" aria-label="Previous"></button>
      <button class="mv-zone" data-z="next" aria-label="Next"></button>
    </div>
    <div class="mv-foot">
      ${m.uid === state.user.uid
      ? `<span class="mv-meta">${icon('eye')} ${m.viewCount || 0} views</span>
           <button class="mv-btn" data-mv-archive>${m.archived ? icon('archive-restore') : icon('archive')} ${m.archived ? 'Unarchive' : 'Archive'}</button>
           <button class="mv-btn" data-mv-aud>${icon('users')} Audience</button>`
      : `<div class="mv-react">${MOMENT_REACTIONS.map(e => `<button data-react="${e}">${e}</button>`).join('')}</div>
           ${m.allowReplies ? `<button class="mv-reply" data-mv-reply>${icon('message-circle')} Reply</button>` : ''}`}
    </div>`;
  renderIcons(v.root);

  const active = $$('.mv-seg', v.root)[v.ii];
  bindItemPlayback(item, m);
  startProgress(active?.querySelector('i'), item);

  /* tap zones + hold-to-pause + swipe */
  let holdT = null, x0 = null, y0 = null;
  v.root.addEventListener('touchstart', e => {
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
    holdT = setTimeout(() => { v.paused = true; stopProgress(); }, 350);
  }, { passive: true });
  v.root.addEventListener('touchend', e => {
    clearTimeout(holdT);
    if (v.paused) { v.paused = false; resumeProgress(item); return; }
    const dx = Math.abs(e.changedTouches[0].clientX - x0);
    const dy = Math.abs(e.changedTouches[0].clientY - y0);
    if (dx > 60 && dy < 40) { (e.changedTouches[0].clientX < x0 ? nextUser(true) : nextUser(false)); return; }
  }, { passive: true });
  v.root.onpointerdown = e => {
    if (e.pointerType === 'touch') return;
    /* desktop: pause preview while pressing, resume on release is handled
       by the explicit progress timers */
  };
  $$('[data-z]', v.root).forEach(b => b.onclick = () => b.dataset.z === 'next' ? nextItem() : prevItem());
  v.root.onwheel = e => { if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) (e.deltaX > 0 ? nextUser(true) : nextUser(false)); };

  $('[data-mv-close]', v.root).onclick = closeViewer;
  $('[data-mv-del]', v.root)?.addEventListener('click', async () => {
    if (await confirmDialog({ title: 'Delete moment', message: 'Delete this moment now?', okLabel: 'Delete', danger: true })) {
      deleteMoment(m).catch(e => toast(e.message, 'error'));
      v.list.splice(v.mi, 1);
      if (!v.list.length) return closeViewer();
      v.mi = Math.min(v.mi, v.list.length - 1); v.ii = 0;
      mountViewer();
    }
  });
  $('[data-mv-archive]', v.root)?.addEventListener('click', () => {
    setMomentArchived(m, !m.archived).then(() => { toast(m.archived ? 'Moment restored' : 'Moment archived', 'success', 1500); closeViewer(); });
  });
  $('[data-mv-aud]', v.root)?.addEventListener('click', () => changeAudience(m));
  $('[data-mv-views]', v.root)?.addEventListener('click', () => showViewers(m));
  $('[data-mv-mute]', v.root)?.addEventListener('click', () => {
    setMomentMuted(v.g.uid, !mutedUsers.has(v.g.uid)).then(() => {
      mutedUsers.has(v.g.uid) ? mutedUsers.delete(v.g.uid) : mutedUsers.add(v.g.uid);
      toast(mutedUsers.has(v.g.uid) ? `Muted ${v.g.name}'s moments` : `Unmuted ${v.g.name}`, 'success', 1800);
      closeViewer();
    });
  });
  $('[data-mv-report]', v.root)?.addEventListener('click', async () => {
    const { reportTarget } = await import('./database.js');
    await reportTarget({ targetType: 'moment', targetId: m.id, reason: 'Reported moment' });
    toast('Report submitted — thank you', 'success');
  });
  $$('[data-react]', v.root).forEach(b => b.onclick = () => {
    toggleMomentReaction(m, b.dataset.react).catch(e => toast(e.message, 'error'));
    b.classList.add('pop');
    setTimeout(() => b.classList.remove('pop'), 450);
  });
  $('[data-mv-reply]', v.root)?.addEventListener('click', () => replyToMoment(m));
}

function renderItem(it, m) {
  const style = `style="filter:${esc(it.filter || 'none')}"`;
  if (it.type === 'image') return `<img src="${esc(it.url)}" ${style} alt="moment"/>`;
  if (it.type === 'gif') return `<img src="${esc(it.url)}" ${style} alt="GIF"/>`;
  if (it.type === 'video') return `<video src="${esc(it.url)}" playsinline autoplay muted ${style} data-mvvideo></video>`;
  if (it.type === 'audio') return `<div class="mv-audio"><audio src="${esc(it.url)}" autoplay data-mvaudio controls></audio><div class="mv-audio-ico">${icon('mic')}</div></div>`;
  return `<div class="mv-text" style="background:linear-gradient(135deg,${esc(it.bg)})">
      <span style="font-family:${esc(it.font)};color:${esc(it.color)}">${esc(it.text)}</span>
    </div>`;
}

function overlayHtml(it) {
  return (it.overlays || []).map(o =>
    `<span class="mom-overlay ${esc(o.pos)}" style="color:${esc(o.color)};background:${esc(o.bg)};font-family:${esc(o.font)}">${esc(o.text)}</span>`).join('');
}

function bindItemPlayback(item, m) {
  const stage = $('.mv-stage', viewer.root);
  stage.insertAdjacentHTML('beforeend', overlayHtml(item) + (item.caption ? `<div class="mv-caption">${esc(item.caption)}</div>` : ''));
  const vid = $('video', stage);
  if (vid) {
    vid.onloadedmetadata = () => { item._dur = (vid.duration || 10) * 1000; };
    vid.onended = () => nextItem();
  }
  const aud = $('audio', stage);
  if (aud) aud.onended = () => nextItem();
}

function itemDuration(item, m) {
  if (item.type === 'video') return item._dur || item.mediaDuration || 10000;
  if (item.type === 'audio') return item.durationMs || 8000;
  return item.durationMs || 5000;
}

function startProgress(barEl, item) {
  const v = viewer;
  v.started = Date.now();
  v.elapsed = 0;
  const dur = itemDuration(item, v.list[v.mi]);
  const tick = () => {
    if (!viewer || v.paused) return;
    const p = Math.min(1, (Date.now() - v.started) / dur);
    if (barEl) barEl.style.width = `${p * 100}%`;
    if (p >= 1) return nextItem();
    v.progressRAF = requestAnimationFrame(tick);
  };
  v.progressRAF = requestAnimationFrame(tick);
  v.timer = setTimeout(() => nextItem(), dur + 80);
}

function resumeProgress(item) {
  const v = viewer;
  const dur = itemDuration(item, v.list[v.mi]);
  const spent = Date.now() - v.started;
  const remain = Math.max(200, dur - spent);
  v.timer = setTimeout(() => nextItem(), remain);
  const barEl = $$('.mv-seg', v.root)[v.ii]?.querySelector('i');
  const tick = () => {
    if (!viewer || v.paused) return;
    const p = Math.min(1, (Date.now() - v.started) / dur);
    if (barEl) barEl.style.width = `${p * 100}%`;
    if (p >= 1) return nextItem();
    v.progressRAF = requestAnimationFrame(tick);
  };
  v.progressRAF = requestAnimationFrame(tick);
}

function nextItem() {
  const v = viewer;
  if (!v) return;
  stopProgress();
  const m = v.list[v.mi];
  if (v.ii < m.items.length - 1) {
    v.ii++;
    if (v.g.uid !== state.user.uid && v.ii === 0) addMomentView(m).catch(() => { });
    return mountViewer();
  }
  nextUser(true);
}

function prevItem() {
  const v = viewer;
  if (!v) return;
  stopProgress();
  if (v.ii > 0) { v.ii--; return mountViewer(); }
  nextUser(false);
}

function nextUser(forward) {
  const v = viewer;
  const groups = grouped();
  const idx = groups.findIndex(x => x.uid === v.g.uid);
  const ni = idx + (forward ? 1 : -1);
  if (ni < 0 || ni >= groups.length) { return forward ? closeViewer() : (v.ii = 0, mountViewer()); }
  v.g = groups[ni];
  v.list = v.g.moments;
  v.mi = 0; v.ii = 0;
  if (forward && v.g.uid !== state.user.uid) addMomentView(v.list[0]).catch(() => { });
  mountViewer();
}

/* ── viewer dialogs ────────────────────────────────────────────────── */
function showViewers(m) {
  const mv = openModal({
    title: 'Who viewed',
    body: `<div id="mvList" style="max-height:52vh;overflow-y:auto;display:grid;gap:2px">${icon('loader')}</div>`,
  });
  renderIcons(mv.el);
  const un = watchMomentViews(m.id, rows => {
    const box = $('#mvList', mv.el);
    box.innerHTML = rows.length ? rows.map(r => `
      <div class="member-row">${avatarHTML(r, 'sm')}
        <div class="grow"><div style="font-weight:600;font-size:14px">${esc(r.displayName)}</div>
        <div style="font-size:12px;color:var(--text-2)">@${esc(r.username || '')}</div></div>
        <small class="muted">${r.viewedAt?.toMillis ? timeAgoShort(r.viewedAt.toMillis()) : ''}</small>
      </div>`).join('')
      : `<p class="muted" style="padding:14px;font-size:13.5px">No views yet.</p>`;
    renderIcons(box);
  });
  mv.el.addEventListener('remove', () => { try { un(); } catch { /* */ } });
  const obs = new MutationObserver(() => {
    if (!document.body.contains(mv.el)) { try { un(); } catch { /* */ } obs.disconnect(); }
  });
  obs.observe(document.body, { childList: true, subtree: false });
}

async function replyToMoment(m) {
  const text = await promptReply(m);
  if (!text) return;
  const convId = dmId(state.user.uid, m.uid);
  try {
    await openDm(m.uid);
    const first = m.items[0];
    const attachable = first && (first.type === 'image' || first.type === 'gif') && first.thumb;
    await sendMessage(convId, attachable
      ? { type: 'image', text: `↗️ Moment reply: ${text}`, mediaURL: first.thumb }
      : { type: 'text', text: `↗️ Moment reply — ${previewLabel(m)}: ${text}` });
    closeViewer();
    toast('Reply sent', 'success', 1800);
    bus.emit('nav:go', 'chats');
    window.app?.openConversation({ id: convId, type: 'dm', participants: [state.user.uid, m.uid], peerUid: m.uid, peerName: m.displayName, peerPhoto: m.photoURL, peerUsername: m.username });
  } catch (e) { toast(e.message, 'error'); }
}

function promptReply(m) {
  return new Promise(resolve => {
    let done = false;
    const mm = openModal({
      title: `Reply to ${m.displayName}`,
      body: `<div class="moment-text-prev sm" style="background:${esc(m.items[0]?.bg || 'linear-gradient(135deg,#7C3AED,#A855F7)')};margin-bottom:10px">${esc(previewLabel(m))}</div>
        <textarea id="mvReplyText" rows="3" placeholder="Send a reply along with the moment…" style="width:100%;border:1px solid var(--border);border-radius:12px;padding:12px;background:var(--surface-2);outline:0;font:inherit"></textarea>`,
      foot: `<button class="btn btn-secondary btn-sm" data-no>Cancel</button><button class="btn btn-primary btn-sm" data-yes>Send</button>`,
      onClose: () => { if (!done) resolve(null); },
    });
    $('[data-no]', mm.el).onclick = () => { done = true; resolve(null); mm.close(); };
    $('[data-yes]', mm.el).onclick = () => { done = true; resolve($('#mvReplyText', mm.el).value.trim() || null); mm.close(); };
  });
}

async function changeAudience(m) {
  const modes = [
    ['everyone', 'Everyone', 'globe'],
    ['friends', 'My friends', 'users'],
    ['close', 'Close Circle', 'heart-handshake'],
    ['selected', 'Selected people', 'list-checks'],
    ['hide', 'Hide from…', 'eye-off'],
  ];
  const mm = openModal({
    title: 'Moment audience',
    body: `<div style="display:grid;gap:2px">
      ${modes.map(([mode, label, ico]) => `
        <button class="item" data-chaud="${mode}">
          <span class="notif-ico">${icon(ico)}</span>
          <span class="item-body"><span class="item-name">${label}</span></span>
          ${(m.audience?.mode || 'friends') === mode ? `<span class="member-role">${icon('check')}</span>` : ''}
        </button>`).join('')}
    </div>`,
  });
  renderIcons(mm.el);
  $$('[data-chaud]', mm.el).forEach(b => b.onclick = () => {
    const mode = b.dataset.chaud;
    if (mode === 'selected' || mode === 'hide') { mm.close(); pickAudienceUids(m, mode); }
    else {
      updateMomentAudience(m, { mode, uids: [] }).then(() => { toast('Audience updated', 'success', 1500); mm.close(); })
        .catch(e => toast(e.message, 'error'));
    }
  });
}

function pickAudienceUids(m, mode) {
  const friends = state.friends || [];
  const picked = new Set(m.audience?.uids || []);
  const mm = openModal({
    title: mode === 'selected' ? 'Selected people' : 'Hide from…',
    body: `<div style="max-height:46vh;overflow-y:auto;display:grid;gap:2px">
      ${friends.map(f => `
        <button class="item" data-pu="${esc(f.uid)}">
          ${avatarHTML(f, 'sm')}
          <span class="item-body"><span class="item-name">${esc(f.displayName)}</span></span>
          ${picked.has(f.uid) ? `<span class="member-role">${icon('check')}</span>` : ''}
        </button>`).join('')}
    </div>`,
    foot: `<button class="btn btn-primary btn-sm" data-done>Save audience</button>`,
  });
  renderIcons(mm.el);
  $$('[data-pu]', mm.el).forEach(b => b.onclick = () => {
    const uid = b.dataset.pu;
    picked.has(uid) ? picked.delete(uid) : picked.add(uid);
    b.querySelector('.member-role')?.remove();
    if (picked.has(uid)) b.insertAdjacentHTML('beforeend', `<span class="member-role">${icon('check')}</span>`);
    renderIcons(b);
  });
  $('[data-done]', mm.el).onclick = () => {
    updateMomentAudience(m, { mode, uids: [...picked] })
      .then(() => { toast('Audience updated', 'success', 1500); mm.close(); })
      .catch(e => toast(e.message, 'error'));
  };
}

/* ── highlights ────────────────────────────────────────────────────── */
function addToHighlight(m) {
  const hm = openModal({
    title: 'Add to Highlights',
    body: `
      <div class="mom-hl-pick" style="margin-bottom:12px">
        ${(m.items || []).map(it => `
          <label class="mom-hl-item">
            <input type="checkbox" data-hli="${esc(it.url)}" checked hidden/>
            ${it.thumb ? `<img src="${esc(imgThumb(it.thumb, 200))}"/>` : `<span class="moment-text-prev" style="background:${esc(it.bg || '#7C3AED')}">${esc((it.text || '').slice(0, 24))}</span>`}
          </label>`).join('') || '<p class="muted">This moment has no items.</p>'}
      </div>
      <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('star')}</span>
        <input id="hlTitle" placeholder="Highlight name (e.g. Travel 2026)" maxlength="40"/></label>
      <div class="seg" id="hlVis">
        <button data-v="friends" class="active">${icon('users')} Friends</button>
        <button data-v="everyone">${icon('globe')} Everyone</button>
      </div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-no>Cancel</button>
           <button class="btn btn-primary btn-sm" data-create>Create highlight</button>`,
  });
  renderIcons(hm.el);
  let vis = 'friends';
  $$('#hlVis button', hm.el).forEach(b => b.onclick = () => {
    vis = b.dataset.v;
    $$('#hlVis button', hm.el).forEach(x => x.classList.toggle('active', x === b));
  });
  $('[data-no]', hm.el).onclick = hm.close;
  $('[data-create]', hm.el).onclick = async () => {
    const picked = $$('[data-hli]:checked', hm.el).map(cb => {
      const it = m.items.find(x => x.url === cb.dataset.hli);
      return it ? { url: it.url, thumb: it.thumb || '', text: it.text || '', bg: it.bg || '', type: it.type } : null;
    }).filter(Boolean);
    if (!picked.length) { toast('Select at least one item', 'error'); return; }
    try {
      await createHighlight({ title: $('#hlTitle', hm.el).value, items: picked, visibility: vis, coverUrl: picked[0].thumb || '' });
      hm.close();
      toast('Highlight created — it now lives on your profile', 'success');
    } catch (e) { toast(e.message, 'error'); }
  };
}

/* full-screen highlight viewer; also used by the Highlights feed
   (`author` supplies the real creator for other people's highlights) */
export function openHighlight(h, author = null) {
  const root = document.createElement('div');
  root.className = 'mom-viewer';
  let i = 0;
  const show = () => {
    const it = h.items[i];
    if (!it) return root.remove();
    root.innerHTML = `
      <div class="mv-head">
        <div class="mv-progress">${h.items.map((_, x) => `<span class="mv-seg ${x < i ? 'done' : ''}"><i></i></span>`).join('')}</div>
        <div class="mv-user">${avatarHTML({ displayName: author?.displayName || h.displayName || state.me.displayName, photoURL: author?.photoURL || h.photoURL || state.me.photoURL, username: author?.username || h.username }, 'xs')}<b>${esc(h.title)}</b><small>Highlight</small></div>
        <div class="mv-actions">
          ${h.uid === state.user.uid ? `<button class="mv-btn" data-hrem title="Remove from highlight">${icon('trash-2')}</button>` : ''}
          <button class="mv-btn" data-hclose>${icon('x')}</button>
        </div>
      </div>
      <div class="mv-stage">
        ${it.type === 'video' ? `<video src="${esc(it.url)}" controls autoplay playsinline style="filter:${esc(it.filter || 'none')}"></video>`
      : it.type === 'audio' ? `<div class="mv-audio"><audio src="${esc(it.url)}" controls autoplay></audio><div class="mv-audio-ico">${icon('mic')}</div></div>`
        : `<img src="${esc(it.url || '')}" style="filter:${esc(it.filter || 'none')}"/>`}
        ${(it.text && !it.url) ? `<div class="mv-text" style="background:linear-gradient(135deg,${esc(it.bg)})"><span style="font-family:${esc(it.font || 'Inter')};color:${esc(it.color || '#fff')}">${esc(it.text)}</span></div>` : ''}
        ${overlayHtml(it)}
      </div>
      <div class="mv-foot"><button class="mv-btn" data-hclose2>${icon('x')} Close</button></div>`;
    renderIcons(root);
    $('[data-hclose]', root).onclick = () => root.remove();
    $('[data-hclose2]', root).onclick = () => root.remove();
    $('[data-hrem]', root)?.addEventListener('click', () => {
      const items = h.items.filter(x => x !== it);
      updateHighlight(h.id, { items }).then(() => {
        if (!items.length) { root.remove(); toast('Highlight is empty and was removed', 'info'); deleteHighlight(h.id); }
        else { i = 0; show(); }
      });
    });
    root.onclick = e => {
      if (e.target.closest('button, video, audio')) return;
      i = (i + 1) % h.items.length;
      show();
    };
  };
  document.body.appendChild(root);
  show();
}

/* Close Circle manager (settings + profile entry point) */
export function openCloseCircleManager() {
  const friends = state.friends || [];
  const picked = new Set(state.me?.closeCircle || []);
  const mm = openModal({
    title: 'Close Circle',
    body: `<p class="muted" style="font-size:13px;margin:0 0 10px">People in your Close Circle can see moments you share only with it.</p>
      <div style="max-height:46vh;overflow-y:auto;display:grid;gap:2px">
      ${friends.length ? friends.map(f => `
        <button class="item" data-cc="${esc(f.uid)}">
          ${avatarHTML(f, 'sm')}
          <span class="item-body"><span class="item-name">${esc(f.displayName)}</span><span class="item-preview">@${esc(f.username)}</span></span>
          ${picked.has(f.uid) ? `<span class="member-role">${icon('check')}</span>` : ''}
        </button>`).join('') : '<p class="muted" style="padding:10px;font-size:13.5px">Add friends first.</p>'}
      </div>`,
    foot: `<button class="btn btn-primary btn-sm" data-done>Save</button>`,
  });
  renderIcons(mm.el);
  $$('[data-cc]', mm.el).forEach(b => b.onclick = () => {
    const uid = b.dataset.cc;
    picked.has(uid) ? picked.delete(uid) : picked.add(uid);
    b.querySelector('.member-role')?.remove();
    if (picked.has(uid)) b.insertAdjacentHTML('beforeend', `<span class="member-role">${icon('check')}</span>`);
    renderIcons(b);
  });
  $('[data-done]', mm.el).onclick = async () => {
    const { setCloseCircle: setCC } = await import('./social.js');
    for (const uid of friends.map(f => f.uid)) {
      const want = picked.has(uid);
      const had = (state.me?.closeCircle || []).includes(uid);
      if (want !== had) await setCC(uid, want).catch(() => { });
    }
    state.me.closeCircle = [...picked];
    toast('Close Circle updated', 'success', 1600);
    mm.close();
  };
}

/* strip used by the home dashboard (tap target → viewer) */
export function stripHTML() {
  const groups = grouped();
  const seenSet = seen();
  const grad = ['#16A34A,#4ADE80', '#0EA5E9,#38BDF8', '#7C3AED,#A855F7', '#EC4899,#F472B6', '#F59E0B,#FBBF24'];
  return `<div class="moments-strip scroll-x">
    <button class="mom-ring me" data-strip-add aria-label="Add a moment">
      <span class="mom-ring-av">${avatarHTML({ displayName: state.me?.displayName, photoURL: state.me?.photoURL, username: state.me?.username }, '')}</span>
      <span class="mom-add-badge">${icon('plus')}</span>
      <small>My Moment</small>
    </button>
    ${groups.filter(g => g.uid !== state.user.uid).map((g, i) => {
    const unseen = g.moments.some(m => !seenSet.has(m.id));
    return `<button class="mom-ring ${unseen ? 'unseen' : 'seen'}" data-strip="${esc(g.uid)}" style="--ring:linear-gradient(135deg,${grad[i % grad.length]})">
        <span class="mom-ring-av">${avatarHTML({ displayName: g.name, photoURL: g.photo, username: g.username }, '')}</span>
        <small>${esc((g.name || '').split(' ')[0])}</small>
      </button>`;
  }).join('')}
    ${!groups.filter(g => g.uid !== state.user.uid).length ? `<span class="mom-strip-hint">Moments from your friends will appear here</span>` : ''}
  </div>`;
}

export function bindStrip(root) {
  $('[data-strip-add]', root)?.addEventListener('click', openComposer);
  $$('[data-strip]', root).forEach(b => b.onclick = () => openViewer(b.dataset.strip));
}

/* DQ → moment sharing + featured recognition sharing */
export async function shareToMoment({ title, text, badge }) {
  const bg = bgGradients()[0];
  try {
    await createMoment({
      items: [{ type: 'text', text: `${badge ? badge + '\n' : ''}${title ? title + '\n\n' : ''}${text}`.slice(0, 280), bg, font: 'Inter', color: '#FFFFFF', durationMs: 6500 }],
      audience: { mode: 'friends', uids: [] },
    });
    toast('Shared to your Moments!', 'success');
  } catch (e) { toast(e.message, 'error'); }
}
