import { useEffect, useRef, useState } from 'react';
import type {
  Headroom,
  HeadroomWindow,
  PlanHeadroom,
} from '@harness/contracts';
import { readHeadroom } from './api';
import {
  ENGINE_NAMES,
  WINDOW_NAMES,
  percentLeft,
  planName,
  resetLabel,
} from './plan-format';

// How much of each signed-in plan is left, read from the plans themselves
// (free; no model runs). Refreshed every minute while the page is open.

function level(left: number | undefined, limited: boolean): string {
  if (limited || left === 0) return 'is-out';
  if (left !== undefined && left <= 20) return 'is-low';
  return '';
}

function useHeadroom(): Headroom | undefined {
  const [headroom, setHeadroom] = useState<Headroom>();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const load = () => {
      if (document.visibilityState === 'hidden') return;
      readHeadroom()
        .then((next) => alive.current && setHeadroom(next))
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 60_000);
    document.addEventListener('visibilitychange', load);
    return () => {
      alive.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);
  return headroom;
}

function WindowRow({ window }: { readonly window: HeadroomWindow }) {
  const left = Math.max(0, Math.round(100 - window.usedPercent));
  return (
    <li className="plan-window">
      <span className="plan-window-name">{WINDOW_NAMES[window.kind]}</span>
      <span
        className={`plan-bar ${level(left, false)}`}
        role="meter"
        aria-label={`${WINDOW_NAMES[window.kind]} limit left`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={left}
      >
        <i style={{ width: `${left}%` }} />
      </span>
      <span className="plan-window-left">{left}% left</span>
      {window.resetsAt ? (
        <span className="plan-window-reset">
          resets {resetLabel(window.resetsAt)}
        </span>
      ) : null}
    </li>
  );
}

function PlanDetail({ plan }: { readonly plan: PlanHeadroom }) {
  return (
    <div className="plan-detail">
      <p className="plan-detail-name">
        {planName(plan)}
        {plan.limited ? (
          <span className="plan-out"> · used up for now</span>
        ) : null}
      </p>
      <ul>
        {plan.windows.map((window) => (
          <WindowRow key={window.kind} window={window} />
        ))}
      </ul>
    </div>
  );
}

const NOTE =
  'Read from each plan, the way /usage does. Checking costs nothing.';

// For the start screen's sidebar: every plan with both windows.
export function PlanList() {
  const headroom = useHeadroom();
  if (!headroom?.plans.length) return null;
  return (
    <section className="plan-list" aria-label="Plan limits">
      <h2 className="home-side-title">Plan limits</h2>
      {headroom.plans.map((plan) => (
        <PlanDetail key={plan.engine} plan={plan} />
      ))}
      <p className="plan-note">{NOTE}</p>
    </section>
  );
}

// For the project header: one chip per plan, opening the detail.
export function PlanChips() {
  const headroom = useHeadroom();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !box.current?.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  if (!headroom?.plans.length) return null;
  return (
    <div className="plan-chips" ref={box}>
      <button
        type="button"
        className="plan-chip-button"
        aria-expanded={open}
        aria-label="Plan limits"
        onClick={() => setOpen((value) => !value)}
      >
        {headroom.plans.map((plan) => {
          const left = percentLeft(plan);
          return (
            <span
              key={plan.engine}
              className={`plan-chip ${level(left, plan.limited)}`}
            >
              {ENGINE_NAMES[plan.engine]}{' '}
              <b>
                {plan.limited ? 'out' : left === undefined ? '–' : `${left}%`}
              </b>
            </span>
          );
        })}
      </button>
      {open ? (
        <div className="plan-popover" role="dialog" aria-label="Plan limits">
          {headroom.plans.map((plan) => (
            <PlanDetail key={plan.engine} plan={plan} />
          ))}
          <p className="plan-note">{NOTE}</p>
        </div>
      ) : null}
    </div>
  );
}
