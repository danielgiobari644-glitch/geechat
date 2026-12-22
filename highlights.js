/* GeeChat — highlights.js
   Best Highlights Feed: shows real public, friend, and own highlights
   ranked by likes, item count, and recency. Supports liking, following
   people, requesting to chat (or messaging directly if already friends),
   and opening any highlight in an aspect-ratio-safe full-screen viewer. */

import { state, bus } from './store.js';
import {
  watchFeedHighlights, toggleHighlightLike, watchMyMoments, createHighlight,
} from './social.js';
import {
  getUser, openDm, sendFriendRequest, followUser, unfollowUser,
} from './database.js';
import {
  $, $$, esc, icon, renderIcons, avatarHTML, toast, emptyState, timeAgoShort,
  openModal,
} from './ui.js';

let unsubFeed = null;
let feed = [];
let feedMeta = { loading: true, error: null };
let authorCache = new Map();
let sortMode = 'best';   /* best | recent | following */
let renderToken = 0;

export function teardown() {
  renderToken++;
  try { unsubFeed?.(); } catch { /* */ }
  unsubFeed = null;
}

export function paint() {
  if (state.view !== 'highlights') return;
  if (!$('#hlFeedBody')) {
    render();
    return;
  }
  paintFeed();
}

export function render() {
  teardown();
  const token = renderToken;
  feedMeta = { loading: true, error: null };
  renderShell();
  unsubFeed = watchFeedHighlights((rows, meta = {}) => {
    if (token !== renderToken) return;
    feed = Array.isArray(rows) ? rows : [];
    feedMeta = { loading: !!meta.loading, error: meta.error || null };
    if (state.view === 'highlights') paintFeed();

    /* Hydrate missing author profiles asynchronously without blocking the feed */
    const missing = [...new Set(feed.map(h => h.uid).filter(uid => uid && !authorCache.has(uid)))];
    if (missing.length) {
      Promise.all(missing.map(async uid => {
        if (uid === state.user?.uid && state.me) {
          authorCache.set(uid, state.me);
          return true;
        }
        const f = (state.friends || []).find(x => x.uid === uid);
        if (f) { authorCache.set(uid, f); return true; }
        try {
          const u = await getUser(uid);
          if (u) { authorCache.set(uid, u); return true; }
        } catch { /* ignore */ }
        return false;
      })).then(results => {
        if (token !== renderToken || state.view !== 'highlights') return;
        if (results.some(Boolean)) paintFeed();
      });
    }
  });
}

function renderShell() {
  const mid = $('#midPanel');
  const ws = $('#workspace');
  mid.innerHTML = `
    <div class="mid-head">
      <div class="mid-topline">
        <h2 class="mid-title">Highlights</h2>
        <button class="btn btn-primary btn-sm" data-hl-manage>${icon('plus')} Create</button>
      </div>
      <div class="filter-row" style="padding:0">
        <button class="chip ${sortMode === 'best' ? 'active' : ''}" data-hlsort="best">Best</button>
        <button class="chip ${sortMode === 'recent' ? 'active' : ''}" data-hlsort="recent">Recent</button>
        <button class="chip ${sortMode === 'following' ? 'active' : ''}" data-hlsort="following">Following</button>
      </div>
    </div>
    <div class="list-scroll hl-feed" id="hlFeedBody">
      <div class="skeleton" style="height:260px;margin:10px;border-radius:18px"></div>
    </div>`;
  renderIcons(mid);
  $('[data-hl-manage]', mid)?.addEventListener('click', openCreateHighlightFlow);
  $$('[data-hlsort]', mid).forEach(b => b.onclick = () => {
    sortMode = b.dataset.hlsort;
    $$('[data-hlsort]', mid).forEach(x => x.classList.toggle('active', x === b));
    paintFeed();
  });

  if (ws && state.view === 'highlights') {
    ws.classList.add('deco');
    ws.innerHTML = `
      <div class="empty-state" style="height:100%">
        <div class="es-ico">${icon('star')}</div>
        <h3>Best Highlights</h3>
        <p>Browse top community highlights, follow creators, and request to chat right from the feed.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
          <button class="btn btn-primary btn-sm" data-hl-create-ws>${icon('plus')} Create highlight</button>
          <button class="btn btn-secondary btn-sm" data-hl-go-moments>${icon('camera')} Open Moments</button>
        </div>
      </div>`;
    renderIcons(ws);
    $('[data-hl-create-ws]', ws)?.addEventListener('click', openCreateHighlightFlow);
    $('[data-hl-go-moments]', ws)?.addEventListener('click', () => bus.emit('nav:go', 'moments'));
  }
}

function openCreateHighlightFlow() {
  const m = openModal({
    title: 'Create a Highlight',
    body: `<div id="hlPickWrap"><div class="skeleton" style="height:96px;border-radius:14px"></div></div>`,
    foot: `<button class="btn btn-secondary btn-sm" data-hl-cancel>Cancel</button>
           <button class="btn btn-primary btn-sm" data-hl-save disabled>Publish</button>`,
  });
  renderIcons(m.el);
  let stopMoments = null;
  let allMoments = [];
  let selectedMoment = null;
  let vis = 'everyone';
  let loaded = false;

  const cleanup = () => {
    try { stopMoments?.(); } catch { /* */ }
    stopMoments = null;
  };
  $('[data-hl-cancel]', m.el).onclick = () => { cleanup(); m.close(); };

  const renderPicker = () => {
    const wrap = $('#hlPickWrap', m.el);
    const saveBtn = $('[data-hl-save]', m.el);
    if (!wrap) return;
    const withItems = allMoments.filter(x => Array.isArray(x.items) && x.items.length);
    if (!loaded) return;
    if (!withItems.length) {
      wrap.innerHTML = `
        <div class="empty-state" style="padding:16px 8px">
          <div class="es-ico">${icon('camera')}</div>
          <p style="margin:6px 0 12px">Post a Moment first, then save it here as a permanent Highlight.</p>
          <button class="btn btn-primary btn-sm" data-hl-open-mom>${icon('plus')} Create a Moment</button>
        </div>`;
      renderIcons(wrap);
      $('[data-hl-open-mom]', wrap)?.addEventListener('click', () => {
        cleanup();
        m.close();
        bus.emit('nav:go', 'moments');
      });
      saveBtn.disabled = true;
      return;
    }

    if (!selectedMoment || !withItems.some(x => x.id === selectedMoment.id)) {
      selectedMoment = withItems[0];
    }

    wrap.innerHTML = `
      <label class="field" style="background:var(--surface);margin-bottom:10px">
        <span class="field-ico">${icon('star')}</span>
        <input id="hlNewTitle" placeholder="Highlight title (e.g. Weekend vibes)" maxlength="40" />
      </label>
      <div class="muted" style="font-size:12px;font-weight:700;margin-bottom:6px">CHOOSE A MOMENT</div>
      <div class="mom-hl-pick" style="margin-bottom:12px;max-height:200px;overflow-y:auto">
        ${withItems.map(x => {
          const it = x.items[0] || {};
          const checked = selectedMoment?.id === x.id;
          return `<label class="mom-hl-item" title="${esc(it.text || x.createdAt?.toDate?.()?.toLocaleDateString?.() || 'Moment')}">
            <input type="radio" name="hlMomPick" value="${esc(x.id)}" ${checked ? 'checked' : ''} hidden />
            ${it.thumb || it.url && it.type === 'image'
              ? `<img src="${esc(it.thumb || it.url)}" alt="Moment" style="object-fit:contain;background:#0B1220"/>`
              : it.type === 'video'
                ? `<span class="moment-text-prev" style="background:#0B1220;color:#fff">${icon('play')}</span>`
                : `<span class="moment-text-prev" style="background:linear-gradient(135deg,${esc(it.bg || '#168B50,#31B875')})">${esc((it.text || 'Moment').slice(0, 22))}</span>`}
          </label>`;
        }).join('')}
      </div>
      <div class="seg" id="hlFeedVis">
        <button type="button" data-v="everyone" class="${vis === 'everyone' ? 'active' : ''}">${icon('globe')} Everyone</button>
        <button type="button" data-v="friends" class="${vis === 'friends' ? 'active' : ''}">${icon('users')} Friends</button>
      </div>`;
    renderIcons(wrap);
    saveBtn.disabled = false;

    $$('input[name="hlMomPick"]', wrap).forEach(r => {
      r.onchange = () => {
        selectedMoment = withItems.find(x => x.id === r.value) || withItems[0];
      };
    });
    $$('#hlFeedVis button', wrap).forEach(b => b.onclick = () => {
      vis = b.dataset.v;
      $$('#hlFeedVis button', wrap).forEach(x => x.classList.toggle('active', x === b));
    });
  };

  stopMoments = watchMyMoments(rows => {
    allMoments = rows || [];
    loaded = true;
    renderPicker();
  });

  $('[data-hl-save]', m.el).onclick = async () => {
    if (!selectedMoment?.items?.length) {
      toast('Pick a moment first', 'error');
      return;
    }
    const title = ($('#hlNewTitle', m.el)?.value || '').trim();
    if (!title) {
      toast('Give the highlight a title', 'error');
      $('#hlNewTitle', m.el)?.focus();
      return;
    }
    const saveBtn = $('[data-hl-save]', m.el);
    saveBtn.disabled = true;
    try {
      const items = selectedMoment.items.map(it => ({
        url: it.url || '',
        thumb: it.thumb || '',
        text: it.text || '',
        bg: it.bg || '',
        font: it.font || '',
        color: it.color || '',
        filter: it.filter || 'none',
        type: it.type || 'text',
      }));
      await createHighlight({
        title,
        items,
        visibility: vis,
        coverUrl: items[0].thumb || (items[0].type === 'image' ? items[0].url : ''),
      });
      cleanup();
      m.close();
      toast('Highlight published!', 'success');
    } catch (e) {
      saveBtn.disabled = false;
      toast(e.message || 'Could not create highlight', 'error');
    }
  };
}

function sortedFeed() {
  const followingSet = new Set(state.following || []);
  let rows = [...feed];
  if (sortMode === 'following') {
    rows = rows.filter(h => followingSet.has(h.uid) || h.uid === state.user?.uid);
  } else if (sortMode === 'recent') {
    rows.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
  }
  return rows;
}

function paintFeed() {
  const body = $('#hlFeedBody');
  if (!body) return;
  if (feedMeta.loading && !feed.length) {
    body.innerHTML = `<div class="skeleton" style="height:260px;margin:10px;border-radius:18px"></div>`;
    return;
  }
  if (feedMeta.error && !feed.length) {
    const perm = /permission/i.test(feedMeta.error?.message || '') || feedMeta.error?.code === 'permission-denied';
    body.innerHTML = emptyState({
      iconName: 'wifi-off',
      title: perm ? 'Highlights are currently unavailable' : 'Could not load Highlights',
      text: perm
        ? 'Your Firestore security rules blocked reading the highlights collection. Allow signed-in reads on public highlights to display them here.'
        : (feedMeta.error?.message || 'Check your connection and try again.'),
      actions: [{ id: 'hl-retry', label: 'Retry' }],
    });
    renderIcons(body);
    $('[data-es-action="hl-retry"]', body)?.addEventListener('click', render);
    return;
  }
  const rows = sortedFeed();
  if (!rows.length) {
    body.innerHTML = emptyState({
      iconName: 'star',
      title: sortMode === 'following' ? 'No highlights from people you follow' : 'No highlights yet',
      text: sortMode === 'following'
        ? 'Follow creators in the Best tab to see their highlights here.'
        : 'Create a Highlight from any of your Moments so people can discover it, follow you, and request to chat.',
      actions: [{ id: 'hl-new', label: sortMode === 'following' ? 'Browse Best' : 'Create Highlight' }],
    });
    renderIcons(body);
    $('[data-es-action="hl-new"]', body)?.addEventListener('click', () => {
      if (sortMode === 'following') {
        sortMode = 'best';
        $$('#midPanel [data-hlsort]').forEach(x => x.classList.toggle('active', x.dataset.hlsort === 'best'));
        paintFeed();
      } else {
        openCreateHighlightFlow();
      }
    });
    return;
  }

  const meUid = state.user?.uid;
  const followingSet = new Set(state.following || []);
  const friendSet = new Set((state.friends || []).map(f => f.uid));
  const pendingSet = new Set((state.outgoingRequests || []).map(r => r.to));

  body.innerHTML = rows.map(h => {
    const author = authorCache.get(h.uid) || {
      uid: h.uid,
      displayName: h.username || 'GeeChat member',
      username: h.username || 'member',
      photoURL: '',
    };
    const isMe = h.uid === meUid;
    const isFollowing = followingSet.has(h.uid);
    const isFriend = friendSet.has(h.uid);
    const isPending = pendingSet.has(h.uid);
    const likes = Array.isArray(h.likes) ? h.likes : [];
    const likeCount = Number(h.likeCount ?? likes.length);
    const liked = likes.includes(meUid);
    const items = Array.isArray(h.items) ? h.items : [];
    const first = items[0] || {};
    const when = h.createdAt?.toMillis ? timeAgoShort(h.createdAt.toMillis()) : '';

    return `<article class="hl-card" data-hl-card="${esc(h.id)}">
      <div class="hl-card-head">
        ${avatarHTML(author, 'sm')}
        <div class="hl-card-meta grow">
          <b class="ellipsis">${esc(author.displayName || author.username)}</b>
          <small class="muted ellipsis">@${esc(author.username || '')}${when ? ` · ${esc(when)}` : ''}</small>
        </div>
        ${!isMe ? `
          <button class="btn ${isFollowing ? 'btn-secondary' : 'btn-primary'} btn-xs hl-follow-btn" data-hl-follow="${esc(h.uid)}">
            ${icon(isFollowing ? 'user-check' : 'user-plus')} ${isFollowing ? 'Following' : 'Follow'}
          </button>` : `<span class="chip green btn-xs">You</span>`}
      </div>

      <div class="hl-card-title-row">
        <h3>${esc(h.title || 'Highlight')}</h3>
        <span class="muted hl-item-count">${items.length} item${items.length === 1 ? '' : 's'}</span>
      </div>

      <button class="hl-card-media" data-hl-open="${esc(h.id)}" type="button" aria-label="Open highlight ${esc(h.title || '')}">
        ${renderHighlightCover(first, h)}
        ${items.length > 1 ? `<span class="hl-multi-badge">${icon('layers')} ${items.length}</span>` : ''}
        ${first.type === 'video' ? `<span class="hl-play-badge">${icon('play')}</span>` : ''}
      </button>

      <div class="hl-card-actions">
        <button class="dq-a-btn ${liked ? 'liked' : ''}" data-hl-like="${esc(h.id)}">
          ${icon('heart')} <span>${likeCount}</span>
        </button>
        ${!isMe ? (
          isFriend
            ? `<button class="btn btn-primary btn-xs" data-hl-chat="${esc(h.uid)}">${icon('message-circle')} Message</button>`
            : isPending
              ? `<span class="chip amber btn-xs">Chat requested</span>`
              : `<button class="btn btn-secondary btn-xs" data-hl-req="${esc(h.uid)}">${icon('message-square-plus')} Request chat</button>`
        ) : `<button class="btn btn-secondary btn-xs" data-hl-open2="${esc(h.id)}">${icon('play')} View</button>`}
      </div>
    </article>`;
  }).join('');

  renderIcons(body);
  bindFeedEvents(body);
}

function renderHighlightCover(first, h) {
  if (first.type === 'video' && first.url) {
    return `<video src="${esc(first.url)}" muted playsinline preload="metadata" class="hl-media"></video>`;
  }
  if (first.type === 'audio' && first.url) {
    return `<div class="hl-audio-cover">${icon('mic')}<span>Voice highlight</span></div>`;
  }
  if (first.type === 'text' || (!first.url && !h.coverUrl)) {
    const bg = first.bg || '#168B50,#31B875';
    return `<div class="hl-text-cover" style="background:linear-gradient(135deg,${esc(bg)})">
      <span>${esc((first.text || h.title || 'Highlight').slice(0, 140))}</span>
    </div>`;
  }
  const src = first.url || first.thumb || h.coverUrl || '';
  return `<img src="${esc(src)}" alt="${esc(h.title || 'Highlight')}" loading="lazy" class="hl-media"/>`;
}

function bindFeedEvents(body) {
  $$('[data-hl-open], [data-hl-open2]', body).forEach(b => b.onclick = () => {
    const id = b.dataset.hlOpen || b.dataset.hlOpen2;
    const h = feed.find(x => x.id === id);
    if (h) openFeedHighlightViewer(h);
  });

  $$('[data-hl-like]', body).forEach(b => b.onclick = async () => {
    const h = feed.find(x => x.id === b.dataset.hlLike);
    if (!h) return;
    try {
      await toggleHighlightLike(h);
    } catch (e) {
      toast(e.message || 'Could not update like', 'error');
    }
  });

  $$('[data-hl-follow]', body).forEach(b => b.onclick = async () => {
    const uid = b.dataset.hlFollow;
    const isFollowing = (state.following || []).includes(uid);
    b.disabled = true;
    try {
      if (isFollowing) {
        await unfollowUser(uid);
        toast('Unfollowed', 'info', 1400);
      } else {
        await followUser(uid);
        const author = authorCache.get(uid);
        toast(`Following ${author?.displayName || 'creator'}`, 'success', 1600);
      }
      paintFeed();
    } catch (e) {
      b.disabled = false;
      toast(e.message || 'Could not update follow', 'error');
    }
  });

  $$('[data-hl-chat]', body).forEach(b => b.onclick = async () => {
    const uid = b.dataset.hlChat;
    try {
      const conv = await openDm(uid);
      window.app?.openConversation({ ...conv, peerUid: uid });
    } catch (e) {
      toast(e.message || 'Could not open chat', 'error');
    }
  });

  $$('[data-hl-req]', body).forEach(b => b.onclick = async () => {
    const uid = b.dataset.hlReq;
    b.disabled = true;
    try {
      let profile = authorCache.get(uid);
      if (!profile || !profile.username) profile = await getUser(uid);
      if (!profile) { toast('Could not load profile', 'error'); b.disabled = false; return; }
      const res = await sendFriendRequest(profile);
      toast(
        res.instant
          ? `${profile.displayName} is now your friend — you can chat now!`
          : `Chat request sent to ${profile.displayName}`,
        'success',
      );
      paintFeed();
    } catch (e) {
      b.disabled = false;
      toast(e.message || 'Could not send request', 'error');
    }
  });
}

function openFeedHighlightViewer(h) {
  const author = authorCache.get(h.uid) || { displayName: h.username || 'Member', username: h.username || '', photoURL: '' };
  const items = Array.isArray(h.items) ? h.items : [];
  if (!items.length) return;
  const root = document.createElement('div');
  root.className = 'mom-viewer';
  let i = 0;

  const isMe = h.uid === state.user?.uid;
  const show = () => {
    const it = items[i];
    if (!it) return root.remove();
    const isFollowing = (state.following || []).includes(h.uid);
    const isFriend = (state.friends || []).some(f => f.uid === h.uid);
    const isPending = (state.outgoingRequests || []).some(r => r.to === h.uid);

    root.innerHTML = `
      <div class="mv-head">
        <div class="mv-progress">${items.map((_, x) => `<span class="mv-seg ${x < i ? 'done' : x === i ? 'active' : ''}"><i></i></span>`).join('')}</div>
        <div class="mv-user">
          ${avatarHTML(author, 'xs')}
          <b>${esc(h.title || 'Highlight')}</b>
          <small>@${esc(author.username || '')}</small>
        </div>
        <div class="mv-actions">
          <button class="mv-btn" data-hv-close aria-label="Close">${icon('x')}</button>
        </div>
      </div>
      <div class="mv-stage">
        ${it.type === 'video' ? `<video src="${esc(it.url)}" controls autoplay playsinline style="filter:${esc(it.filter || 'none')}"></video>`
          : it.type === 'audio' ? `<div class="mv-audio"><audio src="${esc(it.url)}" controls autoplay></audio><div class="mv-audio-ico">${icon('mic')}</div></div>`
          : (it.text && !it.url) ? `<div class="mv-text" style="background:linear-gradient(135deg,${esc(it.bg || '#168B50,#31B875')})"><span style="font-family:${esc(it.font || 'Inter')};color:${esc(it.color || '#fff')}">${esc(it.text)}</span></div>`
          : `<img src="${esc(it.url || '')}" alt="" style="filter:${esc(it.filter || 'none')}"/>`}
      </div>
      <div class="mv-foot">
        ${items.length > 1 ? `<button class="mv-btn" data-hv-prev>${icon('chevron-left')}</button>` : ''}
        ${!isMe ? `
          <button class="mv-btn" data-hv-follow>${icon(isFollowing ? 'user-check' : 'user-plus')} ${isFollowing ? 'Following' : 'Follow'}</button>
          ${isFriend
            ? `<button class="mv-btn" data-hv-chat>${icon('message-circle')} Message</button>`
            : isPending
              ? `<span class="mv-meta">Chat requested</span>`
              : `<button class="mv-btn" data-hv-req>${icon('message-square-plus')} Request chat</button>`}` : ''}
        ${items.length > 1 ? `<button class="mv-btn" data-hv-next>${icon('chevron-right')}</button>` : ''}
      </div>`;
    renderIcons(root);
    $('[data-hv-close]', root).onclick = () => root.remove();
    $('[data-hv-prev]', root)?.addEventListener('click', e => { e.stopPropagation(); i = (i - 1 + items.length) % items.length; show(); });
    $('[data-hv-next]', root)?.addEventListener('click', e => { e.stopPropagation(); i = (i + 1) % items.length; show(); });
    $('[data-hv-follow]', root)?.addEventListener('click', async e => {
      e.stopPropagation();
      try {
        if ((state.following || []).includes(h.uid)) await unfollowUser(h.uid);
        else await followUser(h.uid);
        show();
        paintFeed();
      } catch (err) { toast(err.message, 'error'); }
    });
    $('[data-hv-chat]', root)?.addEventListener('click', async e => {
      e.stopPropagation();
      root.remove();
      try {
        const conv = await openDm(h.uid);
        window.app?.openConversation({ ...conv, peerUid: h.uid });
      } catch (err) { toast(err.message, 'error'); }
    });
    $('[data-hv-req]', root)?.addEventListener('click', async e => {
      e.stopPropagation();
      try {
        const profile = (await getUser(h.uid)) || author;
        const res = await sendFriendRequest(profile);
        toast(res.instant ? `Now friends with ${profile.displayName}` : `Chat request sent to ${profile.displayName}`, 'success');
        show();
        paintFeed();
      } catch (err) { toast(err.message, 'error'); }
    });
    root.onclick = e => {
      if (e.target.closest('button, video, audio')) return;
      if (items.length > 1) { i = (i + 1) % items.length; show(); }
    };
  };
  document.body.appendChild(root);
  show();
}
