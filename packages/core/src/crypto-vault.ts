/**
 * crypto-vault.ts — Client-side AES-GCM-256 encryption with a PBKDF2-SHA256 (150,000 iterations) key.
 * Uses only the standard Web Crypto API (`globalThis.crypto.subtle`), which exists identically in
 * browsers, Capacitor WebViews and Node >= 20. Envelope is JSON, safe for localStorage / Drive / iCloud.
 */

export const VAULT_ITERATIONS = 150_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

export interface VaultEnvelope {
  format: 'contra-vault';
  version: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-GCM-256';
  /** What the ciphertext contains, e.g. 'sqlite-db'. */
  payload: string;
  salt: string; // base64
  iv: string; // base64
  ciphertext: string; // base64 (includes the GCM auth tag)
  created_at: string;
}

export class VaultError extends Error {
  constructor(
    public code: 'WRONG_PASSPHRASE' | 'BAD_FORMAT' | 'NO_WEBCRYPTO',
    message: string,
  ) {
    super(message);
    this.name = 'VaultError';
  }
}

// Minimal structural typings so this file compiles without the DOM lib.
interface SubtleLike {
  importKey(fmt: string, data: Uint8Array, algo: string, extractable: boolean, usages: string[]): Promise<unknown>;
  deriveKey(
    algo: unknown,
    base: unknown,
    derived: unknown,
    extractable: boolean,
    usages: string[],
  ): Promise<unknown>;
  encrypt(algo: unknown, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
  decrypt(algo: unknown, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}
interface CryptoLike {
  subtle: SubtleLike;
  getRandomValues<T extends Uint8Array>(a: T): T;
}

function webcrypto(): CryptoLike {
  const c = (globalThis as unknown as { crypto?: CryptoLike }).crypto;
  if (!c || !c.subtle) throw new VaultError('NO_WEBCRYPTO', 'Web Crypto API is unavailable in this environment.');
  return c;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64[n & 63] : '=';
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c2 = clean[i + 2];
    const c3 = clean[i + 3];
    const n =
      (B64.indexOf(clean[i]) << 18) |
      (B64.indexOf(clean[i + 1]) << 12) |
      ((c2 === undefined ? 0 : B64.indexOf(c2)) << 6) |
      (c3 === undefined ? 0 : B64.indexOf(c3));
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<unknown> {
  const { subtle } = webcrypto();
  const enc = new (globalThis as unknown as { TextEncoder: new () => { encode(s: string): Uint8Array } }).TextEncoder();
  const base = await subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptBytes(
  plain: Uint8Array,
  passphrase: string,
  payload = 'sqlite-db',
): Promise<VaultEnvelope> {
  if (!passphrase) throw new VaultError('WRONG_PASSPHRASE', 'A passphrase is required.');
  const c = webcrypto();
  const salt = c.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = c.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(passphrase, salt, VAULT_ITERATIONS);
  const ct = await c.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return {
    format: 'contra-vault',
    version: 1,
    kdf: 'PBKDF2-SHA256',
    iterations: VAULT_ITERATIONS,
    cipher: 'AES-GCM-256',
    payload,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ct)),
    created_at: new Date().toISOString(),
  };
}

export async function decryptBytes(env: VaultEnvelope, passphrase: string): Promise<Uint8Array> {
  assertEnvelope(env);
  const c = webcrypto();
  const key = await deriveKey(passphrase, base64ToBytes(env.salt), env.iterations);
  try {
    const pt = await c.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(env.iv) }, key, base64ToBytes(env.ciphertext));
    return new Uint8Array(pt);
  } catch {
    throw new VaultError('WRONG_PASSPHRASE', 'Wrong passphrase, or the vault data was modified.');
  }
}

export function assertEnvelope(env: unknown): asserts env is VaultEnvelope {
  const e = env as Partial<VaultEnvelope> | null;
  if (
    !e || e.format !== 'contra-vault' || e.version !== 1 || e.kdf !== 'PBKDF2-SHA256' ||
    e.cipher !== 'AES-GCM-256' || typeof e.iterations !== 'number' || e.iterations < 1 ||
    typeof e.salt !== 'string' || typeof e.iv !== 'string' || typeof e.ciphertext !== 'string'
  ) {
    throw new VaultError('BAD_FORMAT', 'Not a valid Contra vault file.');
  }
}

export const serializeVault = (env: VaultEnvelope): string => JSON.stringify(env);

export function parseVault(text: string): VaultEnvelope {
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    throw new VaultError('BAD_FORMAT', 'Not a valid Contra vault file.');
  }
  assertEnvelope(obj);
  return obj;
}

export function isVaultText(text: string): boolean {
  try {
    assertEnvelope(JSON.parse(text));
    return true;
  } catch {
    return false;
  }
}

export async function encryptString(text: string, passphrase: string): Promise<VaultEnvelope> {
  const enc = new (globalThis as unknown as { TextEncoder: new () => { encode(s: string): Uint8Array } }).TextEncoder();
  return encryptBytes(enc.encode(text), passphrase, 'text');
}

export async function decryptString(env: VaultEnvelope, passphrase: string): Promise<string> {
  const dec = new (globalThis as unknown as { TextDecoder: new () => { decode(b: Uint8Array): string } }).TextDecoder();
  return dec.decode(await decryptBytes(env, passphrase));
}
