import {
  OUTSIDE_TOOL_NAMES,
  spendOf,
  type OutsideTool,
  type ProjectResponse,
  type Spend,
  type UsageBucket,
  type UsageReport,
  type UsageTotals,
} from '@harness/contracts';

// The Usage view's numbers, from the hourly report and the project.

// Bars are stacked by what the tokens count against, since that is what
// runs out: the Claude plan, the ChatGPT plan, or anything else.
export type UsageKind = 'claude' | 'chatgpt' | 'other';
export const USAGE_KINDS: readonly UsageKind[] = ['claude', 'chatgpt', 'other'];
export const KIND_LABELS: Record<UsageKind, string> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  other: 'Other models',
};

export function kindOf(provider: UsageBucket['provider']): UsageKind {
  if (provider === 'anthropic') return 'claude';
  if (provider === 'chatgpt') return 'chatgpt';
  return 'other';
}

const tokensOf = (bucket: UsageBucket) =>
  bucket.inputTokens + bucket.outputTokens;

export interface UsageDay {
  // Local midnight.
  readonly day: Date;
  readonly byKind: Record<UsageKind, number>;
  readonly total: number;
}

function midnight(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

// One entry per local day, oldest first, ending today; empty days included.
export function dailyUsage(
  report: UsageReport,
  days: number,
  now = new Date(),
): UsageDay[] {
  const today = midnight(now);
  const result = Array.from({ length: days }, (_, index) => {
    const day = new Date(today);
    day.setDate(today.getDate() - (days - 1 - index));
    return {
      day,
      byKind: { claude: 0, chatgpt: 0, other: 0 },
      total: 0,
    };
  });
  const index = new Map(result.map((entry, i) => [entry.day.getTime(), i]));
  for (const bucket of report.buckets) {
    const at = midnight(new Date(`${bucket.hour}:00:00Z`)).getTime();
    const slot = index.get(at);
    if (slot === undefined) continue;
    const entry = result[slot]!;
    const tokens = tokensOf(bucket);
    entry.byKind[kindOf(bucket.provider)] += tokens;
    entry.total += tokens;
  }
  return result;
}

function totalsByModel(
  buckets: readonly UsageBucket[],
): Record<string, UsageTotals> {
  const totals: Record<string, UsageTotals> = {};
  for (const bucket of buckets) {
    const key = `${bucket.modelId}`;
    const before = totals[key];
    totals[key] = {
      provider: bucket.provider,
      inputTokens: (before?.inputTokens ?? 0) + bucket.inputTokens,
      outputTokens: (before?.outputTokens ?? 0) + bucket.outputTokens,
    };
  }
  return totals;
}

export function windowSpend(report: UsageReport): Spend {
  return spendOf(totalsByModel(report.buckets));
}

export interface AgentUsage {
  readonly id: string;
  readonly name: string;
  readonly tokens: number;
  readonly calls: number;
  readonly spend: Spend;
}

// Who used it in the window, most first. The Planner's own calls count too.
export function usageByAgent(
  report: UsageReport,
  project: ProjectResponse,
): AgentUsage[] {
  const groups = new Map<string, UsageBucket[]>();
  for (const bucket of report.buckets) {
    const id =
      bucket.agentId ?? (bucket.tool ? `tool:${bucket.tool}` : 'planner');
    const list = groups.get(id) ?? [];
    list.push(bucket);
    groups.set(id, list);
  }
  return [...groups.entries()]
    .map(([id, buckets]) => ({
      id,
      name:
        id === 'planner'
          ? 'Planner'
          : id.startsWith('tool:')
            ? `${OUTSIDE_TOOL_NAMES[id.slice(5) as OutsideTool]}, outside Harness`
            : (project.projection.agents[id]?.name ?? 'Removed agent'),
      tokens: buckets.reduce((sum, bucket) => sum + tokensOf(bucket), 0),
      calls: buckets.reduce((sum, bucket) => sum + bucket.calls, 0),
      spend: spendOf(totalsByModel(buckets)),
    }))
    .sort((a, b) => b.tokens - a.tokens);
}

export interface TaskUsage {
  readonly id: string;
  readonly title: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly spend: Spend;
}

// The tasks that used the most, over the whole project.
export function heaviestTasks(
  project: ProjectResponse,
  count = 5,
): TaskUsage[] {
  const projection = project.projection;
  return Object.values(projection.tasks)
    .filter((task) => task.usage)
    .map((task) => ({
      id: task.id,
      title: task.title,
      agentId: task.agentId,
      agentName: projection.agents[task.agentId]?.name ?? 'Agent',
      spend: spendOf(task.usage),
    }))
    .filter((task) => task.spend.tokens > 0)
    .sort((a, b) => b.spend.tokens - a.spend.tokens)
    .slice(0, count);
}

// Input re-read from the prompt cache each turn. It is in the totals,
// like everything the work used, but it is the same text read again, so
// it is shown on its own to keep a big total from misleading.
export function cachedInput(report: UsageReport): number {
  return report.buckets.reduce(
    (sum, bucket) => sum + (bucket.cachedInputTokens ?? 0),
    0,
  );
}
