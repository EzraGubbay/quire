import { describe, expect, it, vi } from 'vitest';
import type { Document, Note } from '@/db/schema';
import { type IngestDeps, IngestError, ingest } from './ingest';

const PDF = new TextEncoder().encode('%PDF-1.7 hello');
const doc = (over: Partial<Document> = {}) => ({ id: 'd1', filePath: 'p/d1.pdf', ...over }) as Document;
const note = (over: Partial<Note> = {}) => ({ id: 'n1', title: 'T', body: 'body', ...over }) as Note;

function deps(over: Partial<IngestDeps> = {}) {
  const d = {
    findDuplicate: vi.fn(async () => undefined),
    findMarkdownDoc: vi.fn(async () => undefined),
    findNoteByTitle: vi.fn(async () => undefined),
    createPdf: vi.fn(async () => doc()),
    createDeck: vi.fn(async () => doc()),
    createMarkdown: vi.fn(async () => doc()),
    createNote: vi.fn(async () => note()),
    index: vi.fn(async () => {}),
    defer: vi.fn(),
    revalidate: vi.fn(),
    ...over,
  };
  return d as typeof d & IngestDeps;
}
const base = { projectId: 'p1', folderId: 'f1' };

describe('ingest pdf', () => {
  it('rejects a non-PDF before any store call', async () => {
    const d = deps();
    await expect(
      ingest(
        {
          ...base,
          onDuplicate: 'return',
          file: { kind: 'pdf', fileName: 'a.pdf', data: new Uint8Array([1]) },
        },
        d,
      ),
    ).rejects.toMatchObject({ code: 'not_pdf' });
    expect(d.findDuplicate).not.toHaveBeenCalled();
    expect(d.createPdf).not.toHaveBeenCalled();
  });

  it('returns a duplicate without creating, indexing or revalidating', async () => {
    const d = deps({ findDuplicate: vi.fn(async () => doc({ id: 'old' })) });
    const r = await ingest(
      { ...base, onDuplicate: 'return', file: { kind: 'pdf', fileName: 'a.pdf', data: PDF } },
      d,
    );
    expect(r).toMatchObject({ status: 'duplicate', section: 'documents', document: { id: 'old' } });
    expect(d.createPdf).not.toHaveBeenCalled();
    expect(d.defer).not.toHaveBeenCalled();
    expect(d.revalidate).not.toHaveBeenCalled();
  });

  it("'create' never looks for a duplicate", async () => {
    const d = deps({ findDuplicate: vi.fn(async () => doc({ id: 'old' })) });
    const r = await ingest(
      { ...base, onDuplicate: 'create', file: { kind: 'pdf', fileName: 'a.pdf', data: PDF } },
      d,
    );
    expect(r.status).toBe('created');
    expect(d.findDuplicate).not.toHaveBeenCalled();
  });

  it('adds .pdf, merges meta with the title, defers indexing and revalidates', async () => {
    const d = deps();
    await ingest(
      {
        ...base,
        onDuplicate: 'return',
        file: {
          kind: 'pdf',
          fileName: 'paper',
          data: PDF,
          title: 'Given',
          meta: { year: 2020 },
          doi: '10/x',
        },
      },
      d,
    );
    expect(d.createPdf).toHaveBeenCalledWith('p1', {
      fileName: 'paper.pdf',
      data: PDF,
      folderId: 'f1',
      sourceUrl: null,
      doi: '10/x',
      meta: { year: 2020, title: 'Given' },
    });
    expect(d.defer).toHaveBeenCalledTimes(1);
    expect(d.index).not.toHaveBeenCalled(); // ingest hands over the task; it does not run it
    await (d.defer as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]();
    expect(d.index).toHaveBeenCalledWith('p1', 'document', 'd1');
    expect(d.revalidate).toHaveBeenCalledWith('documents');
  });

  it('wraps a create failure as unreadable, keeping message and cause', async () => {
    const cause = new Error('bad xref');
    const d = deps({
      createPdf: vi.fn(async () => {
        throw cause;
      }),
    });
    const err = await ingest(
      { ...base, onDuplicate: 'create', file: { kind: 'pdf', fileName: 'a.pdf', data: PDF } },
      d,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(IngestError);
    expect(err).toMatchObject({ code: 'unreadable', message: 'bad xref', cause });
  });
});

describe('ingest deck', () => {
  const file = { kind: 'deck', fileName: 'x.pptx', data: new Uint8Array([1, 2]) } as const;
  it('does not index a deck without a rendering', async () => {
    const d = deps({ createDeck: vi.fn(async () => doc({ filePath: null })) });
    await ingest({ ...base, sessionId: 's1', onDuplicate: 'create', file }, d);
    expect(d.createDeck).toHaveBeenCalledWith('p1', {
      fileName: 'x.pptx',
      data: file.data,
      folderId: 'f1',
      sessionId: 's1',
    });
    expect(d.defer).not.toHaveBeenCalled();
    expect(d.revalidate).toHaveBeenCalledWith('documents');
  });
  it('indexes a deck that has a rendering', async () => {
    const d = deps();
    await ingest({ ...base, onDuplicate: 'create', file }, d);
    expect(d.defer).toHaveBeenCalledTimes(1);
  });
  it('passes a spooled deck through as the spool, without bytes', async () => {
    const spool = { path: '/spool/a', size: 2, hash: 'h' };
    const d = deps();
    await ingest({ ...base, onDuplicate: 'create', file: { kind: 'deck', fileName: 'x.pptx', spool } }, d);
    expect(d.createDeck).toHaveBeenCalledWith('p1', {
      fileName: 'x.pptx',
      spool,
      folderId: 'f1',
      sessionId: null,
    });
  });
  it('dedupes a spooled deck by the spool hash', async () => {
    const spool = { path: '/spool/a', size: 2, hash: 'h' };
    const d = deps({ findDuplicate: vi.fn(async () => doc({ id: 'old' })) });
    const r = await ingest(
      { ...base, onDuplicate: 'return', file: { kind: 'deck', fileName: 'x.pptx', spool } },
      d,
    );
    expect(d.findDuplicate).toHaveBeenCalledWith('p1', 'h');
    expect(r).toMatchObject({ status: 'duplicate' });
    expect(d.createDeck).not.toHaveBeenCalled();
  });
});

describe('ingest markdown and notes', () => {
  it('returns an existing markdown document', async () => {
    const d = deps({ findMarkdownDoc: vi.fn(async () => doc({ id: 'old' })) });
    const r = await ingest(
      { ...base, onDuplicate: 'return', file: { kind: 'markdown', title: 'T', body: 'b' } },
      d,
    );
    expect(r).toMatchObject({ status: 'duplicate', document: { id: 'old' } });
    expect(d.createMarkdown).not.toHaveBeenCalled();
  });
  it('creates a markdown document otherwise', async () => {
    const d = deps();
    const r = await ingest(
      { ...base, onDuplicate: 'return', file: { kind: 'markdown', title: 'T', body: 'b' } },
      d,
    );
    expect(r.status).toBe('created');
    expect(d.createMarkdown).toHaveBeenCalledWith('p1', 'T', 'b', 'f1');
    expect(d.defer).toHaveBeenCalledTimes(1);
  });
  it('a same-title note is a duplicate when the text matches modulo line endings, else title_taken', async () => {
    const d = deps({ findNoteByTitle: vi.fn(async () => note({ body: 'a\r\nb\n' })) });
    const file = (body: string) => ({ kind: 'note', title: 'T', body }) as const;
    expect(await ingest({ ...base, onDuplicate: 'return', file: file('a\nb') }, d)).toMatchObject({
      status: 'duplicate',
    });
    expect(await ingest({ ...base, onDuplicate: 'return', file: file('other') }, d)).toMatchObject({
      status: 'title_taken',
    });
    expect(d.createNote).not.toHaveBeenCalled();
  });
  it('creates a note, and skips the title lookup under create', async () => {
    const d = deps({ findNoteByTitle: vi.fn(async () => note()) });
    const r = await ingest(
      { ...base, onDuplicate: 'create', file: { kind: 'note', title: 'T', body: 'b' } },
      d,
    );
    expect(r).toMatchObject({ status: 'created', section: 'notes' });
    expect(d.findNoteByTitle).not.toHaveBeenCalled();
    expect(d.createNote).toHaveBeenCalledWith('p1', 'T', 'b', { folderId: 'f1' });
    expect(d.revalidate).toHaveBeenCalledWith('notes');
  });
});
