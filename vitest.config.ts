import { defineConfig } from 'vitest/config';

// The service tests run real SQLite, git and timers, many files at once.
// Alone each takes well under a second; on a busy computer a few took
// over the 5 s default and failed for no fault of their own. 20 s keeps
// headroom while still catching a test that hangs.
export default defineConfig({
  test: {
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
