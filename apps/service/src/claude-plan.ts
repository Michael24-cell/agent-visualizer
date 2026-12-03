import { execFile } from 'node:child_process';

// Whether this computer's Claude Code is signed in to a Claude plan (Pro,
// Max, Team). If it is, Harness's agents run through that sign-in and
// count against the plan; Harness never sees or stores the login. Read
// with `claude auth status`, which costs nothing. Only the sign-in state
// and plan name are kept: never the email or organisation.

export interface ClaudePlanStatus {
  readonly signedIn: boolean;
  // 'pro', 'max', 'team'… as Claude Code reports it.
  readonly plan?: string;
}

export type ReadAuthStatus = () => Promise<string>;

const readWithCli: ReadAuthStatus = () =>
  new Promise((resolve, reject) => {
    execFile(
      'claude',
      ['auth', 'status'],
      { timeout: 5_000, env: { ...process.env, NO_COLOR: '1' } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

export function parseAuthStatus(raw: string): ClaudePlanStatus {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { signedIn: false };
  }
  const status = (parsed ?? {}) as Record<string, unknown>;
  // An API key login bills that key, not a plan; only claude.ai counts.
  if (status.loggedIn !== true || status.authMethod !== 'claude.ai') {
    return { signedIn: false };
  }
  const plan = status.subscriptionType;
  return typeof plan === 'string' && /^[a-z_-]{1,20}$/i.test(plan)
    ? { signedIn: true, plan: plan.toLowerCase() }
    : { signedIn: true };
}

export function claudePlanReader(read: ReadAuthStatus = readWithCli) {
  return cached(async () => {
    try {
      return parseAuthStatus(await read());
    } catch {
      // No Claude Code here, or it did not answer: no plan to use.
      return { signedIn: false };
    }
  });
}

// Asked again at most every 30 seconds, so the setup panel stays quick.
// Used for Codex's sign-in too.
export function cached(
  read: () => Promise<ClaudePlanStatus>,
): () => Promise<ClaudePlanStatus> {
  let last: { at: number; status: Promise<ClaudePlanStatus> } | undefined;
  return () => {
    if (!last || Date.now() - last.at >= 30_000) {
      last = { at: Date.now(), status: read() };
    }
    return last.status;
  };
}
