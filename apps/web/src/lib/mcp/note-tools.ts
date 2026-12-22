// Registration of the note tools, shared by the course and research servers: the wire shapes, descriptions and
// annotations only. The logic lives in ./notes, imported lazily inside the handlers so that this module (and so both
// server modules) never pulls in the database for tests that partially mock the data layer.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { McpScope } from './scope';
import { type Content, text } from './tool-results';
import { kb, uploadLimits } from './upload';

const READ_ONLY = { readOnlyHint: true } as const;

type Data = typeof import('./notes');

/** Runs a data function: its NoteToolError text reaches the model; anything else is logged and replaced. */
async function run<T>(tool: string, fn: (m: Data) => Promise<T>): Promise<T> {
  const m = await import('./notes');
  try {
    return await fn(m);
  } catch (err) {
    if (err instanceof m.NoteToolError) throw err;
    console.error(`[mcp ${tool}] failed:`, err);
    throw new m.NoteToolError('The note tool failed on the server. Try again.');
  }
}

export function registerNoteTools(server: McpServer, scope: McpScope, opts: { write: boolean }): void {
  const noun = scope.kind === 'course' ? 'course' : 'research project';
  const owner = z.string().describe(`${noun} slug or id, from ${scope.listTool}`);
  // Research lists its notes in list_project_files.
  const listTool = scope.kind === 'course' ? 'list_notes' : scope.filesTool;
  const noteId = z.string().describe(`the noteId from ${listTool}`);
  const ref = (args: Record<string, unknown>) => String(args[scope.arg]);

  if (scope.kind === 'course') {
    server.tool(
      'list_notes',
      "List a course's notes, last edited first, each with a stable noteId, title, folder, the lecture or " +
        'recitation it belongs to, and when it last changed. Read one with get_note.',
      { [scope.arg]: owner },
      READ_ONLY,
      async (args) => text(await run('list_notes', (m) => m.listNotesTool(ref(args), scope))),
    );
  }

  server.tool(
    'get_note',
    `Read a ${noun}'s note as Markdown, whole. A second text ` +
      'item holds its noteId, title, folder and version; replace_note needs that version.',
    { [scope.arg]: owner, noteId },
    READ_ONLY,
    async (args) => {
      const r = await run('get_note', (m) => m.getNoteTool({ ref: ref(args), noteId: args.noteId }, scope));
      const content: Content[] = [...text(r.markdown).content, ...text(r.meta).content];
      return { content };
    },
  );

  if (!opts.write) return;
  server.tool(
    'replace_note',
    "WRITES to Quire: replaces a note's whole text. The note keeps its noteId, title, folder and the links that " +
      'point at it. There is no undo and nothing is merged: call get_note first, send back the complete Markdown ' +
      'with your changes, and keep everything the user did not ask to change. Refused if the note was edited or ' +
      'renamed after that read. A leading "# Title" line equal to the title is dropped; the title itself cannot be ' +
      `changed here. Max ${kb(uploadLimits().maxMarkdownBytes)}.`,
    {
      [scope.arg]: owner,
      noteId,
      version: z.string().describe('the version get_note returned with the text you edited'),
      markdown: z.string().describe('the complete new Markdown text of the note'),
    },
    // Honestly destructive: the old text is gone. Idempotent: an identical replacement changes nothing.
    { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async (args) =>
      text(
        await run('replace_note', (m) =>
          m.replaceNoteTool(
            { ref: ref(args), noteId: args.noteId, version: args.version, markdown: args.markdown },
            scope,
          ),
        ),
      ),
  );
}
