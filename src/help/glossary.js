/**
 * Glossary words. The glossary chapter lists terms as
 *   - **Term** — meaning
 * and pages mark a word with {{Term}} or {{Term|shown text}}. A marked word
 * shows its meaning on hover or focus, and a click opens the glossary there.
 */

/** "  Trial   BALANCE " -> "trial-balance" */
function termSlug(term) {
  return String(term || '').trim().toLowerCase().replace(/\s+/g, '-');
}

const ENTRY = /^\s*-\s+\*\*(.+?)\*\*\s+—\s+(.+?)\s*$/;

/** @returns {Map<string, { term: string, meaning: string, pageId: string }>} */
function parseGlossary(book) {
  const map = new Map();
  (book?.chapters || []).filter(c => /(^|\.)glossary$/.test(c.id)).forEach(ch => {
    ch.pages.forEach(page => {
      page.body.split('\n').forEach(line => {
        const m = line.match(ENTRY);
        if (m) map.set(termSlug(m[1]), { term: m[1], meaning: m[2].replace(/\*\*|`|\*/g, ''), pageId: page.id });
      });
    });
  });
  return map;
}

// ---------------- In the page ----------------
let cache = null;   // { book, map }
let tipFor = null;  // the .help-term whose meaning is showing
const wired = new WeakSet();

function glossaryOf(book) {
  if (!cache || cache.book !== book) cache = { book, map: parseGlossary(book) };
  return cache.map;
}

function tipEl() {
  let tip = document.getElementById('helpTermTip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'helpTermTip';
    tip.setAttribute('role', 'tooltip');
    tip.className = 'help-term-tip hidden';
    document.body.appendChild(tip);
  }
  return tip;
}

function onTipKey(e) {
  if (e.key !== 'Escape' || !tipFor) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  hideTip();
}

function showTip(termEl, map) {
  const entry = map.get(termSlug(termEl.dataset.term));
  if (!entry) return;
  const tip = tipEl();
  tip.innerHTML = '';
  const strong = document.createElement('strong');
  strong.textContent = entry.term;
  tip.append(strong, document.createTextNode(' — ' + entry.meaning));
  tip.classList.remove('hidden');
  termEl.setAttribute('aria-describedby', 'helpTermTip');
  tipFor = termEl;
  const r = termEl.getBoundingClientRect();
  tip.style.maxWidth = Math.min(300, innerWidth - 16) + 'px';
  tip.style.left = '0px'; tip.style.top = '0px';
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let top = r.bottom + 6;
  if (top + h > innerHeight - 8) top = r.top - 6 - h;
  tip.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
  tip.style.top = Math.max(8, top) + 'px';
  window.addEventListener('keydown', onTipKey, true);
}

function hideTip() {
  if (tipFor) tipFor.removeAttribute('aria-describedby');
  tipFor = null;
  document.getElementById('helpTermTip')?.classList.add('hidden');
  window.removeEventListener('keydown', onTipKey, true);
}

/**
 * Makes the glossary words inside root work, and gives glossary entries
 * shown in root an id (term-<slug>) so a word can open the glossary there.
 * @param {HTMLElement} root
 * @param {{ book: object, open: (pageId: string, slug: string) => void }} opts
 */
function attachGlossary(root, { book, open } = {}) {
  if (!root || !book) return;
  const map = glossaryOf(book);
  hideTip();
  root.querySelectorAll('li').forEach(li => {
    const first = li.firstElementChild;
    if (first && first.tagName === 'STRONG' && li.textContent.trim().startsWith(first.textContent)) {
      const slug = termSlug(first.textContent);
      if (map.has(slug)) li.id = 'term-' + slug;
    }
  });
  root.querySelectorAll('.help-term').forEach(t => {
    if (!map.has(termSlug(t.dataset.term))) t.classList.add('help-term-unknown');
    t.setAttribute('role', 'button');
  });
  if (wired.has(root)) { root._lfGlossaryOpen = open; return; }
  wired.add(root);
  root._lfGlossaryOpen = open;
  const termOf = e => e.target instanceof Element ? e.target.closest('.help-term') : null;
  const currentMap = () => (cache ? cache.map : map);
  root.addEventListener('mouseover', e => { const t = termOf(e); if (t && t !== tipFor) showTip(t, currentMap()); });
  root.addEventListener('mouseout', e => { const t = termOf(e); if (t && t === tipFor && document.activeElement !== t) hideTip(); });
  root.addEventListener('focusin', e => { const t = termOf(e); if (t) showTip(t, currentMap()); });
  root.addEventListener('focusout', e => { if (termOf(e) === tipFor) hideTip(); });
  const go = t => {
    const slug = termSlug(t.dataset.term);
    const entry = currentMap().get(slug);
    hideTip();
    if (entry && typeof root._lfGlossaryOpen === 'function') root._lfGlossaryOpen(entry.pageId, slug);
  };
  root.addEventListener('click', e => { const t = termOf(e); if (t) { e.preventDefault(); go(t); } });
  root.addEventListener('keydown', e => { const t = termOf(e); if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(t); } });
}

/** Scrolls to a glossary entry shown on screen and briefly marks it. */
function revealTerm(slug) {
  const li = document.getElementById('term-' + slug);
  if (!li) return;
  li.scrollIntoView({ block: 'center' });
  li.classList.add('help-term-flash');
  setTimeout(() => li.classList.remove('help-term-flash'), 1600);
}

export { attachGlossary, hideTip, parseGlossary, revealTerm, termSlug };
