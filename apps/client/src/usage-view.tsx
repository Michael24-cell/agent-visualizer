import { useEffect, useMemo, useRef, useState } from 'react';
import {
  OUTSIDE_TOOL_NAMES,
  describeSpend,
  formatTokens,
  projectSpend,
  type ProjectResponse,
  type UsageReport,
} from '@harness/contracts';
import { readUsage } from './api';
import { PlanDetail } from './plan-meters';
import { useHeadroom } from './use-headroom';
import {
  KIND_LABELS,
  USAGE_KINDS,
  dailyUsage,
  heaviestTasks,
  usageByAgent,
  cachedInput,
  windowSpend,
  type UsageDay,
  type UsageKind,
} from './usage-model';

// Where the tokens went: your plans' limits, tokens per day by plan, who
// used them, and the heaviest tasks. Read from the project's own records;
// looking costs nothing.

const RANGES = [7, 14, 30] as const;

function dayLabel(day: Date, long = false): string {
  return day.toLocaleDateString(
    [],
    long
      ? { weekday: 'short', month: 'short', day: 'numeric' }
      : { month: 'numeric', day: 'numeric' },
  );
}

export function UsageView({
  project,
  onOpenAgent,
}: {
  project: ProjectResponse;
  onOpenAgent: (agentId: string) => void;
}) {
  const projectId = project.projection.projectId;
  const [days, setDays] = useState<(typeof RANGES)[number]>(14);
  const folder = project.projection.project.repository?.path;
  // Reading Claude Code's and Codex's own records is your choice; it is
  // remembered in this browser.
  const [outside, setOutside] = useState(
    () => localStorage.getItem(OUTSIDE_KEY) === '1',
  );
  const withOutside = outside && Boolean(folder);
  const [report, setReport] = useState<UsageReport>();
  const [failed, setFailed] = useState(false);
  const headroom = useHeadroom();

  // Refetch when the project moves, at most every few seconds while work
  // is reporting usage turn by turn.
  const sequence = project.projection.lastSequence;
  const lastLoad = useRef(0);
  // A new range or project loads at once; only live updates wait.
  const loadedFor = useRef('');
  useEffect(() => {
    const key = `${projectId}:${days}:${String(withOutside)}`;
    const fresh = loadedFor.current !== key;
    loadedFor.current = key;
    let active = true;
    const load = () =>
      readUsage(projectId, days, withOutside)
        .then((next) => {
          if (!active) return;
          lastLoad.current = Date.now();
          setReport(next);
          setFailed(false);
        })
        .catch(() => active && setFailed(true));
    const wait = fresh
      ? 0
      : Math.max(0, 4_000 - (Date.now() - lastLoad.current));
    const timer = setTimeout(load, wait);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [projectId, days, sequence, withOutside]);

  const allTime = useMemo(
    () => projectSpend(project.projection).total,
    [project.projection],
  );
  const heaviest = useMemo(() => heaviestTasks(project), [project]);
  const daily = useMemo(
    () => (report ? dailyUsage(report, days) : undefined),
    [report, days],
  );
  const agents = useMemo(
    () => (report ? usageByAgent(report, project) : []),
    [report, project],
  );
  const cached = useMemo(() => (report ? cachedInput(report) : 0), [report]);
  const inWindow = useMemo(
    () => (report ? windowSpend(report) : undefined),
    [report],
  );

  return (
    <div className="usage-view">
      {headroom?.plans.length ? (
        <section className="usage-section" aria-label="Plan limits">
          <h3>Plan limits</h3>
          {headroom.plans.map((plan) => (
            <PlanDetail key={plan.engine} plan={plan} />
          ))}
          <p className="usage-note">
            Read from each plan, as /usage does. Checking costs nothing.
          </p>
        </section>
      ) : null}

      <section className="usage-section" aria-label="Tokens per day">
        <div className="usage-head">
          <h3>Tokens per day</h3>
          <div className="usage-ranges" role="group" aria-label="Range">
            {RANGES.map((range) => (
              <button
                key={range}
                type="button"
                aria-pressed={days === range}
                onClick={() => setDays(range)}
              >
                {range} days
              </button>
            ))}
          </div>
        </div>
        {failed && !report ? (
          <p className="usage-note">Usage could not be read. Try again.</p>
        ) : !daily || !inWindow ? (
          <p className="usage-note">Reading usage…</p>
        ) : (
          <>
            <p className="usage-total">
              <strong>{formatTokens(inWindow.tokens)}</strong> tokens in the
              last {days} days
            </p>
            {inWindow.tokens > 0 ? (
              <p className="usage-note">{describeSpend(inWindow)}</p>
            ) : null}
            {cached > 0 ? (
              <p className="usage-note">
                {formatTokens(cached)} of these (
                {Math.round((cached / Math.max(1, inWindow.tokens)) * 100)}%)
                are cached input: the conversation so far, read again on each
                turn. Fresh input and replies are{' '}
                {formatTokens(Math.max(0, inWindow.tokens - cached))}.
              </p>
            ) : null}
            <DayChart days={daily} />
          </>
        )}
        <label className="usage-outside">
          <input
            type="checkbox"
            checked={withOutside}
            disabled={!folder}
            onChange={(event) => {
              setOutside(event.target.checked);
              localStorage.setItem(
                OUTSIDE_KEY,
                event.target.checked ? '1' : '0',
              );
            }}
          />
          <span>
            Include Claude Code and Codex used directly in this folder
          </span>
        </label>
        {withOutside && report?.outside ? (
          <p className="usage-note">
            {outsideFound(report.outside)} Read from their records on this
            computer: token counts only, never what was said.
          </p>
        ) : !folder ? (
          <p className="usage-note">
            Attach a folder to include Claude Code and Codex used there.
          </p>
        ) : null}
      </section>

      {agents.length ? (
        <section className="usage-section" aria-label="By agent">
          <h3>By agent, last {days} days</h3>
          <table className="usage-table">
            <thead>
              <tr>
                <th scope="col">Who</th>
                <th scope="col">Tokens</th>
                <th scope="col">Calls</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((agent) => (
                <tr key={agent.id}>
                  <th scope="row">
                    {agent.id === 'planner' || agent.id.startsWith('tool:') ? (
                      agent.name
                    ) : (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => onOpenAgent(agent.id)}
                      >
                        {agent.name}
                      </button>
                    )}
                  </th>
                  <td>{formatTokens(agent.tokens)}</td>
                  <td>{agent.calls}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      <section className="usage-section" aria-label="Heaviest tasks">
        <h3>Heaviest tasks</h3>
        {heaviest.length === 0 ? (
          <p className="usage-note">
            No task has used a model yet. Practice agents use none.
          </p>
        ) : (
          <ol className="usage-tasks">
            {heaviest.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  className="usage-task"
                  onClick={() => onOpenAgent(task.agentId)}
                >
                  <span className="usage-task-title">{task.title}</span>
                  <span className="usage-note">
                    {task.agentName} · {describeSpend(task.spend)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
        <p className="usage-note">
          Whole project so far: {describeSpend(allTime)}. On Claude Pro and
          ChatGPT Plus you are not charged per token; list prices are shown to
          compare tasks.
        </p>
      </section>
    </div>
  );
}

// Stacked bars, one per day, by plan. Hovering or focusing a day reads it
// out above the chart; the same numbers are in the table beneath.
const OUTSIDE_KEY = 'harness.usage.outside';

function outsideFound(tools: NonNullable<UsageReport['outside']>): string {
  const parts = tools.map(({ tool, sessions }) =>
    sessions
      ? `${OUTSIDE_TOOL_NAMES[tool]}: ${sessions} session${sessions === 1 ? '' : 's'}`
      : `${OUTSIDE_TOOL_NAMES[tool]}: none here`,
  );
  const approximate = tools.some((tool) => tool.approximate)
    ? ' The Codex app keeps one total per conversation, so those count on the day it was last used.'
    : '';
  return `${parts.join(' · ')}.${approximate}`;
}

function DayChart({ days }: { days: readonly UsageDay[] }) {
  const [focus, setFocus] = useState<number>();
  const max = Math.max(1, ...days.map((day) => day.total));
  const kinds = USAGE_KINDS.filter((kind) =>
    days.some((day) => day.byKind[kind] > 0),
  );
  const width = 320;
  const height = 120;
  const slot = width / days.length;
  const bar = Math.max(4, Math.min(18, slot - 4));
  const shown = focus === undefined ? undefined : days[focus];
  const labelEvery = days.length > 14 ? 7 : days.length > 7 ? 2 : 1;

  if (kinds.length === 0) {
    return (
      <p className="usage-note">
        No model calls in this range. Practice agents use none.
      </p>
    );
  }
  return (
    <figure className="usage-chart">
      <p className="usage-readout" aria-live="polite">
        {shown
          ? `${dayLabel(shown.day, true)}: ${
              shown.total
                ? kinds
                    .filter((kind) => shown.byKind[kind])
                    .map(
                      (kind) =>
                        `${KIND_LABELS[kind]} ${formatTokens(shown.byKind[kind])}`,
                    )
                    .join(' · ')
                : 'nothing'
            }`
          : `Most in a day: ${formatTokens(max)} tokens`}
      </p>
      <svg
        viewBox={`0 0 ${width} ${height + 16}`}
        role="img"
        aria-label={`Tokens per day for the last ${days.length} days, by plan`}
        onMouseLeave={() => setFocus(undefined)}
      >
        <line
          className="usage-baseline"
          x1={0}
          x2={width}
          y1={height + 0.5}
          y2={height + 0.5}
        />
        {days.map((day, index) => {
          const x = index * slot + (slot - bar) / 2;
          let top = height;
          const segments = kinds
            .filter((kind) => day.byKind[kind] > 0)
            .map((kind, order, list) => {
              const size = Math.max(
                1.5,
                (day.byKind[kind] / max) * (height - 4),
              );
              const y = top - size;
              // A 2px gap between stacked parts, taken from the part below.
              const gap = order > 0 ? 2 : 0;
              top = y;
              return (
                <Segment
                  key={kind}
                  kind={kind}
                  x={x}
                  y={y}
                  width={bar}
                  height={Math.max(1, size - gap)}
                  rounded={order === list.length - 1}
                />
              );
            });
          return (
            <g
              key={day.day.getTime()}
              className={focus === index ? 'is-focus' : undefined}
              onMouseEnter={() => setFocus(index)}
              tabIndex={0}
              onFocus={() => setFocus(index)}
              onBlur={() => setFocus(undefined)}
              aria-label={`${dayLabel(day.day, true)}: ${formatTokens(day.total)} tokens`}
            >
              {/* A hit area wider and taller than the bar. */}
              <rect
                className="usage-hit"
                x={index * slot}
                y={0}
                width={slot}
                height={height}
              />
              {segments}
              {index % labelEvery === (days.length - 1) % labelEvery ? (
                <text
                  className="usage-axis"
                  x={index * slot + slot / 2}
                  y={height + 12}
                  textAnchor="middle"
                >
                  {dayLabel(day.day)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <figcaption className="usage-legend">
        {kinds.map((kind) => (
          <span key={kind}>
            <i className={`usage-swatch kind-${kind}`} aria-hidden />
            {KIND_LABELS[kind]}
          </span>
        ))}
      </figcaption>
      <details className="usage-days">
        <summary>Day by day</summary>
        <table className="usage-table">
          <thead>
            <tr>
              <th scope="col">Day</th>
              {kinds.map((kind) => (
                <th key={kind} scope="col">
                  {KIND_LABELS[kind]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...days].reverse().map((day) => (
              <tr key={day.day.getTime()}>
                <th scope="row">{dayLabel(day.day, true)}</th>
                {kinds.map((kind) => (
                  <td key={kind}>
                    {day.byKind[kind] ? formatTokens(day.byKind[kind]) : '–'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

// A bar part; the top part of a stack gets 4px rounded top corners.
function Segment({
  kind,
  x,
  y,
  width,
  height,
  rounded,
}: {
  kind: UsageKind;
  x: number;
  y: number;
  width: number;
  height: number;
  rounded: boolean;
}) {
  const r = rounded ? Math.min(4, width / 2, height) : 0;
  const d = r
    ? `M${x},${y + height} V${y + r} Q${x},${y} ${x + r},${y} H${x + width - r} Q${x + width},${y} ${x + width},${y + r} V${y + height} Z`
    : `M${x},${y} H${x + width} V${y + height} H${x} Z`;
  return <path className={`usage-bar kind-${kind}`} d={d} />;
}
