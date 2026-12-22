import { describe, expect, it } from 'vitest';
import { documentMarkdown, stripTitleHeading } from './document';

describe('stripTitleHeading', () => {
  it.each(['Alpha', 'C #', 'C#', 'x'.repeat(250), 'א ב'])(
    'undoes documentMarkdown for the title %s',
    (title) => {
      expect(stripTitleHeading(documentMarkdown(title, 'text\n\nmore'), title)).toBe('text\n\nmore');
    },
  );
  it('strips only the title when the body opens with its own heading', () => {
    expect(stripTitleHeading('# Alpha\n\n# Beta\n\ntext', 'Alpha')).toBe('# Beta\n\ntext');
    expect(stripTitleHeading('# Alpha\n\n# Alpha\n\ntext', 'Alpha')).toBe('# Alpha\n\ntext');
  });
  it('ignores case and closing #s', () => {
    expect(stripTitleHeading('\n# ALPHA ##\ntext', 'Alpha')).toBe('text');
  });
  it('keeps a different heading and text without a heading', () => {
    expect(stripTitleHeading('# Beta\n\ntext', 'Alpha')).toBe('# Beta\n\ntext');
    expect(stripTitleHeading('text', 'Alpha')).toBe('text');
  });
});
