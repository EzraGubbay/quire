// Pure Content-Disposition parsing, kept free of Node built-ins so client bundles can import it.

/**
 * The file name a Content-Disposition header carries, or undefined. Prefers RFC 5987 `filename*` (percent-decoded;
 * a malformed escape falls back to the plain parameter), then a quoted or token `filename=`. Trimmed.
 */
export function dispositionFileName(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  const star = /(?:^|[;\s])filename\*\s*=\s*[^';]*'[^';]*'([^;]*)/i.exec(header)?.[1]?.trim();
  if (star) {
    try {
      const decoded = stripControl(decodeURIComponent(star)).trim();
      if (decoded) return decoded;
    } catch {
      // malformed percent-escape: use the plain parameter
    }
  }
  const m = /(?:^|[;\s])filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(header);
  const raw = m?.[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m?.[2];
  const plain = raw === undefined ? undefined : stripControl(raw).trim();
  return plain || undefined;
}

/** Drops C0 control characters and DEL, which a hostile server could smuggle into a title (e.g. NUL). */
function stripControl(s: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  return s.replace(/[\u0000-\u001f\u007f]/g, '');
}
