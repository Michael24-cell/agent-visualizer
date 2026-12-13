import type { ProjectResponse, UsageReport } from '@harness/contracts';
import { describe, expect, it } from 'vitest';
import { dailyUsage, heaviestTasks, usageByAgent } from './usage-model';

// Hours are UTC; build them from local times so the test holds anywhere.
const hourOf = (date: Date) => date.toISOString().slice(0, 13);
const now = new Date(2026, 11, 14, 15, 0);
const yesterday = new Date(2026, 11, 13, 10, 0);

const report: UsageReport = {
  since: new Date(2026, 11, 1).toISOString(),
  buckets: [
    {
      hour: hourOf(yesterday),
      agentId: 'agent_a',
      modelId: 'claude-sonnet-5',
      provider: 'anthropic',
      inputTokens: 1000,
      outputTokens: 200,
      calls: 2,
    },
    {
      hour: hourOf(now),
      modelId: 'gpt-6.1-sol',
      provider: 'chatgpt',
      inputTokens: 500,
      outputTokens: 100,
      calls: 1,
    },
  ],
};

const project = {
  projection: {
    agents: { agent_a: { id: 'agent_a', name: 'Scout' } },
    tasks: {
      t1: {
        id: 't1',
        title: 'Big one',
        agentId: 'agent_a',
        usage: {
          'claude-sonnet-5': {
            provider: 'anthropic',
            inputTokens: 9000,
            outputTokens: 1000,
            turns: 3,
          },
        },
      },
      t2: { id: 't2', title: 'No model', agentId: 'agent_a' },
    },
  },
} as unknown as ProjectResponse;

describe('usage', () => {
  it('groups hours into local days, stacked by plan, ending today', () => {
    const days = dailyUsage(report, 7, now);
    expect(days).toHaveLength(7);
    expect(days.at(-1)!.day).toEqual(new Date(2026, 11, 14));
    expect(days.at(-1)!.byKind).toEqual({ claude: 0, chatgpt: 600, other: 0 });
    expect(days.at(-2)!.byKind.claude).toBe(1200);
    expect(days[0]!.total).toBe(0);
  });

  it('ranks agents and the Planner, and the heaviest tasks', () => {
    expect(
      usageByAgent(report, project).map((row) => [row.name, row.tokens]),
    ).toEqual([
      ['Scout', 1200],
      ['Planner', 600],
    ]);
    expect(heaviestTasks(project).map((task) => task.title)).toEqual([
      'Big one',
    ]);
  });

  it('lists Claude Code and Codex used outside Harness as their own rows', () => {
    const withTools: UsageReport = {
      ...report,
      buckets: [
        ...report.buckets,
        {
          hour: hourOf(yesterday),
          tool: 'claude-code',
          modelId: 'claude-opus-5-5',
          provider: 'anthropic',
          inputTokens: 5_000,
          outputTokens: 100,
          calls: 3,
        },
      ],
    };
    expect(
      usageByAgent(withTools, project).map((row) => [row.id, row.name]),
    ).toEqual([
      ['tool:claude-code', 'Claude Code, outside Harness'],
      ['agent_a', 'Scout'],
      ['planner', 'Planner'],
    ]);
    expect(dailyUsage(withTools, 14, now).at(-2)!.byKind.claude).toBe(
      5_100 + 1_200,
    );
  });
});
