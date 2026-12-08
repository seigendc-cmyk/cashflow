// Runs every browser test suite against dist/cashflow_manager.html.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
fs.mkdirSync(path.join(__dirname, 'output'), { recursive: true });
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
  if (crashed) out.trim().split('\n').slice(-6).forEach(l => console.log('    | ' + l));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
