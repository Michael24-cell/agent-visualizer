import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CommandIdSchema,
  CreateProjectCommandSchema,
  RULES_ACTIVE_MAX,
  activeRules,
} from '@harness/contracts';
import { replayProjectEvents } from '@harness/domain';
import { SqliteProjectStore, openHarnessDatabase } from '@harness/persistence';
import { ProjectService, ProjectCommandError } from './projects.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'harness-rules-'));
  directories.push(root);
  mkdirSync(join(root, 'repo'));
  const store = new SqliteProjectStore(
    openHarnessDatabase(join(root, 'test.db')).database,
  );
  const service = new ProjectService(store, { folders: { root } });
  const projectId = service.createProject(
    CreateProjectCommandSchema.parse({
      commandId: randomUUID(),
      name: 'Shop',
      repositoryPath: join(root, 'repo'),
    }),
  ).project.projection.projectId;
  const project = () => service.getProject(projectId).projection;
  const add = (text: string) =>
    service.addRule(projectId, {
      commandId: id(),
      expectedSequence: project().lastSequence,
      text,
    }).receipt.createdIds.rules![0]!;
  return { store, service, projectId, project, add };
}

const id = () => CommandIdSchema.parse(randomUUID());

describe('project rules', () => {
  it('adds, rewords and removes your own rules, and survives a rebuild', () => {
    const t = setup();
    const first = t.add('Use pnpm, not npm.');
    t.add('Keep migrations append-only.');
    expect(activeRules(t.project().rules).map((rule) => rule.text)).toEqual([
      'Use pnpm, not npm.',
      'Keep migrations append-only.',
    ]);

    // The same words again are refused, however they are written.
    expect(() => t.add('use pnpm not npm')).toThrow(/already in the list/);

    t.service.changeRule(t.projectId, first, {
      commandId: id(),
      expectedSequence: t.project().rules![first]!.lastSequence,
      action: 'edit',
      text: 'Use pnpm 9, not npm.',
    });
    expect(t.project().rules![first]!.text).toBe('Use pnpm 9, not npm.');

    // A stale edit is refused rather than overwriting a newer one.
    expect(() =>
      t.service.changeRule(t.projectId, first, {
        commandId: id(),
        expectedSequence: t.project().rules![first]!.lastSequence - 1,
        action: 'remove',
      }),
    ).toThrow(ProjectCommandError);

    t.service.changeRule(t.projectId, first, {
      commandId: id(),
      expectedSequence: t.project().rules![first]!.lastSequence,
      action: 'remove',
    });
    expect(activeRules(t.project().rules).map((rule) => rule.text)).toEqual([
      'Keep migrations append-only.',
    ]);
    // A removed rule can be written again.
    t.add('Use pnpm 9, not npm.');

    const rebuilt = replayProjectEvents(t.store.listEvents(t.projectId, 0));
    expect(rebuilt.rules).toEqual(t.project().rules);
  });

  it(`keeps at most ${String(RULES_ACTIVE_MAX)} rules`, () => {
    const t = setup();
    for (let index = 0; index < RULES_ACTIVE_MAX; index += 1) {
      t.add(`Rule number ${String(index)}`);
    }
    expect(() => t.add('One too many')).toThrow(/at most 40 rules/);
  });
});
