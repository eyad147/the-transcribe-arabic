/**
 * Session token storage. The password is never stored; the signed token lives
 * in sessionStorage so it disappears when the tab closes. Tokens are signed,
 * not encrypted, and are never placed in a URL.
 */

const STORAGE_KEY = 'alt.session.v1';

export interface StoredSession {
  token: string;
  expiresAt: number;
}

let memorySession: StoredSession | null = null;

function isValid(value: unknown): value is StoredSession {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<StoredSession>;
  return (
    typeof candidate.token === 'string' &&
    candidate.token.length > 0 &&
    typeof candidate.expiresAt === 'number' &&
    Number.isFinite(candidate.expiresAt)
  );
}

function readStorage(): StoredSession | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValid(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function getStoredSession(now = Date.now()): StoredSession | null {
  if (!memorySession) memorySession = readStorage();
  if (!memorySession) return null;
  if (memorySession.expiresAt <= now) {
    clearStoredSession();
    return null;
  }
  return memorySession;
}

export function saveStoredSession(session: StoredSession): void {
  memorySession = session;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Storage can be unavailable (private mode/quota); memory still works.
  }
}

export function clearStoredSession(): void {
  memorySession = null;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** Milliseconds until expiry, clamped at zero. */
export function sessionRemainingMs(now = Date.now()): number {
  const session = getStoredSession(now);
  return session ? Math.max(0, session.expiresAt - now) : 0;
}
