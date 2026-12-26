// Single source of truth for the mobile API (`/api/mobile/v1`) wire types. The OpenAPI document at
// docs/api/mobile-v1.openapi.yaml is the written contract; schema.test.ts parses every example in it with
// these schemas so spec and code cannot drift. Pure zod — safe to import from anywhere (no server/db).
import { z } from 'zod';
import { PUSH_CATEGORIES } from './push/events';

/** Semver of the v1 contract. Additive-only within v1; breaking changes ship as /v2. */
export const API_VERSION = '1.12.0';

// ── Error envelope ──────────────────────────────────────────────────────────────────────────────────

export const ERROR_CODES = [
  'unauthorized',
  'not_found',
  'invalid_request',
  'rate_limited',
  'ai_unavailable',
  'internal',
  'push_unavailable',
] as const;
export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** The body of an error: the envelope's `error` object, and the base of a persisted message failure. */
export const ErrorBody = z.object({ code: ErrorCode, message: z.string(), retryable: z.boolean() });
export type ErrorBody = z.infer<typeof ErrorBody>;

export const ErrorEnvelope = z.object({ error: ErrorBody });
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;

/** Default HTTP status for each error code (handlers may override). */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  unauthorized: 401,
  not_found: 404,
  invalid_request: 400,
  rate_limited: 429,
  ai_unavailable: 503,
  internal: 500,
  push_unavailable: 503,
};

/**
 * Default `retryable` for each error code: whether the same request, unchanged, may succeed later. Clients decide
 * whether to offer Retry from the `retryable` field, never from `code` or `kind`. A stream `error` event decides
 * per failure instead (see `errorRetryable` in lib/chat-stream.ts).
 */
export const ERROR_RETRYABLE: Record<ErrorCode, boolean> = {
  unauthorized: false, // needs re-pairing or signing in
  not_found: false,
  invalid_request: false,
  rate_limited: true,
  ai_unavailable: false, // AI is not configured, or the provider account refuses (quota, auth)
  internal: true,
  push_unavailable: false, // push is not set up on this server
};

// ── Shared primitives ───────────────────────────────────────────────────────────────────────────────

const Iso = z.iso.datetime();
const Id = z.string().min(1);

export const FileType = z.enum(['lecture', 'recitation', 'homework', 'exam', 'book', 'paper', 'other']);
export type FileType = z.infer<typeof FileType>;
export const FileFormat = z.enum(['pdf', 'original', 'markdown']);
export type FileFormat = z.infer<typeof FileFormat>;
export const SessionKind = z.enum(['lecture', 'recitation']);

// ── Auth ────────────────────────────────────────────────────────────────────────────────────────────

export const PairRequest = z.object({
  /** Short-lived single-use code minted by the web app. */
  code: z.string().regex(/^[0-9A-Za-z]{8}$/),
  deviceName: z.string().min(1).max(100),
});
export type PairRequest = z.infer<typeof PairRequest>;

export const Device = z.object({ id: Id, name: z.string(), createdAt: Iso.optional() });

export const PairResponse = z.object({
  /** Raw per-device bearer token; returned exactly once. */
  token: z.string().min(1),
  device: Device,
});
export type PairResponse = z.infer<typeof PairResponse>;

/** Intake size caps the server enforces on `POST /courses/{course}/uploads`, in bytes. From 1.7.0. */
export const Limits = z.object({
  uploadPdfMaxBytes: z.number().int().positive(),
  uploadMarkdownMaxBytes: z.number().int().positive(),
});
export type Limits = z.infer<typeof Limits>;

export const Me = z.object({
  login: z.string().min(1),
  /** The account's stable id; `login` can be renamed. From 1.12.0. */
  userId: z.uuid(),
  displayName: z.string().nullable(),
  apiVersion: z.string().regex(/^1\.\d+\.\d+$/),
  device: Device,
  limits: Limits,
});
export type Me = z.infer<typeof Me>;

// ── Courses, sessions, files ────────────────────────────────────────────────────────────────────────

export const SemesterKey = z.object({
  year: z.number().int(),
  // Open string set: clients tolerate unknown terms, so this is deliberately not an enum.
  term: z.string().min(1),
  sortKey: z.number().int(),
});
export type SemesterKey = z.infer<typeof SemesterKey>;

export const CourseSummary = z.object({
  slug: z.string(),
  id: Id,
  name: z.string(),
  code: z.string(),
  semester: z.string(),
  type: z.string(),
  fileCount: z.number().int().nonnegative(),
  semesterKey: SemesterKey.nullable(),
});
export type CourseSummary = z.infer<typeof CourseSummary>;

export const CourseDetail = CourseSummary.extend({
  counts: z.object({
    sessions: z.record(z.string(), z.number().int().nonnegative()),
    files: z.record(z.string(), z.number().int().nonnegative()),
    notes: z.number().int().nonnegative(),
  }),
});
export type CourseDetail = z.infer<typeof CourseDetail>;

export const CourseSession = z.object({
  kind: SessionKind,
  number: z.number().int(),
  title: z.string(),
  date: z.string().nullable(),
  fileIds: z.array(Id),
  noteId: Id.nullable(),
});
export type CourseSession = z.infer<typeof CourseSession>;

export const CourseFile = z.object({
  fileId: Id,
  title: z.string(),
  type: FileType,
  session: z.object({ number: z.number().int(), title: z.string() }).optional(),
  folder: z.string().optional(),
  pageCount: z.number().int().nullable(),
  sizeBytes: z.number().int().nullable(),
  hasPdf: z.boolean(),
  hasOriginal: z.boolean(),
  hasMarkdown: z.boolean(),
  updatedAt: Iso,
  order: z.number().int().nonnegative(),
});
export type CourseFile = z.infer<typeof CourseFile>;

// ── Notes (read-only) ───────────────────────────────────────────────────────────────────────────────

export const NoteSummary = z.object({
  id: Id,
  slug: z.string(),
  title: z.string(),
  folder: z.string().optional(),
  session: z.object({ kind: SessionKind, number: z.number().int() }).optional(),
  updatedAt: Iso,
});
export type NoteSummary = z.infer<typeof NoteSummary>;

/** A `[[wiki link]]` in a note. `kind` is an open string set (today note, document, source); null when unresolved. */
export const NoteLink = z.object({
  target: z.string().min(1),
  resolvedId: Id.nullable(),
  kind: z.string().min(1).nullable(),
});
export type NoteLink = z.infer<typeof NoteLink>;

export const Note = NoteSummary.extend({
  markdown: z.string(),
  bodyNormalized: z.string(),
  links: z.array(NoteLink),
});
export type Note = z.infer<typeof Note>;

// ── Chat ────────────────────────────────────────────────────────────────────────────────────────────

export const Thread = z.object({
  id: Id,
  courseSlug: z.string(),
  title: z.string(),
  documentId: Id.nullable(),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Thread = z.infer<typeof Thread>;

export const CreateThreadRequest = z.object({
  title: z.string().min(1).max(200).optional(),
  documentId: Id.optional(),
});
export type CreateThreadRequest = z.infer<typeof CreateThreadRequest>;

/** A citation for an `[n]` marker. Strict: the web-only `href` must never leak into the mobile contract. */
export const Citation = z.strictObject({
  n: z.number().int().positive(),
  kind: z.string(),
  id: Id,
  title: z.string(),
  pageNo: z.number().int().optional(),
});
export type Citation = z.infer<typeof Citation>;

/**
 * Why an assistant message failed: the `error` event that ended the turn, minus `type`. `kind` is an open set
 * (see CONTRACT.md); it is absent on rows that failed before the server recorded it.
 */
export const MessageFailure = ErrorBody.extend({ kind: z.string().optional() });
export type MessageFailure = z.infer<typeof MessageFailure>;

export const ChatMessage = z.object({
  id: Id,
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  citations: z.array(Citation),
  error: z.string().nullable(),
  /** Non-null exactly when `error` is. */
  failure: MessageFailure.nullable(),
  createdAt: Iso,
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const PostMessageRequest = z.object({ question: z.string().min(1).max(8000) });
export type PostMessageRequest = z.infer<typeof PostMessageRequest>;

/** Asks the thread's last question again, without a new user message. Cannot be combined with Idempotency-Key. */
export const PostMessageRetryRequest = z.object({ retry: z.literal(true) });
export type PostMessageRetryRequest = z.infer<typeof PostMessageRetryRequest>;

/** One NDJSON line of the streamed answer. Identical event vocabulary to the web chat route. */
export const ChatStreamEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('user'), message: ChatMessage }),
  z.object({ type: z.literal('delta'), text: z.string() }),
  z.object({ type: z.literal('done'), message: ChatMessage, fallback: z.boolean().optional() }),
  z.object({
    type: z.literal('error'),
    code: ErrorCode,
    message: z.string(),
    kind: z.string().optional(),
    retryable: z.boolean(),
  }),
]);
export type ChatStreamEvent = z.infer<typeof ChatStreamEvent>;

// ── Uploads (QMOB-E1-S8) ────────────────────────────────────────────────────

export const UploadStatus = z.enum(['queued', 'processing', 'done', 'failed']);
export const UploadTarget = z.enum(['document', 'note']);
export const UploadJob = z.object({
  uploadId: Id,
  status: UploadStatus,
  kind: UploadTarget.optional(),
  fileId: Id.optional(),
  noteId: Id.optional(),
  error: z.string().optional(),
});
export type UploadJob = z.infer<typeof UploadJob>;

// ── Push (QMOB-E8-S2a, ADR 0003 §3.1) ───────────────────────────────────────────────────────────────

export const PushCategory = z.enum(PUSH_CATEGORIES);
export type PushCategory = z.infer<typeof PushCategory>;
export const PushPlatform = z.enum(['android']);

/** `categories` accepts any strings: unknown ones are ignored (forward compatible with newer apps). */
export const PushRegistrationRequest = z.object({
  fcmToken: z.string().min(1).max(1024),
  platform: PushPlatform,
  appVersion: z.string().max(32).optional(),
  categories: z.array(z.string().max(64)).max(32),
});
export type PushRegistrationRequest = z.infer<typeof PushRegistrationRequest>;

/** The device's registration. Never carries the FCM token. */
export const PushRegistration = z.strictObject({
  deviceId: Id,
  platform: PushPlatform,
  appVersion: z.string().nullable(),
  categories: z.array(PushCategory),
  createdAt: Iso,
  updatedAt: Iso,
});
export type PushRegistration = z.infer<typeof PushRegistration>;

export const PutPushRegistrationResponse = z.object({
  registration: PushRegistration,
  pushEnabled: z.boolean(),
});
export const PushRegistrationState = z.object({
  registration: PushRegistration.nullable(),
  pushEnabled: z.boolean(),
});
export type PushRegistrationState = z.infer<typeof PushRegistrationState>;

export const TestPushOutcome = z.enum(['sent', 'unregistered', 'retryable', 'failed']);
export const TestPushResult = z.object({ eventId: Id, outcome: TestPushOutcome });
export type TestPushResult = z.infer<typeof TestPushResult>;

// ── Change feed ─────────────────────────────────────────────────────────────────────────────────────

export const ChangeOp = z.enum(['upsert', 'delete']);
/** `entity` is an open set (today `course`, `session`, `file`, `note`): clients ignore entities they do not know. */
export const Change = z.object({
  entity: z.string().min(1),
  id: Id,
  op: ChangeOp,
  courseId: Id,
  courseSlug: z.string().min(1),
  changedAt: Iso,
});
export type Change = z.infer<typeof Change>;
export const ChangesPage = z.object({
  changes: z.array(Change),
  next: z.string().min(1),
  reset: z.boolean(),
  hasMore: z.boolean(),
});
export type ChangesPage = z.infer<typeof ChangesPage>;

// ── Registry: success response schema per operation (drift test + handlers) ─────────────────────────

/** Keyed `"METHOD /path status"` exactly as in the OpenAPI document (path relative to /api/mobile/v1). */
export const responseSchemas = {
  'POST /auth/pair 200': PairResponse,
  'GET /me 200': Me,
  'GET /courses 200': z.array(CourseSummary),
  'GET /courses/{course} 200': CourseDetail,
  'GET /courses/{course}/sessions 200': z.array(CourseSession),
  'GET /courses/{course}/files 200': z.array(CourseFile),
  'GET /courses/{course}/files/{fileId} 200': CourseFile,
  'GET /courses/{course}/notes 200': z.array(NoteSummary),
  'GET /courses/{course}/notes/{noteId} 200': Note,
  'GET /changes 200': ChangesPage,
  'GET /threads 200': z.array(Thread),
  'GET /courses/{course}/threads 200': z.array(Thread),
  'POST /courses/{course}/threads 201': Thread,
  'POST /courses/{course}/files/{fileId}/thread 200': Thread,
  'POST /courses/{course}/files/{fileId}/thread 201': Thread,
  'GET /courses/{course}/threads/{threadId}/messages 200': z.array(ChatMessage),
  'POST /courses/{course}/uploads 202': UploadJob,
  'GET /uploads/{uploadId} 200': UploadJob,
  'PUT /push/registration 200': PutPushRegistrationResponse,
  'GET /push/registration 200': PushRegistrationState,
  'POST /push/test 200': TestPushResult,
} as const satisfies Record<string, z.ZodType>;
