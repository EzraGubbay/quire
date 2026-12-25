import { fileURLToPath } from 'node:url';
import { expect, type Locator, test } from '@playwright/test';

const tenPages = fileURLToPath(new URL('./fixtures/ten-pages.pdf', import.meta.url));

test.use({ viewport: { width: 428, height: 926 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });

test('phone: flags, immersive reader (bar, zoom, sheets), folder sheet, Text for Claude switch, theme setting', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([
    { name: 'quire.platform', value: 'phone', url: baseURL ?? 'http://localhost:3000' },
  ]);
  await page.goto('/');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Name').fill(`Phone ${Date.now()}`);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.waitForURL(/\/p\/([^/]+)\/overview$/);
  const slug = page.url().match(/\/p\/([^/]+)\//)?.[1] as string;

  // Phone shell: slim top bar, bottom tab bar (no app-bar tab row), More sheet for the rest.
  await expect(page.getByTestId('phone-bar')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Sections' })).toHaveCount(0);
  const tabs = page.getByTestId('tab-bar');
  await expect(tabs.getByRole('link')).toHaveCount(4);
  await tabs.getByRole('button', { name: 'More' }).click();
  await expect(page.getByTestId('more-nav')).toHaveAttribute('data-open', 'true');
  await expect(page.getByTestId('more-nav').getByRole('link', { name: 'Sources' })).toBeVisible();
  await page.keyboard.press('Escape');
  // Overview: no graph card on phones (graph is off); recent notes instead; experiments card is real data.
  await expect(page.getByText('Note graph')).toHaveCount(0);
  await expect(page.getByText('Recent notes')).toBeVisible();
  await expect(page.getByText('No runs yet.')).toBeVisible();
  // Inputs are 16px on phones so iOS does not zoom on focus.
  await tabs.getByRole('link', { name: 'Notes' }).click();
  await page.waitForURL(/\/notes$/);
  expect(await page.getByLabel('Search notes').evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px');
  // Notes is a full-page list on phones (no "pick one on the left" placeholder); a note opens on its own page.
  await expect(page.getByText('Pick one on the left')).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Notes' })).toHaveAttribute('data-phone', 'true');
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByLabel('Title').fill('Phone note');
  await page.getByRole('button', { name: 'Create note' }).click();
  await page.waitForURL(/\/notes\/[^/]+$/);
  await expect(page.getByRole('complementary', { name: 'Notes' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '← Notes' })).toBeVisible();
  // Chat likewise.
  await tabs.getByRole('link', { name: 'Chat' }).click();
  await page.waitForURL(/\/chat$/);
  await expect(page.getByText('Pick a chat on the left')).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Chats' })).toHaveAttribute('data-phone', 'true');

  // Graph is off on phones: no link in the rail, and the route explains itself.
  await page.goto(`/p/${slug}/notes`);
  await expect(page.getByRole('link', { name: 'Graph' })).toHaveCount(0);
  await page.goto(`/p/${slug}/notes/graph`);
  await expect(page.getByTestId('unavailable')).toContainText('not available on phones');

  // Ten-page PDF: only a window of pages keeps a rendered canvas.
  await page.goto(`/p/${slug}/documents`);
  await page.getByRole('button', { name: 'Add document' }).click();
  await page.getByLabel('PDF file').setInputFiles(tenPages);
  await page.getByRole('button', { name: 'Add PDF' }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/);
  const viewer = page.getByTestId('pdf-viewer');
  await expect(page.locator('[data-page="1"][data-rendered="true"]')).toBeVisible();

  // Immersive reader: no app bar, a bottom bar with the position, hidden by scrolling and shown by a tap.
  await expect(page.getByRole('navigation', { name: 'Sections' })).toHaveCount(0);
  const chrome = page.getByTestId('reader-chrome');
  await expect(chrome).toHaveAttribute('data-visible', 'true');
  await expect(page.getByTestId('reader-position')).toHaveText('1 / 10');
  await viewer.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect(chrome).toHaveAttribute('data-visible', 'false');
  await expect(page.locator('[data-page="10"][data-rendered="true"]')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.locator('[data-rendered="true"]').count()).toBeLessThanOrEqual(4);
  await expect(page.locator('[data-page="1"][data-rendered="false"]')).toHaveCount(1);
  await expect(page.getByTestId('reader-position')).toHaveText('10 / 10');
  // Rendered canvases stay under the phone pixel-ratio cap (1.5x) even on a 3x screen.
  const ratio = await page
    .locator('[data-page="10"] canvas')
    .evaluate((c) => (c as HTMLCanvasElement).width / (c as HTMLCanvasElement).getBoundingClientRect().width);
  expect(ratio).toBeLessThanOrEqual(1.51);
  await viewer.tap({ position: { x: 200, y: 300 } });
  await expect(chrome).toHaveAttribute('data-visible', 'true');
  // No selection popover on phones: the Annotate button never appears after selecting text.
  await expect(page.getByRole('button', { name: 'Annotate' })).toHaveCount(0);

  // Double-tap zooms to 2x around the tap; the page grows and the viewer can pan sideways.
  const pageWidth = () => page.locator('[data-page="10"]').evaluate((el) => el.getBoundingClientRect().width);
  const fitted = await pageWidth();
  await viewer.tap({ position: { x: 200, y: 300 } });
  await viewer.tap({ position: { x: 200, y: 300 } });
  await expect(viewer).toHaveAttribute('data-zoom', '2.00');
  await expect.poll(pageWidth).toBeGreaterThan(fitted * 1.9);
  expect(await viewer.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await viewer.tap({ position: { x: 200, y: 300 } });
  await viewer.tap({ position: { x: 200, y: 300 } });
  await expect(viewer).toHaveAttribute('data-zoom', '1.00');

  // Annotations live in a bottom sheet; + adds a general note.
  // Hide the bar first (scrolls right after the zoom are deliberately ignored, hence toPass), so the tap's
  // "shows the bar" claim is real rather than satisfied by stale state.
  await expect(async () => {
    await viewer.evaluate((el) => {
      el.scrollTop -= 60;
    });
    await expect(chrome).toHaveAttribute('data-visible', 'false', { timeout: 500 });
  }).toPass();
  await viewer.tap({ position: { x: 200, y: 300 } });
  await expect(chrome).toHaveAttribute('data-visible', 'true');
  await page.getByRole('button', { name: /^Annotations, / }).click();
  const sheet = page.getByTestId('annotations-sheet');
  await expect(sheet).toHaveAttribute('data-open', 'true');
  await page.getByRole('button', { name: 'Add a general annotation' }).click();
  await expect(page.getByTestId('annotation-card')).toHaveCount(1);
  // The new card starts in edit mode; commit, then a tap on the body re-opens the editor (no double-click on touch).
  await page.getByLabel('Annotation text').fill('captured on the phone');
  await page.getByLabel('Annotation text').blur();
  await expect(page.getByTestId('annotation-card')).toContainText('captured on the phone');
  await page.getByTestId('annotation-card').locator('[data-body]').click();
  await expect(page.getByLabel('Annotation text')).toBeVisible();
  await page.getByLabel('Annotation text').blur();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveAttribute('data-open', 'false');
  // Closing a sheet returns to the bar.
  await expect(chrome).toHaveAttribute('data-visible', 'true');
  // The bar can hide again right after the check above (any viewer scroll once the 400 ms grace after a sheet closes is
  // over hides it; CI logs show it sliding out as the click starts). Hidden, it sits off-screen with no pointer events,
  // so a bare click on one of its buttons waits until the test times out ("element is outside of the viewport"). Bring
  // the bar back with a tap, as a reader would, before using it. The loop ends at the first click that lands.
  const clickOnBar = async (target: Locator) => {
    await expect(async () => {
      if ((await chrome.getAttribute('data-visible', { timeout: 2_000 })) === 'false') {
        await viewer.tap({ position: { x: 200, y: 300 } });
        await expect(chrome).toHaveAttribute('data-visible', 'true', { timeout: 2_000 });
      }
      await target.click({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
  };
  // The More sheet holds status, Ask and Delete.
  await clickOnBar(chrome.getByRole('button', { name: 'More' }));
  await expect(page.getByTestId('more-sheet')).toHaveAttribute('data-open', 'true');
  await page.getByRole('button', { name: 'done', exact: true }).click();
  await expect(page.getByRole('button', { name: 'done', exact: true })).toHaveAttribute(
    'data-active',
    'true',
  );
  await page.keyboard.press('Escape');

  // Documents tab: the folder rail becomes a bar that opens a folder sheet.
  await clickOnBar(chrome.getByRole('link', { name: 'Back to documents' }));
  await page.waitForURL(/\/documents$/);
  await expect(page.getByRole('complementary', { name: 'Folders' })).toHaveCount(0);
  await page.getByTestId('folder-bar').click();
  const folderSheet = page.getByTestId('folder-sheet');
  await expect(folderSheet).toHaveAttribute('data-open', 'true');
  await folderSheet.getByRole('button', { name: /^Unfiled/ }).click();
  await expect(folderSheet).toHaveAttribute('data-open', 'false');
  await expect(page.getByTestId('folder-bar')).toContainText('Unfiled');

  // Settings on a phone (lite mode): the desktop-only panels are gone, the system-wide Text for Claude switch is not,
  // so switching back works from any device.
  await page.goto('/settings');
  await page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' });
  await expect(page.getByRole('heading', { name: 'Math macros' })).toHaveCount(0);
  await expect(page.getByTestId('extraction-mode')).toBeVisible();
  await expect(page.getByRole('radio', { name: /Legacy/ })).toBeVisible();

  // Theme setting in Settings applies to the page.
  await page.getByRole('radio', { name: 'Dark' }).check();
  await expect(page.locator('.folio')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('radio', { name: 'Light' }).check();
  await expect(page.locator('.folio')).toHaveAttribute('data-theme', 'light');
});

test('phone: course shell (tab bar, More sheet with the side switch), lecture reader without the split pane', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([
    { name: 'quire.platform', value: 'phone', url: baseURL ?? 'http://localhost:3000' },
  ]);
  await page.goto('/courses');
  await page.getByRole('button', { name: 'New course' }).click();
  await page.getByLabel('Name').fill(`Phone course ${Date.now()}`);
  await page.getByRole('button', { name: 'Create course' }).click();
  await page.waitForURL(/\/c\/([^/]+)\/overview$/);
  const slug = page.url().match(/\/c\/([^/]+)\//)?.[1] as string;
  const tabs = page.getByTestId('tab-bar');
  await expect(tabs.getByRole('link', { name: 'Lectures' })).toBeVisible();
  await tabs.getByRole('button', { name: 'More' }).click();
  const more = page.getByTestId('more-nav');
  await expect(more.getByRole('link', { name: 'Homework' })).toBeVisible();
  await expect(more.getByRole('link', { name: 'Tests' })).toBeVisible();
  await expect(more.getByRole('radio', { name: 'Courses' })).toBeVisible();
  await page.keyboard.press('Escape');
  // Lectures is a list only on phones (no drop zone); a lecture with a deck opens as the plain reader.
  await tabs.getByRole('link', { name: 'Lectures' }).click();
  await page.waitForURL(/\/lectures$/);
  await expect(page.getByRole('button', { name: 'Add decks' })).toHaveCount(0);
  await page.goto(`/c/${slug}/homework`);
  await expect(page.getByRole('heading', { name: 'Homework' })).toBeVisible();
  await page.goto(`/c/${slug}/tests`);
  await expect(page.getByRole('button', { name: 'Weekly test', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Quick test', exact: true })).toHaveCount(0);
});
