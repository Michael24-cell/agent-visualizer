import { z } from 'zod';
import { TaskIdSchema } from './ids.js';
import { AgentIdSchema, ScheduleIdSchema } from './project-ids.js';

// Work that repeats: an agent takes the same instruction on a cadence, in
// this computer's local time, while Harness is running. What each run did
// lands in the inbox.

const TimeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const CadenceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('hourly'),
    every: z.number().int().min(1).max(24),
  }),
  z.strictObject({ kind: z.literal('daily'), at: TimeOfDaySchema }),
  z.strictObject({ kind: z.literal('weekdays'), at: TimeOfDaySchema }),
  z.strictObject({
    kind: z.literal('weekly'),
    // 0 is Sunday, as Date.getDay counts.
    day: z.number().int().min(0).max(6),
    at: TimeOfDaySchema,
  }),
]);

export const ScheduleStateSchema = z.enum(['active', 'paused', 'removed']);

export const ScheduleRunSchema = z.strictObject({
  at: z.iso.datetime(),
  outcome: z.enum(['started', 'skipped']),
  taskId: TaskIdSchema.optional(),
  // Why a run was skipped, in a sentence.
  reason: z.string().min(1).max(300).optional(),
});

// The newest runs kept on the schedule; older ones stay in the event log.
export const SCHEDULE_RUNS_KEPT = 20;

export const ScheduleSchema = z.strictObject({
  id: ScheduleIdSchema,
  agentId: AgentIdSchema,
  objective: z.string().trim().min(1).max(2_000),
  cadence: CadenceSchema,
  state: ScheduleStateSchema,
  nextRunAt: z.iso.datetime(),
  runs: z.array(ScheduleRunSchema).max(SCHEDULE_RUNS_KEPT),
  createdAtSequence: z.number().int().positive(),
  lastSequence: z.number().int().positive(),
});

export type Cadence = z.infer<typeof CadenceSchema>;
export type Schedule = z.infer<typeof ScheduleSchema>;
export type ScheduleRun = z.infer<typeof ScheduleRunSchema>;
export type ScheduleState = z.infer<typeof ScheduleStateSchema>;

const DAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

function clock(at: string): string {
  const [hours, minutes] = at.split(':').map(Number) as [number, number];
  const suffix = hours < 12 ? 'AM' : 'PM';
  const hour = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour}:${String(minutes).padStart(2, '0')} ${suffix}`;
}

// "Every day at 9:00 AM", "Weekdays at 8:30 AM", "Every 6 hours".
export function describeCadence(cadence: Cadence): string {
  switch (cadence.kind) {
    case 'hourly':
      return cadence.every === 1
        ? 'Every hour'
        : `Every ${cadence.every} hours`;
    case 'daily':
      return `Every day at ${clock(cadence.at)}`;
    case 'weekdays':
      return `Weekdays at ${clock(cadence.at)}`;
    case 'weekly':
      return `${DAYS[cadence.day]}s at ${clock(cadence.at)}`;
  }
}

// The first run strictly after `after`, in local time. Hourly runs count
// from `after` itself; the others land on their time of day.
export function nextRunAfter(cadence: Cadence, after: Date): Date {
  if (cadence.kind === 'hourly') {
    return new Date(after.getTime() + cadence.every * 3_600_000);
  }
  const [hours, minutes] = cadence.at.split(':').map(Number) as [
    number,
    number,
  ];
  for (let offset = 0; offset <= 8; offset += 1) {
    const candidate = new Date(after);
    candidate.setDate(after.getDate() + offset);
    candidate.setHours(hours, minutes, 0, 0);
    if (candidate <= after) continue;
    const day = candidate.getDay();
    if (cadence.kind === 'weekdays' && (day === 0 || day === 6)) continue;
    if (cadence.kind === 'weekly' && day !== cadence.day) continue;
    return candidate;
  }
  // Unreachable for valid cadences: every one matches within a week.
  throw new Error('No next run found.');
}
