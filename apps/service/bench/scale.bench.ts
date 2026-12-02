import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  CreateProjectCommandSchema,
  PostMessageCommandSchema,
} from '@harness/contracts';
import { SqliteProjectStore, openHarnessDatabase } from '@harness/persistence';
import type { AgentStepIntent } from '@harness/runtime-simulated';
import { ProjectService } from '../src/projects.js';

// Many agents, each running tasks turn by turn, the way live runs report.
// Prints how long a step takes and how big the project gets as it grows.

const AGENTS = Number(process.env.AGENTS ?? 20);
const TASKS = Number(process.env.TASKS ?? 3);
const TURNS = Number(process.env.TURNS ?? 15);

const root = mkdtempSync(join(tmpdir(), 'harness-bench-'));
mkdirSync(join(root, 'repo'));
const database = openHarnessDatabase(join(root, 'bench.db'));
const store = new SqliteProjectStore(database.database);
// One task works in the folder at a time, so runs take turns: each is
// driven through its turns, then ended, and the next one starts.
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
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const created = service.createProject(
  CreateProjectCommandSchema.parse({
    commandId: randomUUID(),
    name: 'Bench',
    repositoryPath: join(root, 'repo'),
  }),
);
const projectId = created.project.projection.projectId;
const threads: string[] = [];
for (let a = 0; a < AGENTS; a += 1) {
  const response = service.createAgent(projectId, {
    commandId: randomUUID(),
    expectedSequence: service.getProject(projectId).projection.lastSequence,
    name: `Agent ${a + 1}`,
    category: 'interface',
  });
  const id = response.receipt.createdIds.agents![0]!;
  threads.push(response.project.projection.agents[id]!.threadId);
}

const turn = (task: number, n: number): AgentStepIntent[] => [
  {
    kind: 'usage',
    modelId: 'claude-sonnet-5',
    provider: 'anthropic',
    inputTokens: 20_000,
    outputTokens: 800,
  },
  { kind: 'say', body: `Working on part ${n} of task ${task}. `.repeat(6) },
  { kind: 'activity', tool: 'Read', target: `src/file-${n}.ts` },
  {
    kind: 'output',
    outputKind: 'diff',
    title: `src/file-${n}.ts`,
    digest: 'Edited.',
    location: `src/file-${n}.ts`,
    diff: '@@ -1,3 +1,4 @@\n a\n-b\n+c\n+d\n e',
  },
  {
    kind: 'check_pass',
    name: 'tests',
    command: 'npm test',
    summary: '12 passed',
  },
];

const stepTimes: number[] = [];
const rows: string[] = [];
for (let t = 0; t < TASKS; t += 1) {
  sinks.length = 0;
  for (const threadId of threads) {
    const thread = service.getProject(projectId).projection.threads[threadId]!;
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
    await settle();
    const run = sinks[a]!;
    for (let n = 0; n < TURNS; n += 1) {
      const start = performance.now();
      run.emit(turn(t, n));
      stepTimes.push(performance.now() - start);
    }
    run.emit([{ kind: 'fail', reason: 'Bench task over.' }]);
    run.end();
  }
  await settle();
  const projection = service.getProject(projectId);
  const json = JSON.stringify(projection);
  const recent = stepTimes.slice(-AGENTS * TURNS);
  const avg = recent.reduce((s, x) => s + x, 0) / recent.length;
  const readStart = performance.now();
  for (let i = 0; i < 20; i += 1) service.getProject(projectId);
  const read = (performance.now() - readStart) / 20;
  rows.push(
    `after ${t + 1} task(s)/agent: events=${projection.projection.lastSequence} ` +
      `project JSON=${(json.length / 1024).toFixed(0)} KB ` +
      `appliedEventIds=${projection.projection.appliedEventIds?.length ?? 0} ` +
      `avg step=${avg.toFixed(1)} ms  read project=${read.toFixed(1)} ms`,
  );
  const parts = Object.entries(projection.projection)
    .map(([key, value]) => [key, JSON.stringify(value ?? null).length] as const)
    .filter(([, size]) => size > 10_240)
    .sort((a, b) => b[1] - a[1])
    .map(([key, size]) => `${key} ${(size / 1024).toFixed(0)} KB`);
  rows.push(`    largest: ${parts.join(', ')}`);
}
console.log(`${AGENTS} agents × ${TASKS} tasks × ${TURNS} turns`);
for (const row of rows) console.log(row);
service.stopAll();
rmSync(root, { recursive: true, force: true });
process.exit(0);
