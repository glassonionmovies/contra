/**
 * crypto-vault.test.ts — AES-GCM-256 / PBKDF2-SHA256 (150k) round trips, tamper & wrong-key failures.
 */
import { describe, expect, it } from 'vitest';
import {
  VAULT_ITERATIONS,
  VaultError,
  base64ToBytes,
  bytesToBase64,
  decryptBytes,
  decryptString,
  encryptBytes,
  encryptString,
  isVaultText,
  parseVault,
  serializeVault,
} from '../src';

describe('crypto-vault', () => {
  const payload = new Uint8Array(5000).map((_, i) => (i * 31 + 7) & 255);

  it('round-trips arbitrary bytes and documents its parameters', async () => {
    const env = await encryptBytes(payload, 'correct horse battery staple');
    expect(env).toMatchObject({ format: 'contra-vault', kdf: 'PBKDF2-SHA256', cipher: 'AES-GCM-256', iterations: 150_000 });
    expect(VAULT_ITERATIONS).toBe(150_000);
    expect(base64ToBytes(env.iv)).toHaveLength(12);
    expect(base64ToBytes(env.salt)).toHaveLength(16);
    const out = await decryptBytes(parseVault(serializeVault(env)), 'correct horse battery staple');
    expect(Array.from(out)).toEqual(Array.from(payload));
  });

  it('uses a fresh salt/iv each time and does not leak plaintext', async () => {
    const a = await encryptString('hello', 'pw');
    const b = await encryptString('hello', 'pw');
    expect(a.salt).not.toBe(b.salt);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(await decryptString(a, 'pw')).toBe('hello');
  });

  it('rejects wrong passphrases and tampered ciphertext', async () => {
    const env = await encryptBytes(payload, 'pw');
    await expect(decryptBytes(env, 'nope')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    const bytes = base64ToBytes(env.ciphertext);
    bytes[10] ^= 1;
    await expect(decryptBytes({ ...env, ciphertext: bytesToBase64(bytes) }, 'pw')).rejects.toBeInstanceOf(VaultError);
  });

  it('validates the envelope format', () => {
    expect(isVaultText('{"hello":1}')).toBe(false);
    expect(isVaultText('not json')).toBe(false);
    expect(() => parseVault('{}')).toThrow(VaultError);
  });

  it('base64 helpers round-trip all remainder lengths', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 100]) {
      const b = new Uint8Array(n).map((_, i) => 255 - i);
      expect(Array.from(base64ToBytes(bytesToBase64(b)))).toEqual(Array.from(b));
    }
    expect(bytesToBase64(new Uint8Array([77, 97, 110]))).toBe('TWFu');
  });
});
