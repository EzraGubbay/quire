# Learning method: overview and implementation plan

Status: **planned (2026-12-02)**. Four features, each with its own spec in this folder. They turn a study method into Quire features: fast first exposure to a lecture, then short retrieval tests that are graded in the background, with everything gated by how far the student has actually learned.

The method, in one paragraph: watch a recording fast, without notes and without stopping. Questions are marked with a timestamp and cleared in one batch afterwards. Before a lecture, answer a few pre-questions. A chapter map of the recording says which parts to skip, speed through, or attempt first. Afterwards, take short tests of about five questions: two or three recall questions and two "classify this claim" questions in the exam's own format. Submit, move on to the next test, and read the feedback when it arrives. Exam-shaped indexes (lecture tree, relation maps, technique cards) give the material a structure to retrieve from. Nothing shows material the student has not learned yet.

## Principles that constrain every feature

1. **Retrieval over review.** Practice is mostly answering, not re-reading. Recall supports problem-solving questions; it is never the whole test.
2. **Never show unlearned material.** Every generated or displayed item is gated by the course's "learned through" marker (`learned-through-spec.md`).
3. **Extraction is delegated; generation is the student's.** AI may draft questions, indexes and chapter maps from course material. Answering, correcting and filling in stay with the student.
4. **Do not interrupt.** Submitting a test never waits for grading. Marking a question during a recording never pauses it.
5. **Visual and interactive, not lists.** Indexes render as maps, trees and cards with a recall mode, not Markdown lists.
6. **Time saved beats features added.** Each feature ships in the smallest useful slice, in the order below.

## Features, in build order

| # | Feature | Spec | Why this order |
|---|---|---|---|
| 1 | "Learned through" marker per course | `learned-through-spec.md` | Tiny, and every other feature reads it |
| 2 | Quick tests: open answers, classify-claim questions, background grading | `quick-tests-spec.md` | The piece of the method that saves the most time per week |
| 3 | Course indexes as interactive views | `course-indexes-spec.md` | Useful once tests expose gaps; data-driven so every course type fits |
| 4 | Recording companion: chapter map, pre-questions, "?" marks | `recording-companion-spec.md` | Valuable, but the method already works with a note per session |

## Decisions on the open questions

- **Where grading runs:** in Quire, as a background job on the configured AI provider (the Claude subscription provider works), under the existing monthly budget. Chat-based grading is also possible through MCP tools, so a course can be set to "graded in chat" instead. Both paths write feedback to the same place.
- **Who authors index data:** AI drafts the data (through MCP or an in-app "draft from material" action). The student corrects entries in Quire. No hand-edited files.
- **Self-test in indexes:** click-to-reveal "recall mode" ships first. A "hide a node and ask for it" mode is a later story.
- **Unknown enum values:** Android has no fallback for unknown enum values, so no new values go on existing enums (`test_kind`, `test_status`, `session_kind`). New state lives in new columns or tables.

## Delivery pipeline

Each story below is a GitHub issue labelled `learning` and becomes one PR of about 400 changed lines or fewer, excluding tests. Each PR goes through these steps:

1. A plan per story: the exact files on `main`, atomic tasks, tests, acceptance and rollback.
2. Implementation in its own worktree. Each task is one commit with its own tests. Local gate: typecheck, lint and unit tests, plus DB integration tests when the story touches the DB.
3. The PR to `main`. CI runs lint, typecheck, unit tests, Playwright e2e and the image build.
4. An independent review against the spec. The fix loop runs at most three rounds.
5. A squash-merge, after which `deploy.yml` publishes a signed release. The server installs it, checks its health and rolls back by itself.
6. A post-deploy smoke check. If the smoke check fails, the change is reverted.

Migrations are expand-only. Only one migration PR is open at a time across the whole repo, shared with the backend refactor.

| Story | Feature | Summary | Migration |
|---|---|---|---|
| L1 | 1 | `learnedThrough` in course meta, its own action, marker UI on the sessions list, `learnedSessions()` helper, field in MCP `list_courses` | no |
| L2 | 2 | Quick-test schema (`tests.format`, question `type`/`choices`, submissions and answers tables) and generation gated by L1 | yes |
| L3 | 2 | In-app answering: autosave, submit, start the next test while grading runs | no |
| L4 | 2 | Background grading job, feedback under each question, results feed the existing weak-concept loop | no |
| L5 | 2 | MCP: `create_test`, `get_test_submission`, `post_test_feedback`; per-course grading mode | no |
| L6 | 3 | `course_indexes` table, zod schemas per index kind, MCP `put_course_index` | yes |
| L7 (built) | 3 | Indexes tab: lecture tree and relation map views with a type-filtered relation list, learned-through gate, recall mode. A kind with no view shows a plain outline. | no |
| L8 (built) | 3 | Graph (edges with labels), technique cards, and property-matrix views; in-app entry correction and accept-draft | no |
| L9 | 4 | Recording link, chapter map and pre-questions on a session; MCP tools to attach them | yes |
| L10 | 4 | "?" marks with timestamps during playback, and a batch-clear view afterwards | no |

Success measure: the time to catch up on one lecture, recorded by the student before and after features 1 and 2.
