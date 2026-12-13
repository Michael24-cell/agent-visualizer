import { useMemo, useState } from 'react';
import { planCheckIn, type ProjectResponse } from '@harness/contracts';
import { decidePlanCheckIn } from './api';

// After a stretch of work: what the Plan would say about it. Built from
// the tasks that finished, with no model call; nothing changes until you
// apply it.
export function PlanCheckInCard({
  project,
  onProject,
  onError,
}: {
  project: ProjectResponse;
  onProject: (next: ProjectResponse) => void;
  onError: (message: string) => void;
}) {
  const check = useMemo(
    () => planCheckIn(project.projection),
    [project.projection],
  );
  const [busy, setBusy] = useState(false);
  if (!check || check.changes.length === 0) return null;

  const decide = async (decision: 'apply' | 'ignore') => {
    setBusy(true);
    try {
      const result = await decidePlanCheckIn(
        project.projection.projectId,
        check.through,
        decision,
      );
      onProject(result.project);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Not changed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="plan-check-in" aria-label="Plan check-in">
      <h3>
        {check.finished} task{check.finished === 1 ? '' : 's'} finished since
        the Plan was last brought up to date
      </h3>
      <p className="plan-check-in-lead">Suggested changes to the Plan:</p>
      <ul>
        {check.markedDone.map((line) => (
          <li key={`done:${line}`}>
            <span className="plan-check-in-kind">Done</span>
            {line}
          </li>
        ))}
        {check.added.map((line) => (
          <li key={`add:${line}`}>
            <span className="plan-check-in-kind">New feature</span>
            {line}
          </li>
        ))}
        {check.risks.map((line) => (
          <li key={`risk:${line}`}>
            <span className="plan-check-in-kind">Risk</span>
            {line}
          </li>
        ))}
      </ul>
      <div className="plan-check-in-actions">
        <button
          type="button"
          className="primary-action small"
          disabled={busy}
          onClick={() => void decide('apply')}
        >
          Update the Plan
        </button>
        <button
          type="button"
          className="link-button"
          disabled={busy}
          onClick={() => void decide('ignore')}
        >
          Not now
        </button>
      </div>
    </section>
  );
}
