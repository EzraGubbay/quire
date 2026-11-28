// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { chartexXml, chartXml } from '@/lib/testing/tiny-pptx';
import { chartText, clip, MAX_CHART_LABEL_CHARS, MAX_CHART_SERIES } from './parts';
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
