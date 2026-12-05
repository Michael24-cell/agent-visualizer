import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '@harness/config';
import { ProjectListResponseSchema } from '@harness/contracts';
import { createService } from './app.js';

// The setup panel: read the runtime, switch it live, and save it for the
// next start without touching other lines of .env.local.

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

function config(envFile?: string): AppConfig {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'visual-agent-runtime-'));
  temporaryDirectories.push(dataDirectory);
  return {
    host: '127.0.0.1',
    port: 4317,
    dataDirectory,
    databasePath: join(dataDirectory, 'test.db'),
    sessionToken: 'a'.repeat(64),
    allowedOrigins: ['http://127.0.0.1:5173'],
    demoProject: false,
    runtime: { kind: 'simulated' },
    claudeKeyPresent: false,
    local: {
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5-coder:7b',
      tools: 'basic',
    },
    envFile,
  };
}

describe('runtime settings', () => {
  it('reports the runtime, switches it live, and persists to .env.local', async () => {
    const root = mkdtempSync(join(tmpdir(), 'visual-agent-env-'));
    temporaryDirectories.push(root);
    const envFile = join(root, '.env.local');
    writeFileSync(envFile, '# keep me\nHARNESS_RUNTIME=simulated\nOTHER=1\n');
    const service = createService(config(envFile), {
      claudePlan: async () => ({ signedIn: false }),
      codexPlan: async () => ({ signedIn: false }),
    });
    const headers = {
      origin: 'http://127.0.0.1:5173',
      'x-harness-session': 'a'.repeat(64),
    };

    const before = (
      await service.inject({ method: 'GET', url: '/api/runtime', headers })
    ).json();
    expect(before).toMatchObject({
      kind: 'simulated',
      model: 'qwen2.5-coder:7b',
      keyPresent: false,
      claudeKeyPresent: false,
      envFile,
    });

    const switched = await service.inject({
      method: 'POST',
      url: '/api/runtime',
      headers,
      payload: {
        kind: 'openai',
        baseUrl: 'https://api.groq.com/openai/v1',
        model: 'openai/gpt-oss-120b',
        tools: 'full',
        apiKey: 'gsk_test',
      },
    });
    expect(switched.statusCode).toBe(200);
    expect(switched.json()).toMatchObject({
      kind: 'openai',
      model: 'openai/gpt-oss-120b',
      keyPresent: true,
    });
    expect(JSON.stringify(switched.json())).not.toContain('gsk_test');

    // The project list reports the live runtime at once.
    const list = ProjectListResponseSchema.parse(
      (
        await service.inject({ method: 'GET', url: '/api/projects', headers })
      ).json(),
    );
    expect(list.runtime).toEqual({
      mode: 'live',
      provider: 'openai',
      model: 'openai/gpt-oss-120b',
      engines: ['openai'],
    });

    // Saved for next start; unrelated lines untouched.
    const saved = readFileSync(envFile, 'utf8');
    expect(saved).toContain('# keep me\n');
    expect(saved).toContain('OTHER=1\n');
    expect(saved).toContain('HARNESS_RUNTIME=local\n');
    expect(saved).toContain('HARNESS_LOCAL_MODEL=openai/gpt-oss-120b\n');
    expect(saved).toContain('HARNESS_LOCAL_API_KEY=gsk_test\n');
    expect(saved.match(/HARNESS_RUNTIME=/g)).toHaveLength(1);

    // An empty key keeps the current one; Claude needs a key or a plan.
    const kept = await service.inject({
      method: 'POST',
      url: '/api/runtime',
      headers,
      payload: { kind: 'openai', apiKey: '' },
    });
    expect(kept.json()).toMatchObject({ keyPresent: true });
    const claude = await service.inject({
      method: 'POST',
      url: '/api/runtime',
      headers,
      payload: { kind: 'claude' },
    });
    expect(claude.statusCode).toBe(409);
    expect(claude.json().error).toMatch(/not signed in to a Claude plan/);

    const back = await service.inject({
      method: 'POST',
      url: '/api/runtime',
      headers,
      payload: { kind: 'simulated' },
    });
    expect(back.json()).toMatchObject({ kind: 'simulated' });
    expect(readFileSync(envFile, 'utf8')).toContain(
      'HARNESS_RUNTIME=simulated\n',
    );
    await service.close();
  });

  it('runs Claude on the Claude plan Claude Code is signed in to, without a key', async () => {
    const service = createService(config(), {
      claudePlan: async () => ({ signedIn: true, plan: 'pro' }),
      codexPlan: async () => ({ signedIn: false }),
    });
    const headers = {
      origin: 'http://127.0.0.1:5173',
      'x-harness-session': 'a'.repeat(64),
    };
    const before = (
      await service.inject({ method: 'GET', url: '/api/runtime', headers })
    ).json();
    expect(before).toMatchObject({
      claudeKeyPresent: false,
      claudePlan: { signedIn: true, plan: 'pro' },
    });
    const claude = await service.inject({
      method: 'POST',
      url: '/api/runtime',
      headers,
      payload: { kind: 'claude' },
    });
    expect(claude.statusCode).toBe(200);
    expect(claude.json()).toMatchObject({ kind: 'claude' });
    await service.close();
  });

  it('runs on Codex when Codex is signed in with ChatGPT, and refuses otherwise', async () => {
    let signedIn = false;
    const service = createService(config(), {
      claudePlan: async () => ({ signedIn: true, plan: 'pro' }),
      codexPlan: async () =>
        signedIn ? { signedIn: true, plan: 'plus' } : { signedIn: false },
    });
    const headers = {
      origin: 'http://127.0.0.1:5173',
      'x-harness-session': 'a'.repeat(64),
    };
    const refused = await service.inject({
      method: 'POST',
      url: '/api/runtime',
      headers,
      payload: { kind: 'codex' },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/Codex is not signed in/);

    signedIn = true;
    const codex = await service.inject({
      method: 'POST',
      url: '/api/runtime',
      headers,
      payload: { kind: 'codex' },
    });
    expect(codex.statusCode).toBe(200);
    expect(codex.json()).toMatchObject({
      kind: 'codex',
      codexPlan: { signedIn: true, plan: 'plus' },
    });
    const list = ProjectListResponseSchema.parse(
      (
        await service.inject({ method: 'GET', url: '/api/projects', headers })
      ).json(),
    );
    // Each agent can be switched to either plan.
    expect(list.runtime).toEqual({
      mode: 'live',
      provider: 'codex',
      engines: ['claude', 'codex'],
    });
    await service.close();
  });

  it('shows how much of each signed-in plan is left, asking each once a minute', async () => {
    let codexReads = 0;
    let claudeReads = 0;
    const service = createService(config(), {
      claudePlan: async () => ({ signedIn: true, plan: 'pro' }),
      codexPlan: async () => ({ signedIn: false }),
      claudeLimits: async () => {
        claudeReads += 1;
        return {
          engine: 'claude',
          plan: 'pro',
          windows: [{ kind: 'five_hour', usedPercent: 4 }],
          limited: false,
        };
      },
      codexLimits: async () => {
        codexReads += 1;
        return undefined;
      },
    });
    const headers = {
      origin: 'http://127.0.0.1:5173',
      'x-harness-session': 'a'.repeat(64),
    };
    for (let i = 0; i < 2; i += 1) {
      const response = await service.inject({
        method: 'GET',
        url: '/api/headroom',
        headers,
      });
      expect(response.json().plans).toEqual([
        {
          engine: 'claude',
          plan: 'pro',
          windows: [{ kind: 'five_hour', usedPercent: 4 }],
          limited: false,
        },
      ]);
    }
    // Codex is not signed in, so it is not asked at all.
    expect({ claudeReads, codexReads }).toEqual({
      claudeReads: 1,
      codexReads: 0,
    });
    await service.close();
  });
});
