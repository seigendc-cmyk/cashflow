/**
 * Renders a Help Book page (a small Markdown subset plus help markup) to HTML.
 * Every piece of text is escaped first; only the markup below produces tags.
 *
 *   ### / ####            headings
 *   - item / 1. item      lists
 *   > text                tip box
 *   **b** *i* `code`      inline styles
 *   [text](help:page-id)  link to another help page
 *   [text](https://…)     web link (new tab)
 *   [[Go: route]]         "Take me there" button
 *   [[Show me: id | note]] "Show me" button
 *   {{term}} {{term|text}} glossary word
 */

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Inline rules work on text that is already escaped.
function inline(escaped) {
  return escaped
    .replace(/\[\[Go:\s*([^\]]+?)\s*\]\]/g, (_, r) => `<button type="button" class="btn btn-secondary btn-sm help-go" data-help-go="${r}">Take me there</button>`)
    .replace(/\[\[Show me:\s*([^|\]]+?)\s*(?:\|\s*([^\]]*?))?\s*\]\]/g, (_, t, note) => `<button type="button" class="btn btn-secondary btn-sm help-show" data-help-show="${t}" data-help-note="${note || ''}">Show me</button>`)
    .replace(/\{\{([^}|]+?)(?:\|([^}]+?))?\}\}/g, (_, term, shown) => `<span class="help-term" data-term="${term.trim()}" tabindex="0">${(shown || term).trim()}</span>`)
    .replace(/\[([^\]]+)\]\(help:([\w.-]+)\)/g, '<a href="#" data-help-link="$2">$1</a>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, '$1<em>$2</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

/** @param {string} md @returns {string} HTML */
function renderMarkdown(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [], list = null, tip = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(esc(para.join(' ')))}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.map(i => `<li>${inline(esc(i))}</li>`).join('')}</${list.tag}>`); list = null; } };
  const flushTip = () => { if (tip.length) { out.push(`<div class="help-tip">${inline(esc(tip.join(' ')))}</div>`); tip = []; } };
  const flushAll = () => { flushPara(); flushList(); flushTip(); };
  for (const raw of lines) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) { flushAll(); continue; }
    if ((m = line.match(/^(#{3,4})\s+(.*)$/))) { flushAll(); const n = m[1].length; out.push(`<h${n}>${inline(esc(m[2]))}</h${n}>`); continue; }
    if ((m = line.match(/^>\s?(.*)$/))) { flushPara(); flushList(); tip.push(m[1]); continue; }
    if ((m = line.match(/^\s*[-*]\s+(.*)$/)) || (m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      const tag = /^\s*\d/.test(line) ? 'ol' : 'ul';
      flushPara(); flushTip();
      if (list && list.tag !== tag) flushList();
      if (!list) list = { tag, items: [] };
      list.items.push(m[1]);
      continue;
    }
    if (list && /^\s{2,}\S/.test(raw)) { list.items[list.items.length - 1] += ' ' + line.trim(); continue; }
    flushList(); flushTip();
    para.push(line.trim());
  }
  flushAll();
  return out.join('\n');
}

export { renderMarkdown };
