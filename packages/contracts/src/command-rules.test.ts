import { describe, expect, it } from 'vitest';

import {
  commandRuleFor,
  isAllowedCommand,
  isReadOnlyCommand,
} from './command-rules.js';

describe('isReadOnlyCommand', () => {
  it.each([
    'git status',
    'git status --short',
    'git -C app diff --stat',
    'cat README.md',
    "sed -n '1,200p' src/index.ts",
    'ls -la && git log --oneline -5',
    'rg "TODO" src | head -20',
    'cd packages/domain && grep -rn ask src',
    'find . -name "*.ts" -not -path "*/node_modules/*"',
    'git diff 2>/dev/null',
    'git branch --show-current',
  ])('lets %s run', (command) => {
    expect(isReadOnlyCommand(command)).toBe(true);
  });

  it.each([
    'rm -rf dist',
    'echo hi > notes.txt',
    'cat a >> b',
    'printf x >> README.md',
    'sed -i "s/a/b/" file',
    "sed -n '1p;w out' file",
    'find . -name "*.tmp" -delete',
    'find . -exec rm {} ;',
    'git checkout main',
    'git branch -D old',
    'git diff --output=patch.txt',
    'cat $(which node)',
    'echo `whoami`',
    'npm test',
    'sort -o out.txt in.txt',
    'rg --pre ./run.sh x',
    'git status; rm -rf .',
    'ls &',
    'FOO=1 ls',
    '',
  ])('asks before %s', (command) => {
    expect(isReadOnlyCommand(command)).toBe(false);
  });
});

describe('commandRuleFor', () => {
  it.each([
    ['npm test', 'npm test'],
    ['npm test -- --run src/a.test.ts', 'npm test'],
    ['npm run build', 'npm run build'],
    ['npx vitest run', 'npx vitest'],
    ['python3 -m pytest -q', 'python3 -m pytest'],
    ['node scripts/check.mjs --fast', 'node scripts/check.mjs'],
    ['cd app && npm test', 'npm test'],
    ['make', 'make'],
    ['cargo -q build', 'cargo'],
  ])('%s → %s', (command, rule) => {
    expect(commandRuleFor(command)).toBe(rule);
  });

  it('offers nothing for chains or hidden effects', () => {
    expect(commandRuleFor('npm test && npm run lint')).toBeUndefined();
    expect(commandRuleFor('npm test > out.txt')).toBeUndefined();
    expect(commandRuleFor('FOO=1 npm test')).toBeUndefined();
  });
});

describe('isAllowedCommand', () => {
  it('runs commands a rule covers, and reads alongside them', () => {
    expect(isAllowedCommand('npm test', ['npm test'])).toBe(true);
    expect(isAllowedCommand('npm test -- --run a', ['npm test'])).toBe(true);
    expect(isAllowedCommand('cd app && npm test | tail -5', ['npm test'])).toBe(
      true,
    );
  });

  it('does not stretch a rule', () => {
    expect(isAllowedCommand('npm testing', ['npm test'])).toBe(false);
    expect(isAllowedCommand('npm test && rm -rf .', ['npm test'])).toBe(false);
    expect(isAllowedCommand('npm test > log.txt', ['npm test'])).toBe(false);
    expect(isAllowedCommand('npm install', ['npm test'])).toBe(false);
  });
});
