/* GeeChat — media.js
   Media pipeline: validated uploads with live progress + cancel,
   voice recording, and GIF discovery via the KLIPY API. */

import { state, bus } from './store.js';
import { $, toast, esc, fmtBytes, renderIcons } from './ui.js';

/* ── Configuration (owner-adjustable) ──────────────────────────────── */
export const CLOUDINARY_CLOUD_NAME = "l5inkfvz";
export const CLOUDINARY_UPLOAD_PRESET = "GeeChat";

export const LIMITS = {
  image: { maxMB: 10, mimes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic'] },
  video: { maxMB: 60, mimes: ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska'] },
  audio: { maxMB: 20, mimes: ['audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/aac'] },
  file: { maxMB: 15, mimes: ['application/pdf', 'text/plain', 'application/zip', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.ms-excel', 'application/vnd.ms-powerpoint'] },
};

function endpointFor(kind) {
  const base = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}`;
  if (kind === 'image') return `${base}/image/upload`;
  if (kind === 'video' || kind === 'audio') return `${base}/video/upload`;
  return `${base}/raw/upload`;
}

export function validateFile(file, kind) {
  const rule = LIMITS[kind];
  if (!rule) return 'Unsupported file type.';
  if (file.size > rule.maxMB * 1048576) return `File is too large — maximum ${rule.maxMB} MB.`;
  if (rule.mimes.length && file.type && !rule.mimes.includes(file.type)) {
    /* some browsers report empty/odd mime types; accept by extension fallback */
    const ext = file.name?.split('.').pop()?.toLowerCase();
    const okExts = { image: 'jpg jpeg png gif webp heic', video: 'mp4 webm mov mkv', audio: 'webm mp4 mpeg ogg wav aac m4a',
      file: 'pdf txt zip doc docx xls xlsx ppt pptx' };
    if (!file.type || !okExts[kind].includes(ext || '')) return `That ${kind} format isn't supported.`;
  }
  return null;
}

/* ── Core upload (XHR for progress + cancellation) ──────────────────── */
export function uploadToCloud(file, kind, { folder = 'geechat', onProgress, signalId } = {}) {
  return new Promise((resolve, reject) => {
    const err = validateFile(file, kind);
    if (err) return reject(new Error(err));

    const xhr = new XMLHttpRequest();
    if (signalId) activeUploads.set(signalId, xhr);

    const fd = new FormData();
    fd.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
    fd.append('folder', folder);
    fd.append('file', file);

    xhr.open('POST', endpointFor(kind));
    xhr.upload.onprogress = e => {
      if (e.lengthComputable && onProgress) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onerror = () => { activeUploads.delete(signalId); reject(new Error('Network error during upload — check your connection.')); };
    xhr.onabort = () => { activeUploads.delete(signalId); reject(new Error('Upload cancelled.')); };
    xhr.onload = () => {
      activeUploads.delete(signalId);
      try {
        const res = JSON.parse(xhr.responseText);
        if (xhr.status >= 200 && xhr.status < 300 && res.secure_url) {
          resolve({
            secure_url: res.secure_url,
            public_id: res.public_id,
            resource_type: res.resource_type || kind,
            format: res.format || '',
            bytes: res.bytes || file.size,
            duration: res.duration || null,
            original: file,
          });
        } else {
          reject(new Error(res?.error?.message || `Upload failed (${xhr.status}).`));
        }
      } catch {
        reject(new Error('Upload failed — unexpected server response.'));
      }
    };
    xhr.send(fd);
  });
}

const activeUploads = new Map();
export function cancelUpload(signalId) {
  const xhr = activeUploads.get(signalId);
  if (xhr) xhr.abort();
}

/* ── Kind detection + friendly wrappers ────────────────────────────── */
export function detectKind(file) {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if (file.type.startsWith('audio/')) return 'audio';
  return 'file';
}

export async function uploadImageFile(file, nameFn, onProgress) {
  return uploadToCloud(file, 'image', { onProgress });
}
export async function uploadAny(file, onProgress, signalId) {
  const kind = detectKind(file);
  return { kind, result: await uploadToCloud(file, kind, { onProgress, signalId }) };
}

/* Optimised delivery URLs for images (original kept in message record). */
export function imgThumb(url, w = 640) {
  return url ? url.replace('/upload/', `/upload/f_auto,q_auto,w_${w}/`) : url;
}

/* ── Voice recording ───────────────────────────────────────────────── */
let recorder = null, chunks = [], recStream = null, recStart = 0, recTimer = null;

export async function startRecording(onTick) {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new Error('Voice messages aren\'t supported by this browser.');
  }
  recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(m => MediaRecorder.isTypeSupported(m)) || '';
  recorder = new MediaRecorder(recStream, mime ? { mimeType: mime } : undefined);
  chunks = [];
  recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  recorder.start(250);
  recStart = Date.now();
  recTimer = setInterval(() => onTick?.(Date.now() - recStart), 200);
  return true;
}

export async function stopRecording(cancel = false) {
  return new Promise(resolve => {
    clearInterval(recTimer);
    const ms = Date.now() - recStart;
    if (!recorder || recorder.state === 'inactive') return resolve(null);
    recorder.onstop = () => {
      recStream?.getTracks().forEach(t => t.stop());
      const blob = cancel || ms < 700 ? null : new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      const ext = (recorder.mimeType || '').includes('mp4') ? 'm4a' : 'webm';
      recorder = null; recStream = null;
      resolve(blob ? { blob, ms, ext } : null);
    };
    cancel ? recorder.stop() : recorder.stop();
  });
}
export function recordingDuration() { return Date.now() - recStart; }

/* ── File pickers ──────────────────────────────────────────────────── */
export function pickFile(accept, cb) {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = accept;
  inp.style.display = 'none';
  document.body.appendChild(inp);
  inp.addEventListener('change', () => {
    const f = inp.files?.[0];
    if (f) cb(f);
    inp.remove();
  });
  inp.click();
}

/* GIF/sticker discovery moved to klipy.js (credential lives in Firestore,
   never in source). chat.js imports the picker from there directly. */
