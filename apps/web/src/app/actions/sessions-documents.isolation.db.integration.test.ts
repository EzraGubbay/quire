// @vitest-environment node
// Two-user isolation of the session, session-repair, document, extraction and extraction-pages Server Actions,
// against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run sessions-documents.isolation
// User A calls every action with user B's ids (and with A's own project holding B's child ids): the outcome must
// equal the one for ids that exist nowhere, and nothing of either user may change, files on disk included. Rows
// belong to run-unique users and are deleted afterwards.
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '@/core/identity/viewer';
import { db, getSql } from '@/db/client';
import * as s from '@/db/schema';
import { filePath } from '@/lib/files';
import { getSession } from '@/lib/sessions';
import { expectIsolated, form, type IsolationRow, uncovered } from '@/lib/testing/isolation';
import { tinyPdf } from '@/lib/testing/tiny-pdf';
import { seedTwoUsers, snapshot, type TwoUsers, type UserFixture } from '@/lib/testing/two-users';
import * as documents from './documents';
import * as extraction from './extraction';
import * as extractionPages from './extraction-pages';
import * as sessionRepair from './session-repair';
import * as sessions from './sessions';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const ownFilesDir = vi.hoisted(() => {
  if (process.env.FILES_DIR) return undefined;
  const dir = `${process.env.TMPDIR ?? '/tmp'}/quire-iso-mu14-${process.pid}`;
  process.env.FILES_DIR = dir;
  return dir;
});

// The caller is always user A; set once the users are seeded.
const caller = vi.hoisted(() => ({ viewer: null as Viewer | null, login: '' }));
vi.mock('@/lib/require-viewer', () => ({
  requireViewer: async () => {
    if (!caller.viewer) throw new Error('no caller');
    return caller.viewer;
  },
}));
vi.mock('@/lib/require-session', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/require-session')>()),
  requireSession: async () => caller.login,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
// Background work (indexing) never runs here.
vi.mock('next/server', () => ({ after: vi.fn() }));
// No network: a reference resolves to metadata without a PDF, so the import makes a paper stub.
vi.mock('@/lib/ingest', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/ingest')>()),
  resolveReference: vi.fn(async () => ({ title: 'A paper', authors: [], year: null, abstract: '' })),
}));

const one = <T>(rows: T[]): T => {
  if (!rows[0]) throw new Error('insert returned no row');
  return rows[0];
};

const pdfBytes = (text: string) =>
  new Uint8Array(tinyPdf([{ runs: [{ font: 'body', size: 10, x: 50, y: 780, glyphs: text }] }]));
const pdf = () => new File([pdfBytes('attached')], 'attached.pdf', { type: 'application/pdf' });

/** A stored PDF document in a fresh folder of the project, optionally in a session. */
async function addDeck(projectId: string, marker: string, sessionId: string | null) {
  const folder = one(
    await db
      .insert(s.folders)
      .values({ projectId, name: `Folder ${marker} ${randomUUID()}`, scope: 'documents' })
      .returning(),
  );
  const id = randomUUID();
  const data = pdfBytes(marker);
  const rel = path.join(projectId, `${id}.pdf`);
  await mkdir(path.dirname(filePath(rel)), { recursive: true });
  await writeFile(filePath(rel), data);
  await db.insert(s.documents).values({
    id,
    projectId,
    folderId: folder.id,
    sessionId,
    kind: 'pdf',
    title: `Deck ${marker}`,
    filePath: rel,
    fileSize: data.byteLength,
    pageCount: 1,
  });
  return { folderId: folder.id, documentId: id };
}

/**
 * Fresh rows for A (an empty session with an empty note, so the session check reports it; a deck in no session; a
 * repair to undo; a research paper in its own folder), so every row's control acts on rows no earlier control used
 * up.
 */
async function refill(u: UserFixture): Promise<void> {
  const c = u.course;
  const numbers = await db
    .select({ n: s.sessions.number })
    .from(s.sessions)
    .where(and(eq(s.sessions.projectId, c.id), eq(s.sessions.kind, 'lecture')));
  const number = Math.max(0, ...numbers.map((r) => r.n)) + 1;
  const session = one(
    await db
      .insert(s.sessions)
      .values({ projectId: c.id, kind: 'lecture', number, title: u.marker })
      .returning(),
  );
  const deck = await addDeck(c.id, u.marker, null);
  const note = one(
    await db
      .insert(s.notes)
      .values({
        projectId: c.id,
        title: `Note ${u.marker} ${session.number}`,
        slug: `note-${randomUUID()}`,
        body: '',
        sessionId: session.id,
      })
      .returning(),
  );
  const repair = one(
    await db
      .insert(s.sessionRepairs)
      .values({
        projectId: c.id,
        anomalyId: `anomaly-${u.marker}`,
        choice: {} as never,
        ops: [],
        inverse: [],
      })
      .returning(),
  );
  const paper = await addDeck(u.research.id, u.marker, null);
  Object.assign(c, {
    sessionId: session.id,
    documentId: deck.documentId,
    folderId: deck.folderId,
    noteId: note.id,
    sessionRepairId: repair.id,
  });
  Object.assign(u.research, { documentId: paper.documentId, folderId: paper.folderId });
}

const anomaly = (u: UserFixture) => `empty_session:${u.course.sessionId}`;
const NO_DIGEST = 'a'.repeat(64);

const sessionRows: IsolationRow[] = [
  {
    surface: 'sessions.createSessionAction',
    call: ({ target }) =>
      sessions.createSessionAction(
        {},
        form({ slug: target.course.slug, kind: 'lecture', title: target.marker }),
      ),
  },
  {
    surface: 'sessions.updateSessionAction',
    call: ({ target }) =>
      sessions.updateSessionAction(target.course.slug, target.course.sessionId, { title: 'Renamed' }),
  },
  {
    surface: 'sessions.updateSessionAction (own project, their session)',
    call: ({ own, target }) =>
      sessions.updateSessionAction(own.course.slug, target.course.sessionId, { title: 'Renamed' }),
  },
  {
    surface: 'sessions.moveDeckToSessionAction',
    call: ({ target }) =>
      sessions.moveDeckToSessionAction(target.course.slug, target.course.documentId, target.course.sessionId),
  },
  {
    surface: 'sessions.moveDeckToSessionAction (own project, their deck)',
    call: ({ own, target }) =>
      sessions.moveDeckToSessionAction(own.course.slug, target.course.documentId, own.course.sessionId),
  },
  {
    surface: 'sessions.moveDeckToSessionAction (own deck, their session)',
    call: ({ own, target }) =>
      sessions.moveDeckToSessionAction(own.course.slug, own.course.documentId, target.course.sessionId),
  },
  {
    surface: 'sessions.setSessionNoteAction',
    call: ({ target }) =>
      sessions.setSessionNoteAction(target.course.slug, target.course.sessionId, target.course.noteId),
  },
  {
    surface: 'sessions.setSessionNoteAction (own project, their session)',
    call: ({ own, target }) =>
      sessions.setSessionNoteAction(own.course.slug, target.course.sessionId, own.course.noteId),
  },
  {
    surface: 'sessions.setSessionNoteAction (own session, their note)',
    call: ({ own, target }) =>
      sessions.setSessionNoteAction(own.course.slug, own.course.sessionId, target.course.noteId),
  },
  {
    surface: 'sessions.newSessionNoteAction',
    call: ({ target }) => sessions.newSessionNoteAction(target.course.slug, target.course.sessionId),
  },
  {
    surface: 'sessions.newSessionNoteAction (own project, their session)',
    call: ({ own, target }) => sessions.newSessionNoteAction(own.course.slug, target.course.sessionId),
  },
  {
    surface: 'sessions.listNoteOptionsAction',
    call: ({ target }) => sessions.listNoteOptionsAction(target.course.slug),
  },
  {
    surface: 'sessions.sessionNoteAction',
    call: ({ target }) => sessions.sessionNoteAction(target.course.slug, target.course.sessionId),
  },
  {
    surface: 'sessions.sessionNoteAction (own project, their session)',
    call: ({ own, target }) => sessions.sessionNoteAction(own.course.slug, target.course.sessionId),
  },
  {
    surface: 'sessions.saveSessionNoteAction',
    call: ({ target }) => sessions.saveSessionNoteAction(target.course.slug, target.course.noteId, 'saved'),
  },
  {
    surface: 'sessions.saveSessionNoteAction (own project, their note)',
    call: ({ own, target }) => sessions.saveSessionNoteAction(own.course.slug, target.course.noteId, 'saved'),
  },
  // Destructive: each control uses up the refilled rows.
  {
    surface: 'sessions.deleteDeckAction',
    call: ({ target }) => sessions.deleteDeckAction(target.course.slug, target.course.documentId),
  },
  {
    surface: 'sessions.deleteDeckAction (own project, their deck)',
    call: ({ own, target }) => sessions.deleteDeckAction(own.course.slug, target.course.documentId),
  },
  {
    surface: 'sessions.deleteSessionAction',
    call: ({ target }) => sessions.deleteSessionAction(target.course.slug, target.course.sessionId),
  },
  {
    surface: 'sessions.deleteSessionAction (own project, their session)',
    call: ({ own, target }) => sessions.deleteSessionAction(own.course.slug, target.course.sessionId),
  },
];

const repairRows: IsolationRow[] = [
  {
    surface: 'sessionRepair.previewSessionRepairAction',
    call: ({ target }) => sessionRepair.previewSessionRepairAction(target.course.slug, anomaly(target)),
  },
  {
    surface: 'sessionRepair.previewSessionRepairAction (own course, their session)',
    call: ({ own, target }) => sessionRepair.previewSessionRepairAction(own.course.slug, anomaly(target)),
  },
  {
    surface: 'sessionRepair.applySessionRepairAction',
    call: ({ target }) =>
      sessionRepair.applySessionRepairAction(target.course.slug, anomaly(target), undefined, NO_DIGEST),
  },
  {
    surface: 'sessionRepair.applySessionRepairAction (own course, their session)',
    call: ({ own, target }) =>
      sessionRepair.applySessionRepairAction(own.course.slug, anomaly(target), undefined, NO_DIGEST),
  },
  {
    surface: 'sessionRepair.undoSessionRepairAction',
    call: ({ target }) =>
      sessionRepair.undoSessionRepairAction(target.course.slug, target.course.sessionRepairId),
  },
  {
    surface: 'sessionRepair.undoSessionRepairAction (own course, their repair)',
    call: ({ own, target }) =>
      sessionRepair.undoSessionRepairAction(own.course.slug, target.course.sessionRepairId),
  },
];

const documentRows: IsolationRow[] = [
  {
    surface: 'documents.createMarkdownAction',
    call: ({ target }) =>
      documents.createMarkdownAction(
        {},
        form({ slug: target.research.slug, title: 'New', folderId: target.research.folderId }),
      ),
  },
  {
    surface: 'documents.createMarkdownAction (own project, their folder)',
    call: ({ own, target }) =>
      documents.createMarkdownAction(
        {},
        form({ slug: own.research.slug, title: 'New', folderId: target.research.folderId }),
      ),
  },
  {
    surface: 'documents.createFolderAction',
    call: ({ target }) =>
      documents.createFolderAction(
        {},
        form({ slug: target.research.slug, name: 'New', parentId: target.research.folderId }),
      ),
  },
  {
    surface: 'documents.createFolderAction (own project, their parent folder)',
    call: ({ own, target }) =>
      documents.createFolderAction(
        {},
        form({ slug: own.research.slug, name: 'New', parentId: target.research.folderId }),
      ),
  },
  {
    surface: 'documents.moveDocumentAction',
    call: ({ target }) =>
      documents.moveDocumentAction(
        target.research.slug,
        target.research.documentId,
        target.research.folderId,
      ),
  },
  {
    surface: 'documents.moveDocumentAction (own project, their document)',
    call: ({ own, target }) =>
      documents.moveDocumentAction(own.research.slug, target.research.documentId, own.research.folderId),
  },
  {
    surface: 'documents.moveDocumentAction (own document, their folder)',
    call: ({ own, target }) =>
      documents.moveDocumentAction(own.research.slug, own.research.documentId, target.research.folderId),
  },
  {
    surface: 'documents.updateDocumentAction',
    call: ({ target }) =>
      documents.updateDocumentAction(target.research.slug, target.research.documentId, {
        title: 'Renamed',
        markdownBody: '[[Elsewhere]]',
      }),
  },
  {
    surface: 'documents.updateDocumentAction (own project, their document)',
    call: ({ own, target }) =>
      documents.updateDocumentAction(own.research.slug, target.research.documentId, {
        title: 'Renamed',
        markdownBody: '[[Elsewhere]]',
      }),
  },
  {
    surface: 'documents.updateDocumentAction (own document, their session)',
    call: ({ own, target }) =>
      documents.updateDocumentAction(own.course.slug, own.course.documentId, {
        sessionId: target.course.sessionId,
      }),
  },
  {
    surface: 'documents.updateDocumentAction (own document, their solution)',
    call: ({ own, target }) =>
      documents.updateDocumentAction(own.course.slug, own.course.documentId, {
        examMeta: { solutionDocumentId: target.course.documentId },
      }),
  },
  {
    surface: 'documents.importReferenceAction',
    call: ({ target }) =>
      documents.importReferenceAction(
        {},
        form({ slug: target.research.slug, reference: '2101.00001', folderId: target.research.folderId }),
      ),
  },
  {
    surface: 'documents.importReferenceAction (own project, their folder)',
    call: ({ own, target }) =>
      documents.importReferenceAction(
        {},
        form({ slug: own.research.slug, reference: '2101.00001', folderId: target.research.folderId }),
      ),
  },
  {
    surface: 'documents.attachPdfAction',
    call: ({ target }) =>
      documents.attachPdfAction(
        {},
        form({ slug: target.research.slug, documentId: target.research.documentId, file: pdf() }),
      ),
  },
  {
    surface: 'documents.attachPdfAction (own project, their document)',
    call: ({ own, target }) =>
      documents.attachPdfAction(
        {},
        form({ slug: own.research.slug, documentId: target.research.documentId, file: pdf() }),
      ),
  },
  // Destructive: each control uses up the refilled rows.
  {
    surface: 'documents.deleteFolderAction',
    call: ({ target }) => documents.deleteFolderAction(target.research.slug, target.research.folderId),
  },
  {
    surface: 'documents.deleteFolderAction (own project, their folder)',
    call: ({ own, target }) => documents.deleteFolderAction(own.research.slug, target.research.folderId),
  },
  {
    surface: 'documents.deleteDocumentAction',
    call: ({ target }) => documents.deleteDocumentAction(target.research.slug, target.research.documentId),
  },
  {
    surface: 'documents.deleteDocumentAction (own project, their document)',
    call: ({ own, target }) => documents.deleteDocumentAction(own.research.slug, target.research.documentId),
  },
];

const extractionRows: IsolationRow[] = [
  {
    surface: 'extraction.reextractCourseAction',
    call: ({ target }) => extraction.reextractCourseAction(target.course.slug, true),
  },
  {
    surface: 'extraction.cancelQueuedExtractionsAction',
    call: ({ target }) => extraction.cancelQueuedExtractionsAction(target.course.slug),
  },
];

/** Forms that reach every user's courses or jobs: admin only, so a user gets a refusal (the test below). */
const ADMIN_ONLY: Record<string, string> = {
  'extraction.reextractAllCoursesAction': 'system-wide, admin only',
  'extractionPages.estimatePagesFlipAction': 'system-wide, admin only',
  'extractionPages.setExtractionPagesModeAction': 'system-wide, admin only',
};

/** Every exported action of the five modules, so a new action without a row fails. */
const surfaces = [
  ...Object.keys(sessions).map((n) => `sessions.${n}`),
  ...Object.keys(sessionRepair).map((n) => `sessionRepair.${n}`),
  ...Object.keys(documents).map((n) => `documents.${n}`),
  ...Object.keys(extraction).map((n) => `extraction.${n}`),
  ...Object.keys(extractionPages).map((n) => `extractionPages.${n}`),
];

describe.skipIf(!run)('session, document and extraction actions: two-user isolation (integration)', () => {
  let users: TwoUsers;
  const SEED_TIMEOUT = 30_000;
  const ROW_TIMEOUT = 30_000;

  beforeAll(async () => {
    users = await seedTwoUsers();
    caller.viewer = users.a.viewer;
    caller.login = users.a.account.login;
  }, SEED_TIMEOUT);

  beforeEach(async () => {
    if (users) await refill(users.a);
  });

  // The re-extract control queues jobs for A's decks: never leave them for a worker or another test to claim.
  afterEach(async () => {
    if (users) await db.delete(s.jobs).where(eq(s.jobs.userId, users.a.viewer.userId));
  });

  afterAll(async () => {
    await users?.cleanup();
    if (ownFilesDir) rmSync(ownFilesDir, { recursive: true, force: true });
    await getSql().end();
  });

  it('every exported action has a row', () => {
    expect(surfaces.length).toBeGreaterThanOrEqual(26);
    expect(
      uncovered(surfaces, [...sessionRows, ...repairRows, ...documentRows, ...extractionRows], ADMIN_ONLY),
    ).toEqual([]);
  });

  it.each(sessionRows)('$surface', (row) => expectIsolated(users, row), ROW_TIMEOUT);
  it.each(repairRows)('$surface', (row) => expectIsolated(users, row), ROW_TIMEOUT);
  it.each(documentRows)('$surface', (row) => expectIsolated(users, row), ROW_TIMEOUT);
  it.each(extractionRows)('$surface', (row) => expectIsolated(users, row), ROW_TIMEOUT);

  it(
    'the system-wide forms refuse a user who is not an admin and change nothing',
    async () => {
      const { a, b } = users;
      const before = { a: await snapshot(a), b: await snapshot(b) };
      const settings = await db.select().from(s.settings);
      const refused = { error: 'Only an admin can do this.' };
      expect(await extraction.reextractAllCoursesAction(true)).toEqual(refused);
      expect(await extraction.cancelQueuedExtractionsAction()).toEqual(refused);
      expect(await extractionPages.estimatePagesFlipAction('v2')).toEqual(refused);
      expect(await extractionPages.setExtractionPagesModeAction('v2')).toEqual(refused);
      expect(await snapshot(b)).toEqual(before.b);
      expect(await snapshot(a)).toEqual(before.a);
      expect(await db.select().from(s.settings)).toEqual(settings);
    },
    ROW_TIMEOUT,
  );

  it("deleteDeckAction and deleteDocumentAction on A's project with B's ids leave B's rows and files", async () => {
    const { a, b } = users;
    const ids = [b.course.documentId, b.research.documentId];
    const rows = await db
      .select()
      .from(s.documents)
      .where(inArray(s.documents.id, ids))
      .orderBy(s.documents.id);
    expect(rows).toHaveLength(2);
    const files = rows.map((r) => filePath(r.filePath ?? ''));
    for (const f of files) expect(existsSync(f)).toBe(true);
    const redirect = { digest: expect.stringContaining('NEXT_REDIRECT') };
    await expect(sessions.deleteDeckAction(a.course.slug, b.course.documentId)).rejects.toMatchObject(
      redirect,
    );
    await expect(
      documents.deleteDocumentAction(a.research.slug, b.research.documentId),
    ).rejects.toMatchObject(redirect);
    await expect(sessions.deleteDeckAction(b.course.slug, b.course.documentId)).rejects.toThrow(
      'project not found',
    );
    expect(
      await db.select().from(s.documents).where(inArray(s.documents.id, ids)).orderBy(s.documents.id),
    ).toEqual(rows);
    for (const f of files) expect(existsSync(f)).toBe(true);
  });

  it("A's own deck is deleted, row and file", async () => {
    const { a } = users;
    const [row] = await db.select().from(s.documents).where(eq(s.documents.id, a.course.documentId));
    if (!row?.filePath) throw new Error("A's deck is missing");
    await expect(sessions.deleteDeckAction(a.course.slug, a.course.documentId)).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT'),
    });
    expect(await db.select().from(s.documents).where(eq(s.documents.id, a.course.documentId))).toEqual([]);
    expect(existsSync(filePath(row.filePath))).toBe(false);
  });

  it('undo records who undid the repair', async () => {
    const { a } = users;
    expect(await sessionRepair.undoSessionRepairAction(a.course.slug, a.course.sessionRepairId)).toEqual({
      ok: true,
    });
    const [row] = await db
      .select()
      .from(s.sessionRepairs)
      .where(eq(s.sessionRepairs.id, a.course.sessionRepairId));
    expect(row?.undoneAt).toBeInstanceOf(Date);
    expect(row?.undoneBy).toBe(a.account.login);
  });

  it("a session's documents never include another project's document that names it", async () => {
    const { a, b } = users;
    // A row no action writes any more: an older client could have left one behind.
    await db
      .update(s.documents)
      .set({ sessionId: b.course.sessionId })
      .where(eq(s.documents.id, a.course.documentId));
    try {
      const session = await getSession(b.course.id, b.course.sessionId);
      expect(session?.documents.map((d) => d.id)).toEqual([b.course.documentId]);
    } finally {
      await db.update(s.documents).set({ sessionId: null }).where(eq(s.documents.id, a.course.documentId));
    }
  });
});
