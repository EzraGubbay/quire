import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { createCourse, hydrated } from './helpers';

const samplePdf = fileURLToPath(new URL('./fixtures/sample.pdf', import.meta.url));

// Moving a deck from the lectures list (warning + the target row's file count) is covered in session-check.spec.ts.
test('moving the last deck off a session page shows the attach warning (#162)', async ({ page }) => {
  const slug = await createCourse(page, `E2E move page ${Date.now()}`);

  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Add decks' }).click(),
  ]);
  await chooser.setFiles(samplePdf);
  await page.waitForURL(new RegExp(`/c/${slug}/lectures/[^/]+$`), { timeout: 30_000 });
  const firstLectureUrl = page.url();

  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  await page.getByRole('button', { name: 'Lecture', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const targetNum = await dialog.getByLabel('Number').inputValue();
  await dialog.getByRole('button', { name: /Create lecture/ }).click();
  await page.waitForURL(new RegExp(`/c/${slug}/lectures/[^/]+$`), { timeout: 30_000 });

  // Back on the first lecture's page, move its only deck to the other lecture.
  await page.goto(firstLectureUrl);
  await hydrated(page);
  await page.getByRole('button', { name: /^Move deck / }).click();
  await dialog.getByRole('radio', { name: new RegExp(`Lecture ${targetNum}\\b`) }).check();
  await dialog.getByTestId('move-deck-go').click();

  // The page re-renders without a deck, but the dialog (and its warning) must survive.
  await expect(dialog.getByTestId('move-deck-warning')).toContainText('looks like Lecture 1');
  await dialog.getByTestId('move-deck-done').click();
  await expect(page.getByText('No deck yet')).toBeVisible();
});
