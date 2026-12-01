import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Many tests start real PowerShell and Node processes. A cold start on a busy GitHub runner took over the
    // 5 s default (the heron script parse test), so the floor is 30 s; tests that need longer still set their own.
    testTimeout: 30_000,
    // Hardware MXC runs live in mxc.live.test.ts via `npm run test:live`.
    exclude: [...configDefaults.exclude, 'tests/**/*.live.test.ts'],
  },
});
