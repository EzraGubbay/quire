import { extractWikiLinks, normalizeMathDelimiters, renderMarkdown, wikiSegments } from './markdown';

describe('renderMarkdown', () => {
  it('turns wiki links into anchors and keeps math for MathJax', async () => {
    const html = await renderMarkdown('See [[ELBO tightness|the lemma]] and $\\E[x]$.\n\n$$\n\\int f\n$$');
    expect(html).toContain('data-wikilink="ELBO tightness"');
    expect(html).toContain('>the lemma</a>');
    expect(html).toContain('class="math math-inline">\\(');
    expect(html).toContain('class="math math-display">\\[');
  });
  it('extracts unique link names', () => {
    expect(extractWikiLinks('[[a]] [[b|B]] [[a]]')).toEqual(['a', 'b']);
  });
  it('splits text into runs and links', () => {
    expect(wikiSegments('see [[A|the A]] and [[B]]')).toEqual([
      { kind: 'text', value: 'see ' },
      { kind: 'link', name: 'A', label: 'the A' },
      { kind: 'text', value: ' and ' },
      { kind: 'link', name: 'B', label: 'B' },
    ]);
    expect(wikiSegments('plain')).toEqual([{ kind: 'text', value: 'plain' }]);
    expect(wikiSegments('')).toEqual([]);
  });
});

describe('normalizeMathDelimiters', () => {
  it('converts LaTeX delimiters outside code, leaving code spans alone', () => {
    const out = normalizeMathDelimiters('a \\(x^2\\) b\n\\[\\int f\\]\n`\\(keep\\)`');
    expect(out).toContain('a $x^2$ b'); // inline \(…\) → $…$
    expect(out).toContain('$$\n\\int f\n$$'); // display \[…\] → block $$ on its own lines
    expect(out).toContain('`\\(keep\\)`'); // code span untouched
  });
  it('does not read a TeX line break before [ as a display delimiter', () => {
    expect(normalizeMathDelimiters('$$\na \\\\[2pt] b\n$$\n\n\\[x\\]')).toBe(
      '$$\na \\\\[2pt] b\n$$\n\n$$\nx\n$$\n\n',
    );
    const src = '$$\na \\\\[2pt] b\n$$';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });
  it('does not read a TeX line break before ( as an inline delimiter', () => {
    expect(normalizeMathDelimiters('a \\\\(b\\) c')).toBe('a \\\\(b\\) c');
    const full = '$$\na \\\\[2pt] b \\\\(c) d\n$$';
    expect(normalizeMathDelimiters(full)).toBe(full);
    expect(normalizeMathDelimiters('\\begin{aligned} a \\\\[4pt] b \\end{aligned} then \\(y\\)')).toBe(
      '\\begin{aligned} a \\\\[4pt] b \\end{aligned} then $y$',
    );
  });
  it('promotes a single-line $$…$$ into a display block', () => {
    expect(normalizeMathDelimiters('see $$E=mc^2$$ now')).toContain('$$\nE=mc^2\n$$');
  });
  it('leaves a multi-line $$ block untouched', () => {
    const src = 'before\n\n$$\n\\int f\n$$\n\nafter';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });
  it('leaves $$…$$ inside a list item or blockquote inline (no block break-out)', () => {
    expect(normalizeMathDelimiters('- Euler $$e^{i\\pi}+1=0$$')).toBe('- Euler $$e^{i\\pi}+1=0$$');
    expect(normalizeMathDelimiters('> see $$x^2$$ here')).toBe('> see $$x^2$$ here');
    expect(normalizeMathDelimiters('1. first $$a+b$$')).toBe('1. first $$a+b$$');
  });
  it('renders LaTeX-delimited math through MathJax spans', async () => {
    const html = await renderMarkdown('Energy \\(E = mc^2\\).');
    expect(html).toContain('class="math math-inline">\\(E = mc^2\\)');
  });
  it('renders single-line $$…$$ as display math and $…$ as inline', async () => {
    const block = await renderMarkdown('see $$\\int f$$ here');
    expect(block).toContain('class="math math-display">\\['); // display delimiters \[ … \]
    const inline = await renderMarkdown('value $x$ here');
    expect(inline).toContain('class="math math-inline">\\('); // inline delimiters \( … \)
    expect(inline).not.toContain('math-display');
  });
});

describe('course rendering', () => {
  it('keeps single newlines as line breaks and labels after them', async () => {
    const html = await renderMarkdown(
      'Some text\nSome more text: and then some more\n**Theorem:** It holds.',
    );
    expect(html).toContain('Some text<br>');
    expect(html).toMatch(/<br>\s*<strong class="term-label" data-kind="theorem">Theorem:<\/strong>/);
  });
  it('tags labels at the start of a paragraph and leaves other bold alone', async () => {
    const html = await renderMarkdown('**Definition:** A thing.\n\nThis is **bold** but not a label.');
    expect(html).toContain('<strong class="term-label" data-kind="definition">Definition:</strong>');
    expect(html).toContain('<strong>bold</strong>');
  });
  it('renders callouts and algorithm blocks', async () => {
    const html = await renderMarkdown(
      '> [!theorem] Compactness\n> Every bounded sequence has a limit point.\n\n```algorithm\nfor i in 1..n\n  if a[i] > m then m = a[i]\n```',
    );
    expect(html).toContain('class="callout" data-kind="theorem"');
    expect(html).toContain('callout-title');
    expect(html).toContain('class="algorithm"');
    expect(html).toContain('<span class="kw">for</span>');
  });
  it('tags open-question labels', async () => {
    const html = await renderMarkdown('Notes.\n**Question:** Why is the reduction associative?');
    expect(html).toContain('<strong class="term-label" data-kind="question">Question:</strong>');
  });
  it('renders ==highlights== as <mark>, including around inline formatting', async () => {
    expect(await renderMarkdown('The ==race condition== matters.')).toContain(
      'The <mark>race condition</mark> matters.',
    );
    const html = await renderMarkdown('==**bold** and $x$== then ==two==');
    expect(html).toMatch(
      /<mark><strong>bold<\/strong> and <span class="math math-inline">.*?<\/span><\/mark>/,
    );
    expect(html).toContain('<mark>two</mark>');
  });
  it('leaves comparisons, long runs, unclosed and multi-line markers as text', async () => {
    expect(await renderMarkdown('if a == b and c == d')).not.toContain('<mark>');
    expect(await renderMarkdown('a ==== b')).not.toContain('<mark>');
    const open = await renderMarkdown('==never closed');
    expect(open).not.toContain('<mark>');
    expect(open).toContain('==never closed');
    expect(await renderMarkdown('==first line\nsecond line==')).not.toContain('<mark>');
    expect(await renderMarkdown('`x ==y==`')).not.toContain('<mark>');
  });
});

describe('renderMarkdown URL schemes', () => {
  // Unsafe link targets lose their href; the anchor and its text stay.
  const noHref = (html: string) => {
    expect(html).not.toMatch(/javascript:|vbscript:|data:text/i);
    expect(html).not.toMatch(/\shref=/);
    expect(html).toContain('<a');
  };

  it.each([
    ['[x](javascript:alert(1))'],
    ['[x](JaVaScRiPt:alert(1))'],
    ['[x](&#106;avascript:alert(1))'],
    ['[x](&#x6A;avascript:alert(1))'],
    ['[x](vbscript:msgbox(1))'],
    ['[x](data:text/html,<script>alert(1)</script>)'],
    ['[x](data:text/html;base64,PHNjcmlwdD4=)'],
    ['[x][r]\n\n[r]: javascript:alert(1)'],
    ['[x][r]\n\n[r]: JAVASCRIPT:alert(1)'],
  ])('drops the href of %j', async (md) => {
    noHref(await renderMarkdown(md));
  });

  it('drops the href of an autolink with an unsafe scheme', async () => {
    const html = await renderMarkdown('<javascript:alert(1)>');
    expect(html).not.toMatch(/\shref=/);
  });

  // The parser percent-encodes the whitespace (`%09javascript:` is a relative path to a browser, not a scheme), so
  // the URL is inert even when kept. Assert that no emitted href starts with a script scheme.
  it.each([
    ['[x](<\tjavascript:alert(1)>)'],
    ['[x](< javascript:alert(1)>)'],
    ['[x](java&#9;script:alert(1))'],
  ])('never emits a script-scheme href for %j', async (md) => {
    const html = await renderMarkdown(md);
    for (const m of html.matchAll(/\shref="([^"]*)"/g)) {
      expect(m[1] ?? '').not.toMatch(/^\s*(?:java|vb)script:/i);
    }
  });

  it('keeps the visible text of a dropped link', async () => {
    expect(await renderMarkdown('[click me](javascript:alert(1))')).toContain('>click me</a>');
  });

  it('leaves a percent-encoded scheme as an inert relative URL', async () => {
    const html = await renderMarkdown('[x](%6Aavascript:alert(1))');
    expect(html).not.toMatch(/javascript:/i);
  });

  it('drops an image with an unsafe src', async () => {
    for (const md of ['![x](javascript:alert(1))', '![x](JaVaScRiPt:alert(1))', '![x](data:text/html,hi)']) {
      const html = await renderMarkdown(md);
      expect(html).not.toMatch(/\ssrc=/);
      expect(html).not.toMatch(/javascript:|data:text/i);
    }
  });

  it.each([
    ['[x](https://example.com/a?b=1)', 'href="https://example.com/a?b=1"'],
    ['[x](http://example.com)', 'href="http://example.com"'],
    ['[x](HTTPS://example.com)', 'href="HTTPS://example.com"'],
    ['[x](mailto:a@b.co)', 'href="mailto:a@b.co"'],
    ['[x](/c/x/documents/12)', 'href="/c/x/documents/12"'],
    ['[x](./a)', 'href="./a"'],
    ['[x](../b)', 'href="../b"'],
    ['[x](#h)', 'href="#h"'],
    ['[x](a/b.md)', 'href="a/b.md"'],
    ['[x][r]\n\n[r]: https://example.com', 'href="https://example.com"'],
    ['<https://example.com>', 'href="https://example.com"'],
    ['https://example.com/auto', 'href="https://example.com/auto"'],
    ['[[Name|label]]', 'href="#wiki:Name"'],
  ])('keeps safe link %j', async (md, expected) => {
    expect(await renderMarkdown(md)).toContain(expected);
  });

  it.each([
    ['![x](https://example.com/a.png)', 'src="https://example.com/a.png"'],
    ['![x](/api/files/1/image.png)', 'src="/api/files/1/image.png"'],
    ['![x](./a.png)', 'src="./a.png"'],
    ['![x](data:image/png;base64,iVBORw0KGgo=)', 'src="data:image/png;base64,iVBORw0KGgo="'],
  ])('keeps safe image %j', async (md, expected) => {
    expect(await renderMarkdown(md)).toContain(expected);
  });

  it('is byte-identical for a safe document', async () => {
    expect(await renderMarkdown('# T\n\nSee [a](https://e.com), [b](/x) and **bold**.')).toBe(
      '<h1 id="t" dir="auto">T</h1>\n<p dir="auto">See <a href="https://e.com">a</a>, <a href="/x">b</a> and <strong>bold</strong>.</p>',
    );
  });
});
