import {
  asData,
  withoutRuleLines,
  type AgentTask,
  type ProjectProjection,
} from '@harness/contracts';

// What a new agent is told about the project before it starts, the same
// for Harness's own agents (any model) and for outside tools through MCP.
//
// Everything here is built from facts Harness already recorded — the
// Overview, each finished task's own summary, the files it changed, the
// checks it ran — so catching an agent up costs no extra model call, and
// the agent reads a page of notes instead of rediscovering the project
// file by file. The total is capped so it stays cheap however long the
// project has run, and however often the model is switched.

export const OVERVIEW_LABELS: Record<string, string> = {
  goal: 'Goal',
  scope: 'Scope',
  constraints: 'Constraints',
  doneMeans: 'Done means',
  checks: 'Checks',
  audience: 'Audience',
};

// Roughly 1,500 tokens of notes at most, across all of them.
export const CATCH_UP_MAX_CHARS = 6_000;
const SUMMARY_MAX = 300;
const FILES_SHOWN = 6;
// Finished tasks shown besides the ones this task builds on.
const RECENT_MAX = 3;

const FINISHED = new Set(['done', 'failed', 'stopped']);

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

export function overviewLines(projection: ProjectProjection): string[] {
  return Object.entries(projection.brief.fields).flatMap(([id, field]) => {
    const value = (field as { value?: unknown }).value;
    return typeof value === 'string' && value.trim()
      ? [`${OVERVIEW_LABELS[id] ?? id}: ${value.trim()}`]
      : [];
  });
}

// One finished task in a few lines: who, how it ended, what it said, what
// it changed, what it checked, and anything since undone.
export function handoffNote(
  projection: ProjectProjection,
  task: AgentTask,
): string {
  const agent = projection.agents[task.agentId];
  const who = task.outside?.client ?? agent?.name ?? 'An agent';
  const report = Object.values(projection.outputs)
    .filter((output) => output.taskId === task.id && output.kind === 'report')
    .sort((a, b) => b.producedAtSequence - a.producedAtSequence)[0];
  // Rule lines go to the Rules list; only accepted ones reach agents.
  const raw = report?.digest ?? task.endReason;
  const summary = raw ? withoutRuleLines(raw) : undefined;
  const undone = new Set((task.undone?.files ?? []).map((file) => file.path));
  const files = [
    ...new Set(
      Object.values(projection.outputs)
        .filter(
          (output) =>
            output.taskId === task.id &&
            output.kind === 'diff' &&
            output.location &&
            !undone.has(output.location),
        )
        .map((output) => output.location!),
    ),
  ];
  const latest = new Map<string, string>();
  for (const check of Object.values(projection.checks)
    .filter((check) => check.taskId === task.id)
    .sort((a, b) => a.startedAtSequence - b.startedAtSequence)) {
    latest.set(check.name, check.state);
  }
  // Titles, file and check names can come from agents or the folder:
  // each is flattened to one line so none can start a line of its own.
  const lines = [`${asData(task.title)} (${asData(who)}, ${task.state})`];
  if (summary) lines.push(`  ${clip(summary, SUMMARY_MAX)}`);
  if (files.length) {
    const more = files.length - FILES_SHOWN;
    lines.push(
      `  Changed: ${files.slice(0, FILES_SHOWN).map(asData).join(', ')}${more > 0 ? ` and ${more} more` : ''}`,
    );
  }
  if (latest.size) {
    lines.push(
      `  Checks: ${[...latest].map(([name, state]) => `${asData(name)} ${state}`).join(', ')}`,
    );
  }
  if (undone.size)
    lines.push(`  Undone since: ${[...undone].map(asData).join(', ')}`);
  return lines.join('\n');
}

export interface CatchUp {
  readonly overview: readonly string[];
  // Notes on the tasks this one builds on.
  readonly upstream: readonly string[];
  // Notes on other recently finished work in the project.
  readonly recent: readonly string[];
}

export function catchUp(
  projection: ProjectProjection,
  task: AgentTask,
): CatchUp {
  let budget = CATCH_UP_MAX_CHARS;
  const take = (note: string): boolean => {
    if (note.length > budget) return false;
    budget -= note.length;
    return true;
  };
  const overview = overviewLines(projection).filter(take);
  const upstreamTasks = task.dependsOn
    .map((id) => projection.tasks[id])
    .filter((other): other is AgentTask =>
      Boolean(other && FINISHED.has(other.state)),
    );
  const upstream = upstreamTasks
    .map((other) => handoffNote(projection, other))
    .filter(take);
  const shown = new Set([task.id, ...task.dependsOn]);
  const recent = Object.values(projection.tasks)
    .filter((other) => !shown.has(other.id) && other.state === 'done')
    .sort((a, b) => (b.endedAtSequence ?? 0) - (a.endedAtSequence ?? 0))
    .slice(0, RECENT_MAX)
    .map((other) => handoffNote(projection, other))
    .filter(take);
  return { overview, upstream, recent };
}
