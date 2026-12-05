import type { Headroom, PlanHeadroom } from '@harness/contracts';

// How much of each signed-in plan is left. Each plan is asked at most once
// a minute: the reads are free, but they start a process each time.

export type LimitsReader = () => Promise<PlanHeadroom | undefined>;

export interface HeadroomSources {
  readonly claude: {
    readonly ready: () => Promise<boolean>;
    readonly read: LimitsReader;
  };
  readonly codex: {
    readonly ready: () => Promise<boolean>;
    readonly read: LimitsReader;
  };
}

const FRESH_FOR_MS = 60_000;

function everyMinute(read: LimitsReader, now: () => number) {
  let last:
    { at: number; value: Promise<PlanHeadroom | undefined> } | undefined;
  const get: LimitsReader = () => {
    if (!last || now() - last.at >= FRESH_FOR_MS) {
      last = { at: now(), value: read().catch(() => undefined) };
    }
    return last.value;
  };
  return {
    get,
    // The next read asks the plan again.
    expire: () => {
      last = undefined;
    },
  };
}

export interface HeadroomReader {
  (): Promise<Headroom>;
  // Asks one plan again now, instead of within the minute.
  recheck(engine: PlanHeadroom['engine']): Promise<Headroom>;
}

export function headroomReader(
  sources: HeadroomSources,
  now: () => number = Date.now,
): HeadroomReader {
  const claude = everyMinute(sources.claude.read, now);
  const codex = everyMinute(sources.codex.read, now);
  const when = async (ready: () => Promise<boolean>, read: LimitsReader) =>
    (await ready().catch(() => false)) ? read() : undefined;
  const read = async (): Promise<Headroom> => {
    const plans = await Promise.all([
      when(sources.claude.ready, claude.get),
      when(sources.codex.ready, codex.get),
    ]);
    return {
      plans: plans.filter((plan) => plan !== undefined),
      readAt: new Date(now()).toISOString(),
    };
  };
  return Object.assign(read, {
    recheck: (engine: PlanHeadroom['engine']) => {
      (engine === 'claude' ? claude : codex).expire();
      return read();
    },
  });
}
