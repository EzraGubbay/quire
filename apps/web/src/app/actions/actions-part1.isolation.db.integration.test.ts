// @vitest-environment node
// Two-user isolation for the notes, annotations, sources, search, discover, indexes and session-companion actions:
// user A naming user B's project or child ids gets exactly what A gets for ids that do not exist, and nothing of
// either user changes (see lib/testing/isolation.ts). Against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run actions-part1.isolation.db.integration
// Every row belongs to run-unique users and is deleted afterwards; never touches shared singleton rows.
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '@/core/identity/viewer';
import { db, getSql } from '@/db/client';
import { annotations, links, notes, sources } from '@/db/schema';
import { backlinksTo } from '@/lib/notes';
import { expectIsolated, form, type IsolationRow, uncovered } from '@/lib/testing/isolation';
import { type ProjectFixture, seedTwoUsers, type TwoUsers, type UserFixture } from '@/lib/testing/two-users';

const h = vi.hoisted(() => {
  const ownFilesDir = process.env.FILES_DIR
    ? undefined
    : `${process.env.TMPDIR ?? '/tmp'}/quire-iso-actions1-${process.pid}`;
  if (ownFilesDir) process.env.FILES_DIR = ownFilesDir;
  return { ownFilesDir, viewer: null as Viewer | null, login: '' };
});

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
vi.mock('@/lib/require-viewer', () => ({
  requireViewer: async () => {
    if (!h.viewer) throw new Error('no viewer');
    return h.viewer;
  },
}));
vi.mock('@/lib/require-session', () => ({ requireSession: async () => h.login }));
// No model calls and no shared spend state: indexing and discovery are stubbed, the budget always allows.
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(async () => {}), removeOwner: vi.fn(async () => {}) }));
vi.mock('@/lib/ai/discover', () => ({
  discover: vi.fn(async () => ({ queries: ['stub'], candidates: [] })),
}));
vi.mock('@/lib/ai/ledger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/ledger')>()),
  assertBudget: vi.fn(async () => ({})),
}));
vi.mock('@/lib/platform-server', () => ({
  currentFeature: async () => ({ platform: 'desktop', level: 'on' }),
}));

import * as annotationActions from './annotations';
import * as discoverActions from './discover';
import * as indexActions from './indexes';
import * as noteActions from './notes';
import * as searchActions from './search';
import * as companionActions from './session-companions';
import * as sourceActions from './sources';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;

/** Runs the action as the row's caller. */
function as<T>(viewer: Viewer, call: () => T): T {
  h.viewer = viewer;
  return call();
}

const mdFile = (title: string) => new File([`# ${title}\n\nisolation upload`], 'isolation.md');
const sourceForm = (slug: string, id: string) =>
  form({ slug, id, url: '', title: 'Isolation source', type: 'web', description: '' });
const candidate = {
  title: 'Isolation paper',
  authors: [],
  year: null,
  abstract: '',
  url: 'https://example.org/isolation-paper',
};

const rows: IsolationRow[] = [
  // notes
  {
    surface: 'notes.createNoteAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        noteActions.createNoteAction(
          {},
          form({ slug: target.course.slug, title: 'Isolation note', folderId: target.course.noteFolderId }),
        ),
      ),
  },
  {
    surface: 'notes.createNoteAction (own project, their folder)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        noteActions.createNoteAction(
          {},
          form({ slug: own.course.slug, title: 'Isolation note', folderId: target.course.noteFolderId }),
        ),
      ),
  },
  {
    surface: 'notes.uploadNoteAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        noteActions.uploadNoteAction(
          form({ slug: target.course.slug, folderId: '', file: mdFile('Isolation upload one') }),
        ),
      ),
  },
  {
    surface: 'notes.uploadNoteAction (own project, their folder)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        noteActions.uploadNoteAction(
          form({
            slug: own.course.slug,
            folderId: target.course.noteFolderId,
            file: mdFile('Isolation upload two'),
          }),
        ),
      ),
  },
  {
    surface: 'notes.createNoteFolderAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        noteActions.createNoteFolderAction(
          {},
          form({ slug: target.course.slug, name: 'Iso folder', parentId: '' }),
        ),
      ),
  },
  {
    surface: 'notes.createNoteFolderAction (own project, their parent folder)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        noteActions.createNoteFolderAction(
          {},
          form({ slug: own.course.slug, name: 'Iso folder', parentId: target.course.noteFolderId }),
        ),
      ),
  },
  {
    surface: 'notes.moveNoteAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        noteActions.moveNoteAction(target.course.slug, target.course.noteId, target.course.noteFolderId),
      ),
  },
  {
    surface: 'notes.moveNoteAction (own project, their note)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        noteActions.moveNoteAction(own.course.slug, target.course.noteId, own.course.noteFolderId),
      ),
  },
  {
    surface: 'notes.moveNoteAction (own note, their folder)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        noteActions.moveNoteAction(own.course.slug, own.course.noteId, target.course.noteFolderId),
      ),
  },
  {
    surface: 'notes.noteVersionAction',
    call: ({ viewer, target }) =>
      as(viewer, () => noteActions.noteVersionAction(target.course.slug, target.course.noteId)),
  },
  {
    surface: 'notes.noteVersionAction (own project, their note)',
    call: ({ viewer, own, target }) =>
      as(viewer, () => noteActions.noteVersionAction(own.course.slug, target.course.noteId)),
  },
  {
    surface: 'notes.updateNoteAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        noteActions.updateNoteAction(target.course.slug, target.course.noteId, { body: 'isolation body' }),
      ),
  },
  {
    surface: 'notes.updateNoteAction (own project, their note)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        noteActions.updateNoteAction(own.course.slug, target.course.noteId, { body: 'isolation body' }),
      ),
  },
  // Only the project: a name that matches nothing creates a note, by design, so no child variant.
  {
    surface: 'notes.followWikiLinkAction',
    call: ({ viewer, target }) =>
      as(viewer, () => noteActions.followWikiLinkAction(target.course.slug, target.course.noteTitle)),
  },
  {
    surface: 'notes.estimateSynthesisAction',
    call: ({ viewer, target }) =>
      as(viewer, () => noteActions.estimateSynthesisAction(target.course.slug, target.course.noteId)),
  },
  {
    surface: 'notes.estimateSynthesisAction (own project, their note)',
    call: ({ viewer, own, target }) =>
      as(viewer, () => noteActions.estimateSynthesisAction(own.course.slug, target.course.noteId)),
  },
  {
    surface: 'notes.synthesizeAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        noteActions.synthesizeAction(target.course.slug, target.course.noteId, 'Isolation synth'),
      ),
  },
  {
    surface: 'notes.synthesizeAction (own project, their note)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        noteActions.synthesizeAction(own.course.slug, target.course.noteId, 'Isolation synth'),
      ),
  },
  // beforeAll gives each user's course note a raw note to be synthesized from.
  {
    surface: 'notes.retrySynthesisAction',
    call: ({ viewer, target }) =>
      as(viewer, () => noteActions.retrySynthesisAction(target.course.slug, target.course.noteId)),
  },
  {
    surface: 'notes.retrySynthesisAction (own project, their note)',
    call: ({ viewer, own, target }) =>
      as(viewer, () => noteActions.retrySynthesisAction(own.course.slug, target.course.noteId)),
  },
  // After the retry rows: the controls rewrite the synthesized-from link.
  {
    surface: 'notes.setSynthesizedFromAction',
    call: ({ viewer, target }) =>
      as(viewer, () => noteActions.setSynthesizedFromAction(target.course.slug, target.course.noteId, null)),
  },
  {
    surface: 'notes.setSynthesizedFromAction (own project, their note)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        noteActions.setSynthesizedFromAction(own.course.slug, target.course.noteId, own.course.noteId),
      ),
  },
  {
    surface: 'notes.setSynthesizedFromAction (own note, their raw note)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        noteActions.setSynthesizedFromAction(own.course.slug, own.course.noteId, target.course.noteId),
      ),
  },

  // annotations
  {
    surface: 'annotations.createAnnotationAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        annotationActions.createAnnotationAction(target.course.slug, {
          documentId: target.course.documentId,
          body: 'isolation annotation',
        }),
      ),
  },
  {
    surface: 'annotations.createAnnotationAction (own project, their document)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        annotationActions.createAnnotationAction(own.course.slug, {
          documentId: target.course.documentId,
          body: 'isolation annotation',
        }),
      ),
  },
  {
    surface: 'annotations.updateAnnotationAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        annotationActions.updateAnnotationAction(
          target.course.slug,
          target.course.documentId,
          target.course.annotationId,
          { body: 'isolation edit' },
        ),
      ),
  },
  // The body links to A's own note: a link row written for B's annotation would surface B's text in A's backlinks.
  {
    surface: 'annotations.updateAnnotationAction (own project, their annotation)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        annotationActions.updateAnnotationAction(
          own.course.slug,
          own.course.documentId,
          target.course.annotationId,
          {
            body: `see [[${own.course.noteTitle}]]`,
          },
        ),
      ),
  },
  {
    surface: 'annotations.updateAnnotationAction (own project, their document and annotation)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        annotationActions.updateAnnotationAction(
          own.course.slug,
          target.course.documentId,
          target.course.annotationId,
          { body: `see [[${own.course.noteTitle}]]` },
        ),
      ),
  },

  // sources
  {
    surface: 'sources.saveSourceAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        sourceActions.saveSourceAction({}, sourceForm(target.research.slug, target.research.sourceId)),
      ),
  },
  {
    surface: 'sources.saveSourceAction (own project, their source)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        sourceActions.saveSourceAction({}, sourceForm(own.research.slug, target.research.sourceId)),
      ),
  },

  // search and discover
  {
    surface: 'search.searchAction',
    call: ({ viewer, target }) =>
      as(viewer, () => searchActions.searchAction(target.research.slug, target.marker)),
  },
  {
    surface: 'discover.discoverAction',
    call: ({ viewer, target }) =>
      as(viewer, () => discoverActions.discoverAction(target.research.slug, 'isolation query')),
  },
  {
    surface: 'discover.addCandidateAction',
    call: ({ viewer, target }) =>
      as(viewer, () => discoverActions.addCandidateAction(target.research.slug, candidate, 'source')),
  },

  // indexes
  {
    surface: 'indexes.editIndexEntryAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        indexActions.editIndexEntryAction(target.course.slug, target.course.indexKey, 1, {
          op: 'title',
          base: `Index ${target.marker}-course`,
          title: 'Isolation index',
        }),
      ),
  },
  {
    surface: 'indexes.editIndexEntryAction (own course, their index key)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        indexActions.editIndexEntryAction(own.course.slug, target.course.indexKey, 1, {
          op: 'title',
          base: `Index ${target.marker}-course`,
          title: 'Isolation index',
        }),
      ),
  },
  {
    surface: 'indexes.acceptIndexDraftAction',
    call: ({ viewer, target }) =>
      as(viewer, () => indexActions.acceptIndexDraftAction(target.course.slug, target.course.indexKey, 1)),
  },
  {
    surface: 'indexes.acceptIndexDraftAction (own course, their index key)',
    call: ({ viewer, own, target }) =>
      as(viewer, () => indexActions.acceptIndexDraftAction(own.course.slug, target.course.indexKey, 1)),
  },

  // session companions
  {
    surface: 'session-companions.setRecordingUrlAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        companionActions.setRecordingUrlAction(
          target.course.slug,
          target.course.sessionId,
          'https://example.org/isolation',
        ),
      ),
  },
  {
    surface: 'session-companions.setRecordingUrlAction (own course, their session)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        companionActions.setRecordingUrlAction(
          own.course.slug,
          target.course.sessionId,
          'https://example.org/isolation',
        ),
      ),
  },
  {
    surface: 'session-companions.savePreQuestionAnswerAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        companionActions.savePreQuestionAnswerAction(target.course.slug, target.course.sessionId, {
          index: 0,
          q: 'Isolation question?',
          answer: 'isolation answer',
        }),
      ),
  },
  {
    surface: 'session-companions.savePreQuestionAnswerAction (own course, their session)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        companionActions.savePreQuestionAnswerAction(own.course.slug, target.course.sessionId, {
          index: 0,
          q: 'Isolation question?',
          answer: 'isolation answer',
        }),
      ),
  },
  {
    surface: 'session-companions.changeMarkAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        companionActions.changeMarkAction(target.course.slug, target.course.sessionId, {
          op: 'add',
          id: randomUUID(),
          t: 5,
        }),
      ),
  },
  {
    surface: 'session-companions.changeMarkAction (own course, their session)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        companionActions.changeMarkAction(own.course.slug, target.course.sessionId, {
          op: 'add',
          id: randomUUID(),
          t: 5,
        }),
      ),
  },
];

/** Rows whose control deletes A's note, annotation or source: each runs on rows made for it alone. */
const destructive: IsolationRow[] = [
  {
    surface: 'notes.deleteNoteAction',
    call: ({ viewer, target }) =>
      as(viewer, () => noteActions.deleteNoteAction(target.course.slug, target.course.noteId)),
  },
  {
    surface: 'notes.deleteNoteAction (own project, their note)',
    call: ({ viewer, own, target }) =>
      as(viewer, () => noteActions.deleteNoteAction(own.course.slug, target.course.noteId)),
  },
  {
    surface: 'notes.promoteNoteAction',
    call: ({ viewer, target }) =>
      as(viewer, () => noteActions.promoteNoteAction(target.course.slug, target.course.noteId)),
  },
  {
    surface: 'notes.promoteNoteAction (own project, their note)',
    call: ({ viewer, own, target }) =>
      as(viewer, () => noteActions.promoteNoteAction(own.course.slug, target.course.noteId)),
  },
  {
    surface: 'annotations.deleteAnnotationAction',
    call: ({ viewer, target }) =>
      as(viewer, () =>
        annotationActions.deleteAnnotationAction(
          target.course.slug,
          target.course.documentId,
          target.course.annotationId,
        ),
      ),
  },
  {
    surface: 'annotations.deleteAnnotationAction (own project, their annotation)',
    call: ({ viewer, own, target }) =>
      as(viewer, () =>
        annotationActions.deleteAnnotationAction(
          own.course.slug,
          own.course.documentId,
          target.course.annotationId,
        ),
      ),
  },
  {
    surface: 'sources.deleteSourceAction',
    call: ({ viewer, target }) =>
      as(viewer, () => sourceActions.deleteSourceAction(target.research.slug, target.research.sourceId)),
  },
  {
    surface: 'sources.deleteSourceAction (own project, their source)',
    call: ({ viewer, own, target }) =>
      as(viewer, () => sourceActions.deleteSourceAction(own.research.slug, target.research.sourceId)),
  },
];

/** Every action exported by the seven modules, so a new one without a row fails. */
const surfaces = Object.entries({
  notes: noteActions,
  annotations: annotationActions,
  sources: sourceActions,
  search: searchActions,
  discover: discoverActions,
  indexes: indexActions,
  'session-companions': companionActions,
}).flatMap(([file, mod]) =>
  Object.entries(mod)
    .filter(([, value]) => typeof value === 'function')
    .map(([name]) => `${file}.${name}`),
);

let fresh = 0;

/** The project fixture with a new note, annotation and source in place of the seeded ones. */
async function withFreshRows(p: ProjectFixture): Promise<ProjectFixture> {
  fresh += 1;
  const noteTitle = `Fresh note ${p.slug} ${fresh}`;
  const noteSlug = `fresh-note-${p.slug}-${fresh}`;
  const [note] = await db
    .insert(notes)
    .values({ projectId: p.id, title: noteTitle, slug: noteSlug, body: 'fresh' })
    .returning();
  const [annotation] = await db
    .insert(annotations)
    .values({ projectId: p.id, documentId: p.documentId, body: 'fresh' })
    .returning();
  const [source] = await db
    .insert(sources)
    .values({ projectId: p.id, title: `Fresh source ${p.slug} ${fresh}` })
    .returning();
  if (!note || !annotation || !source) throw new Error('insert returned no row');
  return { ...p, noteId: note.id, noteTitle, noteSlug, annotationId: annotation.id, sourceId: source.id };
}

async function freshWorld(users: TwoUsers): Promise<TwoUsers> {
  const remake = async (u: UserFixture): Promise<UserFixture> => ({
    ...u,
    course: await withFreshRows(u.course),
    research: await withFreshRows(u.research),
  });
  return { ...users, a: await remake(users.a), b: await remake(users.b) };
}

/** A raw note in the user's course that the course's fixture note was synthesized from. */
async function linkRawNote(p: ProjectFixture): Promise<void> {
  const [raw] = await db
    .insert(notes)
    .values({ projectId: p.id, title: `Raw ${p.slug}`, slug: `raw-${p.slug}`, body: 'raw' })
    .returning();
  if (!raw) throw new Error('insert returned no row');
  await db.insert(links).values({
    projectId: p.id,
    fromKind: 'note',
    fromId: p.noteId,
    toKind: 'note',
    toId: raw.id,
    kind: 'synthesized',
  });
}

describe.skipIf(!run)('actions part 1: two-user isolation (integration)', () => {
  let users: TwoUsers;

  beforeAll(async () => {
    users = await seedTwoUsers();
    h.login = users.a.account.login;
    await linkRawNote(users.a.course);
    await linkRawNote(users.b.course);
  }, 30_000);

  afterAll(async () => {
    await users?.cleanup();
    if (h.ownFilesDir) rmSync(h.ownFilesDir, { recursive: true, force: true });
    await getSql().end();
  });

  it('has a row for every action in the seven modules', () => {
    expect(surfaces.length).toBeGreaterThanOrEqual(26);
    expect(uncovered(surfaces, [...rows, ...destructive])).toEqual([]);
  });

  it.each(rows)('$surface', (row) => expectIsolated(users, row), 20_000);

  it.each(destructive)('$surface', async (row) => expectIsolated(await freshWorld(users), row), 20_000);

  it("backlinks never read another project's note, document or annotation", async () => {
    const { a, b } = users;
    // Link rows in A's project that name B's rows, as a forged write would leave them.
    await db.insert(links).values([
      {
        projectId: a.course.id,
        fromKind: 'note',
        fromId: b.course.noteId,
        toKind: 'note',
        toId: a.course.noteId,
      },
      {
        projectId: a.course.id,
        fromKind: 'document',
        fromId: b.course.documentId,
        toKind: 'note',
        toId: a.course.noteId,
      },
      {
        projectId: a.course.id,
        fromKind: 'annotation',
        fromId: b.course.annotationId,
        toKind: 'note',
        toId: a.course.noteId,
      },
    ]);
    const text = JSON.stringify(await backlinksTo(a.course.id, 'note', a.course.noteId));
    expect(text).not.toContain(b.marker);
  });
});
