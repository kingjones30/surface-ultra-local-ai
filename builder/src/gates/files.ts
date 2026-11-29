// Catalog files: present, same size, same SHA-256. The hash is streamed and cached by path + size + mtime.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CatalogRecipe, Settings } from '../settings.js';
import { recipeFilePath } from '../settings.js';
import type { GateResult } from '../types.js';
import { errorText, gateResult } from './util.js';

type HashCache = Record<string, string>;

function cacheKey(file: string, size: number, mtimeMs: number): string {
  // Nearest millisecond. A stat can carry a fraction, and restoring that timestamp
  // lands on the rounded millisecond. Truncating would miss the cache and rehash.
  return `${file}|${size}|${Math.round(mtimeMs)}`;
}

function cachePath(settings: Settings): string {
  return path.join(settings.stateDir, 'hash-cache.json');
}

function readCache(file: string): HashCache {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: HashCache = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value)) out[key] = value.toLowerCase();
    }
    return out;
  } catch {
    return {};
  }
}

function writeCache(file: string, cache: HashCache): void {
  // The cache only skips a repeat hash. A blocked state path must not fail a file that already matched.
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2));
    try {
      fs.renameSync(tmp, file);
    } catch {
      fs.rmSync(file, { force: true });
      fs.renameSync(tmp, file);
    }
  } catch {
    // Leave the measurement as it is. The next run hashes again.
  }
}

function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => { hash.update(chunk); });
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function gateFiles(recipe: CatalogRecipe, settings: Settings): Promise<GateResult> {
  const started = Date.now();
  const store = cachePath(settings);
  const cache = readCache(store);
  let cacheDirty = false;
  let matched = 0;
  try {
    for (const file of recipe.files) {
      const full = recipeFilePath(settings, file);
      let st: fs.Stats;
      try {
        st = fs.statSync(full);
      } catch (e) {
        const code = isRecordCode(e);
        const why = code === 'ENOENT' ? 'is missing' : `could not be read (${errorText(e)})`;
        return gateResult('files', 'fail', {
          files: recipe.files.length, matched, failedFile: file.saveAs, present: false,
        }, { files: recipe.files.length, expectedSize: file.size }, `Files failed: ${file.saveAs} ${why}.`, started);
      }
      if (!st.isFile()) {
        return gateResult('files', 'fail', {
          files: recipe.files.length, matched, failedFile: file.saveAs, present: false,
        }, { files: recipe.files.length }, `Files failed: ${file.saveAs} is not a file.`, started);
      }
      if (st.size !== file.size) {
        return gateResult('files', 'fail', {
          files: recipe.files.length, matched, failedFile: file.saveAs, actualSize: st.size, expectedSize: file.size,
        }, { files: recipe.files.length, expectedSize: file.size }, `Files failed: ${file.saveAs} is ${st.size} bytes and the catalog size is ${file.size}.`, started);
      }
      const key = cacheKey(full, st.size, st.mtimeMs);
      let sha = cache[key];
      if (!sha) {
        sha = (await hashFile(full)).toLowerCase();
        cache[key] = sha;
        cacheDirty = true;
        writeCache(store, cache);
        cacheDirty = false;
      }
      if (sha !== file.sha256.toLowerCase()) {
        return gateResult('files', 'fail', {
          files: recipe.files.length, matched, failedFile: file.saveAs, actualSha256: sha, expectedSha256: file.sha256.toLowerCase(),
        }, { files: recipe.files.length, expectedSha256: file.sha256.toLowerCase() }, `Files failed: ${file.saveAs} SHA-256 is ${sha} and the catalog SHA-256 is ${file.sha256.toLowerCase()}.`, started);
      }
      matched += 1;
    }
  } catch (e) {
    return gateResult('files', 'fail', { files: recipe.files.length, matched }, { files: recipe.files.length }, `Files failed: ${errorText(e)}.`, started);
  } finally {
    if (cacheDirty) writeCache(store, cache);
  }
  const n = recipe.files.length;
  const noun = n === 1 ? 'file' : 'files';
  return gateResult('files', 'pass', { files: n, matched }, { files: n }, `Files passed: ${n} catalog ${noun} matched in size and SHA-256.`, started);
}

function isRecordCode(e: unknown): string | undefined {
  if (typeof e === 'object' && e !== null && 'code' in e && typeof (e as { code: unknown }).code === 'string') {
    return (e as { code: string }).code;
  }
  return undefined;
}
