import {
  describeSpend,
  spendOf,
  type AgentTask,
  type Message,
  type ProjectResponse,
} from '@harness/contracts';

// What one of your prompts led to, read from the project you already have:
// which room it went to, and the task it started with that task's changes,
// checks and use. Built once per project update, then looked up per row.

export interface PromptOutcome {
  readonly room: string;
  // The id to open that room with: an agent id, or 'coordinator'.
  readonly roomId: string;
  readonly task?: {
    readonly title: string;
    readonly state: AgentTask['state'];
    readonly changed: number;
    readonly checksPassed: number;
    readonly checksFailed: number;
    readonly used?: string;
  };
  // A plan the Planner drafted from this prompt, and where it stands.
  readonly plan?: {
    readonly version: number;
    readonly tasks: number;
    readonly status: 'Waiting for you' | 'Assigned' | 'Replaced' | 'Set aside';
  };
}

const STATE_LABELS: Record<AgentTask['state'], string> = {
  waiting: 'Waiting',
  working: 'Working',
  needs_you: 'Needs you',
  done: 'Done',
  stopped: 'Stopped',
  failed: 'Failed',
};

export function taskStateLabel(state: AgentTask['state']): string {
  return STATE_LABELS[state];
}

export function promptOutcomes(
  project: ProjectResponse,
): (message: Message) => PromptOutcome {
  const projection = project.projection;
  const byOrigin = new Map<string, AgentTask>();
  for (const task of Object.values(projection.tasks)) {
    if (task.originMessageId) byOrigin.set(task.originMessageId, task);
  }
  const planOf = new Map<string, NonNullable<PromptOutcome['plan']>>();
  for (const proposal of Object.values(projection.proposals)) {
    if (proposal.kind !== 'plan' || !proposal.messageId) continue;
    const plan = projection.plans[proposal.payload.planId];
    if (!plan) continue;
    planOf.set(proposal.messageId, {
      version: plan.version,
      tasks: plan.tasks.length,
      status: plan.assignedAtSequence
        ? 'Assigned'
        : plan.supersededByPlanId
          ? 'Replaced'
          : proposal.state === 'open'
            ? 'Waiting for you'
            : 'Set aside',
    });
  }
  // Counted only for the tasks prompts started, in one pass each.
  const started = new Set([...byOrigin.values()].map((task) => task.id));
  const changed = new Map<string, Set<string>>();
  for (const output of Object.values(projection.outputs)) {
    if (!started.has(output.taskId)) continue;
    const files = changed.get(output.taskId) ?? new Set<string>();
    files.add(output.location ?? output.title);
    changed.set(output.taskId, files);
  }
  // The last run of each check decides whether it passed.
  const checks = new Map<string, Map<string, { state: string; at: number }>>();
  for (const check of Object.values(projection.checks)) {
    if (!started.has(check.taskId)) continue;
    const runs = checks.get(check.taskId) ?? new Map();
    const seen = runs.get(check.name);
    if (!seen || check.startedAtSequence > seen.at)
      runs.set(check.name, {
        state: check.state,
        at: check.startedAtSequence,
      });
    checks.set(check.taskId, runs);
  }

  return (message) => {
    const thread = projection.threads[message.threadId];
    const agent = thread?.agentId
      ? projection.agents[thread.agentId]
      : undefined;
    const room = agent?.name ?? 'Planner';
    const roomId = agent?.id ?? 'coordinator';
    const task = byOrigin.get(message.id);
    const plan = planOf.get(message.id);
    if (!task) return plan ? { room, roomId, plan } : { room, roomId };
    const runs = [...(checks.get(task.id)?.values() ?? [])];
    const spend = task.usage ? spendOf(task.usage) : undefined;
    return {
      room,
      roomId,
      task: {
        title: task.title,
        state: task.state,
        changed: changed.get(task.id)?.size ?? 0,
        checksPassed: runs.filter((run) => run.state === 'passed').length,
        checksFailed: runs.filter((run) => run.state === 'failed').length,
        ...(spend && spend.tokens > 0 ? { used: describeSpend(spend) } : {}),
      },
    };
  };
}
