import type { ProjectResponse } from '@harness/contracts';
import { describe, expect, it } from 'vitest';
import { inboxItems, unseenCount } from './inbox-model';

const project = {
  projection: {
    agents: { agent_a: { id: 'agent_a', name: 'Scout' } },
    tasks: {
      t1: {
        id: 't1',
        agentId: 'agent_a',
        title: 'Old',
        state: 'done',
        endedAtSequence: 5,
      },
      t2: {
        id: 't2',
        agentId: 'agent_a',
        title: 'Repeat run',
        state: 'failed',
        endedAtSequence: 12,
        endReason: 'Board was down',
      },
      t3: { id: 't3', agentId: 'agent_a', title: 'Running', state: 'working' },
    },
    outputs: { o1: { taskId: 't1', title: 'Write', location: 'a.md' } },
    checks: {},
    schedules: {
      schedule_1: {
        id: 'schedule_1',
        runs: [
          { at: '2026-12-14T09:00:00.000Z', outcome: 'started', taskId: 't2' },
        ],
      },
    },
    inboxSeenThrough: 8,
  },
} as unknown as ProjectResponse;

describe('the inbox', () => {
  it('lists finished work newest first, marks what ended after you looked, and ties repeats to their schedule', () => {
    const items = inboxItems(project);
    expect(items.map((item) => item.taskId)).toEqual(['t2', 't1']);
    expect(items[0]).toMatchObject({
      isNew: true,
      scheduleId: 'schedule_1',
      endReason: 'Board was down',
      agentName: 'Scout',
    });
    expect(items[1]).toMatchObject({ isNew: false, changed: 1 });
    expect(unseenCount(project)).toBe(1);
  });
});
