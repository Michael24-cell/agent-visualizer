import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CommandIdSchema,
  CreateProjectCommandSchema,
  type AgentId,
} from '@harness/contracts';
import { replayProjectEvents } from '@harness/domain';
import { SqliteProjectStore, openHarnessDatabase } from '@harness/persistence';
import { ProjectService } from './projects.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true });
});

function setup(withFolder = true) {
  const root = mkdtempSync(join(tmpdir(), 'harness-schedules-'));
  directories.push(root);
  mkdirSync(join(root, 'repo'));
  const store = new SqliteProjectStore(
    openHarnessDatabase(join(root, 'test.db')).database,
  );
  // Monday 14 December 2026, 8:00 local time.
  let clock = new Date(2026, 11, 14, 8, 0);
  const service = new ProjectService(store, {
    folders: { root },
    now: () => clock.toISOString(),
  });
  const projectId = service.createProject(
    CreateProjectCommandSchema.parse({
      commandId: randomUUID(),
      name: 'Job search',
      ...(withFolder ? { repositoryPath: join(root, 'repo') } : {}),
    }),
  ).project.projection.projectId;
  const agentId = Object.keys(
    service.getProject(projectId).projection.agents,
  )[0]! as AgentId;
  return {
    store,
    service,
    projectId,
    agentId,
    setClock: (next: Date) => (clock = next),
    project: () => service.getProject(projectId).projection,
  };
}

const id = () => CommandIdSchema.parse(randomUUID());

describe('work that repeats', () => {
  it('runs when due, once, records each run, and survives a rebuild', () => {
    const t = setup();
    const created = t.service.createSchedule(t.projectId, {
      commandId: id(),
      expectedSequence: t.project().lastSequence,
      agentId: t.agentId,
      objective: 'Check the job boards for new postings',
      cadence: { kind: 'daily', at: '09:00' },
    });
    const scheduleId = created.receipt.createdIds.schedules![0]!;
    const schedule = () => t.project().schedules![scheduleId]!;
    expect(new Date(schedule().nextRunAt)).toEqual(new Date(2026, 11, 14, 9));

    // Not yet due.
    expect(t.service.runDueSchedules()).toBe(0);

    t.setClock(new Date(2026, 11, 14, 9, 0, 20));
    expect(t.service.runDueSchedules()).toBe(1);
    // A second check in the same minute starts nothing more.
    expect(t.service.runDueSchedules()).toBe(0);
    const run = schedule().runs[0]!;
    expect(run).toMatchObject({ outcome: 'started' });
    const task = t.project().tasks[run.taskId!]!;
    expect(task.objective).toBe('Check the job boards for new postings');
    expect(new Date(schedule().nextRunAt)).toEqual(new Date(2026, 11, 15, 9));

    // While that task is still going, the next run is skipped, and says why.
    t.setClock(new Date(2026, 11, 15, 9, 1));
    if (['waiting', 'working', 'needs_you'].includes(task.state)) {
      expect(t.service.runDueSchedules()).toBe(0);
      expect(schedule().runs[1]).toMatchObject({
        outcome: 'skipped',
        reason: expect.stringContaining('was still on'),
      });
    }

    const events = t.store.listEvents(t.projectId, 0);
    expect(replayProjectEvents(events).schedules).toEqual(
      t.project().schedules,
    );
  });

  it('pauses, resumes from now without making up missed runs, and removes', () => {
    const t = setup();
    const created = t.service.createSchedule(t.projectId, {
      commandId: id(),
      expectedSequence: t.project().lastSequence,
      agentId: t.agentId,
      objective: 'Summarise new postings',
      cadence: { kind: 'hourly', every: 2 },
    });
    const scheduleId = created.receipt.createdIds.schedules![0]!;
    const schedule = () => t.project().schedules![scheduleId]!;
    t.service.changeSchedule(t.projectId, scheduleId, {
      commandId: id(),
      expectedSequence: schedule().lastSequence,
      action: 'pause',
    });
    t.setClock(new Date(2026, 11, 15, 8, 0));
    expect(t.service.runDueSchedules()).toBe(0);
    t.service.changeSchedule(t.projectId, scheduleId, {
      commandId: id(),
      expectedSequence: schedule().lastSequence,
      action: 'resume',
    });
    expect(new Date(schedule().nextRunAt)).toEqual(new Date(2026, 11, 15, 10));
    expect(schedule().runs).toEqual([]);
    t.service.changeSchedule(t.projectId, scheduleId, {
      commandId: id(),
      expectedSequence: schedule().lastSequence,
      action: 'remove',
    });
    expect(schedule().state).toBe('removed');
    expect(() =>
      t.service.changeSchedule(t.projectId, scheduleId, {
        commandId: id(),
        expectedSequence: schedule().lastSequence,
        action: 'resume',
      }),
    ).toThrow(/not found/);
  });

  it('skips with a reason when there is no folder', () => {
    const t = setup(false);
    const created = t.service.createSchedule(t.projectId, {
      commandId: id(),
      expectedSequence: t.project().lastSequence,
      agentId: t.agentId,
      objective: 'Check postings',
      cadence: { kind: 'daily', at: '09:00' },
    });
    const scheduleId = created.receipt.createdIds.schedules![0]!;
    t.setClock(new Date(2026, 11, 14, 9, 5));
    expect(t.service.runDueSchedules()).toBe(0);
    expect(t.project().schedules![scheduleId]!.runs[0]).toMatchObject({
      outcome: 'skipped',
      reason: 'the project has no folder attached.',
    });
  });

  it('marks the inbox seen, only forward', () => {
    const t = setup();
    const through = t.project().lastSequence;
    t.service.markInboxSeen(t.projectId, { commandId: id(), through });
    expect(t.project().inboxSeenThrough).toBe(through);
    t.service.markInboxSeen(t.projectId, { commandId: id(), through: 1 });
    expect(t.project().inboxSeenThrough).toBe(through);
  });
});
