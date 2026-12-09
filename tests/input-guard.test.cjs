// Input guard: no highlighting, right-click, copy, drag or browser shortcuts
// outside editable fields; fields, app shortcuts, print and exports still work.
const { chromium } = require('playwright');
const { APP } = require('./paths.cjs');

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  await p.goto('file://' + APP); await p.waitForTimeout(1500);

  // Dispatches a cancelable event and reports whether the page blocked it.
  const blocked = (sel, type, init = {}) => p.evaluate(([sel, type, init]) => {
    const el = sel ? document.querySelector(sel) : document.body;
    const Ctor = type === 'keydown' ? KeyboardEvent : type === 'dragstart' ? DragEvent
      : (type === 'copy' || type === 'cut') ? ClipboardEvent : type === 'contextmenu' ? MouseEvent : Event;
    if (type === 'keydown') el.focus && el.focus();
    const ev = new Ctor(type, { bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  }, [sel, type, init]);

  // CSS: page content cannot be highlighted, fields can
  const us = await p.evaluate(() => [getComputedStyle(document.querySelector('.page-title')).userSelect,
    getComputedStyle(document.getElementById('anchorDateInput')).userSelect]);
  check(us[0] === 'none' && us[1] !== 'none', `highlighting off on content, on in fields (${us})`);

  // Mouse-drag selection over the page title leaves nothing selected
  const box = await p.locator('.page-title').first().boundingBox();
  await p.mouse.move(box.x + 2, box.y + box.height / 2); await p.mouse.down();
  await p.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 }); await p.mouse.up();
  check(await p.evaluate(() => window.getSelection().toString()) === '', 'mouse cannot highlight page text');

  // Ctrl+A outside fields selects nothing
  await p.click('.page-desc'); await p.keyboard.press('Control+A');
  check(await p.evaluate(() => window.getSelection().toString()) === '', 'Ctrl+A selects nothing on the page');

  check(await blocked('.page-title', 'contextmenu'), 'right-click menu blocked on content');
  check(await blocked('#anchorDateInput', 'contextmenu'), 'right-click menu blocked in fields too');
  check(await blocked('.page-title', 'copy'), 'copy blocked on content');
  check(await blocked('.page-title', 'cut'), 'cut blocked on content');
  check(await blocked('.page-title', 'dragstart'), 'dragging blocked');
  check(await blocked('.page-title', 'selectstart'), 'selection start blocked on content');

  for (const [k, init] of [['F12', {}], ['I', { ctrlKey: true, shiftKey: true }], ['J', { ctrlKey: true, shiftKey: true }],
    ['C', { ctrlKey: true, shiftKey: true }], ['s', { ctrlKey: true }], ['u', { ctrlKey: true }], ['p', { ctrlKey: true }],
    ['c', { ctrlKey: true }], ['a', { ctrlKey: true }], ['x', { ctrlKey: true }]]) {
    check(await blocked(null, 'keydown', { key: k, ...init }), `${init.ctrlKey ? 'Ctrl+' : ''}${init.shiftKey ? 'Shift+' : ''}${k} blocked on content`);
  }

  // Editable fields keep select, copy and cut
  await p.keyboard.press('i'); await p.waitForTimeout(300);
  await p.fill('#txNote', 'Office rent March'); await p.focus('#txNote');
  await p.keyboard.press('Control+A');
  check(await p.evaluate(() => { const m = document.getElementById('txNote'); return m.selectionEnd - m.selectionStart; }) === 17, 'Ctrl+A selects text inside a field');
  check(!(await blocked('#txNote', 'keydown', { key: 'c', ctrlKey: true })), 'Ctrl+C allowed inside a field');
  check(!(await blocked('#txNote', 'copy')) && !(await blocked('#txNote', 'cut')), 'copy and cut allowed inside a field');
  check(!(await blocked('#txNote', 'selectstart')), 'selection allowed inside a field');
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);

  // App shortcuts and print still work
  await p.keyboard.press('g'); await p.keyboard.press('r'); await p.waitForTimeout(300);
  check(await p.evaluate(() => location.hash) === '#/reports', 'app keyboard shortcuts still work');
  const [popup] = await Promise.all([p.waitForEvent('popup'), p.click('button:has-text("Print / PDF")')]);
  await popup.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  await popup.waitForTimeout(900);
  check(await popup.evaluate(() => window.__printed) === 1, 'Print / PDF button still opens the printable report');
  await popup.close();

  console.log(errs.length ? errs.join('\n') : 'NO PAGE ERRORS');
  await b.close();
})();
