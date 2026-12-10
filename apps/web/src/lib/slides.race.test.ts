// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { rawPdf } from './testing/raw-pdf';

const tmp = mkdtempSync(path.join(tmpdir(), 'slides-race-'));
process.env.FILES_DIR = tmp;
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// Wrap the real openPdf so a test can run code while the PDF is "opening" and see whether destroy ran.
const hooks = vi.hoisted(() => ({
  duringOpen: null as null | (() => Promise<void>),
  destroy: null as null | ReturnType<typeof vi.fn>,
}));
vi.mock('@/core/pdf/open', async (orig) => {
  const real = await orig<typeof import('@/core/pdf/open')>();
  return {
    ...real,
    openPdf: async (...args: Parameters<typeof real.openPdf>) => {
      const pdf = await real.openPdf(...args);
      await hooks.duringOpen?.();
      const destroy = vi.fn(() => pdf.destroy());
      hooks.destroy = destroy;
      return Object.assign(Object.create(pdf), { destroy }) as typeof pdf;
    },
  };
});

describe('renderPageImages concurrency and cleanup', () => {
  let renderPageImages: typeof import('./slides').renderPageImages;
  let slidesStamp: typeof import('./slides').slidesStamp;
  beforeAll(async () => {
    ({ renderPageImages, slidesStamp } = await import('./slides'));
  });
  beforeEach(() => {
    hooks.duringOpen = null;
    hooks.destroy = null;
  });

  it('does not wipe a dir that a concurrent call stamped while the PDF was opening', async () => {
    const id = 'racing';
    await mkdir(path.join(tmp, id), { recursive: true });
    await writeFile(path.join(tmp, id, `${id}.pdf`), rawPdf('BT /F1 24 Tf 50 200 Td (hello) Tj ET'));
    const doc = { projectId: id, id, filePath: path.join(id, `${id}.pdf`), pageCount: 1, fileSize: 100 };
    const slides = path.join(tmp, id, `${id}.slides`);
    hooks.duringOpen = async () => {
      // Stands in for a concurrent call that wiped, stamped and rendered while this one was opening the PDF.
      await mkdir(slides, { recursive: true });
      await writeFile(path.join(slides, '.stamp'), slidesStamp(doc));
      await writeFile(path.join(slides, '2.jpg'), 'concurrent-marker');
    };
    await renderPageImages(doc);
    expect((await readFile(path.join(slides, '2.jpg'))).toString()).toBe('concurrent-marker');
  });

  it('destroys the PDF when the wipe throws', async () => {
    const id = 'broken';
    // The project dir is a regular file, so the wipe cannot recreate the slides dir under it.
    await writeFile(path.join(tmp, id), 'not a dir');
    const other = 'readable';
    await mkdir(path.join(tmp, other), { recursive: true });
    await writeFile(path.join(tmp, other, 'a.pdf'), rawPdf('BT /F1 24 Tf 50 200 Td (hello) Tj ET'));
    const doc = { projectId: id, id, filePath: path.join(other, 'a.pdf'), pageCount: 1, fileSize: 100 };
    await expect(renderPageImages(doc)).rejects.toThrow();
    expect(hooks.destroy).toHaveBeenCalledTimes(1);
    expect(await stat(path.join(tmp, id))).toBeTruthy();
  });
});
