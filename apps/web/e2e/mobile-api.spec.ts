import { type APIRequestContext, type APIResponse, expect, test } from '@playwright/test';
import postgres from 'postgres';
import { type SeededCourse, seedCourse } from './fixtures/seed';

/**
 * The executable contract for the mobile API (`/api/mobile/v1`), written before any endpoint exists so
 * each E1 story has a concrete target. Every step is a `test.fixme` whose title names the story that
 * un-fixmes it; until then the whole suite reports as skipped and exits 0.
 *
 * Journey (serial — a step builds on the state the previous one captured):
 *   pair → GET /me → 401 without a token → courses → course detail → sessions → files → file detail →
 *   full download → ranged download → 304 → notes list → note read → create thread → streamed answer →
 *   upload (async) → revoke → 401 after revoke.
 *
 * Contract the later stories must honour:
 *   - Auth is a per-device bearer token minted by exchanging a short-lived pairing code. The raw token is
 *     returned exactly once (only its hash is stored). Identity flows through the principal's `login`
 *     (`local` under `AUTH_MODE=none`), never a hard-coded account.
 *   - Every v1 handler except `auth/pair` requires the bearer and returns 401 in the error envelope
 *     otherwise — in every AUTH_MODE, including `none`.
 *   - Errors are `{ error: { code, message, retryable } }` with code ∈
 *     { unauthorized, not_found, invalid_request, rate_limited, ai_unavailable, internal, push_unavailable }.
 *   - File content streams with Range + strong ETag; chat answers stream NDJSON (`user`/`delta`/`done`/
 *     `error`) identical to the web route. Notes are read-only (no write verbs).
 *
 * Runs under `AUTH_MODE=none` and `AI_MOCK=1` (see .github/workflows/ci.yml), matching the other specs.
 */

const BASE = '/api/mobile/v1';
const DEVICE = 'Playwright e2e device';

/** The error codes the envelope is allowed to carry (#32). */
const ERROR_CODES = [
  'unauthorized',
  'not_found',
  'invalid_request',
  'rate_limited',
  'ai_unavailable',
  'internal',
  'push_unavailable',
] as const;

/** The default `retryable` of each code (`ERROR_RETRYABLE`): the e2e stays independent of the app source. */
const RETRYABLE: Record<(typeof ERROR_CODES)[number], boolean> = {
  unauthorized: false,
  not_found: false,
  invalid_request: false,
  rate_limited: true,
  ai_unavailable: false,
  internal: true,
  push_unavailable: false,
};

test.describe
  .serial('mobile API v1 journey', () => {
    let seeded: SeededCourse;
    /** Raw per-device token, captured once at the `pair` step. */
    let token = '';
    /** A lecture file with a PDF, discovered from `GET /courses/{course}/files`. */
    let lectureFileId = '';
    /** A note id, discovered from `GET /courses/{course}/notes`. */
    let noteId = '';
    /** A chat thread id, from `POST /courses/{course}/threads`. */
    let threadId = '';
    /** Strong validator captured from the full file download, reused for the 304 check. */
    let etag = '';
    /** The device id from `PUT /push/registration`, checked after revoke. */
    let pushDeviceId = '';

    test.beforeAll(async ({ browser }) => {
      seeded = await seedCourse(browser);
    });

    const bearer = () => ({ Authorization: `Bearer ${token}` });

    /** Assert a response is the error envelope with the given status and code. */
    async function expectEnvelope(res: APIResponse, status: number, code: (typeof ERROR_CODES)[number]) {
      expect(res.status()).toBe(status);
      const body = (await res.json()) as {
        error?: { code?: string; message?: unknown; retryable?: unknown };
      };
      expect(body.error?.code).toBe(code);
      expect(typeof body.error?.message).toBe('string');
      expect(body.error?.retryable).toBe(RETRYABLE[code]);
    }

    /** GET a mobile endpoint with the device bearer. */
    const authedGet = (request: APIRequestContext, path: string, headers: Record<string, string> = {}) =>
      request.get(path, { headers: { ...bearer(), ...headers } });

    // ── Auth: pairing, identity, rejection (QMOB-E1-S2 / #33) ────────────────────────────────────────

    test('QMOB-E1-S2 · pair: mint a code, then exchange it once for a per-device token', async ({
      request,
    }) => {
      // The mint route is a web-session route behind the proxy; under AUTH_MODE=none it mints for `local`.
      const mint = await request.post('/api/mobile/pairing-codes');
      expect(mint.ok()).toBeTruthy();
      const { code, expiresAt } = (await mint.json()) as { code: string; expiresAt: string };
      expect(code).toMatch(/^[0-9A-Za-z]{8}$/);
      expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());

      // The exchange is public and hands back the raw token exactly once.
      const paired = await request.post(`${BASE}/auth/pair`, { data: { code, deviceName: DEVICE } });
      expect(paired.ok()).toBeTruthy();
      const body = (await paired.json()) as { token: string; device?: { name?: string } };
      expect(body.token).toBeTruthy();
      token = body.token;

      // Single use: the same code cannot be exchanged a second time.
      const replay = await request.post(`${BASE}/auth/pair`, { data: { code, deviceName: DEVICE } });
      await expectEnvelope(replay, 400, 'invalid_request');
    });

    test('QMOB-E1-S2 · GET /me returns the principal and the API version', async ({ request }) => {
      const res = await authedGet(request, `${BASE}/me`);
      expect(res.status()).toBe(200);
      const me = (await res.json()) as { login: string; apiVersion: string; device?: { name?: string } };
      expect(me.login).toBe('local');
      expect(me.apiVersion).toMatch(/^1\./);
      expect(me.device?.name).toBe(DEVICE);
    });

    test('QMOB-E1-S2 · requests without a token are rejected with 401 unauthorized', async ({ request }) => {
      await expectEnvelope(await request.get(`${BASE}/me`), 401, 'unauthorized');
      await expectEnvelope(await request.get(`${BASE}/courses`), 401, 'unauthorized');
      await expectEnvelope(
        await request.get(`${BASE}/me`, { headers: { Authorization: 'Bearer not-a-real-token' } }),
        401,
        'unauthorized',
      );
    });

    // ── Courses, sessions, files (QMOB-E1-S4 / #35) ──────────────────────────────────────────────────

    test('QMOB-E1-S4 · GET /courses lists course summaries', async ({ request }) => {
      const res = await authedGet(request, `${BASE}/courses`);
      expect(res.status()).toBe(200);
      const courses = (await res.json()) as Array<{
        slug: string;
        id: string;
        name: string;
        code: string;
        semester: string;
        type: string;
        fileCount: number;
        semesterKey: { year: number; term: string; sortKey: number } | null;
      }>;
      const ours = courses.find((c) => c.slug === seeded.slug);
      expect(ours, 'the seeded course is listed').toBeTruthy();
      expect(ours?.name).toBe(seeded.name);
      expect(ours?.fileCount).toBeGreaterThanOrEqual(2);
      expect(ours?.semesterKey).toEqual({ year: 2027, term: 'a', sortKey: 20271 });
    });

    test('QMOB-E1-S4 · GET /courses/{course} returns the summary with counts; unknown → 404', async ({
      request,
    }) => {
      const res = await authedGet(request, `${BASE}/courses/${seeded.slug}`);
      expect(res.status()).toBe(200);
      const detail = (await res.json()) as {
        slug: string;
        counts: { sessions: Record<string, number>; files: Record<string, number>; notes: number };
      };
      expect(detail.slug).toBe(seeded.slug);
      expect(detail.counts.sessions.lecture).toBeGreaterThanOrEqual(1);
      expect(detail.counts.sessions.recitation).toBeGreaterThanOrEqual(1);
      expect(detail.counts.notes).toBeGreaterThanOrEqual(1);

      await expectEnvelope(await authedGet(request, `${BASE}/courses/no-such-course`), 404, 'not_found');
    });

    test('QMOB-E1-S4 · GET /courses/{course}/sessions lists lectures and recitations with deck file ids', async ({
      request,
    }) => {
      const res = await authedGet(request, `${BASE}/courses/${seeded.slug}/sessions`);
      expect(res.status()).toBe(200);
      const sessions = (await res.json()) as Array<{
        kind: 'lecture' | 'recitation';
        number: number;
        title: string;
        date: string | null;
        fileIds: string[];
        noteId: string | null;
      }>;
      expect(sessions.some((s) => s.kind === 'lecture' && s.fileIds.length > 0)).toBeTruthy();
      expect(sessions.some((s) => s.kind === 'recitation' && s.fileIds.length > 0)).toBeTruthy();
    });

    test('QMOB-E1-S4 · GET /courses/{course}/files lists labelled CourseFiles', async ({ request }) => {
      const res = await authedGet(request, `${BASE}/courses/${seeded.slug}/files`);
      expect(res.status()).toBe(200);
      const files = (await res.json()) as Array<{
        fileId: string;
        title: string;
        type: 'lecture' | 'recitation' | 'homework' | 'exam' | 'book' | 'paper' | 'other';
        session?: { number: number; title: string };
        folder?: string;
        pageCount: number | null;
        sizeBytes: number | null;
        hasPdf: boolean;
        hasOriginal: boolean;
        hasMarkdown: boolean;
        updatedAt: string;
        order: number;
      }>;
      expect(files.length).toBeGreaterThanOrEqual(2);
      expect(files.map((f) => f.order)).toEqual(files.map((_, i) => i));
      const times = files.map((f) => Date.parse(f.updatedAt));
      for (let i = 1; i < times.length; i++) expect(times[i]).toBeLessThanOrEqual(times[i - 1] as number);
      const lecture = files.find((f) => f.type === 'lecture' && f.hasPdf);
      expect(lecture, 'a labelled lecture file with a PDF').toBeTruthy();
      expect(lecture?.sizeBytes).toBeGreaterThan(0);
      lectureFileId = lecture?.fileId ?? '';
    });

    test('QMOB-E1-S4 · GET /courses/{course}/files/{fileId} returns one CourseFile; unknown → 404', async ({
      request,
    }) => {
      expect(lectureFileId).toBeTruthy();
      const res = await authedGet(request, `${BASE}/courses/${seeded.slug}/files/${lectureFileId}`);
      expect(res.status()).toBe(200);
      const file = (await res.json()) as { fileId: string; type: string };
      expect(file.fileId).toBe(lectureFileId);

      await expectEnvelope(
        await authedGet(request, `${BASE}/courses/${seeded.slug}/files/00000000-0000-0000-0000-000000000000`),
        404,
        'not_found',
      );
    });

    // ── File content: streaming, Range, ETag (QMOB-E1-S5 / #36) ──────────────────────────────────────

    test('QMOB-E1-S5 · file content streams the full PDF with a strong ETag', async ({ request }) => {
      expect(lectureFileId).toBeTruthy();
      const res = await authedGet(
        request,
        `${BASE}/courses/${seeded.slug}/files/${lectureFileId}/content?format=pdf`,
      );
      expect(res.status()).toBe(200);
      const headers = res.headers();
      expect(headers['content-type']).toContain('application/pdf');
      expect(headers['accept-ranges']).toBe('bytes');
      expect(headers['content-disposition']).toContain('filename');
      expect(headers.etag).toBeTruthy();
      etag = headers.etag;
      const body = await res.body();
      expect(body.length).toBe(Number(headers['content-length']));
      expect(body.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    });

    test('QMOB-E1-S5 · a Range request returns 206 with Content-Range', async ({ request }) => {
      expect(lectureFileId).toBeTruthy();
      const url = `${BASE}/courses/${seeded.slug}/files/${lectureFileId}/content?format=pdf`;
      const ranged = await authedGet(request, url, { Range: 'bytes=0-99' });
      expect(ranged.status()).toBe(206);
      expect(ranged.headers()['content-range']).toMatch(/^bytes 0-99\/\d+$/);
      expect((await ranged.body()).length).toBe(100);

      // Out of range → 416 unsatisfiable.
      const bad = await authedGet(request, url, { Range: 'bytes=99999999-100000000' });
      expect(bad.status()).toBe(416);
    });

    test('QMOB-E1-S5 · If-None-Match with the current ETag yields 304', async ({ request }) => {
      expect(etag).toBeTruthy();
      const res = await authedGet(
        request,
        `${BASE}/courses/${seeded.slug}/files/${lectureFileId}/content?format=pdf`,
        { 'If-None-Match': etag },
      );
      expect(res.status()).toBe(304);
      expect((await res.body()).length).toBe(0);
    });

    test('S8.1 · file content answers HEAD and honours If-Range only for the strong ETag', async ({
      request,
    }) => {
      expect(etag).toBeTruthy();
      const url = `${BASE}/courses/${seeded.slug}/files/${lectureFileId}/content?format=pdf`;
      const head = await request.head(url, { headers: bearer() });
      expect(head.status()).toBe(200);
      const h = head.headers();
      expect(h.etag).toBe(etag);
      expect(Number(h['content-length'])).toBeGreaterThan(0);
      expect(h['content-disposition']).toMatch(/filename="[^"]+"; filename\*=UTF-8''/);
      expect((await head.body()).length).toBe(0);

      const resumed = await authedGet(request, url, { Range: 'bytes=0-9', 'If-Range': etag });
      expect(resumed.status()).toBe(206);
      const weak = await authedGet(request, url, { Range: 'bytes=0-9', 'If-Range': `W/${etag}` });
      expect(weak.status()).toBe(200);
      expect((await weak.body()).length).toBe(Number(weak.headers()['content-length']));

      expect((await request.head(url)).status()).toBe(401);
    });

    // ── Notes: read-only Markdown (QMOB-E1-S6 / #37) ─────────────────────────────────────────────────

    test('QMOB-E1-S6 · notes list and read return metadata and raw Markdown', async ({ request }) => {
      const list = await authedGet(request, `${BASE}/courses/${seeded.slug}/notes`);
      expect(list.status()).toBe(200);
      const notes = (await list.json()) as Array<{
        id: string;
        slug: string;
        title: string;
        folder?: string;
        session?: { kind: string; number: number };
        updatedAt: string;
      }>;
      expect(notes.length).toBeGreaterThanOrEqual(1);
      noteId = notes[0]?.id ?? '';
      expect(noteId).toBeTruthy();

      const read = await authedGet(request, `${BASE}/courses/${seeded.slug}/notes/${noteId}`);
      expect(read.status()).toBe(200);
      const note = (await read.json()) as { id: string; markdown: string };
      expect(note.id).toBe(noteId);
      expect(typeof note.markdown).toBe('string');

      // Read-only: no write verb is mounted under /notes.
      const write = await request.post(`${BASE}/courses/${seeded.slug}/notes`, {
        headers: bearer(),
        data: { title: 'nope' },
      });
      expect(write.status()).toBe(405);
    });

    // ── Chat: threads + NDJSON streaming answer (QMOB-E1-S7 / #38) ────────────────────────────────────

    test('QMOB-E1-S7 · create a chat thread and list recent threads', async ({ request }) => {
      const res = await request.post(`${BASE}/courses/${seeded.slug}/threads`, {
        headers: bearer(),
        data: {},
      });
      expect([200, 201]).toContain(res.status());
      const thread = (await res.json()) as { id: string };
      expect(thread.id).toBeTruthy();
      threadId = thread.id;

      // An unsent thread is not listed (neither recent nor per course), and a second create reuses it.
      const recent = await authedGet(request, `${BASE}/threads?limit=10`);
      expect(recent.status()).toBe(200);
      const threads = (await recent.json()) as Array<{ id: string }>;
      expect(threads.some((t) => t.id === threadId)).toBeFalsy();
      const perCourse = await authedGet(request, `${BASE}/courses/${seeded.slug}/threads`);
      expect(perCourse.status()).toBe(200);
      const courseThreads = (await perCourse.json()) as Array<{ id: string }>;
      expect(courseThreads.some((t) => t.id === threadId)).toBeFalsy();
      const again = await request.post(`${BASE}/courses/${seeded.slug}/threads`, {
        headers: bearer(),
        data: {},
      });
      expect(again.status()).toBe(201);
      expect(((await again.json()) as { id: string }).id).toBe(threadId);
    });

    test('QMOB-E1-S7 · posting a question streams NDJSON answer events (AI_MOCK=1)', async ({ request }) => {
      expect(threadId).toBeTruthy();
      const res = await request.post(`${BASE}/courses/${seeded.slug}/threads/${threadId}/messages`, {
        headers: bearer(),
        data: { question: 'What does the seeded note say?' },
      });
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type']).toContain('application/x-ndjson');

      const events = (await res.text())
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { type: string; text?: string });
      expect(events[0]?.type).toBe('user');
      expect(events.some((e) => e.type === 'delta')).toBeTruthy();
      expect(events.at(-1)?.type).toBe('done');
      const streamed = events
        .filter((e) => e.type === 'delta')
        .map((e) => e.text ?? '')
        .join('');
      expect(streamed).toContain('Mock answer');

      // Once a question was sent the thread is listed.
      const recent = await authedGet(request, `${BASE}/threads?limit=10`);
      const recentThreads = (await recent.json()) as Array<{ id: string }>;
      expect(recentThreads.some((t) => t.id === threadId)).toBeTruthy();

      // History carries citations without the web-only `href`.
      const history = await authedGet(request, `${BASE}/courses/${seeded.slug}/threads/${threadId}/messages`);
      expect(history.status()).toBe(200);
      const messages = (await history.json()) as Array<{
        role: string;
        citations?: Array<{
          n: number;
          kind: string;
          id: string;
          title: string;
          pageNo?: number;
          href?: never;
        }>;
      }>;
      const assistant = messages.find((m) => m.role === 'assistant');
      for (const c of assistant?.citations ?? []) {
        expect(c).not.toHaveProperty('href');
      }
    });

    test('S7.3 · a failed answer streams a retryable error and persists its failure', async ({ request }) => {
      expect(threadId).toBeTruthy();
      const res = await request.post(`${BASE}/courses/${seeded.slug}/threads/${threadId}/messages`, {
        headers: bearer(),
        data: { question: `MOCK_FAIL_ALWAYS S7.3 ${Date.now()}` },
      });
      expect(res.status()).toBe(200);
      const events = (await res.text())
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      // The mock throws a provider 500: kind other, code internal, and worth retrying.
      expect(events.at(-1)).toMatchObject({
        type: 'error',
        code: 'internal',
        kind: 'other',
        retryable: true,
      });

      const history = await authedGet(request, `${BASE}/courses/${seeded.slug}/threads/${threadId}/messages`);
      expect(history.status()).toBe(200);
      const messages = (await history.json()) as Array<{
        role: string;
        error: string | null;
        failure: { code: string; message: string; retryable: boolean; kind?: string } | null;
      }>;
      const last = messages.at(-1);
      expect(last?.role).toBe('assistant');
      expect(last?.failure).toMatchObject({ code: 'internal', retryable: true, kind: 'other' });
      expect(last?.failure?.message).toBe(last?.error);
      // Every other message has no failure, and `failure` is present on all of them.
      for (const m of messages.slice(0, -1)) expect(m.failure).toBeNull();
    });

    test('S7.1 · POST /courses/{course}/files/{fileId}/thread: 201 new, 200 existing, unknown file 404', async ({
      request,
    }) => {
      expect(lectureFileId).toBeTruthy();
      const url = `${BASE}/courses/${seeded.slug}/files/${lectureFileId}/thread`;
      const created = await request.post(url, { headers: bearer() });
      expect(created.status()).toBe(201);
      const thread = (await created.json()) as { id: string; documentId: string | null; courseSlug: string };
      expect(thread.documentId).toBe(lectureFileId);
      expect(thread.courseSlug).toBe(seeded.slug);
      const fileThreadId = thread.id;

      // Still empty: the same row is reused.
      const reused = await request.post(url, { headers: bearer() });
      expect(reused.status()).toBe(200);
      expect(((await reused.json()) as { id: string }).id).toBe(fileThreadId);

      // After a question the thread is the file's existing thread and is listed for the file.
      const asked = await request.post(`${BASE}/courses/${seeded.slug}/threads/${fileThreadId}/messages`, {
        headers: bearer(),
        data: { question: 'What is this file about?' },
      });
      expect(asked.status()).toBe(200);
      await asked.text();
      const existing = await request.post(url, { headers: bearer() });
      expect(existing.status()).toBe(200);
      expect(((await existing.json()) as { id: string }).id).toBe(fileThreadId);
      const listed = await authedGet(
        request,
        `${BASE}/courses/${seeded.slug}/threads?documentId=${lectureFileId}`,
      );
      expect(
        ((await listed.json()) as Array<{ id: string }>).some((t) => t.id === fileThreadId),
      ).toBeTruthy();

      // An unknown or malformed file id is a 404 envelope, never a 500.
      for (const bad of ['0b6f1c1e-9a2b-4c3d-8e4f-5a6b7c8d9e0f', 'not-a-uuid']) {
        const res = await request.post(`${BASE}/courses/${seeded.slug}/files/${bad}/thread`, {
          headers: bearer(),
        });
        await expectEnvelope(res, 404, 'not_found');
      }

      const anon = await request.post(url);
      expect(anon.status()).toBe(401);
    });

    test('S7.2 · an Idempotency-Key makes a retried question replay, re-run or be refused', async ({
      request,
    }) => {
      const created = await request.post(`${BASE}/courses/${seeded.slug}/threads`, {
        headers: bearer(),
        data: {},
      });
      const freshId = ((await created.json()) as { id: string }).id;
      const url = `${BASE}/courses/${seeded.slug}/threads/${freshId}/messages`;
      type Ev = { type: string; message?: { id: string }; retryable?: boolean };
      const post = (data: unknown, key?: string) =>
        request.post(url, { headers: { ...bearer(), ...(key ? { 'Idempotency-Key': key } : {}) }, data });
      const events = async (res: APIResponse) =>
        (await res.text())
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Ev);
      const stamp = Date.now();
      const K1 = `e2e-s72-a-${stamp}`;
      const K2 = `e2e-s72-b-${stamp}`;

      // 1. First send is a live turn.
      const q1 = `What is convolution? ${stamp}`;
      const first = await post({ question: q1 }, K1);
      expect(first.status()).toBe(200);
      expect(first.headers()['idempotent-replayed']).toBeUndefined();
      const firstEvents = await events(first);
      expect(firstEvents.at(-1)?.type).toBe('done');

      // 2. Same key and question: the stored user and answer, no deltas.
      const replay = await post({ question: q1 }, K1);
      expect(replay.status()).toBe(200);
      expect(replay.headers()['idempotent-replayed']).toBe('true');
      const replayEvents = await events(replay);
      expect(replayEvents.map((e) => e.type)).toEqual(['user', 'done']);
      expect(replayEvents.map((e) => e.message?.id)).toEqual([
        firstEvents[0]?.message?.id,
        firstEvents.at(-1)?.message?.id,
      ]);

      // 3. Same key, another question.
      await expectEnvelope(await post({ question: 'Something else' }, K1), 400, 'invalid_request');

      // 4. A failed turn re-runs for the same question row.
      const q2 = `MOCK_FAIL_ALWAYS S7.2 ${stamp}`;
      const failed = await events(await post({ question: q2 }, K2));
      expect(failed.at(-1)).toMatchObject({ type: 'error', retryable: true });
      const rerun = await post({ question: q2 }, K2);
      expect(rerun.status()).toBe(200);
      expect(rerun.headers()['idempotent-replayed']).toBeUndefined();
      const rerunEvents = await events(rerun);
      expect(rerunEvents.at(-1)?.type).toBe('error');
      expect(rerunEvents[0]?.message?.id).toBe(failed[0]?.message?.id);

      // 5. History: one question row each; the first failed stub was dropped.
      const history = await authedGet(request, url);
      const messages = (await history.json()) as Array<{
        role: string;
        error: string | null;
        content: string;
      }>;
      expect(messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([q1, q2]);
      expect(messages.filter((m) => m.error)).toHaveLength(1);
      expect(messages.slice(0, -1).every((m) => m.error === null)).toBe(true);

      // 6. A key cannot go with { retry: true }, and must be 1 to 255 characters.
      await expectEnvelope(await post({ retry: true }, `e2e-s72-c-${stamp}`), 400, 'invalid_request');
      await expectEnvelope(await post({ question: 'q' }, 'x'.repeat(256)), 400, 'invalid_request');
    });

    // ── Upload: async + idempotent (QMOB-E1-S8 / #39) ─────────────────────────────────────────────────

    test('QMOB-E1-S8 · upload a PDF, get a job, and poll it to completion', async ({ request }) => {
      const create = await request.post(`${BASE}/courses/${seeded.slug}/uploads`, {
        headers: { ...bearer(), 'Idempotency-Key': `e2e-${Date.now()}`, 'Content-Type': 'application/pdf' },
        data: Buffer.from('%PDF-1.4\n'),
      });
      expect(create.status()).toBe(202);
      const job = (await create.json()) as { uploadId: string; status: string };
      expect(job.uploadId).toBeTruthy();
      expect(['queued', 'processing', 'done']).toContain(job.status);

      const status = await authedGet(request, `${BASE}/uploads/${job.uploadId}`);
      expect(status.status()).toBe(200);
      const polled = (await status.json()) as { status: string; fileId?: string };
      expect(['queued', 'processing', 'done', 'failed']).toContain(polled.status);
    });

    test('QMOB-T1 · upload Markdown as a note and as a document, polling each to done', async ({
      request,
    }) => {
      const stamp = Date.now();
      const post = (query: string, key: string, body: string, type = 'text/markdown') =>
        request.post(`${BASE}/courses/${seeded.slug}/uploads${query}`, {
          headers: { ...bearer(), 'Idempotency-Key': key, 'Content-Type': type },
          data: Buffer.from(body),
        });
      const waitDone = async (id: string) => {
        let polled = { status: 'queued' } as {
          status: string;
          kind?: string;
          fileId?: string;
          noteId?: string;
        };
        await expect
          .poll(
            async () => {
              polled = (await (await authedGet(request, `${BASE}/uploads/${id}`)).json()) as typeof polled;
              return polled.status;
            },
            { timeout: 20_000 },
          )
          .toBe('done');
        return polled;
      };

      const noteName = `T1 note ${stamp}`;
      const n = await post(
        `?kind=note&name=${encodeURIComponent(`${noteName}.md`)}`,
        `e2e-note-${stamp}`,
        '# Hello\n',
      );
      expect(n.status()).toBe(202);
      const nJob = (await n.json()) as { uploadId: string; kind: string };
      expect(nJob.kind).toBe('note');
      const nDone = await waitDone(nJob.uploadId);
      expect(nDone.kind).toBe('note');
      expect(nDone.noteId).toBeTruthy();
      const notes = (await (
        await authedGet(request, `${BASE}/courses/${seeded.slug}/notes`)
      ).json()) as Array<{
        id: string;
        title: string;
      }>;
      expect(notes.find((x) => x.id === nDone.noteId)?.title).toBe(noteName);

      const docName = `T1 doc ${stamp}`;
      const d = await post(`?name=${encodeURIComponent(`${docName}.md`)}`, `e2e-doc-${stamp}`, '# Doc\n');
      expect(d.status()).toBe(202);
      const dDone = await waitDone(((await d.json()) as { uploadId: string }).uploadId);
      expect(dDone.kind).toBe('document');
      expect(dDone.fileId).toBeTruthy();
      const files = (await (
        await authedGet(request, `${BASE}/courses/${seeded.slug}/files`)
      ).json()) as Array<{
        fileId: string;
        title: string;
        hasMarkdown: boolean;
      }>;
      expect(files.find((x) => x.fileId === dDone.fileId)).toMatchObject({
        title: docName,
        hasMarkdown: true,
      });

      // The route also resolves the course by UUID.
      const courseId = (
        (await (await authedGet(request, `${BASE}/courses/${seeded.slug}`)).json()) as { id: string }
      ).id;
      const byId = await request.post(`${BASE}/courses/${courseId}/uploads?kind=note&name=byid.md`, {
        headers: { ...bearer(), 'Idempotency-Key': `e2e-uuid-${stamp}`, 'Content-Type': 'text/markdown' },
        data: Buffer.from('# by id\n'),
      });
      expect(byId.status()).toBe(202);

      // Same key => same job, no second note.
      const again = await post(`?kind=note&name=x.md`, `e2e-note-${stamp}`, '# Other\n');
      expect(((await again.json()) as { uploadId: string }).uploadId).toBe(nJob.uploadId);
    });

    test('QMOB-T1 · upload validation: PDF as note, bad kind, bad UTF-8, oversize Markdown', async ({
      request,
    }) => {
      const send = (query: string, type: string, data: Buffer) =>
        request.post(`${BASE}/courses/${seeded.slug}/uploads${query}`, {
          headers: {
            ...bearer(),
            'Idempotency-Key': `e2e-bad-${Date.now()}-${Math.random()}`,
            'Content-Type': type,
          },
          data,
        });
      await expectEnvelope(
        await send('?kind=note', 'application/pdf', Buffer.from('%PDF-1.4\n')),
        400,
        'invalid_request',
      );
      await expectEnvelope(
        await send('?kind=bogus', 'text/markdown', Buffer.from('x')),
        400,
        'invalid_request',
      );
      await expectEnvelope(await send('', 'text/plain', Buffer.from('x')), 400, 'invalid_request');
      await expectEnvelope(
        await send('', 'text/markdown', Buffer.from([0xff, 0xfe, 0x41])),
        400,
        'invalid_request',
      );
      await expectEnvelope(
        await send('', 'text/markdown', Buffer.alloc(2 * 1024 * 1024 + 1, 97)),
        413,
        'invalid_request',
      );
    });

    test('QMOB-T1 · autoKind=true picks note for Markdown and document for a PDF', async ({ request }) => {
      const stamp = Date.now();
      const post = (query: string, key: string, type: string, data: Buffer) =>
        request.post(`${BASE}/courses/${seeded.slug}/uploads${query}`, {
          headers: { ...bearer(), 'Idempotency-Key': key, 'Content-Type': type },
          data,
        });
      const md = await post(
        `?autoKind=true&name=${encodeURIComponent(`Auto note ${stamp}.md`)}`,
        `e2e-auto-md-${stamp}`,
        'text/markdown',
        Buffer.from('# Auto\n'),
      );
      expect(md.status()).toBe(202);
      const mdJob = (await md.json()) as { uploadId: string; kind: string };
      expect(mdJob.kind).toBe('note');
      let polled = { status: 'queued' } as { status: string; kind?: string; noteId?: string };
      await expect
        .poll(
          async () => {
            polled = (await (
              await authedGet(request, `${BASE}/uploads/${mdJob.uploadId}`)
            ).json()) as typeof polled;
            return polled.status;
          },
          { timeout: 20_000 },
        )
        .toBe('done');
      expect(polled.kind).toBe('note');
      expect(polled.noteId).toBeTruthy();

      const pdf = await post(
        '?autoKind=true',
        `e2e-auto-pdf-${stamp}`,
        'application/pdf',
        Buffer.from('%PDF-1.4\n'),
      );
      expect(pdf.status()).toBe(202);
      expect(((await pdf.json()) as { kind: string }).kind).toBe('document');

      await expectEnvelope(
        await post('?autoKind=true&kind=note', `e2e-auto-both-${stamp}`, 'text/markdown', Buffer.from('x')),
        400,
        'invalid_request',
      );
    });

    // ── Push: register → get → test push (QMOB-E8-S2a / #41). CI runs with PUSH_TRANSPORT=fake ─────────

    test('QMOB-E8-S2a · register for push, read it back, and send a test push', async ({ request }) => {
      const fcmToken = `e2e-fcm-${Date.now()}`;
      const put = await request.put(`${BASE}/push/registration`, {
        headers: bearer(),
        data: {
          fcmToken,
          platform: 'android',
          appVersion: '1.1.0',
          categories: ['files', 'notes', 'future'],
        },
      });
      expect(put.status()).toBe(200);
      const registered = (await put.json()) as {
        registration: { deviceId: string; categories: string[] };
        pushEnabled: boolean;
      };
      expect(registered.registration.categories).toEqual(['files', 'notes']);
      expect(registered.pushEnabled).toBe(true);
      expect(JSON.stringify(registered)).not.toContain(fcmToken);
      pushDeviceId = registered.registration.deviceId;

      const got = await authedGet(request, `${BASE}/push/registration`);
      expect(got.status()).toBe(200);
      expect(((await got.json()) as { registration: { deviceId: string } }).registration.deviceId).toBe(
        pushDeviceId,
      );

      const sent = await request.post(`${BASE}/push/test`, { headers: bearer() });
      expect(sent.status()).toBe(200);
      const result = (await sent.json()) as { eventId: string; outcome: string };
      expect(result.outcome).toBe('sent');
      expect(result.eventId).toBeTruthy();

      // One test push per 30 s per device.
      await expectEnvelope(
        await request.post(`${BASE}/push/test`, { headers: bearer() }),
        429,
        'rate_limited',
      );
    });

    // ── Revoke, then 401 (QMOB-E1-S2 / #33) — last, so earlier steps still have a live token ──────────

    test('QMOB-E1-S2 · revoke the device token, after which the token is rejected with 401', async ({
      request,
    }) => {
      const revoked = await request.delete(`${BASE}/auth/token`, { headers: bearer() });
      expect([200, 204]).toContain(revoked.status());
      await expectEnvelope(await authedGet(request, `${BASE}/me`), 401, 'unauthorized');
    });

    test('QMOB-E8-S2a · revoking the device deleted its push registration and pending pushes', async () => {
      expect(pushDeviceId).toBeTruthy();
      // The revoked token can no longer ask, so look in the database the server uses (DATABASE_URL, as in CI).
      test.skip(!process.env.DATABASE_URL, 'needs DATABASE_URL to inspect the registration');
      const sql = postgres(process.env.DATABASE_URL as string, { max: 1, onnotice: () => {} });
      try {
        const regs = await sql`SELECT id FROM mobile_push_registrations WHERE token_id = ${pushDeviceId}`;
        expect(regs.length).toBe(0);
      } finally {
        await sql.end();
      }
    });
  });
