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

// The rules saved into the folder, for Claude Code (CLAUDE.md) and Codex
// and most other tools (AGENTS.md) used outside Harness. Harness writes
// only its own marked block; the rest of the file stays as you wrote it.
export const RULES_FILE_TARGETS = ['AGENTS.md', 'CLAUDE.md'] as const;
export const RulesFileTargetSchema = z.enum(RULES_FILE_TARGETS);
export type RulesFileTarget = z.infer<typeof RulesFileTargetSchema>;

const BLOCK_START = '<!-- harness:rules start';
const BLOCK_END = '<!-- harness:rules end -->';

export function renderRulesBlock(rules: readonly string[]): string {
  return [
    `${BLOCK_START}: kept by Harness. Change these rules in Harness's Rules panel. -->`,
    '## Project rules',
    '',
    'Learned from earlier work on this project. Follow them.',
    '',
    ...rules.map((rule) => `- ${rule.replace(/\s+/g, ' ').trim()}`),
    BLOCK_END,
  ].join('\n');
}

// The file with Harness's block put in, replaced, or (with no rules)
// taken out. Everything outside the block is kept as it was.
export function applyRulesBlock(
  existing: string | undefined,
  block: string | undefined,
): string | undefined {
  const start = existing?.indexOf(BLOCK_START) ?? -1;
  const end = start >= 0 ? existing!.indexOf(BLOCK_END, start) : -1;
  if (existing !== undefined && start >= 0 && end >= 0) {
    const before = existing.slice(0, start);
    const after = existing.slice(end + BLOCK_END.length);
    if (block) return before + block + after;
    const head = before.trimEnd();
    const tail = after.replace(/^\n+/, '');
    if (head && tail) return `${head}\n\n${tail}`;
    return head ? `${head}\n` : tail;
  }
  if (!block) return existing;
  if (existing === undefined || !existing.trim()) return `${block}\n`;
  return `${existing.trimEnd()}\n\n${block}\n`;
}

export const RulesFileStateSchema = z.enum([
  // No file, and no rules to put in one.
  'nothing',
  // No file yet; saving creates it.
  'missing',
  // The file has the rules as they are now.
  'same',
  // The file is there without the rules, or with older ones.
  'outdated',
]);

export const RulesFileStatusSchema = z.strictObject({
  // The block saving would write, so you see it first.
  block: z.string(),
  // Pass back to save, so rules changed since are not written unseen.
  rulesDigest: z.string().min(1),
  files: z.array(
    z.strictObject({
      path: RulesFileTargetSchema,
      state: RulesFileStateSchema,
      // The file as it is now; pass back to save.
      digest: z.string().min(1).optional(),
    }),
  ),
});

export type RulesFileStatus = z.infer<typeof RulesFileStatusSchema>;
export type RulesFileState = z.infer<typeof RulesFileStateSchema>;
