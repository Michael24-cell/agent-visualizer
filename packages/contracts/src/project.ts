import { z } from 'zod';
import { CapabilityCategorySchema } from './experience.js';
import { ProjectIdSchema, TaskIdSchema } from './ids.js';
import {
  ActivityIdSchema,
  AgentIdSchema,
  AskIdSchema,
  BriefRequestIdSchema,
  CheckIdSchema,
  MessageIdSchema,
  MethodIdSchema,
  MethodSnapshotIdSchema,
  OutputIdSchema,
  PlanIdSchema,
  ProposalIdSchema,
  ThreadIdSchema,
} from './project-ids.js';

// A sequence number in the project's event stream. Entities record the
// sequence of the last event that touched them so commands can target one
// entity's sequence instead of the whole project's.
const SequenceSchema = z.number().int().positive();

// ---------------------------------------------------------------------------
// Project
// ---------------------------------------------------------------------------

export const ProjectOriginSchema = z.enum(['user', 'demo']);

// A folder on this machine the project's agents work in. Attached after
// the fact or at creation; absent for projects that are only a conversation.
export const RepositoryRefSchema = z.strictObject({
  path: z.string().min(1),
  name: z.string().min(1),
  branch: z.string().min(1).optional(),
  attachedAt: z.iso.datetime(),
});

// How much a project asks before agents act: every time, once per task
// (the first approval covers the rest), or only for shell commands.
export const TrustPolicySchema = z.enum(['ask', 'task', 'commands']);

export const TRUST_POLICIES: Readonly<
  Record<z.infer<typeof TrustPolicySchema>, { label: string; note: string }>
> = {
  ask: {
    label: 'Ask before edits',
    note: 'Reads and searches go ahead. File changes and commands wait for you, unless a rule allows the command.',
  },
  commands: {
    label: 'Accept edits',
    note: 'File changes go ahead. Commands still wait for you, unless a rule allows them.',
  },
  task: {
    label: 'Ask once per task',
    note: 'The first approval in a task covers the rest of it.',
  },
};

export const CommandRuleSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\n;&|<>`$]+$/);

// How much the Planner asks before it plans. Quick: only what blocks safe
// progress, the rest assumed and shown. Guided (the default): one question
// at a time for the Overview. Deep: every Overview question, settled before
// any plan.
export const PlanningDepthSchema = z.enum(['quick', 'guided', 'deep']);
export type PlanningDepth = z.infer<typeof PlanningDepthSchema>;

export const PLANNING_DEPTHS: Record<
  PlanningDepth,
  { label: string; note: string }
> = {
  quick: {
    label: 'Quick start',
    note: 'Skips the setup questions and plans from the goal. Assumptions show in the Overview.',
  },
  guided: {
    label: 'Guided',
    note: 'One question at a time until the Overview has a goal, scope and finish line.',
  },
  deep: {
    label: 'Deep planning',
    note: 'Every Overview question, constraints and checks included, before any plan.',
  },
};

export const SPEND_LIMIT_MAX_USD = 1_000;
export const SpendLimitUsdSchema = z
  .number()
  .positive()
  .max(SPEND_LIMIT_MAX_USD);

export const ProjectSchema = z.strictObject({
  id: ProjectIdSchema,
  name: z.string().min(1).max(120),
  origin: ProjectOriginSchema,
  createdAt: z.iso.datetime(),
  repository: RepositoryRefSchema.optional(),
  // Absent on projects recorded before the setting existed: 'ask'.
  trust: TrustPolicySchema.optional(),
  // Absent on projects recorded before the setting existed: 'guided'.
  planningDepth: PlanningDepthSchema.optional(),
  // Set while the project is archived: kept, but out of the main list.
  archivedAt: z.iso.datetime().optional(),
  // A task that reaches this much at list price is stopped. Absent: no
  // limit. Only priced models count; plan and local work has no price.
  spendLimit: z.strictObject({ perTaskUsd: SpendLimitUsdSchema }).optional(),
  // Commands that run without asking, by prefix ("npm test" covers
  // "npm test -- --run a"). Added from an ask with "don't ask again".
  commandRules: z.array(CommandRuleSchema).max(200).optional(),
});

// ---------------------------------------------------------------------------
// Brief
// ---------------------------------------------------------------------------

export const BriefFieldIdSchema = z.enum([
  'goal',
  'scope',
  'constraints',
  'doneMeans',
  'checks',
  'audience',
]);

export const BRIEF_REQUIRED_FIELDS: readonly z.infer<
  typeof BriefFieldIdSchema
>[] = ['goal', 'scope', 'doneMeans'];

export const BriefFieldStateSchema = z.enum([
  'missing',
  'inferred',
  'confirmed',
  'skipped',
  'corrected',
]);

export const BriefFieldSchema = z.strictObject({
  state: BriefFieldStateSchema,
  value: z.string().min(1).optional(),
  source: z.enum(['user', 'coordinator']).optional(),
  messageId: MessageIdSchema.optional(),
  updatedAtSequence: SequenceSchema.optional(),
});

export const BriefRequestCategorySchema = z.enum([
  'scope',
  'permission',
  'dependency',
  'other',
]);

export const BriefRequestSchema = z.strictObject({
  id: BriefRequestIdSchema,
  text: z.string().min(1),
  category: BriefRequestCategorySchema,
  proposalId: ProposalIdSchema,
  messageId: MessageIdSchema.optional(),
  recordedAtSequence: SequenceSchema,
});

// Where the Overview is saved in the project's folder: a Markdown file,
// relative to the folder, never inside .git and never climbing out of it.
export const BRIEF_FILE_DEFAULT = 'OVERVIEW.md';
export const BriefFilePathSchema = z
  .string()
  .trim()
  .min(4)
  .max(200)
  .regex(/^(?:[\w.-]+\/)*[\w.-]+\.md$/i, 'Use a relative path ending in .md.')
  .refine(
    (path) =>
      !path.split('/').some((part) => part === '..' || part === '.') &&
      !/^\.git(\/|$)/i.test(path),
    'Keep the file inside the folder and outside .git.',
  );

export const BriefSchema = z.strictObject({
  version: z.number().int().nonnegative(),
  fields: z.record(BriefFieldIdSchema, BriefFieldSchema),
  requests: z.array(BriefRequestSchema),
  // The last time you saved the Overview into the folder: where, and the
  // digest of exactly what was written.
  file: z
    .strictObject({
      path: BriefFilePathSchema,
      digest: z.string().min(1),
      writtenAtSequence: SequenceSchema,
    })
    .optional(),
  lastSequence: SequenceSchema,
});

// ---------------------------------------------------------------------------
// Method (optional, reusable)
// ---------------------------------------------------------------------------

export const ModelTierSchema = z.enum(['light', 'standard', 'deep']);

export const ToolPolicySchema = z.enum(['full', 'basic', 'docs']);

export const TOOL_POLICIES: Readonly<
  Record<z.infer<typeof ToolPolicySchema>, { label: string; note: string }>
> = {
  full: {
    label: 'All tools',
    note: 'Read, search, run commands, edit and write files.',
  },
  basic: {
    label: 'Whole-file writes',
    note: 'Like all tools, but files are rewritten whole (safer for small models).',
  },
  docs: {
    label: 'Documents only',
    note: 'Read and search; write only .md and .txt files; no shell.',
  },
};

// The model an agent runs on. Tiers are what plans and Methods ask for;
// the model is what the user picks, defaulting from the tier.
export const AgentModelSchema = z.enum(['opus', 'sonnet', 'haiku']);

// Where one agent runs, when it differs from the app's choice: Claude
// Code on the Claude plan, Codex on the ChatGPT plan, Harness's own agent
// on the ChatGPT plan, or the configured open model.
export const AgentEngineSchema = z.enum([
  'claude',
  'codex',
  'chatgpt',
  'openai',
]);

export const AGENT_ENGINES: Readonly<
  Record<z.infer<typeof AgentEngineSchema>, { label: string }>
> = {
  claude: { label: 'Claude' },
  codex: { label: 'Codex' },
  chatgpt: { label: 'ChatGPT' },
  openai: { label: 'Open model' },
};

export const AGENT_MODELS: Readonly<
  Record<
    z.infer<typeof AgentModelSchema>,
    { readonly label: string; readonly modelId: string; readonly note: string }
  >
> = {
  opus: {
    label: 'Opus',
    modelId: 'claude-opus-5',
    note: 'Deepest reasoning, highest cost',
  },
  sonnet: {
    label: 'Sonnet',
    modelId: 'claude-sonnet-5',
    note: 'Balanced; the default',
  },
  haiku: {
    label: 'Haiku',
    modelId: 'claude-haiku-4-5-20251001',
    note: 'Fastest and cheapest',
  },
};

export const DEFAULT_AGENT_MODEL: z.infer<typeof AgentModelSchema> = 'sonnet';

export function modelForTier(
  tier: z.infer<typeof ModelTierSchema> | undefined,
): z.infer<typeof AgentModelSchema> {
  switch (tier) {
    case 'light':
      return 'haiku';
    case 'deep':
      return 'opus';
    default:
      return DEFAULT_AGENT_MODEL;
  }
}

export const MethodSectionIdSchema = z.enum([
  'hardRules',
  'preferences',
  'promptGuidance',
  'skills',
  'outputExpectations',
  'checks',
  'scopeRestrictions',
]);

export const METHOD_SECTION_TITLES: Readonly<
  Record<z.infer<typeof MethodSectionIdSchema>, string>
> = {
  hardRules: 'Hard rules',
  preferences: 'Preferences',
  promptGuidance: 'Guidance',
  skills: 'Skills',
  outputExpectations: 'Output expectations',
  checks: 'Checks',
  scopeRestrictions: 'Scope restrictions',
};

export const MethodDefinitionSchema = z.strictObject({
  id: MethodIdSchema,
  version: z.string().min(1),
  title: z.string().min(1),
  purpose: z.string().min(1),
  whenToUse: z.string().min(1),
  hardRules: z.array(z.string().min(1)),
  preferences: z.array(z.string().min(1)),
  promptGuidance: z.array(z.string().min(1)),
  skills: z.array(z.string().min(1)),
  outputExpectations: z.array(z.string().min(1)),
  checks: z.array(z.string().min(1)),
  scopeRestrictions: z.array(z.string().min(1)),
  agentDefaults: z
    .strictObject({
      modelTier: ModelTierSchema.optional(),
      // Which tools a live agent gets under this Method: everything,
      // whole-file writes only, or documents only (no code, no shell).
      tools: ToolPolicySchema.optional(),
    })
    .optional(),
});

export const MethodOverrideSchema = z.strictObject({
  sectionId: MethodSectionIdSchema,
  value: z.array(z.string().min(1)),
  // Absent on overrides recorded before edits carried a source.
  source: z.enum(['user', 'coordinator', 'agent']).optional(),
  recordedAtSequence: SequenceSchema,
});

// The project's current method: the immutable catalog definition plus an
// append-only list of project-local overrides. `null` means default behavior.
export const ProjectMethodSchema = z.strictObject({
  definition: MethodDefinitionSchema,
  overrides: z.array(MethodOverrideSchema),
  version: z.number().int().positive(),
  lastSequence: SequenceSchema,
});

// The exact method in force when a task was assigned. Never changes.
export const MethodSnapshotSchema = z.strictObject({
  id: MethodSnapshotIdSchema,
  taskId: TaskIdSchema,
  resolved: MethodDefinitionSchema,
  methodVersion: z.number().int().positive(),
  pinnedAtSequence: SequenceSchema,
});

// ---------------------------------------------------------------------------
// Threads and messages
// ---------------------------------------------------------------------------

export const ThreadKindSchema = z.enum(['coordinator', 'agent']);
export const ThreadStateSchema = z.enum(['open', 'closed']);

export const ThreadSchema = z.strictObject({
  id: ThreadIdSchema,
  projectId: ProjectIdSchema,
  kind: ThreadKindSchema,
  agentId: AgentIdSchema.optional(),
  state: ThreadStateSchema,
  messageCount: z.number().int().nonnegative(),
  lastSequence: SequenceSchema,
});

export const MessageAuthorRoleSchema = z.enum([
  'user',
  'coordinator',
  'agent',
  'system',
]);

export const AdapterProvenanceSchema = z.strictObject({
  id: z.string().min(1),
  version: z.string().min(1),
  mode: z.enum(['simulated', 'live']),
});

export const MessageAuthorSchema = z.strictObject({
  role: MessageAuthorRoleSchema,
  source: z.enum(['client', 'simulated_adapter', 'live_adapter', 'service']),
  agentId: AgentIdSchema.optional(),
  adapter: AdapterProvenanceSchema.optional(),
});

// What the sender meant. `chat` never creates or changes work; `start_work`
// is the only message intent that may create a task on an agent.
export const MessageIntentSchema = z.enum([
  'chat',
  'start_work',
  'intake_answer',
  'request_work',
]);

export const MESSAGE_BODY_MAX_LENGTH = 4_000;

export const MessageBodySchema = z
  .string()
  .trim()
  .min(1)
  .max(MESSAGE_BODY_MAX_LENGTH);

// What a message points at: a Plan or Method line, a range of a file, an
// element in a preview, or an earlier message. Carried beside the words
// so the log shows what you meant and agents receive it as context.
export const MessageContextSchema = z.strictObject({
  kind: z.enum(['plan', 'method', 'file', 'element', 'message']),
  // How the chip reads: "Plan · Features" or "src/app.ts:12-18".
  label: z.string().min(1).max(120),
  // The text itself, capped; what the agent is shown.
  detail: z.string().min(1).max(4_000).optional(),
  sectionId: z.string().min(1).max(60).optional(),
  // Which line of that section, when one line was pointed at.
  line: z.number().int().nonnegative().optional(),
  path: z.string().min(1).max(1_000).optional(),
  from: z.number().int().positive().optional(),
  to: z.number().int().positive().optional(),
  selector: z.string().min(1).max(300).optional(),
  messageId: MessageIdSchema.optional(),
});

export const MESSAGE_CONTEXT_MAX = 6;

export const MessageSchema = z.strictObject({
  id: MessageIdSchema,
  projectId: ProjectIdSchema,
  threadId: ThreadIdSchema,
  author: MessageAuthorSchema,
  intent: MessageIntentSchema,
  body: MessageBodySchema,
  // What the message pointed at, in the order it was attached.
  context: z.array(MessageContextSchema).max(MESSAGE_CONTEXT_MAX).optional(),
  refs: z
    .strictObject({
      taskId: TaskIdSchema.optional(),
      proposalId: ProposalIdSchema.optional(),
      askId: AskIdSchema.optional(),
      checkId: CheckIdSchema.optional(),
      outputId: OutputIdSchema.optional(),
      fromThreadId: ThreadIdSchema.optional(),
    })
    .optional(),
  postedAt: z.iso.datetime(),
  sequence: SequenceSchema,
});

// ---------------------------------------------------------------------------
// The plan document: what the project should become, in sections. Written
// by you directly or through the coordinator; the task plan below is the
// work derived from it.
// ---------------------------------------------------------------------------

export const PlanSectionIdSchema = z.enum([
  'overview',
  'features',
  'ui',
  'visual',
  'data',
  'risks',
]);

export const PLAN_SECTIONS: Readonly<
  Record<
    z.infer<typeof PlanSectionIdSchema>,
    { readonly title: string; readonly hint: string }
  >
> = {
  overview: { title: 'Overview', hint: 'What this is and who it is for.' },
  features: { title: 'Features', hint: 'What it must do, one line each.' },
  ui: { title: 'UI', hint: 'Screens, flows, and interactions.' },
  visual: { title: 'Visual', hint: 'Look, tone, typography, colour.' },
  data: { title: 'Data', hint: 'What is stored, where, and how it moves.' },
  risks: { title: 'Risks', hint: 'What could go wrong or is undecided.' },
};

// ---------------------------------------------------------------------------
// Agents, tasks, and current work
// ---------------------------------------------------------------------------

// The state of one task. An agent's work state mirrors its current task.
// Who serves a model, for pricing. Local models have no per-token price.
export const UsageProviderSchema = z.enum([
  'anthropic',
  'openai',
  'groq',
  'local',
  // Requests that count against a signed-in ChatGPT plan, not per token.
  'chatgpt',
]);

// Tokens at list price: cache reads and writes count as input, because the
// question is what the work used, not what a discount made it cost.
export const TokenTotalsSchema = z.strictObject({
  provider: UsageProviderSchema,
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  // Model turns that reported usage.
  turns: z.number().int().nonnegative(),
});

export const AgentTaskStateSchema = z.enum([
  'waiting',
  'working',
  'needs_you',
  'done',
  'stopped',
  'failed',
]);

export const AgentWorkStateSchema = z.enum([
  'idle',
  ...AgentTaskStateSchema.options,
]);

export const AgentSchema = z.strictObject({
  id: AgentIdSchema,
  projectId: ProjectIdSchema,
  threadId: ThreadIdSchema,
  name: z.string().min(1).max(80),
  category: CapabilityCategorySchema,
  profileId: z.string().min(1).optional(),
  modelTier: ModelTierSchema.optional(),
  // Optional so agents recorded before models were chosen still replay;
  // read it through agentModel().
  model: AgentModelSchema.optional(),
  // For OpenAI-compatible runtimes: the endpoint's model id this agent
  // uses, when different from the configured default.
  endpointModel: z.string().min(1).max(120).optional(),
  // Where this agent runs. Absent: wherever the app runs agents.
  engine: AgentEngineSchema.optional(),
  work: AgentWorkStateSchema,
  currentTaskId: TaskIdSchema.optional(),
  taskIds: z.array(TaskIdSchema),
  createdAtSequence: SequenceSchema,
  lastSequence: SequenceSchema,
});

export const SnapshotTreeSchema = z
  .string()
  .regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);

export const FolderSnapshotSchema = z.strictObject({
  tree: SnapshotTreeSchema,
  atSequence: SequenceSchema,
});

export const UndoneFileSchema = z.strictObject({
  path: z.string().min(1).max(500),
  // restored: put back as it was; removed: the task had created it.
  action: z.enum(['restored', 'removed']),
});

export const UndoSkippedSchema = z.strictObject({
  path: z.string().min(1).max(500),
  reason: z.string().min(1).max(300),
});

export const AgentTaskSchema = z
  .strictObject({
    id: TaskIdSchema,
    projectId: ProjectIdSchema,
    agentId: AgentIdSchema,
    // When the task came from a plan, which row of that plan it is. Rows are
    // immutable, so (planId, planTaskIndex) is the stable link.
    planId: PlanIdSchema.optional(),
    planTaskIndex: z.number().int().nonnegative().optional(),
    title: z.string().min(1).max(200),
    objective: z.string().min(1),
    category: CapabilityCategorySchema,
    whySeparate: z.string().min(1).optional(),
    whyThisAgent: z.string().min(1).optional(),
    skills: z.array(z.string().min(1)),
    scope: z.array(z.string().min(1)),
    // Every approved scope proposal applied to this task, in order. A proposal
    // id appears here at most once.
    scopeHistory: z.array(
      z.strictObject({
        proposalId: ProposalIdSchema,
        scope: z.array(z.string().min(1)).min(1),
        appliedAtSequence: SequenceSchema,
      }),
    ),
    dependsOn: z.array(TaskIdSchema),
    inputsSatisfied: z.array(TaskIdSchema),
    expectedOutputs: z.array(z.string().min(1)),
    requiredChecks: z.array(z.string().min(1)),
    modelTier: ModelTierSchema.optional(),
    // Which Plan document sections this task implements.
    sections: z.array(PlanSectionIdSchema).optional(),
    state: AgentTaskStateSchema,
    // When work on it began (first move to working), for elapsed time.
    startedAt: z.iso.datetime().optional(),
    // Tokens the task used, summed per model id across every run of it.
    usage: z.record(z.string().min(1).max(120), TokenTotalsSchema).optional(),
    // Set when an approval was given for the rest of the task: later
    // permission requests run without asking and are logged as activity.
    trusted: z.boolean().optional(),
    // Done by an agent tool outside the harness (Claude Code, Codex…)
    // through the MCP server: the harness starts no run for it, and the
    // tool reports back. takenAt is when the tool picked it up; baseCommit
    // is HEAD then, so the reported diff covers commits made since.
    outside: z
      .strictObject({
        client: z.string().min(1).max(80),
        takenAt: z.iso.datetime().optional(),
        // The MCP session (one window of the tool) that took it.
        session: z.string().min(8).max(100).optional(),
        baseCommit: z
          .string()
          .regex(/^[0-9a-f]{7,40}$/)
          .optional(),
      })
      .optional(),
    // The folder as it was before and after this task ran, as trees in
    // the harness's own snapshot store (never the folder's git), so the
    // task can be undone. atSequence brackets the task's window.
    snapshots: z
      .strictObject({
        before: FolderSnapshotSchema.optional(),
        after: FolderSnapshotSchema.optional(),
      })
      .optional(),
    // What Undo put back, accumulated if Undo ran more than once.
    undone: z
      .strictObject({
        at: z.iso.datetime(),
        files: z.array(UndoneFileSchema),
      })
      .optional(),
    // Set once a finished task's step-by-step detail has left the live
    // project. Every check run and file change stays (so counts, Map and
    // Undo are unchanged), without line diffs or the summaries of earlier
    // check runs; reads and searches leave. The log keeps all of it, read
    // on demand. The counts say what left. `outputs` is always 0 now; it
    // stays so projections saved by the first version still load.
    compacted: z
      .strictObject({
        activities: z.number().int().nonnegative(),
        diffs: z.number().int().nonnegative(),
        checks: z.number().int().nonnegative(),
        outputs: z.number().int().nonnegative(),
        atSequence: SequenceSchema,
      })
      .optional(),
    methodSnapshotId: MethodSnapshotIdSchema.optional(),
    originMessageId: MessageIdSchema.optional(),
    createdAtSequence: SequenceSchema,
    endedAtSequence: SequenceSchema.optional(),
    endReason: z.string().min(1).optional(),
  })
  .refine(
    (task) =>
      (task.planId === undefined) === (task.planTaskIndex === undefined),
    { message: 'planId and planTaskIndex go together.' },
  );

export const AskStateSchema = z.enum(['open', 'approved', 'denied', 'closed']);

export const AskSchema = z.strictObject({
  id: AskIdSchema,
  projectId: ProjectIdSchema,
  agentId: AgentIdSchema,
  taskId: TaskIdSchema,
  action: z.string().min(1),
  reason: z.string().min(1),
  scope: z.string().min(1),
  consequences: z.string().min(1),
  state: AskStateSchema,
  openedAtSequence: SequenceSchema,
  decidedAtSequence: SequenceSchema.optional(),
  note: z.string().min(1).optional(),
});

export const CheckStateSchema = z.enum([
  'running',
  'passed',
  'failed',
  'stopped',
]);

export const CheckSchema = z.strictObject({
  id: CheckIdSchema,
  projectId: ProjectIdSchema,
  agentId: AgentIdSchema,
  taskId: TaskIdSchema,
  name: z.string().min(1),
  command: z.string().min(1).optional(),
  state: CheckStateSchema,
  summary: z.string().min(1).optional(),
  retryOf: CheckIdSchema.optional(),
  startedAtSequence: SequenceSchema,
  finishedAtSequence: SequenceSchema.optional(),
});

// One tool use worth showing in the conversation but not worth an
// entity of its own: reads, searches, listings. Commands become checks
// and file changes become outputs.
export const ActivityToolSchema = z.enum([
  'Read',
  'Grep',
  'Glob',
  'Plan',
  'Method',
  'Other',
]);

export const ActivitySchema = z.strictObject({
  id: ActivityIdSchema,
  projectId: ProjectIdSchema,
  agentId: AgentIdSchema,
  taskId: TaskIdSchema,
  tool: ActivityToolSchema,
  target: z.string().min(1).max(300),
  summary: z.string().min(1).max(300).optional(),
  atSequence: SequenceSchema,
});

export const OutputKindSchema = z.enum([
  'contract',
  'report',
  'patch',
  'diff',
  'note',
  'other',
]);

export const OutputSchema = z.strictObject({
  id: OutputIdSchema,
  projectId: ProjectIdSchema,
  agentId: AgentIdSchema,
  taskId: TaskIdSchema,
  kind: OutputKindSchema,
  title: z.string().min(1),
  digest: z.string().min(1),
  location: z.string().min(1).optional(),
  // What changed, as a small line diff, when the runtime can tell.
  diff: z.string().min(1).max(20_000).optional(),
  // Found by comparing the folder before and after the task, not reported
  // by the agent (a change made through a shell command, say). Recorded
  // once the task has ended.
  found: z.literal(true).optional(),
  producedAtSequence: SequenceSchema,
});

export const DocumentEditSourceSchema = z.enum([
  'user',
  'coordinator',
  'agent',
]);

export const PlanSectionSchema = z.strictObject({
  lines: z.array(z.string().min(1).max(500)),
  source: DocumentEditSourceSchema,
  updatedAtSequence: SequenceSchema,
});

export const PlanDocumentSchema = z.strictObject({
  sections: z.partialRecord(PlanSectionIdSchema, PlanSectionSchema),
  lastSequence: SequenceSchema,
});

// ---------------------------------------------------------------------------
// Plans and proposals
// ---------------------------------------------------------------------------

// One proposed task. Carries everything the plan view needs to explain the
// recommendation; `dependsOn` indexes into the same plan's task list.
export const PlanTaskSchema = z.strictObject({
  title: z.string().min(1).max(200),
  objective: z.string().min(1),
  agentName: z.string().min(1).max(80),
  category: CapabilityCategorySchema,
  whySeparate: z.string().min(1),
  whyThisAgent: z.string().min(1),
  skills: z.array(z.string().min(1)),
  scope: z.array(z.string().min(1)),
  dependsOn: z.array(z.number().int().nonnegative()),
  expectedOutputs: z.array(z.string().min(1)),
  requiredChecks: z.array(z.string().min(1)),
  modelTier: ModelTierSchema.optional(),
  // Which Plan document sections this task implements.
  sections: z.array(PlanSectionIdSchema).optional(),
});

export const PlanSchema = z
  .strictObject({
    id: PlanIdSchema,
    projectId: ProjectIdSchema,
    version: z.number().int().positive(),
    // The request this plan answers, kept so a revision can re-derive it.
    request: z.string().min(1),
    tasks: z.array(PlanTaskSchema).min(1),
    whyThisMany: z.string().min(1),
    proposalId: ProposalIdSchema.optional(),
    supersedesPlanId: PlanIdSchema.optional(),
    supersededByPlanId: PlanIdSchema.optional(),
    recordedAtSequence: SequenceSchema,
    assignedAtSequence: SequenceSchema.optional(),
  })
  .refine(
    (plan) =>
      plan.tasks.every((task, index) =>
        task.dependsOn.every(
          (dependency) => dependency < index && dependency !== index,
        ),
      ),
    { message: 'Plan tasks may only depend on earlier tasks in the plan.' },
  );

export const ProposalStateSchema = z.enum([
  'open',
  'approved',
  'denied',
  'dismissed',
  'superseded',
]);

export const ProposalEffectKindSchema = z.enum([
  'create_agents',
  'assign_tasks',
  'pin_method',
  'append_brief_request',
  'change_task_scope',
]);

const ProposalBaseShape = {
  id: ProposalIdSchema,
  projectId: ProjectIdSchema,
  threadId: ThreadIdSchema,
  title: z.string().min(1),
  summary: z.string().min(1),
  state: ProposalStateSchema,
  consequences: z.strictObject({
    effects: z.array(
      z.strictObject({
        kind: ProposalEffectKindSchema,
        description: z.string().min(1),
      }),
    ),
    reversible: z.boolean(),
    touchesRepository: z.literal(false),
  }),
  messageId: MessageIdSchema.optional(),
  openedAtSequence: SequenceSchema,
  decidedAtSequence: SequenceSchema.optional(),
  lastSequence: SequenceSchema,
};

export const ProposalSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...ProposalBaseShape,
    kind: z.literal('plan'),
    payload: z.strictObject({ planId: PlanIdSchema }),
  }),
  z.strictObject({
    ...ProposalBaseShape,
    kind: z.literal('set_method'),
    payload: z.strictObject({
      catalogId: MethodIdSchema,
      catalogVersion: z.string().min(1),
    }),
  }),
  z.strictObject({
    ...ProposalBaseShape,
    kind: z.literal('record_request'),
    payload: z.strictObject({
      text: z.string().min(1),
      category: BriefRequestCategorySchema,
      keywordsMatched: z.array(z.string().min(1)),
    }),
  }),
  z.strictObject({
    ...ProposalBaseShape,
    kind: z.literal('change_task_scope'),
    payload: z.strictObject({
      taskId: TaskIdSchema,
      scope: z.array(z.string().min(1)).min(1),
    }),
  }),
]);

export type Project = z.infer<typeof ProjectSchema>;
export type RepositoryRef = z.infer<typeof RepositoryRefSchema>;
export type ProjectOrigin = z.infer<typeof ProjectOriginSchema>;
export type Brief = z.infer<typeof BriefSchema>;
export type BriefField = z.infer<typeof BriefFieldSchema>;
export type BriefFieldId = z.infer<typeof BriefFieldIdSchema>;
export type BriefFieldState = z.infer<typeof BriefFieldStateSchema>;
export type BriefRequest = z.infer<typeof BriefRequestSchema>;
export type ModelTier = z.infer<typeof ModelTierSchema>;
export type Activity = z.infer<typeof ActivitySchema>;
export type MessageContext = z.infer<typeof MessageContextSchema>;

// The context block an agent is shown before the user's words.
export function renderMessageContext(
  context: readonly MessageContext[] | undefined,
): string {
  if (!context?.length) return '';
  return context
    .map((item) => {
      const head =
        item.kind === 'element'
          ? `Element picked in a preview — ${item.label}. Find where it is defined and change it there.`
          : `${item.label}:`;
      return item.detail ? `${head}\n${item.detail}` : head;
    })
    .join('\n\n');
}
export type TrustPolicy = z.infer<typeof TrustPolicySchema>;
export type ToolPolicy = z.infer<typeof ToolPolicySchema>;

export function projectTrust(project: {
  trust?: TrustPolicy | undefined;
}): TrustPolicy {
  return project.trust ?? 'ask';
}
export type ActivityTool = z.infer<typeof ActivityToolSchema>;
export type PlanSectionId = z.infer<typeof PlanSectionIdSchema>;
export type PlanSection = z.infer<typeof PlanSectionSchema>;
export type PlanDocument = z.infer<typeof PlanDocumentSchema>;
export type DocumentEditSource = z.infer<typeof DocumentEditSourceSchema>;
export type AgentModel = z.infer<typeof AgentModelSchema>;
export type AgentEngine = z.infer<typeof AgentEngineSchema>;

export function agentModel(agent: {
  model?: AgentModel | undefined;
}): AgentModel {
  return agent.model ?? DEFAULT_AGENT_MODEL;
}
export type MethodDefinition = z.infer<typeof MethodDefinitionSchema>;
export type MethodSectionId = z.infer<typeof MethodSectionIdSchema>;
export type ProjectMethod = z.infer<typeof ProjectMethodSchema>;
export type MethodSnapshot = z.infer<typeof MethodSnapshotSchema>;
export type Thread = z.infer<typeof ThreadSchema>;
export type ThreadKind = z.infer<typeof ThreadKindSchema>;
export type ThreadState = z.infer<typeof ThreadStateSchema>;
export type Message = z.infer<typeof MessageSchema>;
export type MessageAuthor = z.infer<typeof MessageAuthorSchema>;
export type MessageIntent = z.infer<typeof MessageIntentSchema>;
export type Agent = z.infer<typeof AgentSchema>;
export type AgentWorkState = z.infer<typeof AgentWorkStateSchema>;
export type AgentTask = z.infer<typeof AgentTaskSchema>;
export type UndoneFile = z.infer<typeof UndoneFileSchema>;
export type UndoSkipped = z.infer<typeof UndoSkippedSchema>;
export type AgentTaskState = z.infer<typeof AgentTaskStateSchema>;
export type Ask = z.infer<typeof AskSchema>;
export type AskState = z.infer<typeof AskStateSchema>;
export type Check = z.infer<typeof CheckSchema>;
export type CheckState = z.infer<typeof CheckStateSchema>;
export type Output = z.infer<typeof OutputSchema>;
export type Plan = z.infer<typeof PlanSchema>;
export type PlanTask = z.infer<typeof PlanTaskSchema>;
export type Proposal = z.infer<typeof ProposalSchema>;
export type ProposalKind = Proposal['kind'];
export type ProposalState = z.infer<typeof ProposalStateSchema>;
