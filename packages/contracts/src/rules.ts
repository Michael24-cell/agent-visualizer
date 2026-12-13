import { z } from 'zod';
import { TaskIdSchema } from './ids.js';
import { AgentIdSchema, RuleIdSchema } from './project-ids.js';

// What agents learned about this project ("run `npm run build` before the
// tests"). An agent proposes a rule by ending its summary with a line
// that starts "Rule:"; you accept it, and every later agent is told it.
// Kept short on purpose: every rule is in every agent's instructions.

export const RULE_TEXT_MAX = 300;
// Accepted rules at once. Past this, remove one to add another.
export const RULES_ACTIVE_MAX = 40;
// Proposals waiting for you. New ones are dropped while this many wait.
export const RULES_PROPOSED_MAX = 20;
// Proposals taken from one task's summary.
export const RULES_PER_TASK_MAX = 3;
// Dismissed and removed rules kept so agents do not propose them again.
export const RULES_SETTLED_KEPT = 100;

export const RuleStateSchema = z.enum([
  'proposed',
  'active',
  'dismissed',
  'removed',
]);

export const RuleTextSchema = z.string().trim().min(1).max(RULE_TEXT_MAX);

export const RuleSchema = z.strictObject({
  id: RuleIdSchema,
  text: RuleTextSchema,
  state: RuleStateSchema,
  // You wrote it, or an agent proposed it from a task.
  source: z.enum(['user', 'agent']),
  agentId: AgentIdSchema.optional(),
  taskId: TaskIdSchema.optional(),
  createdAtSequence: z.number().int().positive(),
  lastSequence: z.number().int().positive(),
});

export type Rule = z.infer<typeof RuleSchema>;
export type RuleState = z.infer<typeof RuleStateSchema>;

// Compares rules by their words, so "Run tests first." and "run tests
// first" count as the same rule.
export function ruleKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_"'.,;:!?()[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// "Rule: …" lines at the start of a line, with or without a list marker
// or bold. The colon is required so prose that starts "Rule of thumb"
// is not taken.
const RULE_LINE =
  /^\s*(?:[-*•]\s+)?(?:\*\*|__)?rule(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.+?)\s*$/i;

export function extractRuleProposals(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    const match = RULE_LINE.exec(line);
    if (!match) continue;
    const rule = match[1]!.replace(/^(?:\*\*|__)|(?:\*\*|__)$/g, '').trim();
    const key = ruleKey(rule);
    if (!key || rule.length > RULE_TEXT_MAX || seen.has(key)) continue;
    seen.add(key);
    found.push(rule);
    if (found.length === RULES_PER_TASK_MAX) break;
  }
  return found;
}

// A summary with its "Rule:" lines taken out, for handoff notes: rules
// reach agents only once you accept them.
export function withoutRuleLines(text: string): string {
  return text
    .split('\n')
    .filter((line) => !RULE_LINE.test(line))
    .join('\n')
    .trim();
}

// The rules agents are told, oldest first so the list reads stably and
// the cached part of the prompt changes only when a rule does.
export function activeRules(
  rules: Readonly<Record<string, Rule>> | undefined,
): Rule[] {
  return Object.values(rules ?? {})
    .filter((rule) => rule.state === 'active')
    .sort((a, b) => a.createdAtSequence - b.createdAtSequence);
}
