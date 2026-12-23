/**
 * Intake size rules every transport shares (web, desktop, mobile). Where surfaces disagree the
 * desktop/web value wins. Transport-only caps (MCP inline uploads, proxy body limits) are not listed here.
 */
export const UPLOAD_LIMITS = {
  /** Largest accepted PDF / deck body in bytes. Stays under next.config's 100 MB body ceilings. */
  pdfMaxBytes: 100 * 1024 * 1024,
  /** Largest accepted Markdown body in bytes. */
  markdownMaxBytes: 2 * 1024 * 1024,
} as const;

export const MAX_UPLOAD_BYTES = UPLOAD_LIMITS.pdfMaxBytes;
export const MAX_MARKDOWN_UPLOAD_BYTES = UPLOAD_LIMITS.markdownMaxBytes;
export const DECK_EXT = /\.(pdf|pptx?|key|odp)$/i;
export const MARKDOWN_EXT = /\.(md|markdown)$/i;
