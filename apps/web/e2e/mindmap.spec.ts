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

/**
 * Deletes a root node (and its descendants) through the map's own Backspace shortcut, so the next flow starts on an
 * empty map, as on a new course: a course has one map, and "Add a root node" only shows while it is empty.
 * No reload: the client runs server actions one at a time, so the delete lands before the next add.
 */
async function clearMap(page: Page, rootLabel: string) {
  const nodes = page.getByTestId('mindmap-node');
  await nodes.filter({ hasText: rootLabel }).first().getByRole('button', { name: rootLabel }).click();
  // The click opens the note drawer, whose empty editor takes focus; the map shortcuts ignore keys typed there.
  await page.getByTestId('mindmap-canvas').focus();
  await page.keyboard.press('Backspace');
  await expect(page.getByText('Delete node?')).toBeVisible();
  // The confirm dialog's button: the map toolbar also has a Delete button while the root is selected.
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(nodes).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add a root node' })).toBeVisible();
}

test('mind map: placeholder add, Tab/Enter, sizing; ⌘-click multi-delete; a node note renders and toggles', async ({
  page,
}) => {
  // Three journeys on one map.
  test.setTimeout(90_000);
  const slug = await createCourse(page, `E2E mindmap ${Date.now()}`);
  await page.goto(`/c/${slug}/mindmap`);
  await hydrated(page);

  const input = page.getByRole('textbox', { name: 'Node label' });
  const nodes = page.getByTestId('mindmap-node');

  await test.step('adding a node opens an empty box with a placeholder, not pre-filled text', async () => {
    await page.getByRole('button', { name: 'Add a root node' }).click();
    await expect(input).toBeVisible();
    await expect(input).toHaveValue(''); // the fix: empty, so there is nothing to erase
    await expect(input).toHaveAttribute('placeholder', /\S/); // a placeholder stands in for the old text
    await input.fill('AI');
    await input.press('Enter');
    await expect(nodes.filter({ hasText: 'AI' })).toBeVisible();
  });

  await test.step('Tab adds a child (also an empty placeholder box)', async () => {
    await page.keyboard.press('Tab');
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('');
    await input.fill('Search');
    await input.press('Enter');
    await expect(nodes.filter({ hasText: 'Search' })).toBeVisible();
  });

  await test.step('Enter adds a sibling', async () => {
    await page.keyboard.press('Enter');
    await expect(input).toBeVisible();
    await input.fill('Logic');
    await input.press('Enter');
    await expect(nodes.filter({ hasText: 'Logic' })).toBeVisible();
  });

  // Three authored nodes now exist (AI, and its two children Search + Logic).
  await expect(nodes).toHaveCount(3);

  await test.step('the node fits its label, and the rename box grows as you type', async () => {
    const ai = nodes.filter({ hasText: 'AI' }).first();
    const narrow = (await ai.boundingBox())?.width ?? 0;

    // Open the rename box on an existing node (select → Rename), then watch it widen with the text. Clicking
    // the node also opens the note drawer (whose title field shares the "Node label" name), so scope the
    // rename input to the canvas.
    const renameBox = page.getByTestId('mindmap-canvas').getByRole('textbox', { name: 'Node label' });
    await ai.click();
    await ai.getByRole('button', { name: 'Rename' }).click();
    await expect(renameBox).toBeVisible();
    await renameBox.fill('X');
    const boxShort = (await renameBox.boundingBox())?.width ?? 0;
    await renameBox.fill('Parallel Systems and Inference');
    const boxLong = (await renameBox.boundingBox())?.width ?? 0;
    expect(boxLong).toBeGreaterThan(boxShort + 20); // the input grew to fit what's typed
    await renameBox.press('Enter');

    // The saved node is now sized to its label — not collapsed to the ~52px minimum that shredded the text.
    const wide = nodes.filter({ hasText: 'Parallel' }).first();
    const wideW = (await wide.boundingBox())?.width ?? 0;
    expect(wideW).toBeGreaterThan(90);
    expect(wideW).toBeGreaterThan(narrow);
  });

  await clearMap(page, 'Parallel Systems and Inference');

  await test.step('⌘-click multi-selects nodes and Backspace deletes them all after confirm', async () => {
    const label = page.getByTestId('mindmap-canvas').getByRole('textbox', { name: 'Node label' });

    // Build three sibling nodes: a root plus two siblings added with Enter.
    await page.getByRole('button', { name: 'Add a root node' }).click();
    await label.fill('Alpha');
    await label.press('Enter');
    await expect(nodes.filter({ hasText: 'Alpha' })).toBeVisible();
    await page.keyboard.press('Enter');
    await label.fill('Beta');
    await label.press('Enter');
    await expect(nodes.filter({ hasText: 'Beta' })).toBeVisible();
    await page.keyboard.press('Enter');
    await label.fill('Gamma');
    await label.press('Enter');
    await expect(nodes.filter({ hasText: 'Gamma' })).toBeVisible();
    await expect(nodes).toHaveCount(3);

    const beta = nodes.filter({ hasText: 'Beta' }).first();
    const gamma = nodes.filter({ hasText: 'Gamma' }).first();

    // Select Beta, then ⌘-click Gamma to add it to the selection — both highlight, Alpha does not.
    await beta.getByRole('button', { name: 'Beta' }).click();
    await gamma.getByRole('button', { name: 'Gamma' }).click({ modifiers: ['Meta'] });
    await expect(beta).toHaveAttribute('data-selected', 'true');
    await expect(gamma).toHaveAttribute('data-selected', 'true');
    await expect(nodes.filter({ hasText: 'Alpha' }).first()).not.toHaveAttribute('data-selected', 'true');

    // Backspace asks to delete the group; confirming removes both and leaves Alpha.
    await page.keyboard.press('Backspace');
    await expect(page.getByText('Delete 2 nodes?')).toBeVisible();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(nodes.filter({ hasText: 'Beta' })).toHaveCount(0);
    await expect(nodes.filter({ hasText: 'Gamma' })).toHaveCount(0);
    await expect(nodes).toHaveCount(1);
  });

  await clearMap(page, 'Alpha');

  await test.step('a node note renders by default (math typeset) and Edit toggles the source editor', async () => {
    // Add a root node to attach the note to (its rename box lives in the canvas; the note drawer isn't open yet).
    await page.getByRole('button', { name: 'Add a root node' }).click();
    const canvasLabel = page.getByTestId('mindmap-canvas').getByRole('textbox', { name: 'Node label' });
    await canvasLabel.fill('Integrals');
    await canvasLabel.press('Enter');
    const node = page.getByTestId('mindmap-node').filter({ hasText: 'Integrals' }).first();
    await expect(node).toBeVisible();

    // Click the node's label to open the note drawer. An empty note opens in the editor; type a note with math.
    await node.getByRole('button', { name: 'Integrals' }).click();
    const panel = page.getByTestId('mindmap-note-panel');
    await expect(panel).toBeVisible();
    const noteEditor = panel.locator('.cm-content');
    await noteEditor.click();
    await page.keyboard.type('Euler: $e^{i\\pi}+1=0$');
    await expect(panel.locator('[data-status="saved"]')).toBeVisible(); // autosaved

    // Switch to the rendered view: math is typeset, no raw source editor.
    await panel.getByRole('button', { name: 'Finish editing note' }).click();
    const rendered = page.getByTestId('mindmap-note-rendered');
    await expect(rendered).toBeVisible();
    await expect(rendered.locator('mjx-container')).toBeVisible();
    await expect(panel.locator('.cm-content')).toHaveCount(0);

    // Edit toggles back to the source editor with the note text intact.
    await panel.getByRole('button', { name: 'Edit note' }).click();
    await expect(panel.locator('.cm-content')).toBeVisible();
    await expect(panel.locator('.cm-content')).toContainText('e^{i\\pi}+1=0');
  });
});
