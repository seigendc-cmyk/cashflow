/**
 * Loads sql.js (SQLite compiled to WebAssembly). The .wasm binary is inlined
 * into the build as a data URL, so no network access is needed.
 */
import initSqlJs from 'sql.js/dist/sql-wasm.js';
import wasmDataUrl from 'sql.js/dist/sql-wasm.wasm?url';

function dataUrlToBytes(url) {
  const b64 = url.slice(url.indexOf(',') + 1);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export async function loadSqlEngine() {
  if (wasmDataUrl.startsWith('data:')) {
    return initSqlJs({ wasmBinary: dataUrlToBytes(wasmDataUrl) });
  }
  // Dev server: the wasm file is served as a normal asset.
  return initSqlJs({ locateFile: () => wasmDataUrl });
}
