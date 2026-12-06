'use client';

import { Button, Card, CardRow, Icon } from '@ezragubbay/folio';
import { type GradingStatus, type LearnedThrough, PRACTICE_EXAMS_REQUIRED } from '@quire/shared';
import { GraduationCap, ListChecks, Sparkles, Zap } from 'lucide-react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import {
  estimateQuickTestAction,
  estimateTestAction,
  startQuickTestAction,
  startTestAction,
} from '@/app/actions/tests';
import { useProject } from '@/components/project-context';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { PollWhile } from '@/components/ui/poll-while';
import type { Session, Test } from '@/db/schema';
import type { TestEstimate } from '@/lib/ai/tests';
import s from './tests.module.css';

export type GradingSummary = Record<string, { status: GradingStatus; score: number | null; max: number }>;

/** The History status of a ready quick test, from its submission (if any). */
function quickLabel(status: GradingStatus | undefined): string {
  switch (status) {
    case undefined:
      return 'ready to take';
    case 'draft':
      return 'in progress';
    case 'queued':
    case 'grading':
      return 'grading…';
    case 'chat':
      return 'grade in chat';
    case 'failed':
      return 'grading failed';
    case 'done':
      return 'marked';
  }
}

/** A graded quick test shows its grading score next to "marked". */
function markedLabel(t: Test, g: GradingSummary[string] | undefined): string {
  return t.format === 'quick' && g?.score != null ? `marked · ${g.score}/${g.max}` : 'marked';
}

const fmt = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export function TestsList({
  slug,
  tests,
  sessions,
  quickSessions,
  learnedThrough,
  practiceExams,
  weeksSinceTriweekly,
  canGenerate,
  grading,
}: {
  slug: string;
  tests: Test[];
  sessions: Session[];
  quickSessions: Session[];
  learnedThrough: LearnedThrough;
  practiceExams: number;
  weeksSinceTriweekly: number | null;
  canGenerate: boolean;
  /** Submission state per quick-test id. */
  grading: GradingSummary;
}) {
  const { base } = useProject();
  const router = useRouter();
  const [quickOpen, setQuickOpen] = useState(false);
  const [weeklyOpen, setWeeklyOpen] = useState(false);
  const [triOpen, setTriOpen] = useState(false);
  const generating = tests.some((t) => t.status === 'generating');
  const grader = Object.values(grading).some((g) => g.status === 'queued' || g.status === 'grading');
  const triReady = practiceExams >= PRACTICE_EXAMS_REQUIRED;
  const nudge = triReady && (weeksSinceTriweekly === null || weeksSinceTriweekly >= 3);
  return (
    <div className={s.wrap} data-testid="tests-list">
      <PollWhile active={generating || grader} />
      <header className={s.head}>
        <div>
          <h1 className={s.title}>Tests</h1>
          <p className={s.sub}>
            Generated from your notes and slides, taken on paper, marked by you. Failed questions become a
            re-read list.
          </p>
        </div>
      </header>
      {canGenerate && (
        <div className={s.generators}>
          <Card title="Quick test" action={<Icon icon={Zap} />}>
            <p className={s.muted}>
              Five short questions on what you just learned: recall plus two exam-style classify questions.
              Answer, submit, move on.
            </p>
            <div>
              <Button
                variant="primary"
                size="sm"
                icon={<Icon icon={Sparkles} />}
                onClick={() => setQuickOpen(true)}
                disabled={quickSessions.length === 0}
              >
                Quick test
              </Button>
              {quickSessions.length === 0 && (
                <span className={s.hint}>
                  {' '}
                  {sessions.length === 0 ? 'Add a lecture first.' : 'Mark a lecture as learned first.'}
                </span>
              )}
            </div>
          </Card>
          <Card title="Weekly test" action={<Icon icon={ListChecks} />}>
            <p className={s.muted}>
              Recall of specific lectures or recitations. Dry questions are fine; the point is to trigger
              memory.
            </p>
            <div>
              <Button
                variant="primary"
                size="sm"
                icon={<Icon icon={Sparkles} />}
                onClick={() => setWeeklyOpen(true)}
                disabled={sessions.length === 0}
              >
                Weekly test
              </Button>
              {sessions.length === 0 && <span className={s.hint}> Add a lecture first.</span>}
            </div>
          </Card>
          <Card title="Tri-weekly test" action={<Icon icon={GraduationCap} />}>
            <p className={s.muted}>
              Exam style and difficulty over everything so far, modelled on the practice exams without copying
              them.
            </p>
            <div>
              <Button
                variant="primary"
                size="sm"
                icon={<Icon icon={Sparkles} />}
                onClick={() => setTriOpen(true)}
                disabled={!triReady}
                title={
                  triReady
                    ? undefined
                    : `Needs ${PRACTICE_EXAMS_REQUIRED} practice exams in Documents › Practice Exams`
                }
              >
                Tri-weekly test
              </Button>
              <span className={s.hint} data-testid="practice-count">
                {' '}
                {practiceExams}/{PRACTICE_EXAMS_REQUIRED} practice exams
                {!triReady && (
                  <>
                    {' · '}
                    <NextLink href={`${base}/documents`}>add them in Documents</NextLink>
                  </>
                )}
              </span>
              {nudge && (
                <p className={s.nudge}>
                  {weeksSinceTriweekly === null
                    ? 'No tri-weekly test yet.'
                    : `${weeksSinceTriweekly} weeks since the last one.`}
                </p>
              )}
            </div>
          </Card>
        </div>
      )}
      {tests.length === 0 ? (
        <EmptyState title="No tests yet">
          {canGenerate
            ? 'Generate a weekly test from the lectures you want to rehearse.'
            : 'Tests are generated on an iPad or laptop; past tests appear here.'}
        </EmptyState>
      ) : (
        <Card title="History" action={<span className={s.hint}>{tests.length}</span>}>
          {tests.map((t) => (
            <CardRow
              key={t.id}
              icon={
                <Icon icon={t.format === 'quick' ? Zap : t.kind === 'weekly' ? ListChecks : GraduationCap} />
              }
              title={<NextLink href={`${base}/tests/${t.id}`}>{t.title}</NextLink>}
              meta={
                <span data-testid="test-meta" data-grading={grading[t.id]?.status}>
                  {[
                    t.format === 'quick' ? 'quick' : t.kind === 'weekly' ? 'weekly' : 'tri-weekly',
                    t.status === 'generating'
                      ? 'generating…'
                      : t.status === 'failed'
                        ? 'failed'
                        : t.status === 'marked'
                          ? markedLabel(t, grading[t.id])
                          : t.format === 'quick'
                            ? grading[t.id]?.status === 'done'
                              ? markedLabel(t, grading[t.id])
                              : quickLabel(grading[t.id]?.status)
                            : 'ready to take',
                    fmt(t.createdAt),
                  ].join(' · ')}
                </span>
              }
            />
          ))}
        </Card>
      )}
      <GenerateDialog
        slug={slug}
        kind="quick"
        sessions={quickSessions}
        learnedThrough={learnedThrough}
        open={quickOpen}
        onClose={() => setQuickOpen(false)}
        onStarted={(id) => router.push(`${base}/tests/${id}`)}
      />
      <GenerateDialog
        slug={slug}
        kind="weekly"
        sessions={sessions}
        learnedThrough={learnedThrough}
        open={weeklyOpen}
        onClose={() => setWeeklyOpen(false)}
        onStarted={(id) => router.push(`${base}/tests/${id}`)}
      />
      <GenerateDialog
        slug={slug}
        kind="triweekly"
        sessions={[]}
        learnedThrough={learnedThrough}
        open={triOpen}
        onClose={() => setTriOpen(false)}
        onStarted={(id) => router.push(`${base}/tests/${id}`)}
      />
    </div>
  );
}

function GenerateDialog({
  slug,
  kind,
  sessions,
  learnedThrough,
  open,
  onClose,
  onStarted,
}: {
  slug: string;
  kind: 'weekly' | 'triweekly' | 'quick';
  sessions: Session[];
  learnedThrough: LearnedThrough;
  open: boolean;
  onClose: () => void;
  onStarted: (id: string) => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [estimate, setEstimate] = useState<TestEstimate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ids = [...picked];
  const { lecture: lectureMark, recitation: recitationMark } = learnedThrough;
  useEffect(() => {
    if (!open) return;
    setError(null);
    if (kind === 'quick') {
      // `sessions` is already the learned list: the latest lecture, else the latest recitation.
      const latest = (k: Session['kind']) =>
        [...sessions].filter((x) => x.kind === k).sort((a, b) => b.number - a.number)[0];
      const pick = latest('lecture') ?? latest('recitation');
      setPicked(new Set(pick ? [pick.id] : []));
      return;
    }
    // With a learned-through marker: every session learned so far (only for kinds that have a marker).
    // Without one: the most recent lecture.
    if (lectureMark !== null || recitationMark !== null) {
      const learned = sessions.filter((x) => {
        const through = x.kind === 'lecture' ? lectureMark : recitationMark;
        return through !== null && x.number <= through;
      });
      setPicked(new Set(learned.map((x) => x.id)));
      return;
    }
    const latest = [...sessions].filter((x) => x.kind === 'lecture').sort((a, b) => b.number - a.number)[0];
    setPicked(new Set(latest ? [latest.id] : []));
  }, [open, kind, sessions, lectureMark, recitationMark]);
  useEffect(() => {
    if (!open) return;
    if (kind !== 'triweekly' && ids.length === 0) {
      setEstimate(null);
      return;
    }
    setEstimate(null);
    (kind === 'quick' ? estimateQuickTestAction(slug, ids) : estimateTestAction(slug, kind, ids))
      .then(setEstimate)
      .catch((e: Error) => setError(e.message));
    // biome-ignore lint/correctness/useExhaustiveDependencies: ids is derived from picked; the joined key is the trigger
  }, [open, kind, slug, ids.join(',')]);
  const submit = () =>
    start(async () => {
      const res = await (kind === 'quick'
        ? startQuickTestAction(slug, ids)
        : startTestAction(slug, kind, ids));
      if (res.error || !res.testId) {
        setError(res.error ?? 'Could not start');
        return;
      }
      onClose();
      onStarted(res.testId);
    });
  return (
    <Dialog
      open={open}
      title={kind === 'quick' ? 'Quick test' : kind === 'weekly' ? 'Weekly test' : 'Tri-weekly test'}
      onClose={onClose}
    >
      <div className={s.form}>
        {kind !== 'triweekly' ? (
          <fieldset className={s.fieldset}>
            <legend className={s.legend}>
              {kind === 'quick' ? 'Learned sessions to cover' : 'Sessions to cover'}
            </legend>
            <div className={s.picker}>
              {sessions.map((x) => (
                <label key={x.id} className={s.pick} data-active={picked.has(x.id)}>
                  <input
                    type="checkbox"
                    checked={picked.has(x.id)}
                    onChange={(e) => {
                      const next = new Set(picked);
                      if (e.target.checked) next.add(x.id);
                      else next.delete(x.id);
                      setPicked(next);
                    }}
                  />
                  <span>
                    {x.kind === 'lecture' ? 'Lecture' : 'Recitation'} {x.number}
                    {x.title ? ` — ${x.title}` : ''}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className={s.muted}>
            Covers every lecture and recitation so far. Uses your synthesized notes (raw where none), the
            slides of sessions without notes, the practice exams and your homework feedback.
          </p>
        )}
        <p className={s.estimate} data-testid="test-estimate">
          {error
            ? error
            : estimate
              ? `${estimate.model} · about $${estimate.costUsd.toFixed(2)} (${Math.round(estimate.inputTokens / 1000)}k tokens in). ${
                  kind === 'quick'
                    ? 'Five questions; they appear in under a minute.'
                    : 'The test appears in a minute or two; you take it on paper or in a pen app, then mark it here.'
                }`
              : kind !== 'triweekly' && ids.length === 0
                ? 'Pick at least one session.'
                : 'Estimating…'}
        </p>
        <DialogActions>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="primary" disabled={pending || !estimate} onClick={submit}>
            {pending ? 'Starting…' : 'Generate'}
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}
