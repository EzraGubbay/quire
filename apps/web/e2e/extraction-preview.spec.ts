import { expect, type Page, test } from '@playwright/test';
import { tinyPdf } from '../src/lib/testing/tiny-pdf';
import { para, run, sp, tinyPptx } from '../src/lib/testing/tiny-pptx';

/** React is live (clicks before hydration are dropped, noticeably on a dev server). */
const hydrated = (page: Page) => page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' });

async function createCourse(page: Page, name: string) {
  await page.goto('/courses');
  await hydrated(page);
  await page.getByRole('button', { name: 'New course' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Create course' }).click();
  await expect(page).toHaveURL(/\/c\/[^/]+\/overview$/);
  const slug = page.url().match(/\/c\/([^/]+)\//)?.[1];
  if (!slug) throw new Error('no course slug');
  return slug;
}

const BOX = { x: 838200, y: 1825625, cx: 10515600, cy: 1325563 };
const HEBREW = 'שלום עולם';

// Three slides, the middle one hidden, so the deck has two PDF pages. Page 1 of the PDF says something else than
// slide 1 does; page 2 matches slide 3.
const deck = tinyPptx([
  { shapes: [sp([para('int *p = 0;'), para([run(HEBREW)])], { box: BOX })] },
  { shapes: [sp([para('hidden slide')], { box: BOX })], show: false },
  { shapes: [sp([para('Closing remarks')], { box: BOX })] },
]);
const line = (glyphs: string) => ({ font: 'body', size: 12, x: 50, y: 780, glyphs });
const rendering = tinyPdf([{ runs: [line('Rendered page one')] }, { runs: [line('Closing remarks')] }]);

test('the extraction preview compares the current text with the new text per page', async ({ page }) => {
  const slug = await createCourse(page, `E2E extraction ${Date.now()}`);

  // A deck with its original but no rendering yet (no conversion service in e2e).
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Add decks' }).click(),
  ]);
  await chooser.setFiles({
    name: 'Lecture 1 - shadow.pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    buffer: Buffer.from(deck),
  });
  await page.waitForURL(new RegExp(`/c/${slug}/lectures/[^/]+$`), { timeout: 30_000 });
  await page.locator('a[href*="?doc="]').first().click();
  await page.getByLabel('PDF file').setInputFiles({
    name: 'render.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(rendering),
  });

  // The background job runs in the server; the table shows it finish.
  await page.goto(`/c/${slug}/settings/extraction`);
  const row = page.getByTestId('extraction-row');
  await expect(async () => {
    await page.reload();
    await expect(row).toHaveAttribute('data-state', 'done', { timeout: 1_000 });
  }).toPass({ timeout: 60_000 });

  // The per-page comparison.
  await row.getByRole('link').click();
  await expect(page).toHaveURL(/\/settings\/extraction\?doc=/);
  await expect(page.getByTestId('extraction-page')).toHaveCount(2);
  const first = page.locator('[data-testid="extraction-page"][data-page="1"]');
  await expect(first).toHaveAttribute('data-differs', 'true');
  await expect(first.getByTestId('extraction-v2')).toContainText('int *p = 0;');
  await expect(first.getByTestId('extraction-v2')).toHaveAttribute('dir', 'auto');
  await expect(first.getByTestId('extraction-v1')).toContainText('Rendered page one');
  const second = page.locator('[data-testid="extraction-page"][data-page="2"]');
  await expect(second).toHaveAttribute('data-differs', 'false');

  // Only the differing pages.
  await page.getByTestId('extraction-only-diff').click();
  await expect(page).toHaveURL(/only=diff/);
  await expect(page.getByTestId('extraction-page')).toHaveCount(1);
  await expect(page.getByTestId('extraction-page')).toHaveAttribute('data-page', '1');

  // The course Settings panel counts the deck and its buttons answer.
  await page.goto(`/c/${slug}/settings`);
  await hydrated(page);
  await expect(page.getByTestId('extraction-counts')).toContainText('1 done');
  await page.getByTestId('extraction-reextract').click();
  await expect(page.getByTestId('extraction-result')).toContainText('up to date 1');
  await page.getByTestId('extraction-cancel').click();
  await expect(page.getByTestId('extraction-result')).toContainText('Cancelled 0 queued.');
});
