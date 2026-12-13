import { z } from 'zod';
import { UsageProviderSchema } from './project.js';

// What a project's model calls used over time, added up by hour. Hours are
// UTC ("2026-12-14T09") so the page can group them into local days.

export const UsageQuerySchema = z.strictObject({
  days: z.coerce.number().int().min(1).max(90).default(14),
});

export const UsageBucketSchema = z.strictObject({
  hour: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}$/),
  // Absent for the Planner's own calls.
  agentId: z.string().min(1).optional(),
  modelId: z.string().min(1).max(120),
  provider: UsageProviderSchema,
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  calls: z.number().int().positive(),
});

export const UsageReportSchema = z.strictObject({
  since: z.iso.datetime(),
  buckets: z.array(UsageBucketSchema),
});

export type UsageQuery = z.infer<typeof UsageQuerySchema>;
export type UsageBucket = z.infer<typeof UsageBucketSchema>;
export type UsageReport = z.infer<typeof UsageReportSchema>;
