// Read-only data assembly for the Quire Research MCP server. Only ever resolves kind='research' projects
// the caller's scope allows, so a course slug or id is "No research project found", exactly like a missing slug.
import { folderPaths } from '@/core/folders/tree';
import type { Document } from '@/db/schema';
import { countDocuments, listDocuments, listFolders } from '@/lib/documents';
import { allowsProject, type McpScope, resolveProjectIn } from '@/lib/mcp/scope';
import { listNotes } from '@/lib/notes';
import { listProjects } from '@/lib/projects';
import { listSources } from '@/lib/sources';
import { UserFacingError } from '@/lib/user-error';

const snippet = (s: string | null | undefined, n = 300) => (s ?? '').slice(0, n);

export interface ResearchProjectSummary {
  slug: string;
  id: string;
  name: string;
  description: string;
  documentCount: number;
  noteCount: number;
  sourceCount: number;
}

export interface ResearchDocument {
  fileId: string;
  title: string;
  kind: 'pdf' | 'markdown';
  folder: string | null;
  pageCount: number | null;
  sizeBytes: number | null;
  hasPdf: boolean;
  hasOriginal: boolean;
  hasMarkdown: boolean;
  readingStatus: string;
  tags: string[];
  paper: {
    authors: string[];
    year: number | null;
    arxivId: string | null;
    doi: string | null;
    sourceUrl: string | null;
    abstract: string;
  } | null;
  resourceUri: string;
}

export async function requireResearchProject(ref: string, scope: McpScope) {
  const project = await resolveProjectIn(scope, ref);
  if (!project) {
    throw new UserFacingError(
      `No research project found for "${ref}". Call list_projects for the valid slugs.`,
    );
  }
  return project;
}

const projectsIn = async (scope: McpScope) =>
  (await listProjects({ kind: 'research' })).filter((p) => allowsProject(scope, p.id));

export async function listResearchProjects(scope: McpScope): Promise<ResearchProjectSummary[]> {
  const projects = await projectsIn(scope);
  return Promise.all(
    projects.map(async (p) => {
      const [documentCount, notes, sources] = await Promise.all([
        countDocuments(p.id),
        listNotes(p.id),
        listSources(p.id),
      ]);
      return {
        slug: p.slug,
        id: p.id,
        name: p.name,
        description: p.description,
        documentCount,
        noteCount: notes.length,
        sourceCount: sources.length,
      };
    }),
  );
}

export function paperOf(d: Document): ResearchDocument['paper'] {
  if (!d.arxivId && !d.doi && !d.sourceUrl && !d.authors?.length && !d.year) return null;
  return {
    authors: d.authors ?? [],
    year: d.year ?? null,
    arxivId: d.arxivId ?? null,
    doi: d.doi ?? null,
    sourceUrl: d.sourceUrl ?? null,
    abstract: snippet(d.abstract),
  };
}

export async function listProjectFiles(ref: string, scope: McpScope) {
  const project = await requireResearchProject(ref, scope);
  const [docs, docFolders, notes, noteFolders, sources] = await Promise.all([
    listDocuments(project.id),
    listFolders(project.id, 'documents'),
    listNotes(project.id),
    listFolders(project.id, 'notes'),
    listSources(project.id),
  ]);
  const docPaths = folderPaths(docFolders);
  const notePaths = folderPaths(noteFolders);
  return {
    project: { slug: project.slug, name: project.name },
    documents: docs.map(
      (d): ResearchDocument => ({
        fileId: d.id,
        title: d.title,
        kind: d.kind,
        folder: docPaths.get(d.folderId ?? '') ?? null,
        pageCount: d.pageCount,
        sizeBytes: d.fileSize,
        hasPdf: Boolean(d.filePath),
        hasOriginal: Boolean(d.originalPath),
        hasMarkdown: d.kind === 'markdown',
        readingStatus: d.readingStatus,
        tags: d.tags ?? [],
        paper: paperOf(d),
        resourceUri: `${scope.uriPrefix}/${project.slug}/file/${d.id}`,
      }),
    ),
    notes: notes.map((n) => ({
      noteId: n.id,
      title: n.title,
      folder: notePaths.get(n.folderId ?? '') ?? null,
      updatedAt: n.updatedAt.toISOString(),
    })),
    sources: sources.map((s) => ({
      sourceId: s.id,
      type: s.type,
      title: s.title,
      url: s.url,
      description: snippet(s.description),
      tags: s.tags ?? [],
    })),
  };
}

export async function listAllResearchFileResources(
  scope: McpScope,
): Promise<{ uri: string; name: string; mimeType: string; description: string }[]> {
  const projects = await projectsIn(scope);
  const per = await Promise.all(projects.map((p) => listProjectFiles(p.slug, scope)));
  return per.flatMap(({ project, documents }) =>
    documents.map((f) => ({
      uri: f.resourceUri,
      name: `${project.name} — ${f.title}`,
      mimeType: f.hasPdf ? 'application/pdf' : f.hasMarkdown ? 'text/markdown' : 'application/octet-stream',
      description: f.paper ? 'paper' : f.kind,
    })),
  );
}
