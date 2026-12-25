// @vitest-environment node
// The SQL the viewer-bound project functions send, captured through drizzle's proxy driver. The rows they
// return for two users are checked against Postgres in projects.owned.db.integration.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '@/core/identity/viewer';
import {
  createCourse,
  createProject,
  getOwnedProjectById,
  getOwnedProjectBySlug,
  getProjectByIdInternal,
  listOwnedProjects,
} from './projects';

const sent = vi.hoisted(() => [] as { sql: string; params: unknown[] }[]);
vi.mock('@/db/client', async () => {
  const { drizzle } = await import('drizzle-orm/pg-proxy');
  return {
    db: drizzle(async (sql, params) => {
      sent.push({ sql, params });
      // An insert must "return" a row; the values are irrelevant here.
      return { rows: sql.startsWith('insert into "projects"') ? [[]] : [] };
    }),
  };
});

const ALICE: Viewer = { userId: 'a1111111-1111-4111-8111-111111111111', role: 'user', via: 'session' };
const BOB: Viewer = { userId: 'b2222222-2222-4222-8222-222222222222', role: 'user', via: 'session' };
const ADMIN: Viewer = { userId: 'ad333333-3333-4333-8333-333333333333', role: 'admin', via: 'session' };
const ID = '00000001-0000-4000-8000-000000000000';
const UNOWNED = '"projects"."owner_user_id" is null';

const where = () => {
  expect(sent).toHaveLength(1);
  const [query] = sent;
  return { sql: query?.sql.split(' where ')[1] ?? '', params: query?.params ?? [] };
};

beforeEach(() => {
  sent.length = 0;
});

describe.each([
  ['getOwnedProjectBySlug', (v: Viewer) => getOwnedProjectBySlug(v, 'algo')],
  ['getOwnedProjectById', (v: Viewer) => getOwnedProjectById(v, ID)],
  ['listOwnedProjects', (v: Viewer) => listOwnedProjects(v, { status: 'all' })],
])('%s', (_name, call) => {
  it('filters on the calling user, and on nobody else', async () => {
    await call(ALICE);
    expect(where().params).toContain(ALICE.userId);
    expect(where().params).not.toContain(BOB.userId);
    sent.length = 0;
    await call(BOB);
    expect(where().params).toContain(BOB.userId);
    expect(where().params).not.toContain(ALICE.userId);
  });

  it('adds unowned rows for the admin only', async () => {
    await call(ALICE);
    expect(where().sql).not.toContain(UNOWNED);
    sent.length = 0;
    await call(ADMIN);
    expect(where().sql).toContain(UNOWNED);
  });

  it('applies a key project restriction on top of ownership', async () => {
    await call({ ...ALICE, projectIds: [ID] });
    expect(where().sql).toContain('"projects"."id" in (');
    expect(where().sql).toContain('"projects"."owner_user_id" = ');
    sent.length = 0;
    await call({ ...ALICE, projectIds: [] });
    expect(where().sql).toContain('false');
  });
});

describe('references that cannot name a project', () => {
  it('answers without a query', async () => {
    expect(await getOwnedProjectById(ALICE, 'not-a-uuid')).toBeUndefined();
    expect(await getOwnedProjectBySlug(ALICE, 'a\0b')).toBeUndefined();
    expect(await getProjectByIdInternal('not-a-uuid')).toBeUndefined();
    expect(sent).toEqual([]);
  });
});

describe('getProjectByIdInternal', () => {
  it('filters by id alone', async () => {
    await getProjectByIdInternal(ID);
    expect(where().sql).not.toContain('owner_user_id');
    expect(where().params).toContain(ID);
  });
});

describe.each([
  ['createProject', (owner?: string) => createProject({ name: 'N', description: '' }, owner)],
  [
    'createCourse',
    (owner?: string) =>
      createCourse({ name: 'N', description: '', type: 'mixed', code: '', semester: '', links: [] }, owner),
  ],
])('%s', (_name, create) => {
  const insert = () => sent.find((q) => q.sql.startsWith('insert into "projects"'));

  it('writes the owner it is given', async () => {
    await create(BOB.userId).catch(() => {});
    expect(insert()?.params).toContain(BOB.userId);
    expect(insert()?.sql).not.toContain(`"role" = 'admin'`);
  });

  it('falls back to the admin without one', async () => {
    await create().catch(() => {});
    expect(insert()?.sql).toContain(`"users"."role" = 'admin'`);
  });
});
