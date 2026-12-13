import { describe, expect, it } from 'vitest';
import type { BuildEvent, GateReport } from '../electron/buildEvents';
import { buildStages, downloadIsBuilder, gateLabel, gatesSummary, measureRows, presentPhase, reduceBuildEvents, stepTitle } from '../src/lib/buildTimeline';

const at = (n: number) => `2026-01-02T00:00:0${n}.000Z`;

function report(pass: boolean, id = 'speed'): GateReport {
  return {
    recipe: 'gemma-4-26b-a4b-fast',
    startedAt: at(0),
    finishedAt: at(1),
    pass,
    gates: [{ id, status: pass ? 'pass' : 'fail', measured: { proseTokS: pass ? 80 : 10 }, threshold: { proseTokS: 70 }, detail: pass ? 'Fast enough.' : 'Too slow.', durationMs: 40 }],
  };
}

describe('build timeline', () => {
  it('folds step, agent, gates and rollback into one running row each', () => {
    const events: BuildEvent[] = [
      { type: 'step', at: at(1), step: 'check_pc', status: 'start' },
      { type: 'step', at: at(2), step: 'check_pc', status: 'ok', detail: 'arm64=true' },
      { type: 'step', at: at(3), step: 'run_gates', status: 'start' },
      { type: 'gates', at: at(4), report: report(false) },
      { type: 'step', at: at(4), step: 'run_gates', status: 'fail', detail: 'fail' },
      { type: 'agent', at: at(5), attempt: 1, status: 'start' },
      { type: 'agent', at: at(6), attempt: 1, status: 'done', summary: 'Raised the batch.', toolCalls: 3 },
      { type: 'step', at: at(7), step: 'run_gates', status: 'start' },
      { type: 'gates', at: at(8), report: report(true) },
      { type: 'step', at: at(8), step: 'run_gates', status: 'ok', detail: 'pass' },
      { type: 'agent', at: at(9), attempt: 1, status: 'start' },
      { type: 'agent', at: at(9), attempt: 1, status: 'error', summary: 'Timed out.', toolCalls: 1 },
      { type: 'rollback', at: at(9), reverted: 2 },
      { type: 'done', at: at(9), pass: false, summary: 'Gates still fail', report: report(false, 'chat') },
    ];
    const state = reduceBuildEvents(events);
    expect(state.entries.map((entry) => `${entry.kind}:${entry.title}:${entry.status}`)).toEqual([
      'step:Check this PC:ok',
      'step:Measure the result:fail',
      'gates:Measured gates:fail',
      'agent:Copilot attempt 1:ok',
      'step:Measure the result:ok',
      'gates:Measured gates:ok',
      'agent:Copilot attempt 1:error',
      'rollback:Undo changes:ok',
    ]);
    expect(state.entries[3].toolCalls).toBe(3);
    expect(state.entries[3].detail).toBe('Raised the batch.');
    expect(state.entries[6].toolCalls).toBe(1);
    expect(state.entries[6].status).toBe('error');
    expect(state.rollbacks).toEqual([{ at: at(9), reverted: 2 }]);
    expect(state.report?.gates[0].id).toBe('chat');
    expect(state.done?.pass).toBe(false);
    expect(state.entries.some((entry) => entry.kind === 'step' && entry.title === 'Check this PC' && entry.status === 'running')).toBe(false);
  });

  it('keeps an unknown step name and does not wipe a report when done has none', () => {
    const state = reduceBuildEvents([
      { type: 'gates', at: at(1), report: report(true) },
      { type: 'step', at: at(1), step: 'future_step', status: 'ok' },
      { type: 'done', at: at(2), pass: true, summary: 'Dry run: nothing was changed', report: null },
    ]);
    expect(stepTitle('future_step')).toBe('future_step');
    expect(state.entries[1].title).toBe('future_step');
    expect(state.report?.pass).toBe(true);
    expect(state.done?.report).toBeNull();
  });

  it('shows measured and threshold numbers without inventing a missing side', () => {
    expect(measureRows({ proseTokS: 86.125, ready: true }, { proseTokS: 74, floor: 1 })).toEqual([
      { key: 'proseTokS', measured: '86.125', threshold: '74' },
      { key: 'ready', measured: 'yes', threshold: '—' },
      { key: 'floor', measured: '—', threshold: '1' },
    ]);
  });

  it('treats a dry-run done event as finished, and a stop as a stop', () => {    const done = { at: at(1), pass: false, summary: 'Dry run: nothing was changed', report: null };
    expect(presentPhase({ running: false, started: true, dryRun: true, stopped: false, done })).toBe('dry-run');
    expect(presentPhase({ running: false, started: true, dryRun: false, stopped: false, done: { ...done, summary: 'Gates still fail' } })).toBe('failed');
    expect(presentPhase({ running: true, started: true, dryRun: false, stopped: true, done: { ...done, pass: true } })).toBe('stopping');
    expect(presentPhase({ running: false, started: true, dryRun: false, stopped: true, done: { ...done, pass: true } })).toBe('stopped');
    expect(presentPhase({ running: false, started: true, dryRun: false, stopped: false, done: { ...done, pass: true, summary: 'Gates passed' } })).toBe('success');
    expect(presentPhase({ running: true, started: true, dryRun: false, stopped: false, done: null })).toBe('running');
    expect(presentPhase({ running: true, started: true, dryRun: false, stopped: false, done: { ...done, pass: true, summary: 'Gates passed' } })).toBe('running');
  });

  it('tracks download and agent progress without touching the entries', () => {
    const state = reduceBuildEvents([
      { type: 'step', at: at(1), step: 'download_recipe', status: 'start' },
      { type: 'progress', at: at(2), progress: { scope: 'download', label: 'm.gguf', done: 100, total: 200, rate: 50, state: 'downloading' } },
      { type: 'progress', at: at(3), progress: { scope: 'agent', done: 2, total: 5, rate: 60000, budgetMs: 5400000 } },
    ]);
    expect(state.entries).toHaveLength(1);
    expect(state.download).toMatchObject({ scope: 'download', label: 'm.gguf', done: 100, total: 200, rate: 50 });
    expect(state.agentProgress).toMatchObject({ scope: 'agent', done: 2, total: 5, rate: 60000, budgetMs: 5400000 });
    const stages = buildStages(state);
    expect(stages.total).toBe(6);
    expect(stages.stages.find((stage) => stage.key === 'files')?.status).toBe('running');
    expect(stages.stages.find((stage) => stage.key === 'check')?.status).toBe('todo');
  });

  it('steps the checks bar from live gate events, with the current check and load time', () => {
    const state = reduceBuildEvents([
      { type: 'gate', at: at(1), gate: { id: 'files', status: 'start', index: 0, total: 8 } },
      { type: 'gate', at: at(2), gate: { id: 'files', status: 'pass', index: 0, total: 8, durationMs: 4, detail: 'Files passed.' } },
      { type: 'gate', at: at(3), gate: { id: 'router', status: 'start', index: 1, total: 8 } },
      { type: 'gate', at: at(4), gate: { id: 'router', status: 'pass', index: 1, total: 8, durationMs: 5 } },
      { type: 'gate', at: at(5), gate: { id: 'load', status: 'start', index: 2, total: 8, detail: 'Loading 12 s', elapsedSec: 12 } },
    ]);
    expect(gatesSummary(state)).toMatchObject({ done: 2, total: 8, running: true, currentId: 'load', currentLabel: 'Load', currentDetail: 'Loading 12 s' });
    expect(state.entries).toHaveLength(0);
    const done = reduceBuildEvents([
      ...state.gateProgress.map((gate) => ({ type: 'gate' as const, at: gate.at, gate })),
      { type: 'gate', at: at(6), gate: { id: 'load', status: 'pass', index: 2, total: 8, durationMs: 12000 } },
    ]);
    expect(gatesSummary(done)).toMatchObject({ done: 3, total: 8, running: false, currentId: null });
  });

  it('counts a failed check and the skipped ones apart from passes', () => {
    const run = reduceBuildEvents([
      { type: 'gate', at: at(1), gate: { id: 'files', status: 'pass', index: 0, total: 8 } },
      { type: 'gate', at: at(2), gate: { id: 'router', status: 'pass', index: 1, total: 8 } },
      { type: 'gate', at: at(3), gate: { id: 'load', status: 'start', index: 2, total: 8 } },
      { type: 'gate', at: at(4), gate: { id: 'load', status: 'fail', index: 2, total: 8, detail: 'Load failed.' } },
      ...['chat', 'prompt-cache', 'speed', 'quality', 'long-answer'].map((id, i) => ({
        type: 'gate' as const, at: at(5), gate: { id, status: 'skip' as const, index: 3 + i, total: 8 },
      })),
    ]);
    expect(gatesSummary(run)).toMatchObject({ pass: 2, fail: 1, skip: 5, firstFail: 'Load', done: 8, running: false });
    expect(gateLabel('constructor')).toBe('constructor');
  });

  it('names the builder model download apart from the recipe download', () => {
    const recipeDl = reduceBuildEvents([{ type: 'step', at: at(1), step: 'download_recipe', status: 'start' }]);
    expect(downloadIsBuilder(recipeDl)).toBe(false);
    const builderDl = reduceBuildEvents([
      { type: 'step', at: at(1), step: 'files', status: 'ok', detail: 'present' },
      { type: 'step', at: at(2), step: 'download_builder', status: 'start' },
    ]);
    expect(downloadIsBuilder(builderDl)).toBe(true);
    // The recipe's own files stage stays done: the builder download is not the recipe's.
    expect(buildStages(builderDl).stages.find((stage) => stage.key === 'files')?.status).toBe('ok');
  });

  it('marks files already on this PC from the files step', () => {
    const state = reduceBuildEvents([
      { type: 'step', at: at(1), step: 'files', status: 'ok', detail: 'present' },
    ]);
    expect(state.filesPresent).toBe(true);
  });

  it('counts overall stages and gates from real events only', () => {
    const state = reduceBuildEvents([
      { type: 'step', at: at(1), step: 'check_pc', status: 'ok' },
      { type: 'step', at: at(2), step: 'files', status: 'ok', detail: 'present' },
      { type: 'step', at: at(3), step: 'start_router', status: 'ok' },
      { type: 'gates', at: at(4), report: report(false) },
      { type: 'agent', at: at(5), attempt: 1, status: 'done', summary: 'Raised the batch.', toolCalls: 1 },
      { type: 'gates', at: at(6), report: report(true) },
      { type: 'done', at: at(7), pass: true, summary: 'Gates passed', report: report(true) },
    ]);
    const stages = buildStages(state);
    expect(stages.done).toBe(6);
    expect(stages.stages.map((stage) => stage.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    expect(gatesSummary(state)).toMatchObject({ pass: 1, total: 9, running: false });
  });
});
