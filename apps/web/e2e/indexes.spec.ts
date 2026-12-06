import { expect, type Page, test } from '@playwright/test';
import { HIDDEN_BODY, treeIndex } from './fixtures/indexes';
import { mcpCall } from './fixtures/mcp';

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

test('indexes tab: empty state, MCP-seeded draft, and the learned-through gate keeps later entries off the page', async ({
  page,
}) => {
  const slug = await createCourse(page, `E2E indexes ${Date.now()}`);

  // The tab is in the course nav and opens the empty state.
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Indexes' }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${slug}/indexes$`));
  await expect(page.getByRole('heading', { name: 'No indexes yet' })).toBeVisible();

  // Seed through the MCP endpoint, the way a chat session would.
  const put = await mcpCall(page.request, 'put_course_index', { course: slug, ...treeIndex });
  expect(put.json).toMatchObject({ status: 'created' });

  // No marker yet: the draft is shown in full.
  await page.goto(`/c/${slug}/indexes`);
  await hydrated(page);
  await expect(
    page.getByRole('navigation', { name: 'Indexes' }).getByRole('link', { name: 'Lecture tree' }),
  ).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('draft-badge')).toContainText('Draft');
  await expect(page.getByTestId('index-outline').getByText('Unit Gamma')).toHaveCount(1);

  // Two lectures, marker on lecture 2.
  await addLecture(page, slug, 'Alpha');
  await addLecture(page, slug, 'Beta');
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  const mark = page
    .getByTestId('session-row')
    .filter({ hasText: 'Beta' })
    .getByRole('button', { name: 'Learned up to here' });
  await mark.click();
  // The marker is saved once the button reports it pressed; navigating earlier would drop the request.
  await expect(mark).toHaveAttribute('aria-pressed', 'true');
  await page.goto(`/c/${slug}/overview`);
  await expect(page.getByTestId('learned-through')).toHaveText('Learned through lecture 2');

  // Unit Gamma is gone from the DOM and the note counts it.
  await page.goto(`/c/${slug}/indexes/lecture-tree`);
  await hydrated(page);
  const outline = page.getByTestId('index-outline');
  await expect(outline.getByText('Unit Beta')).toHaveCount(1);
  await expect(outline.getByText('Unit Gamma')).toHaveCount(0);
  await expect(page.getByTestId('gate-note')).toContainText('1 entry from lectures after 2 is hidden');

  // The raw response, flight payload included, never carries the hidden entry.
  const res = await page.request.get(`/c/${slug}/indexes/lecture-tree`);
  expect(res.ok()).toBe(true);
  const html = await res.text();
  expect(html).toContain('Unit Beta');
  expect(html).not.toContain('Unit Gamma');
  expect(html).not.toContain('Gamma item');
  expect(html).not.toContain(HIDDEN_BODY);

  // Unknown and malformed keys show the not-found page.
  await page.goto(`/c/${slug}/indexes/no-such-key`);
  await expect(page.getByText(/could not be found/)).toBeVisible();
  // (The status is 200 here: loading.tsx streams the shell before notFound() runs, so assert the page instead.)
  await page.goto(`/c/${slug}/indexes/Bad_Key`);
  await expect(page.getByText(/could not be found/)).toBeVisible();
});
