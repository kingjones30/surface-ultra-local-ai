import { describe, expect, it } from 'vitest';
import {
  CHECK_ORDER, filesGateArgs, filesGateFromReport, formatBytes, judgeHashFile, providerGaps, reduceDoctor, reportMarkdown, summarizeRecipes,
  type DoctorFacts, type DoctorReport,
} from '../electron/features/doctor/reduce';

function facts(over: Partial<DoctorFacts> = {}): DoctorFacts {
  return {
    platform: 'win32',
    archLabel: 'ARM64',
    arm64: true,
    driverVersion: '580.88',
    driverName: 'NVIDIA',
    driverError: null,
    enginePresent: true,
    engineVersion: 'version: b1',
    engineError: null,
    engineSacBlocked: false,
    routerRunning: true,
    routerError: null,
    servicesRunning: true,
    servicesError: null,
    npuReady: true,
    npuError: null,
    recipes: { intact: [{ id: 'gemma', title: 'Gemma' }], partial: [] },
    copilotInstalled: true,
    copilotDbFound: true,
    copilotDbError: null,
    providers: [{ id: 'gemma', title: 'Gemma', present: true, detail: 'Gemma points at this PC\'s router.' }],
    freeBytes: 12 * 1024 * 1024 * 1024,
    diskError: null,
    ...over,
  };
}

function row(items: ReturnType<typeof reduceDoctor>, id: string) {
  const found = items.find((item) => item.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
}

describe('doctor check reducer', () => {
  it('passes a healthy PC and names every check', () => {
    const items = reduceDoctor(facts());
    expect(items.map((item) => item.id)).toEqual([...CHECK_ORDER]);
    expect(items.every((item) => item.status === 'pass')).toBe(true);
    expect(row(items, 'disk').detail).toBe('12 GB free on the models drive.');
    expect(formatBytes(1536)).toBe('1.5 KB');
  });

  it('names Smart App Control when it blocks the engine and offers to open its page', () => {
    const engine = row(reduceDoctor(facts({ engineSacBlocked: true, engineVersion: null, engineError: 'llama-server.exe did not print a version.' })), 'engine');
    expect(engine.status).toBe('fail');
    expect(engine.detail).toMatch(/Smart App Control is blocking the engine/);
    expect(engine.detail).not.toMatch(/[Dd]ownload/);
    expect(engine.fix).toBe('smart-app-control');
  });

  it('offers a fix only for problems the existing scripts can repair', () => {
    const down = reduceDoctor(facts({
      arm64: false,
      archLabel: 'AMD64',
      driverVersion: null,
      driverError: 'nvidia-smi is not on PATH, so the driver could not be read.',
      enginePresent: false,
      engineVersion: null,
      engineError: 'The engine program llama-server.exe is not in the engine folder.',
      routerRunning: false,
      routerError: 'The model router is not running.',
      servicesRunning: false,
      servicesError: 'Voice and search is not running.',
      npuReady: null,
      recipes: { intact: [], partial: [{ id: 'gemma', title: 'Gemma', problem: 'model.gguf is missing' }] },
      copilotInstalled: true,
      providers: [{ id: 'muse', title: 'Muse', present: false, detail: 'Muse is not in Copilot\'s model list.' }],
      freeBytes: 0,
    }));
    expect(row(down, 'arm').fix).toBeNull();
    expect(row(down, 'driver').detail).toMatch(/not on PATH/);
    expect(row(down, 'engine').fix).toBeNull();
    expect(row(down, 'router').fix).toBe('start-router');
    expect(row(down, 'services').fix).toBe('start-services');
    expect(row(down, 'recipes')).toMatchObject({ fix: 'redownload', recipeIds: ['gemma'] });
    expect(row(down, 'copilot')).toMatchObject({ fix: 'add-copilot', recipeIds: ['muse'] });
    expect(row(down, 'disk').detail).toBe('The models drive has no free space.');
    expect(row(down, 'disk').fix).toBeNull();
  });

  it('does not offer a Copilot edit when the app or its list is missing', () => {
    expect(row(reduceDoctor(facts({ copilotInstalled: false, providers: [] })), 'copilot').fix).toBeNull();
    expect(row(reduceDoctor(facts({ copilotDbFound: false, providers: [] })), 'copilot').detail).toMatch(/Open Copilot once/);
    expect(row(reduceDoctor(facts({ copilotDbError: 'locked', providers: [] })), 'copilot').fix).toBeNull();
    expect(row(reduceDoctor(facts({ recipes: { intact: [], partial: [] }, providers: [] })), 'recipes').fix).toBeNull();
    const npu = reduceDoctor(facts({ npuReady: false, npuError: 'warming' }));
    expect(row(npu, 'services').status).toBe('fail');
    expect(row(npu, 'services').fix).toBeNull();
    expect(row(npu, 'services').detail).toMatch(/not ready/);
    expect(row(reduceDoctor(facts({ npuReady: null })), 'services').detail).toMatch(/did not say/);
    expect(row(reduceDoctor(facts({ freeBytes: null, diskError: 'The models folder is not set.' })), 'disk').detail).toMatch(/not set/);
  });

  it('rolls up downloads, provider rows, fingerprints, and the markdown report', () => {
    const seen = {
      'a.gguf': { exists: true, size: 10, part: false },
      'b.gguf': { exists: false, size: null, part: true },
      'c.gguf': { exists: false, size: null, part: false },
    };
    const rollup = summarizeRecipes([
      { id: 'whole', title: 'Whole', files: [{ saveAs: 'a.gguf', size: 10 }] },
      { id: 'half', title: 'Half', files: [{ saveAs: 'b.gguf', size: 10 }] },
      { id: 'none', title: 'None', files: [{ saveAs: 'c.gguf', size: 10 }] },
    ], seen);
    expect(rollup.intact.map((item) => item.id)).toEqual(['whole']);
    expect(rollup.partial.map((item) => item.id)).toEqual(['half']);
    const gaps = providerGaps(
      [{ id: 'whole', title: 'Whole' }, { id: 'other', title: 'Other' }],
      [{ modelId: 'whole', baseUrl: 'http://127.0.0.1:9930/v1/' }],
      'http://127.0.0.1:9930/v1',
    );
    expect(gaps[0].present).toBe(true);
    expect(gaps[1].present).toBe(false);
    expect(judgeHashFile({ saveAs: 'a.gguf', size: 10, sha256: 'Ab' }, { exists: true, size: 10, sha256: 'ab' }).ok).toBe(true);
    expect(judgeHashFile({ saveAs: 'a.gguf', size: 10, sha256: 'ab' }, { exists: true, size: 9, sha256: null }).ok).toBe(false);
    expect(filesGateArgs('gates --recipe <id>\n', 'gemma')).toBeNull();
    expect(filesGateArgs('also --gates <list>\n', 'gemma')).toEqual(['gates', '--recipe', 'gemma', '--gates', 'files']);
    expect(filesGateArgs('also --gate <id>\n', '../x')).toBeNull();
    expect(filesGateFromReport({ gates: [{ id: 'speed', status: 'pass' }, { id: 'files', status: 'fail', detail: 'mismatch' }] })).toEqual({ ok: false, detail: 'mismatch' });
    expect(filesGateFromReport({ gates: [{ id: 'speed', status: 'pass' }] })).toBeNull();
    const report: DoctorReport = { at: '2026-01-02T03:04:05.000Z', items: reduceDoctor(facts()), hash: { recipeId: 'gemma', at: '2026-01-02T03:05:00.000Z', ok: true, detail: 'matched' } };
    const md = reportMarkdown(report);
    expect(md).toContain('# Doctor report');
    expect(md).toContain('## Windows on Arm64');
    expect(md).toContain('## File fingerprints');
    expect(md).toContain('gemma: matched');
  });
});
