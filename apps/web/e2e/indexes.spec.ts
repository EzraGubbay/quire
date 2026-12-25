import { expect, type Page, test } from '@playwright/test';
import {
  cardsIndex,
  graphIndex,
  HIDDEN_BODY,
  HIDDEN_CARD_BODY,
  HIDDEN_CARD_TITLE,
  HIDDEN_EDGE_BODY,
  HIDDEN_EDGE_LABEL,
  HIDDEN_ROW_LABEL,
  HIDDEN_ROW_VALUE,
  HIDDEN_WHY,
  matrixIndex,
  relationsIndex,
  treeIndex,
} from './fixtures/indexes';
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

/**
 * Courses shared by the tests below, built through the UI once per worker instead of once per test:
 * - 'open': one lecture (Alpha) and no learned-through marker, so every index shows in full;
 * - 'gated': lectures Alpha and Beta, learned through Beta (lecture 2), so unit-3 entries are hidden.
 * No test changes a shared course's lectures or marker. Tests that only read put their index as a draft (a re-put of a
 * draft just replaces it); tests that change their index use a key of their own. The module loads afresh in every
 * worker, so a retry, or a worker restarted after a failure, builds new courses.
 */
const shared: Partial<Record<'open' | 'gated', string>> = {};
async function sharedCourse(page: Page, which: 'open' | 'gated'): Promise<string> {
  const known = shared[which];
  if (known) return known;
  const browser = page.context().browser();
  if (!browser) throw new Error('no browser');
  // A desktop context of its own: a phone test may be the first to ask, and lectures are added from the desktop page.
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL ?? 'http://localhost:3000',
  });
  try {
    const setup = await context.newPage();
    const slug = await createCourse(setup, `E2E indexes ${which} ${Date.now()}`);
    await addLecture(setup, slug, 'Alpha');
    if (which === 'gated') {
      await addLecture(setup, slug, 'Beta');
      await markLearnedThrough(setup, slug, 'Beta');
    }
    shared[which] = slug;
    return slug;
  } finally {
    await context.close();
  }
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
  const slug = await sharedCourse(page, 'open');
  await mcpCall(page.request, 'put_course_index', { course: slug, ...treeIndex });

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

async function markLearnedThrough(page: Page, slug: string, title: string) {
  await page.goto(`/c/${slug}/lectures`);
  await hydrated(page);
  const mark = page
    .getByTestId('session-row')
    .filter({ hasText: title })
    .getByRole('button', { name: 'Learned up to here' });
  await mark.click();
  await expect(mark).toHaveAttribute('aria-pressed', 'true');
}

test('relation map: gate keeps later nodes and relations off the page, keyboard opens details, recall hides why, zoom', async ({
  page,
}) => {
  const slug = await sharedCourse(page, 'gated');
  await mcpCall(page.request, 'put_course_index', { course: slug, ...relationsIndex });

  await page.goto(`/c/${slug}/indexes/result-map`);
  await hydrated(page);
  const map = page.getByRole('group', { name: 'Relation map, 2 nodes, 1 relations' });
  await expect(map).toBeVisible();
  await expect(map.getByRole('button', { name: /Node Alpha/ })).toBeVisible();
  await expect(map.getByRole('button', { name: /Node Beta/ })).toBeVisible();

  // Node C, relation r2 and its why are absent from the DOM and from the raw response.
  await expect(page.getByText('Node Gamma')).toHaveCount(0);
  await expect(page.getByText('Beta versus Gamma')).toHaveCount(0);
  const raw = await (await page.request.get(`/c/${slug}/indexes/result-map`)).text();
  expect(raw).toContain('Node Alpha');
  expect(raw).not.toContain('Node Gamma');
  expect(raw).not.toContain('Beta versus Gamma');
  expect(raw).not.toContain(HIDDEN_WHY);

  // Keyboard: focus the first node, ArrowRight moves to the next, Enter opens its details with r1 listed.
  await map.getByRole('button', { name: /Node Alpha/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(map.getByRole('button', { name: /Node Beta/ })).toBeFocused();
  await page.keyboard.press('Enter');
  const detail = page.getByTestId('relation-detail');
  await expect(detail.getByRole('heading', { name: 'Node Beta' })).toBeVisible();
  await expect(detail.getByRole('button', { name: /Alpha reaches Beta/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail.getByText(/Select a node or a relation/)).toBeVisible();

  // The badge opens the relation; its why stays out of the DOM until "Show why".
  await map.getByRole('button', { name: 'Proved relation: Alpha reaches Beta' }).click();
  await expect(detail.getByRole('heading', { name: 'Alpha reaches Beta' })).toBeVisible();
  await expect(detail.getByText('Proved', { exact: true })).toBeVisible();
  await expect(page.getByText('proved-relation-why')).toHaveCount(0);
  await detail.getByRole('button', { name: 'Show why' }).click();
  // The relation list shows the same why (shared reveal state), so scope to the detail panel.
  await expect(detail.getByText('proved-relation-why')).toBeVisible();

  // Zoom in changes the percentage.
  const level = page.getByTestId('zoom-level');
  const before = Number.parseInt((await level.textContent()) ?? '', 10);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect
    .poll(async () => Number.parseInt((await level.textContent()) ?? '', 10))
    .toBeGreaterThan(before);
});

test('relation list: the type filter removes the proved line, badge and list item', async ({ page }) => {
  const slug = await sharedCourse(page, 'open');
  await mcpCall(page.request, 'put_course_index', { course: slug, ...relationsIndex });

  // No marker: both relation types are visible.
  await page.goto(`/c/${slug}/indexes/result-map`);
  await hydrated(page);
  const list = page.getByTestId('relation-list');
  const map = page.getByTestId('relation-map');
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(map.locator('path[data-type="proved"]')).toHaveCount(1);
  await expect(map.locator('path[data-type="open"]')).toHaveCount(1);

  await list.getByRole('radio', { name: /^Open/ }).click();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list.getByText('Alpha reaches Beta')).toHaveCount(0);
  await expect(list.getByText('Beta versus Gamma')).toBeVisible();
  await expect(map.locator('path[data-type="proved"]')).toHaveCount(0);
  await expect(map.locator('[data-relation-badge]')).toHaveCount(1);

  // Clicking a list item selects the relation on the map and in the detail panel.
  await list.getByRole('button', { name: /Beta versus Gamma/ }).click();
  await expect(
    page.getByTestId('relation-detail').getByRole('heading', { name: 'Beta versus Gamma' }),
  ).toBeVisible();

  await list.getByRole('radio', { name: /^All/ }).click();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(map.locator('path[data-type="proved"]')).toHaveCount(1);
});

test('graph map: gate keeps later nodes and edges off the page, nodes are server-positioned, keyboard selects, a chip reveals its label', async ({
  page,
}) => {
  const slug = await sharedCourse(page, 'gated');
  await mcpCall(page.request, 'put_course_index', { course: slug, ...graphIndex });

  // Collect console output to check for hydration warnings.
  const logs: string[] = [];
  page.on('console', (m) => logs.push(m.text()));

  await page.goto(`/c/${slug}/indexes/reductions`);
  await hydrated(page);
  const map = page.getByRole('group', { name: 'Graph map, 2 nodes, 1 connections' });
  await expect(map).toBeVisible();

  // Node C, the B-to-C edge and its label and body are absent from the DOM and from the raw response.
  await expect(page.getByText('Problem Gamma')).toHaveCount(0);
  const raw = await (await page.request.get(`/c/${slug}/indexes/reductions`)).text();
  expect(raw).toContain('Problem Alpha');
  expect(raw).not.toContain('Problem Gamma');
  expect(raw).not.toContain(HIDDEN_EDGE_LABEL);
  expect(raw).not.toContain(HIDDEN_EDGE_BODY);

  // Positions come from the server: every node has inline left and top.
  for (const name of ['Problem Alpha', 'Problem Beta']) {
    await expect(map.getByRole('button', { name, exact: true })).toHaveAttribute(
      'style',
      /left:\s*-?\d+(px)?;\s*top:\s*-?\d+(px)?/,
    );
  }
  await expect(map.locator('path[data-edge]')).toHaveCount(1);

  // Keyboard: ArrowRight or ArrowLeft reaches the other node (the layout decides the side), Enter keeps it selected.
  const alpha = map.getByRole('button', { name: 'Problem Alpha', exact: true });
  await alpha.focus();
  const beta = map.getByRole('button', { name: 'Problem Beta', exact: true });
  const [a, b] = [await alpha.boundingBox(), await beta.boundingBox()];
  if (!a || !b) throw new Error('no node boxes');
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  await page.keyboard.press(
    dx >= dy ? (b.x > a.x ? 'ArrowRight' : 'ArrowLeft') : b.y > a.y ? 'ArrowDown' : 'ArrowUp',
  );
  await expect(beta).toBeFocused();
  await page.keyboard.press('Enter');
  const detail = page.getByTestId('graph-detail');
  await expect(detail.getByRole('heading', { name: 'Problem Beta', exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Reduced from Problem Alpha' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail.getByText(/Select a node or an arrow/)).toBeVisible();

  // The chip shows "?" until clicked; then the label and body appear.
  const chip = map.getByRole('button', { name: 'Show the idea for Problem Alpha → Problem Beta' });
  await expect(chip).toHaveText('?');
  await expect(page.getByText('beta-edge-label')).toHaveCount(0);
  await chip.click();
  await expect(map.getByText('beta-edge-label')).toBeVisible();
  await expect(detail.getByText('beta-edge-body')).toBeVisible();

  // Zoom keys work from the map.
  const level = page.getByTestId('zoom-level');
  const before = Number.parseInt((await level.textContent()) ?? '', 10);
  await alpha.focus();
  await page.keyboard.press('-');
  await expect.poll(async () => Number.parseInt((await level.textContent()) ?? '', 10)).toBeLessThan(before);

  expect(logs.filter((l) => /hydrat|React error #(418|423|425)/i.test(l))).toEqual([]);
});

test('cards view: the gate keeps later cards off the page, the move is revealed on demand, cue-only hides titles', async ({
  page,
}) => {
  const slug = await sharedCourse(page, 'gated');
  await mcpCall(page.request, 'put_course_index', { course: slug, ...cardsIndex });

  await page.goto(`/c/${slug}/indexes/techniques`);
  await hydrated(page);
  const cards = page.getByTestId('index-cards');
  await expect(cards.getByRole('heading', { name: 'Alpha technique' })).toBeVisible();
  await expect(cards.getByRole('heading', { name: 'Beta technique' })).toBeVisible();
  await expect(cards.getByText('alpha-cue-text')).toBeVisible();

  // The unit-3 card is in neither the DOM nor the raw response.
  await expect(page.getByText(HIDDEN_CARD_TITLE)).toHaveCount(0);
  const raw = await (await page.request.get(`/c/${slug}/indexes/techniques`)).text();
  expect(raw).toContain('Alpha technique');
  for (const leak of [HIDDEN_CARD_TITLE, HIDDEN_CARD_BODY, 'gamma-cue-text']) expect(raw).not.toContain(leak);

  // Recall on: the move is not in the rendered DOM yet. (A visible card's text is in the page data by design;
  // recall hides it from the DOM, the gate keeps hidden cards out of the data.)
  // "Show the move" reveals the body and the fields in the stored order.
  await expect(page.getByText('alpha-move-body')).toHaveCount(0);
  await cards.getByRole('button', { name: 'Show the move' }).first().click();
  await expect(page.getByText('alpha-move-body')).toBeVisible();
  await expect(cards.locator('dt')).toHaveText(['Idea', 'Algorithm', 'Correctness', 'Time']);
  await expect(page.getByText('beta-move-body')).toHaveCount(0);

  // Cue only: titles go, "Card N" stays, and the move brings the title back.
  await page.getByRole('radio', { name: 'Cue only' }).click();
  await expect(page.getByText('Beta technique')).toHaveCount(0);
  await expect(cards.getByRole('heading', { name: 'Card 2' })).toBeVisible();
  await cards
    .getByRole('article')
    .filter({ hasText: 'Card 2' })
    .getByRole('button', { name: 'Show the move' })
    .click();
  await expect(cards.getByRole('heading', { name: 'Beta technique' })).toBeVisible();
});

test('matrix view: the gate keeps later rows off the page, cells are revealed by keyboard, Show row reveals one row', async ({
  page,
}) => {
  const slug = await sharedCourse(page, 'gated');
  await mcpCall(page.request, 'put_course_index', { course: slug, ...matrixIndex });

  await page.goto(`/c/${slug}/indexes/properties`);
  await hydrated(page);
  const matrix = page.getByTestId('index-matrix');
  await expect(matrix.getByRole('rowheader', { name: /Alpha sort/ })).toBeVisible();
  await expect(matrix.getByRole('rowheader', { name: /Beta sort/ })).toBeVisible();

  // The unit-3 row and its cells are in neither the DOM nor the raw response.
  await expect(page.getByText(HIDDEN_ROW_LABEL)).toHaveCount(0);
  const raw = await (await page.request.get(`/c/${slug}/indexes/properties`)).text();
  expect(raw).toContain('Alpha sort');
  for (const leak of [HIDDEN_ROW_LABEL, HIDDEN_ROW_VALUE]) expect(raw).not.toContain(leak);

  // Recall on: no cell value is in the DOM. Keyboard: Enter reveals and selects, arrows move the one tab stop.
  await expect(page.getByText('alpha-time-value')).toHaveCount(0);
  const first = matrix.getByRole('gridcell').first();
  await first.focus();
  await page.keyboard.press('Enter');
  await expect(first).toContainText('alpha-time-value');
  await expect(page.getByTestId('matrix-detail')).toContainText('alpha-time-note');
  await page.keyboard.press('ArrowRight');
  await expect(matrix.getByRole('gridcell').nth(1)).toBeFocused();
  await page.keyboard.press('Space');
  await expect(matrix.getByRole('gridcell').nth(1)).toContainText('alpha-space-value');
  await expect(matrix.locator('td[tabindex="0"]')).toHaveCount(1);
  await expect(page.getByText('beta-time-value')).toHaveCount(0);

  // A cell with no value reads "No value".
  await expect(matrix.getByRole('gridcell').nth(2).getByText('No value')).toBeAttached();

  // Show row reveals Beta's cells and nothing else.
  await matrix.getByRole('button', { name: 'Show row Beta sort' }).click();
  await expect(page.getByText('beta-time-value')).toBeVisible();
  await expect(page.getByText('beta-stable-value')).toBeVisible();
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
    const slug = await sharedCourse(page, 'open');
    await mcpCall(page.request, 'put_course_index', { course: slug, ...treeIndex });
    await page.goto(`/c/${slug}/overview`);
    await hydrated(page);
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
  test('phone: the relation map and its detail panel are stacked', async ({ page, context, baseURL }) => {
    await context.addCookies([
      { name: 'quire.platform', value: 'phone', url: baseURL ?? 'http://localhost:3000' },
    ]);
    const slug = await sharedCourse(page, 'open');
    await mcpCall(page.request, 'put_course_index', { course: slug, ...relationsIndex });
    await page.goto(`/c/${slug}/indexes/result-map`);
    await hydrated(page);
    const canvas = page.getByRole('group', { name: /Relation map/ });
    const detail = page.getByTestId('relation-detail');
    await expect(canvas).toBeVisible();
    const [c, d] = [await canvas.boundingBox(), await detail.boundingBox()];
    expect(c && d && d.y >= c.y + c.height - 1).toBe(true);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('phone: the graph map and its detail panel are stacked', async ({ page, context, baseURL }) => {
    await context.addCookies([
      { name: 'quire.platform', value: 'phone', url: baseURL ?? 'http://localhost:3000' },
    ]);
    const slug = await sharedCourse(page, 'open');
    await mcpCall(page.request, 'put_course_index', { course: slug, ...graphIndex });
    await page.goto(`/c/${slug}/indexes/reductions`);
    await hydrated(page);
    const canvas = page.getByRole('group', { name: /Graph map/ });
    const detail = page.getByTestId('graph-detail');
    await expect(canvas).toBeVisible();
    const [c, d] = [await canvas.boundingBox(), await detail.boundingBox()];
    expect(c && d && d.y >= c.y + c.height - 1).toBe(true);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('phone: cards stack in one column', async ({ page, context, baseURL }) => {
    await context.addCookies([
      { name: 'quire.platform', value: 'phone', url: baseURL ?? 'http://localhost:3000' },
    ]);
    const slug = await sharedCourse(page, 'open');
    await mcpCall(page.request, 'put_course_index', { course: slug, ...cardsIndex });
    await page.goto(`/c/${slug}/indexes/techniques`);
    await hydrated(page);
    await expect(page.getByRole('article')).toHaveCount(3);
    const boxes = await page.getByRole('article').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y };
      }),
    );
    expect(boxes.length).toBe(3);
    expect(new Set(boxes.map((b) => Math.round(b.x))).size).toBe(1);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
  test('phone: the matrix scrolls sideways with its first column and header held in place', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await context.addCookies([
      { name: 'quire.platform', value: 'phone', url: baseURL ?? 'http://localhost:3000' },
    ]);
    // A course of its own: the page-overflow check below measures this index alone, not the shared course's chip row.
    const slug = await createCourse(page, `E2E phone matrix ${Date.now()}`);
    await mcpCall(page.request, 'put_course_index', { course: slug, ...matrixIndex });
    await page.goto(`/c/${slug}/indexes/properties`);
    await hydrated(page);
    const wrap = page.getByRole('region', { name: /matrix/i });
    const scrolls = await wrap.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(scrolls).toBe(true);
    const rowHead = page.getByRole('rowheader', { name: /Alpha sort/ });
    const colHead = page.getByRole('columnheader', { name: 'Time', exact: true });
    expect(await rowHead.evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
    expect(await colHead.evaluate((el) => getComputedStyle(el).position)).toBe('sticky');

    const before = await rowHead.boundingBox();
    await wrap.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await expect.poll(() => wrap.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    const after = await rowHead.boundingBox();
    expect(before && after && Math.round(after.x) === Math.round(before.x)).toBe(true);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

/** The index as the assistant would read it back: draft flag, revision and the stored cards or cells. */
async function readIndex(page: Page, slug: string, key: string) {
  const r = await mcpCall(page.request, 'get_course_index', { course: slug, key });
  return r.json as {
    draft: boolean;
    revision: number;
    data: { cards?: Array<{ unit: number; title: string; body: string }>; cells?: Array<{ value: string }> };
  };
}

test('correct entries in place: accept a draft, edit a card, delete a card, and hidden cards stay untouched', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  const slug = await sharedCourse(page, 'gated');
  // A key of its own on the shared course: this test changes the index (the cards view test reads 'techniques').
  const edited = { ...cardsIndex, key: 'techniques-edit' };
  await mcpCall(page.request, 'put_course_index', { course: slug, ...edited });

  await page.goto(`/c/${slug}/indexes/${edited.key}`);
  await hydrated(page);
  // Edit mode is off on every visit, and no edit button shows.
  const toggle = page.getByTestId('edit-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Edit Alpha technique' })).toHaveCount(0);

  // Accept the draft: the badge goes, and the assistant sees an accepted index at revision 2.
  await page.getByRole('button', { name: 'Accept draft' }).click();
  await expect(page.getByTestId('edit-status')).toHaveText('Accepted.');
  await expect(page.getByTestId('draft-badge')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Accept draft' })).toHaveCount(0);
  expect(await readIndex(page, slug, edited.key)).toMatchObject({ draft: false, revision: 2 });

  // Edit a card title.
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Edit Alpha technique' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Title').fill('Alpha technique, corrected');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('edit-status')).toHaveText('Saved.');
  await expect(page.getByRole('heading', { name: 'Alpha technique, corrected' })).toBeVisible();
  const afterEdit = await readIndex(page, slug, edited.key);
  expect(afterEdit.revision).toBe(3);
  expect(afterEdit.data.cards?.map((c) => c.title)).toEqual([
    'Alpha technique, corrected',
    'Beta technique',
    HIDDEN_CARD_TITLE,
  ]);
  // The card the gate hides was carried over byte for byte.
  expect(afterEdit.data.cards?.[2]).toEqual(cardsIndex.data.cards[2]);

  // Delete a card after confirming.
  await page.getByRole('button', { name: 'Edit Beta technique' }).click();
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(dialog.getByTestId('delete-confirm')).toContainText('cannot be undone');
  await dialog.getByTestId('delete-confirm').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Beta technique' })).toHaveCount(0);
  const afterDelete = await readIndex(page, slug, edited.key);
  expect(afterDelete.data.cards?.map((c) => c.title)).toEqual([
    'Alpha technique, corrected',
    HIDDEN_CARD_TITLE,
  ]);

  // The assistant may no longer replace the index blindly: the corrected text tells it to read first.
  await expect(mcpCall(page.request, 'put_course_index', { course: slug, ...edited })).rejects.toThrow(
    /corrections/,
  );

  // Hydration stayed clean through every state above.
  expect(consoleErrors.filter((m) => /hydrat/i.test(m))).toEqual([]);
});

test('correct entries in place: a new draft arriving mid-edit shows the stale message, and Reload then Save succeeds', async ({
  page,
}) => {
  const slug = await sharedCourse(page, 'open');
  // A key of its own on the shared course: this test changes the index (the phone cards test reads 'techniques').
  const key = 'techniques-stale';
  await mcpCall(page.request, 'put_course_index', { course: slug, ...cardsIndex, key });
  await page.goto(`/c/${slug}/indexes/${key}`);
  await hydrated(page);
  await page.getByTestId('edit-toggle').click();
  await page.getByRole('button', { name: 'Edit Alpha technique' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Title').fill('Alpha technique, mine');

  // A new draft arrives from chat (revision 1 is the one the page read); only another card changes.
  const redraft = {
    ...cardsIndex.data,
    cards: cardsIndex.data.cards.map((c) => (c.unit === 2 ? { ...c, body: 'beta-redrafted' } : c)),
  };
  await mcpCall(page.request, 'put_course_index', {
    course: slug,
    key,
    kind: cardsIndex.kind,
    title: cardsIndex.title,
    data: redraft,
    revision: 1,
  });

  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByTestId('editor-status')).toContainText('new draft');
  await expect(dialog.getByLabel('Title')).toHaveValue('Alpha technique, mine');
  await dialog.getByRole('button', { name: 'Reload' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  const stored = await readIndex(page, slug, key);
  expect(stored.draft).toBe(false);
  expect(stored.data.cards?.map((c) => c.title)[0]).toBe('Alpha technique, mine');
  expect(stored.data.cards?.[1]?.body).toBe('beta-redrafted');
});

test.describe('phone editing', () => {
  test('phone: a matrix cell is edited in a full-height sheet', async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await context.addCookies([
      { name: 'quire.platform', value: 'phone', url: baseURL ?? 'http://localhost:3000' },
    ]);
    const slug = await sharedCourse(page, 'open');
    // A key of its own on the shared course: this test changes the index (the phone matrix test reads 'properties').
    const key = 'properties-edit';
    await mcpCall(page.request, 'put_course_index', { course: slug, ...matrixIndex, key });
    await page.goto(`/c/${slug}/indexes/${key}`);
    await hydrated(page);
    await page.getByTestId('edit-toggle').click();
    await page.getByRole('gridcell').first().click();
    await page.getByRole('button', { name: /^Edit cell Alpha sort/ }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    const value = sheet.getByLabel('Value');
    expect(await value.evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px');
    await value.fill('alpha-time-corrected');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByTestId('edit-status')).toHaveText('Saved.');
    const stored = await readIndex(page, slug, key);
    expect(stored.data.cells?.[0]?.value).toBe('alpha-time-corrected');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
