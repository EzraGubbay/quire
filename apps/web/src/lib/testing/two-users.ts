// Test-only: two users with synthetic data in every user-owned table, for isolation tests (see isolation.ts).
// Everything here is made up (public repo).
//
// Run only against a throwaway database. FILES_DIR must be a temporary directory, set before anything imports
// lib/files (it reads the variable once), so set it in a hoisted block:
//
//   vi.hoisted(() => { process.env.FILES_DIR ||= `${process.env.TMPDIR ?? '/tmp'}/quire-iso-${process.pid}`; });
//
// Seeded users are never admins (other tests assume there is none), and no seeded row is pending work that a
// parallel test or worker could pick up: jobs, commands and pushes are finished, deadlines are long past. Anything
// a prune deletes by age is stamped so that it outlives the test: a finished job now, a sent push far ahead (the
// push tests purge everything sent up to now).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inArray, type SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { Viewer } from '@/core/identity/viewer';
import { db, getSql } from '@/db/client';
import * as s from '@/db/schema';
import { filePath } from '@/lib/files';
import { tinyPdf } from './tiny-pdf';

/** The ids and names a caller could use to reach one project's rows. Every value is a string. */
export interface ProjectFixture {
  id: string;
  slug: string;
  name: string;
  folderId: string;
  noteFolderId: string;
  sessionId: string;
  documentId: string;
  noteId: string;
  noteSlug: string;
  noteTitle: string;
  annotationId: string;
  linkId: string;
  sourceId: string;
  experimentId: string;
  experimentName: string;
  runId: string;
  artifactId: string;
  observationId: string;
  chatThreadId: string;
  chatMessageId: string;
  macroId: string;
  assignmentId: string;
  questionId: string;
  submissionFileId: string;
  testId: string;
  testQuestionId: string;
  rereadItemId: string;
  testSubmissionId: string;
  lemidaCourseId: string;
  lemidaFileId: string;
  mindMapNodeId: string;
  indexId: string;
  indexKey: string;
  sessionRepairId: string;
  uploadJobId: string;
}

/** Ids of the rows that belong to the account itself, not to one project. */
export interface AccountFixture {
  userId: string;
  identityId: string;
  login: string;
  deviceId: string;
  pushRegistrationId: string;
  apiKeyId: string;
  credentialId: string;
  jobId: string;
  lemidaCommandId: string;
  globalMacroId: string;
  oauthClientId: string;
  exportId: string;
  driveFolderId: string;
}

export interface UserFixture {
  /** A signed-in, non-admin viewer for this user. */
  viewer: Viewer;
  /** A string that appears in this user's names, slugs and text, and nowhere else. */
  marker: string;
  course: ProjectFixture;
  research: ProjectFixture;
  account: AccountFixture;
}

export interface TwoUsers {
  a: UserFixture;
  b: UserFixture;
  /** Deletes both users, everything they own (including rows the tests made for them) and their files. */
  cleanup(): Promise<void>;
}

const PAST = new Date('2020-01-01T00:00:00Z');
const LATER = new Date('2100-01-01T00:00:00Z');
/** For rows that some code reads across all users (the sync panel's lists): never the newest, so a parallel test is unaffected. */
const OLD = { createdAt: PAST, updatedAt: PAST };

async function add<T extends PgTable>(table: T, values: T['$inferInsert']): Promise<T['$inferSelect']> {
  const [row] = await db
    .insert(table)
    .values(values as never)
    .returning();
  if (!row) throw new Error('insert returned no row');
  return row as T['$inferSelect'];
}

async function writeStored(rel: string, data: Uint8Array | string): Promise<string> {
  const abs = filePath(rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, data);
  return rel;
}

async function seedProject(
  kind: 'course' | 'research',
  userId: string,
  login: string,
  marker: string,
): Promise<ProjectFixture> {
  const tag = `${marker}-${kind}`;
  const text = `synthetic ${tag}`;
  const name = `Project ${tag}`;
  const project = await add(s.projects, { slug: tag, name, kind, ownerUserId: userId, description: text });
  const projectId = project.id;

  const folder = await add(s.folders, { projectId, name: `Docs ${tag}`, scope: 'documents' });
  const noteFolder = await add(s.folders, { projectId, name: `Notes ${tag}`, scope: 'notes' });
  const session = await add(s.sessions, { projectId, kind: 'lecture', number: 1, title: text });
  await add(s.sessionCompanions, {
    sessionId: session.id,
    recordingUrl: `https://example.org/${tag}`,
    actorLogin: login,
  });

  const documentId = randomUUID();
  const pdf = tinyPdf([{ runs: [{ font: 'body', size: 10, x: 50, y: 780, glyphs: text }] }]);
  const rel = await writeStored(path.join(projectId, `${documentId}.pdf`), pdf);
  await add(s.documents, {
    id: documentId,
    projectId,
    folderId: folder.id,
    sessionId: session.id,
    kind: 'pdf',
    title: `Deck ${tag}`,
    filePath: rel,
    fileSize: pdf.byteLength,
    pageCount: 1,
    contentHash: createHash('sha256').update(pdf).digest('hex'),
  });
  await add(s.documentPages, { documentId, pageNo: 1, text });
  await add(s.pageExtractions, { documentId, extractor: 'pdf-v2', version: 1, pageNo: 1, text });

  const noteTitle = `Note ${tag}`;
  const noteSlug = `note-${tag}`;
  const note = await add(s.notes, {
    projectId,
    title: noteTitle,
    slug: noteSlug,
    body: text,
    folderId: noteFolder.id,
    sessionId: session.id,
  });
  const annotation = await add(s.annotations, { projectId, documentId, body: text, quote: text });
  const link = await add(s.links, {
    projectId,
    fromKind: 'note',
    fromId: note.id,
    toKind: 'document',
    toId: documentId,
  });
  const source = await add(s.sources, { projectId, title: `Source ${tag}`, snapshotText: text });

  const experimentName = `Experiment ${tag}`;
  const experiment = await add(s.experiments, { projectId, name: experimentName, description: text });
  const run = await add(s.runs, {
    experimentId: experiment.id,
    name: `Run ${tag}`,
    status: 'done',
    notes: text,
  });
  await add(s.runMetrics, { runId: run.id, key: 'loss', value: 1 });
  await add(s.runLogs, { runId: run.id, message: text });
  const artifact = await add(s.runArtifacts, {
    runId: run.id,
    name: `artifact-${tag}.txt`,
    filePath: await writeStored(path.join(projectId, 'runs', run.id, 'artifact.txt'), text),
    size: text.length,
  });
  const observation = await add(s.observations, { runId: run.id, body: text });

  await add(s.embeddings, {
    projectId,
    ownerKind: 'note',
    ownerId: note.id,
    text,
    embedding: Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0)),
    model: 'synthetic',
  });

  const assignment = await add(s.assignments, {
    projectId,
    title: `Homework ${tag}`,
    notes: text,
    dueAt: PAST,
    sheetDocumentId: documentId,
  });
  const question = await add(s.assignmentQuestions, {
    assignmentId: assignment.id,
    label: `Q ${tag}`,
    notes: text,
  });
  const submissionFileId = randomUUID();
  await add(s.assignmentFiles, {
    id: submissionFileId,
    assignmentId: assignment.id,
    name: `answer-${tag}.txt`,
    filePath: await writeStored(
      path.join(projectId, 'assignments', assignment.id, `${submissionFileId}.txt`),
      text,
    ),
    size: text.length,
  });

  const chatThread = await add(s.chatThreads, {
    projectId,
    title: `Chat ${tag}`,
    documentId,
    assignmentQuestionId: question.id,
  });
  const chatMessage = await add(s.chatMessages, { threadId: chatThread.id, role: 'user', content: text });
  await add(s.aiUsage, { projectId, userId, task: 'chat', model: 'synthetic' });
  const macro = await add(s.macros, { projectId, userId, name: `m${kind}`, definition: text });

  const test = await add(s.tests, {
    projectId,
    kind: 'weekly',
    status: 'ready',
    title: `Test ${tag}`,
    sessionIds: [session.id],
    format: 'quick',
  });
  const testQuestion = await add(s.testQuestions, { testId: test.id, n: 1, body: text, modelAnswer: text });
  const reread = await add(s.rereadItems, {
    testId: test.id,
    testQuestionId: testQuestion.id,
    targetKind: 'note',
    targetId: note.id,
    title: text,
  });
  const submission = await add(s.testSubmissions, {
    testId: test.id,
    submittedAt: PAST,
    actorLogin: login,
    gradingStatus: 'done',
    overall: text,
  });
  await add(s.testAnswers, { submissionId: submission.id, questionId: testQuestion.id, answer: text });

  const lemidaCourse = await add(s.lemidaCourses, {
    projectId,
    lemidaUrl: `https://example.org/course/${tag}`,
    label: text,
    // The sync engine crawls every enabled mapping, whoever owns it.
    enabled: false,
    ...OLD,
  });
  const lemidaFile = await add(s.lemidaFiles, {
    projectId,
    lemidaCourseId: lemidaCourse.id,
    fileName: `file-${tag}.pdf`,
    sha256: createHash('sha256').update(tag).digest('hex'),
    status: 'needs_review',
    ...OLD,
  });
  const mindMapNode = await add(s.mindMapNodes, { projectId, label: `Node ${tag}`, note: text });
  const indexKey = `index-${tag}`;
  const courseIndex = await add(s.courseIndexes, {
    projectId,
    key: indexKey,
    kind: 'cards',
    title: `Index ${tag}`,
    data: { cards: [{ front: text, back: text }] } as never,
  });
  const repair = await add(s.sessionRepairs, {
    projectId,
    anomalyId: `anomaly-${tag}`,
    choice: {} as never,
    ops: [],
    inverse: [],
    actorLogin: login,
  });
  const uploadJob = await add(s.mobileUploadJobs, {
    ownerLogin: login,
    userId,
    courseId: projectId,
    idempotencyKey: `upload-${tag}`,
    status: 'done',
    fileId: documentId,
    noteId: note.id,
  });

  return {
    id: projectId,
    slug: project.slug,
    name,
    folderId: folder.id,
    noteFolderId: noteFolder.id,
    sessionId: session.id,
    documentId,
    noteId: note.id,
    noteSlug,
    noteTitle,
    annotationId: annotation.id,
    linkId: link.id,
    sourceId: source.id,
    experimentId: experiment.id,
    experimentName,
    runId: run.id,
    artifactId: artifact.id,
    observationId: observation.id,
    chatThreadId: chatThread.id,
    chatMessageId: chatMessage.id,
    macroId: macro.id,
    assignmentId: assignment.id,
    questionId: question.id,
    submissionFileId,
    testId: test.id,
    testQuestionId: testQuestion.id,
    rereadItemId: reread.id,
    testSubmissionId: submission.id,
    lemidaCourseId: lemidaCourse.id,
    lemidaFileId: lemidaFile.id,
    mindMapNodeId: mindMapNode.id,
    indexId: courseIndex.id,
    indexKey,
    sessionRepairId: repair.id,
    uploadJobId: uploadJob.id,
  };
}

async function seedUser(marker: string): Promise<UserFixture> {
  const user = await add(s.users, { displayName: marker, email: `${marker}@example.org` });
  const userId = user.id;
  const login = `${marker}-login`;
  const hash = () => randomBytes(32).toString('hex');
  const identity = await add(s.userIdentities, {
    userId,
    provider: 'github',
    providerAccountId: marker,
    login,
  });

  const course = await seedProject('course', userId, login, marker);
  const research = await seedProject('research', userId, login, marker);

  await add(s.userSettings, { userId, data: { marker } });
  const globalMacro = await add(s.macros, { userId, name: 'mine', definition: marker });
  await add(s.clientLogs, { userId, session: marker, message: marker, clientTs: PAST });
  const device = await add(s.mobileTokens, {
    ownerLogin: login,
    userId,
    deviceName: `Phone ${marker}`,
    tokenHash: hash(),
  });
  await add(s.mobilePairingCodes, {
    codeHash: hash(),
    ownerLogin: login,
    userId,
    expiresAt: LATER,
    usedAt: new Date(),
  });
  const registration = await add(s.mobilePushRegistrations, {
    tokenId: device.id,
    fcmToken: `fcm-${marker}`,
    platform: 'android',
  });
  await add(s.mobilePushOutbox, {
    registrationId: registration.id,
    type: 'push.test',
    dedupeKey: marker,
    data: { marker },
    priority: 'NORMAL',
    expiresAt: LATER,
    sentAt: LATER,
  });
  const job = await add(s.jobs, {
    type: 'fixture',
    userId,
    status: 'done',
    payload: { marker },
    finishedAt: new Date(),
  });
  const command = await add(s.lemidaCommands, {
    userId,
    kind: 'probe',
    status: 'done',
    payload: { marker },
    ...OLD,
  });
  const oauthClient = await add(s.oauthClients, {
    name: `Client ${marker}`,
    redirectUris: ['https://example.org/callback'],
    createdByUserId: userId,
  });
  await add(s.oauthCodes, {
    codeHash: hash(),
    clientId: oauthClient.id,
    userId,
    resource: 'https://example.org/mcp',
    scope: 'course-mcp',
    codeChallenge: marker,
    redirectUri: 'https://example.org/callback',
    expiresAt: LATER,
    usedAt: new Date(),
  });
  const apiKey = await add(s.apiKeys, {
    userId,
    name: `Key ${marker}`,
    prefix: 'fixture',
    tokenHash: hash(),
    scope: 'api',
  });
  // No ciphertext: nothing to decrypt, and the rewrap job skips a row without a kek id.
  const credential = await add(s.aiCredentials, {
    userId,
    provider: 'openai',
    label: marker,
    authKind: 'api_key',
    last4: 'test',
  });
  const driveFolderId = `drive-${marker}`;
  await add(s.driveInboxes, { userId, folderId: driveFolderId });
  const accountExport = await add(s.accountExports, { userId, status: 'done', tokenHash: hash() });
  await add(s.auditLog, { actorUserId: userId, action: 'fixture', targetId: marker });

  return {
    viewer: { userId, role: 'user', via: 'session' },
    marker,
    course,
    research,
    account: {
      userId,
      identityId: identity.id,
      login,
      deviceId: device.id,
      pushRegistrationId: registration.id,
      apiKeyId: apiKey.id,
      credentialId: credential.id,
      jobId: job.id,
      lemidaCommandId: command.id,
      globalMacroId: globalMacro.id,
      oauthClientId: oauthClient.id,
      exportId: accountExport.id,
      driveFolderId,
    },
  };
}

/** Two users, A (the caller in isolation tests) and B (the target), each with a course and a research project. */
export async function seedTwoUsers(): Promise<TwoUsers> {
  if (!process.env.FILES_DIR) throw new Error('set FILES_DIR to a temporary directory before seeding');
  const run = randomBytes(4).toString('hex');
  const a = await seedUser(`iso-${run}-a`);
  const b = await seedUser(`iso-${run}-b`);
  return { a, b, cleanup: () => cleanupUsers([a, b]) };
}

async function cleanupUsers(list: UserFixture[]): Promise<void> {
  const ids = list.map((u) => u.viewer.userId);
  const owned = await db
    .select({ id: s.projects.id })
    .from(s.projects)
    .where(inArray(s.projects.ownerUserId, ids));
  const projectIds = [...owned.map((p) => p.id), ...list.flatMap((u) => [u.course.id, u.research.id])];
  // Rows that would outlive their project or user (no cascade) go first, by name.
  const orphans: [PgTable, SQL][] = [
    [s.aiUsage, inArray(s.aiUsage.userId, ids)],
    [s.auditLog, inArray(s.auditLog.actorUserId, ids)],
    [s.jobs, inArray(s.jobs.userId, ids)],
    [s.oauthClients, inArray(s.oauthClients.createdByUserId, ids)],
  ];
  for (const [table, where] of orphans) await db.delete(table).where(where);
  await db.delete(s.projects).where(inArray(s.projects.id, projectIds));
  await db.delete(s.users).where(inArray(s.users.id, ids));
  // After the deletes commit: the feed's triggers write delete rows of their own.
  await db.delete(s.changeLog).where(inArray(s.changeLog.projectId, projectIds));
  for (const id of projectIds) await rm(filePath(id), { recursive: true, force: true });
}

const P = '(select id from projects where owner_user_id = $1)';
const inProjects = `project_id in ${P}`;
const byUser = 'user_id = $1';
const DOCS = `(select id from documents where ${inProjects})`;
const RUNS = `(select id from runs where experiment_id in (select id from experiments where ${inProjects}))`;
const ASSIGNMENTS = `(select id from assignments where ${inProjects})`;
const TESTS = `(select id from tests where ${inProjects})`;
const DEVICES = `(select id from mobile_tokens where ${byUser})`;
const REGISTRATIONS = `(select id from mobile_push_registrations where token_id in ${DEVICES})`;

/** Which rows of each table are one user's; `$1` is the user id. isolation.test keeps this list complete. */
export const OWNED_ROWS: Readonly<Record<string, string>> = {
  users: 'id = $1',
  user_identities: byUser,
  user_settings: byUser,
  projects: 'owner_user_id = $1',
  folders: inProjects,
  sessions: inProjects,
  session_companions: `session_id in (select id from sessions where ${inProjects})`,
  documents: inProjects,
  document_pages: `document_id in ${DOCS}`,
  page_extractions: `document_id in ${DOCS}`,
  annotations: inProjects,
  notes: inProjects,
  links: inProjects,
  sources: inProjects,
  experiments: inProjects,
  runs: `id in ${RUNS}`,
  run_metrics: `run_id in ${RUNS}`,
  run_logs: `run_id in ${RUNS}`,
  run_artifacts: `run_id in ${RUNS}`,
  observations: `run_id in ${RUNS}`,
  embeddings: inProjects,
  chat_threads: inProjects,
  chat_messages: `thread_id in (select id from chat_threads where ${inProjects})`,
  ai_usage: byUser,
  client_logs: byUser,
  macros: `user_id = $1 or ${inProjects}`,
  assignments: inProjects,
  assignment_questions: `assignment_id in ${ASSIGNMENTS}`,
  assignment_files: `assignment_id in ${ASSIGNMENTS}`,
  tests: inProjects,
  test_questions: `test_id in ${TESTS}`,
  reread_items: `test_id in ${TESTS}`,
  test_submissions: `test_id in ${TESTS}`,
  test_answers: `submission_id in (select id from test_submissions where test_id in ${TESTS})`,
  lemida_courses: inProjects,
  lemida_files: inProjects,
  lemida_commands: byUser,
  mind_map_nodes: inProjects,
  course_indexes: inProjects,
  session_repairs: inProjects,
  change_log: inProjects,
  mobile_tokens: byUser,
  mobile_pairing_codes: byUser,
  mobile_upload_jobs: `user_id = $1 or course_id in ${P}`,
  mobile_push_registrations: `token_id in ${DEVICES}`,
  mobile_push_outbox: `registration_id in ${REGISTRATIONS}`,
  jobs: byUser,
  oauth_clients: 'created_by_user_id = $1',
  oauth_codes: byUser,
  api_keys: byUser,
  ai_credentials: byUser,
  drive_inboxes: byUser,
  account_exports: byUser,
  audit_log: 'actor_user_id = $1',
};

/** Tables that hold no per-user rows. */
export const SYSTEM_TABLES: readonly string[] = ['settings'];

async function fileHashes(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(
    (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return [];
      throw e;
    },
  );
  const hashes = await Promise.all(
    entries
      .filter((e) => e.isFile())
      .map(async (e) => {
        const abs = path.join(e.parentPath, e.name);
        const sum = createHash('sha256')
          .update(await readFile(abs))
          .digest('hex');
        return `${path.relative(dir, abs)} ${sum}`;
      }),
  );
  return hashes.sort();
}

export type Snapshot = Record<string, string[]>;

/**
 * Every row and file that is a user's, as text in a stable order: two equal snapshots mean nothing of theirs
 * was added, changed or removed.
 */
export async function snapshot(user: UserFixture): Promise<Snapshot> {
  // One statement: one round trip, and every table read at the same instant.
  const parts = Object.entries(OWNED_ROWS).map(
    ([table, where]) => `select '${table}' as tbl, to_jsonb(t)::text as row from "${table}" t where ${where}`,
  );
  const rows = await getSql().unsafe(`${parts.join('\nunion all\n')}\norder by 1, 2`, [user.viewer.userId]);
  const out: Snapshot = Object.fromEntries(Object.keys(OWNED_ROWS).map((table) => [table, [] as string[]]));
  for (const r of rows) out[r.tbl as string]?.push(r.row as string);
  for (const project of [user.course, user.research])
    out[`files of ${project.slug}`] = await fileHashes(filePath(project.id));
  return out;
}
