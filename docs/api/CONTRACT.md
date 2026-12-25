# Mobile API v1: change policy

This is the rulebook for changing the mobile API under `/api/mobile/v1`. The native Android and iOS clients
decode these responses strictly, so a careless change breaks released apps. Read this before editing the contract.

## 1. Sources of truth

- [`mobile-v1.openapi.yaml`](mobile-v1.openapi.yaml): the contract.
- `apps/web/src/lib/mobile/schema.ts`: the zod twin the server validates against.
- [`fixtures/mobile-v1/`](fixtures/mobile-v1/): generated from the OpenAPI examples, with `INDEX.json`.
- [`../mobile-api.md`](../mobile-api.md): the human guide.

Tests that bind them: `schema.test.ts` (spec vs zod, frozen enums, error statuses), `fixtures.test.ts`
(fixtures and `INDEX.json` are current) and `error-codes.guard.test.ts` (every error code the code can emit is in
the spec).

## 2. Versioning

- `info.version` equals `API_VERSION` equals the `apiVersion` returned by `GET /me`.
- Minor version: an additive wire change. Patch version: a documentation-only correction of behaviour that
  already shipped.
- Example values in the spec and the fixtures, including `apiVersion` in `getMe.200.json`, are illustrative. The
  live `GET /me` reports `API_VERSION`.
- Breaking changes go to `/api/mobile/v2`, served side by side. v1 keeps running until no supported Android or iOS
  release calls it.

## 3. Allowed in v1

- New endpoints.
- New optional request fields, request headers and query parameters.
- New response fields. Clients must ignore unknown keys.
- New response headers.
- New named examples.
- New push `type` values: clients drop an unknown `v` or `type`.
- New error codes: Android maps an unknown code to `Unknown`, and the iOS app must do the same. A new code needs an entry in `ERROR_CODES`,
  `ERROR_STATUS` and `ERROR_RETRYABLE`, a `components.responses` entry with an example (which produces `error.<code>.json`), a row in
  the error table of `docs/mobile-api.md`, and a follow-up issue in each app repository.

## 4. Not allowed in v1

- Removing, renaming or retyping a field.
- Making a response field optional or nullable when it was always present, or making a request field stricter.
- Changing the status or the code of an existing condition.
- Changing a parameter default.
- Any change to the values of an existing enum (the closed enums below; `schema.test.ts` freezes them). Neither
  app has an unknown-value fallback for these, so a new value breaks decoding.

Exception: a value may be added only after an Android release and an iOS release that tolerate unknown values for
that enum have shipped and are the minimum supported versions. Record both releases here, in the same pull request.

## 5. Closed enums

| Enum | Values | Note |
|---|---|---|
| `ErrorCode` | `unauthorized`, `not_found`, `invalid_request`, `rate_limited`, `ai_unavailable`, `internal`, `push_unavailable` | Additions are allowed (section 3) |
| `CourseSession.kind` | `lecture`, `recitation` | |
| `CourseFile.type` | `lecture`, `recitation`, `homework`, `exam`, `book`, `paper`, `other` | |
| `NoteSummary.session.kind` | `lecture`, `recitation` | |
| `ChatMessage.role` | `user`, `assistant` | |
| `UploadJob.status` | `queued`, `processing`, `done`, `failed` | |
| `UploadJob.kind` | `document`, `note` | |
| `Change.op` | `upsert`, `delete` | |
| `PushCategory` | `files`, `deadlines`, `notes` | |
| `platform` | `android` | Push registration request and response |
| `TestPushResult.outcome` | `sent`, `unregistered`, `retryable`, `failed` | |
| `content format` | `pdf`, `original`, `markdown` | Request side; frozen for simplicity |
| `uploads kind` | `document`, `note` | Request side; frozen for simplicity |
| `Accept-Ranges` | `bytes` | Response header |

Adding a value to a request-side enum only widens what the server accepts, but it is frozen as well to keep the
rule simple. The additive alternative to a new `uploads kind` value is the optional boolean query `autoKind`, with
which the server picks the kind from the body type.

Open string sets, for which clients must tolerate unknown values: the stream `error.kind` (today `budget`,
`quota`, `rate_limit`, `auth`, `other`), `Citation.kind`, `SemesterKey.term`, `NoteLink.kind`, `Change.entity` (today `course`, `session`, `file`, `note`) and the push `type`. `budget` is the system-wide
monthly AI budget, shared by all users; `quota` and `auth` describe the server's AI provider account. A future
per-user budget would be a new `kind` value, never a new error code.

## 6. Error envelope rules

- Shape: `{ "error": { "code", "message", "retryable" } }`. Stream `error` events carry `code`, `message`,
  `retryable` and an optional `kind` at the top level.
- Clients decide whether to offer Retry from `retryable`, never from `code` or `kind`. The default per code is
  `ERROR_RETRYABLE`; the stream decides per failure.
- `message` is human text. Clients never parse it.
- Each code has a default status (`ERROR_STATUS`). The one documented override is `invalid_request` with 413
  for an oversize upload.
- Responses without a body: 204, 304, 416, every `HEAD` response and a bare 405 for a method a known path does
  not support.
- An unknown v1 path answers 401 or a JSON 404.
- Every code a mobile route emits is in the spec enum; the guard test enforces it.
- Errors leave only through `fail()` in `lib/mobile/respond.ts`.

## 7. Byte endpoints

- The `ETag` is strong and opaque, and may differ per `format`.
- `If-None-Match` is evaluated first (weak comparison) and wins over `Range`.
- `If-Range` is honoured only for an exact strong-ETag match; anything else gets the full 200.
- `HEAD` answers the same status and headers as `GET` and never a body.
- `Content-Disposition` is `inline; filename="<ASCII fallback>"; filename*=UTF-8''<percent-encoded>`. Prefer
  `filename*`.
- There is no `Last-Modified`.
- `GET /courses/{course}/notes/{noteId}` also answers `If-None-Match` with 304 (from 1.8.0).

## 8. Fixtures and INDEX.json

- Names: `<operationId>.<status>[.<example>].json` or `.ndjson`, `<operationId>.request.json`,
  `error.<code>.json` and `push.<type>.json`.
- `INDEX.json` holds `contractVersion`, `files` (name to sha256 of the exact bytes, names sorted) and
  `generatedFrom` (sha256 of the OpenAPI file). It is 2-space JSON with LF line endings and a trailing newline.
- Regenerate with `pnpm --filter web mobile:fixtures`. `fixtures.test.ts` fails when anything is stale.
- `.gitattributes` keeps `docs/api/` on LF, so the hashes are the same on every checkout.

## 9. How the apps consume it

### Android

Planned (Android drift-check story); none of the following is live yet:

- A byte-identical vendored copy of the whole fixture directory, including `INDEX.json`.
- A `CONTRACT_SHA` file holding the sha256 of the vendored `INDEX.json`.
- Android CI downloads the public `INDEX.json` from this repository's `main` branch and compares.
- A strict decode test runs over every vendored fixture.
- The release gate requires no drift.

### iOS

Planned for the native iOS app ([`EzraGubbay/quire-ios`](https://github.com/EzraGubbay/quire-ios)); none of the
following is live yet:

- A byte-identical vendored copy of the contract under `Packages/QuireKit/Sources/QuireAPI/Contract/`.
- A `CONTRACT_SHA` file holding the sha256 of the vendored `INDEX.json`.
- `scripts/sync-contract.sh` refreshes the vendored copy.
- A `contract-drift` workflow compares it with this repository's `main` branch.

### Follow-ups

Planned, like the above: a server pull request that changes fixtures is labelled `contract` and opens a re-vendor
follow-up in both app repositories.

## 10. Checklist for a contract pull request

1. Edit the OpenAPI file, the zod twin and the examples.
2. Run `pnpm --filter web mobile:fixtures`.
3. Bump `API_VERSION` and `info.version`.
4. Update `docs/mobile-api.md`.
5. List every fixture diff in the pull request description.
6. Keep only one contract pull request open at a time.
7. If fixtures changed, open a re-vendor follow-up in both app repositories (section 9).

## 11. Accounts

Responses are scoped to the authenticated caller, and `GET /me` `login` identifies it. Clients must not assume
that a server has a single account.

## 12. Idempotency keys

- Header `Idempotency-Key`: 1 to 255 characters after trimming; a UUID v4 is recommended but not required. A blank
  or over-long value is `400 invalid_request`.
- Scope: uploads, per account and course; chat messages (from 1.5.0), per thread.
- Replaying a completed request answers the stored outcome without redoing the work. A chat replay sets the
  response header `Idempotent-Replayed: true`.
- A request whose first attempt is still running answers `429 rate_limited` with `retryable: true`.
- Reusing a chat key for a different question is `400 invalid_request` once the key's turn has finished; while
  that turn is still running it is `429 rate_limited` (retryable). Uploads differ: they return the original
  job whatever the new body says.
- A failed or abandoned chat turn is re-run for the same question when it is the thread's last; a later question
  makes it `400`.
- The in-flight check lives in one server process, which matches the deployment. The stored question is unique per
  key either way.
