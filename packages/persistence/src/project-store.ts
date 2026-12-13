import type Database from 'better-sqlite3';
import {
  type UsageBucket,
  CommandReceiptSchema,
  MessageSchema,
  ProjectIdSchema,
  parseProjectEvent,
  type CommandReceipt,
  type Message,
  type MessagesPage,
  type ProjectEvent,
  type ProjectId,
} from '@harness/contracts';
import {
  ProjectProjectionSchema,
  applyProjectEvent,
  replayProjectEvents,
  type ProjectProjection,
} from '@harness/domain';
import { SqliteStreamStore } from './stream-store.js';

interface MessageRow {
  readonly message_json: string;
}

interface ReceiptRow {
  readonly command_id: string;
  readonly project_id: string;
  readonly first_sequence: number;
  readonly last_sequence: number;
  readonly created_ids_json: string;
}

export interface StoredReceipt {
  readonly projectId: ProjectId;
  readonly receipt: CommandReceipt;
}

export interface MessageWindow {
  readonly before?: number | undefined;
  readonly after?: number | undefined;
  readonly limit: number;
}

// Project stream plus the two side tables that must move with it: messages
// (read by cursor, never through the projection) and command receipts
// (idempotent retries). All three are written inside one transaction.
export class SqliteProjectStore {
  private readonly stream: SqliteStreamStore<ProjectEvent, ProjectProjection>;

  constructor(readonly database: Database.Database) {
    this.stream = new SqliteStreamStore<ProjectEvent, ProjectProjection>(
      database,
      {
        eventsTable: 'project_events',
        projectionsTable: 'project_projections',
        streamColumn: 'project_id',
        streamIdOf: (event) => event.projectId,
        projectionStreamIdOf: (projection) => projection.projectId,
        parseEvent: parseProjectEvent,
        parseProjection: (input) => ProjectProjectionSchema.parse(input),
        reduce: applyProjectEvent,
        replay: replayProjectEvents,
        onAppend: (event) => {
          if (event.type === 'message.posted') {
            this.insertMessage(event.payload.message);
          }
        },
      },
    );
  }

  // Runs `work` atomically. Nested calls become savepoints.
  transaction<T>(work: () => T): T {
    return this.database.transaction(work)();
  }

  getProjection(projectId: ProjectId): ProjectProjection | undefined {
    return this.stream.getProjection(ProjectIdSchema.parse(projectId));
  }

  listProjections(): ProjectProjection[] {
    return this.stream.listProjections();
  }

  listEvents(projectId: ProjectId, afterSequence = 0): ProjectEvent[] {
    return this.stream.listEvents(
      ProjectIdSchema.parse(projectId),
      afterSequence,
    );
  }

  // What one task did step by step (its tool uses, outputs and checks, in
  // order), read from the log; finished tasks keep only a summary of this
  // in the live project once compacted. Finished checks name only the
  // check, so every check.finished in the range comes back; the caller
  // keeps the ones whose check it has.
  listTaskDetailEvents(
    projectId: ProjectId,
    taskId: string,
    range: { readonly from: number; readonly to: number },
  ): ProjectEvent[] {
    return this.stream.listEventsWhere(
      ProjectIdSchema.parse(projectId),
      range,
      [
        { type: 'task.tool_used', path: '$.payload.activity.taskId' },
        { type: 'output.produced', path: '$.payload.output.taskId' },
        { type: 'check.started', path: '$.payload.check.taskId' },
        { type: 'check.finished' },
      ],
      taskId,
    );
  }

  appendMany(
    events: readonly ProjectEvent[],
    prepared?: {
      readonly from: ProjectProjection | undefined;
      readonly to: ProjectProjection;
    },
  ): ProjectProjection {
    return this.stream.appendMany(events, prepared);
  }

  // Removes a project and everything recorded for it, in one transaction.
  // The only way rows leave the append-only tables. Returns false when
  // there was no such project.
  deleteProject(projectId: ProjectId): boolean {
    const id = ProjectIdSchema.parse(projectId);
    return this.transaction(() => {
      if (!this.getProjection(id)) return false;
      const db = this.database;
      db.prepare('INSERT INTO project_purges (project_id) VALUES (?)').run(id);
      db.prepare('DELETE FROM messages WHERE project_id = ?').run(id);
      db.prepare('DELETE FROM project_events WHERE project_id = ?').run(id);
      db.prepare('DELETE FROM project_projections WHERE project_id = ?').run(
        id,
      );
      db.prepare('DELETE FROM command_receipts WHERE project_id = ?').run(id);
      db.prepare('DELETE FROM project_purges WHERE project_id = ?').run(id);
      return true;
    });
  }

  rebuildAllProjections(): ProjectProjection[] {
    return this.stream.rebuildAllProjections();
  }

  private insertMessage(message: Message): void {
    this.database
      .prepare(
        `INSERT INTO messages (id, project_id, thread_id, sequence, message_json)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        message.projectId,
        message.threadId,
        message.sequence,
        JSON.stringify(message),
      );
  }

  // Latest page by default; `before` walks older, `after` walks newer.
  // Messages are always returned oldest → newest. Cursors are sequences,
  // so a page never repeats or skips a message.
  listMessages(threadId: string, window: MessageWindow): MessagesPage {
    const limit = window.limit;
    let rows: MessageRow[];
    if (window.after !== undefined) {
      rows = this.database
        .prepare(
          `SELECT message_json FROM messages
           WHERE thread_id = ? AND sequence > ?
           ORDER BY sequence ASC LIMIT ?`,
        )
        .all(threadId, window.after, limit) as MessageRow[];
    } else {
      const before = window.before ?? Number.MAX_SAFE_INTEGER;
      rows = (
        this.database
          .prepare(
            `SELECT message_json FROM messages
             WHERE thread_id = ? AND sequence < ?
             ORDER BY sequence DESC LIMIT ?`,
          )
          .all(threadId, before, limit) as MessageRow[]
      ).reverse();
    }
    const messages = rows.map((row) =>
      MessageSchema.parse(JSON.parse(row.message_json)),
    );
    const oldest = messages[0]?.sequence;
    const hasOlder =
      oldest !== undefined &&
      (this.database
        .prepare(
          `SELECT 1 FROM messages WHERE thread_id = ? AND sequence < ? LIMIT 1`,
        )
        .get(threadId, oldest) as unknown) !== undefined;
    const newest = messages.at(-1)?.sequence ?? window.after ?? 0;
    return {
      messages,
      ...(hasOlder && oldest !== undefined ? { olderCursor: oldest } : {}),
      newerCursor: newest,
    };
  }

  // Your own messages in a project, newest first; `search` matches the text
  // anywhere, ignoring case. Uses the author index, so a long project with
  // thousands of agent messages costs the same as a short one.
  listUserMessages(
    projectId: string,
    window: { before?: number; limit: number; search?: string },
  ): { messages: Message[]; olderCursor?: number } {
    const before = window.before ?? Number.MAX_SAFE_INTEGER;
    const search = window.search
      ? `%${window.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
      : undefined;
    const rows = this.database
      .prepare(
        `SELECT message_json FROM messages
         WHERE project_id = ?
           AND json_extract(message_json, '$.author.role') = 'user'
           AND sequence < ?
           ${search ? "AND json_extract(message_json, '$.body') LIKE ? ESCAPE '\\'" : ''}
         ORDER BY sequence DESC LIMIT ?`,
      )
      .all(
        ...[projectId, before, ...(search ? [search] : []), window.limit + 1],
      ) as MessageRow[];
    const more = rows.length > window.limit;
    const messages = rows
      .slice(0, window.limit)
      .map((row) => MessageSchema.parse(JSON.parse(row.message_json)));
    const oldest = messages.at(-1)?.sequence;
    return {
      messages,
      ...(more && oldest !== undefined ? { olderCursor: oldest } : {}),
    };
  }

  // Model calls since `since`, added up by UTC hour, agent and model.
  usageSince(projectId: string, since: string): UsageBucket[] {
    const rows = this.database
      .prepare(
        `SELECT substr(occurred_at, 1, 13) AS hour,
                json_extract(event_core_json, '$.payload.agentId') AS agentId,
                json_extract(event_core_json, '$.payload.modelId') AS modelId,
                json_extract(event_core_json, '$.payload.provider') AS provider,
                SUM(json_extract(event_core_json, '$.payload.inputTokens')) AS inputTokens,
                SUM(json_extract(event_core_json, '$.payload.outputTokens')) AS outputTokens,
                SUM(coalesce(json_extract(event_core_json, '$.payload.cachedInputTokens'), 0)) AS cachedInputTokens,
                COUNT(*) AS calls
         FROM project_events
         WHERE project_id = ?
           AND type IN ('task.usage_reported', 'planner.usage_reported')
           AND occurred_at >= ?
         GROUP BY hour, agentId, modelId, provider
         ORDER BY hour`,
      )
      .all(projectId, since) as {
      hour: string;
      agentId: string | null;
      modelId: string;
      provider: UsageBucket['provider'];
      inputTokens: number;
      outputTokens: number;
      cachedInputTokens: number;
      calls: number;
    }[];
    return rows.map(({ agentId, cachedInputTokens, ...row }) => ({
      ...row,
      ...(agentId ? { agentId } : {}),
      ...(cachedInputTokens ? { cachedInputTokens } : {}),
    }));
  }

  // The first message after `sequence` in a room that you did not write.
  firstReplyAfter(threadId: string, sequence: number): Message | undefined {
    const row = this.database
      .prepare(
        `SELECT message_json FROM messages
         WHERE thread_id = ? AND sequence > ?
           AND json_extract(message_json, '$.author.role') != 'user'
         ORDER BY sequence ASC LIMIT 1`,
      )
      .get(threadId, sequence) as MessageRow | undefined;
    return row ? MessageSchema.parse(JSON.parse(row.message_json)) : undefined;
  }

  getReceipt(commandId: string): StoredReceipt | undefined {
    const row = this.database
      .prepare(
        `SELECT command_id, project_id, first_sequence, last_sequence, created_ids_json
         FROM command_receipts WHERE command_id = ?`,
      )
      .get(commandId) as ReceiptRow | undefined;
    if (!row) return undefined;
    return {
      projectId: ProjectIdSchema.parse(row.project_id),
      receipt: CommandReceiptSchema.parse({
        commandId: row.command_id,
        firstSequence: row.first_sequence,
        lastSequence: row.last_sequence,
        createdIds: JSON.parse(row.created_ids_json),
        replayed: true,
      }),
    };
  }

  saveReceipt(
    projectId: ProjectId,
    receipt: CommandReceipt,
    recordedAt: string,
  ): void {
    this.database
      .prepare(
        `INSERT INTO command_receipts (
           command_id, project_id, first_sequence, last_sequence,
           created_ids_json, recorded_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        receipt.commandId,
        projectId,
        receipt.firstSequence,
        receipt.lastSequence,
        JSON.stringify(receipt.createdIds),
        recordedAt,
      );
  }
}
