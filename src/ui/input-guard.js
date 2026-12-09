/**
 * Input guard: stops on-screen content being highlighted, copied, dragged or
 * inspected with the mouse and keyboard.
 *
 * - Text selection is blocked everywhere except editable form fields.
 * - The browser right-click menu is disabled everywhere.
 * - Copy, cut and Select All work only inside editable form fields.
 * - Nothing can be dragged out of the app.
 * - Browser shortcuts for Save page, View source, Print and developer tools
 *   are blocked. The app's own Print / PDF buttons and exports still work.
 *
 * This is a deterrent for everyday use, not a security boundary: browser
 * menus and extensions outside the page can still reach the content.
 */

const EDITABLE_INPUT_TYPES = new Set([
  'text', 'search', 'email', 'tel', 'url', 'number', 'password', 'date',
  'datetime-local', 'month', 'week', 'time'
]);

function isEditableField(target) {
  const el = target instanceof Element ? target : target?.parentElement;
  if (!el) return false;
  const field = el.closest('input, textarea, [contenteditable=""], [contenteditable="true"]');
  if (!field) return false;
  if (field.tagName === 'TEXTAREA') return true;
  if (field.tagName === 'INPUT') return EDITABLE_INPUT_TYPES.has((field.type || 'text').toLowerCase());
  return true;
}

function activeIsEditable() {
  return isEditableField(document.activeElement);
}

function block(e) {
  e.preventDefault();
  e.stopPropagation();
}

function onKeyDown(e) {
  const key = (e.key || '').toLowerCase();
  const mod = e.ctrlKey || e.metaKey;

  // Developer tools: F12, Ctrl+Shift+I / J / C, Cmd+Option+I / J / C
  // (Allowed under `npm run dev` so problems can be diagnosed.)
  if (!import.meta.env.DEV) {
    if (key === 'f12') return block(e);
    if (mod && (e.shiftKey || e.altKey) && ['i', 'j', 'c'].includes(key)) return block(e);
  }

  if (!mod) return;
  // Save page, view source, browser print
  if (['s', 'u', 'p'].includes(key)) return block(e);
  // Select all, copy, cut: only inside editable fields
  if (['a', 'c', 'x'].includes(key) && !activeIsEditable()) return block(e);
}

function onCopyOrCut(e) {
  if (!isEditableField(e.target) && !activeIsEditable()) block(e);
}

function onSelectStart(e) {
  if (!isEditableField(e.target)) e.preventDefault();
}

function clearStraySelection() {
  if (activeIsEditable()) return;
  const sel = window.getSelection && window.getSelection();
  if (sel && sel.rangeCount && !sel.isCollapsed) sel.removeAllRanges();
}

export function installInputGuard() {
  if (window.__lfInputGuard) return;
  window.__lfInputGuard = true;
  document.documentElement.classList.add('lf-guarded');
  window.addEventListener('contextmenu', block, true);
  window.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('copy', onCopyOrCut, true);
  document.addEventListener('cut', onCopyOrCut, true);
  document.addEventListener('dragstart', block, true);
  document.addEventListener('selectstart', onSelectStart, true);
  document.addEventListener('selectionchange', clearStraySelection);
}

installInputGuard();
