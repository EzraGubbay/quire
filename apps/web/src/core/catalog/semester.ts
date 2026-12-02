// Parse a course's free-text `semester` label ("2027 A", "Spring 2027", Hebrew "semester a 2027") into a sort
// key. Pure and framework-free. The term grammar is the trailing term marker the web already recognises in
// session names (core/sessions/naming.ts), except that here both the term and the year are required.

export type SemesterTerm = 'a' | 'b' | 'winter' | 'spring' | 'summer' | 'fall';

export interface SemesterKey {
  year: number;
  term: SemesterTerm;
  /** year * 10 + term rank. Higher is more recent. For comparing only. */
  sortKey: number;
}

const BIDI = /[\u200B\u200C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

// סמסטר is the Hebrew word for "semester"; א / ב are the letters a / b;
// ׳ is the geresh.
const TERM =
  /(?:(?<!\p{L})(?<l1>[AB])\s*(?<y1>\d{4})|(?<y2>\d{4})\s*(?<l2>[AB])(?!\p{L})|(?<!\p{L})(?<season>spring|fall|autumn|winter|summer)\s*(?<y3>\d{4})|סמסטר\s*(?<h>[אב])['׳]?\s*(?<y4>\d{4}))\)?\s*$/iu;

const RANK: Record<SemesterTerm, number> = { a: 1, winter: 1, b: 2, spring: 2, summer: 3, fall: 4 };

export function parseSemester(raw: string | null | undefined): SemesterKey | null {
  if (!raw) return null;
  const g = TERM.exec(raw.replace(BIDI, '').trim())?.groups;
  if (!g) return null;
  const year = Number(g.y1 ?? g.y2 ?? g.y3 ?? g.y4);
  let term: SemesterTerm;
  const letter = g.l1 ?? g.l2;
  if (letter) term = letter.toLowerCase() as 'a' | 'b';
  else if (g.season) {
    const s = g.season.toLowerCase();
    term = (s === 'autumn' ? 'fall' : s) as SemesterTerm;
  } else term = g.h === 'א' ? 'a' : 'b';
  return { year, term, sortKey: year * 10 + RANK[term] };
}
