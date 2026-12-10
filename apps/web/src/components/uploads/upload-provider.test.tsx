import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const refresh = vi.fn();
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push }) }));

import { UploadProvider, useUploads } from './upload-provider';

class FakeXhr {
  static last: FakeXhr;
  status = 0;
  responseText = '';
  upload = {} as { onprogress?: unknown };
  onload?: () => void;
  onerror?: () => void;
  open = vi.fn();
  setRequestHeader = vi.fn();
  abort = vi.fn();
  constructor() {
    FakeXhr.last = this;
  }
  send() {}
}

const wrapper = ({ children }: { children: ReactNode }) => <UploadProvider>{children}</UploadProvider>;

beforeEach(() => {
  refresh.mockReset();
  push.mockReset();
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
});
afterEach(() => vi.unstubAllGlobals());

const fail = (status: number) => {
  FakeXhr.last.status = status;
  FakeXhr.last.responseText = JSON.stringify({ error: 'nope' });
  FakeXhr.last.onload?.();
};

describe('UploadProvider refresh on error', () => {
  it('refreshes the page after a failed upload that asked for it (the route may have removed a row)', () => {
    const { result } = renderHook(() => useUploads(), { wrapper });
    act(() => {
      result.current.enqueue({ name: 'a.pptx', url: '/x', body: new Blob(['a']), refreshOnError: true });
    });
    act(() => fail(422));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not refresh after a failure for an upload that did not ask', () => {
    const { result } = renderHook(() => useUploads(), { wrapper });
    act(() => {
      result.current.enqueue({ name: 'a.pdf', url: '/x', body: new Blob(['a']) });
    });
    act(() => fail(422));
    expect(refresh).not.toHaveBeenCalled();
  });
});
