const path = require('path');
const ROOT = path.resolve(__dirname, '..');
module.exports = {
  APP: process.env.LEDGERFLOW_APP || path.join(ROOT, 'dist', 'cashflow_manager.html'),
  LEGACY: path.join(__dirname, 'fixtures', 'legacy-v1.html'),
  OUT: path.join(__dirname, 'output'),
  NM: path.join(ROOT, 'node_modules')
};
