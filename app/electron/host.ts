import { app, dialog, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as http from 'http';
import { execFile, spawn } from 'child_process';
import { Downloader, CatalogFile } from './downloader';
import { isCatalogNewer, parseGitHubRepo, rawCatalogUrl, validateCatalogShape } from './catalog';
import { autoUpdater } from 'electron-updater';
import type { BrowserWindow } from 'electron';
import { scriptChildEnv } from './buildLaunch';
import { childEnv, safeCwd, toolPath } from './childProcess';
import { scriptInvocation } from './scriptArgs';
import { sanitizeSettings } from './settingsSanitize';
import { forgetPid, rememberPid, stopAllTracked, trackedPid } from './tracked';
import { wingetIdAllowed } from './wingetIds';
import { redactSecrets } from './redact';
import { allowedRedirect, downloadUrlAllowed } from './netAllow';
import { acceptUpdate, downloadPercent, dueForUpdateCheck, isDowngrade, publisherIsKingJones, PUBLISHER_NAME, updateErrorText } from './updatePolicy';
import { engineNotPublishedMessage, enginePresent, engineUpdateState, ensureEngine, installEngine, scriptNeedsEngine, updateEngine, type EngineProgress, type EngineResult, type EngineSource } from './engineInstall';
import { copyChanged, copyChangedSync, copySummary } from './repoCopy';
import { realFileInside, safeSaveAs, settingsFolderProblem, type FolderLimits } from './pathGuard';
import { externalOpenAllowed } from './linkPolicy';
import { checkSmartAppControl, SAC_SETTINGS_URI, type SacCheck } from './smartAppControl';
import { parseSignInResult, renameOldStartupLinks, ROUTER_LINK, SERVICES_LINK, type SignInResult, signInValuesChanged } from './signInStart';
import { COPILOT_CLOSE_SCRIPT, copilotLeft } from './copilotApp';
import { fetchThinkingProps, parseEngineBuild, readEngineVersion, readRecipeOverrides, reloadModel, routerModels, saveModelSetting, tryRecipeSettings } from './features/models/settings';
import { runCaptured } from './features/monitor/proc';

interface Brand { productName: string; tagline: string; accent: string; accent2: string; accent3: string; repoUrl: string; engineUrl: string; engineSha256: string }
interface Settings { modelsDir: string; routerPort: number; engineDir: string; theme: 'dark' | 'light'; updateChannel: 'stable' | 'nightly'; lastUpdateCheckAt: string | null; copilotConnected: boolean; modelModes: Record<string, 'swap' | 'always' | 'iced'>; keepInTray: boolean }
interface UpdateState { currentVersion: string; channel: 'stable' | 'nightly'; lastCheckedAt: string | null; status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'none' | 'error'; availableVersion: string | null; percent: number | null; signed: boolean | null; publisherName: string; error: string | null }

let win: BrowserWindow | null = null;
const brand: Brand = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'brand.json'), 'utf8'));
const expand = (p: string) => p.replace(/%([^%]+)%/g, (_m, k) => process.env[k] ?? `%${k}%`);
function defaultSettings(): Settings {
  return { modelsDir: expand('%USERPROFILE%\\models\\surface-ultra'), routerPort: 9930, engineDir: path.join(expand('%LOCALAPPDATA%'), brand.productName, 'engine'), theme: 'dark', updateChannel: 'stable', lastUpdateCheckAt: null, copilotConnected: false, modelModes: {}, keepInTray: true };
}
function installLimits(): FolderLimits {
  const installDirs = [path.dirname(process.execPath)];
  try { installDirs.push(app.getAppPath()); } catch { /* the path is not available */ }
  if (process.resourcesPath) installDirs.push(process.resourcesPath);
  return { installDirs };
}
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
/** True while settings.json exists but cannot be read as JSON: the defaults are in use, and background saves (the
 *  update check) must not write them over the user's file. A save the user asks for keeps a .bad copy first. */
let settingsUnreadable = false;
function loadSettings(): Settings {
  const defaults = defaultSettings();
  let raw: string;
  try { raw = fs.readFileSync(settingsFile(), 'utf8'); } catch { settingsUnreadable = false; return defaults; }
  let stored: unknown;
  try { stored = JSON.parse(raw); settingsUnreadable = false; } catch { settingsUnreadable = true; return defaults; }
  const merged = { ...defaults, ...(stored && typeof stored === 'object' ? stored : {}) };
  const parsed = sanitizeSettings(merged, installLimits());
  if (parsed.ok) return parsed.settings;
  const fallback = sanitizeSettings({ ...merged, modelsDir: defaults.modelsDir, engineDir: defaults.engineDir }, installLimits());
  return fallback.ok ? fallback.settings : defaults;
}
function saveSettings(s: Settings) {
  const before = loadSettings();
  const file = settingsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (settingsUnreadable) {
    // Keep what was there (a torn write or a hand edit) before replacing it.
    try { fs.copyFileSync(file, `${file}.bad`); } catch { /* nothing to keep */ }
    log(`settings.json could not be read; a copy was kept as settings.json.bad and the settings were saved again`);
  }
  // Temp file and rename: a crash mid-write leaves the old file, never half of a new one.
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, file);
  settingsUnreadable = false;
  // The sign-in shortcut carries the engine, models folder and port; follow a change (signInStart.ts).
  if (signInValuesChanged(before, s)) refreshSignInStart();
}
/** Rewrites the "Start with Windows" shortcut and its saved values when it is on (signInStart.ts). */
function refreshSignInStart() {
  if (app.isPackaged && startupStatus()) void runScript('Install-Startup.ps1');
}
/** What the last sign-in start did (logs\sign-in.json from Start-At-SignIn.ps1), or null. */
function startupLast(): SignInResult | null {
  try { return parseSignInResult(fs.readFileSync(path.join(repoRoot(), 'logs', 'sign-in.json'), 'utf8')); } catch { return null; }
}

// Scripts, recipes, services and Copilot Build Mode run from the user's own copy of the bundled repo, because they
// write next to themselves. Files only the user creates there (config/settings.json, overrides, custom recipes,
// PID files, builder/state) are not in the bundle, so they are kept. The marker records which app version the copy
// is complete for. After an update only files that changed are copied: the 150-odd small ones before the window
// opens (repoRoot), Build Mode's 4,000-odd package files in the background (builderReady). Copying all of it
// before the window opened kept a first start, and every start after an update, without a window for over a minute.
const BUILDER_MODULES = path.join('builder', 'node_modules');
let repoPrepared = false;
let builderModules: Promise<void> | null = null;
function repoPaths() {
  const dest = path.join(app.getPath('userData'), 'repo');
  return { dest, src: path.join(process.resourcesPath, 'repo'), marker: path.join(dest, '.copied') };
}
function repoCopyCurrent(dest: string, marker: string): boolean {
  let copied = '';
  try { copied = fs.readFileSync(marker, 'utf8').trim(); } catch { /* first run */ }
  return copied === app.getVersion() && builderBundleReady(dest);
}
/**
 * The Logs panel, and logs/repo-copy.log in the app's data folder (the last 300 lines), so a copy that went wrong
 * on a first start or after an update can still be read once the app is open.
 */
function repoLog(line: string) {
  log(line);
  try {
    const file = path.join(app.getPath('userData'), 'logs', 'repo-copy.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let lines: string[] = [];
    try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean); } catch { /* first line */ }
    lines.push(`${new Date().toISOString()} ${app.getVersion()} ${redactSecrets(line)}`);
    fs.writeFileSync(file, `${lines.slice(-300).join('\n')}\n`);
  } catch { /* the Logs panel still has it */ }
}
function repoRoot(): string {
  if (!app.isPackaged) return path.resolve(__dirname, '..', '..');
  const { dest, src, marker } = repoPaths();
  if (!repoPrepared) {
    // Once per start. A file that could not be copied is tried again on the next start (the marker is not written).
    repoPrepared = true;
    if (!repoCopyCurrent(dest, marker)) {
      const started = Date.now();
      repoLog(`Updating scripts and recipes in ${dest}.`);
      try {
        fs.mkdirSync(dest, { recursive: true });
        const result = copyChangedSync(src, dest, (rel) => rel.toLowerCase() === BUILDER_MODULES.toLowerCase());
        repoLog(copySummary('Scripts and recipes', result, Date.now() - started));
        // This version's own recipe list replaces an older saved one until the start-up check finds a newer one on main.
        dropStaleCatalogCopies(JSON.parse(fs.readFileSync(path.join(dest, 'recipes', 'catalog.json'), 'utf8')), [path.join(dest, 'config', 'live-catalog.json')]);
      } catch (err) {
        repoLog(`Could not update scripts and recipes in ${dest}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return dest;
}
function builderBundleReady(dest: string): boolean {
  return fs.existsSync(path.join(dest, 'builder', 'dist', 'cli.js'))
    && fs.existsSync(path.join(dest, 'builder', 'package.json'))
    && fs.existsSync(path.join(dest, 'builder', 'node_modules', 'zod', 'package.json'))
    && fs.existsSync(path.join(dest, 'standards', 'default.json'));
}
/** Resolves once Build Mode's packages in the user's copy match this version. Anything that runs the builder waits for it. */
function builderReady(): Promise<void> {
  if (!app.isPackaged) return Promise.resolve();
  if (!builderModules) {
    const { dest, src, marker } = repoPaths();
    builderModules = (async () => {
      repoRoot();
      if (repoCopyCurrent(dest, marker)) return;
      const started = Date.now();
      repoLog('Copying Copilot Build Mode packages.');
      let lastNote = started;
      const result = await copyChanged(path.join(src, BUILDER_MODULES), path.join(dest, BUILDER_MODULES), 8, (done, total) => {
        if (Date.now() - lastNote < 10_000) return;
        lastNote = Date.now();
        repoLog(`Copilot Build Mode packages: ${done} of ${total} files checked.`);
      });
      repoLog(copySummary('Copilot Build Mode packages', result, Date.now() - started));
      if (result.failed.length) throw new Error(`${result.failed.length} files of Copilot Build Mode could not be copied.`);
      fs.writeFileSync(marker, app.getVersion());
    })().catch((err: unknown) => {
      // Tried again the next time something needs the builder, and on the next start.
      builderModules = null;
      repoLog(`Could not copy Copilot Build Mode into ${dest}: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    });
  }
  return builderModules;
}
function bundledCatalog() { return JSON.parse(fs.readFileSync(path.join(repoRoot(), 'recipes', 'catalog.json'), 'utf8')); }
function liveCatalogFile() { return path.join(app.getPath('userData'), 'live-catalog.json'); }
function liveCatalogMetaFile() { return path.join(app.getPath('userData'), 'live-catalog-meta.json'); }
/**
 * The copy that Build Mode and the scripts read (config/live-catalog.json in the user's repo copy, see Get-CatalogPath
 * in scripts/common.ps1). Installed app only: a development checkout keeps using its own recipes/catalog.json.
 */
function scriptsLiveCatalogFile(): string | null { return app.isPackaged ? path.join(repoRoot(), 'config', 'live-catalog.json') : null; }
function readCatalogFile(file: string | null): unknown {
  if (!file) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}
/**
 * Removes saved catalog copies that are not newer than this version's own list (stale after an app update). A newer
 * copy stays: main's, or a file fix Build with Copilot pinned on this PC (use_recipe_file) that main does not have yet.
 */
function dropStaleCatalogCopies(bundled: unknown, files: (string | null)[]): boolean {
  let dropped = false;
  for (const file of files) {
    if (!file || !fs.existsSync(file)) continue;
    const copy = readCatalogFile(file);
    if (copy && validateCatalogShape(copy).ok && isCatalogNewer(copy, bundled)) continue;
    try {
      fs.rmSync(file, { force: true });
      if (file === liveCatalogFile()) fs.rmSync(liveCatalogMetaFile(), { force: true });
      dropped = true;
    } catch { /* read-only or in use: the next start tries again */ }
  }
  return dropped;
}
function catalogMeta(): { source: 'live' | 'bundled'; updatedAt: string | null } {
  try { const meta = JSON.parse(fs.readFileSync(liveCatalogMetaFile(), 'utf8')); if (meta && typeof meta.fetchedAt === 'string') return { source: 'live', updatedAt: meta.fetchedAt }; } catch { /* no live copy */ }
  return { source: 'bundled', updatedAt: null };
}
/** The newest valid list among this version's own, main's saved copy, and the copy Build Mode and the scripts read. */
function catalog() {
  let best: unknown = bundledCatalog();
  for (const file of [liveCatalogFile(), scriptsLiveCatalogFile()]) {
    const copy = readCatalogFile(file);
    // After an app update the bundled list can be the newer one; a saved copy only wins while it is newer.
    if (copy && validateCatalogShape(copy).ok && isCatalogNewer(copy, best)) best = copy;
  }
  return best as ReturnType<typeof bundledCatalog>;
}
function fetchJson(url: string, redirects = 0): Promise<unknown> {
  if (!downloadUrlAllowed(url)) return Promise.reject(new Error('That catalog address is not allowed.'));
  return new Promise((resolve, reject) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const https = require('https') as typeof import('https');
    https.get(url, { headers: { 'User-Agent': 'Super-Ultra' } }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects > 5) return reject(new Error('Too many redirects'));
        const next = allowedRedirect(url, String(res.headers.location));
        if (!next) return reject(new Error('That catalog address is not allowed.'));
        return resolve(fetchJson(next, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`Catalog fetch failed (HTTP ${res.statusCode})`)); }
      let data = ''; res.on('data', (c) => data += c); res.on('end', () => { try { resolve(JSON.parse(data)); } catch { reject(new Error('Catalog response was not valid JSON')); } });
    }).on('error', reject);
  });
}
/**
 * Fetch the live catalog from main; keep the bundled copy as the fallback. A newer catalog is saved for the app and
 * for Build Mode and the scripts, so recipe fixes (a publisher moved a file) reach every install without a new
 * version. When main has nothing newer than this version's own catalog, an older live copy is removed so it cannot win.
 */
async function refreshLiveCatalog(): Promise<{ updated: boolean; source: 'live' | 'bundled'; updatedAt: string | null }> {
  const url = rawCatalogUrl(brand.repoUrl);
  if (!url) return { updated: false, ...catalogMeta() };
  try {
    const remote = await fetchJson(url);
    if (!validateCatalogShape(remote).ok) return { updated: false, ...catalogMeta() };
    // Main wins only over the newest list this PC already has, so a newer local fix is never replaced by an older main.
    if (!isCatalogNewer(remote, catalog())) {
      if (dropStaleCatalogCopies(bundledCatalog(), [liveCatalogFile(), scriptsLiveCatalogFile()])) {
        win?.webContents.send('catalog-updated', catalogMeta());
      }
      return { updated: false, ...catalogMeta() };
    }
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    const fetchedAt = new Date().toISOString();
    const text = JSON.stringify(remote, null, 2);
    fs.writeFileSync(liveCatalogFile(), text);
    fs.writeFileSync(liveCatalogMetaFile(), JSON.stringify({ fetchedAt }, null, 2));
    const scripts = scriptsLiveCatalogFile();
    if (scripts) {
      fs.mkdirSync(path.dirname(scripts), { recursive: true });
      fs.writeFileSync(`${scripts}.tmp`, text);
      fs.renameSync(`${scripts}.tmp`, scripts);
    }
    win?.webContents.send('catalog-updated', { source: 'live', updatedAt: fetchedAt });
    return { updated: true, source: 'live', updatedAt: fetchedAt };
  } catch { return { updated: false, ...catalogMeta() }; }
}

function exec(cmd: string, args: string[], timeout = 30000): Promise<string> {
  return new Promise((resolve) => { execFile(toolPath(cmd), args, { timeout, windowsHide: true, cwd: safeCwd(), env: childEnv() as NodeJS.ProcessEnv }, (e, out, err) => resolve(`${out ?? ''}${err ?? ''}${e && !(out) ? '' : ''}`)); });
}
function log(line: string) { win?.webContents.send('log', redactSecrets(String(line)).slice(0, 4000)); }
function send(channel: string, payload: unknown) { win?.webContents.send(channel, payload); }
function recipeIds(): string[] {
  const recipes = catalog().recipes;
  if (!Array.isArray(recipes)) return [];
  return recipes.map((r: { id?: string }) => String(r?.id ?? '')).filter((id: string) => id.length > 0);
}

function runScript(name: string, args: string[] = []): Promise<number> {
  const key = `script:${name}`;
  if (trackedPid(key)) {
    log(`${name} is already running.`);
    return Promise.resolve(1);
  }
  const s = loadSettings();
  const services = servicesSettings();
  const script = path.join(repoRoot(), 'scripts', name);
  const engineExe = path.join(s.engineDir, 'llama-server.exe');
  const env = scriptChildEnv(process.env, {
    modelsDir: s.modelsDir,
    llamaServer: engineExe,
    routerPort: s.routerPort,
    servicesDir: services.servicesDir,
    servicesPort: services.servicesPort,
  }) as NodeJS.ProcessEnv;
  log(`> ${name} ${args.join(' ')}`);
  return new Promise((resolve) => {
    const child = spawn(toolPath('powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { env, cwd: repoRoot(), windowsHide: true });
    rememberPid(key, child.pid);
    child.stdout.on('data', (d) => String(d).split(/\r?\n/).forEach((l) => l && log(l)));
    child.stderr.on('data', (d) => String(d).split(/\r?\n/).forEach((l) => l && log(l)));
    let done = false;
    const finish = (c: number | null) => {
      if (done) return;
      done = true;
      forgetPid(key, child.pid);
      log(`Finished with code ${c ?? 1}`);
      resolve(c ?? 1);
    };
    child.on('error', (e) => { log(String(e)); finish(1); });
    // Start-Local-Models.ps1 / Start-AI-Services.ps1 start long-running servers that inherit the script's output
    // pipes, so 'close' never fires. Finish on the script's own exit after a short drain, then release the pipes.
    child.on('exit', (c) => {
      setTimeout(() => { finish(c); child.stdout?.destroy(); child.stderr?.destroy(); }, 1500);
    });
    child.on('close', (c) => finish(c));
  });
}

const downloader = new Downloader((p) => win?.webContents.send('download-progress', p));
const activeRecipes = new Set<string>();

// A router that accepts the connection but never answers (hung or suspended) must not leave status polls and the
// engine update waiting forever: no answer in 5 s is a failure.
function httpGet(url: string, timeoutMs = 5000): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => { let d = ''; res.on('data', (c) => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch { reject(new Error('bad json')); } }); res.on('error', reject); });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`no answer from ${url} in ${timeoutMs / 1000} s`)));
    req.on('error', reject);
  });
}

/* ---- Voice & Search (NPU) services: same paths/settings as scripts/common.ps1 ---- */
function expandWinEnv(p: string): string {
  return p.replace(/%([^%]+)%/g, (_m, k) => process.env[k] ?? `%${k}%`);
}
function toAbsolute(p: string, base: string): string {
  const expanded = expandWinEnv(p);
  return path.isAbsolute(expanded) ? expanded : path.join(base, expanded);
}
interface ServicesSettings { servicesDir: string; servicesPort: number; tensorRtDir: string; servicesPython: string; cudlaDll: string }
function servicesSettings(): ServicesSettings {
  const root = repoRoot();
  const values: Record<string, string | number> = { ServicesDir: '%USERPROFILE%\\models\\surface-ultra\\services', ServicesPort: 9940 };
  for (const name of ['settings.example.json', 'settings.json']) {
    try {
      const json = JSON.parse(fs.readFileSync(path.join(root, 'config', name), 'utf8'));
      for (const k of Object.keys(values)) if (json[k] !== undefined) values[k] = json[k];
    } catch { /* defaults stand */ }
  }
  for (const k of Object.keys(values)) {
    const envValue = process.env[`SURFACE_ULTRA_${k.toUpperCase()}`];
    if (envValue && envValue.trim()) values[k] = k === 'ServicesPort' ? Number(envValue) || 9940 : envValue;
  }
  return {
    servicesDir: toAbsolute(String(values.ServicesDir), root),
    servicesPort: Number(values.ServicesPort) || 9940,
    tensorRtDir: path.join(root, 'bin', 'tensorrt'),
    servicesPython: path.join(root, 'services', '.venv', 'Scripts', 'python.exe'),
    cudlaDll: path.join(root, 'bin', 'cudla', 'bin', 'arm64', 'cudla.dll'),
  };
}
const NPU_WEIGHTS = [
  { repo: 'ibm-granite/granite-speech-5.0-470m-turboctc', slug: 'ibm-granite--granite-speech-5.0-470m-turboctc', marker: 'model.safetensors' },
  { repo: 'Supertone/supertonic-3', slug: 'Supertone--supertonic-3', marker: path.join('onnx', 'tts.json') },
  { repo: 'nvidia/Nemotron-3-Embed-1B-BF16', slug: 'nvidia--Nemotron-3-Embed-1B-BF16', marker: 'model.safetensors' },
  { repo: 'BAAI/bge-reranker-v2-m3', slug: 'BAAI--bge-reranker-v2-m3', marker: 'model.safetensors' },
];
function npuFileState() {
  const s = servicesSettings();
  // Same rules as Setup-NPU.ps1: the wheel WITH the builder (full tensorrt cp313, or tensorrt_cu13_bindings cp313 -
  // never dispatch or lean) and the four DLLs, so a TensorRT folder unpacked before issue #42 asks for the zip again.
  let wheel: string | null;
  try {
    const names = fs.readdirSync(s.tensorRtDir);
    wheel = names.find((f) => /^tensorrt-[0-9][0-9.]*-cp313-none-win_arm64\.whl$/i.test(f))
      ?? names.find((f) => /^tensorrt[_-]cu\d+[_-]bindings-[0-9][0-9.]*-cp313-none-win_arm64\.whl$/i.test(f)) ?? null;
  } catch { wheel = null; }
  const trtDlls = ['nvdla_compiler.dll', 'nvinfer_11.dll', 'nvonnxparser_11.dll', 'nvinfer_plugin_11.dll'];
  const weights = NPU_WEIGHTS.map((w) => ({
    label: w.repo,
    present: fs.existsSync(path.join(s.servicesDir, 'weights', w.slug, w.marker)),
  }));
  return {
    servicesDir: s.servicesDir,
    servicesPort: s.servicesPort,
    tensorRtDir: s.tensorRtDir,
    tensorRtUnpacked: trtDlls.every((d) => fs.existsSync(path.join(s.tensorRtDir, d))) && wheel !== null,
    tensorRtWheel: wheel,
    cudlaPresent: fs.existsSync(s.cudlaDll),
    venvPresent: fs.existsSync(s.servicesPython),
    weights,
    weightsPresent: weights.every((w) => w.present),
    compiledPresent: fs.existsSync(path.join(s.servicesDir, 'cache', 'services.json')),
  };
}
function servicesBase(): string { return `http://127.0.0.1:${servicesSettings().servicesPort}`; }

interface RawResponse { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }
function rawRequest(method: string, urlStr: string, body?: Buffer, headers: Record<string, string> = {}, timeoutMs = 300000): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const req = http.request({ hostname: url.hostname, port: url.port, path: url.pathname + url.search, method, headers, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c as Buffer));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => { req.destroy(new Error('The services did not answer in time.')); });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
function serviceError(status: number, body: Buffer): string {
  try {
    const j = JSON.parse(body.toString('utf8'));
    if (typeof j?.detail === 'string') return j.detail;
    if (j?.detail) return JSON.stringify(j.detail);
  } catch { /* plain text below */ }
  const text = body.toString('utf8').trim();
  return text ? redactSecrets(`The services answered ${status}: ${text.slice(0, 300)}`) : `The services answered ${status}.`;
}
async function servicesHealth() {
  try {
    const r = await rawRequest('GET', `${servicesBase()}/health`, undefined, {}, 4000);
    if (r.status !== 200) return { running: false, error: serviceError(r.status, r.body), servicesPort: servicesSettings().servicesPort };
    const j = JSON.parse(r.body.toString('utf8'));
    return {
      running: j.status === 'ok',
      status: j.status ?? null,
      npuReady: Boolean(j.npu?.ready),
      npuError: typeof j.npu?.error === 'string' ? j.npu.error : null,
      npuEnabled: Boolean(j.npu?.enabled),
      servicesPort: servicesSettings().servicesPort,
      raw: j,
    };
  } catch (e) {
    return { running: false, error: `Not reachable: ${e instanceof Error ? e.message : String(e)}`, servicesPort: servicesSettings().servicesPort };
  }
}
function startupFolder(): string {
  return path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}
function servicesStartupLink(): string { return path.join(startupFolder(), SERVICES_LINK); }

const WINGET = [
  { id: 'GitHub.CopilotApp', label: 'GitHub Copilot app' },
  { id: 'GitHub.Copilot', label: 'GitHub Copilot CLI' },
  { id: 'Git.Git', label: 'Git' },
  { id: 'Python.Python.3.13', label: 'Python 3.13' },
];

let updateState: UpdateState = { currentVersion: app.getVersion(), channel: 'stable', lastCheckedAt: null, status: 'idle', availableVersion: null, percent: null, signed: null, publisherName: PUBLISHER_NAME, error: null };
// Set once an update install has been started (Restart, or closing the app), so it starts only once.
let updateInstallStarted = false;
/** The running app's own signature check, shared by every caller; an unknown answer (a PowerShell timeout) is not kept. */
let ownSignature: Promise<boolean | null> | null = null;
let pendingPublisher: string | null = null;
async function signatureSubject(file: string): Promise<{ valid: boolean; subject: string | null; known: boolean }> {
  if (!file || /[\0\r\n']/.test(file)) return { valid: false, subject: null, known: true };
  try {
    const out = await exec('powershell.exe', ['-NoProfile', '-Command', `$s = Get-AuthenticodeSignature -FilePath '${file.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`], 15000);
    const line = out.trim().split(/\r?\n/).pop() ?? '';
    const [status, subject] = line.split('|');
    // No status at all means PowerShell timed out or failed: unknown, not unsigned.
    return { valid: status === 'Valid', subject: subject || null, known: !!status?.trim() };
  } catch { return { valid: false, subject: null, known: false }; }
}
async function ownSignatureSigned(): Promise<boolean | null> {
  ownSignature ??= (async () => {
    const sig = await signatureSubject(process.execPath);
    if (!sig.known) { ownSignature = null; return null; }  // ask again next time
    if (!sig.valid) return false;
    return publisherIsKingJones(sig.subject);
  })();
  return ownSignature;
}
function sendUpdateState() { win?.webContents.send('update-status', updateState); }
function updateSource(): string {
  const repo = parseGitHubRepo(brand.repoUrl);
  return repo ? `github.com/${repo.owner}/${repo.repo}` : 'the update server';
}
function updateFailure(e: unknown): string { return redactSecrets(updateErrorText(e, updateSource())); }
// electron-updater logs to the console by default, whole HTTP error responses included (headers, cookies).
// Failures already reach Settings as one line through updateState; the console gets that same line only.
autoUpdater.logger = {
  info: () => undefined,
  warn: (message?: unknown) => console.warn(`[update] ${updateFailure(message)}`),
  error: (message?: unknown) => console.warn(`[update] ${updateFailure(message)}`),
};
function configureUpdater() {
  const settings = loadSettings();
  updateState = { ...updateState, currentVersion: app.getVersion(), channel: settings.updateChannel, lastCheckedAt: settings.lastUpdateCheckAt };
  const repo = parseGitHubRepo(brand.repoUrl);
  if (!repo || !app.isPackaged) return;
  autoUpdater.channel = settings.updateChannel === 'nightly' ? 'nightly' : 'latest';
  autoUpdater.allowPrerelease = settings.updateChannel === 'nightly';
  autoUpdater.autoDownload = false;
  autoUpdater.allowDowngrade = false;
  // electron-updater's own install-on-quit would install a download this app refused (older, or not signed by
  // King Jones). installUpdateOnQuit does it instead, only for an update that passed those checks.
  autoUpdater.autoInstallOnAppQuit = false;
  // The default Windows verifier enforces the publisher recorded at build
  // time (King Jones once Azure signing is on, none while unsigned).
  autoUpdater.setFeedURL({ provider: 'github', owner: repo.owner, repo: repo.repo, channel: autoUpdater.channel ?? undefined });
}
async function checkForUpdates(): Promise<UpdateState> {
  configureUpdater();
  await ownSignatureSigned().then((signed) => { updateState = { ...updateState, signed }; });
  const repo = parseGitHubRepo(brand.repoUrl);
  if (!repo || !app.isPackaged) {
    updateState = { ...updateState, status: 'none', error: app.isPackaged ? null : 'Updates run in the installed app.' };
    sendUpdateState();
    return updateState;
  }
  updateState = { ...updateState, status: 'checking', error: null };
  sendUpdateState();
  const checkedAt = new Date().toISOString();
  const settings = loadSettings();
  if (!settingsUnreadable) { settings.lastUpdateCheckAt = checkedAt; saveSettings(settings); }  // never over an unreadable file
  updateState = { ...updateState, lastCheckedAt: checkedAt };
  try { await autoUpdater.checkForUpdates(); } catch (e) { updateState = { ...updateState, status: 'error', error: updateFailure(e) }; }
  sendUpdateState();
  return updateState;
}
autoUpdater.on('checking-for-update', () => { updateState = { ...updateState, status: 'checking' }; sendUpdateState(); });
autoUpdater.on('update-available', (info) => {
  if (isDowngrade(app.getVersion(), info.version)) {
    updateState = { ...updateState, status: 'error', availableVersion: info.version, error: 'Refusing to install an older version.' };
    sendUpdateState();
    return;
  }
  updateState = { ...updateState, status: 'available', availableVersion: info.version, percent: 0, error: null };
  sendUpdateState();
  void autoUpdater.downloadUpdate().catch((e) => { updateState = { ...updateState, status: 'error', error: updateFailure(e) }; sendUpdateState(); });
});
autoUpdater.on('update-not-available', () => { updateState = { ...updateState, status: 'none' }; sendUpdateState(); });
autoUpdater.on('download-progress', (info) => {
  const percent = downloadPercent(info?.percent);
  // electron-updater reports many times a second; Settings needs one message per whole percent.
  if (updateState.status === 'downloading' && percent === updateState.percent) return;
  updateState = { ...updateState, status: 'downloading', percent };
  sendUpdateState();
});
autoUpdater.on('update-downloaded', (info) => {
  void (async () => {
    const version = info.version;
    if (isDowngrade(app.getVersion(), version)) {
      updateState = { ...updateState, status: 'error', availableVersion: version, error: 'Refusing to install an older version.' };
      sendUpdateState();
      return;
    }
    // Only an app known to be unsigned (a local build) skips the publisher check; unknown keeps it.
    const signingOn = updateState.signed !== false;
    let publisher: string | null = null;
    if (signingOn) {
      const file = info.downloadedFile;
      if (!file) {
        updateState = { ...updateState, status: 'error', availableVersion: version, error: 'Refusing an update that is not signed by King Jones.' };
        sendUpdateState();
        return;
      }
      const sig = await signatureSubject(file);
      publisher = sig.valid ? sig.subject : null;
      const decision = acceptUpdate({ currentVersion: app.getVersion(), nextVersion: version, signingOn: true, publisherSubject: publisher });
      if (!decision.ok) {
        updateState = { ...updateState, status: 'error', availableVersion: version, error: decision.error };
        sendUpdateState();
        return;
      }
    }
    pendingPublisher = publisher;
    updateState = { ...updateState, status: 'downloaded', availableVersion: version, percent: 100, error: null };
    sendUpdateState();
  })();
});
autoUpdater.on('error', (e) => { updateState = { ...updateState, status: 'error', error: updateFailure(e) }; sendUpdateState(); });

function settingsGet() { return loadSettings(); }
function settingsSave(input: unknown) {
  const parsed = sanitizeSettings(input, installLimits());
  if (!parsed.ok) return parsed;
  // Model modes belong to the main process (Dashboard and tray change them), so a page saving an older copy of the
  // settings never puts back a mode that was changed since it loaded them.
  const next = { ...parsed.settings, modelModes: loadSettings().modelModes };
  saveSettings(next);
  return next;
}
function catalogRecipes() { return catalog().recipes; }
async function catalogRefresh() { await refreshLiveCatalog(); return { recipes: catalog().recipes, meta: catalogMeta() }; }
async function updatesGet() { configureUpdater(); const signed = await ownSignatureSigned(); return { ...updateState, signed }; }
async function updatesCheck() { const recipes = await refreshLiveCatalog(); const state = await checkForUpdates(); return { state, recipesUpdated: recipes.updated, catalogMeta: catalogMeta() }; }
async function updatesSetChannel(channel: 'stable' | 'nightly') { const s = loadSettings(); s.updateChannel = channel === 'nightly' ? 'nightly' : 'stable'; saveSettings(s); configureUpdater(); return checkForUpdates(); }
/** The downloaded update passes the same checks as when it finished downloading: not older, signed when signing is on. */
function readyUpdate(): { ok: true } | { ok: false; error: string } {
  if (updateState.status !== 'downloaded' || !updateState.availableVersion) return { ok: false, error: 'No update is ready.' };
  return acceptUpdate({
    currentVersion: app.getVersion(),
    nextVersion: updateState.availableVersion,
    signingOn: updateState.signed !== false,
    publisherSubject: pendingPublisher,
  });
}
function updatesInstall() {
  if (updateState.status !== 'downloaded' || !updateState.availableVersion) return { ok: false, error: 'No update is ready.' };
  const decision = readyUpdate();
  if (!decision.ok) {
    updateState = { ...updateState, status: 'error', error: decision.error };
    sendUpdateState();
    return decision;
  }
  if (updateInstallStarted) return { ok: true };
  updateInstallStarted = true;
  // Silent: no installer screens during an update. The app opens again on the new version.
  autoUpdater.quitAndInstall(true, true);
  return { ok: true };
}
/**
 * Runs as the app quits (main.ts). An update that downloaded and passed its checks, and was left for "Later",
 * installs silently now, so the next start is the new version. The app does not reopen.
 */
function installUpdateOnQuit(): boolean {
  if (updateInstallStarted || !app.isPackaged || !readyUpdate().ok) return false;
  updateInstallStarted = true;
  autoUpdater.quitAndInstall(true, false);
  return true;
}
async function systemInfo() {
  const s = loadSettings();
  const smi = await exec('nvidia-smi', ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader'], 15000);
  const first = smi.trim().split(/\r?\n/)[0] ?? '';
  const parts = first.split(',').map((x) => x.trim());
  let freeBytes: number | null;
  try { const st = await fs.promises.statfs(path.parse(s.modelsDir).root); freeBytes = st.bavail * st.bsize; } catch { freeBytes = null; }
  return { arch: process.arch, osArch: os.arch(), gpuName: parts[0] || null, driver: parts[1] || null, gpuMem: parts[2] || null, totalMemGB: Math.round(os.totalmem() / 1e9 * 10) / 10, freeMemGB: Math.round(os.freemem() / 1e9 * 10) / 10, freeDiskGB: freeBytes === null ? null : Math.round(freeBytes / 1e9 * 10) / 10, modelsDir: s.modelsDir };
}
/** One `winget list` round at a time, kept for a minute: the page asks on every navigation, and each round starts
 *  four winget processes. An install clears it. */
type WingetRow = (typeof WINGET)[number] & { installed: boolean };
let wingetCache: { at: number; rows: Promise<WingetRow[]> } | null = null;
function wingetStatus(): Promise<WingetRow[]> {
  if (wingetCache && Date.now() - wingetCache.at < 60_000) return wingetCache.rows;
  // The agreement flags keep winget from waiting on the store's terms prompt on a fresh PC (no window to answer it).
  const rows = Promise.all(WINGET.map(async (w) => {
    const r = await exec('winget', ['list', '--id', w.id, '-e', '--accept-source-agreements', '--disable-interactivity'], 60000);
    return { ...w, installed: r.includes(w.id) };
  }));
  const entry = { at: Date.now(), rows };
  wingetCache = entry;
  rows.catch(() => { if (wingetCache === entry) wingetCache = null; });
  return rows;
}
function wingetInstall(id: unknown) {
  if (!wingetIdAllowed(id)) return Promise.resolve(1);
  const key = `winget:${id}`;
  if (trackedPid(key)) return Promise.resolve(1);
  log(`> winget install --id ${id} -e --silent --accept-package-agreements --accept-source-agreements`);
  return new Promise<number>((resolve) => {
    const c = spawn(toolPath('winget'), ['install', '--id', id, '-e', '--silent', '--accept-package-agreements', '--accept-source-agreements'], { windowsHide: false, cwd: safeCwd(), env: childEnv() as NodeJS.ProcessEnv });
    rememberPid(key, c.pid);
    const finish = (code: number) => { forgetPid(key, c.pid); wingetCache = null; resolve(code); };
    c.stdout?.on('data', (d) => String(d).split(/\r?\n/).forEach((l) => l && log(l)));
    c.stderr?.on('data', (d) => String(d).split(/\r?\n/).forEach((l) => l && log(l)));
    c.on('error', (e) => { log(String(e)); finish(1); });
    c.on('close', (code) => finish(code ?? 1));
  });
}
/** The engine release this copy of the app ships with. Null when this build has none. */
function brandEngine(): EngineSource | null {
  return brand.engineUrl ? { url: brand.engineUrl, sha256: brand.engineSha256 } : null;
}
/**
 * Where the engine is, and whether this app ships a newer one than the engine it installed there. installedTag is
 * null when the release is not known; installedByApp is false for an engine the user built or brought, which an
 * update never replaces.
 */
async function engineStatus() {
  const s = loadSettings();
  const present = enginePresent(s.engineDir);
  const state = present ? await engineUpdateState(s.engineDir, brandEngine()) : null;
  return {
    engineDir: s.engineDir,
    present,
    published: !!brand.engineUrl,
    recommendedDir: defaultSettings().engineDir,
    installedTag: state?.installed.tag ?? null,
    installedByApp: state ? state.installed.how !== 'unknown' : false,
    update: state?.available ?? null,
  };
}
/**
 * Replaces the engine with the one this app ships with (engineInstall.ts updateEngine). The router stops only for
 * the swap, and only the router these scripts started: Stop-Local-Models.ps1 stops its saved PID. A router that still
 * answers after that was started some other way, and the update stops there without changing anything.
 */
async function engineUpdate() {
  const source = brandEngine();
  if (!source) return { ok: false, error: 'not-published' };
  if (trackedPid('build')) return { ok: false, error: 'A build is running and uses the engine. Update the engine when it finishes.' };
  if (trackedPid('bench')) return { ok: false, error: 'A benchmark is running and uses the engine. Update the engine when it finishes.' };
  if (trackedPid('script:Start-Local-Models.ps1') || trackedPid('script:Stop-Local-Models.ps1')) {
    return { ok: false, error: 'The engine is starting or stopping. Try again when that finishes.' };
  }
  const s = loadSettings();
  const folderProblem = settingsFolderProblem(s.engineDir, installLimits());
  if (folderProblem) return { ok: false, error: folderProblem };
  return updateEngine(s.engineDir, source, {
    log,
    progress: engineProgress,
    stopRouter: async () => {
      if (!(await routerStatus()).running) return { ok: true, wasRunning: false };
      await runScript('Stop-Local-Models.ps1', []);
      if (!(await routerStatus()).running) return { ok: true, wasRunning: true };
      return { ok: false, wasRunning: true, detail: `The engine on port ${s.routerPort} is running and Super Ultra did not start it, so it was not stopped and nothing was changed. Stop it, then update the engine.` };
    },
    startRouter: async () => (await scriptRun('Start-Local-Models.ps1', [])) === 0,
    version: (dir) => readEngineVersion(dir),
  });
}
/** Whether Windows Smart App Control is On and stops the engine (smartAppControl.ts). */
async function engineSmartAppControl(): Promise<SacCheck> {
  const exe = path.join(loadSettings().engineDir, 'llama-server.exe');
  return checkSmartAppControl((command, args, ms) => runCaptured(command, args, ms), fs.existsSync(exe) ? exe : null);
}
/** Opens Windows Security on the Smart App Control page. Turning it off stays the user's own click there. */
async function engineOpenSmartAppControl(): Promise<{ ok: boolean; error?: string }> {
  try { await shell.openExternal(SAC_SETTINGS_URI); return { ok: true }; }
  catch { return { ok: false, error: 'Windows Security did not open. Open it from Start: Windows Security › App & browser control › Smart App Control.' }; }
}
/**
 * Where the dialog opens: the folder the setting already names, or the recommended one (created first so Windows can
 * open it). The recommended folders are local to this PC and outside OneDrive: models are 5 to 70 GB each, and a
 * synced folder would upload them; the engine is per-user, so it needs no admin rights.
 */
function dialogStart(current: string, recommended: string): string {
  for (const dir of [current, recommended]) {
    try { if (dir && fs.statSync(dir).isDirectory()) return dir; } catch { /* next */ }
  }
  try { fs.mkdirSync(recommended, { recursive: true }); return recommended; } catch { return path.dirname(recommended); }
}
async function enginePick() {
  const recommended = defaultSettings().engineDir;
  const r = await dialog.showOpenDialog(win!, {
    title: `Choose the folder that has llama-server.exe (recommended: ${recommended})`,
    defaultPath: dialogStart(loadSettings().engineDir, recommended),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const dir = r.filePaths[0];
  const problem = settingsFolderProblem(dir, installLimits());
  if (problem) return { ok: false, error: problem };
  const exe = path.join(dir, 'llama-server.exe');
  let st: fs.Stats;
  try { st = fs.lstatSync(exe); } catch { return { ok: false, error: 'That folder does not contain llama-server.exe.' }; }
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'That folder does not contain llama-server.exe.' };
  const s = loadSettings(); s.engineDir = dir; saveSettings(s); return { ok: true, engineDir: dir };
}
function engineBuild() { return runScript('Build-LlamaCpp.ps1'); }
async function engineDownload() {
  if (!brand.engineUrl) return { ok: false, error: 'not-published' };
  const s = loadSettings();
  const folderProblem = settingsFolderProblem(s.engineDir, installLimits());
  if (folderProblem) return { ok: false, error: folderProblem };
  const result = await installEngine(s.engineDir, { url: brand.engineUrl, sha256: brand.engineSha256 }, log, engineProgress);
  return { ...result, engineDir: s.engineDir };
}
function engineProgress(p: EngineProgress) { send('engine:progress', p); }
/** Puts the engine back in the recommended folder (%LOCALAPPDATA%\<app>\engine) and installs it there if it is missing. */
async function engineUseRecommended() {
  const s = loadSettings();
  s.engineDir = defaultSettings().engineDir;
  saveSettings(s);
  if (enginePresent(s.engineDir)) return { ok: true, engineDir: s.engineDir };
  return engineDownload();
}
/** Before anything starts llama-server: the engine is there, or it is installed now from this build's engine release. */
async function engineEnsure(): Promise<EngineResult> {
  const s = loadSettings();
  if (enginePresent(s.engineDir)) return { ok: true, installed: false };
  if (!brand.engineUrl) return { ok: false, error: engineNotPublishedMessage(s.engineDir) };
  const folderProblem = settingsFolderProblem(s.engineDir, installLimits());
  if (folderProblem) return { ok: false, error: folderProblem };
  return ensureEngine(s.engineDir, { url: brand.engineUrl, sha256: brand.engineSha256 }, log, engineProgress);
}
function fileSizeOrNull(p: string): number | null {
  // One stat: a .part removed between an exists check and a stat (a cancelled download) used to throw here.
  try { return fs.statSync(p).size; } catch { return null; }
}
function modelsState() {
  const s = loadSettings(); const cat = catalog();
  const files: Record<string, { present: boolean; partBytes: number; size: number }> = {};
  for (const r of cat.recipes) for (const f of r.files) {
    if (!safeSaveAs(f.saveAs)) continue;
    const dst = path.join(s.modelsDir, f.saveAs);
    const sizeOf = fileSizeOrNull;
    files[f.saveAs] = { present: sizeOf(dst) === f.size, partBytes: sizeOf(dst + '.part') ?? 0, size: f.size };
  }
  let freeBytes: number | null;
  try { const st = fs.statfsSync(path.parse(s.modelsDir).root); freeBytes = st.bavail * st.bsize; } catch { freeBytes = null; }
  return { files, freeBytes, modelsDir: s.modelsDir };
}
async function modelsDownload(recipeId: string) {
  if (activeRecipes.has(recipeId)) return { ok: false, error: 'already' };
  const s = loadSettings(); const recipe = catalog().recipes.find((r: any) => r.id === recipeId);
  if (!recipe) return { ok: false, error: 'unknown recipe' };
  if ((recipe.files as CatalogFile[]).some((f) => !safeSaveAs(f.saveAs))) return { ok: false, error: 'That file name is not allowed.' };
  const needed = recipe.files.filter((f: CatalogFile) => fileSizeOrNull(path.join(s.modelsDir, f.saveAs)) !== f.size);
  const bytes = needed.reduce((a: number, f: CatalogFile) => a + Math.max(0, f.size - (fileSizeOrNull(path.join(s.modelsDir, f.saveAs + '.part')) ?? 0)), 0);
  try { const st = await fs.promises.statfs(path.parse(s.modelsDir).root); if (st.bavail * st.bsize < bytes) return { ok: false, error: 'Not enough free space for this download. Free some space, then try again.' }; } catch { /* unknown free space: continue */ }
  activeRecipes.add(recipeId);
  try {
    for (const f of recipe.files as CatalogFile[]) {
      const end = await downloader.downloadFile(recipeId, f, s.modelsDir);
      if (end !== 'done') return { ok: false, error: end };  // Pause or Cancel stops the whole recipe, not just this file
    }
    return { ok: true };
  }
  catch (e) { log(String(e)); return { ok: false, error: String(e) }; }
  finally { activeRecipes.delete(recipeId); }
}
function modelsPause(recipeId: string, saveAs: string) { if (!safeSaveAs(saveAs)) return { ok: false }; return downloader.pause(recipeId, saveAs); }
function modelsCancel(recipeId: string, saveAs: string) { if (!safeSaveAs(saveAs)) return { ok: false }; return downloader.cancel(recipeId, saveAs); }
function modelsDelete(recipeId: string) {
  const s = loadSettings(); const recipe = catalog().recipes.find((r: any) => r.id === recipeId); if (!recipe) return { ok: false };
  const others = catalog().recipes.filter((r: any) => r.id !== recipeId);
  for (const f of recipe.files as CatalogFile[]) {
    const shared = others.some((r: any) => (r.files as CatalogFile[]).some((x) => x.saveAs === f.saveAs));
    if (shared) continue;
    if (!safeSaveAs(f.saveAs)) continue;
    for (const suffix of ['', '.part']) {
      const gate = realFileInside(s.modelsDir, path.join(s.modelsDir, f.saveAs + suffix));
      if (!gate.ok) continue;
      try { fs.unlinkSync(gate.path); } catch { /* already gone */ }
    }
  }
  return { ok: true };
}
async function scriptRun(name: unknown, args: unknown): Promise<number> {
  const parsed = scriptInvocation(name, args);
  if ('error' in parsed) return 1;
  if (scriptNeedsEngine(parsed.name, parsed.args)) {
    const engine = await engineEnsure();
    if (!engine.ok) { log(engine.error ?? 'The AI engine is not installed.'); return 1; }
  }
  return runScript(parsed.name, parsed.args);
}
async function npuPickZip() {
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'TensorRT zip', extensions: ['zip'] }] });
  return r.canceled || !r.filePaths[0] ? { ok: false } : { ok: true, path: r.filePaths[0] };
}
async function npuOpenTensorRt() {
  const url = 'https://developer.nvidia.com/tensorrt/download';
  if (!externalOpenAllowed(url)) return { ok: false, error: 'That address is not allowed.' };
  await shell.openExternal(url);
  return { ok: true };
}
async function servicesSpeech(input: string, voice?: string, model?: string) {
  try {
    const payload = Buffer.from(JSON.stringify({ input, ...(voice ? { voice } : {}), ...(model ? { model } : {}) }), 'utf8');
    const r = await rawRequest('POST', `${servicesBase()}/v1/audio/speech`, payload, { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) });
    if (r.status !== 200) return { ok: false, error: serviceError(r.status, r.body) };
    const h = (k: string) => { const v = r.headers[k]; return Array.isArray(v) ? v[0] : v ?? null; };
    return {
      ok: true,
      audioBase64: r.body.toString('base64'),
      mime: h('content-type') ?? 'audio/wav',
      audioSeconds: h('x-audio-seconds') ? Number(h('x-audio-seconds')) : null,
      processingSeconds: h('x-processing-seconds') ? Number(h('x-processing-seconds')) : null,
      model: h('x-model'), backend: h('x-backend'),
    };
  } catch (e) { return { ok: false, error: `Could not reach the services: ${e instanceof Error ? e.message : String(e)}` }; }
}
async function servicesTranscribe(audioBase64: string, filename = 'recording.wav') {
  try {
    const audio = Buffer.from(audioBase64, 'base64');
    const boundary = `----super-ultra-${Date.now().toString(16)}`;
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: audio/wav\r\n\r\n`, 'utf8');
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const body = Buffer.concat([head, audio, tail]);
    const r = await rawRequest('POST', `${servicesBase()}/v1/audio/transcriptions`, body, { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': String(body.length) });
    if (r.status !== 200) return { ok: false, error: serviceError(r.status, r.body) };
    const j = JSON.parse(r.body.toString('utf8'));
    const h = (k: string) => { const v = r.headers[k]; return Array.isArray(v) ? v[0] : v ?? null; };
    const headerNum = (k: string) => { const raw = h(k); if (raw == null || raw === '') return null; const n = Number(raw); return Number.isFinite(n) ? n : null; };
    return {
      ok: true,
      text: String(j.text ?? ''),
      model: j.model ?? h('x-model') ?? null,
      backend: j.backend ?? h('x-backend') ?? null,
      durationSeconds: j.duration_seconds ?? headerNum('x-audio-seconds'),
      processingSeconds: j.processing_seconds ?? headerNum('x-processing-seconds'),
    };
  } catch (e) { return { ok: false, error: `Could not reach the services: ${e instanceof Error ? e.message : String(e)}` }; }
}
async function servicesRerank(query: string, documents: string[]) {
  try {
    const payload = Buffer.from(JSON.stringify({ query, documents }), 'utf8');
    const r = await rawRequest('POST', `${servicesBase()}/v1/rerank`, payload, { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) });
    if (r.status !== 200) return { ok: false, error: serviceError(r.status, r.body) };
    const j = JSON.parse(r.body.toString('utf8'));
    return { ok: true, model: j.model ?? null, backend: j.backend ?? null, results: (j.results ?? []).map((x: any) => ({ index: Number(x.index), score: Number(x.relevance_score) })) };
  } catch (e) { return { ok: false, error: `Could not reach the services: ${e instanceof Error ? e.message : String(e)}` }; }
}
function npuStartupStatus() { renameOldStartupLinks(startupFolder()); return { on: fs.existsSync(servicesStartupLink()) }; }
async function npuSetStartup(on: boolean) {
  renameOldStartupLinks(startupFolder());
  const link = servicesStartupLink();
  if (!on) { try { fs.unlinkSync(link); } catch { /* already gone */ } return { ok: true, on: false }; }
  const script = path.join(repoRoot(), 'scripts', 'Start-AI-Services.ps1');
  const root = repoRoot().replace(/'/g, "''");
  const linkPs = link.replace(/'/g, "''");
  const scriptPs = script.replace(/'/g, "''");
  const cmd = `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${linkPs}'); $s.TargetPath = '${toolPath('powershell.exe').replace(/'/g, "''")}'; $s.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${scriptPs}"'; $s.WorkingDirectory = '${root}'; $s.WindowStyle = 7; $s.Description = 'Start the local AI services at sign-in'; $s.Save()`;
  await exec('powershell.exe', ['-NoProfile', '-Command', cmd], 30000);
  return { ok: fs.existsSync(link), on: fs.existsSync(link) };
}
async function routerStatus() {
  const s = loadSettings(); const base = `http://127.0.0.1:${s.routerPort}`;
  try { const h = await httpGet(`${base}/health`); const m = await httpGet(`${base}/models`); const loaded = (m.data ?? []).filter((x: any) => x.status?.value === 'loaded').map((x: any) => x.id); return { running: h.status === 'ok', loaded, models: (m.data ?? []).map((x: any) => x.id) }; }
  catch { return { running: false, loaded: [], models: [] }; }
}
function routerBaseOf(): string {
  return `http://127.0.0.1:${loadSettings().routerPort}`;
}
/** This recipe's saved card settings plus the installed engine's build. */
async function modelSettingsGet(recipeId: unknown) {
  if (typeof recipeId !== 'string' || !recipeId) return { ok: false as const, error: 'That recipe is not valid.' };
  try {
    const overrides = readRecipeOverrides(repoRoot(), recipeId);
    const version = await readEngineVersion(loadSettings().engineDir);
    return { ok: true as const, overrides, engineVersion: version, engineBuild: parseEngineBuild(version) };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
  }
}
/** Saves one card change (value null resets the key, key null resets all), rewrites the presets and reloads. */
async function modelSettingsSet(recipeId: unknown, preset: unknown, key: unknown, value: unknown, thinking: unknown) {
  if (typeof recipeId !== 'string' || !recipeId) return { ok: false as const, detail: 'That recipe is not valid.', applied: 'none' as const, engineBuild: null };
  if (key !== null && typeof key !== 'string') return { ok: false as const, detail: 'That setting is not valid.', applied: 'none' as const, engineBuild: null };
  const catalogPreset = preset && typeof preset === 'object' && !Array.isArray(preset) ? preset as Record<string, unknown> : {};
  const base = routerBaseOf();
  const root = repoRoot();
  const settings = loadSettings();
  return saveModelSetting(
    {
      repoRoot: root,
      rewritePresets: async () => {
        // -PresetsOnly rewrites the presets without starting a stopped engine (the setting applies when the model loads).
        const code = await runScript('Start-Local-Models.ps1', ['-PresetsOnly']);
        return code === 0 ? { ok: true, detail: '' } : { ok: false, detail: `Start-Local-Models.ps1 exited with code ${code}` };
      },
      routerModels: () => routerModels(base),
      reloadModel: (id) => reloadModel(base, id),
      readEngineVersion: () => readEngineVersion(settings.engineDir),
    },
    recipeId,
    catalogPreset,
    key,
    value === undefined ? null : value,
    thinking,
  );
}
/** What the router reports about one model's template (its chat_template_caps). */
async function modelThinkingProps(recipeId: unknown) {
  if (typeof recipeId !== 'string' || !recipeId) return { ok: false as const, error: 'That recipe is not valid.' };
  const props = await fetchThinkingProps(routerBaseOf(), recipeId);
  return { ok: true as const, props };
}
/** One real chat request through the router to the recipe as it is saved. */
async function modelTrySettings(recipeId: unknown) {
  if (typeof recipeId !== 'string' || !recipeId) {
    return { ok: false as const, answer: '', thinkingChars: 0, completionTokens: null, seconds: 0, error: 'That recipe is not valid.', status: null };
  }
  return tryRecipeSettings(routerBaseOf(), recipeId);
}
function startupStatus() { renameOldStartupLinks(startupFolder()); return fs.existsSync(path.join(startupFolder(), ROUTER_LINK)); }
async function copilotStatus() {
  const out = await exec('powershell.exe', ['-NoProfile', '-Command', "Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -like '*\\GitHub Copilot\\*' } | Select-Object -First 1 -ExpandProperty Id"], 15000);
  return { running: /^\d+/.test(out.trim()) };
}
async function copilotClose() {
  const out = await exec('powershell.exe', ['-NoProfile', '-Command', COPILOT_CLOSE_SCRIPT], 30000);
  return { ok: copilotLeft(out) === 0 };
}
async function copilotOpen() {
  const candidates = [path.join(expand('%LOCALAPPDATA%'), 'Programs', 'GitHub Copilot', 'GitHub Copilot.exe'), path.join(expand('%LOCALAPPDATA%'), 'Programs', 'GitHub Copilot', 'github.exe')];
  for (const exe of candidates) {
    let st: fs.Stats;
    try { st = fs.lstatSync(exe); } catch { continue; }
    if (st.isSymbolicLink() || !st.isFile()) continue;
    // Without an 'error' listener a blocked start (Smart App Control, antivirus) crashes the main process.
    const started = await new Promise<string | null>((resolve) => {
      const child = spawn(exe, [], { detached: true, windowsHide: false, stdio: 'ignore' });
      child.once('error', (e) => resolve(e.message));
      child.once('spawn', () => { child.unref(); resolve(null); });
    });
    if (started) { log(`Could not open GitHub Copilot: ${started}`); return { ok: false, error: `Windows did not start GitHub Copilot: ${started}` }; }
    return { ok: true };
  }
  await exec('powershell.exe', ['-NoProfile', '-Command', "Start-Process 'shell:AppsFolder' -ErrorAction SilentlyContinue"], 15000);
  return { ok: false, error: 'Could not find the GitHub Copilot app. Open it from the Start menu.' };
}
async function dialogModelsDir() {
  const recommended = defaultSettings().modelsDir;
  const r = await dialog.showOpenDialog(win!, {
    title: `Choose the models folder (recommended: ${recommended})`,
    defaultPath: dialogStart(loadSettings().modelsDir, recommended),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  if (settingsFolderProblem(r.filePaths[0], installLimits())) return null;
  return r.filePaths[0];
}
function windowAction(action: string) { if (!win) return; if (action === 'min') win.minimize(); else if (action === 'max') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); } else if (action === 'close') win.close(); }
function servicePaths() {
  const services = servicesSettings();
  return { servicesDir: services.servicesDir, servicesPort: services.servicesPort };
}
function stopTracked() { stopAllTracked(); }
function attachWindow(next: BrowserWindow | null) { win = next; }
function onReady() {
  configureUpdater();
  void refreshLiveCatalog();
  if (!app.isPackaged) return;
  // Once the window is on screen, bring the user's copy of the repo up to date: the small files, then Build Mode's
  // packages in the background. Anything that needs them sooner copies what it needs (repoRoot, builderReady).
  // Then rewrite the sign-in shortcut when it is on, so one made by an older version starts the router again.
  const prepareRepo = () => setImmediate(() => { npuStartupStatus(); refreshSignInStart(); void builderReady().catch(() => undefined); });
  if (win && !win.isVisible()) win.once('show', prepareRepo); else prepareRepo();
  void checkForUpdates();
  // An app left open for days still finds new versions: every 30 minutes it looks again if the last check is
  // UPDATE_CHECK_EVERY_MS old, and never while an update is downloading or waiting to install.
  setInterval(() => {
    if (dueForUpdateCheck(updateState.status, updateState.lastCheckedAt, Date.now())) void checkForUpdates();
  }, 30 * 60 * 1000);
}

export interface Host {
  brand: Brand;
  loadSettings: typeof loadSettings;
  saveSettings: typeof saveSettings;
  repoRoot: typeof repoRoot;
  recipeIds: typeof recipeIds;
  send: typeof send;
  log: typeof log;
  attachWindow: typeof attachWindow;
  onReady: typeof onReady;
  settingsGet: typeof settingsGet;
  settingsSave: typeof settingsSave;
  catalogRecipes: typeof catalogRecipes;
  catalogMeta: typeof catalogMeta;
  catalogRefresh: typeof catalogRefresh;
  updatesGet: typeof updatesGet;
  updatesCheck: typeof updatesCheck;
  updatesSetChannel: typeof updatesSetChannel;
  updatesInstall: typeof updatesInstall;
  systemInfo: typeof systemInfo;
  wingetStatus: typeof wingetStatus;
  wingetInstall: typeof wingetInstall;
  engineStatus: typeof engineStatus;
  enginePick: typeof enginePick;
  engineBuild: typeof engineBuild;
  engineDownload: typeof engineDownload;
  engineUpdate: typeof engineUpdate;
  engineUseRecommended: typeof engineUseRecommended;
  engineEnsure: typeof engineEnsure;
  engineSmartAppControl: typeof engineSmartAppControl;
  engineOpenSmartAppControl: typeof engineOpenSmartAppControl;
  modelsState: typeof modelsState;
  modelsDownload: typeof modelsDownload;
  modelsPause: typeof modelsPause;
  modelsCancel: typeof modelsCancel;
  modelsDelete: typeof modelsDelete;
  modelSettingsGet: typeof modelSettingsGet;
  modelSettingsSet: typeof modelSettingsSet;
  modelThinkingProps: typeof modelThinkingProps;
  modelTrySettings: typeof modelTrySettings;
  scriptRun: typeof scriptRun;
  npuState: typeof npuFileState;
  npuPickZip: typeof npuPickZip;
  npuOpenTensorRt: typeof npuOpenTensorRt;
  servicesHealth: typeof servicesHealth;
  servicesSpeech: typeof servicesSpeech;
  servicesTranscribe: typeof servicesTranscribe;
  servicesRerank: typeof servicesRerank;
  npuStartupStatus: typeof npuStartupStatus;
  npuSetStartup: typeof npuSetStartup;
  routerStatus: typeof routerStatus;
  startupStatus: typeof startupStatus;
  startupLast: typeof startupLast;
  copilotStatus: typeof copilotStatus;
  copilotClose: typeof copilotClose;
  copilotOpen: typeof copilotOpen;
  dialogModelsDir: typeof dialogModelsDir;
  windowAction: typeof windowAction;
  servicePaths: typeof servicePaths;
  stopTracked: typeof stopTracked;
  installUpdateOnQuit: typeof installUpdateOnQuit;
  builderReady: typeof builderReady;
}

export function createHost(): Host {
  return {
    brand, loadSettings, saveSettings, repoRoot, recipeIds, send, log, attachWindow, onReady,
    settingsGet, settingsSave, catalogRecipes, catalogMeta, catalogRefresh,
    updatesGet, updatesCheck, updatesSetChannel, updatesInstall, systemInfo,
    wingetStatus, wingetInstall, engineStatus, enginePick, engineBuild, engineDownload, engineUpdate, engineEnsure,
    engineSmartAppControl, engineOpenSmartAppControl, engineUseRecommended,
    modelsState, modelsDownload, modelsPause, modelsCancel, modelsDelete, scriptRun,
    modelSettingsGet, modelSettingsSet, modelThinkingProps, modelTrySettings,
    npuState: npuFileState, npuPickZip, npuOpenTensorRt, servicesHealth, servicesSpeech, servicesTranscribe, servicesRerank,
    npuStartupStatus, npuSetStartup, routerStatus, startupStatus, startupLast, copilotStatus, copilotClose, copilotOpen,
    dialogModelsDir, windowAction, servicePaths, stopTracked, installUpdateOnQuit, builderReady,
  };
}
