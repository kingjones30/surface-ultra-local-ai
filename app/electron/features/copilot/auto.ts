// The Auto model (scripts/auto_model.py): what the app reads about it. Pure: no file, process or network access here.

export const AUTO_MODEL_ID = 'super-ultra-auto';
const DEFAULT_PORT = 9932;

export interface AutoDecision { at: string; kind: string; model: string; reason: string; loads: boolean }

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
  return rows.slice(0, most).filter((row) => row && typeof row === 'object').map((row: Record<string, unknown>) => ({
    at: text(row.at), kind: text(row.kind), model: text(row.model), reason: text(row.reason), loads: row.loads === true,
  }));
}
