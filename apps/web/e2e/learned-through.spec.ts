import { expect, type Page, test } from '@playwright/test';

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

async function addLecture(page: Page, slug: string, title: string) {
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  await page.getByRole('button', { name: 'Lecture', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Title').fill(title);
  await dialog.getByRole('button', { name: /Create lecture/ }).click();
  await page.waitForURL(new RegExp(`/c/${slug}/lectures/[^/]+$`), { timeout: 30_000 });
}

test('learned-through marker: dims later rows, shows on the overview, preselects the weekly test', async ({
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
  await rows.filter({ hasText: 'Beta' }).getByRole('button', { name: 'Learned up to here' }).click();
  await expect(rows.filter({ hasText: 'Gamma' })).toContainText('not learned yet');
  await expect(rows.filter({ hasText: 'Gamma' })).toHaveAttribute('data-learned', 'no');
  await expect(rows.filter({ hasText: 'Beta' })).toHaveAttribute('data-learned', 'yes');
  await expect(page.getByText('not learned yet')).toHaveCount(1);

  // The overview shows the marker.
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

test('saving the course details keeps the learned-through marker', async ({ page }) => {
  const slug = await createCourse(page, `E2E learned keep ${Date.now()}`);
  await addLecture(page, slug, 'Alpha');
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  const mark = page.getByTestId('session-row').getByRole('button', { name: 'Learned up to here' });
  await mark.click();
  await expect(mark).toHaveAttribute('aria-pressed', 'true');
  await page.goto(`/c/${slug}/overview`);
  await expect(page.getByTestId('learned-through')).toHaveText('Learned through lecture 1');

  await page.goto(`/c/${slug}/settings`);
  await hydrated(page);
  await page.getByLabel('Course code').fill('X-101');
  await page.getByRole('button', { name: 'Save course' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await page.goto(`/c/${slug}/overview`);
  await expect(page.getByTestId('learned-through')).toHaveText('Learned through lecture 1');
});
