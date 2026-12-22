/* GeeChat — profile.js
   Own profile: view + edit (photo, name, bio), featured Daily Question
   answer recognition, Moments Highlights and Close Circle management. */

import { state, bus } from './store.js';
import { saveProfile } from './database.js';
import { uploadImageFile, imgThumb } from './media.js';
import { watchMyHighlights } from './social.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, toast, fmtDate, openModal,
} from './ui.js';

let hlUnsub = null;
let highlights = [];

export function render() {
  const me = state.me || {};
  const mid = $('#midPanel');
  const ws = $('#workspace');
  hlUnsub?.();
  hlUnsub = watchMyHighlights(rows => { highlights = rows; paintHighlights(ws); paintHighlightsMid(mid); });

  mid.innerHTML = `
    <div class="mid-head">
      <div class="mid-topline"><h2 class="mid-title">Profile</h2></div>
      <div class="card" style="margin:4px 0 0;text-align:center">
        <div style="display:grid;justify-items:center;gap:10px">
          <span data-my-avatar>${avatarHTML(me, '')}</span>
          <b style="font-size:16px">${esc(me.displayName || '')}</b>
          <span class="uname" style="color:var(--primary);font-weight:600;font-size:13.5px">@${esc(me.username || '')}</span>
          ${me.bio ? `<p class="muted" style="font-size:13px;margin:0;max-width:26ch">${esc(me.bio)}</p>` : ''}
          ${featuredBadge(me)}
        </div>
        <div class="stat-row" style="justify-content:center;margin-top:16px">
          <div class="stat"><b>${state.friends.length}</b><span>Friends</span></div>
          <div class="stat"><b>${state.groups.length}</b><span>Groups</span></div>
          <div class="stat"><b>${(me.closeCircle || []).length}</b><span>Close Circle</span></div>
        </div>
        <button class="btn btn-primary btn-sm" data-edit-profile style="margin-top:16px">${icon('pen-line')} Edit profile</button>
      </div>
    </div>
    <div class="list-scroll" style="padding-top:10px">
      <div data-hl-mid></div>
      <div class="card">
        <h3>${icon('info')} Account</h3>
        <div class="setting-row"><div class="setting-label"><b>Username</b></div><span class="muted">@${esc(me.username || '')}</span></div>
        <div class="setting-row"><div class="setting-label"><b>Member since</b></div><span class="muted">${fmtDate(me.createdAt)}</span></div>
        <div class="setting-row"><div class="setting-label"><b>Status</b></div><span class="muted">${me.online ? 'Online' : 'Offline'}</span></div>
      </div>
      <button class="btn btn-secondary btn-sm" data-goto-settings style="width:100%">${icon('settings')} Privacy &amp; settings</button>
    </div>`;
  renderIcons(mid);
  $('[data-edit-profile]', mid).onclick = editDialog;
  $('[data-goto-settings]', mid).onclick = () => bus.emit('nav:go', 'settings');
  paintHighlightsMid(mid);

  ws.classList.add('deco');
  ws.innerHTML = `
    <div class="page-wrap scroll-y"><div class="page-narrow">
      <div class="card">
        <div class="profile-hero">
          <span data-hero-avatar>${avatarHTML(me, '')}</span>
          <div class="profile-id grow">
            <h2>${esc(me.displayName || '')}</h2>
            <div class="uname">@${esc(me.username || '')}</div>
            ${me.bio ? `<div class="bio">${esc(me.bio)}</div>` : '<div class="bio muted">No bio yet — tell people a little about yourself.</div>'}
            ${featuredBadge(me)}
          </div>
        </div>
      </div>
      <div class="card" data-hl-ws></div>
      <div class="card">
        <h3>${icon('heart-handshake')} Close Circle</h3>
        <p class="muted" style="font-size:13.5px;margin:0 0 12px">People who can see Moments you share only with your Close Circle.</p>
        <button class="btn btn-secondary btn-sm" data-manage-cc>${icon('users')} Manage Close Circle (${(me.closeCircle || []).length})</button>
      </div>
      <div class="card">
        <h3>${icon('pen-line')} Edit profile</h3>
        <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('user')}</span>
          <input id="pfName" value="${esc(me.displayName || '')}" maxlength="40" placeholder="Display name"/></label>
        <label class="field" style="background:var(--surface);align-items:flex-start">
          <span class="field-ico" style="margin-top:12px">${icon('book-open')}</span>
          <textarea id="pfBio" rows="3" maxlength="160" placeholder="Short bio" style="flex:1;background:none;border:0;outline:0;padding:12px 14px 12px 0;resize:none"></textarea></label>
        <div style="display:flex;gap:10px;justify-content:flex-end">
          <button class="btn btn-primary btn-sm" data-save-profile>Save changes</button>
        </div>
      </div>
      <div class="card">
        <h3>${icon('image')} Profile photo</h3>
        <p class="muted" style="font-size:13.5px;margin:0 0 12px">Choose a new picture — square images look best.</p>
        <label class="btn btn-secondary btn-sm" style="cursor:pointer">
          ${icon('camera')} Change photo<input type="file" id="pfPhoto" accept="image/*" hidden/>
        </label>
      </div>
      ${gamingCard()}
    </div></div>`;
  renderIcons(ws);
  paintHighlights(ws);
  $('#pfBio', ws).value = me.bio || '';
  $('[data-save-profile]', ws).onclick = saveFromForm;
  $('#pfPhoto', ws).addEventListener('change', onPhotoPicked);
  $('[data-goto-games]', ws)?.addEventListener('click', () => bus.emit('nav:go', 'games'));
  $('[data-manage-cc]', ws)?.addEventListener('click', () => import('./moments.js').then(m => m.openCloseCircleManager()));
}

/* featured Daily Question answer — written by the admin only (rules) */
function featuredBadge(me) {
  const fa = me.featuredAnswer;
  if (!fa) return '';
  return `<div class="feat-answer-badge">
    <span>${icon('award')}</span>
    <span><b>Featured answer</b><small>“${esc(String(fa.text || '').slice(0, 60))}${(fa.text || '').length > 60 ? '…' : ''}”</small></span>
  </div>`;
}

function highlightsHTML(editable) {
  return highlights.length ? `<div class="hl-rail">
    ${highlights.map(h => `
      <button class="hl-circle" data-hl="${esc(h.id)}" title="${esc(h.title)}">
        ${h.coverUrl ? `<img src="${esc(imgThumb(h.coverUrl, 160))}" alt=""/>`
      : `<span class="hl-ico">${icon('star')}</span>`}
        <small>${esc(h.title)}</small>
      </button>`).join('')}
    </div>` : `<p class="muted" style="font-size:13px;margin:0">${editable ? 'No Highlights yet — keep favourite Moments here from the Moments → Archive tab.' : 'No Highlights yet.'}</p>`;
}

function paintHighlightsMid(mid) {
  const el = $('[data-hl-mid]', mid);
  if (!el) return;
  el.innerHTML = `<div class="card"><h3>${icon('star')} Highlights</h3>${highlightsHTML(true)}</div>`;
  renderIcons(el);
  bindHighlights(el);
}

function paintHighlights(ws) {
  const el = $('[data-hl-ws]', ws);
  if (!el) return;
  el.innerHTML = `<h3>${icon('star')} Moments Highlights</h3>
    <p class="muted" style="font-size:13px;margin:0 0 10px">Permanent collections built from your archived Moments. Shown on your profile per their visibility.</p>
    ${highlightsHTML(true)}`;
  renderIcons(el);
  bindHighlights(el);
}

function bindHighlights(root) {
  $$('[data-hl]', root).forEach(b => b.onclick = () => {
    import('./moments.js').then(() => {
      bus.emit('nav:go', 'moments');
      import('./moments.js').then(m => m.render());
    });
  });
}

export function teardownProfile() {
  try { hlUnsub?.(); } catch { /* */ }
  hlUnsub = null;
}

/* gaming profile: lifetime stats + recent matches (all derived from real
   match records — never hand-editable) */
function gamingCard() {
  const s = state.me?.stats;
  if (!s || !s.played) {
    return `<div class="card">
      <h3>${icon('gamepad-2')} Gaming</h3>
      <p class="muted" style="font-size:13.5px;margin:0 0 12px">No matches yet — your wins, streaks and win rate will appear here as you play.</p>
      <button class="btn btn-primary btn-sm" data-goto-games>${icon('gamepad-2')} Open GeeChat Games</button>
    </div>`;
  }
  return `<div class="card">
    <h3>${icon('gamepad-2')} Gaming</h3>
    <div class="stat-row">
      <div class="stat"><b>${s.played}</b><span>Games</span></div>
      <div class="stat"><b>${s.wins}</b><span>Wins</span></div>
      <div class="stat"><b>${s.losses}</b><span>Losses</span></div>
      <div class="stat"><b>${s.winRate}%</b><span>Win rate</span></div>
      <div class="stat"><b>${s.streak}</b><span>Streak</span></div>
      <div class="stat"><b>${s.bestStreak}</b><span>Best streak</span></div>
    </div>
    ${s.favourite ? `<p class="muted" style="font-size:13px;margin:6px 0 12px">Favourite game: ${esc(s.favourite)}</p>` : ''}
    <button class="btn btn-primary btn-sm" data-goto-games>${icon('gamepad-2')} Open GeeChat Games</button>
  </div>`;
}

function refreshAvatars() {
  const me = state.me || {};
  $$('[data-my-avatar]').forEach(el => el.innerHTML = avatarHTML(me, ''));
  $$('[data-hero-avatar]').forEach(el => el.innerHTML = avatarHTML(me, ''));
}

async function onPhotoPicked(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  e.target.value = '';
  if (file.size > 8 * 1048576) { toast('Image too large — max 8 MB', 'error'); return; }
  if (!file.type.startsWith('image/')) { toast('Please choose an image file', 'error'); return; }
  const dismiss = toast('Uploading photo…', 'info', 30000);
  try {
    const up = await uploadImageFile(file);
    await saveProfile({ photoURL: up.secure_url });
    state.me.photoURL = up.secure_url;
    refreshAvatars();
    dismiss();
    toast('Profile photo updated', 'success', 1800);
  } catch (err) {
    dismiss();
    toast(`Photo upload failed: ${err.message}`, 'error', 5200);
  }
}

async function saveFromForm() {
  const name = $('#pfName')?.value.trim();
  const bio = $('#pfBio')?.value.trim();
  if (!name) { toast('Display name can\'t be empty', 'error'); return; }
  try {
    await saveProfile({ displayName: name, bio });
    state.me.displayName = name;
    state.me.bio = bio;
    const { updateProfile, auth } = await import('./firebase.js');
    await updateProfile(auth.currentUser, { displayName: name });
    toast('Profile saved', 'success', 1800);
    bus.emit('profile:updated');
  } catch (e) { toast(e.message, 'error'); }
}

function editDialog() {
  const me = state.me || {};
  const m = openModal({
    title: 'Edit profile',
    body: `
      <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('user')}</span><input id="epName" value="${esc(me.displayName || '')}" maxlength="40" placeholder="Display name"/></label>
      <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('book-open')}</span><input id="epBio" value="${esc(me.bio || '')}" maxlength="160" placeholder="Short bio"/></label>
      <div style="font-size:12.5px;color:var(--text-2)">To change your photo use the Profile page.</div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button><button class="btn btn-primary btn-sm" data-save>Save</button>`,
  });
  $('[data-cancel]', m.el).onclick = m.close;
  $('[data-save]', m.el).onclick = async () => {
    const name = $('#epName', m.el).value.trim();
    if (!name) { toast('Name can\'t be empty', 'error'); return; }
    await saveProfile({ displayName: name, bio: $('#epBio', m.el).value.trim() });
    state.me.displayName = name;
    state.me.bio = $('#epBio', m.el).value.trim();
    m.close();
    refreshAvatars();
    bus.emit('profile:updated');
    toast('Profile saved', 'success', 1600);
  };
}
