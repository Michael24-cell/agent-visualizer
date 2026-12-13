import type { AgentTask, PlanSectionId } from './project.js';
import type { ProjectProjection } from './project-projection.js';

// After a stretch of work, the Plan should say what was done. A check-in
// suggests the edits from what Harness already recorded (which tasks
// finished, how, and what they were for), with no model call: features
// a finished task covered are marked done, work beyond the plan is added
// as done, and failures go under Risks. You apply it or ignore it; either
// way the next check-in starts after this work.

// Finished tasks that make a stretch, unless all the work is finished.
export const CHECK_IN_AFTER = 3;
export const DONE_SUFFIX = ' (done)';
// Lines one check-in may add to a section, so it stays a summary.
const ADDED_MAX = 8;
const LINE_MAX = 500;

export interface PlanCheckInChange {
  readonly sectionId: Extract<PlanSectionId, 'features' | 'risks'>;
  readonly lines: string[];
}

export interface PlanCheckIn {
  // The newest finished task's end; pass it back to apply or ignore.
  readonly through: number;
  readonly finished: number;
  readonly markedDone: string[];
  readonly added: string[];
  readonly risks: string[];
  readonly changes: PlanCheckInChange[];
}

const FINISHED = new Set(['done', 'failed', 'stopped']);

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const isDone = (line: string) => line.endsWith(DONE_SUFFIX);
const bare = (line: string) =>
  (isDone(line) ? line.slice(0, -DONE_SUFFIX.length) : line)
    .trim()
    .toLowerCase();

// The same loose match the Planner uses to tell planned work from new:
// the feature's words appear in the task, or the task's title in the
// feature.
function covers(task: AgentTask, line: string): boolean {
  const feature = bare(line);
  if (!feature) return false;
  const text = `${task.title}\n${task.objective}`.toLowerCase();
  const title = task.title.trim().toLowerCase();
  return (
    text.includes(feature) || (title.length >= 8 && feature.includes(title))
  );
}

export function planCheckIn(
  projection: ProjectProjection,
): PlanCheckIn | undefined {
  const since = projection.planCheckedThrough ?? 0;
  const tasks = Object.values(projection.tasks);
  const ended = tasks
    .filter(
      (task) =>
        FINISHED.has(task.state) &&
        task.endedAtSequence !== undefined &&
        task.endedAtSequence > since,
    )
    .sort((a, b) => a.endedAtSequence! - b.endedAtSequence!);
  if (ended.length === 0) return undefined;
  const stillGoing = tasks.some((task) => !FINISHED.has(task.state));
  if (ended.length < CHECK_IN_AFTER && stillGoing) return undefined;

  // Repeats run the same work again; they are not plan progress.
  const repeats = new Set(
    Object.values(projection.schedules ?? {}).flatMap((schedule) =>
      schedule.runs.flatMap((run) => (run.taskId ? [run.taskId] : [])),
    ),
  );
  const work = ended.filter((task) => !repeats.has(task.id));
  const done = work.filter((task) => task.state === 'done');

  const features = projection.planDocument.sections.features?.lines ?? [];
  const markedDone: string[] = [];
  const nextFeatures = features.map((line) => {
    if (isDone(line) || !done.some((task) => covers(task, line))) return line;
    markedDone.push(line);
    return clip(`${line}${DONE_SUFFIX}`, LINE_MAX);
  });
  const known = new Set(features.map(bare));
  const added: string[] = [];
  for (const task of done) {
    if (added.length === ADDED_MAX) break;
    if (features.some((line) => covers(task, line))) continue;
    const key = task.title.trim().toLowerCase();
    if (known.has(key)) continue;
    known.add(key);
    added.push(clip(`${task.title.trim()}${DONE_SUFFIX}`, LINE_MAX));
  }

  const risksNow = projection.planDocument.sections.risks?.lines ?? [];
  const riskKeys = new Set(risksNow.map((line) => line.toLowerCase()));
  const risks: string[] = [];
  for (const task of work) {
    if (risks.length === ADDED_MAX) break;
    if (task.state === 'done') continue;
    // Tried again and finished since: no longer a risk.
    const retried = done.some(
      (later) =>
        later.title === task.title &&
        later.endedAtSequence! > task.endedAtSequence!,
    );
    if (retried) continue;
    const line = clip(
      `${task.title.trim()}: ${task.state === 'failed' ? 'failed' : 'stopped'}${
        task.endReason
          ? `. ${clip(task.endReason.replace(/\s+/g, ' '), 200)}`
          : ''
      }`,
      LINE_MAX,
    );
    if (riskKeys.has(line.toLowerCase())) continue;
    riskKeys.add(line.toLowerCase());
    risks.push(line);
  }

  const changes: PlanCheckInChange[] = [];
  if (markedDone.length || added.length) {
    changes.push({ sectionId: 'features', lines: [...nextFeatures, ...added] });
  }
  if (risks.length) {
    changes.push({ sectionId: 'risks', lines: [...risksNow, ...risks] });
  }
  return {
    through: ended.at(-1)!.endedAtSequence!,
    finished: ended.length,
    markedDone,
    added,
    risks,
    changes,
  };
}
