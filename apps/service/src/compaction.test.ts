import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CommandIdSchema,
  CreateProjectCommandSchema,
  PostMessageCommandSchema,
  type ProjectProjection,
  type TaskDetail,
} from '@harness/contracts';
import { replayProjectEvents } from '@harness/domain';
import { SqliteProjectStore, openHarnessDatabase } from '@harness/persistence';
import type { AgentStepIntent } from '@harness/runtime-simulated';
import { handoffNote } from './catch-up.js';
import { COMPACT_SLACK, KEEP_DETAILED, tasksToCompact } from './compaction.js';
import { ProjectService } from './projects.js';

// Finished tasks beyond the most recent few give up their step-by-step
// detail in the live project; the log still has it, read back on demand.

const temporaryDirectories: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

const AGENTS = 3;
const TASKS = 8; // 24 finished tasks: past KEEP_DETAILED + COMPACT_SLACK.

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'visual-agent-compaction-'));
  temporaryDirectories.push(root);
  mkdirSync(join(root, 'repo'));
  const database = openHarnessDatabase(join(root, 'test.db'));
  const store = new SqliteProjectStore(database.database);
  // Runs take turns in the folder; each is driven, then ended.
  const sinks: {
    emit: (intents: AgentStepIntent[]) => boolean;
    end: () => void;
  }[] = [];
  const service = new ProjectService(store, {
    folders: { root },
    runtime: { mode: 'live' },
    runner: (_input, sink) => {
      let end!: () => void;
      const done = new Promise<void>((resolve) => (end = resolve));
      sinks.push({ emit: (intents) => sink.emit(intents), end });
      return { done, stop: () => end(), send: () => false };
    },
  });
  const projectId = service.createProject(
    CreateProjectCommandSchema.parse({
      commandId: randomUUID(),
      name: 'Long project',
      repositoryPath: join(root, 'repo'),
    }),
  ).project.projection.projectId;
  const threads: string[] = [];
  for (let a = 0; a < AGENTS; a += 1) {
    const response = service.createAgent(projectId, {
      commandId: CommandIdSchema.parse(randomUUID()),
      expectedSequence: service.getProject(projectId).projection.lastSequence,
      name: `Agent ${a + 1}`,
      category: 'interface',
    });
    const id = response.receipt.createdIds.agents![0]!;
    threads.push(response.project.projection.agents[id]!.threadId);
  }
  return { service, store, projectId, threads, sinks };
}

const turn = (task: number, n: number): AgentStepIntent[] => [
  { kind: 'activity', tool: 'Read', target: `src/t${task}-${n}.ts` },
  {
    kind: 'output',
    outputKind: 'diff',
    title: `src/t${task}-${n}.ts`,
    digest: 'Edited.',
    location: `src/t${task}-${n}.ts`,
    diff: `@@ -1 +1 @@\n-old ${task}\n+new ${n}`,
  },
  // The same file rewritten and the same check rerun every turn: it
  // fails the first time and passes the second.
  {
    kind: 'output',
    outputKind: 'diff',
    title: 'src/shared.ts',
    digest: `Version ${n}.`,
    location: 'src/shared.ts',
    diff: `@@ -1 +1 @@\n-v${n}\n+v${n + 1}`,
  },
  n === 0
    ? {
        kind: 'check_fail',
        name: 'tests',
        command: 'npm test',
        summary: '1 failed',
      }
    : {
        kind: 'check_pass',
        name: 'tests',
        command: 'npm test',
        summary: `${n + 1} passed`,
      },
];

// What Map, Review and Undo read about a task: each check run's result
// and each file change's place and time.
const facts = (projection: ProjectProjection, taskId: string) => ({
  checks: Object.values(projection.checks)
    .filter((check) => check.taskId === taskId)
    .map((check) => [check.id, check.name, check.state])
    .sort(),
  changes: Object.values(projection.outputs)
    .filter((output) => output.taskId === taskId)
    .map((output) => [output.id, output.location, output.producedAtSequence])
    .sort(),
});

describe('compaction', () => {
  it('keeps the newest finished tasks whole and reads older ones back from the log', async () => {
    const { service, store, projectId, threads, sinks } = setup();
    const before = new Map<string, TaskDetail>();
    const beforeFacts = new Map<string, ReturnType<typeof facts>>();
    for (let t = 0; t < TASKS; t += 1) {
      sinks.length = 0;
      for (const threadId of threads) {
        const thread =
          service.getProject(projectId).projection.threads[threadId]!;
        service.postMessage(
          projectId,
          threadId,
          PostMessageCommandSchema.parse({
            commandId: randomUUID(),
            expectedSequence: thread.lastSequence,
            body: `Task ${t + 1}`,
            intent: 'start_work',
          }),
        );
      }
      for (let a = 0; a < AGENTS; a += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const run = sinks[a]!;
        for (let n = 0; n < 2; n += 1) run.emit(turn(t, n));
        // What the task did, while the live project still has it.
        const projection = service.getProject(projectId).projection;
        const task = Object.values(projection.tasks).find(
          (candidate) =>
            candidate.state === 'working' &&
            !before.has(candidate.id) &&
            projection.agents[candidate.agentId]?.currentTaskId ===
              candidate.id &&
            Object.values(projection.outputs).some(
              (o) => o.taskId === candidate.id,
            ),
        )!;
        before.set(task.id, service.taskDetail(projectId, task.id));
        beforeFacts.set(task.id, facts(projection, task.id));
        run.emit([{ kind: 'fail', reason: `Task ${t + 1} over.` }]);
        run.end();
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    const projection = service.getProject(projectId).projection;
    const tasks = Object.values(projection.tasks);
    expect(tasks).toHaveLength(AGENTS * TASKS);
    const compacted = tasks.filter((task) => task.compacted);
    const whole = tasks.filter((task) => !task.compacted);
    expect(compacted.length).toBeGreaterThan(0);
    expect(whole.length).toBeGreaterThanOrEqual(KEEP_DETAILED);
    expect(whole.length).toBeLessThanOrEqual(KEEP_DETAILED + COMPACT_SLACK);
    expect(tasksToCompact(projection)).toEqual([]);
    // The oldest went first.
    const newestCompacted = Math.max(
      ...compacted.map((task) => task.endedAtSequence!),
    );
    expect(whole.every((task) => task.endedAtSequence! > newestCompacted)).toBe(
      true,
    );

    for (const task of compacted) {
      expect(task.compacted).toMatchObject({
        activities: 2,
        diffs: 4,
        checks: 1,
        outputs: 0,
      });
      // The live project no longer holds its reads or line diffs…
      expect(
        Object.values(projection.activities).some(
          (activity) => activity.taskId === task.id,
        ),
      ).toBe(false);
      const outputs = Object.values(projection.outputs).filter(
        (output) => output.taskId === task.id,
      );
      expect(outputs.every((output) => output.diff === undefined)).toBe(true);
      // …or the summary of the earlier, failed run…
      const checks = Object.values(projection.checks)
        .filter((check) => check.taskId === task.id)
        .sort((a, b) => a.startedAtSequence - b.startedAtSequence);
      expect(checks.map((check) => [check.state, check.summary])).toEqual([
        ['failed', undefined],
        ['passed', '2 passed'],
      ]);
      // …but every check run and file change is still there, so Map and
      // Review count one failed and one passed, and Undo sees every file
      // this task changed and when.
      expect(facts(projection, task.id)).toEqual(beforeFacts.get(task.id));
      // …but keeps what catch-up and Undo use…
      expect(handoffNote(projection, task)).toContain('Changed: src/');
      expect(handoffNote(projection, task)).toContain('Checks: tests passed');
      // …and the log gives back exactly what was there.
      expect(service.taskDetail(projectId, task.id)).toEqual(
        before.get(task.id),
      );
    }

    // Replaying the log gives the same project.
    expect(replayProjectEvents(store.listEvents(projectId))).toEqual(
      projection,
    );
  });

  it('only compacts finished tasks', () => {
    const { service, projectId } = setup();
    const projection = service.getProject(projectId).projection;
    expect(tasksToCompact(projection)).toEqual([]);
  });
});
