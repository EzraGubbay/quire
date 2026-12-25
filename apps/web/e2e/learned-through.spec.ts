import { expect, type Page, test } from '@playwright/test';
import { createCourse, hydrated } from './helpers';

async function addLecture(page: Page, slug: string, title: string) {
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  await page.getByRole('button', { name: 'Lecture', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Title').fill(title);
  await dialog.getByRole('button', { name: /Create lecture/ }).click();
  await page.waitForURL(new RegExp(`/c/${slug}/lectures/[^/]+$`), { timeout: 30_000 });
}

test('learned-through marker: dims later rows, shows on the overview, survives saving the course details, preselects the weekly test', async ({
  page,
}) => {
  const slug = await createCourse(page, `E2E learned ${Date.now()}`);
  for (const title of ['Alpha', 'Beta', 'Gamma']) await addLecture(page, slug, title);

  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  const rows = page.getByTestId('session-row');
  await expect(rows).toHaveCount(3);
  await expect(page.getByText('not learned yet')).toHaveCount(0);

  // Mark lecture 2: the third row is dimmed and tagged.
  const mark = rows.filter({ hasText: 'Beta' }).getByRole('button', { name: 'Learned up to here' });
  await mark.click();
  await expect(mark).toHaveAttribute('aria-pressed', 'true');
  await expect(rows.filter({ hasText: 'Gamma' })).toContainText('not learned yet');
  await expect(rows.filter({ hasText: 'Gamma' })).toHaveAttribute('data-learned', 'no');
  await expect(rows.filter({ hasText: 'Beta' })).toHaveAttribute('data-learned', 'yes');
  await expect(page.getByText('not learned yet')).toHaveCount(1);

  // The overview shows the marker.
  await page.goto(`/c/${slug}/overview`);
  await expect(page.getByTestId('learned-through')).toHaveText('Learned through lecture 2');

  // Saving the course details (the real settings form) keeps the marker.
  await page.goto(`/c/${slug}/settings`);
  await hydrated(page);
  await page.getByLabel('Course code').fill('X-101');
  await page.getByRole('button', { name: 'Save course' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await page.goto(`/c/${slug}/overview`);
  await expect(page.getByTestId('learned-through')).toHaveText('Learned through lecture 2');

  // The weekly test dialog pre-selects lectures 1-2 only.
  await page.goto(`/c/${slug}/tests`);
  await hydrated(page);
  await page.getByRole('button', { name: 'Weekly test', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('checkbox', { name: /Lecture 1/ })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: /Lecture 2/ })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: /Lecture 3/ })).not.toBeChecked();
  await page.keyboard.press('Escape');

  // Clicking the marked row again clears the marker.
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  await rows.filter({ hasText: 'Beta' }).getByRole('button', { name: 'Learned up to here' }).click();
  await expect(page.getByText('not learned yet')).toHaveCount(0);
});
