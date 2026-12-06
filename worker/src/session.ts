import type { Env } from './env';

export interface SessionPayload {
  /** Token format version. */
  v: 1;
  /** Subject: this app is single-user. */
  sub: 'owner';
  /** Issued at (seconds). */
  iat: number;
  /** Expiry (seconds since epoch). */
  exp: number;
  /** Unique token id, useful for debugging/rotation. */
  jti: string;
}

export type VerifyResult =
  | { ok: true; payload: SessionPayload }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'unsupported_version' };

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const TOKEN_VERSION = 'v1';
export const DEFAULT_SESSION_TTL_SECONDS = 8 * 60 * 60;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const padded = value
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=');
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

/**
 * Constant-time comparison for fixed-length byte arrays. Used for password
 * digests; signatures are verified with `crypto.subtle.verify` instead.
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

async function sha256(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return new Uint8Array(digest);
}

/** Compares the submitted password against the configured one in constant time. */
export async function verifyPassword(submitted: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(submitted), sha256(expected)]);
  return constantTimeEqual(a, b);
}

export function sessionTtlSeconds(env: Env): number {
  const raw = Number(env.SESSION_TTL_SECONDS);
  if (!Number.isFinite(raw)) return DEFAULT_SESSION_TTL_SECONDS;
  // Clamp to a sane range: at least 5 minutes, at most 24 hours.
  return Math.min(Math.max(Math.floor(raw), 300), 86_400);
}

export async function createSessionToken(
  secret: string,
  options: { ttlSeconds: number; now?: number },
): Promise<{ token: string; expiresAt: number; payload: SessionPayload }> {
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000);
  const payload: SessionPayload = {
    v: 1,
    sub: 'owner',
    iat: nowSeconds,
    exp: nowSeconds + options.ttlSeconds,
    jti: bytesToBase64Url(crypto.getRandomValues(new Uint8Array(12))),
  };
  const encodedPayload = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${TOKEN_VERSION}.${encodedPayload}`;
  const key = await hmacKey(secret);
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput)),
  );
  return {
    token: `${signingInput}.${bytesToBase64Url(signature)}`,
    expiresAt: payload.exp * 1000,
    payload,
  };
}

export async function verifySessionToken(
  token: string,
  secret: string,
  now: number = Date.now(),
): Promise<VerifyResult> {
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed' };
  const [version, encodedPayload, encodedSignature] = parts as [string, string, string];
  if (version !== TOKEN_VERSION) return { ok: false, reason: 'unsupported_version' };

  const signature = base64UrlToBytes(encodedSignature);
  const payloadBytes = base64UrlToBytes(encodedPayload);
  if (!signature || !payloadBytes || signature.length !== 32) {
    return { ok: false, reason: 'malformed' };
  }

  const key = await hmacKey(secret);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    signature,
    encoder.encode(`${version}.${encodedPayload}`),
  );
  if (!valid) return { ok: false, reason: 'bad_signature' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!isSessionPayload(parsed)) return { ok: false, reason: 'malformed' };
  if (parsed.exp * 1000 <= now) return { ok: false, reason: 'expired' };
  return { ok: true, payload: parsed };
}

function isSessionPayload(value: unknown): value is SessionPayload {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.v === 1 &&
    candidate.sub === 'owner' &&
    typeof candidate.iat === 'number' &&
    typeof candidate.exp === 'number' &&
    typeof candidate.jti === 'string' &&
    Number.isFinite(candidate.iat) &&
    Number.isFinite(candidate.exp) &&
    candidate.exp > candidate.iat
  );
}

/** Extracts the bearer token from an Authorization header. */
export function parseBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+([A-Za-z0-9._-]{20,4096})$/i.exec(header.trim());
  return match?.[1] ?? null;
}
