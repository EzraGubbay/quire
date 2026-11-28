import { describe, expect, it, vi } from 'vitest';
import { buildNoteContexts, type NoteContextSources, noteContexts, noteMarkdown } from './context';

const note = (id: string, folderId: string | null = null, sessionId: string | null = null) => ({
  id,
  folderId,
  sessionId,
});

function fakes() {
  const src: NoteContextSources = {
    folders: vi.fn(async () => [{ id: 'f1', name: 'Raw' }]),
    sessions: vi.fn(async () => [{ id: 's1', kind: 'lecture' as const, number: 3, extra: 'x' } as never]),
  };
  return src;
}

describe('buildNoteContexts', () => {
  it('maps folder and session hits and leaves misses undefined', () => {
    const ctx = buildNoteContexts(
      [note('a', 'f1', 's1'), note('b', 'gone', 'gone'), note('c')],
      [{ id: 'f1', name: 'Raw' }],
      [{ id: 's1', kind: 'recitation', number: 2 }],
    );
    expect(ctx.get('a')).toEqual({ folder: 'Raw', session: { kind: 'recitation', number: 2 } });
    expect(ctx.get('b')).toEqual({ folder: undefined, session: undefined });
    expect(ctx.get('c')).toEqual({ folder: undefined, session: undefined });
  });

  it('keeps an empty folder name and exposes only kind and number of a session', () => {
    const ctx = buildNoteContexts(
      [note('a', 'f1', 's1')],
      [{ id: 'f1', name: '' }],
      [{ id: 's1', kind: 'lecture', number: 1, title: 'leak' } as never],
    );
    expect(ctx.get('a')?.folder).toBe('');
    expect(Object.keys(ctx.get('a')?.session ?? {})).toEqual(['kind', 'number']);
  });
});

describe('noteContexts', () => {
  it('reads each source once with the project id when needed', async () => {
    const src = fakes();
    const ctx = await noteContexts('p', [note('a', 'f1', 's1'), note('b', 'f1')], src);
    expect(src.folders).toHaveBeenCalledExactlyOnceWith('p');
    expect(src.sessions).toHaveBeenCalledExactlyOnceWith('p');
    expect(ctx.get('a')).toEqual({ folder: 'Raw', session: { kind: 'lecture', number: 3 } });
  });

  it('skips folders when no note has one, and sessions when no note has one', async () => {
    const src = fakes();
    await noteContexts('p', [note('a', null, 's1')], src);
    expect(src.folders).not.toHaveBeenCalled();
    expect(src.sessions).toHaveBeenCalledTimes(1);
    const src2 = fakes();
    await noteContexts('p', [note('a', 'f1')], src2);
    expect(src2.sessions).not.toHaveBeenCalled();
  });

  it('makes no reads for no rows', async () => {
    const src = fakes();
    expect((await noteContexts('p', [], src)).size).toBe(0);
    expect(src.folders).not.toHaveBeenCalled();
    expect(src.sessions).not.toHaveBeenCalled();
  });
});

describe('noteMarkdown', () => {
  it('is the title heading, a blank line, then the body', () => {
    expect(noteMarkdown({ title: 'T', body: 'b' })).toBe('# T\n\nb');
    expect(noteMarkdown({ title: 'T', body: '' })).toBe('# T\n\n');
  });
});
