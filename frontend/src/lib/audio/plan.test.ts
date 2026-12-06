import { describe, expect, it } from 'vitest';
import { PlanError, chunkFileName, planChunks, validatePlan } from './plan';

describe('chunk planner', () => {
  it('produces a single chunk for short audio', () => {
    const plan = planChunks({ durationSeconds: 300, chunkSeconds: 900, overlapSeconds: 8 });
    expect(plan).toEqual([{ index: 0, start: 0, end: 300, duration: 300 }]);
  });

  it('handles an exact multiple of the chunk length', () => {
    const plan = planChunks({ durationSeconds: 1800, chunkSeconds: 900, overlapSeconds: 8 });
    expect(plan).toHaveLength(2);
    expect(plan[0]).toEqual({ index: 0, start: 0, end: 900, duration: 900 });
    expect(plan[1]?.start).toBe(892);
    expect(plan[1]?.end).toBe(1800);
    expect(validatePlan(plan, 1800)).toEqual([]);
  });

  it('keeps an 8 second overlap between neighbours', () => {
    const plan = planChunks({ durationSeconds: 3600, chunkSeconds: 900, overlapSeconds: 8 });
    expect(plan).toHaveLength(5);
    for (let i = 1; i < plan.length; i += 1) {
      const previous = plan[i - 1];
      const current = plan[i];
      expect(previous).toBeDefined();
      expect(current).toBeDefined();
      const overlap = (previous?.end ?? 0) - (current?.start ?? 0);
      expect(overlap).toBeCloseTo(8, 3);
    }
    expect(plan[plan.length - 1]?.end).toBe(3600);
  });

  it('covers a non-divisible duration', () => {
    const duration = 120 * 60 + 37;
    const plan = planChunks({ durationSeconds: duration, chunkSeconds: 900, overlapSeconds: 8 });
    expect(plan[0]?.start).toBe(0);
    expect(plan[plan.length - 1]?.end).toBeCloseTo(duration, 3);
    expect(validatePlan(plan, duration)).toEqual([]);
  });

  it('folds a tiny tail into the previous chunk', () => {
    const plan = planChunks({ durationSeconds: 1795, chunkSeconds: 900, overlapSeconds: 8 });
    expect(plan).toHaveLength(2);
    expect(plan[1]?.end).toBe(1795);
    expect(plan[1]?.duration).toBeGreaterThan(900);
    expect(validatePlan(plan, 1795)).toEqual([]);
  });

  it('works with zero overlap', () => {
    const plan = planChunks({ durationSeconds: 100, chunkSeconds: 60, overlapSeconds: 0 });
    expect(plan.map((chunk) => chunk.start)).toEqual([0, 60]);
    expect(validatePlan(plan, 100)).toEqual([]);
  });

  it('rejects invalid input', () => {
    expect(() => planChunks({ durationSeconds: 0, chunkSeconds: 900, overlapSeconds: 8 })).toThrow(
      PlanError,
    );
    expect(() => planChunks({ durationSeconds: 100, chunkSeconds: 0, overlapSeconds: 0 })).toThrow(
      PlanError,
    );
    expect(() =>
      planChunks({ durationSeconds: 100, chunkSeconds: 60, overlapSeconds: 60 }),
    ).toThrow(PlanError);
    expect(() =>
      planChunks({ durationSeconds: 100, chunkSeconds: 60, overlapSeconds: -1 }),
    ).toThrow(PlanError);
    expect(() => planChunks({ durationSeconds: 100, chunkSeconds: 30, overlapSeconds: 0 })).toThrow(
      PlanError,
    );
    expect(() =>
      planChunks({ durationSeconds: 100, chunkSeconds: 21 * 60, overlapSeconds: 0 }),
    ).toThrow(PlanError);
  });

  it('reports structural problems', () => {
    const problems = validatePlan(
      [
        { index: 0, start: 5, end: 10, duration: 5 },
        { index: 2, start: 12, end: 20, duration: 8 },
      ],
      60,
    );
    expect(problems.length).toBeGreaterThan(0);
  });

  it('formats file names', () => {
    expect(chunkFileName(0, 'mp3')).toBe('chunk-0001.mp3');
    expect(chunkFileName(41, 'flac')).toBe('chunk-0042.flac');
  });
});
