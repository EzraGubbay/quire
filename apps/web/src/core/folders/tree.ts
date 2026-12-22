// The folder tree of one section (notes or documents) of a project, and how a folder is referred to in text: by id, by
// path ("Ideas/Robots") or by a name that is unique in the section. Pure: callers pass the section's folder rows.
import type { Folder } from '@/db/schema';

type Row = Pick<Folder, 'id' | 'name' | 'parentId'>;

/** Every folder's path from the top level, by id. A missing parent or a parent cycle ends the path. */
export function folderPaths(rows: Row[]): Map<string, string> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return new Map(
    rows.map((row) => {
      const names: string[] = [];
      const seen = new Set<string>();
      for (
        let r: Row | undefined = row;
        r && !seen.has(r.id);
        r = r.parentId ? byId.get(r.parentId) : undefined
      ) {
        seen.add(r.id);
        names.unshift(r.name);
      }
      return [row.id, names.join('/')];
    }),
  );
}

const normalizePath = (path: string): string =>
  path
    .split('/')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .join('/');

export type FindFolderResult<T extends Row> =
  | { status: 'found'; folder: T; path: string }
  | { status: 'ambiguous'; matches: { id: string; path: string }[] }
  | { status: 'missing' };

/**
 * Resolves a reference: an id, then a full path, then a name. So a bare name means the top-level folder when nested
 * folders share it. Case, spaces around "/" and outer slashes do not matter.
 */
export function findFolder<T extends Row>(rows: T[], ref: string): FindFolderResult<T> {
  const paths = folderPaths(rows);
  const pathOf = (r: T) => paths.get(r.id) ?? r.name;
  const byId = rows.find((r) => r.id.toLowerCase() === ref.trim().toLowerCase());
  if (byId) return { status: 'found', folder: byId, path: pathOf(byId) };

  const wanted = normalizePath(ref);
  if (!wanted) return { status: 'missing' };
  let matches = rows.filter((r) => normalizePath(pathOf(r)) === wanted);
  if (matches.length === 0) matches = rows.filter((r) => normalizePath(r.name) === wanted);
  const [first] = matches;
  if (!first) return { status: 'missing' };
  if (matches.length === 1) return { status: 'found', folder: first, path: pathOf(first) };
  return { status: 'ambiguous', matches: matches.map((r) => ({ id: r.id, path: pathOf(r) })) };
}

export interface FolderNode {
  folderId: string;
  name: string;
  path: string;
  /** raw, synthesized or practice_exams for a folder Quire made itself. */
  builtin?: string;
  /** Notes or documents directly in this folder. */
  items: number;
  folders: FolderNode[];
}

/** The nested tree, in the order of `rows`. A folder whose parent is gone is shown at the top level. */
export function folderTree(
  rows: (Row & Pick<Folder, 'builtin'>)[],
  counts: ReadonlyMap<string, number>,
): FolderNode[] {
  const paths = folderPaths(rows);
  const ids = new Set(rows.map((r) => r.id));
  const build = (parentId: string | null): FolderNode[] =>
    rows
      .filter((r) => (r.parentId && ids.has(r.parentId) ? r.parentId : null) === parentId)
      .map((r) => ({
        folderId: r.id,
        name: r.name,
        path: paths.get(r.id) ?? r.name,
        ...(r.builtin ? { builtin: r.builtin } : {}),
        items: counts.get(r.id) ?? 0,
        folders: build(r.id),
      }));
  // Starting at the top level never enters a parent cycle.
  return build(null);
}
