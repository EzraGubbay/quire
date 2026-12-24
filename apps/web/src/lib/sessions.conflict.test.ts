// @vitest-environment node
// What createSession and updateSession do when the database refuses a taken session number.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSIONS_NUMBER_UNIQUE } from '@/core/sessions/unique';

const h = vi.hoisted(() => ({
  /** Queued results of `select().from().where()`. */
  selects: [] as unknown[][],
  insert: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/db/client', () => ({
  db: {
    select: () => ({ from: () => ({ where: async () => h.selects.shift() ?? [] }) }),
    insert: () => ({ values: (v: unknown) => ({ returning: () => h.insert(v) }) }),
    update: () => ({ set: () => ({ where: () => h.update() }) }),
  },
}));
vi.mock('@/lib/projects', () => ({ getProjectById: vi.fn(), projectMeta: vi.fn() }));

const { createSession, SessionNumberTakenError, updateSession } = await import('./sessions');

const taken = () =>
  new Error('query failed', { cause: { code: '23505', constraint_name: SESSIONS_NUMBER_UNIQUE } });
const inserted = () => h.insert.mock.calls.map(([v]) => (v as { number: number }).number);

beforeEach(() => {
  vi.resetAllMocks();
  h.selects = [];
});

describe('createSession', () => {
  it('reads the next number again when another create took it', async () => {
    h.selects = [[{ max: 1 }], [{ max: 2 }]];
    h.insert.mockRejectedValueOnce(taken()).mockResolvedValueOnce([{ id: 's3', number: 3 }]);
    const row = await createSession('p1', { kind: 'lecture', title: '' });
    expect(row).toEqual({ id: 's3', number: 3 });
    expect(inserted()).toEqual([2, 3]);
  });

  it('gives up after three taken numbers', async () => {
    h.selects = [[{ max: 1 }], [{ max: 2 }], [{ max: 3 }]];
    h.insert.mockRejectedValue(taken());
    await expect(createSession('p1', { kind: 'recitation', title: '' })).rejects.toThrow(
      'Recitation 4 already exists.',
    );
    expect(inserted()).toEqual([2, 3, 4]);
  });

  it('names a taken explicit number and does not retry', async () => {
    h.insert.mockRejectedValue(taken());
    const err = await createSession('p1', { kind: 'lecture', number: 4, title: '' }).catch((e) => e);
    expect(err).toBeInstanceOf(SessionNumberTakenError);
    expect(err).toMatchObject({ kind: 'lecture', number: 4, message: 'Lecture 4 already exists.' });
    expect(h.insert).toHaveBeenCalledOnce();
  });

  it('passes any other error through', async () => {
    const other = new Error('fk', { cause: { code: '23503' } });
    h.selects = [[{ max: null }]];
    h.insert.mockRejectedValue(other);
    await expect(createSession('p1', { kind: 'lecture', title: '' })).rejects.toBe(other);
    expect(h.insert).toHaveBeenCalledOnce();
  });
});

describe('updateSession', () => {
  it("names the clash with the row's kind and the requested number", async () => {
    h.update.mockRejectedValue(taken());
    h.selects = [[{ kind: 'recitation', number: 5 }]];
    const err = await updateSession('p1', 's5', { number: 2 }).catch((e) => e);
    expect(err).toBeInstanceOf(SessionNumberTakenError);
    expect(err).toMatchObject({ kind: 'recitation', number: 2 });
  });

  it('passes any other error through', async () => {
    const other = new Error('boom');
    h.update.mockRejectedValue(other);
    await expect(updateSession('p1', 's5', { number: 2 })).rejects.toBe(other);
  });
});
