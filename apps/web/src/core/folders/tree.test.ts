import { describe, expect, it } from 'vitest';
import { findFolder, folderPaths, folderTree } from './tree';

const f = (id: string, name: string, parentId: string | null = null) => ({
  id,
  name,
  parentId,
  builtin: null,
});
const ID = '11111111-1111-4111-8111-111111111111';
const rows = [
  f('ideas', 'Ideas'),
  f('robots', 'Robots', 'ideas'),
  f('arms', 'Arms', 'robots'),
  f('work', 'Work'),
  f('work-ideas', 'Ideas', 'work'),
  f(ID, 'By id'),
];
const found = (ref: string, from = rows) => {
  const r = findFolder(from, ref);
  return r.status === 'found' ? r.folder.id : r.status;
};

describe('folderPaths', () => {
  it('joins the names from the root down', () => {
    expect(folderPaths(rows).get('arms')).toBe('Ideas/Robots/Arms');
    expect(folderPaths(rows).get('ideas')).toBe('Ideas');
  });
  it('ends on a parent cycle and on a missing parent', () => {
    const paths = folderPaths([f('a', 'A', 'b'), f('b', 'B', 'a'), f('c', 'C', 'gone')]);
    expect(paths.get('a')).toBe('B/A');
    expect(paths.get('c')).toBe('C');
  });
});

describe('findFolder', () => {
  it('takes an id, a path or a name that is unique', () => {
    expect(found(ID.toUpperCase())).toBe(ID);
    expect(found('Ideas/Robots/Arms')).toBe('arms');
    expect(found('arms')).toBe('arms');
  });
  it('ignores case, spaces around / and outer slashes', () => {
    expect(found(' /ideas / ROBOTS/ ')).toBe('robots');
  });
  it('reads a bare name as the top-level folder when a nested one shares it', () => {
    expect(found('Ideas')).toBe('ideas');
    expect(found('Work/Ideas')).toBe('work-ideas');
  });
  it('is missing for an unknown path, even when its last name exists', () => {
    expect(found('Work/Arms')).toBe('missing');
    expect(found('Nope')).toBe('missing');
    expect(found('/')).toBe('missing');
  });
  it('is ambiguous when only nested folders share the name, with their ids and paths', () => {
    const twice = [f('a', 'A'), f('b', 'B'), f('x1', 'X', 'a'), f('x2', 'x', 'b')];
    expect(findFolder(twice, 'x')).toEqual({
      status: 'ambiguous',
      matches: [
        { id: 'x1', path: 'A/X' },
        { id: 'x2', path: 'B/x' },
      ],
    });
  });
  it('is ambiguous between a nested folder and an old folder with / in its name', () => {
    expect(found('A/B', [f('a', 'A'), f('b', 'B', 'a'), f('ab', 'A/B')])).toBe('ambiguous');
  });
});

describe('folderTree', () => {
  it('nests folders with their paths and item counts', () => {
    const tree = folderTree(rows.slice(0, 3), new Map([['robots', 2]]));
    expect(tree).toEqual([
      {
        folderId: 'ideas',
        name: 'Ideas',
        path: 'Ideas',
        items: 0,
        folders: [
          {
            folderId: 'robots',
            name: 'Robots',
            path: 'Ideas/Robots',
            items: 2,
            folders: [{ folderId: 'arms', name: 'Arms', path: 'Ideas/Robots/Arms', items: 0, folders: [] }],
          },
        ],
      },
    ]);
  });
  it('shows a folder whose parent is gone at the top, and ends on a cycle', () => {
    expect(folderTree([f('c', 'C', 'gone')], new Map())).toHaveLength(1);
    expect(folderTree([f('a', 'A', 'b'), f('b', 'B', 'a')], new Map())).toEqual([]);
  });
});
