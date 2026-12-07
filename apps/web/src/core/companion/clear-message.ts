// The plain-text message that hands a session's open "?" marks to a chat. No db and no Next, so the core fence holds.
import { CHAPTER_LABEL_TEXT, type Chapter, type CompanionMark, formatTime } from '@quire/shared';
import { groupMarks } from './marks';

/** The chat route's per-message limit. */
export const CHAT_MESSAGE_MAX = 8000;

const REQUEST =
  'For each moment, explain what is going on, and point me to the slides or summary pages that cover it.';

/**
 * One message listing the open marks by chapter, ending with a request to explain each. Cleared marks are left out.
 * It never carries the recording link (which may hold an access token). Marks are added until the next one would
 * take it past `max`, then it says how many were left out. Returns '' when no mark is open.
 */
export function clearQuestionsMessage({
  heading,
  courseName,
  chapters,
  marks,
  max = CHAT_MESSAGE_MAX,
}: {
  heading: string;
  courseName?: string | null;
  chapters: readonly Chapter[];
  marks: readonly CompanionMark[];
  max?: number;
}): string {
  const open = marks.filter((m) => !m.cleared);
  if (open.length === 0) return '';
  const where = courseName ? `${heading} (${courseName})` : heading;
  const head = `I marked these moments while watching the recording of ${where}:`;
  const omitted = (n: number) => `(and ${n} more marks not included)`;
  // Room kept for the closing lines, assuming the worst case of every mark being left out.
  const reserve = `\n\n${omitted(open.length)}\n${REQUEST}`.length;

  const lines: string[] = [head];
  let length = head.length;
  let included = 0;
  let stop = false;
  for (const g of groupMarks(chapters, open)) {
    const header = g.chapter
      ? `${formatTime(g.chapter.start)}–${formatTime(g.chapter.end)} · ${CHAPTER_LABEL_TEXT[g.chapter.label]} · ${g.chapter.summary}`
      : chapters.length > 0
        ? 'Outside the chapter map'
        : '';
    let headerAdded = header === '';
    for (const m of g.marks) {
      const line = `- ${formatTime(m.t)}${m.note ? `: ${m.note}` : ''}`;
      const cost = 2 + line.length + (headerAdded ? 0 : 1 + header.length);
      if (length + cost + reserve > max) {
        stop = true;
        break;
      }
      if (!headerAdded) {
        lines.push(`\n${header}`);
        length += 1 + header.length;
        headerAdded = true;
      }
      lines.push(line);
      length += 1 + line.length;
      included++;
    }
    if (stop) break;
  }
  const left = open.length - included;
  const tail = [...(left > 0 ? [`\n${omitted(left)}`] : []), `\n${REQUEST}`];
  return [...lines, ...tail].join('\n');
}
