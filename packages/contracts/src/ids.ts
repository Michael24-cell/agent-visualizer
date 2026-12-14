import { z } from 'zod';

const suffix = '[A-Za-z0-9][A-Za-z0-9_-]{0,127}';

export const ProjectIdSchema = z
  .string()
  .regex(new RegExp(`^project_${suffix}$`))
  .brand<'ProjectId'>();
export const TaskIdSchema = z
  .string()
  .regex(new RegExp(`^task_${suffix}$`))
  .brand<'TaskId'>();
export const EventIdSchema = z
  .string()
  .regex(new RegExp(`^event_${suffix}$`))
  .brand<'EventId'>();
export const CorrelationIdSchema = z
  .string()
  .regex(new RegExp(`^correlation_${suffix}$`))
  .brand<'CorrelationId'>();

export type ProjectId = z.infer<typeof ProjectIdSchema>;
export type TaskId = z.infer<typeof TaskIdSchema>;
export type EventId = z.infer<typeof EventIdSchema>;
export type CorrelationId = z.infer<typeof CorrelationIdSchema>;
