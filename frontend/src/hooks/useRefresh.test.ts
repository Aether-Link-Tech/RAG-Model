import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useRefresh } from './useRefresh';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('keeps the loading state visible for a moment, even after a fast answer', async () => {
  const action = vi.fn().mockResolvedValue(undefined);
  const { result } = renderHook(() => useRefresh(action));

  act(() => result.current[1]());
  act(() => result.current[1]()); // a second click while loading does nothing
  expect(action).toHaveBeenCalledTimes(1);

  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(result.current[0]).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(result.current[0]).toBe(false);
});

it('stops loading after a failed answer too', async () => {
  const { result } = renderHook(() => useRefresh(() => Promise.reject(new Error('offline'))));
  act(() => result.current[1]());
  await act(() => vi.advanceTimersByTimeAsync(800));
  expect(result.current[0]).toBe(false);
});
