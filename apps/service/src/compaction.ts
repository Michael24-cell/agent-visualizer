import type { ProjectProjection, TaskId } from '@harness/contracts';
import { isTerminalTaskState } from '@harness/domain';

// Keeps the live project small however long it runs. Every read, search
// and line diff an agent produces lands in the live project, which is
// written, cached and sent to the screen as one piece; in a project used
// for months that detail is almost all of it, and almost none of it is
// looked at again. Finished tasks beyond the most recent few give it up:
// the task keeps its summary, every check run and file change (without
// line diffs), spend and undo record, so Map, Review, catch-up notes and
// Undo read the same facts; the detail stays in the event log, read back
// when someone opens that task.

// Finished tasks that keep their full detail.
export const KEEP_DETAILED = 12;
// How far past that before compacting, so it happens in batches rather
// than on every task that ends.
export const COMPACT_SLACK = 8;

export function tasksToCompact(projection: ProjectProjection): TaskId[] {
  const finished = Object.values(projection.tasks).filter(
    (task) => isTerminalTaskState(task.state) && !task.compacted,
  );
  if (finished.length <= KEEP_DETAILED + COMPACT_SLACK) return [];
  return finished
    .sort(
      (a, b) =>
        (a.endedAtSequence ?? a.createdAtSequence) -
        (b.endedAtSequence ?? b.createdAtSequence),
    )
    .slice(0, finished.length - KEEP_DETAILED)
    .map((task) => task.id);
}
