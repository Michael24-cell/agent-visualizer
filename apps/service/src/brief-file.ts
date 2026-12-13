import { createHash, randomBytes } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

// Reading and writing the Overview's file in the project's folder. The path
// is checked twice: by its shape (relative, .md, no "..") in the contract,
// and here against the real folder, so a symlinked directory cannot carry
// the write outside it and a symlinked file is never written through.

export class BriefFileError extends Error {}

export function digestOf(content: string | Buffer): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`;
}

function inside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + sep);
}

// The real directory the file would land in: its nearest existing ancestor
// must resolve inside the folder.
function placeOf(folder: string, path: string) {
  const root = realpathSync(folder);
  const full = resolve(root, path);
  if (!inside(root, full))
    throw new BriefFileError('That path leaves the folder.');
  let existing = dirname(full);
  for (;;) {
    try {
      existing = realpathSync(existing);
      break;
    } catch {
      const parent = dirname(existing);
      if (parent === existing) throw new BriefFileError('No such folder.');
      existing = parent;
    }
  }
  if (!inside(root, existing))
    throw new BriefFileError('That path leaves the folder.');
  const parts = relative(root, full).split(sep);
  if (parts[0]?.toLowerCase() === '.git')
    throw new BriefFileError('Files inside .git are off limits.');
  return { root, full };
}

export interface BriefFileState {
  readonly exists: boolean;
  readonly digest?: string;
}

export function readBriefFile(folder: string, path: string): BriefFileState {
  const { full } = placeOf(folder, path);
  try {
    const stat = lstatSync(full);
    if (stat.isSymbolicLink() || !stat.isFile())
      throw new BriefFileError('Something other than a file is at that path.');
    return { exists: true, digest: digestOf(readFileSync(full)) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { exists: false };
    throw error;
  }
}

// A Markdown file's text, for files Harness edits only in part (the rules
// block in AGENTS.md). Large files are refused rather than read whole.
const TEXT_FILE_MAX_BYTES = 512 * 1024;

export function readFolderText(
  folder: string,
  path: string,
): { exists: false } | { exists: true; text: string; digest: string } {
  const { full } = placeOf(folder, path);
  try {
    const stat = lstatSync(full);
    if (stat.isSymbolicLink() || !stat.isFile())
      throw new BriefFileError('Something other than a file is at that path.');
    if (stat.size > TEXT_FILE_MAX_BYTES)
      throw new BriefFileError(`${path} is too large to edit here.`);
    const bytes = readFileSync(full);
    return {
      exists: true,
      text: bytes.toString('utf8'),
      digest: digestOf(bytes),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { exists: false };
    throw error;
  }
}

// Writes the whole file at once: a temporary file beside it, then a rename,
// so a reader never sees half an Overview.
export function writeBriefFile(
  folder: string,
  path: string,
  markdown: string,
): void {
  const { full } = placeOf(folder, path);
  mkdirSync(dirname(full), { recursive: true });
  // The directories just made must still be inside the folder.
  placeOf(folder, path);
  const temporary = join(
    dirname(full),
    `.${randomBytes(6).toString('hex')}.harness-tmp`,
  );
  try {
    writeFileSync(temporary, markdown, { flag: 'wx' });
    renameSync(temporary, full);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
