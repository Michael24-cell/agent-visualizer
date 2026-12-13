import { z } from 'zod';

// What kind of work a task is, which decides the agent that takes it.
export const CapabilityCategorySchema = z.enum([
  'interface',
  'orchestration',
  'verification',
  'neutral',
]);
