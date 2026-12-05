import type { HeadroomWindow, PlanHeadroom } from '@harness/contracts';

export const ENGINE_NAMES: Record<PlanHeadroom['engine'], string> = {
  claude: 'Claude',
  codex: 'Codex',
};

export const WINDOW_NAMES: Record<HeadroomWindow['kind'], string> = {
  five_hour: '5-hour',
  weekly: 'Weekly',
};

export function planName(plan: PlanHeadroom): string {
  const tier = plan.plan
    ? ` ${plan.plan.charAt(0).toUpperCase()}${plan.plan.slice(1)}`
    : '';
  return `${ENGINE_NAMES[plan.engine]}${tier}`;
}

// What is left of the tightest window.
export function percentLeft(plan: PlanHeadroom): number | undefined {
  if (plan.windows.length === 0) return undefined;
  const used = Math.max(...plan.windows.map((window) => window.usedPercent));
  return Math.max(0, Math.round(100 - used));
}

export function resetLabel(resetsAt: string, now = new Date()): string {
  const at = new Date(resetsAt);
  const time = at.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
  if (at.getTime() - now.getTime() < 20 * 60 * 60 * 1000) return time;
  return `${at.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}
