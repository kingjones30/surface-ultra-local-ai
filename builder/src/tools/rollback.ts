import { readJournal, rollback } from '../journal.js';

export function rollbackTool(toEntry = 0): { ok: boolean; reverted: number; detail: string } {
  const reverted = rollback(toEntry);
  const last = readJournal().at(-1);
  const detail = typeof last?.args.note === 'string' ? last.args.note : '';
  return { ok: last?.args.ok !== false, reverted, detail };
}
