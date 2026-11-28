// Test-only builders for pdf-v2 pages: lines with geometry, and whole synthetic documents.
import type { FigurePlacement, PdfLine, PdfV2PageInput } from './pdf-v2';

export const A4 = { width: 595, height: 842 };

export function line(
  text: string,
  y: number,
  o: { fs?: number; x0?: number; segments?: PdfLine['segments'] } = {},
): PdfLine {
  const fs = o.fs ?? 10;
  const x0 = o.x0 ?? 72;
  return {
    text,
    y,
    x0,
    x1: x0 + text.length * 0.5 * fs,
    fs,
    ...(o.segments ? { segments: o.segments } : {}),
  };
}

export function page(
  pageNo: number,
  lines: PdfLine[],
  o: { placements?: FigurePlacement[]; width?: number; height?: number; math?: boolean } = {},
): PdfV2PageInput {
  return {
    pageNo,
    width: o.width ?? A4.width,
    height: o.height ?? A4.height,
    text: lines.map((l) => l.text).join('\n'),
    lines,
    math: o.math ?? false,
    unmapped: 0,
    placements: o.placements ?? [],
  };
}

/** A body line in the middle of the page, so it is never a running line. */
export const body = (text: string, y = 600): PdfLine => line(text, y);

/** N pages, each with one body line `Body <n>`; `extra(n)` adds lines to page n. */
export function deck(
  n: number,
  extra: (pageNo: number) => PdfLine[] = () => [],
  placements: (pageNo: number) => FigurePlacement[] = () => [],
): PdfV2PageInput[] {
  return Array.from({ length: n }, (_, i) =>
    page(i + 1, [body(`Body ${i + 1}`), ...extra(i + 1)], { placements: placements(i + 1) }),
  );
}
