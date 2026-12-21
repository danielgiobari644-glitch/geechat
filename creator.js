/* GeeChat Games — creator.js
   The Create Game studio.

   Layout follows the GeeChat Games "Create a New Game" reference:
   left side "Upload Game Files" drag-and-drop area with the uploaded
   file chips, right side "Or Type / Paste Code Directly" with the dark
   line-numbered syntax-highlighted editor and language selector, and the
   bottom row with Game Title, Game Thumbnail (512×512) and the green
   "Publish & Create Game" button.

   Community games run in a fully sandboxed iframe (allow-scripts only):
   no access to GeeChat, its authentication tokens, or Firebase. */

import { state, bus } from './store.js';
import { saveSubmission, submitForApproval, isAdminNow, bumpGamePlays } from './gamesdb.js';
import { uploadImageFile } from './media.js';
import { teardownGame } from './gameplay.js';
import {
  $, $$, esc, icon, renderIcons, toast, confirmDialog, fmtBytes, openModal,
} from './ui.js';

const MAX_TOTAL = 800 * 1024;   // everything must fit in one Firestore document (< 1 MB)
const MAX_FILE = 400 * 1024;
const MAX_ZIP_FILES = 60;

let draft = null;               // { id, title, description, category, modes, thumbnail, language, code, files:{name:{content,size,lang}} , status }
let creatorOpen = false;

/* ═══════════ ZIP READER (native DecompressionStream, no libraries) ═══ */
async function readZip(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const dv = new DataView(buf.buffer);
  /* locate End Of Central Directory record */
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a readable ZIP archive.');
  const count = dv.getUint16(eocd + 10, true);
  if (count > MAX_ZIP_FILES) throw new Error(`ZIP contains too many files (max ${MAX_ZIP_FILES}).`);
  let ptr = dv.getUint32(eocd + 16, true);
  const out = {};
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(ptr, true) !== 0x02014b50) break;
    const method = dv.getUint16(ptr + 10, true);
    const compSize = dv.getUint32(ptr + 20, true);
    const nameLen = dv.getUint16(ptr + 28, true);
    const extraLen = dv.getUint16(ptr + 30, true);
    const commentLen = dv.getUint16(ptr + 32, true);
    const localOff = dv.getUint32(ptr + 42, true);
    const name = new TextDecoder().decode(buf.slice(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;

    /* local file header */
    const lnLen = dv.getUint16(localOff + 26, true);
    const leLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lnLen + leLen;
    const raw = buf.slice(dataStart, dataStart + compSize);
    let bytes;
    if (method === 0) bytes = raw;
    else if (method === 8) bytes = await inflate(raw);
    else throw new Error(`Unsupported compression in “${name}”.`);
    out[name.replace(/^\.?\//, '')] = bytes;
  }
  return out;
}

async function inflate(raw) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser can\'t unzip files — please paste your code instead.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([raw]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const TEXT_EXT = ['html', 'htm', 'js', 'mjs', 'css', 'json', 'txt', 'md', 'svg', 'csv', 'xml'];
const isTextName = n => TEXT_EXT.includes(n.split('.').pop().toLowerCase());

function bytesToText(bytes) { return new TextDecoder().decode(bytes); }

/* build one self-contained HTML document for the sandboxed preview */
function bundlePreview(files, entryCode = '') {
  const names = Object.keys(files);
  const htmlName = names.find(n => /^index\.html?$/i.test(n)) || names.find(n => n.toLowerCase().endsWith('.html') || n.toLowerCase().endsWith('.htm'));
  let doc = htmlName ? files[htmlName].content : '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body></body></html>';
  /* inline local css + js references */
  doc = doc.replace(/<link[^>]+href=["']([^"']+\.css)["'][^>]*>/gi, (m, href) => {
    const f = files[href.replace(/^\.?\//, '')];
    return f ? `<style>\n${f.content}\n</style>` : m;
  });
  doc = doc.replace(/<script[^>]+src=["']([^"']+\.(?:js|mjs))["'][^>]*>\s*<\/script>/gi, (m, src) => {
    const f = files[src.replace(/^\.?\//, '')];
    return f ? `<script>\n${f.content}\n</script>` : m;
  });
  /* inline local images (data URLs) */
  doc = doc.replace(/(src=["'])([^"']+\.(?:png|jpe?g|gif|webp|svg))(["'])/gi, (m, a, src, z) => {
    const f = files[src.replace(/^\.?\//, '')];
    return f && f.dataUrl ? `${a}${f.dataUrl}${z}` : m;
  });
  /* direct code entry with no files → wrap the pasted script */
  if (!htmlName && entryCode) {
    doc = doc.replace('</body>', `<script>\n${entryCode}\n</script></body>`);
  }
  return doc;
}

/* ═══════════ STUDIO ═══════════ */
export function openCreator(existing = null) {
  closeCreator();
  teardownGame();
  draft = existing ? JSON.parse(JSON.stringify(existing)) : {
    title: '', description: '', category: 'Arcade', modes: ['solo'],
    thumbnail: '', language: 'js', code: DEFAULT_STUB, files: {}, status: 'draft',
  };
  delete draft.rejectionReason;

  const wrap = document.createElement('div');
  wrap.id = 'creatorScreen';
  wrap.className = 'creator-screen';
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', 'Create a new game');
  const admin = isAdminNow();
  wrap.innerHTML = `
    <div class="gh-top">
      <div class="gh-brand">
        <span class="gh-logo" data-cl-logo></span>
        <span class="gh-wordmark">Gee<b>Chat</b><em>Games</em></span>
      </div>
      <button class="gs-back" data-cl-back aria-label="Back to Games">${icon('arrow-left')}</button>
    </div>
    <div class="cl-body scroll-y">
      <div class="cl-card glass">
        <div class="cl-head">
          <h2><span class="cl-wand">${icon('wand-2')}</span> Create a New Game</h2>
          <p class="muted">Upload your game build or paste code to publish on GeeChat Games</p>
        </div>

        <div class="cl-grid">
          <section class="cl-upload" aria-label="Upload game files">
            <h3>Upload Game Files</h3>
            <div class="cl-drop" data-cl-drop tabindex="0" role="button" aria-label="Upload game files">
              <span class="cl-cloud">${icon('upload-cloud')}</span>
              <b>Upload Game Files</b>
              <small>Drag &amp; drop or browse — All file types welcome<br/>(zip, js, html, json, assets, etc.)</small>
              <span class="btn btn-ghost btn-sm" data-cl-browse>+ Browse Files</span>
            </div>
            <div class="cl-up-head">Uploaded Files</div>
            <div class="cl-files" data-cl-files></div>
            <p class="muted cl-limit" data-cl-limit></p>
            <input type="file" data-cl-input multiple accept=".zip,.js,.html,.htm,.css,.json,.txt,.md,.svg,.png,.jpg,.jpeg,.webp,.gif" hidden/>
          </section>

          <section class="cl-editor" aria-label="Code editor">
            <div class="cl-ed-head">
              <h3>Or Type / Paste Code Directly</h3>
              <select class="cl-lang" data-cl-lang aria-label="Language">
                <option value="js">JavaScript / HTML5</option>
                <option value="html">HTML</option>
                <option value="css">CSS</option>
                <option value="json">JSON</option>
              </select>
            </div>
            <div class="ed-wrap" data-cl-ed></div>
          </section>
        </div>

        <div class="cl-bottom">
          <label class="cl-field grow">
            <span>Game Title</span>
            <input data-cl-title type="text" maxlength="40" placeholder="Enter game name (e.g., Space Explorer)"/>
          </label>
          <div class="cl-thumb">
            <button class="cl-thumb-btn" data-cl-thumb title="Upload a cover image">${draft.thumbnail ? `<img src="${esc(draft.thumbnail)}" alt="Game thumbnail"/>` : icon('camera')}</button>
            <label>Game Thumbnail<br/><small>+ Upload Cover (512×512)</small></label>
            <input type="file" data-cl-thumb-input accept="image/*" hidden/>
          </div>
          <div class="cl-actions">
            <button class="btn btn-primary cl-publish" data-cl-publish>${icon('rocket')} Publish &amp; Create Game</button>
            <div class="row-gap" style="gap:8px">
              <button class="btn btn-secondary btn-sm" data-cl-preview>${icon('eye')} Preview</button>
              <button class="btn btn-secondary btn-sm" data-cl-draft>${icon('save')} Save draft</button>
              <button class="btn btn-secondary btn-sm" data-cl-submit>${icon('send')} Submit for approval</button>
            </div>
            ${admin ? '' : '<p class="muted cl-note">Games go live after a quick review by the GeeChat Games team.</p>'}
          </div>
        </div>

        <div class="cl-meta">
          <label class="cl-field grow2"><span>Description</span>
            <textarea data-cl-desc rows="2" maxlength="300" placeholder="What makes your game fun?"></textarea></label>
          <label class="cl-field"><span>Category</span>
            <select data-cl-cat>
              ${['Arcade', 'Puzzle', 'Board', 'Action', 'Adventure', 'Education', 'Other'].map(c => `<option>${c}</option>`).join('')}
            </select></label>
          <div class="cl-field"><span>Supported modes</span>
            <div class="row-gap">
              <label class="check"><input type="checkbox" data-cl-mode value="solo" checked/><i></i> Solo</label>
              <label class="check"><input type="checkbox" data-cl-mode value="multiplayer"/><i></i> Multiplayer</label>
            </div></div>
        </div>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  creatorOpen = true;
  paintCreatorLogo(wrap);
  renderIcons(wrap);

  $('[data-cl-back]', wrap).onclick = confirmLeave;
  buildEditor($('[data-cl-ed]', wrap));
  bindStudio(wrap);
  hydrateFields(wrap);
  renderFileChips(wrap);
}

function confirmLeave() {
  const dirty = draft.title || draft.code !== DEFAULT_STUB || Object.keys(draft.files).length;
  const go = () => { closeCreator(); bus.emit('games:open'); };
  if (!dirty) return go();
  confirmDialog({ title: 'Leave the editor?', message: 'Close without saving? Your draft is kept only if you save it first.', okLabel: 'Leave' })
    .then(ok => { if (ok) go(); });
}

export function closeCreator() {
  creatorOpen = false;
  $('#creatorScreen')?.remove();
}

function paintCreatorLogo(wrap) {
  const slot = wrap.querySelector('[data-cl-logo]');
  if (!slot) return;
  slot.innerHTML = $('#gamesHub [data-ghlogo]')?.innerHTML || '';
  if (!slot.innerHTML) slot.innerHTML = `<span class="logo-mark" data-logo></span>`;
}

const DEFAULT_STUB = `// Initialize GeeChat game loop
const game = new GeeChat.Game({
  id: 'my-custom-game',
  title: 'Arcade Rush',
  width: 800, height: 600
});

function update(dt) {
  // Handle game state update
  game.checkInput();
}`;

/* ── editor: gutter + highlighted pre + transparent textarea ───────── */
function buildEditor(root) {
  root.innerHTML = `
    <div class="ed-gutter" data-ed-gutter aria-hidden="true"></div>
    <div class="ed-scroll" data-ed-scroll>
      <pre class="ed-code" data-ed-code aria-hidden="true"></pre>
      <textarea class="ed-input" data-ed-input spellcheck="false" autocapitalize="off" autocomplete="off"
        aria-label="Game code editor" placeholder="Paste or type your game code…"></textarea>
    </div>`;
  const input = $('[data-ed-input]', root);
  const code = $('[data-ed-code]', root);
  const gutter = $('[data-ed-gutter]', root);
  const scroll = $('[data-ed-scroll]', root);
  const refresh = () => {
    const v = input.value;
    code.innerHTML = highlight(v, draft.language) + '\n';
    const lines = v.split('\n').length;
    gutter.innerHTML = Array.from({ length: lines }, (_, i) => `<span>${i + 1}</span>`).join('');
    scroll.scrollTop = input.scrollTop;
    scroll.scrollLeft = input.scrollLeft;
  };
  input.addEventListener('input', () => { draft.code = input.value; refresh(); });
  input.addEventListener('scroll', () => {
    scroll.scrollTop = input.scrollTop;
    scroll.scrollLeft = input.scrollLeft;
    gutter.scrollTop = input.scrollTop;
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: t, value } = input;
      input.value = value.slice(0, s) + '  ' + value.slice(t);
      input.selectionStart = input.selectionEnd = s + 2;
      input.dispatchEvent(new Event('input'));
    }
  });
  root._refresh = refresh;
  refresh();
}

/* tiny single-pass tokenizer highlighter (escaped first — display only).
   One combined pass prevents re-matching the injected span markup. */
function highlight(src, lang) {
  const e = esc(src);
  const wrap = (cls, text) => `<span class="${cls}">${text}</span>`;
  if (lang === 'html') {
    return e.replace(
      /(&lt;!--[\s\S]*?--&gt;)|(&lt;\/?[a-zA-Z][\w-]*|\/?&gt;)|([a-zA-Z-]+)(=)(&quot;.*?&quot;)/g,
      (m, com, tag, attr, eq, val) => com ? wrap('tk-com', com)
        : tag ? wrap('tk-tag', tag)
        : `${wrap('tk-attr', attr)}${eq}${wrap('tk-str', val)}`);
  }
  if (lang === 'css') {
    return e.replace(
      /(\/\*[\s\S]*?\*\/)|([.#]?[\w-]+(?=\s*\{))|([\w-]+)(?=\s*:)|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|deg)?\b)/g,
      (m, com, sel, prop, num) => com ? wrap('tk-com', com)
        : sel ? wrap('tk-tag', sel)
        : prop ? wrap('tk-attr', prop)
        : wrap('tk-num', num));
  }
  /* javascript / json */
  return e.replace(
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(&quot;.*?&quot;|&#39;.*?&#39;|`[^`]*`)|\b(const|let|var|function|return|if|else|for|while|new|class|extends|import|export|from|async|await|try|catch|throw|this|typeof|of|in|default|switch|case|break|continue)\b|\b(\d+(?:\.\d+)?)\b/g,
    (m, com, str, kw, num) => com ? wrap('tk-com', com)
      : str ? wrap('tk-str', str)
      : kw ? wrap('tk-kw', kw)
      : wrap('tk-num', num));
}

/* ── studio bindings ───────────────────────────────────────────────── */
function bindStudio(wrap) {
  const drop = $('[data-cl-drop]', wrap);
  const input = $('[data-cl-input]', wrap);

  drop.onclick = e => { if (!e.target.closest('[data-cl-browse]')) input.click(); };
  drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
  $('[data-cl-browse]', wrap).onclick = e => { e.stopPropagation(); input.click(); };
  input.onchange = () => { handleFiles([...input.files], wrap); input.value = ''; };

  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => handleFiles([...e.dataTransfer.files], wrap));

  $('[data-cl-lang]', wrap).onchange = e => {
    draft.language = e.target.value;
    const langMap = { js: 'js', html: 'html', css: 'css', json: 'json' };
    draft.language = langMap[e.target.value];
    $('[data-cl-ed]', wrap)._refresh();
  };

  $('[data-cl-title]', wrap).oninput = e => { draft.title = e.target.value; };
  $('[data-cl-desc]', wrap).oninput = e => { draft.description = e.target.value; };
  $('[data-cl-cat]', wrap).onchange = e => { draft.category = e.target.value; };
  $$('[data-cl-mode]', wrap).forEach(c => c.onchange = () => {
    draft.modes = $$('[data-cl-mode]:checked', wrap).map(c2 => c2.value);
    if (!draft.modes.length) { c.checked = true; draft.modes = [c.value]; }
  });

  const thumbInput = $('[data-cl-thumb-input]', wrap);
  $('[data-cl-thumb]', wrap).onclick = () => thumbInput.click();
  thumbInput.onchange = async () => {
    const f = thumbInput.files?.[0];
    thumbInput.value = '';
    if (!f) return;
    if (!f.type.startsWith('image/')) { toast('Choose an image file', 'error'); return; }
    if (f.size > 4 * 1048576) { toast('Image too large — max 4 MB', 'error'); return; }
    try {
      const up = await uploadImageFile(f);
      draft.thumbnail = up.secure_url;
    } catch {
      /* offline fallback: small images become data URLs */
      if (f.size > 200 * 1024) { toast('Thumbnail upload failed — use an image under 200 KB or try again later', 'error', 5200); return; }
      draft.thumbnail = await fileToDataUrl(f);
    }
    const btn = $('[data-cl-thumb]', wrap);
    btn.innerHTML = `<img src="${esc(draft.thumbnail)}" alt="Game thumbnail"/>`;
  };

  $('[data-cl-preview]', wrap).onclick = () => previewGame();
  $('[data-cl-draft]', wrap).onclick = () => saveGame('draft');
  $('[data-cl-submit]', wrap).onclick = () => saveGame('submit');
  $('[data-cl-publish]', wrap).onclick = () => saveGame(isAdminNow() ? 'publish' : 'submit');
}

function fileToDataUrl(f) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(f);
  });
}

async function handleFiles(list, wrap) {
  if (!list.length) return;
  for (const f of list) {
    try {
      if (f.name.toLowerCase().endsWith('.zip')) {
        toast(`Unpacking ${f.name}…`, 'info', 1600);
        const entries = await readZip(f);
        for (const [name, bytes] of Object.entries(entries)) {
          await addExtracted(name, bytes, wrap);
        }
      } else {
        await addPlain(f, wrap);
      }
    } catch (e) {
      toast(`${f.name}: ${e.message}`, 'error', 5200);
    }
  }
  renderFileChips(wrap);
}

async function addPlain(f, wrap) {
  if (f.size > MAX_FILE) throw new Error(`file is larger than ${fmtBytes(MAX_FILE)}`);
  const name = f.name;
  if (isTextName(name)) {
    draft.files[name] = { content: bytesToText(new Uint8Array(await f.arrayBuffer())), size: f.size, lang: name.split('.').pop().toLowerCase() };
  } else if (/^(png|jpe?g|gif|webp)$/.test(name.split('.').pop().toLowerCase())) {
    if (f.size > 60 * 1024) throw new Error('images inside the project must be under 60 KB (they\'re embedded in the game document)');
    const dataUrl = await fileToDataUrl(f);
    draft.files[name] = { content: '', dataUrl, size: f.size };
  } else {
    throw new Error('unsupported file type — zip your project or paste code instead');
  }
  checkTotal();
  /* opening an HTML file fills the editor with it */
  if (/\.html?$/i.test(name)) {
    draft.language = 'html';
    const sel = $('[data-cl-lang]', wrap);
    if (sel) sel.value = 'html';
    $('[data-cl-ed]', wrap).querySelector('[data-ed-input]').value = draft.files[name].content;
    draft.code = draft.files[name].content;
    $('[data-cl-ed]', wrap)._refresh();
  }
}

async function addExtracted(name, bytes, wrap) {
  if (bytes.length > MAX_FILE) throw new Error(`${name} is larger than ${fmtBytes(MAX_FILE)}`);
  if (isTextName(name)) {
    draft.files[name] = { content: bytesToText(bytes), size: bytes.length, lang: name.split('.').pop().toLowerCase() };
  } else if (/^(png|jpe?g|gif|webp)$/.test(name.split('.').pop().toLowerCase())) {
    if (bytes.length > 60 * 1024) throw new Error(`${name}: images must be under 60 KB`);
    const b64 = btoa(String.fromCharCode(...bytes.slice(0, 65536)));
    const ext = name.split('.').pop().toLowerCase() === 'jpg' ? 'jpeg' : name.split('.').pop().toLowerCase();
    draft.files[name] = { content: '', dataUrl: `data:image/${ext};base64,${b64}`, size: bytes.length };
  } else {
    return; /* silently skip binaries we can't embed */
  }
  checkTotal();
  if (/^index\.html?$/i.test(name)) {
    draft.language = 'html';
    const sel = $('[data-cl-lang]', wrap);
    if (sel) sel.value = 'html';
    $('[data-cl-ed]', wrap).querySelector('[data-ed-input]').value = draft.files[name].content;
    draft.code = draft.files[name].content;
    $('[data-cl-ed]', wrap)._refresh();
  }
}

function checkTotal() {
  const total = totalBytes();
  if (total > MAX_TOTAL) {
    throw new Error(`project too large for the library (max ${fmtBytes(MAX_TOTAL)}) — remove some files`);
  }
}
function totalBytes() { return Object.values(draft.files).reduce((n, f) => n + (f.size || 0), 0); }

function renderFileChips(wrap) {
  const box = $('[data-cl-files]', wrap);
  const limit = $('[data-cl-limit]', wrap);
  const names = Object.keys(draft.files);
  box.innerHTML = names.length ? names.map(n => {
    const f = draft.files[n];
    const ico = /\.html?$/i.test(n) ? icon('file-code-2') : /\.css$/i.test(n) ? icon('palette') : /\.js|mjs$/i.test(n) ? icon('braces') : f.dataUrl ? icon('image') : icon('file-text');
    return `<span class="cl-chip" data-chip="${esc(n)}">${ico}<span class="cl-chip-info"><b>${esc(n.split('/').pop())}</b><small>${fmtBytes(f.size)}</small></span>
      <button class="cl-chip-x" data-chip-x="${esc(n)}" aria-label="Remove ${esc(n)}">${icon('x')}</button></span>`;
  }).join('') : `<span class="muted" style="font-size:13px">No files yet — drop a ZIP or paste code on the right.</span>`;
  renderIcons(box);
  $$('[data-chip-x]', box).forEach(b => b.onclick = () => {
    delete draft.files[b.dataset.chipX];
    renderFileChips(wrap);
  });
  if (limit) limit.textContent = names.length
    ? `${names.length} file${names.length > 1 ? 's' : ''} · ${fmtBytes(totalBytes())} of ${fmtBytes(MAX_TOTAL)} used`
    : `Up to ${fmtBytes(MAX_TOTAL)} total — ZIP contents are unpacked automatically.`;
}

function hydrateFields(wrap) {
  $('[data-cl-title]', wrap).value = draft.title || '';
  $('[data-cl-desc]', wrap).value = draft.description || '';
  $('[data-cl-cat]', wrap).value = draft.category || 'Arcade';
  $$('[data-cl-mode]', wrap).forEach(c => c.checked = (draft.modes || []).includes(c.value));
  const langSel = $('[data-cl-lang]', wrap);
  langSel.value = draft.language || 'js';
  const ed = $('[data-cl-ed]', wrap);
  const input = ed.querySelector('[data-ed-input]');
  input.value = draft.code || '';
  ed._refresh();
}

/* ── validation & persistence ──────────────────────────────────────── */
function validate() {
  if (!draft.title?.trim()) return 'Give your game a title first.';
  if (!draft.code?.trim() && !Object.keys(draft.files).length) return 'Add your game — paste code or upload files.';
  if (totalBytes() > MAX_TOTAL) return `Project too large — keep it under ${fmtBytes(MAX_TOTAL)}.`;
  return null;
}

async function saveGame(mode) {
  const err = validate();
  if (err) { toast(err, 'error'); return; }
  const payload = {
    title: draft.title.trim(),
    description: draft.description?.trim() || '',
    category: draft.category || 'Arcade',
    modes: draft.modes?.length ? draft.modes : ['solo'],
    thumbnail: draft.thumbnail || '',
    language: draft.language || 'js',
    code: draft.code || '',
    files: draft.files || {},
    bytes: totalBytes(),
  };
  try {
    if (mode === 'draft') {
      const id = await saveSubmission({ id: draft.id, ...payload, status: 'draft' });
      draft.id = id;
      toast('Draft saved', 'success');
      return;
    }
    if (mode === 'publish' && isAdminNow()) {
      /* admin publishes straight to the library */
      const id = await saveSubmission({ id: draft.id, ...payload, status: 'draft' });
      draft.id = id;
      await submitForApproval({ id });
      const { moderateSubmission } = await import('./gamesdb.js');
      await moderateSubmission({ id, ownerId: state.user.uid, title: payload.title }, 'approve');
      toast('Game published to GeeChat Games!', 'success');
      closeCreator();
      bus.emit('games:open');
      return;
    }
    /* everyone else: save + submit for approval */
    const id = await saveSubmission({ id: draft.id, ...payload, status: 'draft' });
    draft.id = id;
    await submitForApproval({ id });
    toast('Submitted for approval — you\'ll be notified once it\'s reviewed', 'success', 5000);
    closeCreator();
    bus.emit('games:open');
  } catch (e) {
    toast(e.message || 'Could not save the game', 'error', 5200);
  }
}

/* ── preview (sandboxed) ───────────────────────────────────────────── */
export function previewGame(existing = null) {
  const src = existing || draft;
  if (!src) return;
  const html = bundlePreview(src.files || {}, src.code || '');
  if (!html || html.length < 20) { toast('Nothing to preview yet', 'info'); return; }
  const m = openModal({
    title: `Preview — ${src.title || 'Untitled game'}`,
    body: `<div class="cl-preview"><iframe class="cl-frame" sandbox="allow-scripts" title="Game preview"></iframe></div>
      <p class="muted" style="font-size:12.5px;margin:10px 0 0">Sandboxed preview — the game cannot access GeeChat, your account or any network data.</p>`,
    wide: true,
  });
  const frame = $('.cl-frame', m.el);
  frame.srcdoc = html;
}

/* ═══════════ COMMUNITY GAME RUNNER ═══════════ */
export function runCommunityGame(game) {
  const html = bundlePreview(game.files || {}, game.code || '');
  if (!html) { toast('This game has no playable code', 'error'); return; }
  bumpGamePlays(game.id).catch(() => { });
  const m = openModal({
    title: game.title || 'Community game',
    body: `<div class="cl-preview tall"><iframe class="cl-frame" sandbox="allow-scripts" title="${esc(game.title || 'Game')}"></iframe></div>
      <div class="row-gap" style="margin-top:10px;justify-content:space-between">
        <span class="muted" style="font-size:12.5px">by ${esc(game.ownerUsername || game.ownerName || 'community')} · sandboxed — no access to GeeChat data</span>
        <button class="btn btn-secondary btn-sm" data-cg-share>${icon('share-2')} Share in chat</button>
      </div>`,
    wide: true,
    onClose: () => { },
  });
  const frame = $('.cl-frame', m.el);
  frame.srcdoc = html;
  renderIcons(m.el);
  $('[data-cg-share]', m.el)?.addEventListener('click', () => {
    m.close();
    import('./gameshare.js').then(mod => mod.shareGameDialog(game));
  });
}

/* share from the game info dialog in the hub */
export async function shareGameToChat(game) {
  const { shareGameDialog } = await import('./gameshare.js');
  shareGameDialog(game);
}
