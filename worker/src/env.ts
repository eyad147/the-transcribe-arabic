export interface RateLimitBinding {
  limit(input: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  /** Personal app password; only compared against a hash, never persisted. */
  APP_PASSWORD?: string;
  /** HMAC-SHA256 key for session tokens. */
  SESSION_SIGNING_SECRET?: string;
  COHERE_API_KEY?: string;
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  /** Overrides the documented stable default model (see docs/PROVIDER-AND-AUDIO-VALIDATION.md). */
  GEMINI_MODEL?: string;
  /** Comma-separated exact origins. Local dev origins are added by default. */
  ALLOWED_ORIGINS?: string;
  /** Session lifetime in seconds (default 8 hours). */
  SESSION_TTL_SECONDS?: string;
  /**
   * Test-only upstream overrides. Honoured only when ALLOW_DEV_UPSTREAM === '1',
   * so a production Worker cannot be pointed at an arbitrary host even if a
   * stray binding is set.
   */
  ALLOW_DEV_UPSTREAM?: string;
  COHERE_BASE_URL?: string;
  GROQ_BASE_URL?: string;
  GEMINI_BASE_URL?: string;
  /** Optional Cloudflare rate limiting binding for the login route. */
  LOGIN_RATE_LIMITER?: RateLimitBinding;
}

export interface ProviderConfig {
  id: 'cohere' | 'groq';
  label: string;
  upstreamUrl: string;
  model: string;
  /** Multipart text fields. Order matters: they must precede the file part. */
  fields: Array<[string, string]>;
  timestamps: boolean;
}
