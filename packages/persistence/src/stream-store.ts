import type Database from 'better-sqlite3';

// The parts of an event and a projection the generic store needs. Both the
// run stream and the project stream satisfy this shape.
interface StreamEvent {
  readonly id: string;
  readonly sequence: number;
  readonly type: string;
  readonly version: number;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly source: string;
  readonly providerMetadata?: Record<string, unknown> | undefined;
}

interface StreamProjection {
  readonly lastSequence: number;
}

export interface StreamStoreConfig<
  TEvent extends StreamEvent,
  TProjection extends StreamProjection,
> {
  readonly eventsTable: string;
  readonly projectionsTable: string;
  // Column that names the stream in both tables (`run_id`, `project_id`).
  readonly streamColumn: string;
  readonly streamIdOf: (event: TEvent) => string;
  readonly projectionStreamIdOf: (projection: TProjection) => string;
  readonly parseEvent: (input: unknown) => TEvent;
  readonly parseProjection: (input: unknown) => TProjection;
  readonly reduce: (
    current: TProjection | undefined,
    event: TEvent,
  ) => TProjection;
  readonly replay: (events: readonly TEvent[]) => TProjection;
  // Extra rows to write for an event, inside the same transaction.
  readonly onAppend?: (event: TEvent) => void;
}

interface StoredEventRow {
  readonly event_core_json: string;
  readonly provider_metadata_json: string | null;
}

interface ProjectionRow {
  readonly projection_json: string;
}

// Events between full projection snapshots in the table.
export const SNAPSHOT_EVERY = 256;

export class EventStoreError extends Error {
  constructor(
    readonly code: 'duplicate_event' | 'projection_missing',
    message: string,
  ) {
    super(message);
    this.name = 'EventStoreError';
  }
}

// Append-only event stream with a materialized projection per stream.
// Every append validates the event against the reducer before writing, so
// the table never holds an event the projection could not accept.
export class SqliteStreamStore<
  TEvent extends StreamEvent,
  TProjection extends StreamProjection,
> {
  // The last projection written or read per stream. Reading a project
  // used to parse and validate its whole JSON every time; now a read checks
  // one integer (last_sequence) and reuses this copy when it matches. Any
  // rollback leaves the table at an older sequence, so a stale copy is
  // never served. Projections are treated as immutable: reducers return
  // new objects and callers never edit what they are given.
  private readonly cache = new Map<
    string,
    { readonly sequence: number; readonly projection: TProjection }
  >();

  // The sequence of the full projection JSON in the table, per stream. The
  // JSON is rewritten only every SNAPSHOT_EVERY events; in between a commit
  // updates last_sequence alone, and a cold read replays the few events
  // after the snapshot (they are in the event table anyway). Writing the
  // whole project on every commit made each step cost more as it grew.
  private readonly snapshots = new Map<string, number>();

  constructor(
    readonly database: Database.Database,
    private readonly config: StreamStoreConfig<TEvent, TProjection>,
  ) {}

  private deserialize(row: StoredEventRow): TEvent {
    const core = JSON.parse(row.event_core_json) as Record<string, unknown>;
    return this.config.parseEvent({
      ...core,
      ...(row.provider_metadata_json
        ? { providerMetadata: JSON.parse(row.provider_metadata_json) }
        : {}),
    });
  }

  private readStoredEvent(eventId: string): TEvent | undefined {
    const row = this.database
      .prepare(
        `SELECT event_core_json, provider_metadata_json
         FROM ${this.config.eventsTable}
         WHERE id = ?`,
      )
      .get(eventId) as StoredEventRow | undefined;
    return row ? this.deserialize(row) : undefined;
  }

  getProjection(streamId: string): TProjection | undefined {
    const row = this.database
      .prepare(
        `SELECT last_sequence
         FROM ${this.config.projectionsTable}
         WHERE ${this.config.streamColumn} = ?`,
      )
      .get(streamId) as { last_sequence: number } | undefined;
    if (!row) {
      this.cache.delete(streamId);
      return undefined;
    }
    return this.cached(streamId, row.last_sequence);
  }

  // The projection at `sequence`: the cached copy if it is that one, else
  // the stored snapshot, validated, plus the events recorded after it.
  private cached(streamId: string, sequence: number): TProjection {
    const hit = this.cache.get(streamId);
    if (hit && hit.sequence === sequence) return hit.projection;
    const row = this.database
      .prepare(
        `SELECT projection_json
         FROM ${this.config.projectionsTable}
         WHERE ${this.config.streamColumn} = ?`,
      )
      .get(streamId) as ProjectionRow;
    let projection = this.config.parseProjection(
      JSON.parse(row.projection_json),
    );
    this.snapshots.set(streamId, projection.lastSequence);
    if (projection.lastSequence < sequence) {
      for (const event of this.listEvents(streamId, projection.lastSequence)) {
        if (event.sequence > sequence) break;
        projection = this.config.reduce(projection, event);
      }
    }
    this.cache.set(streamId, { sequence, projection });
    return projection;
  }

  // Newest stream first, by when its first event was recorded.
  listProjections(): TProjection[] {
    const rows = this.database
      .prepare(
        `SELECT projection.${this.config.streamColumn} AS stream_id,
                projection.last_sequence AS last_sequence
         FROM ${this.config.projectionsTable} AS projection
         JOIN ${this.config.eventsTable} AS created_event
           ON created_event.${this.config.streamColumn} = projection.${this.config.streamColumn}
          AND created_event.sequence = 1
         ORDER BY created_event.rowid DESC`,
      )
      .all() as { stream_id: string; last_sequence: number }[];
    return rows.map((row) => this.cached(row.stream_id, row.last_sequence));
  }

  listEvents(streamId: string, afterSequence = 0): TEvent[] {
    const rows = this.database
      .prepare(
        `SELECT event_core_json, provider_metadata_json
         FROM ${this.config.eventsTable}
         WHERE ${this.config.streamColumn} = ? AND sequence > ?
         ORDER BY sequence ASC`,
      )
      .all(streamId, afterSequence) as StoredEventRow[];
    return rows.map((row) => this.deserialize(row));
  }

  // Events between two sequences that match one of `match`: of that type
  // and, when a path is given, with `value` at that path in the event JSON
  // (for example `$.payload.output.taskId`).
  listEventsWhere(
    streamId: string,
    range: { readonly from: number; readonly to: number },
    match: readonly { readonly type: string; readonly path?: string }[],
    value: string,
  ): TEvent[] {
    if (!match.length) return [];
    const clauses = match
      .map((item) =>
        item.path
          ? '(type = ? AND json_extract(event_core_json, ?) = ?)'
          : '(type = ?)',
      )
      .join(' OR ');
    const rows = this.database
      .prepare(
        `SELECT event_core_json, provider_metadata_json
         FROM ${this.config.eventsTable}
         WHERE ${this.config.streamColumn} = ?
           AND sequence BETWEEN ? AND ?
           AND (${clauses})
         ORDER BY sequence ASC`,
      )
      .all(
        streamId,
        range.from,
        range.to,
        ...match.flatMap((item) =>
          item.path ? [item.type, item.path, value] : [item.type],
        ),
      ) as StoredEventRow[];
    return rows.map((row) => this.deserialize(row));
  }

  private upsertProjection(
    projection: TProjection,
    updatedAt: string,
    full = false,
  ): void {
    const streamId = this.config.projectionStreamIdOf(projection);
    const snapshot = this.snapshots.get(streamId);
    this.cache.set(streamId, {
      sequence: projection.lastSequence,
      projection,
    });
    if (
      !full &&
      snapshot !== undefined &&
      projection.lastSequence - snapshot < SNAPSHOT_EVERY
    ) {
      this.database
        .prepare(
          `UPDATE ${this.config.projectionsTable}
           SET last_sequence = ?, updated_at = ?
           WHERE ${this.config.streamColumn} = ?`,
        )
        .run(projection.lastSequence, updatedAt, streamId);
      return;
    }
    this.snapshots.set(streamId, projection.lastSequence);
    this.database
      .prepare(
        `INSERT INTO ${this.config.projectionsTable} (
           ${this.config.streamColumn}, last_sequence, projection_json, updated_at
         ) VALUES (?, ?, ?, ?)
         ON CONFLICT(${this.config.streamColumn}) DO UPDATE SET
           last_sequence = excluded.last_sequence,
           projection_json = excluded.projection_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        this.config.projectionStreamIdOf(projection),
        projection.lastSequence,
        JSON.stringify(projection),
        updatedAt,
      );
  }

  // Validates and records one event against `current` (the stream's
  // projection so far in this append) and returns the next projection.
  // The projection row is written once per append, by the caller.
  private appendWithinTransaction(
    event: TEvent,
    current: TProjection | undefined,
    reduced: boolean,
  ): { projection: TProjection | undefined; changed: boolean } {
    const existingEvent = this.readStoredEvent(event.id);
    if (existingEvent) {
      if (JSON.stringify(existingEvent) !== JSON.stringify(event)) {
        throw new EventStoreError(
          'duplicate_event',
          `Event ID ${event.id} was reused with different content.`,
        );
      }
      if (!current) {
        throw new EventStoreError(
          'projection_missing',
          `Projection for idempotent event ${event.id} is missing.`,
        );
      }
      return { projection: current, changed: false };
    }

    // Already applied by the caller against this exact projection.
    const next = reduced ? current : this.config.reduce(current, event);
    const { providerMetadata, ...core } = event;
    this.database
      .prepare(
        `INSERT INTO ${this.config.eventsTable} (
           id, ${this.config.streamColumn}, sequence, type, version, occurred_at,
           recorded_at, source, event_core_json, provider_metadata_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        this.config.streamIdOf(event),
        event.sequence,
        event.type,
        event.version,
        event.occurredAt,
        event.recordedAt,
        event.source,
        JSON.stringify(core),
        providerMetadata ? JSON.stringify(providerMetadata) : null,
      );
    this.config.onAppend?.(event);
    return { projection: next, changed: true };
  }

  append(input: TEvent): TProjection {
    return this.appendMany([input]);
  }

  // Appends every event or none. Callers that need more rows in the same
  // transaction (receipts) wrap this in `database.transaction` themselves;
  // better-sqlite3 nests transactions as savepoints.
  // `prepared` is the caller's own result of applying these events to the
  // projection it read (`from`). When the stream has not moved since —
  // `from` is still the current projection object — that result is used
  // instead of applying every event a second time.
  appendMany(
    events: readonly TEvent[],
    prepared?: {
      readonly from: TProjection | undefined;
      readonly to: TProjection;
    },
  ): TProjection {
    if (events.length === 0) {
      throw new Error('appendMany requires at least one event.');
    }
    return this.database.transaction((items: readonly TEvent[]) => {
      const parsed = items.map((item) => this.config.parseEvent(item));
      const streamId = this.config.streamIdOf(parsed[0]!);
      let projection = this.getProjection(streamId);
      const reduced = prepared !== undefined && prepared.from === projection;
      let changed = false;
      let recordedAt = parsed[0]!.recordedAt;
      for (const event of parsed) {
        if (this.config.streamIdOf(event) !== streamId) {
          throw new Error('appendMany takes events from one stream.');
        }
        const result = this.appendWithinTransaction(event, projection, reduced);
        projection = result.projection;
        if (result.changed) {
          changed = true;
          recordedAt = event.recordedAt;
        }
      }
      if (reduced && changed) projection = prepared.to;
      if (!projection) throw new Error('No projection was produced.');
      if (changed) this.upsertProjection(projection, recordedAt);
      return projection;
    })(events);
  }

  rebuildProjection(streamId: string): TProjection {
    const events = this.listEvents(streamId);
    const projection = this.config.replay(events);
    this.upsertProjection(
      projection,
      events.at(-1)?.recordedAt ?? new Date(0).toISOString(),
      true,
    );
    return projection;
  }

  rebuildAllProjections(): TProjection[] {
    const rows = this.database
      .prepare(
        `SELECT DISTINCT ${this.config.streamColumn} AS stream_id
         FROM ${this.config.eventsTable}
         ORDER BY stream_id`,
      )
      .all() as Array<{ stream_id: string }>;
    return rows.map(({ stream_id }) => this.rebuildProjection(stream_id));
  }
}
