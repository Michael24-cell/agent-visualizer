import {
  activeRules,
  type ProjectResponse,
  type Rule,
} from '@harness/contracts';

// The Rules panel's lists: what waits for you, in the order agents
// suggested it, and what agents are told, in the order they are told it.

export interface RuleRow {
  readonly rule: Rule;
  // "You" or the agent that proposed it, and the task it came from.
  readonly from: string;
  readonly taskTitle?: string;
}

function rowOf(project: ProjectResponse, rule: Rule): RuleRow {
  const { agents, tasks } = project.projection;
  const task = rule.taskId ? tasks[rule.taskId] : undefined;
  return {
    rule,
    from:
      rule.source === 'user'
        ? 'You'
        : (task?.outside?.client ??
          (rule.agentId ? agents[rule.agentId]?.name : undefined) ??
          'An agent'),
    ...(task ? { taskTitle: task.title } : {}),
  };
}

export function proposedRules(project: ProjectResponse): RuleRow[] {
  return Object.values(project.projection.rules ?? {})
    .filter((rule) => rule.state === 'proposed')
    .sort((a, b) => a.createdAtSequence - b.createdAtSequence)
    .map((rule) => rowOf(project, rule));
}

export function keptRules(project: ProjectResponse): RuleRow[] {
  return activeRules(project.projection.rules).map((rule) =>
    rowOf(project, rule),
  );
}

// The sidebar's line under "Rules".
export function rulesNote(project: ProjectResponse): string {
  const waiting = proposedRules(project).length;
  const kept = activeRules(project.projection.rules).length;
  const parts = [
    kept ? `${kept} rule${kept === 1 ? '' : 's'}` : 'what agents learn',
    waiting ? `${waiting} to review` : undefined,
  ].filter(Boolean);
  return parts.join(' · ');
}
