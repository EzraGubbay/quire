import {
  ANNOTATION_TYPES,
  ASSIGNMENT_STATUSES,
  type Chapter,
  type CompanionMark,
  DOCUMENT_KINDS,
  ENTITY_KINDS,
  FOLDER_SCOPES,
  type GradingMode,
  type GradingStatus,
  type IndexData,
  type IndexKind,
  LEMIDA_COMMAND_KINDS,
  LEMIDA_COMMAND_STATUSES,
  LEMIDA_FILE_STATUSES,
  LEMIDA_KINDS,
  LINK_KINDS,
  NOTE_STATUSES,
  PROJECT_KINDS,
  PROJECT_STATUSES,
  type PreQuestion,
  type ProjectMeta,
  QUESTION_STATUSES,
  type QuestionType,
  READING_STATUSES,
  RUN_STATUSES,
  SESSION_KINDS,
  SOURCE_TYPES,
  TEST_KINDS,
  TEST_RESULTS,
  TEST_STATUSES,
  type TestFormat,
  type Verdict,
} from '@quire/shared';
import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import type { RepairChoice, RepairOp } from '@/core/sessions/repair-ops';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

export const projectStatus = pgEnum('project_status', PROJECT_STATUSES);
export const projectKind = pgEnum('project_kind', PROJECT_KINDS);
export const documentKind = pgEnum('document_kind', DOCUMENT_KINDS);
export const readingStatus = pgEnum('reading_status', READING_STATUSES);
export const annotationType = pgEnum('annotation_type', ANNOTATION_TYPES);
export const entityKind = pgEnum('entity_kind', ENTITY_KINDS);
export const linkKind = pgEnum('link_kind', LINK_KINDS);
export const sourceType = pgEnum('source_type', SOURCE_TYPES);
export const runStatus = pgEnum('run_status', RUN_STATUSES);
export const folderScope = pgEnum('folder_scope', FOLDER_SCOPES);
export const noteStatus = pgEnum('note_status', NOTE_STATUSES);
export const sessionKind = pgEnum('session_kind', SESSION_KINDS);
export const assignmentStatus = pgEnum('assignment_status', ASSIGNMENT_STATUSES);
export const questionStatus = pgEnum('question_status', QUESTION_STATUSES);
export const testKind = pgEnum('test_kind', TEST_KINDS);
export const testStatus = pgEnum('test_status', TEST_STATUSES);
export const testResult = pgEnum('test_result', TEST_RESULTS);
export const lemidaKind = pgEnum('lemida_kind', LEMIDA_KINDS);
export const lemidaFileStatus = pgEnum('lemida_file_status', LEMIDA_FILE_STATUSES);
export const lemidaCommandKind = pgEnum('lemida_command_kind', LEMIDA_COMMAND_KINDS);
export const lemidaCommandStatus = pgEnum('lemida_command_status', LEMIDA_COMMAND_STATUSES);

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

/** A Quire account. `session_version` is bumped to sign the user out everywhere. */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    role: text('role').$type<'admin' | 'user'>().notNull().default('user'),
    displayName: text('display_name'),
    email: text('email'),
    avatarUrl: text('avatar_url'),
    sessionVersion: integer('session_version').notNull().default(0),
    disabledAt: timestamp('disabled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  },
  () => [check('users_role_ck', sql`"role" in ('admin', 'user')`)],
);

/**
 * A sign-in identity, keyed by provider and the provider's stable account id; login and email are for display.
 * The account id is null only on the bootstrap admin's row until the first sign-in binds it.
 */
export const userIdentities = pgTable(
  'user_identities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id'),
    /** Null for providers without a login handle (Google). */
    login: text('login'),
    email: text('email'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('user_identities_provider_account_uq').on(t.provider, t.providerAccountId),
    /** At most one unbound (bootstrap) identity per provider; Postgres lets many NULLs past the index above. */
    uniqueIndex('user_identities_unbound_uq').on(t.provider).where(sql`${t.providerAccountId} is null`),
    index('user_identities_user_idx').on(t.userId),
  ],
);

/** A workspace: a research project (kind research) or a university course (kind course). */
export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    status: projectStatus('status').notNull().default('active'),
    kind: projectKind('kind').notNull().default('research'),
    /** Course details (type, code, semester, links); {} for research projects. */
    meta: jsonb('meta').$type<Partial<ProjectMeta>>().notNull().default({}),
    /** Null until the owner backfill has run. */
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'restrict' }),
    ...timestamps,
  },
  (t) => [index('projects_owner_idx').on(t.ownerUserId)],
);

/** Folders for documents or notes (scope). Builtin rows (raw, synthesized, practice_exams) cannot be deleted. */
export const folders = pgTable(
  'folders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id'),
    name: text('name').notNull(),
    position: integer('position').notNull().default(0),
    scope: folderScope('scope').notNull().default('documents'),
    builtin: text('builtin'),
    ...timestamps,
  },
  (t) => [index('folders_project_idx').on(t.projectId, t.parentId)],
);

/** A lecture or recitation: an ordered session with attached decks and a raw note. */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: sessionKind('kind').notNull(),
    number: integer('number').notNull().default(1),
    title: text('title').notNull(),
    date: date('date', { mode: 'string' }),
    ...timestamps,
  },
  (t) => [uniqueIndex('sessions_project_kind_number_uq').on(t.projectId, t.kind, t.number)],
);

/**
 * A session's recording companion: the recording link, pre-questions (with the student's answers), the chapter
 * map, and the "?" marks taken while watching. One row per session, created by the first write. Times are whole
 * seconds from the start of the recording; chapters are half-open [start, end). `actor_login` is the last writer
 * (null for MCP key callers and the system). Per course, not global.
 */
export const sessionCompanions = pgTable(
  'session_companions',
  {
    sessionId: uuid('session_id')
      .primaryKey()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    recordingUrl: text('recording_url'),
    preQuestions: jsonb('pre_questions').$type<PreQuestion[]>().notNull().default(sql`'[]'::jsonb`),
    chapters: jsonb('chapters').$type<Chapter[]>().notNull().default(sql`'[]'::jsonb`),
    marks: jsonb('marks').$type<CompanionMark[]>().notNull().default(sql`'[]'::jsonb`),
    actorLogin: text('actor_login'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  () => [
    check(
      'session_companions_url_ck',
      sql`"recording_url" is null or ("recording_url" like 'https://%' and char_length("recording_url") <= 2048)`,
    ),
    check(
      'session_companions_lists_ck',
      sql`jsonb_typeof("pre_questions") = 'array' and jsonb_typeof("chapters") = 'array' and jsonb_typeof("marks") = 'array'`,
    ),
  ],
);

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    folderId: uuid('folder_id').references(() => folders.id, { onDelete: 'set null' }),
    kind: documentKind('kind').notNull(),
    title: text('title').notNull(),
    authors: text('authors').array().notNull().default([]),
    year: integer('year'),
    abstract: text('abstract').notNull().default(''),
    sourceUrl: text('source_url'),
    arxivId: text('arxiv_id'),
    doi: text('doi'),
    /** Path relative to FILES_DIR for PDFs. */
    filePath: text('file_path'),
    fileSize: integer('file_size'),
    pageCount: integer('page_count'),
    /** Body for Markdown documents. */
    markdownBody: text('markdown_body'),
    readingStatus: readingStatus('reading_status').notNull().default('unread'),
    lastPage: integer('last_page').notNull().default(1),
    progress: real('progress').notNull().default(0),
    tags: text('tags').array().notNull().default([]),
    /** Lecture or recitation this deck belongs to. */
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    /** The uploaded .pptx (relative to FILES_DIR) when file_path is its PDF rendering. */
    originalPath: text('original_path'),
    originalName: text('original_name'),
    /** sha256 of the source bytes (original file for decks, PDF otherwise); lazily backfilled, used to dedupe Lemida pulls. */
    contentHash: text('content_hash'),
    /** Why the deck has no PDF yet (conversion unavailable or failed). */
    conversionError: text('conversion_error'),
    /** For documents in the Practice Exams folder: { term?, solutionDocumentId? }. */
    examMeta: jsonb('exam_meta').$type<{ term?: string; solutionDocumentId?: string | null }>(),
    ...timestamps,
  },
  (t) => [
    index('documents_project_idx').on(t.projectId, t.folderId),
    index('documents_arxiv_idx').on(t.arxivId),
    index('documents_session_idx').on(t.sessionId),
  ],
);

export const documentPages = pgTable(
  'document_pages',
  {
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    pageNo: integer('page_no').notNull(),
    text: text('text').notNull(),
  },
  (t) => [uniqueIndex('document_pages_pk').on(t.documentId, t.pageNo)],
);

/**
 * Extractors that write `page_extractions` (TS union, no pgEnum: adding one is not a contract migration).
 * `upload` is not an extractor: it is the copy of `document_pages` as written at upload, kept while those rows
 * hold the v2 text, and never served as an extraction.
 */
export type PageExtractor = 'pdf-v1' | 'pdf-v2' | 'pptx-v1' | 'upload';
/** `page_extractions.flags`: what the page holds beyond its text, plus the slide title when the extractor knows it. */
export interface PageExtractionFlags {
  math: boolean;
  picture: boolean;
  chart: boolean;
  smartArt: boolean;
  table: boolean;
  title?: string;
}

/**
 * Versioned per-page text from the extraction v2 pipeline, kept apart from `document_pages` so search,
 * embeddings and chat are untouched until an explicit flip. One row per (document, extractor, extractor
 * version, PDF page); a write replaces its whole (document, extractor, version) set. `source_hash` is the
 * sha256 of the bytes the extractor read, to spot a stale extraction.
 */
export const pageExtractions = pgTable(
  'page_extractions',
  {
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    extractor: text('extractor').$type<PageExtractor>().notNull(),
    version: integer('version').notNull(),
    pageNo: integer('page_no').notNull(),
    text: text('text').notNull(),
    flags: jsonb('flags').$type<PageExtractionFlags>().notNull().default(sql`'{}'::jsonb`),
    sourceHash: text('source_hash'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'page_extractions_pk', columns: [t.documentId, t.extractor, t.version, t.pageNo] }),
  ],
);
export type PageExtractionRow = typeof pageExtractions.$inferSelect;
export type NewPageExtractionRow = typeof pageExtractions.$inferInsert;

export const annotations = pgTable(
  'annotations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id').references(() => documents.id, { onDelete: 'cascade' }),
    type: annotationType('type').notNull().default('note'),
    body: text('body').notNull().default(''),
    /** The selected passage; empty for general annotations. */
    quote: text('quote').notNull().default(''),
    /** Anchor JSON (see @quire/shared anchorSchema); null for general annotations. */
    anchor: jsonb('anchor'),
    pageNo: integer('page_no'),
    orphaned: boolean('orphaned').notNull().default(false),
    ...timestamps,
  },
  (t) => [
    index('annotations_document_idx').on(t.documentId),
    index('annotations_project_idx').on(t.projectId),
  ],
);

export const notes = pgTable(
  'notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** Unique within the project; what [[wiki links]] resolve against (case-insensitive). */
    title: text('title').notNull(),
    slug: text('slug').notNull(),
    body: text('body').notNull().default(''),
    tags: text('tags').array().notNull().default([]),
    folderId: uuid('folder_id').references(() => folders.id, { onDelete: 'set null' }),
    /** The lecture or recitation a raw note was taken in. */
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    /** generating while the model writes a synthesized note; failed keeps the error for Retry. */
    status: noteStatus('status').notNull().default('ready'),
    error: text('error'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('notes_project_slug').on(t.projectId, t.slug),
    index('notes_project_idx').on(t.projectId),
    index('notes_folder_idx').on(t.folderId),
  ],
);

/** Every edge in the project graph: wiki links, mentions, containment, AI suggestions. */
export const links = pgTable(
  'links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    fromKind: entityKind('from_kind').notNull(),
    fromId: uuid('from_id').notNull(),
    toKind: entityKind('to_kind').notNull(),
    toId: uuid('to_id').notNull(),
    kind: linkKind('kind').notNull().default('wiki'),
    /** For wiki links that do not resolve to an entity yet: the raw target name. */
    unresolved: text('unresolved'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('links_from_idx').on(t.projectId, t.fromKind, t.fromId),
    index('links_to_idx').on(t.projectId, t.toKind, t.toId),
    uniqueIndex('links_unique').on(t.fromKind, t.fromId, t.toKind, t.toId, t.kind),
  ],
);

export const sources = pgTable(
  'sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    type: sourceType('type').notNull().default('web'),
    url: text('url'),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    tags: text('tags').array().notNull().default([]),
    /** Page text captured at add time, for search and AI retrieval. */
    snapshotText: text('snapshot_text'),
    snapshotAt: timestamp('snapshot_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index('sources_project_idx').on(t.projectId)],
);

export const experiments = pgTable(
  'experiments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    ...timestamps,
  },
  (t) => [uniqueIndex('experiments_project_name').on(t.projectId, t.name)],
);

export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    experimentId: uuid('experiment_id')
      .notNull()
      .references(() => experiments.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    status: runStatus('status').notNull().default('queued'),
    params: jsonb('params').notNull().default({}),
    /** Latest value per metric key, kept in sync with run_metrics for cheap listing. */
    summary: jsonb('summary').notNull().default({}),
    notes: text('notes').notNull().default(''),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index('runs_experiment_idx').on(t.experimentId)],
);

export const runMetrics = pgTable(
  'run_metrics',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    step: integer('step').notNull().default(0),
    value: real('value').notNull(),
    ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('run_metrics_run_key_idx').on(t.runId, t.key, t.step)],
);

export const runLogs = pgTable(
  'run_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    level: text('level').notNull().default('info'),
    message: text('message').notNull(),
    ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('run_logs_run_idx').on(t.runId, t.ts)],
);

export const runArtifacts = pgTable(
  'run_artifacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    filePath: text('file_path').notNull(),
    size: integer('size').notNull().default(0),
    contentType: text('content_type').notNull().default('application/octet-stream'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('run_artifacts_run_idx').on(t.runId)],
);

export const observations = pgTable(
  'observations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    ...timestamps,
  },
  (t) => [index('observations_run_idx').on(t.runId)],
);

/** Text chunks with embeddings for retrieval. owner_kind/owner_id point at the document, note, annotation, or source. */
export const embeddings = pgTable(
  'embeddings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    ownerKind: entityKind('owner_kind').notNull(),
    ownerId: uuid('owner_id').notNull(),
    chunkNo: integer('chunk_no').notNull().default(0),
    /** Page number for document chunks, when known. */
    pageNo: integer('page_no'),
    text: text('text').notNull(),
    embedding: vector('embedding', { dimensions: 1536 }).notNull(),
    model: text('model').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('embeddings_owner_idx').on(t.projectId, t.ownerKind, t.ownerId),
    index('embeddings_vec_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
  ],
);

export const chatThreads = pgTable(
  'chat_threads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text('title').notNull().default('New chat'),
    /** Optional scope: restrict retrieval to one document. */
    documentId: uuid('document_id').references(() => documents.id, { onDelete: 'set null' }),
    /** default | tutor-hint | tutor-full (homework question chats). */
    mode: text('mode').notNull().default('default'),
    assignmentQuestionId: uuid('assignment_question_id'),
    ...timestamps,
  },
  (t) => [index('chat_threads_project_idx').on(t.projectId, t.updatedAt)],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => chatThreads.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    content: text('content').notNull(),
    /** [{n, kind, id, title, href, pageNo}] for the [n] markers in content. */
    citations: jsonb('citations').notNull().default([]),
    model: text('model'),
    /** True when a provider/model other than the configured one answered (Claude→OpenAI failover, or heavy→light). */
    fallback: boolean('fallback').notNull().default(false),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    costUsd: real('cost_usd'),
    error: text('error'),
    /** Why a failed turn failed (open set: budget, quota, rate_limit, auth, other). Null on success and on rows that failed before this was recorded. */
    errorKind: text('error_kind'),
    /** Whether re-asking the same question unchanged may succeed, decided when the turn failed. Null as for errorKind. */
    errorRetryable: boolean('error_retryable'),
    /**
     * The Idempotency-Key of the turn this row belongs to (the question and its answer rows). Null for unkeyed turns.
     * Uniqueness per thread among questions is enforced by a per-(thread, key) advisory lock in
     * core/chat/idempotency.ts, not by the index, which only makes the lookup cheap.
     */
    clientKey: text('client_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('chat_messages_thread_idx').on(t.threadId, t.createdAt),
    index('chat_messages_thread_client_key_idx')
      .on(t.threadId, t.clientKey)
      .where(sql`${t.clientKey} IS NOT NULL AND ${t.role} = 'user'`),
  ],
);

/** Every model call, for the monthly cap and the spend view. */
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    /** Whose spend this is. Null for rows written before accounts existed, and after account deletion. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    provider: text('provider'),
    /** No FK: the ledger outlives the credential. */
    credentialId: uuid('credential_id'),
    task: text('task').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    cachedTokens: integer('cached_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    costUsd: real('cost_usd').notNull().default(0),
    ok: boolean('ok').notNull().default(true),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('ai_usage_created_idx').on(t.createdAt),
    index('ai_usage_user_created_idx').on(t.userId, t.createdAt),
  ],
);

/** Client-side debug log (debug mode only): errors, console warnings, viewer events, heartbeats. */
export const clientLogs = pgTable(
  'client_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    /** One id per page load, so a crash can be traced to its last entries. */
    session: text('session').notNull(),
    level: text('level').notNull().default('info'),
    source: text('source').notNull().default('app'),
    message: text('message').notNull(),
    data: jsonb('data'),
    url: text('url'),
    userAgent: text('user_agent'),
    platform: text('platform'),
    /** Client clock, so ordering survives batching. */
    clientTs: timestamp('client_ts', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('client_logs_created_idx').on(t.createdAt),
    index('client_logs_session_idx').on(t.session, t.clientTs),
  ],
);

/** TeX macros: rows with a null project are global; project rows override by name. */
export const macros = pgTable(
  'macros',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    /** Whose macro this is; matters for global rows, which have no project. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Definition body as in \newcommand{\name}[n]{definition}. */
    definition: text('definition').notNull(),
    arity: integer('arity').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('macros_project_idx').on(t.projectId)],
);

/** Single-row app settings. */
export const settings = pgTable('settings', {
  id: integer('id').primaryKey().default(1),
  data: jsonb('data').notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Homework: tracked and stored here, solved elsewhere. */
export const assignments = pgTable(
  'assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    number: integer('number').notNull().default(1),
    title: text('title').notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }),
    status: assignmentStatus('status').notNull().default('not_started'),
    /** The problem sheet (annotatable) and the returned, graded PDF. */
    sheetDocumentId: uuid('sheet_document_id').references(() => documents.id, { onDelete: 'set null' }),
    returnedDocumentId: uuid('returned_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    repoUrl: text('repo_url'),
    score: real('score'),
    maxScore: real('max_score'),
    /** "What I lost points on": feeds test generation. */
    lostPoints: text('lost_points').notNull().default(''),
    notes: text('notes').notNull().default(''),
    ...timestamps,
  },
  (t) => [index('assignments_project_idx').on(t.projectId, t.dueAt)],
);

export const assignmentQuestions = pgTable(
  'assignment_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assignmentId: uuid('assignment_id')
      .notNull()
      .references(() => assignments.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    status: questionStatus('status').notNull().default('todo'),
    /** Working notes (Markdown + math). */
    notes: text('notes').notNull().default(''),
    position: integer('position').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('assignment_questions_idx').on(t.assignmentId, t.position)],
);

/** Submitted files, stored under FILES_DIR/<project>/assignments/<assignment>/. */
export const assignmentFiles = pgTable(
  'assignment_files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assignmentId: uuid('assignment_id')
      .notNull()
      .references(() => assignments.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    filePath: text('file_path').notNull(),
    size: integer('size').notNull().default(0),
    contentType: text('content_type').notNull().default('application/octet-stream'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('assignment_files_idx').on(t.assignmentId)],
);

/** Generated self-tests: weekly (recall, chosen sessions) and tri-weekly (exam style, everything so far). */
export const tests = pgTable(
  'tests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: testKind('kind').notNull(),
    status: testStatus('status').notNull().default('generating'),
    title: text('title').notNull(),
    /** Sessions a weekly test covers; empty for tri-weekly. */
    sessionIds: uuid('session_ids').array().notNull().default([]),
    /** Relative to FILES_DIR; null when no PDF renderer was available (print view instead). */
    pdfPath: text('pdf_path'),
    model: text('model'),
    error: text('error'),
    /** 'paper' (weekly/tri-weekly, answered on paper) or 'quick' (answered in the app). Not a test_kind value. */
    format: text('format').$type<TestFormat>().notNull().default('paper'),
    /** Quick tests only: copied from the course when the test is created ('in-app' | 'chat'); null for paper. */
    gradingMode: text('grading_mode').$type<GradingMode>(),
    markedAt: timestamp('marked_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index('tests_project_idx').on(t.projectId, t.createdAt)],
);

export const testQuestions = pgTable(
  'test_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    testId: uuid('test_id')
      .notNull()
      .references(() => tests.id, { onDelete: 'cascade' }),
    n: integer('n').notNull(),
    body: text('body').notNull(),
    modelAnswer: text('model_answer').notNull().default(''),
    /** The concept the question checks; failed concepts feed the next weekly test. */
    concept: text('concept').notNull().default(''),
    points: real('points').notNull().default(1),
    result: testResult('result'),
    /** Quick tests only: 'recall' | 'classify'; null for paper questions. */
    type: text('type').$type<QuestionType>(),
    /** Classify choice set (display labels, in order); null when the question has no choices. */
    choices: jsonb('choices').$type<string[]>(),
  },
  (t) => [index('test_questions_idx').on(t.testId, t.n)],
);

/** AI-picked note sections and slides to revisit after a failed or partial question. */
export const rereadItems = pgTable(
  'reread_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    testId: uuid('test_id')
      .notNull()
      .references(() => tests.id, { onDelete: 'cascade' }),
    testQuestionId: uuid('test_question_id').references(() => testQuestions.id, { onDelete: 'cascade' }),
    targetKind: entityKind('target_kind').notNull(),
    targetId: uuid('target_id').notNull(),
    /** Heading slug for notes, page number for documents. */
    anchor: text('anchor'),
    title: text('title').notNull().default(''),
    reason: text('reason').notNull().default(''),
    done: boolean('done').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('reread_items_idx').on(t.testId)],
);

/**
 * One submission per quick test. `submitted_at` is null while the student is still answering
 * (autosave writes test_answers against the draft row); a set `submitted_at` freezes the answers.
 * `actor_login` is who submitted (null for the system); per-user, not a global setting.
 */
export const testSubmissions = pgTable(
  'test_submissions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    testId: uuid('test_id')
      .notNull()
      .references(() => tests.id, { onDelete: 'cascade' }),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    actorLogin: text('actor_login'),
    gradingStatus: text('grading_status').$type<GradingStatus>().notNull().default('draft'),
    overall: text('overall'),
    error: text('error'),
    gradedAt: timestamp('graded_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('test_submissions_test_uq').on(t.testId),
    check(
      'test_submissions_status_ck',
      sql`"grading_status" in ('draft', 'queued', 'grading', 'done', 'failed', 'chat')`,
    ),
  ],
);

/** One answer per question of a submission; the grading fields are filled when the submission is graded. */
export const testAnswers = pgTable(
  'test_answers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    submissionId: uuid('submission_id')
      .notNull()
      .references(() => testSubmissions.id, { onDelete: 'cascade' }),
    questionId: uuid('question_id')
      .notNull()
      .references(() => testQuestions.id, { onDelete: 'cascade' }),
    answer: text('answer').notNull().default(''),
    choice: text('choice'),
    verdict: text('verdict').$type<Verdict>(),
    score: smallint('score'),
    comment: text('comment'),
    fix: text('fix'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('test_answers_submission_question_uq').on(t.submissionId, t.questionId),
    index('test_answers_question_idx').on(t.questionId),
    check(
      'test_answers_verdict_ck',
      sql`"verdict" is null or "verdict" in ('correct', 'partial', 'incorrect')`,
    ),
    check('test_answers_score_ck', sql`"score" is null or "score" between 0 and 5`),
  ],
);

/** A Quire course linked to one Lemida (Moodle) course, with its per-course sync state. */
export const lemidaCourses = pgTable(
  'lemida_courses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** The Lemida course-view URL the user mapped. */
    lemidaUrl: text('lemida_url').notNull(),
    /** Parsed `id=` from the course URL, when present. */
    lemidaCourseId: text('lemida_course_id'),
    label: text('label').notNull().default(''),
    enabled: boolean('enabled').notNull().default(true),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('lemida_courses_project_idx').on(t.projectId),
    uniqueIndex('lemida_courses_project_url_idx').on(t.projectId, t.lemidaUrl),
  ],
);

/**
 * Every file the agent handed to Quire: provenance for dedupe, the review queue (needs_review rows),
 * and the Phase-2 training log (the deterministic rule + confidence, and any manual correction).
 */
export const lemidaFiles = pgTable(
  'lemida_files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    lemidaCourseId: uuid('lemida_course_id').references(() => lemidaCourses.id, { onDelete: 'set null' }),
    sourceUrl: text('source_url').notNull().default(''),
    fileName: text('file_name').notNull(),
    sha256: text('sha256').notNull(),
    contentType: text('content_type').notNull().default('application/octet-stream'),
    size: integer('size').notNull().default(0),
    /** Moodle section heading the resource sat under, when known. */
    sectionTitle: text('section_title').notNull().default(''),
    /** Moodle module type the resource came from (mod_resource, mod_folder, mod_assign, …). */
    moduleType: text('module_type').notNull().default(''),
    detectedKind: lemidaKind('detected_kind').notNull().default('unknown'),
    confidence: real('confidence').notNull().default(0),
    /** Which deterministic rule fired (for Phase-2 analysis). */
    rule: text('rule').notNull().default(''),
    placement: jsonb('placement')
      .$type<{ documentId?: string; sessionId?: string; assignmentId?: string }>()
      .notNull()
      .default({}),
    status: lemidaFileStatus('status').notNull().default('needs_review'),
    /** Set when the user re-files a row from the review queue; the Phase-2 label. */
    correctedKind: lemidaKind('corrected_kind'),
    error: text('error'),
    ...timestamps,
  },
  (t) => [
    index('lemida_files_project_idx').on(t.projectId, t.status),
    uniqueIndex('lemida_files_project_sha_idx').on(t.projectId, t.sha256),
  ],
);

/** The command/status channel the Quire panel and the Mac agent talk over (agent polls for pending). */
export const lemidaCommands = pgTable(
  'lemida_commands',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    kind: lemidaCommandKind('kind').notNull(),
    status: lemidaCommandStatus('status').notNull().default('pending'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb('result').$type<Record<string, unknown>>().notNull().default({}),
    /** Lease heartbeat from an engine that claimed with ?lease=1; NULL for legacy claimers (installed app, CLI agent). */
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index('lemida_commands_status_idx').on(t.status, t.createdAt)],
);

/**
 * A node in a project's hand-built mind map (one forest per project). The forest is encoded with a nullable
 * self-referential `parent_id` (null → a root); deleting a node cascades to its whole subtree. This is the user's
 * own evolving mental model — deliberately separate from the auto-generated notes graph, and its `note` is plain
 * Markdown with NO [[wikilinks]].
 */
export const mindMapNodes = pgTable(
  'mind_map_nodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** Null for a root; otherwise the parent node. Deleting a parent removes its subtree. */
    parentId: uuid('parent_id').references((): AnyPgColumn => mindMapNodes.id, { onDelete: 'cascade' }),
    label: text('label').notNull().default(''),
    /** The node's hidden Markdown note (revealed on click); may be empty. No wikilinks. */
    note: text('note').notNull().default(''),
    /** User-dragged position; null → use the computed auto-layout position. */
    x: real('x'),
    y: real('y'),
    /** Order among siblings. */
    sortOrder: integer('sort_order').notNull().default(0),
    collapsed: boolean('collapsed').notNull().default(false),
    ...timestamps,
  },
  (t) => [
    index('mind_map_nodes_project_idx').on(t.projectId),
    index('mind_map_nodes_parent_idx').on(t.parentId),
  ],
);

/**
 * A course index: structured, exam-shaped data (tree, relations, graph, cards or matrix) shown in the course's
 * Indexes tab. `key` is unique per course; `data` is validated by the kind's schema in @quire/shared before every
 * write. `draft` is true until the student accepts or edits it; every write bumps `revision` (the put guard).
 * `actor_login` is who last wrote it (null for MCP key callers and the system); per-row, not a global setting.
 */
export const courseIndexes = pgTable(
  'course_indexes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    kind: text('kind').$type<IndexKind>().notNull(),
    title: text('title').notNull(),
    data: jsonb('data').$type<IndexData>().notNull(),
    draft: boolean('draft').notNull().default(true),
    revision: integer('revision').notNull().default(1),
    actorLogin: text('actor_login'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('course_indexes_project_key_uq').on(t.projectId, t.key),
    check('course_indexes_kind_ck', sql`"kind" in ('tree', 'relations', 'graph', 'cards', 'matrix')`),
    check('course_indexes_key_ck', sql`"key" ~ '^[a-z0-9][a-z0-9-]{0,63}$'`),
    check('course_indexes_title_ck', sql`char_length("title") between 1 and 200`),
    check('course_indexes_revision_ck', sql`"revision" >= 1`),
    check('course_indexes_data_ck', sql`jsonb_typeof("data") = 'object'`),
  ],
);
export type CourseIndexRow = typeof courseIndexes.$inferSelect;

export const projectRelations = relations(projects, ({ many }) => ({
  folders: many(folders),
  documents: many(documents),
}));
export const folderRelations = relations(folders, ({ one, many }) => ({
  project: one(projects, { fields: [folders.projectId], references: [projects.id] }),
  documents: many(documents),
}));
export const documentRelations = relations(documents, ({ one, many }) => ({
  project: one(projects, { fields: [documents.projectId], references: [projects.id] }),
  folder: one(folders, { fields: [documents.folderId], references: [folders.id] }),
  pages: many(documentPages),
  annotations: many(annotations),
}));
export const documentPageRelations = relations(documentPages, ({ one }) => ({
  document: one(documents, { fields: [documentPages.documentId], references: [documents.id] }),
}));
export const annotationRelations = relations(annotations, ({ one }) => ({
  document: one(documents, { fields: [annotations.documentId], references: [documents.id] }),
}));

export type Project = typeof projects.$inferSelect;
export type NewProject = typeof projects.$inferInsert;
export type Folder = typeof folders.$inferSelect;
export type Document = typeof documents.$inferSelect;
export type NewDocument = typeof documents.$inferInsert;
export type DocumentPage = typeof documentPages.$inferSelect;
export type Annotation = typeof annotations.$inferSelect;
export type Note = typeof notes.$inferSelect;
export type Link = typeof links.$inferSelect;
export type Macro = typeof macros.$inferSelect;
export type Source = typeof sources.$inferSelect;
export type Experiment = typeof experiments.$inferSelect;
export type Run = typeof runs.$inferSelect;
export type RunMetric = typeof runMetrics.$inferSelect;
export type RunLog = typeof runLogs.$inferSelect;
export type RunArtifact = typeof runArtifacts.$inferSelect;
export type Observation = typeof observations.$inferSelect;
export type Embedding = typeof embeddings.$inferSelect;
export type ChatThread = typeof chatThreads.$inferSelect;
export type ChatMessage = typeof chatMessages.$inferSelect;
export type AiUsage = typeof aiUsage.$inferSelect;
export type ClientLog = typeof clientLogs.$inferSelect;
export type NewAnnotation = typeof annotations.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type SessionCompanion = typeof sessionCompanions.$inferSelect;
export type Assignment = typeof assignments.$inferSelect;
export type AssignmentQuestion = typeof assignmentQuestions.$inferSelect;
export type AssignmentFile = typeof assignmentFiles.$inferSelect;
export type Test = typeof tests.$inferSelect;
export type TestQuestion = typeof testQuestions.$inferSelect;
export type RereadItem = typeof rereadItems.$inferSelect;
export type TestSubmission = typeof testSubmissions.$inferSelect;
export type TestAnswer = typeof testAnswers.$inferSelect;
export type LemidaCourse = typeof lemidaCourses.$inferSelect;
export type NewLemidaCourse = typeof lemidaCourses.$inferInsert;
export type LemidaFile = typeof lemidaFiles.$inferSelect;
export type NewLemidaFile = typeof lemidaFiles.$inferInsert;
export type LemidaCommand = typeof lemidaCommands.$inferSelect;
export type MindMapNode = typeof mindMapNodes.$inferSelect;
export type NewMindMapNode = typeof mindMapNodes.$inferInsert;
export type NewLemidaCommand = typeof lemidaCommands.$inferInsert;

/** Per-device mobile API tokens (`/api/mobile/v1`). Only the SHA-256 of the token is stored, never the token. */
export const mobileTokens = pgTable('mobile_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerLogin: text('owner_login').notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  deviceName: text('device_name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
});

/** Short-lived single-use pairing codes minted from the web session; stored hashed. */
export const mobilePairingCodes = pgTable('mobile_pairing_codes', {
  codeHash: text('code_hash').primaryKey(),
  ownerLogin: text('owner_login').notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
});

/**
 * Mobile upload jobs (QMOB-E1-S8). One row per accepted `POST /courses/{course}/uploads`; the unique index on
 * (owner, course, idempotency key) makes a retried POST converge on the same job. `data` holds the raw PDF
 * until the background task has ingested it, then is cleared.
 */
export const mobileUploadJobs = pgTable(
  'mobile_upload_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerLogin: text('owner_login').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    courseId: uuid('course_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key').notNull(),
    /** queued | processing | done | failed */
    status: text('status').notNull().default('queued'),
    data: bytea('data'),
    /** document | note: what the upload becomes. Pre-1.2 rows are PDF documents. */
    target: text('target').notNull().default('document'),
    /** application/pdf | text/markdown: how to read `data`. */
    contentType: text('content_type').notNull().default('application/pdf'),
    /** Original file name as sent by the client (`?name=`); null for pre-1.2 rows. */
    fileName: text('file_name'),
    /** Set when a document (PDF or Markdown) job is done. */
    fileId: uuid('file_id').references(() => documents.id, { onDelete: 'set null' }),
    /** Set when a note job is done. */
    noteId: uuid('note_id').references(() => notes.id, { onDelete: 'set null' }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('mobile_upload_jobs_owner_course_key_uq').on(t.ownerLogin, t.courseId, t.idempotencyKey),
  ],
);
export type MobileUploadJob = typeof mobileUploadJobs.$inferSelect;

/**
 * Push registrations (QMOB-E8-S2a, ADR 0003 §3.2): one per paired device. `fcm_token` is a device secret: it is
 * never returned by the API or logged. Revoking the device token deletes the row (`dbStore.revoke`), and the
 * device's pending outbox rows cascade with it.
 */
export const mobilePushRegistrations = pgTable('mobile_push_registrations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tokenId: uuid('token_id')
    .notNull()
    .unique()
    .references(() => mobileTokens.id, { onDelete: 'cascade' }),
  fcmToken: text('fcm_token').notNull().unique(),
  /** 'android' */
  platform: text('platform').notNull(),
  appVersion: text('app_version'),
  categories: text('categories').array().notNull().default(sql`'{}'::text[]`),
  ...timestamps,
  lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
  /** Last non-retryable error code (an enum, never a raw message). */
  lastError: text('last_error'),
});
export type MobilePushRegistration = typeof mobilePushRegistrations.$inferSelect;

/**
 * Push outbox (ADR 0003 §1, §3.2): one row per (event, registration). The dispatcher freezes due rows into a batch
 * by stamping `batch_id`, which is also the message's `eventId`; rows are marked sent/dead by batch, never by group.
 */
export const mobilePushOutbox = pgTable(
  'mobile_push_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    registrationId: uuid('registration_id')
      .notNull()
      .references(() => mobilePushRegistrations.id, { onDelete: 'cascade' }),
    /** 'files.added' | 'homework.due' | 'note.synthesized' | 'push.test' */
    type: text('type').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    /** 'files:{courseId}' for coalesced events; null otherwise. */
    groupKey: text('group_key'),
    batchId: uuid('batch_id'),
    /** The FCM data map (string values); eventId/count/fileId are set per batch at send time. */
    data: jsonb('data').$type<Record<string, string>>().notNull(),
    /** 'HIGH' | 'NORMAL' */
    priority: text('priority').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    notBefore: timestamp('not_before', { withTimezone: true }).notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    deadAt: timestamp('dead_at', { withTimezone: true }),
    /** Enum code ('expired', 'UNAVAILABLE', ...), never a raw message. */
    lastError: text('last_error'),
  },
  (t) => [
    uniqueIndex('mobile_push_outbox_registration_dedupe_uq').on(t.registrationId, t.dedupeKey),
    index('mobile_push_outbox_due_idx')
      .on(t.notBefore)
      .where(sql`${t.sentAt} IS NULL AND ${t.deadAt} IS NULL`),
    index('mobile_push_outbox_batch_idx').on(t.batchId),
  ],
);
export type MobilePushOutboxRow = typeof mobilePushOutbox.$inferSelect;

export type JobStatus = 'queued' | 'running' | 'failed' | 'done' | 'dead';

/**
 * Durable background jobs (ADR 0001, decision 6): long or resumable work only (extraction, backfills, pruning);
 * short work stays on after(). The in-process worker (core/jobs/worker.ts) claims one due row at a time with
 * FOR UPDATE SKIP LOCKED and holds it with a lease (`lease_until`, fenced by `locked_by`); an expired lease is
 * re-claimable. `dedupe_key` is unique per `type` among live (queued/running/failed) rows only.
 */
export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type').notNull(),
    dedupeKey: text('dedupe_key'),
    payload: jsonb('payload').$type<unknown>().notNull().default({}),
    /** Who the job runs for; null for system jobs. Set null on user deletion, so a running job survives it. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    status: text('status').$type<JobStatus>().notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    runAfter: timestamp('run_after', { withTimezone: true }).notNull().defaultNow(),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    lockedBy: text('locked_by'),
    lastError: text('last_error'),
    ...timestamps,
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('jobs_dedupe_live_uq')
      .on(t.type, t.dedupeKey)
      .where(sql`${t.status} in ('queued', 'running', 'failed')`),
    index('jobs_claim_idx').on(t.status, t.runAfter),
    index('jobs_user_idx').on(t.userId),
  ],
);
export type Job = typeof jobs.$inferSelect;

/**
 * Session repairs applied from the Session check panel (S4.4). `ops` are the forward operations as applied
 * (real ids), `inverse` the operations that undo them, in execution order. Undo is newest-first per project.
 * `actor_login` is who applied it (null for the system); it is per-user accounting, not a global setting.
 */
export const sessionRepairs = pgTable(
  'session_repairs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    anomalyId: text('anomaly_id').notNull(),
    choice: jsonb('choice').$type<RepairChoice>().notNull(),
    ops: jsonb('ops').$type<RepairOp[]>().notNull(),
    inverse: jsonb('inverse').$type<RepairOp[]>().notNull(),
    actorLogin: text('actor_login'),
    appliedAt: timestamp('applied_at', { withTimezone: true }).notNull().defaultNow(),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
    /** Who undid it (null while applied, and for the system). */
    undoneBy: text('undone_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('session_repairs_project_idx').on(t.projectId, t.appliedAt)],
);
export type SessionRepair = typeof sessionRepairs.$inferSelect;

/**
 * Course-scope change feed (S8.3). Rows are written by Postgres triggers (`change_log_capture`), so every
 * writer is caught, including legacy paths. The triggers are deferred constraint triggers: they run at commit
 * and take an advisory lock right before the INSERT, so ids become visible in commit order and a reader
 * holding `id > since` never skips a row. `project_id` has no FK on purpose: a deleted course keeps its
 * `delete` row. `course_slug` is stored at write time for the same reason. Rows are hints (clients refetch
 * the named resource) and duplicates are allowed. Pruned daily after 30 days. Research projects never appear.
 */
export const changeLog = pgTable(
  'change_log',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    projectId: uuid('project_id').notNull(),
    courseSlug: text('course_slug').notNull(),
    entity: text('entity').notNull(),
    entityId: uuid('entity_id').notNull(),
    op: text('op').$type<'upsert' | 'delete'>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('change_log_created_idx').on(t.createdAt)],
);
export type ChangeLogRow = typeof changeLog.$inferSelect;

/** Per-user settings, one JSON document per user. System-wide settings stay in `settings`. */
export const userSettings = pgTable('user_settings', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Dynamically registered OAuth clients (MCP connectors). System-wide: `created_by_user_id` is for audit only. */
export const oauthClients = pgTable('oauth_clients', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  redirectUris: text('redirect_uris').array().notNull(),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Single-use OAuth authorization codes (PKCE), stored hashed. */
export const oauthCodes = pgTable('oauth_codes', {
  codeHash: text('code_hash').primaryKey(),
  clientId: uuid('client_id')
    .notNull()
    .references(() => oauthClients.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  resource: text('resource').notNull(),
  scope: text('scope').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
});

/**
 * Per-user API keys and OAuth tokens. Only the SHA-256 of the token is stored. A key has one scope;
 * `project_ids` null means all of the user's projects.
 */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').$type<'key' | 'oauth'>().notNull().default('key'),
    /** The first characters of the token, for display. */
    prefix: text('prefix').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    scope: text('scope').$type<'course-mcp' | 'research-mcp' | 'api' | 'lemida'>().notNull(),
    projectIds: uuid('project_ids').array(),
    oauthClientId: uuid('oauth_client_id').references(() => oauthClients.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    index('api_keys_user_idx').on(t.userId),
    check('api_keys_kind_ck', sql`"kind" in ('key', 'oauth')`),
    check('api_keys_scope_ck', sql`"scope" in ('course-mcp', 'research-mcp', 'api', 'lemida')`),
  ],
);

/**
 * A user's AI provider credential, envelope-encrypted: `ciphertext` under a per-row data key, itself wrapped
 * by the key-encryption key `kek_id`. An `env` credential stores only the variable name. The secret is never
 * returned to a client; `last4` is for display.
 */
export const aiCredentials = pgTable(
  'ai_credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    label: text('label').notNull(),
    authKind: text('auth_kind').$type<'api_key' | 'oauth' | 'subscription_token' | 'env'>().notNull(),
    baseUrl: text('base_url'),
    ciphertext: bytea('ciphertext'),
    nonce: bytea('nonce'),
    wrappedDek: bytea('wrapped_dek'),
    dekNonce: bytea('dek_nonce'),
    kekId: text('kek_id'),
    envVar: text('env_var'),
    last4: text('last4'),
    fingerprint: text('fingerprint'),
    status: text('status').notNull().default('unverified'),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    lastError: text('last_error'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('ai_credentials_user_provider_label_uq').on(t.userId, t.provider, t.label),
    check(
      'ai_credentials_auth_kind_ck',
      sql`"auth_kind" in ('api_key', 'oauth', 'subscription_token', 'env')`,
    ),
  ],
);

/** A user's Drive inbox folder. `verified_at` is set once the user has proved the folder is theirs. */
export const driveInboxes = pgTable('drive_inboxes', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  folderId: text('folder_id').notNull().unique(),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Account export jobs and their one-time download links (token stored hashed). */
export const accountExports = pgTable(
  'account_exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('queued'),
    /** Relative to FILES_DIR; set when the zip is built. */
    path: text('path'),
    tokenHash: text('token_hash').unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('account_exports_user_idx').on(t.userId)],
);

/** Security-relevant actions. `actor_user_id` is null for the system and after account deletion. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('audit_log_created_idx').on(t.createdAt), index('audit_log_actor_idx').on(t.actorUserId)],
);
