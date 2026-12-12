import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import { formatCleanError } from './cleanupErrors';

describe('formatCleanError', () => {
  it('turns raw provider_unavailable codes into clear clean-up guidance', () => {
    const error = new ApiError(503, 'provider_unavailable', 'provider_unavailable', {
      requestId: 'req_clean_1',
    });

    const message = formatCleanError(error);
    expect(message).toContain('clean-up provider is unavailable');
    expect(message).toContain('Retry later or check provider status');
    expect(message).not.toMatch(/^provider_unavailable$/);
    expect(message).toContain('req_clean_1');
  });

  it('gives actionable but secret-free guidance for unconfigured and auth failures', () => {
    expect(formatCleanError(new ApiError(503, 'cleanup_disabled', 'cleanup_disabled'))).toContain(
      'Set GEMINI_API_KEY',
    );
    expect(
      formatCleanError(new ApiError(502, 'provider_auth_failed', 'provider_auth_failed')),
    ).toContain('Check GEMINI_API_KEY');
  });

  it('keeps safe server details and ordinary errors intact', () => {
    expect(formatCleanError(new ApiError(413, 'text_too_large', 'The text is too long.'))).toBe(
      'The text is too long.',
    );
    expect(formatCleanError(new Error('Clean-up was cancelled.'))).toBe('Clean-up was cancelled.');
    expect(formatCleanError(null)).toBe('Clean-up failed.');
  });
});
