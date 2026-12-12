// Copilot gate: the app database has this recipe id on the router's /v1 base URL. Read-only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { GateResult } from '../types.js';
import type { GateCtx } from './service.js';
import { errorText, gateResult, isRecord } from './util.js';

function copilotDbPath(): string {
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  return path.join(home, '.copilot', 'data.db');
}

function normUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

export function gateCopilot(ctx: GateCtx): GateResult {
  const started = Date.now();
  const wanted = normUrl(`${ctx.settings.routerBase.replace(/\/+$/, '')}/v1`);
  const dbPath = copilotDbPath();
  const threshold = { modelId: ctx.recipe.id, baseUrl: wanted };
  if (!fs.existsSync(dbPath)) {
    return gateResult('copilot', 'fail', { present: false }, threshold, `Copilot failed: the Copilot database was not found at ${dbPath}.`, started);
  }
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 3000 });
    const rows = db.prepare(
      `SELECT pm.model_id AS model_id, mp.settings_json AS settings_json
       FROM provider_models pm
       JOIN model_providers mp ON mp.id = pm.provider_id
       WHERE pm.model_id = ?`,
    ).all(ctx.recipe.id) as { model_id: string; settings_json: string }[];
    const bases: string[] = [];
    for (const row of rows) {
      let settings: unknown;
      try { settings = JSON.parse(row.settings_json) as unknown; } catch { continue; }
      if (!isRecord(settings) || typeof settings.baseUrl !== 'string') continue;
      const base = normUrl(settings.baseUrl);
      bases.push(base);
      if (base === wanted) {
        return gateResult('copilot', 'pass', { present: true, baseUrl: base }, threshold, `Copilot passed: provider model id ${ctx.recipe.id} uses base URL ${wanted}.`, started);
      }
    }
    if (bases.length) {
      return gateResult('copilot', 'fail', { present: true, baseUrl: bases[0] }, threshold, `Copilot failed: model id ${ctx.recipe.id} is registered with base URL ${bases[0]}, not ${wanted}.`, started);
    }
    return gateResult('copilot', 'fail', { present: false }, threshold, `Copilot failed: no provider has model id ${ctx.recipe.id}.`, started);
  } catch (e) {
    const text = errorText(e);
    // A writer (the Copilot app syncing) holds the lock: the next run usually reads fine.
    const retry = /busy|locked/i.test(text) ? ' The Copilot app may be writing to it; try run_gates again.' : '';
    return gateResult('copilot', 'fail', { present: true }, threshold, `Copilot failed: could not read the Copilot database (${text}).${retry}`, started);
  } finally {
    db?.close();
  }
}
