import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CommandIdSchema,
  CreateProjectCommandSchema,
  PostMessageCommandSchema,
} from '@harness/contracts';
import { SqliteProjectStore, openHarnessDatabase } from '@harness/persistence';
import type { AgentStepIntent } from '@harness/runtime-simulated';
import { ProjectService } from './projects.js';

// Agents edit the project folder in place, so only one task works in a
// folder at a time; the rest wait their turn and start on their own.

const temporaryDirectories: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

const AGENTS = 10;

interface Run {
  readonly cwd: string;
  emit(intents: AgentStepIntent[]): boolean;
  end(): void;
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'visual-agent-queue-'));
  temporaryDirectories.push(root);
  mkdirSync(join(root, 'repo'));
  const database = openHarnessDatabase(join(root, 'test.db'));
  const store = new SqliteProjectStore(database.database);
  const runs: Run[] = [];
  let active = 0;
  let mostAtOnce = 0;
  const service = new ProjectService(store, {
    folders: { root },
    runtime: { mode: 'live' },
    runner: (input, sink) => {
      active += 1;
      mostAtOnce = Math.max(mostAtOnce, active);
      let end!: () => void;
      const done = new Promise<void>((resolve) => {
        end = () => {
          active -= 1;
          resolve();
        };
      });
      runs.push({ cwd: input.cwd, emit: (i) => sink.emit(i), end });
      return { done, stop: () => end(), send: () => false };
    },
  });
  const projectId = service.createProject(
    CreateProjectCommandSchema.parse({
      commandId: randomUUID(),
      name: 'Shared folder',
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
  const startAll = () => {
    for (const threadId of threads) {
      const thread =
        service.getProject(projectId).projection.threads[threadId]!;
      service.postMessage(
        projectId,
        threadId,
        PostMessageCommandSchema.parse({
          commandId: randomUUID(),
          expectedSequence: thread.lastSequence,
          body: 'Change the folder.',
          intent: 'start_work',
        }),
      );
    }
  };
  return {
    service,
    projectId,
    runs,
    startAll,
    mostAtOnce: () => mostAtOnce,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('one task per folder', () => {
  it('runs ten tasks started at once one after another, oldest first', async () => {
    const { service, projectId, runs, startAll, mostAtOnce } = setup();
    startAll();
    await settle();
    expect(runs).toHaveLength(1);

    let response = service.getProject(projectId);
    const tasks = Object.values(response.projection.tasks).sort(
      (a, b) => a.createdAtSequence - b.createdAtSequence,
    );
    expect(tasks).toHaveLength(AGENTS);
    expect(tasks.every((task) => task.state === 'working')).toBe(true);
    // Everyone else waits, and says on which task.
    expect(response.waitingTasks.map((entry) => entry.taskId)).toEqual(
      tasks.slice(1).map((task) => task.id),
    );
    expect(
      response.waitingTasks.every(
        (entry) => entry.behindTaskId === tasks[0]!.id,
      ),
    ).toBe(true);

    for (let n = 0; n < AGENTS; n += 1) {
      const run = runs[n]!;
      run.emit([{ kind: 'fail', reason: `Task ${n + 1} done.` }]);
      run.end();
      await settle();
      expect(runs).toHaveLength(Math.min(n + 2, AGENTS));
    }

    response = service.getProject(projectId);
    expect(mostAtOnce()).toBe(1);
    expect(response.waitingTasks).toEqual([]);
    expect(
      Object.values(response.projection.tasks).every(
        (task) => task.state !== 'working',
      ),
    ).toBe(true);
    // In the order they were given.
    const order = Object.values(response.projection.tasks)
      .sort((a, b) => a.endedAtSequence! - b.endedAtSequence!)
      .map((task) => task.id);
    expect(order).toEqual(tasks.map((task) => task.id));
  });

  it('drops a waiting task that is stopped before its turn', async () => {
    const { service, projectId, runs, startAll } = setup();
    startAll();
    await settle();
    const waiting = service.getProject(projectId).waitingTasks[0]!;
    const projection = service.getProject(projectId).projection;
    const agent = projection.agents[projection.tasks[waiting.taskId]!.agentId]!;
    service.stopAgent(projectId, agent.id, {
      commandId: CommandIdSchema.parse(randomUUID()),
      expectedSequence: agent.lastSequence,
    });
    expect(
      service
        .getProject(projectId)
        .waitingTasks.some((entry) => entry.taskId === waiting.taskId),
    ).toBe(false);
    runs[0]!.emit([{ kind: 'fail', reason: 'Done.' }]);
    runs[0]!.end();
    await settle();
    // The stopped task never ran; the next one did.
    expect(runs).toHaveLength(2);
    expect(
      service.getProject(projectId).projection.tasks[waiting.taskId]!.state,
    ).not.toBe('working');
  });
});
