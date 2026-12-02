import { z } from 'zod';

export const DOCUMENT_KINDS = ['pdf', 'markdown'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const READING_STATUSES = ['unread', 'reading', 'done'] as const;
export type ReadingStatus = (typeof READING_STATUSES)[number];

export const PROJECT_STATUSES = ['active', 'archived'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** A workspace is a research project or a university course; both live in the projects table. */
export const PROJECT_KINDS = ['research', 'course'] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

/** Course type only sets defaults (synthesis prompt addendum, note templates); it gates nothing. */
export const COURSE_TYPES = ['practical', 'theoretical', 'mixed'] as const;
export type CourseType = (typeof COURSE_TYPES)[number];

export const FOLDER_SCOPES = ['documents', 'notes'] as const;
export type FolderScope = (typeof FOLDER_SCOPES)[number];

/** Non-deletable folders every course starts with. */
export const BUILTIN_FOLDERS = ['raw', 'synthesized', 'practice_exams'] as const;
export type BuiltinFolder = (typeof BUILTIN_FOLDERS)[number];

export const NOTE_STATUSES = ['ready', 'generating', 'failed'] as const;
export type NoteStatus = (typeof NOTE_STATUSES)[number];

export const SESSION_KINDS = ['lecture', 'recitation'] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

export const ASSIGNMENT_STATUSES = ['not_started', 'in_progress', 'submitted', 'graded'] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

export const QUESTION_STATUSES = ['todo', 'working', 'done', 'stuck'] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export const TEST_KINDS = ['weekly', 'triweekly'] as const;
export type TestKind = (typeof TEST_KINDS)[number];

export const TEST_STATUSES = ['generating', 'ready', 'marked', 'failed'] as const;
export type TestStatus = (typeof TEST_STATUSES)[number];

export const TEST_RESULTS = ['pass', 'partial', 'fail'] as const;
export type TestResult = (typeof TEST_RESULTS)[number];

/** How a test is taken. A column (tests.format), not a test_kind value: Android has no unknown-enum fallback. */
export const TEST_FORMATS = ['paper', 'quick'] as const;
export type TestFormat = (typeof TEST_FORMATS)[number];
export const QUESTION_TYPES = ['recall', 'classify'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
export const CLASSIFY_FORMATS = ['prove-refute-open', 'true-false-reason', 'design'] as const;
export type ClassifyFormat = (typeof CLASSIFY_FORMATS)[number];
export const GRADING_MODES = ['in-app', 'chat'] as const;
export type GradingMode = (typeof GRADING_MODES)[number];
export const GRADING_STATUSES = ['draft', 'queued', 'grading', 'done', 'failed', 'chat'] as const;
export type GradingStatus = (typeof GRADING_STATUSES)[number];
export const VERDICTS = ['correct', 'partial', 'incorrect'] as const;
export type Verdict = (typeof VERDICTS)[number];
/** How a graded verdict lands on test_questions.result (the self-marking scale). */
export const VERDICT_RESULT: Record<Verdict, TestResult> = {
  correct: 'pass',
  partial: 'partial',
  incorrect: 'fail',
};

/** Default classify format per course type (quick-tests spec). */
export const DEFAULT_CLASSIFY_FORMAT: Record<CourseType, ClassifyFormat> = {
  theoretical: 'prove-refute-open',
  mixed: 'true-false-reason',
  practical: 'design',
};
/** The fixed choice set of a classify question; null = no choices (answer under Idea/Algorithm/Correctness/Time). */
export const CLASSIFY_CHOICES: Record<ClassifyFormat, readonly string[] | null> = {
  'prove-refute-open': ['Provable', 'Refutable', 'Equivalent to an open question'],
  'true-false-reason': ['True', 'False'],
  design: null,
};

/** Chat thread modes: tutor modes are used by homework question chats. */
export const THREAD_MODES = ['default', 'tutor-hint', 'tutor-full'] as const;
export type ThreadMode = (typeof THREAD_MODES)[number];

/** Practice exams need at least this many documents in the folder before a tri-weekly test can be generated. */
export const PRACTICE_EXAMS_REQUIRED = 5;

export const SOURCE_TYPES = ['web', 'book', 'video', 'dataset', 'repo', 'post', 'other'] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const RUN_STATUSES = ['queued', 'running', 'done', 'failed'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** Graph node entity kinds. */
export const ENTITY_KINDS = [
  'document',
  'note',
  'source',
  'annotation',
  'run',
  'session',
  'assignment',
  'test',
] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

/** Edge kinds in the single links table. `synthesized` points from a synthesized note to its raw note. */
export const LINK_KINDS = ['wiki', 'mention', 'belongs', 'suggested', 'synthesized'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/** Semantic type a file pulled from Lemida is placed as. `unknown` lands in the review queue. */
export const LEMIDA_KINDS = [
  'lecture',
  'recitation',
  'homework',
  'exam',
  'book',
  'other',
  'unknown',
] as const;
export type LemidaKind = (typeof LEMIDA_KINDS)[number];

/** Lifecycle of a file the agent handed to Quire. */
export const LEMIDA_FILE_STATUSES = ['imported', 'needs_review', 'duplicate', 'error'] as const;
export type LemidaFileStatus = (typeof LEMIDA_FILE_STATUSES)[number];

/** Commands the Quire panel enqueues for the Mac companion agent to run. */
export const LEMIDA_COMMAND_KINDS = ['open_login', 'probe', 'sync'] as const;
export type LemidaCommandKind = (typeof LEMIDA_COMMAND_KINDS)[number];

export const LEMIDA_COMMAND_STATUSES = ['pending', 'running', 'done', 'error'] as const;
export type LemidaCommandStatus = (typeof LEMIDA_COMMAND_STATUSES)[number];

/** Whether the reused Lemida browser session is still logged in. */
export const LEMIDA_SESSION_STATUSES = ['unknown', 'valid', 'expired'] as const;
export type LemidaSessionStatus = (typeof LEMIDA_SESSION_STATUSES)[number];

export const projectCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(''),
});
export type ProjectCreate = z.infer<typeof projectCreateSchema>;

export const courseLinkSchema = z.object({
  label: z.string().trim().min(1).max(60),
  url: z.string().trim().url(),
});
export type CourseLink = z.infer<typeof courseLinkSchema>;

/**
 * How far the student has learned, per session kind. A null marker means "not set": nothing is gated for that
 * kind. Written only by setLearnedThroughAction, never by the course-details form.
 */
export const learnedThroughSchema = z.object({
  lecture: z.number().int().min(0).max(999).nullable().default(null),
  recitation: z.number().int().min(0).max(999).nullable().default(null),
});
export type LearnedThrough = z.infer<typeof learnedThroughSchema>;

/** Course details stored in projects.meta; absent for research projects. */
export const projectMetaSchema = z.object({
  type: z.enum(COURSE_TYPES).default('mixed'),
  code: z.string().trim().max(40).default(''),
  semester: z.string().trim().max(40).default(''),
  links: z.array(courseLinkSchema).default([]),
  learnedThrough: learnedThroughSchema.default({ lecture: null, recitation: null }),
  /** Overrides DEFAULT_CLASSIFY_FORMAT[type]; absent = follow the course type. Deliberately no default, so a course-details save keeps the stored value. */
  classifyFormat: z.enum(CLASSIFY_FORMATS).optional(),
  /** Where quick tests are graded; absent = 'in-app'. Deliberately no default, for the same reason. */
  gradingMode: z.enum(GRADING_MODES).optional(),
});
export type ProjectMeta = z.infer<typeof projectMetaSchema>;

export const classifyFormatOf = (m: Pick<ProjectMeta, 'type' | 'classifyFormat'>): ClassifyFormat =>
  m.classifyFormat ?? DEFAULT_CLASSIFY_FORMAT[m.type];
export const gradingModeOf = (m: Pick<ProjectMeta, 'gradingMode'>): GradingMode => m.gradingMode ?? 'in-app';

export const courseCreateSchema = projectCreateSchema.extend({
  type: z.enum(COURSE_TYPES).default('mixed'),
  code: z.string().trim().max(40).default(''),
  semester: z.string().trim().max(40).default(''),
  links: z.array(courseLinkSchema).default([]),
});
export type CourseCreate = z.infer<typeof courseCreateSchema>;

/**
 * Parses one "Label | https://url" line per entry (a bare URL gets its host as label).
 * Invalid lines are dropped rather than failing the whole form.
 */
export function parseCourseLinks(text: string): CourseLink[] {
  const out: CourseLink[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const bar = line.indexOf('|');
    let label = bar >= 0 ? line.slice(0, bar).trim() : '';
    const url = (bar >= 0 ? line.slice(bar + 1) : line).trim();
    if (!/^https?:\/\//i.test(url)) continue;
    if (!label) {
      try {
        label = new URL(url).hostname.replace(/^www\./, '');
      } catch {
        continue;
      }
    }
    const parsed = courseLinkSchema.safeParse({ label, url });
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

export const slugify = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'untitled';
