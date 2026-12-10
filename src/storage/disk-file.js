/**
 * Linked .sqlite file on disk (File System Access API).
 */

import { store } from '../core/store.js';
import { loadDatabaseFromBytes } from '../backup/backup.js';
import { can } from '../staff/permissions.js';
import { DISK_HANDLE_KEY, SAFETY_COPY_KEY, bytesEqual, crc32, disk, idbDelete, idbGet, idbPut, persistSQLiteDatabase, sqliteIsHealthy, summarizeDatabase } from './persistence.js';
import { showNotice } from '../transactions/lifecycle.js';
import { closeDialog, onDialogDismiss, openDialog } from '../ui/dialogs.js';

// -------------------------------------------------------------------------
// LINKED DISK FILE (File System Access API — Chrome / Edge)
// -------------------------------------------------------------------------
const SQLITE_PICKER_TYPES = [{ description: 'LedgerFlow database', accept: { 'application/x-sqlite3': ['.sqlite', '.sqlite3', '.db'] } }];

function diskSupported() {
  return typeof window.showSaveFilePicker === 'function' && typeof window.showOpenFilePicker === 'function';
}

function fmtStamp(d) {
  if (!d) return 'unknown';
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt)) return 'unknown';
  return dt.toLocaleString([], { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

async function rememberDiskLink() {
  if (!disk.handle) return;
  try {
    if (!disk.dirty) disk.lastSyncAt = new Date().toISOString();
    await idbPut(DISK_HANDLE_KEY, { handle: disk.handle, knownModified: disk.knownModified, knownSize: disk.knownSize, fileCrc: disk.fileCrc, lastSyncAt: disk.lastSyncAt });
  } catch (e) {
    console.warn('Could not remember the linked file:', e);
  }
}

// True when the file is no longer what this browser last wrote or loaded:
// another computer (e.g. through OneDrive or Google Drive) has saved it.
async function fileChangedElsewhere() {
  if (!disk.handle || disk.knownModified == null) return false;
  const f = await disk.handle.getFile();
  return f.lastModified !== disk.knownModified || f.size !== disk.knownSize;
}

async function writeToDisk(bytes) {
  if (!disk.handle || disk.status !== 'connected') return;
  try {
    // Never overwrite changes saved on another computer: compare first.
    if (await fileChangedElsewhere()) {
      disk.dirty = true;
      await reconcileDiskFile();
      return;
    }
    // Nothing new (e.g. just after loading the file): leave it untouched, so
    // two computers never keep re-saving the same data to each other.
    const crc = crc32(bytes);
    if (disk.fileCrc === crc && disk.knownModified != null) { disk.dirty = false; await rememberDiskLink(); renderDiskStatus(); return; }
    const w = await disk.handle.createWritable();
    await w.write(bytes);
    await w.close();
    const f = await disk.handle.getFile();
    disk.knownModified = f.lastModified;
    disk.knownSize = f.size;
    disk.fileCrc = crc;
    disk.dirty = false;
    disk.lastSavedAt = new Date();
    disk.error = '';
    await rememberDiskLink();
  } catch (e) {
    disk.dirty = true;
    disk.error = e && e.name === 'NotFoundError' ? 'The file was moved, renamed or deleted.' : (e && e.message) || String(e);
    disk.status = 'error';
    try {
      if ((await disk.handle.queryPermission({ mode: 'readwrite' })) !== 'granted') disk.status = 'needs-permission';
    } catch (_) { /* ignore */ }
    console.warn('Disk file save failed:', e);
  }
  renderDiskStatus();
}

async function linkDiskFile() {
  if (!diskSupported()) {
    showNotice('Saving to a file needs Chrome or Edge on a computer (Windows, Mac or Linux). It works in the installed app, a browser tab or the downloaded .html file; phones and tablets cannot do it.', 'error');
    return;
  }
  let handle;
  try {
    handle = await window.showSaveFilePicker({ suggestedName: 'LedgerFlow-data.sqlite', types: SQLITE_PICKER_TYPES });
  } catch (e) {
    if (e.name !== 'AbortError') showNotice('Could not create the file: ' + e.message, 'error');
    return;
  }
  disk.handle = handle;
  disk.name = handle.name;
  disk.status = 'connected';
  disk.conflict = null;
  disk.knownModified = null; // a new file: write it without comparing
  disk.fileCrc = null;
  await persistSQLiteDatabase();
  if (disk.status === 'connected') {
    showNotice(`Linked to "${handle.name}". Every change is now saved to this file as well.`, 'success');
  } else {
    showNotice(`Could not write to "${handle.name}": ${disk.error}`, 'error');
  }
}

async function openDiskFile() {
  if (!diskSupported()) {
    showNotice('Opening a data file needs Chrome or Edge on a computer (Windows, Mac or Linux). It works in the installed app, a browser tab or the downloaded .html file; phones and tablets cannot do it.', 'error');
    return;
  }
  let handle;
  try {
    [handle] = await window.showOpenFilePicker({ types: SQLITE_PICKER_TYPES, multiple: false });
  } catch (e) {
    if (e.name !== 'AbortError') showNotice('Could not open the file: ' + e.message, 'error');
    return;
  }
  const file = await handle.getFile();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!sqliteIsHealthy(bytes)) {
    showNotice(`"${file.name}" is not a readable LedgerFlow data file.`, 'error');
    return;
  }
  let perm = 'denied';
  try { perm = await handle.requestPermission({ mode: 'readwrite' }); } catch (e) { /* ignore */ }

  await keepSafetyCopy(store.db ? store.db.export() : null, `App data replaced by opening "${file.name}"`);
  disk.handle = handle;
  disk.name = handle.name;
  disk.conflict = null;
  disk.knownModified = file.lastModified;
  disk.knownSize = file.size;
  disk.fileCrc = crc32(bytes);
  disk.dirty = false;
  disk.status = perm === 'granted' ? 'connected' : 'needs-permission';
  if (disk.status !== 'connected') await rememberDiskLink();
  await loadDatabaseFromBytes(bytes);
  renderDiskStatus();
  showNotice(perm === 'granted'
    ? `Opened "${file.name}". Every change is now saved back to it.`
    : `Opened "${file.name}", but Chrome did not allow saving to it. Click Reconnect to allow it.`, perm === 'granted' ? 'success' : 'error');
}

async function unlinkDiskFile() {
  const name = disk.name;
  disk.handle = null;
  disk.name = '';
  disk.status = diskSupported() ? 'none' : 'unsupported';
  disk.conflict = null;
  disk.error = '';
  disk.lastSavedAt = null;
  try { await idbDelete(DISK_HANDLE_KEY); } catch (e) { /* ignore */ }
  closeDiskConflictModal();
  renderDiskStatus();
  showNotice(`Stopped saving to "${name}". The file itself was not changed.`, 'info');
}

async function restoreDiskLink() {
  startDiskWatch();
  if (!diskSupported()) {
    disk.status = 'unsupported';
    renderDiskStatus();
    return;
  }
  let rec = null;
  try { rec = await idbGet(DISK_HANDLE_KEY); } catch (e) { /* ignore */ }
  if (!rec || !rec.handle) {
    renderDiskStatus();
    return;
  }
  disk.handle = rec.handle;
  disk.name = rec.handle.name;
  disk.knownModified = rec.knownModified ?? null;
  disk.knownSize = rec.knownSize ?? null;
  disk.fileCrc = rec.fileCrc ?? null;
  disk.lastSyncAt = rec.lastSyncAt || null;
  // Saved in this browser after the file was last in step: the app has changes the file lacks.
  disk.dirty = !!(store.lastSavedAt && (!rec.lastSyncAt || store.lastSavedAt.getTime() > new Date(rec.lastSyncAt).getTime() + 2000));
  disk.status = 'needs-permission';
  let perm = 'prompt';
  try { perm = await rec.handle.queryPermission({ mode: 'readwrite' }); } catch (e) { /* ignore */ }
  if (perm === 'granted') await reconcileDiskFile();
  renderDiskStatus();
}

// Button: needs a click because Chrome only asks for permission after one.
async function reconnectDiskFile() {
  if (!disk.handle) return linkDiskFile();
  let perm = 'denied';
  try { perm = await disk.handle.requestPermission({ mode: 'readwrite' }); } catch (e) { disk.error = e.message; }
  if (perm !== 'granted') {
    disk.status = 'needs-permission';
    renderDiskStatus();
    showNotice('Chrome did not allow LedgerFlow to use the file. Click Reconnect and choose "Allow".', 'error');
    return;
  }
  await reconcileDiskFile();
  if (disk.status === 'connected') showNotice(`Reconnected to "${disk.name}".`, 'success');
}

async function reconcileDiskFile() {
  let file;
  try {
    file = await disk.handle.getFile();
  } catch (e) {
    disk.status = 'error';
    disk.error = e && e.name === 'NotFoundError' ? 'The file was moved, renamed or deleted.' : (e && e.message) || String(e);
    renderDiskStatus();
    return;
  }
  const fileBytes = new Uint8Array(await file.arrayBuffer());
  const appBytes = store.db ? store.db.export() : null;
  const unchangedSinceOurLastSave = disk.knownModified != null && file.lastModified === disk.knownModified && file.size === disk.knownSize;

  if (bytesEqual(fileBytes, appBytes)) {
    disk.status = 'connected';
    disk.conflict = null;
    disk.knownModified = file.lastModified;
    disk.knownSize = file.size;
    disk.fileCrc = crc32(fileBytes);
    disk.dirty = false;
    await rememberDiskLink();
    renderDiskStatus();
    return;
  }
  // Saved on another computer while this app had nothing unsaved: load it.
  if (!unchangedSinceOurLastSave && disk.knownModified != null && !disk.dirty && fileBytes.length && sqliteIsHealthy(fileBytes)) {
    await loadNewerFile(file, fileBytes);
    return;
  }
  if (fileBytes.length === 0 || unchangedSinceOurLastSave) {
    // The file is empty, or is exactly what this browser last wrote:
    // the app's copy is the continuation, so bring the file up to date.
    disk.status = 'connected';
    disk.conflict = null;
    await persistSQLiteDatabase();
    return;
  }

  // Someone else changed the file (another computer, an older copy put
  // back, etc.) — never overwrite either side without asking.
  disk.status = 'conflict';
  disk.conflict = {
    fileBytes,
    fileModified: new Date(file.lastModified),
    fileSummary: summarizeDatabase(fileBytes),
    fileReadable: sqliteIsHealthy(fileBytes),
    appSaved: store.lastSavedAt,
    appSummary: summarizeDatabase(appBytes)
  };
  renderDiskStatus();
  const locked = document.getElementById('lockScreen') && !document.getElementById('lockScreen').classList.contains('hidden');
  if (!locked) openDiskConflictModal();
}

async function loadNewerFile(file, fileBytes) {
  await keepSafetyCopy(store.db ? store.db.export() : null, `App copy before loading the newer "${disk.name}"`);
  disk.status = 'connected';
  disk.conflict = null;
  disk.knownModified = file.lastModified;
  disk.knownSize = file.size;
  disk.fileCrc = crc32(fileBytes);
  disk.dirty = false;
  disk.lastLoadedAt = new Date();
  await rememberDiskLink();
  const editing = document.querySelector('dialog[open], .dialog[open]');
  await loadDatabaseFromBytes(fileBytes);
  renderDiskStatus();
  showNotice(`Loaded the latest data from "${disk.name}" (saved ${fmtStamp(file.lastModified)}, on another computer or by another copy of LedgerFlow).${editing ? ' A form you had open may need to be opened again.' : ''}`, 'info');
}

// Check the linked file for changes saved elsewhere when you come back to the
// app, and every 20 seconds while it is in front.
let watchTimer = null;
let checking = false;
async function checkDiskFileForChanges() {
  if (checking || disk.status !== 'connected' || !disk.handle || store.saveInFlight) return;
  checking = true;
  try {
    if (await fileChangedElsewhere()) await reconcileDiskFile();
  } catch (e) {
    disk.error = e && e.name === 'NotFoundError' ? 'The file was moved, renamed or deleted.' : (e && e.message) || String(e);
    disk.status = 'error';
    renderDiskStatus();
  } finally {
    checking = false;
  }
}

function startDiskWatch() {
  if (watchTimer) return;
  const onBack = () => { if (document.visibilityState === 'visible') checkDiskFileForChanges(); };
  window.addEventListener('focus', onBack);
  document.addEventListener('visibilitychange', onBack);
  watchTimer = setInterval(() => { if (document.visibilityState === 'visible') checkDiskFileForChanges(); }, 20000);
}

function openDiskConflictModal() {
  const c = disk.conflict;
  const modal = document.getElementById('diskConflictModal');
  if (!c || !modal) return;
  const fileNewer = c.appSaved ? c.fileModified > c.appSaved : true;
  const card = (title, when, s, recommended, extra = '') => `
    <div class="p-3 rounded-xl border ${recommended ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200 bg-slate-50'}">
      <div class="flex items-center justify-between gap-2">
        <div class="text-xs font-bold text-slate-900">${title}</div>
        ${recommended ? '<span class="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Newer</span>' : ''}
      </div>
      <div class="text-[11px] text-slate-600 mt-1">Last saved: <span class="font-semibold">${escapeHTMLSafe(fmtStamp(when))}</span></div>
      <div class="text-[11px] text-slate-600">${s.readable ? `${s.projects} project(s), ${s.transactions} transaction(s)` : '<span class="text-rose-600 font-semibold">Cannot be read</span>'}</div>
      ${extra}
    </div>`;
  document.getElementById('diskConflictBody').innerHTML = `
    <p class="text-xs text-slate-600 leading-relaxed">The file <span class="font-semibold text-slate-900">${escapeHTMLSafe(disk.name)}</span> was changed outside this browser, so it no longer matches the data in the app. Choose which copy to keep. The other one is kept as a safety copy you can download from Backup &amp; Restore.</p>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      ${card('File on disk', c.fileModified, c.fileSummary, c.fileReadable && fileNewer)}
      ${card('Copy in this app', c.appSaved, c.appSummary, !c.fileReadable || !fileNewer)}
    </div>`;
  const useFileBtn = document.getElementById('diskUseFileBtn');
  useFileBtn.disabled = !c.fileReadable;
  useFileBtn.classList.toggle('opacity-50', !c.fileReadable);
  openDialog('diskConflictModal');
}

function closeDiskConflictModal() {
  closeDialog('diskConflictModal');
}

async function resolveDiskConflict(choice) {
  const c = disk.conflict;
  if (!c) return closeDiskConflictModal();
  if (choice === 'file') {
    if (!c.fileReadable) return;
    if (!can('act.restore')) {
      showNotice('Only someone allowed to restore backups can load the file copy. Ask an Administrator.', 'error');
      return;
    }
    await keepSafetyCopy(store.db ? store.db.export() : null, `App copy replaced by "${disk.name}"`);
    disk.status = 'connected';
    disk.conflict = null;
    closeDiskConflictModal();
    await loadDatabaseFromBytes(c.fileBytes);
    showNotice(`Loaded the data from "${disk.name}".`, 'success');
  } else if (choice === 'app') {
    await keepSafetyCopy(c.fileBytes, `File "${disk.name}" overwritten with the app copy`);
    disk.status = 'connected';
    disk.conflict = null;
    // You chose to overwrite the file: accept its current state as the starting point.
    try { const f = await disk.handle.getFile(); disk.knownModified = f.lastModified; disk.knownSize = f.size; disk.fileCrc = null; } catch (e) { /* the save below reports it */ }
    closeDiskConflictModal();
    await persistSQLiteDatabase();
    showNotice(`"${disk.name}" now matches the app.`, 'success');
  } else {
    closeDiskConflictModal();
  }
  renderDiskStatus();
}

async function keepSafetyCopy(bytes, reason) {
  if (!bytes || !bytes.length) return;
  try {
    await idbPut(SAFETY_COPY_KEY, { bytes, at: new Date().toISOString(), reason });
  } catch (e) {
    console.warn('Safety copy not stored:', e);
  }
  renderSafetyCopyLink();
}

async function downloadSafetyCopy() {
  let rec = null;
  try { rec = await idbGet(SAFETY_COPY_KEY); } catch (e) { /* ignore */ }
  if (!rec || !rec.bytes) {
    showNotice('There is no replaced copy to download.', 'info');
    return;
  }
  const blob = new Blob([rec.bytes], { type: 'application/x-sqlite3' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ledgerflow_replaced_copy_${(rec.at || '').slice(0, 10)}.sqlite`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function renderSafetyCopyLink() {
  const el = document.getElementById('safetyCopyRow');
  if (!el) return;
  let rec = null;
  try { rec = await idbGet(SAFETY_COPY_KEY); } catch (e) { /* ignore */ }
  if (!rec || !rec.bytes) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  document.getElementById('safetyCopyText').textContent = `${rec.reason || 'Replaced copy'} — ${fmtStamp(rec.at)}`;
}

function escapeHTMLSafe(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function renderDiskStatus() {
  const chip = document.getElementById('diskStatusChip');
  const banner = document.getElementById('diskFileBanner');
  const panelText = document.getElementById('diskStatusText');
  const linkBtn = document.getElementById('diskLinkBtn');
  const openBtn = document.getElementById('diskOpenBtn');
  const unlinkBtn = document.getElementById('diskUnlinkBtn');
  const unsupported = document.getElementById('diskUnsupportedNote');
  const name = escapeHTMLSafe(disk.name);
  const savedTime = disk.lastSavedAt ? disk.lastSavedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';

  if (chip) {
    const base = 'btn btn-secondary btn-sm max-w-[220px]';
    const states = {
      connected: ['', `<span class="dot bg-emerald-600"></span><span class="truncate">Saved to file${savedTime ? ' ' + savedTime : ''}</span>`, 'openBackupModal()'],
      'needs-permission': ['', '<span class="dot bg-amber-500"></span><span class="truncate">Reconnect data file</span>', 'reconnectDiskFile()'],
      conflict: ['', '<span class="dot bg-amber-500"></span><span class="truncate">Choose copy to keep</span>', 'openDiskConflictModal()'],
      error: ['', '<span class="dot bg-red-600"></span><span class="truncate">File save failed</span>', 'reconnectDiskFile()']
    };
    const st = states[disk.status];
    if (st) {
      chip.className = `${base} ${st[0]}`;
      chip.innerHTML = st[1];
      chip.setAttribute('onclick', st[2]);
      chip.title = disk.status === 'connected' ? `Every change is saved to ${disk.name}` : (disk.error || disk.name);
    } else {
      chip.className = `hidden ${base}`;
    }
  }

  if (banner) {
    let html = '';
    if (disk.status === 'needs-permission') {
      html = `<span>Your data file <b>${name}</b> is linked, but Chrome needs your OK again before LedgerFlow can save to it. Changes are still kept in the browser.</span>
        <button type="button" onclick="reconnectDiskFile()" class="btn btn-secondary btn-sm shrink-0">Reconnect</button>`;
    } else if (disk.status === 'conflict') {
      html = `<span>The file <b>${name}</b> was changed outside this browser. Saving to it is paused until you choose which copy to keep.</span>
        <button type="button" onclick="openDiskConflictModal()" class="btn btn-secondary btn-sm shrink-0">Choose</button>`;
    } else if (disk.status === 'error') {
      html = `<span>Could not save to <b>${name}</b>: ${escapeHTMLSafe(disk.error)} Changes are still kept in the browser.</span>
        <span class="shrink-0 flex gap-2">
          <button type="button" onclick="reconnectDiskFile()" class="btn btn-secondary btn-sm">Try again</button>
          <button type="button" onclick="linkDiskFile()" class="btn btn-ghost btn-sm">Choose a new file</button>
        </span>`;
    }
    banner.innerHTML = html;
    banner.classList.toggle('hidden', !html);
    banner.classList.toggle('flex', !!html);
  }

  if (panelText) {
    const txt = {
      none: 'Not linked. Data is saved in this browser only.',
      unsupported: 'Not available in this browser. Use Chrome or Edge on a computer; it works in the installed app, a browser tab or the .html file. Phones and tablets cannot save to a file, so use the backup download there.',
      'needs-permission': `Linked to ${disk.name}. Click Reconnect to resume saving.`,
      conflict: `Linked to ${disk.name}. Paused: choose which copy to keep.`,
      connected: `Saving every change to ${disk.name}${savedTime ? ` (last ${savedTime})` : ''}.`,
      error: `Linked to ${disk.name}, but the last save failed: ${disk.error}`
    }[disk.status] || '';
    panelText.textContent = txt;
    panelText.className = `text-xs font-medium ${disk.status === 'connected' ? 'text-emerald-700' : disk.status === 'none' || disk.status === 'unsupported' ? 'text-slate-600' : 'text-amber-700'}`;
  }
  const supported = disk.status !== 'unsupported';
  if (linkBtn) linkBtn.classList.toggle('hidden', !supported);
  if (openBtn) openBtn.classList.toggle('hidden', !supported);
  if (unlinkBtn) unlinkBtn.classList.toggle('hidden', !disk.handle);
  if (unsupported) unsupported.classList.toggle('hidden', supported);
  if (linkBtn) linkBtn.textContent = disk.handle ? 'Save to a different file…' : 'Create data file…';
}

window.addEventListener('beforeunload', e => {
  if (store.saveInFlight || store.saveQueued) {
    e.preventDefault();
    e.returnValue = '';
  }
});

onDialogDismiss('diskConflictModal', () => resolveDiskConflict('later'));

export {
  checkDiskFileForChanges,
  SQLITE_PICKER_TYPES,
  closeDiskConflictModal,
  diskSupported,
  downloadSafetyCopy,
  escapeHTMLSafe,
  fmtStamp,
  keepSafetyCopy,
  linkDiskFile,
  openDiskConflictModal,
  openDiskFile,
  reconcileDiskFile,
  reconnectDiskFile,
  rememberDiskLink,
  renderDiskStatus,
  renderSafetyCopyLink,
  resolveDiskConflict,
  restoreDiskLink,
  unlinkDiskFile,
  writeToDisk
};
