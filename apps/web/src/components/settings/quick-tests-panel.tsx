'use client';

import {
  CLASSIFY_CHOICES,
  CLASSIFY_FORMATS,
  type ClassifyFormat,
  type CourseType,
  DEFAULT_CLASSIFY_FORMAT,
  type GradingMode,
} from '@quire/shared';
import { useState, useTransition } from 'react';
import { setQuickTestSettingsAction } from '@/app/actions/projects';
import s from './settings.module.css';

const FORMAT_LABEL: Record<ClassifyFormat, string> = {
  'prove-refute-open': 'Prove / refute / open',
  'true-false-reason': 'True / false, with a reason',
  design: 'Design (Idea · Algorithm · Correctness · Time)',
};

const GRADING_OPTIONS: { value: GradingMode; label: string }[] = [
  { value: 'in-app', label: 'In Quire (background)' },
  { value: 'chat', label: 'In chat (the assistant grades through MCP)' },
];

function choicesHint(format: ClassifyFormat): string {
  const choices = CLASSIFY_CHOICES[format];
  return choices ? choices.join(' · ') : 'No fixed choices';
}

/**
 * Course Settings: classify-question format and grading mode for quick tests. PER COURSE, shared by everyone
 * with access to the course (neither system-wide nor per-user).
 */
export function QuickTestsPanel({
  slug,
  courseType,
  classifyFormat,
  gradingMode,
}: {
  slug: string;
  courseType: CourseType;
  classifyFormat?: ClassifyFormat;
  gradingMode: GradingMode;
}) {
  const [format, setFormat] = useState<ClassifyFormat | null>(classifyFormat ?? null);
  const [grading, setGrading] = useState<GradingMode>(gradingMode);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const defaultFormat = DEFAULT_CLASSIFY_FORMAT[courseType];

  function save(
    patch: { classifyFormat?: ClassifyFormat | null; gradingMode?: GradingMode },
    revert: () => void,
  ) {
    setError(null);
    start(async () => {
      let res: Awaited<ReturnType<typeof setQuickTestSettingsAction>>;
      try {
        res = await setQuickTestSettingsAction(slug, patch);
      } catch {
        res = { error: 'Could not save the setting.' };
      }
      if (res.error) {
        revert();
        setError(res.error);
      }
    });
  }

  function chooseFormat(next: ClassifyFormat | null) {
    if (next === format) return;
    const prev = format;
    setFormat(next);
    save({ classifyFormat: next }, () => setFormat(prev));
  }

  function chooseGrading(next: GradingMode) {
    if (next === grading) return;
    const prev = grading;
    setGrading(next);
    save({ gradingMode: next }, () => setGrading(prev));
  }

  const formatOptions: { value: ClassifyFormat | null; label: string; hint: string }[] = [
    {
      value: null,
      label: `Course type default (${FORMAT_LABEL[defaultFormat]})`,
      hint: choicesHint(defaultFormat),
    },
    ...CLASSIFY_FORMATS.map((f) => ({ value: f, label: FORMAT_LABEL[f], hint: choicesHint(f) })),
  ];

  return (
    <section
      className={s.section}
      data-testid="quick-tests-settings"
      data-classify={format ?? 'default'}
      data-grading={grading}
    >
      <h2 className={s.h2}>Quick tests</h2>
      <p className={s.help}>
        Per course, shared by everyone with access to it. Applies to quick tests created from now on; existing
        tests keep theirs.
      </p>
      <div className={s.radios} role="radiogroup" aria-label="Classify question format">
        {formatOptions.map((o) => (
          <label key={o.value ?? 'default'} className={s.radio} data-active={format === o.value}>
            <input
              type="radio"
              name="quick-tests-classify"
              value={o.value ?? ''}
              checked={format === o.value}
              disabled={pending}
              onChange={() => chooseFormat(o.value)}
            />
            <span>
              <strong>{o.label}</strong>
              <span className={s.help}>{o.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <div className={s.radios} role="radiogroup" aria-label="Grading">
        {GRADING_OPTIONS.map((o) => (
          <label key={o.value} className={s.radio} data-active={grading === o.value}>
            <input
              type="radio"
              name="quick-tests-grading"
              value={o.value}
              checked={grading === o.value}
              disabled={pending}
              onChange={() => chooseGrading(o.value)}
            />
            <span>
              <strong>{o.label}</strong>
            </span>
          </label>
        ))}
      </div>
      {error && (
        <p className={s.help} role="alert" data-testid="quick-tests-error">
          {error}
        </p>
      )}
    </section>
  );
}
