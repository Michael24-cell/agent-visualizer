import { describe, expect, it } from 'vitest';
import { planCheckIn } from './plan-check-in.js';
import type { ProjectProjection } from './project-projection.js';

type TaskSeed = {
  id: string;
  title: string;
  objective?: string;
  state: string;
  ended?: number;
  reason?: string;
};

function projection(
  tasks: TaskSeed[],
  options: {
    features?: string[];
    risks?: string[];
    checked?: number;
    repeats?: string[];
  } = {},
): ProjectProjection {
  return {
    tasks: Object.fromEntries(
      tasks.map((task) => [
        task.id,
        {
          id: task.id,
          title: task.title,
          objective: task.objective ?? task.title,
          state: task.state,
          ...(task.ended ? { endedAtSequence: task.ended } : {}),
          ...(task.reason ? { endReason: task.reason } : {}),
        },
      ]),
    ),
    planDocument: {
      sections: {
        ...(options.features ? { features: { lines: options.features } } : {}),
        ...(options.risks ? { risks: { lines: options.risks } } : {}),
      },
    },
    schedules: options.repeats
      ? {
          schedule_a: {
            runs: options.repeats.map((taskId) => ({ taskId })),
          },
        }
      : {},
    ...(options.checked ? { planCheckedThrough: options.checked } : {}),
  } as unknown as ProjectProjection;
}

describe('plan check-ins', () => {
  it('waits for a stretch of work while work is still going', () => {
    const p = projection([
      { id: 't1', title: 'Invoice list', state: 'done', ended: 10 },
      { id: 't2', title: 'Export job', state: 'done', ended: 12 },
      { id: 't3', title: 'Email digest', state: 'working' },
    ]);
    expect(planCheckIn(p)).toBeUndefined();
  });

  it('marks covered features done, adds extra work, and records failures', () => {
    const p = projection(
      [
        {
          id: 't1',
          title: 'Build the invoice page',
          objective: 'A page listing every invoice list entry with download',
          state: 'done',
          ended: 10,
        },
        { id: 't2', title: 'Add a footer', state: 'done', ended: 14 },
        {
          id: 't3',
          title: 'Email digest',
          state: 'failed',
          ended: 16,
          reason: 'SMTP   login was refused.',
        },
        { id: 't4', title: 'Check job boards', state: 'done', ended: 18 },
      ],
      {
        features: ['Invoice list', 'Email digest', 'Offline sync (done)'],
        risks: ['Payments are undecided'],
        repeats: ['t4'],
      },
    );
    const check = planCheckIn(p)!;
    expect(check.through).toBe(18);
    expect(check.finished).toBe(4);
    expect(check.markedDone).toEqual(['Invoice list']);
    expect(check.added).toEqual(['Add a footer (done)']);
    expect(check.risks).toEqual([
      'Email digest: failed. SMTP login was refused.',
    ]);
    expect(check.changes).toEqual([
      {
        sectionId: 'features',
        lines: [
          'Invoice list (done)',
          'Email digest',
          'Offline sync (done)',
          'Add a footer (done)',
        ],
      },
      {
        sectionId: 'risks',
        lines: [
          'Payments are undecided',
          'Email digest: failed. SMTP login was refused.',
        ],
      },
    ]);

    // Once checked in, the same work is not suggested again.
    expect(planCheckIn(projection([], { checked: 18 }))).toBeUndefined();
  });

  it('checks in when all the work is finished, and drops failures retried', () => {
    const p = projection([
      { id: 't1', title: 'Email digest', state: 'failed', ended: 5 },
      { id: 't2', title: 'Email digest', state: 'done', ended: 9 },
    ]);
    const check = planCheckIn(p)!;
    expect(check.risks).toEqual([]);
    expect(check.added).toEqual(['Email digest (done)']);
  });
});
