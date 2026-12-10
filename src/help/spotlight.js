/**
 * "Show me": dims the screen except for one control and puts a short note
 * beside it. Targets are elements with data-help="<id>". If the control is
 * on another screen, LedgerFlow goes there first (through the same route
 * as "Take me there", so permission checks apply).
 */
import { goToHelpRoute } from './help-panel.js';

const PAD = 6;
const GAP = 10;

// Where each target lives, for when a page doesn't say. "<slot>-..." targets
// from the view filter bar live on the screen named by their prefix.
const TARGET_ROUTES = {
  'new-entry-button': null,
  'entry-status': 'entry-form',
  'data-file-card': 'data',
  'backup-folder-card': 'data',
  'report-tabs': 'reports'
};

const $ = id => document.getElementById(id);
let active = null;   // { el, returnFocus, onScroll, onResize, onKey, armTimer }

function visibleTarget(id) {
  let el = null;
  try { el = document.querySelector(`[data-help="${CSS.escape(String(id))}"]`); } catch (e) { return null; }
  if (!el || el.closest('.hidden') || !el.getClientRects().length) return null;
  return el;
}

function routeFor(id) {
  if (Object.prototype.hasOwnProperty.call(TARGET_ROUTES, id)) return TARGET_ROUTES[id];
  const m = String(id).match(/^(dashboard|reports)-/);
  return m ? m[1] : null;
}

function ensureLayer() {
  let spot = $('helpSpotlight');
  if (!spot) {
    spot = document.createElement('div');
    spot.id = 'helpSpotlight';
    spot.className = 'help-spotlight hidden';
    spot.innerHTML = '<div id="helpSpotlightHole" class="help-spotlight-hole"></div><div id="helpSpotlightNote" class="help-spotlight-note"></div>';
    spot.addEventListener('click', () => endShowMe());
    document.body.appendChild(spot);
  }
  if (!$('helpLive')) {
    const live = document.createElement('div');
    live.id = 'helpLive';
    live.className = 'sr-only';
    live.setAttribute('aria-live', 'polite');
    document.body.appendChild(live);
  }
  return spot;
}

function place(el, note) {
  const r = el.getBoundingClientRect();
  const hole = $('helpSpotlightHole');
  const box = { left: r.left - PAD, top: r.top - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 };
  Object.assign(hole.style, { left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px' });

  const n = $('helpSpotlightNote');
  n.textContent = note;
  n.style.maxWidth = Math.min(320, innerWidth - 16) + 'px';
  n.style.left = '0px'; n.style.top = '0px';
  const nw = n.offsetWidth, nh = n.offsetHeight;
  // Below the target if it fits, else above, else beside it; always on screen.
  let top = box.top + box.height + GAP;
  if (top + nh > innerHeight - 8) top = box.top - GAP - nh;
  if (top < 8) top = Math.min(innerHeight - nh - 8, Math.max(8, box.top));
  let left = box.left;
  if (top < box.top + box.height && top + nh > box.top) {
    // Overlapping vertically: put it to the side with more room.
    left = (innerWidth - (box.left + box.width)) >= box.left ? box.left + box.width + GAP : box.left - GAP - nw;
  }
  left = Math.max(8, Math.min(left, innerWidth - nw - 8));
  top = Math.max(8, Math.min(top, innerHeight - nh - 8));
  n.style.left = left + 'px';
  n.style.top = top + 'px';
}

function nextFrame() {
  return new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
}

/**
 * @param {string} targetId value of a data-help attribute
 * @param {string} note text shown beside it
 * @param {string} [route] screen to go to if the target isn't visible
 * @returns {Promise<boolean>} whether the target was shown
 */
async function showMe(targetId, note, route) {
  endShowMe(false);
  const returnFocus = document.activeElement;
  let el = visibleTarget(targetId);
  if (!el) {
    const r = route || routeFor(targetId);
    if (!r) return false;
    if (!goToHelpRoute(r)) return false;
    await nextFrame();
    el = visibleTarget(targetId);
    if (!el) return false;
  }
  el.scrollIntoView({ block: 'center', inline: 'nearest' });
  await nextFrame();

  const spot = ensureLayer();
  spot.classList.remove('hidden');
  place(el, String(note || ''));
  $('helpLive').textContent = String(note || '');

  const state = { el, returnFocus };
  state.onKey = e => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    endShowMe();
  };
  state.onEnd = () => endShowMe();
  window.addEventListener('keydown', state.onKey, true);
  window.addEventListener('resize', state.onEnd);
  // Scrolling ends it too, but not the scroll we just made to reach the target.
  state.armTimer = setTimeout(() => window.addEventListener('scroll', state.onEnd, true), 300);
  active = state;
  return true;
}

/** Ends the spotlight. Focus goes back to where it was (normally the Show me button). */
function endShowMe(restoreFocus = true) {
  const state = active;
  active = null;
  $('helpSpotlight')?.classList.add('hidden');
  if (!state) return;
  clearTimeout(state.armTimer);
  window.removeEventListener('keydown', state.onKey, true);
  window.removeEventListener('resize', state.onEnd);
  window.removeEventListener('scroll', state.onEnd, true);
  const live = $('helpLive');
  if (live) live.textContent = '';
  const back = state.returnFocus;
  if (restoreFocus && back && back !== document.body && document.contains(back) && back.getClientRects().length) back.focus({ preventScroll: true });
}

export { endShowMe, showMe };
