import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const repo = path.resolve(__dirname, '../..');

function run(cmd: string, args: string[], cwd = repo): { code: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: 60000, windowsHide: true });
    return { code: 0, stdout, stderr: '' };
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; stderr?: string };
    return { code: failed.status ?? 1, stdout: String(failed.stdout ?? ''), stderr: String(failed.stderr ?? '') };
  }
}

function python(): string[] {
  const where = run('where.exe', ['python']);
  const real = where.stdout.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.toLowerCase().includes('windowsapps'));
  if (real && run(real, ['-c', 'import sys']).code === 0) return [real];
  const py = run('py', ['-3', '-c', 'import sys']);
  if (py.code === 0 && !py.stdout.includes('Installing Python')) return ['py', '-3'];
  throw new Error('Python was not found');
}

describe('lane scripts', () => {
  it('parses the PowerShell files and merges custom recipes by absolute path', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-lane-'));
    const spaced = path.join(dir, 'my models');
    fs.mkdirSync(spaced);
    const model = path.join(spaced, 'mine.gguf');
    const builtin = path.join(dir, 'models', 'built-in.gguf');
    fs.mkdirSync(path.dirname(builtin), { recursive: true });
    fs.writeFileSync(model, 'mine');
    fs.writeFileSync(builtin, 'built');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'notes');
    const catalog = {
      defaults: { temp: 0.7 },
      recipes: [{
        id: 'built-in',
        title: 'Built in',
        files: [{ role: 'model', saveAs: 'built-in.gguf' }],
        preset: { 'ctx-size': 8192 },
        copilot: { name: 'Built in', vision: false, maxPromptTokens: 8192 },
      }],
    };
    const custom = {
      recipes: [
        { id: 'built-in', title: 'Skip me', files: [], preset: { 'ctx-size': 8192 } },
        {
          id: 'my-model',
          title: 'Mine',
          files: [
            { role: 'model', saveAs: 'mine.gguf', absolutePath: model },
            { role: 'notes', saveAs: 'notes.txt', absolutePath: path.join(dir, 'notes.txt') },
          ],
          preset: { 'ctx-size': 8192 },
          copilot: { name: 'Mine', vision: false, maxPromptTokens: 8192 },
        },
      ],
    };
    fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify(catalog));
    fs.writeFileSync(path.join(dir, 'custom-recipes.json'), JSON.stringify(custom));
    const quote = (value: string) => value.replace(/'/g, "''");
    const command = `
$ErrorActionPreference = 'Stop'
$paths = @(
  '${quote(path.join(repo, 'scripts', 'common.ps1'))}',
  '${quote(path.join(repo, 'scripts', 'Start-Local-Models.ps1'))}',
  '${quote(path.join(repo, 'scripts', 'Add-Copilot-Provider.ps1'))}'
)
foreach ($p in $paths) {
  $tokens = $null
  $parseErrors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($p, [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors -and @($parseErrors).Count -gt 0) { throw ($parseErrors | Out-String) }
}
. '${quote(path.join(repo, 'scripts', 'common.ps1'))}'
$settings = [pscustomobject]@{
  ConfigDir = '${quote(dir)}'
  CatalogPath = '${quote(path.join(dir, 'catalog.json'))}'
  RepoRoot = '${quote(dir)}'
  ModelsDir = '${quote(path.join(dir, 'models'))}'
  PresetPath = '${quote(path.join(dir, 'local-models.ini'))}'
  LogDir = '${quote(path.join(dir, 'logs'))}'
}
$catalog = Get-RecipeCatalog $settings
$ids = @($catalog.recipes | ForEach-Object { [string]$_.id })
$mine = @($catalog.recipes | Where-Object { $_.id -eq 'my-model' })[0]
$file = @($mine.files | Where-Object { $_.role -eq 'model' })[0]
$resolved = Get-RecipeFilePath $settings $file
$quoted = Format-PresetPath $resolved
$ready = @(Write-LocalModelsIni $settings $catalog)
$ini = [System.IO.File]::ReadAllText($settings.PresetPath)
Set-Content -LiteralPath (Join-Path $settings.ConfigDir 'custom-recipes.json') -Value '{' -Encoding ascii
$afterBad = @((Get-RecipeCatalog $settings).recipes | ForEach-Object { [string]$_.id })
[pscustomobject]@{
  ids = ($ids -join ',')
  resolved = $resolved
  quoted = $quoted
  ready = ($ready -join ',')
  ini = $ini
  afterBad = ($afterBad -join ',')
} | ConvertTo-Json -Compress | Set-Content -LiteralPath '${quote(path.join(dir, 'result.json'))}' -Encoding utf8
`;
    try {
      const result = run('powershell.exe', ['-NoProfile', '-Command', command]);
      expect(result.code, result.stderr || result.stdout).toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain('Custom recipes were skipped');
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8').replace(/^\uFEFF/, '')) as { ids: string; resolved: string; quoted: string; ready: string; ini: string; afterBad: string };
      expect(parsed.ids.split(',')).toEqual(['built-in', 'my-model']);
      expect(parsed.resolved.toLowerCase()).toBe(model.toLowerCase());
      expect(parsed.quoted.startsWith('"')).toBe(true);
      expect(parsed.quoted.endsWith('"')).toBe(true);
      expect(parsed.ready.split(',').sort()).toEqual(['built-in', 'my-model']);
      expect(parsed.ini.toLowerCase()).toContain(model.toLowerCase());
      expect(parsed.ini).not.toContain('notes =');
      expect(parsed.afterBad.split(',')).toEqual(['built-in']);
      expect(fs.existsSync(path.join(repo, 'config', 'custom-recipes.json'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('compiles the Copilot provider script and removes only matching providers', () => {
    const py = python();
    const compiled = run(py[0], [...py.slice(1), '-m', 'py_compile', path.join(repo, 'scripts', 'copilot_provider.py')]);
    expect(compiled.code, compiled.stderr).toBe(0);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-lane-'));
    const db = path.join(dir, 'data.db');
    const out = path.join(dir, 'out.json');
    const script = path.join(dir, 'probe.py');
    fs.writeFileSync(script, PROBE);
    try {
      const probed = run(py[0], [...py.slice(1), script, path.join(repo, 'scripts'), db, out]);
      expect(probed.code, probed.stderr || probed.stdout).toBe(0);
      const parsed = JSON.parse(fs.readFileSync(out, 'utf8')) as {
        listed: { id: string; baseUrl: string | null; models: { modelId: string; vision: boolean }[] }[];
        removed: { id: string }[];
        left: string[];
      };
      expect(parsed.listed.map((row) => row.id).sort()).toEqual(['p1', 'p2']);
      expect(parsed.listed.find((row) => row.id === 'p1')?.baseUrl).toBe('http://127.0.0.1:9930/v1');
      expect(parsed.listed.find((row) => row.id === 'p1')?.models[0].vision).toBe(true);
      expect(parsed.removed.map((row) => row.id)).toEqual(['p1']);
      expect(parsed.left).toEqual(['p2']);

      const before = fs.readFileSync(db);
      const removedCli = run(py[0], [...py.slice(1), path.join(repo, 'scripts', 'copilot_provider.py'), '--remove', '--name', 'missing-provider', '--db', db]);
      const backups = fs.readdirSync(dir).filter((name) => name.includes('.backup-'));
      if (removedCli.code === 1) {
        expect(removedCli.stderr).toContain('GitHub Copilot app is running');
        expect(fs.readFileSync(db).equals(before)).toBe(true);
        expect(backups).toEqual([]);
      } else {
        expect(removedCli.code, removedCli.stderr).toBe(0);
        expect(removedCli.stdout).toContain('No matching provider');
        expect(backups).toEqual([]);
        expect(fs.readFileSync(db).equals(before)).toBe(true);
      }
      const listedCli = run(py[0], [...py.slice(1), path.join(repo, 'scripts', 'copilot_provider.py'), '--list', '--db', db]);
      expect(listedCli.code, listedCli.stderr).toBe(0);
      const rows = JSON.parse(listedCli.stdout) as { id: string }[];
      expect(rows.map((row) => row.id)).toEqual(['p2']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});

const PROBE = `
import json, sqlite3, sys
sys.path.insert(0, sys.argv[1])
import copilot_provider as cp
db, out = sys.argv[2], sys.argv[3]
con = sqlite3.connect(db)
con.executescript("""
create table model_providers (id text primary key, name text, created_at text, updated_at text, type text, settings_json text, account_id text);
create table provider_models (id text primary key, provider_id text, model_id text, wire_model text, display_name text, max_prompt_tokens int, max_output_tokens int, wire_api_override text, created_at text, updated_at text, supported_reasoning_efforts text, supports_vision int);
""")
con.execute("insert into model_providers values ('p1','Local','t','t','custom',?,NULL)", (json.dumps({"baseUrl":"http://127.0.0.1:9930/v1"}),))
con.execute("insert into model_providers values ('p2','Cloud','t','t','custom','{}',NULL)")
con.execute("insert into model_providers values ('p3','Hidden','t','t','builtin','{}',NULL)")
con.execute("insert into provider_models values ('m1','p1','my-model','my-model','Mine',8192,1024,NULL,'t','t',NULL,1)")
con.execute("insert into provider_models values ('m2','p2','cloud','cloud','Cloud',8192,1024,NULL,'t','t',NULL,0)")
con.commit()
listed = cp.list_providers(con)
removed = cp.remove_providers(con, name='Local', base_url='http://127.0.0.1:9930/v1')
con.commit()
left = cp.list_providers(con)
open(out, "w", encoding="utf-8").write(json.dumps({"listed": listed, "removed": removed, "left": [row["id"] for row in left]}))
con.close()
`;
