import type { CompanionMark } from '@quire/shared';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const action = vi.fn();
vi.mock('@/app/actions/session-companions', () => ({
  changeMarkAction: (...a: unknown[]) => action(...a),
}));

import { useMarks } from './use-marks';

const A = '123e4567-e89b-42d3-a456-426614174001';
const mark = (id: string, t: number): CompanionMark => ({ id, t, cleared: false });

beforeEach(() => {
  action.mockReset();
});

describe('useMarks', () => {
  it('shows an add at once as pending, then settles to the server list', async () => {
    let resolve: (v: unknown) => void = () => {};
    action.mockReturnValue(new Promise((r) => (resolve = r)));
    const { result } = renderHook(() => useMarks('demo', 's1', []));
    let id = '';
    act(() => {
      id = result.current.add(5);
    });
    expect(result.current.marks).toEqual([{ id, t: 5, cleared: false }]);
    expect(result.current.status[id]).toBe('pending');
    expect(action).toHaveBeenCalledWith('demo', 's1', { op: 'add', id, t: 5 });
    await act(async () => resolve({ marks: [{ id, t: 5, cleared: false }] }));
    expect(result.current.status[id]).toBeUndefined();
    expect(result.current.marks).toHaveLength(1);
  });

  it('keeps a failed add as failed, and retry re-sends the same id', async () => {
    action.mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(() => useMarks('demo', 's1', []));
    let id = '';
    act(() => {
      id = result.current.add(7, 'why?');
    });
    await waitFor(() => expect(result.current.status[id]).toBe('failed'));
    expect(result.current.marks).toHaveLength(1);
    action.mockResolvedValueOnce({ marks: [{ id, t: 7, note: 'why?', cleared: false }] });
    act(() => result.current.retry(id));
    await waitFor(() => expect(result.current.status[id]).toBeUndefined());
    expect(action).toHaveBeenLastCalledWith('demo', 's1', { op: 'add', id, t: 7, note: 'why?' });
    expect(result.current.marks).toEqual([{ id, t: 7, note: 'why?', cleared: false }]);
  });

  it('treats an error result as a failure', async () => {
    action.mockResolvedValueOnce({ error: 'Invalid mark change' });
    const { result } = renderHook(() => useMarks('demo', 's1', []));
    let id = '';
    act(() => {
      id = result.current.add(1);
    });
    await waitFor(() => expect(result.current.status[id]).toBe('failed'));
  });

  it('keeps an in-flight add that an earlier response lacks', async () => {
    const resolvers: ((v: unknown) => void)[] = [];
    action.mockImplementation(() => new Promise((r) => resolvers.push(r)));
    const { result } = renderHook(() => useMarks('demo', 's1', [mark(A, 1)]));
    let first = '';
    let second = '';
    act(() => {
      first = result.current.add(10);
      second = result.current.add(20);
    });
    await act(async () => resolvers[0]?.({ marks: [mark(A, 1), mark(first, 10)] }));
    expect(result.current.marks.map((m) => m.t)).toEqual([1, 10, 20]);
    expect(result.current.status[second]).toBe('pending');
    await act(async () => resolvers[1]?.({ marks: [mark(A, 1), mark(first, 10), mark(second, 20)] }));
    expect(result.current.marks.map((m) => m.t)).toEqual([1, 10, 20]);
  });

  it('applies note, cleared and delete optimistically', () => {
    action.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useMarks('demo', 's1', [mark(A, 1)]));
    act(() => result.current.setNote(A, ' hmm '));
    expect(result.current.marks[0]?.note).toBe('hmm');
    act(() => result.current.setCleared([A], true));
    expect(result.current.marks[0]?.cleared).toBe(true);
    act(() => result.current.remove(A));
    expect(result.current.marks).toEqual([]);
  });
});
