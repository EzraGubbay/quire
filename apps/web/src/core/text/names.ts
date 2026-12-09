// File-name rules shared by every download surface (web routes, mobile content route, MCP).

/**
 * Display stem for a download: each run of `\ / : * ? " < > |` becomes one space, the result is trimmed,
 * cut to 80 code points (not UTF-16 units, so an emoji at the cut is never split into a lone surrogate)
 * and replaced by `fallback` when empty. The extension is added by the caller.
 */
export function safeFileName(title: string, fallback = 'document'): string {
  const cleaned = title.replace(/[\\/:*?"<>|]+/g, ' ').trim();
  return Array.from(cleaned).slice(0, 80).join('') || fallback;
}

/** Replaces every lone UTF-16 surrogate with U+FFFD so the string is safe to percent-encode. */
export const wellFormed = (s: string): string =>
  s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');

/**
 * Plain-ASCII fallback for the `filename=` parameter of Content-Disposition (RFC 6266): every code point
 * outside printable ASCII, and every one of `\ / : * ? " < > | %`, becomes `_`.
 */
export const asciiFileName = (name: string): string => name.replace(/[^\x20-\x7E]|[\\/:*?"<>|%]/gu, '_');

/**
 * Caps a download name at `max` code points (not UTF-16 units) while keeping its extension: the stem is cut
 * and the extension re-appended. An extension is the last `.` plus 1-16 code points without `.` or
 * whitespace, after a non-empty stem; otherwise the name has none and is cut plainly. Call `wellFormed`
 * first so the cut never meets a lone surrogate.
 */
export function capFileName(name: string, max = 180): string {
  const cps = Array.from(name);
  if (cps.length <= max) return name;
  const dot = cps.lastIndexOf('.');
  const ext = cps.slice(dot);
  const hasExt = dot > 0 && ext.length >= 2 && ext.length <= 17 && !ext.slice(1).some((c) => /\s/u.test(c));
  if (!hasExt) return cps.slice(0, max).join('');
  return cps.slice(0, Math.max(0, max - ext.length)).join('') + ext.join('');
}
