// The recording companion of a session: the recording link, pre-questions, chapter map and "?" marks. Every time is
// whole seconds from the start of the recording, so chapters and marks share one timeline. Chapters are half-open
// [start, end): any time falls in at most one chapter.
import { z } from 'zod';

/** Longest recording accepted (12 h). */
export const MAX_RECORDING_SECONDS = 12 * 60 * 60;
export const MAX_CHAPTERS = 60;
export const MAX_MARKS = 200;
export const CHAPTER_LABELS = ['recap', 'new-idea', 'proof', 'recitation-problem'] as const;
export type ChapterLabel = (typeof CHAPTER_LABELS)[number];
export const CHAPTER_ACTIONS = ['skip', '2x', '1.5x', 'try-first'] as const;
export type ChapterAction = (typeof CHAPTER_ACTIONS)[number];

/** Plain-language names for the chapter labels and actions, used by every reader (screen text and aria-labels). */
export const CHAPTER_LABEL_TEXT: Record<ChapterLabel, string> = {
  recap: 'recap',
  'new-idea': 'new idea',
  proof: 'proof',
  'recitation-problem': 'recitation problem',
};
export const CHAPTER_ACTION_TEXT: Record<ChapterAction, string> = {
  skip: 'skip',
  '2x': 'watch at 2x',
  '1.5x': 'watch at 1.5x',
  'try-first': 'try first',
};

const seconds = z.number().int().min(0).max(MAX_RECORDING_SECONDS);

/** "4:05", or "1:02:03" from an hour on. Non-finite or negative input shows as 0:00. */
export function formatTime(total: number): string {
  const t = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** An absolute https URL with a host and no user name or password: the only recording links Quire stores or renders. */
export function isHttpsUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname !== '' && !u.username && !u.password;
  } catch {
    return false;
  }
}

export const recordingUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(isHttpsUrl, 'recordingUrl must be an https:// link, without a user name or password')
  .transform((v) => new URL(v).href)
  .pipe(z.string().max(2048));

const oneLine = (max: number) =>
  z
    .string()
    .transform((v) => v.replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(1, 'must not be empty').max(max));

export const preQuestionSchema = z.object({
  q: z.string().trim().min(1, 'must not be empty').max(500),
  /** True when it asks the student to predict before watching. */
  prediction: z.boolean(),
  /** The student's answer: kept, never graded. */
  answer: z.string().max(4000).optional(),
});
export type PreQuestion = z.infer<typeof preQuestionSchema>;
export const preQuestionsSchema = z
  .array(preQuestionSchema)
  .max(5)
  .refine(
    (l) => l.length === 0 || (l.length >= 3 && l.some((p) => p.prediction)),
    'pass three to five pre-questions, at least one with prediction true',
  );

export const chapterRefSchema = z.object({
  fileId: z.uuid('refs fileId must be a fileId from list_course_files'),
  page: z.number().int().min(1).max(100_000),
});
export const chapterSchema = z.object({
  start: seconds,
  end: seconds,
  label: z.enum(CHAPTER_LABELS),
  action: z.enum(CHAPTER_ACTIONS),
  summary: oneLine(200),
  refs: z.array(chapterRefSchema).max(5).optional(),
});
export type Chapter = z.infer<typeof chapterSchema>;
/** In time order, half-open [start, end), no overlaps (gaps allowed): any time falls in at most one chapter. */
export const chaptersSchema = z
  .array(chapterSchema)
  .max(MAX_CHAPTERS)
  .superRefine((list, ctx) => {
    list.forEach((c, i) => {
      const at = `chapter at ${formatTime(c.start)}`;
      if (c.end <= c.start) {
        ctx.addIssue({ code: 'custom', message: `${at}: end (${formatTime(c.end)}) must be after start` });
      }
      const prev = list[i - 1];
      if (prev && c.start < prev.end) {
        ctx.addIssue({
          code: 'custom',
          message: `${at} starts before the previous chapter ends (${formatTime(prev.end)}); chapters must not overlap`,
        });
      }
    });
  });

/** The "?" marks taken while watching. Defined here so the column and its readers are typed. */
export const companionMarkSchema = z.object({
  id: z.uuid(),
  t: seconds,
  note: z.string().trim().max(200).optional(),
  cleared: z.boolean(),
});
export type CompanionMark = z.infer<typeof companionMarkSchema>;
export const companionMarksSchema = z
  .array(companionMarkSchema)
  .max(MAX_MARKS)
  .refine((l) => new Set(l.map((m) => m.id)).size === l.length, 'mark ids must be unique');

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);
const VIMEO_HOSTS = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);

/**
 * The recording link opened at `seconds`, for the hosts whose deep-link form is known (YouTube, Vimeo, Panopto);
 * `null` for any other host or a link that is not https, so the caller falls back to copying the time.
 */
export function recordingUrlAt(url: string, seconds: number): string | null {
  if (!isHttpsUrl(url)) return null;
  const t = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  if (YOUTUBE_HOSTS.has(host)) {
    u.searchParams.set('t', String(t));
    return u.href;
  }
  if (VIMEO_HOSTS.has(host)) {
    u.hash = `t=${t}s`;
    return u.href;
  }
  if (
    (host.endsWith('.panopto.com') || host.endsWith('.panopto.eu')) &&
    u.pathname.toLowerCase().endsWith('/viewer.aspx')
  ) {
    u.searchParams.set('start', String(t));
    return u.href;
  }
  return null;
}
