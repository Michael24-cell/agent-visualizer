import { z } from 'zod';
import {
  ScheduleRunSchema,
  ScheduleSchema,
  ScheduleStateSchema,
} from './schedule.js';
import { RuleIdSchema, ScheduleIdSchema } from './project-ids.js';
import {
  RuleSchema,
  RuleStateSchema,
  RuleTextSchema,
  RulesFileTargetSchema,
} from './rules.js';
import {
  CorrelationIdSchema,
  EventIdSchema,
  ProjectIdSchema,
  TaskIdSchema,
} from './ids.js';
import {
  AgentIdSchema,
  AskIdSchema,
  CheckIdSchema,
  MessageIdSchema,
  OutputIdSchema,
  PlanIdSchema,
  ProposalIdSchema,
  ThreadIdSchema,
} from './project-ids.js';
import {
  ActivitySchema,
  SnapshotTreeSchema,
  SpendLimitUsdSchema,
  UndoSkippedSchema,
  UndoneFileSchema,
  AdapterProvenanceSchema,
  AgentModelSchema,
  AgentEngineSchema,
  AgentSchema,
  AgentTaskSchema,
  AgentTaskStateSchema,
  AskSchema,
  AskStateSchema,
  BriefFieldIdSchema,
  BriefFieldStateSchema,
  BriefRequestSchema,
  CheckSchema,
  CheckStateSchema,
  MessageSchema,
  MethodDefinitionSchema,
  MethodSectionIdSchema,
  MethodSnapshotSchema,
  OutputSchema,
  PlanSchema,
  PlanSectionIdSchema,
  DocumentEditSourceSchema,
  ProjectSchema,
  ProposalSchema,
  ProposalStateSchema,
  UsageProviderSchema,
  RepositoryRefSchema,
  ThreadSchema,
  TrustPolicySchema,
  PlanningDepthSchema,
  BriefFilePathSchema,
  CommandRuleSchema,
} from './project.js';

// Who caused the event. Matches the product vocabulary rather than the
// run-stream sources so messages and events read the same way.
export const ProjectEventSourceSchema = z.enum([
  'user',
  'coordinator',
  'agent',
  'system',
]);

const ProjectEventBaseShape = {
  id: EventIdSchema,
  version: z.literal(1),
  sequence: z.number().int().positive(),
  occurredAt: z.iso.datetime(),
  recordedAt: z.iso.datetime(),
  projectId: ProjectIdSchema,
  threadId: ThreadIdSchema.optional(),
  agentId: AgentIdSchema.optional(),
  taskId: TaskIdSchema.optional(),
  correlationId: CorrelationIdSchema.optional(),
  causationId: EventIdSchema.optional(),
  source: ProjectEventSourceSchema,
  adapter: AdapterProvenanceSchema.optional(),
  providerMetadata: z.record(z.string(), z.unknown()).optional(),
};

function projectEvent<const TType extends string, TPayload extends z.ZodType>(
  type: TType,
  payload: TPayload,
) {
  return z.strictObject({
    ...ProjectEventBaseShape,
    type: z.literal(type),
    payload,
  });
}

const reason = z.string().min(1);

export const ProjectEventSchema = z.discriminatedUnion('type', [
  projectEvent('project.created', z.strictObject({ project: ProjectSchema })),
  projectEvent(
    'project.repository_attached',
    z.strictObject({ repository: RepositoryRefSchema }),
  ),
  projectEvent(
    'project.trust_changed',
    z.strictObject({ trust: TrustPolicySchema }),
  ),
  projectEvent(
    'brief.file_written',
    z.strictObject({
      path: BriefFilePathSchema,
      digest: z.string().min(1),
      // True when a file was already there and you chose to replace it.
      replaced: z.boolean(),
    }),
  ),
  projectEvent(
    'schedule.created',
    z.strictObject({ schedule: ScheduleSchema }),
  ),
  projectEvent(
    'schedule.state_changed',
    z.strictObject({
      scheduleId: ScheduleIdSchema,
      to: ScheduleStateSchema,
      // Resuming counts from now, so missed runs are not made up.
      nextRunAt: z.iso.datetime().optional(),
    }),
  ),
  projectEvent(
    'schedule.ran',
    z.strictObject({
      scheduleId: ScheduleIdSchema,
      run: ScheduleRunSchema,
      nextRunAt: z.iso.datetime(),
    }),
  ),
  // A rule you wrote (active) or an agent proposed (proposed).
  projectEvent(
    'rule.added',
    z.strictObject({
      rule: RuleSchema.omit({ createdAtSequence: true, lastSequence: true }),
    }),
  ),
  // Accepted, dismissed, removed, or reworded (or accepted reworded).
  projectEvent(
    'rule.changed',
    z
      .strictObject({
        ruleId: RuleIdSchema,
        to: RuleStateSchema.exclude(['proposed']).optional(),
        text: RuleTextSchema.optional(),
      })
      .refine((payload) => payload.to || payload.text, {
        message: 'A rule change names a state or new text.',
      }),
  ),
  // The rules were saved into a file in the folder.
  projectEvent(
    'rules.file_written',
    z.strictObject({
      path: RulesFileTargetSchema,
      digest: z.string().min(1),
      created: z.boolean(),
      count: z.number().int().nonnegative(),
    }),
  ),
  // A Plan check-in was applied or ignored; the next starts after it.
  projectEvent(
    'plan.checked_in',
    z.strictObject({
      through: z.number().int().positive(),
      applied: z.boolean(),
    }),
  ),
  projectEvent(
    'inbox.seen',
    z.strictObject({ through: z.number().int().nonnegative() }),
  ),
  projectEvent(
    'project.planning_depth_changed',
    z.strictObject({ depth: PlanningDepthSchema }),
  ),
  projectEvent(
    'project.command_rule_added',
    z.strictObject({ rule: CommandRuleSchema }),
  ),
  projectEvent(
    'project.command_rule_removed',
    z.strictObject({ rule: CommandRuleSchema }),
  ),
  // null: no limit.
  projectEvent(
    'project.spend_limit_changed',
    z.strictObject({ perTaskUsd: SpendLimitUsdSchema.nullable() }),
  ),
  // One Planner model call (drafting or revising a plan).
  projectEvent(
    'planner.usage_reported',
    z.strictObject({
      modelId: z.string().min(1).max(120),
      provider: UsageProviderSchema,
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
    }),
  ),
  projectEvent(
    'project.renamed',
    z.strictObject({ name: z.string().min(1).max(120) }),
  ),
  projectEvent('project.archived', z.strictObject({})),
  projectEvent('project.unarchived', z.strictObject({})),

  projectEvent('thread.opened', z.strictObject({ thread: ThreadSchema })),
  projectEvent(
    'thread.closed',
    z.strictObject({ threadId: ThreadIdSchema, reason }),
  ),
  projectEvent('message.posted', z.strictObject({ message: MessageSchema })),

  projectEvent(
    'brief.field_updated',
    z.strictObject({
      fieldId: BriefFieldIdSchema,
      to: BriefFieldStateSchema.exclude(['missing']),
      value: z.string().min(1).optional(),
      source: z.enum(['user', 'coordinator']),
      messageId: MessageIdSchema.optional(),
    }),
  ),
  projectEvent(
    'brief.request_recorded',
    z.strictObject({ request: BriefRequestSchema }),
  ),

  projectEvent(
    'method.applied',
    z.strictObject({
      definition: MethodDefinitionSchema,
      proposalId: ProposalIdSchema.optional(),
    }),
  ),
  projectEvent(
    'method.override_recorded',
    z.strictObject({
      sectionId: MethodSectionIdSchema,
      value: z.array(z.string().min(1)),
      source: DocumentEditSourceSchema.optional(),
      messageId: MessageIdSchema.optional(),
    }),
  ),

  projectEvent(
    'plan.section_edited',
    z.strictObject({
      sectionId: PlanSectionIdSchema,
      lines: z.array(z.string().min(1).max(500)),
      source: DocumentEditSourceSchema,
      messageId: MessageIdSchema.optional(),
    }),
  ),
  projectEvent('method.overrides_cleared', z.strictObject({})),
  projectEvent(
    'method.snapshot_pinned',
    z.strictObject({ snapshot: MethodSnapshotSchema }),
  ),

  projectEvent('agent.created', z.strictObject({ agent: AgentSchema })),
  projectEvent(
    'agent.renamed',
    z.strictObject({ agentId: AgentIdSchema, name: z.string().min(1).max(80) }),
  ),
  projectEvent(
    'agent.model_changed',
    z
      .strictObject({
        agentId: AgentIdSchema,
        // The Claude tier, or the endpoint model id, whichever the
        // runtime in use understands. At least one is given.
        model: AgentModelSchema.optional(),
        endpointModel: z.string().min(1).max(120).optional(),
        // null: back to wherever the app runs agents.
        engine: AgentEngineSchema.nullable().optional(),
      })
      .refine(
        (payload) =>
          payload.model ||
          payload.endpointModel ||
          payload.engine !== undefined,
        {
          message: 'A model change names a model.',
        },
      ),
  ),

  projectEvent('plan.recorded', z.strictObject({ plan: PlanSchema })),
  projectEvent(
    'plan.assigned',
    z.strictObject({
      planId: PlanIdSchema,
      proposalId: ProposalIdSchema.optional(),
    }),
  ),

  projectEvent('task.assigned', z.strictObject({ task: AgentTaskSchema })),
  projectEvent(
    'task.state_changed',
    z.strictObject({
      taskId: TaskIdSchema,
      from: AgentTaskStateSchema,
      to: AgentTaskStateSchema,
      reason,
    }),
  ),
  projectEvent(
    'task.input_satisfied',
    z.strictObject({
      taskId: TaskIdSchema,
      upstreamTaskId: TaskIdSchema,
      outputId: OutputIdSchema,
    }),
  ),
  projectEvent(
    'task.scope_changed',
    z.strictObject({
      taskId: TaskIdSchema,
      proposalId: ProposalIdSchema,
      scope: z.array(z.string().min(1)).min(1),
    }),
  ),

  projectEvent('ask.opened', z.strictObject({ ask: AskSchema })),
  projectEvent(
    'ask.decided',
    z.strictObject({
      askId: AskIdSchema,
      from: z.literal('open'),
      to: AskStateSchema.exclude(['open']),
      note: z.string().min(1).optional(),
      // 'task': this approval also covers every later ask in the task.
      trust: z.enum(['once', 'task']).optional(),
    }),
  ),

  projectEvent('check.started', z.strictObject({ check: CheckSchema })),
  projectEvent(
    'check.finished',
    z.strictObject({
      checkId: CheckIdSchema,
      from: z.literal('running'),
      to: CheckStateSchema.exclude(['running']),
      summary: z.string().min(1),
    }),
  ),
  projectEvent('output.produced', z.strictObject({ output: OutputSchema })),
  // An outside agent tool picked up a task handed to it.
  projectEvent(
    'task.taken',
    z.strictObject({
      taskId: TaskIdSchema,
      client: z.string().min(1).max(80),
      session: z.string().min(8).max(100).optional(),
      baseCommit: z
        .string()
        .regex(/^[0-9a-f]{7,40}$/)
        .optional(),
    }),
  ),
  // The folder was snapshotted just before (or after) a task ran.
  projectEvent(
    'task.snapshot_taken',
    z.strictObject({
      taskId: TaskIdSchema,
      phase: z.enum(['before', 'after']),
      tree: SnapshotTreeSchema,
    }),
  ),
  // Undo put files back as they were before the task. skipped says which
  // it left alone and why; tree is the folder afterwards.
  projectEvent(
    'task.undone',
    z.strictObject({
      taskId: TaskIdSchema,
      files: z.array(UndoneFileSchema).max(2_000),
      skipped: z.array(UndoSkippedSchema).max(2_000),
      tree: SnapshotTreeSchema.optional(),
    }),
  ),
  projectEvent('task.tool_used', z.strictObject({ activity: ActivitySchema })),
  // Finished tasks whose step-by-step detail leaves the live project so
  // it stays small however long the project runs. See AgentTask.compacted.
  projectEvent(
    'project.details_compacted',
    z.strictObject({ taskIds: z.array(TaskIdSchema).min(1).max(500) }),
  ),
  // One model turn's tokens. Reported per turn so a run that is stopped
  // or crashes still keeps what it spent.
  projectEvent(
    'task.usage_reported',
    z.strictObject({
      taskId: TaskIdSchema,
      agentId: AgentIdSchema,
      modelId: z.string().min(1).max(120),
      provider: UsageProviderSchema,
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      // The part of inputTokens re-read from the prompt cache.
      cachedInputTokens: z.number().int().nonnegative().optional(),
    }),
  ),

  projectEvent('proposal.opened', z.strictObject({ proposal: ProposalSchema })),
  projectEvent(
    'proposal.decided',
    z.strictObject({
      proposalId: ProposalIdSchema,
      from: z.literal('open'),
      to: ProposalStateSchema.exclude(['open', 'superseded']),
      note: z.string().min(1).optional(),
    }),
  ),
]);

export type ProjectEvent = z.infer<typeof ProjectEventSchema>;
export type ProjectEventType = ProjectEvent['type'];
export type ProjectEventSource = z.infer<typeof ProjectEventSourceSchema>;

const ProjectEventVersionHeaderSchema = z.object({
  version: z.number().int().positive(),
});

export class UnsupportedProjectEventVersionError extends Error {
  constructor(readonly version: number) {
    super(`Project event schema version ${version} is not supported.`);
    this.name = 'UnsupportedProjectEventVersionError';
  }
}

export function parseProjectEvent(input: unknown): ProjectEvent {
  const { version } = ProjectEventVersionHeaderSchema.parse(input);
  switch (version) {
    case 1:
      return ProjectEventSchema.parse(input);
    default:
      throw new UnsupportedProjectEventVersionError(version);
  }
}
