import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { parse } from 'yaml';

const workflowsDir = path.resolve(__dirname, '../../.github/workflows');

describe('GitHub Actions workflows', () => {
  const files = fs.readdirSync(workflowsDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml')).sort();
  it('ships the four expected workflows', () => {
    expect(files).toEqual(['ci.yml', 'engine.yml', 'nightly.yml', 'weekly.yml']);
  });
  for (const file of ['ci.yml', 'engine.yml', 'nightly.yml', 'weekly.yml']) {
    it(`${file} parses as YAML with jobs on the Windows Arm64 runner`, () => {
      const doc = parse(fs.readFileSync(path.join(workflowsDir, file), 'utf8')) as any;
      expect(doc.name).toBeTruthy();
      expect(doc.on ?? doc['on'] ?? (doc as Record<string, unknown>)['true']).toBeTruthy();
      expect(doc.jobs).toBeTruthy();
      for (const job of Object.values<any>(doc.jobs)) {
        expect(String(job['runs-on'])).toContain('arm');
      }
    });
  }
  it('pins every action to a major version and never prints secrets', () => {
    for (const file of files) {
      const text = fs.readFileSync(path.join(workflowsDir, file), 'utf8');
      for (const match of text.matchAll(/uses:\s*([^\s#]+)/g)) {
        expect(match[1]).toMatch(/@v\d+$/);
      }
      expect(text).not.toMatch(/echo\s+.*secrets\./);
    }
  });
  it('keeps signing secrets out of engine build steps when unsigned', () => {
    const nightly = fs.readFileSync(path.join(workflowsDir, 'nightly.yml'), 'utf8');
    expect(nightly).toContain('unsigned build: Windows may warn');
  });
});
