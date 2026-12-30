/* GeeChat — settings.js
   Settings: appearance, privacy, notifications, account, about.
   Every setting persists and takes effect immediately. */

import { state, bus } from './store.js';
import {
  saveSettings, savePrivacy, saveProfile,
  blockUser, unblockUser,
} from './database.js';
import {
  auth, updatePassword, reauthenticateWithCredential, EmailAuthProvider,
  signInWithEmailAndPassword, signOut,
} from './firebase.js';
import { enablePush, disablePush } from './notifications.js';
import {
  $, $$, esc, icon, renderIcons, toast, confirmDialog, openModal, closeModal,
  avatarHTML, emptyState,
} from './ui.js';
import { deleteUser, reauthenticateWithPopup, GoogleAuthProvider } from './firebase.js';

const SECTIONS = [
  { id: 'appearance', name: 'Appearance', icon: 'sun-moon' },
  { id: 'privacy', name: 'Privacy', icon: 'shield-check' },
  { id: 'notifications', name: 'Notifications', icon: 'bell' },
  { id: 'account', name: 'Account', icon: 'key-round' },
  { id: 'blocked', name: 'Blocked users', icon: 'shield-ban' },
  { id: 'about', name: 'About', icon: 'info' },
];

let section = 'appearance';

export function render() {
  const mid = $('#midPanel');
  mid.innerHTML = `
    <div class="mid-head">
      <div class="mid-topline"><h2 class="mid-title">Settings</h2></div>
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
  $$('[data-section]', mid).forEach(b => b.onclick = () => {
    section = b.dataset.section;
    $$('#midPanel [data-section]').forEach(x => x.classList.toggle('active', x === b));
    renderPanel();
  });
  renderPanel();
}

function toggleRow({ key, label, sub, checked, onChange }) {
  return `<div class="setting-row">
    <div class="setting-label"><b>${esc(label)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>
    <label class="switch"><input type="checkbox" data-toggle="${esc(key)}" ${checked ? 'checked' : ''}/><span class="track"></span></label>
  </div>`;
}

function renderPanel() {
  const ws = $('#workspace');
  ws.classList.add('deco');
  const s = SECTIONS.find(x => x.id === section);
  const settings = state.settings || { notif: {} };
  const privacy = state.me?.settings || {};

  const heads = {
    appearance: ['Appearance', 'Theme is applied instantly and remembered.'],
    privacy: ['Privacy', 'Control who can see you and how people connect with you.'],
    notifications: ['Notifications', 'Choose what alerts you receive and how.'],
    account: ['Account', 'Password, sign-out and account deletion.'],
    blocked: ['Blocked users', 'People you have blocked.'],
    about: ['About GeeChat', 'App information and policies.'],
  };

  let body = '';
  if (section === 'appearance') {
    body = `
      <div class="card">
        <h3>${icon('sun-moon')} Theme</h3>
        <div class="seg" id="themeSeg">
          <button data-theme-pref="light">${icon('sun')} Light</button>
          <button data-theme-pref="auto">${icon('sun-moon')} Automatic</button>
          <button data-theme-pref="dark">${icon('moon')} Dark</button>
        </div>
        <p class="muted" style="font-size:13px;margin:12px 0 0">Automatic switches between light (6:00–18:00) and dark (18:00–6:00) using your device clock.</p>
      </div>`;
  } else if (section === 'privacy') {
    body = `
      <div class="card">
        <h3>${icon('shield-check')} Connections</h3>
        ${toggleRow({ key: 'requireFriendApproval', label: 'Require approval for friend requests', sub: 'Requests stay pending until you accept them', checked: privacy.requireFriendApproval !== false })}
        ${toggleRow({ key: 'requireGroupApproval', label: 'Require approval for group invitations', sub: 'Group invites must be accepted before you join', checked: privacy.requireGroupApproval !== false })}
      </div>
      <div class="card">
        <h3>${icon('eye')} Visibility</h3>
        ${toggleRow({ key: 'showOnline', label: 'Show online status', sub: 'Others can see when you\'re online', checked: privacy.showOnline !== false })}
        ${toggleRow({ key: 'showLastSeen', label: 'Show last seen', sub: 'Others can see when you were last active', checked: privacy.showLastSeen !== false })}
        ${toggleRow({ key: 'readReceipts', label: 'Read receipts', sub: 'Show others when you\'ve read their messages', checked: privacy.readReceipts !== false })}
        ${toggleRow({ key: 'profileVisibility', label: 'Public profile in search', sub: 'Off: only friends can find you in Discover', checked: privacy.profileVisibility !== 'friends', boolKey: 'profileVisibility' })}
      </div>`;
  } else if (section === 'notifications') {
    const n = settings.notif || {};
    const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
    body = `
      <div class="card">
        <h3>${icon('bell-ring')} Background notifications</h3>
        <div class="setting-row">
          <div class="setting-label"><b>Browser notifications</b>
            <small>${perm === 'granted' ? 'Permission granted' : perm === 'denied' ? 'Blocked in browser settings' : perm === 'unsupported' ? 'Not supported here' : 'Permission not asked yet'}</small></div>
          ${perm === 'granted'
        ? `<button class="btn btn-secondary btn-sm" data-push-off>Disconnect</button>`
        : `<button class="btn btn-primary btn-sm" data-push-on>Enable</button>`}
        </div>
        <p class="muted" style="font-size:12.5px;margin:0">Delivers alerts while GeeChat is closed or in the background, subject to browser support.</p>
      </div>
      <div class="card">
        <h3>${icon('volume-2')} Alerts</h3>
        ${toggleRow({ key: 'sound', label: 'Notification sound', sub: 'Play a chime for new activity', checked: n.sound !== false })}
        ${toggleRow({ key: 'messages', label: 'Message alerts', sub: 'Direct messages and mentions', checked: n.messages !== false })}
        ${toggleRow({ key: 'groups', label: 'Group alerts', sub: 'Group messages and events', checked: n.groups !== false })}
        ${toggleRow({ key: 'friendRequests', label: 'Friend request alerts', checked: n.friendRequests !== false })}
        ${toggleRow({ key: 'previews', label: 'Show message previews', sub: 'Display message content in alerts', checked: n.previews !== false })}
      </div>
      <div class="card">
        <h3>${icon('star')} Social</h3>
        ${toggleRow({ key: 'social', label: 'The Daily Question', sub: 'New question alerts and answer activity', checked: n.social !== false })}
        ${toggleRow({ key: 'moments', label: 'Moments', sub: 'Reactions and replies to your moments', checked: n.moments !== false })}
      </div>`;
  } else if (section === 'account') {
    body = `
      <div class="card">
        <h3>${icon('key-round')} Password</h3>
        <p class="muted" style="font-size:13.5px;margin:0 0 12px">${state.user?.providerData?.[0]?.providerId === 'google.com'
      ? 'You signed in with Google — password management happens with your Google account.'
      : 'Change your password. You\'ll need to confirm your current password.'}</p>
        ${state.user?.providerData?.[0]?.providerId === 'google.com' ? '' : `<button class="btn btn-secondary btn-sm" data-change-pw>${icon('pen-line')} Change password</button>`}
      </div>
      <div class="card">
        <h3>${icon('download')} App</h3>
        <div class="setting-row">
          <div class="setting-label"><b data-install-status>Install GeeChat</b><small>Full-screen, app-like access from your home screen</small></div>
          <button class="btn btn-primary btn-sm" data-install-app>Install</button>
        </div>
        <div class="setting-row">
          <div class="setting-label"><b>Interactive tutorial</b><small>Replay the guided walkthrough across the app</small></div>
          <button class="btn btn-secondary btn-sm" data-replay-tour>Start tour</button>
        </div>
      </div>
      <div class="card">
        <h3>${icon('log-out')} Session</h3>
        <div class="setting-row">
          <div class="setting-label"><b>Sign out</b><small>Ends this session on this device</small></div>
          <button class="btn btn-secondary btn-sm" data-signout>Sign out</button>
        </div>
      </div>
      <div class="card">
        <h3 style="color:var(--danger)">${icon('trash-2')} Danger zone</h3>
        <p class="muted" style="font-size:13.5px;margin:0 0 12px">Deleting your account removes your profile, friends, groups and messages ownership. This cannot be undone.</p>
        <button class="btn btn-danger btn-sm" data-delete-account>Delete account</button>
      </div>`;
  } else if (section === 'blocked') {
    body = `<div class="card">
      <h3>${icon('shield-ban')} Blocked users</h3>
      <div id="blockedList">${(state.blocked || []).length ? '' : '<p class="muted" style="font-size:13.5px;margin:0">You haven\'t blocked anyone.</p>'}</div>
    </div>`;
  } else if (section === 'about') {
    body = `
      <div class="card" style="text-align:center">
        <span class="logo-mark lg" data-logo></span>
        <div style="font-weight:800;font-size:24px;margin-top:8px">Gee<span style="color:var(--primary)">Chat</span></div>
        <p class="muted" style="font-size:13.5px;margin:6px 0 2px">Connect. Chat. Belong.</p>
        <p class="muted" style="font-size:12.5px;margin:0">Version 3.1.2 · Web</p>
      </div>
      <div class="card">
        <div class="setting-row">
          <div class="setting-label"><b>About GeeChat</b></div>
          <a class="btn btn-secondary btn-sm" href="about.html">View</a>
        </div>
        <div class="setting-row">
          <div class="setting-label"><b>Terms of Service</b></div>
          <a class="btn btn-secondary btn-sm" href="terms.html">View</a>
        </div>
        <div class="setting-row">
          <div class="setting-label"><b>Privacy Policy</b><small>Includes Google AdSense &amp; cookie details</small></div>
          <a class="btn btn-secondary btn-sm" href="privacy.html">View</a>
        </div>
      </div>`;
  }

  ws.innerHTML = `
    <div class="page-wrap scroll-y"><div class="page-narrow">
      <h2 class="panel-title">${heads[section][0]}</h2>
      <p class="panel-sub">${heads[section][1]}</p>
      ${body}
    </div></div>`;
  renderIcons(ws);
  paintLogos(ws);
  bindPanel(ws, settings, privacy);
}

function paintLogos(root) {
  import('./ui.js').then(m => m.paintLogos(root));
}

function bindPanel(ws, settings, privacy) {
  $$('[data-theme-pref]', ws).forEach(b => {
    b.classList.toggle('active', (localStorage.getItem('geechat.theme') || 'auto') === b.dataset.themePref);
    b.onclick = () => {
      localStorage.setItem('geechat.theme', b.dataset.themePref);
      saveSettings({ theme: b.dataset.themePref }).catch(() => {});
      bus.emit('theme:set', b.dataset.themePref);
      renderPanel();
    };
  });

  $$('[data-toggle]', ws).forEach(sw => sw.onchange = async () => {
    const key = sw.dataset.toggle;
    try {
      if (section === 'privacy') {
        if (key === 'profileVisibility') {
          await savePrivacy({ profileVisibility: sw.checked ? 'everyone' : 'friends' });
          state.me.settings.profileVisibility = sw.checked ? 'everyone' : 'friends';
        } else {
          await savePrivacy({ [key]: sw.checked });
          state.me.settings[key] = sw.checked;
        }
        if (key === 'showOnline' || key === 'showLastSeen') bus.emit('privacy:changed');
      } else if (section === 'notifications') {
        await saveSettings({ [`notif.${key}`]: sw.checked });
        state.settings.notif[key] = sw.checked;
      }
      toast('Setting saved', 'success', 1200);
    } catch (e) {
      sw.checked = !sw.checked;
      toast(e.message, 'error');
    }
  });

  $('[data-push-on]', ws)?.addEventListener('click', async () => {
    const ok = await enablePush(true);
    if (ok) { toast('Background notifications enabled', 'success'); renderPanel(); }
  });
  $('[data-push-off]', ws)?.addEventListener('click', async () => {
    await disablePush();
    toast('Background notifications disconnected', 'info');
    renderPanel();
  });

  import('./pwa.js').then(m => {
    const st = m.installStatus();
    const row = $('[data-install-app]', ws);
    if (!row) return;
    if (st.installed) { row.textContent = 'Installed ✓'; row.disabled = true; row.classList.replace('btn-primary', 'btn-secondary'); }
    else row.onclick = () => m.installNow();
  }).catch(() => { });

  $('[data-replay-tour]', ws)?.addEventListener('click', () => {
    import('./tutorial.js').then(m => m.start());
  });
  $('[data-change-pw]', ws)?.addEventListener('click', changePasswordDialog);
  $('[data-signout]', ws)?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Sign out', message: 'Sign out of GeeChat on this device?', okLabel: 'Sign out' });
    if (!ok) return;
    await signOut(auth);
  });

  $('[data-delete-account]', ws)?.addEventListener('click', deleteAccountFlow);

  if (section === 'blocked') {
    import('./database.js').then(async ({ getUser }) => {
      const list = $('#blockedList', ws);
      const items = [];
      for (const uid of state.blocked || []) {
        const u = await getUser(uid);
        items.push(`<div class="member-row">
          ${avatarHTML(u || { displayName: 'Former member' }, 'sm')}
          <div class="grow"><div style="font-weight:600;font-size:14px">${esc(u?.displayName || 'Former member')}</div>
          <div style="font-size:12px;color:var(--text-2)">@${esc(u?.username || '')}</div></div>
          <button class="btn btn-secondary btn-sm" data-unblock="${esc(uid)}">Unblock</button>
        </div>`);
      }
      if (items.length) list.innerHTML = items.join('');
      $$('[data-unblock]', list).forEach(b => b.onclick = () => unblockUser(b.dataset.unblock).then(() => {
        toast('User unblocked', 'success', 1600);
        state.blocked = state.blocked.filter(x => x !== b.dataset.unblock);
        renderPanel();
      }));
    });
  }

  $$('[data-doc]', ws).forEach(b => b.onclick = () => docDialog(b.dataset.doc));
}

async function changePasswordDialog() {
  const m = openModal({
    title: 'Change password',
    body: `
      <label class="field"><span class="field-ico">${icon('lock')}</span><input id="cpwCurrent" type="password" placeholder="Current password" autocomplete="current-password"/></label>
      <label class="field"><span class="field-ico">${icon('key-round')}</span><input id="cpwNew" type="password" placeholder="New password (min 6 chars)" autocomplete="new-password"/></label>
      <label class="field"><span class="field-ico">${icon('key-round')}</span><input id="cpwNew2" type="password" placeholder="Confirm new password" autocomplete="new-password"/></label>
      <p class="form-msg" id="cpwMsg" hidden></p>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button><button class="btn btn-primary btn-sm" data-save>Update password</button>`,
  });
  $('[data-cancel]', m.el).onclick = m.close;
  $('[data-save]', m.el).onclick = async () => {
    const msg = $('#cpwMsg', m.el);
    const cur = $('#cpwCurrent', m.el).value;
    const nw = $('#cpwNew', m.el).value;
    const nw2 = $('#cpwNew2', m.el).value;
    msg.hidden = false;
    if (!cur || nw.length < 6) { msg.textContent = 'Enter your current password and a new one (min 6 characters).'; msg.className = 'form-msg error'; return; }
    if (nw !== nw2) { msg.textContent = 'New passwords don\'t match.'; msg.className = 'form-msg error'; return; }
    const btn = $('[data-save]', m.el);
    btn.disabled = true;
    try {
      await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(state.user.email, cur));
      await updatePassword(auth.currentUser, nw);
      m.close();
      toast('Password updated', 'success');
    } catch (e) {
      msg.textContent = e?.code === 'auth/wrong-password' || e?.code === 'auth/invalid-credential'
        ? 'Current password is incorrect.'
        : 'Could not update password — try again.';
      msg.className = 'form-msg error';
      btn.disabled = false;
    }
  };
}

async function deleteAccountFlow() {
  const ok1 = await confirmDialog({
    title: 'Delete account',
    message: 'This permanently deletes your profile, friendships, group memberships and your messages. Type your password to confirm.',
    okLabel: 'Continue', danger: true,
  });
  if (!ok1) return;
  const isGoogle = state.user?.providerData?.[0]?.providerId === 'google.com';
  const m = openModal({
    title: 'Confirm identity',
    body: isGoogle
      ? `<p style="color:var(--text-2);font-size:14px;margin:4px 0">Confirm with Google to continue.</p>`
      : `<label class="field"><span class="field-ico">${icon('lock')}</span><input id="daPw" type="password" placeholder="Your password" autocomplete="current-password"/></label>`,
    foot: `<button class="btn btn-secondary btn-sm" data-cancel>Cancel</button><button class="btn btn-danger btn-sm" data-confirm>Delete forever</button>`,
  });
  $('[data-cancel]', m.el).onclick = m.close;
  $('[data-confirm]', m.el).onclick = async () => {
    const btn = $('[data-confirm]', m.el);
    btn.disabled = true;
    try {
      if (isGoogle) {
        await reauthenticateWithPopup(auth.currentUser, GoogleAuthProvider);
      } else {
        const pw = $('#daPw', m.el).value;
        if (!pw) { toast('Enter your password', 'error'); btn.disabled = false; return; }
        await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(state.user.email, pw));
      }
      const { deleteMyAccount } = await import('./database.js');
      await deleteMyAccount();
      await deleteUser(auth.currentUser);
      /* app.js resets UI on auth change */
    } catch (e) {
      toast(e?.code === 'auth/wrong-password' ? 'Password is incorrect.' : e?.code === 'auth/requires-recent-login' ? 'Please sign in again, then retry.' : (e.message || 'Could not delete account.'), 'error', 5200);
      btn.disabled = false;
    }
  };
}

function docDialog(title) {
  const text = title === 'Privacy Policy'
    ? `GeeChat keeps your data to the minimum needed to run the service. Your email is used only for sign-in and is never shown to other users. Messages are visible only to the people in each conversation. You control whether others can see your online status, last seen and profile via Settings → Privacy. Media you share is stored securely and served only through message links to conversation participants. Deleting your account removes your profile and content ownership records.`
    : `GeeChat is provided for friendly, real-time communication. Be respectful: harassment, spam, illegal content and impersonation are not allowed. Messages you send can be reported by recipients. Accounts that violate these terms may be removed. The service is provided as-is; keep backups of anything important you share.`;
  openModal({
    title,
    body: `<p style="color:var(--text-2);font-size:14.5px;line-height:1.65;margin:4px 0">${esc(text)}</p>`,
    foot: `<button class="btn btn-secondary btn-sm" data-close2>Close</button>`,
  });
  $('[data-close2]').onclick = () => closeModal();
}
