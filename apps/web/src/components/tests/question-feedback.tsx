import type { Verdict } from '@quire/shared';
import { MarkdownView } from '@/components/documents/markdown-view';
import s from './tests.module.css';

const LABEL: Record<Verdict, string> = {
  correct: 'Correct',
  partial: 'Partly right',
  incorrect: 'Incorrect',
};

export interface QuestionFeedbackData {
  verdict: Verdict;
  score: number;
  commentHtml: string;
  /** Empty when the grader had nothing to fix. */
  fixHtml: string;
}

/** The grader's feedback on one answer: verdict chip with score out of 5, the comment, and the fix when there is one. */
export function QuestionFeedback({ verdict, score, commentHtml, fixHtml }: QuestionFeedbackData) {
  return (
    <div className={s.feedback} data-testid="question-feedback" data-verdict={verdict}>
      <span className={s.verdict} data-verdict={verdict}>
        {LABEL[verdict]} · {score}/5
      </span>
      <MarkdownView html={commentHtml} />
      {fixHtml && (
        <div className={s.fix}>
          <strong>Fix:</strong>
          <MarkdownView html={fixHtml} />
        </div>
      )}
    </div>
  );
}
