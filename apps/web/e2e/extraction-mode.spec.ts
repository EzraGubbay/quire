import { expect, type Page, test } from '@playwright/test';

/** React is live (clicks before hydration are dropped, noticeably on a dev server). */
const hydrated = (page: Page) => page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' });

test('the system-wide Text for Claude switch flips to v2, names who changed it, and flips back', async ({
  page,
}) => {
  await page.goto('/settings');
  await hydrated(page);
  const panel = page.getByTestId('extraction-mode');
  await expect(panel.getByText(/System-wide/)).toBeVisible();

  try {
    // Start from a known state whatever an earlier run left behind.
    if ((await panel.getAttribute('data-mode')) === 'v2') {
      await panel.getByRole('radio', { name: /Legacy/ }).check();
      await expect(panel).toHaveAttribute('data-mode', 'legacy');
    }

    await panel.getByRole('radio', { name: /New extraction/ }).check();
    await expect(panel).toHaveAttribute('data-mode', 'v2');
    const current = page.getByTestId('extraction-mode-current');
    await expect(current).toContainText('Claude reads: New extraction (v2)');
    await expect(current).toContainText(/changed by .+ at \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);

    // Persisted server-side, with the actor recorded.
    await page.reload();
    await hydrated(page);
    await expect(page.getByTestId('extraction-mode')).toHaveAttribute('data-mode', 'v2');
    await expect(page.getByTestId('extraction-mode-current')).toContainText('changed by');

    // And back: the owner's way out, always available.
    await page
      .getByTestId('extraction-mode')
      .getByRole('radio', { name: /Legacy/ })
      .check();
    await expect(page.getByTestId('extraction-mode')).toHaveAttribute('data-mode', 'legacy');
    await expect(page.getByTestId('extraction-mode-current')).toContainText('Claude reads: Legacy');
    await page.reload();
    await hydrated(page);
    await expect(page.getByTestId('extraction-mode')).toHaveAttribute('data-mode', 'legacy');
  } finally {
    // Leave the shared setting at Legacy whatever happened above.
    await page.goto('/settings');
    await hydrated(page);
    await page
      .getByTestId('extraction-mode')
      .getByRole('radio', { name: /Legacy/ })
      .check();
    await expect(page.getByTestId('extraction-mode')).toHaveAttribute('data-mode', 'legacy');
  }
});

// The switch on a phone (lite mode) is covered by phone.spec.ts, in its settings visit.
