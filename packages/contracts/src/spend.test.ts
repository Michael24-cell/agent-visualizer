import { describe, expect, it } from 'vitest';
import {
  describeSpend,
  formatTokens,
  projectSpend,
  spendOf,
} from './model-costs.js';

describe('spend', () => {
  it('splits tokens by how they are paid for', () => {
    const spend = spendOf({
      'claude-sonnet-5': {
        provider: 'anthropic',
        inputTokens: 1_000_000,
        outputTokens: 0,
      },
      'gpt-6.1-sol': {
        provider: 'chatgpt',
        inputTokens: 40_000,
        outputTokens: 0,
      },
      'llama3.2:3b': { provider: 'local', inputTokens: 5_000, outputTokens: 0 },
      'mystery-model': {
        provider: 'openai',
        inputTokens: 2_000,
        outputTokens: 0,
      },
    });
    expect(spend).toEqual({
      usd: 2,
      tokens: 1_047_000,
      planTokens: 40_000,
      localTokens: 5_000,
      unpricedTokens: 2_000,
    });
    expect(describeSpend(spend)).toBe(
      '$2.00 at list price · 40k tokens on your ChatGPT plan · 5k tokens on this machine · 2k tokens, price unknown · 1M tokens in all',
    );
  });

  it('reads plainly for one kind of work', () => {
    expect(describeSpend(spendOf({}))).toBe('Nothing used yet');
    expect(
      describeSpend(
        spendOf({
          'gpt-6.1-sol': {
            provider: 'chatgpt',
            inputTokens: 80_000,
            outputTokens: 2_000,
          },
        }),
      ),
    ).toBe('82k tokens on your ChatGPT plan');
    expect(
      describeSpend(
        spendOf({
          'claude-haiku-4-5': {
            provider: 'anthropic',
            inputTokens: 12_000,
            outputTokens: 1_000,
          },
        }),
      ),
    ).toBe('$0.017 at list price · 13k tokens');
  });

  it('formats token counts', () => {
    expect(formatTokens(950)).toBe('950');
    expect(formatTokens(1_200)).toBe('1.2k');
    expect(formatTokens(12_400)).toBe('12k');
    expect(formatTokens(1_400_000)).toBe('1.4M');
  });

  it('adds the Planner to the tasks', () => {
    const totals = projectSpend({
      tasks: {
        a: {
          usage: {
            'claude-sonnet-5': {
              provider: 'anthropic',
              inputTokens: 500_000,
              outputTokens: 0,
            },
          },
        },
        b: {},
      },
      plannerUsage: {
        'claude-sonnet-5': {
          provider: 'anthropic',
          inputTokens: 0,
          outputTokens: 100_000,
        },
      },
    });
    expect(totals.tasks.usd).toBe(1);
    expect(totals.planner.usd).toBe(1);
    expect(totals.total.usd).toBe(2);
  });
});
