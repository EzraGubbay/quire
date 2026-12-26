// @vitest-environment node
// Two-user isolation of the mind map, experiments, chat and projects actions: user A naming user B's project or
// child ids gets what A gets for ids that exist nowhere, and nothing of either user changes. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run actions-part4.isolation
// Every row belongs to run-unique users and is deleted afterwards; never truncates.
import { rmSync } from 'node:fs';
import { GRADING_MODES } from '@quire/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '@/core/identity/viewer';
import { db, getSql } from '@/db/client';
import { projects } from '@/db/schema';
import { expectIsolated, form, type IsolationRow, uncovered } from '@/lib/testing/isolation';
import { seedTwoUsers, type TwoUsers } from '@/lib/testing/two-users';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const ownFilesDir = vi.hoisted(() => {
  if (process.env.FILES_DIR) return undefined;
  const dir = `${process.env.TMPDIR ?? '/tmp'}/quire-iso-mu15-${process.pid}`;
  process.env.FILES_DIR = dir;
  return dir;
});

// The signed-in user. Rows run one at a time, so one slot is enough.
const session = vi.hoisted(() => ({ viewer: null as Viewer | null }));
vi.mock('@/lib/require-viewer', () => ({
  requireViewer: async () => {
    if (!session.viewer) throw new Error('signed out');
    return session.viewer;
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
// Global spend and the embedding call are not what these rows check; a parallel test writing ai_usage must not
// make two runs of one row differ.
vi.mock('@/lib/ai/ledger', () => ({ spendSummary: async () => ({}), clearProviderBlock: vi.fn() }));
vi.mock('@/lib/ai/index', () => ({ reindexProject: async () => ({ indexed: 0 }) }));

const mindmap = await import('./mindmap');
const experiments = await import('./experiments');
const chat = await import('./chat');
const projectActions = await import('./projects');

/** Runs an action as the given user. */
function as<T>(viewer: Viewer, call: () => T): T {
  session.viewer = viewer;
  return call();
}

const row = (surface: string, call: IsolationRow['call']): IsolationRow => ({
  surface,
  call: (ctx) => as(ctx.viewer, () => call(ctx)),
});

// Plain rows name B's research project; "(own project, …)" rows name A's course with B's child, so a destructive
// control on one never uses up the A row the other needs. Destructive rows come last.
const rows: IsolationRow[] = [
  // Mind map
  row('mindmap.createMindMapNodeAction', ({ target }) =>
    mindmap.createMindMapNodeAction(target.research.slug, { label: 'Added' }),
  ),
  row('mindmap.createMindMapNodeAction (own project, their parent)', ({ own, target }) =>
    mindmap.createMindMapNodeAction(own.course.slug, { parentId: target.course.mindMapNodeId }),
  ),
  row('mindmap.renameMindMapNodeAction', ({ target }) =>
    mindmap.renameMindMapNodeAction(target.research.slug, target.research.mindMapNodeId, 'Renamed'),
  ),
  row('mindmap.renameMindMapNodeAction (own project, their node)', ({ own, target }) =>
    mindmap.renameMindMapNodeAction(own.course.slug, target.course.mindMapNodeId, 'Renamed'),
  ),
  row('mindmap.updateMindMapNoteAction', ({ target }) =>
    mindmap.updateMindMapNoteAction(target.research.slug, target.research.mindMapNodeId, 'Changed'),
  ),
  row('mindmap.updateMindMapNoteAction (own project, their node)', ({ own, target }) =>
    mindmap.updateMindMapNoteAction(own.course.slug, target.course.mindMapNodeId, 'Changed'),
  ),
  row('mindmap.moveMindMapNodeAction', ({ target }) =>
    mindmap.moveMindMapNodeAction(target.research.slug, target.research.mindMapNodeId, 10, 20),
  ),
  row('mindmap.moveMindMapNodeAction (own project, their node)', ({ own, target }) =>
    mindmap.moveMindMapNodeAction(own.course.slug, target.course.mindMapNodeId, 10, 20),
  ),
  row('mindmap.resetMindMapPositionAction', ({ target }) =>
    mindmap.resetMindMapPositionAction(target.research.slug, target.research.mindMapNodeId),
  ),
  row('mindmap.resetMindMapPositionAction (own project, their node)', ({ own, target }) =>
    mindmap.resetMindMapPositionAction(own.course.slug, target.course.mindMapNodeId),
  ),
  row('mindmap.toggleMindMapCollapseAction', ({ target }) =>
    mindmap.toggleMindMapCollapseAction(target.research.slug, target.research.mindMapNodeId, true),
  ),
  row('mindmap.toggleMindMapCollapseAction (own project, their node)', ({ own, target }) =>
    mindmap.toggleMindMapCollapseAction(own.course.slug, target.course.mindMapNodeId, true),
  ),
  row('mindmap.reparentMindMapNodeAction', ({ target }) =>
    mindmap.reparentMindMapNodeAction(target.research.slug, target.research.mindMapNodeId, null),
  ),
  row('mindmap.reparentMindMapNodeAction (own project, their node)', ({ own, target }) =>
    mindmap.reparentMindMapNodeAction(own.course.slug, target.course.mindMapNodeId, null),
  ),
  row('mindmap.reparentMindMapNodeAction (own project, own node, their parent)', ({ own, target }) =>
    mindmap.reparentMindMapNodeAction(own.course.slug, own.course.mindMapNodeId, target.course.mindMapNodeId),
  ),

  // Experiments
  row('experiments.createExperimentAction', ({ target }) =>
    experiments.createExperimentAction({}, form({ slug: target.research.slug, name: 'Added' })),
  ),
  row('experiments.createRunAction', ({ target }) =>
    experiments.createRunAction(
      {},
      form({ slug: target.research.slug, experimentId: target.research.experimentId }),
    ),
  ),
  row('experiments.createRunAction (own project, their experiment)', ({ own, target }) =>
    experiments.createRunAction(
      {},
      form({ slug: own.course.slug, experimentId: target.course.experimentId }),
    ),
  ),
  row('experiments.setRunStatusAction', ({ target }) =>
    experiments.setRunStatusAction(target.research.slug, target.research.runId, 'failed'),
  ),
  row('experiments.setRunStatusAction (own project, their run)', ({ own, target }) =>
    experiments.setRunStatusAction(own.course.slug, target.course.runId, 'failed'),
  ),
  row('experiments.updateRunNotesAction', ({ target }) =>
    experiments.updateRunNotesAction(target.research.slug, target.research.runId, 'Changed'),
  ),
  row('experiments.updateRunNotesAction (own project, their run)', ({ own, target }) =>
    experiments.updateRunNotesAction(own.course.slug, target.course.runId, 'Changed'),
  ),
  row('experiments.addObservationAction', ({ target }) =>
    experiments.addObservationAction(target.research.slug, target.research.runId, 'Seen'),
  ),
  row('experiments.addObservationAction (own project, their run)', ({ own, target }) =>
    experiments.addObservationAction(own.course.slug, target.course.runId, 'Seen'),
  ),

  // Chat
  row('chat.newThreadAction', ({ target }) => chat.newThreadAction(target.research.slug)),
  row('chat.newThreadAction (own project, their document)', ({ own, target }) =>
    chat.newThreadAction(own.course.slug, target.course.documentId),
  ),
  row('chat.newThreadAndGoAction', ({ target }) => chat.newThreadAndGoAction(target.research.slug)),
  row('chat.askContextAction', ({ target }) => chat.askContextAction(target.research.slug)),
  row('chat.askContextAction (own project, their document and question)', ({ own, target }) =>
    chat.askContextAction(own.course.slug, target.course.documentId, {
      questionId: target.course.questionId,
    }),
  ),
  row('chat.threadMessagesAction', ({ target }) =>
    chat.threadMessagesAction(target.research.slug, target.research.chatThreadId),
  ),
  row('chat.threadMessagesAction (own project, their thread)', ({ own, target }) =>
    chat.threadMessagesAction(own.course.slug, target.course.chatThreadId),
  ),
  row('chat.setThreadModeAction', ({ target }) =>
    chat.setThreadModeAction(target.research.slug, target.research.chatThreadId, 'tutor-full'),
  ),
  row('chat.setThreadModeAction (own project, their thread)', ({ own, target }) =>
    chat.setThreadModeAction(own.course.slug, target.course.chatThreadId, 'tutor-full'),
  ),
  row('chat.reindexAction', ({ target }) => chat.reindexAction(target.research.slug)),

  // Projects
  row('projects.setProjectStatusAction', ({ target }) =>
    projectActions.setProjectStatusAction(target.course.id, 'archived'),
  ),
  row('projects.updateCourseMetaAction', ({ target }) =>
    projectActions.updateCourseMetaAction({}, form({ id: target.course.id, code: 'X-1' })),
  ),
  row('projects.setLearnedThroughAction', ({ target }) =>
    projectActions.setLearnedThroughAction(target.course.slug, 'lecture', 3),
  ),
  row('projects.setQuickTestSettingsAction', ({ target }) =>
    projectActions.setQuickTestSettingsAction(target.course.slug, { gradingMode: GRADING_MODES[0] }),
  ),

  // Destructive, last. Each "(own project, …)" row uses up A's course row; its plain row uses up A's research row.
  row('experiments.deleteObservationAction (own project, own run, their observation)', ({ own, target }) =>
    experiments.deleteObservationAction(own.course.slug, own.course.runId, target.course.observationId),
  ),
  row('experiments.deleteObservationAction', ({ target }) =>
    experiments.deleteObservationAction(
      target.research.slug,
      target.research.runId,
      target.research.observationId,
    ),
  ),
  row('experiments.deleteRunAction (own project, their run)', ({ own, target }) =>
    experiments.deleteRunAction(own.course.slug, target.course.runId),
  ),
  row('experiments.deleteRunAction', ({ target }) =>
    experiments.deleteRunAction(target.research.slug, target.research.runId),
  ),
  row('experiments.deleteExperimentAction (own project, their experiment)', ({ own, target }) =>
    experiments.deleteExperimentAction(own.course.slug, target.course.experimentId),
  ),
  row('experiments.deleteExperimentAction', ({ target }) =>
    experiments.deleteExperimentAction(target.research.slug, target.research.experimentId),
  ),
  row('chat.deleteThreadAction (own project, their thread)', ({ own, target }) =>
    chat.deleteThreadAction(own.course.slug, target.course.chatThreadId),
  ),
  row('chat.deleteThreadAction', ({ target }) =>
    chat.deleteThreadAction(target.research.slug, target.research.chatThreadId),
  ),
  row('mindmap.deleteMindMapNodeAction (own project, their node)', ({ own, target }) =>
    mindmap.deleteMindMapNodeAction(own.course.slug, target.course.mindMapNodeId),
  ),
  row('mindmap.deleteMindMapNodeAction', ({ target }) =>
    mindmap.deleteMindMapNodeAction(target.research.slug, target.research.mindMapNodeId),
  ),
];

const actionsOf = (prefix: string, mod: object) =>
  Object.entries(mod)
    .filter(([, v]) => typeof v === 'function')
    .map(([name]) => `${prefix}.${name}`);

const surfaces = [
  ...actionsOf('mindmap', mindmap),
  ...actionsOf('experiments', experiments),
  ...actionsOf('chat', chat),
  ...actionsOf('projects', projectActions),
];

const exempt = {
  'projects.createProjectAction': 'takes no id; the ownership test below covers it',
  'projects.createCourseAction': 'takes no id; the ownership test below covers it',
  'chat.clearProviderBlockAction':
    'takes no id; clears the system-wide provider block (per-user AI is later)',
};

describe.skipIf(!run)('actions part 4: two-user isolation (integration)', () => {
  let users: TwoUsers;

  beforeAll(async () => {
    users = await seedTwoUsers();
  }, 30_000);

  afterAll(async () => {
    await users?.cleanup();
    if (ownFilesDir) rmSync(ownFilesDir, { recursive: true, force: true });
    await getSql().end();
  });

  it('has a row for every exported action', () => {
    expect(uncovered(surfaces, rows, exempt)).toEqual([]);
  });

  it.each(rows)('$surface', (r) => expectIsolated(users, r));

  /** The slug a create action redirected to. */
  async function createdSlug(call: () => Promise<unknown>): Promise<string> {
    const err = await call().then(
      () => undefined,
      (e: Error) => e,
    );
    const slug = err?.message.match(/^redirect \/[a-z]+\/([^/]+)\/overview$/)?.[1];
    if (!slug) throw new Error(`no redirect to the new project: ${err?.message}`);
    return slug;
  }

  it.each([
    [
      'createProjectAction',
      (name: string) => projectActions.createProjectAction({}, form({ name, description: '' })),
    ],
    ['createCourseAction', (name: string) => projectActions.createCourseAction({}, form({ name }))],
  ])('%s: the project belongs to its creator and is invisible to the other user', async (_name, create) => {
    const { getOwnedProjectBySlug, listOwnedProjects } = await import('@/lib/projects');
    const { a, b } = users;
    const slug = await createdSlug(() => as(b.viewer, () => create(`Made by ${b.marker}`)));
    const [made] = await db.select().from(projects).where(eq(projects.slug, slug));
    expect(made?.ownerUserId).toBe(b.viewer.userId);
    expect(await getOwnedProjectBySlug(b.viewer, slug)).toBeDefined();
    expect(await getOwnedProjectBySlug(a.viewer, slug)).toBeUndefined();
    const listed = await listOwnedProjects(a.viewer, { status: 'all' });
    expect(listed.map((p) => p.slug)).not.toContain(slug);
    // The other user cannot act on it either.
    expect(await as(a.viewer, () => projectActions.setLearnedThroughAction(slug, 'lecture', 1))).toEqual({
      error: 'Course not found',
    });
  });
});
