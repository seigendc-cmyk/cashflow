/**
 * Two checked browser copies (A/B slots) with CRC validation.
 */

import { store } from '../core/store.js';
import { IDB_DB_NAME, IDB_RECORD_KEY, IDB_STORE_NAME, LS_FALLBACK_KEY } from '../core/store.js';
import { renderDiskStatus, writeToDisk } from './disk-file.js';
import { backupAfterSave } from './backup-folder.js';

// =========================================================================
// STORAGE ENGINE: TWO CHECKED BROWSER COPIES (A/B) + LINKED DISK FILE
// -------------------------------------------------------------------------
// Every save is written to the OLDER of two IndexedDB slots, with a
// sequence number, size and CRC-32. A save cut off part-way can only
// damage the slot being written; the other slot still holds the last
// good save. On load the newest copy that passes its checks (and SQLite's
// own quick_check) wins. When a .sqlite file on disk is linked, the same
// bytes are written there too (Chrome writes a temp file and swaps it in,
// so the file is either the old or the new version, never half).
// =========================================================================
const SLOT_KEYS = ['slot_A', 'slot_B'];
const DISK_HANDLE_KEY = 'disk_file_link';
const SAFETY_COPY_KEY = 'replaced_copy';
const LS_SNAPSHOT_KEY = 'ledgerflow_sqlite_v3';
const LS_SNAPSHOT_MAX_BYTES = 1.5 * 1024 * 1024;

store.saveSeq = 0;
store.lastSlotIndex = 1;          // so the first save goes to slot_A
store.saveInFlight = null;
store.saveQueued = null;
store.legacyCopiesCleared = false;
store.storageLoadReport = { source: null, savedAt: null, usedOlderCopy: false, allDamaged: false };
store.idbConnection = null;

// status: none | unsupported | needs-permission | conflict | connected | error
// fileCrc: checksum of what the file holds as far as we know; dirty: the app has
// changes not yet in the file; lastSyncAt: when app and file last matched.
const disk = { handle: null, name: '', status: 'none', lastSavedAt: null, error: '', knownModified: null, knownSize: null, conflict: null, fileCrc: null, dirty: false, lastSyncAt: null };

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function looksLikeSQLite(bytes) {
  if (!bytes || bytes.length < 100) return false;
  const sig = 'SQLite format 3';
  for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig.charCodeAt(i)) return false;
  return bytes[15] === 0;
}

function sqliteIsHealthy(bytes) {
  if (!looksLikeSQLite(bytes) || !store.SQL) return false;
  let probe = null;
  try {
    probe = new store.SQL.Database(bytes);
    const r = probe.exec('PRAGMA quick_check;');
    return !!(r.length && r[0].values[0][0] === 'ok');
  } catch (e) {
    return false;
  } finally {
    if (probe) probe.close();
  }
}

function summarizeDatabase(bytes) {
  const out = { projects: 0, transactions: 0, lastActivity: null, readable: false };
  if (!bytes || !store.SQL) return out;
  let probe = null;
  try {
    probe = new store.SQL.Database(bytes);
    out.readable = true;
    const one = sql => { try { const r = probe.exec(sql); return r.length ? r[0].values[0][0] : null; } catch (e) { return null; } };
    out.projects = one('SELECT COUNT(*) FROM projects') || 0;
    out.transactions = one('SELECT COUNT(*) FROM transactions') || 0;
    out.lastActivity = one('SELECT MAX(created_at) FROM transaction_audit_log');
  } catch (e) {
    out.readable = false;
  } finally {
    if (probe) probe.close();
  }
  return out;
}

function openIDB() {
  if (store.idbConnection) return store.idbConnection;
  store.idbConnection = new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const idb = req.result;
      if (!idb.objectStoreNames.contains(IDB_STORE_NAME)) {
        idb.createObjectStore(IDB_STORE_NAME);
      }
    };
    req.onsuccess = () => {
      const conn = req.result;
      conn.onclose = () => { store.idbConnection = null; };
      conn.onversionchange = () => { conn.close(); store.idbConnection = null; };
      resolve(conn);
    };
    req.onerror = () => reject(req.error);
  }).catch(err => {
    store.idbConnection = null;
    throw err;
  });
  return store.idbConnection;
}

async function idbGet(key) {
  const idb = await openIDB();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(IDB_STORE_NAME, 'readonly');
    const req = tx.objectStore(IDB_STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result === undefined ? null : req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbWrite(key, value, remove = false) {
  const idb = await openIDB();
  return new Promise((resolve, reject) => {
    let tx;
    try {
      // 'strict' asks the browser to flush to disk before reporting success.
      tx = idb.transaction(IDB_STORE_NAME, 'readwrite', { durability: 'strict' });
    } catch (e) {
      tx = idb.transaction(IDB_STORE_NAME, 'readwrite');
    }
    const store = tx.objectStore(IDB_STORE_NAME);
    if (remove) store.delete(key); else store.put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Save was interrupted'));
  });
}
const idbPut = (key, value) => idbWrite(key, value);
const idbDelete = key => idbWrite(key, null, true);

async function loadBinaryFromStorage() {
  const candidates = [];
  try {
    for (let i = 0; i < SLOT_KEYS.length; i++) {
      const rec = await idbGet(SLOT_KEYS[i]);
      if (rec && rec.bytes) {
        candidates.push({ source: `browser copy ${i === 0 ? 'A' : 'B'}`, slot: i, seq: rec.seq || 0, savedAt: rec.savedAt || null, bytes: new Uint8Array(rec.bytes), crc: rec.crc, size: rec.size });
      }
    }
    const legacy = await idbGet(IDB_RECORD_KEY);
    if (legacy) candidates.push({ source: 'older browser save', seq: -1, bytes: new Uint8Array(legacy), crc: null });
  } catch (e) {
    console.warn('IndexedDB read failed:', e);
  }

  try {
    const v3 = localStorage.getItem(LS_SNAPSHOT_KEY);
    if (v3 && v3.startsWith('LF3|')) {
      const [, seq, crc, savedAt, b64] = v3.split('|');
      const bytes = base64ToBytes(b64);
      candidates.push({ source: 'browser mirror copy', seq: Number(seq) || 0, savedAt, bytes, crc: Number(crc), size: bytes.length });
    }
    const legacyB64 = localStorage.getItem(LS_FALLBACK_KEY);
    if (legacyB64) candidates.push({ source: 'older browser mirror', seq: -2, bytes: base64ToBytes(legacyB64), crc: null });
  } catch (e) {
    console.warn('Mirror copy read failed:', e);
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.seq - a.seq);
  const newestSeq = candidates[0].seq;
  store.saveSeq = Math.max(0, newestSeq);

  for (const c of candidates) {
    const checksumOk = c.crc == null || (c.bytes.length === c.size && crc32(c.bytes) === c.crc);
    if (checksumOk && sqliteIsHealthy(c.bytes)) {
      if (c.slot !== undefined) store.lastSlotIndex = c.slot;
      store.storageLoadReport = { source: c.source, savedAt: c.savedAt, usedOlderCopy: c.seq < newestSeq, allDamaged: false };
      if (c.savedAt) store.lastSavedAt = new Date(c.savedAt);
      return c.bytes;
    }
    console.warn('Skipped a damaged saved copy:', c.source);
  }

  // Nothing usable: park the newest damaged copy so it is not overwritten.
  store.storageLoadReport = { source: null, savedAt: null, usedOlderCopy: false, allDamaged: true };
  try {
    await idbPut(SAFETY_COPY_KEY, { bytes: candidates[0].bytes, at: new Date().toISOString(), reason: 'Damaged browser copy found at start-up' });
  } catch (e) { /* ignore */ }
  return null;
}

function persistSQLiteDatabase() {
  if (!store.db) return Promise.resolve();
  if (store.saveInFlight) {
    // One save at a time; changes made meanwhile go out in the next one.
    if (!store.saveQueued) {
      store.saveQueued = store.saveInFlight.catch(() => {}).then(() => {
        store.saveQueued = null;
        return runSave();
      });
    }
    return store.saveQueued;
  }
  return runSave();
}

function runSave() {
  if (!store.db) return Promise.resolve();
  const bytes = store.db.export();
  store.saveInFlight = writeSnapshot(bytes).finally(() => { store.saveInFlight = null; });
  return store.saveInFlight;
}

async function writeSnapshot(bytes) {
  const savedAt = new Date();
  store.saveSeq += 1;
  const seq = store.saveSeq;
  const slotIndex = store.lastSlotIndex === 0 ? 1 : 0;
  const crc = crc32(bytes);
  let browserOk = false;

  try {
    await idbPut(SLOT_KEYS[slotIndex], { bytes, seq, savedAt: savedAt.toISOString(), size: bytes.length, crc });
    store.lastSlotIndex = slotIndex;
    browserOk = true;
  } catch (e) {
    console.warn('Browser copy save failed:', e);
  }

  // Small databases are mirrored to localStorage as a third copy.
  if (bytes.length <= LS_SNAPSHOT_MAX_BYTES) {
    try {
      localStorage.setItem(LS_SNAPSHOT_KEY, `LF3|${seq}|${crc}|${savedAt.toISOString()}|${bytesToBase64(bytes)}`);
      browserOk = true;
    } catch (e) {
      // Quota full: the older mirror stays; it has a lower sequence number.
    }
  }

  if (browserOk) {
    store.lastSavedAt = savedAt;
    if (!store.legacyCopiesCleared && seq >= 2) {
      store.legacyCopiesCleared = true;
      try { await idbDelete(IDB_RECORD_KEY); } catch (e) { /* ignore */ }
      try { localStorage.removeItem(LS_FALLBACK_KEY); } catch (e) { /* ignore */ }
    }
  }

  await writeToDisk(bytes);
  // Dated copy and change log in the backup folder, without holding up the save.
  store.backupInFlight = backupAfterSave(bytes);
  updateSQLiteStatusBadge();
}

function updateSQLiteStatusBadge() {
  const el = document.getElementById('backupLastSavedText');
  if (el) {
    el.textContent = store.lastSavedAt
      ? `Saved ${store.lastSavedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
      : 'Auto-saved locally';
  }
  renderDiskStatus();
}

export {
  CRC_TABLE,
  DISK_HANDLE_KEY,
  LS_SNAPSHOT_KEY,
  LS_SNAPSHOT_MAX_BYTES,
  SAFETY_COPY_KEY,
  SLOT_KEYS,
  base64ToBytes,
  bytesEqual,
  bytesToBase64,
  crc32,
  disk,
  idbDelete,
  idbGet,
  idbPut,
  idbWrite,
  loadBinaryFromStorage,
  looksLikeSQLite,
  openIDB,
  persistSQLiteDatabase,
  runSave,
  sqliteIsHealthy,
  summarizeDatabase,
  updateSQLiteStatusBadge,
  writeSnapshot
};
