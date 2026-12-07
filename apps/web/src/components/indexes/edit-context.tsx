'use client';

import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';

interface EditState {
  /** Edit mode: edit buttons show only while it is on. It is off on every visit and is never stored. */
  editing: boolean;
  setEditing: (on: boolean) => void;
  /** The polite status line in the header ("Accepted.", "Saved.", a conflict message). */
  status: string;
  setStatus: (text: string) => void;
  /** The entry key being edited (`title` for the index title), or null when no editor is open. */
  target: string | null;
  openEditor: (key: string) => void;
  closeEditor: () => void;
}

// Outside a provider (editing not available) the views see edit mode off and render no edit buttons.
const OFF: EditState = {
  editing: false,
  setEditing: () => {},
  status: '',
  setStatus: () => {},
  target: null,
  openEditor: () => {},
  closeEditor: () => {},
};
const EditContext = createContext<EditState>(OFF);

export function EditProvider({ children }: { children: ReactNode }) {
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const value = useMemo<EditState>(
    () => ({
      editing,
      setEditing,
      status,
      setStatus,
      target,
      openEditor: setTarget,
      closeEditor: () => setTarget(null),
    }),
    [editing, status, target],
  );
  return <EditContext.Provider value={value}>{children}</EditContext.Provider>;
}

export const useEdit = (): EditState => useContext(EditContext);
