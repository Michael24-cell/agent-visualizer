import { describe, expect, it } from 'vitest';
import { claudeHeadroom, readClaudeLimits } from './limits.js';

// Trimmed from a real answer on a Claude Pro plan (SDK 0.3.278).
const pro = {
  subscription_type: 'pro',
  rate_limits_available: true,
  rate_limits: {
    five_hour: {
      utilization: 4,
      resets_at: '2026-12-05T16:49:59.694714+00:00',
    },
    seven_day: {
      utilization: 11,
      resets_at: '2026-12-11T06:59:59.694736+00:00',
    },
    limits: [
      {
        kind: 'session',
        group: 'session',
        percent: 4,
        resets_at: '2026-12-05T16:49:59.694714+00:00',
      },
      {
        kind: 'weekly_all',
        group: 'weekly',
        percent: 11,
        resets_at: '2026-12-11T06:59:59.694736+00:00',
      },
    ],
  },
};

describe('Claude plan limits', () => {
  it('reads the 5-hour and weekly windows', () => {
    expect(claudeHeadroom(pro)).toEqual({
      engine: 'claude',
      plan: 'pro',
      windows: [
        {
          kind: 'five_hour',
          usedPercent: 4,
          resetsAt: '2026-12-05T16:49:59.694Z',
        },
        {
          kind: 'weekly',
          usedPercent: 11,
          resetsAt: '2026-12-11T06:59:59.694Z',
        },
      ],
      limited: false,
    });
  });

  it('falls back to the fixed fields, and says when a window is full', () => {
    const headroom = claudeHeadroom({
      ...pro,
      rate_limits: { five_hour: { utilization: 100, resets_at: null } },
    });
    expect(headroom).toMatchObject({
      windows: [{ kind: 'five_hour', usedPercent: 100 }],
      limited: true,
    });
  });

  it('has nothing to show for a key, or when the read fails', async () => {
    expect(
      claudeHeadroom({ rate_limits_available: false, rate_limits: null }),
    ).toBeUndefined();
    expect(
      await readClaudeLimits(async () => {
        throw new Error('not signed in');
      }),
    ).toBeUndefined();
  });
});
