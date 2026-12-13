import { useEffect, useRef, useState } from 'react';
import type { Headroom } from '@harness/contracts';
import { readHeadroom } from './api';

// How much of each signed-in plan is left, read from the plans themselves
// (free; no model runs). Refreshed every minute while the page is open.
export function useHeadroom(): Headroom | undefined {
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
