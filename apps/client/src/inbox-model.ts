import {
  describeSpend,
  spendOf,
  type AgentTask,
  type ProjectResponse,
  type Schedule,
} from '@harness/contracts';

// What finished, newest first: each task's result in one row, marked new
// when it ended after you last looked, and tied to its repeating task when
// a schedule started it.

export interface InboxItem {
  readonly taskId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly title: string;
  readonly state: AgentTask['state'];
  readonly endedAtSequence: number;
  readonly isNew: boolean;
  readonly endReason?: string;
  readonly changed: number;
  readonly checksPassed: number;
  readonly checksFailed: number;
  readonly used?: string;
  // The repeating task that started it, if one did.
  readonly scheduleId?: string;
}

export const INBOX_SHOWN = 30;

const ENDED: ReadonlySet<AgentTask['state']> = new Set([
  'done',
  'failed',
  'stopped',
]);
const isTerminalState = (state: AgentTask['state']) => ENDED.has(state);

export function inboxItems(
  project: ProjectResponse,
  seenThrough = project.projection.inboxSeenThrough ?? 0,
): InboxItem[] {
  const projection = project.projection;
  const ended = Object.values(projection.tasks)
    .filter(
      (task) =>
        isTerminalState(task.state) && task.endedAtSequence !== undefined,
    )
    .sort((a, b) => b.endedAtSequence! - a.endedAtSequence!)
    .slice(0, INBOX_SHOWN);
  if (!ended.length) return [];
  const shown = new Set(ended.map((task) => task.id));
  const fromSchedule = new Map<string, string>();
  for (const schedule of Object.values(projection.schedules ?? {})) {
    for (const run of schedule.runs) {
      if (run.taskId) fromSchedule.set(run.taskId, schedule.id);
    }
  }
  const changed = new Map<string, Set<string>>();
  for (const output of Object.values(projection.outputs)) {
    if (!shown.has(output.taskId)) continue;
    const files = changed.get(output.taskId) ?? new Set<string>();
    files.add(output.location ?? output.title);
    changed.set(output.taskId, files);
  }
  const checks = new Map<string, Map<string, { state: string; at: number }>>();
  for (const check of Object.values(projection.checks)) {
    if (!shown.has(check.taskId)) continue;
    const runs = checks.get(check.taskId) ?? new Map();
    const seen = runs.get(check.name);
    if (!seen || check.startedAtSequence > seen.at)
      runs.set(check.name, { state: check.state, at: check.startedAtSequence });
    checks.set(check.taskId, runs);
  }
  return ended.map((task) => {
    const runs = [...(checks.get(task.id)?.values() ?? [])];
    const spend = task.usage ? spendOf(task.usage) : undefined;
    const scheduleId = fromSchedule.get(task.id);
    return {
      taskId: task.id,
      agentId: task.agentId,
      agentName: projection.agents[task.agentId]?.name ?? 'Agent',
      title: task.title,
      state: task.state,
      endedAtSequence: task.endedAtSequence!,
      isNew: task.endedAtSequence! > seenThrough,
      ...(task.endReason ? { endReason: task.endReason } : {}),
      changed: changed.get(task.id)?.size ?? 0,
      checksPassed: runs.filter((run) => run.state === 'passed').length,
      checksFailed: runs.filter((run) => run.state === 'failed').length,
      ...(spend && spend.tokens > 0 ? { used: describeSpend(spend) } : {}),
      ...(scheduleId ? { scheduleId } : {}),
    };
  });
}

export function unseenCount(project: ProjectResponse): number {
  const seen = project.projection.inboxSeenThrough ?? 0;
  let count = 0;
  for (const task of Object.values(project.projection.tasks)) {
    if (
      isTerminalState(task.state) &&
      task.endedAtSequence !== undefined &&
      task.endedAtSequence > seen
    )
      count += 1;
  }
  return count;
}

export function liveSchedules(project: ProjectResponse): Schedule[] {
  return Object.values(project.projection.schedules ?? {})
    .filter((schedule) => schedule.state !== 'removed')
    .sort((a, b) => a.createdAtSequence - b.createdAtSequence);
}
