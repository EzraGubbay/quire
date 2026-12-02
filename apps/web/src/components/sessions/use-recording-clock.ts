'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  type ClockState,
  clockSeconds,
  nextSpeed,
  pauseClock,
  readClock,
  setClockSpeed,
  setClockTime,
  startClock,
} from '@/core/companion/clock';

const clockKey = (sessionId: string) => `quire.companion.clock.${sessionId}`;
const SPEED_KEY = 'quire.companion.speed';
const FRESH: ClockState = { base: 0, startedAt: null, speed: 1 };

function load(sessionId: string): ClockState {
  try {
    const stored = readClock(localStorage.getItem(clockKey(sessionId)));
    if (stored) return stored;
    const speed = readClock(JSON.stringify({ ...FRESH, speed: Number(localStorage.getItem(SPEED_KEY)) }));
    return speed ?? FRESH;
  } catch {
    return FRESH;
  }
}

/**
 * The watch clock of one session, kept per device in localStorage (read after mount, so the server and first client
 * render agree). The time is computed from the wall clock on every render; the one-second interval only asks for a
 * re-render, and only while the clock runs and the page is visible. Coming back to the tab re-renders at once.
 */
export function useRecordingClock(sessionId: string) {
  const [state, setState] = useState<ClockState>(FRESH);
  const [ready, setReady] = useState(false);
  const [, setTick] = useState(0);

  useEffect(() => {
    setState(load(sessionId));
    setReady(true);
  }, [sessionId]);

  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(clockKey(sessionId), JSON.stringify(state));
      localStorage.setItem(SPEED_KEY, String(state.speed));
    } catch {}
  }, [ready, sessionId, state]);

  const running = state.startedAt !== null;
  useEffect(() => {
    if (!running) return;
    const bump = () => setTick((n) => n + 1);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') bump();
    }, 1000);
    document.addEventListener('visibilitychange', bump);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', bump);
    };
  }, [running]);

  const toggle = useCallback(
    () => setState((s) => (s.startedAt === null ? startClock(s, Date.now()) : pauseClock(s, Date.now()))),
    [],
  );
  const cycleSpeed = useCallback(() => setState((s) => setClockSpeed(s, nextSpeed(s.speed), Date.now())), []);
  const setSpeed = useCallback((speed: number) => setState((s) => setClockSpeed(s, speed, Date.now())), []);
  const setTime = useCallback((t: number) => setState((s) => setClockTime(s, t, Date.now())), []);

  return {
    running,
    speed: state.speed,
    /** The current recording time in whole seconds. */
    seconds: clockSeconds(state, Date.now()),
    toggle,
    cycleSpeed,
    setSpeed,
    setTime,
  };
}
