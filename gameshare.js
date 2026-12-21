/* GeeChat — gameshare.js
   Sharing games and real multiplayer invitations through conversations.

   The composer's Games button opens a panel of approved games; picking one
   sends a dedicated `game_share` message (a game card with thumbnail,
   title, creator, description and a Play Now button — never plain text).
   For built-in games the sender can attach a real multiplayer room
   invitation, so recipients join the sender's actual room. */

import { state, bus } from './store.js';
import { BUILT_IN_GAMES, watchApprovedGames, createRoom, GAME_META, newRoomCode } from './gamesdb.js';
import { gameThumb } from './games.js';
import { $, $$, esc, icon, renderIcons, toast, emptyState } from './ui.js';

let unsub = null;
let community = [];

export function openGamePanel(anchor) {
  const conv = state.activeConv;
  if (!conv) { toast('Open a conversation first', 'info'); return; }
  unsub?.();
  const pk = $('#gifPicker');
  pk.classList.remove('hidden');
  pk.innerHTML = `<div class="gp-head"><b>Share a game</b>
      <button class="icon-btn gp-close" data-gp-close aria-label="Close">${icon('x')}</button></div>
    <div class="gp-list scroll-y" data-gp-list><div class="skeleton" style="height:80px"></div></div>`;
  const r = anchor.getBoundingClientRect();
  const pw = pk.offsetWidth || 320, ph = pk.offsetHeight || 380;
  pk.style.left = `${Math.max(10, Math.min(r.left, innerWidth - pw - 12))}px`;
  pk.style.top = `${Math.max(10, Math.min(r.bottom + 8, innerHeight - ph - 12))}px`;

  const closer = e => {
    if (e.target.closest && e.target.closest('[data-gp-close]')) { cleanup(); return; }
    if (!pk.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) cleanup();
  };
  function cleanup() { pk.classList.add('hidden'); document.removeEventListener('mousedown', closer); unsub?.(); unsub = null; }
  setTimeout(() => document.addEventListener('mousedown', closer), 0);
  $('[data-gp-close]', pk).onclick = cleanup;

  const list = $('[data-gp-list]', pk);
  const render = () => {
    const games = [...BUILT_IN_GAMES, ...community];
    list.innerHTML = games.map(g => `
      <div class="gp-item" data-gp="${esc(g.id)}" tabindex="0" role="button" aria-label="Share ${esc(g.title)}">
        <span class="gp-thumb">${g.thumbnail ? `<img src="${esc(g.thumbnail)}" alt=""/>` : gameThumb(g.id)}</span>
        <span class="grow"><b>${esc(g.title)}</b><small>${esc(g.description || '').slice(0, 66)}</small></span>
        <button class="btn btn-primary btn-xs" data-gp-invite="${esc(g.id)}">${icon('swords')} Invite</button>
      </div>`).join('');
    renderIcons(list);
    $$('[data-gp]', list).forEach(el => {
      el.onclick = e => { if (e.target.closest('[data-gp-invite]')) return; sendGameMessage(findGame(el.dataset.gp), false); };
      el.onkeydown = e => { if (e.key === 'Enter') sendGameMessage(findGame(el.dataset.gp), false); };
    });
    $$('[data-gp-invite]', list).forEach(b => b.onclick = e => {
      e.stopPropagation();
      sendGameMessage(findGame(b.dataset.gpInvite), true);
    });
  };
  const findGame = id => [...BUILT_IN_GAMES, ...community].find(g => g.id === id);
  unsub = watchApprovedGames(games => { community = games; render(); });
}

async function sendGameMessage(game, withInvite) {
  if (!game) return;
  const conv = state.activeConv;
  if (!conv) return;
  let invite = null;
  if (withInvite && game.builtin) {
    try {
      const peerUid = (conv.participants || []).find(p => p !== state.user.uid);
      const room = await createRoom({
        game: game.id, mode: 'private', visibility: 'private', bestOf: 1,
        hostProfile: state.me,
      });
      invite = { roomId: room.id, roomCode: room.code, bestOf: 1 };
      /* DM invitations also notify the peer directly */
      if (peerUid) {
        const { sendGameInvitation } = await import('./gamesdb.js');
        sendGameInvitation({
          toUid: peerUid, toName: conv.peerName || 'Friend',
          game: game.id, roomId: room.id, roomCode: room.code, bestOf: 1,
        }).catch(() => { });
      }
    } catch (e) {
      toast(e.message, 'error');
      return;
    }
  }
  const { deliver } = await import('./chat.js');
  await deliver(conv, {
    type: 'game_share',
    text: '',
    gameMeta: {
      id: game.id,
      title: game.title,
      creator: game.builtin ? 'GeeChat Games' : (game.ownerUsername || game.ownerName || 'community'),
      description: (game.description || '').slice(0, 140),
      thumbnail: game.thumbnail || '',
      builtin: !!game.builtin,
      modes: game.modes || ['solo'],
      invite,
    },
  });
  $('#gifPicker')?.classList.add('hidden');
  toast(withInvite ? 'Game invitation sent — your room is waiting' : 'Game shared', 'success');
}
