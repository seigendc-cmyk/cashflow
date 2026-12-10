import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Everything (JS, CSS, fonts and the SQLite WebAssembly engine) is inlined
// into one HTML file so the app opens by double-click and works offline.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile({ removeViteModuleLoader: true })],
  // npm run dev: use LedgerFlow's own port and open the browser on the
  // address actually in use (another project may already hold 5173).
  server: { port: 5180, open: true },
  build: {
    target: 'es2020',
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: () => true,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 4000,
    reportCompressedSize: false
  }
});
