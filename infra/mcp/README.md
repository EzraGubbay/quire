# Quire MCP server

An [MCP](https://modelcontextprotocol.io) endpoint that lets a Claude client browse Quire, add Markdown and PDFs to it and edit notes (the read tools are read-only; the upload tools only add; nothing deletes; the write tools can be switched off):

- **`list_courses`** — every course (stable `slug`, name, code, semester, file count).
- **`list_course_files`** (`course`) — the course's files, each labeled `lecture` / `recitation` /
  `homework` / `exam` / `book` / `paper` / `other`, with a stable `fileId` and a `resourceUri`.
- **`get_file`** (`course`, `fileId`, `pages?`, `format?`) — by default (`format: "text"`) the file's page text
  with `--- Page N ---` markers, at most `MCP_TEXT_BUDGET_CHARS` characters of page text per call (default
  20,000; a single longer page is cut and says so). On a Markdown document the default returns its body, not page text. `pages` picks pages (`"1-10"`, `"3,7"`, `"20-"` to the end;
  default from page 1); when the budget runs out the result includes the exact `pages="…"` hint to call next (figure, sparse-page and formula hint lines can follow it). It
  flags pages that are mostly figures or scans, embed images, or are formula-heavy, and points to
  `get_page_images` for them. `format: "markdown"` returns a Markdown document's body; `format: "pdf"` /
  `"original"` returns the raw file as an embedded binary resource (only Claude Code can open it), or, over
  `MCP_MAX_INLINE_BYTES` (default 10 MB), a text note with the authenticated download URL instead.
- **`get_page_images`** (`course`, `fileId`, `pages`) — renders PDF pages as JPEG images for slides, diagrams,
  formulas, tables and scans: at most 4 pages per call, each image at most 72 KB, and about 100k base64
  characters per call in total (always at least one page). Pages that did not fit are named in a closing
  `pages="…"` hint. Rendered pages are cached.
- **`list_notes`** (`course`): the course's notes, last edited first: `noteId`, title, folder, session, status and
  `updatedAt`.
- **`get_note`** (`course`, `noteId`): the whole note as Markdown (`# title`, then the text; never cut), and a second
  text item with `{noteId, title, folder, version}`.
- **`replace_note`** (`course`, `noteId`, `version`, `markdown`) **writes**: replaces the note's whole text. The id,
  title, folder and incoming links stay. `version` comes from `get_note`; if the title or text changed since, nothing
  is written and the tool says to read the note again. Identical text answers `status: "unchanged"`, so a retry is
  safe. Same size limit as `upload_markdown`. There is no undo: the old text is only in the database backups. It is
  annotated `destructiveHint: true`, so a client can ask before each call. A web editor that already has the note open
  does not see the change, and its next autosave overwrites it.
- **`rename_note`** (`course`, `noteId`, `title`) **writes**: gives the note a new title. The id, text, folder and
  incoming links stay; the slug, and so the page address, follows the title as in the web app. The title is one line of
  1 to 200 characters. Nothing is written if the id is not in that course, or if another note, document or source there
  already has the title; the message names that item. Case, kinds of spaces and invisible characters do not make two
  titles different, and a run of spaces is stored as one. An item created at the same moment can still end up with the
  same title. The same title again answers `status: "unchanged"`, without the list of links described next. The text of
  `[[links]]` that use the old title is not rewritten: if they stop working, the result lists the items in
  `linkedFrom`. It is annotated `destructiveHint: true`. A web editor that already has the note open writes the old
  title back at its next autosave.
- **`list_folders`** (`course`, `section?`): the folder trees of the notes and the documents, which are separate. Each
  folder has `{folderId, name, path, builtin?, items, folders}`; `items` counts what is directly in it, and
  `topLevelItems` what is in no folder.
- **`create_folder`** (`course`, `section`, `name`, `parent?`) **writes**: creates one folder, at the top level or in
  `parent`. A folder with that name already there (ignoring case) is returned with `status: "exists"`, so a retry is
  safe. A name is one line of 1 to 80 characters without `/`; a nested folder takes one call per level. Folders are
  never renamed, moved or deleted.
- **Folder references** (`folder` on the upload tools, `parent` on `create_folder`): a path such as `Ideas/Robots`, an
  id, or a name. A path wins over a name, so a bare name means the top-level folder when nested folders share it.
  Uploads never create a folder. `list_course_files` still shows a folder's own name, not its path.
- **`upload_markdown`** (`course`, `markdown`, `section?`, `title?`, `folder?`) — **writes**: creates a Markdown
  note (`section: "notes"`, default) or Markdown document (`"documents"`) in a course, optionally in an existing
  folder. Never edits or deletes. Same title + text again returns
  `status: "duplicate"` with the existing id; a *note* with an existing title but different text is an error
  (note titles are unique per course because `[[wiki links]]` resolve by title; the tool enforces this, the database does not, so two concurrent calls with the same title and different text could both succeed). A leading `# Title` line
  supplies the title when `title` is omitted and is stripped from the body. Max `MCP_UPLOAD_MAX_MARKDOWN_BYTES`
  (512 KB). Results are one JSON text item: `{status, section, course, noteId|fileId, title, folder, openUrl, next}`.
  Read tools (and `get_upload_status`) carry `readOnlyHint: true`; the upload tools carry `readOnlyHint: false,
  destructiveHint: false` (and `idempotentHint: true`, except `create_upload_link`), so clients can auto-allow
  reads and confirm writes.
- **`upload_pdf`** (`course`, `url`, `title?`, `folder?`) — **writes**: the *server* downloads a public https PDF
  into the course's Documents (the model passes only a URL). Use the direct PDF link (`https://arxiv.org/pdf/<id>`);
  landing pages are not scraped. Same PDF again returns `duplicate`; very slow extractions return `processing`
  after 40 s and finish in the background (calling again is safe). Max `MCP_UPLOAD_MAX_URL_BYTES` (50 MB).
- **`create_upload_link`** (`course`, `section`: `documents`|`notes`, `filename` `.pdf`/`.md`/`.markdown`,
  `contentType?`, `title?`, `folder?`) — **writes (via the link)**. For an *existing local file* (no tool ever
  takes file bytes): mints a single-use `PUT` URL bound to that course, section, folder, filename and type. It
  returns `uploadId`, `uploadUrl`, `expiresAt`, `maxBytes` (95 MB PDF / 2 MB Markdown) and a ready `curl`:
  `curl --fail-with-body -sS -T ./file.pdf -H 'content-type: application/pdf' '<uploadUrl>'`. Claude Code runs it
  with Bash; in Claude Desktop / claude.ai the user runs it in a terminal. PDFs go to Documents (Notes hold
  Markdown only). The PUT answers `201 created` / `200 duplicate` with the id, `202` if extraction outlasts 90 s.
- **`get_upload_status`** (`uploadId`) — read-only: `pending`, `processing`, `created`, `duplicate`, `failed`
  or `expired`, with the new id when done (kept 24 h).
- Files are also exposed as **MCP resources** (`quire://course/<slug>/file/<docId>`, optional
  `?format=pdf|original|markdown`; default: the PDF, else the Markdown body, else the original). Reading a PDF
  returns its first page-text budget as text, then the PDF as a blob; over `MCP_MAX_INLINE_BYTES` it returns
  a text note with the download URL instead.

## Endpoint & auth

- **URL:** `https://quire.ezragubbay.com/mcp` (Streamable HTTP, stateless). Served by the Next.js app
  (`apps/web/src/app/mcp/route.ts`) — no separate process or tunnel change.
- **Auth:** the endpoint sits behind `apps/web/src/proxy.ts`. In production (`AUTH_MODE=github`) a client
  authenticates with `Authorization: Bearer $QUIRE_API_KEY` (the key already in `/srv/quire/.env`). Locally
  (`AUTH_MODE=none`) it is open.
- **Scope:** the course server only serves `kind='course'` projects; a research project's slug or id answers
  "No course found".
- **Never commit or paste the key.** Supply it from your own environment.

## Connect Claude Desktop

Claude Desktop's remote-connector UI expects OAuth, so bridge the remote endpoint to stdio with
[`mcp-remote`](https://www.npmjs.com/package/mcp-remote), which injects the bearer header.

1. Open `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS).
2. Merge in the block from [`claude-desktop.example.json`](./claude-desktop.example.json) and replace
   `qk_replace_with_your_key` with your `QUIRE_API_KEY`.
3. Restart Claude Desktop. "quire" appears under tools; try *"list my Quire courses"*.

## Connect Claude Code

Claude Code speaks the `http` transport natively, so no bridge — the repo ships a project-scoped
[`.mcp.json`](../../.mcp.json) that registers the server with a `${QUIRE_API_KEY}` header. Just:

1. Export your key where Claude Code runs: `export QUIRE_API_KEY=qk_...` (never commit it).
2. Open this repo in Claude Code and approve the `quire` MCP server, or add it yourself:
   ```sh
   claude mcp add --transport http quire https://quire.ezragubbay.com/mcp \
     --header "Authorization: Bearer $QUIRE_API_KEY"
   ```
3. Run `/mcp` to confirm `quire` is connected and its tools are listed.

## Verify / debug

```sh
# Local (AUTH_MODE=none): initialize + list tools
curl -s -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -X POST http://127.0.0.1:3000/mcp \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'

# Production: same, with the bearer
curl -s -H "authorization: Bearer $QUIRE_API_KEY" -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' -X POST https://quire.ezragubbay.com/mcp \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

# Interactive: the MCP Inspector
npx @modelcontextprotocol/inspector
# → connect to the URL (Streamable HTTP); add the Authorization header for production.
```

## Config

- `MCP_MAX_INLINE_BYTES` — max bytes returned inline before falling back to a download URL (default
  `10485760`). Large decks (~100 MB) always fall back. The research server links to the file's page in Quire
  instead.
- `MCP_TEXT_BUDGET_CHARS` — characters of page text per `get_file` call and per PDF `resources/read`, on both
  servers (default `20000`; a value below `1000` or not a number is ignored). It is read once at startup, and
  the `get_file` tool descriptions print the same value, so the description always matches what is served.
- `infra/compose.yml` does not pass `MCP_MAX_INLINE_BYTES` or `MCP_TEXT_BUDGET_CHARS` to the app, so production
  uses their defaults; add them there to change them.
- `QUIRE_PUBLIC_URL` — base URL used in the fallback download links (default `https://quire.ezragubbay.com`).
- `MCP_WRITE_ENABLED` — default on. `0`/`false`/`off`/`no` stops registering the write tools (they vanish from
  `tools/list`). Kill switch: set `MCP_WRITE_ENABLED=false` in `/srv/quire/.env` and restart the app
  (`infra/compose.yml` passes it through). The bearer key already allows writes through the web API, so the tools
  add no privilege; the residual risk is prompt-injected course content steering a client into calling them. Uploads
  are additive, deduped and visible in the UI. `replace_note` can overwrite a note and `rename_note` can change
  its title: keep them on *Needs approval* in the client.
- `MCP_UPLOAD_MAX_MARKDOWN_BYTES` — max UTF-8 size of `upload_markdown` text (default `524288`).
- `MCP_UPLOAD_LINK_TTL_MS` (default `600000`), `MCP_UPLOAD_LINK_MAX_OPEN` (`50`; unused links open at one time, shared
  by all keys),
  `MCP_UPLOAD_LINK_MAX_PDF_BYTES` (`99614720` = 95 MB: Cloudflare's edge limit is 100 MB per request),
  `MCP_UPLOAD_LINK_MAX_MD_BYTES` (`2097152`), `MCP_UPLOAD_LINK_DEADLINE_MS` (`90000`, kept under Cloudflare's
  100 s origin timeout), `MCP_UPLOAD_DEADLINE_MS` (`40000`). All are passed through by `infra/compose.yml`.

## Verify the write tool locally

```sh
# tools/list shows upload_markdown (annotations included) and the read tools with readOnlyHint
curl -s -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -X POST http://127.0.0.1:3000/mcp -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
# Create, then repeat (expect status "created", then "duplicate")
curl -s -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -X POST http://127.0.0.1:3000/mcp -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"upload_markdown","arguments":{"course":"<slug>","title":"MCP smoke note","markdown":"Hello from MCP."}}}'
```
## Upload-link security model

`PUT /api/upload-links/<token>` is the only public path this adds (`proxy.ts` allows only a `PUT` to
`/api/upload-links/<43-char token>`; deeper paths, other methods and look-alikes stay session-gated). It never reads cookies or the bearer: the token alone
authorizes it. The token is 256 random bits, single use, valid 10 minutes, and only its sha256 is held (in the
app process's memory; a restart makes links answer 410, so just mint a new one). Everything the upload may do is
bound when the link is minted, so a leaked URL can only write that one file to that one place, once. Only `PUT`
is served and there is no CORS handling. Size/type problems detected from headers (411/413/415) leave the link
usable; once the body is read the link is spent (400 length mismatch, 422 not a PDF / invalid UTF-8, 410 replay or
expiry). Uploading the same bytes again returns `duplicate`. A Markdown link accepts `text/markdown` *or*
`text/plain` on purpose (curl and many tools label `.md` files plain text); a PDF link accepts only
`application/pdf`. The route relies on `Content-Length` to detect truncated bodies: on the first real upload
through Cloudflare, confirm the PUT succeeds (a 411/400 would mean the header was dropped). `MCP_WRITE_ENABLED=false` makes the route 404.

Verify locally (replace `$SLUG`; add the bearer header to the MCP calls if auth is on):

```sh
# call create_upload_link via tools/call, then run the curl it returns; run it again: 410
curl -s -o /dev/null -w '%{http_code}\n' -X PUT http://127.0.0.1:3000/api/upload-links/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA   # 410
```

## Drive inbox (mobile/voice)

For files Claude can save to Google Drive (PDFs, larger files, `.md`) when it cannot run curl, e.g. the Claude
mobile app or voice mode. Claude never re-types the bytes into a Quire tool call.

Flow: Claude saves the file into the Drive folder **"Quire Inbox"** (Drive connector `create_file`, `parentId` = the
folder id; for `.md` set `contentMimeType: text/markdown` and `disableConversionToGoogleType: true`) -> calls
`import_from_drive {fileId, course, section, folder?, title?}` -> Quire downloads it with its own read-only service
account, checks it and ingests it (the same path and dedupe as `upload_markdown` / PDF uploads) -> the result names
the exact `trash_file {fileId}` for Claude to call with the Drive connector (set `trash_file` to *Needs approval* in
claude.ai). `drive_inbox_status {}` lists what is in the Inbox and which files are already imported.

- Accepted: PDF (Documents only), Markdown (Notes or Documents), Google Docs (exported as Markdown). Caps: 80 MB PDF,
  2 MB Markdown (`DRIVE_IMPORT_MAX_PDF_BYTES` / `DRIVE_IMPORT_MAX_MD_BYTES`), checked from Drive metadata before any
  download and again while streaming. Imported PDFs carry no `sourceUrl` (a source URL would label them papers).
- Idempotent: a PDF whose Drive `sha256Checksum` is already in the course returns `duplicate` without downloading.
- A call still running after `MCP_UPLOAD_DEADLINE_MS` returns `status:"processing"`; retrying is safe. Do not trash
  after `processing`, only after `created` / `duplicate`.

**Setup** (one-off): create the
Drive folder, create a service account with no project roles and a JSON key, share the folder with the service account
as **Viewer**, then set the GitHub Actions **secret** `DRIVE_SERVICE_ACCOUNT_JSON_BASE64` (base64 of the key JSON, one
line) and **variable** `QUIRE_DRIVE_INBOX_FOLDER_ID`. `deploy.yml` writes both into `/srv/quire/.env`. If either is
missing or invalid, the Drive tools are not registered and the log shows one line `[drive] disabled: <reason>`
(`missing`, `bad_base64`, `bad_json`, `wrong_type`, `missing_field:*`, `bad_private_key`, `missing_folder`,
`bad_folder`). They are also off when `MCP_WRITE_ENABLED=false`.

**Security model**
- The service account is dedicated (separate from the FCM one), has the `drive.readonly` scope and is a Viewer of the
  Inbox only: Quire cannot write or delete anything in Drive. JWT signing uses `node:crypto`; no `googleapis` package.
- Quire refuses any file that is not a direct child of the Inbox, even if the account could see it elsewhere.
- Only `oauth2.googleapis.com` and `www.googleapis.com` are called, with a fixed base and the encoded file id.
- The key, JWT, token, Drive response bodies and file names are never logged or returned; tool errors are fixed text.
- Residual risk: prompt-injected content could make Claude import an Inbox file into a course (additive, deduped,
  visible) or ask to trash a file; with `trash_file` on *Needs approval* each trash needs the user's tap.

**Fallbacks.** Without the Drive route: `create_upload_link` (PUT with curl) where a shell exists, or share the file to
the Quire Android app (its upload feature) for files generated on the phone.

If the service account is not viable, a PDF can go through `upload_pdf {url}` instead: Claude calls the Drive
connector's `share_file {fileId, permissionId: "anyoneWithLink", role: "reader"}`, then
`upload_pdf {url: "https://drive.usercontent.google.com/download?id=<id>&export=download&confirm=t"}` (`confirm=t`
skips the virus-scan page that large files get), then `trash_file {fileId}`. PDF only, within `upload_pdf`'s 50 MB cap;
the file is readable by anyone with the link until it is trashed or unshared, so use it only when needed. Markdown
needs no Drive: Claude writes it with `upload_markdown`.

**Open checks after deploy** (run once on a real phone; record the results in the tracking issue)
- OC1: ask Claude to make a one-page PDF and save it to the Quire Inbox, in a text chat and in a voice chat. Note
  whether it saves, whether it lands in the Inbox (`parentId`), whether the tool call carries a file reference or a
  long base64 string emitted by the model, and the largest PDF that works. If it is model-emitted base64, only small
  PDFs will work and larger generated files need the Android share route.
- OC2: is the Drive connector available in voice mode on mobile, and does `import_from_drive` get called there?
- OC3: does a file saved with `create_file` without the disable-conversion flag arrive as a Google Doc, and does the
  export path import it as Markdown?

**Verify.** `drive_inbox_status {}` proves auth and the folder share. Then save a small PDF into the Inbox with
`create_file`, call `import_from_drive` (expect `created`, then `duplicate`), and trash the Drive file with the id the
result names. Also check: a file outside the Inbox -> "Quire can't see that Drive file"; a `.docx` -> unsupported;
a PDF with `section:"notes"` -> refused. On the phone, check the text chat and the voice chat separately.

## SSRF policy for `upload_pdf{url}`

The fetch (`lib/mcp/safe-fetch.ts`) accepts only `https://` URLs without credentials on port 443. DNS is resolved
once by the guard and the socket connects only to a vetted address (no rebinding window); a hostname is refused
if *any* of its addresses is loopback, private (10/8, 172.16/12, 192.168/16), link-local/metadata (169.254/16),
CGNAT/tailnet (100.64/10), multicast/reserved, or the IPv6 equivalents (including IPv4-mapped, NAT64 and 6to4).
Redirects are followed by hand (max 3) and every hop is re-checked, so an https-to-http downgrade or a redirect
to a private address fails. The response must be a 200 with `%PDF-` content, is capped at
`MCP_UPLOAD_MAX_URL_BYTES` (aborted mid-stream) and the whole fetch has a 25 s budget. Errors never echo
resolved addresses.
- `MCP_UPLOAD_MAX_URL_BYTES` — max size of a fetched PDF (default `52428800`).

## When a tool fails

A client sees either a message written for it ("No course found for ...") or, for an internal error such as a database
failure, a plain sentence with an 8-character code. It never sees the error itself. A malformed id reads like a missing
one.

The full error is in `/data/logs/errors.jsonl` in the `app` container, on its own volume, so it survives deploys. Each
line is one JSON object: time, code (`ref`), server, tool, arguments, and the error with its SQL, parameters, database
code, stack and causes. Long values are shortened and credentials removed. It can still hold note text and file names,
so do not paste it anywhere public.

An upload that fails after its call was answered with `processing` is logged too, with the call's arguments. For an
upload link, `get_upload_status` then gives the code. On the Pi:

```sh
docker exec quire-app-1 grep -h <code> /data/logs/errors.jsonl /data/logs/errors.jsonl.1   # one error
docker exec quire-app-1 tail -n 5 /data/logs/errors.jsonl                                   # the latest
```

It rotates at 5 MB and keeps three older files. The container's console only gets the code, tool and error type, because
a failed deploy prints the console in a public log. The backup job does not copy this volume. Without `LOG_DIR` (local
development) the full error goes to the console.

## Research MCP server

A separate connector for **research projects** (`kind='research'`), mirroring the Research/Courses split. The
course server above never serves research projects, and this one never serves courses.

- **URL:** `https://quire.ezragubbay.com/research/mcp` (Streamable HTTP, stateless;
  `apps/web/src/app/research/mcp/route.ts`).
- **Tools:** read: `list_projects`, `list_project_files` (documents with paper metadata, notes, sources),
  `get_file`, `get_page_images`, `get_note`, `list_folders`. Write: `replace_note`, `rename_note` and `create_folder`
  (as on the course server), and the additive tools
  (idempotent except `create_upload_link`): `upload_markdown` (notes or
  documents, e.g. a Markdown document into `<project-slug>`), `upload_pdf {url}` (SSRF-guarded fetch), `add_paper`
  (arXiv id/URL or DOI, with metadata; dedupes by arXiv base id or DOI), `create_upload_link`; `get_upload_status` is read-only. Resource template `quire://research/{slug}/file/{docId}`.
- **Reading:** `get_file` (with `pages`) and `get_page_images` behave as on the course server, with the same
  text budget and image caps. Over `MCP_MAX_INLINE_BYTES`, a raw `format: "pdf"`/`"original"` result points to
  the file's page in Quire and to the text and image tools, never to `/api` (the research key cannot reach it).
- **Auth:** its own key, `QUIRE_RESEARCH_API_KEY` (`qk_r_...`), sent as `Authorization: Bearer`. It is accepted
  **only** at exactly `/research/mcp` (never `/mcp`, `/api/**`, pages or Server Actions). The master
  `QUIRE_API_KEY` is **rejected** here: one credential per connector. An unset key closes the endpoint (401).
  `AUTH_MODE=none` (local) is open. Provisioning: Keychain -> GitHub Actions secret -> the `deploy.yml` step
  "Sync research MCP key into .env" -> `/srv/quire/.env`. Never commit or paste the key.
- **Limited key (optional):** `QUIRE_RESEARCH_LIMITED_KEY` (`qk_rl_...`) opens the same endpoint with the same tools,
  but only for the projects in `QUIRE_RESEARCH_LIMITED_PROJECTS` (comma-separated project ids from `list_projects`).
  Give it to a client that should not see every research project. Listings leave the other projects out, and naming
  one answers exactly like a missing project. An empty list means no projects. Both are Actions secrets, written to
  `.env` by the `deploy.yml` step "Sync limited research MCP key into .env"; to change the key or the list, update the
  secret and run that workflow by hand.
- **Write flag:** `MCP_RESEARCH_WRITE_ENABLED=false` hides the write tools and makes research upload links 404.
  Independent of `MCP_WRITE_ENABLED`. Upload links and statuses are bound to the server that minted them.
- **No Drive inbox:** the Drive inbox exists for clients that cannot run `curl` (claude.ai mobile/voice) and is
  one shared folder, so sharing it would let one inbox file be imported into either side. Use `upload_markdown`,
  `upload_pdf`, `add_paper`, or `create_upload_link` + curl.
- **claude.ai web/mobile:** custom connectors there cannot send a static bearer header (OAuth or authless
  only); the same limitation as the course connector. Use Claude Code or Claude Desktop.
- **Claude Code:** the repo's `.mcp.json` has a `quire-research` entry reading `${QUIRE_RESEARCH_API_KEY}` from
  your environment.
- **Claude Desktop:** merge the `quire-research` block of `claude-desktop.example.json` (an `mcp-remote` bridge).
- **Verify:**

```sh
R=https://quire.ezragubbay.com/research/mcp
curl -s -o /dev/null -w '%{http_code}\n' -X POST $R   # 401 without a key
curl -s -H "authorization: Bearer $QUIRE_RESEARCH_API_KEY" -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' -X POST $R \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```
