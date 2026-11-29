import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Hardware MXC runs live in mxc.live.test.ts via `npm run test:live`.
    exclude: [...configDefaults.exclude, 'tests/**/*.live.test.ts'],
  },
});
