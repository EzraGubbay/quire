import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';

const samplePdf = fileURLToPath(new URL('./fixtures/sample.pdf', import.meta.url));
const tenPagesPdf = fileURLToPath(new URL('./fixtures/ten-pages.pdf', import.meta.url));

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

/** Submits the new-lecture dialog and returns it, without waiting for the outcome. */
async function submitLecture(page: Page, slug: string, number: string) {
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  await page.getByRole('button', { name: 'Lecture', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Number').fill(number);
  await dialog.getByRole('button', { name: /Create lecture/ }).click();
  return dialog;
}

async function addLecture(page: Page, slug: string, number: string) {
  await submitLecture(page, slug, number);
  await page.waitForURL(new RegExp(`/c/${slug}/lectures/[^/]+$`), { timeout: 30_000 });
}

test('session check refuses a duplicate number, moves a deck from the list and lists the mismatch', async ({
  page,
}) => {
  const slug = await createCourse(page, `E2E session check ${Date.now()}`);

  // A new course has nothing to report.
  await page.goto(`/c/${slug}/settings`);
  await hydrated(page);
  await expect(page.getByTestId('session-check-empty')).toHaveText('No issues found.');

  // Drop a deck: Lecture 1 "sample", holding a deck titled "Lecture 1 — sample".
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Add decks' }).click(),
  ]);
  await chooser.setFiles(samplePdf);
  await page.waitForURL(new RegExp(`/c/${slug}/lectures/[^/]+$`), { timeout: 30_000 });

  // A second Lecture 1 is refused and the dialog stays open; then add a Lecture 5.
  const refused = await submitLecture(page, slug, '1');
  await expect(refused).toContainText('Lecture 1 already exists.');
  await expect(refused).toBeVisible();
  await addLecture(page, slug, '5');

  // Move the deck into Lecture 5 from the list; the dialog warns and still moves.
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  const targetRow = page.getByTestId('session-row').filter({ hasText: 'Lecture 5' });
  await expect(targetRow).toContainText('no files');
  await page
    .getByTestId('lectures-list')
    .getByRole('button', { name: /^Move / })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /Lecture 5\b/ }).check();
  await dialog.getByTestId('move-deck-go').click();
  await expect(dialog.getByTestId('move-deck-warning')).toBeVisible();
  // The dropped sample.pdf is titled "Lecture 1 — sample", so moving it to another lecture warns.
  await expect(dialog.getByTestId('move-deck-warning')).toContainText('looks like Lecture 1');
  await dialog.getByTestId('move-deck-done').click();
  // The deck now lives under the formerly empty lecture.
  await expect(targetRow).toContainText('1 file');

  await page.goto(`/c/${slug}/settings`);
  await hydrated(page);
  const panel = page.getByTestId('session-check');
  await expect(page.getByTestId('session-check-counts')).toContainText('2 problems · 1 notice');
  const group = (kind: string) => panel.locator(`[data-testid="session-check-group"][data-kind="${kind}"]`);
  await expect(group('duplicate_number')).toHaveCount(0);
  const mismatch = group('file_number_mismatch').getByTestId('session-anomaly');
  await expect(mismatch).toContainText('Title "Lecture 1 — sample" names Lecture 1, but it is in');
  await expect(mismatch).toContainText('Lecture 5');
  await expect(group('title_from_other_file').getByTestId('session-anomaly')).toHaveCount(1);
  await expect(group('empty_session').getByTestId('session-anomaly')).toHaveCount(1);
  await expect(panel.getByTestId('repair-open')).toHaveCount(3);

  // The all-courses summary links here.
  await page.goto('/settings');
  await hydrated(page);
  const row = page.getByTestId('session-check-summary').locator(`[data-slug="${slug}"]`);
  await expect(row.locator('td').nth(1)).toHaveText('2');
  await expect(row.locator('td').nth(2)).toHaveText('0');
  await row.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/c/${slug}/settings#session-check$`));
  await expect(panel).toBeVisible();
});

/** Drop one deck on the lectures list; it becomes a session of its own. */
async function dropDeck(page: Page, slug: string, file: string) {
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Add decks' }).click(),
  ]);
  await chooser.setFiles(file);
  await page.waitForURL(new RegExp(`/c/${slug}/lectures/[^/]+$`), { timeout: 30_000 });
}

async function editSession(
  page: Page,
  slug: string,
  rowText: string,
  fields: { number?: string; title?: string },
  refusal?: string,
) {
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  await page
    .getByTestId('session-row')
    .filter({ hasText: rowText })
    .getByRole('button', { name: /^Edit / })
    .click();
  const dialog = page.getByRole('dialog');
  if (fields.number !== undefined) await dialog.getByLabel('Number').fill(fields.number);
  if (fields.title !== undefined) await dialog.getByLabel('Title').fill(fields.title);
  await dialog.getByRole('button', { name: 'Save' }).click();
  if (refusal) await expect(dialog).toContainText(refusal);
  else await expect(dialog).toBeHidden();
}

test('session repair: preview, apply, undo and a stale preview', async ({ page, context }) => {
  const slug = await createCourse(page, `E2E session repair ${Date.now()}`);

  // Two lectures, one deck each. Renumbering the second onto the first is refused.
  await dropDeck(page, slug, samplePdf);
  await dropDeck(page, slug, tenPagesPdf);
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  const rows = page.getByTestId('session-row');
  await expect(rows).toHaveCount(2);
  await editSession(page, slug, 'ten-pages', { number: '1' }, 'Lecture 1 already exists.');

  // Move the Lecture 2 deck into Lecture 1: now its title names a number it is not in.
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  await page
    .getByTestId('lectures-list')
    .getByRole('button', { name: /^Move .*ten-pages/ })
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /Lecture 1\b/ }).check();
  await dialog.getByTestId('move-deck-go').click();
  await expect(dialog.getByTestId('move-deck-warning')).toBeVisible();
  await dialog.getByTestId('move-deck-done').click();
  await page.goto(`/c/${slug}/lectures`);
  await expect(rows.filter({ hasText: '2 files' })).toHaveCount(1);

  // The check lists the mismatch.
  await page.goto(`/c/${slug}/settings`);
  await hydrated(page);
  const panel = page.getByTestId('session-check');
  const mismatch = panel.locator('[data-testid="session-anomaly"][data-kind="file_number_mismatch"]');
  await expect(mismatch).toContainText('names Lecture 2, but it is in');

  // Preview lists the steps and changes nothing.
  await mismatch.getByTestId('repair-open').click();
  await expect(mismatch.getByTestId('repair-steps')).toContainText('Move');
  await expect(mismatch.getByTestId('repair-steps')).toContainText('to Lecture 2');
  await expect(mismatch.getByTestId('repair-summary')).toContainText('move 1 file');
  await expect(mismatch.getByTestId('repair-effect')).toContainText('This fixes the issue.');
  await expect(panel.getByTestId('session-repair')).toHaveCount(0);

  // Apply needs a second click; then the mismatch is gone and each session holds one file.
  await mismatch.getByTestId('repair-apply').click();
  await mismatch.getByTestId('repair-confirm').click();
  await expect(panel.locator('[data-kind="file_number_mismatch"]')).toHaveCount(0);
  await expect(panel.getByTestId('session-repair')).toHaveCount(1);
  await page.goto(`/c/${slug}/lectures`);
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: '1 file' })).toHaveCount(2);

  // The all-courses summary follows: a course with nothing to report has no row.
  await page.goto('/settings');
  await hydrated(page);
  const summary = page.getByTestId('session-check-summary');
  await expect(summary).toBeVisible();
  await expect(summary.locator(`[data-slug="${slug}"]`)).toHaveCount(0);

  // Undo puts the deck back into Lecture 1.
  await page.goto(`/c/${slug}/settings`);
  await hydrated(page);
  await expect(panel.getByTestId('repair-undo')).toBeEnabled();
  await panel.getByTestId('repair-undo').click();
  await expect(mismatch).toHaveCount(1);
  await expect(panel.getByTestId('session-repair')).toHaveAttribute('data-undone', 'true');
  await page.goto(`/c/${slug}/lectures`);
  await expect(rows.filter({ hasText: '2 files' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'no files' })).toHaveCount(1);

  // A stale preview: edit a session after the preview, then apply.
  await page.goto(`/c/${slug}/settings`);
  await hydrated(page);
  await mismatch.getByTestId('repair-open').click();
  await mismatch.getByTestId('repair-apply').click();
  await expect(mismatch.getByTestId('repair-confirm')).toBeVisible();
  const other = await context.newPage();
  await editSession(other, slug, 'sample', { title: 'renamed meanwhile' });
  await other.close();
  await mismatch.getByTestId('repair-confirm').click();
  await expect(mismatch.getByTestId('repair-error')).toContainText('data changed since the preview');
  await expect(mismatch.getByTestId('repair-repreview')).toBeVisible();
  // Nothing was applied: Lecture 1 still holds both files.
  await page.goto(`/c/${slug}/lectures`);
  await expect(rows.filter({ hasText: '2 files' })).toHaveCount(1);
});

test('session repair: attach an unnumbered deck through the picker, then undo', async ({ page }) => {
  const slug = await createCourse(page, `E2E session attach ${Date.now()}`);
  await addLecture(page, slug, '2');
  // A deck dropped into Lecture 1, then unassigned: it is loose, and its title names Lecture 1.
  await dropDeck(page, slug, samplePdf);
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  await page
    .getByTestId('lectures-list')
    .getByRole('button', { name: /^Move / })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Unassign' }).check();
  await dialog.getByTestId('move-deck-go').click();
  await expect(dialog).toBeHidden();

  await page.goto(`/c/${slug}/settings`);
  await hydrated(page);
  const panel = page.getByTestId('session-check');
  const deck = panel.locator('[data-testid="session-anomaly"][data-kind="unnumbered_deck"]');
  await expect(deck).toHaveCount(1);
  await deck.getByTestId('repair-open').click();
  // The picker is offered even though a default plan exists, so a wrong default can be overridden.
  await deck.getByTestId('repair-attach').selectOption({ label: 'Lecture 2' });
  await expect(deck.getByTestId('repair-steps')).toContainText('to Lecture 2');
  await deck.getByTestId('repair-apply').click();
  await deck.getByTestId('repair-confirm').click();
  await expect(panel.locator('[data-kind="unnumbered_deck"]')).toHaveCount(0);
  await page.goto(`/c/${slug}/lectures`);
  await expect(page.getByTestId('session-row').filter({ hasText: 'Lecture 2' })).toContainText('1 file');

  await page.goto(`/c/${slug}/settings`);
  await hydrated(page);
  await panel.getByTestId('repair-undo').click();
  await expect(panel.locator('[data-testid="session-anomaly"][data-kind="unnumbered_deck"]')).toHaveCount(1);
  await page.goto(`/c/${slug}/lectures`);
  await expect(page.getByTestId('session-row').filter({ hasText: 'Lecture 2' })).toContainText('no files');
});
