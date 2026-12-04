// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import BilliardsVictory from '../../src/client/components/billiards/BilliardsVictory';
import { createBilliardsState } from '../../src/shared/billiards/engine';
import type { BilliardsState } from '../../src/shared/billiards/contracts';

const sound = vi.hoisted(() => ({ play: vi.fn(), stop: vi.fn() }));
vi.mock('../../src/client/lib/billiards-sound', () => ({ playTableVictory: sound.play }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});
const playing = createBilliardsState(
  'table',
  'room',
  'alice',
  'An',
  { name: 'Test', mode: 'EIGHT', bot: 1, target: 10 },
  0,
  { index: () => 0 },
);
const finished: BilliardsState = {
  ...playing,
  status: 'FINISHED',
  result: { winner: 'a', reason: 'EIGHT_POTTED' },
  score: { alice: 1 },
  seq: 1,
};
const view = (state: BilliardsState, enabled = true) => (
  <BilliardsVictory state={state} me="alice" sound={enabled} summary="An thắng · đưa bi 8 vào lỗ" />
);

it('celebrates a settled result once, stops sound on mute and does not replay on refetch', () => {
  vi.useFakeTimers();
  sound.play.mockReturnValue(sound.stop);
  const { rerender } = render(view(playing));
  expect(screen.queryByTestId('billiards-celebration')).toBeNull();
  rerender(view(finished));
  expect(screen.getByTestId('billiards-celebration')).toBeTruthy();
  expect(sound.play).toHaveBeenCalledTimes(1);
  rerender(view({ ...finished, version: 9 }));
  expect(sound.play).toHaveBeenCalledTimes(1);
  rerender(view(finished, false));
  expect(sound.stop).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(4600));
  expect(screen.queryByTestId('billiards-celebration')).toBeNull();
  expect(screen.getByText('NGƯỜI THẮNG')).toBeTruthy();
  rerender(view({ ...finished, version: 10 }, false));
  expect(screen.queryByTestId('billiards-celebration')).toBeNull();
});

it('shows old results quietly, allows manual replay, and cancels effects on rematch or unmount', () => {
  vi.useFakeTimers();
  sound.play.mockReturnValue(sound.stop);
  const { rerender, unmount } = render(view(finished));
  expect(screen.queryByTestId('billiards-celebration')).toBeNull();
  expect(sound.play).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Xem lại hiệu ứng chiến thắng' }));
  expect(screen.getByText('Bạn chiến thắng!')).toBeTruthy();
  rerender(view(playing));
  expect(screen.queryByTestId('billiards-celebration')).toBeNull();
  expect(sound.stop).toHaveBeenCalledTimes(1);
  rerender(view({ ...finished, score: { alice: 2 }, seq: 2 }));
  expect(sound.play).toHaveBeenCalledTimes(2);
  unmount();
  expect(sound.stop).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('does not award a victory to a cancelled or drawn game', () => {
  const { rerender } = render(view(playing));
  rerender(view({ ...finished, result: { winner: null, reason: 'LEFT' } }));
  expect(screen.queryByText('NGƯỜI THẮNG')).toBeNull();
  rerender(view({ ...finished, status: 'CANCELLED' }));
  expect(screen.queryByTestId('billiards-celebration')).toBeNull();
  expect(sound.play).not.toHaveBeenCalled();
});
