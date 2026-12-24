// The text `document_pages` should hold when search, embeddings and chat read the v2 extraction. Pure: the
// database writes live with the callers.
import type { Extraction } from './store';

export interface PageRow {
  pageNo: number;
  text: string;
}

const byPage = (a: PageRow, b: PageRow) => a.pageNo - b.pageNo;

/**
 * The rows a document should hold. `upload` is the text written at upload; `ex` is the v2 extraction to use
 * (`pickV2Source`), or undefined for none. With one, the result covers pages 1 to `pageCount`: the v2 text, or
 * the upload text where v2 has nothing. MCP instead shows a figure header for a blank flagged slide; search and
 * embeddings are better off with any text than none.
 */
export function desiredPages(pageCount: number, upload: readonly PageRow[], ex?: Extraction): PageRow[] {
  if (!ex) return upload.map(({ pageNo, text }) => ({ pageNo, text })).sort(byPage);
  const v2 = new Map(ex.pages.map((p) => [p.pageNo, p.text]));
  const old = new Map(upload.map((p) => [p.pageNo, p.text]));
  return Array.from({ length: pageCount }, (_, i) => {
    const pageNo = i + 1;
    const text = v2.get(pageNo);
    return { pageNo, text: text?.trim() ? text : (old.get(pageNo) ?? '') };
  });
}

/** Whether two sets of rows hold the same text on the same pages, in any order. */
export function samePages(a: readonly PageRow[], b: readonly PageRow[]): boolean {
  if (a.length !== b.length) return false;
  const y = [...b].sort(byPage);
  return [...a].sort(byPage).every((p, i) => p.pageNo === y[i]?.pageNo && p.text === y[i]?.text);
}
