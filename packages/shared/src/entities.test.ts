import {
  CLASSIFY_CHOICES,
  classifyFormatOf,
  gradingModeOf,
  projectMetaSchema,
  slugify,
  VERDICT_RESULT,
  VERDICTS,
} from './entities';

describe('slugify', () => {
  it('lowercases and hyphenates', () => {
    expect(slugify('Sparse Attention Survey')).toBe('sparse-attention-survey');
  });
  it('strips accents and punctuation', () => {
    expect(slugify('Étude: Vérité & friends!')).toBe('etude-verite-friends');
  });
  it('falls back for empty input', () => {
    expect(slugify('   ')).toBe('untitled');
  });
});

describe('projectMetaSchema learnedThrough', () => {
  it('defaults both markers to null', () => {
    expect(projectMetaSchema.parse({}).learnedThrough).toEqual({ lecture: null, recitation: null });
  });
  it('fills a missing kind with null and keeps a set one', () => {
    expect(projectMetaSchema.parse({ learnedThrough: { lecture: 4 } }).learnedThrough).toEqual({
      lecture: 4,
      recitation: null,
    });
  });
  it('rejects negative or fractional markers', () => {
    expect(projectMetaSchema.safeParse({ learnedThrough: { lecture: -1 } }).success).toBe(false);
    expect(projectMetaSchema.safeParse({ learnedThrough: { lecture: 1.5 } }).success).toBe(false);
  });
});

describe('quick-test course settings', () => {
  it('picks the classify format from the course type', () => {
    expect(classifyFormatOf({ type: 'theoretical' })).toBe('prove-refute-open');
    expect(classifyFormatOf({ type: 'mixed' })).toBe('true-false-reason');
    expect(classifyFormatOf({ type: 'practical' })).toBe('design');
  });
  it('lets the course override the classify format', () => {
    expect(classifyFormatOf({ type: 'theoretical', classifyFormat: 'design' })).toBe('design');
  });
  it('defaults grading mode to in-app', () => {
    expect(gradingModeOf({})).toBe('in-app');
    expect(gradingModeOf({ gradingMode: 'chat' })).toBe('chat');
  });
  it('does not default the new meta fields, so a form merge keeps stored values', () => {
    const parsed = projectMetaSchema.parse({});
    expect('classifyFormat' in parsed).toBe(false);
    expect('gradingMode' in parsed).toBe(false);
  });
  it('rejects an unknown classify format', () => {
    expect(projectMetaSchema.safeParse({ classifyFormat: 'essay' }).success).toBe(false);
  });
  it('has no choices for the design format', () => {
    expect(CLASSIFY_CHOICES.design).toBeNull();
    expect(CLASSIFY_CHOICES['true-false-reason']).toEqual(['True', 'False']);
  });
});

describe('VERDICT_RESULT', () => {
  it('maps each verdict onto the self-marking scale', () => {
    expect(VERDICT_RESULT).toEqual({ correct: 'pass', partial: 'partial', incorrect: 'fail' });
  });
  it('covers every verdict', () => {
    expect(Object.keys(VERDICT_RESULT).sort()).toEqual([...VERDICTS].sort());
  });
});
