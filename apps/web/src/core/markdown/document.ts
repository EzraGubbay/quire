// The Markdown form of a document or note: its title as a level-1 heading, then the body.

/** `# title`, a blank line, then the body (an absent body is empty). The title is used as given. */
export const documentMarkdown = (title: string, body?: string | null): string =>
  `# ${title}\n\n${body ?? ''}`;
