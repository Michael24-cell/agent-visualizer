import type Database from 'better-sqlite3';

interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

const migrations: readonly Migration[] = [
  {
    version: 1,
    name: 'foundation-records',
    sql: `
      CREATE TABLE foundation_records (
        id TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: 'events-and-run-projections',
    sql: `
      CREATE TABLE events (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        sequence INTEGER NOT NULL CHECK (sequence > 0),
        type TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version > 0),
        occurred_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        source TEXT NOT NULL,
        event_core_json TEXT NOT NULL,
        provider_metadata_json TEXT,
        UNIQUE (run_id, sequence)
      );

      CREATE INDEX events_run_sequence_idx
        ON events (run_id, sequence);

      CREATE TRIGGER events_are_append_only_update
      BEFORE UPDATE ON events
      BEGIN
        SELECT RAISE(ABORT, 'events are append-only');
      END;

      CREATE TRIGGER events_are_append_only_delete
      BEFORE DELETE ON events
      BEGIN
        SELECT RAISE(ABORT, 'events are append-only');
      END;

      CREATE TABLE run_projections (
        run_id TEXT PRIMARY KEY,
        last_sequence INTEGER NOT NULL CHECK (last_sequence > 0),
        projection_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    // Increment 2.6: one append-only stream per project, with messages and
    // command receipts written in the same transaction as the events.
    version: 3,
    name: 'project-streams-messages-receipts',
    sql: `
      CREATE TABLE project_events (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        sequence INTEGER NOT NULL CHECK (sequence > 0),
        type TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version > 0),
        occurred_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        source TEXT NOT NULL,
        event_core_json TEXT NOT NULL,
        provider_metadata_json TEXT,
        UNIQUE (project_id, sequence)
      );

      CREATE INDEX project_events_project_sequence_idx
        ON project_events (project_id, sequence);

      CREATE TRIGGER project_events_are_append_only_update
      BEFORE UPDATE ON project_events
      BEGIN
        SELECT RAISE(ABORT, 'project events are append-only');
      END;

      CREATE TRIGGER project_events_are_append_only_delete
      BEFORE DELETE ON project_events
      BEGIN
        SELECT RAISE(ABORT, 'project events are append-only');
      END;

      CREATE TABLE project_projections (
        project_id TEXT PRIMARY KEY,
        last_sequence INTEGER NOT NULL CHECK (last_sequence > 0),
        projection_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        sequence INTEGER NOT NULL CHECK (sequence > 0),
        message_json TEXT NOT NULL,
        UNIQUE (project_id, sequence)
      );

      CREATE INDEX messages_thread_sequence_idx
        ON messages (thread_id, sequence);

      CREATE TRIGGER messages_are_append_only_update
      BEFORE UPDATE ON messages
      BEGIN
        SELECT RAISE(ABORT, 'messages are append-only');
      END;

      CREATE TRIGGER messages_are_append_only_delete
      BEFORE DELETE ON messages
      BEGIN
        SELECT RAISE(ABORT, 'messages are append-only');
      END;

      CREATE TABLE command_receipts (
        command_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        first_sequence INTEGER NOT NULL CHECK (first_sequence > 0),
        last_sequence INTEGER NOT NULL CHECK (last_sequence > 0),
        created_ids_json TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
    `,
  },
  {
    // Deleting a project. Events and messages stay append-only, except for a
    // project the user asked to delete: its id is written to project_purges
    // inside the delete transaction, and the triggers let only those rows go.
    version: 4,
    name: 'project-purge',
    sql: `
      CREATE TABLE project_purges (project_id TEXT PRIMARY KEY);

      DROP TRIGGER project_events_are_append_only_delete;
      CREATE TRIGGER project_events_are_append_only_delete
      BEFORE DELETE ON project_events
      WHEN NOT EXISTS (
        SELECT 1 FROM project_purges WHERE project_id = OLD.project_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'project events are append-only');
      END;

      DROP TRIGGER messages_are_append_only_delete;
      CREATE TRIGGER messages_are_append_only_delete
      BEFORE DELETE ON messages
      WHEN NOT EXISTS (
        SELECT 1 FROM project_purges WHERE project_id = OLD.project_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'messages are append-only');
      END;
    `,
  },
  {
    // The Prompts list: your own messages across a project's rooms, newest
    // first, without reading every reply and agent message on the way.
    version: 5,
    name: 'messages-by-author',
    sql: `
      CREATE INDEX messages_project_role_sequence_idx
        ON messages (
          project_id,
          json_extract(message_json, '$.author.role'),
          sequence
        );
    `,
  },
  {
    // The Usage view: one project's model calls in a time window, without
    // reading every other event on the way.
    version: 6,
    name: 'events-by-type-and-time',
    sql: `
      CREATE INDEX project_events_project_type_time_idx
        ON project_events (project_id, type, occurred_at);
    `,
  },
];

export function runMigrations(database: Database.Database): number {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedVersions = new Set(
    database
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all()
      .map((row) => (row as { version: number }).version),
  );

  const applyMigration = database.transaction((migration: Migration) => {
    database.exec(migration.sql);
    database
      .prepare(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
      )
      .run(migration.version, migration.name, new Date().toISOString());
  });

  for (const migration of migrations) {
    if (!appliedVersions.has(migration.version)) {
      applyMigration(migration);
    }
  }

  return getMigrationCount(database);
}

export function getMigrationCount(database: Database.Database): number {
  const row = database
    .prepare('SELECT COUNT(*) AS count FROM schema_migrations')
    .get() as { count: number };

  return row.count;
}
