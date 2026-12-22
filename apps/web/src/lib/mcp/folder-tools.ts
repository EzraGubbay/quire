// Registration of the folder tools, shared by the course and research servers, and the `folder` argument of the upload
// tools. The logic lives in ./folders, imported lazily inside the handlers so that this module (and so both server
// modules) never pulls in the database for tests that partially mock the data layer.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { FOLDER_SCOPES } from '@quire/shared';
import { z } from 'zod';
import type { McpScope } from './scope';
import { text } from './tool-results';
import { UploadError } from './upload';

const HOW = 'a path like "Ideas/Robots", a name or an id, from list_folders';

/** The optional `folder` argument of an upload tool. `where` names the section it is looked up in. */
export const folderArg = (where: string) =>
  z.string().optional().describe(`existing folder ${where}: ${HOW}; default: top level`);

type Data = typeof import('./folders');

/** Runs a data function: its UploadError text reaches the model; anything else is logged and replaced. */
async function run<T>(tool: string, fn: (m: Data) => Promise<T>): Promise<T> {
  const m = await import('./folders');
  try {
    return await fn(m);
  } catch (err) {
    if (err instanceof UploadError) throw err;
    console.error(`[mcp ${tool}] failed:`, err);
    throw new Error('The folder tool failed on the server. Try again.');
  }
}

export function registerFolderTools(server: McpServer, scope: McpScope, opts: { write: boolean }): void {
  const noun = scope.kind === 'course' ? 'course' : 'research project';
  const owner = z.string().describe(`${noun} slug or id, from ${scope.listTool}`);
  const ref = (args: Record<string, unknown>) => String(args[scope.arg]);

  server.tool(
    'list_folders',
    `Show a ${noun}'s folder trees. Notes and documents have separate trees. Each folder has a folderId, name, path, ` +
      'the number of items directly in it, and its nested folders; topLevelItems counts the items in no folder. A ' +
      'folder marked builtin was made by Quire.',
    {
      [scope.arg]: owner,
      section: z.enum(FOLDER_SCOPES).optional().describe('one tree only; default: both'),
    },
    { readOnlyHint: true },
    async (args) =>
      text(
        await run('list_folders', (m) => m.listFoldersTool({ ref: ref(args), section: args.section }, scope)),
      ),
  );

  if (!opts.write) return;
  server.tool(
    'create_folder',
    `WRITES to Quire: creates one folder in a ${noun}'s notes or documents, at the top level or inside another ` +
      'folder. A folder with that name already there is returned instead (status "exists"). Look at list_folders ' +
      'first and reuse a folder that fits. Then pass the returned path or folderId as folder to an upload tool. ' +
      'Never renames, moves or deletes.',
    {
      [scope.arg]: owner,
      section: z.enum(FOLDER_SCOPES).describe('which tree: notes or documents'),
      name: z.string().describe('1-80 characters, without "/"'),
      parent: z.string().optional().describe(`the folder to create it in: ${HOW}; default: top level`),
    },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) =>
      text(
        await run('create_folder', (m) =>
          m.createFolderTool(
            { ref: ref(args), section: args.section, name: args.name, parent: args.parent },
            scope,
          ),
        ),
      ),
  );
}
