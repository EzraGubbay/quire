import { expect, test } from '@playwright/test';

// One project for both documents: the second step adds its document beside the first.
test('Markdown documents: write with math and a wiki link, annotate; TeX links filtered by MathJax', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Name').fill(`Md ${Date.now()}`);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.waitForURL(/\/overview$/);
  const slug = page.url().match(/\/p\/([^/]+)\//)?.[1] as string;
  await page.getByRole('link', { name: 'Documents' }).click();
  await page.getByRole('button', { name: 'Add document' }).click();
  await page.getByRole('tab', { name: 'New Markdown' }).click();
  await page.getByLabel('Title').fill('Routing summary');
  await page.getByRole('button', { name: 'Create document' }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/);

  // Edit: replace the body.
  await page.getByRole('link', { name: 'Edit' }).click();
  await page.waitForURL(/\/edit$/);
  const editor = page.locator('.cm-content');
  await editor.click();
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const selectAll = `${mod}+A`;

  // Math macro: Cmd/Ctrl+M inserts inline $…$ with the caret parked between. (Cmd/Ctrl+Shift+M for block $$…$$
  // mirrors the existing Mod-Shift-e wiring; Playwright's synthetic Shift+Meta+letter doesn't carry Shift
  // reliably, so the block/display path is covered by the render assertion below instead of a keypress here.)
  await page.keyboard.press(`${mod}+m`);
  await page.keyboard.type('x');
  await expect(editor).toContainText('$x$');

  await page.keyboard.press(selectAll);
  await page.keyboard.type(
    '# Routing summary\n\nThe bound is tight when the router matches the posterior, see [[ELBO tightness]].\n\nInline $\\lambda H(q)$ and display:\n\n$$\\int f(x)\\,dx$$\n',
  );
  await expect(page.locator('[class*="preview"]')).toContainText('router matches the posterior');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Saved/)).toBeVisible();

  // View: rendered, math typeset, wiki link present.
  await page.getByRole('link', { name: 'Done editing' }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: 'Routing summary' })).toBeVisible();
  await expect(page.locator('a[data-wikilink="ELBO tightness"]')).toBeVisible();
  await expect(page.locator('[class*="markdown-view"] mjx-container').first()).toBeVisible();
  // The single-line `$$…$$` renders as display (block) math, not inline.
  await expect(page.locator('mjx-container[display="true"]')).toBeVisible();

  // Annotate a selection in the rendered text.
  const para = page.getByText('The bound is tight when', { exact: false });
  await para.dblclick({ position: { x: 24, y: 10 } });
  await page.getByRole('button', { name: 'Annotate' }).click();
  const card = page.getByTestId('annotation-card').first();
  await expect(card).toBeVisible();
  await expect(card).toContainText('“');
  await page.getByLabel('Annotation text').fill('Same condition as the lemma.');
  await page.getByLabel('Annotation text').press('Control+Enter');
  await expect(card).toContainText('Same condition as the lemma.');
  await expect(page.getByTestId('annotation-card')).toHaveCount(1);

  // TeX links are filtered by MathJax: javascript: is dropped, https: stays.
  await page.goto(`/p/${slug}/documents`);
  await page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' });
  await page.getByRole('button', { name: 'Add document' }).click();
  await page.getByRole('tab', { name: 'New Markdown' }).click();
  await page.getByLabel('Title').fill('Tex links');
  await page.getByRole('button', { name: 'Create document' }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/);
  await page.getByRole('link', { name: 'Edit' }).click();
  await page.waitForURL(/\/edit$/);
  await page.locator('.cm-content').click();
  await page.keyboard.type(
    'Bad $\\href{javascript:alert(1)}{x}$ and good $\\href{https://example.com/ok}{y}$ done.\n',
  );
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Saved/)).toBeVisible();
  await page.getByRole('link', { name: 'Done editing' }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/);

  const view = page.locator('[class*="markdown-view"]');
  await expect(view.locator('mjx-container').first()).toBeVisible();
  // Both formulas are typeset; only the https link survives.
  await expect(view.locator('mjx-container')).toHaveCount(2);
  // On a loaded runner the \href link can trail the typeset formulas past the default 5 s (CI: both containers present,
  // no link). The page exposes no typeset-done signal to wait on, so this one assertion gets 15 s.
  await expect(view.locator('a[href="https://example.com/ok"]')).toHaveCount(1, { timeout: 15_000 });
  const hrefs = await page
    .locator('[class*="markdown-view"] [href], [class*="markdown-view"] [*|href]')
    .evaluateAll((els) => els.flatMap((e) => Array.from(e.attributes).map((a) => a.value)));
  expect(hrefs.filter((h) => /^\s*javascript:/i.test(h))).toEqual([]);
});
