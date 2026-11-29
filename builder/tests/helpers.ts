import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function worktreeRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

export function pushEnv(values: Record<string, string | undefined>): () => void {
  const prev = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    prev.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of prev) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

/** A small repo tree with the real catalog, for journal and tool tests. */
export function makeTempRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'su-builder-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.mkdirSync(path.join(root, 'recipes'), { recursive: true });
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'builder', 'state'), { recursive: true });
  const real = worktreeRoot();
  fs.copyFileSync(path.join(real, 'recipes', 'catalog.json'), path.join(root, 'recipes', 'catalog.json'));
  fs.copyFileSync(path.join(real, 'config', 'settings.example.json'), path.join(root, 'config', 'settings.example.json'));
  return root;
}

export function removeTemp(root: string): void {
  if (!root) return;
  const resolved = path.resolve(root);
  if (resolved === path.parse(resolved).root) return;
  if (!path.basename(resolved).startsWith('su-builder-')) return;
  fs.rmSync(resolved, { recursive: true, force: true });
}
