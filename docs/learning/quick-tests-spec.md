# Quick tests with background grading: spec

Status: planned. Stories L2–L5.

## Problem

Today's tests are printed or exported as PDFs, answered on paper, and marked by the student against a model answer. That fits a weekly or tri-weekly sitting. It does not fit the loop this feature serves: right after learning a lecture, answer five short questions from memory, submit, move straight on to a second test, and read feedback later. Exams in the target courses mostly ask the student to prove, refute or classify a new claim, model a new problem in a taught formalism, or design an algorithm in a fixed format. So the practice has to include questions in that shape, not recall alone.

## Behaviour

### Creating a quick test
- The Tests tab gains a **Quick test** button next to Weekly and Tri-weekly.
- The dialog picks sessions. It pre-selects the latest learned session; only learned sessions can be chosen (`learned-through-spec.md`). It shows the usual cost estimate.
- Generation produces **five questions**:
  - **Three recall questions:** a definition, a theorem statement, or the one key move of a proof. Two are accepted when one classify question needs the room.
  - **Two classify questions** in the course's exam format. Each classify question has a claim, a fixed choice set, and a free-text justification. The choice set is filled in by the server from the course's classify format, never by the model.
- The choice set depends on the course's **classify format**, a course setting with these defaults per course type:

  | Course type | Classify format | Choices |
  |---|---|---|
  | theoretical | `prove-refute-open` | provable · refutable · equivalent to an open question |
  | mixed | `true-false-reason` | true · false (with a reason) |
  | practical | `design` | no choices; the answer is written under Idea / Algorithm / Correctness / Time headings |

  Each course can override the default in its settings.
- A quick test is stored as a `weekly` test with `format = 'quick'`. The `test_kind` enum gains no new value, and concepts missed in quick tests feed later weekly tests.
- There is no multiple choice beyond the classify choice set.
- Questions use only material from the selected sessions. They may reuse earlier learned sessions for contrast, but never later ones.

### Answering
- The test opens in the app with one card per question. Each card has a Markdown answer box with math preview and `dir="auto"` for mixed-direction text, plus radio buttons for classify choices. Answers autosave.
- **Submit** freezes the answers, queues grading and returns to the Tests list with the test marked "Grading…". The student can open or generate the next test immediately; nothing waits for grading.
- A test can be submitted once. A new attempt is a new test.

### Grading (in Quire)
- A durable background job (`grade-test`, on the jobs worker) grades each answer with the course material and the question's model answer as reference.
- For each question it produces:
  - a **verdict**: correct, partial or incorrect;
  - a **score** from 0 to 5;
  - a **comment** on what was right and what was wrong;
  - a **fix**: the single change that recovers the most points.

  The test also gets an **overall** line.
- Grading uses an optional model setting, `models.testGrade`. When it is unset, grading falls back to the weekly-test model, so a Claude-only setup never gets a GPT default. It goes through the existing budget check and usage ledger. The task name is `test-grade`.
- When grading finishes:
  - feedback appears under each question, and the Tests list shows the score;
  - verdicts map onto the existing `test_questions.result` (correct → pass, partial → partial, incorrect → fail) and the test becomes `marked`. Weak concepts therefore feed later weekly tests and the re-read list exactly as self-marking does today.
- Failures are retried by the job worker. After the last attempt the test shows "Grading failed" with a Retry button. The answers are never lost.

### Grading in chat (alternative)
- A course setting, **Grading: in Quire | in chat**, defaults to in Quire.
- In chat mode, Submit queues nothing. The chat assistant grades through MCP tools:
  - `get_test_submission {course, testId?}` returns the latest ungraded submission (questions, choices, answers, model answers).
  - `post_test_feedback {course, testId, overall, feedback[]}` takes one entry per question: `{n, verdict, score, comment, fix}`.

  The feedback lands in the same place as in-app grading and follows the same mapping.
- `create_test {course, title, sessionNumbers?, recitationNumbers?, questions[]}` lets the chat assistant author a quick test directly. MCP previously had no way to create a test.
  - Each question is `{type: recall|classify, prompt, choices?, modelAnswer, concept}`, and a test has 1 to 10 questions in any mix.
  - `sessionNumbers` are lecture numbers and `recitationNumbers` are recitation numbers, because the two are numbered independently. Every number must exist and be learned, and omitting both gives a test with no reference sessions.
  - `choices` is accepted and ignored: the server always sets the choice set from the course's classify format, and the result says when what was sent differed.
- Chat grading serves only submissions in the `chat` status. A submission graded in Quire, including a failed one, is never taken over, and feedback can be posted once.

## Data (expand-only)

Changes to existing tables:
- **`tests`:**
  - `format text not null default 'paper'`, with values `paper` or `quick`. This is a new column, not a new `test_kind` value.
  - `grading_mode text`, which is null for paper tests.
- **`test_questions`:**
  - `type text`, which is null for paper tests, otherwise `recall` or `classify`;
  - `choices jsonb`, which is null when there are no choices.

New tables:
- **`test_submissions`:** `id`, `test_id` (unique), `submitted_at` (null while the answers are a draft), `actor_login`, and `grading_status`. The status is a text check, not an enum: `draft` (the default, which holds the autosaved answers), `queued`, `grading`, `done`, `failed` or `chat`. Also `overall`, `error` and `graded_at`.
- **`test_answers`:** `id`, `submission_id`, `question_id` (unique together with `submission_id`), `answer` (text), `choice` (text, nullable), `verdict` (text check, nullable), `score` (smallint, nullable), `comment`, `fix`, and `updated_at`.

New course settings in `projects.meta`. Both are optional in the schema, so that saving the course-details form never resets them:
- `classifyFormat`: when unset, the course type gives the default;
- `gradingMode`: when unset, it means `in-app`.

The new columns on existing tables carry no CHECK constraints, because adding a constraint to an existing table is a contract migration. Their values are enforced in the application. The new tables do carry CHECK constraints.

Neither table nor setting is exposed in the mobile API in this phase.

## Prompts

- **`QUICK_SYSTEM`:** generates the questions. It states the exact counts, the classify format, the "only these sessions" rule, and the JSON shape `{title, questions:[{type, prompt, choices?, modelAnswer, concept}]}`.
- **`GRADE_SYSTEM`:** grades the answers. It is strict about precision, credits a correct idea phrased informally, and returns the feedback JSON. It never rewrites the student's answer as a full model solution; the `fix` field is one change.

## Stories

- **L2:** the migration, the generation path (`startQuickTest`, `runQuickTestGeneration`) and the Quick test button and dialog. The test is created with `format='quick'`, `grading_mode` copied from the course, and its questions.
- **L3:** the answering UI, autosave and the submit action.
- **L4:** the `grade-test` job handler, the feedback UI, the result mapping and Retry.
- **L5:** the MCP tools and the course settings for classify format and grading mode.

## Tests

- **Unit:** generation and grading JSON validation (zod); the verdict→result mapping; the classify-format defaults.
- **DB integration:** submit creates the submission and enqueues one job; the job writes feedback and marks the test; a retry after failure keeps the answers; a second submit is refused.
- **e2e:** generate (with a stubbed provider), answer, submit, see "Grading…", start another test, then see feedback after the stubbed job runs.
- **MCP:** golden transcripts for the three new tools.

## Out of scope

Mobile answering, timed tests, handwriting or photo answers, and grading of homework.
