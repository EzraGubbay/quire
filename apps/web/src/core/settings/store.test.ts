import { describe, expect, it, vi } from 'vitest';
import { mergeSettingsKey, setSettingsKey } from './store';

const fakeDb = () => ({ execute: vi.fn(async () => undefined) });

describe('settings key guard', () => {
  it.each(['', 'Upper', '1a', 'a-b', 'a b', "a'b", 'x'.repeat(65)])('rejects %j', async (key) => {
    const db = fakeDb();
    await expect(setSettingsKey(db as never, key, 1)).rejects.toBeInstanceOf(RangeError);
    await expect(mergeSettingsKey(db as never, key, {})).rejects.toBeInstanceOf(RangeError);
    expect(db.execute).not.toHaveBeenCalled();
  });

  it.each(['jobs', 'a', 'quireTheme_2', `a${'x'.repeat(63)}`])(
    'accepts %j with one statement',
    async (key) => {
      const db = fakeDb();
      await setSettingsKey(db as never, key, { n: 1 });
      await mergeSettingsKey(db as never, key, { n: 1 });
      expect(db.execute).toHaveBeenCalledTimes(2);
    },
  );
});

describe('settings value guard', () => {
  it('rejects undefined', async () => {
    const db = fakeDb();
    await expect(setSettingsKey(db as never, 'debug', undefined)).rejects.toThrow(
      'value must not be undefined',
    );
    expect(db.execute).not.toHaveBeenCalled();
  });
});
