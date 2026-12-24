import { expect, type Page, test } from '@playwright/test';

/** React is live (clicks before hydration are dropped, noticeably on a dev server). */
const hydrated = (page: Page) => page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' });

test('the system-wide pages switch shows its estimate before it opens, names who switched, and goes back', async ({
  page,
}) => {
  await page.goto('/settings');
  await hydrated(page);
  const panel = page.getByTestId('extraction-pages');
  const current = page.getByTestId('extraction-pages-current');
  const toV2 = panel.getByRole('button', { name: 'Switch to v2' });
  const back = panel.getByRole('button', { name: 'Back to legacy' });
  await expect(panel.getByText(/System-wide/)).toBeVisible();

  try {
    // Start from a known state whatever an earlier run left behind.
    if ((await panel.getAttribute('data-mode')) === 'v2') {
      await back.click();
      await expect(panel).toHaveAttribute('data-mode', 'legacy');
    }
    await expect(toV2).toBeDisabled();
    await expect(back).toBeDisabled();

    await panel.getByRole('button', { name: 'Estimate switching to v2' }).click();
    const estimate = page.getByTestId('extraction-pages-estimate');
    await expect(estimate.getByRole('row', { name: /Cost/ })).toContainText(
      /\$\d+\.\d+ \(at most \$\d+\.\d+\)/,
    );
    await expect(estimate.getByRole('row', { name: /Documents to change/ })).toContainText(/\d+ of \d+/);
    await expect(estimate.getByRole('row', { name: /AI spend this month/ })).toContainText(/ of \$/);
    await expect(toV2).toBeEnabled();

    await toV2.click();
    await expect(panel).toHaveAttribute('data-mode', 'v2');
    await expect(panel.getByRole('status')).toContainText(/Queued \d+, already queued \d+, up to date \d+\./);

    // Persisted server-side, with the actor recorded.
    await page.reload();
    await hydrated(page);
    await expect(panel).toHaveAttribute('data-mode', 'v2');
    await expect(current).toContainText(/changed by .+ at \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);

    await back.click();
    await expect(panel).toHaveAttribute('data-mode', 'legacy');
    await expect(back).toBeDisabled();
    await page.reload();
    await hydrated(page);
    await expect(current).toContainText('Search and AI chat read: Legacy');
  } finally {
    // Leave the shared setting at Legacy whatever happened above.
    await page.goto('/settings');
    await hydrated(page);
    if ((await panel.getAttribute('data-mode')) === 'v2') await back.click();
    await expect(panel).toHaveAttribute('data-mode', 'legacy');
  }
});
