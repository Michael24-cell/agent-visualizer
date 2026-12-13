import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CommandIdSchema,
  CreateProjectCommandSchema,
  PostMessageCommandSchema,
  projectSpend,
} from '@harness/contracts';
import { SqliteProjectStore, openHarnessDatabase } from '@harness/persistence';
import type { AgentStepIntent } from '@harness/runtime-simulated';
import type { ModelPlanner } from './model-planner.js';
import { ProjectService } from './projects.js';

// Spend: every model call is counted (agents and the Planner), and a task
// that reaches the project's per-task limit is stopped.

const temporaryDirectories: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

let counter = 9800;
function commandId() {
  counter += 1;
  return CommandIdSchema.parse(
    `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
  );
}

// 100k in + 10k out on Claude Sonnet 5 ($2 / $10 per M) = $0.30.
const TURN: AgentStepIntent = {
  kind: 'usage',
  modelId: 'claude-sonnet-5',
  provider: 'anthropic',
  inputTokens: 100_000,
  outputTokens: 10_000,
  // Part of the input, read from the cache; does not change the price.
  cachedInputTokens: 80_000,
};

const PLANNER: ModelPlanner = {
  label: 'gpt-6.1-sol',
  modelId: 'gpt-6.1-sol',
  provider: 'openai',
  complete: async () => ({
    text: JSON.stringify({
      tasks: [
        {
          title: 'Invoice page',
          objective: 'List invoices.',
          lane: 'interface',
        },
      ],
      whyThisMany: 'One change.',
    }),
    usage: { inputTokens: 3_000, outputTokens: 500 },
  }),
};

function setup(turns: number, planner?: ModelPlanner) {
  const root = mkdtempSync(join(tmpdir(), 'visual-agent-spend-'));
  temporaryDirectories.push(root);
  mkdirSync(join(root, 'shop'));
  const accepted: boolean[] = [];
  const database = openHarnessDatabase(join(root, 'test.db'));
  const service = new ProjectService(
    new SqliteProjectStore(database.database),
    {
      folders: { root },
      runtime: { mode: 'live' },
      ...(planner ? { planner } : {}),
      runner: (_input, sink) => ({
        done: (async () => {
          // A real run reports after it has started, never during start.
          await Promise.resolve();
          for (let turn = 0; turn < turns; turn += 1) {
            const ok = sink.emit([TURN, { kind: 'say', body: `Turn ${turn}` }]);
            accepted.push(ok);
            if (!ok) return;
            await Promise.resolve();
          }
          sink.emit([{ kind: 'fail', reason: 'Test run over.' }]);
        })(),
        stop() {},
        send: () => false,
      }),
    },
  );
  const created = service.createProject(
    CreateProjectCommandSchema.parse({
      commandId: commandId(),
      name: 'Shop',
      repositoryPath: join(root, 'shop'),
    }),
  );
  const projectId = created.project.projection.projectId;
  const agent = service.createAgent(projectId, {
    commandId: commandId(),
    expectedSequence: created.project.projection.lastSequence,
    name: 'Interface systems',
    category: 'interface',
  });
  const threadId =
    agent.project.projection.agents[agent.receipt.createdIds.agents![0]!]!
      .threadId;
  const limit = (perTaskUsd: number | null) =>
    service.setSpendLimit(projectId, {
      commandId: commandId(),
      expectedSequence: service.getProject(projectId).projection.lastSequence,
      perTaskUsd,
    });
  const runTask = async () => {
    const thread = service.getProject(projectId).projection.threads[threadId]!;
    const response = service.postMessage(
      projectId,
      threadId,
      PostMessageCommandSchema.parse({
        commandId: commandId(),
        expectedSequence: thread.lastSequence,
        body: 'Make the change',
        intent: 'start_work',
      }),
    );
    await service.whenIdle(projectId);
    return service.getProject(projectId).projection.tasks[
      response.receipt.createdIds.tasks![0]!
    ]!;
  };
  return { service, projectId, threadId, accepted, limit, runTask };
}

describe('spending limit', () => {
  it('lets a task run to the end without a limit', async () => {
    const { runTask, accepted } = setup(4);
    const task = await runTask();
    expect(task.state).toBe('failed');
    expect(accepted).toEqual([true, true, true, true]);
  });

  it('stops a task once it reaches the per-task limit, and says so', async () => {
    const { runTask, limit, accepted, service, projectId, threadId } = setup(5);
    limit(0.5);
    expect(service.getProject(projectId).projection.project.spendLimit).toEqual(
      { perTaskUsd: 0.5 },
    );
    const task = await runTask();
    expect(task.state).toBe('stopped');
    expect(task.endReason).toBe(
      'Reached the $0.500 limit for one task ($0.600 at list price).',
    );
    // The turn that crossed the limit is kept; nothing after it runs.
    expect(accepted).toEqual([true, false]);
    expect(task.usage?.['claude-sonnet-5']?.turns).toBe(2);
    const said = service
      .listMessages(projectId, threadId, { limit: 50 })
      .messages.map((message) => message.body);
    expect(said.at(-1)).toMatch(
      /^Stopped "Make the change": Reached the \$0\.500 limit/,
    );
    expect(said).not.toContain('Turn 1');
  });

  it('can be removed again', () => {
    const { limit, service, projectId } = setup(1);
    limit(2);
    limit(null);
    expect(
      service.getProject(projectId).projection.project.spendLimit,
    ).toBeUndefined();
    expect(() => limit(null)).toThrow(/no spending limit to remove/);
  });
});

describe("the Planner's spend", () => {
  it('is recorded and counted in the project total', async () => {
    const { service, projectId } = setup(0, PLANNER);
    service.postMessage(projectId, 'coordinator', {
      commandId: commandId(),
      expectedSequence: Object.values(
        service.getProject(projectId).projection.threads,
      ).find((thread) => thread.kind === 'coordinator')!.lastSequence,
      body: 'Build an invoice page',
      intent: 'chat',
    });
    await service.whenIdle(projectId);
    const projection = service.getProject(projectId).projection;
    expect(projection.plannerUsage).toEqual({
      'gpt-6.1-sol': {
        provider: 'openai',
        inputTokens: 3_000,
        outputTokens: 500,
        turns: 1,
      },
    });
    const spend = projectSpend(projection);
    // 3k × $2/M + 500 × $10/M = $0.011.
    expect(spend.planner.usd).toBeCloseTo(0.011, 6);
    expect(spend.total.usd).toBeCloseTo(0.011, 6);
  });
});

describe('usage over time', () => {
  it('adds up model calls by hour and agent, matching the task totals', async () => {
    const { runTask, service, projectId } = setup(3);
    const task = await runTask();
    const report = service.usage(projectId, { days: 14 });
    expect(report.buckets).toHaveLength(1);
    const bucket = report.buckets[0]!;
    expect(bucket).toMatchObject({
      agentId: task.agentId,
      modelId: 'claude-sonnet-5',
      provider: 'anthropic',
      inputTokens: 300_000,
      outputTokens: 30_000,
      cachedInputTokens: 240_000,
      calls: 3,
    });
    expect(bucket.hour).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}$/);
    // Usage older than the window is left out.
    expect(
      service.usage(projectId, { days: 1 }).buckets.length,
    ).toBeLessThanOrEqual(1);
  });

  it('reads only the usage events, by index', () => {
    const root = mkdtempSync(join(tmpdir(), 'visual-agent-usage-plan-'));
    temporaryDirectories.push(root);
    const database = openHarnessDatabase(join(root, 'test.db')).database;
    const plan = database
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT COUNT(*) FROM project_events
         WHERE project_id = ?
           AND type IN ('task.usage_reported', 'planner.usage_reported')
           AND occurred_at >= ?`,
      )
      .all('project_x', '2026-01-01') as { detail: string }[];
    expect(plan.map((row) => row.detail).join(' ')).toContain(
      'project_events_project_type_time_idx',
    );
  });
});
