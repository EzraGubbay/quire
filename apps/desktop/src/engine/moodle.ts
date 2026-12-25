// Pure parsing of Moodle (Lemida) pages. No network, no browser — unit-testable against saved HTML.
// Ported verbatim from the former lemida-agent's src/moodle.js into TypeScript so it compiles to CommonJS and
// loads in the Electron main process via `require` (no ESM-in-CJS runtime hazard). Targets the Boost layout.
import { type HTMLElement, parse } from 'node-html-parser';

export interface Resource {
  name: string;
  href: string;
  moduleType: string;
  sectionTitle: string;
}

/** Collapse whitespace and drop Moodle's visually-hidden " File"/" Folder" suffixes. */
export function clean(text: string | null | undefined): string {
  return (text ?? '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

/** Resolve a possibly-relative href against the page URL. */
export function absolute(href: string | null | undefined, baseUrl: string): string {
  if (!href) return '';
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return href;
  }
}

/** Moodle activity module type: from the `modtype_x` class, else from `/mod/x/` in the href. */
export function moduleTypeOf(activityEl: HTMLElement | null, href: string): string {
  const cls = activityEl?.getAttribute('class') ?? '';
  const m = cls.match(/modtype_(\w+)/);
  if (m?.[1]) return `mod_${m[1]}`;
  const h = href.match(/\/mod\/(\w+)\//);
  return h?.[1] ? `mod_${h[1]}` : '';
}

const SECTION_HEADING = '.sectionname, h3.sectionname, [data-for="section_title"], h3, h4';
// Moodle 4.x renders activities as <div class="activity …">; older/other modules use <li class="activity">.
const ACTIVITY = 'li.activity, div.activity, [data-region="activity"], li.activity-wrapper';
const MOD_LINK = 'a[href*="/mod/"]';

/**
 * Course-page activities as { name, href, moduleType, sectionTitle }, de-duplicated by href.
 * Walks each section so every activity carries the heading it sat under (often Hebrew).
 */
export function parseMoodleCourse(html: string, baseUrl = 'https://lemida.biu.ac.il/'): Resource[] {
  const root = parse(html);
  const out: Resource[] = [];
  const seen = new Set<string>();
  const push = (el: HTMLElement, sectionTitle: string) => {
    const a = el.querySelector(MOD_LINK);
    if (!a) return;
    const href = absolute(a.getAttribute('href'), baseUrl);
    if (!href || seen.has(href)) return;
    seen.add(href);
    const nameEl = el.querySelector('.instancename') ?? a;
    // Moodle appends a visually-hidden " File"/" Folder"/… label inside the name; drop it.
    for (const hidden of nameEl.querySelectorAll('.accesshide, .visually-hidden, .sr-only')) hidden.remove();
    out.push({
      name: clean(nameEl.text),
      href,
      moduleType: moduleTypeOf(el, href),
      sectionTitle,
    });
  };

  let sections = root.querySelectorAll('li.section, li[id^="section-"], [data-for="section"]');
  if (sections.length === 0) sections = root.querySelectorAll('.course-section');
  if (sections.length > 0) {
    for (const section of sections) {
      const heading = section.querySelector(SECTION_HEADING);
      const sectionTitle = clean(heading?.text);
      for (const act of section.querySelectorAll(ACTIVITY)) push(act, sectionTitle);
    }
  }
  // Fallback: a theme we didn't recognise — scan every activity, no section context.
  if (out.length === 0) {
    for (const act of root.querySelectorAll(ACTIVITY)) push(act, '');
  }

  // The course-index drawer lists every activity flat (grouped by section), including files inside
  // collapsed Moodle-4.5 subsections that never render in the main content region. Merge those in.
  const idx = root.querySelector('.courseindex') ?? root;
  for (const section of idx.querySelectorAll('.courseindex-section')) {
    const t = section.querySelector(
      '.courseindex-section-title, [data-for="section_item"], .courseindex-name',
    );
    // Drop the expand/collapse toggle and hidden labels so the heading isn't prefixed with UI text.
    if (t)
      for (const x of t.querySelectorAll('button, svg, .accesshide, .visually-hidden, .sr-only')) x.remove();
    const sectionTitle = clean(t?.text);
    for (const a of section.querySelectorAll('a[href*="/mod/"]')) {
      const href = absolute(a.getAttribute('href'), baseUrl);
      if (!href || seen.has(href)) continue;
      seen.add(href);
      out.push({ name: clean(a.text), href, moduleType: moduleTypeOf(a, href), sectionTitle });
    }
  }
  return out;
}

/** pluginfile download links on a folder or assignment page, as absolute URLs (de-duplicated). */
export function parsePluginfileLinks(html: string, baseUrl: string): string[] {
  const root = parse(html);
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const a of root.querySelectorAll('a[href*="/pluginfile.php/"]')) {
    const href = absolute(a.getAttribute('href'), baseUrl);
    // Skip the "download folder as zip" control; we pull the individual files.
    if (/folder\/download\.php/.test(href)) continue;
    if (href && !seen.has(href)) {
      seen.add(href);
      urls.push(href);
    }
  }
  return urls;
}

/** The first pluginfile/embedded file link on a mod/resource page that shows a download instead of the file. */
export function parseResourceWorkaround(html: string, baseUrl: string): string {
  const [first] = parsePluginfileLinks(html, baseUrl);
  if (first) return first;
  const root = parse(html);
  const obj = root.querySelector('object[data], iframe[src*="/pluginfile.php/"], embed[src]');
  const src = obj?.getAttribute('data') ?? obj?.getAttribute('src');
  return src ? absolute(src, baseUrl) : '';
}

// Content-Disposition / URL file-name decoding lives in an electron-free module of its own (Hebrew names
// arrive as UTF-8 bytes read as Latin-1; see filename.ts). Re-exported so existing importers keep working.
export { filenameFrom } from './filename';

/** URLs under these paths on the Lemida host mean the session is gone / a bot wall. */
const AUTH_WALL = [/\/login\//i, /login\.microsoftonline\.com/i, /perfdrive\.com/i, /validate\.perfdrive/i];
export function isAuthWall(url: string | null | undefined): boolean {
  return AUTH_WALL.some((re) => re.test(url ?? ''));
}

/** DOM signals gathered in-page to decide whether a Moodle page is signed in. */
export interface LoginSignals {
  /** `document.body.className` — Moodle marks it `userloggedin` / `notloggedin`. */
  bodyClass: string;
  hasLogout: boolean;
  hasLogin: boolean;
  hasAvatar: boolean;
}

/**
 * In-page script that gathers `LoginSignals`. Read-only. Shared by the embedded sign-in window and the passkey
 * browser hand-off, so both judge "signed in" the same way.
 */
export const LOGIN_SIGNALS_SCRIPT = `(() => ({
        bodyClass: document.body ? document.body.className : '',
        hasLogout: !!document.querySelector('a[href*="/login/logout.php"]'),
        hasLogin: !!document.querySelector('a[href*="/login/index.php"]'),
        hasAvatar: !!document.querySelector('.usermenu .userbutton, .userpicture, img.userpicture, [data-region="user-menu-toggle"]'),
      }))()`;

/**
 * Decide whether a Lemida/Moodle page is signed in, from the URL and a few DOM signals.
 *
 * The earlier check keyed solely on a `logout.php` link being present and an `index.php` login link being
 * absent. That is brittle — a theme that tucks the logout link behind a user-menu it renders lazily, or
 * labels it differently, reads as "not signed in", so the sign-in window never recognises success, times out,
 * and reports the session as not-connected. Moodle itself is the authority: it sets `userloggedin` /
 * `notloggedin` on `<body>` on every themed page. Prefer that, and keep the link/avatar heuristics as
 * fallbacks for pages (or a stray redirect) that don't carry the body class. Pure so it can be unit-tested
 * without a live page.
 */
export function decideLoggedIn(url: string | null | undefined, s: LoginSignals): boolean {
  if (isAuthWall(url)) return false;
  const classes = s.bodyClass.split(/\s+/);
  if (classes.includes('notloggedin')) return false;
  if (classes.includes('userloggedin')) return true;
  // Themes without the body class: a logout link, or a user-menu avatar, with no login link in sight.
  if (s.hasLogout && !s.hasLogin) return true;
  if (s.hasAvatar && !s.hasLogin) return true;
  return false;
}
