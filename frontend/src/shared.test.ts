import { describe, expect, it } from 'vitest';
import { healthResponse, type HealthResponse, type ProviderId } from '@alt/shared';

describe('shared', () => {
  it('builds a health response', () => {
    const health: HealthResponse = healthResponse('0.0.0');
    expect(health.ok).toBe(true);
    expect(health.service).toBe('arabic-lecture-transcriber');
  });

  it('narrows provider ids', () => {
    const provider: ProviderId = 'cohere';
    expect(provider).toBe('cohere');
  });
});
