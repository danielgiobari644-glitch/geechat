/* GeeChat — groups.js
   Group creation wizard, invitation handling, group detail + management. */

import { state, bus } from './store.js';
import {
  createGroup, respondGroupInvite, respondJoinRequest, addMembersDirect,
  inviteMember, leaveGroup, removeMember, setAdmin, updateGroupInfo,
  getUserByUsername, openDm, watchUser,
} from './database.js';
import { uploadImageFile, imgThumb } from './media.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, emptyState, toast,
  confirmDialog, promptDialog, fmtDate, openModal, closeModal,
} from './ui.js';

let selected = null;
let query = '';

export function render() {
  selected = null;
  renderMid();
  renderWorkspace();
}

export function renderMid() {
  const mid = $('#midPanel');
  const invites = (state.groupInvites || []).filter(i => i.kind === 'invite');
  const joinReqs = (state.groupInvites || []).filter(i => i.kind === 'joinRequest' && isAdminOf(i.groupId));
  const groups = state.groups.filter(g => (g.name || '').toLowerCase().includes(query.toLowerCase()));

  mid.innerHTML = `
    <div class="mid-head">
      <div class="mid-topline">
        <h2 class="mid-title">Groups</h2>
        <button class="icon-btn" data-new-group title="Create a group">${icon('plus')}</button>
      </div>
      <div class="searchbar">
        ${icon('search')}
        <input type="text" id="groupSearch" placeholder="Search groups…" value="${esc(query)}"/>
      </div>
    </div>
    <div class="list-scroll" id="groupList">
      ${invites.length ? `<div style="font-size:12px;font-weight:700;color:var(--text-2);padding:10px 12px 4px">GROUP INVITATIONS</div>
        ${invites.map(invItem).join('')}` : ''}
      ${joinReqs.length ? `<div style="font-size:12px;font-weight:700;color:var(--text-2);padding:10px 12px 4px">JOIN REQUESTS</div>
        ${joinReqs.map(joinItem).join('')}` : ''}
      ${groups.length
        ? groups.map(groupItem).join('')
        : (!invites.length ? emptyState({
          iconName: 'users-round', title: 'No groups yet',
          text: 'Create a group and invite friends, or discover public communities.',
          actions: [{ id: 'new', label: 'Create a group' }, { id: 'discover', label: 'Discover groups' }],
        }) : '')}
    </div>`;
  renderIcons(mid);
  bindMid(mid);
}

function groupItem(g) {
  return `<button class="item" data-group="${esc(g.id)}">
    ${avatarHTML({ displayName: g.name, photoURL: g.photoURL, username: g.name }, '')}
    <span class="item-body">
      <span class="item-name">${esc(g.name)}</span>
      <span class="item-preview">${(g.members || []).length} member${(g.members || []).length === 1 ? '' : 's'}${g.description ? ` · ${esc(g.description.slice(0, 30))}` : ''}</span>
    </span>
    ${g.ownerId === state.user.uid ? `<span class="member-role owner">Owner</span>` : (g.admins || []).includes(state.user.uid) ? `<span class="member-role">Admin</span>` : ''}
  </button>`;
}

function invItem(inv) {
  return `<div class="item" data-inv="${esc(inv.id)}">
    ${avatarHTML({ displayName: inv.groupName, photoURL: inv.groupPhoto, username: inv.groupName }, '')}
    <span class="item-body">
      <span class="item-name">${esc(inv.groupName)}</span>
      <span class="item-preview">${esc(inv.fromName)} invited you</span>
      <span class="req-actions">
        <button class="btn btn-primary btn-sm" data-inv-accept="${esc(inv.id)}">Accept</button>
        <button class="btn btn-secondary btn-sm" data-inv-decline="${esc(inv.id)}">Decline</button>
      </span>
    </span>
  </div>`;
}

function joinItem(req) {
  return `<div class="item">
    ${avatarHTML({ displayName: req.fromName, username: req.fromUsername, photoURL: '' }, '')}
    <span class="item-body">
      <span class="item-name">${esc(req.fromName)}</span>
      <span class="item-preview">wants to join “${esc(req.groupName)}”</span>
      <span class="req-actions">
        <button class="btn btn-primary btn-sm" data-jr-accept="${esc(req.id)}">Approve</button>
        <button class="btn btn-secondary btn-sm" data-jr-decline="${esc(req.id)}">Decline</button>
      </span>
    </span>
  </div>`;
}

function isAdminOf(groupId) {
  const g = state.groups.find(x => x.id === groupId);
  return g && (g.ownerId === state.user.uid || (g.admins || []).includes(state.user.uid));
}

function bindMid(mid) {
  $('#groupSearch', mid).oninput = e => { query = e.target.value; renderMid(); };
  $('[data-new-group]', mid).onclick = createWizard;
  $$('[data-group]', mid).forEach(b => b.onclick = () => {
    selected = state.groups.find(g => g.id === b.dataset.group);
    renderWorkspace();
    $$('#groupList .item').forEach(x => x.classList.toggle('active', x === b));
  });
  $$('[data-inv-accept]', mid).forEach(b => b.onclick = async e => {
    e.stopPropagation();
    const inv = state.groupInvites.find(x => x.id === b.dataset.invAccept);
    try {
      await respondGroupInvite(inv, true);
      toast(`Welcome to ${inv.groupName}!`, 'success');
    } catch (err) { toast(err.message, 'error'); }
  });
  $$('[data-inv-decline]', mid).forEach(b => b.onclick = async e => {
    e.stopPropagation();
    const inv = state.groupInvites.find(x => x.id === b.dataset.invDecline);
    await respondGroupInvite(inv, false);
    toast('Invitation declined', 'info', 1800);
  });
  const jrRespond = async (id, ok) => {
    const req = state.groupInvites.find(x => x.id === id);
    if (!req) return;
    try {
      await respondJoinRequest(req, ok);
      toast(ok ? `${req.fromName} joined “${req.groupName}”` : 'Request declined', ok ? 'success' : 'info', 1800);
    } catch (e) { toast(e.message, 'error'); }
  };
  $$('[data-jr-accept]', mid).forEach(b => b.onclick = e => { e.stopPropagation(); jrRespond(b.dataset.jrAccept, true); });
  $$('[data-jr-decline]', mid).forEach(b => b.onclick = e => { e.stopPropagation(); jrRespond(b.dataset.jrDecline, false); });
  $('[data-es-action="new"]', mid)?.addEventListener('click', createWizard);
  $('[data-es-action="discover"]', mid)?.addEventListener('click', () => bus.emit('nav:go', 'discover'));
}

/* ── creation wizard ───────────────────────────────────────────────── */
export async function createWizard() {
  const photo = { file: null, url: '' };
  const picked = new Set();

  const m = openModal({
    title: 'Create a group',
    wide: true,
    body: `
      <div class="reg-top">
        <label class="avatar-pick" title="Choose a group picture">
          <input type="file" id="gwPhoto" accept="image/*" hidden/>
          <span class="avatar-pick-ring"><img id="gwPhotoPrev" alt="" hidden/><span data-icon="camera"></span></span>
          <small>Group<br/>photo</small>
        </label>
        <div class="reg-top-fields">
          <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('users-round')}</span><input id="gwName" placeholder="Group name" maxlength="40"/></label>
          <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('text')}</span><input id="gwDesc" placeholder="Description (optional)" maxlength="120"/></label>
        </div>
      </div>
      <div style="font-size:13px;font-weight:700;color:var(--text-2);margin:14px 0 8px">ADD MEMBERS (FROM FRIENDS)</div>
      <div id="gwFriends" style="max-height:190px;overflow-y:auto;display:grid;gap:2px"></div>
      <div class="setting-row" style="margin-top:12px">
        <div class="setting-label"><b>Visible in Discover</b><small>People can find and request to join</small></div>
        <label class="switch"><input type="checkbox" id="gwDiscoverable"/><span class="track"></span></label>
      </div>
      <div class="setting-row">
        <div class="setting-label"><b>Approval to join</b><small>Requests need your approval; invited friends join directly if they allow it</small></div>
        <label class="switch"><input type="checkbox" id="gwApproval" checked/><span class="track"></span></label>
      </div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button><button class="btn btn-primary btn-sm" data-create>Create group</button>`,
  });

  const friendsBox = $('#gwFriends', m.el);
  friendsBox.innerHTML = state.friends.length
    ? state.friends.map(f => `
      <label class="item" style="cursor:pointer">
        <input type="checkbox" data-pick="${esc(f.uid)}" style="accent-color:var(--primary);width:17px;height:17px"/>
        ${avatarHTML(f, 'sm')}
        <span class="item-body"><span class="item-name">${esc(f.displayName)}</span><span class="item-preview">@${esc(f.username)}</span></span>
      </label>`).join('')
    : `<div class="picker-note" style="padding:14px">${icon('users')}<div>Add friends first — then you can invite them when creating a group.</div></div>`;
  $$('[data-pick]', friendsBox).forEach(cb => cb.onchange = () => {
    cb.checked ? picked.add(cb.dataset.pick) : picked.delete(cb.dataset.pick);
  });

  $('#gwPhoto', m.el).addEventListener('change', e => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 8 * 1048576) { toast('Image too large (max 8 MB)', 'error'); return; }
    photo.file = f;
    const prev = $('#gwPhotoPrev', m.el);
    prev.src = URL.createObjectURL(f);
    prev.hidden = false;
  });

  $('[data-cancel]', m.el).onclick = m.close;
  $('[data-create]', m.el).onclick = async () => {
    const name = $('#gwName', m.el).value.trim();
    const desc = $('#gwDesc', m.el).value.trim();
    if (!name) { toast('Give your group a name', 'error'); return; }
    const btn = $('[data-create]', m.el);
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span><span>Creating…</span>`;
    try {
      let photoURL = '';
      if (photo.file) {
        try {
          const up = await uploadImageFile(photo.file, null, p => { btn.innerHTML = `<span>Uploading ${p}%…</span>`; });
          photoURL = up.secure_url;
        } catch { toast('Group photo couldn\'t be uploaded — creating without it', 'info', 4000); }
      }
      const members = state.friends.filter(f => picked.has(f.uid));
      await createGroup({
        name, description: desc, photoURL,
        memberProfiles: members,
        discoverable: $('#gwDiscoverable', m.el).checked,
        joinApproval: $('#gwApproval', m.el).checked,
      });
      m.close();
      toast('Group created', 'success', 2000);
      bus.emit('nav:go', 'groups');
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Create group';
    }
  };
  renderIcons(m.el);
  $('#gwName', m.el).focus();
}

/* ── group detail / management ─────────────────────────────────────── */
export function renderWorkspace() {
  const ws = $('#workspace');
  ws.classList.add('deco');
  if (!selected) {
    ws.classList.remove('open');   /* mobile: back to the groups list */
    ws.innerHTML = emptyState({
      iconName: 'users-round', title: 'Select a group',
      text: 'Pick a group to see details, manage members, or open the conversation.',
    });
    return;
  }
  const g = selected;
  const me = state.user.uid;
  const isOwner = g.ownerId === me;
  const isAdminU = isOwner || (g.admins || []).includes(me);
  const members = g.members || [];

  ws.classList.add('open');   /* mobile: the group detail slides in like a chat */
  ws.innerHTML = `
    <div class="page-wrap scroll-y"><div class="page-narrow">
      <div class="page-top"><button class="icon-btn back-btn" data-gs-back aria-label="Back">${icon('arrow-left')}</button></div>
      <div class="card">
        <div class="profile-hero">
          ${avatarHTML({ displayName: g.name, photoURL: g.photoURL, username: g.name }, '')}
          <div class="profile-id grow">
            <h2>${esc(g.name)}</h2>
            <div class="uname">${isOwner ? 'Owner' : isAdminU ? 'Admin' : 'Member'} · ${members.length} member${members.length === 1 ? '' : 's'}</div>
            ${g.description ? `<div class="bio">${esc(g.description)}</div>` : ''}
          </div>
        </div>
        <div class="stat-row">
          <div class="stat"><b>${fmtDate(g.createdAt)}</b><span>Created</span></div>
          <div class="stat"><b>${(g.admins || []).length}</b><span>Admins</span></div>
          <div class="stat"><b>${g.discoverable ? 'Public' : 'Private'}</b><span>Visibility</span></div>
        </div>
      </div>

      <div class="card">
        <h3>${icon('zap')} Actions</h3>
        <div style="display:flex;flex-wrap:wrap;gap:10px">
          <button class="btn btn-primary btn-sm" data-open>${icon('message-circle')} Open chat</button>
          ${isAdminU ? `<button class="btn btn-secondary btn-sm" data-add>${icon('user-plus')} Add members</button>` : ''}
          ${isAdminU ? `<button class="btn btn-secondary btn-sm" data-edit>${icon('pen-line')} Edit info</button>` : ''}
          <button class="btn btn-danger btn-sm" data-leave>${icon('log-out')} Leave group</button>
          ${isOwner ? `<button class="btn btn-danger btn-sm" data-delete>${icon('trash-2')} Delete group</button>` : ''}
        </div>
      </div>

      <div class="card">
        <h3>${icon('users')} Members</h3>
        <div id="memberList"></div>
      </div>
    </div></div>`;
  renderIcons(ws);
  $('[data-gs-back]', ws).onclick = () => {
    selected = null;
    renderMid();
    renderWorkspace();
    $$('#groupList .item').forEach(x => x.classList.remove('active'));
  };

  const list = $('#memberList', ws);
  Promise.all(members.map(uid => import('./database.js').then(mod => mod.getUser(uid)))).then(profiles => {
    list.innerHTML = profiles.filter(Boolean).map(p => {
      const role = p.uid === g.ownerId ? '<span class="member-role owner">Owner</span>'
        : (g.admins || []).includes(p.uid) ? '<span class="member-role">Admin</span>' : '';
      const adminActions = isAdminU && p.uid !== g.ownerId && p.uid !== me
        ? `<span class="member-actions">
             ${(g.admins || []).includes(p.uid)
            ? `<button class="btn btn-secondary btn-sm" data-demote="${esc(p.uid)}">Demote</button>`
            : `<button class="btn btn-secondary btn-sm" data-promote="${esc(p.uid)}">Promote</button>`}
             <button class="btn btn-danger btn-sm" data-remove-m="${esc(p.uid)}">Remove</button>
           </span>` : '';
      return `<div class="member-row">
        ${avatarHTML(p, 'sm', p.online && (p.settings?.showOnline !== false))}
        <div class="grow" style="min-width:0"><div style="font-weight:600;font-size:14px" class="ellipsis">${esc(p.displayName)} ${p.uid === me ? '<span class="muted" style="font-weight:500">(you)</span>' : ''}</div>
        <div style="font-size:12px;color:var(--text-2)">@${esc(p.username)}</div></div>
        ${role}${adminActions}
      </div>`;
    }).join('');
    renderIcons(list);
    $$('[data-promote]', list).forEach(b => b.onclick = () => setAdmin(g, b.dataset.promote, true).then(() => { toast('Promoted to admin', 'success', 1600); refreshSelected(); }));
    $$('[data-demote]', list).forEach(b => b.onclick = () => setAdmin(g, b.dataset.demote, false).then(() => { toast('Admin rights removed', 'success', 1600); refreshSelected(); }));
    $$('[data-remove-m]', list).forEach(b => b.onclick = async () => {
      const p = profiles.find(x => x.uid === b.dataset.removeM);
      if (await confirmDialog({ title: 'Remove member', message: `Remove ${p.displayName} from “${g.name}”?`, okLabel: 'Remove', danger: true })) {
        await removeMember(g, p.uid);
        refreshSelected();
      }
    });
  });

  $('[data-open]', ws).onclick = () => {
    bus.emit('nav:go', 'chats');
    window.app?.openConversation({ id: g.id, type: 'group', ...g });
  };
  $('[data-add]', ws)?.addEventListener('click', addMemberDialog);
  $('[data-edit]', ws)?.addEventListener('click', () => editGroupDialog(g));
  $('[data-leave]', ws).onclick = () => window.app?.leaveGroupFlow(g);
  $('[data-delete]', ws)?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete group', message: `Delete “${g.name}” permanently? All members will lose access.`, okLabel: 'Delete group', danger: true });
    if (!ok) return;
    const { deleteGroup } = await import('./database.js');
    await deleteGroup(g);
    toast('Group deleted', 'success', 1800);
    selected = null;
    renderMid(); renderWorkspace();
  });
}

export function refreshSelected() {
  selected = state.groups.find(g => g.id === selected?.id) || null;
  renderMid();
  /* the groups watcher fires on every snapshot — never let it stomp an
     open conversation rendered into the workspace */
  if (state.view === 'groups') renderWorkspace();
}

async function editGroupDialog(g) {
  let photoFile = null;
  const m = openModal({
    title: 'Edit group',
    body: `
      <div class="reg-top">
        <label class="avatar-pick">
          <input type="file" id="egPhoto" accept="image/*" hidden/>
          <span class="avatar-pick-ring">${g.photoURL ? `<img src="${esc(imgThumb(g.photoURL, 160))}"/>` : `<span data-icon="camera"></span>`}</span>
          <small>Change<br/>photo</small>
        </label>
        <div class="reg-top-fields">
          <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('users-round')}</span><input id="egName" value="${esc(g.name)}" maxlength="40"/></label>
          <label class="field" style="background:var(--surface)"><span class="field-ico">${icon('text')}</span><input id="egDesc" value="${esc(g.description || '')}" maxlength="120"/></label>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label"><b>Visible in Discover</b><small>Allow people to find this group</small></div>
        <label class="switch"><input type="checkbox" id="egDisc" ${g.discoverable ? 'checked' : ''}/><span class="track"></span></label>
      </div>
      <div class="setting-row">
        <div class="setting-label"><b>Approval to join</b><small>Join requests need admin approval</small></div>
        <label class="switch"><input type="checkbox" id="egAppr" ${g.joinApproval ? 'checked' : ''}/><span class="track"></span></label>
      </div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button><button class="btn btn-primary btn-sm" data-save>Save</button>`,
  });
  $('#egPhoto', m.el).addEventListener('change', e => { photoFile = e.target.files?.[0] || null; });
  $('[data-cancel]', m.el).onclick = m.close;
  $('[data-save]', m.el).onclick = async () => {
    const btn = $('[data-save]', m.el);
    btn.disabled = true;
    try {
      const patch = {
        name: $('#egName', m.el).value.trim() || g.name,
        description: $('#egDesc', m.el).value.trim(),
        discoverable: $('#egDisc', m.el).checked,
        joinApproval: $('#egAppr', m.el).checked,
      };
      if (photoFile) {
        const up = await uploadImageFile(photoFile);
        patch.photoURL = up.secure_url;
      }
      await updateGroupInfo(g, patch);
      m.close();
      toast('Group updated', 'success', 1600);
      refreshSelected();
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
    }
  };
  renderIcons(m.el);
}

async function addMemberDialog() {
  const g = selected;
  const m = openModal({
    title: `Add people to “${g.name}”`,
    body: `
      <label class="field" style="background:var(--surface)">
        <span class="field-ico">${icon('at-sign')}</span>
        <input id="amUser" placeholder="username" spellcheck="false" autocomplete="off"/>
      </label>
      <div id="amResult"></div>
      <div style="font-size:12px;color:var(--text-2);margin-top:8px">People who allow direct adds join instantly; others receive an invitation.</div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button><button class="btn btn-primary btn-sm" data-add disabled>Add</button>`,
  });
  let found = null;
  const input = $('#amUser', m.el);
  input.focus();
  input.oninput = async () => {
    const u = input.value.trim().toLowerCase().replace(/^@/, '');
    found = null;
    $('[data-add]', m.el).disabled = true;
    const box = $('#amResult', m.el);
    if (!u) { box.innerHTML = ''; return; }
    if ((g.members || []).some(() => false)) return;
    box.innerHTML = `<div class="skeleton" style="height:56px;border-radius:14px"></div>`;
    try { found = await getUserByUsername(u); } catch { found = null; }
    if (!found) {
      box.innerHTML = `<div class="picker-note" style="padding:14px">${icon('user-search')}<div>No user named “${esc(u)}”.</div></div>`;
      renderIcons(box);
      return;
    }
    if ((g.members || []).includes(found.uid)) {
      box.innerHTML = `<div class="picker-note" style="padding:14px">${icon('circle-check')}<div>${esc(found.displayName)} is already a member.</div></div>`;
      renderIcons(box);
      return;
    }
    box.innerHTML = `<div class="item" style="pointer-events:none">${avatarHTML(found, '')}
      <span class="item-body"><span class="item-name">${esc(found.displayName)}</span><span class="item-preview">@${esc(found.username)}</span></span></div>`;
    $('[data-add]', m.el).disabled = false;
    renderIcons(box);
  };
  $('[data-cancel]', m.el).onclick = m.close;
  $('[data-add]', m.el).onclick = async () => {
    if (!found) return;
    const btn = $('[data-add]', m.el);
    btn.disabled = true;
    try {
      if (found.settings?.requireGroupApproval === false) {
        await addMembersDirect(g, [found]);
        toast(`${found.displayName} added to the group`, 'success');
      } else {
        await inviteMember(g, found);
        toast(`Invitation sent to ${found.displayName}`, 'success');
      }
      m.close();
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
    }
  };
}
