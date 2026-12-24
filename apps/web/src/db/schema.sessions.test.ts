// @vitest-environment node
import { getTableConfig, type IndexedColumn } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { SESSIONS_NUMBER_UNIQUE } from '@/core/sessions/unique';
import { sessions } from './schema';

describe('sessions schema', () => {
  // `isSessionNumberConflict` matches the constraint by name, so the two must not drift apart.
  it('has one index: unique on course, kind and number, under the name the error check expects', () => {
    const indexes = getTableConfig(sessions).indexes.map(({ config }) => ({
      name: config.name,
      unique: config.unique,
      where: config.where,
      columns: config.columns.map((c) => (c as IndexedColumn).name),
    }));
    expect(indexes).toEqual([
      {
        name: SESSIONS_NUMBER_UNIQUE,
        unique: true,
        where: undefined,
        columns: ['project_id', 'kind', 'number'],
      },
    ]);
  });
});
