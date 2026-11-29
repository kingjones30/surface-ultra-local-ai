// Change journal (lane A replaces this stub). Every mutating tool appends an entry BEFORE changing anything, with
// what to restore; rollback restores entries in reverse order. Model files are never deleted by rollback.
import type { JournalEntry, ToolName } from './types.js';

export function readJournal(): JournalEntry[] {
  return [];
}

export function appendEntry(tool: ToolName, args: Record<string, unknown>, undo: JournalEntry['undo']): JournalEntry {
  void tool; void args; void undo;
  throw new Error('journal is not implemented yet');
}

export function markResult(n: number, result: JournalEntry['result']): void {
  void n; void result;
  throw new Error('journal is not implemented yet');
}

/** Reverts entries after `toEntry` (default 0 = everything). Returns how many were reverted. */
export function rollback(toEntry = 0): number {
  void toEntry;
  throw new Error('journal is not implemented yet');
}
