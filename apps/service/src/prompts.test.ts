import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '@harness/config';
import {
  CommandResponseSchema,
  PromptsPageSchema,
  type CommandResponse,
} from '@harness/contracts';
import { openHarnessDatabase } from '@harness/persistence';
import { createService } from './app.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true });
});

function config(): AppConfig {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'harness-prompts-'));
  directories.push(dataDirectory);
  return {
    host: '127.0.0.1',
    port: 4317,
    dataDirectory,
    databasePath: join(dataDirectory, 'test.db'),
    sessionToken: 'b'.repeat(64),
    allowedOrigins: ['http://127.0.0.1:5173'],
    demoProject: false,
    runtime: { kind: 'simulated' },
    claudeKeyPresent: false,
    local: {
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5-coder:7b',
      tools: 'basic',
    },
  };
}

let counter = 0;
const commandId = () =>
  `00000000-0000-4000-9000-${String((counter += 1)).padStart(12, '0')}`;

function client(settings: AppConfig) {
  const service = createService(settings);
  const headers = {
    origin: 'http://127.0.0.1:5173',
    'x-harness-session': settings.sessionToken,
  };
  return {
    service,
    get: (url: string) => service.inject({ method: 'GET', url, headers }),
    async command(url: string, payload: object): Promise<CommandResponse> {
      const response = await service.inject({
        method: 'POST',
        url,
        headers,
        payload,
      });
      if (response.statusCode >= 300)
        throw new Error(`${response.statusCode} ${response.body}`);
      return CommandResponseSchema.parse(response.json());
    },
  };
}

describe('the Prompts list', () => {
  it('lists what you asked, newest first, with the first answer, searchable and paged', async () => {
    const api = client(config());
    const created = await api.command('/api/projects', {
      commandId: commandId(),
      name: 'Prompts',
    });
    const projectId = created.project.projection.projectId;
    const thread = () => (p: CommandResponse) =>
      Object.values(p.project.projection.threads).find(
        (t) => t.kind === 'coordinator',
      )!.lastSequence;
    let sequence = thread()(created);
    const bodies = [
      'A tracker for 50% of job_posts',
      'Only in src',
      'Tests pass',
    ];
    for (const body of bodies) {
      const response = await api.command(
        `/api/projects/${projectId}/threads/coordinator/messages`,
        { commandId: commandId(), expectedSequence: sequence, body },
      );
      sequence = thread()(response);
    }

    const all = PromptsPageSchema.parse(
      (await api.get(`/api/projects/${projectId}/prompts`)).json(),
    );
    expect(all.prompts.map((p) => p.message.body)).toEqual(
      [...bodies].reverse(),
    );
    expect(all.olderCursor).toBeUndefined();
    for (const prompt of all.prompts) {
      expect(prompt.reply?.authorName).toBe('Planner');
      expect(prompt.reply!.sequence).toBeGreaterThan(prompt.message.sequence);
    }

    // % and _ are matched as text, not as patterns.
    const search = PromptsPageSchema.parse(
      (
        await api.get(
          `/api/projects/${projectId}/prompts?q=${encodeURIComponent('50% of job_')}`,
        )
      ).json(),
    );
    expect(search.prompts.map((p) => p.message.body)).toEqual([bodies[0]]);
    const wildcard = PromptsPageSchema.parse(
      (await api.get(`/api/projects/${projectId}/prompts?q=%25`)).json(),
    );
    expect(wildcard.prompts).toHaveLength(1);

    const first = PromptsPageSchema.parse(
      (await api.get(`/api/projects/${projectId}/prompts?limit=2`)).json(),
    );
    expect(first.prompts).toHaveLength(2);
    const rest = PromptsPageSchema.parse(
      (
        await api.get(
          `/api/projects/${projectId}/prompts?limit=2&before=${first.olderCursor}`,
        )
      ).json(),
    );
    expect(rest.prompts.map((p) => p.message.body)).toEqual([bodies[0]]);
    expect(rest.olderCursor).toBeUndefined();

    expect(
      (await api.get(`/api/projects/project_nope/prompts`)).statusCode,
    ).toBe(404);
    expect(
      (await api.get(`/api/projects/${projectId}/prompts?limit=500`))
        .statusCode,
    ).toBe(400);
    await api.service.close();
  });

  it('reads your messages through the author index', () => {
    const settings = config();
    const opened = openHarnessDatabase(settings.databasePath);
    const plan = opened.database
      .prepare(
        `EXPLAIN QUERY PLAN SELECT message_json FROM messages
         WHERE project_id = ?
           AND json_extract(message_json, '$.author.role') = 'user'
           AND sequence < ?
         ORDER BY sequence DESC LIMIT ?`,
      )
      .all('p', 10, 5) as { detail: string }[];
    expect(plan.map((row) => row.detail).join(' ')).toContain(
      'messages_project_role_sequence_idx',
    );
    opened.close();
  });
});
