import type { AgentStepIntent } from '@harness/runtime-simulated';
import { describe, expect, it } from 'vitest';
import type { CodexConnection } from './connection.js';
import { unwrapShell } from './mapper.js';
import {
  completeTextCodex,
  readCodexAccount,
  readCodexLimits,
  runCodexTask,
} from './runner.js';

// A stand-in for `codex app-server` that answers requests and plays back
// the notifications a real run sent (recorded from Codex 0.163 on a
// ChatGPT Plus plan, trimmed to the fields Harness reads).

const CWD = '/work/notes';

function fakeCodex(script: {
  account?: object;
  limits?: object;
  onTurn: (fake: Fake) => Promise<void> | void;
}) {
  const requests: { method: string; params: unknown }[] = [];
  let notify: (method: string, params: unknown) => void = () => {};
  let serverRequest: (
    method: string,
    params: unknown,
  ) => Promise<unknown> = async () => undefined;
  let close!: (reason: string | undefined) => void;
  const closed = new Promise<string | undefined>((r) => (close = r));
  const fake: Fake = {
    requests,
    send: (method, params) => notify(method, params),
    ask: (method, params) => serverRequest(method, params),
  };
  const connection: CodexConnection = {
    async request(method, params) {
      requests.push({ method, params });
      switch (method) {
        case 'initialize':
          return { userAgent: 'codex' };
        case 'account/read':
          return (
            script.account ?? {
              account: { type: 'chatgpt', planType: 'plus' },
              requiresOpenaiAuth: true,
            }
          );
        case 'account/rateLimits/read':
          return script.limits ?? {};
        case 'thread/start':
          return { thread: { id: 'thread_1' }, model: 'gpt-6.1-sol' };
        case 'turn/start':
          queueMicrotask(() => void script.onTurn(fake));
          return { turn: { id: 'turn_1' } };
        default:
          return {};
      }
    },
    notify() {},
    onNotification: (handler) => (notify = handler),
    onServerRequest: (handler) => (serverRequest = handler),
    close: () => close(undefined),
    closed,
  };
  return { connection, requests };
}

interface Fake {
  readonly requests: { method: string; params: unknown }[];
  send(method: string, params: unknown): void;
  ask(method: string, params: unknown): Promise<unknown>;
}

function sink(decision: 'approved' | 'denied' = 'approved') {
  const emitted: AgentStepIntent[] = [];
  const asks: AgentStepIntent[] = [];
  return {
    emitted,
    asks,
    sink: {
      emit(intents: readonly AgentStepIntent[]) {
        emitted.push(...intents);
        return true;
      },
      async ask(ask: Extract<AgentStepIntent, { kind: 'ask' }>) {
        asks.push(ask);
        return decision;
      },
    },
  };
}

const input = {
  cwd: CWD,
  model: 'sonnet' as const,
  systemPrompt: 'You are an agent in Harness.',
  prompt: 'Add a line to README.md.',
};

const COMMAND = `/bin/zsh -lc 'printf '"'"'%s\\n'"'"' '"'"'Hello'"'"' >> README.md'`;

describe('Codex runner', () => {
  it('runs a task on Codex and reports it the way every runtime does', async () => {
    const { connection, requests } = fakeCodex({
      async onTurn(fake) {
        fake.send('turn/started', { turn: { id: 'turn_1' } });
        fake.send('item/completed', {
          item: { type: 'agentMessage', id: 'm1', text: 'I will append it.' },
        });
        const answer = await fake.ask('item/commandExecution/requestApproval', {
          command: COMMAND,
          itemId: 'c1',
        });
        expect(answer).toEqual({ decision: 'accept' });
        fake.send('item/completed', {
          item: {
            type: 'commandExecution',
            id: 'c1',
            command: COMMAND,
            status: 'completed',
            exitCode: 0,
            aggregatedOutput: '',
            commandActions: [{ type: 'unknown', command: 'printf' }],
          },
        });
        fake.send('item/started', {
          item: {
            type: 'fileChange',
            id: 'f1',
            status: 'inProgress',
            changes: [
              { path: `${CWD}/NOTES.md`, kind: { type: 'add' }, diff: '+x\n' },
            ],
          },
        });
        await fake.ask('item/fileChange/requestApproval', { itemId: 'f1' });
        fake.send('item/completed', {
          item: {
            type: 'fileChange',
            id: 'f1',
            status: 'completed',
            changes: [
              { path: `${CWD}/NOTES.md`, kind: { type: 'add' }, diff: '+x\n' },
            ],
          },
        });
        fake.send('item/completed', {
          item: { type: 'agentMessage', id: 'm2', text: 'Added the line.' },
        });
        fake.send('thread/tokenUsage/updated', {
          tokenUsage: {
            total: {
              inputTokens: 41_393,
              cachedInputTokens: 27_392,
              outputTokens: 122,
              reasoningOutputTokens: 0,
            },
          },
        });
        fake.send('turn/completed', {
          turn: { id: 'turn_1', status: 'completed', error: null },
        });
      },
    });
    const { emitted, asks, sink: s } = sink();
    await runCodexTask(input, s, { connect: () => connection }).done;

    // Codex asks first, writes only in the folder, and keeps no history.
    expect(requests.find((r) => r.method === 'thread/start')?.params).toEqual({
      cwd: CWD,
      approvalPolicy: 'untrusted',
      sandbox: 'workspace-write',
      ephemeral: true,
      developerInstructions: 'You are an agent in Harness.',
    });
    expect(asks).toEqual([
      expect.objectContaining({
        action: 'Run Bash',
        scope: `printf '%s\\n' 'Hello' >> README.md`,
      }),
      expect.objectContaining({ action: 'Run Edit', scope: 'NOTES.md' }),
    ]);
    expect(emitted).toEqual([
      { kind: 'say', body: 'I will append it.' },
      expect.objectContaining({
        kind: 'check_pass',
        command: `printf '%s\\n' 'Hello' >> README.md`,
      }),
      expect.objectContaining({
        kind: 'output',
        outputKind: 'diff',
        location: 'NOTES.md',
        digest: 'added · +1 −0',
      }),
      { kind: 'say', body: 'Added the line.' },
      {
        kind: 'usage',
        modelId: 'gpt-6.1-sol',
        provider: 'chatgpt',
        inputTokens: 41_393,
        outputTokens: 122,
        cachedInputTokens: 27_392,
      },
      { kind: 'finish', reason: 'Added the line.', alreadySaid: true },
    ]);
  });

  it('declines what the person declines, and Codex carries on', async () => {
    let answer: unknown;
    const { connection } = fakeCodex({
      async onTurn(fake) {
        answer = await fake.ask('item/commandExecution/requestApproval', {
          command: 'rm -rf build',
        });
        fake.send('turn/completed', {
          turn: { id: 'turn_1', status: 'completed', error: null },
        });
      },
    });
    const { sink: s } = sink('denied');
    await runCodexTask(input, s, { connect: () => connection }).done;
    expect(answer).toEqual({ decision: 'decline' });
  });

  it('shows reads and searches as activity, not checks', async () => {
    const { connection } = fakeCodex({
      onTurn(fake) {
        fake.send('item/completed', {
          item: {
            type: 'commandExecution',
            id: 'c1',
            command: "/bin/zsh -lc 'cat README.md'",
            status: 'completed',
            exitCode: 0,
            aggregatedOutput: '# Notes',
            commandActions: [
              { type: 'read', name: 'README.md', path: `${CWD}/README.md` },
            ],
          },
        });
        fake.send('turn/completed', { turn: { status: 'completed' } });
      },
    });
    const { emitted, sink: s } = sink();
    await runCodexTask(input, s, { connect: () => connection }).done;
    expect(emitted[0]).toEqual({
      kind: 'activity',
      tool: 'Read',
      target: 'README.md',
    });
  });

  it('says how to sign in when Codex is not signed in', async () => {
    const { connection } = fakeCodex({
      account: { account: null, requiresOpenaiAuth: true },
      onTurn() {},
    });
    const { emitted, sink: s } = sink();
    await runCodexTask(input, s, { connect: () => connection }).done;
    expect(emitted).toEqual([
      {
        kind: 'fail',
        reason: expect.stringMatching(/Codex is not signed in\. Run codex/),
      },
    ]);
  });

  it('reports a failed turn with what Codex said', async () => {
    const { connection } = fakeCodex({
      onTurn(fake) {
        fake.send('turn/completed', {
          turn: {
            status: 'failed',
            error: { message: 'You have hit your usage limit.' },
          },
        });
      },
    });
    const { emitted, sink: s } = sink();
    await runCodexTask(input, s, { connect: () => connection }).done;
    expect(emitted.at(-1)).toEqual({
      kind: 'fail',
      reason: 'You have hit your usage limit.',
    });
  });

  it('answers a plain question read-only, for the Planner', async () => {
    const { connection, requests } = fakeCodex({
      onTurn(fake) {
        fake.send('item/completed', {
          item: { type: 'agentMessage', id: 'm', text: '{"tasks":[]}' },
        });
        fake.send('turn/completed', { turn: { status: 'completed' } });
      },
    });
    const answer = await completeTextCodex(
      'Plan.',
      'Build it.',
      new AbortController().signal,
      { connect: () => connection },
    );
    expect(answer).toMatchObject({
      text: '{"tasks":[]}',
      modelId: 'gpt-6.1-sol',
    });
    expect(requests.find((r) => r.method === 'thread/start')?.params).toEqual(
      expect.objectContaining({
        approvalPolicy: 'never',
        sandbox: 'read-only',
      }),
    );
  });
});

describe('Codex sign-in', () => {
  it('reads only the sign-in type and plan, never the email', async () => {
    const { connection } = fakeCodex({
      account: {
        account: { type: 'chatgpt', planType: 'plus', email: 'a@b.c' },
        requiresOpenaiAuth: true,
      },
      onTurn() {},
    });
    expect(await readCodexAccount({ connect: () => connection })).toEqual({
      signedIn: true,
      plan: 'plus',
    });
  });

  it('does not count an API key or no sign-in as a plan', async () => {
    for (const account of [
      { account: { type: 'apiKey' } },
      { account: null, requiresOpenaiAuth: true },
    ]) {
      const { connection } = fakeCodex({ account, onTurn() {} });
      expect(await readCodexAccount({ connect: () => connection })).toEqual({
        signedIn: false,
      });
    }
  });
});

describe('Codex plan limits', () => {
  it('reads the 5-hour and weekly windows without calling a model', async () => {
    // Trimmed from a real Codex 0.163 answer on a Plus plan.
    const { connection, requests } = fakeCodex({
      limits: {
        ordinaryUsageAllowed: true,
        rateLimits: {
          limitId: 'codex',
          primary: {
            usedPercent: 4,
            windowDurationMins: 300,
            resetsAt: 1796488672,
          },
          secondary: {
            usedPercent: 7,
            windowDurationMins: 10080,
            resetsAt: 1797027692,
          },
          planType: 'plus',
          rateLimitReachedType: null,
        },
        accountId: 'acct_secret',
      },
      onTurn() {},
    });
    expect(await readCodexLimits({ connect: () => connection })).toEqual({
      engine: 'codex',
      plan: 'plus',
      windows: [
        {
          kind: 'five_hour',
          usedPercent: 4,
          resetsAt: new Date(1796488672 * 1000).toISOString(),
        },
        {
          kind: 'weekly',
          usedPercent: 7,
          resetsAt: new Date(1797027692 * 1000).toISOString(),
        },
      ],
      limited: false,
    });
    expect(requests.map((request) => request.method)).not.toContain(
      'turn/start',
    );
  });

  it('says when the plan has run out', async () => {
    const { connection } = fakeCodex({
      limits: {
        ordinaryUsageAllowed: false,
        rateLimits: {
          primary: { usedPercent: 100, windowDurationMins: 300 },
          rateLimitReachedType: 'rate_limit_reached',
        },
      },
      onTurn() {},
    });
    expect(await readCodexLimits({ connect: () => connection })).toMatchObject({
      windows: [{ kind: 'five_hour', usedPercent: 100 }],
      limited: true,
    });
  });
});

describe('unwrapShell', () => {
  it("shows the command inside Codex's shell wrapper", () => {
    expect(unwrapShell("/bin/zsh -lc 'npm test'")).toBe('npm test');
    expect(unwrapShell('git status')).toBe('git status');
    expect(
      unwrapShell(`/bin/zsh -lc "printf '%s\\\\n' 'Hi' >> README.md"`),
    ).toBe(`printf '%s\\n' 'Hi' >> README.md`);
  });
});
