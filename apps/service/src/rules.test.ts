import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
  return {
    store,
    service,
    projectId,
    project,
    add,
    folder: join(root, 'repo'),
  };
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

  it('saves the rules into AGENTS.md and CLAUDE.md, touching only its block', () => {
    const t = setup();
    expect(
      t.service.rulesFileStatus(t.projectId).files.map((file) => file.state),
    ).toEqual(['nothing', 'nothing']);

    t.add('Use pnpm, not npm.');
    writeFileSync(join(t.folder, 'AGENTS.md'), '# Mine\n\nKeep this.\n');
    let status = t.service.rulesFileStatus(t.projectId);
    expect(status.block).toContain('- Use pnpm, not npm.');
    expect(status.files.map((file) => [file.path, file.state])).toEqual([
      ['AGENTS.md', 'outdated'],
      ['CLAUDE.md', 'missing'],
    ]);
    const save = (path: 'AGENTS.md' | 'CLAUDE.md') => {
      const file = status.files.find((candidate) => candidate.path === path)!;
      return t.service.writeRulesFile(t.projectId, {
        commandId: id(),
        path,
        rulesDigest: status.rulesDigest,
        ...(file.digest ? { fileDigest: file.digest } : {}),
      });
    };
    save('AGENTS.md');
    save('CLAUDE.md');
    const agents = readFileSync(join(t.folder, 'AGENTS.md'), 'utf8');
    expect(agents).toMatch(
      /^# Mine\n\nKeep this\.\n\n<!-- harness:rules start/,
    );
    expect(agents).toContain('- Use pnpm, not npm.');
    expect(readFileSync(join(t.folder, 'CLAUDE.md'), 'utf8')).toContain(
      '- Use pnpm, not npm.',
    );
    status = t.service.rulesFileStatus(t.projectId);
    expect(status.files.map((file) => file.state)).toEqual(['same', 'same']);

    // A file changed since you looked is not written over.
    const seen = status;
    writeFileSync(join(t.folder, 'CLAUDE.md'), 'Changed by hand.\n');
    t.add('Keep migrations append-only.');
    status = t.service.rulesFileStatus(t.projectId);
    expect(() =>
      t.service.writeRulesFile(t.projectId, {
        commandId: id(),
        path: 'AGENTS.md',
        rulesDigest: seen.rulesDigest,
        fileDigest: seen.files[0]!.digest!,
      }),
    ).toThrow(/rules changed since you looked/);
    expect(() =>
      t.service.writeRulesFile(t.projectId, {
        commandId: id(),
        path: 'CLAUDE.md',
        rulesDigest: status.rulesDigest,
        fileDigest: seen.files[1]!.digest!,
      }),
    ).toThrow(/CLAUDE.md changed since you looked/);

    // With no rules left, saving takes the block out and keeps your text.
    for (const rule of activeRules(t.project().rules)) {
      t.service.changeRule(t.projectId, rule.id, {
        commandId: id(),
        expectedSequence: rule.lastSequence,
        action: 'remove',
      });
    }
    status = t.service.rulesFileStatus(t.projectId);
    save('AGENTS.md');
    expect(readFileSync(join(t.folder, 'AGENTS.md'), 'utf8')).toBe(
      '# Mine\n\nKeep this.\n',
    );
    expect(existsSync(join(t.folder, 'AGENTS.md'))).toBe(true);
    // History names what was saved.
    expect(
      t.store
        .listEvents(t.projectId, 0)
        .filter((event) => event.type === 'rules.file_written'),
    ).toHaveLength(3);
  });
});
