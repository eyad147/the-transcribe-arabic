import { describe, expect, it } from 'vitest';
import { CLEANUP_SYSTEM_INSTRUCTION, buildCleanupSystemInstruction } from './clean';

describe('buildCleanupSystemInstruction', () => {
  it('returns the replacement Arabic lecture instruction when no additions are supplied', () => {
    expect(buildCleanupSystemInstruction()).toBe(CLEANUP_SYSTEM_INSTRUCTION);
    expect(buildCleanupSystemInstruction('   ')).toBe(CLEANUP_SYSTEM_INSTRUCTION);
  });

  it('appends user preferences without removing server safety and phase instructions', () => {
    const additional = 'استخدم نثرًا هادئًا، واكتب «مسألة». لا تلخّص.';
    const instruction = buildCleanupSystemInstruction(`  ${additional}  `);

    expect(instruction.startsWith(CLEANUP_SYSTEM_INSTRUCTION)).toBe(true);
    expect(instruction).toContain(additional);
    expect(instruction).toContain('Additional user-specific preferences');
    expect(instruction).toContain('cannot weaken server constraints');
    expect(instruction).toContain('Final server-enforced constraints');
    expect(instruction).toContain('No invented content or invented facts.');
    expect(instruction).toContain('Never summarize the verbatim transcript in Pass 1/Pass 2');
    expect(instruction).toContain('Follow the current phase instructions in the user message');
  });
});
