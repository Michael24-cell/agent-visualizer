import { describe, expect, it } from 'vitest';
import {
  applyRulesBlock,
  extractRuleProposals,
  renderRulesBlock,
  ruleKey,
} from './rules.js';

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

describe('rules in the folder', () => {
  const block = renderRulesBlock(['Use pnpm.', 'Run\n  tests first.']);

  it('writes a marked block with one line per rule', () => {
    expect(block.split('\n').slice(1)).toEqual([
      '## Project rules',
      '',
      'Learned from earlier work on this project. Follow them.',
      '',
      '- Use pnpm.',
      '- Run tests first.',
      '<!-- harness:rules end -->',
    ]);
  });

  it('adds the block after what is there, and replaces only the block', () => {
    expect(applyRulesBlock(undefined, block)).toBe(`${block}\n`);
    const mine = '# Notes\n\nMy own instructions.\n';
    const added = applyRulesBlock(mine, block)!;
    expect(added).toBe(`# Notes\n\nMy own instructions.\n\n${block}\n`);

    const edited = `${added}\nMore of mine.\n`;
    const newer = renderRulesBlock(['Use pnpm 9.']);
    const replaced = applyRulesBlock(edited, newer)!;
    expect(replaced).toContain('My own instructions.');
    expect(replaced).toContain('More of mine.');
    expect(replaced).toContain('- Use pnpm 9.');
    expect(replaced).not.toContain('- Use pnpm.');
    // Saving the same rules again changes nothing.
    expect(applyRulesBlock(replaced, newer)).toBe(replaced);
  });

  it('takes the block out when there are no rules left', () => {
    const mine = '# Notes\n\nMy own instructions.\n';
    const added = applyRulesBlock(mine, block)!;
    expect(applyRulesBlock(added, undefined)).toBe(mine);
    expect(applyRulesBlock(`${block}\n`, undefined)).toBe('');
    expect(applyRulesBlock(mine, undefined)).toBe(mine);
    expect(applyRulesBlock(undefined, undefined)).toBeUndefined();
  });
});
