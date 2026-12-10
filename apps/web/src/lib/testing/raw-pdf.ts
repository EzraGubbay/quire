// A hand-written one-page PDF for tests that need an exact content stream.

/** A one-page 720x405 PDF with the given content stream and Helvetica as /F1. */
export function rawPdf(content: string): Uint8Array {
  return rawPdfPages([content]);
}

/** A PDF with one 720x405 page per content stream, Helvetica as /F1. */
export function rawPdfPages(contents: string[]): Uint8Array {
  const n = contents.length;
  const fontNo = 3 + 2 * n;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${contents.map((_, i) => `${3 + 2 * i} 0 R`).join(' ')}] /Count ${n} >>`,
    ...contents.flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 405] /Contents ${4 + 2 * i} 0 R /Resources << /Font << /F1 ${fontNo} 0 R >> >> >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}
