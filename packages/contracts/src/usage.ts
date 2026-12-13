import { z } from 'zod';
import { UsageProviderSchema } from './project.js';

// What a project's model calls used over time, added up by hour. Hours are
// UTC ("2026-12-14T09") so the page can group them into local days.

export const UsageQuerySchema = z.strictObject({
  days: z.coerce.number().int().min(1).max(90).default(14),
  // Also read Claude Code's and Codex's own records for this folder.
  outside: z
    .enum(['0', '1'])
    .optional()
    .transform((value) => value === '1'),
});

// Claude Code or Codex used directly, outside Harness, in this folder.
export const OutsideToolSchema = z.enum(['claude-code', 'codex']);
export const OUTSIDE_TOOL_NAMES = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
} as const;

export const UsageBucketSchema = z.strictObject({
  hour: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}$/),
  // Absent for the Planner's own calls and for outside tools.
  agentId: z.string().min(1).optional(),
  tool: OutsideToolSchema.optional(),
  modelId: z.string().min(1).max(120),
  provider: UsageProviderSchema,
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  // The part of inputTokens re-read from the prompt cache each turn.
  // Absent where it was not recorded (work from before it was).
  cachedInputTokens: z.number().int().nonnegative().optional(),
  calls: z.number().int().positive(),
});

export const UsageReportSchema = z.strictObject({
  since: z.iso.datetime(),
  buckets: z.array(UsageBucketSchema),
  // Present when outside tools were asked for: what was found for each.
  outside: z
    .array(
      z.strictObject({
        tool: OutsideToolSchema,
        sessions: z.number().int().nonnegative(),
        // Codex's app keeps one total per conversation: counted on the
        // day it was last used, not split into input and output.
        approximate: z.boolean(),
      }),
    )
    .optional(),
});

export type UsageQuery = z.infer<typeof UsageQuerySchema>;
export type UsageBucket = z.infer<typeof UsageBucketSchema>;
export type UsageReport = z.infer<typeof UsageReportSchema>;
export type OutsideTool = z.infer<typeof OutsideToolSchema>;
