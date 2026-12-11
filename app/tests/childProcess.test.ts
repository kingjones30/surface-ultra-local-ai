import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { findOnPath, isSecretName, toolPath, withoutSecrets } from '../electron/childProcess';
import { builderChildEnv, scriptChildEnv } from '../electron/buildLaunch';

const electronDir = path.resolve(__dirname, '../electron');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('starting other programs', () => {
  it('runs Windows tools by their full System32 path', () => {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    expect(toolPath('powershell.exe')).toBe(path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
    expect(toolPath('taskkill.exe')).toBe(path.win32.join(root, 'System32', 'taskkill.exe'));
    expect(toolPath('nvidia-smi')).toBe(path.win32.join(root, 'System32', 'nvidia-smi.exe'));
    expect(toolPath('C:\\Python\\python.exe')).toBe('C:\\Python\\python.exe');
    expect(toolPath('uv')).toBe('uv');
  });

  it('never spawns a bare Windows tool name; the shared helpers resolve names through toolPath', () => {
    const bare = /\b(spawn|execFile|spawnSync|execFileSync)\(\s*'(powershell|cmd|taskkill|tasklist|where|nvidia-smi|winget)(\.exe)?'/;
    for (const file of sources(electronDir)) {
      const text = fs.readFileSync(file, 'utf8');
      expect(bare.test(text), path.relative(electronDir, file)).toBe(false);
    }
    const read = (rel: string) => fs.readFileSync(path.join(electronDir, rel), 'utf8');
    expect(read('host.ts')).toContain('execFile(toolPath(cmd), args, { timeout, windowsHide: true, cwd: safeCwd(), env: childEnv()');
    expect(read('features/monitor/proc.ts')).toContain('spawn(toolPath(command), args, { windowsHide: true, cwd: opts.cwd ?? safeCwd(), env: (opts.env ?? childEnv())');
    expect(read('features/copilot-center/index.ts')).toContain('execFile(toolPath(cmd), args, { timeout: 20000, windowsHide: true, cwd: safeCwd(), env: childEnv()');
  });

  it('finds a program on PATH by its full path, never in the current folder', () => {
    const files = new Set(['C:\\Tools\\copilot.exe', 'D:\\npm\\copilot.cmd', '.\\copilot.exe', 'bin\\copilot.exe']);
    const exists = (file: string) => files.has(file);
    const find = (PATH: string) => findOnPath('copilot', { env: { Path: PATH }, platform: 'win32', exists });
    expect(find('C:\\Windows;"C:\\Tools"')).toBe('C:\\Tools\\copilot.exe');
    expect(find('.;bin;C:\\Windows')).toBeNull();
    expect(find('D:\\npm')).toBeNull();
    expect(find('')).toBeNull();
    expect(findOnPath('copilot', { env: {}, platform: 'win32', exists })).toBeNull();
    expect(findOnPath('..\\copilot', { env: { PATH: 'C:\\Tools' }, platform: 'win32', exists })).toBeNull();
    expect(findOnPath('copilot', { env: { PATH: 'bin:/usr/local/bin' }, platform: 'linux', exists: (f) => f === '/usr/local/bin/copilot' }))
      .toBe('/usr/local/bin/copilot');
  });

  it('knows what a secret looks like', () => {
    for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'COPILOT_GITHUB_TOKEN', 'HF_TOKEN', 'HUGGING_FACE_HUB_TOKEN', 'OPENAI_API_KEY', 'AZURE_CLIENT_SECRET', 'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'MY_PASSWORD', 'GITHUB_PAT', 'DB_CREDENTIALS']) {
      expect(isSecretName(name), name).toBe(true);
    }
    for (const name of ['PATH', 'SystemRoot', 'LOCALAPPDATA', 'USERPROFILE', 'SURFACE_ULTRA_MODELSDIR', 'PROCESSOR_ARCHITECTURE', 'TEMP', 'PATHEXT', 'COMSPEC', 'NUMBER_OF_PROCESSORS']) {
      expect(isSecretName(name), name).toBe(false);
    }
  });

  it('scripts (router, AI services) get no tokens; Copilot Build Mode gets only the Copilot token', () => {
    const base = { PATH: 'C:\\Windows', GH_TOKEN: 'gh-x', GITHUB_TOKEN: 'gh-y', COPILOT_GITHUB_TOKEN: 'cp-z', HF_TOKEN: 'hf-w', OPENAI_API_KEY: 'sk-v', LOCALAPPDATA: 'C:\\L' };
    const script = scriptChildEnv(base, { modelsDir: 'D:\\m', llamaServer: 'D:\\e\\llama-server.exe', routerPort: 9930, servicesDir: 'D:\\s', servicesPort: 9940 });
    expect(Object.values(script)).not.toContain('gh-x');
    expect(Object.values(script)).not.toContain('cp-z');
    expect(Object.values(script)).not.toContain('hf-w');
    expect(script.PATH).toBe('C:\\Windows');
    expect(script.SURFACE_ULTRA_MODELSDIR).toBe('D:\\m');
    const builder = builderChildEnv(base, { repoRoot: 'D:\\r', modelsDir: 'D:\\m', llamaServer: 'D:\\e\\llama-server.exe', routerPort: 9930 });
    expect(builder.COPILOT_GITHUB_TOKEN).toBe('cp-z');
    expect(Object.values(builder)).not.toContain('gh-x');
    expect(Object.values(builder)).not.toContain('gh-y');
    expect(Object.values(builder)).not.toContain('sk-v');
    expect(withoutSecrets({ A: '1', SOME_TOKEN: 's' })).toEqual({ A: '1' });
  });

  it('never hands a child a raw copy of the app environment', () => {
    // A spread of process.env passes every token and key along; children start from childEnv() / withoutSecrets().
    const raw = /\.\.\.process\.env\b|Object\.assign\(\s*\{\s*\}\s*,\s*process\.env\b|env:\s*process\.env\b/;
    for (const file of sources(electronDir)) {
      const text = fs.readFileSync(file, 'utf8');
      expect(raw.test(text), path.relative(electronDir, file)).toBe(false);
    }
    expect(fs.readFileSync(path.join(electronDir, 'features', 'doctor', 'collect.ts'), 'utf8')).toContain("{ ...childEnv(), ELECTRON_RUN_AS_NODE: '1' }");
  });

  it('parses PDFs without eval, font faces or XFA', () => {
    const extract = fs.readFileSync(path.join(electronDir, 'features', 'docs', 'extract.ts'), 'utf8');
    expect(extract).toMatch(/getDocument\(\{[^}]*isEvalSupported: false/);
    expect(extract).toMatch(/getDocument\(\{[^}]*enableXfa: false/);
  });
});
