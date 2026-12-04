// Which shell commands may run without asking. Two sources: commands that
// only read (always allowed), and the project's own rules ("don't ask
// again for `npm test`"). Deliberately conservative: anything it cannot
// read plainly asks. A false "ask" costs a click; a false "allow" could
// change files nobody approved.

// Shell syntax that runs or writes something hidden inside a command:
// substitution, process substitution and redirects into files.
const HIDDEN_EFFECTS = /`|\$\(|<\(|>\(|>/;
// Redirects that write nowhere, removed before the check above.
const HARMLESS_REDIRECTS = /\s*(?:[12]?>\s*\/dev\/null|2>&1)/g;

const READ_ONLY = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'pwd',
  'echo',
  'which',
  'type',
  'file',
  'stat',
  'du',
  'df',
  'tree',
  'nl',
  'cut',
  'diff',
  'cmp',
  'basename',
  'dirname',
  'realpath',
  'readlink',
  'true',
  'date',
  'whoami',
  'uname',
  'jq',
  'cd',
]);

const READ_ONLY_GIT = new Set([
  'status',
  'diff',
  'log',
  'show',
  'ls-files',
  'rev-parse',
  'blame',
  'grep',
  'describe',
  'shortlog',
]);

const FIND_WRITES = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-delete',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls',
]);

function unquote(token: string): string {
  return token.replace(/^(['"])(.*)\1$/, '$2');
}

// The command's parts, split at &&, ||, ;, | and new lines. Undefined when
// it uses syntax that could hide an effect.
export function commandSegments(command: string): string[] | undefined {
  const text = command.replace(HARMLESS_REDIRECTS, '').trim();
  if (!text || HIDDEN_EFFECTS.test(text)) return undefined;
  const parts = text
    .split(/&&|\|\||;|\||\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  // A trailing & runs something in the background: ask.
  if (parts.some((part) => /&\s*$/.test(part))) return undefined;
  return parts;
}

function tokens(segment: string): string[] {
  return segment.split(/\s+/).filter(Boolean);
}

function isReadOnlySegment(segment: string): boolean {
  const words = tokens(segment);
  const [name, ...args] = words;
  if (!name) return false;
  if (name === 'git') {
    let rest = args;
    // git -C <folder> <subcommand>
    while (rest[0] === '-C' || rest[0] === '--no-pager') {
      rest = rest[0] === '-C' ? rest.slice(2) : rest.slice(1);
    }
    const [sub, ...subArgs] = rest;
    if (sub === 'branch') {
      return subArgs.every((arg) =>
        ['-a', '-v', '-vv', '-r', '--list', '--show-current'].includes(arg),
      );
    }
    if (sub === 'remote') return subArgs.every((arg) => arg === '-v');
    return (
      sub !== undefined &&
      READ_ONLY_GIT.has(sub) &&
      !subArgs.some((arg) => arg.startsWith('--output'))
    );
  }
  if (name === 'find') return !args.some((arg) => FIND_WRITES.has(arg));
  if (name === 'sort') {
    return !args.some((arg) => arg === '-o' || arg.startsWith('--output'));
  }
  if (name === 'rg') return !args.some((arg) => arg.startsWith('--pre'));
  if (name === 'sed') {
    // Only printing a range of lines: sed -n '1,200p' file
    if (!args.includes('-n')) return false;
    if (args.some((arg) => arg.startsWith('-i') || arg === '--in-place')) {
      return false;
    }
    const script = args.find((arg) => !arg.startsWith('-'));
    return script !== undefined && /^[0-9,$;p]+$/.test(unquote(script));
  }
  return READ_ONLY.has(name);
}

// True when every part of the command only reads.
export function isReadOnlyCommand(command: string): boolean {
  const parts = commandSegments(command);
  return parts !== undefined && parts.every(isReadOnlySegment);
}

// The rule offered for "don't ask again": the program and what it runs,
// such as `npm test`, `npm run build`, `python3 -m pytest` or
// `node scripts/check.mjs`. Undefined for commands too tangled to name.
export function commandRuleFor(command: string): string | undefined {
  const parts = commandSegments(command);
  if (!parts) return undefined;
  // `cd folder && npm test` is named by what it runs.
  const real = parts.filter((part) => !/^cd(\s|$)/.test(part));
  if (real.length !== 1) return undefined;
  const words = tokens(real[0]!);
  const [name, second, third] = words;
  if (!name || /[=]/.test(name)) return undefined;
  if (!second || (second.startsWith('-') && second !== '-m')) return name;
  if (second === '-m') return third ? `${name} -m ${third}` : undefined;
  if (
    ['run', 'exec', 'x'].includes(second) &&
    third &&
    !third.startsWith('-')
  ) {
    return `${name} ${second} ${third}`;
  }
  return `${name} ${second}`;
}

function matchesRule(segment: string, rule: string): boolean {
  return segment === rule || segment.startsWith(`${rule} `);
}

// True when the command can run without asking: each part only reads or
// is covered by one of the project's rules.
export function isAllowedCommand(
  command: string,
  rules: readonly string[] = [],
): boolean {
  const parts = commandSegments(command);
  return (
    parts !== undefined &&
    parts.every(
      (part) =>
        isReadOnlySegment(part) ||
        rules.some((rule) => matchesRule(part, rule)),
    )
  );
}
