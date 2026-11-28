import { describe, expect, it } from 'vitest';
import { inDocumentScope } from './document-thread';

const t = (documentId: string | null, assignmentQuestionId: string | null) => ({
  documentId,
  assignmentQuestionId,
});

describe('inDocumentScope', () => {
  it('matches that document without a question', () => {
    expect(inDocumentScope(t('d1', null), 'd1')).toBe(true);
  });
  it('rejects another document and a project-level thread', () => {
    expect(inDocumentScope(t('d2', null), 'd1')).toBe(false);
    expect(inDocumentScope(t(null, null), 'd1')).toBe(false);
  });
  it('rejects a thread scoped to a homework question', () => {
    expect(inDocumentScope(t('d1', 'q1'), 'd1')).toBe(false);
  });
});
