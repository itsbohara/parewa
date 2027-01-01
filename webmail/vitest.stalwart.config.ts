import { defineConfig } from 'vitest/config';

/** The JMAP client against a real Stalwart (`npm run test:stalwart`). See the README. */
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/test/integration/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 240_000,
  },
});
