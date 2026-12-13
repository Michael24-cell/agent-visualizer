import { describe, expect, it } from 'vitest';
import type { ProjectResponse } from '@harness/contracts';
import { keptRules, proposedRules, rulesNote } from './rules-model';

function project(rules: object[]): ProjectResponse {
  return {
    projection: {
      agents: { agent_one: { name: 'Agent 1' } },
      tasks: { task_a: { title: 'Seed the database' } },
      rules: Object.fromEntries(
        rules.map((rule, index) => [
          `rule_${String(index)}`,
          {
            id: `rule_${String(index)}`,
            createdAtSequence: index + 1,
            lastSequence: index + 1,
            ...rule,
          },
        ]),
      ),
    },
  } as unknown as ProjectResponse;
}

describe('rules lists', () => {
  it('splits suggestions from kept rules and names where each came from', () => {
    const p = project([
      { text: 'Use pnpm.', state: 'active', source: 'user' },
      {
        text: 'Seed first.',
        state: 'proposed',
        source: 'agent',
        agentId: 'agent_one',
        taskId: 'task_a',
      },
      { text: 'Old.', state: 'removed', source: 'user' },
      { text: 'Later.', state: 'proposed', source: 'agent' },
    ]);
    expect(proposedRules(p).map((row) => [row.rule.text, row.from])).toEqual([
      ['Seed first.', 'Agent 1'],
      ['Later.', 'An agent'],
    ]);
    expect(proposedRules(p)[0]!.taskTitle).toBe('Seed the database');
    expect(keptRules(p).map((row) => [row.rule.text, row.from])).toEqual([
      ['Use pnpm.', 'You'],
    ]);
    expect(rulesNote(p)).toBe('1 rule · 2 to review');
    expect(rulesNote(project([]))).toBe('what agents learn');
  });
});
