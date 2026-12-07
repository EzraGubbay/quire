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
  return page.url();
}

const chapters = [
  { start: 0, end: 300, label: 'recap', action: 'skip', summary: 'Last week in brief' },
  { start: 300, end: 1200, label: 'proof', action: 'try-first', summary: 'Proof of the main lemma' },
  { start: 1200, end: 3000, label: 'new-idea', action: '2x', summary: 'A new idea' },
];

async function put(page: Page, slug: string, recordingUrl: string) {
  const res = await page.request.post('/mcp', {
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'put_session_companion',
        arguments: { course: slug, session: { kind: 'lecture', number: 1 }, recordingUrl, chapters },
      },
    },
  });
  expect(res.ok()).toBe(true);
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  const body = JSON.parse(line ? line.slice(5) : text);
  expect(body.result?.isError).toBeFalsy();
}

test('an MCP put shows the chapter timeline, with deep links or copy-the-time', async ({ page }) => {
  const slug = await createCourse(page, `E2E companion ${Date.now()}`);
  const lectureUrl = await addLecture(page, slug, 'Alpha');

  await put(page, slug, 'https://www.youtube.com/watch?v=e2e0000');
  await page.goto(lectureUrl);
  await hydrated(page);
  const segments = page.getByTestId('chapter-segment');
  await expect(segments).toHaveCount(3);
  await expect(segments.first()).toHaveAttribute('href', /t=0/);
  await expect(segments.first()).toHaveAttribute('target', '_blank');
  await expect(segments.first()).toHaveAttribute('rel', 'noopener noreferrer');
  const link = page.getByTestId('recording-link');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link).toContainText('www.youtube.com');

  await put(page, slug, 'https://video.example.com/l1');
  await page.goto(lectureUrl);
  await hydrated(page);
  await expect(segments).toHaveCount(3);
  await expect(segments.first()).toHaveJSProperty('tagName', 'BUTTON');
  await segments.first().click();
  await expect(page.getByText('Copied 0:00')).toBeVisible();

  await page.getByRole('button', { name: 'Chapters (3)' }).click();
  await expect(page.getByTestId('companion-chapters')).toContainText('Proof of the main lemma');
});

async function callTool(page: Page, name: string, args: Record<string, unknown>) {
  const res = await page.request.post('/mcp', {
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  expect(res.ok()).toBe(true);
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  const body = JSON.parse(line ? line.slice(5) : text);
  expect(body.result?.isError).toBeFalsy();
  return body.result;
}

test('add a recording link in the app, refuse an unsafe one, and answer a pre-question', async ({ page }) => {
  const slug = await createCourse(page, `E2E companion answers ${Date.now()}`);
  const lectureUrl = await addLecture(page, slug, 'Alpha');
  await hydrated(page);

  await page.getByRole('button', { name: 'Add recording link' }).click();
  await page.getByLabel('Recording link').fill('https://video.example.com/mine');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const link = page.getByTestId('recording-link');
  await expect(link).toHaveAttribute('href', 'https://video.example.com/mine');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  await page.getByRole('button', { name: 'Edit link' }).click();
  await page.getByLabel('Recording link').fill('javascript:alert(1)');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(link).toHaveAttribute('href', 'https://video.example.com/mine');
  await page.getByRole('button', { name: 'Cancel' }).click();

  await callTool(page, 'put_session_companion', {
    course: slug,
    session: { kind: 'lecture', number: 1 },
    preQuestions: [
      { q: 'What is the main lemma?', prediction: true },
      { q: 'Where is compactness used?', prediction: false },
      { q: 'Name a counterexample.', prediction: false },
    ],
  });
  await page.goto(lectureUrl);
  await hydrated(page);
  await page.getByRole('button', { name: 'Before you watch (0/3)' }).click();
  await page.getByRole('textbox', { name: /main lemma/ }).fill('A bound on the sum');
  await expect(page.locator('[data-testid="answer-status"][data-status="saved"]').first()).toBeVisible();

  await page.reload();
  await hydrated(page);
  await expect(page.getByRole('button', { name: 'Before you watch (1/3)' })).toBeVisible();
  await page.getByRole('button', { name: 'Before you watch (1/3)' }).click();
  await expect(page.getByRole('textbox', { name: /main lemma/ })).toHaveValue('A bound on the sum');

  const got = await callTool(page, 'get_session_companion', {
    course: slug,
    session: { kind: 'lecture', number: 1 },
  });
  expect(JSON.stringify(got)).toContain('A bound on the sum');
});

test('"?" marks from the stopwatch and by hand, kept across a reload and visible to the MCP', async ({
  page,
}) => {
  await page.clock.install();
  const slug = await createCourse(page, `E2E companion marks ${Date.now()}`);
  const lectureUrl = await addLecture(page, slug, 'Alpha');
  await page.goto(lectureUrl);
  await hydrated(page);
  await expect(page.getByTestId('open-count')).toHaveText('Questions (0 open)');

  await page.getByRole('button', { name: 'Start' }).click();
  await page.clock.fastForward('00:05');
  await page.getByTestId('mark-btn').click();
  await expect(page.getByTestId('toast').filter({ hasText: 'Marked 0:05' })).toBeVisible();
  await expect(page.getByTestId('open-count')).toHaveText('Questions (1 open)');
  const note = page.getByLabel('A few words (optional)');
  await note.fill('Why is the bound sharp?');
  await note.press('Enter');
  await expect(note).toHaveCount(0);

  await page.reload();
  await hydrated(page);
  await expect(page.getByTestId('open-count')).toHaveText('Questions (1 open)');
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();

  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Set time' }).click();
  await page.getByLabel('Time in the recording').fill('12.30');
  await page.getByRole('button', { name: 'Set', exact: true }).click();
  await expect(page.getByTestId('clock-time')).toHaveText('12:30');
  await page.getByTestId('mark-btn').click();
  await expect(page.getByTestId('open-count')).toHaveText('Questions (2 open)');

  // The count is optimistic, so wait for the server to hold both marks.
  const stored = async () => {
    const got = await callTool(page, 'get_session_companion', {
      course: slug,
      session: { kind: 'lecture', number: 1 },
    });
    return JSON.parse(got.content[0].text).marks as { t: number; note: string | null; cleared: boolean }[];
  };
  await expect.poll(async () => (await stored()).length).toBe(2);
  expect(await stored()).toEqual([
    { t: 5, note: 'Why is the bound sharp?', cleared: false },
    { t: 750, note: null, cleared: false },
  ]);
});

test.describe('phone reader', () => {
  test.use({ viewport: { width: 428, height: 926 }, isMobile: true, hasTouch: true });

  test('the companion panel stays reachable in the immersive reader', async ({ page, context, baseURL }) => {
    await context.addCookies([
      { name: 'quire.platform', value: 'phone', url: baseURL ?? 'http://localhost:3000' },
    ]);
    const slug = await createCourse(page, `E2E companion phone ${Date.now()}`);
    const lectureUrl = await addLecture(page, slug, 'Alpha');
    await put(page, slug, 'https://video.example.com/l1');
    await page.goto(lectureUrl);
    await hydrated(page);
    await expect(page.locator('main[data-immersive="true"]')).toHaveCount(1);
    await expect(page.getByTestId('companion-panel')).toBeVisible();
    await page.getByRole('button', { name: 'Chapters (3)' }).click();
    await expect(page.getByTestId('companion-chapters')).toBeVisible();
    const box = await page.getByTestId('companion-chapters').boundingBox();
    expect(box && box.y + box.height <= 926).toBe(true);
  });

  test('the floating "?" marks a question while the clock runs', async ({ page, context, baseURL }) => {
    await context.addCookies([
      { name: 'quire.platform', value: 'phone', url: baseURL ?? 'http://localhost:3000' },
    ]);
    const slug = await createCourse(page, `E2E companion fab ${Date.now()}`);
    const lectureUrl = await addLecture(page, slug, 'Alpha');
    await page.goto(lectureUrl);
    await hydrated(page);
    await expect(page.getByTestId('mark-fab')).toHaveCount(0);
    await page.getByRole('button', { name: 'Start' }).click();
    const fab = page.getByTestId('mark-fab');
    await expect(fab).toBeVisible();
    const box = await fab.boundingBox();
    expect(box && box.width >= 44 && box.height >= 44).toBe(true);
    await fab.click();
    await expect(page.getByTestId('open-count')).toHaveText('Questions (1 open)');
  });
});
