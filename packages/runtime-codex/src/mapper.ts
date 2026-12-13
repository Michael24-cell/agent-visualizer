import type { AgentStepIntent } from '@harness/runtime-simulated';

// Turns what `codex app-server` reports into the step intents every
// Harness runtime produces: messages, commands (as checks), reads and
// searches (as activity), file changes (as diffs), token use, and the
// end of the turn. Only the fields used here are typed.

type Ask = Extract<AgentStepIntent, { kind: 'ask' }>;

interface CommandAction {
  readonly type: 'read' | 'listFiles' | 'search' | 'unknown';
  readonly path?: string | null;
  readonly name?: string;
  readonly query?: string | null;
}

export interface CodexItem {
  readonly type: string;
  readonly id: string;
  readonly text?: string;
  readonly command?: string;
  readonly status?: string;
  readonly exitCode?: number | null;
  readonly aggregatedOutput?: string | null;
  readonly commandActions?: readonly CommandAction[];
  readonly changes?: readonly {
    readonly path: string;
    readonly kind: { readonly type: 'add' | 'delete' | 'update' };
    readonly diff: string;
  }[];
  readonly server?: string;
  readonly tool?: string;
}

interface TokenTotals {
  readonly inputTokens: number;
  // The part of inputTokens read from the prompt cache.
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
}

const TITLE_MAX = 200;
const SUMMARY_MAX = 600;
const DIFF_MAX = 20_000;

export class CodexEventMapper {
  // What each file change in progress touches, for the approval card.
  private readonly started = new Map<string, CodexItem>();
  private total: TokenTotals = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
  };
  private reported: TokenTotals = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
  };
  private lastSaid = '';
  private ended = false;

  constructor(
    private readonly cwd: string,
    private readonly modelId: string,
  ) {}

  get isFinished(): boolean {
    return this.ended;
  }

  map(method: string, params: unknown): AgentStepIntent[] {
    const body = (params ?? {}) as Record<string, unknown>;
    switch (method) {
      case 'item/started': {
        const item = body.item as CodexItem | undefined;
        if (item?.type === 'fileChange') this.started.set(item.id, item);
        return [];
      }
      case 'item/completed':
        return this.completed(body.item as CodexItem);
      case 'thread/tokenUsage/updated': {
        const usage = body.tokenUsage as
          | {
              total?: {
                inputTokens?: number;
                cachedInputTokens?: number;
                outputTokens?: number;
                reasoningOutputTokens?: number;
              };
            }
          | undefined;
        if (usage?.total) {
          // Cached input counts as input: the question is what the work
          // used. Reasoning counts as output.
          this.total = {
            inputTokens: usage.total.inputTokens ?? 0,
            cachedInputTokens: usage.total.cachedInputTokens ?? 0,
            outputTokens:
              (usage.total.outputTokens ?? 0) +
              (usage.total.reasoningOutputTokens ?? 0),
          };
        }
        return [];
      }
      case 'turn/completed': {
        this.ended = true;
        const turn = (body.turn ?? {}) as {
          status?: string;
          error?: { message?: string } | null;
        };
        const usage = this.usage();
        if (turn.status === 'completed') {
          return [
            ...usage,
            {
              kind: 'finish',
              reason: this.lastSaid || 'Finished.',
              alreadySaid: this.lastSaid.length > 0,
            },
          ];
        }
        return [
          ...usage,
          {
            kind: 'fail',
            reason:
              turn.error?.message?.trim() ||
              (turn.status === 'interrupted'
                ? 'The run was interrupted.'
                : 'Codex stopped with an error.'),
          },
        ];
      }
      default:
        return [];
    }
  }

  // Token use since the last report, so totals are never counted twice.
  usage(): AgentStepIntent[] {
    const inputTokens = this.total.inputTokens - this.reported.inputTokens;
    const outputTokens = this.total.outputTokens - this.reported.outputTokens;
    const cachedInputTokens = Math.min(
      Math.max(0, inputTokens),
      Math.max(
        0,
        this.total.cachedInputTokens - this.reported.cachedInputTokens,
      ),
    );
    if (inputTokens <= 0 && outputTokens <= 0) return [];
    this.reported = this.total;
    return [
      {
        kind: 'usage',
        modelId: this.modelId,
        provider: 'chatgpt',
        inputTokens: Math.max(0, inputTokens),
        outputTokens: Math.max(0, outputTokens),
        ...(cachedInputTokens ? { cachedInputTokens } : {}),
      },
    ];
  }

  private completed(item: CodexItem | undefined): AgentStepIntent[] {
    if (!item) return [];
    switch (item.type) {
      case 'agentMessage': {
        const text = item.text?.trim() ?? '';
        if (!text) return [];
        this.lastSaid = text;
        return [{ kind: 'say', body: text }];
      }
      case 'commandExecution':
        return this.command(item);
      case 'fileChange': {
        this.started.delete(item.id);
        if (item.status !== 'completed') return [];
        return (item.changes ?? []).map((change) => {
          const location = this.relative(change.path);
          const { added, removed } = diffCounts(change.diff);
          const verb =
            change.kind.type === 'add'
              ? 'added'
              : change.kind.type === 'delete'
                ? 'deleted'
                : 'modified';
          return {
            kind: 'output' as const,
            outputKind: 'diff' as const,
            title: clip(location, TITLE_MAX),
            digest: `${verb} · +${added} −${removed}`,
            location,
            ...(change.diff.trim()
              ? { diff: clip(change.diff, DIFF_MAX) }
              : {}),
          };
        });
      }
      case 'webSearch':
        return [{ kind: 'activity', tool: 'Other', target: 'Web search' }];
      case 'mcpToolCall':
        return [
          {
            kind: 'activity',
            tool: 'Other',
            target: clip(`${item.server ?? 'tool'} · ${item.tool ?? ''}`, 300),
          },
        ];
      default:
        return [];
    }
  }

  private command(item: CodexItem): AgentStepIntent[] {
    if (item.status === 'declined' || item.status === 'inProgress') return [];
    const command = unwrapShell(item.command ?? '');
    const output = (item.aggregatedOutput ?? '').trim();
    const actions = item.commandActions ?? [];
    // Reading and searching are not checks; show them as activity.
    if (actions.length > 0 && actions.every((a) => a.type !== 'unknown')) {
      return actions.map((action) => ({
        kind: 'activity' as const,
        tool:
          action.type === 'read'
            ? ('Read' as const)
            : action.type === 'search'
              ? ('Grep' as const)
              : ('Glob' as const),
        target: clip(
          action.type === 'search'
            ? [action.query, action.path].filter(Boolean).join(' in ') ||
                command
            : this.relative(action.path ?? '') || command,
          300,
        ),
      }));
    }
    const passed = item.status === 'completed' && item.exitCode === 0;
    const summary = clip(
      tail(output) ||
        (passed
          ? 'Command completed with no output.'
          : 'Command failed with no output.'),
      SUMMARY_MAX,
    );
    const name = clip(command.split('\n')[0] ?? command, 80) || 'command';
    return [
      passed
        ? { kind: 'check_pass', name, command: clip(command, 500), summary }
        : { kind: 'check_fail', name, command: clip(command, 500), summary },
    ];
  }

  // The card for Codex's permission requests.
  commandAsk(params: { command?: string | null; reason?: string | null }): Ask {
    return {
      kind: 'ask',
      action: 'Run Bash',
      reason: params.reason?.trim() || 'Codex wants to run a command.',
      scope: clip(unwrapShell(params.command ?? '') || 'the shell', 400),
      consequences: 'Runs the command in the attached folder.',
      ...(params.command ? { command: unwrapShell(params.command) } : {}),
    };
  }

  fileChangeAsk(params: { itemId?: string; reason?: string | null }): Ask {
    const item = params.itemId ? this.started.get(params.itemId) : undefined;
    const paths = (item?.changes ?? []).map((change) =>
      this.relative(change.path),
    );
    return {
      kind: 'ask',
      action: 'Run Edit',
      reason: params.reason?.trim() || 'Codex wants to change files.',
      scope: clip(paths.join(', ') || 'files in the folder', 400),
      consequences: 'Changes files in the attached folder.',
    };
  }

  private relative(path: string): string {
    const root = this.cwd.endsWith('/') ? this.cwd : `${this.cwd}/`;
    return path.startsWith(root) ? path.slice(root.length) : path;
  }
}

// Codex runs commands as `/bin/zsh -lc '…'`; show what is inside.
export function unwrapShell(command: string): string {
  const text = command.trim();
  const single = /^\/bin\/(?:ba|z)?sh -lc '([\s\S]*)'$/.exec(text);
  if (single) return single[1]!.replaceAll(`'"'"'`, "'").trim();
  const double = /^\/bin\/(?:ba|z)?sh -lc "([\s\S]*)"$/.exec(text);
  if (double) {
    return double[1]!
      .replaceAll(`"'"'"`, '"')
      .replace(/\\(["\\$`])/g, '$1')
      .trim();
  }
  return text;
}

function diffCounts(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
  }
  return { added, removed };
}

function tail(text: string): string {
  const lines = text.split('\n');
  return lines.slice(-12).join('\n').trim();
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
