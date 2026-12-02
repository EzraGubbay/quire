'use client';

import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';

interface EditState {
  /** Edit mode: edit buttons show only while it is on. It is off on every visit and is never stored. */
  editing: boolean;
  setEditing: (on: boolean) => void;
  /** The polite status line in the header ("Accepted.", "Saved.", a conflict message). */
  status: string;
  setStatus: (text: string) => void;
}

// Outside a provider (editing not available) the views see edit mode off and render no edit buttons.
const OFF: EditState = { editing: false, setEditing: () => {}, status: '', setStatus: () => {} };
const EditContext = createContext<EditState>(OFF);

export function EditProvider({ children }: { children: ReactNode }) {
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState('');
  const value = useMemo<EditState>(() => ({ editing, setEditing, status, setStatus }), [editing, status]);
  return <EditContext.Provider value={value}>{children}</EditContext.Provider>;
}

export const useEdit = (): EditState => useContext(EditContext);
