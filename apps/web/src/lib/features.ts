import type { Platform } from './platform';

export type Level = 'on' | 'lite' | 'off';
type Row = { phone: Level; tablet?: Level; desktop: Level };

/**
 * Feature availability per platform. Code is the source of truth; tablet inherits desktop unless set.
 * Rule: phone is for capture and lookup; a feature is phone-off if it needs a wide canvas, precise pointer
 * selection, or long-form typing; lite when its read half is still valuable on a phone.
 */
export const FEATURES = {
  overview: { phone: 'on', desktop: 'on' },
  'documents.list': { phone: 'on', desktop: 'on' },
  'documents.viewer': { phone: 'lite', desktop: 'on' },
  'documents.annotate': { phone: 'off', desktop: 'on' },
  'documents.import': { phone: 'on', desktop: 'on' },
  'documents.edit': { phone: 'off', desktop: 'on' },
  'notes.read': { phone: 'on', desktop: 'on' },
  'notes.edit': { phone: 'lite', desktop: 'on' },
  graph: { phone: 'off', desktop: 'on' },
  /** Hand-built mind map (forest). Wide canvas + precise/touch pointer: desktop and iPad (tablet), not phone. */
  mindmap: { phone: 'off', tablet: 'on', desktop: 'on' },
  sources: { phone: 'on', desktop: 'on' },
  experiments: { phone: 'lite', desktop: 'on' },
  chat: { phone: 'on', desktop: 'on' },
  ask: { phone: 'on', desktop: 'on' },
  discover: { phone: 'on', desktop: 'on' },
  palette: { phone: 'off', desktop: 'on' },
  'settings.full': { phone: 'lite', desktop: 'on' },
  /** Fullscreen reader: no app bar, bottom bar on tap, sheets for annotations and actions. */
  'reader.immersive': { phone: 'on', desktop: 'off' },
  /** Pinch / double-tap / button zoom in the document reader. */
  'reader.zoom': { phone: 'on', desktop: 'on' },
  /** Meta flag: show the read-only feature-flags table in Settings. */
  'settings.flags': { phone: 'off', tablet: 'off', desktop: 'on' },
  /** Courses: lectures and recitations lists; the detail page is the reader. */
  sessions: { phone: 'lite', desktop: 'on' },
  /** Lecture page with the raw note beside the slides (needs a wide canvas). */
  'sessions.split': { phone: 'off', desktop: 'on' },
  /** Synthesize a raw note with the model (dialog with cost estimate). */
  'notes.synthesize': { phone: 'off', desktop: 'on' },
  /** Homework list, checklist, grades. */
  homework: { phone: 'on', desktop: 'on' },
  /** Tests list, answer reveal and marking. */
  tests: { phone: 'on', desktop: 'on' },
  /** Generating weekly / tri-weekly tests. */
  'tests.generate': { phone: 'off', desktop: 'on' },
  /** Course indexes (tree, relation map, ...), read-only: phone-width views, so phone is on. Editing gets its own flag. */
  indexes: { phone: 'on', desktop: 'on' },
  /**
   * Correct an index entry or accept a draft in place. On for phone as well, against the rule above: corrections
   * are short-form (a wrong unit, a typo, a bad cell), the editor is a plain form with no canvas or dragging, and the
   * phone is where indexes are studied and so where mistakes are noticed. The server action checks this flag too.
   */
  'indexes.edit': { phone: 'on', desktop: 'on' },
  /** Lemida sync panel: agent status, course mapping, review queue (needs a wide canvas). */
  'lemida.sync': { phone: 'off', tablet: 'off', desktop: 'on' },
} as const satisfies Record<string, Row>;

export type FeatureKey = keyof typeof FEATURES;
export const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[];

export const FEATURE_LABEL: Record<FeatureKey, string> = {
  overview: 'Overview',
  'documents.list': 'Documents list and folders',
  'documents.viewer': 'Document viewer',
  'documents.annotate': 'Text-selection annotations',
  'documents.import': 'Add documents (upload, arXiv, DOI, URL)',
  'documents.edit': 'Markdown document editor',
  'notes.read': 'Notes',
  'notes.edit': 'Note editing',
  graph: 'Graph',
  mindmap: 'Mind map',
  sources: 'Sources',
  experiments: 'Experiments',
  chat: 'Chat',
  ask: 'Ask',
  discover: 'Discover',
  palette: 'Command palette (⌘K)',
  'settings.full': 'Full settings',
  'reader.immersive': 'Immersive reader (bottom bar, sheets)',
  'reader.zoom': 'Reader zoom',
  'settings.flags': 'Feature-flags table (meta)',
  sessions: 'Lectures and recitations',
  'sessions.split': 'Lecture page with side-by-side note',
  'notes.synthesize': 'Synthesize notes',
  homework: 'Homework',
  tests: 'Tests',
  'tests.generate': 'Generate tests',
  indexes: 'Indexes',
  'indexes.edit': 'Edit indexes in place',
  'lemida.sync': 'Lemida sync',
};

type Overrides = Partial<Record<FeatureKey, Partial<Record<Platform, Level>>>>;

/** Emergency overrides from the environment: QUIRE_FEATURES_JSON='{"graph":{"desktop":"off"}}'. */
export function envOverrides(json = process.env.QUIRE_FEATURES_JSON): Overrides {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json) as Overrides;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function featureLevel(
  key: FeatureKey,
  platform: Platform,
  overrides: Overrides = envOverrides(),
): Level {
  const o = overrides[key]?.[platform] ?? (platform === 'tablet' ? overrides[key]?.desktop : undefined);
  if (o) return o;
  const row: Row = FEATURES[key];
  if (platform === 'tablet') return row.tablet ?? row.desktop;
  return row[platform];
}

export const isOn = (key: FeatureKey, platform: Platform): boolean => featureLevel(key, platform) !== 'off';

/** Resolved matrix, for the flags table and for shipping to the client once. */
export function featureMatrix(
  overrides: Overrides = envOverrides(),
): Record<FeatureKey, Record<Platform, Level>> {
  const out = {} as Record<FeatureKey, Record<Platform, Level>>;
  for (const k of FEATURE_KEYS)
    out[k] = {
      phone: featureLevel(k, 'phone', overrides),
      tablet: featureLevel(k, 'tablet', overrides),
      desktop: featureLevel(k, 'desktop', overrides),
    };
  return out;
}
