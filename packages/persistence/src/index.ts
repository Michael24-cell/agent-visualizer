import Database from 'better-sqlite3';
import type { FoundationRecord } from '@harness/contracts';
import { runMigrations } from './migrations.js';

export interface HarnessDatabase {
  readonly database: Database.Database;
  readonly migrationCount: number;
  close(): void;
}

export function openHarnessDatabase(databasePath: string): HarnessDatabase {
  const database = new Database(databasePath);
  database.pragma('foreign_keys = ON');
  database.pragma('journal_mode = WAL');
  // With WAL, NORMAL is SQLite's recommended setting: a crash of the app
  // loses nothing; a power cut can lose the last moment of writes but
  // never corrupts the file. FULL flushes to disk on every commit, which
  // made each agent step wait on the disk.
  database.pragma('synchronous = NORMAL');
  const migrationCount = runMigrations(database);

  return {
    database,
    migrationCount,
    close: () => database.close(),
  };
}

// Rows from another program's SQLite file, opened read-only so nothing in
// it can change. Undefined when the file is missing or cannot be read.
export function readOtherDatabase<T>(
  path: string,
  sql: string,
  params: readonly unknown[],
): T[] | undefined {
  let database: Database.Database | undefined;
  try {
    database = new Database(path, { readonly: true, fileMustExist: true });
    database.pragma('query_only = ON');
    return database.prepare(sql).all(...params) as T[];
  } catch {
    return undefined;
  } finally {
    database?.close();
  }
}

export function saveFoundationRecord(
  database: Database.Database,
  record: FoundationRecord,
): void {
  database
    .prepare(
      `INSERT INTO foundation_records (id, value, created_at)
       VALUES (@id, @value, @createdAt)
       ON CONFLICT(id) DO UPDATE SET value = excluded.value`,
    )
    .run(record);
}

export function getFoundationRecord(
  database: Database.Database,
  id: string,
): FoundationRecord | undefined {
  const row = database
    .prepare(
      `SELECT id, value, created_at AS createdAt
       FROM foundation_records
       WHERE id = ?`,
    )
    .get(id);

  return row as FoundationRecord | undefined;
}

export { getMigrationCount, runMigrations } from './migrations.js';
export * from './event-store.js';
export * from './project-store.js';
export { SNAPSHOT_EVERY, SqliteStreamStore } from './stream-store.js';
