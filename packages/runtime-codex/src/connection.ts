import { spawn } from 'node:child_process';

// Talks to `codex app-server`, the protocol Codex's own apps and editor
// integrations use: JSON-RPC 2.0 messages, one per line on stdio, without
// the "jsonrpc" field. Codex runs with its own sign-in (the ChatGPT plan
// the person logged in to); Harness never sees or stores that login.

export interface CodexConnection {
  // Rejects with the server's error message.
  request(method: string, params: unknown): Promise<unknown>;
  notify(method: string, params: unknown): void;
  onNotification(handler: (method: string, params: unknown) => void): void;
  // Codex asking the client something (approvals). The answer is sent back
  // as the result; a thrown error is sent as a JSON-RPC error.
  onServerRequest(
    handler: (method: string, params: unknown) => Promise<unknown>,
  ): void;
  close(): void;
  // Settles when the process is gone, with a reason if it died early.
  readonly closed: Promise<string | undefined>;
}

export type ConnectCodex = (cwd: string) => CodexConnection;

interface Message {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly message?: string };
}

export const spawnAppServer: ConnectCodex = (cwd) => {
  const child = spawn('codex', ['app-server'], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let nextId = 0;
  let buffer = '';
  let stderr = '';
  const waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let notification: (method: string, params: unknown) => void = () => {};
  let serverRequest: (
    method: string,
    params: unknown,
  ) => Promise<unknown> = async (method) => {
    throw new Error(`Harness does not handle ${method}.`);
  };
  const send = (message: object) => {
    if (!child.stdin.writable) return;
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      let message: Message;
      try {
        message = JSON.parse(line) as Message;
      } catch {
        continue;
      }
      if (message.method !== undefined && message.id !== undefined) {
        const id = message.id;
        serverRequest(message.method, message.params).then(
          (result) => send({ id, result }),
          (error: unknown) =>
            send({
              id,
              error: {
                code: -32601,
                message: error instanceof Error ? error.message : String(error),
              },
            }),
        );
      } else if (message.id !== undefined) {
        const waiter = waiting.get(Number(message.id));
        waiting.delete(Number(message.id));
        if (!waiter) continue;
        if (message.error) {
          waiter.reject(
            new Error(message.error.message ?? 'Codex refused the request.'),
          );
        } else {
          waiter.resolve(message.result);
        }
      } else if (message.method !== undefined) {
        notification(message.method, message.params);
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    // Kept short: only for saying why Codex would not start.
    stderr = (stderr + chunk).slice(-2_000);
  });

  const closed = new Promise<string | undefined>((resolve) => {
    const finish = (reason: string | undefined) => {
      for (const waiter of waiting.values())
        waiter.reject(new Error(reason ?? 'Codex closed.'));
      waiting.clear();
      resolve(reason);
    };
    child.on('error', (error: NodeJS.ErrnoException) =>
      finish(
        error.code === 'ENOENT'
          ? 'Codex is not installed here. Install it (npm install -g @openai/codex), sign in once by running codex, then try again.'
          : error.message,
      ),
    );
    child.on('exit', (code, signal) =>
      finish(
        code === 0 || signal === 'SIGTERM'
          ? undefined
          : `Codex stopped (${signal ?? `exit ${code}`}). ${lastLine(stderr)}`.trim(),
      ),
    );
  });

  return {
    request(method, params) {
      nextId += 1;
      const id = nextId;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        send({ method, id, params });
      });
    },
    notify(method, params) {
      send({ method, params });
    },
    onNotification(handler) {
      notification = handler;
    },
    onServerRequest(handler) {
      serverRequest = handler;
    },
    close() {
      if (child.exitCode === null) child.kill('SIGTERM');
    },
    closed,
  };
};

function lastLine(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? ''
  ).slice(0, 300);
}
