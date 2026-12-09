import { describe, expect, it } from 'vitest';
import type { Note as NoteRow } from '@/db/schema';
import { normalizeMathDelimiters } from '@/lib/markdown';
import { noteLinks, toNote, toNoteSummary } from './notes';
import { Note, NoteLink, NoteSummary } from './schema';

const row = {
  id: '0d6f6c3e-4f5a-4b0b-8f0e-9a6b1d2c3e4f',
  projectId: 'p1',
  title: 'Lecture 3 notes',
  slug: 'lecture-3-notes',
  body: 'See [[Lecture 2]] and $e^{i\\pi}+1=0$.\n',
  tags: [],
  folderId: null,
  sessionId: null,
  status: 'ready',
  error: null,
  createdAt: new Date('2026-11-01T08:00:00Z'),
  updatedAt: new Date('2026-11-02T12:00:00Z'),
} as NoteRow;

describe('toNoteSummary', () => {
  it('maps metadata and omits folder/session when absent', () => {
    const s = toNoteSummary(row);
    expect(s).toEqual({
      id: row.id,
      slug: 'lecture-3-notes',
      title: 'Lecture 3 notes',
      updatedAt: '2026-11-02T12:00:00.000Z',
    });
    expect('folder' in s).toBe(false);
    expect('session' in s).toBe(false);
    expect(NoteSummary.safeParse(s).success).toBe(true);
  });

  it('includes folder name and session kind/number when given', () => {
    const s = toNoteSummary(row, { folder: 'Week 3', session: { kind: 'lecture', number: 3 } });
    expect(s.folder).toBe('Week 3');
    expect(s.session).toEqual({ kind: 'lecture', number: 3 });
    expect(NoteSummary.safeParse(s).success).toBe(true);
  });

  it('does not leak internal fields', () => {
    expect(Object.keys(toNoteSummary(row)).sort()).toEqual(['id', 'slug', 'title', 'updatedAt']);
  });
});

describe('toNote', () => {
  it('adds the raw markdown with wiki-links and LaTeX untouched', () => {
    const n = toNote(row);
    expect(n.markdown).toBe(row.body);
    expect(n.markdown).toContain('[[Lecture 2]]');
    expect(n.markdown).toContain('$e^{i\\pi}+1=0$');
    expect(Note.safeParse(n).success).toBe(true);
  });

  it('bodyNormalized is the web math normalizer applied to the body; markdown stays raw', () => {
    const body = 'Inline \\(x\\) here.\n\n$$y$$\n\n- item $$z$$\n\nCode `\\(k\\)` stays.\n';
    const n = toNote({ ...row, body });
    expect(n.markdown).toBe(body);
    expect(n.bodyNormalized).toBe(normalizeMathDelimiters(body));
    expect(n.bodyNormalized).toContain('$x$');
    expect(n.bodyNormalized).toContain('$$\ny\n$$');
    expect(n.bodyNormalized).toContain('- item $$z$$');
    expect(n.bodyNormalized).toContain('`\\(k\\)`');
    expect(Note.safeParse(n).success).toBe(true);
  });

  it('defaults links to [] and passes provided links through', () => {
    expect(toNote(row).links).toEqual([]);
    const links = [{ target: 'Lecture 2', resolvedId: 'x', kind: 'note' }];
    const n = toNote(row, {}, links);
    expect(n.links).toEqual(links);
    expect(Note.safeParse(n).success).toBe(true);
  });
});

describe('noteLinks', () => {
  it('lists distinct targets in order, keeps anchors, and nulls unresolved ones', async () => {
    const seen: string[] = [];
    const resolve = async (name: string) => {
      seen.push(name);
      if (name === 'A') return { kind: 'note', id: 'id-a' };
      if (name === 'B#3') return { kind: 'document', id: 'id-b' };
      return undefined;
    };
    const links = await noteLinks('[[A]] and [[A|x]], [[B#3]], [[Missing]]', resolve);
    expect(links).toEqual([
      { target: 'A', resolvedId: 'id-a', kind: 'note' },
      { target: 'B#3', resolvedId: 'id-b', kind: 'document' },
      { target: 'Missing', resolvedId: null, kind: null },
    ]);
    expect(seen.sort()).toEqual(['A', 'B#3', 'Missing']);
    for (const l of links) expect(NoteLink.safeParse(l).success).toBe(true);
  });

  it('is empty for a body without links', async () => {
    expect(await noteLinks('no links here', async () => undefined)).toEqual([]);
  });
});
