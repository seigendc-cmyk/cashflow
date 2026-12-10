/**
 * Automatic backups and change log in a folder you choose (File System
 * Access API — Chrome / Edge on a computer, in the installed app, a browser
 * tab or the .html file).
 *
 * After every save LedgerFlow writes, in that folder:
 *   LedgerFlow-backup-YYYY-MM-DD_HH-MM-SS.sqlite   a dated copy of all data
 *                                                   (the newest N are kept)
 *   LedgerFlow-change-log.csv                       every change, one row each
 *                                                   (who, when, what), for Excel
 *
 * The folder can be inside OneDrive or Google Drive so copies also reach
 * the cloud. Rows already in the log (for example written by another
 * computer) are not added twice.
 */

import { store } from '../core/store.js';
import { queryAllObjects } from './database.js';
import { crc32, idbDelete, idbGet, idbPut } from './persistence.js';
import { showNotice } from '../transactions/lifecycle.js';

const FOLDER_KEY = 'lf_backup_folder';
const BACKUP_RE = /^LedgerFlow-backup-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.sqlite$/;
const LOG_NAME = 'LedgerFlow-change-log.csv';
const KEEP_CHOICES = [20, 50, 100, 250, 500];
const LOG_HEADER = ['Log ID', 'Date and time', 'User', 'Project', 'Action', 'Reference', 'From status', 'To status', 'Amount', 'Details', 'Entry ID'];

const folder = {
  handle: null,
  name: '',
  status: 'none', // none | connected | needs-permission | error | unsupported
  keep: 50,
  lastBackupAt: null,
  lastBackupName: '',
  lastCrc: null,
  error: '',
  logIds: null, // Set of log ids already in the CSV
  logModified: null
};

let busy = null;
let pending = null;

function folderSupported() {
  return typeof window.showDirectoryPicker === 'function';
}

const pad = n => String(n).padStart(2, '0');
function stampName(d) {
  return `LedgerFlow-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.sqlite`;
}

async function remember() {
  if (!folder.handle) return;
  try {
    await idbPut(FOLDER_KEY, { handle: folder.handle, keep: folder.keep, lastBackupAt: folder.lastBackupAt ? folder.lastBackupAt.toISOString() : null, lastBackupName: folder.lastBackupName, lastCrc: folder.lastCrc });
  } catch (e) {
    console.warn('Could not remember the backup folder:', e);
  }
}

function failed(e) {
  folder.error = e && e.name === 'NotFoundError' ? 'The folder was moved, renamed or deleted.' : (e && e.message) || String(e);
  folder.status = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'needs-permission' : 'error';
  console.warn('Backup folder:', e);
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------
async function writeBackup(bytes) {
  const crc = crc32(bytes);
  if (crc === folder.lastCrc) return false; // nothing changed since the last copy
  const now = new Date();
  const name = stampName(now);
  const fh = await folder.handle.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
  folder.lastCrc = crc;
  folder.lastBackupAt = now;
  folder.lastBackupName = name;
  await pruneBackups();
  return true;
}

async function listBackups() {
  const names = [];
  for await (const [name, h] of folder.handle.entries()) {
    if (h.kind === 'file' && BACKUP_RE.test(name)) names.push(name);
  }
  return names.sort();
}

async function pruneBackups() {
  const names = await listBackups();
  const extra = names.length - folder.keep;
  for (let i = 0; i < extra; i++) {
    try { await folder.handle.removeEntry(names[i]); } catch (e) { console.warn('Could not remove old backup', names[i], e); }
  }
}

// ---------------------------------------------------------------------------
// Change log (CSV, appended)
// ---------------------------------------------------------------------------
const csv = v => {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function readLogIds(fh) {
  const f = await fh.getFile();
  if (folder.logIds && folder.logModified === f.lastModified) return { ids: folder.logIds, size: f.size };
  const ids = new Set();
  if (f.size) {
    const text = await f.text();
    for (const line of text.split(/\r?\n/)) {
      const id = line.split(',', 1)[0];
      if (id && id !== 'Log ID') ids.add(id);
    }
  }
  folder.logIds = ids;
  folder.logModified = f.lastModified;
  return { ids, size: f.size };
}

async function appendChangeLog() {
  if (!store.db) return 0;
  const fh = await folder.handle.getFileHandle(LOG_NAME, { create: true });
  const { ids, size } = await readLogIds(fh);
  const projects = new Map(queryAllObjects('SELECT id, name FROM projects;').map(p => [p.id, p.name]));
  const rows = queryAllObjects('SELECT * FROM transaction_audit_log ORDER BY created_at ASC, id ASC;').filter(r => r.id && !ids.has(r.id));
  if (!rows.length && size) return 0;
  const lines = [];
  if (!size) lines.push(LOG_HEADER.join(','));
  for (const r of rows) {
    lines.push([r.id, r.created_at ? new Date(r.created_at).toLocaleString() : '', r.actor || '', projects.get(r.project_id) || r.project_id || '',
      r.action, r.tx_ref || '', r.from_status || '', r.to_status || '', Number(r.amount || 0).toFixed(2), r.details || '', r.tx_id || ''].map(csv).join(','));
  }
  const w = await fh.createWritable({ keepExistingData: true });
  await w.seek(size);
  // Excel reads a UTF-8 CSV correctly when it starts with a byte-order mark.
  await w.write((size ? '' : '﻿') + lines.join('\r\n') + '\r\n');
  await w.close();
  rows.forEach(r => ids.add(r.id));
  folder.logModified = (await fh.getFile()).lastModified;
  return rows.length;
}

// ---------------------------------------------------------------------------
// Called after every save (from persistence). Saves run one at a time; if
// several arrive while one is writing, only the latest is written next.
// ---------------------------------------------------------------------------
function backupAfterSave(bytes) {
  if (!folder.handle || folder.status !== 'connected' || !bytes) return Promise.resolve();
  pending = bytes;
  if (busy) return busy;
  busy = (async () => {
    while (pending) {
      const b = pending;
      pending = null;
      try {
        await writeBackup(b);
        await appendChangeLog();
        folder.error = '';
        await remember();
      } catch (e) {
        failed(e);
        break;
      }
    }
  })().finally(() => { busy = null; renderBackupFolderStatus(); });
  return busy;
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------
async function chooseBackupFolder() {
  if (!folderSupported()) {
    showNotice('Automatic backups to a folder need Chrome or Edge on a computer. On phones and tablets, use Download backup file.', 'error');
    return;
  }
  let handle;
  try {
    handle = await window.showDirectoryPicker({ id: 'ledgerflow-backups', mode: 'readwrite', startIn: 'documents' });
  } catch (e) {
    if (e.name !== 'AbortError') showNotice('Could not use that folder: ' + e.message, 'error');
    return;
  }
  folder.handle = handle;
  folder.name = handle.name;
  folder.status = 'connected';
  folder.lastCrc = null;
  folder.logIds = null;
  await remember();
  await backupAfterSave(store.db ? store.db.export() : null);
  renderBackupFolderStatus();
  if (folder.status === 'connected') showNotice(`Backing up to the folder "${handle.name}" after every change, with a change log. The newest ${folder.keep} copies are kept.`, 'success');
  else showNotice(`Could not write to "${handle.name}": ${folder.error}`, 'error');
}

async function reconnectBackupFolder() {
  if (!folder.handle) return chooseBackupFolder();
  let perm = 'denied';
  try { perm = await folder.handle.requestPermission({ mode: 'readwrite' }); } catch (e) { folder.error = e.message; }
  if (perm !== 'granted') {
    folder.status = 'needs-permission';
    renderBackupFolderStatus();
    showNotice('Chrome did not allow LedgerFlow to use the backup folder. Click Reconnect and choose "Allow".', 'error');
    return;
  }
  folder.status = 'connected';
  await backupAfterSave(store.db ? store.db.export() : null);
  renderBackupFolderStatus();
  if (folder.status === 'connected') showNotice(`Backups to "${folder.name}" resumed.`, 'success');
}

async function stopBackupFolder() {
  const name = folder.name;
  Object.assign(folder, { handle: null, name: '', status: folderSupported() ? 'none' : 'unsupported', lastBackupAt: null, lastBackupName: '', lastCrc: null, error: '', logIds: null, logModified: null });
  try { await idbDelete(FOLDER_KEY); } catch (e) { /* ignore */ }
  renderBackupFolderStatus();
  showNotice(`Stopped backing up to "${name}". The copies already there were kept.`, 'info');
}

async function setBackupKeep(value) {
  const n = Number(value);
  folder.keep = KEEP_CHOICES.includes(n) ? n : 50;
  await remember();
  if (folder.handle && folder.status === 'connected') {
    try { await pruneBackups(); } catch (e) { failed(e); }
  }
  renderBackupFolderStatus();
}

async function restoreBackupFolder() {
  if (!folderSupported()) { folder.status = 'unsupported'; renderBackupFolderStatus(); return; }
  let rec = null;
  try { rec = await idbGet(FOLDER_KEY); } catch (e) { /* ignore */ }
  if (!rec || !rec.handle) { renderBackupFolderStatus(); return; }
  folder.handle = rec.handle;
  folder.name = rec.handle.name;
  folder.keep = KEEP_CHOICES.includes(rec.keep) ? rec.keep : 50;
  folder.lastBackupAt = rec.lastBackupAt ? new Date(rec.lastBackupAt) : null;
  folder.lastBackupName = rec.lastBackupName || '';
  folder.lastCrc = rec.lastCrc ?? null;
  let perm = 'prompt';
  try { perm = await rec.handle.queryPermission({ mode: 'readwrite' }); } catch (e) { /* ignore */ }
  folder.status = perm === 'granted' ? 'connected' : 'needs-permission';
  renderBackupFolderStatus();
}

function backupFolderStatus() {
  return { status: folder.status, name: folder.name, keep: folder.keep, lastBackupAt: folder.lastBackupAt, lastBackupName: folder.lastBackupName, error: folder.error };
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function renderBackupFolderStatus() {
  const text = document.getElementById('backupFolderStatus');
  if (!text) return;
  const choose = document.getElementById('backupFolderChooseBtn');
  const reconnect = document.getElementById('backupFolderReconnectBtn');
  const stop = document.getElementById('backupFolderStopBtn');
  const keep = document.getElementById('backupKeepSelect');
  const dot = document.getElementById('backupFolderDot');
  const when = folder.lastBackupAt ? folder.lastBackupAt.toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
  const msgs = {
    none: 'Not set up. Choose a folder to keep a dated copy after every change and a change log.',
    unsupported: 'Not available in this browser. Use Chrome or Edge on a computer; on phones and tablets use Download backup file.',
    connected: `Backing up to <b class="font-medium text-zinc-900">${esc(folder.name)}</b> after every change.${when ? ` Last copy ${esc(when)}.` : ''} Change log: ${LOG_NAME}.`,
    'needs-permission': `Backups to <b class="font-medium text-zinc-900">${esc(folder.name)}</b> are paused until you click Reconnect (Chrome asks again after it restarts).`,
    error: `Backups to <b class="font-medium text-zinc-900">${esc(folder.name)}</b> stopped: ${esc(folder.error)}`
  };
  text.innerHTML = msgs[folder.status] || msgs.none;
  if (dot) dot.className = `dot shrink-0 ${folder.status === 'connected' ? 'bg-emerald-500' : folder.status === 'none' ? 'bg-zinc-400' : 'bg-amber-500'}`;
  if (choose) { choose.classList.toggle('hidden', folder.status === 'unsupported'); choose.textContent = folder.handle ? 'Change folder…' : 'Choose backup folder…'; }
  if (reconnect) reconnect.classList.toggle('hidden', !(folder.handle && (folder.status === 'needs-permission' || folder.status === 'error')));
  if (stop) stop.classList.toggle('hidden', !folder.handle);
  if (keep) { keep.value = String(folder.keep); keep.disabled = folder.status === 'unsupported'; }
  // Nothing to keep where folders are not available (phones and tablets)
  document.getElementById('backupKeepRow')?.classList.toggle('hidden', folder.status === 'unsupported');
}

export {
  KEEP_CHOICES,
  LOG_NAME,
  backupAfterSave,
  backupFolderStatus,
  chooseBackupFolder,
  reconnectBackupFolder,
  renderBackupFolderStatus,
  restoreBackupFolder,
  setBackupKeep,
  stopBackupFolder
};
