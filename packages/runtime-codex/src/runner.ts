import {
  declineMessage,
  type AskAnswer,
  type LiveTask,
  type LiveTaskInput,
  type LiveTaskSink,
} from '@harness/runtime-claude';
import {
  headroomWindow,
  type HeadroomWindow,
  type PlanHeadroom,
} from '@harness/contracts';
import type { AgentStepIntent } from '@harness/runtime-simulated';
import { spawnAppServer, type ConnectCodex } from './connection.js';
import { CodexEventMapper } from './mapper.js';

// Runs one task on the person's own Codex, signed in with their ChatGPT
// plan, and hands the service the same step intents every runtime
// produces. Codex asks before running commands or changing files
// (approval policy "untrusted"); those questions go to Harness's ask
// step, so the project's ask setting decides. Writes stay inside the
// folder (sandbox "workspace-write"). The thread is ephemeral: Harness
// keeps the history, and nothing is added to Codex's own list.

export interface CodexTaskOptions {
  readonly connect?: ConnectCodex;
  // Codex's own default (from ~/.codex/config.toml) when unset.
  readonly model?: string | undefined;
}

const CLIENT_INFO = { name: 'harness', title: 'Harness', version: '0.1.0' };

export function runCodexTask(
  input: LiveTaskInput,
  sink: LiveTaskSink,
  options: CodexTaskOptions = {},
): LiveTask {
  const connection = (options.connect ?? spawnAppServer)(input.cwd);
  let stopped = false;
  let threadId: string | undefined;
  let turnId: string | undefined;
  let mapper: CodexEventMapper | undefined;
  let endTurn: () => void = () => {};
  const turnOver = new Promise<void>((resolve) => (endTurn = resolve));

  const emit = (intents: readonly AgentStepIntent[]) => {
    if (stopped || intents.length === 0) return;
    if (!sink.emit(intents)) stop();
  };

  const interrupt = () => {
    if (threadId && turnId) {
      connection
        .request('turn/interrupt', { threadId, turnId })
        .catch(() => undefined);
    }
  };
  function stop() {
    if (stopped) return;
    stopped = true;
    interrupt();
    // Give the interrupt a moment to land, then end the process.
    setTimeout(() => connection.close(), 500);
    endTurn();
  }

  const steer = (text: string): boolean => {
    if (stopped || !threadId || !turnId || mapper?.isFinished) return false;
    connection
      .request('turn/steer', {
        threadId,
        expectedTurnId: turnId,
        input: [{ type: 'text', text, text_elements: [] }],
      })
      .catch(() => undefined);
    return true;
  };

  connection.onNotification((method, params) => {
    if (!mapper) return;
    if (method === 'turn/started') {
      turnId =
        ((params as { turn?: { id?: string } }).turn?.id as string) ?? turnId;
    }
    emit(mapper.map(method, params));
    if (method === 'turn/completed') endTurn();
  });

  connection.onServerRequest(async (method, params) => {
    const body = (params ?? {}) as Record<string, unknown>;
    if (!mapper || stopped) return { decision: 'cancel' };
    const answerWith = (answer: AskAnswer) => {
      if (answer === 'approved') return { decision: 'accept' };
      // Declined, Codex carries on without it and can try another way;
      // what the person said instead is added to the turn.
      if (typeof answer === 'object') steer(declineMessage(answer));
      return { decision: 'decline' };
    };
    if (method === 'item/commandExecution/requestApproval') {
      return answerWith(
        await sink.ask(
          mapper.commandAsk(body as { command?: string; reason?: string }),
        ),
      );
    }
    if (method === 'item/fileChange/requestApproval') {
      return answerWith(
        await sink.ask(
          mapper.fileChangeAsk(body as { itemId?: string; reason?: string }),
        ),
      );
    }
    // Anything else (more permissions, questions, sign-in tokens) is not
    // something Harness grants on the person's behalf.
    throw new Error(`Harness does not handle ${method}.`);
  });

  const done = (async () => {
    try {
      await connection.request('initialize', {
        clientInfo: CLIENT_INFO,
        capabilities: null,
      });
      connection.notify('initialized', {});
      const account = (await connection.request('account/read', {
        refreshToken: false,
      })) as {
        account?: { type?: string } | null;
        requiresOpenaiAuth?: boolean;
      };
      if (!account.account && account.requiresOpenaiAuth) {
        throw new Error(
          'Codex is not signed in. Run codex in a terminal once and sign in with ChatGPT, then try again.',
        );
      }
      const thread = (await connection.request('thread/start', {
        cwd: input.cwd,
        approvalPolicy: 'untrusted',
        sandbox: 'workspace-write',
        ephemeral: true,
        developerInstructions: input.systemPrompt,
        ...(options.model ? { model: options.model } : {}),
      })) as { thread: { id: string }; model: string };
      threadId = thread.thread.id;
      mapper = new CodexEventMapper(input.cwd, thread.model);
      if (stopped) return;
      const turn = (await connection.request('turn/start', {
        threadId,
        input: [{ type: 'text', text: input.prompt, text_elements: [] }],
      })) as { turn?: { id?: string } };
      turnId = turn.turn?.id ?? turnId;
      const ended = await Promise.race([
        turnOver.then(() => undefined),
        connection.closed,
      ]);
      if (!stopped && !mapper.isFinished) {
        emit([
          ...mapper.usage(),
          {
            kind: 'fail',
            reason: ended ?? 'Codex ended without reporting a result.',
          },
        ]);
      }
    } catch (error) {
      if (!stopped) {
        emit([
          {
            kind: 'fail',
            reason: error instanceof Error ? error.message : String(error),
          },
        ]);
      }
    } finally {
      connection.close();
      await connection.closed;
    }
  })();

  return {
    done,
    stop,
    // A follow-up from the person, added to the turn in progress.
    send: steer,
  };
}

// One plain question and answer on Codex with no tools: what the Planner
// uses to ask for a plan. Read-only and ephemeral.
export async function completeTextCodex(
  system: string,
  user: string,
  signal: AbortSignal,
  options: CodexTaskOptions & { readonly cwd?: string } = {},
): Promise<{
  text: string;
  modelId: string;
  usage?: { inputTokens: number; outputTokens: number };
}> {
  const connection = (options.connect ?? spawnAppServer)(
    options.cwd ?? process.cwd(),
  );
  const abort = () => connection.close();
  signal.addEventListener('abort', abort, { once: true });
  try {
    await connection.request('initialize', {
      clientInfo: CLIENT_INFO,
      capabilities: null,
    });
    connection.notify('initialized', {});
    connection.onServerRequest(async () => ({ decision: 'decline' }));
    const thread = (await connection.request('thread/start', {
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ephemeral: true,
      developerInstructions: system,
      ...(options.model ? { model: options.model } : {}),
    })) as { thread: { id: string }; model: string };
    const mapper = new CodexEventMapper(options.cwd ?? '', thread.model);
    let text = '';
    let failure: string | undefined;
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    const over = new Promise<void>((resolve) => {
      connection.onNotification((method, params) => {
        for (const intent of mapper.map(method, params)) {
          if (intent.kind === 'say') text = intent.body;
          if (intent.kind === 'fail') failure = intent.reason;
          if (intent.kind === 'usage') {
            usage = {
              inputTokens: intent.inputTokens,
              outputTokens: intent.outputTokens,
            };
          }
        }
        if (method === 'turn/completed') resolve();
      });
    });
    await connection.request('turn/start', {
      threadId: thread.thread.id,
      input: [{ type: 'text', text: user, text_elements: [] }],
    });
    const closedEarly = await Promise.race([
      over.then(() => undefined),
      connection.closed.then((reason) => reason ?? 'Codex closed.'),
    ]);
    if (signal.aborted) throw new Error('Cancelled.');
    if (closedEarly) throw new Error(closedEarly);
    if (failure) throw new Error(failure);
    return { text, modelId: thread.model, ...(usage ? { usage } : {}) };
  } finally {
    signal.removeEventListener('abort', abort);
    connection.close();
  }
}

// Whether this computer's Codex is signed in with a ChatGPT plan, and
// which. Costs nothing: no model is called. Only the sign-in type and
// plan name are read, never the email.
export async function readCodexAccount(
  options: { readonly connect?: ConnectCodex; readonly cwd?: string } = {},
): Promise<{ signedIn: boolean; plan?: string }> {
  const connection = (options.connect ?? spawnAppServer)(
    options.cwd ?? process.cwd(),
  );
  const timeout = setTimeout(() => connection.close(), 8_000);
  try {
    await connection.request('initialize', {
      clientInfo: CLIENT_INFO,
      capabilities: null,
    });
    connection.notify('initialized', {});
    const result = (await connection.request('account/read', {
      refreshToken: false,
    })) as { account?: { type?: string; planType?: unknown } | null };
    const account = result.account;
    if (account?.type !== 'chatgpt') return { signedIn: false };
    const plan = account.planType;
    return typeof plan === 'string' && /^[a-z_-]{1,20}$/i.test(plan)
      ? { signedIn: true, plan: plan.toLowerCase() }
      : { signedIn: true };
  } catch {
    return { signedIn: false };
  } finally {
    clearTimeout(timeout);
    connection.close();
  }
}

interface CodexWindow {
  usedPercent?: unknown;
  windowDurationMins?: unknown;
  resetsAt?: unknown;
}

function codexWindow(window: CodexWindow | null | undefined) {
  if (!window) return undefined;
  const minutes = window.windowDurationMins;
  const kind: HeadroomWindow['kind'] | undefined =
    minutes === 300 ? 'five_hour' : minutes === 10_080 ? 'weekly' : undefined;
  return kind
    ? headroomWindow(kind, window.usedPercent, window.resetsAt)
    : undefined;
}

// How much of the ChatGPT plan's Codex limits is used. Costs nothing: no
// model is called. Undefined when Codex is not signed in to a plan or
// did not answer.
export async function readCodexLimits(
  options: { readonly connect?: ConnectCodex; readonly cwd?: string } = {},
): Promise<PlanHeadroom | undefined> {
  const connection = (options.connect ?? spawnAppServer)(
    options.cwd ?? process.cwd(),
  );
  const timeout = setTimeout(() => connection.close(), 8_000);
  try {
    await connection.request('initialize', {
      clientInfo: CLIENT_INFO,
      capabilities: null,
    });
    connection.notify('initialized', {});
    const result = (await connection.request(
      'account/rateLimits/read',
      {},
    )) as {
      ordinaryUsageAllowed?: boolean | null;
      rateLimits?: {
        primary?: CodexWindow | null;
        secondary?: CodexWindow | null;
        planType?: unknown;
        rateLimitReachedType?: unknown;
      } | null;
    };
    const limits = result.rateLimits;
    if (!limits) return undefined;
    const windows = [codexWindow(limits.primary), codexWindow(limits.secondary)]
      .filter((window) => window !== undefined)
      .sort((a, b) =>
        a.kind === 'five_hour' ? -1 : b.kind === 'five_hour' ? 1 : 0,
      );
    const plan = limits.planType;
    return {
      engine: 'codex',
      ...(typeof plan === 'string' && /^[a-z_-]{1,20}$/i.test(plan)
        ? { plan: plan.toLowerCase() }
        : {}),
      windows,
      limited:
        result.ordinaryUsageAllowed === false ||
        (limits.rateLimitReachedType ?? null) !== null,
    };
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
    connection.close();
  }
}
