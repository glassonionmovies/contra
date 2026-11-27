/// <reference types="vite/client" />
// vite-env.d.ts — Ambient module declarations for Vite virtual/raw imports.

declare module 'virtual:sqljs-wasm' {
  /** Base64-encoded sql-wasm.wasm bundled at build time (no runtime fetch; CSP connect-src 'none'). */
  const base64: string;
  export default base64;
}

declare module '*.sql?raw' {
  const sql: string;
  export default sql;
}
declare module '*.csv?raw' {
  const csv: string;
  export default csv;
}
