import { z } from 'zod';
import { EventIdSchema, ProjectIdSchema, TaskIdSchema } from './ids.js';
import { RuleSchema } from './rules.js';
import { ScheduleSchema } from './schedule.js';
import {
  AgentIdSchema,
  AskIdSchema,
  CheckIdSchema,
  ProposalIdSchema,
} from './project-ids.js';
import {
  ActivitySchema,
  AgentSchema,
  AgentTaskSchema,
  AgentWorkStateSchema,
  AskSchema,
  BriefSchema,
  CheckSchema,
  MethodSnapshotSchema,
  OutputSchema,
  PlanDocumentSchema,
  PlanSchema,
  ProjectMethodSchema,
  ProjectSchema,
  ProposalSchema,
  ThreadSchema,
  TokenTotalsSchema,
} from './project.js';

// Everything the service knows about a project, rebuilt from its event
// stream. Message bodies are deliberately absent: threads only count them.
export const ProjectProjectionSchema = z.strictObject({
  projectId: ProjectIdSchema,
  project: ProjectSchema,
  brief: BriefSchema,
  method: ProjectMethodSchema.nullable(),
  methodSnapshots: z.record(z.string(), MethodSnapshotSchema),
  threads: z.record(z.string(), ThreadSchema),
  agents: z.record(z.string(), AgentSchema),
  tasks: z.record(z.string(), AgentTaskSchema),
  planDocument: PlanDocumentSchema,
  plans: z.record(z.string(), PlanSchema),
  proposals: z.record(z.string(), ProposalSchema),
  asks: z.record(z.string(), AskSchema),
  checks: z.record(z.string(), CheckSchema),
  outputs: z.record(z.string(), OutputSchema),
  activities: z.record(z.string(), ActivitySchema),
  // Work that repeats. Absent on projections saved before schedules.
  schedules: z.record(z.string(), ScheduleSchema).optional(),
  // What agents learned, proposed or accepted. Absent before rules.
  rules: z.record(z.string(), RuleSchema).optional(),
  // Finished work up to this sequence has had its Plan check-in.
  planCheckedThrough: z.number().int().nonnegative().optional(),
  // Finished tasks up to this sequence have been seen in the inbox.
  inboxSeenThrough: z.number().int().nonnegative().optional(),
  // What the Planner's own model calls used, by model id.
  plannerUsage: z.record(z.string(), TokenTotalsSchema).optional(),
  lastSequence: z.number().int().positive(),
  lastEventId: EventIdSchema,
  // No longer written: duplicates are caught by the event store and by
  // lastEventId. Kept optional so projections saved earlier still load.
  appliedEventIds: z.array(EventIdSchema).optional(),
});

export type ProjectProjection = z.infer<typeof ProjectProjectionSchema>;

// The service-authoritative "right now" view. Derived, never stored.
export const ProjectStatusSchema = z.enum([
  'intake',
  'planning',
  'idle',
  'working',
  'needs_you',
  'reviewing',
  'complete',
  'partially_stopped',
]);

export const AttentionItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('ask'),
    label: z.string().min(1),
    askId: AskIdSchema,
    agentId: AgentIdSchema,
    taskId: TaskIdSchema,
  }),
  z.strictObject({
    kind: z.literal('proposal'),
    label: z.string().min(1),
    proposalId: ProposalIdSchema,
  }),
  z.strictObject({
    kind: z.literal('check_failed'),
    label: z.string().min(1),
    checkId: CheckIdSchema,
    agentId: AgentIdSchema,
    taskId: TaskIdSchema,
  }),
  z.strictObject({
    kind: z.literal('intake'),
    label: z.string().min(1),
  }),
]);

export const ProjectSummarySchema = z.strictObject({
  status: ProjectStatusSchema,
  briefReady: z.boolean(),
  agentCounts: z.record(AgentWorkStateSchema, z.number().int().nonnegative()),
  openAskIds: z.array(AskIdSchema),
  openProposalIds: z.array(ProposalIdSchema),
  attention: AttentionItemSchema.optional(),
  lastSequence: z.number().int().positive(),
});

export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;
export type AttentionItem = z.infer<typeof AttentionItemSchema>;
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;
