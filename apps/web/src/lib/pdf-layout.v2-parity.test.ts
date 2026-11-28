import { vi } from 'vitest';

// Layout v2 must read every page the existing v1 suite covers exactly as v1 does: the whole v1 test file is
// registered again here with `layoutPage` defaulting to `{ version: 2 }`.
vi.mock('./pdf-layout', async (importOriginal) => {
  const real = await importOriginal<typeof import('./pdf-layout')>();
  return {
    ...real,
    layoutPage: (
      items: Parameters<typeof real.layoutPage>[0],
      opts: Parameters<typeof real.layoutPage>[1] = {},
    ) => real.layoutPage(items, { version: 2, ...opts }),
  };
});

await import('./pdf-layout.test');
