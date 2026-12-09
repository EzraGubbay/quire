import { describe, expect, it } from 'vitest';
import { dispositionFileName } from './disposition';

describe('dispositionFileName', () => {
  it('prefers the RFC 5987 filename* parameter', () => {
    expect(
      dispositionFileName(`attachment; filename="a.pdf"; filename*=UTF-8''%D7%A9%D7%9C%D7%95%D7%9D.pdf`),
    ).toBe('שלום.pdf');
  });
  it('keeps spaces in an unquoted filename', () => {
    expect(dispositionFileName('attachment; filename=foo bar.pdf')).toBe('foo bar.pdf');
  });
  it('reads a quoted filename with escapes', () => {
    expect(dispositionFileName('inline; filename="say \\"hi\\".pdf"')).toBe('say "hi".pdf');
  });
  it('strips control characters, including a percent-encoded NUL', () => {
    expect(dispositionFileName(`attachment; filename*=UTF-8''a%00b%0A.pdf`)).toBe('ab.pdf');
  });
  it('returns undefined for a missing or empty header', () => {
    expect(dispositionFileName(null)).toBeUndefined();
    expect(dispositionFileName('attachment')).toBeUndefined();
  });
});
