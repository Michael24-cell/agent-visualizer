import { describe, expect, it } from 'vitest';
import { claudePlanReader, parseAuthStatus } from './claude-plan.js';

describe('Claude plan sign-in', () => {
  it('uses a claude.ai sign-in and keeps only the plan name', () => {
    expect(
      parseAuthStatus(
        JSON.stringify({
          loggedIn: true,
          authMethod: 'claude.ai',
          subscriptionType: 'pro',
          email: 'someone@example.com',
          orgName: 'Someone',
        }),
      ),
    ).toEqual({ signedIn: true, plan: 'pro' });
  });

  it('does not count an API key login, a signed-out CLI, or noise', () => {
    expect(
      parseAuthStatus(
        JSON.stringify({ loggedIn: true, authMethod: 'api_key' }),
      ),
    ).toEqual({ signedIn: false });
    expect(parseAuthStatus(JSON.stringify({ loggedIn: false }))).toEqual({
      signedIn: false,
    });
    expect(parseAuthStatus('not json')).toEqual({ signedIn: false });
  });

  it('treats a missing or failing Claude Code as no plan', async () => {
    const read = claudePlanReader(() => Promise.reject(new Error('ENOENT')));
    expect(await read()).toEqual({ signedIn: false });
  });
});
