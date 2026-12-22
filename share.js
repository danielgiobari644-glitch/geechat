/* GeeChat — share.js
   Reusable "share to conversation" picker used by Moments, The Daily
   Question and any other surface that posts into an existing chat. */

import { state } from './store.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, openModal,
} from './ui.js';

export function openConversationPicker({ title = 'Share to…', okLabel = 'Send' } = {}) {
  return new Promise(resolve => {
    const convs = [...(state.convList || [])];
    const m = openModal({
      title,
      body: `
        <div class="searchbar" style="margin-bottom:10px">
          ${icon('search')}
          <input id="shpSearch" placeholder="Search chats…" />
        </div>
        <div id="shpList" style="max-height:min(46vh,420px);overflow-y:auto;display:grid;gap:2px">
          ${convs.length ? convs.map(c => `
            <button class="item" data-shp="${esc(c.id)}">
              ${avatarHTML(c.type === 'group'
        ? { displayName: c.name, photoURL: c.photoURL, username: c.name }
        : { displayName: c.peerName || '?', photoURL: c.peerPhoto, username: c.peerUsername }, 'sm')}
              <span class="item-body">
                <span class="item-name">${esc(c.type === 'group' ? c.name : c.peerName || '')}</span>
                <span class="item-preview">${c.type === 'group' ? `${(c.members || []).length} members` : 'Direct chat'}</span>
              </span>
              ${icon('chevron-right')}
            </button>`).join('')
      : `<p class="muted" style="font-size:13.5px;padding:10px">No conversations yet.</p>`}
        </div>`,
      onClose: () => resolve(null),
    });
    renderIcons(m.el);
    const list = $('#shpList', m.el);
    $('#shpSearch', m.el).oninput = debounceSearch(list, convs, m.el);
    $$('[data-shp]', m.el).forEach(b => b.onclick = () => {
      const conv = convs.find(c => c.id === b.dataset.shp);
      resolve(conv || null);
      m.close();
    });
  });
}

function debounceSearch(list, convs, root) {
  let t;
  return e => {
    clearTimeout(t);
    t = setTimeout(() => {
      const q = e.target.value.trim().toLowerCase();
      const rows = convs.filter(c =>
        `${c.name || c.peerName || ''} ${c.peerUsername || ''}`.toLowerCase().includes(q));
      list.innerHTML = rows.length ? rows.map(c => `
        <button class="item" data-shp="${esc(c.id)}">
          ${avatarHTML(c.type === 'group'
        ? { displayName: c.name, photoURL: c.photoURL, username: c.name }
        : { displayName: c.peerName || '?', photoURL: c.peerPhoto, username: c.peerUsername }, 'sm')}
          <span class="item-body"><span class="item-name">${esc(c.type === 'group' ? c.name : c.peerName || '')}</span></span>
        </button>`).join('')
        : `<p class="muted" style="font-size:13.5px;padding:10px">No matches.</p>`;
      $$('[data-shp]', list).forEach(b => b.onclick = () => {
        resolve(convs.find(c => c.id === b.dataset.shp) || null);
        root.remove();
      });
      renderIcons(list);
    }, 140);
  };
}
