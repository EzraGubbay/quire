// Length budget for note synthesis. Pure: no db or provider imports, so prompts and tests can use it freely.
// The budget follows the student's raw note, never the number of slides.

/** Words in a text; whitespace-delimited, so it also works for Hebrew. */
export const countWords = (s: string): number => (s.trim() ? s.trim().split(/\s+/).length : 0);

/** Hard cap on completion tokens for one synthesis call. */
export const SYNTHESIS_MAX_OUTPUT_TOKENS = 12_000;

const TARGET_RATIO = 2; // the synthesized note should be about twice the raw note
const MIN_TARGET_WORDS = 150; // very short notes still need room to be self-explanatory
const MAX_TARGET_WORDS = 6_000;
const EMPTY_NOTE_TARGET_WORDS = 500; // slides-only fallback when the raw note is empty
const CEILING_FACTOR = 1.25; // never more than a quarter over the target
const TOKENS_PER_WORD = 1.4;
const TOKEN_SLACK = 1.5; // so a slightly long answer is not cut mid-sentence
const REASONING_HEADROOM = 4_000; // reasoning tokens count against max_completion_tokens
/**
 * Floor on completion tokens. Reasoning models spend a variable share of max_completion_tokens before answering,
 * so a tight cap on a short note can cut the answer mid-sentence or leave it empty on every retry.
 */
const MIN_OUTPUT_TOKENS = 8_000;

export interface SynthesisBudget {
  rawWords: number;
  targetWords: number;
  ceilingWords: number;
  maxOutputTokens: number;
}

export function synthesisBudget(rawBody: string): SynthesisBudget {
  const rawWords = countWords(rawBody);
  const targetWords =
    rawWords === 0
      ? EMPTY_NOTE_TARGET_WORDS
      : Math.min(MAX_TARGET_WORDS, Math.max(MIN_TARGET_WORDS, Math.round(TARGET_RATIO * rawWords)));
  const ceilingWords = Math.ceil(targetWords * CEILING_FACTOR);
  const maxOutputTokens = Math.min(
    SYNTHESIS_MAX_OUTPUT_TOKENS,
    Math.max(MIN_OUTPUT_TOKENS, Math.ceil(ceilingWords * TOKENS_PER_WORD * TOKEN_SLACK) + REASONING_HEADROOM),
  );
  return { rawWords, targetWords, ceilingWords, maxOutputTokens };
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Output/input length ratio and how many `##` sections the output adds that the raw note does not have. */
export function synthesisMetrics(rawBody: string, output: string): { ratio: number; newSections: number } {
  const rawHeadings = new Set([...rawBody.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => norm(m[1] ?? '')));
  const outHeadings = [...output.matchAll(/^##\s+(.+)$/gm)].map((m) => norm(m[1] ?? ''));
  return {
    ratio: countWords(output) / Math.max(1, countWords(rawBody)),
    newSections: outHeadings.filter((h) => !rawHeadings.has(h)).length,
  };
}
