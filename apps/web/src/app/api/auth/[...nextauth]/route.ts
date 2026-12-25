import type { NextRequest } from 'next/server';
import { handlers } from '@/auth';

export const { POST } = handlers;

// Auth.js draws the sign-in page itself and has no slot for a link, so it is added to the finished HTML.
const PRIVACY_LINK =
  '<p style="position:fixed;bottom:16px;left:0;right:0;margin:0;text-align:center;font-size:14px">' +
  '<a href="/privacy" style="color:var(--color-text)">Privacy: what Quire stores and who can see it</a></p>';

export async function GET(req: NextRequest): Promise<Response> {
  const res = await handlers.GET(req);
  const isSignInPage =
    req.nextUrl.pathname === '/api/auth/signin' && res.headers.get('content-type')?.startsWith('text/html');
  if (!isSignInPage) return res;
  const html = (await res.text()).replace('</body>', `${PRIVACY_LINK}</body>`);
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  return new Response(html, { status: res.status, headers });
}
