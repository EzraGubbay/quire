import { describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  indexOwner: vi.fn(async () => {}),
  createDeckDocument: vi.fn(async () => 'deck'),
  createMarkdownDocument: vi.fn(async () => 'md'),
  createPdfDocument: vi.fn(async () => 'pdf'),
  findDuplicatePdf: vi.fn(async () => 'dup'),
  findMarkdownDoc: vi.fn(async () => 'mddoc'),
  findNoteByTitle: vi.fn(async () => 'notefound'),
  createNote: vi.fn(async () => 'note'),
}));

vi.mock('@/lib/ai/index', () => ({ indexOwner: m.indexOwner }));
vi.mock('@/lib/documents', () => ({
  createDeckDocument: m.createDeckDocument,
  createMarkdownDocument: m.createMarkdownDocument,
  createPdfDocument: m.createPdfDocument,
}));
vi.mock('@/lib/mcp/upload-store', () => ({
  findDuplicatePdf: m.findDuplicatePdf,
  findMarkdownDoc: m.findMarkdownDoc,
  findNoteByTitle: m.findNoteByTitle,
}));
vi.mock('@/lib/notes', () => ({ createNote: m.createNote }));

import { intakeDeps } from './intake';

describe('intakeDeps', () => {
  it('forwards each dep to its module and passes effects through', async () => {
    const effects = { defer: vi.fn(), revalidate: vi.fn() };
    const d = intakeDeps(effects);
    expect(d.defer).toBe(effects.defer);
    expect(d.revalidate).toBe(effects.revalidate);
    expect(await d.findDuplicate('p', 'h', 3)).toBe('dup');
    expect(m.findDuplicatePdf).toHaveBeenCalledWith('p', 'h', 3);
    expect(await d.findMarkdownDoc('p', 't', 'b')).toBe('mddoc');
    expect(await d.findNoteByTitle('p', 't')).toBe('notefound');
    const up = { fileName: 'a.pdf', data: new Uint8Array() };
    expect(await d.createPdf('p', up)).toBe('pdf');
    expect(m.createPdfDocument).toHaveBeenCalledWith('p', up);
    expect(await d.createDeck('p', up)).toBe('deck');
    expect(await d.createMarkdown('p', 't', 'b', 'f')).toBe('md');
    expect(m.createMarkdownDocument).toHaveBeenCalledWith('p', 't', 'b', 'f');
    expect(await d.createNote('p', 't', 'b', { folderId: 'f' })).toBe('note');
    expect(m.createNote).toHaveBeenCalledWith('p', 't', 'b', { folderId: 'f' });
    await d.index('p', 'note', 'n');
    expect(m.indexOwner).toHaveBeenCalledWith('p', 'note', 'n');
  });
});
