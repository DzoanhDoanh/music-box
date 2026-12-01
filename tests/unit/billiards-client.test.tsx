// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { useBilliards } from '../../src/client/lib/billiards';
import { createBilliardsState } from '../../src/shared/billiards/engine';
import type { BilliardsSnapshot } from '../../src/shared/billiards/contracts';

const fake = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../src/client/lib/api', () => ({ api: fake.api, supabase: null }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
afterEach(() => {
  cleanup();
  fake.api.mockReset();
});

const base: BilliardsSnapshot = {
  state: createBilliardsState(
    'table',
    'room',
    'alice',
    'An',
    { name: 'Test', mode: 'EIGHT', bot: null, target: 10 },
    0,
    { index: () => 0 },
  ),
  serverNow: 0,
};

it('blocks a same-tick duplicate and preserves newer realtime state over an old receipt', async () => {
  let resolve!: (value: BilliardsSnapshot) => void;
  fake.api.mockImplementation((_path: string, body: unknown) =>
    body
      ? new Promise<BilliardsSnapshot>((done) => {
          resolve = done;
        })
      : Promise.resolve(base),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const key = ['billiards', 'room', 'alice', 'table'];
  const { result, unmount } = renderHook(() => useBilliards('room', 'alice', 'table'), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(result.current.query.data).toEqual(base));
  let first!: ReturnType<typeof result.current.send>;
  await act(async () => {
    first = result.current.send({ action: 'join' });
    await result.current.send({ action: 'join' });
  });
  expect(fake.api.mock.calls.filter(([, body]) => body)).toHaveLength(1);
  await act(async () => {
    client.setQueryData(key, { ...base, state: { ...base.state, version: 5 } });
    resolve({ ...base, state: { ...base.state, version: 2 } });
    await first;
  });
  expect(client.getQueryData<BilliardsSnapshot>(key)?.state.version).toBe(5);
  await act(async () => {
    await result.current.query.refetch();
  });
  expect(client.getQueryData<BilliardsSnapshot>(key)?.state.version).toBe(5);
  unmount();
  client.clear();
});
