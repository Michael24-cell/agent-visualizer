import { query } from '@anthropic-ai/claude-agent-sdk';
import {
  headroomWindow,
  type HeadroomWindow,
  type PlanHeadroom,
} from '@harness/contracts';

// How much of the Claude plan's limits is used, read the way Claude
// Code's /usage reads it. No prompt is sent, so no model runs and nothing
// counts against the plan. The SDK marks this call experimental; if it
// changes, the reader answers undefined and the meters simply hide.

export type UsageSource = () => Promise<unknown>;

const NEVER_ASKED: AsyncIterable<never> = {
  [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
};

export const sdkUsageSource: UsageSource = async () => {
  const abortController = new AbortController();
  const session = query({
    prompt: NEVER_ASKED,
    options: {
      abortController,
      persistSession: false,
      settingSources: [],
      tools: [],
    },
  });
  const timeout = setTimeout(() => abortController.abort(), 15_000);
  try {
    return await session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(
      { skipBehaviors: true },
    );
  } finally {
    clearTimeout(timeout);
    session.close();
  }
};

interface UsageRow {
  kind?: unknown;
  percent?: unknown;
  resets_at?: unknown;
  severity?: unknown;
}

interface UsageAnswer {
  subscription_type?: unknown;
  rate_limits_available?: unknown;
  rate_limits?: {
    limits?: UsageRow[] | null;
    five_hour?: { utilization?: unknown; resets_at?: unknown } | null;
    seven_day?: { utilization?: unknown; resets_at?: unknown } | null;
  } | null;
}

const ROW_KINDS: Record<string, HeadroomWindow['kind']> = {
  session: 'five_hour',
  weekly_all: 'weekly',
};

export function claudeHeadroom(raw: unknown): PlanHeadroom | undefined {
  const answer = (raw ?? {}) as UsageAnswer;
  const limits = answer.rate_limits;
  if (answer.rate_limits_available !== true || !limits) return undefined;
  let windows: HeadroomWindow[] = [];
  // The server's own rows first; the older fixed fields if it sent none.
  for (const row of limits.limits ?? []) {
    const kind = typeof row.kind === 'string' ? ROW_KINDS[row.kind] : undefined;
    const window = kind && headroomWindow(kind, row.percent, row.resets_at);
    if (window && !windows.some((seen) => seen.kind === kind)) {
      windows.push(window);
    }
  }
  if (windows.length === 0) {
    windows = [
      headroomWindow(
        'five_hour',
        limits.five_hour?.utilization,
        limits.five_hour?.resets_at,
      ),
      headroomWindow(
        'weekly',
        limits.seven_day?.utilization,
        limits.seven_day?.resets_at,
      ),
    ].filter((window) => window !== undefined);
  }
  windows.sort((a) => (a.kind === 'five_hour' ? -1 : 1));
  const plan = answer.subscription_type;
  return {
    engine: 'claude',
    ...(typeof plan === 'string' && /^[a-z_-]{1,20}$/i.test(plan)
      ? { plan: plan.toLowerCase() }
      : {}),
    windows,
    limited: windows.some((window) => window.usedPercent >= 100),
  };
}

export async function readClaudeLimits(
  source: UsageSource = sdkUsageSource,
): Promise<PlanHeadroom | undefined> {
  try {
    return claudeHeadroom(await source());
  } catch {
    return undefined;
  }
}
