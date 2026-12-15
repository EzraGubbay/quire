// quire:// deep links. A link like `quire://courses/algebra/sessions/3?tab=notes` opens the same page as
// `<quireUrl>/courses/algebra/sessions/3?tab=notes` in the desktop app's main window. Electron-free, so the
// mapping is unit-tested without launching the app.
//
// A deep link can come from any app or web page on the machine, so it is untrusted input: it may only choose
// a page path on the configured Quire origin, never another origin and never an API or MCP endpoint.

export const SCHEME = 'quire';

/** Longest deep link accepted; longer ones are ignored. */
const MAX_LENGTH = 2048;

/** First path segments a deep link may not open: endpoints, not pages. */
const BLOCKED = new Set(['api', 'mcp', '_next']);

/**
 * The page a deep link opens: an absolute URL on `quireUrl`'s origin, or `null` when the link is not a usable
 * `quire:` link. Accepts `quire://courses/x`, `quire:///courses/x` and `quire:courses/x`; `quire://` alone opens
 * the home page.
 */
export function deepLinkTarget(link: string, quireUrl: string): string | null {
  if (typeof link !== 'string' || link.length > MAX_LENGTH) return null;
  // An http(s) URL reads `\` as `/`, so a backslash could smuggle in a path the checks below never saw; the URL
  // parser drops tabs and newlines, which could join a `.` and a `.` the raw check below saw apart.
  if (link.includes('\\') || /[\t\n\r]/.test(link)) return null;
  // Dot segments (`..`, and `%2e%2e`, which an http(s) URL also resolves) are refused as written: the parser
  // would otherwise resolve some of them before the checks below see the path.
  const rawPath = link.slice(SCHEME.length + 1).split(/[?#]/)[0] ?? '';
  if (rawPath.split('/').some((s) => /^(?:\.|%2e){1,2}$/i.test(s))) return null;
  let url: URL;
  let base: URL;
  try {
    url = new URL(link);
    base = new URL(quireUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${SCHEME}:`) return null;
  // `quire://user:pass@host:1/…` has no meaning here; refuse it rather than guess.
  if (url.username || url.password || url.port) return null;

  // In `quire://courses/x` the first segment parses as the host; put it back in front of the path.
  const rest = url.pathname.replace(/^\/+/, '');
  const joined = url.host ? `/${url.host}${rest ? `/${rest}` : ''}` : `/${rest}`;
  // Collapse repeated slashes so the path can never read as `//other-host`.
  const pathname = joined.replace(/\/{2,}/g, '/');
  // Compare segments decoded, as the server will read them: `%61pi` is `api`.
  const parts = pathname.split('/').filter(Boolean).map(decoded);
  if (parts.some((seg) => seg === null)) return null;
  const segments = parts as string[];
  // Dot segments again as parsed: the host can come out as `.` or `..` from forms the raw check cannot see
  // (`quire://@../api`, `quire://..:/api`). A decoded `/` (or `\`, which some servers read as `/`) would split a
  // segment the server reads as two.
  if (segments.some((seg) => seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\')))
    return null;
  const first = segments[0]?.toLowerCase();
  if (first && BLOCKED.has(first)) return null;
  if (first === 'research' && segments[1]?.toLowerCase() === 'mcp') return null;

  const prefix = base.pathname.replace(/\/+$/, '');
  let target: URL;
  try {
    target = new URL(`${base.origin}${prefix}${pathname}${url.search}${url.hash}`);
  } catch {
    return null;
  }
  // Backstop: the page URL must keep the checked path exactly. Anything the http(s) parser rewrites (a dot segment
  // it resolves) means the checks above saw a different path, so the link is refused.
  if (target.origin !== base.origin || target.pathname !== `${prefix}${pathname}`) return null;
  return target.toString();
}

/** A path segment percent-decoded, or `null` when it does not decode (a malformed escape). */
function decoded(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** The first `quire:` link in a process's arguments (Windows and Linux pass the link on the command line). */
export function deepLinkFromArgv(argv: readonly string[]): string | undefined {
  return argv.find((a) => typeof a === 'string' && a.toLowerCase().startsWith(`${SCHEME}:`));
}
