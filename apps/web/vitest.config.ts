import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    css: { modules: { classNameStrategy: 'non-scoped' } },
    // Component tests (.tsx) get jsdom and jest-dom; everything else runs in node, which skips building a DOM per
    // file. A file can still pick its environment with a `// @vitest-environment` comment.
    projects: [
      { extends: true, test: { name: 'node', environment: 'node', include: ['src/**/*.test.ts'] } },
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'jsdom',
          include: ['src/**/*.test.tsx'],
          setupFiles: ['./vitest.setup.ts'],
        },
      },
    ],
  },
  resolve: { alias: { '@': new URL('./src', import.meta.url).pathname } },
});
