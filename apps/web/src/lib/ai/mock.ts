// Deterministic stand-in for the provider so the app (and e2e) can run without an API key: AI_MOCK=1.
import type { ChatMessageIn, ChatResult, Usage } from './provider';

export const aiMock = (): boolean => process.env.AI_MOCK === '1';

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}

/** Bag-of-words style vector: similar texts get similar vectors, which is enough to test retrieval ordering. */
export function mockEmbedding(text: string, dims = 1536): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const w of text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []) {
    const i = hash(w) % dims;
    v[i] = (v[i] ?? 0) + 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

const failedOnce = new Set<string>();

const textOf = (m: ChatMessageIn | undefined): string =>
  !m
    ? ''
    : typeof m.content === 'string'
      ? m.content
      : m.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n');

/** One-shot jobs mark their system prompt with `[task:synthesis]` etc. so the mock can answer in the right shape. */
function taskOf(system: string): string | null {
  return system.match(/\[task:([a-z-]+)\]/)?.[1] ?? null;
}

const MOCK_SYNTHESIS = `> **Course**: mock · **Source**: raw notes

## Overview

**Definition:** A *mock synthesis* is the deterministic output used when \`AI_MOCK=1\`.

**Theorem:** Every raw note has a synthesized counterpart.

The raw note was read in full and expanded with context, filled tables and inline math such as $O(n \\log n)$.

> **Q: What does the synthesized note add?**
> Definitions, worked examples and a Q&A block for revision.

> **Q: Where do slide references point?**
> *(See slide 3)* markers name the slide a figure came from.
`;

const MOCK_TEST = JSON.stringify({
  title: 'Mock test',
  questions: [
    {
      n: 1,
      body: 'Define a **race condition** and give one example from the lectures.',
      modelAnswer:
        'Two threads access shared state without synchronisation and the result depends on timing.',
      concept: 'race conditions',
      points: 2,
    },
    {
      n: 2,
      body: 'State the condition under which a reduction is parallelisable and justify it in two sentences.',
      modelAnswer: 'The operator must be associative; then partial results can be combined in any order.',
      concept: 'reductions',
      points: 3,
    },
  ],
});

const MOCK_QUICK_TEST = JSON.stringify({
  title: 'Mock quick test',
  questions: [
    {
      type: 'recall',
      prompt: 'Define a **race condition**.',
      modelAnswer:
        'Two threads access shared state without synchronisation and the result depends on timing.',
      concept: 'race conditions',
    },
    {
      type: 'recall',
      prompt: 'State the condition under which a reduction can be parallelised.',
      modelAnswer: 'The operator must be associative.',
      concept: 'reductions',
    },
    {
      type: 'recall',
      prompt: 'What is the key move in the proof that a parallel prefix sum is correct?',
      modelAnswer: 'Associativity lets partial sums be regrouped without changing the result.',
      concept: 'prefix sums',
    },
    {
      type: 'classify',
      prompt: 'Claim: every associative operator is commutative.',
      choices: ['True', 'False'],
      modelAnswer: 'False. String concatenation is associative but not commutative.',
      concept: 'associativity',
    },
    {
      type: 'classify',
      prompt:
        'Claim: a reduction over a non-associative operator can still be parallelised by splitting in halves.',
      choices: ['True', 'False'],
      modelAnswer: 'False. Regrouping changes the result, so the halves cannot be combined freely.',
      concept: 'reductions',
    },
  ],
});

/** Points at the first note and heading listed in the prompt's index, so the e2e re-read list has one real target. */
function mockReread(prompt: string): string {
  const note = prompt.match(/note "[^"]*" id=([0-9a-f-]{36})/);
  const heading = prompt.match(/\(slug: ([^)]+)\)/);
  // The first failed question listed (a graded quick test can pass question 1).
  const questionN = Number(prompt.match(/^## Q(\d+) \(/m)?.[1] ?? 1);
  const items = note
    ? [
        {
          questionN,
          kind: 'note',
          noteId: note[1],
          heading: heading?.[1] ?? '',
          reason: 'The missed definition is in this section. (AI_MOCK)',
        },
      ]
    : [];
  return JSON.stringify({ items });
}

/** One entry per "## Qn" heading in the prompt: Q1 correct 5, every other question partial 3. */
function mockGrade(prompt: string): string {
  const ns = [...prompt.matchAll(/^## Q(\d+)\b/gm)].map((m) => Number(m[1]));
  const feedback = ns.map((n) =>
    n === 1
      ? { n, verdict: 'correct', score: 5, comment: 'Precise and complete. (AI_MOCK)', fix: '' }
      : {
          n,
          verdict: 'partial',
          score: 3,
          comment: 'The core idea is right but a condition is missing. (AI_MOCK)',
          fix: 'State the missing condition explicitly.',
        },
  );
  return JSON.stringify({ overall: 'Statements are right; justifications skip a step. (AI_MOCK)', feedback });
}

export function mockChat(
  messages: ChatMessageIn[],
  model: string,
  opts: { json?: boolean } = {},
): ChatResult {
  const last = textOf(messages[messages.length - 1]);
  // Test hook: the first attempt at a question containing MOCK_FAIL_ONCE fails like an OpenAI 500; the next succeeds.
  if (last.includes('MOCK_FAIL_ALWAYS')) {
    const err = new Error('The server had an error processing your request. (mock)') as Error & {
      status: number;
    };
    err.status = 500;
    throw err;
  }
  if (last.includes('MOCK_FAIL_ONCE') && !failedOnce.has(last)) {
    failedOnce.add(last);
    const err = new Error('The server had an error processing your request. (mock)') as Error & {
      status: number;
    };
    err.status = 500;
    throw err;
  }
  const system = textOf(messages.find((m) => m.role === 'system'));
  const task = taskOf(system);
  let text: string;
  if (task === 'synthesis') text = MOCK_SYNTHESIS;
  else if (task === 'test') text = MOCK_TEST;
  else if (task === 'quick-test') text = MOCK_QUICK_TEST;
  else if (task === 'test-grade') text = mockGrade(last);
  else if (task === 'reread') text = mockReread(last);
  else if (opts.json) text = '{}';
  else {
    const cites = [...system.matchAll(/^\[(\d+)\]/gm)].map((m) => m[1]).slice(0, 2);
    // Asking from a lecture deck sends the working note; say so (with its citation) so e2e can see it arrived.
    const note = system.match(/^Working note \[(\d+)\]/m)?.[1];
    text = `Mock answer to “${last.slice(0, 60)}”.${cites.length ? ` Based on ${cites.map((c) => `[${c}]`).join(' and ')}.` : ''}${note ? ` Your note [${note}] was in context.` : ''} (AI_MOCK)`;
  }
  const usage: Usage = {
    input: Math.ceil(messages.reduce((n, m) => n + textOf(m).length, 0) / 4),
    cached: 0,
    output: Math.ceil(text.length / 4),
  };
  return { text, usage, model: `${model}-mock` };
}
