// The Auto model (scripts/auto_model.py): what the app reads about it. Pure: no file, process or network access here.

export const AUTO_MODEL_ID = 'super-ultra-auto';
const DEFAULT_PORT = 9932;

export interface AutoDecision {
  at: string; kind: string; model: string; reason: string; loads: boolean;
  /** Answered by an outside model, and what that cost. */
  outside?: boolean; usd?: number;
  /** Tokens of the question, and how many of them the provider still had. */
  tokens?: number; cached?: number;
  /** Why it stayed on this PC although outside models are on. */
  stays?: string;
}

export interface AutoStatus {
  /** The user turned it on (config/auto-model.json). */
  on: boolean;
  /** Its server answers. */
  running: boolean;
  /** The latest choices, newest first. */
  decisions: AutoDecision[];
}

function parse(text: string | null): Record<string, unknown> {
  try {
    const data = JSON.parse((text ?? '').replace(/^\uFEFF/, '')) as unknown;
    return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
  } catch { return {}; }
}

export function autoEnabled(config: string | null): boolean {
  return parse(config).enabled === true;
}

/** AutoModelPort as scripts/common.ps1 finds it: settings.example.json, then settings.json. */
export function autoPort(example: string | null, settings: string | null): number {
  const port = Number(parse(settings).AutoModelPort ?? parse(example).AutoModelPort ?? DEFAULT_PORT);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PORT;
}

export function autoDecisions(body: string, most = 5): AutoDecision[] {
  const rows = parse(body).decisions;
  if (!Array.isArray(rows)) return [];
  const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, 300) : '');
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
  return rows.slice(0, most).filter((row) => row && typeof row === 'object').map((row: Record<string, unknown>) => {
    const tokens = Array.isArray(row.tokens) ? row.tokens : [];
    return {
      at: text(row.at), kind: text(row.kind), model: text(row.model), reason: text(row.reason), loads: row.loads === true,
      ...(row.where === 'outside' ? { outside: true, usd: number(row.usd), tokens: number(tokens[0]), cached: number(tokens[2]) } : {}),
      ...(row.stays ? { stays: text(row.stays) } : {}),
    };
  });
}
