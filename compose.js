/* GeeChat — compose.js
   "New conversation" dialog — shared by the chats view and the home FAB. */

import { state } from './store.js';
import { getUserByUsername, openDm, isRecentlyActive } from './database.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, toast, openModal, debounce,
} from './ui.js';

export function composeDialog(onOpened = null) {
  const m = openModal({
    title: 'New conversation',
    body: `
      <label class="field" style="background:var(--surface)">
        <span class="field-ico">${icon('at-sign')}</span>
        <input id="cmpUser" placeholder="Message someone by username…" spellcheck="false" autocomplete="off"/>
      </label>
      <div id="cmpResult"></div>
      <div style="font-size:12.5px;font-weight:700;color:var(--text-2);margin:14px 0 6px">YOUR FRIENDS</div>
      <div id="cmpFriends">${state.friends.length
      ? state.friends.map(f => `
          <button class="item" data-fuid="${esc(f.uid)}">
            ${avatarHTML(f, 'sm', f.online && isRecentlyActive(f) && f.settings?.showOnline !== false)}
            <span class="item-body"><span class="item-name">${esc(f.displayName)}</span><span class="item-preview">@${esc(f.username)}</span></span>
          </button>`).join('')
      : `<p class="muted" style="font-size:13.5px;margin:4px 0">No friends yet — search a username above or add friends from Discover.</p>`}</div>`,
  });
  const input = $('#cmpUser', m.el);
  let found = null;
  input.oninput = debounce(async () => {
    const box = $('#cmpResult', m.el);
    const u = input.value.trim().toLowerCase().replace(/^@/, '');
    found = null;
    if (!u) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="skeleton" style="height:56px;border-radius:14px"></div>`;
    try { found = await getUserByUsername(u); } catch { found = null; }
    if (!found) { box.innerHTML = ''; return; }
    if (found.uid === state.user.uid || (state.blocked || []).includes(found.uid)) { box.innerHTML = ''; return; }
    box.innerHTML = `<button class="item" data-found>${avatarHTML(found, 'sm', found.online && isRecentlyActive(found))}
      <span class="item-body"><span class="item-name">${esc(found.displayName)}</span><span class="item-preview">@${esc(found.username)}${state.friends.some(f => f.uid === found.uid) ? '' : ' · not in friends yet'}</span></span></button>`;
    $('[data-found]', box).onclick = () => startDmWith(found);
    renderIcons(box);
  }, 300);
  $$('[data-fuid]', m.el).forEach(b => b.onclick = () => {
    const f = state.friends.find(x => x.uid === b.dataset.fuid);
    if (f) startDmWith(f);
  });
  async function startDmWith(profile) {
    m.close();
    const conv = await openDm(profile.uid);
    onOpened?.(profile);
    window.app.openConversation({ ...conv, peerUid: profile.uid });
  }
}
