import { z } from 'zod';

// How much of each plan's limits is used, as the plan itself reports it.
// Read without calling a model, so checking costs nothing.

export const HeadroomWindowSchema = z.object({
  // The rolling 5-hour limit, or the weekly one.
  kind: z.enum(['five_hour', 'weekly']),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.iso.datetime({ offset: true }).optional(),
});

export const PlanHeadroomSchema = z.object({
  engine: z.enum(['claude', 'codex']),
  // 'pro', 'plus'… as the plan reports it.
  plan: z.string().max(40).optional(),
  windows: z.array(HeadroomWindowSchema).max(4),
  // True when the plan says new work is refused until a window resets.
  limited: z.boolean(),
});

export const HeadroomSchema = z.object({
  plans: z.array(PlanHeadroomSchema),
  readAt: z.iso.datetime(),
});

export type HeadroomWindow = z.infer<typeof HeadroomWindowSchema>;
export type PlanHeadroom = z.infer<typeof PlanHeadroomSchema>;
export type Headroom = z.infer<typeof HeadroomSchema>;

function percent(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(100, Math.max(0, value))
    : undefined;
}

// A reset time given as epoch seconds or an ISO string, as ISO.
export function resetTime(value: unknown): string | undefined {
  const date =
    typeof value === 'number' && Number.isFinite(value)
      ? new Date(value * 1000)
      : typeof value === 'string'
        ? new Date(value)
        : undefined;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined;
}

export function headroomWindow(
  kind: HeadroomWindow['kind'],
  used: unknown,
  resets: unknown,
): HeadroomWindow | undefined {
  const usedPercent = percent(used);
  if (usedPercent === undefined) return undefined;
  const resetsAt = resetTime(resets);
  return { kind, usedPercent, ...(resetsAt ? { resetsAt } : {}) };
}
