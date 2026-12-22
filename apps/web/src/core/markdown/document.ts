// The Markdown form of a document or note: its title as a level-1 heading, then the body.

/** `# title`, a blank line, then the body (an absent body is empty). The title is used as given. */
export const documentMarkdown = (title: string, body?: string | null): string =>
  `# ${title}\n\n${body ?? ''}`;

/** A leading level-1 heading, its text in group 1. Closing #s only count after whitespace ("# C#" is the title C#);
 *  4+ spaces of indent is a code block. */
export const H1_RE = /^(?:[ \t]*\n)*[ \t]{0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*(?:\n|$)/;
const FIRST_LINE_RE = /^(?:[ \t]*\n)*([^\n]*)(?:\n|$)/;

/** The inverse of `documentMarkdown`: drops a leading `# title` (any case) and keeps any other text as it is. */
export function stripTitleHeading(markdown: string, title: string): string {
  const wanted = title.trim().toLowerCase();
  // Compared whole first: a title that itself ends in " #" would lose it to the closing-#s rule.
  const line = FIRST_LINE_RE.exec(markdown);
  const h1 = line?.[1]?.trimEnd().toLowerCase() === `# ${wanted}` ? line : H1_RE.exec(markdown);
  if (!h1 || (h1 !== line && h1[1]?.trim().toLowerCase() !== wanted)) return markdown;
  return markdown.slice(h1[0].length).replace(/^\n+/, '');
}
