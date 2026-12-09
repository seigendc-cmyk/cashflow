// Runs every browser test suite against dist/cashflow_manager.html.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
fs.mkdirSync(path.join(__dirname, 'output'), { recursive: true });
console.log('LedgerFlow test runner, version 2026-12-09.2\n');
try { require.resolve('playwright'); } catch (e) {
  console.error('Playwright is not installed. Run:  npm install  then  npm run test:setup');
  process.exit(1);
}
if (!fs.existsSync(require('./paths.cjs').APP)) {
  console.error('dist/cashflow_manager.html not found. Run:  npm run build');
  process.exit(1);
}
// Check the browser starts before running anything, so a missing download
// gives one clear message instead of every suite crashing.
try {
  execFileSync('node', ['-e', "require('playwright').chromium.launch().then(b => b.close()).catch(e => { console.error(e.message); process.exit(1); })"],
    { cwd: __dirname, encoding: 'utf8', stdio: 'pipe', timeout: 120000 });
} catch (e) {
  const msg = ((e.stderr || '') + (e.stdout || '')).trim();
  if (/Executable doesn't exist|playwright install/i.test(msg)) {
    console.error("Playwright's browser is not downloaded for this version. Run:  npm run test:setup  then  npm test");
  } else {
    console.error('The test browser could not start:\n' + msg.split('\n').slice(0, 8).join('\n'));
  }
  process.exit(1);
}
const suites = fs.readdirSync(__dirname).filter(f => f.endsWith('.test.cjs')).sort();
let pass = 0, fail = 0;
for (const suite of suites) {
  let out = '', crashed = false;
  try { out = execFileSync('node', [path.join(__dirname, suite)], { encoding: 'utf8', timeout: 300000, stdio: 'pipe' }); }
  catch (e) { out = (e.stdout || '') + (e.stderr || ''); crashed = true; }
  const p = (out.match(/^PASS /gm) || []).length, f = (out.match(/^FAIL /gm) || []).length + (crashed ? 1 : 0);
  pass += p; fail += f;
  const errs = out.split('\n').filter(l => /^FAIL |PAGEERROR|^console:|Error:/.test(l));
  console.log(`${f ? '✗' : '✓'} ${suite}: ${p} passed, ${f} failed`);
  errs.slice(0, 10).forEach(l => console.log('    ' + l));
  if (crashed) {
    const lines = out.trim().split('\n');
    const reason = lines.find(l => !/^note:/.test(l.trim()) && /^\w+(\.\w+)*: |Error\b/.test(l.trim()) && !/^\s*at /.test(l));
    if (reason) console.log('    reason: ' + reason.trim());
    lines.slice(-6).forEach(l => console.log('    | ' + l));
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
