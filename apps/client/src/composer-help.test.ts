import type { Message, ProjectResponse } from '@harness/contracts';
import { describe, expect, it } from 'vitest';
import {
  NO_RECALL,
  caretAllowsRecall,
  recallStep,
  sentPrompts,
  suggestNext,
} from './composer-help';
import type { LiveTarget } from './live';

const message = (role: 'user' | 'coordinator', body: string) =>
  ({ author: { role }, body }) as unknown as Message;

describe('walking back through what you sent', () => {
  const history = sentPrompts([
    message('user', 'first'),
    message('coordinator', 'reply'),
    message('user', 'second'),
    message('user', 'second'),
    message('user', 'third'),
  ]);

  it('keeps only your messages, without repeats in a row', () => {
    expect(history).toEqual(['first', 'second', 'third']);
  });

  it('goes back newest first, then forward to the draft you left', () => {
    let state = { recall: NO_RECALL, value: 'half typed' };
    const up = () =>
      (state =
        recallStep(history, state.recall, state.value, 'older') ?? state);
    const down = () =>
      (state =
        recallStep(history, state.recall, state.value, 'newer') ?? state);
    up();
    expect(state.value).toBe('third');
    up();
    up();
    expect(state.value).toBe('first');
    expect(
      recallStep(history, state.recall, state.value, 'older'),
    ).toBeUndefined();
    down();
    expect(state.value).toBe('second');
    down();
    down();
    expect(state.value).toBe('half typed');
    expect(state.recall.back).toBeUndefined();
    expect(
      recallStep(history, state.recall, state.value, 'newer'),
    ).toBeUndefined();
  });

  it('leaves the arrow keys alone inside a long message', () => {
    expect(caretAllowsRecall('', 0, 0, 'older')).toBe(true);
    expect(caretAllowsRecall('one\ntwo', 5, 5, 'older')).toBe(false);
    expect(caretAllowsRecall('one\ntwo', 2, 2, 'older')).toBe(true);
    expect(caretAllowsRecall('one\ntwo', 2, 2, 'newer')).toBe(false);
    expect(caretAllowsRecall('one', 0, 3, 'older')).toBe(false);
  });
});

type Field = { state: string; value?: string };
function project(parts: {
  fields?: Record<string, Field>;
  tasks?: Record<string, unknown>;
  checks?: Record<string, unknown>;
  outputs?: Record<string, unknown>;
  proposals?: Record<string, unknown>;
}): ProjectResponse {
  const settled = { state: 'confirmed', value: 'x' };
  return {
    projection: {
      project: {},
      brief: {
        fields: {
          goal: { state: 'confirmed', value: 'A tracker for job applications' },
          scope: settled,
          doneMeans: settled,
          constraints: settled,
          checks: settled,
          audience: settled,
          ...parts.fields,
        },
      },
      tasks: parts.tasks ?? {},
      plans: {},
      checks: parts.checks ?? {},
      outputs: parts.outputs ?? {},
      proposals: parts.proposals ?? {},
    },
  } as unknown as ProjectResponse;
}

const planner = { kind: 'coordinator', thread: {} } as unknown as LiveTarget;
const agent = (work = 'idle') =>
  ({
    kind: 'agent',
    agent: { work, currentTaskId: 'task_1' },
    thread: {},
  }) as unknown as LiveTarget;
const task = (state: string) => ({
  task_1: { id: 'task_1', state, title: 'Add the login page' },
});

describe('the suggested next message', () => {
  it('answers the Planner only in words its intake reads', () => {
    expect(
      suggestNext(
        project({ fields: { scope: { state: 'inferred', value: 'src' } } }),
        planner,
      ),
    ).toBe('yes');
    expect(
      suggestNext(
        project({ fields: { checks: { state: 'missing' } } }),
        planner,
      ),
    ).toBe('skip');
    expect(
      suggestNext(project({ fields: { goal: { state: 'missing' } } }), planner),
    ).toBeUndefined();
  });

  it('turns a finished Overview into a work request, once', () => {
    expect(suggestNext(project({}), planner)).toBe(
      'Build this: A tracker for job applications',
    );
    expect(
      suggestNext(project({ tasks: task('done') }), planner),
    ).toBeUndefined();
    expect(
      suggestNext(project({ proposals: { p: { state: 'open' } } }), planner),
    ).toBeUndefined();
  });

  it('offers an idle agent the obvious follow-up', () => {
    expect(suggestNext(project({ tasks: task('failed') }), agent())).toBe(
      'Fix what stopped "Add the login page" and finish it',
    );
    const checks = {
      a: {
        taskId: 'task_1',
        name: 'npm test',
        state: 'failed',
        startedAtSequence: 4,
      },
    };
    expect(suggestNext(project({ tasks: task('done'), checks }), agent())).toBe(
      'Fix the failing npm test check',
    );
    // A later passing run of the same check clears it.
    const fixed = {
      ...checks,
      b: {
        taskId: 'task_1',
        name: 'npm test',
        state: 'passed',
        startedAtSequence: 9,
      },
    };
    expect(
      suggestNext(project({ tasks: task('done'), checks: fixed }), agent()),
    ).toBeUndefined();
    const outputs = { o: { taskId: 'task_1' } };
    expect(
      suggestNext(project({ tasks: task('done'), outputs }), agent()),
    ).toMatch(/^Run the project checks/);
  });

  it('stays quiet while an agent works', () => {
    expect(
      suggestNext(project({ tasks: task('working') }), agent('working')),
    ).toBeUndefined();
  });
});
