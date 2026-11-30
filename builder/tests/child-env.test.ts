import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareCopilotRun } from '../src/copilot/driver.js';
import { containerEnvironment, nodeModeEnvironment, type CopilotDirs } from '../src/mxc/home.js';
import { COPILOT_LAUNCHER } from '../src/mxc/launch.js';
import { runProcess } from '../src/tools/run-script.js';
import { isSecretName, scriptEnv } from '../src/tools/system-tools.js';

const dirs: string[] = [];
const savedEnv: Record<string, string | undefined> = {};

function setEnv(values: Record<string, string>): void {
  for (const [name, value] of Object.entries(values)) {
    if (!(name in savedEnv)) savedEnv[name] = process.env[name];
    process.env[name] = value;
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    delete savedEnv[name];
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-ultra-env-'));
  dirs.push(dir);
  return dir;
}

describe('environment of programs the builder starts', () => {
  it('scripts get no tokens, keys or Node mode; settings and paths pass through', () => {
    const env = scriptEnv({
      PATH: 'C:\\Windows\\System32',
      SystemRoot: 'C:\\Windows',
      CUDA_PATH: 'C:\\cuda',
      SURFACE_ULTRA_ROUTERPORT: '9930',
      COPILOT_GITHUB_TOKEN: 'copilot-token',
      GH_TOKEN: 'gh-token',
      GITHUB_TOKEN: 'github-token',
      HF_TOKEN: 'hf-token',
      AZURE_CLIENT_SECRET: 'azure-secret',
      OPENAI_API_KEY: 'api-key',
      electron_run_as_node: '1',
    });
    expect(Object.keys(env).sort()).toEqual(['CUDA_PATH', 'PATH', 'SURFACE_ULTRA_ROUTERPORT', 'SystemRoot']);
    expect(isSecretName('COPILOT_GITHUB_TOKEN')).toBe(true);
    expect(isSecretName('SURFACE_ULTRA_ROUTERPORT')).toBe(false);
  });

  it('a real repo-script child sees neither the Copilot token nor ELECTRON_RUN_AS_NODE', async () => {
    setEnv({ COPILOT_GITHUB_TOKEN: 'marker-copilot-token', ELECTRON_RUN_AS_NODE: '1', SURFACE_ULTRA_ENVPROBE: 'kept' });
    const script = [
      "$t = [Environment]::GetEnvironmentVariable('COPILOT_GITHUB_TOKEN')",
      "$e = [Environment]::GetEnvironmentVariable('ELECTRON_RUN_AS_NODE')",
      "$k = [Environment]::GetEnvironmentVariable('SURFACE_ULTRA_ENVPROBE')",
      'Write-Output "token=[$t] node=[$e] kept=[$k]"',
    ].join('; ');
    const result = await runProcess('powershell.exe', ['-NoProfile', '-Command', script], 30_000);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('token=[] node=[] kept=[kept]');
    expect(result.stdout).not.toContain('marker-copilot-token');
  }, 40_000);

  it('unsandboxed Copilot gets COPILOT_GITHUB_TOKEN only, never GH_TOKEN, other keys or Node mode', () => {
    setEnv({
      COPILOT_GITHUB_TOKEN: 'copilot-token',
      GH_TOKEN: 'broad-gh-token',
      GITHUB_TOKEN: 'broad-github-token',
      HF_TOKEN: 'hf-token',
      ELECTRON_RUN_AS_NODE: '1',
    });
    const prepared = prepareCopilotRun({
      cwd: tempDir(),
      model: 'any-model',
      prompt: 'prompt',
      serverJs: 'builder/dist/server.js',
      repoRoot: 'repo-root',
      timeoutMs: 1,
    });
    expect(prepared.env.COPILOT_GITHUB_TOKEN).toBe('copilot-token');
    for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'HF_TOKEN', 'ELECTRON_RUN_AS_NODE']) {
      expect(prepared.env[name], name).toBeUndefined();
    }
  });

  it('the contained launcher runs as Node when the builder runs on the app binary', () => {
    expect(nodeModeEnvironment({ ...process.versions, electron: '45.5.0' })).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
    expect(nodeModeEnvironment({ ...process.versions, electron: undefined } as unknown as NodeJS.ProcessVersions)).toEqual({});
    const root = tempDir();
    const copilotDirs: CopilotDirs = {
      home: path.join(root, 'home'), cache: path.join(root, 'cache'), localAppData: path.join(root, 'local'),
      appData: path.join(root, 'roaming'), temp: path.join(root, 'tmp'),
    };
    // Under plain node.exe (this test run) the container gets no Node-mode variable at all.
    expect(containerEnvironment(copilotDirs, ['C:\\Windows\\System32']).ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it('the launcher hands Copilot the token from stdin and strips Node mode', async () => {
    const probe = 'process.stdout.write(JSON.stringify({node:process.env.ELECTRON_RUN_AS_NODE||null,token:process.env.COPILOT_GITHUB_TOKEN||null}))';
    const payload = JSON.stringify({ githubToken: 'stdin-token', exe: process.execPath, args: ['-e', probe] });
    const output = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const env: NodeJS.ProcessEnv = { ...scriptEnv(), ELECTRON_RUN_AS_NODE: '1' };
      const child = spawn(process.execPath, ['-e', COPILOT_LAUNCHER], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
      child.on('close', (code) => resolve({ code, stdout, stderr }));
      child.stdin.end(payload);
    });
    expect(output.stderr).toBe('');
    expect(output.code).toBe(0);
    expect(JSON.parse(output.stdout)).toEqual({ node: null, token: 'stdin-token' });
  }, 30_000);
});
