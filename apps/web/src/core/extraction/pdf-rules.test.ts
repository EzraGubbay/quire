import { describe, expect, it } from 'vitest';
import { horizontalRules, RULE_MAX_COUNT, RULE_MAX_HEIGHT } from './pdf-rules';

// Fake operator numbers: the walker only compares them, so any distinct values work.
const OPS = {
  save: 1,
  restore: 2,
  transform: 3,
  setLineWidth: 4,
  paintFormXObjectBegin: 5,
  paintFormXObjectEnd: 6,
  constructPath: 7,
  fill: 20,
  stroke: 21,
};
type Op = [number, unknown];
const run = (list: Op[]) =>
  horizontalRules(
    list.map(([f]) => f),
    list.map(([, a]) => a),
    OPS,
  );
const path = (paint: number, box: number[] | null): Op => [OPS.constructPath, [paint, [null], box]];

describe('horizontalRules', () => {
  it('reads a filled thin rectangle', () => {
    expect(run([path(OPS.fill, [10, 100, 30, 100.5])])).toEqual([{ x0: 10, x1: 30, y0: 100, y1: 100.5 }]);
  });

  it('adds the line width to a stroke and maps it through the transform', () => {
    const rules = run([
      [OPS.save, null],
      [OPS.transform, [2, 0, 0, 2, 5, 7]],
      [OPS.setLineWidth, [0.5]],
      path(OPS.stroke, [10, 20, 30, 20]),
      [OPS.restore, null],
    ]);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ x0: 25, x1: 65 });
    expect(rules[0]?.y0).toBeCloseTo(46.5);
    expect(rules[0]?.y1).toBeCloseTo(47.5);
  });

  it('skips rotated and skewed transforms', () => {
    expect(
      run([
        [OPS.save, null],
        [OPS.transform, [0, 1, -1, 0, 0, 0]],
        path(OPS.fill, [10, 100, 30, 100.5]),
        [OPS.restore, null],
      ]),
    ).toEqual([]);
  });

  it('skips a slightly skewed transform on either axis', () => {
    for (const m of [
      [1, 0.01, 0, 1, 0, 0],
      [1, 0, 0.01, 1, 0, 0],
    ]) {
      expect(run([[OPS.transform, m], path(OPS.fill, [10, 100, 30, 100.5])])).toEqual([]);
    }
  });

  it('keeps a rule exactly at the height limit and skips one just over it, however wide', () => {
    expect(run([path(OPS.fill, [10, 100, 40, 100 + RULE_MAX_HEIGHT])])).toHaveLength(1);
    expect(run([path(OPS.fill, [10, 100, 40, 100 + RULE_MAX_HEIGHT + 0.5])])).toEqual([]);
  });

  it(`stops collecting at ${RULE_MAX_COUNT} rules`, () => {
    const list = Array.from({ length: RULE_MAX_COUNT + 5 }, (_, i) => path(OPS.fill, [10, i, 30, i + 0.5]));
    const rules = run(list);
    expect(rules).toHaveLength(RULE_MAX_COUNT);
    expect(rules[RULE_MAX_COUNT - 1]?.y0).toBe(RULE_MAX_COUNT - 1);
  });

  it('skips tall boxes, short ones and ones that are not wide enough for their height', () => {
    expect(run([path(OPS.fill, [10, 100, 30, 110])])).toEqual([]);
    expect(run([path(OPS.fill, [10, 100, 11, 100.2])])).toEqual([]);
    expect(run([path(OPS.fill, [10, 100, 14, 102])])).toEqual([]);
  });

  it('ignores a path with no paint operator or no bounds', () => {
    expect(run([path(99, [10, 100, 30, 100.5])])).toEqual([]);
    expect(run([path(OPS.fill, null)])).toEqual([]);
  });

  it('pops the transform and line width on restore and at the end of a form', () => {
    const rules = run([
      [OPS.save, null],
      [OPS.transform, [10, 0, 0, 10, 0, 0]],
      [OPS.restore, null],
      path(OPS.fill, [10, 100, 30, 100.5]),
      [
        OPS.paintFormXObjectBegin,
        [
          [1, 0, 0, 1, 100, 0],
          [0, 0, 1, 1],
        ],
      ],
      path(OPS.fill, [0, 0, 20, 0.5]),
      [OPS.paintFormXObjectEnd, null],
      path(OPS.fill, [0, 0, 20, 0.5]),
    ]);
    expect(rules.map((r) => r.x0)).toEqual([10, 100, 0]);
  });
});
