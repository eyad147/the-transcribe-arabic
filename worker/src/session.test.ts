import { describe, expect, it } from 'vitest';
import {
  constantTimeEqual,
  createSessionToken,
  parseBearerToken,
  sessionTtlSeconds,
  verifyPassword,
  verifySessionToken,
} from './session';

const SECRET = 'unit-test-secret-value-0123456789';

describe('session tokens', () => {
  it('round-trips a signed token', async () => {
    const now = Date.UTC(2026, 11, 5, 12, 0, 0);
    const created = await createSessionToken(SECRET, { ttlSeconds: 3600, now });
    const result = await verifySessionToken(created.token, SECRET, now + 1000);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.sub).toBe('owner');
      expect(result.payload.exp * 1000).toBe(created.expiresAt);
    }
  });

  it('rejects a tampered payload', async () => {
    const { token } = await createSessionToken(SECRET, { ttlSeconds: 3600 });
    const [version, payload, signature] = token.split('.') as [string, string, string];
    const decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    decoded.exp += 99999;
    const forgedPayload = btoa(JSON.stringify(decoded))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const result = await verifySessionToken(`${version}.${forgedPayload}.${signature}`, SECRET);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('bad_signature');
  });

  it('rejects a foreign signature', async () => {
    const { token } = await createSessionToken(SECRET, { ttlSeconds: 3600 });
    const result = await verifySessionToken(token, 'another-secret');
    expect(result.ok).toBe(false);
  });

  it('rejects expired tokens', async () => {
    const now = 1_800_000_000_000;
    const { token } = await createSessionToken(SECRET, { ttlSeconds: 60, now });
    const result = await verifySessionToken(token, SECRET, now + 61_000);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('expired');
  });

  it('rejects malformed and unsupported tokens', async () => {
    expect((await verifySessionToken('garbage', SECRET)).ok).toBe(false);
    expect((await verifySessionToken('v2.abc.def', SECRET)).ok).toBe(false);
    const { token } = await createSessionToken(SECRET, { ttlSeconds: 60 });
    const [payload] = token.split('.') as [string];
    const result = await verifySessionToken(`v2.${payload}.${'a'.repeat(43)}`, SECRET);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('unsupported_version');
  });

  it('clamps the TTL to a sane range', () => {
    expect(sessionTtlSeconds({})).toBe(8 * 60 * 60);
    expect(sessionTtlSeconds({ SESSION_TTL_SECONDS: '1' })).toBe(300);
    expect(sessionTtlSeconds({ SESSION_TTL_SECONDS: '99999999' })).toBe(86_400);
  });
});

describe('credentials', () => {
  it('compares passwords in constant time', async () => {
    expect(await verifyPassword('correct horse', 'correct horse')).toBe(true);
    expect(await verifyPassword('correct horse', 'incorrect horse')).toBe(false);
    expect(await verifyPassword('', 'x')).toBe(false);
  });

  it('compares fixed-length buffers', () => {
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(constantTimeEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });

  it('parses bearer headers strictly', () => {
    expect(parseBearerToken('Bearer abcdefghijklmnopqrstuvwxyz')).toBe(
      'abcdefghijklmnopqrstuvwxyz',
    );
    expect(parseBearerToken('bearer short')).toBeNull();
    expect(parseBearerToken('Basic abcdefghijklmnopqrstuvwxyz')).toBeNull();
    expect(parseBearerToken(null)).toBeNull();
  });
});
