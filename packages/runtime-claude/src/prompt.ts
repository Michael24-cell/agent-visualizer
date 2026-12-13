import type { AgentTask, MethodDefinition } from '@harness/contracts';

// What a live agent is told about its task. Kept plain so the same text
// can be shown to the user as "what the agent was asked".

function list(label: string, items: readonly string[]): string {
  if (items.length === 0) return '';
  return `${label}:\n${items.map((item) => `- ${item}`).join('\n')}\n\n`;
}

// Notes on finished work, one block per task (several lines each).
function notes(label: string, items: readonly string[]): string {
  if (items.length === 0) return '';
  return `${label}:\n${items.join('\n')}\n\n`;
}

export interface TaskCatchUp {
  // Handoff notes on the tasks this one builds on.
  readonly upstream?: readonly string[];
  // Handoff notes on other recently finished work.
  readonly recent?: readonly string[];
}

export function buildTaskPrompt(
  task: AgentTask,
  catchUp: TaskCatchUp = {},
): string {
  const upstream = catchUp.upstream ?? [];
  const recent = catchUp.recent ?? [];
  return (
    `${task.title}\n\n${task.objective}\n\n` +
    list('Scope', task.scope) +
    list('Expected outputs', task.expectedOutputs) +
    list('Checks that must pass', task.requiredChecks) +
    notes('Done before this (what you build on)', upstream) +
    notes('Recently finished elsewhere in this project', recent) +
    (upstream.length || recent.length
      ? 'These notes say what earlier work changed; read the files only where you need the detail.\n\n'
      : '') +
    'Work only inside the current folder. When you are done, reply with a short summary of what changed and how it was verified.\n\n' +
    'If you learned something about this project that the next agent would need and that is not already a project rule (a step that must come first, a file not to touch), end the summary with one line per lesson starting "Rule:". At most three; skip it if there is nothing.'
  ).trim();
}

export function buildSystemPrompt(input: {
  readonly projectName: string;
  readonly agentName: string;
  readonly method?: MethodDefinition | undefined;
  // The project's Overview. It changes rarely, so it sits here, in the
  // part of the prompt providers can cache between tasks.
  readonly overview?: readonly string[] | undefined;
  // Rules you accepted from earlier work. Cached with the overview.
  readonly rules?: readonly string[] | undefined;
}): string {
  const method = input.method;
  return (
    `You are ${input.agentName}, one agent working on the project "${input.projectName}" inside a coding harness. ` +
    'Other agents may be working in parallel on other tasks; stay inside your task and its scope. ' +
    'Ask before destructive or wide-reaching actions. Prefer small, verifiable changes and run the relevant checks.\n\n' +
    list('Project overview', input.overview ?? []) +
    list(
      'Project rules (learned from earlier work; follow them)',
      input.rules ?? [],
    ) +
    (method
      ? `Method: ${method.title}. ${method.purpose}\n\n` +
        list('Hard rules', method.hardRules) +
        list('Preferences', method.preferences) +
        list('Guidance', method.promptGuidance) +
        list('Output expectations', method.outputExpectations) +
        list('Scope restrictions', method.scopeRestrictions)
      : '')
  ).trim();
}
