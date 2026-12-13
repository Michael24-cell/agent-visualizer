import type { ProjectResponse } from '@harness/contracts';

// The panel that fits where the project is: the Overview while it is being
// set up, the Plan while one waits for you, the Map while agents work, and
// Review once work has failed or finished. Idle keeps whatever is open.
export type StagePanel = 'brief' | 'plan' | 'map' | 'review';

export function stagePanel(
  status: ProjectResponse['summary']['status'],
): StagePanel | undefined {
  switch (status) {
    case 'intake':
      return 'brief';
    case 'planning':
      return 'plan';
    case 'working':
    case 'needs_you':
      return 'map';
    case 'reviewing':
    case 'complete':
    case 'partially_stopped':
      return 'review';
    default:
      return undefined;
  }
}

// Following only happens where the panel fits beside the conversation
// without folding the sidebar away.
export const FOLLOW_MIN_WIDTH = 1100;

export function roomToFollow(): boolean {
  return typeof window !== 'undefined' && window.innerWidth > FOLLOW_MIN_WIDTH;
}
