import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { diffCounts, parseDiff } from './diff-rows';
import {
  AGENT_ENGINES,
  AGENT_MODELS,
  AgentEngineSchema,
  type AgentEngine,
  AgentModelSchema,
  TOOL_POLICIES,
  PLANNING_DEPTHS,
  PlanningDepthSchema,
  agentModel,
  describeSpend,
  formatTokens,
  formatUsd,
  spendOf,
  type Activity,
  type Agent,
  type AgentModel,
  type AgentTask,
  type Ask,
  type Check,
  type Message,
  type MessageContext,
  type Output,
  type ProjectResponse,
  type Proposal,
  type TaskDetail,
  commandRuleFor,
} from '@harness/contracts';
import { Markdown } from './markdown';

// The words each setup choice sends; the Planner reads them back.
const DEPTH_WORDS = {
  quick: 'Quick start',
  guided: 'Guided setup',
  deep: 'Deep planning',
} as const;
import {
  NO_RECALL,
  caretAllowsRecall,
  recallStep,
  sentPrompts,
  suggestNext,
  type Recall,
} from './composer-help';
import {
  ApiError,
  advanceAgent,
  listRuntimeModels,
  decideAsk,
  type AskTrust,
  decideProposal,
  postMessage,
  readMessages,
  readTaskDetail,
  readProject,
  renameAgent,
  setAgentModel,
  stopAgent,
} from './api';
import {
  liveTargetId,
  liveTargetTitle,
  workLabels,
  type LiveTarget,
} from './live';
import { runtimeLabel } from './project-notes';

// A pane on a real, persisted thread. Everything shown here came back from
// the service: messages are read by cursor, replies arrive in the command
// response, and the agent's state is the projection's, not the client's.

// Who a reply is from, when it is not the pane's own voice: another agent
// or the coordinator speaking in an agent pane, or the service itself.
function authorLabel(message: Message, target: LiveTarget): string | undefined {
  if (message.author.role === 'user') return undefined;
  if (message.author.role === 'coordinator' && target.kind === 'agent')
    return 'Planner';
  if (message.author.role === 'system') return 'Harness';
  return undefined;
}

// Typing into an agent pane gives it work when it has none in progress;
// while it is busy, a message is a follow-up. Slash commands:
//   /start <request>  give this agent work (same as typing when idle)
//   /chat <message>   talk without starting work
//   /stop             stop this agent's current work
function parseLiveInput(
  value: string,
):
  | { kind: 'empty' }
  | { kind: 'chat'; body: string }
  | { kind: 'chat_only'; body: string }
  | { kind: 'start'; body: string }
  | { kind: 'stop' }
  | { kind: 'unknown'; name: string } {
  const trimmed = value.trim();
  if (!trimmed) return { kind: 'empty' };
  if (!trimmed.startsWith('/')) return { kind: 'chat', body: trimmed };
  const [name, ...rest] = trimmed.slice(1).split(/\s+/);
  const body = rest.join(' ').trim();
  if (name === 'start')
    return body
      ? { kind: 'start', body }
      : { kind: 'unknown', name: 'start (needs a request)' };
  if (name === 'chat')
    return body
      ? { kind: 'chat_only', body }
      : { kind: 'unknown', name: 'chat (needs a message)' };
  if (name === 'stop') return { kind: 'stop' };
  return { kind: 'unknown', name: name ?? '' };
}

// The plan the coordinator is proposing, with what it will do and why.
function ProposalCard({
  proposal,
  project,
  busy,
  onDecide,
  onEdit,
  onNeedFolder,
}: {
  proposal: Proposal;
  project: ProjectResponse;
  busy: boolean;
  onDecide: (
    decision: 'approved' | 'denied' | 'dismissed',
    handTo?: 'outside',
  ) => void;
  onEdit: () => void;
  onNeedFolder?: (() => void) | undefined;
}) {
  // Real agents work in a folder. Say so on the card, before the click,
  // and make the button the way to fix it.
  const needsFolder =
    proposal.kind === 'plan' &&
    project.runtime.mode === 'live' &&
    !project.projection.project.repository;
  const plan =
    proposal.kind === 'plan'
      ? project.projection.plans[proposal.payload.planId]
      : undefined;
  const approveLabel =
    proposal.kind === 'plan'
      ? 'Assign to agents'
      : proposal.kind === 'record_request'
        ? 'Add to Overview'
        : 'Approve';
  return (
    <li className="line plan-card">
      <p>
        <strong>{proposal.title}.</strong> {proposal.summary}
      </p>
      {plan ? (
        <ol className="plan-tasks">
          {plan.tasks.map((task, index) => (
            <li key={index} className={`category-${task.category}`}>
              <span className="cat-dot" aria-hidden="true" />
              <span className="plan-task-index">{index + 1}</span>
              <span className="plan-task-title">{task.title}</span>
              {task.objective.includes('\n') ? (
                // The title holds the first lines; the objective holds them
                // all, and approving should not hide any of them.
                <span className="plan-task-objective">{task.objective}</span>
              ) : null}
              <span className="plan-task-agent">
                {task.agentName}
                {task.dependsOn.length
                  ? ` · after ${task.dependsOn.map((d) => d + 1).join(', ')}`
                  : ''}
                {task.requiredChecks.length
                  ? ` · checks: ${task.requiredChecks.join(', ')}`
                  : ''}
                {task.modelTier ? ` · ${task.modelTier} model` : ''}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {proposal.kind === 'record_request' ? (
        <p className="ask-scope">
          {proposal.payload.category}: {proposal.payload.text}
        </p>
      ) : null}
      {proposal.consequences.effects.length ? (
        <p className="plan-why">
          {proposal.consequences.effects.map((e) => e.description).join(' ')}
        </p>
      ) : null}
      {needsFolder ? (
        <p className="plan-needs">
          Agents need a folder to work in. Choose one — an empty folder is fine
          for something new — and this plan is ready to assign.
        </p>
      ) : null}
      <div className="ask-actions">
        {needsFolder && onNeedFolder ? (
          <button
            type="button"
            className="primary-action"
            disabled={busy}
            onClick={onNeedFolder}
          >
            Choose a folder…
          </button>
        ) : (
          <button
            type="button"
            className="primary-action"
            disabled={busy}
            onClick={() => onDecide('approved')}
          >
            {approveLabel}
          </button>
        )}
        {proposal.kind === 'plan' && project.projection.project.repository ? (
          <button
            type="button"
            className="secondary-action"
            disabled={busy}
            title="Claude Code or Codex takes the tasks through Harness's MCP server, one at a time, and reports each back here."
            onClick={() => onDecide('approved', 'outside')}
          >
            Hand to Claude Code or Codex
          </button>
        ) : null}
        {proposal.kind === 'plan' ? (
          <button
            type="button"
            className="secondary-action"
            disabled={busy}
            onClick={onEdit}
          >
            Edit
          </button>
        ) : null}
        <button
          type="button"
          className="secondary-action"
          disabled={busy}
          onClick={() => onDecide('dismissed')}
        >
          Not now
        </button>
      </div>
    </li>
  );
}

function AskCard({
  ask,
  busy,
  onDecide,
}: {
  ask: Ask;
  busy: boolean;
  onDecide: (
    decision: 'approved' | 'denied',
    trust?: AskTrust,
    note?: string,
  ) => void;
}) {
  const [denying, setDenying] = useState(false);
  const [note, setNote] = useState('');
  const isCommand = ask.action === 'Run Bash';
  const isEdit = !isCommand && /^Run (Edit|Write|MultiEdit)/.test(ask.action);
  const rule = isCommand ? commandRuleFor(ask.scope) : undefined;
  const deny = () => onDecide('denied', 'once', note.trim() || undefined);
  return (
    <li className="line">
      <div className="ask is-pending">
        <strong>
          {isCommand
            ? 'Run this command?'
            : isEdit
              ? 'Make this change?'
              : ask.action}
        </strong>
        <p className="ask-scope">
          <code>{ask.scope}</code>
        </p>
        {/needs your permission before it runs\.$/.test(ask.reason) ? null : (
          <p>{ask.reason}</p>
        )}
        {denying ? (
          <form
            className="ask-deny"
            onSubmit={(event) => {
              event.preventDefault();
              deny();
            }}
          >
            <input
              autoFocus
              value={note}
              maxLength={500}
              placeholder="What should it do instead? (optional)"
              aria-label="What the agent should do instead"
              onChange={(event) => setNote(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setDenying(false);
              }}
            />
            <div className="ask-actions">
              <button type="submit" className="primary-action" disabled={busy}>
                Say no
              </button>
              <button
                type="button"
                className="secondary-action"
                disabled={busy}
                onClick={() => setDenying(false)}
              >
                Back
              </button>
            </div>
          </form>
        ) : (
          <div className="ask-actions">
            <button
              type="button"
              className="primary-action"
              disabled={busy}
              onClick={() => onDecide('approved')}
            >
              Yes
            </button>
            {rule ? (
              <button
                type="button"
                className="secondary-action"
                disabled={busy}
                title="Commands starting with this run without asking in this project. Remove the rule from Asks."
                onClick={() => onDecide('approved', 'command')}
              >
                Yes, and don&apos;t ask again for <code>{rule}</code>
              </button>
            ) : isEdit ? (
              <button
                type="button"
                className="secondary-action"
                disabled={busy}
                title="File changes go ahead from now on in this project; commands still ask. Change it under Asks."
                onClick={() => onDecide('approved', 'edits')}
              >
                Yes, and accept edits from now on
              </button>
            ) : (
              <button
                type="button"
                className="secondary-action"
                disabled={busy}
                title="Approve this and every later action in this task without asking"
                onClick={() => onDecide('approved', 'task')}
              >
                Yes, for the rest of this task
              </button>
            )}
            <button
              type="button"
              className="secondary-action"
              disabled={busy}
              onClick={() => setDenying(true)}
            >
              No…
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

// Which model this agent runs on, chosen at the bottom of the composer.
// Claude: the three tiers. OpenAI-compatible: whatever the endpoint lists.
function ModelSelect({
  project,
  agent,
  busy,
  onChoose,
}: {
  project: ProjectResponse;
  agent: Agent;
  busy: boolean;
  onChoose: (
    choice: {
      model?: AgentModel;
      endpointModel?: string;
      engine?: AgentEngine | null;
    },
    label: string,
  ) => void;
}) {
  const provider = project.runtime.provider;
  // The app's own engine: Codex and Claude by name, the rest by endpoint.
  const appEngine: AgentEngine | undefined =
    provider === 'claude' || provider === 'codex' || provider === 'chatgpt'
      ? provider
      : provider === 'openai'
        ? 'openai'
        : undefined;
  const engine = agent.engine ?? appEngine;
  // One endpoint, many models: an open endpoint or the ChatGPT plan, when
  // it is the app's own (its model list is the one Harness can read).
  const byEndpoint = appEngine === 'openai' || appEngine === 'chatgpt';
  const [models, setModels] = useState<string[]>();
  useEffect(() => {
    if (!byEndpoint) return;
    let active = true;
    void listRuntimeModels()
      .then((list) => {
        if (active) setModels(list);
      })
      .catch(() => {
        if (active) setModels([]);
      });
    return () => {
      active = false;
    };
  }, [byEndpoint]);
  if (!appEngine || !engine) return null;

  const ready = new Set<AgentEngine>([
    ...(project.runtime.engines ?? []),
    appEngine,
    engine,
  ]);
  const choices: { value: string; label: string; group: AgentEngine }[] = [];
  for (const each of AgentEngineSchema.options) {
    if (!ready.has(each)) continue;
    const name = AGENT_ENGINES[each].label;
    if (each === 'claude') {
      for (const tier of AgentModelSchema.options) {
        choices.push({
          value: `claude:${tier}`,
          label: `${name} · ${AGENT_MODELS[tier].label}`,
          group: each,
        });
      }
    } else if (each === appEngine && byEndpoint) {
      const current = agent.endpointModel ?? project.runtime.model ?? '';
      for (const id of [...new Set([current, ...(models ?? [])])].filter(
        Boolean,
      )) {
        choices.push({
          value: `${each}:${id}`,
          label: `${name} · ${shortModelName(id)}`,
          group: each,
        });
      }
    } else {
      choices.push({ value: each, label: name, group: each });
    }
  }
  const value =
    engine === 'claude'
      ? `claude:${agentModel(agent)}`
      : engine === appEngine && byEndpoint
        ? `${engine}:${agent.endpointModel ?? project.runtime.model ?? ''}`
        : engine;
  const current = choices.find((choice) => choice.value === value);
  return (
    <label
      className="composer-model"
      title="Where this agent runs, from its next task on"
    >
      <span className="visually-hidden">Where {agent.name} runs</span>
      <select
        value={current ? value : ''}
        disabled={busy}
        onChange={(event) => {
          const picked = choices.find(
            (choice) => choice.value === event.target.value,
          );
          if (!picked) return;
          const [group, detail] = [
            picked.group,
            event.target.value.slice(picked.group.length + 1),
          ];
          // Back on the app's own engine: drop the agent's override.
          const nextEngine = group === appEngine ? null : group;
          onChoose(
            {
              ...(nextEngine !== (agent.engine ?? null)
                ? { engine: nextEngine }
                : {}),
              ...(group === 'claude' && detail
                ? { model: AgentModelSchema.parse(detail) }
                : {}),
              ...(group !== 'claude' && detail
                ? { endpointModel: detail }
                : {}),
            },
            picked.label,
          );
        }}
      >
        {current ? null : <option value="">Choose…</option>}
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </label>
  );
}

// "openai/gpt-oss-120b" → "gpt-oss-120b"; ids stay unique enough to read.
function shortModelName(id: string): string {
  return id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
}

// The agent's name in the pane header; click to rename.
function AgentName({
  name,
  busy,
  onRename,
}: {
  name: string;
  busy: boolean;
  onRename: (name: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  if (!editing) {
    return (
      <button
        type="button"
        className="pane-name"
        title="Rename"
        disabled={busy}
        onClick={() => {
          setDraft(name);
          setEditing(true);
        }}
      >
        {name}
      </button>
    );
  }
  const commit = () => {
    const next = draft.trim();
    setEditing(false);
    if (next && next !== name) onRename(next);
  };
  return (
    <input
      className="pane-name-input"
      autoFocus
      value={draft}
      maxLength={80}
      aria-label="Agent name"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
        if (event.key === 'Escape') setEditing(false);
      }}
    />
  );
}

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

// The most recent tool row of a task, as "Read notes.md".
function lastToolLabel(
  project: ProjectResponse,
  agentId: string,
  taskId: string,
): string | undefined {
  const rows = toolRows(project, agentId).filter((row) =>
    row.kind === 'activity'
      ? row.activity.taskId === taskId
      : row.kind === 'check'
        ? row.check.taskId === taskId
        : row.kind === 'output' && row.output.taskId === taskId,
  );
  const last = rows.sort((a, b) => b.sequence - a.sequence)[0];
  if (!last) return undefined;
  if (last.kind === 'activity')
    return `${last.activity.tool} ${last.activity.target}`;
  if (last.kind === 'check') return `Bash ${last.check.command}`;
  if (last.kind === 'output') return `Write ${last.output.title}`;
  return undefined;
}

// A user message posted while the agent's task was running (and not the
// one that started it) was handed into that task.
function forwardedTaskTitle(
  project: ProjectResponse,
  agentId: string,
  message: Message,
): string | undefined {
  for (const task of Object.values(project.projection.tasks)) {
    if (task.agentId !== agentId) continue;
    if (task.originMessageId === message.id) continue;
    const started = task.createdAtSequence;
    const ended = task.endedAtSequence ?? Number.POSITIVE_INFINITY;
    if (message.sequence > started && message.sequence < ended) {
      return task.title.length > 40
        ? `${task.title.slice(0, 39)}…`
        : task.title;
    }
  }
  return undefined;
}

function diffSummary(diff: string): string {
  if (diff.startsWith('(diff too large')) return diff;
  const { added, removed } = diffCounts(diff);
  return `+${added} −${removed} · show diff`;
}

// What an agent did with a tool, as one row in the conversation: reads
// and searches, commands with their outcome, files written.
type ToolRow =
  | { kind: 'activity'; sequence: number; activity: Activity }
  | { kind: 'check'; sequence: number; check: Check }
  | { kind: 'output'; sequence: number; output: Output }
  // A finished task whose steps left the live project; shown on request.
  | { kind: 'compacted'; sequence: number; task: AgentTask };

// Steps read back for compacted tasks, by task id.
type ShownDetail = Readonly<Record<string, TaskDetail>>;

function toolRows(
  project: ProjectResponse,
  agentId: string,
  shown: ShownDetail = {},
): ToolRow[] {
  const rows: ToolRow[] = [];
  const add = (detail: {
    activities: Iterable<Activity>;
    checks: Iterable<Check>;
    outputs: Iterable<Output>;
  }) => {
    for (const activity of detail.activities)
      rows.push({ kind: 'activity', sequence: activity.atSequence, activity });
    for (const check of detail.checks)
      rows.push({ kind: 'check', sequence: check.startedAtSequence, check });
    for (const output of detail.outputs)
      rows.push({
        kind: 'output',
        sequence: output.producedAtSequence,
        output,
      });
  };
  for (const task of Object.values(project.projection.tasks)) {
    if (task.agentId !== agentId || !task.compacted) continue;
    const detail = shown[task.id];
    if (detail) add(detail);
    else if (stepCount(task))
      rows.push({
        kind: 'compacted',
        // Where the task's steps began.
        sequence: task.createdAtSequence + 0.5,
        task,
      });
  }
  // A task whose steps were read back shows them all from there.
  const live = <T extends { agentId: string; taskId: string }>(item: T) =>
    item.agentId === agentId && !shown[item.taskId];
  const { activities, checks, outputs } = project.projection;
  add({
    activities: Object.values(activities).filter(live),
    checks: Object.values(checks).filter(live),
    outputs: Object.values(outputs).filter(live),
  });
  return rows;
}

function stepCount(task: AgentTask): string {
  const counts = task.compacted;
  if (!counts) return '';
  const steps = counts.activities + counts.checks + counts.outputs;
  return [
    steps ? `${steps} ${steps === 1 ? 'step' : 'steps'}` : '',
    counts.diffs
      ? `${counts.diffs} ${counts.diffs === 1 ? 'diff' : 'diffs'}`
      : '',
  ]
    .filter(Boolean)
    .join(' and ');
}

function ToolRowView({
  row,
  onOpenArtifact,
  onShowSteps,
}: {
  row: ToolRow;
  onOpenArtifact?: ((path: string) => void) | undefined;
  onShowSteps?: ((task: AgentTask) => Promise<void>) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState<'idle' | 'loading' | 'failed'>('idle');
  switch (row.kind) {
    case 'compacted':
      return (
        <li className="tool-row tool-compacted">
          <span className="tool-dot" aria-hidden="true">
            ⋯
          </span>
          <span className="tool-compacted-text">
            {stepCount(row.task)} put away to keep the project fast
          </span>
          {onShowSteps ? (
            <button
              type="button"
              className="tool-link"
              disabled={loading === 'loading'}
              onClick={() => {
                setLoading('loading');
                onShowSteps(row.task).then(
                  () => setLoading('idle'),
                  () => setLoading('failed'),
                );
              }}
            >
              {loading === 'loading'
                ? 'Loading…'
                : loading === 'failed'
                  ? 'Could not load. Try again'
                  : 'Show'}
            </button>
          ) : null}
        </li>
      );
    case 'activity':
      return (
        <li className="tool-row">
          <span className="tool-dot" aria-hidden="true">
            ⏺
          </span>
          <span className="tool-name">{row.activity.tool}</span>
          {row.activity.tool === 'Read' && onOpenArtifact ? (
            <button
              type="button"
              className="tool-target tool-link"
              title="Open in Files"
              onClick={() => onOpenArtifact(row.activity.target)}
            >
              {row.activity.target}
            </button>
          ) : (
            <span className="tool-target">{row.activity.target}</span>
          )}
          {row.activity.summary ? (
            <span className="tool-note">{row.activity.summary}</span>
          ) : null}
        </li>
      );
    case 'check': {
      const check = row.check;
      const state =
        check.state === 'running'
          ? 'running'
          : check.state === 'passed'
            ? 'passed'
            : 'failed';
      return (
        <li className={`tool-row tool-${state}`}>
          <span className="tool-dot" aria-hidden="true">
            ⏺
          </span>
          <span className="tool-name">Bash</span>
          <span className="tool-target">{check.command}</span>
          <span className="tool-note">
            {state === 'running' ? 'running' : state}
          </span>
          {check.summary ? (
            <button
              type="button"
              className={`tool-result ${open ? 'is-open' : ''}`}
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              <span className="tool-elbow" aria-hidden="true">
                ⎿
              </span>
              <span className="tool-result-text">{check.summary}</span>
            </button>
          ) : null}
        </li>
      );
    }
    default: {
      const output = row.output;
      return (
        <li className="tool-row tool-output">
          <span className="tool-dot" aria-hidden="true">
            ⏺
          </span>
          <span className="tool-name">
            {output.kind === 'diff' ? 'Write' : 'Output'}
          </span>
          {output.location && onOpenArtifact ? (
            <button
              type="button"
              className="tool-target tool-link"
              title="Open in Files"
              onClick={() => onOpenArtifact(output.location!)}
            >
              {output.title}
            </button>
          ) : (
            <span className="tool-target">{output.title}</span>
          )}
          {output.digest &&
          !/^(Wrote|Edited|Created|Edit applied)/.test(output.digest) &&
          // A content hash means nothing to a person.
          !/^sha256:/.test(output.digest) ? (
            <span className="tool-note">{output.digest}</span>
          ) : null}
          {output.diff ? (
            <button
              type="button"
              className={`tool-result ${open ? 'is-open' : ''}`}
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              <span className="tool-elbow" aria-hidden="true">
                ⎿
              </span>
              {open ? (
                <span className="tool-diff">
                  {parseDiff(output.diff).map((row, index) => (
                    <span
                      key={index}
                      className={`diff-${row.kind === 'note' ? 'ctx' : row.kind}`}
                    >
                      {row.kind === 'gap'
                        ? '…'
                        : `${row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '}${row.text}`}
                    </span>
                  ))}
                </span>
              ) : (
                <span className="tool-result-text">
                  {diffSummary(output.diff)}
                </span>
              )}
            </button>
          ) : null}
        </li>
      );
    }
  }
}

export function LivePane({
  project,
  target,
  canClose,
  onProject,
  onClose,
  onOpenArtifact,
  onAddToPlan,
  onNeedFolder,
  context = [],
  onContext,
  draft,
  onDraftTaken,
}: {
  project: ProjectResponse;
  target: LiveTarget;
  canClose: boolean;
  onProject: (next: ProjectResponse) => void;
  onClose: () => void;
  onOpenArtifact?: (path: string) => void;
  // Keeps an idea from the conversation in the Plan document.
  onAddToPlan?: (text: string) => void;
  // Opens the folder picker, for a plan that cannot start without one.
  onNeedFolder?: () => void;
  // What the next message points at, held by the workspace so documents
  // and artifacts can attach to the pane you are typing in.
  context?: readonly MessageContext[];
  onContext?: (next: readonly MessageContext[]) => void;
  // Text to put in the message box once (from the Prompts list).
  draft?: string | undefined;
  onDraftTaken?: () => void;
}) {
  const projectId = project.projection.projectId;
  const threadRef = liveTargetId(target);
  const [messages, setMessages] = useState<Message[]>([]);
  // Compacted tasks' steps, read back on request. They never change once
  // compacted, so a copy fetched once stays good.
  const [shownSteps, setShownSteps] = useState<ShownDetail>({});
  const showSteps = async (task: AgentTask) => {
    const detail = await readTaskDetail(projectId, task.id);
    setShownSteps((current) => ({ ...current, [task.id]: detail }));
  };
  const [olderCursor, setOlderCursor] = useState<number>();
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dismissedFailure, setDismissedFailure] = useState<string>();
  const [now, setNow] = useState(() => Date.now());
  const agentWorking =
    target.kind === 'agent' && target.agent.work === 'working';

  // A clock for the elapsed time while the agent works.
  useEffect(() => {
    if (!agentWorking) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [agentWorking]);
  const [value, setValue] = useState('');
  // Walking back through what you sent here with ↑ / ↓.
  const [recall, setRecall] = useState<Recall>(NO_RECALL);
  const [feedback, setFeedback] = useState<string>();
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // A draft from the Prompts list goes into the box once, while rendering
  // (not in an effect), then the box takes focus.
  const [takenDraft, setTakenDraft] = useState<string>();
  if (draft !== takenDraft) {
    setTakenDraft(draft);
    if (draft !== undefined) {
      setValue(draft);
      setRecall(NO_RECALL);
    }
  }
  useEffect(() => {
    if (takenDraft === undefined) return;
    onDraftTaken?.();
    const node = inputRef.current;
    if (!node) return;
    node.focus();
    node.selectionStart = node.selectionEnd = node.value.length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [takenDraft]);

  // Latest page on open (the pane is keyed by thread, so opening another
  // thread mounts a fresh pane); newer messages after each command.
  useEffect(() => {
    let active = true;
    void readMessages(projectId, threadRef)
      .then((page) => {
        if (!active) return;
        setMessages(page.messages);
        setOlderCursor(page.olderCursor);
        setLoaded(true);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setFeedback(
          error instanceof Error ? error.message : 'Messages could not load.',
        );
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [projectId, threadRef]);

  const threadBusy = project.busyThreadIds.includes(target.thread.id);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages.length, threadBusy]);

  // Latest sequence we hold, readable from the poll without re-subscribing.
  const newestRef = useRef(0);
  useEffect(() => {
    newestRef.current = messages.at(-1)?.sequence ?? 0;
  }, [messages]);

  // One fetch at a time, and never the same message twice: the poll and
  // the "thread moved" effect can both ask for newer messages at once.
  const appendingRef = useRef<Promise<number> | undefined>(undefined);
  const appendNewer = (): Promise<number> => {
    if (appendingRef.current) return appendingRef.current;
    const work = readMessages(projectId, threadRef, {
      after: newestRef.current,
      limit: 100,
    })
      .then((page) => {
        if (page.messages.length) {
          newestRef.current = Math.max(
            newestRef.current,
            page.messages.at(-1)!.sequence,
          );
          setMessages((current) => {
            const known = new Set(current.map((message) => message.id));
            const fresh = page.messages.filter((m) => !known.has(m.id));
            return fresh.length ? [...current, ...fresh] : current;
          });
        }
        return page.messages.length;
      })
      .finally(() => {
        appendingRef.current = undefined;
      });
    appendingRef.current = work;
    return work;
  };

  // The thread moved (a refresh, another pane, the model finishing while
  // we were not polling): fetch what we do not have yet.
  const threadSequence = target.thread.lastSequence;
  useEffect(() => {
    if (!loaded || threadSequence <= newestRef.current) return;
    void appendNewer().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadSequence, loaded]);

  // While the service is producing a reply for this thread, poll for it.
  // Stops on its own when the project says the thread is no longer busy.
  useEffect(() => {
    if (!threadBusy) return;
    let active = true;
    const tick = async () => {
      try {
        await appendNewer();
        const next = await readProject(projectId);
        if (active) onProject(next);
      } catch {
        // Keep polling; a transient failure is not the user's problem.
      }
    };
    const timer = setInterval(() => void tick(), 600);
    return () => {
      active = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadBusy, projectId, threadRef]);

  const loadOlder = async () => {
    if (olderCursor === undefined) return;
    const page = await readMessages(projectId, threadRef, {
      before: olderCursor,
    });
    setMessages((current) => [...page.messages, ...current]);
    setOlderCursor(page.olderCursor);
  };

  const run = async (
    command: () => Promise<{ project: ProjectResponse }>,
    done: string,
    // Asked once when the thread moved first: a command to send again
    // against the refreshed project, or nothing to leave it to the user.
    retry?: (
      fresh: ProjectResponse,
    ) => Promise<(() => Promise<{ project: ProjectResponse }>) | undefined>,
  ) => {
    setBusy(true);
    try {
      let result: { project: ProjectResponse };
      try {
        result = await command();
      } catch (error) {
        if (
          !retry ||
          !(error instanceof ApiError) ||
          error.code !== 'stale_sequence'
        )
          throw error;
        const fresh = await readProject(projectId);
        onProject(fresh);
        const again = await retry(fresh);
        if (!again) throw error;
        result = await again();
      }
      onProject(result.project);
      await appendNewer();
      setFeedback(done);
      setValue('');
      setRecall(NO_RECALL);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        // Something moved this thread first. Refresh and let the user retry.
        onProject(await readProject(projectId));
        await appendNewer();
        setFeedback(
          error.code === 'stale_sequence'
            ? 'This conversation moved on. Refreshed — send again.'
            : error.message,
        );
      } else {
        setFeedback(
          error instanceof Error ? error.message : 'The message was not sent.',
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const submit = (event?: FormEvent, text: string = value) => {
    event?.preventDefault();
    const parsed = parseLiveInput(text);
    if (parsed.kind === 'empty') return;
    if (parsed.kind === 'unknown') {
      setFeedback(`/${parsed.name} is not a command here. Try /chat or /stop.`);
      return;
    }
    if (parsed.kind === 'stop') {
      if (target.kind !== 'agent') {
        setFeedback(
          'The planner has nothing to stop. Stop agents in their own panes.',
        );
        return;
      }
      const agent = target.agent;
      void run(
        () => stopAgent(projectId, agent.id, agent.lastSequence),
        'Stopped. Everything so far is kept.',
      );
      return;
    }
    const agentIdle =
      target.kind === 'agent' &&
      !['waiting', 'working', 'needs_you'].includes(target.agent.work);
    const intent =
      parsed.kind === 'start' || (parsed.kind === 'chat' && agentIdle)
        ? 'start_work'
        : 'chat';
    if (intent === 'start_work' && target.kind !== 'agent') {
      setFeedback(
        'The planner does not take work directly yet. Use /start in an agent pane.',
      );
      return;
    }
    const attached = context;
    const send = (expectedSequence: number) => () =>
      postMessage(projectId, threadRef, {
        expectedSequence,
        body: parsed.body,
        intent,
        ...(attached.length ? { context: attached } : {}),
      });
    const sentAt = target.thread.lastSequence;
    void run(
      send(sentAt),
      intent === 'start_work' ? 'Work started.' : 'Sent.',
      // A reply landing first is no reason to make you send again; a new
      // message from you (another window) is, since this one may repeat it.
      async (fresh) => {
        const thread = fresh.projection.threads[target.thread.id];
        if (!thread || thread.state !== 'open') return undefined;
        const newer = await readMessages(projectId, threadRef, {
          after: sentAt,
          limit: 100,
        });
        if (newer.messages.some((message) => message.author.role === 'user'))
          return undefined;
        // Work that started meanwhile turns this into a different request.
        if (intent === 'start_work' && target.kind === 'agent') {
          const agent = fresh.projection.agents[target.agent.id];
          const task = agent?.currentTaskId
            ? fresh.projection.tasks[agent.currentTaskId]
            : undefined;
          if (task && ['waiting', 'working', 'needs_you'].includes(task.state))
            return undefined;
        }
        return send(thread.lastSequence);
      },
    ).then(() => onContext?.([]));
  };

  // Read again only when the project or the room changes.
  const suggestion = useMemo(
    () => (loaded ? suggestNext(project, target) : undefined),
    [loaded, project, target],
  );

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
      return;
    }
    // Tab takes the suggestion only into an empty box; otherwise it moves
    // focus as usual.
    if (
      event.key === 'Tab' &&
      !event.shiftKey &&
      !value &&
      suggestion !== undefined
    ) {
      event.preventDefault();
      setValue(suggestion);
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey)
      return;
    const direction = event.key === 'ArrowUp' ? 'older' : 'newer';
    const box = event.currentTarget;
    if (
      !caretAllowsRecall(value, box.selectionStart, box.selectionEnd, direction)
    )
      return;
    const step = recallStep(sentPrompts(messages), recall, value, direction);
    if (!step) return;
    event.preventDefault();
    setRecall(step.recall);
    setValue(step.value);
    // Put the cursor at the end, so the next ↑ or ↓ keeps walking.
    requestAnimationFrame(() => {
      const node = inputRef.current;
      if (node) node.selectionStart = node.selectionEnd = node.value.length;
    });
  };

  // While the Planner is still setting up (no plan yet), how much it asks
  // first is one click: each choice says it in words the Planner reads.
  const setupChoices =
    target.kind === 'coordinator' &&
    Object.keys(project.projection.plans).length === 0 &&
    Object.keys(project.projection.tasks).length === 0
      ? (project.projection.project.planningDepth ?? 'guided')
      : undefined;
  const title = liveTargetTitle(target);
  const category = target.kind === 'agent' ? target.agent.category : 'neutral';
  const work = target.kind === 'agent' ? target.agent.work : undefined;
  const currentTask =
    target.kind === 'agent' && target.agent.currentTaskId
      ? project.projection.tasks[target.agent.currentTaskId]
      : undefined;
  const canStop =
    work !== undefined && ['waiting', 'working', 'needs_you'].includes(work);
  // What the current task has used, against the project's limit.
  const taskSpend = currentTask?.usage ? spendOf(currentTask.usage) : undefined;
  const spendLimit = project.projection.project.spendLimit?.perTaskUsd;
  const nearLimit =
    spendLimit !== undefined &&
    taskSpend !== undefined &&
    taskSpend.usd >= spendLimit * 0.8;
  // Ready, but another task is working in the same folder first.
  const waitingEntry = currentTask
    ? project.waitingTasks.find((entry) => entry.taskId === currentTask.id)
    : undefined;
  const waitingBehind = waitingEntry?.behindTaskId
    ? project.projection.tasks[waitingEntry.behindTaskId]
    : undefined;
  const waitingFor = waitingEntry
    ? waitingBehind
      ? (project.projection.agents[waitingBehind.agentId]?.name ??
        'another agent')
      : 'another task'
    : undefined;
  // Done by an agent tool outside the harness, through the MCP server.
  const outside =
    canStop && currentTask?.outside ? currentTask.outside : undefined;
  // The Method the current task runs under, pinned when it started.
  const snapshot = currentTask?.methodSnapshotId
    ? project.projection.methodSnapshots[currentTask.methodSnapshotId]
    : undefined;
  const methodChip = snapshot
    ? {
        label: snapshot.resolved.title,
        note: `${snapshot.resolved.purpose} Tools: ${
          TOOL_POLICIES[snapshot.resolved.agentDefaults?.tools ?? 'full'].label
        }.`,
      }
    : undefined;
  const elapsed =
    currentTask?.state === 'working' && currentTask.startedAt
      ? formatElapsed(now - Date.parse(currentTask.startedAt))
      : undefined;
  const lastTool =
    target.kind === 'agent' && currentTask?.state === 'working'
      ? lastToolLabel(project, target.agent.id, currentTask.id)
      : undefined;
  const openAsk =
    target.kind === 'agent' && currentTask
      ? Object.values(project.projection.asks).find(
          (ask) => ask.taskId === currentTask.id && ask.state === 'open',
        )
      : undefined;
  // Messages and tool rows in one stream, ordered by project sequence.
  // Tool rows before the oldest loaded message stay hidden with it.
  const oldestLoaded = messages[0]?.sequence ?? 0;
  const timeline: (
    { kind: 'message'; sequence: number; message: Message } | ToolRow
  )[] = [
    ...messages.map((message) => ({
      kind: 'message' as const,
      sequence: message.sequence,
      message,
    })),
    ...(target.kind === 'agent'
      ? toolRows(project, target.agent.id, shownSteps).filter(
          (row) => row.sequence >= oldestLoaded,
        )
      : []),
  ].sort((a, b) => a.sequence - b.sequence);
  const openProposals =
    target.kind === 'coordinator'
      ? Object.values(project.projection.proposals)
          .filter(
            (proposal) =>
              proposal.threadId === target.thread.id &&
              proposal.state === 'open',
          )
          .sort((a, b) => a.openedAtSequence - b.openedAtSequence)
      : [];

  const advance = () => {
    if (target.kind !== 'agent') return;
    const agent = target.agent;
    void run(
      () => advanceAgent(projectId, agent.id, agent.lastSequence),
      'Next step applied.',
    );
  };
  const decideOpenAsk = (
    decision: 'approved' | 'denied',
    trust: AskTrust = 'once',
    note?: string,
  ) => {
    if (target.kind !== 'agent' || !openAsk) return;
    const agent = target.agent;
    void run(
      () =>
        decideAsk(
          projectId,
          agent.id,
          openAsk.id,
          agent.lastSequence,
          decision,
          trust,
          note,
        ),
      decision === 'denied'
        ? 'Said no.'
        : trust === 'task'
          ? 'Approved — the rest of this task runs without asking.'
          : trust === 'command'
            ? 'Approved — that command runs without asking from now on.'
            : trust === 'edits'
              ? 'Approved — edits go ahead from now on.'
              : 'Approved.',
    );
  };
  const decideOpenProposal = (
    proposal: Proposal,
    decision: 'approved' | 'denied' | 'dismissed',
    handTo?: 'outside',
  ) =>
    void run(
      () =>
        decideProposal(
          projectId,
          proposal.id,
          proposal.lastSequence,
          decision,
          handTo,
        ),
      decision === 'approved'
        ? proposal.kind === 'plan'
          ? handTo === 'outside'
            ? 'Handed over. In Claude Code or Codex, ask it to take the next task from Harness.'
            : 'Assigned. Each agent has its own pane now.'
          : 'Done.'
        : 'Set aside.',
    );

  return (
    <section
      className={`pane live-pane category-${category}`}
      aria-label={`${title} conversation`}
    >
      <header className="pane-header">
        <span className="cat-dot" aria-hidden="true" />
        {target.kind === 'agent' ? (
          <AgentName
            name={title}
            busy={busy}
            onRename={(name) => {
              const agent = target.agent;
              void run(
                () =>
                  renameAgent(projectId, agent.id, agent.lastSequence, name),
                `Renamed to ${name}.`,
              );
            }}
          />
        ) : (
          <strong>{title}</strong>
        )}
        <span className="pane-task">
          {target.kind === 'agent'
            ? (currentTask?.title ?? 'Nothing in progress — type what to do')
            : 'Plans the project with you'}
        </span>
        {methodChip ? (
          <span className="pane-method" title={methodChip.note}>
            {methodChip.label}
          </span>
        ) : null}
        {outside ? (
          <span
            className="pane-outside"
            title={`${outside.client} is doing this task outside the harness and reports back here.`}
          >
            {outside.takenAt
              ? `With ${outside.client}`
              : `Ready for ${outside.client}`}
          </span>
        ) : null}
        {waitingFor ? (
          <span
            className="pane-queued"
            title={`Agents edit the folder directly, so one works in it at a time. This task starts on its own when ${waitingFor} finishes${waitingBehind ? ` "${waitingBehind.title}"` : ''}.`}
          >
            Waiting for {waitingFor}
          </span>
        ) : null}
        {taskSpend && taskSpend.tokens > 0 ? (
          <span
            className={`pane-spend${nearLimit ? ' is-near' : ''}`}
            title={`This task so far: ${describeSpend(taskSpend)}.${
              spendLimit !== undefined
                ? ` It stops at ${formatUsd(spendLimit)}.`
                : ''
            }`}
          >
            {taskSpend.usd > 0
              ? `${formatUsd(taskSpend.usd)}${
                  spendLimit !== undefined ? ` of ${formatUsd(spendLimit)}` : ''
                }`
              : `${formatTokens(taskSpend.tokens)} tokens`}
          </span>
        ) : null}
        {work ? (
          <span className={`pane-state work-${work}`}>
            {workLabels[work]}
            {work === 'working' && elapsed && !waitingFor
              ? ` · ${elapsed}`
              : ''}
            {work === 'working' && lastTool ? ` · ${lastTool}` : ''}
          </span>
        ) : null}
        {work === 'working' && !outside && project.runtime.mode !== 'live' ? (
          <button
            type="button"
            className="secondary-action small"
            disabled={busy}
            onClick={advance}
          >
            Next step
          </button>
        ) : null}
        {canStop && target.kind === 'agent' ? (
          <button
            type="button"
            className="danger-action small"
            disabled={busy}
            onClick={() => {
              const agent = target.agent;
              void run(
                () => stopAgent(projectId, agent.id, agent.lastSequence),
                'Stopped. Everything so far is kept.',
              );
            }}
          >
            Stop
          </button>
        ) : null}
        {canClose ? (
          <button
            type="button"
            className="pane-close"
            aria-label={`Close ${title} pane`}
            onClick={onClose}
          >
            ×
          </button>
        ) : null}
      </header>
      <div className="pane-scroll" ref={scrollRef}>
        <ol className="lines">
          {olderCursor !== undefined ? (
            <li className="line line-empty">
              <button
                type="button"
                className="quiet-button"
                onClick={() => void loadOlder()}
              >
                Show earlier messages
              </button>
            </li>
          ) : null}
          {loaded && messages.length === 0 ? (
            <li className="line line-empty">Nothing yet.</li>
          ) : null}
          {timeline.map((entry) => {
            if (entry.kind !== 'message') {
              return (
                <ToolRowView
                  key={`tool-${entry.sequence}`}
                  row={entry}
                  onOpenArtifact={onOpenArtifact}
                  onShowSteps={showSteps}
                />
              );
            }
            const message = entry.message;
            const label = authorLabel(message, target);
            if (message.refs?.askId) {
              // The open ask is a card below; a decided one is told by
              // the tool row that follows it (or the denial message).
              const ask = project.projection.asks[message.refs.askId];
              if (
                ask &&
                message.author.role === 'agent' &&
                message.body.startsWith('Needs you:')
              ) {
                return null;
              }
            }
            const mine = message.author.role === 'user';
            const forwardedTo =
              mine && target.kind === 'agent'
                ? forwardedTaskTitle(project, target.agent.id, message)
                : undefined;
            return (
              <li
                key={message.id}
                className={`msg ${mine ? 'msg-user' : 'msg-reply'} role-${message.author.role}`}
              >
                {label ? <span className="msg-from">{label}</span> : null}
                {forwardedTo ? (
                  <span className="msg-forwarded">
                    handed to {title} · {forwardedTo}
                  </span>
                ) : null}
                {!mine && message.body.length > 1 ? (
                  <span className="msg-actions">
                    {onContext ? (
                      <button
                        type="button"
                        className="msg-quote"
                        title="Point your next message at this"
                        onClick={() =>
                          onContext([
                            ...context,
                            {
                              kind: 'message',
                              label: `${label ?? title} · message`,
                              detail: message.body.slice(0, 4_000),
                              messageId: message.id,
                            },
                          ])
                        }
                      >
                        Quote
                      </button>
                    ) : null}
                    {onAddToPlan ? (
                      <button
                        type="button"
                        className="msg-quote"
                        title="Keep this in the Plan document"
                        onClick={() => onAddToPlan(message.body)}
                      >
                        Add to Plan
                      </button>
                    ) : null}
                  </span>
                ) : null}
                {message.context?.length ? (
                  <ul className="msg-context">
                    {message.context.map((item, index) => (
                      <li
                        key={`${item.label}-${index}`}
                        title={item.detail ?? item.label}
                      >
                        {item.label}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {mine || message.author.role === 'system' ? (
                  <p>{message.body}</p>
                ) : (
                  <div className="msg-body">
                    <Markdown text={message.body} />
                  </div>
                )}
              </li>
            );
          })}
          {threadBusy ? (
            <li className="msg msg-reply msg-typing" aria-live="polite">
              <span className="typing" aria-label={`${title} is replying`}>
                <i />
                <i />
                <i />
              </span>
            </li>
          ) : null}
          {openAsk ? (
            <AskCard ask={openAsk} busy={busy} onDecide={decideOpenAsk} />
          ) : null}
          {openProposals.map((proposal) => (
            <ProposalCard
              key={proposal.id}
              proposal={proposal}
              project={project}
              busy={busy}
              onNeedFolder={onNeedFolder}
              onDecide={(decision, handTo) =>
                decideOpenProposal(proposal, decision, handTo)
              }
              onEdit={() => {
                setFeedback(
                  'Tell me what to change: "combine into one agent", "split into two agents", "add checks", or "assign <task> to <agent>".',
                );
                inputRef.current?.focus();
              }}
            />
          ))}
        </ol>
      </div>
      {currentTask?.state === 'failed' &&
      dismissedFailure !== currentTask.id ? (
        <div className="pane-failure" role="alert">
          <strong>Failed</strong>
          <span className="pane-failure-reason">
            {currentTask.endReason ?? 'No reason was recorded.'}
          </span>
          <button
            type="button"
            className="secondary-action small"
            onClick={() => {
              setValue(currentTask.objective);
              inputRef.current?.focus();
            }}
          >
            Start again
          </button>
          <button
            type="button"
            className="pane-close"
            aria-label="Dismiss"
            onClick={() => setDismissedFailure(currentTask.id)}
          >
            ×
          </button>
        </div>
      ) : null}
      {setupChoices ? (
        <div
          className="setup-depth"
          role="group"
          aria-label="How much to ask first"
        >
          <span>Setup</span>
          {PlanningDepthSchema.options.map((depth) => (
            <button
              key={depth}
              type="button"
              className="chip"
              aria-pressed={setupChoices === depth}
              title={PLANNING_DEPTHS[depth].note}
              disabled={busy || threadBusy}
              onClick={() => submit(undefined, DEPTH_WORDS[depth])}
            >
              {PLANNING_DEPTHS[depth].label}
            </button>
          ))}
        </div>
      ) : null}
      <form
        className={`composer category-${category}`}
        onSubmit={submit}
        aria-label="Message composer"
      >
        <span className="composer-rail" aria-hidden="true" />
        <div className="composer-field">
          {context.length ? (
            <ul className="context-chips" aria-label="Attached to this message">
              {context.map((item, index) => (
                <li
                  key={`${item.label}-${index}`}
                  className={`chip context-chip kind-${item.kind}`}
                >
                  <span
                    className="context-chip-label"
                    title={item.detail ?? item.label}
                  >
                    {item.label}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.label}`}
                    onClick={() =>
                      onContext?.(context.filter((_, at) => at !== index))
                    }
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <textarea
            ref={inputRef}
            rows={1}
            value={value}
            placeholder={
              suggestion
                ? suggestion
                : target.kind === 'agent'
                  ? currentTask &&
                    ['waiting', 'working', 'needs_you'].includes(
                      currentTask.state,
                    )
                    ? `Message ${title}`
                    : `Tell ${title} what to do`
                  : `Tell ${title} what to build`
            }
            aria-label={`Message ${title}`}
            onChange={(event) => {
              setValue(event.target.value);
              setRecall(NO_RECALL);
              if (feedback) setFeedback(undefined);
            }}
            onKeyDown={onKey}
            disabled={busy || !loaded}
          />
          <div className="composer-bar">
            {target.kind === 'agent' && project.runtime.mode === 'live' ? (
              <ModelSelect
                project={project}
                agent={target.agent}
                busy={busy}
                onChoose={(choice, label) => {
                  const agent = target.agent;
                  void run(
                    () =>
                      setAgentModel(
                        projectId,
                        agent.id,
                        agent.lastSequence,
                        choice,
                      ),
                    `${label} from the next task on.`,
                  );
                }}
              />
            ) : (
              <span className="composer-note">
                {target.kind === 'agent'
                  ? runtimeLabel(project.runtime)
                  : 'Planner'}
              </span>
            )}
            {suggestion && !value && !feedback ? (
              <span className="composer-hint">
                <kbd>Tab</kbd> to use the suggestion
              </span>
            ) : null}
            {feedback ? (
              <p className="composer-feedback" role="status">
                {feedback}
              </p>
            ) : null}
          </div>
        </div>
        <button
          type="submit"
          className="composer-send"
          disabled={busy || !loaded}
        >
          Send <kbd>⏎</kbd>
        </button>
      </form>
    </section>
  );
}
