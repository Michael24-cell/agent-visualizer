import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CommandIdSchema,
  CreateProjectCommandSchema,
  PostMessageCommandSchema,
  ReportTaskCommandSchema,
  type ProjectId,
} from '@harness/contracts';
import { SqliteProjectStore, openHarnessDatabase } from '@harness/persistence';
import type { AgentStepIntent } from '@harness/runtime-simulated';
import { ProjectCommandError, ProjectService } from './projects.js';
import { Snapshots } from './snapshots.js';

// Undo: the folder is snapshotted around each task in the harness's own
// store; Undo puts back what the task changed and nothing else.

const temporaryDirectories: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

let counter = 9600;
function commandId() {
  counter += 1;
  return CommandIdSchema.parse(
    `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
  );
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
  }).toString();

type Work = (cwd: string) => void;

function setup(options: { snapshots?: boolean; repository?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'visual-agent-undo-'));
  temporaryDirectories.push(root);
  const folder = join(root, 'shop');
  mkdirSync(folder);
  writeFileSync(join(folder, 'README.md'), '# Shop\n');
  writeFileSync(join(folder, 'notes.txt'), 'keep me\n');
  writeFileSync(join(folder, '.gitignore'), 'secret.log\n');
  if (options.repository !== false) {
    git(folder, 'init', '-q');
    git(folder, 'add', '.');
    git(folder, 'commit', '-qm', 'start');
  }
  // What the next live run does to the folder, then what it reports.
  const next: {
    work?: Work;
    intents?: AgentStepIntent[] | undefined;
    gate?: Promise<void> | undefined;
  } = {};
  const database = openHarnessDatabase(join(root, 'test.db'));
  const service = new ProjectService(
    new SqliteProjectStore(database.database),
    {
      folders: { root },
      runtime: { mode: 'live' },
      ...(options.snapshots === false
        ? {}
        : { snapshots: new Snapshots(join(root, 'data', 'snapshots')) }),
      runner: (input, sink) => ({
        done: (async () => {
          const { work, intents, gate } = next;
          work?.(input.cwd);
          await gate;
          sink.emit(intents ?? [{ kind: 'fail', reason: 'Test run over.' }]);
        })(),
        stop() {},
        send: () => false,
      }),
    },
  );
  const created = service.createProject(
    CreateProjectCommandSchema.parse({
      commandId: commandId(),
      name: 'Shop',
      repositoryPath: folder,
    }),
  );
  const projectId = created.project.projection.projectId;
  const agent = service.createAgent(projectId, {
    commandId: commandId(),
    expectedSequence: created.project.projection.lastSequence,
    name: 'Interface systems',
    category: 'interface',
  });
  const agentId = agent.receipt.createdIds.agents![0]!;
  const threadId = agent.project.projection.agents[agentId]!.threadId;

  const second = service.createAgent(projectId, {
    commandId: commandId(),
    expectedSequence: service.getProject(projectId).projection.lastSequence,
    name: 'Backend orchestration',
    category: 'orchestration',
  });
  const secondThread =
    second.project.projection.agents[second.receipt.createdIds.agents![0]!]!
      .threadId;

  const startTask = (
    work: Work,
    options: {
      intents?: AgentStepIntent[];
      gate?: Promise<void>;
      thread?: string;
    } = {},
  ) => {
    next.work = work;
    next.intents = options.intents;
    next.gate = options.gate;
    const on = options.thread ?? threadId;
    const thread = service.getProject(projectId).projection.threads[on]!;
    const response = service.postMessage(
      projectId,
      on,
      PostMessageCommandSchema.parse({
        commandId: commandId(),
        expectedSequence: thread.lastSequence,
        body: 'Make the change',
        intent: 'start_work',
      }),
    );
    return response.receipt.createdIds.tasks![0]!;
  };
  const runTask = async (work: Work, intents?: AgentStepIntent[]) => {
    const taskId = startTask(work, intents ? { intents } : {});
    await service.whenIdle(projectId);
    return taskId;
  };
  const undo = (taskId: string, paths?: string[]) =>
    service.undoTask(projectId, taskId, {
      commandId: commandId(),
      ...(paths ? { paths } : {}),
    });
  const read = (path: string) =>
    existsSync(join(folder, path))
      ? readFileSync(join(folder, path), 'utf8')
      : undefined;
  return {
    service,
    folder,
    projectId,
    threadId,
    secondThread,
    startTask,
    runTask,
    undo,
    read,
  };
}

const editShop: Work = (cwd) => {
  writeFileSync(join(cwd, 'README.md'), '# Shop\n\nNow with invoices.\n');
  writeFileSync(join(cwd, 'invoices.ts'), 'export const invoices = [];\n');
  unlinkSync(join(cwd, 'notes.txt'));
};

describe('changes the agent did not report', () => {
  it('records files changed outside any edit tool, and says so', async () => {
    const { runTask, service, projectId, threadId } = setup();
    const taskId = await runTask(
      (cwd) => {
        editShop(cwd);
        writeFileSync(join(cwd, 'secret.log'), 'ignored\n');
      },
      [
        {
          kind: 'output',
          outputKind: 'diff',
          title: 'invoices.ts',
          digest: 'added · +1 −0',
          location: 'invoices.ts',
        },
        { kind: 'finish', reason: 'Done.' },
      ],
    );
    const projection = service.getProject(projectId).projection;
    const outputs = Object.values(projection.outputs).filter(
      (output) => output.taskId === taskId,
    );
    const found = outputs.filter((output) => output.found);
    expect(found.map((output) => output.location).sort()).toEqual([
      'README.md',
      'notes.txt',
    ]);
    const readme = found.find((output) => output.location === 'README.md')!;
    expect(readme.digest).toBe('modified · +2 −0 · not reported by the agent');
    expect(readme.diff).toContain('+Now with invoices.');
    expect(
      found.find((output) => output.location === 'notes.txt')!.digest,
    ).toMatch(/^deleted · \+0 −1/);
    // Reported once, not twice; ignored files are not listed.
    expect(
      outputs.filter((output) => output.location === 'invoices.ts'),
    ).toHaveLength(1);
    expect(outputs.some((o) => o.location === 'secret.log')).toBe(false);
    expect(projection.tasks[taskId]!.state).toBe('done');
    const bodies = service
      .listMessages(projectId, threadId, { limit: 50 })
      .messages.map((message) => message.body);
    expect(bodies).toContain(
      'Also changed, not reported by the agent: README.md, notes.txt. They are in Review, and Undo covers them.',
    );
  });

  it('adds nothing when the agent reported every change', async () => {
    const { runTask, service, projectId } = setup();
    const taskId = await runTask(
      (cwd) => writeFileSync(join(cwd, 'invoices.ts'), 'x\n'),
      [
        {
          kind: 'output',
          outputKind: 'diff',
          title: 'invoices.ts',
          digest: 'added · +1 −0',
          location: 'invoices.ts',
        },
        { kind: 'finish', reason: 'Done.' },
      ],
    );
    const outputs = Object.values(
      service.getProject(projectId).projection.outputs,
    ).filter((output) => output.taskId === taskId);
    expect(outputs.filter((output) => output.found)).toHaveLength(0);
  });
});

describe('undo from Review', () => {
  it('snapshots the folder before and after a task', async () => {
    const { service, projectId, runTask } = setup();
    const taskId = await runTask(editShop);
    const task = service.getProject(projectId).projection.tasks[taskId]!;
    expect(task.state).toBe('failed');
    expect(task.snapshots?.before?.tree).toMatch(/^[0-9a-f]{40}$/);
    expect(task.snapshots?.after?.tree).toMatch(/^[0-9a-f]{40}$/);
    expect(task.snapshots!.before!.tree).not.toBe(task.snapshots!.after!.tree);
  });

  it('puts back what the task changed, removes what it created, and leaves git alone', async () => {
    const { folder, runTask, undo, read, service, projectId, threadId } =
      setup();
    const head = git(folder, 'rev-parse', 'HEAD');
    const taskId = await runTask(editShop);
    const { result } = await undo(taskId);

    expect(read('README.md')).toBe('# Shop\n');
    expect(read('notes.txt')).toBe('keep me\n');
    expect(read('invoices.ts')).toBeUndefined();
    expect(result.files).toEqual(
      expect.arrayContaining([
        { path: 'README.md', action: 'restored' },
        { path: 'notes.txt', action: 'restored' },
        { path: 'invoices.ts', action: 'removed' },
      ]),
    );
    expect(result.skipped).toEqual([]);
    // The folder's own repository: same commit, clean, nothing staged.
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(folder, 'status', '--porcelain')).toBe('');

    const projection = service.getProject(projectId).projection;
    expect(projection.tasks[taskId]!.undone?.files).toHaveLength(3);
    const said = service
      .listMessages(projectId, threadId, { limit: 100 })
      .messages.at(-1)!.body;
    expect(said).toMatch(/^Undid "Make the change": put back /);
    expect(said).toContain('removed invoices.ts, which it had created');
  });

  it('previews what it would do without changing anything', async () => {
    const { runTask, service, projectId, folder, read } = setup();
    const taskId = await runTask(editShop);
    writeFileSync(join(folder, 'README.md'), '# by hand\n');
    const preview = await service.previewUndo(projectId, taskId);
    expect(preview.files.map((file) => file.path).sort()).toEqual([
      'invoices.ts',
      'notes.txt',
    ]);
    expect(preview.skipped.map((item) => item.path)).toEqual(['README.md']);
    expect(read('invoices.ts')).toBeDefined();
    expect(read('notes.txt')).toBeUndefined();
  });

  it('leaves a file alone when it changed again since the task', async () => {
    const { folder, runTask, undo, read } = setup();
    const taskId = await runTask(editShop);
    writeFileSync(join(folder, 'README.md'), '# Shop, edited by hand\n');
    const { result } = await undo(taskId);
    expect(read('README.md')).toBe('# Shop, edited by hand\n');
    expect(read('invoices.ts')).toBeUndefined();
    expect(result.skipped).toEqual([
      {
        path: 'README.md',
        reason: 'Changed again since this task, so it was left as it is.',
      },
    ]);
    expect(result.message).toContain(
      'Left as is:\n- README.md — Changed again',
    );
  });

  it('does not undo a later task’s change to the same file', async () => {
    const { runTask, undo, read } = setup();
    const first = await runTask((cwd) =>
      writeFileSync(join(cwd, 'README.md'), '# Shop v2\n'),
    );
    await runTask((cwd) =>
      writeFileSync(join(cwd, 'README.md'), '# Shop v3\n'),
    );
    const { result } = await undo(first);
    expect(read('README.md')).toBe('# Shop v3\n');
    expect(result.files).toEqual([]);
    expect(result.message).toMatch(
      /^Nothing from "Make the change" was undone\./,
    );
  });

  it('can undo some of the files, then the rest; a second undo has nothing to do', async () => {
    const { runTask, undo, read } = setup();
    const taskId = await runTask(editShop);
    await undo(taskId, ['invoices.ts']);
    expect(read('invoices.ts')).toBeUndefined();
    expect(read('README.md')).toContain('invoices');
    await undo(taskId);
    expect(read('README.md')).toBe('# Shop\n');
    const { result } = await undo(taskId);
    expect(result.files).toEqual([]);
    expect(result.skipped.map((item) => item.reason)).toEqual([
      'Already as it was before the task.',
      'Already as it was before the task.',
      'Already as it was before the task.',
    ]);
    await expect(undo(taskId, ['package.json'])).rejects.toThrow(
      /did not change package\.json/,
    );
  });

  it('works in a folder that is not a git repository, ignoring what .gitignore excludes', async () => {
    const { runTask, undo, read, folder } = setup({ repository: false });
    const taskId = await runTask((cwd) => {
      editShop(cwd);
      writeFileSync(join(cwd, 'secret.log'), 'ignored\n');
      mkdirSync(join(cwd, 'node_modules'));
      writeFileSync(join(cwd, 'node_modules', 'x.js'), 'dep\n');
    });
    const { result } = await undo(taskId);
    expect(read('README.md')).toBe('# Shop\n');
    expect(read('secret.log')).toBe('ignored\n');
    expect(read('node_modules/x.js')).toBe('dep\n');
    expect(result.files.map((file) => file.path).sort()).toEqual([
      'README.md',
      'invoices.ts',
      'notes.txt',
    ]);
    expect(existsSync(join(folder, '.git'))).toBe(false);
  });

  it('replays a retried undo without running it twice', async () => {
    const { runTask, service, projectId, read, folder } = setup();
    const taskId = await runTask(editShop);
    const id = commandId();
    await service.undoTask(projectId, taskId, { commandId: id });
    writeFileSync(join(folder, 'README.md'), '# again\n');
    const again = await service.undoTask(projectId, taskId, { commandId: id });
    expect(again.result.message).toMatch(/already undone with this request/);
    expect(read('README.md')).toBe('# again\n');
  });

  it('says why when a task cannot be undone', async () => {
    const { runTask, undo } = setup({ snapshots: false });
    const taskId = await runTask(editShop);
    await expect(undo(taskId)).rejects.toThrow(
      /No snapshot was taken before "Make the change" ran/,
    );
    await expect(undo('task_nope')).rejects.toBeInstanceOf(ProjectCommandError);
  });

  it("leaves a later task's file alone: it waited for the folder", async () => {
    const { startTask, undo, read, service, projectId, secondThread } = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = startTask(
      (cwd) => writeFileSync(join(cwd, 'README.md'), '# Shop v2\n'),
      { gate },
    );
    while (read('README.md') !== '# Shop v2\n') {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    startTask((cwd) => writeFileSync(join(cwd, 'invoices.ts'), 'x\n'), {
      thread: secondThread,
      intents: [
        {
          kind: 'output',
          outputKind: 'diff',
          title: 'invoices.ts',
          digest: 'Created.',
          location: 'invoices.ts',
        },
        { kind: 'fail', reason: 'Test run over.' },
      ],
    });
    // The second task waits while the first works in the folder.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(read('invoices.ts')).toBeUndefined();
    expect(service.getProject(projectId).waitingTasks).toHaveLength(1);
    release();
    while (read('invoices.ts') === undefined) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await service.whenIdle(projectId);

    const { result } = await undo(first);
    expect(result.files).toEqual([{ path: 'README.md', action: 'restored' }]);
    expect(result.skipped).toEqual([]);
    expect(read('invoices.ts')).toBe('x\n');
  });
});

describe('undo for outside tools', () => {
  it('snapshots from take to report, and refuses while the tool is working', async () => {
    const { service, projectId, folder, read } = setup();
    const planner = Object.values(
      service.getProject(projectId).projection.threads,
    ).find((thread) => thread.kind === 'coordinator')!;
    service.postMessage(projectId as ProjectId, 'coordinator', {
      commandId: commandId(),
      expectedSequence: planner.lastSequence,
      body: 'Add an invoices list',
      intent: 'chat',
    });
    await service.whenIdle(projectId);
    // Approved in Harness for an outside tool, as the person would.
    const proposal = Object.values(
      service.getProject(projectId).projection.proposals,
    ).find((candidate) => candidate.kind === 'plan')!;
    service.decideProposal(projectId, proposal.id, {
      commandId: commandId(),
      expectedSequence: proposal.lastSequence,
      decision: 'approved',
      handTo: 'outside',
    });
    const taken = await service.takeOutsideTask(projectId, {
      commandId: commandId(),
      client: 'Claude Code',
    });
    const taskId = taken.task!.id;
    writeFileSync(join(folder, 'invoices.ts'), 'export {};\n');
    await expect(
      service.undoTask(projectId, taskId, { commandId: commandId() }),
    ).rejects.toThrow(/still running\. Stop it first/);
    await service.reportOutsideTask(
      projectId,
      taskId,
      ReportTaskCommandSchema.parse({
        commandId: commandId(),
        client: 'Claude Code',
        outcome: 'failed',
        summary: 'Gave up.',
      }),
    );
    const { result } = await service.undoTask(projectId, taskId, {
      commandId: commandId(),
    });
    expect(result.files).toEqual([{ path: 'invoices.ts', action: 'removed' }]);
    expect(read('invoices.ts')).toBeUndefined();
  });
});
