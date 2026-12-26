# Quire mobile API (v1)

The HTTP contract between the Quire web app and the native mobile clients, served under
`/api/mobile/v1`. The machine-readable source of truth is
[`api/mobile-v1.openapi.yaml`](api/mobile-v1.openapi.yaml); this page is the human walkthrough.

In the examples below `$BASE` is your Quire origin (for example `https://quire.example.com`) and
`$TOKEN` is a placeholder for the per-device token. Never paste a real token into docs, chat or logs.

## Pairing and auth

A device authenticates with a per-device bearer token. The token is minted by exchanging a
short-lived, single-use pairing code, and is shown exactly once (only its hash is stored).

1. In the web app, open Settings, Mobile devices, and generate a pairing code (it is also shown as a QR
   code). Programmatically this is the session-authenticated `POST /api/mobile/pairing-codes`, which is
   outside v1:

   ```sh
   curl -X POST "$BASE/api/mobile/pairing-codes" -H "Cookie: <web session>"
   # {"code":"AbC12345","expiresAt":"2026-11-03T10:10:00.000Z"}
   ```

2. Exchange the code for a token (public endpoint; failed attempts are rate limited per client IP):

   ```sh
   curl -X POST "$BASE/api/mobile/v1/auth/pair" \
     -H 'Content-Type: application/json' \
     -d '{"code":"AbC12345","deviceName":"Pixel 9"}'
   # {"token":"<TOKEN>","device":{"id":"...","name":"Pixel 9"}}
   ```

3. Send the token on every other request:

   ```sh
   curl "$BASE/api/mobile/v1/me" -H "Authorization: Bearer $TOKEN"
   # {"login":"local","userId":"<uuid>","displayName":null,"apiVersion":"1.12.0","device":{...}}
   ```

4. Revoke the device (also possible from the web Settings page). Afterwards the token answers 401:

   ```sh
   curl -X DELETE "$BASE/api/mobile/v1/auth/token" -H "Authorization: Bearer $TOKEN"   # 204
   ```

Every operation except `POST /auth/pair` requires the bearer token and answers 401 `unauthorized`
otherwise, in every deployment mode. A device belongs to the account that generated its pairing code; its token
also answers 401 once that account is disabled, deleted or signed out everywhere (from 1.12.0).

## Endpoints

Paths are relative to `/api/mobile/v1`. `{course}` is a course slug or UUID.

| Method | Path | Purpose | Success |
|---|---|---|---|
| POST | `/auth/pair` | Exchange a pairing code for a device token (public) | 200 |
| DELETE | `/auth/token` | Revoke the calling device's token | 204 |
| GET | `/me` | Account (`login`, `userId`, `displayName`), device, `apiVersion` and upload `limits` | 200 |
| GET | `/courses` | Course summaries | 200 |
| GET | `/courses/{course}` | Course detail with counts | 200 |
| GET | `/courses/{course}/sessions` | Lectures and recitations with deck file ids | 200 |
| GET | `/courses/{course}/files` | Labelled course files | 200 |
| GET | `/courses/{course}/files/{fileId}` | One course file | 200 |
| GET | `/courses/{course}/files/{fileId}/content` | File bytes (`?format=pdf\|original\|markdown`), `HEAD`, Range + `If-Range` + ETag | 200 / 206 / 304 |
| GET | `/courses/{course}/notes` | Note summaries (read-only) | 200 |
| GET | `/courses/{course}/notes/{noteId}` | Note with raw Markdown, `bodyNormalized` and resolved `links`; ETag + `If-None-Match` | 200 / 304 |
| GET | `/threads` | Recent chat threads across courses with at least one message (`?limit=1..100`, default 20) | 200 |
| GET | `/courses/{course}/threads` | Threads of a course that have at least one message | 200 |
| POST | `/courses/{course}/threads` | Create a thread (reuses an empty thread in the same scope; empty threads are pruned after 24 h) | 201 |
| POST | `/courses/{course}/files/{fileId}/thread` | The file's chat thread: the one the web Ask panel opens, or a new one | 200 / 201 |
| DELETE | `/courses/{course}/threads/{threadId}` | Delete a thread | 204 |
| GET | `/courses/{course}/threads/{threadId}/messages` | Thread history | 200 |
| POST | `/courses/{course}/threads/{threadId}/messages` | Ask a question; answer streams as NDJSON | 200 |
| POST | `/courses/{course}/uploads` | Upload a PDF or Markdown file for background processing (`?kind=document\|note` or `?autoKind=true`, `?name=`) | 202 |
| GET | `/uploads/{uploadId}` | Poll an upload job | 200 |
| PUT | `/push/registration` | Create or refresh this device's push registration (idempotent) | 200 |
| GET | `/push/registration` | This device's push registration, or `null` | 200 |
| DELETE | `/push/registration` | Delete this device's push registration | 204 |
| POST | `/push/test` | Send a test notification to this device, synchronously | 200 |

### Ordering (from 1.6.0)

- Courses: group or sort by `semesterKey.sortKey`, descending (higher is more recent). A null `semesterKey` sorts
  last; break ties by the `semester` label. `semesterKey.term` is an open string, so tolerate values you do not know.
- Files: sort by `order`, ascending. This is the web and desktop order, most recently updated first.
- Older servers omit both fields, so clients fall back to their own ordering.
- `semester` stays the raw label, for display.

### File content

```sh
# Full download; note the ETag
curl -i "$BASE/api/mobile/v1/courses/$COURSE/files/$FILE/content?format=pdf" -H "Authorization: Bearer $TOKEN" -o out.pdf
# First 100 bytes -> 206 with Content-Range: bytes 0-99/<total>
curl -i "$BASE/api/mobile/v1/courses/$COURSE/files/$FILE/content?format=pdf" -H "Authorization: Bearer $TOKEN" -H 'Range: bytes=0-99'
# Revalidate -> 304 with an empty body
curl -i "$BASE/api/mobile/v1/courses/$COURSE/files/$FILE/content?format=pdf" -H "Authorization: Bearer $TOKEN" -H 'If-None-Match: "<etag>"'
# Size and ETag without the body (HEAD answers the same status and headers as GET, never a body)
curl -I "$BASE/api/mobile/v1/courses/$COURSE/files/$FILE/content?format=pdf" -H "Authorization: Bearer $TOKEN"
# Resume a download: the range is honoured only if the ETag is unchanged
curl -i "$BASE/api/mobile/v1/courses/$COURSE/files/$FILE/content?format=pdf" -H "Authorization: Bearer $TOKEN" -H 'Range: bytes=100-' -H 'If-Range: "<etag>"'
```

An unsatisfiable range answers 416. Responses carry `Accept-Ranges: bytes`, a strong `ETag` and a
`Content-Disposition` filename. `If-Range` is honoured only for an exact match of the strong ETag; a weak
(`W/`), stale or HTTP-date validator makes the server ignore `Range` and send the full 200 (there is no
`Last-Modified`). `If-None-Match` is evaluated first and wins over `Range`. `Content-Disposition` follows
RFC 6266: `inline; filename="<ASCII fallback>"; filename*=UTF-8''<percent-encoded name>`. In the fallback,
non-ASCII characters and `\ / : * ? " < > | %` become `_`; prefer `filename*`.

### Notes offline (from 1.8.0)

`GET /courses/{course}/notes/{noteId}` returns a strong `ETag` and `links`: one entry per distinct `[[target]]`, with
`resolvedId` and `kind` (an open string set; `null` when unresolved). Compare `updatedAt` from the note list, then
revalidate cheaply:

```sh
curl -i "$BASE/api/mobile/v1/courses/$COURSE/notes/$NOTE" -H "Authorization: Bearer $TOKEN" \
  -H 'If-None-Match: "<etag from the last 200>"'   # 304, empty body, when unchanged
```

Render `bodyNormalized` (from 1.9.0); `markdown` is the raw source.

### Change feed (from 1.11.0)

`GET /changes?since=&limit=` lists course-scope changes (courses, sessions, files, notes) so an offline client can
catch up without refetching everything. It answers `{ changes, next, reset, hasMore }`. `since` and `next` are
opaque strings; `limit` is 1..1000 (default 200). Changes are kept for 30 days. Research never appears.

1. First sync: call without `since`. The answer is `reset: true` and a `next` cursor. Store `next` BEFORE the full
   refresh, so changes made during the refresh are picked up on the next call.
2. Later: call with the stored cursor, apply each change, store `next`, and repeat while `hasMore` is true.
3. Per `entity` and `op`:
   - `file`: refetch the file; re-download it if it is pinned. On `delete`, drop it and its download.
   - `note`: refetch the note. On `delete`, drop it.
   - `session`: refetch the course's sessions.
   - `course` `upsert`: refetch the course list. `course` `delete`: drop the course, its pins and downloads.
   - Unknown `entity`: ignore it.
   - Archiving a course arrives as `course` `upsert`, not `delete`: after refetching the course list, drop any
     local course the list no longer contains.
   - Refetch by `courseId`. A 404 on the refetch means the resource is gone: drop it.
   - Re-download a changed pinned file with `If-None-Match` set to the stored ETag; an unchanged file answers 304.
4. `reset: true` (cursor too old, rewound or from before a restore): reconcile fully. Refetch the course list, then
   each course's sessions, files and notes, drop what is missing, and continue from `next`.
5. The same resource can appear several times; handling a duplicate is harmless. A malformed `since` is a 400.
6. Renaming a folder is not reported, so the `folder` label on files and notes can lag until that resource changes
   or the next full refresh.

```sh
curl "$BASE/api/mobile/v1/changes?since=$CURSOR&limit=200" -H "Authorization: Bearer $TOKEN"
```

### Uploads

`POST /courses/{course}/uploads` takes the raw file as the request body (no multipart) and answers `202` with a
job; the server ingests it in the background. `{course}` is the slug or the course UUID.

```sh
# PDF -> course Documents (no params: the original behaviour)
curl -X POST "$BASE/api/mobile/v1/courses/$COURSE/uploads?name=Lecture%203.pdf" -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: $(uuidgen)" -H 'Content-Type: application/pdf' --data-binary @lecture3.pdf
# Markdown -> Documents (a Markdown document)
curl -X POST "$BASE/api/mobile/v1/courses/$COURSE/uploads?name=week1.md" -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: $(uuidgen)" -H 'Content-Type: text/markdown' --data-binary @week1.md
# Markdown -> Notes
curl -X POST "$BASE/api/mobile/v1/courses/$COURSE/uploads?kind=note&name=week1.md" -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: $(uuidgen)" -H 'Content-Type: text/markdown' --data-binary @week1.md
# Let the server pick the kind (from 1.10.0): Markdown -> note, PDF -> document; read `kind` from the 202
curl -X POST "$BASE/api/mobile/v1/courses/$COURSE/uploads?autoKind=true&name=week1.md" -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: $(uuidgen)" -H 'Content-Type: text/markdown' --data-binary @week1.md
# Poll until status is done or failed
curl "$BASE/api/mobile/v1/uploads/$UPLOAD_ID" -H "Authorization: Bearer $TOKEN"
```

- `Content-Type` is `application/pdf` or `text/markdown` (`text/x-markdown` is accepted too). `kind` is `document`
  (default) or `note`; notes are Markdown only (a PDF with `kind=note` is a `400`; clients that want a PDF picked on
  the Notes tab should send it as `kind=document`, or send `autoKind=true`, from 1.10.0, and let the server pick:
  Markdown becomes a note, a PDF a document, and the 202 `kind` reports the pick; `autoKind=true` with `kind` is a
  `400`). `name` is the original file name, percent-encoded; the title
  comes from it.
- Limits: PDF 100 MB, Markdown 2 MB of UTF-8 text (larger is `413`, invalid UTF-8 is `400`).

#### Upload limits (from 1.7.0)

`GET /me` returns `limits.uploadPdfMaxBytes` and `limits.uploadMarkdownMaxBytes`, the exact byte caps above. Prefer them
over built-in constants; fall back to your own defaults against an older server.
- The job returns `kind` (`document` or `note`) and, once `done`, `fileId` (a document) or `noteId` (a note).
- `Idempotency-Key` is required. The same key from the same account and course returns the original job, whatever
  the new body says. A `failed` job is final for its key: retry with a new key.
- Uploads land in the course root (no folder targeting).

## Chat stream (NDJSON)

To ask about a file, call `POST /courses/{course}/files/{fileId}/thread` (from 1.4.0) instead of listing threads and creating one: the server picks the thread the web Ask panel opens, or creates it, and concurrent calls return the same thread. Both `200` and `201` are success.

`POST .../threads/{threadId}/messages` with `{"question": "..."}` responds `200` with
`Content-Type: application/x-ndjson`: one JSON event per line.

| `type` | Fields | Meaning |
|---|---|---|
| `user` | `message` | The persisted user message. Always first. |
| `delta` | `text` | A chunk of the answer; concatenate in order. Zero or more. |
| `done` | `message`, `fallback?` | The persisted assistant message (with `citations`). Terminal. |
| `error` | `code`, `message`, `kind?`, `retryable` | The answer failed after the stream began. Terminal. `code` is an error code below. |

`kind` is an open set (tolerate unknown values): `budget` (the system-wide monthly AI budget, shared by all
users, is used up), `rate_limit` (the server's AI provider is throttling), `quota` and `auth` (the server's AI
provider account refuses requests) and `other`. The server decides `retryable` per failure; offer Retry from it
alone, never from `kind`. A system-wide budget, quota or auth failure is not retryable; a throttle or an
unexpected server failure is, unless the provider answered with a 4xx status.

A failed answer is also kept: `GET .../messages` returns it as an assistant message whose `error` is set and whose
`failure` (`code`, `message`, `retryable`, `kind?`) repeats the `error` event that ended the turn; `failure` is
`null` exactly when `error` is. A message that failed before 1.3.0 reports `internal`, `retryable: true` and no
`kind`.

Failures before the stream starts (bad body, unknown thread, AI down at the start) are a normal
non-200 response in the error envelope. Citations never carry the web-only `href`.

### Idempotent retries (from 1.5.0)

Send an optional `Idempotency-Key` header (a UUID v4 per question) so a re-sent question is never answered twice.
The key is scoped to the thread; a blank or over-255-character value is `400`.

| Earlier turn with this key | Response |
|---|---|
| Completed | `200` with the stored `user` and `done` events only, header `Idempotent-Replayed: true`. No model call, nothing stored |
| Still running | `429` `rate_limited`, `retryable: true`: send the same request again shortly |
| Failed, aborted or lost, and the thread's last question | `200` live stream that answers the same question again; the `user` event carries the original message and the failed answer is dropped |
| Failed, aborted or lost, but a later question exists | `400` `invalid_request`: ask again with a new key |
| Any, but the `question` differs | `400` `invalid_request` once the earlier turn has finished; `429` `rate_limited` while it is still running |

Without a key every request is a new question. To retry a failed message when no key is known (for example after
reloading history), send `{"retry": true}` instead of a question and no `Idempotency-Key`: the server asks the
thread's last question again without storing a new `user` message (`400` if the thread has no question, `429` while
it is still being answered).

```sh
curl -N -X POST "$BASE/api/mobile/v1/courses/$COURSE/threads/$THREAD/messages" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"question":"What is convolution?"}'
```

```sh
curl -N -X POST "$BASE/api/mobile/v1/courses/$COURSE/threads/$THREAD/messages" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"question":"What is convolution?"}'
```

## Push notifications

The design is ADR 0003 in the Android repo (`quire-android/docs/adr/0003-push-notifications.md`). Every push is
an FCM **data message** carrying ids only (no titles or content); the app builds the notification itself.

### Registration

A paired device registers its FCM token once per app start. There is one registration per device, keyed by
the calling device token, never by a client-supplied id.

```sh
curl -X PUT "$BASE/api/mobile/v1/push/registration" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"fcmToken":"<fcm token>","platform":"android","appVersion":"1.1.0","categories":["files","deadlines","notes"]}'
# {"registration":{"deviceId":"...","platform":"android","appVersion":"1.1.0","categories":[...],
#   "createdAt":"...","updatedAt":"..."},"pushEnabled":true}
```

- The same body always yields the same state (`updatedAt` changes only when something changed).
- `categories` is any subset of `files`, `deadlines`, `notes`. Unknown values are ignored and left out of
  the response; duplicates collapse. The server filters by category, so a disabled category never wakes the
  phone.
- `fcmToken` is never echoed or logged. If the same token is registered under another device (re-pairing on
  the same phone), it moves to the calling device.
- `pushEnabled` says whether this server can send at all. Registrations are stored either way.
- `GET` returns `{ "registration": … | null, "pushEnabled": bool }`; `DELETE` returns 204 even when nothing
  was registered.
- Revoking the device (`DELETE /auth/token` or web Settings, Mobile devices) deletes its registration and any
  pending pushes.

### Test push

`POST /push/test` (no body) sends `push.test` to the calling device within the request and reports FCM's
answer:

| Response | Meaning |
|---|---|
| `200 {"eventId","outcome":"sent"}` | FCM accepted the message |
| `200 {…,"outcome":"unregistered"}` | FCM no longer knows the token; the registration is already deleted, so register again |
| `200 {…,"outcome":"retryable"}` | Temporary FCM failure; nothing is queued |
| `200 {…,"outcome":"failed"}` | Any other FCM failure; nothing is queued |
| `400 invalid_request` | This device has no registration |
| `429 rate_limited` | More than one test per 30 s per device |
| `503 push_unavailable` | Push is not set up on this server |

### Payloads

Every value in the FCM `data` map is a string. Common keys: `v` (`"1"`), `type`, `eventId`. Clients drop
messages with an unknown `v` or `type`.

| `type` | Extra keys | Priority / TTL |
|---|---|---|
| `files.added` | `course`, `courseId`, `fileId` (newest in the batch), `count` | NORMAL / 7 days |
| `homework.due` | `course`, `courseId`, `assignmentId`, `number`, `dueAt`, `fileId?` | HIGH / until `dueAt` |
| `note.synthesized` | `course`, `courseId`, `noteId`, `outcome` (`ready` or `failed`) | NORMAL / 24 h |
| `push.test` | none | HIGH / 5 min |

`fileId` is always the mobile API's `fileId`. A burst of new files in one course is coalesced into one
`files.added` with `count > 1`, about 90 s after the last import. A retried message keeps its `eventId`.

### Server setup and key rotation

The server reads the Firebase service-account JSON, base64-encoded on one line, from
`FCM_SERVICE_ACCOUNT_JSON_BASE64`. In production the Deploy workflow writes it into `/srv/quire/.env` from the
Actions secret of the same name; nobody edits the Pi by hand. Without the variable, or with an invalid one,
push is disabled: the server logs `[push] disabled: <reason>` once, keeps accepting registrations and answers
`POST /push/test` with 503 `push_unavailable`.

**Rotating the key:** update the `FCM_SERVICE_ACCOUNT_JSON_BASE64` Actions secret, then run the Deploy
workflow by hand (`workflow_dispatch`). The secret only reaches the Pi on a deploy; Compose then recreates
the app container because its environment changed.

For local development and CI, `PUSH_TRANSPORT=fake` enables push without a credential: messages are recorded
and logged as `[push:fake] sent type=<type> registration=<id>` instead of being sent.

## Errors

Every non-2xx response, and every `error` stream event, uses
`{ "error": { "code": "...", "message": "...", "retryable": false } }` (stream events carry `code`, `message`
and `retryable` at the top level instead).

`retryable` is the server's judgement that the same request, unchanged, may succeed later. Clients decide on
Retry from it alone, never from `code` or `kind` (from 1.3.0; older servers omit it). The table gives each
code's default; a stream `error` event decides per failure.

Responses without a body: 204, 304, 416, every `HEAD` response, and a bare 405 for a method that a known path
does not support.

| `code` | HTTP | Retryable | When |
|---|---|---|---|
| `unauthorized` | 401 | no | Missing, malformed, unknown or revoked token |
| `not_found` | 404 | no | Unknown course, file, note or thread; unknown v1 path |
| `invalid_request` | 400 | no | Malformed body or parameter, bad or reused pairing code |
| `rate_limited` | 429 | yes | Too many requests, or the system-wide monthly AI budget is used up (stream only) |
| `ai_unavailable` | 503 | no | AI is not configured, or the server's AI provider account refuses requests (quota, auth) |
| `internal` | 500 | yes | Unexpected server error |
| `push_unavailable` | 503 | no | Push is not set up on this server (only `POST /push/test`) |

## Versioning policy

- This is **v1**. Within v1 changes are additive only: new endpoints, new optional request fields,
  new response fields. Clients must ignore unknown response fields. Existing fields are never removed,
  renamed, retyped or made stricter.
- Breaking changes ship as `/api/mobile/v2`, with v1 kept running alongside.
- `GET /me` returns `apiVersion` (`1.x.y`); additive releases bump the minor version. Documentation-only corrections, with no wire change, bump the
  patch version.
- The full change policy is in [`api/CONTRACT.md`](api/CONTRACT.md).

## Contract fixtures

[`api/fixtures/mobile-v1/`](api/fixtures/mobile-v1/) holds one JSON file per OpenAPI example
(`<operationId>.<status>.json`, request bodies as `<operationId>.request.json`, one `error.<code>.json`
per error code) plus the chat streams as `.ndjson` (`postMessage.200.normal.ndjson` and
`postMessage.200.error-mid-stream.ndjson`). There is also one `push.<type>.json` per push payload
(`push.files.added.json`, `push.homework.due.json`, `push.note.synthesized.json`, `push.test.json`): the
FCM `data` map exactly as sent, generated from the builders in `apps/web/src/lib/mobile/push/events.ts`. Apps
can test against them offline.

`INDEX.json` in the same directory is a manifest generated with the fixtures: `contractVersion` (the spec
`info.version`), `files` (every fixture name mapped to the lowercase hex sha256 of its exact bytes, names
sorted) and `generatedFrom` (the sha256 of the OpenAPI file). It is plain 2-space JSON with LF line endings and
a trailing newline; a `.gitattributes` rule keeps `docs/api/` on LF so the hashes match on every checkout. See
[`api/CONTRACT.md`](api/CONTRACT.md) for how clients use it.

They are generated from the spec: edit the examples in the OpenAPI file, then run
`pnpm --filter web mobile:fixtures`. A unit test fails when the committed fixtures are stale, and a
second test parses every example with the zod schemas in `apps/web/src/lib/mobile/schema.ts`.
