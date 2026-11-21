import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CommandIdSchema,
  CreateProjectCommandSchema,
} from '@harness/contracts';
import {
  SNAPSHOT_EVERY,
  SqliteProjectStore,
  openHarnessDatabase,
} from '@harness/persistence';
import { ProjectService } from './projects.js';

// The project store keeps each project's latest projection in memory and
// checks it against the table's last_sequence on every read. These pin
// the cases where that could go wrong.

const temporaryDirectories: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

let counter = 9900;
const commandId = () => {
  counter += 1;
  return CommandIdSchema.parse(
    `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
  );
};

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'visual-agent-store-'));
  temporaryDirectories.push(root);
  const path = join(root, 'test.db');
  const database = openHarnessDatabase(path);
  const store = new SqliteProjectStore(database.database);
  const service = new ProjectService(store);
  const created = service.createProject(
    CreateProjectCommandSchema.parse({ commandId: commandId(), name: 'Shop' }),
  );
  const projectId = created.project.projection.projectId;
  const rename = (name: string) =>
    service.renameProject(projectId, {
      commandId: commandId(),
      expectedSequence: store.getProjection(projectId)!.lastSequence,
      name,
    });
  return { path, store, service, projectId, rename };
}

describe('project store cache', () => {
  it('appends the same events twice without recording them twice', () => {
    const { store, projectId, rename } = setup();
    rename('Shop 2');
    const events = store.listEvents(projectId);
    const before = store.getProjection(projectId)!;
    const again = store.appendMany(events.slice(-1));
    expect(again).toBe(before);
    expect(store.listEvents(projectId)).toHaveLength(events.length);
  });

  it('never serves a projection from a write that was rolled back', () => {
    const { store, projectId, rename } = setup();
    const before = store.getProjection(projectId)!;
    expect(() =>
      store.transaction(() => {
        rename('Rolled back');
        expect(store.getProjection(projectId)!.project.name).toBe(
          'Rolled back',
        );
        throw new Error('abandon');
      }),
    ).toThrow('abandon');
    const after = store.getProjection(projectId)!;
    expect(after.lastSequence).toBe(before.lastSequence);
    expect(after.project.name).toBe('Shop');
  });

  it('reads the same projection from a fresh connection', () => {
    const { path, store, projectId, rename } = setup();
    rename('Shop 3');
    const fresh = new SqliteProjectStore(openHarnessDatabase(path).database);
    expect(fresh.getProjection(projectId)).toEqual(
      store.getProjection(projectId),
    );
  });

  it('saves full snapshots only now and then, and catches up from the events after one', () => {
    const { path, store, projectId, rename } = setup();
    for (let n = 0; n < SNAPSHOT_EVERY + 40; n += 1) rename(`Shop ${n}`);
    const row = store.database
      .prepare(
        'SELECT last_sequence, projection_json FROM project_projections WHERE project_id = ?',
      )
      .get(projectId) as { last_sequence: number; projection_json: string };
    const saved = JSON.parse(row.projection_json) as { lastSequence: number };
    // The table knows the latest event; the JSON is an earlier snapshot.
    expect(row.last_sequence).toBe(
      store.getProjection(projectId)!.lastSequence,
    );
    expect(saved.lastSequence).toBeLessThan(row.last_sequence);
    expect(row.last_sequence - saved.lastSequence).toBeLessThan(SNAPSHOT_EVERY);
    // A fresh connection rebuilds the same projection from it.
    const fresh = new SqliteProjectStore(openHarnessDatabase(path).database);
    expect(fresh.getProjection(projectId)).toEqual(
      store.getProjection(projectId),
    );
    expect(fresh.getProjection(projectId)!.project.name).toBe(
      `Shop ${SNAPSHOT_EVERY + 39}`,
    );
  });

  it("checks every event itself when a batch's starting point is out of date", () => {
    const { store, projectId, rename } = setup();
    const stale = store.getProjection(projectId)!;
    rename('Moved on');
    const [latest] = store.listEvents(projectId).slice(-1);
    // A batch built on `stale` that claims its result is `stale`: the store
    // must not trust it, and must refuse the clashing sequence.
    expect(() =>
      store.appendMany([{ ...latest!, id: 'event_clash' as never }], {
        from: stale,
        to: stale,
      }),
    ).toThrow(/Sequence \d+ is already occupied/);
    expect(store.getProjection(projectId)!.project.name).toBe('Moved on');
  });

  it('forgets a deleted project', () => {
    const { store, projectId } = setup();
    expect(store.listProjections()).toHaveLength(1);
    store.deleteProject(projectId);
    expect(store.getProjection(projectId)).toBeUndefined();
    expect(store.listProjections()).toHaveLength(0);
  });
});
