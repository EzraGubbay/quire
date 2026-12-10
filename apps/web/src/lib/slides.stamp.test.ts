// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rawPdf } from './testing/raw-pdf';

// The `.slides` cache is stamped with the render version and PDF size: an unstamped or mismatched dir is wiped and
// re-rendered, a matching one is served without opening the PDF.
const tmp = mkdtempSync(path.join(tmpdir(), 'slides-stamp-'));
process.env.FILES_DIR = tmp;
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('renderPageImages stamp', () => {
  let renderPageImages: typeof import('./slides').renderPageImages;
  let slidesStamp: typeof import('./slides').slidesStamp;
  beforeAll(async () => {
    ({ renderPageImages, slidesStamp } = await import('./slides'));
  });

  async function docFor(id: string, fileSize: number) {
    await mkdir(path.join(tmp, id), { recursive: true });
    await writeFile(path.join(tmp, id, `${id}.pdf`), rawPdf('BT /F1 24 Tf 50 200 Td (hello) Tj ET'));
    return { projectId: id, id, filePath: path.join(id, `${id}.pdf`), pageCount: 1, fileSize };
  }
  const jpg = (id: string) => path.join(tmp, id, `${id}.slides`, '1.jpg');
  const stampFile = (id: string) => path.join(tmp, id, `${id}.slides`, '.stamp');

  it('wipes an unstamped dir and re-renders it', async () => {
    const doc = await docFor('unstamped', 100);
    await mkdir(path.dirname(jpg(doc.id)), { recursive: true });
    await writeFile(jpg(doc.id), 'garbage');
    const imgs = await renderPageImages(doc);
    expect(imgs).toHaveLength(1);
    const bytes = await readFile(jpg(doc.id));
    expect(bytes.toString()).not.toBe('garbage');
    expect(bytes[0]).toBe(0xff);
    expect(await readFile(stampFile(doc.id), 'utf8')).toBe(slidesStamp(doc));
  });

  it('serves a matching stamp without reading the PDF', async () => {
    const doc = await docFor('fresh', 100);
    await renderPageImages(doc);
    await writeFile(jpg(doc.id), 'cached-marker');
    await rm(path.join(tmp, doc.filePath));
    const imgs = await renderPageImages(doc);
    expect(imgs).toHaveLength(1);
    expect((await readFile(jpg(doc.id))).toString()).toBe('cached-marker');
  });

  it('keeps the old images and stamp when a stale deck has lost its PDF', async () => {
    const doc = await docFor('lost-pdf', 100);
    await renderPageImages(doc);
    await rm(path.join(tmp, doc.filePath));
    await expect(renderPageImages({ ...doc, fileSize: 200 })).rejects.toThrow();
    expect((await readFile(jpg(doc.id))).length).toBeGreaterThan(0);
    expect(await readFile(stampFile(doc.id), 'utf8')).toBe(slidesStamp(doc));
  });

  it('re-renders when the file size changes', async () => {
    const doc = await docFor('resized', 100);
    await renderPageImages(doc);
    await writeFile(jpg(doc.id), 'cached-marker');
    const imgs = await renderPageImages({ ...doc, fileSize: 200 });
    expect(imgs).toHaveLength(1);
    expect((await readFile(jpg(doc.id))).toString()).not.toBe('cached-marker');
    expect(await readFile(stampFile(doc.id), 'utf8')).toBe(slidesStamp({ fileSize: 200 }));
  });
});
