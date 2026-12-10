import { describe, expect, it } from 'vitest';
import { endsWithLikeEscape } from './notes';

describe('endsWithLikeEscape', () => {
  it('flags a name ending in an odd run of backslashes', () => {
    expect(endsWithLikeEscape('\\')).toBe(true);
    expect(endsWithLikeEscape('L\\')).toBe(true);
    expect(endsWithLikeEscape('a\\\\\\')).toBe(true);
  });
  it('accepts names without a dangling escape', () => {
    expect(endsWithLikeEscape('a\\\\')).toBe(false);
    expect(endsWithLikeEscape('a\\b')).toBe(false);
    expect(endsWithLikeEscape('Lecture 3')).toBe(false);
  });
});
