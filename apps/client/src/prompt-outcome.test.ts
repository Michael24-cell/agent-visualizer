import type { Message, ProjectResponse } from '@harness/contracts';
import { describe, expect, it } from 'vitest';
import { promptOutcomes } from './prompt-outcome';

const project = {
  projection: {
    threads: {
      t_plan: { id: 't_plan', kind: 'coordinator' },
      t_a: { id: 't_a', kind: 'agent', agentId: 'agent_a' },
    },
    agents: { agent_a: { id: 'agent_a', name: 'Agent 1' } },
    tasks: {
      task_1: {
        id: 'task_1',
        title: 'Add login',
        state: 'done',
        originMessageId: 'm_work',
        usage: {
          'claude-sonnet': {
            provider: 'claude_plan',
            inputTokens: 1000,
            outputTokens: 200,
            turns: 2,
          },
        },
      },
    },
    outputs: {
      o1: { taskId: 'task_1', title: 'Write', location: 'a.ts' },
      o2: { taskId: 'task_1', title: 'Edit', location: 'a.ts' },
      o3: { taskId: 'task_1', title: 'Write', location: 'b.ts' },
      o4: { taskId: 'task_other', title: 'Write', location: 'c.ts' },
    },
    proposals: {
      p1: {
        kind: 'plan',
        messageId: 'm_plan',
        state: 'approved',
        payload: { planId: 'plan_1' },
      },
    },
    plans: {
      plan_1: { version: 2, tasks: [{}, {}], assignedAtSequence: 9 },
    },
    checks: {
      c1: {
        taskId: 'task_1',
        name: 'test',
        state: 'failed',
        startedAtSequence: 3,
      },
      c2: {
        taskId: 'task_1',
        name: 'test',
        state: 'passed',
        startedAtSequence: 6,
      },
      c3: {
        taskId: 'task_1',
        name: 'lint',
        state: 'failed',
        startedAtSequence: 7,
      },
    },
  },
} as unknown as ProjectResponse;

const message = (id: string, threadId: string) =>
  ({ id, threadId }) as unknown as Message;

describe('what a prompt led to', () => {
  const outcome = promptOutcomes(project);

  it('names the room and counts each changed file once and each check by its last run', () => {
    expect(outcome(message('m_work', 't_a'))).toMatchObject({
      room: 'Agent 1',
      roomId: 'agent_a',
      task: {
        title: 'Add login',
        state: 'done',
        changed: 2,
        checksPassed: 1,
        checksFailed: 1,
      },
    });
    expect(outcome(message('m_work', 't_a')).task?.used).toMatch(/tokens/);
  });

  it('shows the plan a Planner prompt drafted', () => {
    expect(outcome(message('m_plan', 't_plan')).plan).toEqual({
      version: 2,
      tasks: 2,
      status: 'Assigned',
    });
  });

  it('has no task for a prompt that started none', () => {
    expect(outcome(message('m_chat', 't_plan'))).toEqual({
      room: 'Planner',
      roomId: 'coordinator',
    });
  });
});
