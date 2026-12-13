import type { Message, ProjectResponse } from '@harness/contracts';
import type { LiveTarget } from './live';

// Two small helps for the message box, neither of which runs a model:
// walking back through what you sent in this room (↑ / ↓), and one likely
// next message you can take with Tab.

// What you sent in this room, newest last, without repeats in a row.
export function sentPrompts(messages: readonly Message[]): string[] {
  const out: string[] = [];
  for (const message of messages) {
    if (message.author.role !== 'user') continue;
    if (out.at(-1) !== message.body) out.push(message.body);
  }
  return out;
}

export interface Recall {
  // Position in the history, counted back from the newest (0 = newest).
  // Undefined while you are typing your own draft.
  readonly back: number | undefined;
  // What you had typed before you started walking back.
  readonly draft: string;
}

export const NO_RECALL: Recall = { back: undefined, draft: '' };

// One step older or newer. Returns the text to show and the new position,
// or undefined when there is nowhere to go.
export function recallStep(
  history: readonly string[],
  recall: Recall,
  value: string,
  direction: 'older' | 'newer',
): { recall: Recall; value: string } | undefined {
  if (direction === 'older') {
    const back = recall.back === undefined ? 0 : recall.back + 1;
    if (back >= history.length) return undefined;
    return {
      recall: { back, draft: recall.back === undefined ? value : recall.draft },
      value: history[history.length - 1 - back]!,
    };
  }
  if (recall.back === undefined) return undefined;
  if (recall.back === 0) {
    return { recall: NO_RECALL, value: recall.draft };
  }
  const back = recall.back - 1;
  return {
    recall: { back, draft: recall.draft },
    value: history[history.length - 1 - back]!,
  };
}

// ↑ walks back only from the first line (or an empty box), and ↓ forward
// only from the last line, so moving the cursor in a long message still
// works the usual way.
export function caretAllowsRecall(
  value: string,
  start: number,
  end: number,
  direction: 'older' | 'newer',
): boolean {
  if (start !== end) return false;
  if (direction === 'older') return !value.slice(0, start).includes('\n');
  return !value.slice(end).includes('\n');
}

const ACTIVE = ['waiting', 'working', 'needs_you'];

function clip(text: string, max = 80): string {
  const line = text.split('\n')[0]!.trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

// The likeliest next message for this room, read from the project's state.
// Only things the room understands: answers the Planner's intake reads,
// a work request it turns into a plan, or work for an idle agent.
export function suggestNext(
  project: ProjectResponse,
  target: LiveTarget,
): string | undefined {
  const projection = project.projection;
  if (target.kind === 'coordinator') {
    const open = Object.values(projection.proposals).some(
      (proposal) => proposal.state === 'open',
    );
    if (open) return undefined;
    const brief = projection.brief;
    const order = [
      'goal',
      'scope',
      'doneMeans',
      'constraints',
      'checks',
      'audience',
    ] as const;
    // At quick start only a missing goal is still asked.
    const quick = projection.project.planningDepth === 'quick';
    const pending = order.find(
      (id) =>
        (!quick || id === 'goal') &&
        ['missing', 'inferred'].includes(brief.fields[id].state),
    );
    if (pending) {
      const field = brief.fields[pending];
      if (field.state === 'inferred') return 'yes';
      // The intake question for these says "skip" is fine.
      if (['constraints', 'checks', 'audience'].includes(pending))
        return 'skip';
      return undefined;
    }
    const anyWork =
      Object.keys(projection.tasks).length > 0 ||
      Object.keys(projection.plans).length > 0;
    const goal = brief.fields.goal.value;
    if (!anyWork && goal) return `Build this: ${clip(goal, 120)}`;
    return undefined;
  }

  const agent = target.agent;
  if (ACTIVE.includes(agent.work)) return undefined;
  const task = agent.currentTaskId
    ? projection.tasks[agent.currentTaskId]
    : undefined;
  if (!task || ACTIVE.includes(task.state)) return undefined;
  if (task.state === 'failed') {
    return `Fix what stopped "${clip(task.title, 60)}" and finish it`;
  }
  // The last run of each check decides whether it is failing now.
  const latest = new Map<string, { state: string; at: number }>();
  for (const check of Object.values(projection.checks)) {
    if (check.taskId !== task.id) continue;
    const seen = latest.get(check.name);
    if (!seen || check.startedAtSequence > seen.at)
      latest.set(check.name, {
        state: check.state,
        at: check.startedAtSequence,
      });
  }
  const failing = [...latest.entries()].find(
    ([, run]) => run.state === 'failed',
  );
  if (failing) return `Fix the failing ${clip(failing[0], 50)} check`;
  const changed = Object.values(projection.outputs).some(
    (output) => output.taskId === task.id,
  );
  if (changed && latest.size === 0)
    return 'Run the project checks on what you just changed and fix what fails';
  return undefined;
}
