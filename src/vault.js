// Vault: session key, decrypted in-memory state, encrypted persistence.
import { useSyncExternalStore } from 'react';
import { db, clearAll } from './db';
import * as C from './crypto';

const TRASH_DAYS = 30;
let DEK = null;
let DEK_RAW = null;
let state = { folders: [], items: [], ready: false };
const listeners = new Set();
const pending = new Map();
const urlCache = new Map();

function emit() {
  state = { ...state };
  listeners.forEach((l) => l());
}
export function useVault() {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state
  );
}
export const getState = () => state;
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : C.b64(C.randomBytes(16)).replace(/[+/=]/g, ''));

// ---------- vault lifecycle ----------
export async function vaultExists() {
  return !!(await db.getMeta('vault'));
}

export async function createVault(password, seed) {
  const salt = C.randomBytes(16);
  const rsalt = C.randomBytes(16);
  const kek = await C.deriveFromPassword(password, salt);
  const { key, raw } = await C.newDEK();
  const recoveryKey = C.newRecoveryKey();
  const rkek = await C.deriveFromRecovery(recoveryKey, rsalt);
  await db.setMeta('vault', {
    v: 1,
    vid: uid(),
    metaAt: Date.now(),
    argon: C.ARGON,
    salt: C.b64(salt),
    wrapped: await C.wrapDEK(kek, raw),
    rsalt: C.b64(rsalt),
    rwrapped: await C.wrapDEK(rkek, raw),
    createdAt: Date.now(),
  });
  DEK = key;
  DEK_RAW = raw;
  state = { folders: [], items: [], ready: true };
  if (seed) for (const f of seed) await saveFolder(f, true);
  await flush();
  emit();
  return recoveryKey;
}

export async function unlock(password) {
  const v = await db.getMeta('vault');
  const kek = await C.deriveFromPassword(password, C.unb64(v.salt), v.argon);
  try {
    ({ key: DEK, raw: DEK_RAW } = await C.unwrapDEK(kek, v.wrapped));
  } catch {
    throw new Error('WRONG_PASSWORD');
  }
  if (!v.vid) await db.setMeta('vault', { ...v, vid: uid(), metaAt: Date.now() });
  await loadAll();
}

// Fingerprint / Windows Hello unlock: the raw data key comes from the device's secure storage
export const rawKeyB64 = () => (DEK_RAW ? C.b64(DEK_RAW) : null);
export async function unlockWithRawKey(b64) {
  const raw = C.unb64(b64);
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
  const recs = await db.allRecords();
  if (recs[0]) await C.decryptJSON(key, recs[0]); // throws if this key doesn't match the vault
  DEK = key;
  DEK_RAW = raw;
  await loadAll();
}

export async function recover(recoveryKey, newPassword) {
  const v = await db.getMeta('vault');
  const rkek = await C.deriveFromRecovery(recoveryKey, C.unb64(v.rsalt));
  let raw;
  try {
    ({ raw } = await C.unwrapDEK(rkek, v.rwrapped));
  } catch {
    throw new Error('WRONG_KEY');
  }
  const salt = C.randomBytes(16);
  const kek = await C.deriveFromPassword(newPassword, salt);
  await db.setMeta('vault', { ...v, metaAt: Date.now(), argon: C.ARGON, salt: C.b64(salt), wrapped: await C.wrapDEK(kek, raw) });
  await unlock(newPassword);
}

export async function changePassword(oldPw, newPw) {
  const v = await db.getMeta('vault');
  const oldKek = await C.deriveFromPassword(oldPw, C.unb64(v.salt), v.argon);
  let raw;
  try {
    ({ raw } = await C.unwrapDEK(oldKek, v.wrapped));
  } catch {
    throw new Error('WRONG_PASSWORD');
  }
  const salt = C.randomBytes(16);
  const kek = await C.deriveFromPassword(newPw, salt);
  await db.setMeta('vault', { ...v, metaAt: Date.now(), argon: C.ARGON, salt: C.b64(salt), wrapped: await C.wrapDEK(kek, raw) });
}

export async function newRecoveryKey(password) {
  const v = await db.getMeta('vault');
  const kek = await C.deriveFromPassword(password, C.unb64(v.salt), v.argon);
  let raw;
  try {
    ({ raw } = await C.unwrapDEK(kek, v.wrapped));
  } catch {
    throw new Error('WRONG_PASSWORD');
  }
  const recoveryKey = C.newRecoveryKey();
  const rsalt = C.randomBytes(16);
  const rkek = await C.deriveFromRecovery(recoveryKey, rsalt);
  await db.setMeta('vault', { ...v, metaAt: Date.now(), rsalt: C.b64(rsalt), rwrapped: await C.wrapDEK(rkek, raw) });
  return recoveryKey;
}

export async function lock() {
  await flush();
  DEK = null;
  DEK_RAW = null;
  urlCache.forEach((u) => URL.revokeObjectURL(u));
  urlCache.clear();
  state = { folders: [], items: [], ready: false };
  emit();
}
export const isUnlocked = () => !!DEK;

async function loadAll() {
  const recs = await db.allRecords();
  const folders = [];
  const items = [];
  for (const r of recs) {
    try {
      const obj = await C.decryptJSON(DEK, r);
      (r.kind === 'folder' ? folders : items).push(obj);
    } catch (e) {
      console.warn('Could not decrypt record', r.id, e);
    }
  }
  state = { folders, items, ready: true };
  await purgeTrash();
  emit();
}

// ---------- persistence ----------
async function persist(obj, kind) {
  const box = await C.encryptJSON(DEK, obj);
  await db.putRecord({ id: obj.id, kind, updatedAt: obj.updatedAt, ...box });
}
function schedule(obj, kind, now) {
  clearTimeout(pending.get(obj.id)?.t);
  if (now) {
    pending.delete(obj.id);
    return persist(obj, kind);
  }
  const t = setTimeout(() => {
    pending.delete(obj.id);
    persist(obj, kind);
  }, 400);
  pending.set(obj.id, { t, obj, kind });
}
export async function flush() {
  const jobs = [...pending.values()];
  pending.clear();
  for (const j of jobs) {
    clearTimeout(j.t);
    await persist(j.obj, j.kind);
  }
}

export function saveFolder(f, now = false) {
  const obj = { ...f, updatedAt: Date.now() };
  const i = state.folders.findIndex((x) => x.id === f.id);
  state.folders = i < 0 ? [...state.folders, obj] : state.folders.map((x) => (x.id === f.id ? obj : x));
  emit();
  return schedule(obj, 'folder', now);
}
// changes made from a list (colour, pin...) keep the note's place in "last edited" order
export const saveItemQuiet = (it) => saveItem(it, false, it.editedAt || it.updatedAt);
export function saveItem(it, now = false, editedAt = undefined) {
  const obj = { ...it, updatedAt: Date.now(), editedAt };
  const i = state.items.findIndex((x) => x.id === it.id);
  state.items = i < 0 ? [obj, ...state.items] : state.items.map((x) => (x.id === it.id ? obj : x));
  emit();
  return schedule(obj, 'item', now);
}

async function addTombs(ids) {
  const t = (await db.getMeta('tombs')) || {};
  const now = Date.now();
  for (const id of ids) t[id] = now;
  await db.setMeta('tombs', t);
}
async function destroyItem(it) {
  const ids = (it.attachments || []).flatMap(chunkIds);
  for (const id of ids) await db.deleteBlob(id);
  await db.deleteRecord(it.id);
  await addTombs([it.id, ...ids.map((x) => 'b:' + x)]);
}
export async function deleteForever(id) {
  const it = state.items.find((x) => x.id === id);
  const f = state.folders.find((x) => x.id === id);
  if (it) {
    await destroyItem(it);
    state.items = state.items.filter((x) => x.id !== id);
  }
  if (f) {
    // the folder, every sub-folder below it, and all their items
    const ids = [id];
    for (let i = 0; i < ids.length; i++) state.folders.filter((x) => x.parentId === ids[i]).forEach((x) => ids.push(x.id));
    const set = new Set(ids);
    for (const child of state.items.filter((x) => set.has(x.folderId))) await destroyItem(child);
    state.items = state.items.filter((x) => !set.has(x.folderId));
    for (const fid of ids) await db.deleteRecord(fid);
    await addTombs(ids);
    state.folders = state.folders.filter((x) => !set.has(x.id));
  }
  emit();
}
export async function emptyTrash() {
  for (const f of state.folders.filter((x) => x.deletedAt)) await deleteForever(f.id);
  for (const it of state.items.filter((x) => x.deletedAt)) await deleteForever(it.id);
}
async function purgeTrash() {
  const limit = Date.now() - TRASH_DAYS * 864e5;
  for (const f of state.folders.filter((x) => x.deletedAt && x.deletedAt < limit)) await deleteForever(f.id);
  for (const it of state.items.filter((x) => x.deletedAt && x.deletedAt < limit)) await deleteForever(it.id);
}
export const TRASH_KEEP_DAYS = TRASH_DAYS;

// ---------- encrypted image attachments ----------
async function compressImage(file, maxSide = 2000) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h };
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function addImage(file) {
  const { bytes, w, h } = await compressImage(file);
  const id = uid();
  const { iv, ct } = await C.encryptBytes(DEK, bytes);
  await db.putBlob({ id, iv, ct });
  return { id, name: file.name || 'image.jpg', w, h, size: bytes.length, type: 'image/jpeg' };
}
// Files are encrypted in 4 MB pieces, so even a 1 GB project archive never has to sit in memory at once.
export const MAX_FILE = 1024 * 1024 * 1024;
export const CHUNK = 4 * 1024 * 1024;
export const IN_MEMORY_LIMIT = 60 * 1024 * 1024; // above this, files are opened/saved piece by piece
export const chunkIds = (a) => (a.chunks ? Array.from({ length: a.chunks }, (_, i) => `${a.id}~${i}`) : [a.id]);

export async function addFile(file, onProgress) {
  if (file.size > MAX_FILE) throw new Error('TOO_BIG');
  const id = uid();
  const name = file.name || 'file';
  const e = name.toLowerCase().split('.').pop();
  const byExt = { pdf: 'application/pdf', zip: 'application/zip', md: 'text/markdown', markdown: 'text/markdown', html: 'text/html', htm: 'text/html', txt: 'text/plain' }[e];
  const type = byExt || file.type || 'application/octet-stream';
  if (file.size <= CHUNK) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { iv, ct } = await C.encryptBytes(DEK, bytes);
    await db.putBlob({ id, iv, ct });
    return { id, name, size: bytes.length, type };
  }
  const chunks = Math.ceil(file.size / CHUNK);
  for (let i = 0; i < chunks; i++) {
    const part = new Uint8Array(await file.slice(i * CHUNK, Math.min(file.size, (i + 1) * CHUNK)).arrayBuffer());
    const { iv, ct } = await C.encryptBytes(DEK, part);
    await db.putBlob({ id: `${id}~${i}`, iv, ct });
    onProgress?.((i + 1) / chunks);
  }
  return { id, name, size: file.size, type, chunks };
}

// one decrypted piece (index i) of an attachment
export async function chunkBytes(a, i) {
  const b = await db.getBlob(a.chunks ? `${a.id}~${i}` : a.id);
  if (!b) throw new Error('MISSING_PART');
  return C.decryptBytes(DEK, b.iv, b.ct);
}
export const partCount = (a) => a.chunks || 1;

export async function blobBytes(id) {
  const b = await db.getBlob(id);
  if (!b) return null;
  return C.decryptBytes(DEK, b.iv, b.ct);
}
// whole attachment in memory (only for files under IN_MEMORY_LIMIT)
export async function attachmentBytes(a) {
  if (!a.chunks) return blobBytes(a.id);
  const out = new Uint8Array(a.size);
  let off = 0;
  for (let i = 0; i < a.chunks; i++) {
    const p = await chunkBytes(a, i);
    out.set(p, off);
    off += p.length;
  }
  return out;
}
export async function removeAttachment(a) {
  for (const id of chunkIds(a)) await db.deleteBlob(id);
  await addTombs(chunkIds(a).map((x) => 'b:' + x));
}

export async function imageURL(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  const b = await db.getBlob(id);
  if (!b) return null;
  const bytes = await C.decryptBytes(DEK, b.iv, b.ct);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
  urlCache.set(id, url);
  return url;
}
export async function removeImage(id) {
  await db.deleteBlob(id);
  await addTombs(['b:' + id]);
  const u = urlCache.get(id);
  if (u) URL.revokeObjectURL(u);
  urlCache.delete(id);
}

// ---------- secondary locks ----------
const opened = new Set();
export const isOpened = (id) => opened.has(id);
export const markOpened = (id) => opened.add(id);
export const clearOpened = () => opened.clear();
export { hashSecret, verifySecret } from './crypto';

// ---------- sync support ----------
export async function syncSnapshot() {
  await flush();
  return {
    vault: await db.getMeta('vault'),
    records: await db.allRecords(),
    tombs: (await db.getMeta('tombs')) || {},
  };
}

// Apply merged data from the cloud: new/newer records, deletions, tombstones and newer vault meta
export async function applySync({ put = [], del = [], tombs, vault }) {
  if (vault) await db.setMeta('vault', vault);
  if (tombs) await db.setMeta('tombs', tombs);
  if (put.length) await db.putRecords(put);
  for (const id of del) await db.deleteRecord(id);
  if (!DEK) return;
  let changed = false;
  for (const r of put) {
    if (pending.has(r.id)) continue; // a local edit is about to be saved; keep it
    let obj;
    try {
      obj = await C.decryptJSON(DEK, r);
    } catch {
      continue;
    }
    const list = r.kind === 'folder' ? 'folders' : 'items';
    const i = state[list].findIndex((x) => x.id === obj.id);
    state[list] = i < 0 ? [...state[list], obj] : state[list].map((x) => (x.id === obj.id ? obj : x));
    changed = true;
  }
  if (del.length) {
    const d = new Set(del);
    state.folders = state.folders.filter((x) => !d.has(x.id));
    state.items = state.items.filter((x) => !d.has(x.id));
    changed = true;
  }
  if (changed) emit();
}

export async function localBlobIds() {
  return (await db.allBlobKeys()).map(String);
}
export async function blobToText(id) {
  const b = await db.getBlob(id);
  return b ? JSON.stringify({ iv: C.b64(b.iv), ct: C.b64(b.ct) }) : null;
}
export async function blobFromText(id, text) {
  const o = JSON.parse(text);
  await db.putBlob({ id, iv: C.unb64(o.iv), ct: C.unb64(o.ct) });
}
export async function dropLocalBlob(id) {
  await db.deleteBlob(id);
}

// First launch on a second device: adopt the vault stored in the cloud
export async function restoreFromCloud(remote, password, wipeLocal = false) {
  const kek = await C.deriveFromPassword(password, C.unb64(remote.vault.salt), remote.vault.argon);
  let unwrapped;
  try {
    unwrapped = await C.unwrapDEK(kek, remote.vault.wrapped);
  } catch {
    throw new Error('WRONG_PASSWORD');
  }
  if (wipeLocal) {
    pending.forEach((p) => clearTimeout(p.t));
    pending.clear();
    urlCache.forEach((u) => URL.revokeObjectURL(u));
    urlCache.clear();
    await clearAll();
  }
  ({ key: DEK, raw: DEK_RAW } = unwrapped);
  await db.setMeta('vault', remote.vault);
  await db.setMeta('tombs', remote.tombs || {});
  await db.putRecords(remote.records || []);
  await loadAll();
}

// Small encrypted settings (e.g. the pCloud token), stored with the data key
export async function saveSecret(name, obj) {
  await db.setMeta('sec:' + name, obj == null ? null : await C.encryptJSON(DEK, obj));
}
export async function loadSecret(name) {
  const box = await db.getMeta('sec:' + name);
  if (!box || !DEK) return null;
  try {
    return await C.decryptJSON(DEK, box);
  } catch {
    return null;
  }
}
