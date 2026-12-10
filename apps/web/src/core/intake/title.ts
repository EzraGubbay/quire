// One rule for the title of a newly uploaded document: an explicit title, then the PDF's own title, then a guess from
// the first page, then the file name. Applies to new uploads only; existing titles are never rewritten.

export const MAX_TITLE = 200;

/** The first `MAX_TITLE` code points (so an astral character is never split), trimmed. */
export function capTitle(s: string): string {
  return [...s].slice(0, MAX_TITLE).join('').trim();
}

/**
 * A readable title from a file name: the extension dropped, underscores and in-word hyphens turned into spaces
 * (a spaced ` - ` separator is kept), whitespace collapsed, capped. `fallback` when nothing is left.
 */
export function titleFromFileName(fileName: string, fallback = 'Untitled'): string {
  const stem = fileName
    // A digits-only suffix is a version or section number ("Lecture 2.1"), not an extension.
    .replace(/\.(markdown|(?=\d*[A-Za-z])[A-Za-z0-9]{1,5})$/i, '')
    .replace(/_+/g, ' ')
    .replace(/(?<=\S)-+(?=\S)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return capTitle(stem) || fallback;
}

/** A best-effort title from the first page when the PDF has no metadata title: the first non-trivial line. */
export function guessTitle(firstPage: string, fallback: string): string {
  const line = firstPage
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length >= 12 && l.length <= 200 && !/^(arxiv|https?:|doi|abstract)/i.test(l));
  return line ?? fallback;
}

export interface TitleInput {
  explicit?: string | null;
  fileName: string;
  /** The title in the PDF's own metadata. */
  pdfTitle?: string | null;
  /** Text of page 1; leave undefined for a file that has no pages to read (a deck's original). */
  firstPage?: string;
}

export function documentTitle(i: TitleInput): string {
  if (i.explicit?.trim()) return capTitle(i.explicit);
  if (i.pdfTitle?.trim()) return capTitle(i.pdfTitle);
  const stem = titleFromFileName(i.fileName);
  if (i.firstPage !== undefined) return capTitle(guessTitle(i.firstPage, stem));
  return stem;
}
