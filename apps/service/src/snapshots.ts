import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { lstat, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { UndoSkipped, UndoneFile } from '@harness/contracts';

// Snapshots of a project folder, so a task's changes can be undone.
//
// Each project gets a private git store in the harness's data folder. A
// snapshot is `git add -A` + `write-tree` into that store with the folder
// as its work tree: it records every file .gitignore does not exclude,
// whether or not the folder is a git repository, and never touches the
// folder's own .git, index, branches or history. Undo checks files out of
// the "before" tree, and only those whose content is still exactly what
// the task left — anything changed since is left alone and said so.

// Never worth snapshotting, even without a .gitignore saying so.
const EXCLUDE = [
  'node_modules/',
  '.venv/',
  'venv/',
  '__pycache__/',
  '.next/',
  '.turbo/',
  '.cache/',
  'dist/',
  'build/',
  'coverage/',
  '.DS_Store',
];
const TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;
const CHUNK = 200;

export class SnapshotError extends Error {}

export interface TreeChange {
  readonly path: string;
  readonly status: 'added' | 'modified' | 'deleted';
  readonly diff: string;
}

interface Entry {
  readonly mode: string;
  readonly object: string;
}

export class Snapshots {
  // One git operation at a time per project: they share an index.
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly directory: string) {}

  private store(projectId: string): string {
    const path = join(
      this.directory,
      `${projectId.replace(/[^\w-]/g, '_')}.git`,
    );
    if (!existsSync(join(path, 'HEAD'))) {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      // A bare store; the folder is passed as the work tree on each call.
      writeFileSync(join(path, 'HEAD'), 'ref: refs/heads/main\n');
      mkdirSync(join(path, 'objects'), { recursive: true });
      mkdirSync(join(path, 'refs', 'heads'), { recursive: true });
      mkdirSync(join(path, 'info'), { recursive: true });
      writeFileSync(
        join(path, 'config'),
        '[core]\n\trepositoryformatversion = 0\n\tbare = true\n\tautocrlf = false\n\tsymlinks = true\n',
      );
      writeFileSync(join(path, 'info', 'exclude'), `${EXCLUDE.join('\n')}\n`);
    }
    return path;
  }

  private git(
    projectId: string,
    folder: string,
    args: readonly string[],
  ): Promise<string> {
    const store = this.store(projectId);
    return new Promise((resolvePromise, reject) => {
      execFile(
        'git',
        [
          '--git-dir',
          store,
          '--work-tree',
          folder,
          '--literal-pathspecs',
          '-c',
          'core.fsmonitor=false',
          '-c',
          'core.hooksPath=/dev/null',
          ...args,
        ],
        {
          cwd: folder,
          timeout: TIMEOUT_MS,
          maxBuffer: MAX_BUFFER,
          env: { ...process.env, GIT_DIR: store, GIT_WORK_TREE: folder },
        },
        (error, stdout, stderr) => {
          if (error) {
            const said = String(stderr || error.message)
              .trim()
              .split('\n')[0];
            reject(new SnapshotError(said || 'git failed.'));
          } else {
            resolvePromise(stdout);
          }
        },
      );
    });
  }

  private queued<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(projectId) ?? Promise.resolve();
    const next = previous.then(work, work);
    this.queues.set(
      projectId,
      next.catch(() => undefined),
    );
    return next;
  }

  // The folder as it is now, as a tree id.
  take(projectId: string, folder: string): Promise<string> {
    return this.queued(projectId, () => this.takeNow(projectId, folder));
  }

  private async takeNow(projectId: string, folder: string): Promise<string> {
    await this.git(projectId, folder, ['add', '-A', '.']);
    return (await this.git(projectId, folder, ['write-tree'])).trim();
  }

  // Paths that differ between two trees.
  async changed(
    projectId: string,
    folder: string,
    from: string,
    to: string,
  ): Promise<string[]> {
    if (from === to) return [];
    const out = await this.git(projectId, folder, [
      'diff-tree',
      '-r',
      '-z',
      '--no-renames',
      '--name-only',
      from,
      to,
    ]);
    return out.split('\0').filter(Boolean);
  }

  // What changed between two trees, file by file, with each file's line
  // diff (hunks only, no headers). Binary files have no diff. At most
  // `limit` files are read; `more` counts the rest.
  async changes(
    projectId: string,
    folder: string,
    from: string,
    to: string,
    limit = 40,
  ): Promise<{ files: TreeChange[]; more: number }> {
    if (from === to) return { files: [], more: 0 };
    const out = await this.git(projectId, folder, [
      'diff-tree',
      '-r',
      '-z',
      '--no-renames',
      '--name-status',
      from,
      to,
    ]);
    const parts = out.split('\0').filter(Boolean);
    const entries: { path: string; status: TreeChange['status'] }[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const code = parts[i]![0];
      entries.push({
        path: parts[i + 1]!,
        status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified',
      });
    }
    const files: TreeChange[] = [];
    for (const entry of entries.slice(0, limit)) {
      const patch = await this.git(projectId, folder, [
        'diff-tree',
        '-p',
        '--no-renames',
        '--no-color',
        '-U3',
        from,
        to,
        '--',
        entry.path,
      ]);
      const at = patch.indexOf('\n@@');
      const diff = at < 0 ? '' : patch.slice(at + 1).trimEnd();
      files.push({ ...entry, diff });
    }
    return { files, more: Math.max(0, entries.length - limit) };
  }

  private async entries(
    projectId: string,
    folder: string,
    tree: string,
    paths: readonly string[],
  ): Promise<Map<string, Entry>> {
    const found = new Map<string, Entry>();
    for (let i = 0; i < paths.length; i += CHUNK) {
      const out = await this.git(projectId, folder, [
        'ls-tree',
        '-r',
        '-z',
        '--full-tree',
        tree,
        '--',
        ...paths.slice(i, i + CHUNK),
      ]);
      for (const line of out.split('\0')) {
        if (!line) continue;
        const tab = line.indexOf('\t');
        const [mode, , object] = line.slice(0, tab).split(' ');
        found.set(line.slice(tab + 1), { mode: mode!, object: object! });
      }
    }
    return found;
  }

  // Puts the files the task changed (between `before` and `after`) back as
  // they were before it. A file whose content is no longer what the task
  // left is skipped: something changed it since, and undoing would lose
  // that. `skip` names paths to leave alone, with the reason.
  undo(
    projectId: string,
    folder: string,
    before: string,
    after: string,
    options: {
      readonly only?: readonly string[];
      readonly skip?: ReadonlyMap<string, string>;
      // Say what would happen without changing anything.
      readonly dryRun?: boolean;
    } = {},
  ): Promise<{ files: UndoneFile[]; skipped: UndoSkipped[]; tree: string }> {
    return this.queued(projectId, async () => {
      let paths = await this.changed(projectId, folder, before, after);
      if (options.only) {
        const wanted = new Set(options.only);
        const unknown = [...wanted].filter((path) => !paths.includes(path));
        if (unknown.length) {
          throw new SnapshotError(
            `This task did not change ${unknown.slice(0, 3).join(', ')}.`,
          );
        }
        paths = paths.filter((path) => wanted.has(path));
      }
      const current = await this.takeNow(projectId, folder);
      const was = await this.entries(projectId, folder, before, paths);
      const left = await this.entries(projectId, folder, after, paths);
      const now = await this.entries(projectId, folder, current, paths);
      const same = (a?: Entry, b?: Entry) =>
        a?.mode === b?.mode && a?.object === b?.object;

      const restore: string[] = [];
      const remove: string[] = [];
      const skipped: UndoSkipped[] = [];
      for (const path of paths) {
        const reason = options.skip?.get(path);
        if (reason) {
          skipped.push({ path, reason });
        } else if (same(now.get(path), was.get(path))) {
          skipped.push({ path, reason: 'Already as it was before the task.' });
        } else if (!same(now.get(path), left.get(path))) {
          skipped.push({
            path,
            reason: 'Changed again since this task, so it was left as it is.',
          });
        } else if (was.has(path)) {
          restore.push(path);
        } else {
          remove.push(path);
        }
      }

      if (options.dryRun) {
        return {
          files: [
            ...restore.map((path) => ({ path, action: 'restored' as const })),
            ...remove.map((path) => ({ path, action: 'removed' as const })),
          ],
          skipped,
          tree: current,
        };
      }
      for (let i = 0; i < restore.length; i += CHUNK) {
        await this.git(projectId, folder, [
          'checkout',
          before,
          '--',
          ...restore.slice(i, i + CHUNK),
        ]);
      }
      const removed: string[] = [];
      for (const path of remove) {
        if (await removeInside(folder, path)) removed.push(path);
        else skipped.push({ path, reason: 'Could not remove it.' });
      }
      const tree = await this.takeNow(projectId, folder);
      return {
        files: [
          ...restore.map((path) => ({ path, action: 'restored' as const })),
          ...removed.map((path) => ({ path, action: 'removed' as const })),
        ],
        skipped,
        tree,
      };
    });
  }
}

// Deletes one file the task created, only if it really is inside the
// folder (no escaping through a symlinked directory).
async function removeInside(folder: string, path: string): Promise<boolean> {
  try {
    const root = await realpath(folder);
    const full = resolve(root, path);
    const parent = await realpath(dirname(full));
    if (parent !== root && !parent.startsWith(root + sep)) return false;
    const target = join(parent, basename(full));
    if ((await lstat(target)).isDirectory()) return false;
    await unlink(target);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}
