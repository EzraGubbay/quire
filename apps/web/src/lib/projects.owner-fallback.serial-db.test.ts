// @vitest-environment node
// The temporary create fallback reads "the admin", which is global state, so this runs serially. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run serial-db --no-file-parallelism
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects, users } from '@/db/schema';
import { createCourse, createProject } from './projects';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];
const userIds: string[] = [];

async function newUser(role: 'admin' | 'user', createdAt: Date) {
  const [row] = await db.insert(users).values({ role, createdAt }).returning();
  if (!row) throw new Error('no user');
  userIds.push(row.id);
  return row.id;
}

async function create(kind: string) {
  const input = { name: `Fallback ${kind} ${RUN}`, description: '' };
  const p =
    kind === 'course'
      ? await createCourse({ ...input, type: 'mixed', code: '', semester: '', links: [] })
      : await createProject(input);
  projectIds.push(p.id);
  return p;
}

describe.skipIf(!run)('createProject owner fallback (integration)', () => {
  afterAll(async () => {
    await db.delete(projects).where(inArray(projects.id, projectIds));
    await db.delete(users).where(inArray(users.id, userIds));
    await getSql().end();
  });

  it('leaves the owner empty while no admin exists', async (ctx) => {
    const admins = await db.select().from(users).where(eq(users.role, 'admin'));
    // A local database may hold a bootstrapped admin; CI's fresh database must not, or this case is lost.
    if (admins.length > 0 && !process.env.CI) ctx.skip();
    expect(admins).toEqual([]);
    expect((await create('research')).ownerUserId).toBeNull();
    expect((await create('course')).ownerUserId).toBeNull();
  });

  it('gives the row to the oldest admin, not to an older user', async () => {
    await newUser('user', new Date(0));
    const first = await newUser('admin', new Date(1000));
    await newUser('admin', new Date(2000));
    expect((await create('research')).ownerUserId).toBe(first);
    expect((await create('course')).ownerUserId).toBe(first);
  });
});
