// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { chartexXml, chartXml, diagramData, type TinyDiagramNode } from '@/lib/testing/tiny-pptx';
import {
  chartText,
  clip,
  diagramText,
  MAX_CHART_LABEL_CHARS,
  MAX_CHART_SERIES,
  MAX_DIAGRAM_CHARS,
  MAX_DIAGRAM_DEPTH,
  MAX_DIAGRAM_NODES,
} from './parts';
import { parseXml } from './xml';

const chart = (opts?: Parameters<typeof chartXml>[0]) => chartText(parseXml(chartXml(opts), 'chart'));

describe('clip', () => {
  it('cuts by code points and ends in an ellipsis', () => {
    expect(clip('abc', 3)).toBe('abc');
    expect(clip('abcd', 3)).toBe('abc…');
    expect(clip('\u{1F600}\u{1F600}\u{1F600}', 2)).toBe('\u{1F600}\u{1F600}…');
  });
});

describe('chartText', () => {
  it('C1 reads a rich title and the series names', () => {
    expect(chart({ title: 'Sales', series: ['2023', 'Forecast'] })).toBe(
      '[chart] Sales; series: 2023, Forecast',
    );
  });

  it('C2 reads a title from a cached string reference', () => {
    expect(chart({ titleRef: 'Growth', series: ['A'] })).toBe('[chart] Growth; series: A');
  });

  it('C3 gives the series form without a title, the title form without series, and nothing without both', () => {
    expect(chart({ series: ['A', 'B'] })).toBe('[chart] series: A, B');
    expect(chart({ title: 'Only title' })).toBe('[chart] Only title');
    expect(chart({})).toBe('');
  });

  it('C4 dedupes, caps and clips the labels', () => {
    const many = Array.from({ length: 20 }, (_, i) => `s${i}`);
    expect(chart({ series: ['A', 'A', ...many] }).split(', ')).toHaveLength(MAX_CHART_SERIES);
    const long = chart({ title: 'x'.repeat(1000) });
    expect(Array.from(long).length).toBe('[chart] '.length + MAX_CHART_LABEL_CHARS + 1);
    expect(long.endsWith('…')).toBe(true);
  });

  it('C4b reads an Office 2016 chart title and series', () => {
    const cx = (opts?: Parameters<typeof chartexXml>[0]) => chartText(parseXml(chartexXml(opts), 'chartex'));
    expect(cx({ title: 'Waterfall', series: ['Net'] })).toBe('[chart] Waterfall; series: Net');
    expect(cx({ series: ['Net'] })).toBe('[chart] series: Net');
    expect(cx({})).toBe('');
  });

  it('C5 reads nothing from another root element', () => {
    expect(chartText(parseXml('<p:sld xmlns:p="u"/>', 'x'))).toBe('');
  });
});

const dgm = (nodes: TinyDiagramNode[], opts?: Parameters<typeof diagramData>[1]) =>
  diagramText(parseXml(diagramData(nodes, opts), 'dgm'), () => {});
const n = (id: string, text: string, extra: Partial<TinyDiagramNode> = {}): TinyDiagramNode => ({
  id,
  text,
  ...extra,
});

describe('diagramText', () => {
  it('D1 reads a process as arrows, in srcOrd order, ignoring doc, trans and presOf points', () => {
    const nodes = [n('c', 'C', { ord: 2 }), n('a', 'A', { ord: 0 }), n('b', 'B', { ord: 1 })];
    expect(dgm(nodes, { cat: 'process' })).toBe('[diagram] A \u2192 B \u2192 C');
    expect(dgm(nodes, { loTypeId: 'urn:microsoft.com/office/officeart/2005/8/layout/chevron1' })).toBe(
      '[diagram] A \u2192 B \u2192 C',
    );
  });

  it('D2 nests the children of a process step in brackets', () => {
    const nodes = [n('a', 'A'), n('a1', 'a1', { parent: 'a' }), n('a2', 'a2', { parent: 'a' }), n('b', 'B')];
    expect(dgm(nodes, { cat: 'process' })).toBe('[diagram] A (a1; a2) \u2192 B');
  });

  it('D3 reads a flat list with semicolons', () => {
    expect(dgm([n('a', 'A'), n('b', 'B'), n('c', 'C')], { cat: 'list' })).toBe('[diagram] A; B; C');
  });

  it('D4 reads a hierarchy as an outline', () => {
    const nodes = [n('a', 'A'), n('a1', 'A1', { parent: 'a' }), n('a2', 'A2', { parent: 'a1' }), n('b', 'B')];
    expect(dgm(nodes, { cat: 'hierarchy' })).toBe('[diagram]\n- A\n  - A1\n    - A2\n- B');
  });

  it('D5 terminates on a cycle of parOf edges', () => {
    const nodes = [n('a', 'A', { parent: 'b' }), n('b', 'B', { parent: 'a' })];
    expect(dgm(nodes, { cat: 'hierarchy' })).toBe('');
    const cyc = [n('r', 'R'), n('a', 'A', { parent: 'r' }), n('b', 'B', { parent: 'a' })];
    const xml = diagramData(cyc).replace(
      '<dgm:cxn modelId="presOf1"',
      '<dgm:cxn modelId="loop" srcId="b" destId="a" srcOrd="0" destOrd="0"/><dgm:cxn modelId="presOf1"',
    );
    expect(diagramText(parseXml(xml, 'dgm'), () => {})).toBe('[diagram]\n- R\n  - A\n    - B');
  });

  it('D6 caps the nodes, the depth and the characters', () => {
    const many = Array.from({ length: 150 }, (_, i) => n(`n${i}`, `x${i}`));
    expect(dgm(many).split('; ')).toHaveLength(MAX_DIAGRAM_NODES);
    const deep = Array.from({ length: 10 }, (_, i) => n(`d${i}`, `L${i}`, i ? { parent: `d${i - 1}` } : {}));
    expect(dgm(deep).split('\n')).toHaveLength(1 + MAX_DIAGRAM_DEPTH);
    const long = dgm([n('a', 'y'.repeat(5000))]);
    expect(Array.from(long)).toHaveLength(MAX_DIAGRAM_CHARS + 1);
    expect(long.endsWith('\u2026')).toBe(true);
  });

  it('D7 labels numeric-only nodes and keeps Hebrew nodes in order', () => {
    expect(dgm([n('a', '1'), n('b', '2')], { cat: 'process' })).toBe('[diagram] 1 \u2192 2');
    expect(dgm([n('a', '\u05D0\u05D1\u05D2'), n('b', 'B'), n('c', '\u05D3')], { cat: 'process' })).toBe(
      '[diagram] \u05D0\u05D1\u05D2 \u2192 B \u2192 \u05D3',
    );
  });

  it('D8 skips empty nodes and lifts their children, and reads nothing from another root', () => {
    const nodes = [n('a', 'A'), n('e', ' ', { parent: 'a' }), n('k', 'K', { parent: 'e' })];
    expect(dgm(nodes, { cat: 'process' })).toBe('[diagram] A (K)');
    expect(diagramText(parseXml('<p:sld xmlns:p="u"/>', 'x'), () => {})).toBe('');
    expect(dgm([])).toBe('');
  });

  it('D9 survives a long chain of empty nodes without recursing deep', () => {
    for (const len of [5000, 15000]) {
      const chain = Array.from({ length: len }, (_, i) => n(`e${i}`, ' ', i ? { parent: `e${i - 1}` } : {}));
      // One call per length: the 15000-node chain is slow to build and parse, not to walk.
      expect(dgm(chain)).toBe('');
    }
  }, 30_000);
});
