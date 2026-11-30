// Preload for the sign-in helper panel (bar.html). Exposes only the few channels the panel needs; the panel is
// a local trusted file, so these channels are never reachable from the Pi-served Quire page (whose preload
// exposes a different, smaller surface).
import { contextBridge, ipcRenderer } from 'electron';

export interface LemidaBarApi {
  status(): Promise<{ available: boolean; hasUsername: boolean; hasPassword: boolean; hasTotp: boolean }>;
  currentTotp(): Promise<{ code: string; secondsRemaining: number } | null>;
  fill(field: 'auto' | 'username' | 'password' | 'totp'): Promise<{ filled: boolean; step?: string }>;
  openSettings(): Promise<void>;
  /** Sign in with a passkey in an installed browser; resolves when that hand-off ends. */
  passkey(): Promise<{ ok: boolean; reason?: string; browser?: string }>;
  /** Called when the login page reaches Microsoft's passkey step, which cannot work in that window. */
  onPasskeyHint(listener: () => void): void;
}

const api: LemidaBarApi = {
  status: () => ipcRenderer.invoke('lemida-creds:status'),
  currentTotp: () => ipcRenderer.invoke('lemida-creds:current-totp'),
  fill: (field) => ipcRenderer.invoke('lemida-fill', { field }),
  openSettings: () => ipcRenderer.invoke('lemida-creds:open-settings'),
  passkey: () => ipcRenderer.invoke('lemida-passkey:start'),
  onPasskeyHint: (listener) => {
    ipcRenderer.on('lemida-bar:passkey-hint', () => listener());
  },
};

contextBridge.exposeInMainWorld('lemidaBar', api);
