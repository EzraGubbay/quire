import {
  type ClassifyFormat,
  type CourseCreate,
  type GradingMode,
  type ProjectCreate,
  type ProjectKind,
  type ProjectMeta,
  type ProjectStatus,
  projectMetaSchema,
  type SessionKind,
  slugify,
} from '@quire/shared';
import { and, desc, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { isAdmin, type Viewer } from '@/core/identity/viewer';
import { UUID_RE } from '@/core/projects/resolve';
import { db } from '@/db/client';
import { folders, type Project, projects, users } from '@/db/schema';
import { baseFor } from '@/lib/side';

export interface ListProjectsOptions {
  kind?: ProjectKind;
  status?: ProjectStatus | 'all';
}

export async function listProjects(opts: ListProjectsOptions = {}): Promise<Project[]> {
  const { kind, status = 'active' } = opts;
  const where = [
    kind ? eq(projects.kind, kind) : undefined,
    status === 'all' ? undefined : eq(projects.status, status),
  ]
    .filter(Boolean)
    .map((w) => w as NonNullable<typeof w>);
  return db
    .select()
    .from(projects)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(projects.updatedAt));
}

export async function getProjectBySlug(slug: string): Promise<Project | undefined> {
  const rows = await db.select().from(projects).where(eq(projects.slug, slug)).limit(1);
  return rows[0];
}

export async function getProjectById(id: string): Promise<Project | undefined> {
  const rows = await db.select().from(projects).where(eq(projects.id, id)).limit(1);
  return rows[0];
}

/** The rows a viewer may see; core's canAccessProject states the same rule. */
function visibleTo(viewer: Viewer): SQL | undefined {
  const mine = eq(projects.ownerUserId, viewer.userId);
  return and(
    // Transitional: rows the owner backfill has not reached are the admin's. Goes with the NOT NULL migration.
    isAdmin(viewer) ? or(mine, isNull(projects.ownerUserId)) : mine,
    // An empty restriction matches nothing; only an absent one means every owned project.
    viewer.projectIds ? inArray(projects.id, [...viewer.projectIds]) : undefined,
  );
}

export async function listOwnedProjects(viewer: Viewer, opts: ListProjectsOptions = {}): Promise<Project[]> {
  const { kind, status = 'active' } = opts;
  return db
    .select()
    .from(projects)
    .where(
      and(
        visibleTo(viewer),
        kind ? eq(projects.kind, kind) : undefined,
        status === 'all' ? undefined : eq(projects.status, status),
      ),
    )
    .orderBy(desc(projects.updatedAt));
}

/** Undefined for a missing project and for one the viewer may not see, so the two cannot be told apart. */
export async function getOwnedProjectBySlug(viewer: Viewer, slug: string): Promise<Project | undefined> {
  // Postgres text cannot hold NUL.
  if (slug.includes('\0')) return undefined;
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.slug, slug), visibleTo(viewer)))
    .limit(1);
  return rows[0];
}

/** As getOwnedProjectBySlug. A malformed id is a missing project, not a database error. */
export async function getOwnedProjectById(viewer: Viewer, id: string): Promise<Project | undefined> {
  if (!UUID_RE.test(id)) return undefined;
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), visibleTo(viewer)))
    .limit(1);
  return rows[0];
}

/**
 * No ownership check. Only for code that already holds a trusted id (from a resolved project or a job);
 * lib/projects.guard.test.ts keeps it out of the transports.
 */
export async function getProjectByIdInternal(id: string): Promise<Project | undefined> {
  if (!UUID_RE.test(id)) return undefined;
  return getProjectById(id);
}

/** URL prefix for a workspace: research projects live under /p, courses under /c. */
export const projectBase = (p: Pick<Project, 'slug' | 'kind'>): string => baseFor(p.kind, p.slug);

/** The [side] segment a kind is served under. */
export const sideFor = (kind: ProjectKind): 'p' | 'c' => (kind === 'course' ? 'c' : 'p');

/** Home page for a kind. */
export const homeFor = (kind: ProjectKind): string => (kind === 'course' ? '/courses' : '/research');

/** Pages that exist for one kind only (experiments for research, lectures for courses) call this. */
export function requireKind(project: Project, kind: ProjectKind): void {
  if (project.kind !== kind) notFound();
}

/** Course details with defaults applied; research projects get the defaults too, harmlessly. */
export function projectMeta(p: Pick<Project, 'meta'>): ProjectMeta {
  const parsed = projectMetaSchema.safeParse(p.meta ?? {});
  return parsed.success ? parsed.data : projectMetaSchema.parse({});
}

/** Picks the first free slug among name, name-2, name-3, ... */
async function freeSlug(base: string): Promise<string> {
  const like = `${base}%`;
  const taken = new Set(
    (await db.select({ slug: projects.slug }).from(projects).where(sql`${projects.slug} like ${like}`)).map(
      (r) => r.slug,
    ),
  );
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * The owner of a new row. Temporary: callers that do not pass one yet create for the oldest admin, or an unowned
 * row (which only the admin sees) while there is no admin. The multi-user track removes the fallback.
 */
const ownerOrAdmin = (ownerUserId: string | undefined): string | SQL =>
  ownerUserId ??
  sql`(select ${users.id} from ${users} where ${users.role} = 'admin' order by ${users.createdAt}, ${users.id} limit 1)`;

export async function createProject(input: ProjectCreate, ownerUserId?: string): Promise<Project> {
  const slug = await freeSlug(slugify(input.name));
  const [row] = await db
    .insert(projects)
    .values({
      name: input.name,
      description: input.description,
      slug,
      kind: 'research',
      ownerUserId: ownerOrAdmin(ownerUserId),
    })
    .returning();
  if (!row) throw new Error('insert returned no row');
  return row;
}

/** Every course starts with Raw and Synthesized note folders and a Practice Exams document folder. */
export async function createBuiltinFolders(projectId: string): Promise<void> {
  await db
    .insert(folders)
    .values([
      { projectId, name: 'Raw', scope: 'notes', builtin: 'raw', position: 0 },
      { projectId, name: 'Synthesized', scope: 'notes', builtin: 'synthesized', position: 1 },
      { projectId, name: 'Practice Exams', scope: 'documents', builtin: 'practice_exams', position: 0 },
    ])
    .onConflictDoNothing();
}

export async function createCourse(input: CourseCreate, ownerUserId?: string): Promise<Project> {
  const slug = await freeSlug(slugify(input.name));
  const meta: ProjectMeta = {
    type: input.type,
    code: input.code,
    semester: input.semester,
    links: input.links,
    learnedThrough: { lecture: null, recitation: null },
  };
  const [row] = await db
    .insert(projects)
    .values({
      name: input.name,
      description: input.description,
      slug,
      kind: 'course',
      meta,
      ownerUserId: ownerOrAdmin(ownerUserId),
    })
    .returning();
  if (!row) throw new Error('insert returned no row');
  await createBuiltinFolders(row.id);
  return row;
}

export async function updateProject(
  id: string,
  patch: Partial<Pick<Project, 'name' | 'description'>> & { meta?: Partial<ProjectMeta> },
): Promise<void> {
  const current = await getProjectById(id);
  if (!current) return;
  const meta = patch.meta ? { ...projectMeta(current), ...patch.meta } : undefined;
  await db
    .update(projects)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(meta ? { meta } : {}),
      updatedAt: new Date(),
    })
    .where(eq(projects.id, id));
}

/** Sets one kind of the learned-through marker, leaving every other meta field untouched. */
export async function setLearnedThrough(id: string, kind: SessionKind, number: number | null): Promise<void> {
  const current = await getProjectById(id);
  if (!current) return;
  const learnedThrough = { ...projectMeta(current).learnedThrough, [kind]: number };
  await updateProject(id, { meta: { learnedThrough } });
}

/** Sets the per-course quick-test settings, leaving every other meta field untouched. null classifyFormat = follow the course type. */
export async function setQuickTestSettings(
  id: string,
  patch: { classifyFormat?: ClassifyFormat | null; gradingMode?: GradingMode },
): Promise<void> {
  const meta: Partial<ProjectMeta> = {};
  if ('classifyFormat' in patch) meta.classifyFormat = patch.classifyFormat ?? undefined;
  if (patch.gradingMode !== undefined) meta.gradingMode = patch.gradingMode;
  await updateProject(id, { meta });
}

/** Base path for a slug; falls back to /p when the project is unknown (link still fails gracefully). */
export async function baseFromSlug(slug: string): Promise<string> {
  const p = await getProjectBySlug(slug);
  return p ? projectBase(p) : `/p/`;
}

export async function setProjectStatus(id: string, status: ProjectStatus): Promise<void> {
  await db.update(projects).set({ status, updatedAt: new Date() }).where(eq(projects.id, id));
}
