// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { escapeXml } from '@/lib/testing/tiny-pptx';
import { linearizeOmml, MAX_OMML_CHARS, type OmmlOptions } from './omml';
import { parseXml, type XNode } from './xml';

const NS_M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const NS =
  `xmlns:m="${NS_M}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"';
const lin = (xml: string, opts?: OmmlOptions): string =>
  linearizeOmml(parseXml(`<m:oMath ${NS}>${xml}</m:oMath>`, 'ppt/slides/slide1.xml'), opts);

type Part = string | string[];
const r = (t: string): string => `<m:r><m:t xml:space="preserve">${escapeXml(t)}</m:t></m:r>`;
const B = (p: Part): string => (Array.isArray(p) ? p.map(B).join('') : p.startsWith('<') ? p : r(p));
const e = (p: Part): string => `<m:e>${B(p)}</m:e>`;
const f = (num: Part, den: Part, type?: string): string =>
  `<m:f>${type ? `<m:fPr><m:type m:val="${type}"/></m:fPr>` : ''}<m:num>${B(num)}</m:num><m:den>${B(den)}</m:den></m:f>`;
const chr = (tag: string, v: string | undefined): string =>
  v === undefined ? '' : `<m:${tag} m:val="${v}"/>`;
const d = (es: Part[], o: { beg?: string; end?: string; sep?: string } = {}): string =>
  `<m:d><m:dPr>${chr('begChr', o.beg)}${chr('sepChr', o.sep)}${chr('endChr', o.end)}</m:dPr>${es.map(e).join('')}</m:d>`;
const sup = (base: Part, s: Part): string => `<m:sSup><m:e>${B(base)}</m:e><m:sup>${B(s)}</m:sup></m:sSup>`;
const sub = (base: Part, s: Part): string => `<m:sSub><m:e>${B(base)}</m:e><m:sub>${B(s)}</m:sub></m:sSub>`;
const subSup = (base: Part, s: Part, p: Part): string =>
  `<m:sSubSup><m:e>${B(base)}</m:e><m:sub>${B(s)}</m:sub><m:sup>${B(p)}</m:sup></m:sSubSup>`;
const rad = (x: Part, deg?: Part): string =>
  `<m:rad>${deg === undefined ? '' : `<m:deg>${B(deg)}</m:deg>`}${e(x)}</m:rad>`;
const nary = (c?: string, s?: Part, p?: Part, body?: Part): string =>
  `<m:nary><m:naryPr>${chr('chr', c)}</m:naryPr>${s === undefined ? '' : `<m:sub>${B(s)}</m:sub>`}${p === undefined ? '' : `<m:sup>${B(p)}</m:sup>`}${body === undefined ? '' : e(body)}</m:nary>`;
const func = (name: Part, arg: Part): string => `<m:func><m:fName>${B(name)}</m:fName>${e(arg)}</m:func>`;
const acc = (base: Part, c?: string): string =>
  `<m:acc><m:accPr>${chr('chr', c)}</m:accPr>${e(base)}</m:acc>`;
const bar = (base: Part, pos?: string): string =>
  `<m:bar><m:barPr>${chr('pos', pos)}</m:barPr>${e(base)}</m:bar>`;
const limLow = (base: Part, lim: Part): string => `<m:limLow>${e(base)}<m:lim>${B(lim)}</m:lim></m:limLow>`;
const limUpp = (base: Part, lim: Part): string => `<m:limUpp>${e(base)}<m:lim>${B(lim)}</m:lim></m:limUpp>`;
const mat = (rows: string[][]): string =>
  `<m:m>${rows.map((row) => `<m:mr>${row.map(e).join('')}</m:mr>`).join('')}</m:m>`;
const eqArr = (rows: string[]): string => `<m:eqArr>${rows.map(e).join('')}</m:eqArr>`;
const leaf = (t: string): XNode => ({
  name: 'm:r',
  attrs: {},
  children: [{ name: 'm:t', attrs: {}, children: [{ name: '#text', attrs: {}, children: [], text: t }] }],
});

describe('OMML linearizer: runs, fractions, delimiters, scripts', () => {
  it.each([
    ['O1 keeps operators verbatim', r('a*b ≤ c×d'), 'a*b ≤ c×d'],
    ['O1 joins split runs', r('x') + r('+') + r('y'), 'x+y'],
    ['O1 keeps the asterisk operator', r('∗'), '∗'],
    ['O2 glitch 1: O(n·(N+M))', r('O') + d([[r('n·'), d(['N+M'])]]), 'O(n·(N+M))'],
    [
      'O3 glitch 1 in math italic',
      r('\u{1D442}') + d([[r('\u{1D45B}⋅'), d(['\u{1D441}+\u{1D440}'])]]),
      'O(n⋅(N+M))',
    ],
    [
      'O4 glitch 2 spaced',
      [f('n', '2'), r(' + '), f('n', '4'), r(' + '), f('n', '8')].join(''),
      'n/2 + n/4 + n/8',
    ],
    ['O4 glitch 2 unspaced', [f('n', '2'), r('+'), f('n', '4'), r('+'), f('n', '8')].join(''), 'n/2+n/4+n/8'],
    ['O5 compound slots', f('a+b', 'c+d'), '(a+b)/(c+d)'],
    ['O5 nested denominator', f('1', f('1', 'x')), '1/(1/x)'],
    ['O5 nested numerator', f(f('a', 'b'), 'c'), '(a/b)/c'],
    ['O5 decimal', f('10', '2.5'), '10/2.5'],
    ['O5 signed numerator', f('−1', 'n'), '(−1)/n'],
    ['O5 linear type', f('a', 'b', 'lin'), 'a/b'],
    ['O5 skewed type', f('a', 'b', 'skw'), 'a/b'],
    ['O5 no bar', f('n', 'k', 'noBar'), 'n atop k'],
    ['O6 fraction before a letter', f('1', '2') + r('m') + sup('v', '2'), '(1/2)mv^2'],
    ['O6 fraction after a digit', r('2') + f('n', '2'), '2(n/2)'],
    ['O6 script then letter', sup('x', '2') + r('y'), 'x^2 y'],
    ['O6 two subscripts', sub('x', 'i') + sub('y', 'j'), 'x_i y_j'],
    ['O6 radical then letter', rad('2') + r('x'), '√2 x'],
    ['O7 default delimiters', d(['x']), '(x)'],
    ['O7 half-open interval', d(['0, 1'], { beg: '[', end: ')' }), '[0, 1)'],
    ['O7 bars', d(['x'], { beg: '|', end: '|' }), '|x|'],
    ['O7 ceiling', d([f('n', '2')], { beg: '⌈', end: '⌉' }), '⌈n/2⌉'],
    ['O7 braces', d(['1, 2, 3'], { beg: '{', end: '}' }), '{1, 2, 3}'],
    ['O7 empty opening', d(['x'], { beg: '', end: '|' }), 'x|'],
    ['O7 empty closing', d(['x'], { beg: '{', end: '' }), '{x'],
    ['O7 default separator', d(['a', 'b']), '(a|b)'],
    ['O7 custom separator', d(['a', 'b'], { sep: ',' }), '(a,b)'],
    ['O7 character without a value', `<m:d><m:dPr><m:begChr/></m:dPr>${e('x')}</m:d>`, '(x)'],
    ['O7 nested', d([d(['a'])]), '((a))'],
    ['O7b square', sup('x', '2'), 'x^2'],
    ['O7b compound exponent', sup('x', 'n+1'), 'x^(n+1)'],
    ['O7b subscript', sub('x', 'i'), 'x_i'],
    ['O7b both scripts', subSup('x', 'i', '2'), 'x_i^2'],
    ['O7b grouped base', sup(d(['a+b']), '2'), '(a+b)^2'],
    ['O7b fraction base', sup(f('a', 'b'), '2'), '(a/b)^2'],
    ['O7b word base', sup('sin', '2'), 'sin^2'],
    ['O7b symbol exponent', sup('x', '*'), 'x^*'],
    ['O7b signed exponent', sup('x', '−1'), 'x^(−1)'],
    ['O7b nested exponent', sup('e', sup('x', '2')), 'e^(x^2)'],
    ['O7b empty script', `<m:sSup>${e('x')}<m:sup/></m:sSup>`, 'x'],
    [
      'O7b prescripts',
      `<m:sPre><m:sub>${r('6')}</m:sub><m:sup>${r('14')}</m:sup>${e('C')}</m:sPre>`,
      '_(6)^(14)C',
    ],
  ])('%s', (_name, xml, want) => {
    expect(lin(xml)).toBe(want);
  });
});

describe('OMML linearizer: radicals, operators, functions, accents, limits, matrices', () => {
  it.each([
    ['O8 square root', rad('x'), '√x'],
    ['O8 compound radicand', rad('x+1'), '√(x+1)'],
    ['O8 cube root', rad('x', '3'), '∛x'],
    ['O8 fourth root', rad('a+b', '4'), '∜(a+b)'],
    ['O8 nth root', rad('x', 'n'), '√[n](x)'],
    [
      'O8 hidden degree',
      `<m:rad><m:radPr><m:degHide/></m:radPr><m:deg>${r('3')}</m:deg>${e('x')}</m:rad>`,
      '√x',
    ],
    ['O8 empty degree', `<m:rad><m:deg/>${e('x')}</m:rad>`, '√x'],
    ['O8 fraction radicand', rad(f('a', 'b')), '√(a/b)'],
    ['O9 sum', nary('∑', 'i=1', 'n', sub('x', 'i')), '∑_(i=1)^n x_i'],
    ['O9 default integral', nary(undefined, '0', '1', [r('f'), d(['x']), r('dx')]), '∫_0^1 f(x)dx'],
    ['O9 product', nary('∏', 'k=1', 'n', 'k'), '∏_(k=1)^n k'],
    [
      'O9 hidden limits',
      `<m:nary><m:naryPr><m:chr m:val="∑"/><m:subHide/><m:supHide/></m:naryPr><m:sub>${r('i=1')}</m:sub><m:sup>${r('n')}</m:sup>${e(sub('x', 'i'))}</m:nary>`,
      '∑ x_i',
    ],
    [
      'O9 explicitly shown limit',
      `<m:nary><m:naryPr><m:chr m:val="∑"/><m:subHide/><m:supHide m:val="0"/></m:naryPr><m:sub>${r('i=1')}</m:sub><m:sup>${r('n')}</m:sup>${e(sub('x', 'i'))}</m:nary>`,
      '∑^n x_i',
    ],
    ['O9 no body', nary('∑', 'i'), '∑_i'],
    ['O10 log', func('log', 'n'), 'log n'],
    ['O10 sin', func('sin', 'x'), 'sin x'],
    ['O10 bracketed argument', func('log', d(['n+1'])), 'log(n+1)'],
    ['O10 compound argument', func('sin', f('x', '2')), 'sin(x/2)'],
    ['O10 limit', func(limLow('lim', 'n→∞'), sub('a', 'n')), 'lim_(n→∞) a_n'],
    ['O10 power of a function', func(sup('sin', '2'), 'x'), 'sin^2 x'],
    ['O10 max over a set', func(limLow('max', 'x∈S'), [r('f'), d(['x'])]), 'max_(x∈S) f(x)'],
    ['O11 default accent', acc('x'), 'x\u0302'],
    ['O11 vector on one symbol', acc('v', '\u20D7'), 'v\u20D7'],
    ['O11 tilde on a word', acc('ab', '\u0303'), 'tilde(ab)'],
    ['O11 vector on a word', acc('AB', '\u20D7'), 'vec(AB)'],
    ['O11 overbar', bar('x', 'top'), 'x\u0304'],
    ['O11 overline', bar('a+b', 'top'), 'overline(a+b)'],
    ['O11 default underbar', bar('x'), 'x\u0332'],
    ['O11 underline', bar('a+b'), 'underline(a+b)'],
    ['O12 box', `<m:box>${e('y')}</m:box>`, 'y'],
    ['O12 border box', `<m:borderBox>${e('y')}</m:borderBox>`, 'y'],
    ['O12 phantom', `<m:phant>${e('y')}</m:phant>`, 'y'],
    ['O12 hidden phantom', `<m:phant><m:phantPr><m:show m:val="0"/></m:phantPr>${e('y')}</m:phant>`, ''],
    [
      'O12 group character under a limit',
      limLow(`<m:groupChr>${e('a+⋯+a')}</m:groupChr>`, 'n times'),
      '(a+⋯+a)_(n times)',
    ],
    [
      'O12 empty group character',
      '<m:groupChr><m:groupChrPr><m:chr m:val="→"/></m:groupChrPr><m:e/></m:groupChr>',
      '→',
    ],
    ['O12 upper limit', limUpp('X', 'def'), 'X^(def)'],
    [
      'O13 matrix',
      mat([
        ['a', 'b'],
        ['c', 'd'],
      ]),
      '[a, b; c, d]',
    ],
    [
      'O13 matrix in parentheses',
      d([
        mat([
          ['a', 'b'],
          ['c', 'd'],
        ]),
      ]),
      '(a, b; c, d)',
    ],
    [
      'O13 matrix in bars',
      d(
        [
          mat([
            ['a', 'b'],
            ['c', 'd'],
          ]),
        ],
        { beg: '|', end: '|' },
      ),
      '|a, b; c, d|',
    ],
    ['O13 ragged matrix', mat([['a', ''], ['c']]), '[a, ; c]'],
    ['O14 equation array', eqArr(['x=1', 'y=2']), 'x=1\ny=2'],
    ['O14 piecewise', d([eqArr(['x, x≥0', '−x, x<0'])], { beg: '{', end: '' }), '{x, x≥0\n−x, x<0'],
  ])('%s', (_name, xml, want) => {
    expect(lin(xml)).toBe(want);
  });
});

describe('OMML linearizer: structure, noise, caps', () => {
  it('O15 joins the equations of a paragraph with newlines', () => {
    const two = `<m:oMathPara><m:oMath>${r('a')}</m:oMath><m:oMath>${r('b')}</m:oMath></m:oMathPara>`;
    expect(lin(two)).toBe('a\nb');
    expect(lin(`<a14:m>${two}</a14:m>`)).toBe('a\nb');
    expect(
      lin(two.replace('<m:oMathPara>', '<m:oMathPara><m:oMathParaPr><m:jc m:val="center"/></m:oMathParaPr>')),
    ).toBe('a\nb');
  });

  it('O16 ignores property noise, whitespace between elements and reads CDATA', () => {
    const clean = f('n', '2') + r('a<b');
    const noisy = `
      <m:f>
        <m:fPr><m:ctrlPr><a:rPr lang="en-US"><a:latin typeface="Cambria Math"/></a:rPr></m:ctrlPr></m:fPr>
        <m:num>
          <m:r><m:rPr><m:sty m:val="p"/></m:rPr><a:rPr lang="en-US"/><m:t>n</m:t></m:r>
        </m:num>
        <m:den><m:r><m:t>2</m:t></m:r></m:den>
      </m:f>
      <m:r><m:t>a<![CDATA[<]]>b</m:t></m:r>`;
    expect(lin(noisy)).toBe(lin(clean));
    expect(lin(noisy)).toBe('(n/2)a<b');
  });

  it('O17 keeps the text of unknown elements', () => {
    expect(lin(`<m:foo>${r('q')}</m:foo>`)).toBe('q');
    expect(lin('<x:bar/>')).toBe('');
  });

  it('O18 never reads both alternate-content branches', () => {
    const alt = `<mc:AlternateContent><mc:Choice Requires="a14">${r('C')}</mc:Choice><mc:Fallback>${r('F')}</mc:Fallback></mc:AlternateContent>`;
    expect(lin(alt)).toBe('F');
    const choice = (a: XNode): XNode[] => a.children.find((c) => c.name === 'mc:Choice')?.children ?? [];
    expect(lin(alt, { mcBranch: choice })).toBe('C');
  });

  it('O19 keeps Hebrew in logical order', () => {
    expect(lin(f(r('מספר צעדים'), 'n'))).toBe('(מספר צעדים)/n');
    expect(lin(d([r('אם x>0')]))).toBe('(אם x>0)');
    expect(lin(r('גודל ') + sub('n', 'i'))).toBe('גודל n_i');
  });

  it.each([
    ['empty equation', '<m:oMath/>', ''],
    ['fraction with only a numerator', '<m:f><m:num><m:r><m:t>n</m:t></m:r></m:num></m:f>', 'n/()'],
    ['fraction with empty slots', '<m:f><m:num/><m:den/></m:f>', ''],
    ['delimiter without content', '<m:d/>', '()'],
    ['empty radical', '<m:rad/>', '√()'],
    ['script without a base', `<m:sSup><m:sup>${r('2')}</m:sup></m:sSup>`, '^2'],
    ['bare n-ary operator', '<m:nary/>', '∫'],
    ['run without text', '<m:r/>', ''],
  ])('O20 never throws on %s', (_name, xml, want) => {
    expect(lin(xml)).toBe(want);
  });

  it('O21 depth: parsed nesting is exact, hostile nesting is flattened', () => {
    const nested = `${'<m:d><m:e>'.repeat(20)}${r('x')}${'</m:e></m:d>'.repeat(20)}`;
    expect(lin(nested)).toBe(`${'('.repeat(20)}x${')'.repeat(20)}`);
    let node: XNode = leaf('x');
    for (let i = 0; i < 5000; i++) {
      node = { name: 'm:d', attrs: {}, children: [{ name: 'm:e', attrs: {}, children: [node] }] };
    }
    const out = linearizeOmml({ name: 'm:oMath', attrs: {}, children: [node] });
    expect(out).toContain('x');
    expect(out.startsWith('('.repeat(30))).toBe(true);
    expect(out.endsWith(')'.repeat(30))).toBe(true);
    expect(out.length).toBeLessThanOrEqual(MAX_OMML_CHARS + 1);
  });

  it('O22 length: long text and many siblings are cut with an ellipsis', () => {
    const long = lin(r('x'.repeat(5000)));
    expect(long).toHaveLength(MAX_OMML_CHARS + 1);
    expect(long.endsWith('…')).toBe(true);
    const root: XNode = {
      name: 'm:oMath',
      attrs: {},
      children: Array.from({ length: 20000 }, () => leaf('y')),
    };
    const t0 = performance.now();
    const many = linearizeOmml(root);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(many).toHaveLength(MAX_OMML_CHARS + 1);
    expect(many.endsWith('…')).toBe(true);
  });

  it('O23 collapses whitespace and drops blank lines', () => {
    expect(lin(r('a   +\t b'))).toBe('a + b');
    expect(lin(r('  x  '))).toBe('x');
    expect(
      lin(`<m:oMathPara><m:oMath>${r('a')}</m:oMath><m:oMath/><m:oMath>${r('b')}</m:oMath></m:oMathPara>`),
    ).toBe('a\nb');
  });

  it('O24 folds presentational math alphanumerics and keeps meaningful ones', () => {
    expect(lin(r('\u{1D431} ℎ \u{1D6FC} \u{1D715} \u{1D7D0} \u{1D6A1}'))).toBe('x h α ∂ 2 x');
    expect(lin(r('\u{1D4AA} \u{1D53C} ℝ x²'))).toBe('\u{1D4AA} \u{1D53C} ℝ x²');
  });
});
