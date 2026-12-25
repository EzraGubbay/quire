/** Relative time as the Lemida panel and status dot phrase it. */
export const ago = (iso: string | null): string => {
  if (!iso) return 'never';
  const d = Date.parse(iso);
  if (!Number.isFinite(d)) return 'never';
  const mins = Math.round((Date.now() - d) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
};
