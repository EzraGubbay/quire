// Project resolution for every transport. A reference is a slug or a UUID, and a project resolves only when its
// kind matches the caller's scope: the other kind answers exactly like a missing reference, so a course caller
// can neither read nor confirm a research project, and vice versa. The lookups are injected so core stays free
// of lib/projects (which imports next/navigation).
import type { ProjectKind } from '@quire/shared';
import { isAdmin, type Viewer } from '@/core/identity/viewer';
import type { Project } from '@/db/schema';

export interface ProjectLookup {
  byId(id: string): Promise<Project | undefined>;
  bySlug(slug: string): Promise<Project | undefined>;
}

// Any case: Postgres accepts upper-case UUID input. Anything else is looked up as a slug, so a malformed id
// never reaches the uuid column (which would raise invalid_text_representation).
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Resolve a slug or UUID to a project of `kind`, or undefined (unknown, or the other kind). */
export async function resolveProject(
  lookup: ProjectLookup,
  kind: ProjectKind,
  ref: string,
): Promise<Project | undefined> {
  // Postgres text cannot hold NUL, so such a slug would be a database error instead of a missing project.
  if (ref.includes('\0')) return undefined;
  const project = UUID_RE.test(ref) ? await lookup.byId(ref) : await lookup.bySlug(ref);
  return project?.kind === kind ? project : undefined;
}

export interface OwnedProjectLookup {
  byId(viewer: Viewer, id: string): Promise<Project | undefined>;
  bySlug(viewer: Viewer, slug: string): Promise<Project | undefined>;
}

/**
 * The ownership rule, the same one lib/projects applies in SQL: the viewer owns the project, and it is inside the
 * key's project restriction if there is one. An unowned (not yet backfilled) project belongs to the admin only.
 */
export function canAccessProject(project: Pick<Project, 'id' | 'ownerUserId'>, viewer: Viewer): boolean {
  if (viewer.projectIds && !viewer.projectIds.includes(project.id)) return false;
  if (project.ownerUserId === null) return isAdmin(viewer);
  return project.ownerUserId === viewer.userId;
}

/** resolveProject for one viewer: another user's project answers exactly like a missing one. */
export async function resolveOwnedProject(
  lookup: OwnedProjectLookup,
  kind: ProjectKind,
  ref: string,
  viewer: Viewer,
): Promise<Project | undefined> {
  const project = await resolveProject(
    { byId: (id) => lookup.byId(viewer, id), bySlug: (slug) => lookup.bySlug(viewer, slug) },
    kind,
    ref,
  );
  return project && canAccessProject(project, viewer) ? project : undefined;
}
