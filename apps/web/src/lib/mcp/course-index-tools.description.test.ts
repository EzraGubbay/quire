// The put_course_index description is the model's contract for the data shapes, so it is built from the shared
// constants and the env cap. This test fails if a kind, a tree item type or a relation type, or the size limit,
// drifts out of the text.
import { INDEX_KINDS, RELATION_TYPES, TREE_ITEM_TYPES } from '@quire/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { putIndexDescription } from './course-index-tools';

afterEach(() => {
  delete process.env.MCP_INDEX_MAX_BYTES;
});

describe('put_course_index description', () => {
  it('names every kind, tree item type and relation type', () => {
    const d = putIndexDescription();
    for (const v of [...INDEX_KINDS, ...TREE_ITEM_TYPES, ...RELATION_TYPES]) expect(d).toContain(v);
  });

  it('states the 512 KB transport limit by default and follows the env cap', () => {
    expect(putIndexDescription()).toContain('Max 512 KB of data per call (an MCP transport limit)');
    process.env.MCP_INDEX_MAX_BYTES = String(256 * 1024);
    expect(putIndexDescription()).toContain('Max 256 KB');
  });
});
