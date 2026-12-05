import { describe, expect, it } from 'vitest';
import { percentLeft, planName, resetLabel } from './plan-format';

describe('plan limits wording', () => {
  it('names the plan and what is left of its tightest window', () => {
    const plan = {
      engine: 'claude' as const,
      plan: 'pro',
      windows: [
        { kind: 'five_hour' as const, usedPercent: 9 },
        { kind: 'weekly' as const, usedPercent: 11.4 },
      ],
      limited: false,
    };
    expect(planName(plan)).toBe('Claude Pro');
    expect(percentLeft(plan)).toBe(89);
    expect(percentLeft({ ...plan, windows: [] })).toBeUndefined();
  });

  it('gives a time today, and a weekday further out', () => {
    const now = new Date('2026-12-05T12:00:00Z');
    expect(resetLabel('2026-12-05T15:00:00Z', now)).not.toMatch(
      /^[A-Z][a-z]{2} /,
    );
    expect(resetLabel('2026-12-10T15:00:00Z', now)).toMatch(
      /^[A-Z][a-z]{2,3}\.? /,
    );
  });
});
