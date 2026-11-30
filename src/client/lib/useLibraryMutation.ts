import { useRef } from 'react';
import { api } from './api';

/** Keep the same durable receipt when the user retries an uncertain save. */
export function useLibraryMutation() {
  const pending = useRef(new Map<string, string>());
  return async <T>(command: unknown): Promise<T> => {
    const signature = JSON.stringify(command);
    let key = pending.current.get(signature);
    if (!key) {
      key = crypto.randomUUID();
      pending.current.set(signature, key);
    }
    const result = await api<T>('/library', command, key);
    pending.current.delete(signature);
    return result;
  };
}
