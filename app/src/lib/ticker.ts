/** One interval. A second start does nothing until stop. */
export function createTicker(
  tick: () => void,
  everyMs: number,
  schedule: (fn: () => void, ms: number) => number,
  clear: (id: number) => void,
) {
  let timer = 0;
  return {
    start(): boolean {
      if (timer) return false;
      tick();
      timer = schedule(() => tick(), everyMs);
      return true;
    },
    stop() {
      if (!timer) return;
      clear(timer);
      timer = 0;
    },
  };
}
