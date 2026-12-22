import { describe, expect, it } from 'vitest';
import { noteVersion } from './replace';

describe('noteVersion', () => {
  it('is stable for the same title and text', () => {
    expect(noteVersion({ title: 'A', body: 'x' })).toBe(noteVersion({ title: 'A', body: 'x' }));
    expect(noteVersion({ title: 'A', body: 'x' })).toMatch(/^[0-9a-f]{16}$/);
  });
  it('changes with the text and with the title', () => {
    const v = noteVersion({ title: 'A', body: 'x' });
    expect(noteVersion({ title: 'A', body: 'y' })).not.toBe(v);
    expect(noteVersion({ title: 'B', body: 'x' })).not.toBe(v);
  });
  it('does not confuse where the title ends and the text starts', () => {
    expect(noteVersion({ title: 'A', body: 'B\nx' })).not.toBe(noteVersion({ title: 'A\nB', body: 'x' }));
  });
});
