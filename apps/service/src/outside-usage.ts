import {
  closeSync,
  existsSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { OutsideTool, UsageBucket } from '@harness/contracts';
import { readOtherDatabase } from '@harness/persistence';

// What Claude Code and Codex used when you ran them yourself in this
// project's folder, read from the records they keep on this computer.
// Only token counts are read, never what was said. Harness's own runs are
// not in these records (its Claude runs are not saved; its Codex threads
// are ephemeral), so nothing is counted twice.
//
// Claude Code keeps one JSONL file per session under
// ~/.claude/projects/<folder with every other character as "-">/, each
// model reply carrying its usage. Codex CLI keeps rollout JSONL files under
// ~/.codex/sessions/YYYY/MM/DD/; the Codex app keeps a total per
// conversation in its own database, which is all that can be read there.

export interface OutsideUsage {
  readonly buckets: UsageBucket[];
  readonly tools: {
    tool: OutsideTool;
    sessions: number;
    approximate: boolean;
  }[];
}

// Files are read once and then from where they ended, so reopening Usage
// costs only what was added. Keyed by path.
interface FileTally {
  size: number;
  mtimeMs: number;
  // Bytes already read, up to the last full line.
  offset: number;
  // Claude Code writes a reply's usage once per content block; the
  // message id counts it once.
  seen: Set<string>;
  // Codex rollouts: whether the session is in this folder, and its model.
  matches?: boolean;
  model?: string;
  buckets: Map<string, UsageBucket>;
}

const CHUNK = 1 << 20;
// Lines longer than this are content, not usage records; skip them whole.
const LINE_MAX = 256 * 1024;

// Calls fn with every full line from offset on; returns the new offset.
function eachLine(
  path: string,
  offset: number,
  fn: (line: string) => void,
): number {
  const fd = openSync(path, 'r');
  try {
    let position = offset;
    let carry = '';
    let skipping = false;
    const buffer = Buffer.alloc(CHUNK);
    for (;;) {
      const read = readSync(fd, buffer, 0, CHUNK, position);
      if (read === 0) break;
      position += read;
      const text = carry + buffer.toString('utf8', 0, read);
      const lines = text.split('\n');
      carry = lines.pop() ?? '';
      for (const line of lines) {
        if (skipping) {
          skipping = false;
          continue;
        }
        fn(line);
      }
      if (carry.length > LINE_MAX) {
        carry = '';
        skipping = true;
      }
    }
    return position - Buffer.byteLength(carry, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function add(
  buckets: Map<string, UsageBucket>,
  bucket: Omit<UsageBucket, 'calls'>,
) {
  const key = `${bucket.hour}|${bucket.modelId}`;
  const current = buckets.get(key);
  if (current) {
    buckets.set(key, {
      ...current,
      inputTokens: current.inputTokens + bucket.inputTokens,
      outputTokens: current.outputTokens + bucket.outputTokens,
      ...(current.cachedInputTokens || bucket.cachedInputTokens
        ? {
            cachedInputTokens:
              (current.cachedInputTokens ?? 0) +
              (bucket.cachedInputTokens ?? 0),
          }
        : {}),
      calls: current.calls + 1,
    });
  } else {
    buckets.set(key, { ...bucket, calls: 1 });
  }
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : 0;

const hourOf = (iso: unknown) =>
  typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}/.test(iso)
    ? iso.slice(0, 13)
    : undefined;

function claudeLine(tally: FileTally, line: string) {
  // Cheap checks before parsing: most lines are text, not usage.
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return;
  let record: {
    type?: string;
    timestamp?: string;
    message?: {
      id?: string;
      model?: string;
      usage?: Record<string, unknown>;
    };
  };
  try {
    record = JSON.parse(line) as typeof record;
  } catch {
    return;
  }
  const message = record.message;
  const usage = message?.usage;
  const hour = hourOf(record.timestamp);
  if (record.type !== 'assistant' || !usage || !hour || !message?.model) return;
  if (message.model.startsWith('<')) return;
  if (message.id) {
    if (tally.seen.has(message.id)) return;
    tally.seen.add(message.id);
  }
  // Cache reads and writes count as input, as for Harness's own runs.
  const inputTokens =
    count(usage.input_tokens) +
    count(usage.cache_read_input_tokens) +
    count(usage.cache_creation_input_tokens);
  const outputTokens = count(usage.output_tokens);
  if (!inputTokens && !outputTokens) return;
  add(tally.buckets, {
    hour,
    tool: 'claude-code',
    modelId: message.model.slice(0, 120),
    provider: 'anthropic',
    inputTokens,
    outputTokens,
    ...(count(usage.cache_read_input_tokens)
      ? { cachedInputTokens: count(usage.cache_read_input_tokens) }
      : {}),
  });
}

function codexLine(tally: FileTally, folder: string, line: string) {
  // Another folder's session: nothing more in it to read.
  if (tally.matches === false) return;
  if (
    !line.includes('"session_meta"') &&
    !line.includes('"turn_context"') &&
    !line.includes('"token_count"')
  )
    return;
  let record: {
    type?: string;
    timestamp?: string;
    payload?: Record<string, unknown>;
  };
  try {
    record = JSON.parse(line) as typeof record;
  } catch {
    return;
  }
  const payload = record.payload ?? {};
  if (record.type === 'session_meta') {
    tally.matches = samePlace(payload.cwd, folder);
    return;
  }
  if (record.type === 'turn_context') {
    if (typeof payload.model === 'string') tally.model = payload.model;
    return;
  }
  if (!tally.matches || payload.type !== 'token_count') return;
  const info = payload.info as
    { last_token_usage?: Record<string, unknown> } | null | undefined;
  const last = info?.last_token_usage;
  const hour = hourOf(record.timestamp);
  if (!last || !hour) return;
  const inputTokens = count(last.input_tokens);
  // Reasoning counts as output, as for Harness's own Codex runs.
  const outputTokens =
    count(last.output_tokens) + count(last.reasoning_output_tokens);
  if (!inputTokens && !outputTokens) return;
  add(tally.buckets, {
    hour,
    tool: 'codex',
    modelId: (tally.model ?? 'codex').slice(0, 120),
    provider: 'chatgpt',
    inputTokens,
    outputTokens,
    ...(count(last.cached_input_tokens)
      ? {
          cachedInputTokens: Math.min(
            inputTokens,
            count(last.cached_input_tokens),
          ),
        }
      : {}),
  });
}

function samePlace(path: unknown, folder: string): boolean {
  if (typeof path !== 'string') return false;
  if (path === folder) return true;
  try {
    return realpathSync(path) === folder;
  } catch {
    return false;
  }
}

function filesIn(directory: string, test: (name: string) => boolean) {
  try {
    return readdirSync(directory)
      .filter(test)
      .map((name) => join(directory, name));
  } catch {
    return [];
  }
}

export class OutsideUsageReader {
  private readonly files = new Map<string, FileTally>();

  constructor(private readonly home: string = homedir()) {}

  read(folderPath: string, since: Date): OutsideUsage {
    let folder: string;
    try {
      folder = realpathSync(folderPath);
    } catch {
      return { buckets: [], tools: [] };
    }
    const sinceHour = since.toISOString().slice(0, 13);
    const sinceMs = since.getTime();
    const claude = this.claudeFiles(folder, sinceMs).map((path) =>
      this.tally(path, (tally, line) => claudeLine(tally, line)),
    );
    const rollouts = this.codexRollouts(since).map((path) =>
      this.tally(path, (tally, line) => codexLine(tally, folder, line)),
    );
    const codex = rollouts.filter((tally) => tally.matches);
    const app = this.codexApp(folder, sinceMs);

    const buckets = [...claude, ...codex]
      .flatMap((tally) => [...tally.buckets.values()])
      .concat(app.buckets)
      .filter((bucket) => bucket.hour >= sinceHour);
    const used = (list: FileTally[]) =>
      list.filter((tally) =>
        [...tally.buckets.values()].some((bucket) => bucket.hour >= sinceHour),
      ).length;
    return {
      buckets,
      tools: [
        { tool: 'claude-code', sessions: used(claude), approximate: false },
        {
          tool: 'codex',
          sessions: used(codex) + app.sessions,
          approximate: app.sessions > 0,
        },
      ],
    };
  }

  private tally(
    path: string,
    onLine: (tally: FileTally, line: string) => void,
  ): FileTally {
    let stat;
    try {
      stat = statSync(path);
    } catch {
      this.files.delete(path);
      return {
        size: 0,
        mtimeMs: 0,
        offset: 0,
        seen: new Set(),
        buckets: new Map(),
      };
    }
    let tally = this.files.get(path);
    // A file that shrank was replaced: start over.
    if (!tally || stat.size < tally.offset) {
      tally = {
        size: 0,
        mtimeMs: 0,
        offset: 0,
        seen: new Set(),
        buckets: new Map(),
      };
      this.files.set(path, tally);
    }
    if (stat.size !== tally.size || stat.mtimeMs !== tally.mtimeMs) {
      const current = tally;
      current.offset = eachLine(path, current.offset, (line) =>
        onLine(current, line),
      );
      current.size = stat.size;
      current.mtimeMs = stat.mtimeMs;
    }
    return tally;
  }

  private claudeFiles(folder: string, sinceMs: number): string[] {
    const directory = join(
      this.home,
      '.claude',
      'projects',
      folder.replace(/[^a-zA-Z0-9]/g, '-'),
    );
    if (!existsSync(directory)) return [];
    const sessions = filesIn(directory, (name) => name.endsWith('.jsonl'));
    // Subagents' replies are kept beside their session.
    const subagents = filesIn(directory, (name) => !name.includes('.')).flatMap(
      (session) =>
        filesIn(join(session, 'subagents'), (name) => name.endsWith('.jsonl')),
    );
    return [...sessions, ...subagents].filter((path) => {
      try {
        return statSync(path).mtimeMs >= sinceMs;
      } catch {
        return false;
      }
    });
  }

  // Only the day folders in range are opened.
  private codexRollouts(since: Date): string[] {
    const root = join(this.home, '.codex', 'sessions');
    if (!existsSync(root)) return [];
    const first = new Date(since.getTime() - 24 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);
    const files: string[] = [];
    for (const year of filesIn(root, (name) => /^\d{4}$/.test(name))) {
      for (const month of filesIn(year, (name) => /^\d{2}$/.test(name))) {
        for (const day of filesIn(month, (name) => /^\d{2}$/.test(name))) {
          const date = day.slice(-10).replaceAll('/', '-');
          if (date < first) continue;
          files.push(...filesIn(day, (name) => name.endsWith('.jsonl')));
        }
      }
    }
    return files;
  }

  // The Codex app's own conversations: one total each, placed in the hour
  // it was last used. Conversations whose rollout file still exists were
  // counted exactly above.
  private codexApp(
    folder: string,
    sinceMs: number,
  ): { buckets: UsageBucket[]; sessions: number } {
    const root = join(this.home, '.codex');
    const state = filesIn(root, (name) =>
      /^state_\d+\.sqlite$/.test(name),
    ).sort(
      (a, b) =>
        Number(/(\d+)\.sqlite$/.exec(b)![1]) -
        Number(/(\d+)\.sqlite$/.exec(a)![1]),
    )[0];
    if (!state) return { buckets: [], sessions: 0 };
    const rows = readOtherDatabase<{
      model: string | null;
      tokens: number;
      updated: number;
      rollout: string | null;
    }>(
      state,
      `SELECT model, tokens_used AS tokens, updated_at_ms AS updated,
              rollout_path AS rollout
       FROM threads
       WHERE cwd = ? AND updated_at_ms >= ? AND tokens_used > 0
         AND coalesce(originator, '') <> 'harness'`,
      [folder, sinceMs],
    );
    if (!rows) return { buckets: [], sessions: 0 };
    const buckets = new Map<string, UsageBucket>();
    let sessions = 0;
    for (const row of rows) {
      if (row.rollout && existsSync(row.rollout)) continue;
      sessions += 1;
      add(buckets, {
        hour: new Date(row.updated).toISOString().slice(0, 13),
        tool: 'codex',
        modelId: (row.model ?? 'codex').slice(0, 120),
        provider: 'chatgpt',
        inputTokens: count(row.tokens),
        outputTokens: 0,
      });
    }
    return { buckets: [...buckets.values()], sessions };
  }
}
