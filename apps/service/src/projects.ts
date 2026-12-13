import {
  ActivityIdSchema,
  AgentIdSchema,
  AskIdSchema,
  BriefRequestIdSchema,
  CheckIdSchema,
  EventIdSchema,
  MESSAGE_BODY_MAX_LENGTH,
  MessageIdSchema,
  MethodSnapshotIdSchema,
  OutputIdSchema,
  PlanIdSchema,
  ProjectEventSchema,
  ProjectIdSchema,
  ProposalIdSchema,
  TaskIdSchema,
  METHOD_SECTION_TITLES,
  MethodSectionIdSchema,
  PLAN_SECTIONS,
  PlanSectionIdSchema,
  ThreadIdSchema,
  agentModel,
  modelForTier,
  projectTrust,
  AGENT_ENGINES,
  type AgentEngine,
  isAllowedCommand,
  commandRuleFor,
  renderMessageContext,
  type AdapterProvenanceSchema,
  type Agent,
  type AgentId,
  type AgentTask,
  type ApplyMethodCommand,
  type AskDecisionCommand,
  type AttachRepositoryCommand,
  type BriefFieldCommand,
  type CommandErrorCode,
  type CommandReceipt,
  type CommandResponse,
  type CreateAgentCommand,
  type CreateProjectCommand,
  type MessageAuthor,
  type MessageContext,
  type MessageIntent,
  type MessagesQuery,
  type BriefFileStatus,
  type CreateScheduleCommand,
  type UsageReport,
  type ScheduleActionCommand,
  type InboxSeenCommand,
  ScheduleIdSchema,
  RuleIdSchema,
  RULES_ACTIVE_MAX,
  RULES_PROPOSED_MAX,
  activeRules,
  extractRuleProposals,
  planCheckIn,
  type PlanCheckInCommand,
  applyRulesBlock,
  renderRulesBlock,
  RULES_FILE_TARGETS,
  type RulesFileStatus,
  type WriteRulesFileCommand,
  ruleKey,
  type AddRuleCommand,
  type RuleActionCommand,
  CommandIdSchema,
  nextRunAfter,
  describeCadence,
  type WriteBriefFileCommand,
  type PlanningDepth,
  type Message,
  type PromptsPage,
  type PromptsQuery,
  PROMPT_EXCERPT_MAX,
  type MethodOverrideCommand,
  type MethodResetCommand,
  type Plan,
  type PlanTask,
  type PlanSectionCommand,
  type ProjectFile,
  type RenameAgentCommand,
  type RenameProjectCommand,
  type ArchiveProjectCommand,
  type TakeTaskCommand,
  type ReportTaskCommand,
  type SetTrustCommand,
  type RemoveCommandRuleCommand,
  type PostMessageCommand,
  type ProjectEvent,
  type ProjectId,
  type ProjectListResponse,
  type ProjectProjection,
  type ProjectResponse,
  type Proposal,
  type ProposalDecisionCommand,
  type RuntimeInfo,
  type SetAgentModelCommand,
  type Thread,
  type UndoTaskCommand,
  type SetSpendLimitCommand,
  formatUsd,
  spendOf,
  type TaskDetail,
  type UndoSkipped,
  type UndoneFile,
  type Headroom,
  type PlanHeadroom,
} from '@harness/contracts';
import {
  ProjectionError,
  TransitionError,
  applyProjectEvent,
  isTerminalTaskState,
  resolveMethod,
  summarizeProject,
} from '@harness/domain';
import type { SqliteProjectStore } from '@harness/persistence';
import {
  SIMULATED_CONVERSATION_ADAPTER,
  applyDocumentEdit,
  classifyCoordinatorMessage,
  type PlanShape,
  featuresFromRequest,
  overviewFromRequest,
  sectionsForText,
  parseDocumentEdit,
  coordinatorGreeting,
  findMethod,
  nextAgentStep,
  pendingField,
  pendingFieldAt,
  planIntake,
  depthFromPhrase,
  midIntake,
  quickStart,
  FIELD_QUESTIONS,
  type IntakeUpdate,
  requiredFieldsSettled,
  subjectOf,
  planAgentIntents,
  planCoordinatorIntents,
  planFromRequest,
  revisePlan,
  type AgentStepIntent,
} from '@harness/runtime-simulated';
import {
  CLAUDE_AGENT_ADAPTER,
  buildSystemPrompt,
  buildTaskPrompt,
  runLiveTask,
  sdkFrameSource,
  type AskAnswer,
  type AskIntent,
  type FrameSource,
  type LiveTask,
  type LiveTaskInput,
  type LiveTaskSink,
} from '@harness/runtime-claude';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { insideFolder } from '@harness/runtime-openai';
import type { z } from 'zod';
import { renderBrief } from './brief.js';
import {
  BriefFileError,
  readBriefFile,
  readFolderText,
  digestOf,
  writeBriefFile as writeBriefFileAt,
} from './brief-file.js';
import { catchUp } from './catch-up.js';
import { tasksToCompact } from './compaction.js';
import type { Snapshots } from './snapshots.js';
import {
  describeSelectorSources,
  findSelectorSources,
} from './element-search.js';
import { FolderError, inspectFolder, type FolderOptions } from './folders.js';
import { draftPlan, type ModelPlanner } from './model-planner.js';
import {
  OUTSIDE_ADAPTER,
  changesSince,
  compareWithGit,
  diffCounts,
  headCommit,
  outsideBrief,
} from './outside.js';
import { OutsideUsageReader } from './outside-usage.js';

export class ProjectCommandError extends Error {
  constructor(
    readonly code: CommandErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ProjectCommandError';
  }
}

export function commandErrorStatus(code: CommandErrorCode): number {
  switch (code) {
    case 'not_found':
    case 'folder_not_found':
      return 404;
    case 'folder_not_allowed':
      return 403;
    case 'stale_sequence':
    case 'already_decided':
    case 'agent_busy':
    case 'agent_not_open':
    case 'ask_not_open':
    case 'plan_superseded':
    case 'invalid_transition':
    case 'thread_closed':
    case 'folder_required':
    case 'file_changed':
      return 409;
    default:
      return 400;
  }
}

// Repeating tasks per project; enough for a morning routine, few enough
// that a forgotten one is easy to find.
const MAX_SCHEDULES = 20;

// "Every day at 9:00 AM" reads "every day at 9:00 AM" mid-sentence.
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function safe(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
}

type Adapter = z.infer<typeof AdapterProvenanceSchema>;

interface EmitMeta {
  threadId?: string | undefined;
  agentId?: string | undefined;
  taskId?: string | undefined;
  source?: ProjectEvent['source'] | undefined;
  adapter?: Adapter | undefined;
}

// Collects the events one command produces, reduces each against the
// projection as it goes (so an invalid step fails before anything is
// written), then commits events + messages + receipt in one transaction.
class ProjectBatch {
  private projection: ProjectProjection | undefined;
  private readonly pending: ProjectEvent[] = [];
  private messageCount = 0;
  readonly createdIds: Record<string, string[]> = {};

  constructor(
    private readonly store: SqliteProjectStore,
    private readonly projectId: ProjectId,
    private readonly commandId: string,
    private readonly now: string,
    current?: ProjectProjection,
  ) {
    this.projection = current;
    this.start = current;
  }

  // The projection this batch was built on; the store reuses the batch's
  // result when the project has not moved on since.
  private readonly start: ProjectProjection | undefined;

  get current(): ProjectProjection {
    if (!this.projection) throw new Error('Project has not been created.');
    return this.projection;
  }

  nextSequence(): number {
    return (this.projection?.lastSequence ?? 0) + 1;
  }

  created(kind: string, id: string): void {
    (this.createdIds[kind] ??= []).push(id);
  }

  emit(type: ProjectEvent['type'], payload: unknown, meta: EmitMeta = {}) {
    const sequence = this.nextSequence();
    const event = ProjectEventSchema.parse({
      id: EventIdSchema.parse(
        `event_${safe(this.projectId)}_${String(sequence).padStart(6, '0')}`,
      ),
      type,
      version: 1,
      sequence,
      occurredAt: this.now,
      recordedAt: this.now,
      projectId: this.projectId,
      ...(meta.threadId ? { threadId: meta.threadId } : {}),
      ...(meta.agentId ? { agentId: meta.agentId } : {}),
      ...(meta.taskId ? { taskId: meta.taskId } : {}),
      ...(this.projection ? { causationId: this.projection.lastEventId } : {}),
      source: meta.source ?? 'system',
      ...(meta.adapter ? { adapter: meta.adapter } : {}),
      payload,
    });
    this.projection = applyProjectEvent(this.projection, event);
    this.pending.push(event);
    return event;
  }

  post(
    thread: Thread,
    author: MessageAuthor,
    body: string,
    intent: MessageIntent = 'chat',
    refs?: {
      taskId?: string;
      proposalId?: string;
      askId?: string;
      fromThreadId?: string;
    },
    context?: readonly MessageContext[],
  ) {
    this.messageCount += 1;
    const id = MessageIdSchema.parse(
      `message_${safe(this.commandId)}_${this.messageCount}`,
    );
    const source: ProjectEvent['source'] =
      author.role === 'system' ? 'system' : author.role;
    this.emit(
      'message.posted',
      {
        message: {
          id,
          projectId: this.projectId,
          threadId: thread.id,
          author,
          intent,
          body,
          ...(context?.length ? { context } : {}),
          ...(refs ? { refs } : {}),
          postedAt: this.now,
          sequence: this.nextSequence(),
        },
      },
      { threadId: thread.id, source, adapter: author.adapter },
    );
    this.created('messages', id);
    return id;
  }

  commit(): { projection: ProjectProjection; receipt: CommandReceipt } {
    if (this.pending.length === 0) {
      throw new Error('A command must produce at least one event.');
    }
    // A task ended: older finished tasks may give up their detail now,
    // in the same transaction.
    if (
      this.pending.some(
        (event) =>
          event.type === 'task.state_changed' &&
          isTerminalTaskState(event.payload.to),
      )
    ) {
      const taskIds = tasksToCompact(this.current);
      if (taskIds.length) this.emit('project.details_compacted', { taskIds });
    }
    const first = this.pending[0]!.sequence;
    const last = this.pending.at(-1)!.sequence;
    const receipt: CommandReceipt = {
      commandId: this.commandId as CommandReceipt['commandId'],
      firstSequence: first,
      lastSequence: last,
      createdIds: this.createdIds,
      replayed: false,
    };
    const projection = this.store.transaction(() => {
      const next = this.store.appendMany(this.pending, {
        from: this.start,
        to: this.current,
      });
      this.store.saveReceipt(this.projectId, receipt, this.now);
      return next;
    });
    return { projection, receipt };
  }
}

const userAuthor: MessageAuthor = { role: 'user', source: 'client' };

function agentAuthor(
  agent: Agent,
  adapter: Adapter = SIMULATED_CONVERSATION_ADAPTER,
): MessageAuthor {
  return {
    role: 'agent',
    source: adapter.mode === 'live' ? 'live_adapter' : 'simulated_adapter',
    agentId: agent.id,
    adapter,
  };
}

const coordinatorAuthor: MessageAuthor = {
  role: 'coordinator',
  source: 'simulated_adapter',
  adapter: SIMULATED_CONVERSATION_ADAPTER,
};

const systemAuthor: MessageAuthor = { role: 'system', source: 'service' };

export interface ProjectServiceOptions {
  // Injectable clock so tests can pin timestamps.
  readonly now?: () => string;
  // Where Claude Code and Codex keep their records (the home directory).
  readonly toolsHome?: string;
  // Where attachable folders live (defaults to the home directory).
  readonly folders?: FolderOptions;
  // Replies land in the same transaction as the user's message (inline) or
  // after a delay in their own transaction (deferred), the way a live agent
  // would answer. Tests default to inline; the app runs deferred.
  readonly replies?:
    | { readonly mode: 'inline' }
    | { readonly mode: 'deferred'; readonly delayMs: number };
  // Which runtime executes agent tasks. Live runs each task on a Claude
  // agent in the attached folder; the coordinator stays simulated.
  readonly runtime?: RuntimeInfo;
  // How a live task is executed. Defaults to the Claude Agent SDK; the
  // app passes an OpenAI-compatible runner for local models. `frames`
  // keeps the Claude path but substitutes fake SDK frames (tests).
  readonly runner?: TaskRunner;
  readonly frames?: FrameSource;
  // The connected model as Planner. Absent: the built-in keyword planner.
  readonly planner?: ModelPlanner | undefined;
  // Where the folder is snapshotted around each task, so it can be
  // undone. Absent: no snapshots, no Undo.
  readonly snapshots?: Snapshots | undefined;
}

export interface UndoResult {
  readonly files: readonly UndoneFile[];
  readonly skipped: readonly UndoSkipped[];
  readonly message: string;
}

export interface OutsideTake {
  readonly status:
    | 'taken'
    | 'continuing'
    | 'waiting'
    | 'needs_approval'
    | 'no_plan'
    | 'assigned_in_app';
  readonly message: string;
  readonly task?: {
    readonly id: string;
    readonly title: string;
    readonly objective: string;
    readonly requiredChecks: readonly string[];
    readonly state: string;
  };
  // The full instructions for the tool, when there is a task.
  readonly brief?: string;
}

export interface OutsideReport {
  readonly state: string;
  readonly message: string;
  readonly comparison: string;
}

// What a Planner reply was drafted with, said beside the plan.
interface Drafted {
  readonly shape?: PlanShape | undefined;
  // The plan a revision was drafted against; ignored if that changed.
  readonly planId?: string | undefined;
  readonly note: string;
}

export type TaskRunner = (input: LiveTaskInput, sink: LiveTaskSink) => LiveTask;

// The plans Harness can move work between when one is used up. Both are
// plans the person already pays for; a paid API key is never a fallback.
const PLAN_ENGINES = ['claude', 'codex'] as const;
type PlanEngine = (typeof PLAN_ENGINES)[number];

function isPlanEngine(engine: AgentEngine | undefined): engine is PlanEngine {
  return engine === 'claude' || engine === 'codex';
}

function planLabel(plan: PlanHeadroom): string {
  const name = plan.engine === 'claude' ? 'Claude' : 'Codex';
  return plan.plan
    ? `${name} ${plan.plan.charAt(0).toUpperCase()}${plan.plan.slice(1)}`
    : name;
}

// When a used-up plan comes back: every full window has to reset first.
function backAt(plan: PlanHeadroom): string {
  const resets = plan.windows
    .filter((window) => window.usedPercent >= 100 && window.resetsAt)
    .map((window) => new Date(window.resetsAt!))
    .sort((a, b) => a.getTime() - b.getTime());
  const at = resets.at(-1);
  if (!at) return 'for now';
  const time = at.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
  return at.getTime() - Date.now() < 20 * 60 * 60 * 1000
    ? `until ${time}`
    : `until ${at.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

export class ProjectService {
  private readonly now: () => string;
  readonly folders: FolderOptions;
  private readonly replies: NonNullable<ProjectServiceOptions['replies']>;
  private runtime: RuntimeInfo;
  private runner: TaskRunner;
  private engines: AgentEngine[] = [];
  private runnerFor?: (engine: AgentEngine) => TaskRunner | undefined;
  // The latest word from each plan on how much is left, and how to ask
  // again (after a task fails, in case the plan just ran out).
  private readonly planLimits = new Map<PlanEngine, PlanHeadroom>();
  private recheckPlan?: (engine: PlanEngine) => Promise<Headroom>;
  private planner: ModelPlanner | undefined;
  private readonly snapshots: Snapshots | undefined;
  private readonly outsideUsage: OutsideUsageReader;
  // Live runs by task id, and the permission waits they are paused on.
  private readonly liveRuns = new Map<
    string,
    { readonly run: LiveTask; readonly projectId: ProjectId }
  >();
  // One writing task per folder at a time, since agents edit it in place.
  // Folder → the task holding it, until its run has fully settled
  // (including the snapshot Undo takes after it). Tasks ready to run but
  // waiting for their folder: task id → project.
  private readonly heldFolders = new Map<string, string>();
  private readonly waiting = new Map<string, ProjectId>();
  private readonly askWaiters = new Map<string, (answer: AskAnswer) => void>();
  // Threads with a reply in flight, and the promise that finishes it.
  private readonly pending = new Map<string, Promise<void>>();
  // Runs still finishing up (the after snapshot) once their task ended.
  private readonly settling = new Set<{
    readonly projectId: ProjectId;
    readonly done: Promise<void>;
  }>();

  constructor(
    private readonly store: SqliteProjectStore,
    options: ProjectServiceOptions = {},
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.folders = options.folders ?? {};
    this.replies = options.replies ?? { mode: 'inline' };
    this.runtime = options.runtime ?? { mode: 'simulated' };
    const frames = options.frames ?? sdkFrameSource;
    this.runner =
      options.runner ?? ((input, sink) => runLiveTask(input, sink, frames));
    this.planner = options.planner;
    this.snapshots = options.snapshots;
    this.outsideUsage = new OutsideUsageReader(options.toolsHome);
  }

  private runtimeInfo(): RuntimeInfo {
    return this.isLive && this.engines.length
      ? { ...this.runtime, engines: [...this.engines] }
      : this.runtime;
  }

  // Where agents may be switched to run, and how to run there. The app
  // refreshes this as plans sign in and out on this computer.
  setEngines(
    engines: readonly AgentEngine[],
    runnerFor: (engine: AgentEngine) => TaskRunner | undefined,
  ): void {
    this.engines = [...engines];
    this.runnerFor = runnerFor;
  }

  // What each plan last said about its limits. Plans not listed keep
  // what was known.
  noteHeadroom(headroom: Headroom): void {
    for (const plan of headroom.plans) this.planLimits.set(plan.engine, plan);
  }

  watchPlans(recheck: (engine: PlanEngine) => Promise<Headroom>): void {
    this.recheckPlan = recheck;
  }

  // The engine an agent runs on: its own when that can run here,
  // otherwise the app's.
  private engineOf(agent: Agent): AgentEngine | undefined {
    if (agent.engine && this.runnerFor?.(agent.engine)) return agent.engine;
    // A live runtime with no provider named is the Claude Agent SDK.
    return this.runtime.provider ?? (this.isLive ? 'claude' : undefined);
  }

  // The runner for this agent: its own engine when it has one that can
  // run here, otherwise the app's. When that is a plan that is used up
  // and the other plan is signed in with room left, the other one.
  private runnerOf(agent: Agent): {
    runner: TaskRunner;
    ownEngine: boolean;
    engine: AgentEngine | undefined;
    movedFrom?: PlanHeadroom;
  } {
    const engine = this.engineOf(agent);
    const limits = isPlanEngine(engine)
      ? this.planLimits.get(engine)
      : undefined;
    if (limits?.limited) {
      for (const other of PLAN_ENGINES) {
        if (other === engine || !this.engines.includes(other)) continue;
        if (this.planLimits.get(other)?.limited) continue;
        const runner = this.runnerFor?.(other);
        if (runner) {
          return {
            runner,
            ownEngine: other !== this.runtime.provider,
            engine: other,
            movedFrom: limits,
          };
        }
      }
    }
    const own = agent.engine ? this.runnerFor?.(agent.engine) : undefined;
    return own
      ? {
          runner: own,
          ownEngine: agent.engine !== this.runtime.provider,
          engine,
        }
      : { runner: this.runner, ownEngine: false, engine };
  }

  private planName(engine: PlanEngine): string {
    const plan = this.planLimits.get(engine);
    return plan ? planLabel(plan) : engine === 'claude' ? 'Claude' : 'Codex';
  }

  // A note from Harness in the agent's conversation.
  private noteToAgent(
    projectId: ProjectId,
    agentId: Agent['id'],
    body: string,
    taskId?: AgentTask['id'],
  ): void {
    try {
      const current = this.requireProjection(projectId);
      const threadId = current.agents[agentId]?.threadId;
      const thread = threadId ? current.threads[threadId] : undefined;
      if (!thread) return;
      const batch = new ProjectBatch(
        this.store,
        projectId,
        randomUUID(),
        this.now(),
        current,
      );
      batch.post(thread, systemAuthor, body, 'chat', taskId ? { taskId } : {});
      batch.commit();
    } catch {
      // A note that cannot be written is not worth failing the run over.
    }
  }

  // A task on a plan failed: ask the plan whether it ran out, and if so
  // say where the next try will run.
  private async afterPlanFailure(
    projectId: ProjectId,
    agentId: Agent['id'],
    engine: PlanEngine,
    taskId: AgentTask['id'],
  ): Promise<void> {
    if (!this.recheckPlan) return;
    const headroom = await this.recheckPlan(engine).catch(() => undefined);
    if (!headroom) return;
    this.noteHeadroom(headroom);
    const plan = this.planLimits.get(engine);
    if (!plan?.limited) return;
    const other = PLAN_ENGINES.find(
      (candidate) =>
        candidate !== engine &&
        this.engines.includes(candidate) &&
        !this.planLimits.get(candidate)?.limited,
    );
    this.noteToAgent(
      projectId,
      agentId,
      other
        ? `${planLabel(plan)} is used up ${backAt(plan)}. Start this again and it runs on ${this.planName(other)}; ${this.store.getProjection(projectId)?.agents[agentId]?.name ?? 'the agent'} goes back to ${planLabel(plan)} once it resets.`
        : `${planLabel(plan)} is used up ${backAt(plan)}. Start this again after that, or sign in to another plan from the start screen.`,
      taskId,
    );
  }

  get isLive(): boolean {
    return this.runtime.mode === 'live';
  }

  // Switches what runs future tasks. Tasks already running keep going on
  // the runner they started with.
  setRuntime(
    runtime: RuntimeInfo,
    runner?: TaskRunner,
    planner?: ModelPlanner,
  ): void {
    this.runtime = runtime;
    if (runner) this.runner = runner;
    this.planner = runtime.mode === 'live' ? planner : undefined;
    if (runtime.mode === 'live') {
      for (const projection of this.store.listProjections()) {
        this.reconcileLiveRuns(projection.projectId);
      }
    }
  }

  // Resolves once every in-flight reply for the project has landed.
  async whenIdle(projectId?: ProjectId): Promise<void> {
    const keys = [...this.pending.keys()].filter(
      (key) => !projectId || key.startsWith(`${projectId}:`),
    );
    await Promise.all(keys.map((key) => this.pending.get(key)));
    const runs = [...this.liveRuns.values()]
      .filter((entry) => !projectId || entry.projectId === projectId)
      .map((entry) => entry.run.done);
    await Promise.all(runs);
    await Promise.all(
      [...this.settling]
        .filter((entry) => !projectId || entry.projectId === projectId)
        .map((entry) => entry.done),
    );
  }

  // Stops every live run; used on shutdown so no agent keeps working
  // after the harness is gone.
  stopAll(): void {
    for (const entry of this.liveRuns.values()) entry.run.stop();
    for (const resolve of this.askWaiters.values()) resolve('denied');
    this.askWaiters.clear();
  }

  busyThreadIds(projectId: ProjectId): string[] {
    const replying = [...this.pending.keys()]
      .filter((key) => key.startsWith(`${projectId}:`))
      .map((key) => key.slice(projectId.length + 1));
    if (!this.isLive || this.liveRuns.size === 0) return replying;
    const projection = this.store.getProjection(projectId);
    if (!projection) return replying;
    const working: string[] = [];
    for (const taskId of this.liveRuns.keys()) {
      const task = projection.tasks[taskId];
      if (task?.state !== 'working') continue;
      const threadId = projection.agents[task.agentId]?.threadId;
      if (threadId) working.push(threadId);
    }
    return [...new Set([...replying, ...working])];
  }

  // Tasks in this project waiting for their folder, and on which task.
  private waitingTasks(
    projection: ProjectProjection,
  ): ProjectResponse['waitingTasks'] {
    const waiting: ProjectResponse['waitingTasks'] = [];
    for (const [taskId, projectId] of this.waiting) {
      if (projectId !== projection.projectId) continue;
      const task = projection.tasks[taskId];
      if (!task) continue;
      const blocker = this.folderHolder(projection);
      waiting.push({
        taskId: task.id,
        ...(blocker ? { behindTaskId: blocker as AgentTask['id'] } : {}),
      });
    }
    return waiting;
  }

  // The task working in a project's folder, if any: one of Harness's own
  // runs (in any project using that folder) or a task an outside tool
  // has taken in this project. An outside tool reports every uncommitted
  // change in the folder as its own, so it must not share the folder
  // either.
  private folderHolder(projection: ProjectProjection): string | undefined {
    const folder = projection.project.repository?.path;
    if (!folder) return undefined;
    const held = this.heldFolders.get(resolve(folder));
    if (held) return held;
    return Object.values(projection.tasks).find(
      (task) => task.outside?.takenAt && task.state === 'working',
    )?.id;
  }

  // --- Reads ---------------------------------------------------------------

  // The attached folder, for read-only review, and the files the agents
  // changed in it (so findings about their work can come first).
  reviewTarget(projectId: ProjectId): {
    root: string;
    touched: Set<string>;
  } {
    const projection = this.requireProjection(projectId);
    const repository = projection.project.repository;
    if (!repository) {
      throw new ProjectCommandError(
        'folder_required',
        'Attach a folder to review its code.',
      );
    }
    const touched = new Set(
      Object.values(projection.outputs)
        .map((output) => output.location)
        .filter((location): location is string => Boolean(location)),
    );
    return { root: repository.path, touched };
  }

  // The absolute path of a file inside the attached folder, or an error.
  resolveProjectFile(projectId: ProjectId, path: string): string {
    const projection = this.requireProjection(projectId);
    const repository = projection.project.repository;
    if (!repository) {
      throw new ProjectCommandError(
        'folder_required',
        'This project has no folder attached.',
      );
    }
    try {
      return insideFolder(repository.path, path);
    } catch {
      throw new ProjectCommandError(
        'folder_not_allowed',
        `${path} is outside the attached folder.`,
      );
    }
  }

  // Saves a file you edited in the viewer. Refuses when the file moved
  // under you (an agent wrote it after you opened it).
  writeProjectFile(
    projectId: ProjectId,
    path: string,
    content: string,
    expectedModifiedAt?: string,
  ): ProjectFile {
    const resolved = this.resolveProjectFile(projectId, path);
    let current;
    try {
      current = statSync(resolved);
    } catch {
      throw new ProjectCommandError('not_found', `${path} was not found.`);
    }
    if (!current.isFile()) {
      throw new ProjectCommandError('not_found', `${path} is not a file.`);
    }
    if (
      expectedModifiedAt &&
      current.mtime.toISOString() !== expectedModifiedAt
    ) {
      throw new ProjectCommandError(
        'stale_sequence',
        `${path} changed since you opened it; reopen it and edit again.`,
      );
    }
    writeFileSync(resolved, content);
    return this.readProjectFile(projectId, path);
  }

  // A file from the attached folder, for viewing what agents wrote.
  readProjectFile(projectId: ProjectId, path: string): ProjectFile {
    const projection = this.requireProjection(projectId);
    const repository = projection.project.repository;
    if (!repository) {
      throw new ProjectCommandError(
        'folder_required',
        'This project has no folder attached.',
      );
    }
    let resolved: string;
    try {
      resolved = insideFolder(repository.path, path);
    } catch {
      throw new ProjectCommandError(
        'folder_not_allowed',
        `${path} is outside the attached folder.`,
      );
    }
    let stats;
    try {
      stats = statSync(resolved);
    } catch {
      throw new ProjectCommandError('not_found', `${path} was not found.`);
    }
    if (!stats.isFile()) {
      throw new ProjectCommandError('not_found', `${path} is not a file.`);
    }
    const limit = 512 * 1024;
    const buffer = readFileSync(resolved);
    const kind = fileKind(path);
    const binary = kind !== 'image' && buffer.subarray(0, 8_000).includes(0);
    const text =
      binary || kind === 'image'
        ? ''
        : buffer.subarray(0, limit).toString('utf8');
    return {
      path,
      kind: binary ? 'binary' : kind,
      content: text,
      size: stats.size,
      truncated: !binary && buffer.length > limit,
      modifiedAt: stats.mtime.toISOString(),
    };
  }

  requireProjection(projectId: ProjectId): ProjectProjection {
    const projection = this.store.getProjection(projectId);
    if (!projection) {
      throw new ProjectCommandError('not_found', 'Project was not found.');
    }
    return projection;
  }

  response(projection: ProjectProjection): ProjectResponse {
    return {
      projection,
      summary: summarizeProject(projection),
      brief: renderBrief(projection.project, projection.brief),
      busyThreadIds: this.busyThreadIds(
        projection.projectId,
      ) as ProjectResponse['busyThreadIds'],
      waitingTasks: this.waitingTasks(projection),
      runtime: this.runtimeInfo(),
    };
  }

  getProject(projectId: ProjectId): ProjectResponse {
    return this.response(this.requireProjection(projectId));
  }

  listProjects(): ProjectListResponse {
    return {
      projects: this.store.listProjections().map((projection) => ({
        project: projection.project,
        summary: summarizeProject(projection),
      })),
      runtime: this.runtimeInfo(),
    };
  }

  // `coordinator`, a thread id, or an agent id all resolve to a thread.
  resolveThread(projection: ProjectProjection, ref: string): Thread {
    const threads = Object.values(projection.threads);
    const thread =
      ref === 'coordinator'
        ? threads.find((candidate) => candidate.kind === 'coordinator')
        : (projection.threads[ref] ??
          threads.find((candidate) => candidate.agentId === ref));
    if (!thread) {
      throw new ProjectCommandError('not_found', 'Thread was not found.');
    }
    return thread;
  }

  listMessages(projectId: ProjectId, threadRef: string, query: MessagesQuery) {
    const projection = this.requireProjection(projectId);
    const thread = this.resolveThread(projection, threadRef);
    return this.store.listMessages(thread.id, query);
  }

  // Everything you asked in this project, newest first, each with the
  // first answer it got.
  listPrompts(projectId: ProjectId, query: PromptsQuery): PromptsPage {
    const projection = this.requireProjection(projectId);
    const page = this.store.listUserMessages(projection.projectId, {
      limit: query.limit,
      ...(query.before !== undefined ? { before: query.before } : {}),
      ...(query.q ? { search: query.q } : {}),
    });
    const nameOf = (reply: Message): string => {
      if (reply.author.role === 'coordinator') return 'Planner';
      if (reply.author.role === 'system') return 'Harness';
      const agentId = reply.author.agentId;
      return (agentId && projection.agents[agentId]?.name) || 'Agent';
    };
    return {
      prompts: page.messages.map((message) => {
        const reply = this.store.firstReplyAfter(
          message.threadId,
          message.sequence,
        );
        if (!reply) return { message };
        const text = reply.body.trim().replace(/\s+/g, ' ');
        return {
          message,
          reply: {
            authorName: nameOf(reply).slice(0, 120),
            role: reply.author.role,
            excerpt:
              text.length > PROMPT_EXCERPT_MAX
                ? `${text.slice(0, PROMPT_EXCERPT_MAX - 1)}…`
                : text || '…',
            sequence: reply.sequence,
          },
        };
      }),
      ...(page.olderCursor !== undefined
        ? { olderCursor: page.olderCursor }
        : {}),
    };
  }

  listEvents(projectId: ProjectId, after: number) {
    const projection = this.requireProjection(projectId);
    return {
      events: this.store.listEvents(projection.projectId, after),
      cursor: projection.lastSequence,
    };
  }

  // --- Command plumbing ----------------------------------------------------

  // Receipts are checked before anything else, including stale-sequence,
  // so a retried command succeeds with its original result.
  private run(
    commandId: string,
    expectedProjectId: ProjectId | undefined,
    work: () => { projection: ProjectProjection; receipt: CommandReceipt },
  ): CommandResponse {
    const existing = this.store.getReceipt(commandId);
    if (existing) {
      if (expectedProjectId && existing.projectId !== expectedProjectId) {
        throw new ProjectCommandError(
          'project_mismatch',
          `Command ${commandId} belongs to project ${existing.projectId}, not ${expectedProjectId}.`,
        );
      }
      return {
        receipt: existing.receipt,
        project: this.getProject(existing.projectId),
      };
    }
    try {
      const { projection, receipt } = work();
      if (this.isLive) this.reconcileLiveRuns(projection.projectId);
      return { receipt, project: this.response(projection) };
    } catch (error) {
      throw translateDomainError(error);
    }
  }

  // --- Live runs -----------------------------------------------------------

  // After every command: start a run for each task that is now working
  // without one, stop runs whose task is no longer in progress, and
  // release permission waits whose ask was decided.
  private reconcileLiveRuns(projectId: ProjectId, justEnded?: string) {
    const projection = this.requireProjection(projectId);
    for (const [askId, resolve] of [...this.askWaiters.entries()]) {
      const ask = projection.asks[askId];
      if (!ask || ask.state === 'open') continue;
      this.askWaiters.delete(askId);
      resolve(
        ask.state === 'approved'
          ? 'approved'
          : ask.state === 'denied' && ask.note
            ? { denied: ask.note }
            : 'denied',
      );
    }
    for (const [taskId, entry] of [...this.liveRuns.entries()]) {
      if (entry.projectId !== projectId) continue;
      const task = projection.tasks[taskId];
      if (!task) continue;
      if (task.state !== 'working' && task.state !== 'needs_you') {
        entry.run.stop();
        this.liveRuns.delete(taskId);
      }
    }
    for (const [taskId, owner] of [...this.waiting]) {
      if (owner !== projectId) continue;
      if (projection.tasks[taskId]?.state !== 'working')
        this.waiting.delete(taskId);
    }
    // Oldest first, so tasks get the folder in the order they were given.
    const ready = Object.values(projection.agents)
      .map((agent) =>
        agent.currentTaskId
          ? { agent, task: projection.tasks[agent.currentTaskId] }
          : undefined,
      )
      .filter(
        (entry): entry is { agent: Agent; task: AgentTask } =>
          !!entry?.task &&
          !entry.task.outside &&
          entry.task.state === 'working' &&
          entry.task.id !== justEnded &&
          !this.liveRuns.has(entry.task.id),
      )
      .sort((a, b) => a.task.createdAtSequence - b.task.createdAtSequence);
    for (const { agent, task } of ready) {
      if (this.folderHolder(projection)) {
        this.waiting.set(task.id, projectId);
        continue;
      }
      this.waiting.delete(task.id);
      this.startLiveRun(projectId, agent, task);
    }
  }

  // A folder came free: start whatever was waiting for it, in any
  // project that shares it.
  // The run that just ended is not restarted here even if its task is
  // still marked working; the next command decides that, as before.
  private startWaiting(justEnded: string): void {
    for (const projectId of new Set(this.waiting.values())) {
      try {
        this.reconcileLiveRuns(projectId, justEnded);
      } catch {
        // A project that cannot be read any more has nothing to start.
        for (const [taskId, owner] of [...this.waiting])
          if (owner === projectId) this.waiting.delete(taskId);
      }
    }
  }

  private startLiveRun(projectId: ProjectId, agent: Agent, task: AgentTask) {
    const projection = this.requireProjection(projectId);
    const repository = projection.project.repository;
    const snapshot = Object.values(projection.methodSnapshots).find(
      (candidate) => candidate.taskId === task.id,
    );
    let count = 0;
    const suffix = () => `${safe(task.id)}_${(count += 1)}`;

    const emit = (intents: readonly AgentStepIntent[]): boolean => {
      try {
        const current = this.requireProjection(projectId);
        const liveTask = current.tasks[task.id];
        const liveAgent = current.agents[agent.id];
        if (!liveTask || !liveAgent || liveTask.state !== 'working')
          return false;
        const batch = new ProjectBatch(
          this.store,
          projectId,
          randomUUID(),
          this.now(),
          current,
        );
        for (const intent of intents) {
          // The spending limit may have stopped it part way through.
          if (batch.current.tasks[task.id]?.state !== 'working') break;
          this.materializeStep(
            batch,
            projectId,
            liveAgent,
            batch.current.tasks[task.id]!,
            this.guardFinish(batch, batch.current.tasks[task.id]!, intent),
            suffix(),
            CLAUDE_AGENT_ADAPTER,
          );
        }
        if (batch.current.tasks[task.id]?.state === 'done') {
          this.handOff(batch, task.id);
        }
        const stopped = batch.current.tasks[task.id]?.state === 'stopped';
        batch.commit();
        this.reconcileLiveRuns(projectId);
        // Stopped by this step (the spending limit): tell the run to end.
        return !stopped;
      } catch (error) {
        this.postFailure(projectId, projection.threads[agent.threadId]!, error);
        return false;
      }
    };

    const ask = (intent: AskIntent): Promise<AskAnswer> => {
      const current = this.requireProjection(projectId);
      const liveTask = current.tasks[task.id];
      if (liveTask?.state !== 'working') {
        return Promise.resolve('denied');
      }
      // Commands that only read, and commands the project has a rule
      // for, run without asking; the check row records what ran.
      if (
        intent.command !== undefined &&
        isAllowedCommand(intent.command, current.project.commandRules)
      ) {
        return Promise.resolve('approved');
      }
      // An earlier approval trusted the rest of this task: no card, the
      // tool's own check or output row records what ran. The project's
      // trust policy can grant the same: once per task, or for anything
      // that is not a shell command.
      if (liveTask.trusted) return Promise.resolve('approved');
      const policy = projectTrust(current.project);
      if (
        policy === 'task' &&
        Object.values(current.asks).some(
          (ask) => ask.taskId === task.id && ask.state === 'approved',
        )
      ) {
        return Promise.resolve('approved');
      }
      if (policy === 'commands' && !intent.action.startsWith('Run Bash')) {
        return Promise.resolve('approved');
      }
      const batch = new ProjectBatch(
        this.store,
        projectId,
        randomUUID(),
        this.now(),
        current,
      );
      this.materializeStep(
        batch,
        projectId,
        current.agents[agent.id]!,
        current.tasks[task.id]!,
        intent,
        suffix(),
        CLAUDE_AGENT_ADAPTER,
      );
      const askId = batch.createdIds.asks?.[0];
      batch.commit();
      if (!askId) return Promise.resolve('denied');
      return new Promise((resolve) => {
        this.askWaiters.set(askId, resolve);
      });
    };

    if (!repository) {
      emit([
        {
          kind: 'fail',
          reason: 'Attach a folder to this project before starting live work.',
        },
      ]);
      return;
    }
    // The Plan document as the agent sees it, and its edits recorded
    // with the agent as source, like the user's own edits.
    const documents = {
      readPlan: () => {
        const current = this.requireProjection(projectId).planDocument;
        return {
          sections: PlanSectionIdSchema.options.map((id) => ({
            id,
            title: PLAN_SECTIONS[id].title,
            lines: [...(current.sections[id]?.lines ?? [])],
          })),
        };
      },
      updatePlanSection: async (sectionId: string, lines: string[]) => {
        const parsed = PlanSectionIdSchema.safeParse(sectionId);
        if (!parsed.success) return `Unknown section ${sectionId}.`;
        const current = this.requireProjection(projectId);
        if (current.tasks[task.id]?.state !== 'working') {
          return 'The task is no longer running; the plan was not changed.';
        }
        const batch = new ProjectBatch(
          this.store,
          projectId,
          randomUUID(),
          this.now(),
          current,
        );
        try {
          batch.emit(
            'plan.section_edited',
            { sectionId: parsed.data, lines, source: 'agent' },
            { source: 'agent', adapter: CLAUDE_AGENT_ADAPTER },
          );
          batch.commit();
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
        return `Plan · ${PLAN_SECTIONS[parsed.data].title} now has ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}.`;
      },
      // The Method, when one is applied. Agent edits are overrides like
      // the user's; tasks already running keep their pinned snapshot.
      ...(projection.method
        ? {
            readMethod: () => {
              const method = this.requireProjection(projectId).method;
              const resolved = method
                ? resolveMethod(method)
                : projection.method!.definition;
              return {
                title: resolved.title,
                sections: MethodSectionIdSchema.options.map((id) => ({
                  id,
                  title: METHOD_SECTION_TITLES[id],
                  lines: [...resolved[id]],
                })),
              };
            },
            updateMethodSection: async (sectionId: string, lines: string[]) => {
              const parsed = MethodSectionIdSchema.safeParse(sectionId);
              if (!parsed.success) return `Unknown section ${sectionId}.`;
              const current = this.requireProjection(projectId);
              if (current.tasks[task.id]?.state !== 'working') {
                return 'The task is no longer running; the Playbook was not changed.';
              }
              if (!current.method) return 'No Playbook is applied any more.';
              const batch = new ProjectBatch(
                this.store,
                projectId,
                randomUUID(),
                this.now(),
                current,
              );
              try {
                batch.emit(
                  'method.override_recorded',
                  { sectionId: parsed.data, value: lines, source: 'agent' },
                  { source: 'agent', adapter: CLAUDE_AGENT_ADAPTER },
                );
                batch.commit();
              } catch (error) {
                return error instanceof Error ? error.message : String(error);
              }
              return `Playbook · ${METHOD_SECTION_TITLES[parsed.data]} now has ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}. Tasks already running keep the Playbook they started with.`;
            },
          }
        : {}),
    };

    const start = () => {
      // Caught up on the project as it is when the run actually starts.
      const context = catchUp(this.requireProjection(projectId), task);
      const { runner, ownEngine, engine, movedFrom } = this.runnerOf(agent);
      if (movedFrom && engine) {
        this.noteToAgent(
          projectId,
          agent.id,
          `${planLabel(movedFrom)} is used up ${backAt(movedFrom)}, so this task runs on ${this.planName(engine as PlanEngine)}. ${agent.name} goes back to ${planLabel(movedFrom)} once it resets.`,
          task.id,
        );
      }
      // A failure on a plan may mean the plan ran out: check, and say.
      const planEmit = (intents: readonly AgentStepIntent[]): boolean => {
        if (
          isPlanEngine(engine) &&
          intents.some((intent) => intent.kind === 'fail')
        ) {
          void this.afterPlanFailure(projectId, agent.id, engine, task.id);
        }
        return emit(intents);
      };
      return runner(
        {
          cwd: repository.path,
          model: agentModel(agent),
          systemPrompt: buildSystemPrompt({
            projectName: projection.project.name,
            agentName: agent.name,
            method: snapshot?.resolved,
            overview: context.overview,
            rules: activeRules(this.requireProjection(projectId).rules).map(
              (rule) => rule.text,
            ),
          }),
          prompt: buildTaskPrompt(task, context),
          documents,
          // An endpoint model belongs to the app's endpoint, not another.
          ...(agent.endpointModel && !ownEngine
            ? { endpointModel: agent.endpointModel }
            : {}),
          ...(snapshot?.resolved.agentDefaults?.tools
            ? { tools: snapshot.resolved.agentDefaults.tools }
            : {}),
        },
        { emit: planEmit, ask },
      );
    };
    const run = this.snapshots
      ? this.withSnapshots(projectId, task.id, repository.path, start)
      : start();
    const folder = resolve(repository.path);
    this.liveRuns.set(task.id, { run, projectId });
    this.heldFolders.set(folder, task.id);
    // Settles after the run and its closing snapshot, even if the run was
    // stopped and dropped from liveRuns earlier.
    void run.done
      .catch(() => undefined)
      .finally(() => {
        if (this.liveRuns.get(task.id)?.run === run)
          this.liveRuns.delete(task.id);
        if (this.heldFolders.get(folder) !== task.id) return;
        this.heldFolders.delete(folder);
        this.startWaiting(task.id);
      });
  }

  // Snapshots the folder, starts the run, and snapshots it again once
  // the run is over (finished, failed or stopped), so Undo knows exactly
  // what this task changed.
  private withSnapshots(
    projectId: ProjectId,
    taskId: AgentTask['id'],
    folder: string,
    start: () => LiveTask,
  ): LiveTask {
    let inner: LiveTask | undefined;
    let stopped = false;
    const done = (async () => {
      await this.snapshotTask(projectId, taskId, 'before', folder);
      const task = this.store.getProjection(projectId)?.tasks[taskId];
      if (stopped || task?.state !== 'working') return;
      inner = start();
      try {
        await inner.done;
      } finally {
        await this.snapshotTask(projectId, taskId, 'after', folder);
      }
    })();
    const entry = { projectId, done: done.catch(() => undefined) };
    this.settling.add(entry);
    void entry.done.then(() => this.settling.delete(entry));
    return {
      done,
      stop: () => {
        stopped = true;
        inner?.stop();
      },
      send: (body: string) => inner?.send?.(body) ?? false,
    };
  }

  // Records the folder as it is now against a task. A folder that cannot
  // be snapshotted just means no Undo for that task; Review says so.
  private async snapshotTask(
    projectId: ProjectId,
    taskId: AgentTask['id'],
    phase: 'before' | 'after',
    folder: string,
  ): Promise<void> {
    if (!this.snapshots) return;
    try {
      const tree = await this.snapshots.take(projectId, folder);
      const current = this.requireProjection(projectId);
      const task = current.tasks[taskId];
      if (!task || task.snapshots?.[phase]) return;
      if (phase === 'after' && !task.snapshots?.before) return;
      const batch = new ProjectBatch(
        this.store,
        projectId,
        randomUUID(),
        this.now(),
        current,
      );
      batch.emit(
        'task.snapshot_taken',
        { taskId, phase, tree },
        { taskId, agentId: task.agentId, source: 'system' },
      );
      const found =
        phase === 'after' && !task.outside
          ? await this.unreportedChanges(
              projectId,
              folder,
              task,
              task.snapshots!.before!.tree,
              tree,
            )
          : [];
      for (const [index, output] of found.entries()) {
        const id = OutputIdSchema.parse(
          `output_found_${randomUUID().slice(0, 8)}_${index}`,
        );
        batch.emit(
          'output.produced',
          {
            output: {
              ...output,
              id,
              projectId,
              agentId: task.agentId,
              taskId,
              found: true,
              producedAtSequence: batch.nextSequence(),
            },
          },
          { taskId, agentId: task.agentId, source: 'system' },
        );
      }
      const named = found.filter((output) => output.location);
      const threadId = current.agents[task.agentId]?.threadId;
      const thread = threadId ? current.threads[threadId] : undefined;
      if (named.length && thread) {
        const list = named
          .slice(0, 5)
          .map((output) => output.location)
          .join(', ');
        const rest = named.length > 5 ? ` and ${named.length - 5} more` : '';
        batch.post(
          thread,
          systemAuthor,
          `Also changed, not reported by the agent: ${list}${rest}. They are in Review, and Undo covers them.`,
          'chat',
          { taskId },
        );
      }
      batch.commit();
    } catch {
      // No snapshot: Undo explains it is not available for this task.
    }
  }

  // Files the task changed that it never reported: the folder before
  // and after the task, compared, minus what the agent recorded. Agents
  // often change files through the shell (printf >>, sed -i, a
  // formatter), which no edit tool sees.
  private async unreportedChanges(
    projectId: ProjectId,
    folder: string,
    task: AgentTask,
    before: string,
    after: string,
  ): Promise<
    {
      kind: 'diff';
      title: string;
      digest: string;
      location?: string;
      diff?: string;
    }[]
  > {
    if (!this.snapshots || before === after) return [];
    let changes: Awaited<ReturnType<Snapshots['changes']>>;
    try {
      changes = await this.snapshots.changes(projectId, folder, before, after);
    } catch {
      return [];
    }
    const root = folder.endsWith('/') ? folder : `${folder}/`;
    const normal = (path: string) =>
      (path.startsWith(root) ? path.slice(root.length) : path).replace(
        /^\.\//,
        '',
      );
    const projection = this.requireProjection(projectId);
    const reported = new Set(
      Object.values(projection.outputs)
        .filter((output) => output.taskId === task.id && output.location)
        .map((output) => normal(output.location!)),
    );
    const found: {
      kind: 'diff';
      title: string;
      digest: string;
      location?: string;
      diff?: string;
    }[] = changes.files
      .filter((file) => !reported.has(file.path))
      .map((file) => {
        const { added, removed } = diffCounts(file.diff);
        return {
          kind: 'diff' as const,
          title: file.path.slice(0, 120),
          digest: `${file.status} · +${added} −${removed} · not reported by the agent`,
          location: file.path,
          ...(file.diff ? { diff: file.diff.slice(0, 20_000) } : {}),
        };
      });
    if (changes.more > 0) {
      found.push({
        kind: 'diff',
        title: `${changes.more} more changed files`,
        digest: `${changes.more} more files changed; Undo covers them all.`,
      });
    }
    return found;
  }

  // After a restart nothing is running any more, but tasks recorded as in
  // progress would otherwise be re-run from scratch by the next command.
  // Stop them honestly; the user starts again when ready.
  recoverInterruptedRuns(): void {
    if (!this.isLive) return;
    for (const projection of this.store.listProjections()) {
      const batch = new ProjectBatch(
        this.store,
        projection.projectId,
        randomUUID(),
        this.now(),
        projection,
      );
      let touched = false;
      for (const agent of Object.values(projection.agents)) {
        const task = agent.currentTaskId
          ? projection.tasks[agent.currentTaskId]
          : undefined;
        if (!task || !['working', 'needs_you'].includes(task.state)) continue;
        // An outside tool's work did not stop with the harness.
        if (task.outside) continue;
        const meta = {
          taskId: task.id,
          agentId: agent.id,
          source: 'system' as const,
        };
        for (const ask of Object.values(projection.asks)) {
          if (ask.taskId !== task.id || ask.state !== 'open') continue;
          batch.emit(
            'ask.decided',
            {
              askId: ask.id,
              from: 'open',
              to: 'closed',
              note: 'Closed because the harness restarted.',
            },
            meta,
          );
        }
        batch.emit(
          'task.state_changed',
          {
            taskId: task.id,
            from: task.state,
            to: 'stopped',
            reason: 'The harness restarted while this was running.',
          },
          meta,
        );
        batch.post(
          projection.threads[agent.threadId]!,
          systemAuthor,
          `The harness restarted while "${task.title}" was running. What was produced is kept; start it again to continue.`,
        );
        touched = true;
      }
      if (touched) batch.commit();
    }
  }

  // Stops a task whose spend at list price has reached the project's
  // per-task limit. Work on the ChatGPT plan or a local model has no price
  // and is not limited.
  private stopAtLimit(batch: ProjectBatch, agent: Agent, task: AgentTask) {
    const limit = batch.current.project.spendLimit?.perTaskUsd;
    if (limit === undefined) return;
    if (task.state !== 'working' && task.state !== 'needs_you') return;
    const spent = spendOf(task.usage).usd;
    if (spent < limit) return;
    const meta = {
      taskId: task.id,
      agentId: agent.id,
      source: 'system' as const,
    };
    for (const ask of Object.values(batch.current.asks)) {
      if (ask.taskId !== task.id || ask.state !== 'open') continue;
      batch.emit(
        'ask.decided',
        {
          askId: ask.id,
          from: 'open',
          to: 'closed',
          note: 'Closed because the task reached its spending limit.',
        },
        meta,
      );
    }
    const reason = `Reached the ${formatUsd(limit)} limit for one task (${formatUsd(spent)} at list price).`;
    batch.emit(
      'task.state_changed',
      { taskId: task.id, from: task.state, to: 'stopped', reason },
      meta,
    );
    batch.post(
      batch.current.threads[agent.threadId]!,
      systemAuthor,
      `Stopped "${task.title}": ${reason} What it produced so far is kept. Raise the limit or start it again to continue.`,
      'chat',
      { taskId: task.id },
    );
  }

  // A live agent says it is done, but a required check has no passing run
  // on record: that is a failure with a clear reason, not a quiet pass.
  private guardFinish(
    batch: ProjectBatch,
    task: AgentTask,
    intent: AgentStepIntent,
  ): AgentStepIntent {
    if (intent.kind !== 'finish') return intent;
    const checks = Object.values(batch.current.checks).filter(
      (check) => check.taskId === task.id,
    );
    const unmet = task.requiredChecks.filter(
      (name) =>
        !checks.some(
          (check) => check.name === name && check.state === 'passed',
        ),
    );
    if (unmet.length === 0) return intent;
    return {
      kind: 'fail',
      reason: `Reported done, but required check "${unmet[0]}" never passed. ${intent.reason}`,
    };
  }

  private assertSequence(label: string, actual: number, expected: number) {
    if (actual !== expected) {
      throw new ProjectCommandError(
        'stale_sequence',
        `${label} moved to sequence ${actual}; refresh before retrying.`,
      );
    }
  }

  // --- Commands ------------------------------------------------------------

  createProject(command: CreateProjectCommand): CommandResponse {
    return this.run(command.commandId, undefined, () => {
      const suffix = safe(command.commandId);
      const projectId = ProjectIdSchema.parse(`project_${suffix}`);
      // Validate the folder before anything is written.
      const repository = command.repositoryPath
        ? this.inspect(command.repositoryPath)
        : undefined;
      return this.materializeProject(
        projectId,
        command.commandId,
        command.name,
        'user',
        repository,
      );
    });
  }

  private inspect(path: string) {
    try {
      return inspectFolder(path, this.folders, this.now());
    } catch (error) {
      if (error instanceof FolderError) {
        throw new ProjectCommandError(error.code, error.message);
      }
      throw error;
    }
  }

  attachRepository(
    projectId: ProjectId,
    command: AttachRepositoryCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Project',
        projection.lastSequence,
        command.expectedSequence,
      );
      const repository = this.inspect(command.path);
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'project.repository_attached',
        { repository },
        { source: 'user' },
      );
      const coordinator = Object.values(batch.current.threads).find(
        (thread) => thread.kind === 'coordinator',
      )!;
      batch.post(
        coordinator,
        coordinatorAuthor,
        `Attached ${repository.name}${repository.branch ? ` (${repository.branch})` : ''}. Agents in this build still simulate their work; a live agent would work in this folder.`,
      );
      return batch.commit();
    });
  }

  // Shared by user projects and the flagged demo project.
  materializeProject(
    projectId: ProjectId,
    commandId: string,
    name: string,
    origin: 'user' | 'demo',
    repository?: ReturnType<typeof inspectFolder>,
  ) {
    const now = this.now();
    const batch = new ProjectBatch(this.store, projectId, commandId, now);
    batch.emit(
      'project.created',
      {
        project: {
          id: projectId,
          name,
          origin,
          createdAt: now,
          ...(repository ? { repository } : {}),
        },
      },
      { source: 'user' },
    );
    batch.created('projects', projectId);
    const threadId = ThreadIdSchema.parse(
      `thread_${safe(projectId.replace(/^project_/, ''))}_coordinator`,
    );
    batch.emit(
      'thread.opened',
      {
        thread: {
          id: threadId,
          projectId,
          kind: 'coordinator',
          state: 'open',
          messageCount: 0,
          lastSequence: batch.nextSequence(),
        },
      },
      { threadId },
    );
    batch.created('threads', threadId);
    batch.post(
      batch.current.threads[threadId]!,
      coordinatorAuthor,
      coordinatorGreeting(name),
    );
    // Every project starts with one agent pane you can type into; the
    // demo project adds its own named agents afterwards.
    if (origin === 'user') {
      this.addAgent(batch, projectId, `${safe(commandId)}_agent1`, {
        name: 'Agent 1',
        category: 'neutral',
      });
    }
    return batch.commit();
  }

  removeCommandRule(
    projectId: ProjectId,
    command: RemoveCommandRuleCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Project',
        projection.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'project.command_rule_removed',
        { rule: command.rule },
        { source: 'user' },
      );
      return batch.commit();
    });
  }

  setTrust(projectId: ProjectId, command: SetTrustCommand): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Project',
        projection.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'project.trust_changed',
        { trust: command.trust },
        { source: 'user' },
      );
      return batch.commit();
    });
  }

  setSpendLimit(
    projectId: ProjectId,
    command: SetSpendLimitCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Project',
        projection.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'project.spend_limit_changed',
        { perTaskUsd: command.perTaskUsd },
        { source: 'user' },
      );
      return batch.commit();
    });
  }

  renameProject(
    projectId: ProjectId,
    command: RenameProjectCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Project',
        projection.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit('project.renamed', { name: command.name }, { source: 'user' });
      return batch.commit();
    });
  }

  archiveProject(
    projectId: ProjectId,
    command: ArchiveProjectCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Project',
        projection.lastSequence,
        command.expectedSequence,
      );
      if (command.archived) this.assertQuiet(projectId, 'archived');
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        command.archived ? 'project.archived' : 'project.unarchived',
        {},
        { source: 'user' },
      );
      return batch.commit();
    });
  }

  // Deletes the project and its whole history. Refused while anything in
  // it is running, so no agent writes into a project that is gone.
  deleteProject(projectId: ProjectId): void {
    this.requireProjection(projectId);
    this.assertQuiet(projectId, 'deleted');
    this.store.deleteProject(projectId);
  }

  private assertQuiet(projectId: ProjectId, verb: string): void {
    const running =
      [...this.liveRuns.values()].some(
        (entry) => entry.projectId === projectId,
      ) ||
      [...this.pending.keys()].some((key) => key.startsWith(`${projectId}:`));
    if (running) {
      throw new ProjectCommandError(
        'agent_busy',
        `Stop the agents that are working before this project can be ${verb}.`,
      );
    }
  }

  renameAgent(
    projectId: ProjectId,
    agentId: AgentId,
    command: RenameAgentCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const agent = projection.agents[agentId];
      if (!agent)
        throw new ProjectCommandError('not_found', 'Agent was not found.');
      this.assertSequence(
        'Agent',
        agent.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'agent.renamed',
        { agentId, name: command.name },
        { agentId, source: 'user' },
      );
      return batch.commit();
    });
  }

  createAgent(
    projectId: ProjectId,
    command: CreateAgentCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Project',
        projection.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      this.addAgent(batch, projectId, safe(command.commandId), command);
      return batch.commit();
    });
  }

  setAgentModel(
    projectId: ProjectId,
    agentId: AgentId,
    command: SetAgentModelCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const agent = projection.agents[agentId];
      if (!agent)
        throw new ProjectCommandError('not_found', 'Agent was not found.');
      this.assertSequence(
        'Agent',
        agent.lastSequence,
        command.expectedSequence,
      );
      if (command.engine && !this.engines.includes(command.engine)) {
        throw new ProjectCommandError(
          'invalid_command',
          `${AGENT_ENGINES[command.engine].label} is not ready on this computer. Set it up from the start screen first.`,
        );
      }
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'agent.model_changed',
        {
          agentId,
          ...(command.engine !== undefined ? { engine: command.engine } : {}),
          ...(command.model ? { model: command.model } : {}),
          ...(command.endpointModel
            ? { endpointModel: command.endpointModel }
            : {}),
        },
        { agentId, source: 'user' },
      );
      return batch.commit();
    });
  }

  private addAgent(
    batch: ProjectBatch,
    projectId: ProjectId,
    suffix: string,
    input: {
      name: string;
      category: Agent['category'];
      model?: Agent['model'];
      modelTier?: Agent['modelTier'];
    },
  ): AgentId {
    const agentId = AgentIdSchema.parse(`agent_${suffix}`);
    const threadId = ThreadIdSchema.parse(`thread_${suffix}`);
    batch.emit(
      'thread.opened',
      {
        thread: {
          id: threadId,
          projectId,
          kind: 'agent',
          agentId,
          state: 'open',
          messageCount: 0,
          lastSequence: batch.nextSequence(),
        },
      },
      { threadId, agentId },
    );
    batch.emit(
      'agent.created',
      {
        agent: {
          id: agentId,
          projectId,
          threadId,
          name: input.name,
          category: input.category,
          ...(input.modelTier ? { modelTier: input.modelTier } : {}),
          model: input.model ?? modelForTier(input.modelTier),
          work: 'idle',
          taskIds: [],
          createdAtSequence: batch.nextSequence(),
          lastSequence: batch.nextSequence(),
        },
      },
      { threadId, agentId, source: 'user' },
    );
    batch.created('agents', agentId);
    batch.created('threads', threadId);
    return agentId;
  }

  postMessage(
    projectId: ProjectId,
    threadRef: string,
    command: PostMessageCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const thread = this.resolveThread(projection, threadRef);
      if (thread.state !== 'open') {
        throw new ProjectCommandError(
          'thread_closed',
          'This thread is closed.',
        );
      }
      this.assertSequence(
        'Thread',
        thread.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      const context = this.groundContext(projection, command.context);
      const messageId = batch.post(
        thread,
        userAuthor,
        command.body,
        command.intent,
        undefined,
        context,
      );
      const grounded = { ...command, context };
      // Planning on a live account goes to the model: the message lands
      // now, the plan when the model answers.
      const planning =
        thread.kind === 'coordinator' && this.planner
          ? this.planningRequest(batch.current, command.body)
          : undefined;
      if (planning) {
        const committed = batch.commit();
        this.scheduleDraft(projectId, thread, grounded, messageId, planning);
        return committed;
      }
      // Simulated replies are deferred so panes show typing; a live agent
      // thread has nothing to type — its message is a task or a forward,
      // and both must happen now, before the run moves on.
      const inline =
        this.replies.mode === 'inline' ||
        (this.isLive && thread.kind === 'agent');
      if (inline) {
        this.buildReply(batch, projectId, thread, grounded, messageId);
        const committed = batch.commit();
        if (this.isLive) this.reconcileLiveRuns(projectId);
        return committed;
      }
      const committed = batch.commit();
      this.scheduleReply(projectId, thread, grounded, messageId);
      return committed;
    });
  }

  // A deferred reply: its own transaction, its own command id, after the
  // configured delay. Failures (the thread changed underneath it) are
  // logged in the thread as a system message rather than lost.
  private scheduleReply(
    projectId: ProjectId,
    thread: Thread,
    command: PostMessageCommand,
    messageId: string,
  ) {
    if (this.replies.mode !== 'deferred') return;
    const key = `${projectId}:${thread.id}`;
    const delay = this.replies.delayMs;
    const previous = this.pending.get(key) ?? Promise.resolve();
    const work = previous.then(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            try {
              const projection = this.requireProjection(projectId);
              const current = projection.threads[thread.id]!;
              const batch = new ProjectBatch(
                this.store,
                projectId,
                randomUUID(),
                this.now(),
                projection,
              );
              this.buildReply(batch, projectId, current, command, messageId);
              batch.commit();
              // A deferred reply can create a task; live runs start here
              // just as they do after a direct command.
              if (this.isLive) this.reconcileLiveRuns(projectId);
            } catch (error) {
              this.postFailure(projectId, thread, error);
            } finally {
              if (this.pending.get(key) === work) this.pending.delete(key);
              resolve();
            }
          }, delay);
        }),
    );
    this.pending.set(key, work);
  }

  // Whether a Planner message asks for a plan or a change to one — the
  // two replies the model drafts. Everything else stays built in.
  private planningRequest(
    projection: ProjectProjection,
    body: string,
  ): { readonly planId?: string } | undefined {
    if (parseDocumentEdit(body)) return undefined;
    // Setup words and answers to the Overview's questions never draft.
    if (depthFromPhrase(body)) return undefined;
    if (this.inIntake(projection)) return undefined;
    const open = this.openPlanProposal(projection);
    const classified = classifyCoordinatorMessage(body, Boolean(open));
    if (classified.kind === 'request_work') return {};
    // "Go ahead and build X" with no plan open: drafted, then assigned.
    if (classified.kind === 'direct_work' && !open) return {};
    if (classified.kind === 'edit_plan' && open) {
      return { planId: open.payload.planId };
    }
    return undefined;
  }

  // Asks the model for the plan, then replies in its own transaction like
  // a deferred reply. Any failure falls back to the built-in plan.
  private scheduleDraft(
    projectId: ProjectId,
    thread: Thread,
    command: PostMessageCommand,
    messageId: string,
    planning: { readonly planId?: string },
  ) {
    const planner = this.planner;
    if (!planner) return;
    const key = `${projectId}:${thread.id}`;
    const previous = this.pending.get(key) ?? Promise.resolve();
    const work: Promise<void> = previous.then(async () => {
      try {
        const before = this.requireProjection(projectId);
        const plan = planning.planId
          ? before.plans[planning.planId]
          : undefined;
        const draft = await draftPlan(planner, {
          request: plan?.request ?? command.body,
          projectName: before.project.name,
          brief: before.brief,
          planDocument: Object.fromEntries(
            Object.entries(before.planDocument.sections).map(
              ([id, section]) => [id, section.lines],
            ),
          ),
          ...(plan
            ? {
                current: { tasks: plan.tasks, whyThisMany: plan.whyThisMany },
                instruction: command.body,
              }
            : {}),
        });
        const drafted: Drafted = draft.ok
          ? {
              shape: draft.shape,
              planId: planning.planId,
              note: `Drafted by ${planner.label}.`,
            }
          : {
              note: `Drafted by the built-in planner: ${draft.reason}.`,
            };
        const projection = this.requireProjection(projectId);
        const current = projection.threads[thread.id]!;
        const batch = new ProjectBatch(
          this.store,
          projectId,
          randomUUID(),
          this.now(),
          projection,
        );
        if (draft.ok && draft.usage && planner.modelId && planner.provider) {
          const { inputTokens, outputTokens } = draft.usage;
          if (inputTokens || outputTokens) {
            batch.emit(
              'planner.usage_reported',
              {
                modelId: planner.modelId.slice(0, 120),
                provider: planner.provider,
                inputTokens: Math.max(0, Math.round(inputTokens)),
                outputTokens: Math.max(0, Math.round(outputTokens)),
              },
              { source: 'coordinator' },
            );
          }
        }
        this.handleCoordinatorMessage(
          batch,
          projectId,
          current,
          command.commandId,
          command.body,
          messageId,
          drafted,
        );
        batch.commit();
        if (this.isLive) this.reconcileLiveRuns(projectId);
      } catch (error) {
        this.postFailure(projectId, thread, error);
      } finally {
        if (this.pending.get(key) === work) this.pending.delete(key);
      }
    });
    this.pending.set(key, work);
  }

  private postFailure(projectId: ProjectId, thread: Thread, error: unknown) {
    try {
      const projection = this.requireProjection(projectId);
      const batch = new ProjectBatch(
        this.store,
        projectId,
        randomUUID(),
        this.now(),
        projection,
      );
      batch.post(
        projection.threads[thread.id]!,
        systemAuthor,
        `That reply could not be produced: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      batch.commit();
    } catch {
      // Nothing more to do; the user's message is already persisted.
    }
  }

  // The simulated agent's or coordinator's answer to one user message.
  private buildReply(
    batch: ProjectBatch,
    projectId: ProjectId,
    thread: Thread,
    command: PostMessageCommand,
    messageId: string | undefined,
  ) {
    if (thread.kind === 'agent' && thread.agentId) {
      const agent = batch.current.agents[thread.agentId]!;
      const currentTask = agent.currentTaskId
        ? batch.current.tasks[agent.currentTaskId]
        : undefined;
      if (
        currentTask?.outside &&
        ['waiting', 'working', 'needs_you'].includes(currentTask.state)
      ) {
        batch.post(
          thread,
          systemAuthor,
          `${currentTask.outside.client} is doing "${currentTask.title}" outside the harness, so it cannot read this. Tell it there; what it reports shows up here.`,
        );
        return;
      }
      if (this.isLive) {
        this.replyLive(
          batch,
          projectId,
          thread,
          agent,
          currentTask,
          command,
          messageId,
        );
        return;
      }
      const intents = planAgentIntents({
        agent,
        currentTask,
        intent: command.intent,
        body: command.body,
      });
      for (const intent of intents) {
        if (intent.kind === 'assign_task') {
          const taskId = TaskIdSchema.parse(`task_${safe(command.commandId)}`);
          batch.emit(
            'task.assigned',
            {
              task: {
                id: taskId,
                projectId,
                agentId: agent.id,
                title: intent.title,
                objective: intent.objective,
                category: agent.category,
                skills: [],
                scope: [],
                scopeHistory: [],
                dependsOn: [],
                inputsSatisfied: [],
                expectedOutputs: [],
                requiredChecks: [
                  agent.category === 'orchestration'
                    ? 'experience-check'
                    : 'contract-check',
                ],
                sections: sectionsForText(command.body),
                state: 'working',
                ...(messageId ? { originMessageId: messageId } : {}),
                createdAtSequence: batch.nextSequence(),
              },
            },
            { agentId: agent.id, taskId, source: 'agent' },
          );
          batch.created('tasks', taskId);
          this.pinMethod(batch, taskId, safe(command.commandId));
        } else {
          const latestTask = batch.current.agents[agent.id]?.currentTaskId;
          batch.post(
            thread,
            agentAuthor(agent),
            intent.body,
            'chat',
            latestTask ? { taskId: latestTask } : undefined,
          );
        }
      }
    } else if (thread.kind === 'coordinator') {
      this.handleCoordinatorMessage(
        batch,
        projectId,
        thread,
        command.commandId,
        command.body,
        messageId,
      );
    }
  }

  // A live agent thread. Work starts a task that the runner picks up
  // after commit; plain chat is not forwarded into a running session yet,
  // and the harness says so instead of answering in the agent's voice.
  private replyLive(
    batch: ProjectBatch,
    projectId: ProjectId,
    thread: Thread,
    agent: Agent,
    currentTask: AgentTask | undefined,
    command: PostMessageCommand,
    messageId: string | undefined,
  ) {
    const inProgress =
      currentTask &&
      ['waiting', 'working', 'needs_you'].includes(currentTask.state);
    if (command.intent !== 'start_work') {
      if (inProgress) {
        // A follow-up for a running task goes to the agent itself; the
        // model answers in its own words on its next turn.
        const run = this.liveRuns.get(currentTask.id)?.run;
        const forwarded = renderMessageContext(command.context);
        if (
          run?.send?.(
            forwarded ? `${forwarded}\n\n${command.body}` : command.body,
          )
        )
          return;
        batch.post(
          thread,
          systemAuthor,
          `${agent.name} is ${currentTask.state === 'needs_you' ? 'waiting on your decision' : 'busy'} with "${currentTask.title}"; this message could not be handed to it. Decide the pending ask, stop the task, or wait for it to finish.`,
        );
        return;
      }
      batch.post(
        thread,
        systemAuthor,
        `${agent.name} takes work, not chat, in this build. Type what to do and it starts.`,
      );
      return;
    }
    if (inProgress) {
      throw new ProjectCommandError(
        'agent_busy',
        `${agent.name} is already working on "${currentTask.title}". Stop it first.`,
      );
    }
    if (!batch.current.project.repository) {
      throw new ProjectCommandError(
        'folder_required',
        'Attach a folder to this project before starting live work.',
      );
    }
    const taskId = TaskIdSchema.parse(`task_${safe(command.commandId)}`);
    const context = renderMessageContext(command.context);
    batch.emit(
      'task.assigned',
      {
        task: {
          id: taskId,
          projectId,
          agentId: agent.id,
          title: command.body.split('\n')[0]!.slice(0, 200),
          objective: context ? `${context}\n\n${command.body}` : command.body,
          category: agent.category,
          skills: [],
          scope: [],
          scopeHistory: [],
          dependsOn: [],
          inputsSatisfied: [],
          expectedOutputs: [],
          requiredChecks: [],
          sections: sectionsForText(command.body),
          state: 'working',
          ...(messageId ? { originMessageId: messageId } : {}),
          createdAtSequence: batch.nextSequence(),
        },
      },
      { agentId: agent.id, taskId, source: 'user' },
    );
    batch.created('tasks', taskId);
    this.pinMethod(batch, taskId, safe(command.commandId));
  }

  // A plan from a work request in plain words: the Plan document notes it,
  // a goal is inferred if none was given, and the plan is proposed.
  private planFromWords(
    batch: ProjectBatch,
    projectId: ProjectId,
    thread: Thread,
    suffix: string,
    body: string,
    messageId: string | undefined,
    drafted?: Drafted,
  ) {
    const projection = batch.current;
    const live = this.livePlan(projection);
    this.fillPlanFromRequest(batch, body, messageId);
    if (projection.brief.fields.goal.state === 'missing') {
      batch.emit(
        'brief.field_updated',
        {
          fieldId: 'goal',
          to: 'inferred',
          value: subjectOf(body),
          source: 'coordinator',
          ...(messageId ? { messageId } : {}),
        },
        { source: 'coordinator', adapter: SIMULATED_CONVERSATION_ADAPTER },
      );
    }
    const plan = this.recordPlan(
      batch,
      projectId,
      suffix,
      body,
      drafted?.shape ??
        planFromRequest(body, { features: this.planFeatures(batch) }),
      live?.id,
    );
    const proposalId = this.proposePlan(
      batch,
      projectId,
      thread,
      suffix,
      plan,
      messageId,
    );
    batch.post(
      thread,
      coordinatorAuthor,
      `Plan v${plan.version} is ready: ${plan.tasks.length} ${plan.tasks.length === 1 ? 'task' : 'tasks'}. Assign to agents, or tell me what to change.${drafted ? ` ${drafted.note}` : ''}`,
      'chat',
      { proposalId },
    );
  }

  // Still setting up: an Overview question is open and no plan or task
  // exists yet, so a message answers the question. Once there is a plan, messages edit
  // or extend it as usual.
  private inIntake(projection: ProjectProjection): boolean {
    return (
      Object.keys(projection.plans).length === 0 &&
      Object.keys(projection.tasks).length === 0 &&
      midIntake(projection.brief, this.depthOf(projection))
    );
  }

  private depthOf(projection: ProjectProjection): PlanningDepth {
    return projection.project.planningDepth ?? 'guided';
  }

  // One answer to the Overview's open question. At quick start, a goal is
  // all it waits for: the rest is skipped and a plan follows.
  private answerIntake(
    batch: ProjectBatch,
    projectId: ProjectId,
    thread: Thread,
    suffix: string,
    body: string,
    messageId: string | undefined,
  ) {
    const depth = this.depthOf(batch.current);
    const intake = planIntake(batch.current.brief, body);
    this.applyBriefUpdates(batch, intake.updates, messageId);
    if (depth === 'quick') {
      this.startQuick(batch, projectId, thread, suffix, messageId);
      return;
    }
    batch.post(thread, coordinatorAuthor, intake.reply);
    this.offerMethodOnce(batch, projectId, thread, suffix, messageId);
  }

  private applyBriefUpdates(
    batch: ProjectBatch,
    updates: readonly IntakeUpdate[],
    messageId: string | undefined,
  ) {
    for (const update of updates) {
      batch.emit(
        'brief.field_updated',
        {
          fieldId: update.fieldId,
          to: update.to,
          ...(update.value ? { value: update.value } : {}),
          source: update.to === 'inferred' ? 'coordinator' : 'user',
          ...(messageId ? { messageId } : {}),
        },
        { source: update.to === 'inferred' ? 'coordinator' : 'user' },
      );
    }
  }

  // "Quick start", "Guided setup", "Deep planning": how much the Planner
  // asks before it plans. Saying it again only repeats where things stand.
  private changeDepth(
    batch: ProjectBatch,
    projectId: ProjectId,
    thread: Thread,
    suffix: string,
    depth: PlanningDepth,
    messageId: string | undefined,
  ) {
    if (this.depthOf(batch.current) !== depth) {
      batch.emit(
        'project.planning_depth_changed',
        { depth },
        { source: 'user' },
      );
    }
    if (depth === 'quick') {
      this.startQuick(batch, projectId, thread, suffix, messageId);
      return;
    }
    const brief = batch.current.brief;
    const next = pendingField(brief);
    const lead =
      depth === 'deep'
        ? 'Deep planning: I will settle every Overview question, constraints and checks included, before any plan.'
        : 'Guided setup: one question at a time until the Overview has a goal, scope and finish line.';
    const hasWork =
      Object.keys(batch.current.tasks).length > 0 ||
      Boolean(this.livePlan(batch.current));
    batch.post(
      thread,
      coordinatorAuthor,
      next
        ? `${lead} ${FIELD_QUESTIONS[next]}`
        : `${lead} The Overview is already settled.${hasWork ? '' : ' Tell me what to build and I will propose a plan.'}`,
    );
  }

  // Quick start: every open Overview question is skipped (inferred answers
  // stay, marked unconfirmed) and the goal becomes the request for a plan.
  // Uses the built-in planner, so it spends nothing.
  private startQuick(
    batch: ProjectBatch,
    projectId: ProjectId,
    thread: Thread,
    suffix: string,
    messageId: string | undefined,
  ) {
    const brief = batch.current.brief;
    const goal = brief.fields.goal.value;
    if (brief.fields.goal.state === 'missing' || !goal) {
      batch.post(
        thread,
        coordinatorAuthor,
        'Quick start: what are we building? One sentence is enough, and I will plan from it.',
      );
      return;
    }
    const quick = quickStart(brief);
    this.applyBriefUpdates(batch, quick.updates, messageId);
    const hasWork =
      Object.keys(batch.current.tasks).length > 0 ||
      Boolean(this.livePlan(batch.current)) ||
      Boolean(this.openPlanProposal(batch.current));
    batch.post(
      thread,
      coordinatorAuthor,
      `Quick start: the remaining questions are skipped. ${quick.assumed}; correct anything in the Overview.${hasWork ? ' There is already a plan, so nothing new is drafted.' : ''}`,
    );
    if (hasWork) return;
    this.planFromWords(batch, projectId, thread, suffix, goal, messageId);
  }

  // A work request leaves its mark on the Plan document before any task
  // exists: the overview if empty, and its parts as features.
  private fillPlanFromRequest(
    batch: ProjectBatch,
    body: string,
    messageId: string | undefined,
  ) {
    const document = batch.current.planDocument;
    const meta = {
      source: 'coordinator' as const,
      adapter: SIMULATED_CONVERSATION_ADAPTER,
    };
    if (!document.sections.overview?.lines.length) {
      batch.emit(
        'plan.section_edited',
        {
          sectionId: 'overview',
          lines: [overviewFromRequest(body)],
          source: 'coordinator',
          ...(messageId ? { messageId } : {}),
        },
        meta,
      );
    }
    const current = batch.current.planDocument.sections.features?.lines ?? [];
    const fresh = featuresFromRequest(body).filter(
      (line) => !current.some((c) => c.toLowerCase() === line.toLowerCase()),
    );
    if (fresh.length) {
      batch.emit(
        'plan.section_edited',
        {
          sectionId: 'features',
          lines: [...current, ...fresh],
          source: 'coordinator',
          ...(messageId ? { messageId } : {}),
        },
        meta,
      );
    }
  }

  // The Plan document's Features, as the coordinator sees them now —
  // read after fillPlanFromRequest so a plan is named from the request
  // that just landed, not the one before it.
  private planFeatures(batch: ProjectBatch): string[] {
    const lines = [
      ...(batch.current.planDocument.sections.features?.lines ?? []),
    ];
    // A second request should plan what is left, not re-propose the lines
    // a task already carries.
    const claimed = Object.values(batch.current.tasks)
      .map((task) => `${task.title}\n${task.objective}`.toLowerCase())
      .join('\n');
    const left = lines.filter((line) => !claimed.includes(line.toLowerCase()));
    return left.length ? left : lines;
  }

  // An element picked in a preview names a selector; the folder says
  // where that selector lives. Attaching the candidates turns "this
  // element" into files the agent can open.
  private groundContext(
    projection: ProjectProjection,
    context: readonly MessageContext[] | undefined,
  ): MessageContext[] | undefined {
    const root = projection.project.repository?.path;
    if (!context?.length || !root) return context ? [...context] : undefined;
    return context.map((item) => {
      if (item.kind !== 'element' || !item.selector) return item;
      let hint: string;
      try {
        hint = describeSelectorSources(
          findSelectorSources(root, item.selector),
        );
      } catch {
        hint = '';
      }
      if (!hint) return item;
      const detail = `${item.detail ? `${item.detail}\n\n` : ''}${hint}`;
      return { ...item, detail: detail.slice(0, 4_000) };
    });
  }

  // A conversational edit to the Plan or Method document, applied at once
  // and answered with what changed. The edit is the same event a direct
  // edit records, with the coordinator as its source.
  private applyDocumentEdit(
    batch: ProjectBatch,
    thread: Thread,
    edit: ReturnType<typeof parseDocumentEdit> & object,
    messageId: string | undefined,
  ) {
    const projection = batch.current;
    if (edit.document === 'plan') {
      const current =
        projection.planDocument.sections[edit.sectionId]?.lines ?? [];
      const result = applyDocumentEdit(current, edit);
      if (result.changed) {
        batch.emit(
          'plan.section_edited',
          {
            sectionId: edit.sectionId,
            lines: result.lines,
            source: 'coordinator',
            ...(messageId ? { messageId } : {}),
          },
          { source: 'coordinator' },
        );
      }
      batch.post(thread, coordinatorAuthor, result.reply);
      return;
    }
    if (!projection.method) {
      batch.post(
        thread,
        coordinatorAuthor,
        'No Playbook is applied yet. Apply one from the Playbook panel and I will edit it from here.',
      );
      return;
    }
    const current = resolveMethod(projection.method)[edit.sectionId];
    const result = applyDocumentEdit(current, edit);
    if (result.changed) {
      batch.emit(
        'method.override_recorded',
        {
          sectionId: edit.sectionId,
          value: result.lines,
          source: 'coordinator',
          ...(messageId ? { messageId } : {}),
        },
        { source: 'coordinator' },
      );
    }
    batch.post(thread, coordinatorAuthor, result.reply);
  }

  // --- Planning and dispersal ---------------------------------------------

  private openPlanProposal(projection: ProjectProjection) {
    return Object.values(projection.proposals).find(
      (proposal): proposal is Extract<Proposal, { kind: 'plan' }> =>
        proposal.kind === 'plan' && proposal.state === 'open',
    );
  }

  private livePlan(projection: ProjectProjection): Plan | undefined {
    return Object.values(projection.plans).find(
      (plan) => !plan.assignedAtSequence && !plan.supersededByPlanId,
    );
  }

  private handleCoordinatorMessage(
    batch: ProjectBatch,
    projectId: ProjectId,
    thread: Thread,
    commandId: string,
    body: string,
    messageId: string | undefined,
    drafted?: Drafted,
  ) {
    const projection = batch.current;
    const documentEdit = parseDocumentEdit(body);
    const said = drafted ? ` ${drafted.note}` : '';
    if (documentEdit) {
      this.applyDocumentEdit(batch, thread, documentEdit, messageId);
      return;
    }
    const suffix = safe(commandId);
    const depth = this.depthOf(projection);
    const asked = depthFromPhrase(body);
    if (asked) {
      this.changeDepth(batch, projectId, thread, suffix, asked, messageId);
      return;
    }
    if (this.inIntake(projection)) {
      this.answerIntake(batch, projectId, thread, suffix, body, messageId);
      return;
    }
    const open = this.openPlanProposal(projection);
    const classified = classifyCoordinatorMessage(body, Boolean(open));

    switch (classified.kind) {
      case 'note': {
        if (pendingFieldAt(projection.brief, depth)) {
          this.answerIntake(batch, projectId, thread, suffix, body, messageId);
          return;
        }
        for (const intent of planCoordinatorIntents({
          projectName: projection.project.name,
          brief: projection.brief,
          body,
          agentNames: Object.values(projection.agents).map((a) => a.name),
        })) {
          batch.post(thread, coordinatorAuthor, intent.body);
        }
        return;
      }
      case 'record_request': {
        const proposalId = ProposalIdSchema.parse(`proposal_${suffix}`);
        const category = classified.requestCategory ?? 'other';
        batch.emit(
          'proposal.opened',
          {
            proposal: {
              id: proposalId,
              projectId,
              threadId: thread.id,
              kind: 'record_request',
              payload: {
                text: body,
                category,
                keywordsMatched: classified.keywordsMatched,
              },
              title: 'Record request',
              summary: `Add this ${category} request to the Overview so agents see it.`,
              state: 'open',
              consequences: {
                effects: [
                  {
                    kind: 'append_brief_request',
                    description: 'Appends one request to the Overview.',
                  },
                ],
                reversible: true,
                touchesRepository: false,
              },
              ...(messageId ? { messageId } : {}),
              openedAtSequence: batch.nextSequence(),
              lastSequence: batch.nextSequence(),
            },
          },
          {
            threadId: thread.id,
            source: 'coordinator',
            adapter: SIMULATED_CONVERSATION_ADAPTER,
          },
        );
        batch.created('proposals', proposalId);
        batch.post(
          thread,
          coordinatorAuthor,
          `That sounds like a ${category} request. Record it in the Overview?`,
          'chat',
          { proposalId },
        );
        return;
      }
      case 'edit_plan': {
        if (!open) return;
        const current = projection.plans[open.payload.planId]!;
        const fromModel =
          drafted?.shape && drafted.planId === current.id
            ? drafted.shape
            : undefined;
        const revised =
          fromModel ??
          revisePlan(
            { tasks: current.tasks, whyThisMany: current.whyThisMany },
            body,
            current.request,
            Object.values(projection.agents),
            this.planFeatures(batch),
          );
        const unchanged =
          JSON.stringify(revised.tasks) === JSON.stringify(current.tasks);
        if (unchanged) {
          batch.post(
            thread,
            coordinatorAuthor,
            fromModel
              ? `The plan already reads that way, so nothing changed.${said}`
              : `I could not turn that into a plan change. Try: "combine into one agent", "split into two agents", "add checks", or "assign <task> to <agent>".${said}`,
            'chat',
            { proposalId: open.id },
          );
          return;
        }
        const plan = this.recordPlan(
          batch,
          projectId,
          suffix,
          current.request,
          revised,
          current.id,
        );
        const proposalId = this.proposePlan(
          batch,
          projectId,
          thread,
          suffix,
          plan,
          messageId,
        );
        batch.post(
          thread,
          coordinatorAuthor,
          `Plan v${plan.version} replaces v${current.version}: ${plan.tasks.length} ${plan.tasks.length === 1 ? 'task' : 'tasks'}. Assign to agents, or tell me what else to change.${said}`,
          'chat',
          { proposalId },
        );
        return;
      }
      case 'request_work': {
        this.planFromWords(
          batch,
          projectId,
          thread,
          suffix,
          body,
          messageId,
          drafted,
        );
        return;
      }
      case 'direct_work': {
        const live = this.livePlan(projection);
        this.fillPlanFromRequest(batch, body, messageId);
        const shape =
          open && live
            ? { tasks: live.tasks, whyThisMany: live.whyThisMany }
            : (drafted?.shape ??
              planFromRequest(body, { features: this.planFeatures(batch) }));
        const request = open && live ? live.request : body;
        // A direct go-ahead on an open proposal assigns that plan; the
        // proposal itself is closed as approved so history reads right.
        if (open && live) {
          batch.emit(
            'proposal.decided',
            {
              proposalId: open.id,
              from: 'open',
              to: 'approved',
              note: 'Approved in chat.',
            },
            { threadId: thread.id, source: 'user' },
          );
          this.disperse(batch, projectId, suffix, live, open.id);
          return;
        }
        const plan = this.recordPlan(
          batch,
          projectId,
          suffix,
          request,
          shape,
          live?.id,
        );
        this.disperse(batch, projectId, suffix, plan, undefined);
        return;
      }
    }
  }

  private recordPlan(
    batch: ProjectBatch,
    projectId: ProjectId,
    suffix: string,
    request: string,
    shape: { tasks: PlanTask[]; whyThisMany: string },
    supersedesPlanId: string | undefined,
  ): Plan {
    const planId = PlanIdSchema.parse(`plan_${suffix}`);
    batch.emit(
      'plan.recorded',
      {
        plan: {
          id: planId,
          projectId,
          version: Object.keys(batch.current.plans).length + 1,
          request,
          tasks: shape.tasks,
          whyThisMany: shape.whyThisMany,
          ...(supersedesPlanId ? { supersedesPlanId } : {}),
          recordedAtSequence: batch.nextSequence(),
        },
      },
      { source: 'coordinator', adapter: SIMULATED_CONVERSATION_ADAPTER },
    );
    batch.created('plans', planId);
    return batch.current.plans[planId]!;
  }

  private proposePlan(
    batch: ProjectBatch,
    projectId: ProjectId,
    thread: Thread,
    suffix: string,
    plan: Plan,
    messageId: string | undefined,
  ) {
    const proposalId = ProposalIdSchema.parse(`proposal_${suffix}`);
    const newAgents = plan.tasks
      .map((task) => task.agentName)
      .filter(
        (name, index, all) =>
          all.indexOf(name) === index &&
          !Object.values(batch.current.agents).some(
            (agent) => agent.name === name,
          ),
      );
    batch.emit(
      'proposal.opened',
      {
        proposal: {
          id: proposalId,
          projectId,
          threadId: thread.id,
          kind: 'plan',
          payload: { planId: plan.id },
          title: `Plan v${plan.version}: ${plan.tasks.length} ${plan.tasks.length === 1 ? 'task' : 'tasks'}`,
          summary: plan.whyThisMany,
          state: 'open',
          consequences: {
            effects: [
              ...(newAgents.length
                ? [
                    {
                      kind: 'create_agents' as const,
                      description: `Opens ${newAgents.join(' and ')}.`,
                    },
                  ]
                : []),
              {
                kind: 'assign_tasks' as const,
                description: `Assigns ${plan.tasks.length} ${plan.tasks.length === 1 ? 'task' : 'tasks'} and starts the first.`,
              },
              ...(batch.current.method
                ? [
                    {
                      kind: 'pin_method' as const,
                      description: 'Pins the current Playbook to each task.',
                    },
                  ]
                : []),
            ],
            reversible: false,
            touchesRepository: false,
          },
          ...(messageId ? { messageId } : {}),
          openedAtSequence: batch.nextSequence(),
          lastSequence: batch.nextSequence(),
        },
      },
      {
        threadId: thread.id,
        source: 'coordinator',
        adapter: SIMULATED_CONVERSATION_ADAPTER,
      },
    );
    batch.created('proposals', proposalId);
    return proposalId;
  }

  // Everything a plan assignment touches, in one batch (one transaction):
  // new agents and threads, every task in row order, method snapshots,
  // plan.assigned, then one message per agent and one summary.
  private disperse(
    batch: ProjectBatch,
    projectId: ProjectId,
    suffix: string,
    plan: Plan,
    proposalId: string | undefined,
    // Handed to an agent tool outside the harness instead of its own agents.
    outside?: { readonly client: string },
  ) {
    const coordinator = Object.values(batch.current.threads).find(
      (thread) => thread.kind === 'coordinator',
    )!;
    if (this.isLive && !batch.current.project.repository) {
      throw new ProjectCommandError(
        'folder_required',
        'Attach a folder to this project before assigning a plan to live agents.',
      );
    }
    const taskIds: string[] = [];
    plan.tasks.forEach((row, index) => {
      let agent = Object.values(batch.current.agents).find(
        (candidate) => candidate.name === row.agentName,
      );
      if (!agent) {
        const agentId = this.addAgent(batch, projectId, `${suffix}_${index}`, {
          name: row.agentName,
          category: row.category,
          ...(row.modelTier ? { modelTier: row.modelTier } : {}),
        });
        agent = batch.current.agents[agentId]!;
      }
      if (!['idle', 'done', 'stopped', 'failed'].includes(agent.work)) {
        throw new ProjectCommandError(
          'agent_busy',
          `${agent.name} is ${agent.work}; stop or finish its current task before assigning this plan.`,
        );
      }
      const taskId = TaskIdSchema.parse(`task_${suffix}_${index}`);
      const dependsOn = row.dependsOn.map((upstream) => taskIds[upstream]!);
      batch.emit(
        'task.assigned',
        {
          task: {
            id: taskId,
            projectId,
            agentId: agent.id,
            planId: plan.id,
            planTaskIndex: index,
            title: row.title,
            objective: row.objective,
            category: row.category,
            whySeparate: row.whySeparate,
            whyThisAgent: row.whyThisAgent,
            skills: row.skills,
            scope: row.scope,
            ...(row.sections?.length ? { sections: row.sections } : {}),
            scopeHistory: [],
            dependsOn,
            inputsSatisfied: [],
            expectedOutputs: row.expectedOutputs,
            requiredChecks: row.requiredChecks,
            ...(row.modelTier ? { modelTier: row.modelTier } : {}),
            ...(outside ? { outside: { client: outside.client } } : {}),
            state: dependsOn.length ? 'waiting' : 'working',
            createdAtSequence: batch.nextSequence(),
          },
        },
        {
          agentId: agent.id,
          taskId,
          source: 'coordinator',
          adapter: SIMULATED_CONVERSATION_ADAPTER,
        },
      );
      batch.created('tasks', taskId);
      taskIds.push(taskId);
      this.pinMethod(batch, taskId, `${suffix}_${index}`);
      const thread = batch.current.threads[agent.threadId]!;
      batch.post(
        thread,
        coordinatorAuthor,
        outside
          ? dependsOn.length
            ? `Handed to ${outside.client}: ${row.title}. Ready once ${dependsOn.map((id) => batch.current.tasks[id]!.title).join(', ')} is done.`
            : `Handed to ${outside.client}: ${row.title}. It reports back here.`
          : dependsOn.length
            ? `Assigned: ${row.title}. Waiting on ${dependsOn.map((id) => batch.current.tasks[id]!.title).join(', ')} first.`
            : `Assigned: ${row.title}. Starting now.`,
        'chat',
        { taskId, fromThreadId: coordinator.id },
      );
    });
    batch.emit(
      'plan.assigned',
      { planId: plan.id, ...(proposalId ? { proposalId } : {}) },
      { source: 'user' },
    );
    batch.post(
      coordinator,
      coordinatorAuthor,
      outside
        ? `Handed plan v${plan.version} to ${outside.client}: ${plan.tasks
            .map((row) => row.title)
            .join(
              '; ',
            )}. It takes one task at a time and reports each one back; the changes show up in Review.`
        : `Assigned plan v${plan.version}: ${plan.tasks
            .map((row) => `${row.agentName} → ${row.title}`)
            .join(
              '; ',
            )}. Each agent works in its own pane; use Next step there.`,
      'chat',
      proposalId ? { proposalId } : undefined,
    );
  }

  private pinMethod(batch: ProjectBatch, taskId: string, suffix: string) {
    const method = batch.current.method;
    if (!method) return;
    const snapshotId = MethodSnapshotIdSchema.parse(`methodsnap_${suffix}`);
    batch.emit(
      'method.snapshot_pinned',
      {
        snapshot: {
          id: snapshotId,
          taskId,
          resolved: resolveMethod(method),
          methodVersion: method.version,
          pinnedAtSequence: batch.nextSequence(),
        },
      },
      { taskId },
    );
    batch.created('methodSnapshots', snapshotId);
  }

  // Once the required Brief fields are settled and no Method is applied,
  // offer one — exactly once. Ignoring it never blocks anything.
  private offerMethodOnce(
    batch: ProjectBatch,
    projectId: ProjectId,
    thread: Thread,
    suffix: string,
    messageId: string | undefined,
  ) {
    const projection = batch.current;
    if (!requiredFieldsSettled(projection.brief) || projection.method) return;
    if (
      Object.values(projection.proposals).some(
        (proposal) => proposal.kind === 'set_method',
      )
    )
      return;
    const method = findMethod('method_careful', '1.0.0')!;
    const proposalId = ProposalIdSchema.parse(`proposal_${suffix}_method`);
    batch.emit(
      'proposal.opened',
      {
        proposal: {
          id: proposalId,
          projectId,
          threadId: thread.id,
          kind: 'set_method',
          payload: { catalogId: method.id, catalogVersion: method.version },
          title: `Apply a Playbook: ${method.title}`,
          summary:
            'Default behavior is fine for most projects. If you want rules, skills, and checks shaping how agents work here, apply a method. You can customize it per project afterwards.',
          state: 'open',
          consequences: {
            effects: [
              {
                kind: 'pin_method',
                description:
                  'Every task assigned from now on pins this Playbook as it stands at that moment.',
              },
            ],
            reversible: true,
            touchesRepository: false,
          },
          ...(messageId ? { messageId } : {}),
          openedAtSequence: batch.nextSequence(),
          lastSequence: batch.nextSequence(),
        },
      },
      {
        threadId: thread.id,
        source: 'coordinator',
        adapter: SIMULATED_CONVERSATION_ADAPTER,
      },
    );
    batch.created('proposals', proposalId);
  }

  private applyMethodDefinition(
    batch: ProjectBatch,
    catalogId: string,
    catalogVersion: string,
    proposalId: string | undefined,
  ) {
    const method = findMethod(catalogId, catalogVersion);
    if (!method) {
      throw new ProjectCommandError(
        'not_found',
        `Playbook ${catalogId} ${catalogVersion} is not in the catalog.`,
      );
    }
    batch.emit(
      'method.applied',
      { definition: method, ...(proposalId ? { proposalId } : {}) },
      { source: 'user' },
    );
    const coordinator = Object.values(batch.current.threads).find(
      (thread) => thread.kind === 'coordinator',
    )!;
    batch.post(
      coordinator,
      coordinatorAuthor,
      `Playbook applied: ${method.title} v${method.version}. Tasks assigned from now on pin it; tasks already running keep what they had.`,
      'chat',
      proposalId ? { proposalId } : undefined,
    );
  }

  applyMethod(
    projectId: ProjectId,
    command: ApplyMethodCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Method',
        projection.method?.lastSequence ?? projection.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      for (const proposal of Object.values(projection.proposals)) {
        if (proposal.kind === 'set_method' && proposal.state === 'open') {
          batch.emit(
            'proposal.decided',
            {
              proposalId: proposal.id,
              from: 'open',
              to: 'dismissed',
              note: 'Dismissed because a Playbook was applied directly.',
            },
            { threadId: proposal.threadId, source: 'user' },
          );
        }
      }
      this.applyMethodDefinition(
        batch,
        command.catalogId,
        command.catalogVersion,
        undefined,
      );
      return batch.commit();
    });
  }

  overrideMethod(
    projectId: ProjectId,
    command: MethodOverrideCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      if (!projection.method) {
        throw new ProjectCommandError(
          'invalid_command',
          'Apply a Playbook before customizing it.',
        );
      }
      this.assertSequence(
        'Method',
        projection.method.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'method.override_recorded',
        { sectionId: command.sectionId, value: command.value, source: 'user' },
        { source: 'user' },
      );
      return batch.commit();
    });
  }

  resetMethod(
    projectId: ProjectId,
    command: MethodResetCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      if (!projection.method) {
        throw new ProjectCommandError('not_found', 'No Playbook is applied.');
      }
      this.assertSequence(
        'Method',
        projection.method.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit('method.overrides_cleared', {}, { source: 'user' });
      return batch.commit();
    });
  }

  editPlanSection(
    projectId: ProjectId,
    command: PlanSectionCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Plan',
        projection.planDocument.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'plan.section_edited',
        { sectionId: command.sectionId, lines: command.lines, source: 'user' },
        { source: 'user' },
      );
      return batch.commit();
    });
  }

  // What the project's model calls used over the last `days` days.
  usage(
    projectId: ProjectId,
    query: { readonly days: number; readonly outside?: boolean },
  ): UsageReport {
    const projection = this.requireProjection(projectId);
    const since = new Date(
      Date.parse(this.now()) - query.days * 86_400_000,
    ).toISOString();
    const buckets = this.store.usageSince(projectId, since);
    const folder = projection.project.repository?.path;
    if (!query.outside || !folder) return { since, buckets };
    const outside = this.outsideUsage.read(folder, new Date(since));
    return {
      since,
      buckets: [...buckets, ...outside.buckets],
      outside: outside.tools,
    };
  }

  // --- Work that repeats ----------------------------------------------------

  createSchedule(
    projectId: ProjectId,
    command: CreateScheduleCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Project',
        projection.lastSequence,
        command.expectedSequence,
      );
      if (!projection.agents[command.agentId]) {
        throw new ProjectCommandError('not_found', 'Agent was not found.');
      }
      const active = Object.values(projection.schedules ?? {}).filter(
        (schedule) => schedule.state !== 'removed',
      );
      if (active.length >= MAX_SCHEDULES) {
        throw new ProjectCommandError(
          'invalid_command',
          `A project can repeat at most ${MAX_SCHEDULES} tasks. Remove one first.`,
        );
      }
      const scheduleId = ScheduleIdSchema.parse(
        `schedule_${safe(command.commandId)}`,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'schedule.created',
        {
          schedule: {
            id: scheduleId,
            agentId: command.agentId,
            objective: command.objective,
            cadence: command.cadence,
            state: 'active',
            nextRunAt: nextRunAfter(
              command.cadence,
              new Date(this.now()),
            ).toISOString(),
            runs: [],
            createdAtSequence: batch.nextSequence(),
            lastSequence: batch.nextSequence(),
          },
        },
        { source: 'user' },
      );
      batch.created('schedules', scheduleId);
      return batch.commit();
    });
  }

  changeSchedule(
    projectId: ProjectId,
    scheduleId: string,
    command: ScheduleActionCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const schedule = projection.schedules?.[scheduleId];
      if (!schedule || schedule.state === 'removed') {
        throw new ProjectCommandError('not_found', 'Schedule was not found.');
      }
      this.assertSequence(
        'Schedule',
        schedule.lastSequence,
        command.expectedSequence,
      );
      const to =
        command.action === 'pause'
          ? 'paused'
          : command.action === 'resume'
            ? 'active'
            : 'removed';
      if (schedule.state === to) {
        throw new ProjectCommandError(
          'invalid_transition',
          `It is already ${to === 'active' ? 'running' : to}.`,
        );
      }
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'schedule.state_changed',
        {
          scheduleId: schedule.id,
          to,
          ...(to === 'active'
            ? {
                nextRunAt: nextRunAfter(
                  schedule.cadence,
                  new Date(this.now()),
                ).toISOString(),
              }
            : {}),
        },
        { source: 'user' },
      );
      return batch.commit();
    });
  }

  markInboxSeen(projectId: ProjectId, command: InboxSeenCommand) {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      // Never moves back: the projection keeps the highest mark seen.
      batch.emit(
        'inbox.seen',
        { through: Math.min(command.through, projection.lastSequence) },
        { source: 'user' },
      );
      return batch.commit();
    });
  }

  // Applies or ignores the Plan check-in you were shown. Refused when more
  // work finished since, so what is applied is what you saw.
  decidePlanCheckIn(
    projectId: ProjectId,
    command: PlanCheckInCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const check = planCheckIn(projection);
      if (!check || check.through !== command.through) {
        throw new ProjectCommandError(
          'stale_sequence',
          'More work finished since you looked. Check the suggestion again.',
        );
      }
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      const apply = command.decision === 'apply' && check.changes.length > 0;
      if (apply) {
        for (const change of check.changes) {
          batch.emit(
            'plan.section_edited',
            {
              sectionId: change.sectionId,
              lines: change.lines,
              source: 'coordinator',
            },
            { source: 'user' },
          );
        }
      }
      batch.emit(
        'plan.checked_in',
        { through: check.through, applied: apply },
        { source: 'user' },
      );
      return batch.commit();
    });
  }

  // A rule you write yourself. It is active at once: the next task of
  // every agent is told it.
  addRule(projectId: ProjectId, command: AddRuleCommand): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Project',
        projection.lastSequence,
        command.expectedSequence,
      );
      const rules = Object.values(projection.rules ?? {});
      if (activeRules(projection.rules).length >= RULES_ACTIVE_MAX) {
        throw new ProjectCommandError(
          'invalid_command',
          `A project keeps at most ${RULES_ACTIVE_MAX} rules. Remove one first.`,
        );
      }
      const key = ruleKey(command.text);
      if (
        rules.some(
          (rule) =>
            (rule.state === 'active' || rule.state === 'proposed') &&
            ruleKey(rule.text) === key,
        )
      ) {
        throw new ProjectCommandError(
          'invalid_command',
          'That rule is already in the list.',
        );
      }
      const ruleId = RuleIdSchema.parse(`rule_${safe(command.commandId)}`);
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'rule.added',
        {
          rule: {
            id: ruleId,
            text: command.text,
            state: 'active',
            source: 'user',
          },
        },
        { source: 'user' },
      );
      batch.created('rules', ruleId);
      return batch.commit();
    });
  }

  changeRule(
    projectId: ProjectId,
    ruleId: string,
    command: RuleActionCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const rule = projection.rules?.[ruleId];
      if (!rule || rule.state === 'removed' || rule.state === 'dismissed') {
        throw new ProjectCommandError('not_found', 'Rule was not found.');
      }
      this.assertSequence('Rule', rule.lastSequence, command.expectedSequence);
      const proposed = rule.state === 'proposed';
      if (
        (proposed &&
          (command.action === 'edit' || command.action === 'remove')) ||
        (!proposed &&
          (command.action === 'accept' || command.action === 'dismiss'))
      ) {
        throw new ProjectCommandError(
          'invalid_transition',
          proposed
            ? 'Accept or dismiss a proposed rule first.'
            : 'That rule is already accepted.',
        );
      }
      if (
        command.action === 'accept' &&
        activeRules(projection.rules).length >= RULES_ACTIVE_MAX
      ) {
        throw new ProjectCommandError(
          'invalid_command',
          `A project keeps at most ${RULES_ACTIVE_MAX} rules. Remove one first.`,
        );
      }
      const text =
        command.text && command.text !== rule.text ? command.text : undefined;
      if (command.action === 'edit' && !text) {
        throw new ProjectCommandError(
          'invalid_command',
          'The rule already says that.',
        );
      }
      const to =
        command.action === 'accept'
          ? 'active'
          : command.action === 'dismiss'
            ? 'dismissed'
            : command.action === 'remove'
              ? 'removed'
              : undefined;
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'rule.changed',
        {
          ruleId: rule.id,
          ...(to ? { to } : {}),
          ...(text &&
          command.action !== 'dismiss' &&
          command.action !== 'remove'
            ? { text }
            : {}),
        },
        { source: 'user' },
      );
      return batch.commit();
    });
  }

  // "Rule:" lines at the end of an agent's summary become proposals for
  // you to accept. Repeats of rules already kept, waiting, dismissed or
  // removed are skipped, so a dismissed rule does not come back.
  private proposeRules(
    batch: ProjectBatch,
    agent: Agent,
    task: AgentTask,
    summary: string,
  ) {
    const found = extractRuleProposals(summary);
    if (found.length === 0) return;
    const known = Object.values(batch.current.rules ?? {});
    const keys = new Set(known.map((rule) => ruleKey(rule.text)));
    let waiting = known.filter((rule) => rule.state === 'proposed').length;
    for (const [index, text] of found.entries()) {
      const key = ruleKey(text);
      if (keys.has(key) || waiting >= RULES_PROPOSED_MAX) continue;
      keys.add(key);
      waiting += 1;
      const ruleId = RuleIdSchema.parse(
        `rule_${safe(task.id)}_${String(batch.nextSequence())}_${String(index)}`,
      );
      batch.emit(
        'rule.added',
        {
          rule: {
            id: ruleId,
            text,
            state: 'proposed',
            source: 'agent',
            agentId: agent.id,
            taskId: task.id,
          },
        },
        { source: 'agent' },
      );
      batch.created('rules', ruleId);
    }
  }

  // Starts every repeating task that is due, in every project. Called on a
  // timer while the service runs; a run missed while it was off happens
  // once on the next check, then the schedule continues from now.
  runDueSchedules(): number {
    const now = new Date(this.now());
    let started = 0;
    for (const projection of this.store.listProjections()) {
      for (const schedule of Object.values(projection.schedules ?? {})) {
        if (schedule.state !== 'active') continue;
        if (Date.parse(schedule.nextRunAt) > now.getTime()) continue;
        try {
          if (this.runSchedule(projection.projectId, schedule.id, now))
            started += 1;
        } catch (error) {
          // One project's trouble must not stop the others' schedules.
          console.error(`Schedule ${schedule.id} did not run:`, error);
        }
      }
    }
    return started;
  }

  private runSchedule(
    projectId: ProjectId,
    scheduleId: string,
    now: Date,
  ): boolean {
    const projection = this.requireProjection(projectId);
    const schedule = projection.schedules?.[scheduleId];
    if (!schedule || schedule.state !== 'active') return false;
    const agent = projection.agents[schedule.agentId];
    const thread = agent ? projection.threads[agent.threadId] : undefined;
    const current = agent?.currentTaskId
      ? projection.tasks[agent.currentTaskId]
      : undefined;
    const nextRunAt = nextRunAfter(schedule.cadence, now).toISOString();
    const batch = new ProjectBatch(
      this.store,
      projectId,
      randomUUID(),
      now.toISOString(),
      projection,
    );
    const skip = (reason: string) => {
      batch.emit(
        'schedule.ran',
        {
          scheduleId: schedule.id,
          run: { at: now.toISOString(), outcome: 'skipped', reason },
          nextRunAt,
        },
        { source: 'system' },
      );
      if (thread)
        batch.post(
          thread,
          systemAuthor,
          `Skipped a repeat of "${schedule.objective.split('\n')[0]!.slice(0, 80)}": ${reason}`,
        );
      batch.commit();
      return false;
    };
    if (!agent || !thread || thread.state !== 'open')
      return skip('its agent is gone.');
    if (current && ['waiting', 'working', 'needs_you'].includes(current.state))
      return skip(`${agent.name} was still on "${current.title}".`);
    if (!projection.project.repository)
      return skip('the project has no folder attached.');
    const messageId = batch.post(
      thread,
      systemAuthor,
      `Repeat (${lowerFirst(describeCadence(schedule.cadence))}): ${schedule.objective}`,
    );
    this.buildReply(
      batch,
      projectId,
      thread,
      {
        commandId: CommandIdSchema.parse(randomUUID()),
        expectedSequence: thread.lastSequence,
        body: schedule.objective,
        intent: 'start_work',
      },
      messageId,
    );
    const task = Object.values(batch.current.tasks).find(
      (candidate) => candidate.originMessageId === messageId,
    );
    batch.emit(
      'schedule.ran',
      {
        scheduleId: schedule.id,
        run: task
          ? { at: now.toISOString(), outcome: 'started', taskId: task.id }
          : {
              at: now.toISOString(),
              outcome: 'skipped',
              reason: 'the agent did not take the task.',
            },
        nextRunAt,
      },
      { source: 'system' },
    );
    batch.commit();
    if (task && this.isLive) this.reconcileLiveRuns(projectId);
    return Boolean(task);
  }

  private briefFolder(projection: ProjectProjection): string {
    const folder = projection.project.repository?.path;
    if (!folder) {
      throw new ProjectCommandError(
        'folder_required',
        'Attach a folder to this project before saving the Overview into it.',
      );
    }
    return folder;
  }

  // What is at the Overview's path now: nothing, the same Overview, or a
  // different file you would be replacing.
  briefFileStatus(projectId: ProjectId, path: string): BriefFileStatus {
    const projection = this.requireProjection(projectId);
    const folder = this.briefFolder(projection);
    const current = this.readFileAt(folder, path);
    const { digest } = renderBrief(projection.project, projection.brief);
    return {
      path,
      exists: current.exists,
      ...(current.digest ? { digest: current.digest } : {}),
      same: current.digest === digest,
    };
  }

  // Saves exactly the Overview you were shown. Refused when the Overview
  // changed since, when a file appeared or changed at the path since you
  // looked, or when you did not agree to replace the file that is there.
  writeBriefFile(
    projectId: ProjectId,
    command: WriteBriefFileCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Overview',
        projection.brief.lastSequence,
        command.expectedSequence,
      );
      const folder = this.briefFolder(projection);
      const { markdown, digest } = renderBrief(
        projection.project,
        projection.brief,
      );
      if (command.digest !== digest) {
        throw new ProjectCommandError(
          'file_changed',
          'The Overview changed since you looked. Check it again, then save.',
        );
      }
      const current = this.readFileAt(folder, command.path);
      if (current.exists && current.digest !== command.replaceDigest) {
        throw new ProjectCommandError(
          'file_changed',
          command.replaceDigest
            ? `${command.path} changed since you looked. Check it again before replacing it.`
            : `${command.path} already exists. Choose to replace it, or pick another name.`,
        );
      }
      if (!current.exists && command.replaceDigest) {
        throw new ProjectCommandError(
          'file_changed',
          `${command.path} is no longer there. Check again, then save.`,
        );
      }
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'brief.file_written',
        { path: command.path, digest, replaced: current.exists },
        { source: 'user' },
      );
      // Written only once the event is ready to commit; the receipt makes a
      // retried command return without writing twice.
      try {
        writeBriefFileAt(folder, command.path, markdown);
      } catch (error) {
        throw new ProjectCommandError(
          'folder_not_allowed',
          error instanceof BriefFileError
            ? error.message
            : `${command.path} could not be written.`,
        );
      }
      return batch.commit();
    });
  }

  // The rules as saving would write them, and where each file stands.
  rulesFileStatus(projectId: ProjectId): RulesFileStatus {
    const projection = this.requireProjection(projectId);
    const folder = this.rulesFolder(projection);
    const { block, rulesDigest } = this.rulesBlock(projection);
    return {
      block: block ?? '',
      rulesDigest,
      files: RULES_FILE_TARGETS.map((path) => {
        const current = this.readTextAt(folder, path);
        const next = applyRulesBlock(
          current.exists ? current.text : undefined,
          block,
        );
        return {
          path,
          state: !current.exists
            ? block
              ? 'missing'
              : 'nothing'
            : next === current.text
              ? 'same'
              : 'outdated',
          ...(current.exists ? { digest: current.digest } : {}),
        };
      }),
    };
  }

  // Puts the rules into the file, replacing only Harness's own block.
  // Refused if the rules or the file changed since you were shown them.
  writeRulesFile(
    projectId: ProjectId,
    command: WriteRulesFileCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const folder = this.rulesFolder(projection);
      const { block, rulesDigest, count } = this.rulesBlock(projection);
      if (command.rulesDigest !== rulesDigest) {
        throw new ProjectCommandError(
          'file_changed',
          'The rules changed since you looked. Check them again, then save.',
        );
      }
      const current = this.readTextAt(folder, command.path);
      if (
        (current.exists ? current.digest : undefined) !== command.fileDigest
      ) {
        throw new ProjectCommandError(
          'file_changed',
          `${command.path} changed since you looked. Check it again, then save.`,
        );
      }
      const next = applyRulesBlock(
        current.exists ? current.text : undefined,
        block,
      );
      if (next === undefined || (current.exists && next === current.text)) {
        throw new ProjectCommandError(
          'invalid_command',
          `${command.path} already has these rules.`,
        );
      }
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'rules.file_written',
        {
          path: command.path,
          digest: digestOf(next),
          created: !current.exists,
          count,
        },
        { source: 'user' },
      );
      try {
        writeBriefFileAt(folder, command.path, next);
      } catch (error) {
        throw new ProjectCommandError(
          'folder_not_allowed',
          error instanceof BriefFileError
            ? error.message
            : `${command.path} could not be written.`,
        );
      }
      return batch.commit();
    });
  }

  private rulesFolder(projection: ProjectProjection): string {
    const folder = projection.project.repository?.path;
    if (!folder) {
      throw new ProjectCommandError(
        'folder_required',
        'Attach a folder to this project before saving rules into it.',
      );
    }
    return folder;
  }

  private rulesBlock(projection: ProjectProjection) {
    const rules = activeRules(projection.rules).map((rule) => rule.text);
    const block = rules.length ? renderRulesBlock(rules) : undefined;
    return {
      block,
      count: rules.length,
      rulesDigest: digestOf(block ?? ''),
    };
  }

  private readTextAt(folder: string, path: string) {
    try {
      return readFolderText(folder, path);
    } catch (error) {
      throw new ProjectCommandError(
        'folder_not_allowed',
        error instanceof BriefFileError
          ? error.message
          : `${path} could not be read.`,
      );
    }
  }

  private readFileAt(folder: string, path: string) {
    try {
      return readBriefFile(folder, path);
    } catch (error) {
      throw new ProjectCommandError(
        'folder_not_allowed',
        error instanceof BriefFileError
          ? error.message
          : `${path} could not be read.`,
      );
    }
  }

  updateBriefField(
    projectId: ProjectId,
    command: BriefFieldCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      this.assertSequence(
        'Brief',
        projection.brief.lastSequence,
        command.expectedSequence,
      );
      const field = projection.brief.fields[command.fieldId];
      const to =
        command.action === 'skip'
          ? 'skipped'
          : command.action === 'correct'
            ? 'corrected'
            : 'confirmed';
      const value =
        command.action === 'skip' ? undefined : (command.value ?? field.value);
      if (to !== 'skipped' && !value) {
        throw new ProjectCommandError(
          'invalid_command',
          'Give the field a value to confirm or correct it.',
        );
      }
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      batch.emit(
        'brief.field_updated',
        {
          fieldId: command.fieldId,
          to,
          ...(value ? { value } : {}),
          source: 'user',
        },
        { source: 'user' },
      );
      return batch.commit();
    });
  }

  decideProposal(
    projectId: ProjectId,
    proposalId: string,
    command: ProposalDecisionCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const proposal = projection.proposals[proposalId];
      if (!proposal) {
        throw new ProjectCommandError('not_found', 'Proposal was not found.');
      }
      if (proposal.state !== 'open') {
        throw new ProjectCommandError(
          'already_decided',
          `This proposal was already ${proposal.state}.`,
        );
      }
      this.assertSequence(
        'Proposal',
        proposal.lastSequence,
        command.expectedSequence,
      );
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      const thread = projection.threads[proposal.threadId]!;
      batch.emit(
        'proposal.decided',
        {
          proposalId: proposal.id,
          from: 'open',
          to: command.decision,
          ...(command.note ? { note: command.note } : {}),
        },
        { threadId: thread.id, source: 'user' },
      );
      if (command.decision !== 'approved') {
        batch.post(
          thread,
          coordinatorAuthor,
          command.decision === 'denied'
            ? `Understood — ${proposal.title.toLowerCase()} will not happen. Tell me what to change, or ask for something else.`
            : `Set aside: ${proposal.title.toLowerCase()}. It stays in history; ask again whenever you like.`,
          'chat',
          { proposalId: proposal.id },
        );
        return batch.commit();
      }
      const suffix = safe(command.commandId);
      switch (proposal.kind) {
        case 'plan':
          if (command.handTo === 'outside' && !projection.project.repository) {
            throw new ProjectCommandError(
              'folder_required',
              'Attach a folder to this project before handing work to another tool.',
            );
          }
          this.disperse(
            batch,
            projectId,
            suffix,
            projection.plans[proposal.payload.planId]!,
            proposal.id,
            command.handTo === 'outside'
              ? { client: OUTSIDE_TOOL_PENDING }
              : undefined,
          );
          break;
        case 'record_request': {
          const requestId = BriefRequestIdSchema.parse(`request_${suffix}`);
          batch.emit('brief.request_recorded', {
            request: {
              id: requestId,
              text: proposal.payload.text,
              category: proposal.payload.category,
              proposalId: proposal.id,
              ...(proposal.messageId ? { messageId: proposal.messageId } : {}),
              recordedAtSequence: batch.nextSequence(),
            },
          });
          batch.created('briefRequests', requestId);
          batch.post(
            thread,
            coordinatorAuthor,
            'Recorded in the Overview.',
            'chat',
            {
              proposalId: proposal.id,
            },
          );
          break;
        }
        case 'change_task_scope': {
          const task = projection.tasks[proposal.payload.taskId]!;
          batch.emit(
            'task.scope_changed',
            {
              taskId: task.id,
              proposalId: proposal.id,
              scope: proposal.payload.scope,
            },
            { taskId: task.id, source: 'user' },
          );
          batch.post(
            batch.current.threads[
              batch.current.agents[task.agentId]!.threadId
            ]!,
            coordinatorAuthor,
            `Scope for "${task.title}" is now ${proposal.payload.scope.join(', ')}.`,
            'chat',
            { taskId: task.id, proposalId: proposal.id },
          );
          break;
        }
        case 'set_method':
          this.applyMethodDefinition(
            batch,
            proposal.payload.catalogId,
            proposal.payload.catalogVersion,
            proposal.id,
          );
          break;
      }
      return batch.commit();
    });
  }

  // --- Per-agent advancement, asks, handoffs -------------------------------

  advanceAgent(
    projectId: ProjectId,
    agentId: AgentId,
    command: { commandId: string; expectedSequence: number },
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const agent = projection.agents[agentId];
      if (!agent)
        throw new ProjectCommandError('not_found', 'Agent was not found.');
      this.assertSequence(
        'Agent',
        agent.lastSequence,
        command.expectedSequence,
      );
      const outside = agent.currentTaskId
        ? projection.tasks[agent.currentTaskId]?.outside
        : undefined;
      if (outside) {
        throw new ProjectCommandError(
          'invalid_transition',
          `${outside.client} is doing this task and reports back on its own; there is no step to take here.`,
        );
      }
      if (this.isLive) {
        throw new ProjectCommandError(
          'invalid_transition',
          `${agent.name} runs on Claude and works on its own; there is no step to take by hand.`,
        );
      }
      const step = nextAgentStep(projection, agent);
      if (!step.ok)
        throw new ProjectCommandError('invalid_transition', step.reason);
      const task = projection.tasks[agent.currentTaskId!]!;
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      const suffix = safe(command.commandId);
      let count = 0;
      for (const intent of step.intents) {
        count += 1;
        this.materializeStep(
          batch,
          projectId,
          agent,
          task,
          intent,
          `${suffix}_${count}`,
        );
      }
      if (batch.current.tasks[task.id]?.state === 'done') {
        this.handOff(batch, task.id);
      }
      return batch.commit();
    });
  }

  private materializeStep(
    batch: ProjectBatch,
    projectId: ProjectId,
    agent: Agent,
    task: AgentTask,
    intent: AgentStepIntent,
    suffix: string,
    adapter: Adapter = SIMULATED_CONVERSATION_ADAPTER,
  ) {
    const thread = batch.current.threads[agent.threadId]!;
    const meta = {
      agentId: agent.id,
      taskId: task.id,
      source: 'agent' as const,
      adapter,
    };
    switch (intent.kind) {
      case 'say': {
        // Model output can run long; the message body has a hard limit.
        const body =
          intent.body.length > MESSAGE_BODY_MAX_LENGTH
            ? `${intent.body.slice(0, MESSAGE_BODY_MAX_LENGTH - 1)}…`
            : intent.body;
        batch.post(thread, agentAuthor(agent, adapter), body, 'chat', {
          taskId: task.id,
        });
        return;
      }
      case 'output': {
        const outputId = OutputIdSchema.parse(`output_${suffix}`);
        batch.emit(
          'output.produced',
          {
            output: {
              id: outputId,
              projectId,
              agentId: agent.id,
              taskId: task.id,
              kind: intent.outputKind,
              title: intent.title,
              digest: intent.digest,
              ...(intent.location ? { location: intent.location } : {}),
              ...(intent.diff ? { diff: intent.diff.slice(0, 20_000) } : {}),
              producedAtSequence: batch.nextSequence(),
            },
          },
          meta,
        );
        batch.created('outputs', outputId);
        return;
      }
      case 'check_pass':
      case 'check_fail': {
        const checkId = CheckIdSchema.parse(`check_${suffix}`);
        batch.emit(
          'check.started',
          {
            check: {
              id: checkId,
              projectId,
              agentId: agent.id,
              taskId: task.id,
              name: intent.name,
              command: intent.command,
              state: 'running',
              ...(intent.kind === 'check_pass' && intent.retryOf
                ? { retryOf: intent.retryOf }
                : {}),
              startedAtSequence: batch.nextSequence(),
            },
          },
          meta,
        );
        batch.emit(
          'check.finished',
          {
            checkId,
            from: 'running',
            to: intent.kind === 'check_pass' ? 'passed' : 'failed',
            summary: intent.summary,
          },
          meta,
        );
        batch.created('checks', checkId);
        return;
      }
      case 'ask': {
        const askId = AskIdSchema.parse(`ask_${suffix}`);
        batch.emit(
          'ask.opened',
          {
            ask: {
              id: askId,
              projectId,
              agentId: agent.id,
              taskId: task.id,
              action: intent.action,
              reason: intent.reason,
              scope: intent.scope,
              consequences: intent.consequences,
              state: 'open',
              openedAtSequence: batch.nextSequence(),
            },
          },
          meta,
        );
        batch.emit(
          'task.state_changed',
          {
            taskId: task.id,
            from: 'working',
            to: 'needs_you',
            reason: intent.reason,
          },
          meta,
        );
        batch.created('asks', askId);
        batch.post(
          thread,
          agentAuthor(agent, adapter),
          `Needs you: ${intent.action}. ${intent.reason} Would write to ${intent.scope}.`,
          'chat',
          { taskId: task.id, askId },
        );
        return;
      }
      case 'activity': {
        const activityId = ActivityIdSchema.parse(`activity_${suffix}`);
        batch.emit(
          'task.tool_used',
          {
            activity: {
              id: activityId,
              projectId,
              agentId: agent.id,
              taskId: task.id,
              tool: intent.tool,
              target: intent.target.slice(0, 300),
              ...(intent.summary
                ? { summary: intent.summary.slice(0, 300) }
                : {}),
              atSequence: batch.nextSequence(),
            },
          },
          meta,
        );
        batch.created('activities', activityId);
        return;
      }
      case 'usage': {
        // Nothing to say about a turn that used nothing.
        if (intent.inputTokens === 0 && intent.outputTokens === 0) return;
        batch.emit(
          'task.usage_reported',
          {
            taskId: task.id,
            agentId: agent.id,
            modelId: intent.modelId.slice(0, 120),
            provider: intent.provider,
            inputTokens: Math.max(0, Math.round(intent.inputTokens)),
            outputTokens: Math.max(0, Math.round(intent.outputTokens)),
            ...(intent.cachedInputTokens
              ? {
                  cachedInputTokens: Math.min(
                    Math.max(0, Math.round(intent.inputTokens)),
                    Math.max(0, Math.round(intent.cachedInputTokens)),
                  ),
                }
              : {}),
          },
          meta,
        );
        this.stopAtLimit(batch, agent, batch.current.tasks[task.id]!);
        return;
      }
      case 'finish':
      case 'fail':
        batch.emit(
          'task.state_changed',
          {
            taskId: task.id,
            from: 'working',
            to: intent.kind === 'finish' ? 'done' : 'failed',
            reason: intent.reason,
          },
          meta,
        );
        if (intent.kind === 'finish') {
          this.proposeRules(batch, agent, task, intent.reason);
        }
        // Live agents end with a result that the pane should show. The
        // simulator's scripted agents narrate their own endings already.
        if (
          adapter.mode === 'live' &&
          !(intent.kind === 'finish' && intent.alreadySaid)
        ) {
          const body =
            intent.kind === 'finish'
              ? intent.reason
              : `Failed: ${intent.reason}`;
          batch.post(
            thread,
            intent.kind === 'finish'
              ? agentAuthor(agent, adapter)
              : systemAuthor,
            body.length > MESSAGE_BODY_MAX_LENGTH
              ? `${body.slice(0, MESSAGE_BODY_MAX_LENGTH - 1)}…`
              : body,
            'chat',
            { taskId: task.id },
          );
        }
        return;
    }
  }

  // A finished task satisfies every waiting task that depends on it. When
  // all of a task's inputs are in, it starts and its agent is told.
  private handOff(batch: ProjectBatch, finishedTaskId: AgentTask['id']) {
    const finished = batch.current.tasks[finishedTaskId]!;
    const output = Object.values(batch.current.outputs)
      .filter((candidate) => candidate.taskId === finishedTaskId)
      .sort((a, b) => b.producedAtSequence - a.producedAtSequence)[0];
    if (!output) return;
    for (const downstream of Object.values(batch.current.tasks)) {
      if (
        downstream.state !== 'waiting' ||
        !downstream.dependsOn.includes(finishedTaskId)
      )
        continue;
      if (downstream.inputsSatisfied.includes(finishedTaskId)) continue;
      batch.emit(
        'task.input_satisfied',
        {
          taskId: downstream.id,
          upstreamTaskId: finishedTaskId,
          outputId: output.id,
        },
        {
          taskId: downstream.id,
          source: 'coordinator',
          adapter: SIMULATED_CONVERSATION_ADAPTER,
        },
      );
      const updated = batch.current.tasks[downstream.id]!;
      const agent = batch.current.agents[updated.agentId]!;
      const thread = batch.current.threads[agent.threadId]!;
      const finishedAgent = batch.current.agents[finished.agentId]!;
      if (
        updated.dependsOn.every((id) => updated.inputsSatisfied.includes(id))
      ) {
        batch.emit(
          'task.state_changed',
          {
            taskId: updated.id,
            from: 'waiting',
            to: 'working',
            reason: `Received ${output.title} from ${finishedAgent.name}.`,
          },
          {
            taskId: updated.id,
            source: 'coordinator',
            adapter: SIMULATED_CONVERSATION_ADAPTER,
          },
        );
        batch.post(
          thread,
          agentAuthor(agent),
          `Received ${output.title} from ${finishedAgent.name}. Starting "${updated.title}".`,
          'chat',
          { taskId: updated.id, fromThreadId: finishedAgent.threadId },
        );
      } else {
        batch.post(
          thread,
          agentAuthor(agent),
          `Received ${output.title} from ${finishedAgent.name}. Still waiting on other inputs.`,
          'chat',
          { taskId: updated.id, fromThreadId: finishedAgent.threadId },
        );
      }
    }
  }

  decideAsk(
    projectId: ProjectId,
    agentId: AgentId,
    askId: string,
    command: AskDecisionCommand,
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const agent = projection.agents[agentId];
      if (!agent)
        throw new ProjectCommandError('not_found', 'Agent was not found.');
      const ask = projection.asks[askId];
      if (!ask || ask.agentId !== agentId) {
        throw new ProjectCommandError('not_found', 'Ask was not found.');
      }
      if (ask.state !== 'open') {
        throw new ProjectCommandError(
          'ask_not_open',
          `This ask was already ${ask.state}.`,
        );
      }
      this.assertSequence(
        'Agent',
        agent.lastSequence,
        command.expectedSequence,
      );
      const task = projection.tasks[ask.taskId]!;
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      const meta = { agentId, taskId: task.id, source: 'user' as const };
      const approved = command.decision === 'approved';
      // "Don't ask again for this command": a project rule from now on.
      if (approved && command.trust === 'command') {
        const rule = ask.action === 'Run Bash' && commandRuleFor(ask.scope);
        if (!rule) {
          throw new ProjectCommandError(
            'invalid_transition',
            'This command cannot be made a rule. Approve it once instead.',
          );
        }
        if (!(projection.project.commandRules ?? []).includes(rule)) {
          batch.emit(
            'project.command_rule_added',
            { rule },
            { source: 'user' },
          );
        }
      }
      // "Accept edits from now on": the project stops asking for edits.
      if (
        approved &&
        command.trust === 'edits' &&
        projectTrust(projection.project) !== 'commands'
      ) {
        batch.emit(
          'project.trust_changed',
          { trust: 'commands' },
          { source: 'user' },
        );
      }
      batch.emit(
        'ask.decided',
        {
          askId: ask.id,
          from: 'open',
          to: command.decision,
          ...(command.note ? { note: command.note } : {}),
          ...(approved && command.trust === 'task' ? { trust: 'task' } : {}),
        },
        meta,
      );
      const thread = projection.threads[agent.threadId]!;
      if (command.decision === 'approved') {
        batch.emit(
          'task.state_changed',
          {
            taskId: task.id,
            from: 'needs_you',
            to: 'working',
            reason: `Approved: ${ask.action}.`,
          },
          meta,
        );
        if (!this.isLive) {
          batch.post(
            thread,
            agentAuthor(agent),
            `Thanks — going ahead with: ${ask.action.toLowerCase()}.`,
            'chat',
            { taskId: task.id, askId: ask.id },
          );
        }
      } else if (this.isLive && this.liveRuns.has(task.id)) {
        // A live agent hears the denial, and the note if any, and carries
        // on another way, as in Claude Code. Stop ends the task.
        batch.emit(
          'task.state_changed',
          {
            taskId: task.id,
            from: 'needs_you',
            to: 'working',
            reason: `Denied: ${ask.action}.`,
          },
          meta,
        );
        batch.post(
          thread,
          systemAuthor,
          command.note
            ? `You said no to ${ask.scope}. ${agent.name} was told: "${command.note}"`
            : `You said no to ${ask.scope}. ${agent.name} will try another way.`,
          'chat',
          { taskId: task.id, askId: ask.id },
        );
      } else {
        batch.emit(
          'task.state_changed',
          {
            taskId: task.id,
            from: 'needs_you',
            to: 'failed',
            reason: `Denied: ${ask.action}.`,
          },
          meta,
        );
        batch.post(
          thread,
          this.isLive ? systemAuthor : agentAuthor(agent),
          this.isLive
            ? `Denied: ${ask.action.toLowerCase()}. The agent was stopped and "${task.title}" is marked failed.`
            : `Understood. Without that write I can't finish "${task.title}", so I've marked it failed. Start me again with a different approach whenever you like.`,
          'chat',
          { taskId: task.id, askId: ask.id },
        );
      }
      return batch.commit();
    });
  }

  stopAgent(
    projectId: ProjectId,
    agentId: AgentId,
    command: { commandId: string; expectedSequence: number },
  ): CommandResponse {
    return this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const agent = projection.agents[agentId];
      if (!agent) {
        throw new ProjectCommandError('not_found', 'Agent was not found.');
      }
      this.assertSequence(
        'Agent',
        agent.lastSequence,
        command.expectedSequence,
      );
      const task = agent.currentTaskId
        ? projection.tasks[agent.currentTaskId]
        : undefined;
      if (!task || !['waiting', 'working', 'needs_you'].includes(task.state)) {
        throw new ProjectCommandError(
          'invalid_transition',
          `${agent.name} has nothing in progress to stop.`,
        );
      }
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      for (const ask of Object.values(projection.asks)) {
        if (ask.taskId === task.id && ask.state === 'open') {
          batch.emit(
            'ask.decided',
            {
              askId: ask.id,
              from: 'open',
              to: 'closed',
              note: 'Closed because the task was stopped.',
            },
            { taskId: task.id, agentId, source: 'user' },
          );
        }
      }
      batch.emit(
        'task.state_changed',
        {
          taskId: task.id,
          from: task.state,
          to: 'stopped',
          reason: 'Stopped by you.',
        },
        { taskId: task.id, agentId, source: 'user' },
      );
      batch.post(
        projection.threads[agent.threadId]!,
        agentAuthor(agent),
        `Stopped "${task.title}". What I produced so far is kept.`,
        'chat',
        { taskId: task.id },
      );
      return batch.commit();
    });
  }

  // The demo project exists only when the service is started with the
  // flag. It is created once and then behaves like any user project.
  // --- Outside agent tools (the MCP server) -------------------------------

  // Gives an outside agent tool its next task. When no plan has been
  // handed out yet, the open plan is approved and handed to the tool (the
  // person asked for this in the tool). A task the tool already took and
  // has not reported is given again, so a tool that lost track can resume.
  async takeOutsideTask(
    projectId: ProjectId,
    command: TakeTaskCommand,
  ): Promise<OutsideTake> {
    const before = this.requireProjection(projectId);
    const folder = before.project.repository?.path;
    if (!folder) {
      throw new ProjectCommandError(
        'folder_required',
        'Attach a folder to this project in Harness before handing work to another tool.',
      );
    }
    const replay = this.store.getReceipt(command.commandId);
    if (replay) {
      if (replay.projectId !== projectId) {
        throw new ProjectCommandError(
          'project_mismatch',
          `Command ${command.commandId} belongs to another project.`,
        );
      }
      const taken = this.store
        .listEvents(projectId, replay.receipt.firstSequence - 1)
        .find(
          (event) =>
            event.type === 'task.taken' &&
            event.sequence <= replay.receipt.lastSequence,
        );
      const taskId =
        taken?.type === 'task.taken' ? taken.payload.taskId : undefined;
      const task = taskId ? before.tasks[taskId] : undefined;
      if (task) return this.outsideOffer(before, task, 'taken');
    }
    const open = (task: AgentTask) =>
      task.outside && ['waiting', 'working', 'needs_you'].includes(task.state);
    const ordered = Object.values(before.tasks)
      .filter(open)
      .sort((a, b) => a.createdAtSequence - b.createdAtSequence);
    const mine = ordered.find(
      (task) =>
        task.outside?.takenAt &&
        task.state === 'working' &&
        ownsOutsideTask(task.outside, command),
    );
    if (mine) return this.outsideOffer(before, mine, 'continuing');

    // One task works in the folder at a time.
    const holderId = this.folderHolder(before);
    const holder = holderId ? before.tasks[holderId] : undefined;
    if (holder) {
      const who = holder.outside?.takenAt
        ? holder.outside.client
        : (before.agents[holder.agentId]?.name ?? 'Another agent');
      return {
        status: 'waiting',
        message: `${who} is working in this folder on "${holder.title}". Only one task works in a folder at a time; call next_task again when it finishes.`,
      };
    }

    const ready = ordered.find(
      (task) => task.state === 'working' && !task.outside?.takenAt,
    );
    // A plan starts only when the person approves it in Harness; a tool
    // must not approve its own work.
    const unapproved = ready ? undefined : this.livePlan(before);
    if (unapproved) {
      return {
        status: 'needs_approval',
        message: `Plan v${unapproved.version} is waiting for approval. Ask the person to open Harness and choose "Hand to Claude Code or Codex" on the plan, then call next_task again.`,
      };
    }
    if (!ready) {
      if (ordered.length) {
        const first = ordered[0]!;
        const blocking = first.dependsOn
          .map((id) => before.tasks[id])
          .filter((task) => task && task.state !== 'done')
          .map((task) => `"${task!.title}"`);
        return {
          status: 'waiting',
          message: first.outside?.takenAt
            ? `"${first.title}" is with ${first.outside.client} and is ${first.state.replace('_', ' ')}. Nothing else is ready.`
            : `Nothing is ready yet. "${first.title}" waits on ${blocking.join(', ') || 'earlier work'}.`,
        };
      }
      const assignedInApp = Object.values(before.tasks).some(
        (task) =>
          !task.outside &&
          ['waiting', 'working', 'needs_you'].includes(task.state),
      );
      return {
        status: assignedInApp ? 'assigned_in_app' : 'no_plan',
        message: assignedInApp
          ? "The current plan is being done by Harness's own agents. Draft a new plan to hand work to this tool."
          : 'There is no plan to work from. Ask for one with draft_plan first.',
      };
    }
    const baseCommit = await headCommit(folder);
    let takenId: AgentTask['id'] | undefined;
    this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      const next = Object.values(batch.current.tasks)
        .filter(
          (task) =>
            task.outside && task.state === 'working' && !task.outside.takenAt,
        )
        .sort((a, b) => a.createdAtSequence - b.createdAtSequence)[0];
      if (!next) {
        throw new ProjectCommandError(
          'invalid_transition',
          'Another window took the last ready task first. Call next_task again.',
        );
      }
      const agent = batch.current.agents[next.agentId]!;
      batch.emit(
        'task.taken',
        {
          taskId: next.id,
          client: command.client,
          ...(command.session ? { session: command.session } : {}),
          ...(baseCommit ? { baseCommit } : {}),
        },
        {
          agentId: agent.id,
          taskId: next.id,
          source: 'agent',
          adapter: OUTSIDE_ADAPTER,
        },
      );
      batch.post(
        batch.current.threads[agent.threadId]!,
        agentAuthor(agent, OUTSIDE_ADAPTER),
        `${command.client} took this task.`,
        'chat',
        { taskId: next.id },
      );
      takenId = next.id;
      return batch.commit();
    });
    if (folder) await this.snapshotTask(projectId, takenId!, 'before', folder);
    const after = this.requireProjection(projectId);
    return this.outsideOffer(after, after.tasks[takenId!]!, 'taken');
  }

  private outsideOffer(
    projection: ProjectProjection,
    task: AgentTask,
    status: 'taken' | 'continuing',
  ): OutsideTake {
    const context = catchUp(projection, task);
    return {
      status,
      message:
        status === 'continuing'
          ? `You already have "${task.title}". Finish it and report it before taking another.`
          : `Took "${task.title}".`,
      task: {
        id: task.id,
        title: task.title,
        objective: task.objective,
        requiredChecks: [...task.requiredChecks],
        state: task.state,
      },
      brief: outsideBrief(task, {
        projectName: projection.project.name,
        folder: projection.project.repository?.path ?? '',
        ...context,
        rules: activeRules(projection.rules).map((rule) => rule.text),
      }),
    };
  }

  // An outside tool says it finished (or could not). What it says is
  // recorded as its report; what git shows changed is recorded beside it,
  // file by file, for Review. Done still needs every required check
  // reported as passing, the same rule harness agents follow.
  async reportOutsideTask(
    projectId: ProjectId,
    taskId: string,
    command: ReportTaskCommand,
  ): Promise<OutsideReport> {
    const before = this.requireProjection(projectId);
    const task = before.tasks[taskId as AgentTask['id']];
    if (!task || !task.outside) {
      throw new ProjectCommandError(
        'not_found',
        `No task ${taskId} was handed to an outside tool in this project.`,
      );
    }
    const replayed = this.store.getReceipt(command.commandId);
    if (!replayed && task.state !== 'working') {
      throw new ProjectCommandError(
        'invalid_transition',
        task.state === 'stopped' || task.state === 'failed'
          ? `"${task.title}" was ${task.state} in Harness${task.endReason ? `: ${task.endReason}` : ''}. Stop working on it.`
          : `"${task.title}" is ${task.state.replace('_', ' ')}; there is nothing to report.`,
      );
    }
    if (!replayed && !task.outside.takenAt) {
      throw new ProjectCommandError(
        'invalid_transition',
        `"${task.title}" has not been taken yet. Call next_task first.`,
      );
    }
    if (!replayed && !ownsOutsideTask(task.outside, command)) {
      throw new ProjectCommandError(
        'invalid_transition',
        `"${task.title}" was taken by another ${task.outside.client} window. Report it from that window, or stop it in Harness to release it.`,
      );
    }
    const folder = before.project.repository?.path;
    const changes = folder
      ? await changesSince(folder, task.outside.baseCommit)
      : ({ available: false, reason: 'The project has no folder.' } as const);
    const client = command.client;
    let comparison = '';
    this.run(command.commandId, projectId, () => {
      const projection = this.requireProjection(projectId);
      const current = projection.tasks[task.id]!;
      const agent = projection.agents[current.agentId]!;
      if (current.state !== 'working') {
        throw new ProjectCommandError(
          'invalid_transition',
          `"${current.title}" is ${current.state.replace('_', ' ')}; the report was not recorded.`,
        );
      }
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        projection,
      );
      const suffix = safe(command.commandId);
      let count = 0;
      const step = (intent: AgentStepIntent) => {
        count += 1;
        this.materializeStep(
          batch,
          projectId,
          batch.current.agents[agent.id]!,
          batch.current.tasks[task.id]!,
          intent,
          `${suffix}_${count}`,
          OUTSIDE_ADAPTER,
        );
      };
      comparison = compareWithGit(client, changes, command.filesChanged);
      step({ kind: 'say', body: `${client}: ${command.summary}` });
      for (const check of command.checks) {
        const summary =
          check.output.trim() || (check.passed ? 'Passed.' : 'Failed.');
        step({
          kind: check.passed ? 'check_pass' : 'check_fail',
          name: check.name,
          command: check.command,
          summary: summary.slice(0, 600),
        });
      }
      if (changes.available) {
        for (const file of changes.files) {
          const { added, removed } = diffCounts(file.diff);
          step({
            kind: 'output',
            outputKind: 'diff',
            title: file.path.slice(0, 200),
            digest: `${file.status} · +${added} −${removed}`,
            location: file.path,
            ...(file.diff ? { diff: file.diff } : {}),
          });
        }
      }
      step({
        kind: 'output',
        outputKind: 'report',
        title: `Report from ${client}`,
        digest: command.summary.slice(0, 600),
      });
      step({ kind: 'say', body: comparison });
      const finish: AgentStepIntent =
        command.outcome === 'done'
          ? {
              kind: 'finish',
              reason: command.summary.slice(0, 300),
              // The summary was posted first, in the tool's name.
              alreadySaid: true,
            }
          : { kind: 'fail', reason: command.summary.slice(0, 300) };
      step(this.guardFinish(batch, batch.current.tasks[task.id]!, finish));
      if (batch.current.tasks[task.id]?.state === 'done') {
        this.handOff(batch, task.id);
      }
      return batch.commit();
    });
    if (folder) await this.snapshotTask(projectId, task.id, 'after', folder);
    const after = this.requireProjection(projectId).tasks[task.id]!;
    const done = after.state === 'done';
    return {
      state: after.state,
      message: done
        ? `Recorded "${after.title}" as done. ${comparison}`.trim()
        : `Recorded "${after.title}" as ${after.state}: ${after.endReason ?? command.summary}. ${comparison}`.trim(),
      comparison,
    };
  }

  // --- Undo ------------------------------------------------------------------

  // Puts the files a task changed back as they were before it ran. Files
  // changed again since, or also changed by another agent working at the
  // same time, are left alone and listed with the reason.
  async undoTask(
    projectId: ProjectId,
    taskId: string,
    command: UndoTaskCommand,
  ): Promise<{ response: CommandResponse; result: UndoResult }> {
    const projection = this.requireProjection(projectId);
    const task = projection.tasks[taskId as AgentTask['id']];
    if (!task) {
      throw new ProjectCommandError(
        'not_found',
        `No task ${taskId} in this project.`,
      );
    }
    const replayed = this.store.getReceipt(command.commandId);
    let undone: Awaited<ReturnType<Snapshots['undo']>> | undefined;
    if (!replayed) {
      const reason = this.undoBlocked(projection, task);
      if (reason) throw new ProjectCommandError('invalid_transition', reason);
      try {
        undone = await this.snapshots!.undo(
          projectId,
          projection.project.repository!.path,
          task.snapshots!.before!.tree,
          task.snapshots!.after!.tree,
          {
            ...(command.paths ? { only: command.paths } : {}),
            skip: this.changedByOthers(projection, task),
          },
        );
      } catch (error) {
        throw new ProjectCommandError(
          'invalid_command',
          `Could not undo "${task.title}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const message = undone ? undoMessage(task.title, undone) : '';
    const response = this.run(command.commandId, projectId, () => {
      const current = this.requireProjection(projectId);
      const agent = current.agents[task.agentId]!;
      const batch = new ProjectBatch(
        this.store,
        projectId,
        command.commandId,
        this.now(),
        current,
      );
      batch.emit(
        'task.undone',
        {
          taskId: task.id,
          files: undone!.files,
          skipped: undone!.skipped,
          tree: undone!.tree,
        },
        { taskId: task.id, agentId: agent.id, source: 'user' },
      );
      batch.post(
        current.threads[agent.threadId]!,
        systemAuthor,
        message,
        'chat',
        { taskId: task.id },
      );
      return batch.commit();
    });
    return {
      response,
      result: {
        files: undone?.files ?? [],
        skipped: undone?.skipped ?? [],
        message:
          message || `"${task.title}" was already undone with this request.`,
      },
    };
  }

  // A task's reads, searches and outputs (with their line diffs), from the
  // live project while it has them and from the log once compacted.
  taskDetail(projectId: ProjectId, taskId: string): TaskDetail {
    const projection = this.requireProjection(projectId);
    const task = projection.tasks[taskId as AgentTask['id']];
    if (!task) {
      throw new ProjectCommandError(
        'not_found',
        `No task ${taskId} in this project.`,
      );
    }
    if (!task.compacted) {
      const mine = <T extends { taskId: string }>(
        items: Record<string, T>,
        at: (item: T) => number,
      ) =>
        Object.values(items)
          .filter((item) => item.taskId === task.id)
          .sort((a, b) => at(a) - at(b));
      return {
        activities: mine(projection.activities, (item) => item.atSequence),
        outputs: mine(projection.outputs, (item) => item.producedAtSequence),
        checks: mine(projection.checks, (item) => item.startedAtSequence),
      };
    }
    const activities: TaskDetail['activities'] = [];
    const outputs: TaskDetail['outputs'] = [];
    const checks = new Map<string, TaskDetail['checks'][number]>();
    for (const event of this.store.listTaskDetailEvents(projectId, task.id, {
      from: task.createdAtSequence,
      to: task.compacted.atSequence,
    })) {
      if (event.type === 'task.tool_used') {
        activities.push(event.payload.activity);
      } else if (event.type === 'output.produced') {
        outputs.push(event.payload.output);
      } else if (event.type === 'check.started') {
        checks.set(event.payload.check.id, event.payload.check);
      } else if (event.type === 'check.finished') {
        const check = checks.get(event.payload.checkId);
        if (check)
          checks.set(check.id, {
            ...check,
            state: event.payload.to,
            summary: event.payload.summary,
            finishedAtSequence: event.sequence,
          });
      }
    }
    return { activities, outputs, checks: [...checks.values()] };
  }

  // What Undo would do now, without doing it.
  async previewUndo(
    projectId: ProjectId,
    taskId: string,
  ): Promise<{ files: UndoneFile[]; skipped: UndoSkipped[] }> {
    const projection = this.requireProjection(projectId);
    const task = projection.tasks[taskId as AgentTask['id']];
    if (!task) {
      throw new ProjectCommandError(
        'not_found',
        `No task ${taskId} in this project.`,
      );
    }
    const reason = this.undoBlocked(projection, task);
    if (reason) throw new ProjectCommandError('invalid_transition', reason);
    try {
      const { files, skipped } = await this.snapshots!.undo(
        projectId,
        projection.project.repository!.path,
        task.snapshots!.before!.tree,
        task.snapshots!.after!.tree,
        { skip: this.changedByOthers(projection, task), dryRun: true },
      );
      return { files, skipped };
    } catch (error) {
      throw new ProjectCommandError(
        'invalid_command',
        `Could not check "${task.title}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // Why a task cannot be undone right now, in words; undefined if it can.
  private undoBlocked(
    projection: ProjectProjection,
    task: AgentTask,
  ): string | undefined {
    if (!projection.project.repository) {
      return 'This project has no folder, so there is nothing to undo.';
    }
    if (task.state === 'working' || task.state === 'needs_you') {
      return `"${task.title}" is still running. Stop it first, then undo.`;
    }
    if (!this.snapshots || !task.snapshots?.before) {
      return `No snapshot was taken before "${task.title}" ran, so Harness cannot tell what to put back.`;
    }
    if (!task.snapshots.after) {
      return `"${task.title}" did not finish cleanly (the harness may have restarted), so Harness cannot tell which changes were its own.`;
    }
    return undefined;
  }

  // Files another task recorded changing while this one ran: undoing them
  // here could throw away that task's work.
  private changedByOthers(
    projection: ProjectProjection,
    task: AgentTask,
  ): Map<string, string> {
    const from = task.snapshots!.before!.atSequence;
    const to = task.snapshots!.after!.atSequence;
    const skip = new Map<string, string>();
    for (const output of Object.values(projection.outputs)) {
      if (
        output.taskId === task.id ||
        output.kind !== 'diff' ||
        !output.location ||
        output.producedAtSequence < from ||
        output.producedAtSequence > to
      )
        continue;
      const other = projection.agents[output.agentId]?.name ?? 'another agent';
      skip.set(
        output.location,
        `${other} also changed it while this task ran; undo that task instead.`,
      );
    }
    return skip;
  }

  ensureDemoProject(): ProjectProjection {
    const projectId = ProjectIdSchema.parse('project_harness-demo');
    const existing = this.store.getProjection(projectId);
    if (existing) return existing;
    const commandId = 'demo-project-seed';
    this.materializeProject(
      projectId,
      commandId,
      'Account preferences loop',
      'demo',
    );
    const projection = this.requireProjection(projectId);
    const batch = new ProjectBatch(
      this.store,
      projectId,
      `${commandId}-agents`,
      this.now(),
      projection,
    );
    this.addAgent(batch, projectId, 'harness-demo_interface', {
      name: 'Interface systems',
      category: 'interface',
    });
    this.addAgent(batch, projectId, 'harness-demo_service', {
      name: 'Backend orchestration',
      category: 'orchestration',
    });
    return batch.commit().projection;
  }
}

export const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};

function fileKind(path: string): ProjectFile['kind'] {
  const extension = extname(path).toLowerCase();
  if (IMAGE_EXTENSIONS[extension]) return 'image';
  if (['.md', '.markdown', '.mdx'].includes(extension)) return 'markdown';
  if (['.html', '.htm'].includes(extension)) return 'html';
  if (
    [
      '.ts',
      '.tsx',
      '.js',
      '.jsx',
      '.mjs',
      '.cjs',
      '.json',
      '.css',
      '.scss',
      '.py',
      '.rb',
      '.go',
      '.rs',
      '.java',
      '.kt',
      '.swift',
      '.c',
      '.h',
      '.cpp',
      '.cs',
      '.php',
      '.sh',
      '.yml',
      '.yaml',
      '.toml',
      '.sql',
      '.xml',
      '.svg',
    ].includes(extension)
  )
    return 'code';
  return 'text';
}

// Reducer rejections surface as command errors with the closest code.
function translateDomainError(error: unknown): unknown {
  if (error instanceof ProjectCommandError) return error;
  if (error instanceof ProjectionError) {
    const code: CommandErrorCode =
      error.code === 'agent_busy'
        ? 'agent_busy'
        : error.code === 'thread_closed'
          ? 'thread_closed'
          : error.code === 'plan_superseded'
            ? 'plan_superseded'
            : error.code === 'missing_entity'
              ? 'not_found'
              : 'invalid_command';
    return new ProjectCommandError(code, error.message);
  }
  if (error instanceof TransitionError) {
    return new ProjectCommandError('invalid_transition', error.message);
  }
  return error;
}

const listed = (paths: readonly string[]) =>
  paths.length <= 4
    ? paths.join(', ')
    : `${paths.slice(0, 4).join(', ')} and ${paths.length - 4} more`;

export function undoMessage(
  title: string,
  undone: { files: readonly UndoneFile[]; skipped: readonly UndoSkipped[] },
): string {
  const restored = undone.files.filter((file) => file.action === 'restored');
  const removed = undone.files.filter((file) => file.action === 'removed');
  const parts: string[] = [];
  if (restored.length) {
    parts.push(`put back ${listed(restored.map((file) => file.path))}`);
  }
  if (removed.length) {
    parts.push(
      `removed ${listed(removed.map((file) => file.path))}, which it had created`,
    );
  }
  const head = parts.length
    ? `Undid "${title}": ${parts.join('; ')}.`
    : `Nothing from "${title}" was undone.`;
  const skipped = undone.skipped.map((item) => `${item.path} — ${item.reason}`);
  return skipped.length
    ? `${head}\nLeft as is:\n${skipped.map((line) => `- ${line}`).join('\n')}`
    : head;
}

// Who a handed-over task waits for until a tool takes it; the taking
// tool's own name replaces it.
const OUTSIDE_TOOL_PENDING = 'Claude Code or Codex';

// Whether a take or report comes from the window that took the task. A
// task taken with a session belongs to that session only; one taken by
// an older MCP server without sessions, to any window of the same tool.
function ownsOutsideTask(
  outside: NonNullable<AgentTask['outside']>,
  from: { readonly client: string; readonly session?: string | undefined },
): boolean {
  if (outside.session) return outside.session === from.session;
  return outside.client === from.client;
}
