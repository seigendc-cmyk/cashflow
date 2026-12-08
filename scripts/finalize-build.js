// Copies the single-file build to dist/cashflow_manager.html.
import { copyFileSync, statSync } from 'node:fs';
copyFileSync('dist/index.html', 'dist/cashflow_manager.html');
console.log(`dist/cashflow_manager.html  ${(statSync('dist/cashflow_manager.html').size / 1024).toFixed(0)} KB`);
