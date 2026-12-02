# "Learned through" marker: spec

Status: planned. Story L1.

## Problem

Weekly tests pick their sessions by hand, and everything generated from course material (tests, indexes, chapter maps) can mention topics the student has not reached yet. Attendance differs per course: in a given week one course may be up to date while another is two lectures behind. Quire stores no per-course progress.

## Behaviour

- Each course has a marker: **learned through lecture N** and, separately, **recitation M**. Both are optional; when a marker is unset, nothing is gated for that kind.
- On the Sessions list, every session row has a "Learned up to here" control. Clicking it on lecture 7 sets the lecture marker to 7. Clicking it again on the marked row clears the marker. Rows after the marker are dimmed and carry a "not learned yet" tag.
- The course Overview shows "Learned through lecture N · recitation M".
- **What the marker gates:**
  - quick tests (`quick-tests-spec.md`) and weekly tests, whose session picker pre-selects learned sessions only;
  - course indexes (`course-indexes-spec.md`), where entries tagged with a later lecture are hidden;
  - every AI draft made from course material.
- The marker never deletes or hides files. The Documents tab and the file lists are unchanged.
- The MCP `list_courses` result gains `learnedThrough: {lecture: number|null, recitation: number|null}` for each course, so a chat assistant can honour the same gate. This is additive.

## Data

- `projects.meta.learnedThrough = {lecture: number|null, recitation: number|null}`, which defaults to nulls in `projectMetaSchema`.
- It is written by a dedicated Server Action `setLearnedThroughAction(slug, kind, number|null)`. `requireSession()` comes first, and it merges the field into `meta` without going through the course-details form. That form re-parses the whole meta object and would otherwise reset the field.
- Helper `learnedSessions(projectId)` in `lib/sessions.ts` returns the sessions with `number <= marker` for each kind. An unset marker means all sessions of that kind.

## Tests

- Unit: the meta schema defaults; the helper's boundaries (unset, 0, equal, above the latest session).
- DB integration: the action merges into meta without touching `type`, `code`, `semester` or `links`; saving the course-details form keeps the marker.
- e2e: mark lecture 2 out of 3; the third row shows "not learned yet"; the weekly test dialog pre-selects lectures 1–2.

## Out of scope

Automatic marking from deck reading progress or from recordings watched. This could come later, as a suggestion the student confirms.
