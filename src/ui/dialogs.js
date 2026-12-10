/**
 * Accessible dialogs: focus trap, Escape to close, click-outside to close,
 * focus restored to the element that opened the dialog, and a promise-based
 * confirm dialog used instead of window.confirm().
 */

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const openStack = [];          // [{ id, returnFocus, onDismiss }]
const dismissHandlers = {};    // id -> function called on Escape / backdrop click

function visibleFocusables(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null && !el.closest('.perm-hidden'));
}

/** Registers what Escape / backdrop click should do for a dialog (defaults to closeDialog). */
function onDialogDismiss(id, handler) {
  dismissHandlers[id] = handler;
}

function openDialog(id, { initialFocus } = {}) {
  const el = document.getElementById(id);
  if (!el) return;
  const already = openStack.find(d => d.id === id);
  if (!already) openStack.push({ id, returnFocus: document.activeElement });
  el.classList.remove('hidden');
  document.body.classList.add('overflow-hidden');
  requestAnimationFrame(() => {
    const target = (initialFocus && el.querySelector(initialFocus)) || visibleFocusables(el).find(f => !f.matches('[aria-label="Close"]')) || visibleFocusables(el)[0];
    if (target) target.focus({ preventScroll: true });
  });
}

function closeDialog(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('hidden');
  const idx = openStack.findIndex(d => d.id === id);
  if (idx >= 0) {
    const [entry] = openStack.splice(idx, 1);
    if (entry.returnFocus && document.contains(entry.returnFocus)) entry.returnFocus.focus({ preventScroll: true });
  }
  if (!openStack.length) document.body.classList.remove('overflow-hidden');
}

function isDialogOpen() {
  return openStack.length > 0;
}

function dismissTopDialog() {
  const top = openStack[openStack.length - 1];
  if (!top) return false;
  (dismissHandlers[top.id] || (() => closeDialog(top.id)))();
  return true;
}

document.addEventListener('keydown', e => {
  const top = openStack[openStack.length - 1];
  if (!top) return;
  // Keys inside the help panel belong to the panel, not the dialog under it.
  if (e.target instanceof Element && e.target.closest('#helpPanel')) return;
  const el = document.getElementById(top.id);
  if (!el || el.classList.contains('hidden')) { openStack.pop(); return; }
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopImmediatePropagation();
    dismissTopDialog();
    return;
  }
  if (e.key === 'Tab') {
    const items = visibleFocusables(el);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || !el.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !el.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
  }
}, true);

document.addEventListener('mousedown', e => {
  const top = openStack[openStack.length - 1];
  if (!top) return;
  const el = document.getElementById(top.id);
  if (el && e.target === el && el.hasAttribute('data-dialog')) dismissTopDialog();
});

/**
 * Promise-based confirmation.
 * @returns {Promise<boolean>}
 */
function confirmDialog({ title = 'Are you sure?', message = '', confirmText = 'Confirm', cancelText = 'Cancel', danger = false } = {}) {
  const dlg = document.getElementById('confirmDialog');
  if (!dlg) return Promise.resolve(window.confirm(message || title));
  document.getElementById('confirmTitle').textContent = title;
  document.getElementById('confirmMessage').textContent = message;
  const ok = document.getElementById('confirmOkBtn');
  const cancel = document.getElementById('confirmCancelBtn');
  ok.textContent = confirmText;
  cancel.textContent = cancelText;
  ok.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
  return new Promise(resolve => {
    const finish = result => {
      ok.onclick = null;
      cancel.onclick = null;
      onDialogDismiss('confirmDialog', null);
      closeDialog('confirmDialog');
      resolve(result);
    };
    ok.onclick = () => finish(true);
    cancel.onclick = () => finish(false);
    onDialogDismiss('confirmDialog', () => finish(false));
    openDialog('confirmDialog', { initialFocus: danger ? '#confirmCancelBtn' : '#confirmOkBtn' });
  });
}

export {
  closeDialog,
  confirmDialog,
  dismissTopDialog,
  isDialogOpen,
  onDialogDismiss,
  openDialog
};
