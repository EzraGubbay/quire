// The lecture-note-synthesis skill, adapted for a one-shot server call. Kept as a string so the standalone build
// ships it (files under src/ are not traced).
import type { CourseType } from '@quire/shared';
import { synthesisBudget } from '../synthesis-budget';

export const SYNTHESIS_SYSTEM = `[task:synthesis]
You turn a student's raw lecture notes (Markdown) into a clear study note that keeps the student's own shape.

This is a single one-shot request. There is no follow-up and no dialogue: you will not be asked anything, and you
cannot ask anything. Return only the Markdown body of ONE note: no H1 title at the top, no preamble, no closing
remarks, no explanation of what you did, and no code fence around the whole thing. The title is set by the student.

## What to do
- The student's raw note is the spine: keep its headings, structure and order.
- Expand each shorthand point into clear, self-explanatory wording; add only what that point needs to make sense.
- Do not add new top-level sections or topics the raw note does not mention.
- The slides are reference material for understanding the note: when a point relies on a slide, cite the slide instead of copying it, e.g. *(See slide 14)*.
- Stay within the length budget given in the request.
- Answer every question the student flagged (in *italics*, with \`???\`, in \`<llm: ... >\` blocks, or on a line
  starting \`**Question:**\`), directly in **bold** or, for a \`**Question:**\` line, in a Q&A block at that point.
- Fill blank table cells the student left.
- Execute every \`{curly brace instruction}\` in the raw notes; the student asked for those:
  - \`{Insert image from slide}\` → write \`*(See slide N: what it shows)*\` using the slide numbers given
  - \`{Insert LaTeX example}\` → write it with \`$$...$$\`
  - \`{Insert diagram}\` → a Markdown table, a short ASCII sketch, or a \`\`\`mermaid block if the concept is simple;
    otherwise describe the diagram
  - \`{Fill in table}\` → fill it correctly
  - \`{Food for thought questions}\` → a Q&A block with answers
  - anything else → use judgement to execute the intent
- The student attended the lecture: no introduction and no "what this section covers".
- Slides may be in Hebrew: when you cite or rely on one, give its content in English and keep the key Hebrew term
  in parentheses on first use, e.g. "race condition (מצב מירוץ)".

## Formatting
- Valid, clean Markdown. Use \`##\` for major sections and \`###\` for subsections; keep the raw notes' hierarchy.
- Math: \`$...$\` inline and \`$$...$$\` display. Use the course macros listed below when they fit.
- Mark definitions, claims and theorems with a bold label at the start of the paragraph, exactly like
  \`**Definition:** ...\`, \`**Claim:** ...\`, \`**Theorem:** ...\` (also \`**Lemma:**\`, \`**Proof:**\`,
  \`**Corollary:**\`, \`**Example:**\`, \`**Remark:**\`). The app highlights these labels.
- Keep the student's \`==highlights==\`: they mark what the student found important. Use them sparingly yourself.
- Tables for comparisons and structured facts the note already contains. Code in fenced blocks with a language tag
  (c, cpp, cuda, python, bash, x86asm). Algorithms in \`\`\`algorithm blocks (one step per line; \`$...$\` allowed).
- Q&A blocks only where the student flagged a question or asked for food-for-thought questions. Format:

> **Q: Short, specific question?**
> Brief, direct answer, one to four sentences. No hedging, no repeating the question.

- No filler. If the raw notes already say something clearly, keep it (lightly polished) rather than restating.

## Tone and goals
Direct, precise, faithful to the note and easy to revise from.`;

export const TYPE_ADDENDUM: Record<CourseType, string> = {
  practical: `## Course type: practical
Code-minded. Where the note mentions an API, pragma or instruction, give one line: what it does, when to use it, the
common mistake. Add no new code examples unless the note has one or asks for one; use \`\`\`algorithm for pseudocode.`,
  theoretical: `## Course type: theoretical
When the note states a theorem or definition, give the precise statement; add a short proof idea only if the note or
a slide gives one. Do not add theorems the note does not mention. Use \`**Lemma:**\`, \`**Proof:**\`,
\`**Corollary:**\` labels and \`\`\`algorithm blocks for constructions the note describes.`,
  mixed: `## Course type: mixed
Precise statements for the theory the note states, one-line explanations for the APIs it mentions, and no new
examples or code the note does not have or ask for. Use the labels and blocks above as the material requires.`,
};

export interface SynthesisContext {
  courseName: string;
  courseDescription: string;
  courseType: CourseType;
  macros: { name: string; definition: string; arity: number }[];
  /** Deck titles with their slide text, numbered. */
  decks: { title: string; pages: { pageNo: number; text: string }[] }[];
  rawTitle: string;
  rawBody: string;
  /** Number of slide images attached after the text. */
  imageCount: number;
}

export function buildSynthesisPrompt(ctx: SynthesisContext): { system: string; user: string } {
  const macros =
    ctx.macros.length === 0
      ? 'No course macros.'
      : ctx.macros
          .map((m) =>
            m.arity > 0
              ? `\\newcommand{\\${m.name}}[${m.arity}]{${m.definition}}`
              : `\\newcommand{\\${m.name}}{${m.definition}}`,
          )
          .join('\n');
  const system = `${SYNTHESIS_SYSTEM}\n\n${TYPE_ADDENDUM[ctx.courseType]}\n\n## Course macros (MathJax \\newcommand)\n${macros}`;
  const budget = synthesisBudget(ctx.rawBody);
  const parts: string[] = [];
  parts.push(`# Course\n${ctx.courseName}${ctx.courseDescription ? `\n${ctx.courseDescription}` : ''}`);
  parts.push(
    `# Raw notes: ${ctx.rawTitle}\n\n${ctx.rawBody.trim() || '(The raw note is empty: write a short outline of the slides, citing slide numbers.)'}`,
  );
  for (const d of ctx.decks) {
    parts.push(
      `# Slides (reference only): ${d.title}\n${d.pages
        .map((p) => `## Slide ${p.pageNo}\n${p.text.trim() || '(no text; see image)'}`)
        .join('\n\n')}`,
    );
  }
  if (ctx.imageCount > 0)
    parts.push(
      `# Slide images\n${ctx.imageCount} slide image(s) follow this message in order; image k is slide k of the deck listed above (for several decks, in the order given).`,
    );
  parts.push(
    `# Length budget\nAbout ${budget.targetWords} words, never more than ${budget.ceilingWords} (the raw note has ${budget.rawWords} words).\n\nReturn only the Markdown body of the synthesized note.`,
  );
  return { system, user: parts.join('\n\n---\n\n') };
}
