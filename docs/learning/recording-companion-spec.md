# Recording companion: spec

Status: planned. Stories L9–L10. Lowest priority of the four features.

## Problem

Catching up on a long recorded lecture is slow for three reasons:
- the whole recording is watched at the same speed, recaps included;
- recitation problems are watched before being attempted;
- typing a question to an assistant in the middle of the lecture stops playback.

A chapter map, a few pre-questions and a question queue that doesn't interrupt playback remove most of that cost. Today this lives in a free-form note per session.

## Behaviour

### On a session
- **Recording link:** any URL. Recordings stay on their own host; Quire stores only the link.
- **Pre-questions:** three to five questions to answer before watching, at least one of them a prediction. Each has an answer box. Answers are kept, but they are not graded.
- **Chapter map:** a list of segments in time order. Each segment has:
  - start and end times;
  - a label: recap, new idea, proof, or recitation problem;
  - a suggested action: skip, 2x, 1.5x, or try first;
  - a one-line summary;
  - optional page references into the course summary or the deck.

  It renders as a horizontal timeline, coloured by label. Clicking a segment opens the recording at that time when the host supports a time parameter (`t=`). Otherwise it copies the timestamp.
- **"?" marks (L10):** a "?" button records the current time (entered by hand, or taken from a running stopwatch started at "Play"), plus an optional few words. Marks queue up without leaving the page.
- **Clear questions:** after the recording, this view lists the marks with their timestamps and chapter segment, and opens the course chat with all of them in one message.

### Authoring
The chapter map and the pre-questions are drafted by a chat assistant from the transcript and the matching summary pages. They arrive through two MCP tools:
- `put_session_companion {course, session: {kind, number}, recordingUrl?, preQuestions?, chapters?}`
- `get_session_companion {course, session}`

How the tools behave:
- `recordingUrl` must be an absolute `https` link without a user name or password. Quire stores it and shows it as a link; it never fetches, hosts or embeds the recording.
- Times are whole seconds from the start of the recording. Chapters are half-open `[start, end)`, may arrive in any order (they are stored sorted by start), must not overlap, and may leave gaps. Marks use the same seconds, so a mark falls in at most one chapter.
- Labels are `recap`, `new-idea`, `proof` and `recitation-problem`. Actions are `skip`, `2x`, `1.5x` and `try-first`.
- A chapter's `refs` are `{fileId, page}` pairs; each `fileId` must be a document of the same course (from `list_course_files`).
- Each field passed to `put_session_companion` replaces the stored one, an omitted field is kept, and `null` or an empty list removes it. The student's answers are carried over to any new pre-question whose text is identical, and the result reports how many were dropped. `put` never touches the student's marks.
- A session is addressed by kind and number. If no session matches, or two sessions share the number, the call is refused and nothing is written; the tools never create sessions.
- `get_session_companion` is always available; `put_session_companion` is hidden when `MCP_WRITE_ENABLED` is off. Neither exists on the research server.

The learned-through marker does not apply to pre-questions: by design they cover the next, unlearned lecture. Chapter maps likewise describe the lecture being watched.

## Data (expand-only)

**`session_companions`:**
- `session_id`: primary key, foreign key to sessions with on delete cascade
- `recording_url`
- `pre_questions`: jsonb `[{q, prediction: boolean, answer?}]`
- `chapters`: jsonb `[{start, end, label, action, summary, refs?}]`
- `marks`: jsonb `[{t, note?, cleared: boolean}]`
- `actor_login`
- `updated_at`

The JSON shapes are zod schemas in `packages/shared`. Times are seconds.

## Stories

- **L9:** the migration, the schemas, the MCP tools, and the session-page panel (recording link, pre-questions with answers, chapter timeline).
- **L10:** "?" marks, the stopwatch, and the clear-questions view with its chat hand-off.

## Tests

- **Unit:** the schemas; the time formatting; building recording URLs with a `t=` parameter.
- **DB integration:** put/get round trip; a deleted session cascades.
- **e2e:** an MCP put shows the timeline; adding a mark, then "clear" opens chat with the mark.

## Out of scope

Hosting or transcoding recordings, transcription inside Quire, and an embedded player.
