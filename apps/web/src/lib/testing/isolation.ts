// Test-only: the matrix harness for two-user isolation tests. The rule it checks: user A naming user B's rows
// gets exactly what A gets for rows that do not exist, and nothing of either user changes.
//
// One row per surface (a lib function, action, route, MCP tool or mobile endpoint):
//
//   const rows: IsolationRow[] = [
//     { surface: 'homework.deleteQuestionAction', call: ({ target }) =>
//         deleteQuestionAction(form({ slug: target.course.slug, id: target.course.questionId })) },
//     // Child ids: also pass the caller's own parent with the target's child.
//     { surface: 'homework.deleteQuestionAction (own project, their question)', call: ({ own, target }) =>
//         deleteQuestionAction(form({ slug: own.course.slug, id: target.course.questionId })) },
//   ];
//   it.each(rows)('$surface', (row) => expectIsolated(users, row));
//
// `call` runs three times as A: on B's ids (the attack), on ids that exist nowhere (what the attack must equal),
// and on A's own ids (the control, which must differ, so a call that always fails cannot pass). Pass every id,
// slug and name through `own` and `target`; a literal is the same in all three runs and proves nothing.
//
// A control that deletes uses up A's row for the rows after it, which then fail their control: put destructive
// rows last, or seed a world of their own.
//
// Adding rows for a surface story:
// - Seed once per file with `seedTwoUsers()` in beforeAll and `cleanup()` in afterAll; set FILES_DIR first (see
//   two-users.ts).
// - One row per surface and id-taking argument; for a child id, add the "(own project, their child)" variant.
// - Lists, search and dashboards take no id: use a ListRow with `expectOwnOnly`.
// - There is no sign-in helper yet: rows get `viewer` and the surface story wires it into the call (a session
//   mock, a key or a device token) until the auth stories provide one.
// - Enumerate the surfaces from the code and assert `uncovered(...)` is empty, so a new surface without a row fails.
// - A new user-owned table goes into OWNED_ROWS and is seeded in two-users.ts; the fixture test fails otherwise.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { expect } from 'vitest';
import type { Viewer } from '@/core/identity/viewer';
import { snapshot, type TwoUsers, type UserFixture } from './two-users';

export interface IsolationCall {
  /** The caller, always user A. */
  viewer: Viewer;
  /** The caller's own fixture. */
  own: UserFixture;
  /** Whose ids to name: B, then a user that does not exist, then the caller. */
  target: UserFixture;
}

export interface IsolationRow {
  surface: string;
  call(ctx: IsolationCall): unknown;
}

/** A surface that takes no id (lists, search, dashboards): it must answer with A's data and none of B's. */
export interface ListRow {
  surface: string;
  list(viewer: Viewer): unknown;
}

const UUID = /^[0-9a-f-]{36}$/;

/** A fixture of the same shape in which every id, slug and name belongs to nothing. */
export function missingFixture(like: UserFixture): UserFixture {
  const fake = (value: unknown): unknown => {
    if (typeof value === 'string') return UUID.test(value) ? randomUUID() : `missing-${randomUUID()}`;
    return Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, fake(v)]));
  };
  const { viewer, marker, course, research, account } = like;
  const faked = fake({ marker, course, research, account }) as Omit<UserFixture, 'viewer'>;
  // The viewer too: a row that reads `target.viewer` must not name the real user in the missing run.
  const projectIds = viewer.projectIds?.map(() => randomUUID());
  return { viewer: { ...viewer, userId: faked.account.userId, ...(projectIds && { projectIds }) }, ...faked };
}

/** Every string in a fixture with a name for where it sits, such as `course.questionId`. */
function namedStrings(user: UserFixture): [string, string][] {
  const out: [string, string][] = [['marker', user.marker]];
  for (const part of ['course', 'research', 'account'] as const)
    for (const [key, value] of Object.entries(user[part])) out.push([`${part}.${key}`, value as string]);
  return out;
}

/** A response as plain data. Headers too: a redirect's Location or a download's filename can leak with no body. */
async function responseOf(res: Response) {
  const headers = [...res.headers].filter(([k]) => k !== 'date').sort(([x], [y]) => (x < y ? -1 : 1));
  return { status: res.status, headers, body: await res.text() };
}

/** What a caller can observe of one call, as plain data. */
export async function outcomeOf(call: () => unknown): Promise<unknown> {
  try {
    const value = await call();
    if (value instanceof Response) return await responseOf(value);
    return { returned: value };
  } catch (e) {
    if (e instanceof Response) return { thrown: await responseOf(e) };
    const err = e as Error & { digest?: unknown; code?: unknown; status?: unknown };
    // notFound() and redirect() are told apart by their digest.
    return {
      threw: err?.name,
      class: err?.constructor?.name,
      message: err?.message,
      digest: err?.digest,
      code: err?.code,
      status: err?.status,
    };
  }
}

/** An outcome as text. JSON.stringify alone writes a Map, a Set and an Error as {}, which would hide what they hold. */
function serialize(outcome: unknown): string {
  return JSON.stringify(outcome ?? null, (_k, v) => {
    if (v === undefined) return '<undefined>';
    if (typeof v === 'bigint') return `${v}n`;
    if (v instanceof Map) return { Map: [...v] };
    if (v instanceof Set) return { Set: [...v] };
    if (v instanceof Error) return { Error: v.constructor.name, name: v.name, message: v.message };
    return v;
  });
}

/** The outcome as text, with the named fixture's ids replaced, so two targets can be compared. */
export function normalize(outcome: unknown, target: UserFixture): string {
  let text = serialize(outcome);
  // Longest first: a slug may contain the marker.
  for (const [name, value] of namedStrings(target).sort((x, y) => y[1].length - x[1].length))
    text = text.replaceAll(value, `<${name}>`);
  return text;
}

/** A server error is never an acceptable "not found". */
function serverError(outcome: unknown): boolean {
  const o = outcome as { status?: number; threw?: string };
  return (o.status ?? 0) >= 500 || o.threw === 'PostgresError' || o.threw === 'TypeError';
}

export async function expectIsolated(users: TwoUsers, row: IsolationRow): Promise<void> {
  const { a, b } = users;
  const run = (target: UserFixture) => outcomeOf(() => row.call({ viewer: a.viewer, own: a, target }));
  const before = { a: await snapshot(a), b: await snapshot(b) };

  const attack = await run(b);
  expect(await snapshot(b), `${row.surface}: B's rows changed`).toEqual(before.b);
  expect(await snapshot(a), `${row.surface}: naming B's ids changed A's rows`).toEqual(before.a);

  const ghost = missingFixture(b);
  const missing = await run(ghost);
  expect(serverError(missing), `${row.surface}: a missing id is a server error`).toBe(false);
  expect(normalize(attack, b), `${row.surface}: B's ids do not answer like missing ones`).toBe(
    normalize(missing, ghost),
  );

  // A call that changes nothing and returns nothing shows itself only in A's rows.
  const beforeControl = await snapshot(a);
  const control = await run(a);
  const changed = !isDeepStrictEqual(await snapshot(a), beforeControl);
  expect(
    changed || normalize(control, a) !== normalize(missing, ghost),
    `${row.surface}: the control on A's own ids did nothing either, so this row proves nothing`,
  ).toBe(true);
}

export async function expectOwnOnly(users: TwoUsers, row: ListRow): Promise<void> {
  const { a, b } = users;
  const before = await snapshot(b);
  const text = serialize(await outcomeOf(() => row.list(a.viewer)));
  const has = (user: UserFixture) => namedStrings(user).filter(([, value]) => text.includes(value));
  expect(has(b), `${row.surface}: lists B's data`).toEqual([]);
  expect(has(a).length, `${row.surface}: lists nothing of A's, so this row proves nothing`).toBeGreaterThan(
    0,
  );
  expect(await snapshot(b), `${row.surface}: B's rows changed`).toEqual(before);
}

/**
 * The surfaces found in the code that have neither a row nor a stated exemption. A matrix asserts this is empty,
 * so that adding a surface without a row fails.
 */
export function uncovered(
  surfaces: readonly string[],
  rows: readonly { surface: string }[],
  exempt: Readonly<Record<string, string>> = {},
): string[] {
  // "name (variant)" is one more row for the same surface.
  const covered = new Set(rows.map((r) => r.surface.split(' (')[0]));
  return surfaces.filter((s) => !covered.has(s) && !Object.hasOwn(exempt, s)).sort();
}

/** The FormData an action receives. */
export function form(fields: Record<string, string | Blob>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

/** The second argument of a route handler. */
export const routeContext = <P extends Record<string, string | string[]>>(params: P) => ({
  params: Promise.resolve(params),
});
