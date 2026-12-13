import { describe, expect, it } from 'vitest';
import { extractRuleProposals, ruleKey } from './rules.js';

describe('rule proposals', () => {
  it('takes Rule: lines in the forms models write them', () => {
    const summary = [
      'Added the login form and its tests.',
      '',
      'Rule: Run `npm run build -w @app/ui` before the e2e tests.',
      '- Rule: The API mocks live in test/mocks; never edit fixtures.',
      '**Rule:** Keep migrations append-only.',
      '* **Rule**: Use pnpm, not npm.',
      'As a rule of thumb this was easy.',
      'Rule:',
    ].join('\n');
    expect(extractRuleProposals(summary)).toEqual([
      'Run `npm run build -w @app/ui` before the e2e tests.',
      'The API mocks live in test/mocks; never edit fixtures.',
      'Keep migrations append-only.',
    ]);
  });

  it('skips repeats and rules too long to keep', () => {
    const summary = [
      'Rule: Run tests first.',
      'rule: run tests first',
      `Rule: ${'x'.repeat(301)}`,
      'Rule: Commit with the noreply address.',
    ].join('\n');
    expect(extractRuleProposals(summary)).toEqual([
      'Run tests first.',
      'Commit with the noreply address.',
    ]);
  });

  it('compares rules by their words', () => {
    expect(ruleKey('Run `tests` first.')).toBe(ruleKey('run tests  first'));
  });
});
