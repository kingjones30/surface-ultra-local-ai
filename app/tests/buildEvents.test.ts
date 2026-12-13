import { describe, expect, it } from 'vitest';
import {
  feedJsonl, finishJsonl, GATE_DETAIL_CAP, parseBuildEventLine, sortReports, summarizeReport,
} from '../electron/buildEvents';

const at = '2026-01-02T03:04:05.000Z';

describe('JSONL build events', () => {
  it('parses each known event and keeps a gate the contract did not list', () => {
    const line = JSON.stringify({
      type: 'gates',
      at,
      sandbox: true,
      report: {
        recipe: 'gemma-4-26b-a4b-fast',
        startedAt: at,
        finishedAt: at,
        pass: false,
        note: 'ignored',
        gates: [
          { id: 'speed', status: 'fail', measured: { proseTokS: 10.25, nested: { skip: true } }, threshold: { proseTokS: 20 }, detail: 'Too slow.', durationMs: 12 },
          { id: 'mxc', status: 'skip', measured: {}, threshold: {}, detail: 'Not measured.', durationMs: 0 },
          { id: 'files', status: 'maybe', detail: 'bad' },
        ],
      },
    });
    const event = parseBuildEventLine(line);
    expect(event?.type).toBe('gates');
    if (event?.type !== 'gates') return;
    expect(event.report.gates.map((gate) => gate.id)).toEqual(['speed', 'mxc']);
    expect(event.report.gates[0].measured).toEqual({ proseTokS: 10.25 });
    expect('sandbox' in event).toBe(false);
  });

  it('ignores blank lines, non-JSON, and unknown event types', () => {
    expect(parseBuildEventLine('')).toBeNull();
    expect(parseBuildEventLine('   ')).toBeNull();
    expect(parseBuildEventLine('progress: still working')).toBeNull();
    expect(parseBuildEventLine('{')).toBeNull();
    expect(parseBuildEventLine(JSON.stringify({ type: 'container', at, id: 'mxc' }))).toBeNull();
    expect(parseBuildEventLine(JSON.stringify({ type: 'step', at, step: '', status: 'start' }))).toBeNull();
    expect(parseBuildEventLine(JSON.stringify({ type: 'agent', at, attempt: 1.5, status: 'start' }))).toBeNull();
  });

  it('keeps a done event when the attached report cannot be parsed', () => {
    const event = parseBuildEventLine(JSON.stringify({ type: 'done', at, pass: false, summary: 'Gave up', report: { pass: false }, future: 1 }));
    expect(event).toEqual({ type: 'done', at, pass: false, summary: 'Gave up', report: null });
    const clear = parseBuildEventLine(JSON.stringify({ type: 'done', at, pass: true, summary: 'Done', report: null }));
    expect(clear).toEqual({ type: 'done', at, pass: true, summary: 'Done', report: null });
  });

  it('reassembles a line split across chunks and skips the noise around it', () => {
    const line = `${JSON.stringify({ type: 'step', at, step: 'check_pc', status: 'start' })}\n`;
    const mid = 17;
    const first = feedJsonl('', line.slice(0, mid));
    expect(first.events).toEqual([]);
    const second = feedJsonl(first.buffer, `${line.slice(mid)}not json\n${JSON.stringify({ type: 'rollback', at, reverted: 2 })}\r\n`);
    expect(second.events.map((event) => event.type)).toEqual(['step', 'rollback']);
    expect(second.buffer).toBe('');
    const tail = feedJsonl('', JSON.stringify({ type: 'agent', at, attempt: 1, status: 'done', toolCalls: 4, summary: 'edited the preset' }));
    expect(tail.events).toEqual([]);
    expect(finishJsonl(tail.buffer)).toEqual([{ type: 'agent', at, attempt: 1, status: 'done', toolCalls: 4, summary: 'edited the preset' }]);
    expect(finishJsonl('still not json')).toEqual([]);
  });

  it('parses download and agent progress with real numbers, and rejects a bad scope', () => {
    const download = parseBuildEventLine(JSON.stringify({
      type: 'progress', at, scope: 'download', label: 'm.gguf', done: 100, total: 200, rate: 50, state: 'downloading', extra: 'ignored',
    }));
    expect(download).toEqual({ type: 'progress', at, progress: { scope: 'download', label: 'm.gguf', done: 100, total: 200, rate: 50, state: 'downloading' } });
    const agent = parseBuildEventLine(JSON.stringify({
      type: 'progress', at, scope: 'agent', done: 2, total: 5, rate: 60000, budgetMs: 5400000,
    }));
    expect(agent).toEqual({ type: 'progress', at, progress: { scope: 'agent', done: 2, total: 5, rate: 60000, budgetMs: 5400000 } });
    expect(parseBuildEventLine(JSON.stringify({ type: 'progress', at, scope: 'timer' }))).toBeNull();
    expect(parseBuildEventLine(JSON.stringify({ type: 'progress', at, scope: 'download', done: 'half' }))).toEqual({
      type: 'progress', at, progress: { scope: 'download' },
    });
  });

  it('parses a live gate event and rejects a bad one', () => {
    const gate = parseBuildEventLine(JSON.stringify({
      type: 'gate', at, id: 'load', status: 'start', index: 2, total: 8, detail: 'Loading 12 s', elapsedSec: 12, extra: 'ignored',
    }));
    expect(gate).toEqual({ type: 'gate', at, gate: { id: 'load', status: 'start', index: 2, total: 8, detail: 'Loading 12 s', elapsedSec: 12 } });
    const end = parseBuildEventLine(JSON.stringify({
      type: 'gate', at, id: 'load', status: 'pass', index: 2, total: 8, durationMs: 1200, detail: 'Load passed.',
    }));
    expect(end).toEqual({ type: 'gate', at, gate: { id: 'load', status: 'pass', index: 2, total: 8, durationMs: 1200, detail: 'Load passed.' } });
    expect(parseBuildEventLine(JSON.stringify({ type: 'gate', at, id: 'load', status: 'start', index: 8, total: 8 }))).toBeNull();
    expect(parseBuildEventLine(JSON.stringify({ type: 'gate', at, id: 'load', status: 'maybe', index: 0, total: 8 }))).toBeNull();
    expect(parseBuildEventLine(JSON.stringify({ type: 'gate', at, id: '', status: 'start', index: 0, total: 8 }))).toBeNull();
    expect(parseBuildEventLine(JSON.stringify({ type: 'gate', at, id: 'Load Gate <b>', status: 'start', index: 0, total: 8 }))).toBeNull();
    expect(parseBuildEventLine(JSON.stringify({ type: 'gate', at, id: 'x'.repeat(40), status: 'start', index: 0, total: 8 }))).toBeNull();
    const long = parseBuildEventLine(JSON.stringify({ type: 'gate', at, id: 'speed', status: 'fail', index: 5, total: 8, detail: 'y'.repeat(5000) }));
    expect(long?.type === 'gate' ? long.gate.detail?.length : 0).toBe(GATE_DETAIL_CAP + 1);
  });

  it('lists report files newest first and rejects path names', () => {    const older = summarizeReport('gemma-4-26b-a4b-fast-2026-01-01T00-00-00-000Z.json', JSON.stringify({
      recipe: 'gemma-4-26b-a4b-fast', startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:10:00.000Z', pass: false, gates: [],
    }));
    const newer = summarizeReport('gemma-4-26b-a4b-fast-2026-01-02T00-00-00-000Z.json', JSON.stringify({
      recipe: 'gemma-4-26b-a4b-fast', startedAt: '2026-01-02T00:00:00.000Z', finishedAt: '2026-01-02T00:10:00.000Z', pass: true, gates: [],
    }));
    expect(older && newer).toBeTruthy();
    expect(sortReports([older!, newer!]).map((item) => item.pass)).toEqual([true, false]);
    expect(summarizeReport('../secret.json', '{}')).toBeNull();
    expect(summarizeReport('notes.txt', '{}')).toBeNull();
    expect(summarizeReport('broken.json', '{')).toBeNull();
  });
});
