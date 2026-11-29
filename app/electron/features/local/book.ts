/** Tracks one in-flight local request so abort works even if it arrives before the socket exists. */
export function createStreamBook() {
  const live = new Map<string, () => void>();
  const cancelled = new Set<string>();

  return {
    begin(id: string, abort: () => void): 'started' | 'cancelled' {
      if (cancelled.delete(id)) {
        abort();
        return 'cancelled';
      }
      live.set(id, abort);
      return 'started';
    },
    cancel(id: string): 'aborted' | 'pending' | 'ignored' {
      if (typeof id !== 'string' || !id) return 'ignored';
      const abort = live.get(id);
      if (abort) {
        live.delete(id);
        abort();
        return 'aborted';
      }
      cancelled.add(id);
      return 'pending';
    },
    end(id: string) {
      live.delete(id);
      cancelled.delete(id);
    },
  };
}
