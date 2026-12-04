import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentStepIntent } from '@harness/runtime-simulated';
import { describe, expect, it } from 'vitest';
import {
  runLiveTask,
  type AskAnswer,
  type FrameSource,
  type LiveTaskInput,
  type LiveTaskSink,
  sdkOptions,
} from './runner.js';

const input: LiveTaskInput = {
  cwd: '/tmp/project',
  model: 'sonnet',
  systemPrompt: 'sys',
  prompt: 'do it',
};

function text(body: string): SDKMessage {
  return {
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: body }] },
    parent_tool_use_id: null,
  } as unknown as SDKMessage;
}

function toolUse(id: string, name: string, toolInput: object): SDKMessage {
  return {
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id, name, input: toolInput }],
    },
    parent_tool_use_id: null,
  } as unknown as SDKMessage;
}

function toolResult(id: string, content: string): SDKMessage {
  return {
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content }],
    },
    parent_tool_use_id: null,
  } as unknown as SDKMessage;
}

const success: SDKMessage = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'All done.',
} as unknown as SDKMessage;

const permissionOptions = {
  signal: new AbortController().signal,
  toolUseID: 'tu',
  requestId: 'rq',
};

function collect() {
  const batches: AgentStepIntent[][] = [];
  const asks: string[] = [];
  const sink: LiveTaskSink = {
    emit(intents) {
      batches.push([...intents]);
      return true;
    },
    async ask(ask) {
      asks.push(ask.scope);
      return 'approved';
    },
  };
  return { batches, asks, sink };
}

describe('runLiveTask', () => {
  it('streams frames through the mapper and pauses on permission', async () => {
    const seen = collect();
    const source: FrameSource = async function* (_input, options) {
      yield text('Checking the tests.');
      const permission = await options.canUseTool(
        'Bash',
        { command: 'npm test' },
        permissionOptions,
      );
      expect(permission?.behavior).toBe('allow');
      yield toolUse('t1', 'Bash', { command: 'npm test' });
      yield toolResult('t1', '3 passed');
      yield success;
    };
    await runLiveTask(input, seen.sink, source).done;
    expect(seen.asks).toEqual(['npm test']);
    expect(seen.batches).toEqual([
      [{ kind: 'say', body: 'Checking the tests.' }],
      [
        {
          kind: 'check_pass',
          name: 'npm test',
          command: 'npm test',
          summary: '3 passed',
        },
      ],
      [{ kind: 'finish', reason: 'All done.', alreadySaid: false }],
    ]);
  });

  it('denies without ending the run, passing on what the user said', async () => {
    const seen = collect();
    const answers: AskAnswer[] = ['denied', { denied: 'Use pnpm instead.' }];
    seen.sink.ask = async () => answers.shift()!;
    const permissions: unknown[] = [];
    const source: FrameSource = async function* (_input, options) {
      for (const file of ['a.ts', 'b.ts']) {
        permissions.push(
          await options.canUseTool(
            'Write',
            { file_path: file },
            permissionOptions,
          ),
        );
      }
      yield {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
      } as unknown as SDKMessage;
    };
    await runLiveTask(input, seen.sink, source).done;
    expect(permissions[0]).toMatchObject({ behavior: 'deny' });
    expect(permissions[0]).not.toHaveProperty('interrupt');
    expect(permissions[1]).toEqual({
      behavior: 'deny',
      message: 'The user declined this and said: Use pnpm instead.',
    });
  });

  it('aborts when the sink refuses a batch and emits nothing more', async () => {
    const seen = collect();
    let aborted = false;
    seen.sink.emit = (intents) => {
      seen.batches.push([...intents]);
      return false;
    };
    const source: FrameSource = async function* (_input, options) {
      options.abortController.signal.addEventListener('abort', () => {
        aborted = true;
      });
      yield text('one');
      yield text('two');
      yield success;
    };
    await runLiveTask(input, seen.sink, source).done;
    expect(aborted).toBe(true);
    expect(seen.batches).toEqual([[{ kind: 'say', body: 'one' }]]);
  });

  it('stop() ends the run without a trailing failure', async () => {
    const seen = collect();
    let release: () => void = () => {};
    const source: FrameSource = async function* () {
      yield text('working');
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      yield text('never seen');
    };
    const run = runLiveTask(input, seen.sink, source);
    await new Promise((resolve) => setTimeout(resolve, 0));
    run.stop();
    release();
    await run.done;
    expect(seen.batches).toEqual([[{ kind: 'say', body: 'working' }]]);
  });

  it('fails the task when the stream ends without a result or throws', async () => {
    const ended = collect();
    const silent: FrameSource = async function* () {
      yield text('hm');
    };
    await runLiveTask(input, ended.sink, silent).done;
    expect(ended.batches.at(-1)).toEqual([
      { kind: 'fail', reason: 'The agent ended without reporting a result.' },
    ]);

    const thrown = collect();
    const broken: FrameSource = async function* () {
      yield text('hm');
      throw new Error('socket closed');
    };
    await runLiveTask(input, thrown.sink, broken).done;
    expect(thrown.batches.at(-1)).toEqual([
      { kind: 'fail', reason: 'socket closed' },
    ]);
  });
});

describe('what the SDK may run without asking', () => {
  const input = {
    cwd: '/tmp/project',
    model: 'sonnet' as const,
    systemPrompt: 'x',
    prompt: 'y',
  };
  const options = {
    canUseTool: async () => ({ behavior: 'allow' as const }),
    abortController: new AbortController(),
  };

  it('offers every tool but pre-approves only reading', () => {
    const sdk = sdkOptions(input, options);
    expect(sdk.tools).toEqual(
      expect.arrayContaining(['Bash', 'Edit', 'Write']),
    );
    // allowedTools skips the permission check entirely, so commands and
    // writes must never be in it: they go through canUseTool and the
    // project's ask setting.
    expect(sdk.allowedTools).toEqual(['Read', 'Grep', 'Glob']);
    expect(sdk.canUseTool).toBe(options.canUseTool);
    expect(sdk.permissionMode).toBe('default');
  });

  it('keeps writes behind a question for documents-only tasks too', () => {
    const sdk = sdkOptions({ ...input, tools: 'docs' }, options);
    expect(sdk.tools).toContain('Write');
    expect(sdk.tools).not.toContain('Bash');
    expect(sdk.allowedTools).not.toContain('Write');
  });
});
