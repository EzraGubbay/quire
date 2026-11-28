import { describe, expect, it, vi } from 'vitest';
import { assertCaller, type RouteCap } from './assert';
import type { CallerEnv } from './caller';

const GITHUB: CallerEnv = {
  authMode: 'github',
  masterKey: 'master',
  researchKey: 'qk_r',
  githubConfigured: true,
};
const NONE: CallerEnv = { ...GITHUB, authMode: 'none' };
const UNCONFIGURED: CallerEnv = { ...GITHUB, githubConfigured: false };

const req = (pathname: string, authorization?: string, method = 'POST') => ({
  method,
  pathname,
  headers: new Headers(authorization ? { authorization } : {}),
});

const RUNS = '/api/projects/x/runs';
const RESEARCH = '/research/mcp';

type Row = {
  name: string;
  env: CallerEnv;
  r: ReturnType<typeof req>;
  session?: unknown;
  cap: RouteCap;
  ok: boolean;
  via?: string;
  sessionCalls: number;
};

const allowed = { user: { login: 'Owner' } };
const rows: Row[] = [
  { name: 'local', env: NONE, r: req(RUNS), cap: 'user', ok: true, via: 'local', sessionCalls: 0 },
  {
    name: 'local research',
    env: NONE,
    r: req(RESEARCH),
    cap: 'research-mcp',
    ok: true,
    via: 'local',
    sessionCalls: 0,
  },
  {
    name: 'master key',
    env: GITHUB,
    r: req(RUNS, 'Bearer master'),
    cap: 'user',
    ok: true,
    via: 'api-key',
    sessionCalls: 0,
  },
  {
    name: 'master research-mcp',
    env: GITHUB,
    r: req(RESEARCH, 'Bearer master'),
    cap: 'research-mcp',
    ok: false,
    sessionCalls: 0,
  },
  {
    name: 'research key on research path, user cap',
    env: GITHUB,
    r: req(RESEARCH, 'Bearer qk_r'),
    cap: 'user',
    ok: false,
    sessionCalls: 0,
  },
  {
    name: 'research key on research path, research-mcp',
    env: GITHUB,
    r: req(RESEARCH, 'Bearer qk_r'),
    cap: 'research-mcp',
    ok: true,
    via: 'research-key',
    sessionCalls: 0,
  },
  {
    name: 'research key elsewhere, no session',
    env: GITHUB,
    r: req(RUNS, 'Bearer qk_r'),
    cap: 'user',
    ok: false,
    sessionCalls: 1,
  },
  {
    name: 'allowed session',
    env: GITHUB,
    r: req(RUNS),
    session: allowed,
    cap: 'user',
    ok: true,
    via: 'session',
    sessionCalls: 1,
  },
  {
    name: 'allowed session, casing differs',
    env: GITHUB,
    r: req(RUNS),
    session: { user: { login: 'OWNER' } },
    cap: 'user',
    ok: true,
    via: 'session',
    sessionCalls: 1,
  },
  {
    name: 'other login',
    env: GITHUB,
    r: req(RUNS),
    session: { user: { login: 'eve' } },
    cap: 'user',
    ok: false,
    sessionCalls: 1,
  },
  {
    name: 'no credentials',
    env: GITHUB,
    r: req(RUNS),
    session: null,
    cap: 'user',
    ok: false,
    sessionCalls: 1,
  },
  {
    name: 'session never consulted for research-mcp',
    env: GITHUB,
    r: req(RESEARCH),
    session: allowed,
    cap: 'research-mcp',
    ok: false,
    sessionCalls: 0,
  },
  {
    name: 'unconfigured login',
    env: UNCONFIGURED,
    r: req(RUNS),
    session: allowed,
    cap: 'user',
    ok: false,
    sessionCalls: 0,
  },
  {
    name: 'public path refuses',
    env: GITHUB,
    r: req('/api/health', undefined, 'GET'),
    session: allowed,
    cap: 'user',
    ok: false,
    sessionCalls: 0,
  },
  {
    name: 'server action with research key',
    env: GITHUB,
    r: {
      ...req(RESEARCH, 'Bearer qk_r'),
      headers: new Headers({ authorization: 'Bearer qk_r', 'next-action': 'abc' }),
    },
    session: null,
    cap: 'research-mcp',
    ok: false,
    sessionCalls: 0,
  },
];

describe('assertCaller', () => {
  it.each(rows)('$name', async (row) => {
    const session = vi.fn(async () => row.session ?? null);
    const verdict = await assertCaller(row.r, row.cap, { env: row.env, allowedLogin: 'owner', session });
    expect(verdict.ok).toBe(row.ok);
    if (verdict.ok) expect(verdict.principal.via).toBe(row.via);
    if (verdict.ok && row.via !== 'session') expect(verdict.principal.login).toBeNull();
    expect(session).toHaveBeenCalledTimes(row.sessionCalls);
  });

  it('returns the session login in the session casing', async () => {
    const verdict = await assertCaller(req(RUNS), 'user', {
      env: GITHUB,
      allowedLogin: 'owner',
      session: async () => allowed,
    });
    expect(verdict).toEqual({ ok: true, principal: { via: 'session', login: 'Owner' } });
  });

  it('an empty allow-list allows nobody', async () => {
    const verdict = await assertCaller(req(RUNS), 'user', {
      env: GITHUB,
      allowedLogin: '',
      session: async () => allowed,
    });
    expect(verdict.ok).toBe(false);
  });
});
