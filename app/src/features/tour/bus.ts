export const TOUR_EVENT = 'super-ultra-replay-tour';
export const TOUR_KEY = 'super-ultra.tour.seen';

export function replayTour(): void {
  window.dispatchEvent(new Event(TOUR_EVENT));
}

export function tourSeenLocal(): boolean {
  try { return localStorage.getItem(TOUR_KEY) === '1'; } catch { return false; }
}

export function rememberTourLocal(seen: boolean): void {
  try {
    if (seen) localStorage.setItem(TOUR_KEY, '1');
    else localStorage.removeItem(TOUR_KEY);
  } catch { /* private mode */ }
}
