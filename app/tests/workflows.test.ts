import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { parse } from 'yaml';

const workflowsDir = path.resolve(__dirname, '../../.github/workflows');
const mayBeUnsigned = ['engine.yml', 'nightly.yml', 'weekly.yml'];
const releaseWorkflows = [...mayBeUnsigned, 'native-beta.yml'];

type Step = { name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> };
type Job = { 'runs-on': string; permissions?: Record<string, string>; steps: Step[] };
type Workflow = { name: string; on: Record<string, unknown>; permissions?: Record<string, string>; jobs: Record<string, Job> };

function load(file: string): { text: string; doc: Workflow } {
  const text = fs.readFileSync(path.join(workflowsDir, file), 'utf8');
  return { text, doc: parse(text) as Workflow };
}

describe('GitHub Actions workflows', () => {
  const files = fs.readdirSync(workflowsDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml')).sort();

  it('ships the seven expected workflows', () => {
    expect(files).toEqual(['ci.yml', 'codeql.yml', 'engine.yml', 'native-beta.yml', 'nightly.yml', 'recipe-files.yml', 'weekly.yml']);
  });

  it('recipe-files.yml: the check job is read-only, only the commit job can write and it runs no project code', () => {
    const { doc } = load('recipe-files.yml');
    expect(doc.permissions).toEqual({});
    const { check, commit } = doc.jobs;
    expect(check.permissions).toEqual({ contents: 'read' });
    expect(commit.permissions).toEqual({ contents: 'write' });
    expect(check.steps.some((step) => (step.run ?? '').includes('node scripts/check-catalog.mjs --write'))).toBe(true);
    for (const step of commit.steps) {
      expect(step.uses ?? '').not.toMatch(/actions\/checkout|setup-node|setup-python/);
      expect(step.run ?? '').not.toMatch(/\bnpm\b|\bnode\b|\.ps1|\.mjs|git push/);
    }
    // Writes only on main, and only over the exact catalog the check job read.
    expect(JSON.stringify(commit)).toContain("github.ref == 'refs/heads/main'");
    expect(JSON.stringify(commit)).toContain('needs.check.outputs.blob');
  });

  it('pins every action to a full commit SHA with its version in a comment', () => {
    for (const file of files) {
      const { text } = load(file);
      const uses = [...text.matchAll(/uses:\s*(\S+)(.*)$/gm)];
      expect(uses.length).toBeGreaterThan(0);
      for (const [, ref, rest] of uses) {
        expect(ref, `${file}: ${ref}`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
        expect(rest, `${file}: ${ref}`).toMatch(/#\s*v\d+\.\d+\.\d+/);
      }
    }
  });

  it('never keeps the token in the checkout', () => {
    for (const file of files) {
      const { doc } = load(file);
      for (const job of Object.values(doc.jobs)) {
        for (const step of job.steps) {
          if (step.uses?.startsWith('actions/checkout@')) expect(step.with?.['persist-credentials'], file).toBe(false);
        }
      }
    }
  });

  for (const file of releaseWorkflows) {
    it(`${file}: the build job is read-only on Windows Arm64, only the publish job can write and it runs no project code`, () => {
      const { doc } = load(file);
      expect(doc.permissions).toEqual({});
      const { build, publish } = doc.jobs;
      expect(String(build['runs-on'])).toBe('windows-11-arm');
      expect(build.permissions).toEqual({ contents: 'read' });
      expect(publish.permissions).toEqual({ contents: 'write' });
      for (const step of publish.steps) {
        expect(step.uses ?? '').not.toMatch(/actions\/checkout|setup-node|setup-python/);
        expect(step.run ?? '').not.toMatch(/\bnpm\b|\bnode\b|\.ps1/);
      }
    });

    it(`${file}: signing secrets appear only in the signing step`, () => {
      const { doc } = load(file);
      for (const job of Object.values(doc.jobs)) {
        for (const step of job.steps) {
          const usesSecrets = JSON.stringify(step).includes('secrets.');
          if (usesSecrets) expect(step.name ?? '', file).toMatch(/sign/i);
          if (usesSecrets) expect(step.run ?? '', file).not.toMatch(/\bnpm (ci|install|run)\b|stage-builder/);
        }
      }
    });
  }

  it('fails a multi-command PowerShell step on the first failing command', () => {
    for (const file of files) {
      const { doc } = load(file);
      for (const job of Object.values(doc.jobs)) {
        for (const step of job.steps) {
          const run = step.run ?? '';
          const natives = run.split('\n').filter((line) => /^\s*(npm|npx|node|git|gh|python)\b/.test(line));
          if (natives.length > 1) expect(run, `${file}: ${step.name}`).toContain('$PSNativeCommandUseErrorActionPreference = $true');
        }
      }
    }
  });

  it('tags nightlies with the semver itself so the updater sees the nightly channel', () => {
    const script = fs.readFileSync(path.resolve(workflowsDir, '../scripts/Get-ReleaseVersion.ps1'), 'utf8');
    expect(script).toContain('tag = "v$version"');
    const { text } = load('nightly.yml');
    expect(text).toContain("'v*-nightly.*'");
    expect(text).toContain('--prerelease');
  });

  it('never replaces a published engine release', () => {
    const { text } = load('engine.yml');
    expect(text).not.toMatch(/gh release delete/);
    expect(text).toContain('is already released');
  });

  it('stages Copilot Build Mode before packaging and never prints secrets', () => {
    for (const file of ['ci.yml', 'nightly.yml', 'weekly.yml']) {
      const { text } = load(file);
      expect(text, file).toContain('node scripts/stage-builder.mjs');
      expect(text.indexOf('stage-builder'), file).toBeLessThan(text.indexOf('electron-builder --win'));
    }
    for (const file of files) expect(load(file).text).not.toMatch(/(echo|Write-(Host|Output))\s+.*secrets\./);
  });

  it('weekly.yml: publishes a plain-named installer and starts the notes with an Install section', () => {
    const { text } = load('weekly.yml');
    expect(text).toContain("Copy-Item $installer (Join-Path release 'Super-Ultra-Setup.exe')");
    expect(text).toContain('/releases/download/$env:TAG/Super-Ultra-Setup.exe');
    expect(text).toContain("'## Install'");
  });

  it('says so in the release notes when a build is unsigned', () => {
    for (const file of mayBeUnsigned) expect(load(file).text).toContain('unsigned build: Windows may warn');
  });

  it('native-beta.yml: is started by hand, never becomes the latest release and stops without the signing settings', () => {
    const { text, doc } = load('native-beta.yml');
    expect(Object.keys(doc.on)).toEqual(['workflow_dispatch']);
    expect(text).toContain('--prerelease --latest=false');
    expect(text).not.toContain('unsigned build');
  });
});
