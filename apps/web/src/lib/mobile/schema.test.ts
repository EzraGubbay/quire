// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { z } from 'zod';
import { normalizeMathDelimiters } from '@/lib/markdown';
import {
  API_VERSION,
  Change,
  ChatMessage,
  ChatStreamEvent,
  ERROR_CODES,
  ERROR_RETRYABLE,
  ERROR_STATUS,
  ErrorEnvelope,
  Me,
  Note,
  NoteLink,
  PairRequest,
  PostMessageRequest,
  PostMessageRetryRequest,
  responseSchemas,
  SemesterKey,
} from './schema';

const SPEC_PATH = fileURLToPath(new URL('../../../../../docs/api/mobile-v1.openapi.yaml', import.meta.url));
const raw = readFileSync(SPEC_PATH, 'utf8');
// biome-ignore lint/suspicious/noExplicitAny: walking an arbitrary OpenAPI document
const spec = parse(raw) as any;

const METHODS = ['get', 'head', 'post', 'put', 'patch', 'delete'];
const EXPECTED_OPERATIONS = [
  'POST /auth/pair',
  'GET /me',
  'DELETE /auth/token',
  'GET /courses',
  'GET /courses/{course}',
  'GET /courses/{course}/sessions',
  'GET /courses/{course}/files',
  'GET /courses/{course}/files/{fileId}',
  'GET /courses/{course}/files/{fileId}/content',
  'HEAD /courses/{course}/files/{fileId}/content',
  'GET /courses/{course}/notes',
  'GET /courses/{course}/notes/{noteId}',
  'GET /changes',
  'GET /threads',
  'GET /courses/{course}/threads',
  'POST /courses/{course}/threads',
  'POST /courses/{course}/files/{fileId}/thread',
  'DELETE /courses/{course}/threads/{threadId}',
  'GET /courses/{course}/threads/{threadId}/messages',
  'POST /courses/{course}/threads/{threadId}/messages',
  'POST /courses/{course}/uploads',
  'GET /uploads/{uploadId}',
  'PUT /push/registration',
  'GET /push/registration',
  'DELETE /push/registration',
  'POST /push/test',
];

interface Resp {
  key: string;
  status: string;
  content: Record<
    string,
    { schema?: unknown; example?: unknown; examples?: Record<string, { value: unknown }> }
  >;
}

function responses(): Resp[] {
  const out: Resp[] = [];
  for (const [path, item] of Object.entries<Record<string, unknown>>(spec.paths)) {
    for (const m of METHODS) {
      // biome-ignore lint/suspicious/noExplicitAny: OpenAPI operation node
      const op = item[m] as any;
      if (!op) continue;
      for (const [status, r0] of Object.entries<{ $ref?: string; content?: Resp['content'] }>(op.responses)) {
        const r = r0.$ref ? spec.components.responses[r0.$ref.split('/').pop() as string] : r0;
        out.push({ key: `${m.toUpperCase()} ${path}`, status, content: r.content ?? {} });
      }
    }
  }
  return out;
}

const examplesOf = (c: Resp['content'][string]): unknown[] => [
  ...(c.example !== undefined ? [c.example] : []),
  ...Object.values(c.examples ?? {}).map((e) => e.value),
];

describe('OpenAPI document', () => {
  it('is OpenAPI 3.1 with a bearer security scheme', () => {
    expect(spec.openapi).toMatch(/^3\.1\./);
    expect(spec.components.securitySchemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' });
    expect(spec.servers[0].url).toBe('/api/mobile/v1');
  });

  it('states the versioning policy at the top and ships a 1.x apiVersion', () => {
    const desc: string = spec.info.description;
    expect(desc).toMatch(/additive/i);
    expect(desc).toMatch(/\/v2/);
    expect(desc).toMatch(/apiVersion/);
    expect(spec.info.version).toBe(API_VERSION);
    expect(API_VERSION).toMatch(/^1\./);
  });

  it('defines every v1 operation from the epic', () => {
    const have = Object.entries<Record<string, unknown>>(spec.paths).flatMap(([p, item]) =>
      METHODS.filter((m) => item[m]).map((m) => `${m.toUpperCase()} ${p}`),
    );
    expect(have.sort()).toEqual([...EXPECTED_OPERATIONS].sort());
  });

  it('requires bearer auth everywhere except pairing', () => {
    for (const [path, item] of Object.entries<Record<string, unknown>>(spec.paths)) {
      for (const m of METHODS.filter((x) => item[x])) {
        // biome-ignore lint/suspicious/noExplicitAny: OpenAPI operation node
        const op = item[m] as any;
        const key = `${m.toUpperCase()} ${path}`;
        if (key === 'POST /auth/pair') expect(op.security).toEqual([]);
        else expect(op.security ?? spec.security, key).toEqual([{ bearerAuth: [] }]);
      }
    }
  });

  it('every $ref resolves inside the document', () => {
    const refs = [...raw.matchAll(/\$ref: '#\/([^']+)'/g)].map((m) => m[1] as string);
    expect(refs.length).toBeGreaterThan(20);
    for (const ref of refs) {
      const hit = ref
        .split('/')
        .reduce<unknown>((n, k) => (n as Record<string, unknown> | undefined)?.[k], spec);
      expect(hit, ref).toBeDefined();
    }
  });

  it('error codes in the spec match the zod enum', () => {
    expect(spec.components.schemas.ErrorCode.enum).toEqual([...ERROR_CODES]);
    expect([...ERROR_CODES]).toEqual([
      'unauthorized',
      'not_found',
      'invalid_request',
      'rate_limited',
      'ai_unavailable',
      'internal',
      'push_unavailable',
    ]);
  });
});

describe('response examples vs zod (drift guard)', () => {
  const all = responses();

  it('every response has at least one example', () => {
    for (const r of all) {
      const media = Object.entries(r.content);
      if (media.length === 0) continue; // 204 / 304 style, no body
      for (const [type, c] of media) {
        if (type === 'application/pdf' || type === 'application/octet-stream') continue; // binary
        expect(examplesOf(c).length, `${r.key} ${r.status} ${type}`).toBeGreaterThan(0);
      }
    }
  });

  it('every JSON example parses with the matching zod schema', () => {
    let checked = 0;
    for (const r of all) {
      const json = r.content['application/json'];
      if (!json) continue;
      const isError = !r.status.startsWith('2');
      const schema = isError
        ? ErrorEnvelope
        : (responseSchemas as Record<string, z.ZodType>)[`${r.key} ${r.status}`];
      expect(schema, `no zod schema registered for ${r.key} ${r.status}`).toBeDefined();
      for (const ex of examplesOf(json)) {
        const res = (schema as z.ZodType).safeParse(ex);
        expect(res.success, `${r.key} ${r.status}: ${res.success ? '' : res.error.message}`).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(30);
  });

  it('every registered response schema is documented in the spec', () => {
    const documented = new Set(
      all
        .filter((r) => r.content['application/json'] && r.status.startsWith('2'))
        .map((r) => `${r.key} ${r.status}`),
    );
    for (const k of Object.keys(responseSchemas)) expect(documented.has(k), k).toBe(true);
  });

  it('NDJSON stream examples are lines that each parse as a ChatStreamEvent', () => {
    const r = all.find(
      (x) => x.key === 'POST /courses/{course}/threads/{threadId}/messages' && x.status === '200',
    );
    const nd = r?.content['application/x-ndjson'];
    expect(nd).toBeDefined();
    for (const ex of examplesOf(nd as Resp['content'][string])) {
      const lines = String(ex).split('\n').filter(Boolean);
      expect(lines.length).toBeGreaterThan(1);
      for (const l of lines) expect(ChatStreamEvent.safeParse(JSON.parse(l)).success, l).toBe(true);
    }
  });

  it('NDJSON error lines carry the retryable the server decides for their kind', () => {
    const r = all.find(
      (x) => x.key === 'POST /courses/{course}/threads/{threadId}/messages' && x.status === '200',
    );
    const nd = r?.content['application/x-ndjson'] as Resp['content'][string];
    const expected: Record<string, boolean> = { budget: false, quota: false, auth: false, rate_limit: true };
    let seen = 0;
    for (const ex of examplesOf(nd))
      for (const l of String(ex).split('\n').filter(Boolean)) {
        const ev = JSON.parse(l);
        if (ev.type !== 'error') continue;
        seen++;
        expect(ev.retryable, l).toBe(expected[ev.kind]);
      }
    expect(seen).toBeGreaterThanOrEqual(2);
  });

  it('ChatStreamEvent rejects an error line without retryable', () => {
    expect(ChatStreamEvent.safeParse({ type: 'error', code: 'internal', message: 'm' }).success).toBe(false);
    expect(
      ChatStreamEvent.safeParse({ type: 'error', code: 'internal', message: 'm', retryable: true }).success,
    ).toBe(true);
  });
});

describe('zod schemas', () => {
  it('Me requires a 1.x apiVersion', () => {
    const good = {
      login: 'local',
      userId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
      displayName: null,
      apiVersion: '1.0.0',
      device: { id: 'd1', name: 'Pixel' },
      limits: { uploadPdfMaxBytes: 100, uploadMarkdownMaxBytes: 2 },
    };
    expect(Me.safeParse(good).success).toBe(true);
    expect(Me.safeParse({ ...good, apiVersion: '2.0.0' }).success).toBe(false);
    expect(Me.safeParse({ login: 'local' }).success).toBe(false);
    expect(Me.safeParse({ ...good, userId: 'not-a-uuid' }).success).toBe(false);
    expect(Me.safeParse({ ...good, displayName: 'Sample' }).success).toBe(true);
  });

  it('Me requires limits with positive integers (1.7.0)', () => {
    const good = {
      login: 'local',
      userId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
      displayName: null,
      apiVersion: '1.7.0',
      device: { id: 'd1', name: 'Pixel' },
      limits: { uploadPdfMaxBytes: 100, uploadMarkdownMaxBytes: 2 },
    };
    expect(Me.safeParse(good).success).toBe(true);
    const { limits: _omit, ...noLimits } = good;
    expect(Me.safeParse(noLimits).success).toBe(false);
    expect(Me.safeParse({ ...good, limits: { ...good.limits, uploadPdfMaxBytes: 0 } }).success).toBe(false);
    expect(Me.safeParse({ ...good, limits: { ...good.limits, uploadMarkdownMaxBytes: 1.5 } }).success).toBe(
      false,
    );
  });

  it('PairRequest rejects malformed codes and empty device names', () => {
    expect(PairRequest.safeParse({ code: 'AbC12345', deviceName: 'Pixel' }).success).toBe(true);
    expect(PairRequest.safeParse({ code: 'short', deviceName: 'Pixel' }).success).toBe(false);
    expect(PairRequest.safeParse({ code: 'AbC12345', deviceName: '' }).success).toBe(false);
  });

  it('ErrorEnvelope rejects unknown codes, extra shape and a bare string error', () => {
    expect(
      ErrorEnvelope.safeParse({ error: { code: 'unauthorized', message: 'no', retryable: false } }).success,
    ).toBe(true);
    expect(
      ErrorEnvelope.safeParse({ error: { code: 'teapot', message: 'no', retryable: false } }).success,
    ).toBe(false);
    expect(ErrorEnvelope.safeParse({ error: 'no' }).success).toBe(false);
    expect(ErrorEnvelope.safeParse({ error: { code: 'internal' } }).success).toBe(false);
  });

  it('ErrorEnvelope rejects a missing or non-boolean retryable', () => {
    expect(ErrorEnvelope.safeParse({ error: { code: 'internal', message: 'm' } }).success).toBe(false);
    expect(
      ErrorEnvelope.safeParse({ error: { code: 'internal', message: 'm', retryable: 'yes' } }).success,
    ).toBe(false);
  });

  it('the spec ErrorBody requires code, message and retryable', () => {
    expect(spec.components.schemas.ErrorBody.required).toEqual(['code', 'message', 'retryable']);
  });

  it('ChatMessage requires failure, and a failure requires retryable', () => {
    const msg = {
      id: 'm',
      role: 'assistant',
      content: '',
      citations: [],
      error: null,
      createdAt: '2026-01-01T00:00:00Z',
    };
    expect(ChatMessage.safeParse({ ...msg, failure: null }).success).toBe(true);
    expect(ChatMessage.safeParse(msg).success).toBe(false);
    const failure = { code: 'internal', message: 'm' };
    expect(ChatMessage.safeParse({ ...msg, error: 'm', failure }).success).toBe(false);
    expect(
      ChatMessage.safeParse({ ...msg, error: 'm', failure: { ...failure, retryable: true } }).success,
    ).toBe(true);
  });

  it('the spec ChatMessage lists failure as required', () => {
    expect(spec.components.schemas.ChatMessage.required).toContain('failure');
  });

  it('ChatStreamEvent rejects an unknown event type', () => {
    expect(ChatStreamEvent.safeParse({ type: 'delta', text: 'hi' }).success).toBe(true);
    expect(ChatStreamEvent.safeParse({ type: 'wat' }).success).toBe(false);
  });
});

/** Every `enum` in the spec: pointer (key path; a named parameter is `[name]`) to its values. */
function collectEnums(
  node: unknown,
  ptr = '',
  out: Record<string, unknown[]> = {},
): Record<string, unknown[]> {
  if (Array.isArray(node)) {
    node.forEach((v, i) => {
      const name =
        v && typeof v === 'object' && 'name' in v ? String((v as { name: unknown }).name) : String(i);
      collectEnums(v, `${ptr}[${name}]`, out);
    });
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === 'enum' && Array.isArray(v)) out[ptr] = v;
      else collectEnums(v, `${ptr}/${k}`, out);
    }
  }
  return out;
}

// Editing a value list here is a breaking change for Android, which has no unknown-enum fallback except
// ErrorCode. See docs/api/CONTRACT.md before touching it.
const FROZEN_ENUMS: Record<string, string[]> = {
  '/paths//courses/{course}/files/{fileId}/content/get/parameters[format]/schema': [
    'pdf',
    'original',
    'markdown',
  ],
  '/paths//courses/{course}/files/{fileId}/content/get/responses/200/headers/Accept-Ranges/schema': ['bytes'],
  '/paths//courses/{course}/files/{fileId}/content/get/responses/206/headers/Accept-Ranges/schema': ['bytes'],
  '/paths//courses/{course}/files/{fileId}/content/head/parameters[format]/schema': [
    'pdf',
    'original',
    'markdown',
  ],
  '/paths//courses/{course}/files/{fileId}/content/head/responses/200/headers/Accept-Ranges/schema': [
    'bytes',
  ],
  '/paths//courses/{course}/files/{fileId}/content/head/responses/206/headers/Accept-Ranges/schema': [
    'bytes',
  ],
  '/paths//courses/{course}/uploads/post/parameters[kind]/schema': ['document', 'note'],
  '/components/schemas/ErrorCode': [
    'unauthorized',
    'not_found',
    'invalid_request',
    'rate_limited',
    'ai_unavailable',
    'internal',
    'push_unavailable',
  ],
  '/components/schemas/CourseSession/properties/kind': ['lecture', 'recitation'],
  '/components/schemas/CourseFile/properties/type': [
    'lecture',
    'recitation',
    'homework',
    'exam',
    'book',
    'paper',
    'other',
  ],
  '/components/schemas/NoteSummary/properties/session/properties/kind': ['lecture', 'recitation'],
  '/components/schemas/ChatMessage/properties/role': ['user', 'assistant'],
  '/components/schemas/UploadJob/properties/status': ['queued', 'processing', 'done', 'failed'],
  '/components/schemas/UploadJob/properties/kind': ['document', 'note'],
  '/components/schemas/Change/properties/op': ['upsert', 'delete'],
  '/components/schemas/PushCategory': ['files', 'deadlines', 'notes'],
  '/components/schemas/PushRegistrationRequest/properties/platform': ['android'],
  '/components/schemas/PushRegistration/properties/platform': ['android'],
  '/components/schemas/TestPushResult/properties/outcome': ['sent', 'unregistered', 'retryable', 'failed'],
};

/** Label of each frozen enum in the closed-enum table of docs/api/CONTRACT.md. A new enum needs a row there. */
const ENUM_LABELS: Record<string, string> = {
  '/paths//courses/{course}/files/{fileId}/content/get/parameters[format]/schema': 'content format',
  '/paths//courses/{course}/files/{fileId}/content/get/responses/200/headers/Accept-Ranges/schema':
    'Accept-Ranges',
  '/paths//courses/{course}/files/{fileId}/content/get/responses/206/headers/Accept-Ranges/schema':
    'Accept-Ranges',
  '/paths//courses/{course}/files/{fileId}/content/head/parameters[format]/schema': 'content format',
  '/paths//courses/{course}/files/{fileId}/content/head/responses/200/headers/Accept-Ranges/schema':
    'Accept-Ranges',
  '/paths//courses/{course}/files/{fileId}/content/head/responses/206/headers/Accept-Ranges/schema':
    'Accept-Ranges',
  '/paths//courses/{course}/uploads/post/parameters[kind]/schema': 'uploads kind',
  '/components/schemas/ErrorCode': 'ErrorCode',
  '/components/schemas/CourseSession/properties/kind': 'CourseSession.kind',
  '/components/schemas/CourseFile/properties/type': 'CourseFile.type',
  '/components/schemas/NoteSummary/properties/session/properties/kind': 'NoteSummary.session.kind',
  '/components/schemas/ChatMessage/properties/role': 'ChatMessage.role',
  '/components/schemas/UploadJob/properties/status': 'UploadJob.status',
  '/components/schemas/UploadJob/properties/kind': 'UploadJob.kind',
  '/components/schemas/Change/properties/op': 'Change.op',
  '/components/schemas/PushCategory': 'PushCategory',
  '/components/schemas/PushRegistrationRequest/properties/platform': 'platform',
  '/components/schemas/PushRegistration/properties/platform': 'platform',
  '/components/schemas/TestPushResult/properties/outcome': 'TestPushResult.outcome',
};

describe('contract enums are frozen (docs/api/CONTRACT.md)', () => {
  const collected = collectEnums(spec);

  it('no enum gained, lost or reordered a value', () => {
    for (const [ptr, values] of Object.entries(FROZEN_ENUMS)) expect(collected[ptr], ptr).toEqual(values);
  });

  it('every enum in the spec is frozen', () => {
    expect(Object.keys(collected).sort()).toEqual(Object.keys(FROZEN_ENUMS).sort());
  });

  it('CONTRACT.md lists every frozen enum', () => {
    expect(Object.keys(ENUM_LABELS).sort()).toEqual(Object.keys(FROZEN_ENUMS).sort());
    const doc = readFileSync(
      fileURLToPath(new URL('../../../../../docs/api/CONTRACT.md', import.meta.url)),
      'utf8',
    );
    for (const label of new Set(Object.values(ENUM_LABELS))) expect(doc, label).toContain(`\`${label}\``);
  });

  it('SemesterKey.term stays an open string, not an enum', () => {
    expect(spec.components.schemas.SemesterKey.properties.term.enum).toBeUndefined();
    expect(SemesterKey.safeParse({ year: 2027, term: 'trimester', sortKey: 20275 }).success).toBe(true);
    const doc = readFileSync(
      fileURLToPath(new URL('../../../../../docs/api/CONTRACT.md', import.meta.url)),
      'utf8',
    );
    expect(doc).toContain('`SemesterKey.term`');
  });

  it('the uploads autoKind parameter is an optional boolean, not a new kind value', () => {
    const params = spec.paths['/courses/{course}/uploads'].post.parameters as Array<{
      name: string;
      schema: { enum?: string[] };
    }>;
    const auto = params.find((p) => p.name === 'autoKind');
    expect(auto).toMatchObject({ in: 'query', required: false, schema: { type: 'boolean', default: false } });
    expect(auto?.schema.enum).toBeUndefined();
    expect(params.find((p) => p.name === 'kind')?.schema.enum).toEqual(['document', 'note']);
  });

  it('NoteLink.kind stays an open string, not an enum', () => {
    expect(spec.components.schemas.NoteLink.properties.kind.enum).toBeUndefined();
    expect(NoteLink.safeParse({ target: 'A', resolvedId: 'x', kind: 'whiteboard' }).success).toBe(true);
    expect(NoteLink.safeParse({ target: 'A', resolvedId: null, kind: null }).success).toBe(true);
    const doc = readFileSync(
      fileURLToPath(new URL('../../../../../docs/api/CONTRACT.md', import.meta.url)),
      'utf8',
    );
    expect(doc).toContain('`NoteLink.kind`');
  });

  it('Change.entity stays an open string, not an enum', () => {
    expect(spec.components.schemas.Change.properties.entity.enum).toBeUndefined();
    const c = {
      entity: 'whiteboard',
      id: 'x',
      op: 'upsert',
      courseId: 'c',
      courseSlug: 's',
      changedAt: '2026-11-03T10:00:00Z',
    };
    expect(Change.safeParse(c).success).toBe(true);
    const doc = readFileSync(
      fileURLToPath(new URL('../../../../../docs/api/CONTRACT.md', import.meta.url)),
      'utf8',
    );
    expect(doc).toContain('`Change.entity`');
  });

  it('the getNote example bodyNormalized is the web normalizer applied to its markdown', () => {
    const ex = spec.paths['/courses/{course}/notes/{noteId}'].get.responses['200'].content['application/json']
      .example as { markdown: string; bodyNormalized: string };
    expect(ex.bodyNormalized).not.toBe(ex.markdown);
    expect(normalizeMathDelimiters(ex.markdown)).toBe(ex.bodyNormalized);
  });

  it('Note requires links', () => {
    const base = {
      id: 'n1',
      slug: 's',
      title: 't',
      updatedAt: '2026-11-02T12:00:00Z',
      markdown: 'm',
      bodyNormalized: 'm',
    };
    expect(Note.safeParse({ ...base, links: [] }).success).toBe(true);
    expect(Note.safeParse(base).success).toBe(false);
  });

  it('error responses use the default status of their code', () => {
    const OVERRIDES: Record<string, string> = { 'POST /courses/{course}/uploads 413': 'invalid_request' };
    let checked = 0;
    for (const r of responses()) {
      const status = Number(r.status);
      const json = r.content['application/json'];
      if (!(status >= 400) || !json) continue;
      for (const ex of examplesOf(json)) {
        const { code, retryable } = (
          ex as { error: { code: (typeof ERROR_CODES)[number]; retryable: boolean } }
        ).error;
        expect(ERROR_CODES, `${r.key} ${r.status}`).toContain(code);
        expect(retryable, `${r.key} ${r.status} retryable`).toBe(ERROR_RETRYABLE[code]);
        const label = `${r.key} ${r.status}`;
        const expected = OVERRIDES[label] === code ? status : ERROR_STATUS[code];
        expect(status, label).toBe(expected);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});

describe('postMessage request bodies (1.5.0)', () => {
  const post = spec.paths['/courses/{course}/threads/{threadId}/messages'].post;
  const body = post.requestBody.content['application/json'];

  it('documents { retry: true } beside { question } and keeps the twin in step', () => {
    const refs = body.schema.oneOf.map((s: { $ref: string }) => s.$ref.split('/').pop());
    expect(refs).toEqual(['PostMessageRequest', 'PostMessageRetryRequest']);
    expect(spec.components.schemas.PostMessageRetryRequest.required).toEqual(['retry']);
    expect(PostMessageRetryRequest.safeParse({ retry: true }).success).toBe(true);
    expect(PostMessageRetryRequest.safeParse({ retry: false }).success).toBe(false);
    expect(PostMessageRetryRequest.safeParse({ question: 'q' }).success).toBe(false);
  });

  it('the request example is a question and parses', () => {
    expect(PostMessageRequest.safeParse(body.example).success).toBe(true);
  });

  it('documents the optional Idempotency-Key header and the replay response header', () => {
    const h = post.parameters.find((p: { name: string }) => p.name === 'Idempotency-Key');
    expect(h).toMatchObject({ in: 'header', required: false, schema: { minLength: 1, maxLength: 255 } });
    expect(post.responses['200'].headers['Idempotent-Replayed']).toBeDefined();
  });

  it('the replay example is a user line then a done line, with no delta', () => {
    const lines = String(post.responses['200'].content['application/x-ndjson'].examples.replay.value)
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.type)).toEqual(['user', 'done']);
  });
});
