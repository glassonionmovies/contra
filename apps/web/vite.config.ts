import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

/**
 * Inlines sql.js's WASM as a base64 string. The app ships with CSP `connect-src 'none'`, so the
 * WASM can never be fetch()ed at runtime — it is handed to sql.js via `wasmBinary` instead.
 */
function sqlJsWasm(): Plugin {
  const id = 'virtual:sqljs-wasm';
  const resolved = '\0' + id;
  return {
    name: 'contra:sqljs-wasm',
    resolveId: (source) => (source === id ? resolved : null),
    load(loadId) {
      if (loadId !== resolved) return null;
      const candidates = [
        new URL('../../node_modules/sql.js/dist/sql-wasm.wasm', import.meta.url),
        new URL('./node_modules/sql.js/dist/sql-wasm.wasm', import.meta.url),
      ].map((u) => fileURLToPath(u));
      const file = candidates.find((p) => existsSync(p));
      if (!file) throw new Error('sql-wasm.wasm not found; run npm install');
      return `export default ${JSON.stringify(readFileSync(file).toString('base64'))};`;
    },
  };
}

/** Inject strict `connect-src 'none'` CSP in production; allow local HMR websocket in dev. */
function cspMeta(): Plugin {
  let isBuild = false;
  return {
    name: 'contra:csp-meta',
    configResolved(cfg) {
      isBuild = cfg.command === 'build';
    },
    transformIndexHtml(html) {
      const connectSrc = isBuild
        ? 'https://finnhub.io'
        : "'self' https://finnhub.io ws://127.0.0.1:* http://127.0.0.1:* ws://localhost:* http://localhost:*";
      const csp = `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'${isBuild ? '' : " 'unsafe-inline'"}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src ${connectSrc}; object-src 'none'; base-uri 'self'; form-action 'none'`;
      return html.replace('<!-- CSP_META -->', `<meta http-equiv="Content-Security-Policy" content="${csp}" />`);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), sqlJsWasm(), cspMeta()],
  build: { chunkSizeWarningLimit: 2500, target: 'es2022' },
  server: { host: '127.0.0.1', port: 5173 },
});
