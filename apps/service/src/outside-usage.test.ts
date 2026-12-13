import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { OutsideUsageReader } from './outside-usage.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true });
});

const line = (value: object) => `${JSON.stringify(value)}\n`;

function claudeReply(
  id: string,
  at: string,
  usage: object,
  model = 'claude-opus-5-5',
) {
  return line({
    type: 'assistant',
    timestamp: at,
    cwd: '/ignored',
    message: {
      id,
      model,
      role: 'assistant',
      content: [{ type: 'text', text: 'not read' }],
      usage,
    },
  });
}

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'harness-outside-')));
  directories.push(root);
  const home = join(root, 'home');
  const folder = join(root, 'shop');
  mkdirSync(folder, { recursive: true });
  const claude = join(
    home,
    '.claude',
    'projects',
    folder.replace(/[^a-zA-Z0-9]/g, '-'),
  );
  mkdirSync(join(claude, 'session-a', 'subagents'), { recursive: true });
  const day = join(home, '.codex', 'sessions', '2026', '12', '13');
  mkdirSync(day, { recursive: true });
  return { home, folder, claude, day };
}

describe('usage from Claude Code and Codex used directly', () => {
  it('reads token counts for this folder only, once each, and keeps up as files grow', () => {
    const t = setup();
    const session = join(t.claude, 'session-a.jsonl');
    writeFileSync(
      session,
      line({ type: 'user', timestamp: '2026-12-13T09:00:00Z', message: {} }) +
        // One reply written twice (two content blocks): counted once.
        claudeReply('msg_1', '2026-12-13T09:01:00Z', {
          input_tokens: 10,
          cache_read_input_tokens: 1_000,
          cache_creation_input_tokens: 90,
          output_tokens: 50,
        }) +
        claudeReply('msg_1', '2026-12-13T09:01:02Z', {
          input_tokens: 10,
          cache_read_input_tokens: 1_000,
          cache_creation_input_tokens: 90,
          output_tokens: 50,
        }) +
        claudeReply(
          'msg_x',
          '2026-12-13T09:02:00Z',
          { input_tokens: 5, output_tokens: 5 },
          '<synthetic>',
        ) +
        // Before the range.
        claudeReply('msg_0', '2026-11-01T09:00:00Z', {
          input_tokens: 999,
          output_tokens: 999,
        }),
    );
    writeFileSync(
      join(t.claude, 'session-a', 'subagents', 'agent-1.jsonl'),
      claudeReply('msg_s', '2026-12-13T10:00:00Z', {
        input_tokens: 200,
        output_tokens: 20,
      }),
    );
    writeFileSync(
      join(t.day, 'rollout-here.jsonl'),
      line({ type: 'session_meta', payload: { cwd: t.folder } }) +
        line({ type: 'turn_context', payload: { model: 'gpt-5.5-codex' } }) +
        line({
          type: 'event_msg',
          timestamp: '2026-12-13T11:00:00Z',
          payload: {
            type: 'token_count',
            info: {
              last_token_usage: {
                input_tokens: 3_000,
                output_tokens: 100,
                reasoning_output_tokens: 40,
              },
            },
          },
        }),
    );
    writeFileSync(
      join(t.day, 'rollout-elsewhere.jsonl'),
      line({ type: 'session_meta', payload: { cwd: '/somewhere/else' } }) +
        line({
          type: 'event_msg',
          timestamp: '2026-12-13T11:00:00Z',
          payload: {
            type: 'token_count',
            info: { last_token_usage: { input_tokens: 7, output_tokens: 7 } },
          },
        }),
    );
    // The Codex app: one total per conversation.
    const state = new Database(join(t.home, '.codex', 'state_5.sqlite'));
    state.exec(`CREATE TABLE threads (id TEXT, cwd TEXT, model TEXT,
      tokens_used INTEGER, updated_at_ms INTEGER, rollout_path TEXT,
      originator TEXT)`);
    const insert = state.prepare(
      'INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    insert.run(
      'a',
      t.folder,
      'gpt-5.5',
      40_000,
      Date.parse('2026-12-13T12:30:00Z'),
      '/gone.jsonl',
      'Codex Desktop',
    );
    insert.run(
      'b',
      t.folder,
      'gpt-5.5',
      9,
      Date.parse('2026-12-13T12:30:00Z'),
      null,
      'harness',
    );
    insert.run(
      'c',
      '/elsewhere',
      'gpt-5.5',
      9,
      Date.parse('2026-12-13T12:30:00Z'),
      null,
      null,
    );
    state.close();

    const reader = new OutsideUsageReader(t.home);
    const since = new Date('2026-12-01T00:00:00Z');
    const first = reader.read(t.folder, since);
    const summary = (usage: typeof first) =>
      usage.buckets
        .map((bucket) => [
          bucket.tool,
          bucket.hour,
          bucket.modelId,
          bucket.provider,
          bucket.inputTokens,
          bucket.outputTokens,
          bucket.calls,
        ])
        .sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    expect(summary(first)).toEqual([
      [
        'claude-code',
        '2026-12-13T09',
        'claude-opus-5-5',
        'anthropic',
        1_100,
        50,
        1,
      ],
      [
        'claude-code',
        '2026-12-13T10',
        'claude-opus-5-5',
        'anthropic',
        200,
        20,
        1,
      ],
      ['codex', '2026-12-13T11', 'gpt-5.5-codex', 'chatgpt', 3_000, 140, 1],
      ['codex', '2026-12-13T12', 'gpt-5.5', 'chatgpt', 40_000, 0, 1],
    ]);
    // Cache reads are counted in input and also kept on their own.
    expect(
      first.buckets.find((bucket) => bucket.hour === '2026-12-13T09')
        ?.cachedInputTokens,
    ).toBe(1_000);
    expect(first.tools).toEqual([
      { tool: 'claude-code', sessions: 2, approximate: false },
      { tool: 'codex', sessions: 2, approximate: true },
    ]);

    // A reply added to the session is read from where reading stopped.
    appendFileSync(
      session,
      claudeReply('msg_2', '2026-12-13T09:30:00Z', {
        input_tokens: 400,
        output_tokens: 4,
      }),
    );
    const second = reader.read(t.folder, since);
    expect(summary(second)[0]).toEqual([
      'claude-code',
      '2026-12-13T09',
      'claude-opus-5-5',
      'anthropic',
      1_500,
      54,
      2,
    ]);
  });

  it('finds nothing when the tools were never used here', () => {
    const t = setup();
    const reader = new OutsideUsageReader(join(t.home, 'nobody'));
    expect(reader.read(t.folder, new Date('2026-12-01'))).toEqual({
      buckets: [],
      tools: [
        { tool: 'claude-code', sessions: 0, approximate: false },
        { tool: 'codex', sessions: 0, approximate: false },
      ],
    });
  });
});
