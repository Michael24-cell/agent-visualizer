import { useEffect, useMemo, useState } from 'react';
import {
  CadenceSchema,
  describeCadence,
  type Cadence,
  type ProjectResponse,
} from '@harness/contracts';
import { changeSchedule, createSchedule, markInboxSeen } from './api';
import { inboxItems, liveSchedules } from './inbox-model';
import { taskStateLabel } from './prompt-outcome';

// What came back while you were away, and the work that repeats. Opening
// the inbox marks what is there as seen; the rows stay marked new until
// you close it, so you can still tell what arrived.

export interface RepeatDraft {
  readonly agentId?: string;
  readonly objective: string;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function when(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const time = date.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
  if (date.toDateString() === today.toDateString()) return `today ${time}`;
  return `${date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${time}`;
}

export function InboxView({
  project,
  draft,
  onProject,
  onError,
  onOpenAgent,
}: {
  project: ProjectResponse;
  // A prompt to repeat, from the Prompts list.
  draft?: RepeatDraft | undefined;
  onProject: (next: ProjectResponse) => void;
  onError: (message: string) => void;
  onOpenAgent: (agentId: string) => void;
}) {
  const projectId = project.projection.projectId;
  // What counted as seen when the inbox opened; later arrivals are new too.
  const [seenAtOpen] = useState(() => project.projection.inboxSeenThrough ?? 0);
  const items = useMemo(
    () => inboxItems(project, seenAtOpen),
    [project, seenAtOpen],
  );
  const schedules = liveSchedules(project);

  // Opening marks everything there as seen; so does anything that ends
  // while it stays open.
  const newest = items[0]?.endedAtSequence ?? 0;
  const seen = project.projection.inboxSeenThrough ?? 0;
  useEffect(() => {
    if (newest <= seen) return;
    let active = true;
    markInboxSeen(projectId, newest)
      .then((result) => {
        if (active) onProject(result.project);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
    // onProject is a fresh function each render; the marks are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, newest, seen]);

  return (
    <div className="inbox-view">
      <RepeatForm
        key={draft ? `${draft.agentId ?? ''}:${draft.objective}` : 'blank'}
        project={project}
        draft={draft}
        onProject={onProject}
        onError={onError}
      />
      {schedules.length ? (
        <section className="inbox-section">
          <h3>Repeating</h3>
          <ul className="schedule-list">
            {schedules.map((schedule) => {
              const agent = project.projection.agents[schedule.agentId];
              const last = schedule.runs.at(-1);
              const act = (action: 'pause' | 'resume' | 'remove') =>
                void changeSchedule(
                  projectId,
                  schedule.id,
                  schedule.lastSequence,
                  action,
                )
                  .then((result) => onProject(result.project))
                  .catch((error: unknown) =>
                    onError(
                      error instanceof Error ? error.message : 'Not changed.',
                    ),
                  );
              return (
                <li
                  key={schedule.id}
                  className={`schedule-row state-${schedule.state}`}
                >
                  <p className="schedule-objective">{schedule.objective}</p>
                  <p className="schedule-meta">
                    {agent?.name ?? 'Agent'} ·{' '}
                    {describeCadence(schedule.cadence)} ·{' '}
                    {schedule.state === 'paused'
                      ? 'paused'
                      : `next ${when(schedule.nextRunAt)}`}
                  </p>
                  {last ? (
                    <p className="schedule-meta">
                      Last run {when(last.at)}:{' '}
                      {last.outcome === 'started'
                        ? 'started'
                        : `skipped, ${last.reason ?? 'no reason given'}`}
                    </p>
                  ) : null}
                  <div className="schedule-actions">
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        act(schedule.state === 'paused' ? 'resume' : 'pause')
                      }
                    >
                      {schedule.state === 'paused' ? 'Resume' : 'Pause'}
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => act('remove')}
                    >
                      Remove
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="inbox-note">
            Runs while Harness is open on this computer, on the agent’s own
            account. A run missed while it was closed happens once when it opens
            again.
          </p>
        </section>
      ) : null}
      <section className="inbox-section">
        <h3>Results</h3>
        {items.length === 0 ? (
          <p className="inbox-note">
            Nothing has finished yet. When a task ends, its result shows here.
          </p>
        ) : (
          <ol className="inbox-list">
            {items.map((item) => (
              <li
                key={item.taskId}
                className={`inbox-row ${item.isNew ? 'is-new' : ''}`}
              >
                <button
                  type="button"
                  className="inbox-open"
                  onClick={() => onOpenAgent(item.agentId)}
                >
                  <span className="inbox-title">
                    {item.isNew ? (
                      <b className="inbox-dot" aria-label="New" />
                    ) : null}
                    {item.title}
                  </span>
                  <span className={`inbox-state state-${item.state}`}>
                    {taskStateLabel(item.state)}
                    {item.scheduleId ? ' · repeat' : ''} · {item.agentName}
                  </span>
                  <span className="inbox-facts">
                    {[
                      item.changed
                        ? `${item.changed} file${item.changed === 1 ? '' : 's'} changed`
                        : 'no file changes',
                      item.checksPassed || item.checksFailed
                        ? `checks ${item.checksPassed} passed${item.checksFailed ? `, ${item.checksFailed} failed` : ''}`
                        : undefined,
                      item.used,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {item.state !== 'done' && item.endReason ? (
                    <span className="inbox-reason">{item.endReason}</span>
                  ) : null}
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

type CadenceKind = Cadence['kind'];

function RepeatForm({
  project,
  draft,
  onProject,
  onError,
}: {
  project: ProjectResponse;
  draft?: RepeatDraft | undefined;
  onProject: (next: ProjectResponse) => void;
  onError: (message: string) => void;
}) {
  const agents = Object.values(project.projection.agents).sort(
    (a, b) => a.createdAtSequence - b.createdAtSequence,
  );
  const [open, setOpen] = useState(Boolean(draft));
  const [agentId, setAgentId] = useState(
    draft?.agentId && project.projection.agents[draft.agentId]
      ? draft.agentId
      : (agents[0]?.id ?? ''),
  );
  const [objective, setObjective] = useState(draft?.objective ?? '');
  const [kind, setKind] = useState<CadenceKind>('weekdays');
  const [at, setAt] = useState('09:00');
  const [day, setDay] = useState(1);
  const [every, setEvery] = useState(4);
  const [saving, setSaving] = useState(false);
  const cadence = CadenceSchema.safeParse(
    kind === 'hourly'
      ? { kind, every }
      : kind === 'weekly'
        ? { kind, day, at }
        : { kind, at },
  );
  const ready = cadence.success && objective.trim() && agentId;

  if (!open) {
    return (
      <button
        type="button"
        className="secondary-action small inbox-add"
        disabled={!agents.length}
        onClick={() => setOpen(true)}
      >
        Repeat a task…
      </button>
    );
  }
  const save = async () => {
    if (!cadence.success) return;
    setSaving(true);
    try {
      const result = await createSchedule(project.projection.projectId, {
        expectedSequence: project.projection.lastSequence,
        agentId,
        objective: objective.trim(),
        cadence: cadence.data,
      });
      onProject(result.project);
      setOpen(false);
      setObjective('');
    } catch (error) {
      onError(error instanceof Error ? error.message : 'It was not saved.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="repeat-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h3>Repeat a task</h3>
      <label>
        <span>What to do each time</span>
        <textarea
          rows={3}
          value={objective}
          maxLength={2000}
          placeholder="For example: check the job boards for new postings and list the ones that match"
          onChange={(event) => setObjective(event.target.value)}
        />
      </label>
      <div className="repeat-row">
        <label>
          <span>Agent</span>
          <select
            value={agentId}
            onChange={(event) => setAgentId(event.target.value)}
          >
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>How often</span>
          <select
            value={kind}
            onChange={(event) => setKind(event.target.value as CadenceKind)}
          >
            <option value="weekdays">Weekdays</option>
            <option value="daily">Every day</option>
            <option value="weekly">Once a week</option>
            <option value="hourly">Every few hours</option>
          </select>
        </label>
        {kind === 'weekly' ? (
          <label>
            <span>Day</span>
            <select
              value={day}
              onChange={(event) => setDay(Number(event.target.value))}
            >
              {DAYS.map((name, index) => (
                <option key={name} value={index}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {kind === 'hourly' ? (
          <label>
            <span>Every</span>
            <select
              value={every}
              onChange={(event) => setEvery(Number(event.target.value))}
            >
              {[1, 2, 3, 4, 6, 8, 12, 24].map((hours) => (
                <option key={hours} value={hours}>
                  {hours} hour{hours === 1 ? '' : 's'}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            <span>At</span>
            <input
              type="time"
              value={at}
              onChange={(event) => setAt(event.target.value)}
            />
          </label>
        )}
      </div>
      <p className="inbox-note">
        {cadence.success ? `${describeCadence(cadence.data)}. ` : ''}Each run is
        a new task for that agent and counts toward its account’s limits.
      </p>
      <div className="schedule-actions">
        <button
          type="submit"
          className="primary-action small"
          disabled={!ready || saving}
        >
          Repeat it
        </button>
        <button
          type="button"
          className="secondary-action small"
          onClick={() => setOpen(false)}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
