import { z } from 'zod';
import { MessageSchema } from './project.js';

// Everything you asked in a project, newest first, with the first answer
// each one got. What a prompt led to beyond that (a task, its changes and
// checks) is already in the project, linked by the task's originMessageId.

export const PROMPT_SEARCH_MAX = 200;
export const PROMPT_EXCERPT_MAX = 400;

export const PromptsQuerySchema = z.strictObject({
  q: z.string().trim().max(PROMPT_SEARCH_MAX).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});

export const PromptEntrySchema = z.strictObject({
  message: MessageSchema,
  // The first message after it in the same room that you did not write.
  reply: z
    .strictObject({
      authorName: z.string().min(1).max(120),
      role: z.string().min(1).max(40),
      excerpt: z.string().min(1).max(PROMPT_EXCERPT_MAX),
      sequence: z.number().int().positive(),
    })
    .optional(),
});

export const PromptsPageSchema = z.strictObject({
  prompts: z.array(PromptEntrySchema),
  // Pass as `before` for the next older page; absent when none remain.
  olderCursor: z.number().int().positive().optional(),
});

export type PromptsQuery = z.infer<typeof PromptsQuerySchema>;
export type PromptEntry = z.infer<typeof PromptEntrySchema>;
export type PromptsPage = z.infer<typeof PromptsPageSchema>;
