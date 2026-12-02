import { describe, expect, it } from 'vitest';
import {
  CHAPTER_ACTION_TEXT,
  CHAPTER_ACTIONS,
  CHAPTER_LABEL_TEXT,
  CHAPTER_LABELS,
  chapterSchema,
  chaptersSchema,
  companionMarkSchema,
  companionMarksSchema,
  formatTime,
  isHttpsUrl,
  preQuestionsSchema,
  recordingUrlAt,
  recordingUrlSchema,
} from './companion';

const FILE = '123e4567-e89b-42d3-a456-426614174000';
const ID_A = '223e4567-e89b-42d3-a456-426614174001';
const ID_B = '323e4567-e89b-42d3-a456-426614174002';

describe('formatTime', () => {
  it.each([
    [0, '0:00'],
    [59, '0:59'],
    [60, '1:00'],
    [3599, '59:59'],
    [3600, '1:00:00'],
    [3725, '1:02:05'],
    [-5, '0:00'],
    [Number.NaN, '0:00'],
    [Number.POSITIVE_INFINITY, '0:00'],
    [65.9, '1:05'],
  ])('%s -> %s', (n, out) => {
    expect(formatTime(n)).toBe(out);
  });
});

describe('recording url', () => {
  it('accepts an https link and stores it normalised', () => {
    expect(recordingUrlSchema.parse('  https://video.example.com/x?a=1 ')).toBe(
      'https://video.example.com/x?a=1',
    );
    expect(recordingUrlSchema.parse('https://VIDEO.example.com')).toBe('https://video.example.com/');
  });

  it.each([
    'http://video.example.com/x',
    'javascript:alert(1)',
    'data:text/html,hi',
    'file:///etc/hosts',
    'https://user:pw@video.example.com/',
    '//video.example.com/x',
    'not a url',
    '',
    `https://video.example.com/${'a'.repeat(2049)}`,
  ])('refuses %s', (v) => {
    expect(recordingUrlSchema.safeParse(v).success).toBe(false);
  });

  it('isHttpsUrl is false for a non-URL', () => {
    expect(isHttpsUrl('nope')).toBe(false);
    expect(isHttpsUrl('https://a.example/')).toBe(true);
  });
});

describe('preQuestionsSchema', () => {
  const q = (text: string, prediction = false) => ({ q: text, prediction });
  it('accepts none', () => expect(preQuestionsSchema.safeParse([]).success).toBe(true));
  it('refuses two', () => expect(preQuestionsSchema.safeParse([q('a', true), q('b')]).success).toBe(false));
  it('refuses three without a prediction', () =>
    expect(preQuestionsSchema.safeParse([q('a'), q('b'), q('c')]).success).toBe(false));
  it('accepts three with one prediction and trims the text', () => {
    const r = preQuestionsSchema.parse([q('  a  ', true), q('b'), q('c')]);
    expect(r[0]?.q).toBe('a');
  });
  it('refuses six', () =>
    expect(preQuestionsSchema.safeParse(Array.from({ length: 6 }, () => q('a', true))).success).toBe(false));
  it('refuses an empty question', () =>
    expect(preQuestionsSchema.safeParse([q('  ', true), q('b'), q('c')]).success).toBe(false));
});

describe('chaptersSchema', () => {
  const ch = (start: number, end: number, extra: Record<string, unknown> = {}) => ({
    start,
    end,
    label: 'new-idea',
    action: 'try-first',
    summary: 'Alpha',
    ...extra,
  });
  const messages = (v: unknown) => {
    const r = chaptersSchema.safeParse(v);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  it('accepts an ordered list, touching chapters and gaps', () => {
    expect(messages([ch(0, 60), ch(60, 120), ch(300, 400)])).toEqual([]);
  });
  it('refuses an overlap and names the times', () => {
    const [m] = messages([ch(0, 780), ch(750, 900)]);
    expect(m).toContain('chapter at 12:30 starts before the previous chapter ends (13:00)');
  });
  it('refuses end <= start', () => {
    expect(messages([ch(10, 10)])[0]).toContain('chapter at 0:10: end (0:10) must be after start');
  });
  it('collapses a multi-line summary', () => {
    const r = chapterSchema.parse(ch(0, 10, { summary: '  Alpha\n  beta\t gamma ' }));
    expect(r.summary).toBe('Alpha beta gamma');
  });
  it('refuses an empty summary', () => expect(messages([ch(0, 10, { summary: ' \n ' })]).length).toBe(1));
  it('refuses 61 chapters', () => {
    const list = Array.from({ length: 61 }, (_, i) => ch(i * 10, i * 10 + 5));
    expect(chaptersSchema.safeParse(list).success).toBe(false);
  });
  it('refuses a bad fileId and a bad page, accepts a good ref', () => {
    expect(chaptersSchema.safeParse([ch(0, 5, { refs: [{ fileId: 'nope', page: 1 }] })]).success).toBe(false);
    expect(chaptersSchema.safeParse([ch(0, 5, { refs: [{ fileId: FILE, page: 0 }] })]).success).toBe(false);
    expect(chaptersSchema.safeParse([ch(0, 5, { refs: [{ fileId: FILE, page: 3 }] })]).success).toBe(true);
  });
  it('refuses an unknown label, an unknown action and a time beyond 12 hours', () => {
    expect(chaptersSchema.safeParse([ch(0, 5, { label: 'other' })]).success).toBe(false);
    expect(chaptersSchema.safeParse([ch(0, 5, { action: 'pause' })]).success).toBe(false);
    expect(chaptersSchema.safeParse([ch(0, 43_201)]).success).toBe(false);
  });
});

describe('companion marks', () => {
  it('accepts the mark shape, with the note optional', () => {
    expect(companionMarkSchema.safeParse({ id: ID_A, t: 90, cleared: false }).success).toBe(true);
    expect(companionMarkSchema.safeParse({ id: ID_A, t: 90, note: ' why? ', cleared: true }).data?.note).toBe(
      'why?',
    );
  });
  it('refuses a mark without a uuid id, a fractional time, or a missing cleared flag', () => {
    expect(companionMarkSchema.safeParse({ id: 'x', t: 1, cleared: false }).success).toBe(false);
    expect(companionMarkSchema.safeParse({ id: ID_A, t: 1.5, cleared: false }).success).toBe(false);
    expect(companionMarkSchema.safeParse({ id: ID_A, t: 1 }).success).toBe(false);
  });
  it('refuses duplicate ids and accepts distinct ones', () => {
    const m = (id: string, t: number) => ({ id, t, cleared: false });
    expect(companionMarksSchema.safeParse([m(ID_A, 1), m(ID_B, 1)]).success).toBe(true);
    expect(companionMarksSchema.safeParse([m(ID_A, 1), m(ID_A, 2)]).success).toBe(false);
  });
  it('refuses more than 200 marks', () => {
    const list = Array.from({ length: 201 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      t: i,
      cleared: false,
    }));
    expect(companionMarksSchema.safeParse(list).success).toBe(false);
  });
});

describe('recordingUrlAt', () => {
  it('sets t on YouTube watch and youtu.be links, replacing an existing t and keeping other params', () => {
    expect(recordingUrlAt('https://www.youtube.com/watch?v=abc123', 750)).toBe(
      'https://www.youtube.com/watch?v=abc123&t=750',
    );
    expect(recordingUrlAt('https://youtu.be/abc123?t=5&si=x', 90)).toBe('https://youtu.be/abc123?t=90&si=x');
  });
  it('uses the hash form on Vimeo', () => {
    expect(recordingUrlAt('https://vimeo.com/12345', 61)).toBe('https://vimeo.com/12345#t=61s');
    expect(recordingUrlAt('https://player.vimeo.com/video/12345?h=k', 7)).toBe(
      'https://player.vimeo.com/video/12345?h=k#t=7s',
    );
  });
  it('sets start on a Panopto viewer link', () => {
    expect(recordingUrlAt('https://uni.panopto.com/Panopto/Pages/Viewer.aspx?id=abc', 300)).toBe(
      'https://uni.panopto.com/Panopto/Pages/Viewer.aspx?id=abc&start=300',
    );
    expect(recordingUrlAt('https://uni.panopto.com/Panopto/Pages/Home.aspx', 300)).toBeNull();
  });
  it('returns null for an unknown host, a look-alike host, or a link that is not https', () => {
    expect(recordingUrlAt('https://video.example.com/l1', 10)).toBeNull();
    expect(recordingUrlAt('https://notyoutube.com/watch?v=a', 10)).toBeNull();
    expect(recordingUrlAt('http://www.youtube.com/watch?v=a', 10)).toBeNull();
    expect(recordingUrlAt('javascript:alert(1)', 10)).toBeNull();
  });
});

describe('chapter display text', () => {
  it('has a name for every label and action', () => {
    for (const l of CHAPTER_LABELS) expect(CHAPTER_LABEL_TEXT[l]).toBeTruthy();
    for (const a of CHAPTER_ACTIONS) expect(CHAPTER_ACTION_TEXT[a]).toBeTruthy();
  });
});
