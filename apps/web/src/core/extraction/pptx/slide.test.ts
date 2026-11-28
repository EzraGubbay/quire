// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  br,
  chartexXml,
  chartFrame,
  chartXml,
  diagramData,
  diagramFrame,
  fld,
  graphicFrame,
  group,
  EMU_PER_INCH as IN,
  math,
  notesXml,
  para,
  pic,
  run,
  sp,
  type TinyBox,
  type TinyPptxOptions,
  table,
  tinyPptx,
} from '@/lib/testing/tiny-pptx';
import { PptxError } from './errors';
import { MAX_NOTES_CHARS } from './parts';
import { openPptx, type PptxPackage, type SlideRef } from './presentation';
import { MAX_AUX_PART_BYTES, noFlags, readAux, readSlide } from './slide';

const bx = (x: number, y: number, cx = IN, cy = IN / 2): TinyBox => ({ x, y, cx, cy });
const read = (shapes: string[], opts?: TinyPptxOptions) => {
  const pkg = openPptx(tinyPptx([{ shapes }], opts));
  return readSlide(pkg, pkg.slides[0] as SlideRef);
};
const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const rawSlide = (inner: string, attrs = ''): string =>
  `<p:sld ${NS}${attrs}><p:cSld><p:spTree>${inner}</p:spTree></p:cSld></p:sld>`;
const layoutXml = (shapes: string[]): string =>
  `<p:sldLayout ${NS}><p:cSld><p:spTree>${shapes.join('')}</p:spTree></p:cSld></p:sldLayout>`;
const errOf = (fn: () => unknown): PptxError => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PptxError);
    return e as PptxError;
  }
  throw new Error('expected a PptxError');
};
const tc = (paras: string[], attrs = ''): string =>
  `<a:tc${attrs}><a:txBody><a:bodyPr/><a:lstStyle/>${paras.map((p) => para(p)).join('')}</a:txBody></a:tc>`;
const tr = (cells: string[]): string => `<a:tr h="370840">${cells.join('')}</a:tr>`;
const tableFrame = (rows: string[], b: TinyBox): string =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="T"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
  `<p:xfrm><a:off x="${b.x}" y="${b.y}"/><a:ext cx="${b.cx}" cy="${b.cy}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid/>${rows.join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;

describe('paragraph text', () => {
  it('S1 keeps mixed Hebrew and English runs in logical order', () => {
    const r = read([
      sp([para([run('האלגוריתם '), run('PageRank'), run(' רץ בזמן '), run('O(n)')], { rtl: true })], {
        box: bx(0, 0),
      }),
    ]);
    expect(r.text).toBe('האלגוריתם PageRank רץ בזמן O(n)');
  });

  it('S2a normalises C1 controls and Unicode line separators', () => {
    const t = 'a\u2028b\u2029c\u0085d\u0090e';
    expect(read([sp([para(t)], { box: bx(0, 0) })]).text).toBe('a\nb\nc\nde');
    const rows = [tr([tc([t])])];
    expect(read([tableFrame(rows, bx(0, 0))]).text).toBe('a b c de');
  });

  it('S2 joins split runs without separators', () => {
    expect(read([sp([para([run('1'), run('0')])], { box: bx(0, 0) })]).text).toBe('10');
  });

  it('S3 rejoins a word split across runs and keeps a space run', () => {
    expect(read([sp([para([run('Pa'), run('geRank')])], { box: bx(0, 0) })]).text).toBe('PageRank');
    expect(read([sp([para([run('hello'), run(' '), run('world')])], { box: bx(0, 0) })]).text).toBe(
      'hello world',
    );
  });

  it('S4 keeps a syntax-coloured code line verbatim', () => {
    const line = 'void PageRank(Graph* g, int n, float* rank)';
    const runs = (line.match(/.{1,4}/g) ?? []).map((t) => run(t));
    expect(runs.length).toBeGreaterThanOrEqual(10);
    expect(read([sp([para(runs)], { box: bx(0, 0) })]).text).toBe(line);
  });

  it('S5 keeps code lines and their indentation', () => {
    const r = read([sp([para('int *p;'), para('char c;'), para('    return 0;')], { box: bx(0, 0) })]);
    expect(r.text).toBe('int *p;\nchar c;\n    return 0;');
  });

  it('S6 turns a:br, vertical tab and CRLF into newlines', () => {
    expect(read([sp([para([run('a'), br(), run('b')])], { box: bx(0, 0) })]).text).toBe('a\nb');
    expect(read([sp([para([run('a\u000Bb')])], { box: bx(0, 0) })]).text).toBe('a\nb');
    const crlf = read([sp([para([run('a\r\nb')])], { box: bx(0, 0) })]).text;
    expect(crlf).toBe('a\nb');
    expect(crlf).not.toContain('\r');
  });

  it('S7 drops the slide-number field but keeps other fields', () => {
    expect(read([sp([para([run('Page '), fld('slidenum', '7'), run('end')])], { box: bx(0, 0) })]).text).toBe(
      'Page end',
    );
    expect(read([sp([para([fld('datetime1', '1/1/2026')])], { box: bx(0, 0) })]).text).toBe('1/1/2026');
  });

  it('S8 skips slide number, footer and date placeholders', () => {
    const r = read([
      sp([para('N')], { ph: { type: 'sldNum', idx: 4 } }),
      sp([para('F')], { ph: { type: 'ftr', idx: 3 } }),
      sp([para('D')], { ph: { type: 'dt', idx: 2 } }),
      sp([para('Body text')], { box: bx(0, 0) }),
    ]);
    expect(r.text).toBe('Body text');
  });

  it('S9 ignores hidden shapes, text and pictures', () => {
    const r = read([
      sp([para('secret')], { box: bx(0, 0), hidden: true }),
      pic(bx(0, 0, 4 * IN, 3 * IN)).replace('name="Picture"', 'name="Picture" hidden="1"'),
      sp([para('shown')], { box: bx(0, IN) }),
    ]);
    expect(r.text).toBe('shown');
    expect(r.flags.picture).toBe(false);
  });

  it('S10 linearizes an equation in place and flags it', () => {
    const r = read([sp([para([run('T = '), math('FALLBACK'), run('.')])], { box: bx(0, 0) })]);
    expect(r.text).toBe('T = x.');
    expect(r.flags.math).toBe(true);
    expect(r.text).not.toContain('FALLBACK');
  });

  it('S11 strips bidi controls and the BOM, keeps ZWJ', () => {
    expect(read([sp([para([run('a\u200Fb\uFEFFc\u202Bd\u202C')])], { box: bx(0, 0) })]).text).toBe('abcd');
    expect(read([sp([para([run('x\u200Dy')])], { box: bx(0, 0) })]).text).toBe('x\u200Dy');
  });

  it('S12 keeps markup characters and joins CDATA parts', () => {
    expect(read([sp([para([run('a < b && c')])], { box: bx(0, 0) })]).text).toBe('a < b && c');
    const cdata = '<a:p><a:r><a:t>x<![CDATA[<y]]>z</a:t></a:r></a:p>';
    expect(read([sp([cdata], { box: bx(0, 0) })]).text).toBe('x<yz');
  });

  it('S13 flags figure-sized pictures on the slide, not in the layout', () => {
    expect(read([pic(bx(0, 0, 4 * IN, 3 * IN))]).flags.picture).toBe(true);
    const r = read([sp([para('t')], { box: bx(0, 0) })], {
      layout: layoutXml([pic(bx(0, 0, 4 * IN, 3 * IN))]),
    });
    expect(r.flags.picture).toBe(false);
  });

  it('S13a ignores icons, logos and thin banners but flags real pictures', () => {
    expect(read([pic(bx(0, 0))]).flags.picture).toBe(false); // 1" x 0.5" icon
    expect(read([pic(bx(0, 0, 12192000, 0.3 * IN))]).flags.picture).toBe(false); // full-width banner
    expect(read([pic(bx(0, 0, 2.2 * IN, 3 * IN))]).flags.picture).toBe(true);
  });

  it('S13b sizes a placeholder picture from its layout box, and counts an unknown size', () => {
    expect(read([pic(undefined, { ph: { idx: 1 } })]).flags.picture).toBe(true); // body box is large
    const small = layoutXml([sp([para('x')], { ph: { idx: 1 }, box: bx(0, 0) })]);
    expect(read([pic(undefined, { ph: { idx: 1 } })], { layout: small }).flags.picture).toBe(false);
    expect(read([pic()]).flags.picture).toBe(true);
  });

  it('S13c maps a picture through its group transform', () => {
    const g = (child: string) =>
      group([child], { off: [0, 0], ext: [4 * IN, 2 * IN], chOff: [0, 0], chExt: [IN, 0.5 * IN] });
    expect(read([g(pic(bx(0, 0)))]).flags.picture).toBe(true); // 1" x 0.5" scaled 4x
    expect(read([pic(bx(0, 0))]).flags.picture).toBe(false);
  });

  it('S14 gives empty text for a hidden slide without parsing it', () => {
    const xml = `<p:sld ${NS} show="0"><<<not xml`;
    const pkg = openPptx(tinyPptx([{ xml }]));
    const ref = pkg.slides[0] as SlideRef;
    expect(ref.hidden).toBe(true);
    expect(readSlide(pkg, ref)).toEqual({ text: '', flags: noFlags() });
  });

  it('S33 appends speaker notes last, skipping the slide image and number placeholders', () => {
    const pkg = openPptx(
      tinyPptx([
        {
          shapes: [
            sp([para('Title')], { ph: { type: 'title' }, box: bx(0, 0) }),
            sp([para('Body')], { box: bx(0, IN) }),
          ],
          notes: ['Say hello', '\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD'],
        },
      ]),
    );
    const r = readSlide(pkg, pkg.slides[0] as SlideRef);
    expect(r.text).toBe(
      'Title\n\nBody\n\nNotes: Say hello\n\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD',
    );
    expect(r.title).toBe('Title');
    expect(r.text).not.toContain('Slide image text');
    expect(r.text).not.toContain('7');
  });

  it('S33a leaves the math flag alone for notes, and emits no block for empty notes', () => {
    const withMath = tinyPptx([{ shapes: [], notes: ['x'] }], {
      extra: {
        'ppt/notesSlides/notesSlide1.xml': notesXml(['x']).replace(
          '<a:r><a:rPr lang="en-US"/><a:t>x</a:t></a:r>',
          math(),
        ),
      },
    });
    const pkg = openPptx(withMath);
    const r = readSlide(pkg, pkg.slides[0] as SlideRef);
    expect(r.flags.math).toBe(false);
    const empty = openPptx(tinyPptx([{ shapes: [sp([para('A')], { box: bx(0, 0) })], notes: ['', ' '] }]));
    expect(readSlide(empty, empty.slides[0] as SlideRef).text).toBe('A');
  });

  it('S33b caps long notes and gives a notes-only slide just the notes block', () => {
    const pkg = openPptx(tinyPptx([{ shapes: [], notes: ['n'.repeat(5000)] }]));
    const { text } = readSlide(pkg, pkg.slides[0] as SlideRef);
    expect(text.startsWith('Notes: nnn')).toBe(true);
    expect(Array.from(text)).toHaveLength('Notes: '.length + MAX_NOTES_CHARS + 1);
    expect(text.endsWith('\u2026')).toBe(true);
  });

  it('S33c ignores a notes relationship of another type, and a corrupt notes part never fails the slide', () => {
    const rels = [{ id: 'rIdN', type: 'image', target: '../notesSlides/notesSlide1.xml' }];
    const a = openPptx(
      tinyPptx([{ shapes: [sp([para('A')], { box: bx(0, 0) })], rels }], {
        extra: { 'ppt/notesSlides/notesSlide1.xml': notesXml(['hidden by type']) },
      }),
    );
    expect(readSlide(a, a.slides[0] as SlideRef).text).toBe('A');
    const b = openPptx(
      tinyPptx([{ shapes: [sp([para('A')], { box: bx(0, 0) })], notes: ['x'] }], {
        extra: { 'ppt/notesSlides/notesSlide1.xml': '<p:notes><oops></p:notes>' },
      }),
    );
    expect(readSlide(b, b.slides[0] as SlideRef).text).toBe('A');
  });

  it('S33d does not read the notes of a hidden slide', () => {
    const pkg = openPptx(tinyPptx([{ shapes: [], show: false, notes: ['secret'] }]));
    const ref = pkg.slides[0] as SlideRef;
    expect(ref.hidden).toBe(true);
    expect(readSlide(pkg, ref)).toEqual({ text: '', flags: noFlags() });
  });

  it('S32 uses a single-line title and keeps the break in the text', () => {
    const r = read([
      sp([para([run('Intro'), br(), run('Part 2')])], { ph: { type: 'title' }, box: bx(0, 0) }),
    ]);
    expect(r.title).toBe('Intro Part 2');
    expect(r.text.startsWith('Intro\nPart 2')).toBe(true);
  });
});

describe('reading order', () => {
  it('S15 puts the title first even when it sits lower', () => {
    const r = read([
      sp([para('Body')], { box: bx(0, IN) }),
      sp([para('Title')], { ph: { type: 'title' }, box: bx(0, 3 * IN) }),
    ]);
    expect(r.text).toBe('Title\n\nBody');
    expect(r.title).toBe('Title');
  });

  it('S16 treats boxes with nearly equal tops as one row, left first', () => {
    const r = read([
      sp([para('R')], { box: bx(6 * IN, IN) }),
      sp([para('L')], { box: bx(IN, IN + Math.round(0.02 * 6858000)) }),
    ]);
    expect(r.text).toBe('L\n\nR');
  });

  it('S17 puts a clearly higher box first even when it is on the right', () => {
    const r = read([
      sp([para('lower left')], { box: bx(IN, IN + Math.round(0.04 * 6858000)) }),
      sp([para('upper right')], { box: bx(6 * IN, IN) }),
    ]);
    expect(r.text).toBe('upper right\n\nlower left');
  });

  it('S18 orders RTL rows right to left and LTR rows left to right', () => {
    const he = (t: string, x: number, rtl: boolean) => sp([para(t, { rtl })], { box: bx(x, IN) });
    expect(read([he('שמאל', IN, true), he('ימין', 6 * IN, true)]).text).toBe('ימין\n\nשמאל');
    expect(read([he('שמאל', IN, false), he('ימין', 6 * IN, false)]).text).toBe('ימין\n\nשמאל');
    const mixed = read([he('שמאל', IN, false), sp([para('right')], { box: bx(6 * IN, IN) })]);
    expect(mixed.text).toBe('שמאל\n\nright');
  });

  it('S19 gives a box-less placeholder its layout position', () => {
    const r = read([
      sp([para('body')], { ph: { idx: 1 } }),
      sp([para('top')], { box: bx(IN, IN / 2) }),
      sp([para('bottom')], { box: bx(IN, 6.5 * IN) }),
    ]);
    expect(r.text).toBe('top\n\nbody\n\nbottom');
    expect(r.text).not.toContain('Placeholder text');
  });

  it('S19b falls back to the master box when the layout placeholder has none', () => {
    const layout = layoutXml([sp([para('Layout text')], { ph: { idx: 1 } })]);
    const r = read(
      [
        sp([para('body')], { ph: { idx: 1 } }),
        sp([para('top')], { box: bx(IN, IN / 2) }),
        sp([para('bottom')], { box: bx(IN, 6.5 * IN) }),
      ],
      { layout },
    );
    expect(r.text).toBe('top\n\nbody\n\nbottom');
    expect(r.text).not.toContain('Layout text');
  });

  it('S20 places a group by its own offset', () => {
    const g = group([sp([para('in group')], { box: { x: 0, y: 0, cx: IN, cy: IN / 2 } })], {
      off: [0, 5 * IN],
      ext: [2 * IN, IN],
      chOff: [0, 0],
      chExt: [2 * IN, IN],
    });
    expect(read([g, sp([para('free')], { box: bx(0, 3 * IN) })]).text).toBe('free\n\nin group');
  });

  it('S21 scales child coordinates by the group extent ratio', () => {
    const g = group([sp([para('R')], { box: bx(2 * IN, 0) }), sp([para('L')], { box: bx(0, IN / 2) })], {
      off: [0, 0],
      ext: [IN, IN],
      chOff: [0, 0],
      chExt: [4 * IN, 4 * IN],
    });
    expect(read([g]).text).toBe('L\nR');
  });

  it('S22 composes the scale of nested groups', () => {
    const dims = {
      off: [0, 0] as [number, number],
      ext: [5 * IN, 3 * IN] as [number, number],
      chOff: [0, 0] as [number, number],
      chExt: [10 * IN, 6 * IN] as [number, number],
    };
    const inner = group(
      [sp([para('A')], { box: bx(4 * IN, 0) }), sp([para('B')], { box: bx(0, 0.8 * IN) })],
      dims,
    );
    expect(read([group([inner], dims)]).text).toBe('B\nA');
  });
});

describe('direction', () => {
  const eq = () => math('x');
  const heb = (t: string) => run(t, { lang: 'he-IL' });
  const rowOf = (a: string[], b: string[]) =>
    read([sp([para(a)], { box: bx(0, 0) }), sp([para(b)], { box: bx(3 * IN, 0) })]).text;

  it('orders a row of Hebrew boxes right to left even when each starts with an equation', () => {
    expect(rowOf([eq(), heb(' ראשון')], [eq(), heb(' שני')])).toBe('x שני\n\nx ראשון');
  });

  it('takes the direction from the first letters after an equation-only paragraph', () => {
    const r = read([
      sp([para([eq()]), para([heb('ראשון')])], { box: bx(0, 0) }),
      sp([para([eq()]), para([heb('שני')])], { box: bx(3 * IN, 0) }),
    ]);
    expect(r.text).toBe('x\nשני\n\nx\nראשון');
  });

  it('ignores a leading footnote marker', () => {
    const sup = (t: string) => run(t, { baseline: 30000 });
    expect(rowOf([sup('2'), heb(' ראשון')], [sup('2'), heb(' שני')])).toBe('[2] שני\n\n[2] ראשון');
  });

  it('lets an explicit rtl="0" win over Hebrew text', () => {
    const ltr = (t: string) => `<a:p><a:pPr rtl="0"/>${run(t)}</a:p>`;
    const r = read([sp([ltr('אחד')], { box: bx(0, 0) }), sp([ltr('שתיים')], { box: bx(3 * IN, 0) })]);
    expect(r.text).toBe('אחד\n\nשתיים');
  });
});

describe('scripts', () => {
  const SUP = 30000;
  const SUB = -25000;
  const sup = (t: string) => run(t, { baseline: SUP });
  const sub = (t: string) => run(t, { baseline: SUB });
  const line = (...parts: string[]) => read([sp([para(parts)], { box: bx(0, 0) })]).text;

  it('reads a leading footnote marker as [2], with or without a space', () => {
    expect(line(sup('2'), run('Break the problem'))).toBe('[2] Break the problem');
    expect(line(sup('2'), run(' Break the problem'))).toBe('[2] Break the problem');
  });

  it('reads symbol markers at the start', () => {
    expect(line(sup('*'), run('Note'))).toBe('[*] Note');
    expect(line(sup('†'), run('Note'))).toBe('[†] Note');
  });

  it('reads a marker after a word or punctuation as a footnote reference', () => {
    expect(line(run('problem'), sup('2'), run(' is hard'))).toBe('problem[2] is hard');
    expect(line(run('end.'), sup('3'))).toBe('end.[3]');
    expect(line(run('בעיה'), sup('2'))).toBe('בעיה[2]');
  });

  it('reads exponents', () => {
    expect(line(run('x'), sup('2'), run(' + y'), sup('2'))).toBe('x^2 + y^2');
    expect(line(run('O(n'), sup('2'), run(')'))).toBe('O(n^2)');
    expect(line(run('2'), sup('n+1'))).toBe('2^(n+1)');
    expect(line(run('10'), sup('9'))).toBe('10^9');
    expect(line(run('sec'), sup('2'), run('(x)'))).toBe('sec^2(x)');
    expect(line(run('x'), sup('2'), run('y'))).toBe('x^2 y');
    expect(line(run('2'), sup('1'), sup('0'))).toBe('2^10');
  });

  it('glues ordinals and trademark signs', () => {
    expect(line(run('1'), sup('st'), run(' place'))).toBe('1st place');
    expect(line(run('4'), sup('th'))).toBe('4th');
    expect(line(run('Brand'), sup('TM'))).toBe('Brand™');
    expect(line(run('Brand'), sup('SM'))).toBe('Brand℠');
    expect(line(run('Brand'), sup('®'))).toBe('Brand®');
  });

  it('reads subscripts and never turns them into footnotes', () => {
    expect(line(run('x'), sub('i'))).toBe('x_i');
    expect(line(run('log'), sub('2'), run(' n'))).toBe('log_2 n');
    expect(line(run('H'), sub('2'), run('O'))).toBe('H_2 O');
    expect(line(run('problem'), sub('2'), run(' is hard'))).toBe('problem_2 is hard');
  });

  it('keeps a subscript and a superscript together as x_i^2', () => {
    expect(line(run('x'), sub('i'), sup('2'))).toBe('x_i^2');
    expect(line(run('σ'), sub('x'), sup('2'))).toBe('σ_x^2');
    expect(line(run('CO'), sub('2'), sup('3'))).toBe('CO_2^3');
    expect(line(run('Σ x'), sub('i'), sup('2'))).toBe('Σ x_i^2');
  });

  it('never writes a bare caret for an unmarked script with no base', () => {
    expect(line(sup('n+1'), run(' items'))).toBe('n+1 items');
    expect(line(sub('i'), run(' items'))).toBe('i items');
  });

  it('keeps whitespace-only script runs as normal text', () => {
    expect(line(run('a'), sup(' '), run('b'))).toBe('a b');
  });

  it('accepts a strict percentage baseline', () => {
    const strict = run('2', { baseline: '30%' });
    expect(line(strict, run(' Break'))).toBe('[2] Break');
  });

  it('applies the rules inside table cells', () => {
    const cell = `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${para([run('x'), sup('2')])}</a:txBody></a:tc>`;
    expect(read([tableFrame([tr([cell, tc(['b'])])], bx(0, 0))]).text).toBe('x^2 | b');
  });
});

describe('tables, frames and alternate content', () => {
  it('S23 reads a table as pipe-separated rows', () => {
    const r = read([
      table(
        [
          ['a', 'b', 'c'],
          ['1', '2', '3'],
        ],
        bx(0, 0),
      ),
    ]);
    expect(r.text).toBe('a | b | c\n1 | 2 | 3');
    expect(r.flags.table).toBe(true);
  });

  it('S24 skips horizontal merge continuations and keeps empty, vertically merged and multi-paragraph cells', () => {
    const rows = [
      tr([tc(['x'], ' gridSpan="2"'), tc([''], ' hMerge="1"'), tc(['z'])]),
      tr([tc(['p']), tc([''], ' vMerge="1"'), tc(['q'])]),
      tr([tc(['x']), tc(['']), tc(['z'])]),
      tr([tc(['one', 'two']), tc(['end'])]),
      tr([tc(['']), tc([''])]),
    ];
    expect(read([tableFrame(rows, bx(0, 0))]).text).toBe('x | z\np |  | q\nx |  | z\none two | end');
  });

  it('S24b ignores stale text inside a vMerge continuation', () => {
    const rows = [
      tr([tc(['d']), tc(['e']), tc(['f'])]),
      tr([tc(['d']), tc(['STALE'], ' vMerge="1"'), tc(['f'])]),
      tr([tc(['g']), tc(['STALE'], ' hMerge="1" vMerge="1"'), tc(['h'])]),
    ];
    expect(read([tableFrame(rows, bx(0, 0))]).text).toBe('d | e | f\nd |  | f\ng | h');
  });

  it('S24a keeps columns aligned across a merged block', () => {
    const rows = [
      tr([tc(['a'], ' gridSpan="2" rowSpan="2"'), tc([''], ' hMerge="1"'), tc(['b'])]),
      tr([tc([''], ' rowSpan="2" vMerge="1"'), tc([''], ' hMerge="1" vMerge="1"'), tc(['c'])]),
    ];
    expect(read([tableFrame(rows, bx(0, 0))]).text).toBe('a | b\n | c');
  });

  it('S25 orders a table by its p:xfrm', () => {
    const r = read([table([['t']], bx(0, 4 * IN)), sp([para('text')], { box: bx(0, IN) })]);
    expect(r.text).toBe('text\n\nt');
  });

  it('S26 flags charts and SmartArt without text', () => {
    const r = read([graphicFrame('chart', bx(0, 0)), graphicFrame('diagram', bx(0, IN))]);
    expect(r.text).toBe('');
    expect(r.flags.chart).toBe(true);
    expect(r.flags.smartArt).toBe(true);
  });

  it('S26e reads SmartArt through its data relationship, in Hebrew too', () => {
    const rels = [{ id: 'rId9', type: 'diagramData', target: '../diagrams/data1.xml' }];
    const nodes = [
      { id: 'a', text: '\u05D0' },
      { id: 'b', text: '\u05D1' },
    ];
    const pkg = openPptx(
      tinyPptx([{ shapes: [diagramFrame('rId9', bx(0, 0, 4 * IN, 3 * IN))], rels }], {
        extra: { 'ppt/diagrams/data1.xml': diagramData(nodes, { cat: 'process' }) },
      }),
    );
    const r = readSlide(pkg, pkg.slides[0] as SlideRef);
    expect(r.text).toBe('[diagram] \u05D0 \u2192 \u05D1');
    expect(r.flags.smartArt).toBe(true);
  });

  it('S26f keeps the SmartArt flag and never throws when the data part is unusable', () => {
    const rels = [{ id: 'rId9', type: 'diagramData', target: '../diagrams/data1.xml' }];
    const cases: Record<string, TinyPptxOptions['extra']> = {
      'a missing part': {},
      'a malformed part': { 'ppt/diagrams/data1.xml': '<dgm:dataModel><oops></dgm:dataModel>' },
      'a wrong root': { 'ppt/diagrams/data1.xml': '<p:sld xmlns:p="u"/>' },
    };
    for (const [label, extra] of Object.entries(cases)) {
      const pkg = openPptx(
        tinyPptx(
          [{ shapes: [diagramFrame('rId9', bx(0, 0)), sp([para('after')], { box: bx(0, IN) })], rels }],
          {
            extra,
          },
        ),
      );
      const r = readSlide(pkg, pkg.slides[0] as SlideRef);
      expect([label, r.text, r.flags.smartArt]).toEqual([label, 'after', true]);
    }
  });

  it('S26h still reads the other slides when one has a very long chain of empty SmartArt nodes', () => {
    const rels = [{ id: 'rId9', type: 'diagramData', target: '../diagrams/data1.xml' }];
    // Lean points (about 100 bytes each) keep the part under the 1 MiB aux cap.
    const N = 8000;
    const pts = Array.from({ length: N }, (_, i) => `<dgm:pt modelId="e${i}"/>`).join('');
    const cxns = Array.from(
      { length: N },
      (_, i) => `<dgm:cxn srcId="${i ? `e${i - 1}` : 'doc'}" destId="e${i}" srcOrd="0"/>`,
    ).join('');
    const chain = `<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:ptLst><dgm:pt modelId="doc" type="doc"/>${pts}</dgm:ptLst><dgm:cxnLst>${cxns}</dgm:cxnLst></dgm:dataModel>`;
    expect(chain.length).toBeLessThan(MAX_AUX_PART_BYTES);
    const pkg = openPptx(
      tinyPptx(
        [
          { shapes: [diagramFrame('rId9', bx(0, 0)), sp([para('first')], { box: bx(0, IN) })], rels },
          { shapes: [sp([para('second')], { box: bx(0, 0) })] },
        ],
        { extra: { 'ppt/diagrams/data1.xml': chain } },
      ),
    );
    expect(readSlide(pkg, pkg.slides[0] as SlideRef).text).toBe('first');
    expect(readSlide(pkg, pkg.slides[1] as SlideRef).text).toBe('second');
  });

  it('S26i degrades a PptxError or RangeError from an aux reader, and rethrows anything else', () => {
    const pkg = openPptx(
      tinyPptx([{ shapes: [], rels: [{ id: 'rId9', type: 'chart', target: '../charts/chart1.xml' }] }], {
        extra: { 'ppt/charts/chart1.xml': chartXml({ title: 'T' }) },
      }),
    );
    const rel = pkg.rels('ppt/slides/slide1.xml').get('rId9');
    const run = (e: Error) =>
      readAux(pkg, 'ppt/slides/slide1.xml', rel, /\/chart$/, () => {
        throw e;
      });
    expect(run(new PptxError('unsupported', 'x', 'p'))).toBeUndefined();
    expect(run(new RangeError('Maximum call stack size exceeded'))).toBeUndefined();
    expect(() => run(new TypeError('bug'))).toThrow(TypeError);
  });

  it('S26g reads a Hebrew diagram and Hebrew text in one row right to left', () => {
    const rels = [{ id: 'rId9', type: 'diagramData', target: '../diagrams/data1.xml' }];
    const pkg = openPptx(
      tinyPptx(
        [
          {
            shapes: [
              diagramFrame('rId9', bx(0, 0, 4 * IN, IN)),
              sp([para('\u05E9\u05DC\u05D5\u05DD', { rtl: true })], { box: bx(6 * IN, 0, 4 * IN, IN) }),
            ],
            rels,
          },
        ],
        { extra: { 'ppt/diagrams/data1.xml': diagramData([{ id: 'a', text: '\u05D0' }], { cat: 'list' }) } },
      ),
    );
    expect(readSlide(pkg, pkg.slides[0] as SlideRef).text).toBe(
      '\u05E9\u05DC\u05D5\u05DD\n\n[diagram] \u05D0',
    );
  });

  it('S26a reads a chart title and series names behind the frame', () => {
    const xml = chartXml({ title: 'Revenue', series: ['EU', 'US'] });
    const pkg = openPptx(
      tinyPptx(
        [
          {
            shapes: [chartFrame('rId9', bx(0, 0, 4 * IN, 3 * IN))],
            rels: [{ id: 'rId9', type: 'chart', target: '../charts/chart1.xml' }],
          },
        ],
        { extra: { 'ppt/charts/chart1.xml': xml } },
      ),
    );
    const r = readSlide(pkg, pkg.slides[0] as SlideRef);
    expect(r.text).toBe('[chart] Revenue; series: EU, US');
    expect(r.flags.chart).toBe(true);
  });

  it('S26b keeps the chart flag and never throws when the chart part is unusable', () => {
    const rels = [{ id: 'rId9', type: 'chart', target: '../charts/chart1.xml' }];
    // Incompressible padding, so the part is over the cap and still within the zip ratio limit.
    let seed = 1;
    const noise = Array.from({ length: MAX_AUX_PART_BYTES }, () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return String.fromCharCode(97 + ((seed >> 16) % 26));
    }).join('');
    const big = chartXml({ title: 'Big' }).replace('</c:chartSpace>', `<!--${noise}--></c:chartSpace>`);
    const cases: Record<string, TinyPptxOptions['extra']> = {
      'a missing part': {},
      'a malformed part': { 'ppt/charts/chart1.xml': '<c:chartSpace><oops></c:chartSpace>' },
      'a wrong root': { 'ppt/charts/chart1.xml': '<p:sld xmlns:p="u"/>' },
      'an oversize part': { 'ppt/charts/chart1.xml': big },
    };
    for (const [label, extra] of Object.entries(cases)) {
      const pkg = openPptx(
        tinyPptx([{ shapes: [chartFrame('rId9', bx(0, 0, 4 * IN, 3 * IN))], rels }], { extra }),
      );
      const r = readSlide(pkg, pkg.slides[0] as SlideRef);
      expect([label, r.text, r.flags.chart]).toEqual([label, '', true]);
    }
  });

  it('S26c ignores a chart relationship of another type or one that points at the slide', () => {
    const frame = chartFrame('rId9', bx(0, 0, 4 * IN, 3 * IN));
    const wrongType = openPptx(
      tinyPptx([{ shapes: [frame], rels: [{ id: 'rId9', type: 'image', target: '../charts/chart1.xml' }] }], {
        extra: { 'ppt/charts/chart1.xml': chartXml({ title: 'T' }) },
      }),
    );
    expect(readSlide(wrongType, wrongType.slides[0] as SlideRef).text).toBe('');
    const self = openPptx(
      tinyPptx([{ shapes: [frame], rels: [{ id: 'rId9', type: 'chart', target: 'slide1.xml' }] }]),
    );
    expect(readSlide(self, self.slides[0] as SlideRef)).toMatchObject({ text: '', flags: { chart: true } });
  });

  it('S26d reads a chart inside a group', () => {
    const xml = chartXml({ title: 'Inner' });
    const pkg = openPptx(
      tinyPptx(
        [
          {
            shapes: [
              group([chartFrame('rId9', bx(0, 0, IN, IN))], {
                off: [0, 0],
                ext: [IN, IN],
                chOff: [0, 0],
                chExt: [IN, IN],
              }),
            ],
            rels: [{ id: 'rId9', type: 'chart', target: '../charts/chart1.xml' }],
          },
        ],
        { extra: { 'ppt/charts/chart1.xml': xml } },
      ),
    );
    expect(readSlide(pkg, pkg.slides[0] as SlideRef).text).toBe('[chart] Inner');
  });

  it('S27a reads an Office 2016 chart and never its Fallback text', () => {
    const rels = [
      {
        id: 'rId9',
        type: 'http://schemas.microsoft.com/office/2014/relationships/chartEx',
        target: '../charts/chartEx1.xml',
      },
    ];
    const pkg = openPptx(
      tinyPptx([{ shapes: [chartFrame('rId9', bx(0, 0, 4 * IN, 3 * IN), 'chartex')], rels }], {
        extra: { 'ppt/charts/chartEx1.xml': chartexXml({ title: 'Waterfall title' }) },
      }),
    );
    const r = readSlide(pkg, pkg.slides[0] as SlideRef);
    expect(r.text).toBe('[chart] Waterfall title');
    expect(r.text).not.toMatch(/isn't available/);
    expect(r.flags.chart).toBe(true);
  });

  it('S27b takes the Fallback when a chartex Choice also needs an unknown namespace', () => {
    const alt = chartFrame('rId9', bx(0, 0, 4 * IN, 3 * IN), 'chartex').replace(
      'Requires="cx1"',
      'Requires="cx1 zz9"',
    );
    const r = read([alt]);
    expect(r.text).toContain("isn't available");
    expect(r.flags.chart).toBe(false);
  });

  it('S27 uses the known Choice and never also the Fallback', () => {
    const alt = `<mc:AlternateContent><mc:Choice Requires="a14">${sp([para([run('E = '), math()])], { box: bx(0, 0) })}</mc:Choice><mc:Fallback>${pic(bx(0, 0))}</mc:Fallback></mc:AlternateContent>`;
    const r = read([alt]);
    expect(r.text).toBe('E = x');
    expect(r.flags.math).toBe(true);
    expect(r.flags.picture).toBe(false);
  });

  it('S28 falls back when a Choice needs an unknown namespace', () => {
    const alt = (req: string) =>
      `<mc:AlternateContent><mc:Choice Requires="${req}">${sp([para('A')], { box: bx(0, 0) })}</mc:Choice><mc:Fallback>${sp([para('B')], { box: bx(0, 0) })}</mc:Fallback></mc:AlternateContent>`;
    expect(read([alt('xyz')]).text).toBe('B');
    expect(read([alt('a14 xyz')]).text).toBe('B');
  });

  it('S29 reads nothing when no branch applies', () => {
    const alt = `<mc:AlternateContent><mc:Choice Requires="xyz">${sp([para('A')], { box: bx(0, 0) })}</mc:Choice></mc:AlternateContent>`;
    expect(read([alt]).text).toBe('');
  });
});

describe('defence in depth', () => {
  it('S30 rejects a hidden-state mismatch and a wrong root element', () => {
    const pkg = openPptx(tinyPptx([{ xml: rawSlide('', ' show="0"') }]));
    const hiddenRef = pkg.slides[0] as SlideRef;
    expect(hiddenRef.hidden).toBe(true);
    const e1 = errOf(() => readSlide(pkg, { ...hiddenRef, hidden: false }));
    expect([e1.code, e1.part]).toEqual(['unsupported', 'ppt/slides/slide1.xml']);

    const real = openPptx(tinyPptx([{}]));
    const layoutRoot = real.part('ppt/slideLayouts/slideLayout1.xml');
    const wrapped: PptxPackage = { ...real, part: () => layoutRoot };
    const e2 = errOf(() => readSlide(wrapped, real.slides[0] as SlideRef));
    expect([e2.code, e2.part]).toEqual(['unsupported', 'ppt/slides/slide1.xml']);
  });

  describe('equations', () => {
    const mr = (t: string): string => `<m:r><m:t xml:space="preserve">${t}</m:t></m:r>`;
    const eq = (omml: string): string =>
      `<mc:AlternateContent><mc:Choice Requires="a14"><a14:m>${omml}</a14:m></mc:Choice><mc:Fallback>${run('FALLBACK')}</mc:Fallback></mc:AlternateContent>`;
    const frac = (n: string, d: string): string =>
      `<m:f><m:num>${mr(n)}</m:num><m:den>${mr(d)}</m:den></m:f>`;
    const bigO = `<m:oMath>${mr('O')}<m:d><m:e>${mr('n·')}<m:d><m:e>${mr('N+M')}</m:e></m:d></m:e></m:d></m:oMath>`;

    it('S33 keeps an equation in logical order inside a Hebrew paragraph', () => {
      const r = read([
        sp([para([run('הסיבוכיות היא '), eq(bigO), run(' במקרה הגרוע')], { rtl: true })], { box: bx(0, 0) }),
      ]);
      expect(r.text).toBe('הסיבוכיות היא O(n·(N+M)) במקרה הגרוע');
    });

    it('S34 reads a display equation as one line of linear math', () => {
      const spaced = [frac('n', '2'), mr(' + '), frac('n', '4'), mr(' + '), frac('n', '8')].join('');
      const r = read([
        sp([para([eq(`<m:oMathPara><m:oMath>${spaced}</m:oMath></m:oMathPara>`)])], { box: bx(0, 0) }),
      ]);
      expect(r.text).toBe('n/2 + n/4 + n/8');
      expect(r.flags.math).toBe(true);
    });

    it('S35 keeps the placeholder for an equation with no readable text', () => {
      const r = read([sp([para([eq('<m:oMathPara><m:oMath/></m:oMathPara>')])], { box: bx(0, 0) })]);
      expect(r.text).toBe('[math]');
      expect(r.flags.math).toBe(true);
    });

    it('S36 reads an equation inside a table cell', () => {
      const cell = (paras: string): string =>
        `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paras}</a:txBody></a:tc>`;
      const sq = `<m:oMath><m:sSup><m:e>${mr('x')}</m:e><m:sup>${mr('2')}</m:sup></m:sSup></m:oMath>`;
      const r = read([tableFrame([tr([cell(para('a')), cell(para([eq(sq)]))])], bx(0, 0))]);
      expect(r.text).toBe('a | x^2');
      expect(r.flags.table).toBe(true);
      expect(r.flags.math).toBe(true);
    });

    it('S37 strips bidi controls that sit inside math text', () => {
      const r = read([sp([para([eq(`<m:oMath>${mr('a\u200Fb')}</m:oMath>`)])], { box: bx(0, 0) })]);
      expect(r.text).toBe('ab');
    });
  });

  it('S31 reads an empty slide without a shape tree', () => {
    const pkg = openPptx(tinyPptx([{ xml: `<p:sld ${NS}><p:cSld/></p:sld>` }]));
    expect(readSlide(pkg, pkg.slides[0] as SlideRef)).toEqual({ text: '', flags: noFlags() });
  });
});
