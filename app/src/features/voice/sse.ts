export interface RouterTimings {
  promptPerSecond: number | null;
  predictedPerSecond: number | null;
  promptN: number | null;
  predictedN: number | null;
  draftN: number | null;
  draftNAccepted: number | null;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function readRouterTimings(value: unknown): RouterTimings | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const timings: RouterTimings = {
    promptPerSecond: finite(row.prompt_per_second),
    predictedPerSecond: finite(row.predicted_per_second),
    promptN: finite(row.prompt_n),
    predictedN: finite(row.predicted_n),
    draftN: finite(row.draft_n),
    draftNAccepted: finite(row.draft_n_accepted),
  };
  return Object.values(timings).some((item) => item !== null) ? timings : null;
}

export function consumeSseBuffer(buffer: string): { events: unknown[]; rest: string } {
  const events: unknown[] = [];
  let rest = buffer.replace(/\r\n/g, '\n');
  for (;;) {
    const idx = rest.indexOf('\n');
    if (idx < 0) break;
    const line = rest.slice(0, idx).trim();
    rest = rest.slice(idx + 1);
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try { events.push(JSON.parse(payload)); } catch { /* a broken event is skipped; the rest of the stream still counts */ }
  }
  return { events, rest };
}

export function deltaFromEvent(event: unknown): { text: string; timings: RouterTimings | null } {
  if (!event || typeof event !== 'object') return { text: '', timings: null };
  const row = event as { choices?: { delta?: { content?: unknown } }[]; timings?: unknown };
  const content = row.choices?.[0]?.delta?.content;
  return { text: typeof content === 'string' ? content : '', timings: readRouterTimings(row.timings) };
}
