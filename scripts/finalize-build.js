// Copies the single-file build to dist/cashflow_manager.html and stamps the
// service worker with a build id, so an installed app picks up new uploads.
import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

copyFileSync('dist/index.html', 'dist/cashflow_manager.html');
console.log(`dist/cashflow_manager.html  ${(statSync('dist/cashflow_manager.html').size / 1024).toFixed(0)} KB`);

if (existsSync('dist/sw.js')) {
  const build = createHash('sha256').update(readFileSync('dist/index.html')).digest('hex').slice(0, 12);
  writeFileSync('dist/sw.js', readFileSync('dist/sw.js', 'utf8').replace('__LEDGERFLOW_BUILD__', build));
  console.log(`dist/sw.js  build ${build} (offline cache for the installed app)`);
}
