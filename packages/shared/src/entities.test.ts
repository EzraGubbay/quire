import { projectMetaSchema, slugify } from './entities';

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
