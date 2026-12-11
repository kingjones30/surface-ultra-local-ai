import { clipboard } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { IpcMain } from 'electron';
import type { Host } from '../../host';
import { applyFix, hashRecipe, runChecks } from './collect';
import { reportMarkdown, type DoctorReport, type FixId } from './reduce';
import { redactSecrets } from '../../redact';

export const prefixes = ['doctor'] as const;

const FIXES = new Set<FixId>(['start-router', 'start-services', 'add-copilot', 'redownload', 'smart-app-control']);

function reportFile(ctx: Host): string | null {
  const base = process.env.LOCALAPPDATA;
  if (!base) return null;
  return path.join(base, ctx.brand.productName, 'doctor', 'last-report.json');
}

function readReport(ctx: Host): DoctorReport | null {
  const file = reportFile(ctx);
  if (!file) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as DoctorReport;
    if (!parsed || typeof parsed.at !== 'string' || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch { return null; }
}

function writeReport(ctx: Host, report: DoctorReport) {
  const dest = reportFile(ctx);
  if (!dest) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp`;
  fs.writeFileSync(tmp, redactSecrets(JSON.stringify(report, null, 2)));
  fs.renameSync(tmp, dest);
}

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('doctor:last', () => readReport(ctx));
  ipc.handle('doctor:run', async () => {
    const report = await runChecks(ctx);
    try { writeReport(ctx, report); } catch (err) { ctx.log(err instanceof Error ? err.message : String(err)); }
    return report;
  });
  ipc.handle('doctor:fix', async (_event, payload: { action?: FixId; recipeIds?: string[] }) => {
    const action = payload?.action;
    if (!action || !FIXES.has(action)) return { ok: false, detail: 'That fix is not available.' };
    return applyFix(ctx, action, Array.isArray(payload.recipeIds) ? payload.recipeIds : []);
  });
  ipc.handle('doctor:hash', async (_event, payload: { recipeId?: string }) => {
    const result = await hashRecipe(ctx, String(payload?.recipeId ?? ''));
    const current = readReport(ctx) ?? { at: new Date().toISOString(), items: [], hash: null };
    current.hash = { recipeId: String(payload?.recipeId ?? ''), at: new Date().toISOString(), ok: result.ok, detail: result.detail };
    try { writeReport(ctx, current); } catch (err) { ctx.log(err instanceof Error ? err.message : String(err)); }
    return result;
  });
  ipc.handle('doctor:copy', () => {
    const report = readReport(ctx);
    if (!report) return { ok: false, error: 'Run checks first.' };
    clipboard.writeText(redactSecrets(reportMarkdown(report)));
    return { ok: true };
  });
}
