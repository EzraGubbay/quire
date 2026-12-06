'use client';

import { Button, Icon } from '@ezragubbay/folio';
import type { GradingStatus } from '@quire/shared';
import { Eye, EyeOff } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { saveQuickAnswerAction, submitQuickTestAction } from '@/app/actions/tests';
import { MarkdownView } from '@/components/documents/markdown-view';
import { useProject } from '@/components/project-context';
import { Textarea } from '@/components/ui/field';
import type { TestQuestion } from '@/db/schema';
import { renderMarkdownClient } from '@/lib/markdown-client';
import s from './tests.module.css';

type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';
type Draft = { answer: string; choice: string | null };

/** Design-format classify questions have no choices; the answer box starts with this outline. */
export const DESIGN_SCAFFOLD = '### Idea\n\n\n### Algorithm\n\n\n### Correctness\n\n\n### Time\n\n';

const SAVE_DEBOUNCE_MS = 1200;
const PREVIEW_DEBOUNCE_MS = 400;
const SAVE_LABEL: Record<SaveStatus, string> = {
  idle: '',
  dirty: 'Unsaved',
  saving: 'Saving…',
  saved: 'Saved',
  error: 'Not saved',
};

const EMPTY_DRAFT: Draft = { answer: '', choice: null };

const isDesign = (q: TestQuestion) => q.type === 'classify' && !q.choices?.length;

function placeholderFor(q: TestQuestion): string | undefined {
  if (q.type === 'recall') return 'Your answer from memory. Markdown and $math$ work.';
  if (q.type === 'classify' && q.choices?.length)
    return 'Justify your choice: a proof idea, a counterexample, or a reduction.';
  return undefined;
}

/** True when the student has not answered: no choice, and no text beyond the untouched scaffold. */
function isBlank(q: TestQuestion, d: Draft): boolean {
  if (d.choice) return false;
  const text = d.answer.trim();
  return text === '' || (isDesign(q) && text === DESIGN_SCAFFOLD.trim());
}

/** What is stored: an untouched scaffold is stored as an empty answer. */
function storedAnswer(q: TestQuestion, d: Draft): string {
  return isDesign(q) && d.answer.trim() === DESIGN_SCAFFOLD.trim() ? '' : d.answer;
}

/** Live Markdown + math preview of an answer, re-rendered shortly after typing stops. */
function Preview({ text }: { text: string }) {
  const [html, setHtml] = useState('');
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      void renderMarkdownClient(text).then((h) => {
        if (alive) setHtml(h);
      });
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [text]);
  return (
    <div className={s.preview} data-testid="answer-preview">
      <MarkdownView html={html} />
    </div>
  );
}

/**
 * The answering surface of a quick test. Editable while the test has no submission or a draft: answers autosave per
 * question (debounced, chained so an older save never lands after a newer one) and Submit freezes them. After submit
 * it is read-only and shows the student's answers; the model answer stays hidden until asked for.
 */
export function QuickTestAnswers({
  slug,
  testId,
  questions,
  html,
  answerHtml,
  initial,
  status,
  submittedHtml,
  error,
  below,
}: {
  slug: string;
  testId: string;
  questions: TestQuestion[];
  /** Question bodies, rendered on the server. */
  html: Record<string, string>;
  /** Model answers, rendered on the server; only shown after submit. */
  answerHtml: Record<string, string>;
  initial: Record<string, Draft>;
  /** null: never saved. Otherwise the submission's grading status. */
  status: GradingStatus | null;
  /** The student's submitted answers, rendered on the server; only after submit. */
  submittedHtml: Record<string, string>;
  /** The submission's last error; while queued it means an attempt failed and a retry is pending. */
  error?: string | null;
  /** Extra content under each question once submitted (feedback is rendered here later). */
  below?: (q: TestQuestion) => ReactNode;
}) {
  const editable = status === null || status === 'draft';
  return editable ? (
    <Editable slug={slug} testId={testId} questions={questions} html={html} initial={initial} />
  ) : (
    <Submitted
      status={status}
      questions={questions}
      html={html}
      answerHtml={answerHtml}
      initial={initial}
      submittedHtml={submittedHtml}
      error={error}
      below={below}
    />
  );
}

function Editable({
  slug,
  testId,
  questions,
  html,
  initial,
}: {
  slug: string;
  testId: string;
  questions: TestQuestion[];
  html: Record<string, string>;
  initial: Record<string, Draft>;
}) {
  const { base } = useProject();
  const router = useRouter();
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(
      questions.map((q) => {
        const saved = initial[q.id] ?? { answer: '', choice: null };
        return [q.id, { ...saved, answer: saved.answer || (isDesign(q) ? DESIGN_SCAFFOLD : '') }];
      }),
    ),
  );
  const [statuses, setStatuses] = useState<Record<string, SaveStatus>>({});
  const [previewing, setPreviewing] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, startSubmit] = useTransition();
  const draftsRef = useRef(drafts);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const dirty = useRef<Set<string>>(new Set());
  const inflight = useRef<Record<string, Promise<unknown>>>({});
  const submitted = useRef(false);
  const byId = useRef(new Map(questions.map((q) => [q.id, q])));

  const setStatus = (qid: string, v: SaveStatus) => setStatuses((m) => ({ ...m, [qid]: v }));

  const save = useCallback(
    (qid: string) => {
      const q = byId.current.get(qid);
      if (!q || submitted.current) return Promise.resolve();
      clearTimeout(timers.current[qid]);
      dirty.current.delete(qid);
      const d = draftsRef.current[qid] ?? EMPTY_DRAFT;
      const payload = { questionId: qid, answer: storedAnswer(q, d), choice: d.choice };
      setStatus(qid, 'saving');
      const run = (inflight.current[qid] ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => saveQuickAnswerAction(slug, testId, payload))
        .then((res) => {
          // A newer edit may have landed while this save was in flight; keep showing "Unsaved" then.
          if (!dirty.current.has(qid)) setStatus(qid, res.error ? 'error' : 'saved');
        })
        .catch(() => setStatus(qid, 'error'));
      inflight.current[qid] = run;
      return run;
    },
    [slug, testId],
  );

  const edit = (qid: string, patch: Partial<Draft>, immediate: boolean) => {
    const next = { ...(draftsRef.current[qid] ?? EMPTY_DRAFT), ...patch };
    draftsRef.current = { ...draftsRef.current, [qid]: next };
    setDrafts(draftsRef.current);
    dirty.current.add(qid);
    setStatus(qid, 'dirty');
    clearTimeout(timers.current[qid]);
    if (immediate) void save(qid);
    else timers.current[qid] = setTimeout(() => void save(qid), SAVE_DEBOUNCE_MS);
  };

  const flush = useCallback(() => {
    for (const qid of [...dirty.current]) void save(qid);
  }, [save]);

  // Flush pending edits when the tab closes or the component unmounts (navigating away).
  useEffect(() => {
    const timerMap = timers.current;
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      flush();
      for (const t of Object.values(timerMap)) clearTimeout(t);
    };
  }, [flush]);

  const submit = () => {
    setError(null);
    for (const t of Object.values(timers.current)) clearTimeout(t);
    const blank = questions.filter((q) => isBlank(q, draftsRef.current[q.id] ?? EMPTY_DRAFT)).length;
    if (
      blank > 0 &&
      !window.confirm(`${blank} question${blank === 1 ? ' has' : 's have'} no answer. Submit anyway?`)
    )
      return;
    submitted.current = true;
    startSubmit(async () => {
      const answers = questions.map((q) => {
        const d = draftsRef.current[q.id] ?? EMPTY_DRAFT;
        return { questionId: q.id, answer: storedAnswer(q, d), choice: d.choice };
      });
      try {
        const res = await submitQuickTestAction(slug, testId, answers);
        if (res.error) {
          submitted.current = false;
          setError(res.error);
          return;
        }
        router.push(`${base}/tests`);
      } catch {
        submitted.current = false;
        setError('Could not submit. Try again.');
      }
    });
  };

  return (
    <>
      <ol className={s.questions}>
        {questions.map((q) => {
          const d = drafts[q.id] ?? EMPTY_DRAFT;
          const st = statuses[q.id] ?? 'idle';
          const preview = previewing.has(q.id);
          return (
            <li
              key={q.id}
              className={s.question}
              data-testid="test-question"
              data-qtype={q.type ?? undefined}
            >
              <div className={s.qHead}>
                <span className={s.qNum}>Q{q.n}</span>
                <span className={s.hint}>
                  {q.type ? `${q.type} · ` : ''}
                  {q.points} pt{q.points === 1 ? '' : 's'}
                  {q.concept ? ` · ${q.concept}` : ''}
                </span>
              </div>
              <MarkdownView html={html[q.id] ?? ''} />
              {q.choices?.length ? (
                <fieldset className={s.choices} data-testid="question-choices">
                  <legend className={s.hint}>Your verdict</legend>
                  {q.choices.map((c) => (
                    <label key={c} className={s.choice}>
                      <input
                        type="radio"
                        name={`choice-${q.id}`}
                        value={c}
                        checked={d.choice === c}
                        onChange={() => edit(q.id, { choice: c }, true)}
                      />
                      {c}
                    </label>
                  ))}
                </fieldset>
              ) : null}
              <Textarea
                className={s.answerBox}
                dir="auto"
                aria-label={`Answer to question ${q.n}`}
                rows={q.type === 'classify' ? 8 : 4}
                placeholder={placeholderFor(q)}
                value={d.answer}
                onChange={(e) => edit(q.id, { answer: e.target.value }, false)}
                onBlur={() => dirty.current.has(q.id) && void save(q.id)}
              />
              <div className={s.qActions}>
                <button
                  type="button"
                  className={s.chip}
                  aria-pressed={preview}
                  onClick={() =>
                    setPreviewing((p) => {
                      const n = new Set(p);
                      if (n.has(q.id)) n.delete(q.id);
                      else n.add(q.id);
                      return n;
                    })
                  }
                >
                  <Icon icon={preview ? EyeOff : Eye} /> Preview
                </button>
                <span className={s.saveStatus} data-testid="save-status" data-status={st}>
                  {SAVE_LABEL[st]}
                </span>
              </div>
              {preview && <Preview text={d.answer} />}
            </li>
          );
        })}
      </ol>
      <div className={s.finish}>
        {error && (
          <span className={s.error} role="alert">
            {error}
          </span>
        )}
        <Button variant="primary" disabled={pending} onClick={submit}>
          {pending ? 'Submitting…' : 'Submit answers'}
        </Button>
        <span className={s.hint}>
          You can submit once. Grading runs in the background, so you can start the next test straight away.
        </span>
      </div>
    </>
  );
}

function Submitted({
  status,
  questions,
  html,
  answerHtml,
  initial,
  submittedHtml,
  error,
  below,
}: {
  status: GradingStatus;
  questions: TestQuestion[];
  html: Record<string, string>;
  answerHtml: Record<string, string>;
  initial: Record<string, Draft>;
  submittedHtml: Record<string, string>;
  error?: string | null;
  below?: (q: TestQuestion) => ReactNode;
}) {
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setRevealed((r) => {
      const n = new Set(r);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <>
      {(status === 'queued' || status === 'grading') && (
        <div className={s.generating} data-testid="grading-banner">
          <p className={s.muted}>
            Grading… You can start the next test; feedback appears here when it is ready.
          </p>
          {status === 'queued' && error && (
            <p className={s.hint} data-testid="grading-retrying">
              The last attempt failed; retrying automatically.
            </p>
          )}
        </div>
      )}
      {status === 'chat' && (
        <div className={s.generating} data-testid="grading-banner">
          <p className={s.muted}>
            Submitted. This course is graded in chat: ask the assistant to grade this test.
          </p>
        </div>
      )}
      <ol className={s.questions}>
        {questions.map((q) => {
          const choice = initial[q.id]?.choice;
          return (
            <li
              key={q.id}
              className={s.question}
              data-testid="test-question"
              data-qtype={q.type ?? undefined}
            >
              <div className={s.qHead}>
                <span className={s.qNum}>Q{q.n}</span>
                <span className={s.hint}>
                  {q.type ? `${q.type} · ` : ''}
                  {q.points} pt{q.points === 1 ? '' : 's'}
                  {q.concept ? ` · ${q.concept}` : ''}
                </span>
              </div>
              <MarkdownView html={html[q.id] ?? ''} />
              <div className={s.submitted} data-testid="submitted-answer">
                {choice && <p className={s.hint}>Your choice: {choice}</p>}
                {submittedHtml[q.id] ? (
                  <MarkdownView html={submittedHtml[q.id] ?? ''} />
                ) : (
                  <p className={s.muted}>No answer given.</p>
                )}
              </div>
              <div className={s.qActions}>
                <button type="button" className={s.chip} onClick={() => toggle(q.id)}>
                  <Icon icon={revealed.has(q.id) ? EyeOff : Eye} />{' '}
                  {revealed.has(q.id) ? 'Hide answer' : 'Reveal answer'}
                </button>
              </div>
              {revealed.has(q.id) && (
                <div className={s.answer} data-testid="model-answer">
                  <span className={s.answerLabel}>Model answer</span>
                  <MarkdownView html={answerHtml[q.id] ?? ''} />
                </div>
              )}
              {below?.(q)}
            </li>
          );
        })}
      </ol>
    </>
  );
}
