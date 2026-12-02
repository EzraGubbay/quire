import { MAX_RECORDING_SECONDS } from '@quire/shared';
import { describe, expect, it } from 'vitest';
import {
  type ClockState,
  clockSeconds,
  nextSpeed,
  pauseClock,
  readClock,
  setClockSpeed,
  setClockTime,
  startClock,
} from './clock';

const T0 = 1_000_000;
const idle: ClockState = { base: 0, startedAt: null, speed: 1 };

describe('clock arithmetic', () => {
  it('adds elapsed wall time times the speed', () => {
    const s = startClock({ ...idle, speed: 1.5 }, T0);
    expect(clockSeconds(s, T0 + 60_000)).toBe(90);
  });

  it('freezes on pause and continues from there on resume', () => {
    const paused = pauseClock(startClock(idle, T0), T0 + 10_500);
    expect(clockSeconds(paused, T0 + 999_000)).toBe(10);
    const resumed = startClock(paused, T0 + 20_000);
    expect(clockSeconds(resumed, T0 + 25_500)).toBe(16);
  });

  it('does not jump when the speed changes mid-run', () => {
    const s = startClock(idle, T0);
    const faster = setClockSpeed(s, 2, T0 + 30_000);
    expect(clockSeconds(faster, T0 + 30_000)).toBe(30);
    expect(clockSeconds(faster, T0 + 40_000)).toBe(50);
  });

  it('keeps running or paused when the time is set', () => {
    const running = setClockTime(startClock(idle, T0), 750, T0 + 5_000);
    expect(running.startedAt).toBe(T0 + 5_000);
    expect(clockSeconds(running, T0 + 7_000)).toBe(752);
    const paused = setClockTime(idle, 750, T0);
    expect(paused.startedAt).toBeNull();
    expect(clockSeconds(paused, T0 + 7_000)).toBe(750);
  });

  it('clamps at 0 and at 12 h, and ignores a clock that reads from the future', () => {
    expect(clockSeconds(setClockTime(idle, -5, T0), T0)).toBe(0);
    expect(clockSeconds(setClockTime(idle, MAX_RECORDING_SECONDS + 99, T0), T0)).toBe(MAX_RECORDING_SECONDS);
    const s = startClock({ ...idle, base: MAX_RECORDING_SECONDS - 1, speed: 2 }, T0);
    expect(clockSeconds(s, T0 + 60_000)).toBe(MAX_RECORDING_SECONDS);
    expect(clockSeconds(startClock(idle, T0), T0 - 5_000)).toBe(0);
  });

  it('cycles the speeds and wraps', () => {
    expect(nextSpeed(1)).toBe(1.25);
    expect(nextSpeed(2)).toBe(1);
    expect(nextSpeed(3)).toBe(1);
  });
});

describe('readClock', () => {
  it('round-trips a stored clock', () => {
    const s: ClockState = { base: 12.5, startedAt: T0, speed: 1.75 };
    expect(readClock(JSON.stringify(s))).toEqual(s);
    expect(readClock(JSON.stringify(idle))).toEqual(idle);
  });

  it('rejects junk, negatives, NaN, out-of-range values and unknown speeds', () => {
    for (const raw of [
      null,
      '',
      'abc',
      '42',
      'null',
      '{}',
      JSON.stringify({ base: -1, startedAt: null, speed: 1 }),
      JSON.stringify({ base: MAX_RECORDING_SECONDS + 1, startedAt: null, speed: 1 }),
      JSON.stringify({ base: 0, startedAt: null, speed: 3 }),
      JSON.stringify({ base: 0, startedAt: 'x', speed: 1 }),
      JSON.stringify({ base: 0, startedAt: -4, speed: 1 }),
      '{"base":null,"startedAt":null,"speed":1}',
    ]) {
      expect(readClock(raw)).toBeNull();
    }
  });
});
