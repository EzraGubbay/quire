'use client';

import { Pencil } from 'lucide-react';
import { useEdit } from './edit-context';
import s from './indexes.module.css';

/**
 * Opens the editor for one entry. It renders nothing unless edit mode is on, so a view that is not inside an
 * EditProvider (editing unavailable) never shows it. `label` names the entry for screen readers ("Edit <label>").
 */
export function EditEntryButton({ entryKey, label }: { entryKey: string; label: string }) {
  const { editing, openEditor } = useEdit();
  if (!editing) return null;
  return (
    <button
      type="button"
      className={s.editButton}
      aria-label={`Edit ${label}`}
      data-edit={entryKey}
      onClick={(e) => {
        // Some buttons sit inside a <summary> or a clickable cell; opening the editor must not also toggle those.
        e.preventDefault();
        e.stopPropagation();
        openEditor(entryKey);
      }}
    >
      <Pencil size={12} aria-hidden="true" /> Edit
    </button>
  );
}
