// Registers put_course_index (a write tool, behind MCP_WRITE_ENABLED) and get_course_index (read-only, always
// on) on the course server. Imports only zod, @quire/shared and ./tool-results; the handlers load the data
// functions lazily, so tests that mock the course data layer can still import server.ts.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { INDEX_KEY_RE, INDEX_KINDS, RELATION_TYPES, TREE_ITEM_TYPES } from '@quire/shared';
import { z } from 'zod';
import { InternalToolError } from './safe-errors';
import { text } from './tool-results';

// MCP transport limit for one put_course_index call. It exists only because of MCP's inline tool-argument
// size (mirrors the upload cap); the domain cap on stored data (INDEX_MAX_BYTES in @quire/shared) is higher.
// Read at call time so a restart (or a test) picks up env changes.
const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : d;
};

export const indexLimits = () => ({ maxBytes: num(process.env.MCP_INDEX_MAX_BYTES, 512 * 1024) });

const READ_ONLY = { readOnlyHint: true } as const;

export function putIndexDescription(): string {
  const kb = `${Math.round(indexLimits().maxBytes / 1024)} KB`;
  return (
    'WRITES to Quire: creates or replaces a course index, a structured, exam-shaped map of the course that ' +
    'the student studies in Quire with a recall mode. The same key replaces the index whole (no merge). It is ' +
    'saved as a draft until the student accepts or edits it. To replace an index the student has accepted or ' +
    'corrected, call get_course_index first, keep their changes, and pass its revision. Every entry has unit = ' +
    "the lecture number it was introduced in. Entries past the course's learned-through lecture " +
    '(list_courses) are saved but hidden from the student until the marker moves. Text fields take Markdown ' +
    `with $math$. Max ${kb} of data per call (an MCP transport limit); split a large course into several ` +
    `indexes. Kinds: ${INDEX_KINDS.join(', ')}. Shapes: ` +
    `tree {units:[{unit,title,sub?,sections:[{title,items:[{type: ${TREE_ITEM_TYPES.join('|')},title,body,where?}]}]}]}; ` +
    `relations {nodes:[{id,label,sub?,unit,x,y,w?,h?,body?,where?}],relations:[{id,type: ${RELATION_TYPES.join('|')},unit,nodes:[node ids],title,why,where?}]} ` +
    '(node x,y = top-left corner of its box; default box 140 wide, 40 high or 52 with sub); ' +
    'graph {nodes:[{id,label,unit,x?,y?,body?,where?}],edges:[{from,to,unit,label,body?,where?}]}; ' +
    'cards {cards:[{unit,title,cue,body,fields?:[{name,value}],where?}]}; ' +
    'matrix {rows:[{id,label,unit,where?}],cols:[{id,label}],cells:[{row,col,value,note?}]}. ' +
    'where = {kind: lecture|recitation, number, fileId?, page?}: where it was taught (fileId from ' +
    'list_course_files). Unknown fields are rejected; invalid data returns every problem found.'
  );
}

const GET_DESCRIPTION =
  "Read a course index written with put_course_index, including the student's corrections, so a redraft can " +
  "keep them. Without key, lists the course's indexes. The data includes entries past the learned-through " +
  'lecture (beyondMarker counts them). The student does not see those in Quire yet, so do not show or quiz them.';

const course = z.string().describe('course slug or id, from list_courses');
const key = z
  .string()
  .regex(INDEX_KEY_RE, 'lowercase letters, digits and dashes, up to 64')
  .describe('stable name of the index in this course, e.g. "lecture-tree"; the same key replaces it');

type Data = typeof import('./course-indexes');

/** Runs a data function: its IndexToolError text reaches the model; anything else gets a generic text (safe-errors.ts logs it). */
async function run(fn: (m: Data) => Promise<unknown>) {
  const m = await import('./course-indexes');
  try {
    return text(await fn(m));
  } catch (err) {
    if (err instanceof m.IndexToolError) throw err;
    throw new InternalToolError('The index tool failed on the server.', { cause: err });
  }
}

export function registerCourseIndexTools(server: McpServer, opts: { write: boolean }): void {
  server.tool(
    'get_course_index',
    GET_DESCRIPTION,
    { course, key: key.optional().describe('default: list the course indexes') },
    READ_ONLY,
    (args) => run((m) => m.getCourseIndexTool(args)),
  );

  if (!opts.write) return;
  server.tool(
    'put_course_index',
    putIndexDescription(),
    {
      course,
      key,
      kind: z.enum(INDEX_KINDS).describe('which view: tree, relations, graph, cards or matrix'),
      title: z.string().min(1).max(200),
      data: z
        .record(z.string(), z.unknown())
        .describe('the index content, shaped for its kind (see the tool description)'),
      revision: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          'the revision from get_course_index; required to replace an index the student has accepted or corrected',
        ),
    },
    // Honestly destructive: it replaces an index whole. Idempotent: an identical re-put changes nothing.
    { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    (args) => run((m) => m.putCourseIndexTool(args)),
  );
}
