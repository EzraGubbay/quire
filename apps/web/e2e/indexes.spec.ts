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
  await expect(page.getByTestId('index-tree').getByText('Unit Gamma')).toHaveCount(1);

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
  const outline = page.getByTestId('index-tree');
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

test('tree view: recall hides answers until opened, the preference persists, narrowing, and where-links', async ({
  page,
}) => {
  const slug = await createCourse(page, `E2E tree ${Date.now()}`);
  await mcpCall(page.request, 'put_course_index', { course: slug, ...treeIndex });
  await addLecture(page, slug, 'Alpha');

  await page.goto(`/c/${slug}/indexes/lecture-tree`);
  await hydrated(page);
  await page.getByRole('button', { name: 'Expand all' }).click();

  // Recall is on by default: no answer text anywhere on the page until the header is opened.
  await expect(page.getByText('Alpha item')).toBeVisible();
  await expect(page.getByText('alpha body')).toHaveCount(0);
  // The rendered DOM, attributes included, has no copy either. (The RSC payload in <script> tags does carry it by
  // design: recall mode is self-testing, the learned-through gate is the access boundary.)
  const domHtml = await page.evaluate(() => {
    const copy = document.body.cloneNode(true) as HTMLElement;
    for (const el of copy.querySelectorAll('script')) el.remove();
    return copy.innerHTML;
  });
  expect(domHtml).not.toContain('alpha body');
  const head = page.getByRole('button', { name: /Alpha item/ });
  await head.click();
  await expect(page.getByText('alpha body')).toBeVisible();
  await page.getByRole('button', { name: 'Hide all again' }).click();
  await expect(page.getByText('alpha body')).toHaveCount(0);

  // Turning recall off shows every answer, and the choice survives a reload.
  await page.getByRole('button', { name: /Recall mode: on/ }).click();
  await expect(page.getByText('alpha body')).toBeVisible();
  await expect(page.getByText('beta body')).toBeVisible();
  await page.reload();
  await hydrated(page);
  await page.getByRole('button', { name: 'Expand all' }).click();
  await expect(page.getByRole('button', { name: /Recall mode: off/ })).toBeVisible();
  await expect(page.getByText('alpha body')).toBeVisible();

  // The viewer can narrow the view to an earlier lecture.
  await expect(page.getByText('Unit Beta')).toHaveCount(1);
  await page.getByLabel('Show through lecture').selectOption('1');
  await expect(page.getByText('Unit Beta')).toHaveCount(0);
  await expect(page.getByTestId('narrow-note')).toHaveText('Showing lectures up to 1');

  // The where-link resolves to the lecture page.
  await page.getByRole('link', { name: 'Lecture 1', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${slug}/lectures/[^/]+$`));
});

test.describe('phone', () => {
  test.use({ viewport: { width: 428, height: 926 }, isMobile: true, hasTouch: true });

  test('phone: Indexes from the More sheet, a single-column tree, and a tap reveals an answer', async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([
      { name: 'quire.platform', value: 'phone', url: baseURL ?? 'http://localhost:3000' },
    ]);
    const slug = await createCourse(page, `E2E phone tree ${Date.now()}`);
    await mcpCall(page.request, 'put_course_index', { course: slug, ...treeIndex });
    await page.getByTestId('tab-bar').getByRole('button', { name: 'More' }).click();
    await page.getByTestId('more-nav').getByRole('link', { name: 'Indexes' }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/indexes$`));
    await hydrated(page);

    // The latest unit is open; its answer is hidden until tapped.
    await expect(page.getByText('gamma-hidden-body')).toHaveCount(0);
    await page.getByRole('button', { name: /Gamma item/ }).tap();
    await expect(page.getByText('gamma-hidden-body')).toBeVisible();

    // Nothing makes the page scroll sideways.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
