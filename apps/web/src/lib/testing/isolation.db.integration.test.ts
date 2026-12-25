// @vitest-environment node
// The two-user fixture and matrix harness, proved on the owned-project resolver. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to run-unique users and is deleted afterwards; never truncates.
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { eq, is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveOwnedProject } from '@/core/projects/resolve';
import { db, getSql } from '@/db/client';
import * as schema from '@/db/schema';
import * as projectsLib from '@/lib/projects';
import {
  expectIsolated,
  expectOwnOnly,
  type IsolationRow,
  type ListRow,
  missingFixture,
  uncovered,
} from './isolation';
import { OWNED_ROWS, SYSTEM_TABLES, seedTwoUsers, snapshot, type TwoUsers } from './two-users';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const ownFilesDir = vi.hoisted(() => {
  if (process.env.FILES_DIR) return undefined;
  const dir = `${process.env.TMPDIR ?? '/tmp'}/quire-iso-${process.pid}`;
  process.env.FILES_DIR = dir;
  return dir;
});

const { getOwnedProjectById, getOwnedProjectBySlug, getProjectBySlug, listOwnedProjects } = projectsLib;
const lookup = { byId: getOwnedProjectById, bySlug: getOwnedProjectBySlug };

const rows: IsolationRow[] = [
  {
    surface: 'getOwnedProjectBySlug',
    call: ({ viewer, target }) => getOwnedProjectBySlug(viewer, target.course.slug),
  },
  {
    surface: 'getOwnedProjectById',
    call: ({ viewer, target }) => getOwnedProjectById(viewer, target.research.id),
  },
  {
    surface: 'resolveOwnedProject (course by slug)',
    call: ({ viewer, target }) => resolveOwnedProject(lookup, 'course', target.course.slug, viewer),
  },
  {
    surface: 'resolveOwnedProject (research by id)',
    call: ({ viewer, target }) => resolveOwnedProject(lookup, 'research', target.research.id, viewer),
  },
  {
    surface: 'getOwnedProjectById (key restricted to the target project)',
    call: ({ viewer, target }) =>
      getOwnedProjectById({ ...viewer, projectIds: [target.course.id] }, target.course.id),
  },
];

const lists: ListRow[] = [
  { surface: 'listOwnedProjects', list: (viewer) => listOwnedProjects(viewer, { status: 'all' }) },
];

/** Enumerated from the module, so a new viewer-bound function without a row fails. */
const ownedExports = Object.keys(projectsLib).filter((name) => /^(get|list)Owned/.test(name));

describe.skipIf(!run)('two-user isolation harness (integration)', () => {
  let users: TwoUsers;

  // Seeding is about a hundred inserts; a loaded CI runner needs more than the default hook timeout.
  const SEED_TIMEOUT = 30_000;

  beforeAll(async () => {
    users = await seedTwoUsers();
  }, SEED_TIMEOUT);

  afterAll(async () => {
    await users?.cleanup();
    if (ownFilesDir) rmSync(ownFilesDir, { recursive: true, force: true });
    await getSql().end();
  });

  describe('fixture', () => {
    it('accounts for every table in the schema', () => {
      const tables = Object.values(schema)
        .filter((v) => is(v, PgTable))
        .map((t) => getTableConfig(t as PgTable).name);
      expect([...Object.keys(OWNED_ROWS), ...SYSTEM_TABLES].sort()).toEqual(tables.sort());
    });

    it('gives both users rows in every user-owned table, and files in both projects', async () => {
      for (const user of [users.a, users.b]) {
        const empty = Object.entries(await snapshot(user))
          .filter(([, found]) => found.length === 0)
          .map(([table]) => table);
        expect(empty).toEqual([]);
      }
    });

    it('seeds plain users', () => {
      expect([users.a.viewer.role, users.b.viewer.role]).toEqual(['user', 'user']);
      expect(users.a.viewer.userId).not.toBe(users.b.viewer.userId);
    });

    it('builds a missing fixture that shares no id or name with the real one', () => {
      const ghost = missingFixture(users.b);
      expect(Object.keys(ghost.course)).toEqual(Object.keys(users.b.course));
      for (const [key, value] of Object.entries(ghost.course))
        expect(value).not.toBe(users.b.course[key as keyof typeof ghost.course]);
    });

    it(
      'removes everything it made',
      async () => {
        const other = await seedTwoUsers();
        await projectsLib.createProject(
          { name: `extra ${other.a.marker}`, description: '' },
          other.a.viewer.userId,
        );
        await other.cleanup();
        for (const user of [other.a, other.b]) expect(Object.values(await snapshot(user)).flat()).toEqual([]);
      },
      SEED_TIMEOUT,
    );
  });

  describe('owned project resolver', () => {
    it.each(rows)('$surface', (row) => expectIsolated(users, row));
    it.each(lists)('$surface', (row) => expectOwnOnly(users, row));
    it('has a row for every viewer-bound function in lib/projects', () => {
      expect(uncovered(ownedExports, [...rows, ...lists])).toEqual([]);
    });
  });

  // The harness must fail for code that leaks. These use a world of their own, which they damage.
  describe('harness', () => {
    let world: TwoUsers;
    beforeAll(async () => {
      world = await seedTwoUsers();
    }, SEED_TIMEOUT);
    afterAll(async () => {
      await world?.cleanup();
    });

    it('catches a read with no ownership check', async () => {
      await expect(
        expectIsolated(world, {
          surface: 'leaky read',
          call: ({ target }) => getProjectBySlug(target.course.slug),
        }),
      ).rejects.toThrow('do not answer like missing ones');
    });

    it('catches a silent write to a child row, under the caller’s own project', async () => {
      await expect(
        expectIsolated(world, {
          surface: 'leaky write',
          call: async ({ target }) => {
            await db
              .delete(schema.assignmentQuestions)
              .where(eq(schema.assignmentQuestions.id, target.course.questionId));
          },
        }),
      ).rejects.toThrow("B's rows changed");
    });

    it('catches a removed file', async () => {
      await expect(
        expectIsolated(world, {
          surface: 'leaky unlink',
          call: async ({ target }) => {
            const [row] = await db
              .select()
              .from(schema.documents)
              .where(eq(schema.documents.id, target.research.documentId));
            const { removeStoredFile } = await import('@/lib/files');
            await removeStoredFile(row?.filePath ?? null);
          },
        }),
      ).rejects.toThrow("B's rows changed");
    });

    it('catches a leak through a side effect only, into the caller’s own rows', async () => {
      await expect(
        expectIsolated(world, {
          surface: 'leaky copy',
          call: async ({ own, target }) => {
            const [note] = await db
              .select()
              .from(schema.notes)
              .where(eq(schema.notes.id, target.course.noteId));
            if (note)
              await db
                .insert(schema.notes)
                .values({ projectId: own.course.id, title: note.title, slug: randomUUID(), body: note.body });
          },
        }),
      ).rejects.toThrow("naming B's ids changed A's rows");
    });

    it('catches a redirect that tells B’s rows from missing ones only by its Location', async () => {
      await expect(
        expectIsolated(world, {
          surface: 'leaky redirect',
          call: async ({ target }) => {
            const found = await getProjectBySlug(target.course.slug);
            return new Response(null, { status: 307, headers: { location: found ? `/c/${found.id}` : '/' } });
          },
        }),
      ).rejects.toThrow('do not answer like missing ones');
    });

    it('catches B’s data returned inside a Map', async () => {
      await expect(
        expectIsolated(world, {
          surface: 'leaky map',
          call: async ({ target }) => new Map([['project', await getProjectBySlug(target.course.slug)]]),
        }),
      ).rejects.toThrow('do not answer like missing ones');
    });

    it('rejects a row whose call does nothing even for the caller', async () => {
      await expect(
        expectIsolated(world, {
          surface: 'vacuous',
          call: () => getOwnedProjectById(world.a.viewer, randomUUID()),
        }),
      ).rejects.toThrow('proves nothing');
    });

    it('catches a list that includes another user’s rows', async () => {
      await expect(
        expectOwnOnly(world, { surface: 'leaky list', list: () => projectsLib.listProjects() }),
      ).rejects.toThrow("lists B's data");
    });

    it('reports a surface without a row', () => {
      expect(uncovered(['one', 'two', 'three'], [{ surface: 'one (variant)' }], { two: 'why' })).toEqual([
        'three',
      ]);
    });
  });
});
