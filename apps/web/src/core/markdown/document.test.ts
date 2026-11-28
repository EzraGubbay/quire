import { describe, expect, it } from 'vitest';
import { documentMarkdown } from './document';

describe('documentMarkdown', () => {
  it('puts the title heading, a blank line and the body together', () => {
    expect(documentMarkdown('Cheat sheet', 'line 1\nline 2')).toBe('# Cheat sheet\n\nline 1\nline 2');
  });

  it('treats a null, undefined or empty body as empty', () => {
    expect(documentMarkdown('T', null)).toBe('# T\n\n');
    expect(documentMarkdown('T', undefined)).toBe('# T\n\n');
    expect(documentMarkdown('T', '')).toBe('# T\n\n');
  });

  it('passes markdown and RTL characters in the title through untouched', () => {
    expect(documentMarkdown('**A** _b_ אב', 'x')).toBe('# **A** _b_ אב\n\nx');
  });
});
