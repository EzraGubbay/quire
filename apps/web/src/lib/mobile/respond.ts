// Response helpers for every /api/mobile/v1 handler: `ok` for success bodies, `fail` for the error envelope.
import { contentEtag, ifNoneMatchHits } from '@/core/http/file-response';
import { ERROR_RETRYABLE, ERROR_STATUS, type ErrorCode, type ErrorEnvelope } from './schema';

/** JSON success response. */
export function ok<T>(data: T, status = 200): Response {
  return Response.json(data, { status });
}

/**
 * JSON success response with a strong `ETag` over the serialized body and `Cache-Control: private, no-cache`.
 * A matching `If-None-Match` answers 304 with the same headers and no body.
 */
export function okWithEtag(req: Request, data: unknown): Response {
  const body = JSON.stringify(data);
  const etag = contentEtag(new TextEncoder().encode(body));
  const headers = { ETag: etag, 'Cache-Control': 'private, no-cache' };
  if (ifNoneMatchHits(req.headers.get('if-none-match'), etag))
    return new Response(null, { status: 304, headers });
  return new Response(body, { status: 200, headers: { ...headers, 'Content-Type': 'application/json' } });
}

/**
 * Error envelope `{ error: { code, message, retryable } }`; status defaults from the code (see ERROR_STATUS) and
 * `retryable` is the code's default (see ERROR_RETRYABLE).
 */
export function fail(code: ErrorCode, message: string, status: number = ERROR_STATUS[code]): Response {
  const body: ErrorEnvelope = { error: { code, message, retryable: ERROR_RETRYABLE[code] } };
  return Response.json(body, { status });
}
