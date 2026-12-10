import { describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ after: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('next/server', () => ({ after: m.after }));
vi.mock('next/cache', () => ({ revalidatePath: m.revalidatePath }));
vi.mock('@/lib/projects', () => ({ projectBase: (p: { slug: string }) => `/c/${p.slug}` }));

import { IngestError } from '@/core/intake/ingest';
import { PdfReadError } from '@/lib/pdf-read-error';
import { ingestErrorText, requestEffects } from './intake-effects';

describe('requestEffects', () => {
  it('defers through after() and swallows task failures', async () => {
    const fx = requestEffects({ slug: 'algo', kind: 'course' });
    const task = vi.fn(async () => {
      throw new Error('boom');
    });
    fx.defer(task);
    const scheduled = m.after.mock.calls[0]?.[0] as () => Promise<unknown>;
    await expect(scheduled()).resolves.toBeUndefined();
    expect(task).toHaveBeenCalledTimes(1);
  });
  it('revalidates the project section', () => {
    requestEffects({ slug: 'algo', kind: 'course' }).revalidate('documents');
    expect(m.revalidatePath).toHaveBeenCalledWith('/c/algo/documents');
  });
});

describe('ingestErrorText', () => {
  it('keeps the not-a-PDF message and wraps read failures', () => {
    expect(ingestErrorText(new IngestError('not_pdf', 'That is not a PDF (no %PDF header).'))).toBe(
      'That is not a PDF (no %PDF header).',
    );
    expect(
      ingestErrorText(new IngestError('unreadable', 'bad xref', { cause: new PdfReadError('bad xref') })),
    ).toBe('Could not read that PDF: bad xref');
    expect(ingestErrorText(new PdfReadError('x'))).toBe('Could not read that PDF: x');
  });
  it('does not show a database or filesystem failure as an unreadable PDF', () => {
    const fs = new Error("ENOSPC: no space left, open '/data/files/x'");
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const text = ingestErrorText(new IngestError('unreadable', fs.message, { cause: fs }));
    expect(log).toHaveBeenCalledWith('[intake] create failed:', fs);
    log.mockRestore();
    expect(text).toBe('Could not save that PDF. Try again.');
    expect(ingestErrorText(fs)).toBe(text);
    expect(text).not.toMatch(/ENOSPC|Could not read/);
  });
});
