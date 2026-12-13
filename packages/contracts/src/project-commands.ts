import { z } from 'zod';
import { CadenceSchema } from './schedule.js';
import { RuleTextSchema, RulesFileTargetSchema } from './rules.js';
import { TaskIdSchema } from './ids.js';
import { CapabilityCategorySchema } from './experience.js';
import { ProjectEventSchema } from './project-events.js';
import {
  AgentIdSchema,
  BriefRequestIdSchema,
  CommandIdSchema,
  MethodIdSchema,
  ThreadIdSchema,
} from './project-ids.js';
import {
  ProjectProjectionSchema,
  ProjectSummarySchema,
} from './project-projection.js';
import {
  ActivitySchema,
  AgentModelSchema,
  AgentEngineSchema,
  BriefFieldIdSchema,
  BriefFilePathSchema,
  BRIEF_FILE_DEFAULT,
  CheckSchema,
  MESSAGE_CONTEXT_MAX,
  MessageBodySchema,
  MessageContextSchema,
  MessageSchema,
  MethodSectionIdSchema,
  OutputSchema,
  PlanSectionIdSchema,
  ProjectSchema,
  SpendLimitUsdSchema,
  TrustPolicySchema,
  CommandRuleSchema,
  UndoSkippedSchema,
  UndoneFileSchema,
} from './project.js';

// Every mutating command carries a client-generated commandId (for
// idempotent retries) and the last sequence the client saw for the entity it
// targets. Which entity that is depends on the command; see each schema.
const CommandBaseShape = {
  commandId: CommandIdSchema,
  expectedSequence: z.number().int().positive(),
};

export const CreateProjectCommandSchema = z.strictObject({
  commandId: CommandIdSchema,
  name: z.string().trim().min(1).max(120),
  // Absolute folder path to attach at creation.
  repositoryPath: z.string().trim().min(1).optional(),
});

// Targets the project; expectedSequence is the project's lastSequence.
export const AttachRepositoryCommandSchema = z.strictObject({
  ...CommandBaseShape,
  path: z.string().trim().min(1),
});

// The service's own view of folders it may attach, for the folder picker.
export const FolderEntrySchema = z.strictObject({
  name: z.string().min(1),
  path: z.string().min(1),
  isRepository: z.boolean(),
});

export const FolderListingSchema = z.strictObject({
  path: z.string().min(1),
  parent: z.string().min(1).optional(),
  entries: z.array(FolderEntrySchema),
});

// Targets the project; expectedSequence is the project's lastSequence.
export const CreateAgentCommandSchema = z.strictObject({
  ...CommandBaseShape,
  name: z.string().trim().min(1).max(80),
  category: CapabilityCategorySchema,
  model: AgentModelSchema.optional(),
});

// Targets the project; expectedSequence is the project's lastSequence.
export const SetTrustCommandSchema = z.strictObject({
  ...CommandBaseShape,
  trust: TrustPolicySchema,
});

// Targets the project; expectedSequence is the project's lastSequence.
export const RemoveCommandRuleCommandSchema = z.strictObject({
  ...CommandBaseShape,
  rule: CommandRuleSchema,
});

// Targets the project; expectedSequence is the project's lastSequence.
export const RenameProjectCommandSchema = z.strictObject({
  ...CommandBaseShape,
  name: z.string().trim().min(1).max(120),
});

// Targets the project. Archiving keeps everything; it only leaves the list.
export const ArchiveProjectCommandSchema = z.strictObject({
  ...CommandBaseShape,
  archived: z.boolean(),
});

// A new, empty folder inside `parent`, which must be under the allowed root.
// An agent tool outside the harness, through the MCP server. client is
// its name as shown in panes ("Claude Code").
const OutsideClientSchema = z.string().trim().min(1).max(80);
// One MCP server process, so one window of the tool: a task belongs to
// the session that took it, not to every window of that tool.
const OutsideSessionSchema = z.string().trim().min(8).max(100);

export const TakeTaskCommandSchema = z.strictObject({
  commandId: CommandIdSchema,
  client: OutsideClientSchema,
  session: OutsideSessionSchema.optional(),
});

export const OUTSIDE_CHECKS_MAX = 20;

export const ReportTaskCommandSchema = z.strictObject({
  commandId: CommandIdSchema,
  client: OutsideClientSchema,
  session: OutsideSessionSchema.optional(),
  outcome: z.enum(['done', 'failed']),
  summary: z.string().trim().min(1).max(4_000),
  checks: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(80),
        command: z.string().trim().min(1).max(500),
        passed: z.boolean(),
        output: z.string().max(4_000).default(''),
      }),
    )
    .max(OUTSIDE_CHECKS_MAX)
    .default([]),
  // What the tool says it changed; compared with what git shows.
  filesChanged: z.array(z.string().trim().min(1).max(500)).max(500).optional(),
});

// A task that reaches this many dollars at list price is stopped; null
// removes the limit.
export const SetSpendLimitCommandSchema = z.strictObject({
  commandId: CommandIdSchema,
  expectedSequence: z.number().int().positive(),
  perTaskUsd: SpendLimitUsdSchema.nullable(),
});

// Put the files a task changed back as they were before it ran. paths
// limits it to some of them.
export const UndoTaskCommandSchema = z.strictObject({
  commandId: CommandIdSchema,
  paths: z
    .array(z.string().trim().min(1).max(500))
    .min(1)
    .max(2_000)
    .optional(),
});

export const CreateFolderCommandSchema = z.strictObject({
  parent: z.string().min(1),
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((name) => !/[/\\\0]/.test(name) && name !== '.' && name !== '..', {
      message: 'A folder name cannot contain slashes.',
    }),
});

// Targets an agent; expectedSequence is that agent's lastSequence.
export const RenameAgentCommandSchema = z.strictObject({
  ...CommandBaseShape,
  name: z.string().trim().min(1).max(80),
});

// Targets an agent; expectedSequence is that agent's lastSequence.
export const SetAgentModelCommandSchema = z
  .strictObject({
    ...CommandBaseShape,
    model: AgentModelSchema.optional(),
    endpointModel: z.string().trim().min(1).max(120).optional(),
    engine: AgentEngineSchema.nullable().optional(),
  })
  .refine(
    (command) =>
      command.model || command.endpointModel || command.engine !== undefined,
    {
      message: 'A model change names a model.',
    },
  );

// Which runtime produces coordinator and agent replies. Runtime state,
// reported so the client can say so honestly.
export const RuntimeInfoSchema = z.strictObject({
  mode: z.enum(['simulated', 'live']),
  // Which live runtime: Claude via the Agent SDK, or any OpenAI-compatible
  // endpoint (Ollama locally, hosted APIs). Absent when simulated.
  provider: z.enum(['claude', 'openai', 'chatgpt', 'codex']).optional(),
  // The model name for openai runtimes, where every agent shares one.
  model: z.string().min(1).optional(),
  // Where an agent may be switched to run, on this computer now.
  engines: z.array(AgentEngineSchema).optional(),
});

// Targets a thread; expectedSequence is that thread's lastSequence.
export const PostMessageCommandSchema = z.strictObject({
  ...CommandBaseShape,
  body: MessageBodySchema,
  intent: z.enum(['chat', 'start_work']).default('chat'),
  // What the message points at: lines, file ranges, elements.
  context: z.array(MessageContextSchema).max(MESSAGE_CONTEXT_MAX).optional(),
});

// Targets an agent; expectedSequence is that agent's lastSequence.
export const AgentCommandSchema = z.strictObject(CommandBaseShape);

export const AskDecisionCommandSchema = z.strictObject({
  ...CommandBaseShape,
  decision: z.enum(['approved', 'denied']),
  note: z.string().trim().min(1).max(500).optional(),
  // What an approval also covers. 'task': the rest of this task.
  // 'command': this command from now on in this project (a rule).
  // 'edits': file changes from now on (the project accepts edits).
  trust: z.enum(['once', 'task', 'command', 'edits']).default('once'),
});

// Targets a proposal; expectedSequence is that proposal's lastSequence.
export const ProposalDecisionCommandSchema = z.strictObject({
  ...CommandBaseShape,
  decision: z.enum(['approved', 'denied', 'dismissed']),
  note: z.string().trim().min(1).max(500).optional(),
  // For an approved plan: Harness's own agents (the default), or an agent
  // tool such as Claude Code or Codex, which takes the tasks over MCP.
  handTo: z.enum(['harness', 'outside']).optional(),
});

// Targets the project's method; expectedSequence is method.lastSequence, or
// the project's lastSequence when no method is applied yet.
export const ApplyMethodCommandSchema = z.strictObject({
  ...CommandBaseShape,
  catalogId: MethodIdSchema,
  catalogVersion: z.string().min(1),
});

export const MethodOverrideCommandSchema = z.strictObject({
  ...CommandBaseShape,
  sectionId: MethodSectionIdSchema,
  value: z.array(z.string().trim().min(1)),
});

// Targets the method; expectedSequence is method.lastSequence.
export const MethodResetCommandSchema = z.strictObject(CommandBaseShape);

// Targets the plan document; expectedSequence is planDocument.lastSequence.
export const PlanSectionCommandSchema = z.strictObject({
  ...CommandBaseShape,
  sectionId: PlanSectionIdSchema,
  lines: z.array(z.string().trim().min(1).max(500)),
});

// Targets the brief; expectedSequence is brief.lastSequence.
export const BriefFieldCommandSchema = z.strictObject({
  ...CommandBaseShape,
  fieldId: BriefFieldIdSchema,
  action: z.enum(['confirm', 'correct', 'skip']),
  value: z.string().trim().min(1).max(2_000).optional(),
});

// What is at the Overview's path in the folder now, so you see whether
// saving creates the file or replaces one.
export const BriefFileQuerySchema = z.strictObject({
  path: BriefFilePathSchema.default(BRIEF_FILE_DEFAULT),
});

export const BriefFileStatusSchema = z.strictObject({
  path: BriefFilePathSchema,
  exists: z.boolean(),
  // Digest of the file there now; pass it back to replace that file.
  digest: z.string().min(1).optional(),
  // The file already holds exactly this Overview.
  same: z.boolean(),
});

// Saves the Overview you were shown. `digest` is the Overview you approved;
// `replaceDigest` is the existing file you agreed to replace. Either one
// having changed since refuses the write.
export const WriteBriefFileCommandSchema = z.strictObject({
  ...CommandBaseShape,
  path: BriefFilePathSchema,
  digest: z.string().min(1),
  replaceDigest: z.string().min(1).optional(),
});

// A repeating task for one agent.
export const CreateScheduleCommandSchema = z.strictObject({
  ...CommandBaseShape,
  agentId: AgentIdSchema,
  objective: z.string().trim().min(1).max(2_000),
  cadence: CadenceSchema,
});

export const ScheduleActionCommandSchema = z.strictObject({
  ...CommandBaseShape,
  action: z.enum(['pause', 'resume', 'remove']),
});

// A rule you write yourself; agents are told it from their next task.
export const AddRuleCommandSchema = z.strictObject({
  ...CommandBaseShape,
  text: RuleTextSchema,
});

// Accept or dismiss a proposed rule (accept may reword it), reword an
// accepted one, or remove it.
export const RuleActionCommandSchema = z
  .strictObject({
    ...CommandBaseShape,
    action: z.enum(['accept', 'dismiss', 'edit', 'remove']),
    text: RuleTextSchema.optional(),
  })
  .refine((command) => command.action !== 'edit' || command.text, {
    message: 'Editing a rule needs its new text.',
  });

// Saves the rules into AGENTS.md or CLAUDE.md in the folder. Refused if
// the rules or the file changed since you were shown them.
export const WriteRulesFileCommandSchema = z.strictObject({
  commandId: CommandIdSchema,
  path: RulesFileTargetSchema,
  rulesDigest: z.string().min(1),
  // The file you saw; absent when there was none.
  fileDigest: z.string().min(1).optional(),
});

// Apply or ignore the Plan check-in you were shown, named by `through`.
export const PlanCheckInCommandSchema = z.strictObject({
  commandId: CommandIdSchema,
  through: z.number().int().positive(),
  decision: z.enum(['apply', 'ignore']),
});

// Everything finished up to `through` has been seen in the inbox.
export const InboxSeenCommandSchema = z.strictObject({
  commandId: CommandIdSchema,
  through: z.number().int().nonnegative(),
});

export const CommandErrorCodeSchema = z.enum([
  'invalid_command',
  'not_found',
  'stale_sequence',
  'already_decided',
  'thread_closed',
  'message_empty',
  'message_too_long',
  'author_not_allowed',
  'project_mismatch',
  'agent_busy',
  'agent_not_open',
  'ask_not_open',
  'plan_superseded',
  'invalid_transition',
  'folder_not_found',
  'folder_not_allowed',
  'folder_exists',
  'folder_required',
  'file_changed',
]);

export const CommandErrorSchema = z.strictObject({
  error: z.string().min(1),
  code: CommandErrorCodeSchema,
});

// What a mutating command returns. `committed` is the stable range this
// commandId produced; on an idempotent retry it is the original range while
// `projection` and `summary` are current.
export const CommandReceiptSchema = z.strictObject({
  commandId: CommandIdSchema,
  firstSequence: z.number().int().positive(),
  lastSequence: z.number().int().positive(),
  createdIds: z.record(z.string(), z.array(z.string().min(1))),
  replayed: z.boolean(),
});

export const ProjectResponseSchema = z.strictObject({
  projection: ProjectProjectionSchema,
  summary: ProjectSummarySchema,
  brief: z.strictObject({
    markdown: z.string(),
    digest: z.string().min(1),
  }),
  // Threads whose reply is still being produced. Runtime state, not part
  // of the event stream: it is empty again after a restart.
  busyThreadIds: z.array(ThreadIdSchema).default([]),
  // Tasks ready to run but waiting for another task to finish in the
  // same folder (one writing task per folder at a time). Runtime state.
  waitingTasks: z
    .array(
      z.strictObject({
        taskId: TaskIdSchema,
        behindTaskId: TaskIdSchema.optional(),
      }),
    )
    .default([]),
  runtime: RuntimeInfoSchema.default({ mode: 'simulated' }),
});

export const CommandResponseSchema = z.strictObject({
  receipt: CommandReceiptSchema,
  project: ProjectResponseSchema,
});

// What Undo did: the files put back or removed, the ones left alone and
// why, and the same in a sentence.
export const UndoResponseSchema = z.strictObject({
  receipt: CommandReceiptSchema,
  project: ProjectResponseSchema,
  undo: z.strictObject({
    files: z.array(UndoneFileSchema),
    skipped: z.array(UndoSkippedSchema),
    message: z.string().min(1),
  }),
});

export const UndoPreviewSchema = z.strictObject({
  files: z.array(UndoneFileSchema),
  skipped: z.array(UndoSkippedSchema),
});

// A task's step-by-step detail, read back from the log after the task
// was compacted out of the live project.
export const TaskDetailSchema = z.strictObject({
  activities: z.array(ActivitySchema),
  outputs: z.array(OutputSchema),
  checks: z.array(CheckSchema),
});

export const ProjectListItemSchema = z.strictObject({
  project: ProjectSchema,
  summary: ProjectSummarySchema,
});

export const ProjectListResponseSchema = z.strictObject({
  projects: z.array(ProjectListItemSchema),
  runtime: RuntimeInfoSchema.default({ mode: 'simulated' }),
});

// Cursor pagination over a thread. Cursors are the sequence number of the
// message's `message.posted` event, which is unique and monotonic within a
// project. Without `before` or `after`, the latest page is returned.
export const MessagesQuerySchema = z
  .strictObject({
    before: z.coerce.number().int().positive().optional(),
    after: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine(
    (query) => !(query.before !== undefined && query.after !== undefined),
    {
      message: 'Use before or after, not both.',
    },
  );

export const MessagesPageSchema = z.strictObject({
  messages: z.array(MessageSchema),
  // Cursor to fetch older messages, or undefined when none remain.
  olderCursor: z.number().int().positive().optional(),
  // Cursor to fetch newer messages; always present so clients can poll.
  newerCursor: z.number().int().nonnegative(),
});

// Runtime settings as the setup panel sees and changes them. The key is
// never returned, only whether one is set.
// Whether this machine is signed in with ChatGPT for plan usage. Tokens
// never leave the service; only who is signed in.
export const ChatGptStatusSchema = z.strictObject({
  signedIn: z.boolean(),
  email: z.string().min(1).optional(),
  // A sign-in was started and the browser has not come back yet.
  pending: z.boolean(),
  // The last sign-in or refresh failure, in words a person can act on.
  error: z.string().min(1).optional(),
});

export const RuntimeSettingsSchema = z.strictObject({
  kind: z.enum(['simulated', 'claude', 'openai', 'chatgpt', 'codex']),
  baseUrl: z.string().url().optional(),
  model: z.string().min(1).optional(),
  tools: z.enum(['basic', 'full']).optional(),
  keyPresent: z.boolean(),
  claudeKeyPresent: z.boolean(),
  // This computer's Claude Code, signed in to a Claude plan. Agents then
  // run on that plan; Harness never handles the login.
  claudePlan: z
    .strictObject({
      signedIn: z.boolean(),
      plan: z.string().min(1).max(20).optional(),
    })
    .default({ signedIn: false }),
  // This computer's Codex, signed in with ChatGPT. Agents then run on
  // Codex itself, on that plan; Harness never handles the login.
  codexPlan: z
    .strictObject({
      signedIn: z.boolean(),
      plan: z.string().min(1).max(20).optional(),
    })
    .default({ signedIn: false }),
  chatgpt: ChatGptStatusSchema.extend({
    model: z.string().min(1),
  }),
  // Where settings are saved for next start; absent when not writable.
  envFile: z.string().min(1).optional(),
});

export const RuntimeUpdateSchema = z.strictObject({
  kind: z.enum(['simulated', 'claude', 'openai', 'chatgpt', 'codex']),
  baseUrl: z.string().url().optional(),
  model: z.string().min(1).optional(),
  tools: z.enum(['basic', 'full']).optional(),
  // Only sent when the user typed a new one; empty keeps the current key.
  apiKey: z.string().optional(),
});

// One file from the attached folder, for the artifacts viewer.
export const ProjectFileSchema = z.strictObject({
  path: z.string().min(1),
  kind: z.enum(['markdown', 'html', 'code', 'text', 'image', 'binary']),
  content: z.string(),
  size: z.number().int().nonnegative(),
  truncated: z.boolean(),
  modifiedAt: z.iso.datetime(),
});

export const ProjectEventsPageSchema = z.strictObject({
  events: z.array(ProjectEventSchema),
  cursor: z.number().int().nonnegative(),
});

export const BriefRequestRefSchema = z.strictObject({
  requestId: BriefRequestIdSchema,
});

export type CreateProjectCommand = z.infer<typeof CreateProjectCommandSchema>;
export type CreateAgentCommand = z.infer<typeof CreateAgentCommandSchema>;
export type SetAgentModelCommand = z.infer<typeof SetAgentModelCommandSchema>;
export type RenameAgentCommand = z.infer<typeof RenameAgentCommandSchema>;
export type RenameProjectCommand = z.infer<typeof RenameProjectCommandSchema>;
export type ArchiveProjectCommand = z.infer<typeof ArchiveProjectCommandSchema>;
export type CreateFolderCommand = z.infer<typeof CreateFolderCommandSchema>;
export type TakeTaskCommand = z.infer<typeof TakeTaskCommandSchema>;
export type ReportTaskCommand = z.output<typeof ReportTaskCommandSchema>;
export type UndoTaskCommand = z.infer<typeof UndoTaskCommandSchema>;
export type SetSpendLimitCommand = z.infer<typeof SetSpendLimitCommandSchema>;
export type UndoResponse = z.infer<typeof UndoResponseSchema>;
export type UndoPreview = z.infer<typeof UndoPreviewSchema>;
export type TaskDetail = z.infer<typeof TaskDetailSchema>;
export type SetTrustCommand = z.infer<typeof SetTrustCommandSchema>;
export type RemoveCommandRuleCommand = z.infer<
  typeof RemoveCommandRuleCommandSchema
>;
export type MethodResetCommand = z.infer<typeof MethodResetCommandSchema>;
export type PlanSectionCommand = z.infer<typeof PlanSectionCommandSchema>;
export type RuntimeInfo = z.infer<typeof RuntimeInfoSchema>;
export type ProjectFile = z.infer<typeof ProjectFileSchema>;
export type RuntimeSettings = z.infer<typeof RuntimeSettingsSchema>;
export type ChatGptStatus = z.infer<typeof ChatGptStatusSchema>;
export type RuntimeUpdate = z.infer<typeof RuntimeUpdateSchema>;
export type AttachRepositoryCommand = z.infer<
  typeof AttachRepositoryCommandSchema
>;
export type FolderListing = z.infer<typeof FolderListingSchema>;
export type PostMessageCommand = z.infer<typeof PostMessageCommandSchema>;
export type AgentCommand = z.infer<typeof AgentCommandSchema>;
export type AskDecisionCommand = z.infer<typeof AskDecisionCommandSchema>;
export type ProposalDecisionCommand = z.infer<
  typeof ProposalDecisionCommandSchema
>;
export type ApplyMethodCommand = z.infer<typeof ApplyMethodCommandSchema>;
export type MethodOverrideCommand = z.infer<typeof MethodOverrideCommandSchema>;
export type BriefFieldCommand = z.infer<typeof BriefFieldCommandSchema>;
export type BriefFileStatus = z.infer<typeof BriefFileStatusSchema>;
export type CreateScheduleCommand = z.infer<typeof CreateScheduleCommandSchema>;
export type ScheduleActionCommand = z.infer<typeof ScheduleActionCommandSchema>;
export type AddRuleCommand = z.infer<typeof AddRuleCommandSchema>;
export type RuleActionCommand = z.infer<typeof RuleActionCommandSchema>;
export type WriteRulesFileCommand = z.infer<typeof WriteRulesFileCommandSchema>;
export type PlanCheckInCommand = z.infer<typeof PlanCheckInCommandSchema>;
export type InboxSeenCommand = z.infer<typeof InboxSeenCommandSchema>;
export type WriteBriefFileCommand = z.infer<typeof WriteBriefFileCommandSchema>;
export type CommandErrorCode = z.infer<typeof CommandErrorCodeSchema>;
export type CommandReceipt = z.infer<typeof CommandReceiptSchema>;
export type CommandResponse = z.infer<typeof CommandResponseSchema>;
export type ProjectResponse = z.infer<typeof ProjectResponseSchema>;
export type ProjectListResponse = z.infer<typeof ProjectListResponseSchema>;
export type MessagesQuery = z.infer<typeof MessagesQuerySchema>;
export type MessagesPage = z.infer<typeof MessagesPageSchema>;
export type ProjectEventsPage = z.infer<typeof ProjectEventsPageSchema>;
