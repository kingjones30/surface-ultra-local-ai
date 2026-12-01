import * as fs from 'fs';
import * as path from 'path';
import { isDeviceName, pathRejected } from './pathSyntax';
import { insideRoot } from './windowPolicy';

export { pathRejected } from './pathSyntax';

export interface FolderLimits {
  windowsDir?: string;
  installDirs?: string[];
}

function windowsDir(limits?: FolderLimits): string {
  return path.resolve(limits?.windowsDir || process.env.SystemRoot || 'C:\\Windows');
}

/** True when `candidate` is `root` or a directory inside it. */
export function insideOrEqual(root: string, candidate: string): boolean {
  return insideRoot(root, candidate);
}

export function folderForbidden(value: string, limits?: FolderLimits): string | null {
  const syntax = pathRejected(value);
  if (syntax) return syntax;
  let full: string;
  try { full = path.resolve(value); } catch { return 'resolve'; }
  if (pathRejected(full)) return pathRejected(full);
  if (insideOrEqual(windowsDir(limits), full)) return 'windows';
  for (const dir of limits?.installDirs ?? []) {
    if (dir && insideOrEqual(dir, full)) return 'install';
  }
  return null;
}

export function settingsFolderProblem(value: string, limits?: FolderLimits): string | null {
  const problem = folderForbidden(value, limits);
  if (!problem) return null;
  if (problem === 'windows') return 'That folder is inside Windows, so it was not saved.';
  if (problem === 'install') return 'That folder is inside the app install, so it was not saved.';
  if (problem === 'unc') return 'A network path was not saved.';
  return 'A folder path was not valid.';
}

function linkOrMissing(target: string): 'ok' | 'missing' | 'link' | 'other' {
  let st: fs.Stats;
  try { st = fs.lstatSync(target); } catch { return 'missing'; }
  if (st.isSymbolicLink()) return 'link';
  return 'ok';
}

/** Walk from the root. A symlink or junction anywhere on the way is a refusal. */
export function chainIsReal(root: string, target: string): { ok: true; path: string } | { ok: false; error: string } {
  const syntax = pathRejected(target);
  if (syntax) return { ok: false, error: 'That path is not allowed.' };
  const base = path.resolve(root);
  const full = path.resolve(target);
  if (!insideRoot(base, full)) return { ok: false, error: 'That path is outside its folder.' };
  const rel = path.relative(base, full);
  let current = base;
  if (linkOrMissing(current) === 'link') return { ok: false, error: 'That folder is a link, so nothing was changed.' };
  for (const part of rel.split(path.sep).filter(Boolean)) {
    if (isDeviceName(part)) return { ok: false, error: 'That path is not allowed.' };
    current = path.join(current, part);
    const kind = linkOrMissing(current);
    if (kind === 'link') return { ok: false, error: 'That path follows a link, so nothing was changed.' };
    if (kind === 'missing') return { ok: false, error: 'missing' };
  }
  return { ok: true, path: full };
}

/** A file that already exists inside `root`, and is not reached through a link. */
export function realFileInside(root: string, target: string): { ok: true; path: string } | { ok: false; error: string } {
  const chain = chainIsReal(root, target);
  if (!chain.ok) return chain;
  let st: fs.Stats;
  try { st = fs.lstatSync(chain.path); } catch { return { ok: false, error: 'missing' }; }
  if (st.isSymbolicLink()) return { ok: false, error: 'That path follows a link, so nothing was changed.' };
  if (!st.isFile()) return { ok: false, error: 'That path is not a file.' };
  return { ok: true, path: chain.path };
}

/** A user-chosen file. Not a link, not a device, not under Windows or the install directory. */
export function readableUserFile(target: string, limits?: FolderLimits): { ok: true; path: string } | { ok: false; error: string } {
  const problem = folderForbidden(target, limits);
  if (problem) return { ok: false, error: 'That file path is not allowed.' };
  const full = path.resolve(target);
  let current = path.parse(full).root;
  const rel = path.relative(current, full);
  for (const part of rel.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const kind = linkOrMissing(current);
    if (kind === 'link') return { ok: false, error: 'That file path is a link, so it was not read.' };
    if (kind === 'missing') return { ok: false, error: 'That file is not there.' };
  }
  let st: fs.Stats;
  try { st = fs.lstatSync(full); } catch { return { ok: false, error: 'That file is not there.' }; }
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'That file path is not allowed.' };
  return { ok: true, path: full };
}

/**
 * Reads a file the user picked (already checked by `readableUserFile`) through one handle, so the size that is checked
 * belongs to the file that is read, and a file that grows meanwhile is read only up to that size. Null when the file
 * is larger than `max`.
 */
export function readCapped(file: string, max: number): Buffer | null {
  const fd = fs.openSync(file, 'r');
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) throw new Error('That path is not a file.');
    const size = opened.size;
    if (size > max) return null;
    const buf = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const n = fs.readSync(fd, buf, offset, size - offset, offset);
      if (n === 0) break;
      offset += n;
    }
    return offset === size ? buf : buf.subarray(0, offset);
  } finally {
    fs.closeSync(fd);
  }
}

function sameFile(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

/**
 * A library delete target. Files inside the models folder must be real files.
 * A known file that lives elsewhere may be removed only when it is that exact file, or its `.part`.
 */
export function deletableTarget(
  target: string,
  modelsDir: string,
  known: { absolutePath: string }[],
  limits?: FolderLimits,
): { ok: true; path: string } | { ok: true; skip: true } | { ok: false; error: string } {
  if (pathRejected(target)) return { ok: false, error: 'That path is not allowed.' };
  let full: string;
  try { full = path.resolve(target); } catch { return { ok: false, error: 'That path is not allowed.' }; }
  const root = path.resolve(modelsDir);
  const rel = path.relative(root, full);
  const inside = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  if (inside) {
    const chain = realFileInside(root, full);
    if (!chain.ok && chain.error === 'missing') return { ok: true, skip: true };
    if (!chain.ok) return chain;
    return chain;
  }
  const match = known.some((file) => sameFile(file.absolutePath, full) || sameFile(`${file.absolutePath}.part`, full));
  if (!match) return { ok: false, error: 'That path is outside the library, so nothing was removed.' };
  if (folderForbidden(full, limits)) return { ok: false, error: 'That path is not allowed.' };
  const opened = readableUserFile(full, limits);
  if (!opened.ok && opened.error === 'That file is not there.') return { ok: true, skip: true };
  return opened;
}

export function safeSaveAs(name: string): boolean {
  if (typeof name !== 'string' || !name || name.length > 180) return false;
  if (name === '.' || name === '..' || name.includes('..')) return false;
  if (/[\\/:]/.test(name) || /[<>"|?*]/.test(name)) return false;
  for (let i = 0; i < name.length; i += 1) if (name.charCodeAt(i) < 32) return false;
  return pathRejected(name) === null;
}
