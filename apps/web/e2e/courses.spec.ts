import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';

const samplePdf = fileURLToPath(new URL('./fixtures/sample.pdf', import.meta.url));

async function createCourse(page: Page, name: string) {
  await page.goto('/courses');
  await page.getByRole('button', { name: 'New course' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Course code').fill('89-123');
  await page.getByLabel('Semester').fill('2027 A');
  await page.getByLabel('Links').fill('Moodle | https://example.edu/moodle');
  await page.getByRole('button', { name: 'Create course' }).click();
  await expect(page).toHaveURL(/\/c\/[^/]+\/overview$/);
  const slug = page.url().match(/\/c\/([^/]+)\//)?.[1];
  if (!slug) throw new Error('no course slug');
  return slug;
}

/** React is live (clicks before that are dropped during hydration, noticeably on a dev server). */
const hydrated = (page: Page) => page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' });

test('two sides: / remembers the last side, the switch moves between them', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/research$/);
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();
  // The shell renders the theme toggle.
  await expect(page.getByRole('button', { name: /switch to (dark|light) mode/i })).toBeVisible();
  await hydrated(page);
  await page.getByRole('radio', { name: 'Courses' }).click();
  await expect(page).toHaveURL(/\/courses$/);
  await expect(page.getByRole('heading', { name: 'Courses' })).toBeVisible();
  await page.goto('/');
  await expect(page).toHaveURL(/\/courses$/);
  await hydrated(page);
  await page.getByRole('radio', { name: 'Research' }).click();
  await expect(page).toHaveURL(/\/research$/);
});

test('course lifecycle: create, archive with undo, lectures, notes, synthesis, homework, tests', async ({
  page,
}) => {
  // The grading step waits out a 30 s retry backoff on top of the rest of the journey.
  test.setTimeout(180_000);
  const name = `E2E course ${Date.now()}`;
  const slug = await createCourse(page, name);

  await test.step('overview and tabs', async () => {
    await expect(page.getByRole('heading', { name })).toBeVisible();
    await expect(page.getByText('89-123 · 2027 A')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Moodle' })).toBeVisible();
    for (const tab of ['Lectures', 'Recitations', 'Homework', 'Tests', 'Documents', 'Notes', 'Chat']) {
      await expect(page.getByLabel('Sections').getByRole('link', { name: tab, exact: true })).toBeVisible();
    }
    // Research-only pages are not found for a course (streamed, so the status is 200 and the body says so);
    // the /p prefix redirects to /c.
    await page.goto(`/c/${slug}/experiments`);
    await expect(page.getByText(/could not be found/i)).toBeVisible();
    await page.goto(`/p/${slug}/overview`);
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/overview$`));
  });

  await test.step('archive and unarchive from the Courses home', async () => {
    await page.goto('/courses');
    await expect(page.getByRole('link', { name })).toBeVisible();
    await page.getByRole('button', { name: `Archive ${name}` }).click();
    const toast = page.getByTestId('toast');
    await expect(toast).toContainText(`Archived ${name}`);
    await expect(page.getByRole('link', { name })).toHaveCount(0);
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByRole('link', { name })).toBeVisible();
    await page.getByRole('button', { name: `Archive ${name}` }).click();
    await expect(page.getByRole('link', { name })).toHaveCount(0);
    await page
      .getByTestId('archived-section')
      .getByRole('button', { name: /Archived/ })
      .click();
    await expect(page.getByRole('link', { name })).toBeVisible();
    await page.getByRole('button', { name: `Unarchive ${name}` }).click();
    await page
      .getByTestId('archived-section')
      .getByRole('button', { name: /Archived/ })
      .click();
    await expect(page.getByRole('link', { name })).toBeVisible();
  });

  await test.step('note folders: Raw and Synthesized exist', async () => {
    await page.goto(`/c/${slug}/notes`);
    const tree = page.getByTestId('notes-folders');
    await expect(tree.getByRole('button', { name: /Raw/ })).toBeVisible();
    await expect(tree.getByRole('button', { name: /Synthesized/ })).toBeVisible();
  });

  await test.step('drop a deck on Lectures and take a note beside it', async () => {
    await page.goto(`/c/${slug}/lectures`);
    await expect(page.getByRole('heading', { name: 'Lectures', exact: true })).toBeVisible();
    // Through the button's file chooser (rather than setInputFiles on the hidden input) so the page is hydrated
    // before the change event fires. A single dropped file redirects to its new lecture.
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Add decks' }).click(),
    ]);
    await chooser.setFiles(samplePdf);
    await Promise.race([
      page.waitForURL(new RegExp(`/c/${slug}/lectures/[^/]+$`), { timeout: 30_000 }),
      page
        .locator('[data-testid="upload-item"][data-status="error"]')
        .waitFor({ timeout: 30_000 })
        .then(async () => {
          throw new Error(
            `drop failed: ${await page.locator('[data-testid="upload-item"][data-status="error"]').innerText()}`,
          );
        }),
    ]);
    await expect(page.getByTestId('session-page')).toBeVisible();
    await expect(page.getByTestId('pdf-viewer')).toBeVisible();
    const pane = page.getByTestId('session-note-pane');
    await expect(pane).toBeVisible();
    const editor = pane.locator('.cm-content');
    await editor.click();
    // Formatting shortcut: type a word, select it all, wrap it in bold with Mod-b (ControlOrMeta picks the platform
    // modifier). The selection becomes `**mutex**`; then clear the note so the rest of the step starts empty.
    await page.keyboard.type('mutex');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+b');
    await expect(editor).toContainText('**mutex**');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('Race condition: two threads touch shared state without a lock.');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Alt+t');
    await page.keyboard.type('Associative reductions parallelise.');
    await expect(editor).toContainText('**Theorem:** Associative reductions parallelise.');
    await pane.getByRole('button', { name: /Cite slide/ }).click();
    await expect(editor).toContainText('#1]]');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Alt+q');
    await page.keyboard.type('Why does ==associativity== matter?');
    await expect(editor).toContainText('**Question:** Why does ==associativity== matter?');
    // Live formatting decorates the raw source in place: the bold label reads bold, ==highlight== tints its content.
    await expect(pane.locator('.cm-md-strong').first()).toHaveText('Theorem:');
    await expect(pane.locator('.cm-md-mark')).toHaveText('associativity');
    await expect(pane.getByText('Saved', { exact: true })).toBeVisible({ timeout: 10_000 });
    // Ask from the deck sends the note along with the slides; the mock answer says so and cites the note.
    await page.getByTitle('Ask the AI about this document').click();
    const ask = page.getByRole('dialog', { name: 'Ask' });
    await expect(ask.getByTestId('ask-note-context')).toContainText('lecture note');
    await ask.getByLabel('Question').fill('What is a race condition?');
    await ask.getByLabel('Question').press('Enter');
    await expect(ask.getByTestId('chat-message').nth(1)).toContainText('was in context', { timeout: 20_000 });
    await expect(ask.locator('a[href*="/notes/"]')).toContainText('Lecture 1');
    await page.keyboard.press('Escape');
    // The deck shows up in Documents and the note under Raw.
    await page.goto(`/c/${slug}/notes`);
    await page.getByTestId('notes-folders').getByRole('button', { name: /Raw/ }).click();
    await expect(page.getByRole('link', { name: /^Lecture 1/ })).toBeVisible();
  });

  await test.step('edit a lecture’s title and date', async () => {
    await page.goto(`/c/${slug}/lectures`);
    const list = page.getByTestId('lectures-list');
    await list.getByRole('button', { name: /^Edit/ }).first().click();
    const dlg = page.locator('dialog[open]');
    await dlg.getByLabel('Title').fill('Edited topic');
    await dlg.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(list.getByText('Edited topic')).toBeVisible();
    // Leave the page on the Notes/Raw view the next step expects.
    await page.goto(`/c/${slug}/notes`);
    await page.getByTestId('notes-folders').getByRole('button', { name: /Raw/ }).click();
  });

  await test.step('synthesize the raw note (AI_MOCK)', async () => {
    await page.getByRole('link', { name: /^Lecture 1/ }).click();
    await expect(page.locator('strong.term-label[data-kind="question"]')).toBeVisible();
    await expect(page.locator('mark', { hasText: 'associativity' })).toBeVisible();
    await page.getByRole('button', { name: 'Synthesize', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByTestId('synthesis-estimate')).toContainText('$', { timeout: 15_000 });
    await dialog.getByRole('button', { name: 'Synthesize', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/notes/`));
    // Generating state resolves to the mock body; the page polls itself.
    await expect(page.locator('strong.term-label[data-kind="definition"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('synth-lines')).toContainText('Synthesized from');
    await expect(page.locator('.callout, blockquote').first()).toBeVisible();
    await page
      .getByTestId('notes-folders')
      .getByRole('button', { name: /Synthesized/ })
      .click();
    await expect(page.locator('[data-status="ready"]').first()).toBeVisible();
  });

  await test.step('homework: assignment, checklist, grade', async () => {
    await page.goto(`/c/${slug}/homework`);
    await page.getByRole('button', { name: 'Assignment' }).click();
    await page.getByLabel('Title').fill('OpenMP reductions');
    await page.getByLabel('Questions').fill('Q1\nQ2');
    await page.getByRole('button', { name: 'Create assignment' }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/homework/[^/]+$`));
    const questions = page.getByTestId('assignment-question');
    await expect(questions).toHaveCount(2);
    const first = questions.first().getByRole('button', { name: /To do|Working|Done|Stuck/ });
    await first.click();
    await expect(first).toHaveText('Working');
    await first.click();
    await expect(first).toHaveText('Done');
    await expect(page.getByText('1/2 done')).toBeVisible();
    await page.getByLabel('Score').fill('88');
    await page.getByLabel('Score').blur();
    await expect(page.getByLabel('Status')).toHaveValue('graded', { timeout: 10_000 });
    await page.goto(`/c/${slug}/homework`);
    await expect(page.getByText('Graded')).toBeVisible();
    await page.goto(`/c/${slug}/overview`);
    await expect(page.getByRole('heading', { name: 'Due next' })).toBeVisible();
  });

  await test.step('tests: weekly test, mark, re-read list (AI_MOCK)', async () => {
    await page.goto(`/c/${slug}/tests`);
    await expect(page.getByTestId('practice-count')).toContainText('0/5');
    await expect(page.getByRole('button', { name: 'Tri-weekly test' })).toBeDisabled();
    await page.getByRole('button', { name: 'Weekly test', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByTestId('test-estimate')).toContainText('about $', { timeout: 15_000 });
    await dialog.getByRole('button', { name: 'Generate' }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/tests/[^/]+$`));
    const questions = page.getByTestId('test-question');
    await expect(questions).toHaveCount(2, { timeout: 30_000 });
    await questions.first().getByRole('button', { name: 'Reveal answer' }).click();
    await expect(page.getByTestId('model-answer')).toBeVisible();
    await questions.nth(0).getByRole('radio', { name: 'Fail' }).click();
    await questions.nth(1).getByRole('radio', { name: 'Pass' }).click();
    await expect(questions.nth(1)).toHaveAttribute('data-result', 'pass', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Finish marking' }).click();
    await expect(page.getByText(/Marked: 3 \/ 5 points/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('reread-list')).toBeVisible({ timeout: 30_000 });
    await page.goto(`/c/${slug}/overview`);
    await expect(page.getByTestId('reread-list')).toBeVisible();
  });

  await test.step('tests: quick test from learned sessions (AI_MOCK)', async () => {
    await page.goto(`/c/${slug}/tests`);
    await page.getByRole('button', { name: 'Quick test', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByTestId('test-estimate')).toContainText('about $', { timeout: 15_000 });
    // No learned-through marker is set, so every session counts as learned and the latest lecture is pre-selected.
    await expect(dialog.getByRole('checkbox').last()).toBeChecked();
    await dialog.getByRole('button', { name: 'Generate' }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/tests/[^/]+$`));
    await expect(page.getByTestId('test-question')).toHaveCount(5, { timeout: 30_000 });
    await expect(page.locator('[data-qtype="recall"]')).toHaveCount(3);
    await expect(page.locator('[data-qtype="classify"]')).toHaveCount(2);
    // The e2e course is mixed, so the classify format is true/false.
    await expect(page.getByTestId('question-choices')).toHaveCount(2);
    const verdict = page.getByTestId('question-choices').first();
    await expect(verdict.getByRole('radio', { name: 'True' })).toBeVisible();
    await expect(verdict.getByRole('radio', { name: 'False' })).toBeVisible();
    await page.goto(`/c/${slug}/tests`);
    await expect(page.getByTestId('tests-list')).toContainText('quick');
  });

  await test.step('tests: answer a quick test, submit, start the next one (AI_MOCK)', async () => {
    await page.goto(`/c/${slug}/tests`);
    await page
      .getByRole('link', { name: /Mock quick test/ })
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/tests/[^/]+$`));
    const firstTestUrl = page.url();
    const questions = page.getByTestId('test-question');
    await expect(questions).toHaveCount(5, { timeout: 30_000 });
    // Nothing to self-mark or reveal before submitting.
    await expect(page.getByRole('button', { name: 'Reveal answer' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Finish marking' })).toHaveCount(0);

    await page.getByLabel('Answer to question 1').fill('Two threads race on shared state.');
    await expect(questions.nth(0).locator('[data-status="saved"]')).toBeVisible({ timeout: 10_000 });
    await questions.nth(3).getByRole('radio', { name: 'False' }).check();
    await page.getByLabel('Answer to question 4').fill('A counterexample: two writers, no lock.');
    await expect(questions.nth(3).locator('[data-status="saved"]')).toBeVisible({ timeout: 10_000 });

    await page.reload();
    await expect(page.getByLabel('Answer to question 1')).toHaveValue('Two threads race on shared state.');
    await expect(questions.nth(3).getByRole('radio', { name: 'False' })).toBeChecked();
    await expect(page.getByLabel('Answer to question 4')).toHaveValue(
      'A counterexample: two writers, no lock.',
    );

    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Submit answers' }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/tests$`), { timeout: 15_000 });
    // L4's grader may already be running; either way the test is no longer waiting for the student.
    await expect(page.getByTestId('test-meta').filter({ hasText: 'quick' }).first()).toHaveText(
      /grading…|marked/,
    );

    // The next test starts straight away, while the first is still grading.
    await page.getByRole('button', { name: 'Quick test', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByTestId('test-estimate')).toContainText('about $', { timeout: 15_000 });
    await dialog.getByRole('button', { name: 'Generate' }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/tests/[^/]+$`));
    await expect(page.getByTestId('test-question')).toHaveCount(5, { timeout: 30_000 });
    await expect(page.getByRole('textbox')).toHaveCount(5);

    // The submitted test is read-only: no box, no Submit, and the answers are shown.
    await page.goto(firstTestUrl);
    await expect(page.getByRole('button', { name: 'Submit answers' })).toHaveCount(0);
    await expect(page.getByRole('textbox')).toHaveCount(0);
    await expect(page.getByTestId('submitted-answer')).toHaveCount(5);
    await expect(page.getByTestId('submitted-answer').first()).toContainText(
      'Two threads race on shared state.',
    );
  });

  await test.step('tests: graded feedback arrives in the background (AI_MOCK)', async () => {
    // The newest quick test is the second one, generated while the first was grading.
    await page.goto(`/c/${slug}/tests`);
    await page
      .getByRole('link', { name: /Mock quick test/ })
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/tests/[^/]+$`));
    const secondTestUrl = page.url();
    const questions = page.getByTestId('test-question');
    await expect(questions).toHaveCount(5, { timeout: 30_000 });

    // The first grading attempt fails and the job waits out its backoff, so "grading…" is deterministic. The mock's
    // fail-once memory is per server process, so the answer is unique per run (a retry must fail once again too).
    await page.getByLabel('Answer to question 1').fill(`MOCK_FAIL_ONCE the definition ${Date.now()}`);
    await expect(questions.nth(0).locator('[data-status="saved"]')).toBeVisible({ timeout: 10_000 });
    await questions.nth(3).getByRole('radio', { name: 'False' }).check();
    await expect(questions.nth(3).locator('[data-status="saved"]')).toBeVisible({ timeout: 10_000 });
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Submit answers' }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/tests$`), { timeout: 15_000 });

    const row = page.getByTestId('test-meta').first();
    await expect(row).toHaveAttribute('data-grading', /queued|grading/);
    await expect(row).toContainText('grading…');

    await page.goto(secondTestUrl);
    await expect(page.getByTestId('grading-banner')).toBeVisible();
    // Worker tick, 30 s of backoff after the failed attempt, plus margin.
    const feedback = page.getByTestId('question-feedback');
    await expect(feedback).toHaveCount(5, { timeout: 90_000 });
    await expect(feedback.first()).toHaveAttribute('data-verdict', 'correct');
    for (let i = 1; i < 5; i++) await expect(feedback.nth(i)).toHaveAttribute('data-verdict', 'partial');
    await expect(page.getByTestId('quick-score')).toContainText('17 / 25');
    await expect(page.getByTestId('reread-list')).toBeVisible({ timeout: 30_000 });

    await page.goto(`/c/${slug}/tests`);
    await expect(page.getByTestId('test-meta').first()).toContainText('marked · 17/25');

    // The first test was graded in the meantime too.
    await page
      .getByRole('link', { name: /Mock quick test/ })
      .last()
      .click();
    await expect(page.getByTestId('question-feedback')).toHaveCount(5, { timeout: 60_000 });
  });

  await test.step('lecture note: switch to a new note without deleting the existing one', async () => {
    await page.goto(`/c/${slug}/lectures`);
    await page.getByTestId('lectures-list').getByRole('link').first().click();
    await page.waitForURL(new RegExp(`/c/${slug}/lectures/[^/]+`));
    const pane = page.getByTestId('session-note-pane');
    await expect(pane).toBeVisible();
    // The tied note still holds the text written earlier.
    await expect(pane.locator('.cm-content')).toContainText('Race condition');
    // Switch to a brand-new note as the lecture's note.
    await pane.getByRole('button', { name: 'Change note' }).click();
    await page.locator('dialog[open]').getByRole('button', { name: 'New blank note' }).click();
    await expect(pane.locator('.cm-content')).not.toContainText('Race condition');
    // The previous note was NOT deleted: Raw now holds both it and the new one.
    await page.goto(`/c/${slug}/notes`);
    await page.getByTestId('notes-folders').getByRole('button', { name: /Raw/ }).click();
    await expect(page.getByRole('link', { name: /^Lecture 1/ })).toHaveCount(2);
  });

  await test.step('delete the deck, then delete the lecture (its notes survive)', async () => {
    await page.goto(`/c/${slug}/lectures`);
    await page.getByTestId('lectures-list').getByRole('link').first().click();
    await page.waitForURL(new RegExp(`/c/${slug}/lectures/[^/]+`));
    page.once('dialog', (d) => d.accept());
    await page
      .getByTestId('deck-switch')
      .getByRole('button', { name: /^Delete deck/ })
      .click();
    await expect(page.getByText('No deck yet')).toBeVisible();
    // Delete the lecture itself from the list.
    await page.goto(`/c/${slug}/lectures`);
    page.once('dialog', (d) => d.accept());
    await page
      .getByTestId('lectures-list')
      .getByRole('button', { name: /^Delete/ })
      .first()
      .click();
    await expect(page.getByTestId('lectures-list').getByRole('link', { name: /Lecture 1/ })).toHaveCount(0);
    // Notes are untouched by deleting the lecture.
    await page.goto(`/c/${slug}/notes`);
    await page.getByTestId('notes-folders').getByRole('button', { name: /Raw/ }).click();
    await expect(page.getByRole('link', { name: /^Lecture 1/ })).toHaveCount(2);
  });
});
