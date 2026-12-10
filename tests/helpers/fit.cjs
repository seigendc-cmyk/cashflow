// Does everything on the page fit a screen W pixels wide? Returns how many
// pixels the page is too wide, and up to three controls that are cut off.
// Tables that scroll sideways inside their own box are allowed.
async function fitsScreen(p, W) {
  return p.evaluate((W) => {
    const clipBox = el => { for (let a = el.parentElement; a; a = a.parentElement) if (getComputedStyle(a).overflowX !== 'visible') return a; return null; };
    const tableScroller = a => a && /(auto|scroll)/.test(getComputedStyle(a).overflowX) && a.querySelector('table');
    const cut = [];
    for (const el of document.querySelectorAll('button, input, select, textarea, label, a, h1, h2, h3, p, legend')) {
      const s = getComputedStyle(el), rc = el.getBoundingClientRect();
      if (s.display === 'none' || s.visibility === 'hidden' || !rc.width || !rc.height) continue;
      const cb = clipBox(el);
      if (tableScroller(cb)) continue;
      const limit = Math.min(W, cb && cb !== document.documentElement && cb !== document.body ? cb.getBoundingClientRect().right : W);
      if (rc.right > limit + 1) cut.push((el.textContent || el.value || el.tagName).trim().slice(0, 30));
    }
    return { wide: document.documentElement.scrollWidth - W, cut: [...new Set(cut)].slice(0, 3) };
  }, W);
}

module.exports = { fitsScreen };
