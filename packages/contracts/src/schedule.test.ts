import { describe, expect, it } from 'vitest';
import { describeCadence, nextRunAfter } from './schedule.js';

// Local times, built the way the schedule reads them.
const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min);

describe('when a repeating task runs next', () => {
  it('daily: later today, else tomorrow', () => {
    const cadence = { kind: 'daily', at: '09:00' } as const;
    expect(nextRunAfter(cadence, at(2026, 12, 14, 8, 0))).toEqual(
      at(2026, 12, 14, 9, 0),
    );
    // Exactly on time counts as done: the next one is tomorrow.
    expect(nextRunAfter(cadence, at(2026, 12, 14, 9, 0))).toEqual(
      at(2026, 12, 15, 9, 0),
    );
  });

  it('weekdays skip the weekend', () => {
    const cadence = { kind: 'weekdays', at: '08:30' } as const;
    // Friday 18 December 2026, after the time: Monday the 21st.
    expect(nextRunAfter(cadence, at(2026, 12, 18, 10, 0))).toEqual(
      at(2026, 12, 21, 8, 30),
    );
  });

  it('weekly lands on its day, a week out when that day has passed', () => {
    const cadence = { kind: 'weekly', day: 1, at: '07:00' } as const;
    expect(nextRunAfter(cadence, at(2026, 12, 13, 12))).toEqual(
      at(2026, 12, 14, 7, 0),
    );
    expect(nextRunAfter(cadence, at(2026, 12, 14, 7, 0))).toEqual(
      at(2026, 12, 21, 7, 0),
    );
  });

  it('hourly counts from now', () => {
    expect(
      nextRunAfter({ kind: 'hourly', every: 6 }, at(2026, 12, 14, 23, 15)),
    ).toEqual(at(2026, 12, 15, 5, 15));
  });

  it('says it in words', () => {
    expect(describeCadence({ kind: 'daily', at: '09:05' })).toBe(
      'Every day at 9:05 AM',
    );
    expect(describeCadence({ kind: 'weekdays', at: '13:30' })).toBe(
      'Weekdays at 1:30 PM',
    );
    expect(describeCadence({ kind: 'weekly', day: 0, at: '00:00' })).toBe(
      'Sundays at 12:00 AM',
    );
    expect(describeCadence({ kind: 'hourly', every: 1 })).toBe('Every hour');
  });
});
