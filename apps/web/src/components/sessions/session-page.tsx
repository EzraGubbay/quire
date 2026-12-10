'use client';

import { Button, Icon } from '@ezragubbay/folio';
import type { SessionKind } from '@quire/shared';
import { ArrowLeft, FolderInput, Trash2, Upload } from 'lucide-react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { deleteDeckAction } from '@/app/actions/sessions';
import { DocumentView } from '@/components/documents/document-view';
import { useProject } from '@/components/project-context';
import { EmptyState } from '@/components/ui/empty-state';
import { useUploads } from '@/components/uploads/upload-provider';
import type { Annotation, Document, Note, Session } from '@/db/schema';
import type { CompanionView } from '@/lib/session-companions';
import type { SessionWithDocuments } from '@/lib/sessions';
import { SessionCompanionPanel } from './companion-panel';
import { MoveDeckDialog } from './move-deck-dialog';
import { SessionNotePane } from './session-note-pane';
import s from './sessions.module.css';

const TAB: Record<SessionKind, string> = { lecture: 'lectures', recitation: 'recitations' };
const LABEL: Record<SessionKind, string> = { lecture: 'Lecture', recitation: 'Recitation' };

export function SessionPage({
  slug,
  session,
  sessions,
  doc,
  annotations,
  note,
  linkTargets,
  macros,
  split,
  canAnnotate,
  lite,
  platform,
  canSynthesize,
  companion,
}: {
  slug: string;
  session: SessionWithDocuments;
  /** Every session in the project — targets for the "move deck" picker. */
  sessions: Session[];
  /** The deck shown; null when the session has no file yet. */
  doc: Document | null;
  annotations: Annotation[];
  note: Note | null;
  linkTargets: string[];
  macros: string[];
  /** Side-by-side note pane (feature sessions.split). */
  split: boolean;
  canAnnotate: boolean;
  lite: boolean;
  platform: 'phone' | 'tablet' | 'desktop';
  canSynthesize: boolean;
  /** The recording companion; null when the session has none. */
  companion: CompanionView | null;
}) {
  const { base } = useProject();
  const router = useRouter();
  const [page, setPage] = useState(doc?.lastPage ?? 1);
  const [deleting, startDelete] = useTransition();
  const [moving, setMoving] = useState<Document | null>(null);
  const title = `${LABEL[session.kind]} ${session.number}${session.title ? ` — ${session.title}` : ''}`;
  const backHref = `${base}/${TAB[session.kind]}`;
  const deleteDeck = (d: Document) => {
    if (!window.confirm(`Delete the deck “${d.title}”? The file is removed; your notes stay.`)) return;
    startDelete(() => deleteDeckAction(slug, d.id));
  };
  // Rendered outside the deck branch (#162): moving the last deck revalidates this page into the no-deck view,
  // and a dialog inside the deck branch would unmount there, losing its attach warning. Both returns below are a
  // fragment with this dialog as the keyed second child, so React keeps the same instance across the switch.
  const moveDialog = moving && (
    <MoveDeckDialog
      key="move-deck"
      slug={slug}
      doc={{ id: moving.id, title: moving.title }}
      sessions={sessions}
      currentSessionId={session.id}
      onClose={() => setMoving(null)}
    />
  );
  if (!doc)
    return (
      <>
        <NoDeck slug={slug} session={session} backHref={backHref} title={title} companion={companion} />
        {moveDialog}
      </>
    );
  const aside = split
    ? {
        label: 'Note',
        onPage: setPage,
        node: (
          <SessionNotePane
            slug={slug}
            sessionId={session.id}
            note={note}
            deckTitle={doc.title}
            currentPage={page}
            linkTargets={linkTargets}
            macros={macros}
            canSynthesize={canSynthesize}
          />
        ),
      }
    : undefined;
  return (
    <>
      <div style={{ display: 'contents' }} data-testid="session-page">
        <div className={s.deckSwitch} data-testid="deck-switch">
          {session.documents.map((d) => (
            <span key={d.id} className={s.deckChipWrap} data-active={d.id === doc.id || undefined}>
              {session.documents.length > 1 ? (
                <NextLink
                  href={`${backHref}/${session.id}?doc=${d.id}`}
                  className={s.deckChip}
                  data-active={d.id === doc.id || undefined}
                >
                  {d.title}
                </NextLink>
              ) : (
                <span className={s.deckChip}>{d.title}</span>
              )}
              {!lite && (
                <button
                  type="button"
                  className={s.deckDel}
                  title={`Move deck ${d.title} to another ${LABEL[session.kind].toLowerCase()}`}
                  aria-label={`Move deck ${d.title}`}
                  onClick={() => setMoving(d)}
                >
                  <Icon icon={FolderInput} />
                </button>
              )}
              <button
                type="button"
                className={s.deckDel}
                disabled={deleting}
                title={`Delete deck ${d.title}`}
                aria-label={`Delete deck ${d.title}`}
                onClick={() => deleteDeck(d)}
              >
                <Icon icon={Trash2} />
              </button>
            </span>
          ))}
        </div>
        <SessionCompanionPanel
          slug={slug}
          sessionId={session.id}
          companion={companion}
          deck={doc ? { id: doc.id, title: doc.title } : null}
          heading={title}
        />
        <DocumentView
          key={doc.id}
          slug={slug}
          document={doc}
          annotations={annotations}
          html=""
          linkTargets={linkTargets}
          canAnnotate={canAnnotate}
          lite={lite}
          platform={platform}
          aside={aside}
          backHref={backHref}
          backLabel={`${LABEL[session.kind]}s`}
        />
        {!split && note && (
          <NextLink href={`${base}/notes/${note.slug}`} className={s.noteLink}>
            Open the raw note
          </NextLink>
        )}
        {!split && !note && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => router.push(`${base}/notes?new=1`)}
            className={s.noteLink}
          >
            Take notes
          </Button>
        )}
      </div>
      {moveDialog}
    </>
  );
}

function NoDeck({
  slug,
  session,
  backHref,
  title,
  companion,
}: {
  slug: string;
  session: SessionWithDocuments;
  backHref: string;
  title: string;
  companion: CompanionView | null;
}) {
  const { enqueue } = useUploads();
  const input = useRef<HTMLInputElement>(null);
  const submit = () => {
    const el = input.current;
    if (!el?.files) return;
    for (const file of Array.from(el.files)) {
      enqueue({
        name: file.name,
        url: `/api/projects/${encodeURIComponent(slug)}/sessions/${encodeURIComponent(session.id)}/deck`,
        // Raw body, not multipart: the server streams it to disk instead of parsing it in memory.
        body: file,
        headers: {
          'content-type': 'application/octet-stream',
          'x-upload-name': encodeURIComponent(file.name),
        },
      });
    }
    el.value = '';
  };
  return (
    <div className={s.wrap}>
      <div className={s.head}>
        <div>
          <NextLink href={backHref} className={s.back}>
            <Icon icon={ArrowLeft} /> {LABEL[session.kind]}s
          </NextLink>
          <h1 className={s.title}>{title}</h1>
        </div>
      </div>
      <SessionCompanionPanel
        slug={slug}
        sessionId={session.id}
        companion={companion}
        deck={null}
        heading={title}
      />
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Deck files"
        accept=".pdf,.pptx,.ppt,.key,.odp,application/pdf"
        onChange={submit}
      />
      <EmptyState
        title="No deck yet"
        actions={
          <Button variant="primary" icon={<Icon icon={Upload} />} onClick={() => input.current?.click()}>
            Attach a deck (PDF or PPTX)
          </Button>
        }
      >
        Attach the slides to read them here beside your notes.
      </EmptyState>
    </div>
  );
}
