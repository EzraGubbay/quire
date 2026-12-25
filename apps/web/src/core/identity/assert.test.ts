import { describe, expect, it, vi } from 'vitest';
import { assertCaller, type RouteCap } from './assert';
import type { CallerEnv } from './caller';
import type { UserRow } from './users';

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

const UID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const DISABLED = 'b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const ROWS: UserRow[] = [
  { id: UID, role: 'user', sessionVersion: 0, disabledAt: null },
  { id: DISABLED, role: 'user', sessionVersion: 0, disabledAt: new Date() },
];
const loadUser = async (id: string) => ROWS.find((r) => r.id === id) ?? null;
const account = (over: Record<string, unknown> = {}) => ({
  user: { uid: UID, sv: 0, login: 'Owner', ...over },
});
const allowed = account();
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
    name: 'live account, any login',
    env: GITHUB,
    r: req(RUNS),
    session: account({ login: 'eve' }),
    cap: 'user',
    ok: true,
    via: 'session',
    sessionCalls: 1,
  },
  {
    name: 'login-only session (before accounts)',
    env: GITHUB,
    r: req(RUNS),
    session: { user: { login: 'Owner' } },
    cap: 'user',
    ok: false,
    sessionCalls: 1,
  },
  {
    name: 'disabled account',
    env: GITHUB,
    r: req(RUNS),
    session: account({ uid: DISABLED }),
    cap: 'user',
    ok: false,
    sessionCalls: 1,
  },
  {
    name: 'revoked session (bumped version)',
    env: GITHUB,
    r: req(RUNS),
    session: account({ sv: -1 }),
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
    const verdict = await assertCaller(row.r, row.cap, { env: row.env, session, loadUser });
    expect(verdict.ok).toBe(row.ok);
    if (verdict.ok) expect(verdict.principal.via).toBe(row.via);
    if (verdict.ok && row.via !== 'session') {
      expect(verdict.principal.login).toBeNull();
      expect(verdict.principal.userId).toBeNull();
    }
    expect(session).toHaveBeenCalledTimes(row.sessionCalls);
  });

  it('returns the session login and the account id', async () => {
    const verdict = await assertCaller(req(RUNS), 'user', {
      env: GITHUB,
      session: async () => allowed,
      loadUser,
    });
    expect(verdict).toEqual({ ok: true, principal: { via: 'session', login: 'Owner', userId: UID } });
  });
});
