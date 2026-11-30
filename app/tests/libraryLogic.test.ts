import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ALLOWED_PRESET_KEYS, assembleCustomRecipe, chatRecipes, defaultPreset, describeLibrary, filesOnlyGateArgs,
  planFileDelete, planRecipeDelete, saveAsFor, specTypeNeedsDraft, validateCustomRecipe,
  type CustomRecipeInput, type KnownRecipeFile,
} from '../electron/features/library/logic';
import { applyDelete, prepareImport, recipeDeletePlan } from '../electron/features/library/files';

function input(over: Partial<CustomRecipeInput> = {}): CustomRecipeInput {
  return {
    id: 'my-model',
    title: 'My model',
    files: [{ role: 'model', absolutePath: 'D:\\models\\mine.gguf' }],
    preset: defaultPreset(),
    ...over,
  };
}

function known(over: Partial<KnownRecipeFile>): KnownRecipeFile {
  return {
    recipeId: 'built-in',
    recipeTitle: 'Built in',
    custom: false,
    role: 'model',
    absolutePath: 'D:\\models\\built-in.gguf',
    saveAs: 'built-in.gguf',
    size: 10,
    sha256: 'abc',
    repo: 'org/model',
    ...over,
  };
}

describe('custom recipe validation', () => {
  it('uses the same preset keys and ranges as the builder contract', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../builder/src/types.ts'), 'utf8');
    const block = source.slice(source.indexOf('export const ALLOWED_PRESET_KEYS'), source.indexOf('export type PresetKey'));
    expect(Object.keys(ALLOWED_PRESET_KEYS)).toEqual([
      'ctx-size', 'ubatch-size', 'batch-size', 'spec-draft-n-max', 'spec-type',
      'cache-type-k', 'cache-type-v', 'flash-attn', 'fit',
    ]);
    for (const key of Object.keys(ALLOWED_PRESET_KEYS)) expect(block).toContain(`'${key}'`);
    expect(block).toContain('min: 8192, max: 262144');
    expect(block).toContain('min: 1, max: 16');
    expect(block).toContain("'ngram-simple,draft-mtp'");
  });

  it('accepts one model file and the default settings', () => {
    const result = validateCustomRecipe(input(), ['other']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preset['ctx-size']).toBe(8192);
    expect(result.preset['flash-attn']).toBe('on');
  });

  it('rejects bad ids, catalog collisions, ranges, roles, and missing draft files', () => {
    expect(validateCustomRecipe(input({ id: 'Bad Id' }), []).ok).toBe(false);
    expect(validateCustomRecipe(input(), ['my-model']).ok).toBe(false);
    expect(validateCustomRecipe(input({ title: '' }), []).ok).toBe(false);
    expect(validateCustomRecipe(input({ files: [] }), []).ok).toBe(false);
    expect(validateCustomRecipe(input({
      files: [
        { role: 'model', absolutePath: 'D:\\models\\a.gguf' },
        { role: 'model', absolutePath: 'D:\\models\\b.gguf' },
      ],
    }), []).ok).toBe(false);
    expect(validateCustomRecipe(input({
      files: [{ role: 'model', absolutePath: 'models\\mine.gguf' }],
    }), []).ok).toBe(false);
    expect(validateCustomRecipe(input({
      files: [{ role: 'model', absolutePath: 'D:\\models\\mine.bin' }],
    }), []).ok).toBe(false);
    expect(validateCustomRecipe(input({
      files: [{ role: 'model', absolutePath: '\\\\server\\share\\mine.gguf' }],
    }), []).ok).toBe(false);
    expect(validateCustomRecipe(input({
      files: [{ role: 'model', absolutePath: 'C:\\Windows\\System32\\mine.gguf' }],
    }), []).ok).toBe(false);
    expect(validateCustomRecipe(input({
      files: [{ role: 'model', absolutePath: 'C:\\models\\..\\Windows\\mine.gguf' }],
    }), []).ok).toBe(false);
    expect(validateCustomRecipe(input({
      files: [{ role: 'model', absolutePath: 'C:\\Windows\\..\\models\\mine.gguf' }],
    }), []).ok).toBe(true);
    const wide = defaultPreset();
    wide['ctx-size'] = 100;
    expect(validateCustomRecipe(input({ preset: wide }), []).ok).toBe(false);
    const extra = { ...defaultPreset(), nope: 1 } as CustomRecipeInput['preset'];
    expect(validateCustomRecipe(input({ preset: extra }), []).ok).toBe(false);
    const drafting = defaultPreset();
    drafting['spec-type'] = 'draft-mtp';
    expect(specTypeNeedsDraft('draft-mtp')).toBe(true);
    expect(specTypeNeedsDraft('ngram-simple,draft-mtp')).toBe(true);
    expect(specTypeNeedsDraft('none')).toBe(false);
    expect(validateCustomRecipe(input({ preset: drafting }), []).ok).toBe(false);
    const withDraft = validateCustomRecipe(input({
      preset: drafting,
      files: [
        { role: 'model', absolutePath: 'D:\\models\\mine.gguf' },
        { role: 'draft', absolutePath: 'D:\\models\\draft.gguf' },
      ],
    }), []);
    expect(withDraft.ok).toBe(true);
  });

  it('stores a custom recipe with absolute files and a stable summary', () => {
    const taken = new Set(['mine.gguf']);
    const saveAs = saveAsFor('my-model', 'D:\\models\\mine.gguf', taken);
    expect(saveAs).toBe('my-model--mine.gguf');
    expect(taken.has('mine.gguf')).toBe(true);
    const again = saveAsFor('my-model', 'D:\\models\\mine.gguf', new Set(['mine.gguf', 'my-model--mine.gguf']));
    expect(again).toBe('my-model--2--mine.gguf');
    const recipe = assembleCustomRecipe({
      id: 'my-model',
      title: 'My model',
      preset: defaultPreset(),
      files: [
        { role: 'model', absolutePath: 'D:\\models\\mine.gguf', size: 4, sha256: 'ABC', saveAs },
        { role: 'mmproj', absolutePath: 'D:\\models\\proj.gguf', size: 2, sha256: 'DEF', saveAs: 'proj.gguf' },
      ],
    });
    expect(recipe.summary).toBe('A model you added from your own files.');
    expect(recipe.memoryGB).toBe(0);
    expect(recipe.files[0].sha256).toBe('abc');
    expect(recipe.files[0].repo).toBe('');
    expect(recipe.copilot.vision).toBe(true);
    expect(recipe.copilot.maxPromptTokens).toBe(8192);
    const ready = chatRecipes([recipe], [{ absolutePath: 'd:/models/mine.gguf', size: 4 }, { absolutePath: 'D:\\models\\proj.gguf', size: 2 }]);
    expect(ready.map((item) => item.id)).toEqual(['my-model']);
    expect(chatRecipes([recipe], [{ absolutePath: 'D:\\models\\mine.gguf', size: 4 }])).toEqual([]);
  });
});

describe('library delete plans and snapshot', () => {
  it('lists every recipe a deleted file would stop, and keeps files other recipes still use', () => {
    const shared = 'D:\\models\\shared.gguf';
    const own = 'D:\\models\\only.gguf';
    const files = [
      known({ recipeId: 'custom-a', recipeTitle: 'A', custom: true, absolutePath: shared, saveAs: 'shared.gguf', repo: '' }),
      known({ recipeId: 'custom-b', recipeTitle: 'B', custom: true, absolutePath: shared, saveAs: 'shared.gguf', repo: '' }),
      known({ recipeId: 'custom-a', recipeTitle: 'A', custom: true, absolutePath: own, saveAs: 'only.gguf', role: 'draft', repo: '' }),
    ];
    const filePlan = planFileDelete(shared, files, true);
    expect('error' in filePlan).toBe(false);
    if ('error' in filePlan) return;
    expect(filePlan.recipesStopped.map((recipe) => recipe.id).sort()).toEqual(['custom-a', 'custom-b']);
    expect(filePlan.remove.map((item) => item.kind)).toEqual(['file', 'part']);
    const recipePlan = planRecipeDelete('custom-a', files, [`${own}.part`]);
    expect('error' in recipePlan).toBe(false);
    if ('error' in recipePlan) return;
    expect(recipePlan.keep).toEqual([{ absolutePath: shared, reason: 'Still used by B.' }]);
    expect(recipePlan.remove.map((item) => item.absolutePath)).toEqual([own, `${own}.part`]);
    expect(recipePlan.recipesStopped).toEqual([{ id: 'custom-a', title: 'A' }]);
    expect(planFileDelete('D:\\missing.gguf', files, false)).toEqual({ error: 'That file is not in the library.' });
  });

  it('sums the models folder, keeps outside files separate, and offers repair for a partial catalog download', () => {
    const model = 'D:\\models\\built-in.gguf';
    const part = 'D:\\models\\built-in.gguf.part';
    const outside = 'E:\\imports\\mine.gguf';
    const snapshot = describeLibrary({
      modelsDir: 'D:\\models',
      folderMissing: false,
      entries: [
        { name: 'built-in.gguf', absolutePath: model, size: 10 },
        { name: 'built-in.gguf.part', absolutePath: part, size: 3 },
      ],
      outside: [{ absolutePath: outside, size: 0 }],
      known: [
        known({ absolutePath: model, size: 10, sha256: 'abc' }),
        known({ recipeId: 'my-model', recipeTitle: 'Mine', custom: true, absolutePath: outside, saveAs: 'mine.gguf', size: 8, sha256: 'def', repo: '' }),
      ],
      verified: { 'd:\\models\\built-in.gguf': { at: '2026-01-02T00:00:00.000Z', ok: true, size: 10, sha256: 'abc' } },
      freeBytes: 50,
    });
    expect(snapshot.totalBytes).toBe(13);
    expect(snapshot.outsideBytes).toBe(0);
    expect(snapshot.freeBytes).toBe(50);
    const row = snapshot.files.find((file) => file.absolutePath === model);
    expect(row?.lastVerifiedAt).toBe('2026-01-02T00:00:00.000Z');
    expect(row?.lastVerifiedOk).toBe(true);
    expect(row?.recipes.map((recipe) => recipe.id)).toEqual(['built-in']);
    const partial = snapshot.files.find((file) => file.absolutePath === part);
    expect(partial?.repairRecipeId).toBe('built-in');
    const imported = snapshot.files.find((file) => file.absolutePath === outside);
    expect(imported?.inModelsFolder).toBe(false);
    expect(imported?.repairRecipeId).toBeNull();
    expect(imported?.size).toBe(0);
  });

  it('asks the builder files gate only when help offers a files-only switch', () => {
    expect(filesOnlyGateArgs('usage: gates --recipe <id>', 'demo')).toBeNull();
    expect(filesOnlyGateArgs('gates --recipe and files check via --only', '')).toBeNull();
    expect(filesOnlyGateArgs('gates --recipe <id>\n--only <gate> including files', 'demo')).toEqual(['gates', '--recipe', 'demo', '--only', 'files']);
    expect(filesOnlyGateArgs('gates --recipe <id> --gates <names> files', 'demo')).toEqual(['gates', '--recipe', 'demo', '--gates', 'files']);
  });
});

describe('library file helpers', () => {
  it('does not mutate the taken save-as set and refuses deletes outside the library', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'library-lane-'));
    try {
      const target = path.join(dir, 'mine.gguf');
      fs.writeFileSync(target, 'data');
      const taken = new Set<string>(['other.gguf']);
      const frozen = new Set(taken);
      const prepared = prepareImport(input({ files: [{ role: 'model', absolutePath: target }] }), [], frozen, [
        { role: 'model', absolutePath: target, size: 4, sha256: 'AA' },
      ]);
      expect(prepared.ok).toBe(true);
      expect([...frozen]).toEqual(['other.gguf']);
      if (!prepared.ok) return;
      const row = known({
        recipeId: 'my-model', recipeTitle: 'My model', custom: true, absolutePath: target, saveAs: prepared.recipe.files[0].saveAs, size: 4, sha256: 'aa', repo: '',
      });
      const plan = recipeDeletePlan('built-in', [row]);
      expect(plan).toEqual({ error: 'That custom recipe is not in the library.' });
      const outside = path.join(dir, 'outside.txt');
      fs.writeFileSync(outside, 'nope');
      const blocked = applyDelete(path.join(dir, 'models'), [row], { remove: [{ absolutePath: outside, kind: 'file' }], keep: [], recipesStopped: [] });
      expect('error' in blocked).toBe(true);
      expect(fs.existsSync(outside)).toBe(true);
      const allowed = applyDelete(dir, [row], { remove: [{ absolutePath: target, kind: 'file' }], keep: [], recipesStopped: [] });
      expect(allowed).toEqual({ removed: [target] });
      expect(fs.existsSync(target)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
