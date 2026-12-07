// The recording watch clock: pure arithmetic, no timers. The shown time is always computed from the wall clock as
// `base + elapsed * speed`, never accumulated, so a tab that was suspended or reloaded still shows the right time.
import { MAX_RECORDING_SECONDS } from '@quire/shared';

export const SPEEDS = [1, 1.25, 1.5, 1.75, 2] as const;

export interface ClockState {
  /** Recording seconds at `startedAt` (or the frozen time while paused). */
  base: number;
  /** Epoch ms when the clock last started running; null while paused. */
  startedAt: number | null;
  speed: number;
}

const clamp = (t: number) => Math.min(MAX_RECORDING_SECONDS, Math.max(0, t));

function exact(s: ClockState, nowMs: number): number {
  if (s.startedAt === null) return clamp(s.base);
  return clamp(s.base + (Math.max(0, nowMs - s.startedAt) / 1000) * s.speed);
}

/** The current recording time in whole seconds, between 0 and 12 h. */
export function clockSeconds(s: ClockState, nowMs: number): number {
  return Math.floor(exact(s, nowMs));
}

export const startClock = (s: ClockState, nowMs: number): ClockState =>
  s.startedAt === null ? { ...s, startedAt: nowMs } : s;

/** Freezes the clock at the time it shows now (fractions kept, so a resume does not lose them). */
export const pauseClock = (s: ClockState, nowMs: number): ClockState => ({
  ...s,
  base: exact(s, nowMs),
  startedAt: null,
});

/** Changes the speed from now on; the shown time does not jump. */
export const setClockSpeed = (s: ClockState, speed: number, nowMs: number): ClockState => ({
  base: exact(s, nowMs),
  startedAt: s.startedAt === null ? null : nowMs,
  speed,
});

/** Moves the clock to `seconds`, keeping it running or paused. */
export const setClockTime = (s: ClockState, seconds: number, nowMs: number): ClockState => ({
  ...s,
  base: clamp(seconds),
  startedAt: s.startedAt === null ? null : nowMs,
});

/** The next speed in `SPEEDS`, wrapping to the first. An unknown speed goes to 1x. */
export function nextSpeed(speed: number): number {
  const i = SPEEDS.indexOf(speed as (typeof SPEEDS)[number]);
  return SPEEDS[(i + 1) % SPEEDS.length] ?? 1;
}

/** Reads a stored clock, or null for junk, NaN, out-of-range values or an unknown speed. */
export function readClock(raw: string | null): ClockState | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const { base, startedAt, speed } = v as Record<string, unknown>;
  if (typeof base !== 'number' || !Number.isFinite(base) || base < 0 || base > MAX_RECORDING_SECONDS) {
    return null;
  }
  if (startedAt !== null && (typeof startedAt !== 'number' || !Number.isFinite(startedAt) || startedAt < 0)) {
    return null;
  }
  if (typeof speed !== 'number' || !(SPEEDS as readonly number[]).includes(speed)) return null;
  return { base, startedAt, speed };
}
